/* ==========================================================================
 * 题有据 · 内置开源白板（js-draw MIT）与右侧克制型伴学 Agent 控制器
 * ========================================================================== */
/* __EMBEDDED_INK_ENGINE_START__ */
/* ==========================================================================
 * 题有据 · 智能手写几何与手势引擎（纯算法层，零外部依赖，可独立单测）
 *
 * 覆盖能力：
 *  1. Draw & Hold 智能图形规整：直线 / 箭头 / 正圆 / 椭圆 / 三角形 /
 *     矩形与正方形 / 平行四边形 / 菱形 / 梯形 / 圆弧 / 直角坐标系
 *  2. 规整后不抬笔橡皮筋微调（端点 / 角度 / 半径 / 缩放与旋转）
 *  3. OneNote 风格「乱划擦除」（Scratch-to-Erase）多保险防误触识别
 *  4. 实线 / 虚线 / 立体几何半虚线椭圆路径生成与 js-draw Stroke 构图
 *  5. 顶点 / 端点 / 圆心磁吸吸附与虚拟数学直尺贴边投影
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WhiteboardInkEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;

  // =========================== 基础几何工具 ===========================

  function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function lerpPt(a, b, t) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  function polylineLength(pts) {
    if (!Array.isArray(pts) || pts.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < pts.length; i += 1) {
      total += dist(pts[i - 1], pts[i]);
    }
    return total;
  }

  function bboxOfPoints(pts) {
    if (!Array.isArray(pts) || !pts.length) {
      return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0, diag: 0, maxDim: 0, cx: 0, cy: 0 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const width = Math.max(0, maxX - minX);
    const height = Math.max(0, maxY - minY);
    return {
      minX,
      minY,
      maxX,
      maxY,
      width,
      height,
      diag: Math.hypot(width, height),
      maxDim: Math.max(width, height),
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
    };
  }

  function pointToSegmentDist(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 <= 1e-9) return dist(p, a);
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const projX = a.x + dx * t;
    const projY = a.y + dy * t;
    return Math.hypot(p.x - projX, p.y - projY);
  }

  function pointToPolygonDist(p, verts, closed = true) {
    let best = Infinity;
    const n = verts.length;
    const count = closed ? n : n - 1;
    for (let i = 0; i < count; i += 1) {
      const d = pointToSegmentDist(p, verts[i], verts[(i + 1) % n]);
      if (d < best) best = d;
    }
    return best;
  }

  function segmentsIntersect(a, b, c, d) {
    const ccw = (p1, p2, p3) => (p3.y - p1.y) * (p2.x - p1.x) - (p2.y - p1.y) * (p3.x - p1.x);
    const d1 = ccw(a, b, c);
    const d2 = ccw(a, b, d);
    const d3 = ccw(c, d, a);
    const d4 = ccw(c, d, b);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }

  function resamplePolyline(pts, step = 4) {
    if (!Array.isArray(pts) || pts.length < 2) return pts ? pts.slice() : [];
    const safeStep = Math.max(1, Number(step) || 4);
    const out = [{ x: pts[0].x, y: pts[0].y }];
    let acc = 0;
    let prev = pts[0];
    for (let i = 1; i < pts.length; i += 1) {
      const cur = pts[i];
      let segLen = dist(prev, cur);
      if (segLen <= 1e-6) continue;
      while (acc + segLen >= safeStep) {
        const remain = safeStep - acc;
        const ratio = remain / segLen;
        const nx = prev.x + (cur.x - prev.x) * ratio;
        const ny = prev.y + (cur.y - prev.y) * ratio;
        const np = { x: nx, y: ny };
        out.push(np);
        prev = np;
        segLen = dist(prev, cur);
        acc = 0;
      }
      acc += segLen;
      prev = cur;
    }
    const last = pts[pts.length - 1];
    if (dist(out[out.length - 1], last) > safeStep * 0.25) {
      out.push({ x: last.x, y: last.y });
    }
    return out;
  }

  function simplifyRDP(pts, epsilon = 4) {
    if (!Array.isArray(pts) || pts.length <= 2) return pts ? pts.slice() : [];
    let maxDist = -1;
    let maxIdx = 0;
    const first = pts[0];
    const last = pts[pts.length - 1];
    for (let i = 1; i < pts.length - 1; i += 1) {
      const d = pointToSegmentDist(pts[i], first, last);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > epsilon) {
      const left = simplifyRDP(pts.slice(0, maxIdx + 1), epsilon);
      const right = simplifyRDP(pts.slice(maxIdx), epsilon);
      return left.slice(0, -1).concat(right);
    }
    return [first, last];
  }

  function angleBetweenVectors(v1, v2) {
    const m1 = Math.hypot(v1.x, v1.y);
    const m2 = Math.hypot(v2.x, v2.y);
    if (m1 <= 1e-9 || m2 <= 1e-9) return 0;
    const cos = Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (m1 * m2)));
    return Math.acos(cos);
  }

  function normalizeAngle(rad) {
    let a = rad % TAU;
    if (a <= -Math.PI) a += TAU;
    if (a > Math.PI) a -= TAU;
    return a;
  }

  function snapAngleRad(rad, stepDeg = 45, toleranceDeg = 6) {
    const step = stepDeg * DEG;
    const tol = toleranceDeg * DEG;
    const snapped = Math.round(rad / step) * step;
    if (Math.abs(normalizeAngle(rad - snapped)) <= tol) return snapped;
    return rad;
  }

  function snapSegmentAngle(start, end, { forceStepDeg = null, softOrthoDeg = 6, softDiagDeg = 4 } = {}) {
    const len = dist(start, end);
    if (len <= 1e-6) return { start: { ...start }, end: { ...end } };
    const raw = Math.atan2(end.y - start.y, end.x - start.x);
    let ang = raw;
    if (forceStepDeg) {
      const step = forceStepDeg * DEG;
      ang = Math.round(raw / step) * step;
    } else {
      const ortho = snapAngleRad(raw, 90, softOrthoDeg);
      if (ortho !== raw) {
        ang = ortho;
      } else {
        ang = snapAngleRad(raw, 45, softDiagDeg);
      }
    }
    return {
      start: { x: start.x, y: start.y },
      end: { x: start.x + Math.cos(ang) * len, y: start.y + Math.sin(ang) * len },
    };
  }

  /**
   * 去除末尾停顿期间产生的微小抖动点，避免影响几何拟合
   */
  function trimStationaryTail(pts, radiusPx = 5) {
    if (!Array.isArray(pts) || pts.length < 4) return pts ? pts.slice() : [];
    const end = pts[pts.length - 1];
    let cut = pts.length - 1;
    while (cut > 2 && dist(pts[cut - 1], end) <= radiusPx) {
      cut -= 1;
    }
    const trimmed = pts.slice(0, Math.min(pts.length, cut + 2));
    return trimmed.length >= 2 ? trimmed : pts.slice();
  }

  // =========================== 图形拟合器 ===========================

  function fitLine(pts, bbox) {
    const start = pts[0];
    const end = pts[pts.length - 1];
    const chord = dist(start, end);
    if (chord < 24) return null;
    const pathLen = polylineLength(pts);
    if (pathLen / chord > 1.24) return null;

    let sumSq = 0;
    let maxErr = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const d = pointToSegmentDist(pts[i], start, end);
      sumSq += d * d;
      if (d > maxErr) maxErr = d;
    }
    const rms = Math.sqrt(sumSq / pts.length);
    const maxTol = Math.max(13, chord * 0.115);
    const rmsTol = Math.max(6.5, chord * 0.058);
    if (maxErr > maxTol || rms > rmsTol) return null;

    const snapped = snapSegmentAngle(start, end);
    const mid = lerpPt(snapped.start, snapped.end, 0.5);
    return {
      kind: 'line',
      label: '直线',
      start: snapped.start,
      end: snapped.end,
      dashed: false,
      error: rms / Math.max(24, chord),
      anchors: [
        { x: snapped.start.x, y: snapped.start.y, kind: 'endpoint' },
        { x: mid.x, y: mid.y, kind: 'midpoint' },
        { x: snapped.end.x, y: snapped.end.y, kind: 'endpoint' },
      ],
    };
  }

  function fitArrow(pts, bbox) {
    const totalLen = polylineLength(pts);
    if (totalLen < 42 || bbox.maxDim < 32) return null;
    // 找距离起点最远的点作为潜在箭头尖端（一笔画箭头：杆 -> 尖端 -> 回勾）
    const start = pts[0];
    let tipIdx = 0;
    let maxD = 0;
    for (let i = 1; i < pts.length; i += 1) {
      const d = dist(start, pts[i]);
      if (d > maxD) {
        maxD = d;
        tipIdx = i;
      }
    }
    if (maxD < 34 || tipIdx < 3 || tipIdx >= pts.length - 2) return null;

    const shaftPts = pts.slice(0, tipIdx + 1);
    const headPts = pts.slice(tipIdx);
    const shaftLen = polylineLength(shaftPts);
    const headLen = polylineLength(headPts);
    if (shaftLen / maxD > 1.18) return null;
    if (headLen < Math.max(10, maxD * 0.09) || headLen > maxD * 0.85) return null;

    // 校验箭杆笔直度
    const tip = pts[tipIdx];
    let shaftSumSq = 0;
    let shaftMaxErr = 0;
    for (let i = 0; i < shaftPts.length; i += 1) {
      const d = pointToSegmentDist(shaftPts[i], start, tip);
      shaftSumSq += d * d;
      if (d > shaftMaxErr) shaftMaxErr = d;
    }
    const shaftRms = Math.sqrt(shaftSumSq / shaftPts.length);
    if (shaftMaxErr > Math.max(9, maxD * 0.085) || shaftRms > Math.max(4.5, maxD * 0.045)) return null;

    // 校验尾部回勾方向：从 tip 回折，夹角 12° ~ 72°
    const shaftDir = { x: (tip.x - start.x) / maxD, y: (tip.y - start.y) / maxD };
    const revDir = { x: -shaftDir.x, y: -shaftDir.y };
    const headSimple = simplifyRDP(headPts, Math.max(4, maxD * 0.035));
    if (headSimple.length < 2 || headSimple.length > 5) return null;

    const firstBarb = { x: headSimple[1].x - tip.x, y: headSimple[1].y - tip.y };
    const barbLen = Math.hypot(firstBarb.x, firstBarb.y);
    if (barbLen < Math.max(8, maxD * 0.07) || barbLen > maxD * 0.45) return null;
    const barbAng = angleBetweenVectors(revDir, firstBarb) / DEG;
    if (barbAng < 10 || barbAng > 72) return null;

    // 确保所有箭头点都在尖端附近，没有绕回起点形成闭合图形
    const lastDistToStart = dist(pts[pts.length - 1], start);
    if (lastDistToStart < maxD * 0.48) return null;
    for (let i = 0; i < headPts.length; i += 1) {
      if (dist(headPts[i], tip) > maxD * 0.48) return null;
    }

    const snapped = snapSegmentAngle(start, tip);
    const headSize = Math.max(11, Math.min(26, barbLen * 0.85, maxD * 0.24));
    return {
      kind: 'arrow',
      label: '箭头',
      start: snapped.start,
      end: snapped.end,
      headSize,
      dashed: false,
      error: (shaftRms / maxD) + 0.012,
      anchors: [
        { x: snapped.start.x, y: snapped.start.y, kind: 'endpoint' },
        { x: snapped.end.x, y: snapped.end.y, kind: 'endpoint' },
      ],
    };
  }

  function isRoughlyClosed(pts, bbox) {
    if (pts.length < 6 || bbox.maxDim < 24) return false;
    const gap = dist(pts[0], pts[pts.length - 1]);
    if (gap <= Math.max(38, bbox.maxDim * 0.42)) return true;
    // 允许起止两端交叉超画：检查前 30% 与后 30% 是否彼此靠近或交叉
    const n = pts.length;
    const headEnd = Math.max(2, Math.ceil(n * 0.30));
    const tailStart = Math.min(n - 2, Math.floor(n * 0.70));
    const closeTol = Math.max(28, bbox.maxDim * 0.28);
    for (let i = 0; i < headEnd; i += 1) {
      for (let j = tailStart; j < n; j += 1) {
        if (dist(pts[i], pts[j]) <= closeTol) return true;
      }
    }
    return false;
  }

  function extractClosedLoopPoints(rawPts, bbox) {
    const resampled = resamplePolyline(rawPts, Math.max(3, bbox.maxDim / 52));
    const n = resampled.length;
    if (n < 10) return resampled;
    // 在前 28% 与后 28% 中寻找最贴近的闭合交汇点对 (bestI, bestJ)，同时裁掉起笔小尾巴和收笔超画尖角
    const headLimit = Math.min(Math.floor(n * 0.28), n - 6);
    const tailStart = Math.max(headLimit + 4, Math.floor(n * 0.68));
    let bestI = 0;
    let bestJ = n - 1;
    let bestD = dist(resampled[0], resampled[n - 1]);
    for (let i = 0; i <= headLimit; i += 1) {
      for (let j = tailStart; j < n; j += 1) {
        if (j - i < Math.floor(n * 0.55)) continue;
        const d = dist(resampled[i], resampled[j]);
        if (d < bestD) {
          bestD = d;
          bestI = i;
          bestJ = j;
        }
      }
    }
    const sliced = resampled.slice(bestI, bestJ + 1);
    return sliced.length >= 8 ? sliced : resampled;
  }

  function fitCircleOrEllipse(pts, bbox) {
    if (!isRoughlyClosed(pts, bbox)) return null;
    if (bbox.width < 14 || bbox.height < 14) return null;

    const loop = extractClosedLoopPoints(pts, bbox);
    if (loop.length < 10) return null;

    // 弧长均匀采样后的重心（避免起止停顿点拉偏圆心）
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < loop.length; i += 1) {
      cx += loop[i].x;
      cy += loop[i].y;
    }
    cx /= loop.length;
    cy /= loop.length;

    // 检查绕圆心累积扫过角度，防止折返扁条误判成椭圆
    let swept = 0;
    for (let i = 1; i < loop.length; i += 1) {
      const a0 = Math.atan2(loop[i - 1].y - cy, loop[i - 1].x - cx);
      const a1 = Math.atan2(loop[i].y - cy, loop[i].x - cx);
      swept += normalizeAngle(a1 - a0);
    }
    if (Math.abs(swept) < 250 * DEG || Math.abs(swept) > 490 * DEG) return null;

    // 主轴方向（2x2 协方差矩阵特征向量）
    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const dx = loop[i].x - cx;
      const dy = loop[i].y - cy;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    cxx /= loop.length;
    cyy /= loop.length;
    cxy /= loop.length;

    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    // 投影到主轴并求标准半轴
    let maxU = -Infinity;
    let minU = Infinity;
    let maxV = -Infinity;
    let minV = Infinity;
    let sumU2 = 0;
    let sumV2 = 0;
    const localPts = new Array(loop.length);
    for (let i = 0; i < loop.length; i += 1) {
      const dx = loop[i].x - cx;
      const dy = loop[i].y - cy;
      const u = dx * cosT + dy * sinT;
      const v = -dx * sinT + dy * cosT;
      localPts[i] = { u, v };
      if (u > maxU) maxU = u;
      if (u < minU) minU = u;
      if (v > maxV) maxV = v;
      if (v < minV) minV = v;
      sumU2 += u * u;
      sumV2 += v * v;
    }

    // 用外接盒中点微调中心偏移（消除缺口导致的重心轻微偏移）
    const duCenter = (maxU + minU) / 2;
    const dvCenter = (maxV + minV) / 2;
    cx += duCenter * cosT - dvCenter * sinT;
    cy += duCenter * sinT + dvCenter * cosT;

    let rx = Math.max(6, (maxU - minU) / 2);
    let ry = Math.max(6, (maxV - minV) / 2);
    // 用均方根半轴与外接半轴融合，抗单点毛刺
    const rmsRx = Math.sqrt(Math.max(1, (2 * sumU2) / loop.length));
    const rmsRy = Math.sqrt(Math.max(1, (2 * sumV2) / loop.length));
    rx = rx * 0.62 + rmsRx * 0.38;
    ry = ry * 0.62 + rmsRy * 0.38;

    // 轻度缩放校准使径向均值正好等于 1
    let radialSum = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const u = localPts[i].u - duCenter;
      const v = localPts[i].v - dvCenter;
      radialSum += Math.hypot(u / rx, v / ry);
    }
    const radialScale = radialSum / loop.length;
    if (radialScale > 0.5 && radialScale < 1.8) {
      rx *= radialScale;
      ry *= radialScale;
    }

    const ratio = Math.min(rx, ry) / Math.max(rx, ry);
    if (ratio < 0.14) return null;

    // 计算像素级径向拟合误差 + 90 分位稳健误差（兼容手绘微扁与起止小尖角）
    let sumSqPx = 0;
    const errRatios = new Array(loop.length);
    const meanR = (rx + ry) / 2;
    for (let i = 0; i < loop.length; i += 1) {
      const u = localPts[i].u - duCenter;
      const v = localPts[i].v - dvCenter;
      const normR = Math.hypot(u / rx, v / ry);
      const errRatio = Math.abs(normR - 1);
      errRatios[i] = errRatio;
      const pxErr = errRatio * meanR;
      sumSqPx += pxErr * pxErr;
    }
    errRatios.sort((a, b) => a - b);
    const p90ErrRatio = errRatios[Math.min(errRatios.length - 1, Math.floor(errRatios.length * 0.9))];
    const maxErrRatio = errRatios[errRatios.length - 1];
    const rmsPx = Math.sqrt(sumSqPx / loop.length);
    const normRms = rmsPx / Math.max(24, bbox.maxDim);

    // 对真实手绘圆/椭圆友好，同时仍能挡住不规则乱画
    if (normRms > 0.115 || p90ErrRatio > 0.28 || maxErrRatio > 0.52) return null;

    const isCircle = ratio >= 0.82;
    if (isCircle) {
      const r = (rx + ry) / 2;
      return {
        kind: 'circle',
        label: '圆形',
        cx,
        cy,
        rx: r,
        ry: r,
        rotation: 0,
        dashed: false,
        dashedBackHalf: false,
        error: normRms,
        anchors: [
          { x: cx, y: cy, kind: 'center' },
          { x: cx + r, y: cy, kind: 'cardinal' },
          { x: cx - r, y: cy, kind: 'cardinal' },
          { x: cx, y: cy + r, kind: 'cardinal' },
          { x: cx, y: cy - r, kind: 'cardinal' },
        ],
      };
    }

    // 椭圆倾角轻吸附（接近水平或竖直 8° 内吸平，立体几何底面更利落）
    let snappedTheta = snapAngleRad(theta, 90, 8);
    if (snappedTheta === theta) {
      snappedTheta = snapAngleRad(theta, 45, 4);
    }
    const c2 = Math.cos(snappedTheta);
    const s2 = Math.sin(snappedTheta);
    return {
      kind: 'ellipse',
      label: '椭圆',
      cx,
      cy,
      rx,
      ry,
      rotation: snappedTheta,
      dashed: false,
      dashedBackHalf: false,
      error: normRms,
      anchors: [
        { x: cx, y: cy, kind: 'center' },
        { x: cx + rx * c2, y: cy + rx * s2, kind: 'cardinal' },
        { x: cx - rx * c2, y: cy - rx * s2, kind: 'cardinal' },
        { x: cx - ry * s2, y: cy + ry * c2, kind: 'cardinal' },
        { x: cx + ry * s2, y: cy - ry * c2, kind: 'cardinal' },
      ],
    };
  }

  /**
   * 从闭合轮廓中提取目标顶点数 k（3=三角形, 4=四边形）
   * 即使从边中间起笔，也能准确找到最尖锐的 k 个角点
   */
  function findPolygonVertices(loop, targetCount, bbox) {
    if (loop.length < targetCount * 2) return null;
    // Step 1: 找离重心最远的点作为轮转起点，避免在边中间切开导致多出一个假角点
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < loop.length; i += 1) {
      cx += loop[i].x;
      cy += loop[i].y;
    }
    cx /= loop.length;
    cy /= loop.length;

    let farIdx = 0;
    let farD = -1;
    for (let i = 0; i < loop.length; i += 1) {
      const d = Math.hypot(loop[i].x - cx, loop[i].y - cy);
      if (d > farD) {
        farD = d;
        farIdx = i;
      }
    }
    const rotated = loop.slice(farIdx).concat(loop.slice(0, farIdx));
    rotated.push(rotated[0]);

    // Step 2: 适度 RDP 简化得到候选角点
    const eps = Math.max(4, bbox.maxDim * 0.035);
    let simp = simplifyRDP(rotated, eps);
    if (simp.length >= 2 && dist(simp[0], simp[simp.length - 1]) < eps * 1.5) {
      simp = simp.slice(0, -1);
    }
    if (simp.length < targetCount) {
      // 放宽 epsilon 重试
      simp = simplifyRDP(rotated, Math.max(2, bbox.maxDim * 0.018));
      if (simp.length >= 2 && dist(simp[0], simp[simp.length - 1]) < eps) {
        simp = simp.slice(0, -1);
      }
    }
    if (simp.length < targetCount) return null;

    // Step 3: 迭代删除“最平缓”（面积贡献最小 / 最接近 180°）的冗余点，直到正好剩下 targetCount 个顶点
    const verts = simp.slice();
    while (verts.length > targetCount) {
      let removeIdx = 0;
      let minCost = Infinity;
      const n = verts.length;
      for (let i = 0; i < n; i += 1) {
        const prev = verts[(i - 1 + n) % n];
        const cur = verts[i];
        const next = verts[(i + 1) % n];
        // 三角形面积 = 删除 cur 后损失的局部面积
        const area = Math.abs((cur.x - prev.x) * (next.y - prev.y) - (cur.y - prev.y) * (next.x - prev.x)) * 0.5;
        if (area < minCost) {
          minCost = area;
          removeIdx = i;
        }
      }
      verts.splice(removeIdx, 1);
    }
    return verts;
  }

  function evaluatePolygonFit(loop, verts, bbox) {
    const n = verts.length;
    let perimeter = 0;
    const edgeLens = [];
    for (let i = 0; i < n; i += 1) {
      const l = dist(verts[i], verts[(i + 1) % n]);
      edgeLens.push(l);
      perimeter += l;
    }
    if (perimeter < 60) return null;
    for (let i = 0; i < n; i += 1) {
      if (edgeLens[i] < Math.max(15, perimeter * 0.08)) return null;
    }

    // 校验所有内角，排除退化针尖或近似共线角
    const angles = [];
    for (let i = 0; i < n; i += 1) {
      const prev = verts[(i - 1 + n) % n];
      const cur = verts[i];
      const next = verts[(i + 1) % n];
      const v1 = { x: prev.x - cur.x, y: prev.y - cur.y };
      const v2 = { x: next.x - cur.x, y: next.y - cur.y };
      const ang = angleBetweenVectors(v1, v2) / DEG;
      if (ang < 14 || ang > 162) return null;
      angles.push(ang);
    }

    // 校验简单非自交多边形（4 边形）
    if (n === 4) {
      if (segmentsIntersect(verts[0], verts[1], verts[2], verts[3])) return null;
      if (segmentsIntersect(verts[1], verts[2], verts[3], verts[0])) return null;
    }

    let sumSq = 0;
    let maxErr = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const d = pointToPolygonDist(loop[i], verts, true);
      sumSq += d * d;
      if (d > maxErr) maxErr = d;
    }
    const rms = Math.sqrt(sumSq / loop.length);
    const normRms = rms / Math.max(24, bbox.maxDim);
    const normMax = maxErr / Math.max(24, bbox.maxDim);

    // 校验每条边确实都被笔迹覆写过（防止空心缺边误判）
    const edgeHits = new Array(n).fill(0);
    const hitTol = Math.max(10, bbox.maxDim * 0.12);
    for (let i = 0; i < loop.length; i += 1) {
      let bestE = 0;
      let bestD = Infinity;
      for (let e = 0; e < n; e += 1) {
        const d = pointToSegmentDist(loop[i], verts[e], verts[(e + 1) % n]);
        if (d < bestD) {
          bestD = d;
          bestE = e;
        }
      }
      if (bestD <= hitTol) edgeHits[bestE] += 1;
    }
    if (edgeHits.some((c) => c < 2)) return null;

    return { normRms, normMax, edgeLens, angles, perimeter };
  }

  function regularizeTriangle(verts) {
    const out = verts.map((p) => ({ x: p.x, y: p.y }));
    // 先检查是否有水平/竖直边需要微吸附（仅旋转整个三角形保持形状不变）
    let bestSnapDelta = null;
    let bestSnapAbs = 6 * DEG;
    for (let i = 0; i < 3; i += 1) {
      const a = out[i];
      const b = out[(i + 1) % 3];
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const snapped = snapAngleRad(ang, 90, 6);
      const delta = normalizeAngle(snapped - ang);
      if (snapped !== ang && Math.abs(delta) < bestSnapAbs) {
        bestSnapAbs = Math.abs(delta);
        bestSnapDelta = delta;
      }
    }
    const cx = (out[0].x + out[1].x + out[2].x) / 3;
    const cy = (out[0].y + out[1].y + out[2].y) / 3;
    if (bestSnapDelta !== null) {
      const c = Math.cos(bestSnapDelta);
      const s = Math.sin(bestSnapDelta);
      for (let i = 0; i < 3; i += 1) {
        const dx = out[i].x - cx;
        const dy = out[i].y - cy;
        out[i] = { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
      }
    }

    // 检查是否接近直角三角形（83° ~ 97°）-> 精确投影成 90°
    for (let i = 0; i < 3; i += 1) {
      const prev = out[(i + 2) % 3];
      const cur = out[i];
      const next = out[(i + 1) % 3];
      const v1 = { x: prev.x - cur.x, y: prev.y - cur.y };
      const v2 = { x: next.x - cur.x, y: next.y - cur.y };
      const ang = angleBetweenVectors(v1, v2) / DEG;
      if (ang >= 83 && ang <= 97) {
        // 把 cur 投影到以 prev-next 为直径的圆上，保持直角精确
        const mid = lerpPt(prev, next, 0.5);
        const radius = dist(prev, next) / 2;
        const dir = { x: cur.x - mid.x, y: cur.y - mid.y };
        const dirLen = Math.hypot(dir.x, dir.y);
        if (dirLen > 1e-4) {
          out[i] = { x: mid.x + (dir.x / dirLen) * radius, y: mid.y + (dir.y / dirLen) * radius };
        }
        return { vertices: out, label: '直角三角形' };
      }
    }

    // 检查是否接近等边三角形（三边差 <= 8%）
    const l0 = dist(out[0], out[1]);
    const l1 = dist(out[1], out[2]);
    const l2 = dist(out[2], out[0]);
    const avgL = (l0 + l1 + l2) / 3;
    if (Math.max(Math.abs(l0 - avgL), Math.abs(l1 - avgL), Math.abs(l2 - avgL)) / avgL <= 0.085) {
      // 以最短偏差边做底边构标准等边三角形
      const a = out[0];
      const b = out[1];
      const baseLen = avgL;
      const mid = lerpPt(a, b, 0.5);
      const baseAng = Math.atan2(b.y - a.y, b.x - a.x);
      const aNew = { x: mid.x - Math.cos(baseAng) * (baseLen / 2), y: mid.y - Math.sin(baseAng) * (baseLen / 2) };
      const bNew = { x: mid.x + Math.cos(baseAng) * (baseLen / 2), y: mid.y + Math.sin(baseAng) * (baseLen / 2) };
      const cross = (b.x - a.x) * (out[2].y - a.y) - (b.y - a.y) * (out[2].x - a.x);
      const sign = cross >= 0 ? 1 : -1;
      const perpAng = baseAng + sign * (Math.PI / 2);
      const h = (Math.sqrt(3) / 2) * baseLen;
      const cNew = { x: mid.x + Math.cos(perpAng) * h, y: mid.y + Math.sin(perpAng) * h };
      return { vertices: [aNew, bNew, cNew], label: '等边三角形' };
    }

    return { vertices: out, label: '三角形' };
  }

  function fitTriangle(pts, bbox) {
    if (!isRoughlyClosed(pts, bbox)) return null;
    const loop = extractClosedLoopPoints(pts, bbox);
    const verts = findPolygonVertices(loop, 3, bbox);
    if (!verts) return null;
    const ev = evaluatePolygonFit(loop, verts, bbox);
    if (!ev || ev.normRms > 0.088 || ev.normMax > 0.24) return null;

    const reg = regularizeTriangle(verts);
    const v = reg.vertices;
    const cx = (v[0].x + v[1].x + v[2].x) / 3;
    const cy = (v[0].y + v[1].y + v[2].y) / 3;
    return {
      kind: 'triangle',
      label: reg.label,
      vertices: v,
      dashed: false,
      error: ev.normRms,
      anchors: [
        { x: v[0].x, y: v[0].y, kind: 'vertex' },
        { x: v[1].x, y: v[1].y, kind: 'vertex' },
        { x: v[2].x, y: v[2].y, kind: 'vertex' },
        { x: cx, y: cy, kind: 'center' },
      ],
    };
  }

  function regularizeQuad(verts, angles, edgeLens) {
    const cx = (verts[0].x + verts[1].x + verts[2].x + verts[3].x) / 4;
    const cy = (verts[0].y + verts[1].y + verts[2].y + verts[3].y) / 4;

    // 1. 矩形 / 正方形：四个角都在 75° ~ 105°
    if (angles.every((a) => a >= 75 && a <= 105)) {
      const e0Ang = Math.atan2(verts[1].y - verts[0].y, verts[1].x - verts[0].x);
      let theta = snapAngleRad(e0Ang, 90, 8);
      if (theta === e0Ang) theta = snapAngleRad(e0Ang, 45, 4);
      const w = (edgeLens[0] + edgeLens[2]) / 2;
      const h = (edgeLens[1] + edgeLens[3]) / 2;
      const isSquare = Math.min(w, h) / Math.max(w, h) >= 0.88;
      const hw = (isSquare ? (w + h) / 2 : w) / 2;
      const hh = (isSquare ? (w + h) / 2 : h) / 2;
      // 判断顺逆时针方向保证顶点顺序一致
      const cross = (verts[1].x - verts[0].x) * (verts[2].y - verts[1].y) - (verts[1].y - verts[0].y) * (verts[2].x - verts[1].x);
      const sign = cross >= 0 ? 1 : -1;
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const vx = -uy * sign;
      const vy = ux * sign;
      const corners = [
        { x: cx - ux * hw - vx * hh, y: cy - uy * hw - vy * hh },
        { x: cx + ux * hw - vx * hh, y: cy + uy * hw - vy * hh },
        { x: cx + ux * hw + vx * hh, y: cy + uy * hw + vy * hh },
        { x: cx - ux * hw + vx * hh, y: cy - uy * hw + vy * hh },
      ];
      return { kind: 'rect', label: isSquare ? '正方形' : '矩形', vertices: corners };
    }

    // 2. 平行四边形 / 菱形：两组对边近似平行且等长
    const v01 = { x: verts[1].x - verts[0].x, y: verts[1].y - verts[0].y };
    const v32 = { x: verts[2].x - verts[3].x, y: verts[2].y - verts[3].y };
    const v03 = { x: verts[3].x - verts[0].x, y: verts[3].y - verts[0].y };
    const v12 = { x: verts[2].x - verts[1].x, y: verts[2].y - verts[1].y };
    const parA = angleBetweenVectors(v01, v32) / DEG;
    const parB = angleBetweenVectors(v03, v12) / DEG;
    const lenRatioA = Math.min(edgeLens[0], edgeLens[2]) / Math.max(edgeLens[0], edgeLens[2]);
    const lenRatioB = Math.min(edgeLens[1], edgeLens[3]) / Math.max(edgeLens[1], edgeLens[3]);

    if (parA <= 16 && parB <= 16 && lenRatioA >= 0.78 && lenRatioB >= 0.78) {
      const avgA = { x: (v01.x + v32.x) / 2, y: (v01.y + v32.y) / 2 };
      const avgB = { x: (v03.x + v12.x) / 2, y: (v03.y + v12.y) / 2 };
      // 轻吸底边水平
      const angA = Math.atan2(avgA.y, avgA.x);
      const snapA = snapAngleRad(angA, 90, 7);
      const lenA = Math.hypot(avgA.x, avgA.y);
      const uA = { x: Math.cos(snapA) * lenA, y: Math.sin(snapA) * lenA };
      const allEqual = Math.min(...edgeLens) / Math.max(...edgeLens) >= 0.86;
      let uB = avgB;
      if (allEqual) {
        const lenB = Math.hypot(avgB.x, avgB.y);
        uB = { x: (avgB.x / lenB) * lenA, y: (avgB.y / lenB) * lenA };
      }
      const p0 = { x: cx - (uA.x + uB.x) / 2, y: cy - (uA.y + uB.y) / 2 };
      const p1 = { x: p0.x + uA.x, y: p0.y + uA.y };
      const p2 = { x: p1.x + uB.x, y: p1.y + uB.y };
      const p3 = { x: p0.x + uB.x, y: p0.y + uB.y };
      return {
        kind: allEqual ? 'diamond' : 'parallelogram',
        label: allEqual ? '菱形' : '平行四边形',
        vertices: [p0, p1, p2, p3],
      };
    }

    // 3. 梯形：仅有一组对边近似平行
    if (parA <= 12 || parB <= 12) {
      const out = verts.map((p) => ({ x: p.x, y: p.y }));
      if (parA <= parB) {
        const ang = snapAngleRad(Math.atan2(v01.y + v32.y, v01.x + v32.x), 90, 7);
        const dir = { x: Math.cos(ang), y: Math.sin(ang) };
        const m01 = lerpPt(out[0], out[1], 0.5);
        const m32 = lerpPt(out[3], out[2], 0.5);
        const h01 = edgeLens[0] / 2;
        const h32 = edgeLens[2] / 2;
        out[0] = { x: m01.x - dir.x * h01, y: m01.y - dir.y * h01 };
        out[1] = { x: m01.x + dir.x * h01, y: m01.y + dir.y * h01 };
        out[3] = { x: m32.x - dir.x * h32, y: m32.y - dir.y * h32 };
        out[2] = { x: m32.x + dir.x * h32, y: m32.y + dir.y * h32 };
      } else {
        const ang = snapAngleRad(Math.atan2(v03.y + v12.y, v03.x + v12.x), 90, 7);
        const dir = { x: Math.cos(ang), y: Math.sin(ang) };
        const m03 = lerpPt(out[0], out[3], 0.5);
        const m12 = lerpPt(out[1], out[2], 0.5);
        const h03 = edgeLens[3] / 2;
        const h12 = edgeLens[1] / 2;
        out[0] = { x: m03.x - dir.x * h03, y: m03.y - dir.y * h03 };
        out[3] = { x: m03.x + dir.x * h03, y: m03.y + dir.y * h03 };
        out[1] = { x: m12.x - dir.x * h12, y: m12.y - dir.y * h12 };
        out[2] = { x: m12.x + dir.x * h12, y: m12.y + dir.y * h12 };
      }
      return { kind: 'trapezoid', label: '梯形', vertices: out };
    }

    return { kind: 'quad', label: '四边形', vertices: verts.map((p) => ({ x: p.x, y: p.y })) };
  }

  function fitQuad(pts, bbox) {
    if (!isRoughlyClosed(pts, bbox)) return null;
    const loop = extractClosedLoopPoints(pts, bbox);
    const verts = findPolygonVertices(loop, 4, bbox);
    if (!verts) return null;
    const ev = evaluatePolygonFit(loop, verts, bbox);
    if (!ev || ev.normRms > 0.086 || ev.normMax > 0.24) return null;

    const reg = regularizeQuad(verts, ev.angles, ev.edgeLens);
    const v = reg.vertices;
    const cx = (v[0].x + v[1].x + v[2].x + v[3].x) / 4;
    const cy = (v[0].y + v[1].y + v[2].y + v[3].y) / 4;
    return {
      kind: reg.kind,
      label: reg.label,
      vertices: v,
      dashed: false,
      error: ev.normRms,
      anchors: [
        ...v.map((p) => ({ x: p.x, y: p.y, kind: 'vertex' })),
        { x: cx, y: cy, kind: 'center' },
      ],
    };
  }

  function fitArc(pts, bbox) {
    if (pts.length < 5 || isRoughlyClosed(pts, bbox)) return null;
    const start = pts[0];
    const end = pts[pts.length - 1];
    const chord = dist(start, end);
    const pathLen = polylineLength(pts);
    if (chord < 20 || pathLen < 34) return null;
    // 需要明显弯曲（弦弧比大于 1.07）
    if (pathLen / chord < 1.07 || pathLen / chord > 3.2) return null;

    const mid = pts[Math.floor(pts.length / 2)];
    // 三点定圆
    const ax = start.x;
    const ay = start.y;
    const bx = mid.x;
    const by = mid.y;
    const cx = end.x;
    const cy = end.y;
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-3) return null;

    const a2 = ax * ax + ay * ay;
    const b2 = bx * bx + by * by;
    const c2 = cx * cx + cy * cy;
    const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    const r = Math.hypot(ax - ux, ay - uy);
    if (!Number.isFinite(r) || r < 14 || r > bbox.maxDim * 4) return null;

    // 校验弧上所有点到圆周的距离
    let sumSq = 0;
    let maxErr = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const e = Math.abs(Math.hypot(pts[i].x - ux, pts[i].y - uy) - r);
      sumSq += e * e;
      if (e > maxErr) maxErr = e;
    }
    const rms = Math.sqrt(sumSq / pts.length);
    if (rms > Math.max(5.5, r * 0.075) || maxErr > Math.max(12, r * 0.16)) return null;

    // 计算扫过角度与方向
    let swept = 0;
    for (let i = 1; i < pts.length; i += 1) {
      const a0 = Math.atan2(pts[i - 1].y - uy, pts[i - 1].x - ux);
      const a1 = Math.atan2(pts[i].y - uy, pts[i].x - ux);
      swept += normalizeAngle(a1 - a0);
    }
    if (Math.abs(swept) < 35 * DEG || Math.abs(swept) > 295 * DEG) return null;

    const startAngle = Math.atan2(start.y - uy, start.x - ux);
    return {
      kind: 'arc',
      label: '圆弧',
      cx: ux,
      cy: uy,
      r,
      startAngle,
      sweepAngle: swept,
      dashed: false,
      error: rms / Math.max(24, r),
      anchors: [
        { x: ux, y: uy, kind: 'center' },
        { x: ux + Math.cos(startAngle) * r, y: uy + Math.sin(startAngle) * r, kind: 'endpoint' },
        { x: ux + Math.cos(startAngle + swept) * r, y: uy + Math.sin(startAngle + swept) * r, kind: 'endpoint' },
      ],
    };
  }

  /**
   * 综合图形识别入口（Draw & Hold）
   * @param {Array<{x:number,y:number}>} rawScreenPoints 屏幕像素坐标点列
   * @param {Object} [options]
   */
  function recognizeShape(rawScreenPoints, options = {}) {
    const minDimPx = Number(options.minDimPx) || 28;
    if (!Array.isArray(rawScreenPoints) || rawScreenPoints.length < 2) return null;

    const pts = trimStationaryTail(rawScreenPoints, 4.5);
    const bbox = bboxOfPoints(pts);
    if (bbox.maxDim < minDimPx) return null;

    // 1. 优先直线（非闭合、最干净）
    const line = fitLine(pts, bbox);
    if (line) return line;

    // 2. 一笔画箭头
    const arrow = fitArrow(pts, bbox);
    if (arrow) return arrow;

    // 3. 闭合几何体：同时评估 圆/椭圆、三角形、四边形，按归一化拟合误差择优
    if (isRoughlyClosed(pts, bbox)) {
      const candidates = [];
      const ell = fitCircleOrEllipse(pts, bbox);
      const tri = fitTriangle(pts, bbox);
      const quad = fitQuad(pts, bbox);
      if (tri) candidates.push(tri);
      if (quad) candidates.push(quad);
      if (ell) candidates.push(ell);
      if (!candidates.length) return null;

      // 稍微给三角形/四边形的清晰折角一点辨别权重：只有当误差显著优于圆/椭圆或接近时胜出
      candidates.sort((a, b) => {
        const bias = (c) => {
          if (c.kind === 'triangle') return -0.004;
          if (c.kind === 'rect' || c.kind === 'parallelogram' || c.kind === 'diamond' || c.kind === 'trapezoid') return -0.002;
          return 0;
        };
        return (a.error + bias(a)) - (b.error + bias(b));
      });
      return candidates[0];
    }

    // 4. 非闭合圆弧
    const arc = fitArc(pts, bbox);
    if (arc) return arc;

    return null;
  }

  // =========================== 规整后不抬笔微调 ===========================

  function cloneShape(shape) {
    if (!shape) return null;
    const copy = { ...shape };
    if (shape.start) copy.start = { ...shape.start };
    if (shape.end) copy.end = { ...shape.end };
    if (shape.origin) copy.origin = { ...shape.origin };
    if (Array.isArray(shape.angles)) copy.angles = shape.angles.slice();
    if (Array.isArray(shape.vertices)) copy.vertices = shape.vertices.map((p) => ({ ...p }));
    if (Array.isArray(shape.anchors)) copy.anchors = shape.anchors.map((a) => ({ ...a }));
    return copy;
  }

  function inscribedPolygonVertices(shape) {
    if (!shape || shape.kind !== 'inscribedPolygon' || !Array.isArray(shape.angles)) return [];
    const cx = Number(shape.cx) || 0;
    const cy = Number(shape.cy) || 0;
    const r = Math.max(4, Number(shape.r) || 0);
    return shape.angles.map((a) => ({
      x: cx + Math.cos(a) * r,
      y: cy + Math.sin(a) * r,
      angle: a,
    }));
  }

  function recomputeAnchors(shape) {
    if (!shape) return shape;
    if (shape.kind === 'inscribedPolygon' && Array.isArray(shape.angles) && shape.angles.length >= 3) {
      const verts = inscribedPolygonVertices(shape);
      shape.vertices = verts.map((v) => ({ x: v.x, y: v.y }));
      shape.anchors = [
        { x: shape.cx, y: shape.cy, kind: 'center' },
        ...verts.map((v) => ({ x: v.x, y: v.y, kind: 'vertex' })),
      ];
      return shape;
    }
    if (shape.kind === 'line') {
      const mid = lerpPt(shape.start, shape.end, 0.5);
      shape.anchors = [
        { x: shape.start.x, y: shape.start.y, kind: 'endpoint' },
        { x: mid.x, y: mid.y, kind: 'midpoint' },
        { x: shape.end.x, y: shape.end.y, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'arrow') {
      shape.anchors = [
        { x: shape.start.x, y: shape.start.y, kind: 'endpoint' },
        { x: shape.end.x, y: shape.end.y, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'circle' || shape.kind === 'ellipse') {
      const c = Math.cos(shape.rotation || 0);
      const s = Math.sin(shape.rotation || 0);
      shape.anchors = [
        { x: shape.cx, y: shape.cy, kind: 'center' },
        { x: shape.cx + shape.rx * c, y: shape.cy + shape.rx * s, kind: 'cardinal' },
        { x: shape.cx - shape.rx * c, y: shape.cy - shape.rx * s, kind: 'cardinal' },
        { x: shape.cx - shape.ry * s, y: shape.cy + shape.ry * c, kind: 'cardinal' },
        { x: shape.cx + shape.ry * s, y: shape.cy - shape.ry * c, kind: 'cardinal' },
      ];
    } else if (Array.isArray(shape.vertices) && shape.vertices.length) {
      let cx = 0;
      let cy = 0;
      for (const v of shape.vertices) {
        cx += v.x;
        cy += v.y;
      }
      cx /= shape.vertices.length;
      cy /= shape.vertices.length;
      shape.anchors = [
        ...shape.vertices.map((v) => ({ x: v.x, y: v.y, kind: 'vertex' })),
        { x: cx, y: cy, kind: 'center' },
      ];
    } else if (shape.kind === 'arc') {
      const endAng = shape.startAngle + shape.sweepAngle;
      shape.anchors = [
        { x: shape.cx, y: shape.cy, kind: 'center' },
        { x: shape.cx + Math.cos(shape.startAngle) * shape.r, y: shape.cy + Math.sin(shape.startAngle) * shape.r, kind: 'endpoint' },
        { x: shape.cx + Math.cos(endAng) * shape.r, y: shape.cy + Math.sin(endAng) * shape.r, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'axes') {
      shape.anchors = [
        { x: shape.origin.x, y: shape.origin.y, kind: 'center' },
      ];
    }
    return shape;
  }

  /**
   * 停顿触发规整后，笔尖不抬起继续拖动时的实时微调
   */
  function adjustShapeWithPointer(baseShape, anchorScreenPt, curScreenPt, options = {}) {
    if (!baseShape || !curScreenPt) return baseShape;
    const next = cloneShape(baseShape);
    const shiftHeld = Boolean(options.shiftHeld);

    if (next.kind === 'line' || next.kind === 'arrow') {
      const snapped = snapSegmentAngle(next.start, curScreenPt, {
        forceStepDeg: shiftHeld ? 15 : null,
        softOrthoDeg: 5,
        softDiagDeg: 3.5,
      });
      next.start = snapped.start;
      next.end = snapped.end;
      if (next.kind === 'arrow') {
        const len = dist(next.start, next.end);
        next.headSize = Math.max(10, Math.min(26, len * 0.22));
      }
      return recomputeAnchors(next);
    }

    if (next.kind === 'circle') {
      const newR = Math.max(10, dist({ x: next.cx, y: next.cy }, curScreenPt));
      next.rx = newR;
      next.ry = newR;
      return recomputeAnchors(next);
    }

    if (next.kind === 'ellipse') {
      const baseDist = Math.max(12, dist({ x: next.cx, y: next.cy }, anchorScreenPt || curScreenPt));
      const curDist = Math.max(10, dist({ x: next.cx, y: next.cy }, curScreenPt));
      const scale = Math.max(0.25, Math.min(4, curDist / baseDist));
      const a0 = Math.atan2((anchorScreenPt || curScreenPt).y - next.cy, (anchorScreenPt || curScreenPt).x - next.cx);
      const a1 = Math.atan2(curScreenPt.y - next.cy, curScreenPt.x - next.cx);
      const rawRot = (baseShape.rotation || 0) + normalizeAngle(a1 - a0);
      next.rx = Math.max(8, baseShape.rx * scale);
      next.ry = Math.max(6, baseShape.ry * scale);
      next.rotation = shiftHeld ? Math.round(rawRot / (15 * DEG)) * (15 * DEG) : snapAngleRad(rawRot, 90, 5);
      return recomputeAnchors(next);
    }

    if (Array.isArray(next.vertices) && next.vertices.length >= 3) {
      let cx = 0;
      let cy = 0;
      for (const v of baseShape.vertices) {
        cx += v.x;
        cy += v.y;
      }
      cx /= baseShape.vertices.length;
      cy /= baseShape.vertices.length;
      const ref = anchorScreenPt || curScreenPt;
      const baseDist = Math.max(14, Math.hypot(ref.x - cx, ref.y - cy));
      const curDist = Math.max(12, Math.hypot(curScreenPt.x - cx, curScreenPt.y - cy));
      const scale = Math.max(0.25, Math.min(4, curDist / baseDist));
      const a0 = Math.atan2(ref.y - cy, ref.x - cx);
      const a1 = Math.atan2(curScreenPt.y - cy, curScreenPt.x - cx);
      let deltaA = normalizeAngle(a1 - a0);
      if (shiftHeld) deltaA = Math.round(deltaA / (15 * DEG)) * (15 * DEG);
      else if (Math.abs(deltaA) < 4 * DEG) deltaA = 0;
      const cosA = Math.cos(deltaA);
      const sinA = Math.sin(deltaA);
      next.vertices = baseShape.vertices.map((v) => {
        const dx = (v.x - cx) * scale;
        const dy = (v.y - cy) * scale;
        return {
          x: cx + dx * cosA - dy * sinA,
          y: cy + dx * sinA + dy * cosA,
        };
      });
      return recomputeAnchors(next);
    }

    if (next.kind === 'arc') {
      const curAng = Math.atan2(curScreenPt.y - next.cy, curScreenPt.x - next.cx);
      let sweep = normalizeAngle(curAng - next.startAngle);
      if (baseShape.sweepAngle >= 0 && sweep < 0) sweep += TAU;
      if (baseShape.sweepAngle < 0 && sweep > 0) sweep -= TAU;
      next.sweepAngle = sweep;
      next.r = Math.max(12, dist({ x: next.cx, y: next.cy }, curScreenPt));
      return recomputeAnchors(next);
    }

    return next;
  }

  // =========================== OneNote 乱划擦除 ===========================

  /**
   * 检测用户是否执行了 OneNote 风格“涂抹/乱划擦除”（左右、上下、斜向均支持）
   * @param {Array<{x:number,y:number}>} rawScreenPoints 单笔屏幕点列
   * @param {Object} [options]
   */
  function detectScratchEraseGesture(rawScreenPoints, options = {}) {
    const durationMs = Number(options.durationMs || 0);
    if (!Array.isArray(rawScreenPoints) || rawScreenPoints.length < 8) {
      return { detected: false, reason: 'too_few_points' };
    }
    if (durationMs > 4200) {
      return { detected: false, reason: 'too_slow' };
    }

    const bbox = bboxOfPoints(rawScreenPoints);
    const pathLen = polylineLength(rawScreenPoints);
    if (pathLen < 68 || bbox.maxDim < 18 || bbox.maxDim > 720) {
      return { detected: false, reason: 'size_out_of_range' };
    }

    const step = Math.max(4, Math.min(8, bbox.maxDim / 18));
    const sampled = resamplePolyline(rawScreenPoints, step);
    const simp = simplifyRDP(sampled, Math.max(3.5, step * 0.72));
    if (simp.length < 5) {
      return { detected: false, reason: 'too_simple' };
    }

    // 统计明显方向折返（夹角 >= 118°，即点积 <= -0.47）
    let reversals = 0;
    const reversalAngles = [];
    const segs = [];
    for (let i = 1; i < simp.length; i += 1) {
      const dx = simp[i].x - simp[i - 1].x;
      const dy = simp[i].y - simp[i - 1].y;
      const len = Math.hypot(dx, dy);
      if (len >= 6) {
        segs.push({ a: simp[i - 1], b: simp[i], dx, dy, len });
      }
    }
    if (segs.length < 4) {
      return { detected: false, reason: 'too_few_sweeps' };
    }

    for (let i = 1; i < segs.length; i += 1) {
      const prev = segs[i - 1];
      const cur = segs[i];
      const ang = angleBetweenVectors({ x: prev.dx, y: prev.dy }, { x: cur.dx, y: cur.dy }) / DEG;
      if (ang >= 118) {
        reversals += 1;
        reversalAngles.push(ang);
      }
    }

    const density = pathLen / Math.max(1, bbox.diag);

    // 检查自交次数（来回涂抹常常自交，而普通字母 M/W/Z 与连笔汉字很少密集自交）
    let selfIntersections = 0;
    for (let i = 0; i < segs.length; i += 1) {
      for (let j = i + 2; j < segs.length; j += 1) {
        if (segmentsIntersect(segs[i].a, segs[i].b, segs[j].a, segs[j].b)) {
          selfIntersections += 1;
        }
      }
    }

    reversalAngles.sort((a, b) => a - b);
    const medianAngle = reversalAngles.length
      ? reversalAngles[Math.floor(reversalAngles.length / 2)]
      : 0;

    // 多重保险判定（#79 防连笔汉字误擦）：
    //  - 4 次以上急折返且高往返密度（>= 2.3）
    //  - 或 3 次以上急折返 + 极高密度（>= 2.95）+ 明显急折（>= 132°）或自交
    //  - 或 3 次以上非常尖锐的折返（>= 148°）且（密度 >= 2.5 或自交 >= 1）
    const strongScribble =
      (reversals >= 4 && density >= 2.25) ||
      (reversals >= 3 && density >= 2.95 && (medianAngle >= 132 || selfIntersections >= 1)) ||
      (reversals >= 3 && medianAngle >= 148 && (density >= 2.5 || selfIntersections >= 1));

    if (!strongScribble) {
      return {
        detected: false,
        reason: 'not_scribble_enough',
        reversals,
        density,
        selfIntersections,
        medianAngle,
      };
    }

    // 防止写波浪下划线（很长很扁，如 `~~~~~~~~` 宽 320px 高 10px）误擦：
    const netDisp = dist(rawScreenPoints[0], rawScreenPoints[rawScreenPoints.length - 1]);
    if (netDisp > pathLen * 0.42 && selfIntersections === 0 && reversals < 5) {
      return {
        detected: false,
        reason: 'progressive_wave',
        reversals,
        density,
        netDisp,
      };
    }

    // 裁掉首尾引笔/收笔尾巴，只保留密集涂抹核心区的采样点，避免甩尾扫过邻近字或坐标轴误删
    const trimCount = Math.min(Math.floor(sampled.length * 0.14), 5);
    const corePoints = sampled.length > trimCount * 2 + 4
      ? sampled.slice(trimCount, sampled.length - trimCount)
      : sampled;
    const coreBBox = bboxOfPoints(corePoints);

    return {
      detected: true,
      bbox,
      coreBBox,
      reversals,
      density,
      selfIntersections,
      medianAngle,
      hitPoints: corePoints,
    };
  }

  // =========================== 路径分段与虚线生成 ===========================

  /**
   * 将任意折线按等长实段+间隙切分成虚线段
   */
  function dashPolyline(points, dashLen, gapLen) {
    if (!Array.isArray(points) || points.length < 2) return [];
    const safeDash = Math.max(2, Number(dashLen) || 10);
    const safeGap = Math.max(2, Number(gapLen) || 7);
    const segments = [];
    let drawing = true;
    let remaining = safeDash;
    let currentSeg = [{ x: points[0].x, y: points[0].y }];

    for (let i = 1; i < points.length; i += 1) {
      let a = points[i - 1];
      const b = points[i];
      let segLen = dist(a, b);
      while (segLen > 1e-6) {
        if (segLen >= remaining) {
          const t = remaining / segLen;
          const mid = lerpPt(a, b, t);
          if (drawing) {
            currentSeg.push(mid);
            if (currentSeg.length >= 2) segments.push(currentSeg);
            currentSeg = [];
          } else {
            currentSeg = [mid];
          }
          a = mid;
          segLen = dist(a, b);
          drawing = !drawing;
          remaining = drawing ? safeDash : safeGap;
        } else {
          if (drawing) currentSeg.push({ x: b.x, y: b.y });
          remaining -= segLen;
          segLen = 0;
        }
      }
    }
    if (drawing && currentSeg.length >= 2) {
      segments.push(currentSeg);
    }
    return segments;
  }

  function sampleEllipsePoints(cx, cy, rx, ry, rotation, startAng, endAng, steps = 48) {
    const out = [];
    const cosR = Math.cos(rotation || 0);
    const sinR = Math.sin(rotation || 0);
    const n = Math.max(8, steps);
    for (let i = 0; i <= n; i += 1) {
      const t = startAng + ((endAng - startAng) * i) / n;
      const lx = Math.cos(t) * rx;
      const ly = Math.sin(t) * ry;
      out.push({
        x: cx + lx * cosR - ly * sinR,
        y: cy + lx * sinR + ly * cosR,
      });
    }
    return out;
  }

  function buildArrowHeadSegments(start, end, headSize) {
    const len = dist(start, end);
    if (len <= 1e-6) return [];
    const size = Math.max(8, Math.min(headSize || 16, len * 0.42));
    const ang = Math.atan2(end.y - start.y, end.x - start.x);
    const spread = 28 * DEG;
    const left = {
      x: end.x - Math.cos(ang - spread) * size,
      y: end.y - Math.sin(ang - spread) * size,
    };
    const right = {
      x: end.x - Math.cos(ang + spread) * size,
      y: end.y - Math.sin(ang + spread) * size,
    };
    return [[left, { ...end }, right]];
  }

  /**
   * 将规范图形转换为若干段折线（屏幕或画布坐标系通用）
   * @returns {Array<{ points: Array<{x:number,y:number}>, closed?: boolean }>}
   */
  function buildShapeSubpaths(shape, { dashLen = 12, gapLen = 8 } = {}) {
    if (!shape) return [];
    const isDashed = Boolean(shape.dashed);
    const emit = (pts, { closed = false, forceSolid = false, forceDashed = false } = {}) => {
      if (!pts || pts.length < 2) return [];
      const fullPts = closed ? pts.concat([pts[0]]) : pts;
      const useDash = forceDashed || (isDashed && !forceSolid);
      if (!useDash) {
        return [{ points: fullPts, closed }];
      }
      return dashPolyline(fullPts, dashLen, gapLen).map((seg) => ({ points: seg, closed: false }));
    };

    if (shape.kind === 'line') {
      return emit([shape.start, shape.end]);
    }

    if (shape.kind === 'arrow') {
      const shaft = emit([shape.start, shape.end]);
      const heads = buildArrowHeadSegments(shape.start, shape.end, shape.headSize);
      return shaft.concat(heads.map((h) => ({ points: h, closed: false })));
    }

    if (shape.kind === 'circle' || shape.kind === 'ellipse') {
      if (shape.dashedBackHalf) {
        // 前半弧实线 (0 -> PI)，后半弧虚线 (PI -> 2PI) —— 立体几何圆柱/圆锥底面
        const front = sampleEllipsePoints(shape.cx, shape.cy, shape.rx, shape.ry, shape.rotation || 0, 0, Math.PI, 32);
        const back = sampleEllipsePoints(shape.cx, shape.cy, shape.rx, shape.ry, shape.rotation || 0, Math.PI, TAU, 32);
        return emit(front, { forceSolid: true }).concat(emit(back, { forceDashed: true }));
      }
      const ring = sampleEllipsePoints(shape.cx, shape.cy, shape.rx, shape.ry, shape.rotation || 0, 0, TAU, 56);
      return emit(ring, { closed: false });
    }

    if (shape.kind === 'arc') {
      const steps = Math.max(14, Math.ceil((Math.abs(shape.sweepAngle) / TAU) * 56));
      const arcPts = sampleEllipsePoints(
        shape.cx,
        shape.cy,
        shape.r,
        shape.r,
        0,
        shape.startAngle,
        shape.startAngle + shape.sweepAngle,
        steps,
      );
      return emit(arcPts);
    }

    if (shape.kind === 'axes') {
      // 标准二维直角坐标系（带箭头与短刻度）
      const o = shape.origin;
      const xLeft = { x: shape.minX, y: o.y };
      const xRight = { x: shape.maxX, y: o.y };
      const yBottom = { x: o.x, y: shape.maxY };
      const yTop = { x: o.x, y: shape.minY };
      const head = Math.max(9, Math.min(16, Math.min(shape.maxX - shape.minX, shape.maxY - shape.minY) * 0.08));
      const tick = Math.max(3.5, head * 0.34);
      const tickStep = Math.max(24, Math.min(48, Math.round(Math.min(shape.maxX - shape.minX, shape.maxY - shape.minY) / 6)));
      const out = [
        ...emit([xLeft, xRight], { forceSolid: true }),
        ...buildArrowHeadSegments(xLeft, xRight, head).map((h) => ({ points: h, closed: false })),
        ...emit([yBottom, yTop], { forceSolid: true }),
        ...buildArrowHeadSegments(yBottom, yTop, head).map((h) => ({ points: h, closed: false })),
      ];
      for (let x = o.x + tickStep; x < shape.maxX - head * 1.4; x += tickStep) {
        out.push({ points: [{ x, y: o.y - tick }, { x, y: o.y + tick }], closed: false });
      }
      for (let x = o.x - tickStep; x > shape.minX + tick * 2; x -= tickStep) {
        out.push({ points: [{ x, y: o.y - tick }, { x, y: o.y + tick }], closed: false });
      }
      for (let y = o.y - tickStep; y > shape.minY + head * 1.4; y -= tickStep) {
        out.push({ points: [{ x: o.x - tick, y }, { x: o.x + tick, y }], closed: false });
      }
      for (let y = o.y + tickStep; y < shape.maxY - tick * 2; y += tickStep) {
        out.push({ points: [{ x: o.x - tick, y }, { x: o.x + tick, y }], closed: false });
      }
      return out;
    }

    if (shape.kind === 'inscribedPolygon' && Array.isArray(shape.angles) && shape.angles.length >= 3) {
      const verts = inscribedPolygonVertices(shape);
      return emit(verts, { closed: true });
    }

    if (Array.isArray(shape.vertices) && shape.vertices.length >= 2) {
      return emit(shape.vertices, { closed: true });
    }

    return [];
  }

  /**
   * 将屏幕坐标或画布坐标下的 subpaths 构造成原生 js-draw Stroke 对象
   */
  function buildJsDrawStrokeFromSubpaths(jd, viewport, subpaths, { color, widthCanvas, isScreenSpace = true } = {}) {
    if (!jd || !jd.Path || !jd.Stroke || !jd.Vec2 || !jd.pathToRenderable) return null;
    if (!Array.isArray(subpaths) || !subpaths.length) return null;
    const parts = [];
    const safeWidth = Math.max(0.5, Number(widthCanvas) || 2);
    const style = {
      fill: jd.Color4.transparent,
      stroke: {
        width: safeWidth,
        color,
      },
    };
    const toCanvasVec = (p) => {
      const v = jd.Vec2.of(p.x, p.y);
      const cv = isScreenSpace && viewport ? viewport.screenToCanvas(v) : v;
      return viewport ? viewport.roundPoint(cv) : cv;
    };

    for (let i = 0; i < subpaths.length; i += 1) {
      const pts = subpaths[i].points;
      if (!pts || pts.length < 2) continue;
      const startVec = toCanvasVec(pts[0]);
      const commands = [];
      for (let j = 1; j < pts.length; j += 1) {
        commands.push({
          kind: jd.PathCommandType.LineTo,
          point: toCanvasVec(pts[j]),
        });
      }
      const path = new jd.Path(startVec, commands);
      parts.push(jd.pathToRenderable(path, style));
    }
    if (!parts.length) return null;
    return new jd.Stroke(parts);
  }

  /**
   * 将任意已有自由手绘折线转为虚线 Stroke（用于“虚线笔自由书写”或“套索一键变虚线”）
   */
  function buildDashedFreehandStroke(jd, viewport, screenPoints, { color, widthCanvas, dashPx = 12, gapPx = 8 } = {}) {
    if (!Array.isArray(screenPoints) || screenPoints.length < 2) return null;
    const smooth = simplifyRDP(resamplePolyline(screenPoints, 3), 1.4);
    const segs = dashPolyline(smooth, dashPx, gapPx).map((s) => ({ points: s, closed: false }));
    return buildJsDrawStrokeFromSubpaths(jd, viewport, segs, { color, widthCanvas, isScreenSpace: true });
  }

  // =========================== 磁吸锚点 ===========================

  function findNearestAnchor(screenPt, screenAnchors, thresholdPx = 14) {
    if (!screenPt || !Array.isArray(screenAnchors) || !screenAnchors.length) return null;
    let best = null;
    let bestD = thresholdPx;
    for (let i = 0; i < screenAnchors.length; i += 1) {
      const a = screenAnchors[i];
      const d = dist(screenPt, a);
      if (d <= bestD) {
        bestD = d;
        best = { x: a.x, y: a.y, kind: a.kind || 'anchor', dist: d };
      }
    }
    return best;
  }

  // =========================== 虚拟数学直尺 ===========================

  function snapRulerAngleDeg(deg, toleranceDeg = 4) {
    const targets = [0, 15, 30, 45, 60, 90, 120, 135, 150, 180, -15, -30, -45, -60, -90, -120, -135, -150, -180];
    const norm = ((deg + 180) % 360 + 360) % 360 - 180;
    for (let i = 0; i < targets.length; i += 1) {
      if (Math.abs(norm - targets[i]) <= toleranceDeg) {
        return targets[i] === -180 ? 180 : targets[i];
      }
    }
    return Math.round(norm * 2) / 2;
  }

  /**
   * 计算屏幕点到直尺两条书写边缘的投影；若在吸附带内则返回投影后的精确坐标
   */
  function projectPointOntoRulerEdge(screenPt, ruler, { snapBandPx = 28, paddingPx = 12, forceEdge = null } = {}) {
    if (!ruler || !ruler.visible || !screenPt) return null;
    const rad = (ruler.angleDeg || 0) * DEG;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const nx = -uy;
    const ny = ux;
    const dx = screenPt.x - ruler.cx;
    const dy = screenPt.y - ruler.cy;
    const along = dx * ux + dy * uy;
    const across = dx * nx + dy * ny;
    const halfLen = (ruler.length || 480) / 2;
    const halfH = (ruler.height || 58) / 2;

    if (Math.abs(along) > halfLen + paddingPx) return null;

    // 优先吸附到指定边（起笔锁边）或较近的那一条边（上边 = -halfH，下边 = +halfH）
    let edgeSign;
    if (forceEdge === 'top') {
      edgeSign = -1;
    } else if (forceEdge === 'bottom') {
      edgeSign = 1;
    } else {
      const distTop = Math.abs(across - (-halfH));
      const distBot = Math.abs(across - halfH);
      edgeSign = distTop <= distBot ? -1 : 1;
      if (Math.min(distTop, distBot) > snapBandPx) return null;
    }

    const clampedAlong = Math.max(-halfLen, Math.min(halfLen, along));
    const edgeAcross = edgeSign * (halfH + 1.5);
    return {
      x: ruler.cx + clampedAlong * ux + edgeAcross * nx,
      y: ruler.cy + clampedAlong * uy + edgeAcross * ny,
      edge: edgeSign < 0 ? 'top' : 'bottom',
      alongPx: clampedAlong,
    };
  }

  /**
   * 从直接图形工具的两个拖曳端点生成三角形 / 直角坐标系规范图形
   */
  function buildDirectShape(shapeType, startPt, endPt, { dashed = false, shiftHeld = false } = {}) {
    if (!startPt || !endPt) return null;
    if (shapeType === 'triangle') {
      const minX = Math.min(startPt.x, endPt.x);
      const maxX = Math.max(startPt.x, endPt.x);
      const minY = Math.min(startPt.y, endPt.y);
      const maxY = Math.max(startPt.y, endPt.y);
      const w = maxX - minX;
      let h = maxY - minY;
      if (w < 4 || h < 4) return null;
      if (shiftHeld) {
        // 按住 Shift 绘等边三角形
        h = (Math.sqrt(3) / 2) * w;
      }
      const top = { x: (minX + maxX) / 2, y: minY };
      const bl = { x: minX, y: minY + h };
      const br = { x: maxX, y: minY + h };
      return recomputeAnchors({
        kind: 'triangle',
        label: shiftHeld ? '等边三角形' : '三角形',
        vertices: [top, br, bl],
        dashed,
      });
    }

    if (shapeType === 'axes') {
      const minX = Math.min(startPt.x, endPt.x);
      const maxX = Math.max(startPt.x, endPt.x);
      const minY = Math.min(startPt.y, endPt.y);
      const maxY = Math.max(startPt.y, endPt.y);
      if (maxX - minX < 20 || maxY - minY < 20) return null;
      const origin = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
      return recomputeAnchors({
        kind: 'axes',
        label: '直角坐标系',
        minX,
        maxX,
        minY,
        maxY,
        origin,
        dashed: false,
      });
    }

    return null;
  }

  /**
   * 检测两条箭头直线是否近似垂直并相交（含十字交叉、T 型与第一象限 L 型），
   * 命中时返回原点位置与可直接生成的直角坐标系几何结构（坐标系与输入点在同一坐标空间）。
   */
  function detectPerpendicularAxesFromArrows(
    arrowA,
    arrowB,
    { minLenPx = 45, maxAngleErrDeg = 12, maxGapPx = 30, lCornerSnapPx = 18, scale = 1 } = {},
  ) {
    if (!arrowA || !arrowB) return null;
    if (arrowA.kind !== 'arrow' || arrowB.kind !== 'arrow') return null;
    if (!arrowA.start || !arrowA.end || !arrowB.start || !arrowB.end) return null;

    const s = Math.max(0.05, Number(scale) || 1);
    const vax = arrowA.end.x - arrowA.start.x;
    const vay = arrowA.end.y - arrowA.start.y;
    const vbx = arrowB.end.x - arrowB.start.x;
    const vby = arrowB.end.y - arrowB.start.y;
    const lenA = Math.hypot(vax, vay);
    const lenB = Math.hypot(vbx, vby);
    if (lenA * s < minLenPx || lenB * s < minLenPx) return null;

    const uax = vax / lenA;
    const uay = vay / lenA;
    const ubx = vbx / lenB;
    const uby = vby / lenB;
    const dot = Math.max(-1, Math.min(1, uax * ubx + uay * uby));
    const angleErrDeg = Math.abs(90 - (Math.acos(Math.abs(dot)) / DEG));
    if (angleErrDeg > maxAngleErrDeg) return null;

    const det = vax * vby - vay * vbx;
    if (Math.abs(det) < 1e-6) return null;
    const dx = arrowB.start.x - arrowA.start.x;
    const dy = arrowB.start.y - arrowA.start.y;
    const t = (dx * vby - dy * vbx) / det;
    const origin = {
      x: arrowA.start.x + vax * t,
      y: arrowA.start.y + vay * t,
    };
    if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null;

    const distA = pointToSegmentDist(origin, arrowA.start, arrowA.end);
    const distB = pointToSegmentDist(origin, arrowB.start, arrowB.end);
    const gapPx = Math.max(distA, distB) * s;
    if (gapPx > maxGapPx) return null;

    const isAHoriz = Math.abs(uax) >= Math.abs(ubx);
    const xArrow = isAHoriz ? arrowA : arrowB;
    const yArrow = isAHoriz ? arrowB : arrowA;

    const xvx = xArrow.end.x - xArrow.start.x;
    const xvy = xArrow.end.y - xArrow.start.y;
    const xLen = Math.max(1e-6, Math.hypot(xvx, xvy));
    let xux = xvx / xLen;
    let xuy = xvy / xLen;
    if (xux < 0) {
      xux = -xux;
      xuy = -xuy;
    }
    const xp0 = (xArrow.start.x - origin.x) * xux + (xArrow.start.y - origin.y) * xuy;
    const xp1 = (xArrow.end.x - origin.x) * xux + (xArrow.end.y - origin.y) * xuy;
    let negX = Math.max(0, -Math.min(xp0, xp1));
    let posX = Math.max(0, Math.max(xp0, xp1));

    const yvx = yArrow.end.x - yArrow.start.x;
    const yvy = yArrow.end.y - yArrow.start.y;
    const yLen = Math.max(1e-6, Math.hypot(yvx, yvy));
    let yux = yvx / yLen;
    let yuy = yvy / yLen;
    // 屏幕/画布坐标系中向上为 -y，将正方向统一对齐到上方
    if (yuy > 0) {
      yux = -yux;
      yuy = -yuy;
    }
    const yp0 = (yArrow.start.x - origin.x) * yux + (yArrow.start.y - origin.y) * yuy;
    const yp1 = (yArrow.end.x - origin.x) * yux + (yArrow.end.y - origin.y) * yuy;
    let negY = Math.max(0, -Math.min(yp0, yp1));
    let posY = Math.max(0, Math.max(yp0, yp1));

    const lSnap = lCornerSnapPx / s;
    const minMainArm = 45 / s;
    const minPosArm = 28 / s;
    if (negX > 0 && negX < lSnap && posX >= minMainArm) negX = 0;
    if (negY > 0 && negY < lSnap && posY >= minMainArm) negY = 0;
    if (posX < minPosArm) posX = Math.max(minPosArm, negX * 0.35);
    if (posY < minPosArm) posY = Math.max(minPosArm, negY * 0.35);

    const minX = origin.x - negX;
    const maxX = origin.x + posX;
    const minY = origin.y - posY;
    const maxY = origin.y + negY;
    if ((maxX - minX) * s < minLenPx || (maxY - minY) * s < minLenPx) return null;

    return {
      origin,
      angleErrDeg,
      gapPx,
      axesShape: recomputeAnchors({
        kind: 'axes',
        label: '直角坐标系',
        minX,
        maxX,
        minY,
        maxY,
        origin: { x: origin.x, y: origin.y },
        dashed: false,
      }),
    };
  }

  // =========================== 数位板低延迟与压感曲线（高漫 / Wacom / 绘王等） ===========================

  const STYLUS_PRESSURE_PRESETS = Object.freeze({
    soft: Object.freeze({ label: '轻柔', minScale: 0.22, maxScale: 1.38, gamma: 0.68 }),
    standard: Object.freeze({ label: '标准', minScale: 0.16, maxScale: 1.48, gamma: 0.88 }),
    firm: Object.freeze({ label: '锋利', minScale: 0.10, maxScale: 1.72, gamma: 1.18 }),
  });

  // 即使开启防抖，也用高刚度低惯量弹簧，避免高漫等 266Hz 数位板出现橡皮筋拖尾延迟
  const LOW_LAG_STABILIZER_OPTIONS = Object.freeze({
    mass: 0.14,
    springConstant: 420,
    frictionCoefficient: 0.55,
    maxPointDist: 6,
    inertiaFraction: 0.35,
    velocityDecayFactor: 0.22,
  });

  /**
   * 将数位笔硬件压感（0..1）或可选笔速（px/ms）映射为 js-draw 笔触宽度系数。
   * 规避 js-draw 内置 Math.max(pressure, 0.3) 把轻压 30% 区间拉平、正常书写粗细变化不足 1px 的问题。
   */
  function computeStylusWidthFactor(rawPressure, opts = {}) {
    const {
      curve = 'standard',
      useVelocity = false,
      velocityPxPerMs = 0,
      pressureEnabled = true,
      nib = 'fountain',
      calibratedMin = null,
      calibratedMax = null,
    } = opts;
    if (!pressureEnabled) return 0.5;
    const preset = STYLUS_PRESSURE_PRESETS[curve] || STYLUS_PRESSURE_PRESETS.standard;
    let effectivePressure;
    if (useVelocity) {
      const v = Math.max(0, Math.min(3.5, Number(velocityPxPerMs) || 0));
      effectivePressure = Math.max(0.08, Math.min(0.9, 0.82 * Math.exp(-v * 0.95) + 0.08));
    } else {
      const num = Number(rawPressure);
      let p = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.5;
      // 通用数位板自适应压感区间校准（Wacom / 绘王 / XP-Pen / 高漫 / 友基 / Surface）：
      // 部分型号驱动上报上限偏低（如 0.12..0.78），自动映射到 0.05..0.98 恢复饱满笔锋
      if (
        Number.isFinite(Number(calibratedMin)) &&
        Number.isFinite(Number(calibratedMax)) &&
        calibratedMax - calibratedMin >= 0.25 &&
        calibratedMax - calibratedMin <= 0.82
      ) {
        const norm = (p - calibratedMin) / (calibratedMax - calibratedMin);
        p = Math.max(0.02, Math.min(0.99, 0.05 + norm * 0.93));
      }
      effectivePressure = p;
    }
    const rawFactor = preset.minScale + Math.pow(effectivePressure, preset.gamma) * (preset.maxScale - preset.minScale);
    if (nib === 'ballpoint') {
      // 中性笔克制压感：保留轻重层次但不因用力过猛突然粗成毛笔
      return 0.54 * 0.6 + rawFactor * 0.4;
    }
    if (nib === 'marker') {
      // 板书笔：饱满核心 + 柔和压感起伏
      return 0.72 * 0.42 + rawFactor * 0.58;
    }
    return rawFactor;
  }

  /**
   * 实时追踪数位笔事件类型、压感范围与采样率（Hz），用于：
   *  - 识别真硬件压感是否生效并自动校准压感区间（覆盖 Wacom / 绘王 / XP-Pen / 高漫 / 友基 / Surface）；
   *  - 检测驱动未勾选「启用 Windows Ink」时回报恒定 0.5 压感的情况，对 pen 通道自动启用笔速模拟兜底并给出通用提示。
   */
  function createStylusTelemetryTracker() {
    let pointerType = '';
    let samples = 0;
    let penSamples = 0;
    let mouseSamples = 0;
    let strokeCount = 0;
    let minPressure = Infinity;
    let maxPressure = -Infinity;
    let penMinPressure = Infinity;
    let penMaxPressure = -Infinity;
    let lastPressure = 0;
    let varyingSamples = 0;
    let hasRealPressure = false;
    let lastMoveTime = 0;
    let intervalEmaMs = 0;

    function getState() {
      const windowsInkSuspectedOff = !hasRealPressure && (
        penSamples >= 12 || (samples >= 24 && strokeCount >= 2)
      );
      const autoVelocityFallback = !hasRealPressure && penSamples >= 12;
      const estimatedHz = intervalEmaMs > 0 ? Math.round(1000 / intervalEmaMs) : 0;
      const hasCalibration = hasRealPressure && penSamples >= 16 && Number.isFinite(penMinPressure) && Number.isFinite(penMaxPressure) && (penMaxPressure - penMinPressure >= 0.25);
      let statusKind = 'idle';
      let statusText = '落笔自动检测数位笔压感与采样率（支持 Wacom / 绘王 / XP-Pen / 高漫 / 友基等）';
      if (hasRealPressure) {
        statusKind = 'ready';
        statusText = estimatedHz >= 80
          ? `数位笔压感已就绪 · 约 ${estimatedHz}Hz`
          : '数位笔压感已就绪';
      } else if (autoVelocityFallback) {
        statusKind = 'warn';
        statusText = '未收到系统压感（已自动启用笔速模拟）· 请在数位板驱动（Wacom / 绘王 / XP-Pen / 高漫等）勾选「启用 Windows Ink」';
      } else if (windowsInkSuspectedOff) {
        statusKind = 'warn';
        statusText = '当前为恒定 0.5 压感 · 若使用数位板（Wacom / 绘王 / XP-Pen / 高漫等），请在驱动勾选「启用 Windows Ink」，或开启笔速模拟';
      }
      return {
        pointerType,
        samples,
        penSamples,
        mouseSamples,
        strokeCount,
        hasRealPressure,
        windowsInkSuspectedOff,
        autoVelocityFallback,
        calibratedMin: hasCalibration ? penMinPressure : null,
        calibratedMax: hasCalibration ? penMaxPressure : null,
        estimatedHz,
        lastPressure,
        minPressure: Number.isFinite(minPressure) ? minPressure : 0,
        maxPressure: Number.isFinite(maxPressure) ? maxPressure : 0,
        statusKind,
        statusText,
      };
    }

    function record({
      pointerType: pt = '',
      pressure = 0.5,
      timeStamp = 0,
      isDown = false,
      isMove = false,
    } = {}) {
      const pType = String(pt || '');
      if (pType) pointerType = pType;
      const numP = Number(pressure);
      const p = Number.isFinite(numP) ? Math.max(0, Math.min(1, numP)) : 0.5;
      if (isDown) {
        strokeCount += 1;
        lastMoveTime = Number(timeStamp) || 0;
      }
      if (isDown || isMove) {
        samples += 1;
        if (pType === 'pen') {
          penSamples += 1;
          if (p > 0.001 && p < penMinPressure) penMinPressure = p;
          if (p > penMaxPressure) penMaxPressure = p;
        } else if (pType === 'mouse') {
          mouseSamples += 1;
        }
        lastPressure = p;
        if (p < minPressure) minPressure = p;
        if (p > maxPressure) maxPressure = p;
        if (pType === 'pen' && Math.abs(p - 0.5) > 0.008) {
          varyingSamples += 1;
        }
        if (pType === 'pen' && ((maxPressure - minPressure) >= 0.03 || varyingSamples >= 2)) {
          hasRealPressure = true;
        }
      }
      if (isMove && Number.isFinite(Number(timeStamp)) && Number(timeStamp) > 0) {
        const ts = Number(timeStamp);
        if (lastMoveTime > 0) {
          const dt = ts - lastMoveTime;
          if (dt >= 1 && dt <= 60) {
            intervalEmaMs = intervalEmaMs > 0 ? (intervalEmaMs * 0.82 + dt * 0.18) : dt;
          }
        }
        lastMoveTime = ts;
      }
      return getState();
    }

    function reset() {
      pointerType = '';
      samples = 0;
      penSamples = 0;
      mouseSamples = 0;
      strokeCount = 0;
      minPressure = Infinity;
      maxPressure = -Infinity;
      penMinPressure = Infinity;
      penMaxPressure = -Infinity;
      lastPressure = 0;
      varyingSamples = 0;
      hasRealPressure = false;
      lastMoveTime = 0;
      intervalEmaMs = 0;
    }

    return { record, getState, reset };
  }

  // =========================== 纸笔级手写墨水引擎（One-Euro + 折角保真 + 笔锋轮廓） ===========================

  const WRITING_NIB_PRESETS = Object.freeze({
    fountain: Object.freeze({
      label: '钢笔',
      minCutoff: 1.9,
      beta: 0.11,
      dCutoff: 5.0,
      cornerCos: 0.42,
      cornerMiterMax: 1.16,
      smoothPasses: 1,
      startTaperRatio: 0.80,
      startTaperLenFactor: 1.15,
      endFlickMinRatio: 0.20,
      endStopMinRatio: 0.88,
      endTaperLenFactor: 3.6,
      implicitVelocityGain: 0.16,
      minRadiusFactor: 0.22,
      capSegments: 4,
    }),
    ballpoint: Object.freeze({
      label: '中性笔',
      minCutoff: 1.7,
      beta: 0.095,
      dCutoff: 5.0,
      cornerCos: 0.44,
      cornerMiterMax: 1.12,
      smoothPasses: 1,
      startTaperRatio: 0.92,
      startTaperLenFactor: 0.85,
      endFlickMinRatio: 0.54,
      endStopMinRatio: 0.94,
      endTaperLenFactor: 2.1,
      implicitVelocityGain: 0.06,
      minRadiusFactor: 0.45,
      capSegments: 4,
    }),
    marker: Object.freeze({
      label: '板书笔',
      minCutoff: 1.5,
      beta: 0.085,
      dCutoff: 4.5,
      cornerCos: 0.36,
      cornerMiterMax: 1.08,
      smoothPasses: 2,
      startTaperRatio: 0.96,
      startTaperLenFactor: 0.6,
      endFlickMinRatio: 0.84,
      endStopMinRatio: 0.97,
      endTaperLenFactor: 1.2,
      implicitVelocityGain: 0.04,
      minRadiusFactor: 0.65,
      capSegments: 5,
    }),
    highlighter: Object.freeze({
      label: '荧光笔',
      minCutoff: 1.5,
      beta: 0.08,
      dCutoff: 4.5,
      cornerCos: 0.35,
      cornerMiterMax: 1.0,
      smoothPasses: 2,
      startTaperRatio: 1.0,
      startTaperLenFactor: 0,
      endFlickMinRatio: 1.0,
      endStopMinRatio: 1.0,
      endTaperLenFactor: 0,
      implicitVelocityGain: 0,
      minRadiusFactor: 1.0,
      capSegments: 3,
    }),
  });

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function roundInkCoord(v) {
    return Math.round(v * 100) / 100;
  }

  /**
   * 速度自适应低通滤波（One-Euro Filter，针对屏幕像素与高刷数位板校准）：
   *  - 慢写小字、偏旁与下标时自动降低截止频率，消除微手抖锯齿；
   *  - 快写长笔画、连笔与出锋时截止频率拉升，零橡皮筋拖尾滞后；
   *  - 检测到急折角（7/2/z/横折）时主动瞬时放松滤波，确保折角锐利不画圆。
   */
  function createOneEuroFilter2D(opts = {}) {
    const minCutoff = Math.max(0.2, Number(opts.minCutoff) || 1.9);
    const beta = Math.max(0, Number(opts.beta) || 0.11);
    const dCutoff = Math.max(0.2, Number(opts.dCutoff) || 5.0);
    const cornerBoostCos = Number.isFinite(Number(opts.cornerBoostCos)) ? Number(opts.cornerBoostCos) : 0.25;

    let hasInit = false;
    let lastTime = 0;
    let xHat = 0;
    let yHat = 0;
    let dxHat = 0;
    let dyHat = 0;
    let prevRawX = 0;
    let prevRawY = 0;
    let prevDirX = 0;
    let prevDirY = 0;
    let hasPrevDir = false;

    const alphaFor = (cutoff, dtSec) => {
      const tau = 1 / (TAU * Math.max(0.01, cutoff));
      return 1 / (1 + tau / Math.max(1e-4, dtSec));
    };

    function filter(x, y, timeMs, { scale = 1 } = {}) {
      const nx = Number(x);
      const ny = Number(y);
      const ts = Number.isFinite(Number(timeMs)) ? Number(timeMs) : 0;
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        return { x: xHat, y: yHat, time: lastTime };
      }
      if (!hasInit) {
        hasInit = true;
        xHat = nx;
        yHat = ny;
        prevRawX = nx;
        prevRawY = ny;
        dxHat = 0;
        dyHat = 0;
        lastTime = ts;
        return { x: nx, y: ny, time: ts };
      }

      // 兼容 Chromium/WebView2 高频 coalesced 事件时间量化相同（dt === 0）的情况，绝不丢点
      let dtMs = ts - lastTime;
      if (!Number.isFinite(dtMs) || dtMs <= 0.2) dtMs = 4;
      if (dtMs > 120) dtMs = 120;
      const dtSec = dtMs / 1000;
      const effScale = Math.max(0.05, Number(scale) || 1);

      // 急折角探测：仅当从上一个方向锚点持续推进 >= 4.8px 后方向骤变时才判定为真实折角
      // 避免把 1-2px 的微手抖锯齿误判成折角而关闭 One-Euro 滤波
      let cornerSnap = false;
      const rdx = nx - prevRawX;
      const rdy = ny - prevRawY;
      const rLen = Math.hypot(rdx, rdy);
      if (rLen * effScale >= 4.8) {
        const ux = rdx / rLen;
        const uy = rdy / rLen;
        if (hasPrevDir && (ux * prevDirX + uy * prevDirY) < cornerBoostCos) {
          cornerSnap = true;
        }
        prevDirX = ux;
        prevDirY = uy;
        hasPrevDir = true;
        prevRawX = nx;
        prevRawY = ny;
      }

      const rawDx = (nx - xHat) / dtSec;
      const rawDy = (ny - yHat) / dtSec;
      const aD = alphaFor(dCutoff, dtSec);
      dxHat = aD * rawDx + (1 - aD) * dxHat;
      dyHat = aD * rawDy + (1 - aD) * dyHat;

      const speedScreenPxPerSec = Math.hypot(dxHat, dyHat) * effScale;
      const cutoff = cornerSnap
        ? Math.max(24, minCutoff * 10 + beta * speedScreenPxPerSec * 2)
        : (minCutoff + beta * speedScreenPxPerSec);
      const a = cornerSnap ? Math.max(0.88, alphaFor(cutoff, dtSec)) : alphaFor(cutoff, dtSec);

      xHat = a * nx + (1 - a) * xHat;
      yHat = a * ny + (1 - a) * yHat;
      lastTime = ts > lastTime ? ts : (lastTime + dtMs);
      return { x: xHat, y: yHat, time: lastTime };
    }

    function reset() {
      hasInit = false;
      lastTime = 0;
      xHat = 0;
      yHat = 0;
      dxHat = 0;
      dyHat = 0;
      prevRawX = 0;
      prevRawY = 0;
      prevDirX = 0;
      prevDirY = 0;
      hasPrevDir = false;
    }

    return { filter, reset };
  }

  /**
   * 基于多尺度弦向夹角探测真实书写折角（如 7、2、z、横折、竖钩、√、∠），
   * 仅保留局部最尖顶点，既能滤除单点传感抖动，又保证锐角不被光滑曲线扯圆。
   */
  function detectStrokeCorners(points, { scale = 1, cornerCos = 0.42, windowPx = 4.8 } = {}) {
    const corners = new Set();
    const n = Array.isArray(points) ? points.length : 0;
    if (n < 3) return corners;
    const effScale = Math.max(0.05, Number(scale) || 1);
    const winCanvas = Math.max(1.2, windowPx) / effScale;

    const cum = new Array(n);
    cum[0] = 0;
    for (let i = 1; i < n; i += 1) {
      cum[i] = cum[i - 1] + dist(points[i - 1], points[i]);
    }
    if (cum[n - 1] * effScale < 6) return corners;

    const scores = new Array(n).fill(1);
    const innerWinCanvas = Math.max(0.8, windowPx * 0.45) / effScale;
    for (let i = 1; i < n - 1; i += 1) {
      let back = i - 1;
      while (back > 0 && (cum[i] - cum[back]) < winCanvas) back -= 1;
      let fwd = i + 1;
      while (fwd < n - 1 && (cum[fwd] - cum[i]) < winCanvas) fwd += 1;

      const v1x = points[i].x - points[back].x;
      const v1y = points[i].y - points[back].y;
      const v2x = points[fwd].x - points[i].x;
      const v2y = points[fwd].y - points[i].y;
      const m1 = Math.hypot(v1x, v1y);
      const m2 = Math.hypot(v2x, v2y);
      if (m1 * effScale < 1.8 || m2 * effScale < 1.8) continue;

      const cosA = clamp((v1x * v2x + v1y * v2y) / (m1 * m2), -1, 1);
      // 采样率无关内窗核验（约 2.1px）：266Hz 高刷笔拐角处的微步不会漏检，平滑圆弧也不误判
      let inBack = i - 1;
      while (inBack > 0 && (cum[i] - cum[inBack]) < innerWinCanvas) inBack -= 1;
      let inFwd = i + 1;
      while (inFwd < n - 1 && (cum[inFwd] - cum[i]) < innerWinCanvas) inFwd += 1;
      const s1x = points[i].x - points[inBack].x;
      const s1y = points[i].y - points[inBack].y;
      const s2x = points[inFwd].x - points[i].x;
      const s2y = points[inFwd].y - points[i].y;
      const sm1 = Math.hypot(s1x, s1y);
      const sm2 = Math.hypot(s2x, s2y);
      const localCos = (sm1 > 1e-6 && sm2 > 1e-6)
        ? clamp((s1x * s2x + s1y * s2y) / (sm1 * sm2), -1, 1)
        : cosA;

      if (cosA < cornerCos && localCos < Math.min(0.86, cornerCos + 0.38)) {
        scores[i] = Math.min(cosA, localCos * 0.65 + cosA * 0.35);
      }
    }

    // 非极大值抑制：在约 5px 弧长邻域内只钉住最锐利的单个角点
    const suppressCanvas = Math.max(3.5, windowPx * 1.1) / effScale;
    for (let i = 1; i < n - 1; i += 1) {
      if (scores[i] >= cornerCos) continue;
      let isBest = true;
      for (let j = i - 1; j >= 1 && (cum[i] - cum[j]) <= suppressCanvas; j -= 1) {
        if (scores[j] < scores[i]) {
          isBest = false;
          break;
        }
      }
      if (!isBest) continue;
      for (let j = i + 1; j < n - 1 && (cum[j] - cum[i]) <= suppressCanvas; j += 1) {
        if (scores[j] <= scores[i]) {
          isBest = false;
          break;
        }
      }
      if (isBest) corners.add(i);
    }
    return corners;
  }

  /**
   * 将输入笔迹点列（画布坐标）生成“纸笔级”闭合矢量轮廓：
   *  - 永不丢弃 dt === 0 的高频采样点；
   *  - 点/小数点/顿点生成圆润饱满的圆点轮廓；
   *  - 折角处锁定顶点并做限幅外接与防内折处理，彻底告别 js-draw 强制切线圆弧与缺口；
   *  - 根据收笔速度动态生成自然出锋（撇/捺/提/钩）或稳重顿笔（停笔不削尖）；
   *  - 起止端采用平滑半圆帽，不再出现平头矩形截断。
   */
  function computeWritingStrokeOutline(rawSamples, opts = {}) {
    if (!Array.isArray(rawSamples) || rawSamples.length === 0) return null;

    const nibKey = WRITING_NIB_PRESETS[opts.nib] ? opts.nib : 'fountain';
    const preset = WRITING_NIB_PRESETS[nibKey];
    const effScale = Math.max(0.05, Number(opts.scale) || 1);
    const isFinal = Boolean(opts.isFinal);
    const stabilization = Boolean(opts.stabilization);
    const pressureEnabled = opts.pressureEnabled !== false;
    const minDistCanvas = Math.max(0.28, Number(opts.minStepPx) || 0.45) / effScale;

    // 1. 清洗、时间单调化（防 Chromium coalesced 同时间戳被吞）与亚像素去噪
    const clean = [];
    let lastTime = 0;
    let widthSum = 0;
    let minRawW = Infinity;
    let maxRawW = -Infinity;
    for (let i = 0; i < rawSamples.length; i += 1) {
      const s = rawSamples[i];
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const w = Math.max(0.25 / effScale, Number.isFinite(Number(s.width)) ? Number(s.width) : (2.5 / effScale));
      let t = Number.isFinite(Number(s.time)) ? Number(s.time) : lastTime;
      if (clean.length > 0 && t <= lastTime) t = lastTime + 1;

      if (clean.length === 0) {
        clean.push({ x: s.x, y: s.y, width: w, time: t });
        lastTime = t;
        widthSum += w;
        if (w < minRawW) minRawW = w;
        if (w > maxRawW) maxRawW = w;
        continue;
      }

      const prev = clean[clean.length - 1];
      const d = dist(prev, s);
      const isVeryLast = i === rawSamples.length - 1;
      if (d < minDistCanvas) {
        // 忽略抬笔瞬间的原地重复点，不污染收笔速度；保留较大宽度以免压扁起笔顿点
        if (!isVeryLast && w > prev.width) prev.width = w;
        continue;
      }
      clean.push({ x: s.x, y: s.y, width: w, time: t });
      lastTime = t;
      widthSum += w;
      if (w < minRawW) minRawW = w;
      if (w > maxRawW) maxRawW = w;
    }

    if (clean.length === 0) return null;
    const avgWidth = widthSum / clean.length;
    const hasWidthVariation = (maxRawW - minRawW) > Math.max(0.08 / effScale, avgWidth * 0.08);

    // 计算总弧长
    let totalLen = 0;
    for (let i = 1; i < clean.length; i += 1) {
      totalLen += dist(clean[i - 1], clean[i]);
    }

    // 2. 轻点 / 小数点 / 点乘 / 顿点专属圆润墨点
    const dotThreshold = Math.max(avgWidth * 0.42, 1.45 / effScale);
    if (clean.length === 1 || totalLen < dotThreshold) {
      const cx = clean.reduce((acc, p) => acc + p.x, 0) / clean.length;
      const cy = clean.reduce((acc, p) => acc + p.y, 0) / clean.length;
      const r = Math.max(avgWidth * 0.52, 0.9 / effScale);
      const segs = 12;
      const contour = [];
      for (let i = 0; i < segs; i += 1) {
        const a = (i / segs) * TAU;
        contour.push({
          x: roundInkCoord(cx + Math.cos(a) * r),
          y: roundInkCoord(cy + Math.sin(a) * r),
          corner: false,
        });
      }
      return {
        isDot: true,
        contour,
        centerline: [{ x: cx, y: cy, radius: r, corner: false }],
        cornerCount: 0,
        tailSpeedPxPerMs: 0,
        totalLength: totalLen,
      };
    }

    // 3. 2–4 点极快短笔（快撇、负号、分数线、短竖）：线性插值细化以支持自然起收笔锋
    let work = clean;
    if (work.length < 6) {
      const subdiv = [];
      const stepsPerSeg = Math.max(2, Math.ceil(6 / Math.max(1, work.length - 1)));
      for (let i = 0; i < work.length - 1; i += 1) {
        const a = work[i];
        const b = work[i + 1];
        for (let k = 0; k < stepsPerSeg; k += 1) {
          const u = k / stepsPerSeg;
          subdiv.push({
            x: a.x + (b.x - a.x) * u,
            y: a.y + (b.y - a.y) * u,
            width: a.width + (b.width - a.width) * u,
            time: a.time + (b.time - a.time) * u,
          });
        }
      }
      subdiv.push({ ...work[work.length - 1] });
      work = subdiv;
    }

    // 超长连续笔迹轻量降采样（保持 0.35px 精度，避免千点 SVG 膨胀）
    if (work.length > 900) {
      const targetStep = 0.65 / effScale;
      const decimated = [work[0]];
      for (let i = 1; i < work.length - 1; i += 1) {
        if (dist(decimated[decimated.length - 1], work[i]) >= targetStep) {
          decimated.push(work[i]);
        }
      }
      decimated.push(work[work.length - 1]);
      work = decimated;
    }

    // 4. 探测真实折角，并仅对非折角段做保角轻平滑（绝不把 7/2/横折 磨成圆弧）
    const corners = detectStrokeCorners(work, { scale: effScale, cornerCos: preset.cornerCos });
    const smoothPasses = preset.smoothPasses + (stabilization ? 1 : 0);
    for (let pass = 0; pass < smoothPasses; pass += 1) {
      const next = new Array(work.length);
      next[0] = work[0];
      next[work.length - 1] = work[work.length - 1];
      for (let i = 1; i < work.length - 1; i += 1) {
        if (corners.has(i)) {
          next[i] = work[i];
        } else {
          const p0 = work[i - 1];
          const p1 = work[i];
          const p2 = work[i + 1];
          next[i] = {
            x: p0.x * 0.22 + p1.x * 0.56 + p2.x * 0.22,
            y: p0.y * 0.22 + p1.y * 0.56 + p2.y * 0.22,
            width: p0.width * 0.25 + p1.width * 0.5 + p2.width * 0.25,
            time: p1.time,
          };
        }
      }
      work = next;
    }

    // 5. 计算每点弧长与局部速度，用于自然速度微调与收笔出锋判定
    const n = work.length;
    const cumLen = new Array(n);
    cumLen[0] = 0;
    const speedsPxPerMs = new Array(n).fill(0);
    for (let i = 1; i < n; i += 1) {
      const segLen = dist(work[i - 1], work[i]);
      cumLen[i] = cumLen[i - 1] + segLen;
      const dt = Math.max(1, work[i].time - work[i - 1].time);
      const instV = clamp((segLen * effScale) / dt, 0, 6);
      speedsPxPerMs[i] = i === 1 ? instV : (speedsPxPerMs[i - 1] * 0.55 + instV * 0.45);
    }
    speedsPxPerMs[0] = speedsPxPerMs[1] || 0;
    const arcTotal = cumLen[n - 1];

    // 估算末尾有效移动窗口的离笔速度（px/ms）：快扫出锋 vs 顿笔停住
    let tailIdx = n - 1;
    const tailWindowCanvas = Math.min(arcTotal * 0.35, 22 / effScale);
    while (tailIdx > 0 && (arcTotal - cumLen[tailIdx]) < tailWindowCanvas) {
      tailIdx -= 1;
    }
    const tailDistPx = (arcTotal - cumLen[tailIdx]) * effScale;
    const tailDtMs = Math.max(1, work[n - 1].time - work[tailIdx].time);
    const tailSpeedPxPerMs = tailDistPx > 0.5 ? (tailDistPx / tailDtMs) : 0;

    // 6. 逐点计算书写半径（压感 + 隐式纸笔轻速度韵律 + 起收笔锋）
    const radii = new Array(n);
    const startTaperLen = Math.min(arcTotal * 0.14, avgWidth * preset.startTaperLenFactor);
    const flickIntensity = clamp((tailSpeedPxPerMs - 0.14) / 0.65, 0, 1);
    const endTargetRatio = isFinal
      ? (preset.endStopMinRatio + (preset.endFlickMinRatio - preset.endStopMinRatio) * flickIntensity)
      : Math.min(0.92, preset.endStopMinRatio);
    const endTaperLen = isFinal && arcTotal > avgWidth * 1.8
      ? Math.min(arcTotal * 0.28, avgWidth * preset.endTaperLenFactor * (0.45 + 0.55 * flickIntensity))
      : Math.min(arcTotal * 0.10, avgWidth * 0.9);

    for (let i = 0; i < n; i += 1) {
      let r = work[i].width * 0.5;

      // 无硬件压感差异（如鼠标/触控/普通数位板）时，按笔尖预设注入克制的速度骨感
      if (!hasWidthVariation && pressureEnabled && preset.implicitVelocityGain > 0) {
        const vNorm = clamp(speedsPxPerMs[i] / 1.4, 0, 1);
        const mod = 1 + preset.implicitVelocityGain * (0.45 - vNorm);
        r *= mod;
      }

      // 折角停顿微蓄墨（让汉字折笔更有骨感）
      if (corners.has(i) && nibKey === 'fountain') {
        r *= 1.04;
      }

      // 起笔微收（若硬件压感本身已很轻则不再叠削）
      if (startTaperLen > 1e-4 && cumLen[i] < startTaperLen) {
        const u = clamp(cumLen[i] / startTaperLen, 0, 1);
        const smoothU = u * u * (3 - 2 * u);
        const factor = preset.startTaperRatio + (1 - preset.startTaperRatio) * smoothU;
        if (work[i].width >= avgWidth * 0.65) {
          r *= factor;
        }
      }

      // 收笔自然出锋（快撇/提/钩尖锐利落，慢停顿笔饱满沉稳）
      const distToEnd = arcTotal - cumLen[i];
      if (endTaperLen > 1e-4 && distToEnd < endTaperLen) {
        const u = clamp(distToEnd / endTaperLen, 0, 1);
        const ease = Math.pow(u, 0.72);
        const factor = endTargetRatio + (1 - endTargetRatio) * ease;
        r *= factor;
      }

      const minR = Math.max(0.22 / effScale, avgWidth * 0.5 * preset.minRadiusFactor * (isFinal ? 0.55 : 0.8));
      radii[i] = Math.max(minR, r);
    }

    // 7. 构造零自交、折角清晰、起止圆帽的闭合左右轮廓
    const unitVec = (a, b) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const m = Math.hypot(dx, dy);
      if (m <= 1e-8) return null;
      return { x: dx / m, y: dy / m };
    };

    const leftPts = [];
    const rightPts = [];
    const pushSide = (arr, x, y, corner) => {
      const rx = roundInkCoord(x);
      const ry = roundInkCoord(y);
      const last = arr[arr.length - 1];
      if (last && Math.hypot(rx - last.x, ry - last.y) < 0.04 / effScale) return;
      arr.push({ x: rx, y: ry, corner: Boolean(corner) });
    };

    let firstTangent = null;
    let lastTangent = null;

    for (let i = 0; i < n; i += 1) {
      const p = work[i];
      const r = radii[i];
      const tIn = i > 0 ? unitVec(work[i - 1], p) : null;
      const tOut = i < n - 1 ? unitVec(p, work[i + 1]) : null;
      if (!tIn && !tOut) continue;

      if (i === 0) {
        firstTangent = tOut;
        const nx = -tOut.y;
        const ny = tOut.x;
        pushSide(leftPts, p.x + nx * r, p.y + ny * r, false);
        pushSide(rightPts, p.x - nx * r, p.y - ny * r, false);
        continue;
      }
      if (i === n - 1) {
        lastTangent = tIn;
        const nx = -tIn.y;
        const ny = tIn.x;
        pushSide(leftPts, p.x + nx * r, p.y + ny * r, false);
        pushSide(rightPts, p.x - nx * r, p.y - ny * r, false);
        continue;
      }

      const inVec = tIn || tOut;
      const outVec = tOut || tIn;
      const nIn = { x: -inVec.y, y: inVec.x };
      const nOut = { x: -outVec.y, y: outVec.x };
      const dotIO = clamp(inVec.x * outVec.x + inVec.y * outVec.y, -1, 1);

      // 真实折角或大转弯：外侧限幅棱角/顺弧转折 + 内侧收缩防打结
      if (corners.has(i) || dotIO < 0.5) {
        const cross = inVec.x * outVec.y - inVec.y * outVec.x;
        const bisX = nIn.x + nOut.x;
        const bisY = nIn.y + nOut.y;
        const bisLen = Math.hypot(bisX, bisY);
        const halfCos = Math.sqrt(Math.max(0, (1 + dotIO) * 0.5));

        if (bisLen < 1e-3) {
          // 接近 180° 急折返（如竖钩/尖角折返）：绕笔尖方向圆弧掉头
          pushSide(leftPts, p.x + nIn.x * r, p.y + nIn.y * r, true);
          pushSide(leftPts, p.x + inVec.x * r, p.y + inVec.y * r, true);
          pushSide(leftPts, p.x + nOut.x * r, p.y + nOut.y * r, true);
          pushSide(rightPts, p.x, p.y, true);
        } else {
          const bux = bisX / bisLen;
          const buy = bisY / bisLen;
          const miterScale = Math.min(preset.cornerMiterMax, 1 / Math.max(0.45, halfCos));
          const innerScale = clamp(halfCos, 0.22, 0.92);

          if (cross < 0) {
            // 右转：左侧为外角，右侧为内角
            pushSide(leftPts, p.x + nIn.x * r, p.y + nIn.y * r, false);
            pushSide(leftPts, p.x + bux * r * miterScale, p.y + buy * r * miterScale, true);
            pushSide(leftPts, p.x + nOut.x * r, p.y + nOut.y * r, false);
            pushSide(rightPts, p.x - bux * r * innerScale, p.y - buy * r * innerScale, true);
          } else {
            // 左转：右侧为外角，左侧为内角
            pushSide(leftPts, p.x + bux * r * innerScale, p.y + buy * r * innerScale, true);
            pushSide(rightPts, p.x - nIn.x * r, p.y - nIn.y * r, false);
            pushSide(rightPts, p.x - bux * r * miterScale, p.y - buy * r * miterScale, true);
            pushSide(rightPts, p.x - nOut.x * r, p.y - nOut.y * r, false);
          }
        }
      } else {
        const tx = inVec.x + outVec.x;
        const ty = inVec.y + outVec.y;
        const tm = Math.hypot(tx, ty);
        const ux = tm > 1e-6 ? tx / tm : outVec.x;
        const uy = tm > 1e-6 ? ty / tm : outVec.y;
        const nx = -uy;
        const ny = ux;
        pushSide(leftPts, p.x + nx * r, p.y + ny * r, false);
        pushSide(rightPts, p.x - nx * r, p.y - ny * r, false);
      }
    }

    if (!firstTangent || !lastTangent || leftPts.length < 2 || rightPts.length < 2) {
      return null;
    }

    // 8. 生成圆润半圆起笔帽 & 收笔帽（无缝衔接左右边界）
    const capSteps = preset.capSegments || 4;
    const endCapPts = [];
    const endCenter = work[n - 1];
    const endR = radii[n - 1];
    const endLeftAng = Math.atan2(lastTangent.x, -lastTangent.y);
    const endDirAng = Math.atan2(lastTangent.y, lastTangent.x);
    let endSweep = endDirAng - endLeftAng;
    while (endSweep > Math.PI) endSweep -= TAU;
    while (endSweep < -Math.PI) endSweep += TAU;
    const endArcTotal = endSweep * 2;
    for (let k = 1; k < capSteps; k += 1) {
      const a = endLeftAng + (endArcTotal * k) / capSteps;
      endCapPts.push({
        x: roundInkCoord(endCenter.x + Math.cos(a) * endR),
        y: roundInkCoord(endCenter.y + Math.sin(a) * endR),
        corner: false,
      });
    }

    const startCapPts = [];
    const startCenter = work[0];
    const startR = radii[0];
    const startRightAng = Math.atan2(-firstTangent.x, firstTangent.y);
    const startBackAng = Math.atan2(-firstTangent.y, -firstTangent.x);
    let startSweep = startBackAng - startRightAng;
    while (startSweep > Math.PI) startSweep -= TAU;
    while (startSweep < -Math.PI) startSweep += TAU;
    const startArcTotal = startSweep * 2;
    for (let k = 1; k < capSteps; k += 1) {
      const a = startRightAng + (startArcTotal * k) / capSteps;
      startCapPts.push({
        x: roundInkCoord(startCenter.x + Math.cos(a) * startR),
        y: roundInkCoord(startCenter.y + Math.sin(a) * startR),
        corner: false,
      });
    }

    const contour = [
      ...leftPts,
      ...endCapPts,
      ...rightPts.slice().reverse(),
      ...startCapPts,
    ];

    return {
      isDot: false,
      contour,
      centerline: work.map((pt, idx) => ({
        x: pt.x,
        y: pt.y,
        radius: radii[idx],
        corner: corners.has(idx),
      })),
      cornerCount: corners.size,
      tailSpeedPxPerMs,
      totalLength: arcTotal,
    };
  }

  /**
   * 将闭合轮廓转换为原生 js-draw RenderablePathSpec（中点二次贝塞尔 + 折角直线保真）
   */
  function buildJsDrawWritingRenderable(jd, outline, color) {
    if (!jd || !outline || !Array.isArray(outline.contour) || outline.contour.length < 3) return null;
    const pts = outline.contour;
    const m = pts.length;
    const mid = (a, b) => jd.Vec2.of(roundInkCoord((a.x + b.x) * 0.5), roundInkCoord((a.y + b.y) * 0.5));
    const startVec = pts[0].corner ? jd.Vec2.of(pts[0].x, pts[0].y) : mid(pts[m - 1], pts[0]);
    const commands = [];

    for (let i = 0; i < m; i += 1) {
      const cur = pts[i];
      const next = pts[(i + 1) % m];
      if (cur.corner) {
        commands.push({ kind: 0, point: jd.Vec2.of(cur.x, cur.y) });
        if (!next.corner) {
          commands.push({ kind: 0, point: mid(cur, next) });
        }
      } else {
        const endPt = next.corner ? jd.Vec2.of(next.x, next.y) : mid(cur, next);
        commands.push({
          kind: 3,
          controlPoint: jd.Vec2.of(cur.x, cur.y),
          endPoint: endPt,
        });
      }
    }
    commands.push({ kind: 0, point: startVec });

    const path = new jd.Path(startVec, commands);
    return jd.pathToRenderable(path, { fill: color });
  }

  /**
   * 为半透明荧光笔生成无重叠暗缝、折角利落且不丢 coalesced 点的居中路径
   */
  function buildJsDrawHighlighterRenderable(jd, rawSamples, color, avgWidth, scale) {
    if (!jd || !Array.isArray(rawSamples) || rawSamples.length === 0) return null;
    const effScale = Math.max(0.05, Number(scale) || 1);
    const minStep = 0.8 / effScale;
    const pts = [];
    for (let i = 0; i < rawSamples.length; i += 1) {
      const s = rawSamples[i];
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      if (!pts.length || dist(pts[pts.length - 1], s) >= minStep) {
        pts.push({ x: s.x, y: s.y });
      }
    }
    if (!pts.length) return null;

    const style = {
      fill: jd.Color4.transparent,
      stroke: { color, width: Math.max(1 / effScale, roundInkCoord(avgWidth)) },
    };

    if (pts.length === 1) {
      const p = jd.Vec2.of(roundInkCoord(pts[0].x), roundInkCoord(pts[0].y));
      const eps = Math.max(0.2 / effScale, 0.15);
      const path = new jd.Path(p, [{ kind: 0, point: jd.Vec2.of(roundInkCoord(p.x + eps), p.y) }]);
      return jd.pathToRenderable(path, style);
    }

    const corners = detectStrokeCorners(pts, { scale: effScale, cornerCos: 0.35 });
    const startVec = jd.Vec2.of(roundInkCoord(pts[0].x), roundInkCoord(pts[0].y));
    const commands = [];
    if (pts.length === 2) {
      commands.push({ kind: 0, point: jd.Vec2.of(roundInkCoord(pts[1].x), roundInkCoord(pts[1].y)) });
    } else {
      for (let i = 1; i < pts.length - 1; i += 1) {
        const cur = pts[i];
        const next = pts[i + 1];
        if (corners.has(i)) {
          commands.push({ kind: 0, point: jd.Vec2.of(roundInkCoord(cur.x), roundInkCoord(cur.y)) });
        } else {
          const endX = roundInkCoord((cur.x + next.x) * 0.5);
          const endY = roundInkCoord((cur.y + next.y) * 0.5);
          commands.push({
            kind: 3,
            controlPoint: jd.Vec2.of(roundInkCoord(cur.x), roundInkCoord(cur.y)),
            endPoint: jd.Vec2.of(endX, endY),
          });
        }
      }
      const last = pts[pts.length - 1];
      commands.push({ kind: 0, point: jd.Vec2.of(roundInkCoord(last.x), roundInkCoord(last.y)) });
    }

    const path = new jd.Path(startVec, commands);
    return jd.pathToRenderable(path, style);
  }

  /**
   * 将闭合轮廓转换为标准 SVG path `d` 字符串（用于画笔笔锋预览与轻量矢量导出）
   */
  function outlineToSvgPathD(outline) {
    if (!outline || !Array.isArray(outline.contour) || outline.contour.length < 3) return '';
    const pts = outline.contour;
    const m = pts.length;
    const midX = (a, b) => roundInkCoord((a.x + b.x) * 0.5);
    const midY = (a, b) => roundInkCoord((a.y + b.y) * 0.5);
    const sx = pts[0].corner ? pts[0].x : midX(pts[m - 1], pts[0]);
    const sy = pts[0].corner ? pts[0].y : midY(pts[m - 1], pts[0]);
    const chunks = [`M ${sx} ${sy}`];
    for (let i = 0; i < m; i += 1) {
      const cur = pts[i];
      const next = pts[(i + 1) % m];
      if (cur.corner) {
        chunks.push(`L ${cur.x} ${cur.y}`);
        if (!next.corner) {
          chunks.push(`L ${midX(cur, next)} ${midY(cur, next)}`);
        }
      } else {
        const ex = next.corner ? next.x : midX(cur, next);
        const ey = next.corner ? next.y : midY(cur, next);
        chunks.push(`Q ${cur.x} ${cur.y} ${ex} ${ey}`);
      }
    }
    chunks.push('Z');
    return chunks.join(' ');
  }

  /**
   * 直接将纸笔轮廓绘制到任意 HTML5 Canvas2D 上下文（供资料阅读器等多图层画布零依赖复用）
   */
  function renderWritingOutlineToCtx(ctx, outline, color, { alpha = 1 } = {}) {
    if (!ctx || !outline || !Array.isArray(outline.contour) || outline.contour.length < 3) return false;
    const pts = outline.contour;
    const m = pts.length;
    const sx = pts[0].corner ? pts[0].x : (pts[m - 1].x + pts[0].x) * 0.5;
    const sy = pts[0].corner ? pts[0].y : (pts[m - 1].y + pts[0].y) * 0.5;
    ctx.save();
    if (alpha < 0.999) ctx.globalAlpha *= clamp(alpha, 0, 1);
    ctx.fillStyle = color || '#1c242b';
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    for (let i = 0; i < m; i += 1) {
      const cur = pts[i];
      const next = pts[(i + 1) % m];
      if (cur.corner) {
        ctx.lineTo(cur.x, cur.y);
        if (!next.corner) {
          ctx.lineTo((cur.x + next.x) * 0.5, (cur.y + next.y) * 0.5);
        }
      } else {
        const ex = next.corner ? next.x : (cur.x + next.x) * 0.5;
        const ey = next.corner ? next.y : (cur.y + next.y) * 0.5;
        ctx.quadraticCurveTo(cur.x, cur.y, ex, ey);
      }
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return true;
  }

  /**
   * 直接将半透明荧光笔轨迹绘制到 Canvas2D（默认 multiply 混合，涂在印刷黑字上清晰透字不遮盖）
   */
  function renderHighlighterStrokeToCtx(ctx, rawSamples, color, width, { scale = 1, alpha = 0.36, multiply = true } = {}) {
    if (!ctx || !Array.isArray(rawSamples) || rawSamples.length === 0) return false;
    const effScale = Math.max(0.05, Number(scale) || 1);
    const minStep = 0.8 / effScale;
    const pts = [];
    for (let i = 0; i < rawSamples.length; i += 1) {
      const s = rawSamples[i];
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      if (!pts.length || dist(pts[pts.length - 1], s) >= minStep) {
        pts.push({ x: s.x, y: s.y });
      }
    }
    if (!pts.length) return false;

    ctx.save();
    if (multiply) ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha *= clamp(alpha, 0.05, 1);
    ctx.strokeStyle = color || '#eab308';
    ctx.lineWidth = Math.max(1 / effScale, Number(width) || 18);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 1) {
      ctx.lineTo(pts[0].x + 0.1, pts[0].y);
    } else if (pts.length === 2) {
      ctx.lineTo(pts[1].x, pts[1].y);
    } else {
      const corners = detectStrokeCorners(pts, { scale: effScale, cornerCos: 0.35 });
      for (let i = 1; i < pts.length - 1; i += 1) {
        const cur = pts[i];
        const next = pts[i + 1];
        if (corners.has(i)) {
          ctx.lineTo(cur.x, cur.y);
        } else {
          ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) * 0.5, (cur.y + next.y) * 0.5);
        }
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
    }
    ctx.stroke();
    ctx.restore();
    return true;
  }

  /**
   * 构造原生 js-draw StrokeFactory，彻底取代 js-draw 内置的画板型曲线拟合器：
   *  - 实时 One-Euro 自适应滤波（慢写稳、快写零拖尾）；
   *  - 支持浏览器预测帧（getPredictedEvents）零污染实时超前预览，不写入最终笔迹；
   *  - 折角锐利保真 + 圆润起收帽 + 速度感应收笔出锋；
   *  - 兼容 Delegated Ink Trails（inkTrailStyle）、撤销栈、局部橡皮擦、套索与 SVG 持久化。
   */
  function createWritingStrokeFactory(jd, factoryOpts = {}) {
    const nibKey = factoryOpts.isHighlighter
      ? 'highlighter'
      : (WRITING_NIB_PRESETS[factoryOpts.nib] ? factoryOpts.nib : 'fountain');
    const preset = WRITING_NIB_PRESETS[nibKey];
    const isHighlighter = Boolean(factoryOpts.isHighlighter || nibKey === 'highlighter');
    const stabilization = Boolean(factoryOpts.stabilization);
    const pressureEnabled = factoryOpts.pressureEnabled !== false;

    return (startPoint, viewport) => {
      const scale = Math.max(0.05, viewport && typeof viewport.getScaleFactor === 'function' ? viewport.getScaleFactor() : 1);
      const color = startPoint.color;
      const filter = createOneEuroFilter2D({
        minCutoff: stabilization ? Math.max(1.1, preset.minCutoff * 0.62) : preset.minCutoff,
        beta: stabilization ? preset.beta * 0.72 : preset.beta,
        dCutoff: preset.dCutoff,
      });

      const initFiltered = filter.filter(startPoint.pos.x, startPoint.pos.y, startPoint.time, { scale });
      const samples = [{
        x: initFiltered.x,
        y: initFiltered.y,
        width: Math.max(0.35 / scale, Number(startPoint.width) || (2.5 / scale)),
        time: initFiltered.time,
      }];
      let predictedSamples = [];
      let widthSum = samples[0].width;
      let widthCount = 1;
      let maxRadius = samples[0].width * 0.6;
      let bbox = new jd.Rect2(
        samples[0].x - maxRadius,
        samples[0].y - maxRadius,
        maxRadius * 2,
        maxRadius * 2,
      );
      let cachedRenderable = null;
      let dirty = true;
      // 长笔迹湿墨预览增量冻结缓存：每满 24 点冻结一段已稳定前缀，避免 266Hz 长连笔每帧 O(N) 全量重算轮廓
      const PREVIEW_CHUNK_THRESHOLD = 36;
      const PREVIEW_CHUNK_SIZE = 24;
      const PREVIEW_TAIL_KEEP = 10;
      const PREVIEW_OVERLAP = 2;
      const frozenPreviewChunks = [];
      let frozenSampleEnd = 0;
      let cachedTailRenderable = null;

      const buildPreviewRenderables = () => {
        if (isHighlighter || samples.length <= PREVIEW_CHUNK_THRESHOLD) {
          if (!dirty && cachedRenderable) return [cachedRenderable];
          const sourceSamples = predictedSamples.length > 0 ? samples.concat(predictedSamples) : samples;
          let renderable = null;
          if (isHighlighter) {
            renderable = buildJsDrawHighlighterRenderable(jd, sourceSamples, color, widthSum / Math.max(1, widthCount), scale);
          } else {
            const outline = computeWritingStrokeOutline(sourceSamples, {
              nib: nibKey,
              scale,
              isFinal: false,
              stabilization,
              pressureEnabled,
            });
            renderable = buildJsDrawWritingRenderable(jd, outline, color);
          }
          cachedRenderable = renderable;
          dirty = false;
          return renderable ? [renderable] : [];
        }

        if (!dirty && cachedTailRenderable) {
          return frozenPreviewChunks.concat([cachedTailRenderable]);
        }

        while (samples.length - frozenSampleEnd >= PREVIEW_CHUNK_SIZE + PREVIEW_TAIL_KEEP) {
          const chunkStart = Math.max(0, frozenSampleEnd - PREVIEW_OVERLAP);
          const chunkEnd = frozenSampleEnd + PREVIEW_CHUNK_SIZE;
          const chunkSlice = samples.slice(chunkStart, chunkEnd);
          const chunkOutline = computeWritingStrokeOutline(chunkSlice, {
            nib: nibKey,
            scale,
            isFinal: false,
            stabilization,
            pressureEnabled,
          });
          const chunkRenderable = buildJsDrawWritingRenderable(jd, chunkOutline, color);
          if (chunkRenderable) frozenPreviewChunks.push(chunkRenderable);
          frozenSampleEnd = chunkEnd;
        }

        const tailStart = Math.max(0, frozenSampleEnd - PREVIEW_OVERLAP);
        const tailSlice = samples.slice(tailStart);
        const tailSource = predictedSamples.length > 0 ? tailSlice.concat(predictedSamples) : tailSlice;
        const tailOutline = computeWritingStrokeOutline(tailSource, {
          nib: nibKey,
          scale,
          isFinal: false,
          stabilization,
          pressureEnabled,
        });
        cachedTailRenderable = buildJsDrawWritingRenderable(jd, tailOutline, color);
        dirty = false;
        return cachedTailRenderable ? frozenPreviewChunks.concat([cachedTailRenderable]) : frozenPreviewChunks;
      };

      const buildRenderable = (isFinal) => {
        if (!isFinal) {
          const list = buildPreviewRenderables();
          return list.length ? list[list.length - 1] : null;
        }
        let renderable = null;
        if (isHighlighter) {
          renderable = buildJsDrawHighlighterRenderable(jd, samples, color, widthSum / Math.max(1, widthCount), scale);
        } else {
          const outline = computeWritingStrokeOutline(samples, {
            nib: nibKey,
            scale,
            isFinal: true,
            stabilization,
            pressureEnabled,
          });
          renderable = buildJsDrawWritingRenderable(jd, outline, color);
        }
        return renderable;
      };

      return {
        getBBox() {
          return bbox;
        },
        inkTrailStyle() {
          return {
            color,
            width: Math.max(0.5 / scale, widthSum / Math.max(1, widthCount)),
          };
        },
        setPredictedPoints(pts) {
          if (!Array.isArray(pts) || !pts.length) {
            if (predictedSamples.length) {
              predictedSamples = [];
              dirty = true;
            }
            return;
          }
          const lastReal = samples[samples.length - 1];
          const maxAheadCanvas = 26 / scale;
          const nextPred = [];
          const limit = Math.min(2, pts.length);
          for (let i = 0; i < limit; i += 1) {
            const p = pts[i];
            if (!p || !p.pos) continue;
            const px = Number(p.pos.x);
            const py = Number(p.pos.y);
            if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
            if (lastReal && Math.hypot(px - lastReal.x, py - lastReal.y) > maxAheadCanvas) break;
            const pw = Math.max(0.35 / scale, Number.isFinite(Number(p.width)) ? Number(p.width) : lastReal.width);
            nextPred.push({
              x: px,
              y: py,
              width: pw,
              time: Number.isFinite(Number(p.time)) ? Number(p.time) : (lastReal.time + (i + 1) * 4),
            });
          }
          predictedSamples = nextPred;
          dirty = true;
        },
        addPoint(pt) {
          if (!pt || !pt.pos) return;
          const x = Number(pt.pos.x);
          const y = Number(pt.pos.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return;
          predictedSamples = [];
          const w = Math.max(0.35 / scale, Number.isFinite(Number(pt.width)) ? Number(pt.width) : (widthSum / widthCount));
          const prev = samples[samples.length - 1];
          // 跳过 js-draw onPointerUp 注入的原地重复点，避免稀释末尾出锋速度
          if (prev && Math.hypot(x - prev.x, y - prev.y) < (0.2 / scale)) {
            return;
          }
          const filtered = filter.filter(x, y, pt.time, { scale });
          samples.push({
            x: filtered.x,
            y: filtered.y,
            width: w,
            time: filtered.time,
          });
          widthSum += w;
          widthCount += 1;
          const r = w * 0.65;
          if (r > maxRadius) maxRadius = r;
          bbox = bbox.grownToPoint(jd.Vec2.of(filtered.x, filtered.y), r);
          dirty = true;
        },
        preview(renderer) {
          if (!renderer) return;
          const renderables = buildPreviewRenderables();
          if (!renderables.length) return;
          const vis = viewport && viewport.visibleRect ? viewport.visibleRect : bbox;
          renderer.startObject(vis);
          for (let i = 0; i < renderables.length; i += 1) {
            renderer.drawPath(renderables[i]);
          }
          renderer.endObject();
        },
        build() {
          predictedSamples = [];
          const renderable = buildRenderable(true);
          if (renderable) return new jd.Stroke([renderable]);
          // 极端兜底：返回一个极小圆点而非空笔迹
          const fallbackOutline = computeWritingStrokeOutline([samples[0]], { nib: nibKey, scale, isFinal: true });
          const fallback = buildJsDrawWritingRenderable(jd, fallbackOutline, color);
          return new jd.Stroke(fallback ? [fallback] : []);
        },
      };
    };
  }

  // =========================== #87 P0 参数化几何（顶点拖拽 / 圆内接多边形 / SVG 持久化） ===========================

  function normalizeAnglePos(rad) {
    const tau = Math.PI * 2;
    return ((Number(rad) % tau) + tau) % tau;
  }

  function inscribedPolygonLabel(n) {
    if (n === 3) return '圆内接三角形';
    if (n === 4) return '圆内接四边形';
    if (n === 5) return '圆内接五边形';
    return `圆内接 ${n} 边形`;
  }

  /**
   * 跨笔划几何意图识别：检查已有圆周上的若干条弦/直线是否围成了闭环内接多边形（>= 3 边）
   * @param {{cx:number, cy:number, rx:number, ry?:number, r?:number}} circleShape
   * @param {Array<{id?:any, shape:Object}>} lineItems
   * @param {number} tolCanvas 端点贴合圆周/相接容差（画布坐标）
   */
  function detectInscribedPolygonOnCircle(circleShape, lineItems, tolCanvas = 12) {
    if (!circleShape || !Array.isArray(lineItems) || lineItems.length < 3) return null;
    const cx = Number(circleShape.cx);
    const cy = Number(circleShape.cy);
    const rx = Number(circleShape.rx || circleShape.r || 0);
    const ry = Number(circleShape.ry || rx);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || rx < 16 || Math.abs(rx - ry) > Math.max(8, rx * 0.12)) {
      return null;
    }
    const r = (rx + ry) / 2;
    const tol = Math.max(4, Math.min(r * 0.24, Number(tolCanvas) || 12));

    // 筛出两端都落在圆周上的弦
    const chords = [];
    for (let i = 0; i < lineItems.length; i += 1) {
      const item = lineItems[i];
      const sh = item && item.shape;
      if (!sh || sh.kind !== 'line' || !sh.start || !sh.end) continue;
      const d1 = Math.abs(Math.hypot(sh.start.x - cx, sh.start.y - cy) - r);
      const d2 = Math.abs(Math.hypot(sh.end.x - cx, sh.end.y - cy) - r);
      const segLen = dist(sh.start, sh.end);
      if (d1 <= tol && d2 <= tol && segLen >= r * 0.18) {
        chords.push({
          item,
          a: sh.start,
          b: sh.end,
          angA: normalizeAnglePos(Math.atan2(sh.start.y - cy, sh.start.x - cx)),
          angB: normalizeAnglePos(Math.atan2(sh.end.y - cy, sh.end.x - cx)),
        });
      }
    }
    if (chords.length < 3) return null;

    // 聚类重合端点，构建无向邻接表寻找包含最新那条弦的简单环（3..6 边）
    const nodes = [];
    const findOrAddNode = (pt, ang) => {
      for (let i = 0; i < nodes.length; i += 1) {
        if (dist(nodes[i], pt) <= tol * 1.45) {
          return i;
        }
      }
      nodes.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, angle: ang });
      return nodes.length - 1;
    };

    const edges = [];
    const adj = new Map();
    for (let i = 0; i < chords.length; i += 1) {
      const u = findOrAddNode(chords[i].a, chords[i].angA);
      const v = findOrAddNode(chords[i].b, chords[i].angB);
      if (u === v) continue;
      const edgeIdx = edges.length;
      edges.push({ u, v, item: chords[i].item });
      if (!adj.has(u)) adj.set(u, []);
      if (!adj.has(v)) adj.set(v, []);
      adj.get(u).push({ to: v, edgeIdx });
      adj.get(v).push({ to: u, edgeIdx });
    }
    if (edges.length < 3) return null;

    // 从最后一条加入的弦出发做深度受限 DFS 找最短闭环（3..6 边）
    const seedIdx = edges.length - 1;
    const seed = edges[seedIdx];
    let bestCycle = null;
    const dfs = (cur, target, visitedNodes, usedEdges) => {
      if (usedEdges.length >= 6) return;
      const nexts = adj.get(cur) || [];
      for (let i = 0; i < nexts.length; i += 1) {
        const { to, edgeIdx } = nexts[i];
        if (edgeIdx === seedIdx || usedEdges.includes(edgeIdx)) continue;
        if (to === target && usedEdges.length >= 1) {
          const candEdges = [seedIdx, ...usedEdges, edgeIdx];
          if (!bestCycle || candEdges.length < bestCycle.edges.length) {
            bestCycle = { nodes: [...visitedNodes], edges: candEdges };
          }
          continue;
        }
        if (visitedNodes.includes(to)) continue;
        dfs(to, target, [...visitedNodes, to], [...usedEdges, edgeIdx]);
      }
    };
    dfs(seed.v, seed.u, [seed.u, seed.v], []);
    if (!bestCycle || bestCycle.nodes.length < 3) return null;

    const angles = bestCycle.nodes
      .map((ni) => nodes[ni].angle)
      .sort((a, b) => a - b);
    const shape = recomputeAnchors({
      kind: 'inscribedPolygon',
      label: inscribedPolygonLabel(angles.length),
      cx,
      cy,
      r,
      angles,
      showLabels: false,
      dashed: false,
    });
    return {
      shape,
      consumedItems: bestCycle.edges.map((ei) => edges[ei].item),
    };
  }

  /**
   * 圆内接多边形顶点沿圆周滑动时的约束、近似正多边形吸附与共线退化检查
   */
  function snapInscribedAngle(angles, movingIdx, rawAngle, { shiftKey = false, snapTolRad = 0.055 } = {}) {
    const n = Array.isArray(angles) ? angles.length : 0;
    let next = normalizeAnglePos(rawAngle);
    let regularHint = '';
    let degenerate = false;
    if (n < 3 || movingIdx < 0 || movingIdx >= n) {
      return { angle: next, regularHint, degenerate };
    }
    const tau = Math.PI * 2;
    const step = tau / n;
    const others = angles.filter((_, i) => i !== movingIdx).map(normalizeAnglePos);

    // 防止顶点与其它顶点重合（退化）
    for (let i = 0; i < others.length; i += 1) {
      let diff = Math.abs(next - others[i]);
      if (diff > Math.PI) diff = tau - diff;
      if (diff < 0.09) {
        degenerate = true;
        break;
      }
    }

    // 检查是否接近正多边形（如正三角形 120° / 正方形 90°）
    if (others.length >= 1) {
      const ref = others[0];
      let bestTarget = null;
      let bestErr = Infinity;
      for (let k = 1; k < n; k += 1) {
        const cand = normalizeAnglePos(ref + k * step);
        const clashes = others.some((oa) => {
          let d = Math.abs(cand - oa);
          if (d > Math.PI) d = tau - d;
          return d < 0.14;
        });
        if (clashes) continue;
        let err = Math.abs(next - cand);
        if (err > Math.PI) err = tau - err;
        if (err < bestErr) {
          bestErr = err;
          bestTarget = cand;
        }
      }
      if (bestTarget !== null && (shiftKey || bestErr <= snapTolRad)) {
        next = bestTarget;
        const testAngles = angles.map((a, i) => (i === movingIdx ? next : normalizeAnglePos(a))).sort((a, b) => a - b);
        let maxGapErr = 0;
        for (let i = 0; i < testAngles.length; i += 1) {
          const gap = i === testAngles.length - 1 ? (tau - testAngles[i] + testAngles[0]) : (testAngles[i + 1] - testAngles[i]);
          maxGapErr = Math.max(maxGapErr, Math.abs(gap - step));
        }
        if (maxGapErr <= snapTolRad * 1.6) {
          regularHint = n === 3 ? '近似正三角形' : (n === 4 ? '近似正方形' : `近似正 ${n} 边形`);
        }
      }
    }
    return { angle: next, regularHint, degenerate };
  }

  /**
   * 返回参数化图形的所有可拖拽交互手柄（画布坐标）
   */
  function getParametricHandles(shape) {
    if (!shape || !shape.kind) return [];
    const handles = [];
    if (shape.kind === 'line' || shape.kind === 'arrow') {
      if (shape.start && shape.end) {
        handles.push({ id: 'start', role: 'endpoint', x: shape.start.x, y: shape.start.y });
        handles.push({ id: 'end', role: 'endpoint', x: shape.end.x, y: shape.end.y });
      }
    } else if (shape.kind === 'circle' || shape.kind === 'ellipse') {
      const rx = Number(shape.rx || shape.r || 0);
      const ry = Number(shape.ry || rx);
      const rot = Number(shape.rotation || 0);
      handles.push({ id: 'center', role: 'center', x: shape.cx, y: shape.cy });
      handles.push({ id: 'rx', role: 'radius', x: shape.cx + rx * Math.cos(rot), y: shape.cy + rx * Math.sin(rot) });
      if (shape.kind === 'ellipse') {
        handles.push({ id: 'ry', role: 'radius', x: shape.cx - ry * Math.sin(rot), y: shape.cy + ry * Math.cos(rot) });
      }
    } else if (shape.kind === 'inscribedPolygon' && Array.isArray(shape.angles)) {
      const verts = inscribedPolygonVertices(shape);
      verts.forEach((v, idx) => {
        handles.push({ id: `v:${idx}`, role: 'inscribed-vertex', index: idx, x: v.x, y: v.y });
      });
    } else if (Array.isArray(shape.vertices) && shape.vertices.length >= 3) {
      shape.vertices.forEach((v, idx) => {
        handles.push({ id: `v:${idx}`, role: 'vertex', index: idx, x: v.x, y: v.y });
      });
    }
    return handles;
  }

  /**
   * 拖拽某个参数化手柄后的新图形几何状态（纯函数，支持实时预览与一步撤销提交）
   */
  function applyParametricHandleDrag(shape, handleId, targetPt, { shiftKey = false } = {}) {
    if (!shape || !targetPt || !Number.isFinite(targetPt.x) || !Number.isFinite(targetPt.y)) {
      return { shape, hint: '', degenerate: false };
    }
    const next = cloneShape(shape);
    let hint = '';
    let degenerate = false;

    if ((next.kind === 'line' || next.kind === 'arrow') && (handleId === 'start' || handleId === 'end')) {
      const fixed = handleId === 'start' ? next.end : next.start;
      let pt = { x: targetPt.x, y: targetPt.y };
      if (shiftKey && fixed) {
        const ang = Math.atan2(pt.y - fixed.y, pt.x - fixed.x);
        const snapped = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
        const len = Math.hypot(pt.x - fixed.x, pt.y - fixed.y);
        pt = { x: fixed.x + Math.cos(snapped) * len, y: fixed.y + Math.sin(snapped) * len };
      }
      if (handleId === 'start') next.start = pt;
      else next.end = pt;
      if (dist(next.start, next.end) < 6) degenerate = true;
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'circle' || next.kind === 'ellipse') {
      if (handleId === 'center') {
        next.cx = targetPt.x;
        next.cy = targetPt.y;
      } else if (handleId === 'rx') {
        const r = Math.max(8, Math.hypot(targetPt.x - next.cx, targetPt.y - next.cy));
        next.rx = r;
        if (next.kind === 'circle') next.ry = r;
        if (next.r !== undefined) next.r = r;
      } else if (handleId === 'ry' && next.kind === 'ellipse') {
        next.ry = Math.max(8, Math.hypot(targetPt.x - next.cx, targetPt.y - next.cy));
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'inscribedPolygon' && String(handleId).startsWith('v:')) {
      const idx = Number(String(handleId).slice(2));
      if (Number.isInteger(idx) && idx >= 0 && idx < (next.angles || []).length) {
        const rawAng = Math.atan2(targetPt.y - next.cy, targetPt.x - next.cx);
        const snapped = snapInscribedAngle(next.angles, idx, rawAng, { shiftKey });
        next.angles[idx] = snapped.angle;
        hint = snapped.regularHint;
        degenerate = snapped.degenerate;
        recomputeAnchors(next);
      }
      return { shape: next, hint, degenerate };
    }

    if (Array.isArray(next.vertices) && String(handleId).startsWith('v:')) {
      const idx = Number(String(handleId).slice(2));
      if (Number.isInteger(idx) && idx >= 0 && idx < next.vertices.length) {
        next.vertices[idx] = { x: targetPt.x, y: targetPt.y };
        // 检查三角形共线退化
        if (next.vertices.length === 3) {
          const [a, b, c] = next.vertices;
          const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
          const perim = dist(a, b) + dist(b, c) + dist(c, a);
          if (perim > 1 && area2 / perim < 4) degenerate = true;
        }
        recomputeAnchors(next);
      }
      return { shape: next, hint, degenerate };
    }

    return { shape: next, hint, degenerate };
  }

  /**
   * 序列化参数化几何元数据以便挂载到 SVG data-wb-shape 属性中无损持久化
   */
  function serializeParametricShape(shape) {
    if (!shape || !shape.kind) return '';
    const r2 = (n) => Math.round(Number(n) * 100) / 100;
    const out = { v: 1, kind: shape.kind };
    if (shape.label) out.label = String(shape.label);
    if (shape.dashed) out.dashed = true;
    if (shape.dashedBackHalf) out.dashedBackHalf = true;
    if (shape.showLabels) out.showLabels = true;
    if (shape.start) out.start = [r2(shape.start.x), r2(shape.start.y)];
    if (shape.end) out.end = [r2(shape.end.x), r2(shape.end.y)];
    if (Number.isFinite(shape.headSize)) out.headSize = r2(shape.headSize);
    if (Number.isFinite(shape.cx) && Number.isFinite(shape.cy)) {
      out.cx = r2(shape.cx);
      out.cy = r2(shape.cy);
    }
    if (Number.isFinite(shape.rx)) out.rx = r2(shape.rx);
    if (Number.isFinite(shape.ry)) out.ry = r2(shape.ry);
    if (Number.isFinite(shape.r)) out.r = r2(shape.r);
    if (Number.isFinite(shape.rotation) && Math.abs(shape.rotation) > 1e-4) out.rotation = Math.round(shape.rotation * 10000) / 10000;
    if (Array.isArray(shape.angles)) out.angles = shape.angles.map((a) => Math.round(Number(a) * 10000) / 10000);
    else if (Array.isArray(shape.vertices)) out.vertices = shape.vertices.map((p) => [r2(p.x), r2(p.y)]);
    if (shape.origin) {
      out.origin = [r2(shape.origin.x), r2(shape.origin.y)];
      out.minX = r2(shape.minX);
      out.maxX = r2(shape.maxX);
      out.minY = r2(shape.minY);
      out.maxY = r2(shape.maxY);
    }
    try {
      return JSON.stringify(out);
    } catch (_) {
      return '';
    }
  }

  function deserializeParametricShape(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !data.kind) return null;
      const shape = {
        kind: String(data.kind),
        label: String(data.label || ''),
        dashed: Boolean(data.dashed),
        dashedBackHalf: Boolean(data.dashedBackHalf),
        showLabels: Boolean(data.showLabels),
      };
      if (Array.isArray(data.start) && data.start.length === 2) shape.start = { x: Number(data.start[0]), y: Number(data.start[1]) };
      if (Array.isArray(data.end) && data.end.length === 2) shape.end = { x: Number(data.end[0]), y: Number(data.end[1]) };
      if (Number.isFinite(Number(data.headSize))) shape.headSize = Number(data.headSize);
      if (Number.isFinite(Number(data.cx)) && Number.isFinite(Number(data.cy))) {
        shape.cx = Number(data.cx);
        shape.cy = Number(data.cy);
      }
      if (Number.isFinite(Number(data.rx))) shape.rx = Number(data.rx);
      if (Number.isFinite(Number(data.ry))) shape.ry = Number(data.ry);
      if (Number.isFinite(Number(data.r))) shape.r = Number(data.r);
      if (Number.isFinite(Number(data.rotation))) shape.rotation = Number(data.rotation);
      if (Array.isArray(data.angles)) shape.angles = data.angles.map(Number).filter(Number.isFinite);
      if (Array.isArray(data.vertices)) {
        shape.vertices = data.vertices
          .filter((p) => Array.isArray(p) && p.length === 2)
          .map((p) => ({ x: Number(p[0]), y: Number(p[1]) }));
      }
      if (Array.isArray(data.origin) && data.origin.length === 2) {
        shape.origin = { x: Number(data.origin[0]), y: Number(data.origin[1]) };
        shape.minX = Number(data.minX);
        shape.maxX = Number(data.maxX);
        shape.minY = Number(data.minY);
        shape.maxY = Number(data.maxY);
      }
      return recomputeAnchors(shape);
    } catch (_) {
      return null;
    }
  }

  return {
    dist,
    polylineLength,
    bboxOfPoints,
    pointToSegmentDist,
    resamplePolyline,
    simplifyRDP,
    snapAngleRad,
    snapSegmentAngle,
    recognizeShape,
    adjustShapeWithPointer,
    detectScratchEraseGesture,
    dashPolyline,
    buildShapeSubpaths,
    buildJsDrawStrokeFromSubpaths,
    buildDashedFreehandStroke,
    findNearestAnchor,
    snapRulerAngleDeg,
    projectPointOntoRulerEdge,
    buildDirectShape,
    detectPerpendicularAxesFromArrows,
    recomputeAnchors,
    cloneShape,
    inscribedPolygonVertices,
    detectInscribedPolygonOnCircle,
    snapInscribedAngle,
    getParametricHandles,
    applyParametricHandleDrag,
    serializeParametricShape,
    deserializeParametricShape,
    STYLUS_PRESSURE_PRESETS,
    LOW_LAG_STABILIZER_OPTIONS,
    computeStylusWidthFactor,
    createStylusTelemetryTracker,
    WRITING_NIB_PRESETS,
    createOneEuroFilter2D,
    detectStrokeCorners,
    computeWritingStrokeOutline,
    outlineToSvgPathD,
    renderWritingOutlineToCtx,
    renderHighlighterStrokeToCtx,
    buildJsDrawWritingRenderable,
    buildJsDrawHighlighterRenderable,
    createWritingStrokeFactory,
  };
}));
/* __EMBEDDED_INK_ENGINE_END__ */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    companionMode: 'tiyouju_wb_companion_mode_v1',
    companionWidth: 'tiyouju_wb_companion_width_v1',
    companionOpen: 'tiyouju_wb_companion_open_v1',
    palmReject: 'tiyouju_wb_palm_reject_v1',
    paperStyle: 'tiyouju_wb_paper_style_v1',
    penConfigs: 'tiyouju_wb_pen_configs_v2',
    laserConfig: 'tiyouju_wb_laser_config_v1',
    holdDelayMs: 'tiyouju_wb_hold_delay_ms_v1',
    avatarPreset: 'tiyouju_wb_avatar_preset_v1',
    pressureCurve: 'tiyouju_wb_pressure_curve_v1',
    velocityPressure: 'tiyouju_wb_velocity_pressure_v1',
    stylusLowLatencyMigrated: 'tiyouju_wb_stylus_low_latency_v1',
    cardFigureWidth: 'tiyouju_wb_card_figure_width_v1',
  };

  const CARD_LABEL_PREFIX = 'tiyouju-question-card';
  const CARD_FIGURE_WIDTH_MIN = 140;
  const CARD_FIGURE_WIDTH_MAX = 780;
  const CARD_FIGURE_WIDTH_DEFAULT = 280;
  const CARD_FIGURE_ROW_MAX = 340;
  const CARD_IMAGE_ONLY_WIDTH_MIN = 220;
  const CARD_IMAGE_ONLY_WIDTH_MAX = 960;
  const CARD_IMAGE_ONLY_WIDTH_DEFAULT = 560;

  const PRESET_AVATAR_META = {
    gentle: { label: '温柔学姐', url: '/whiteboard/avatars/gentle.webp?v=1' },
    lively: { label: '活泼同桌', url: '/whiteboard/avatars/lively.webp?v=1' },
    mentor: { label: '沉稳名师', url: '/whiteboard/avatars/mentor.webp?v=1' },
    minimal: { label: '极简安静', url: '/whiteboard/avatars/minimal.webp?v=1' },
  };
  /* __PRESET_AVATAR_FALLBACK_START__ */
  const PRESET_AVATAR_FALLBACK_DATA = {
    gentle: "data:image/webp;base64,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",
    lively: "data:image/webp;base64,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",
    mentor: "data:image/webp;base64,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",
    minimal: "data:image/webp;base64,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",
  };
  /* __PRESET_AVATAR_FALLBACK_END__ */

  const PERSONA_COPY = {
    lively: {
      label: '活泼同桌',
      calmTitle: '随时都在，放心算你的',
      calmAuto: '写顺了我不出声 · 卡住就画个 ? 叫我',
      calmManual: '卡住了就画个 ?，或者直接戳我聊天',
    },
    gentle: {
      label: '温柔学姐',
      calmTitle: '安心演算，我就在旁边',
      calmAuto: '顺畅书写时安静陪着 · 画 ? 随时喊我',
      calmManual: '遇到卡壳可以画个 ?，慢慢来不着急',
    },
    mentor: {
      label: '沉稳名师',
      calmTitle: '专注演算，静候召唤',
      calmAuto: '推演顺畅时静默观察 · 画 ? 或停顿再点拨',
      calmManual: '需要方向时点「看一眼进度」或画个 ?',
    },
    minimal: {
      label: '极简安静',
      calmTitle: '伴学在侧',
      calmAuto: '静默伴学 · 画 ? 呼唤',
      calmManual: '画 ? 或点下方按钮',
    },
    custom: {
      label: '自定义伙伴',
      calmTitle: '随时都在，放心算你的',
      calmAuto: '写顺了我不出声 · 卡住就画个 ? 叫我',
      calmManual: '卡住了就画个 ?，或者直接戳我聊天',
    },
  };

  const INK_SWATCHES = [
    { hex: '#1c242b', name: '墨黑' },
    { hex: '#475569', name: '石墨' },
    { hex: '#c93b2b', name: '朱砂' },
    { hex: '#2255cc', name: '钴蓝' },
    { hex: '#157a5e', name: '松翠' },
    { hex: '#c57614', name: '琥珀' },
    { hex: '#6d3ec4', name: '紫檀' },
  ];

  const HIGHLIGHT_SWATCHES = [
    { hex: '#eab308', name: '明黄' },
    { hex: '#10b981', name: '青绿' },
    { hex: '#38bdf8', name: '天蓝' },
    { hex: '#fb7185', name: '珊瑚' },
    { hex: '#a78bfa', name: '淡紫' },
    { hex: '#fb923c', name: '暖橙' },
    { hex: '#94a3b8', name: '浅灰' },
  ];

  const LASER_SWATCHES = [
    { hex: '#ef4444', name: '激光红' },
    { hex: '#f59e0b', name: '琥珀橙' },
    { hex: '#0ea5e9', name: '天青蓝' },
    { hex: '#10b981', name: '翡翠绿' },
  ];

  const PEN_DEFAULTS = [
    { color: '#1c242b', alpha: 1, thickness: 3.5, nib: 'fountain', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 2, medium: 3.5, large: 7 }, max: 24 },
    { color: '#c93b2b', alpha: 1, thickness: 2.6, nib: 'ballpoint', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
    { color: '#2255cc', alpha: 1, thickness: 2.6, nib: 'ballpoint', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
    { color: '#157a5e', alpha: 1, thickness: 2.8, nib: 'fountain', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.8, large: 5.5 }, max: 24 },
    { color: '#eab308', alpha: 0.36, thickness: 24, nib: 'highlighter', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: false, snapAnchors: false, pressure: false, isHighlighter: true, presets: { small: 14, medium: 24, large: 38 }, max: 52 },
  ];

  const state = {
    editor: null,
    inkCleanup: null,
    tools: {
      pens: [],
      eraser: null,
      select: null,
      text: null,
      pan: null,
    },
    activeTool: 'pen-0',
    openPopoverTool: null,
    penConfigs: PEN_DEFAULTS.map((cfg) => ({ ...cfg, presets: { ...cfg.presets } })),
    pressureCurve: 'standard',
    velocityPressure: false,
    stylusTelemetry: null,
    stylusUiUpdateAt: 0,
    laserConfig: { mode: 'trail', color: '#ef4444' },
    eraserConfig: { mode: 'full-stroke', thickness: 14 },
    selectConfig: { mode: 'lasso' },
    textConfig: { color: '#1e293b', size: 26 },
    // OneNote 级数学板书状态（激光笔 / 磁吸 / 直尺 / 垂直插空 / 遮罩帘 / 临时快捷键）
    holdDelayMs: 750,
    shapeAnchorMap: new Map(),
    snappedShapeMap: new Map(),
    lastSnappedEntry: null,
    snapPillAnchorCanvas: null,
    snapPillTimer: null,
    armedShapeMoveEntry: null,
    activeParamShapeEntry: null,
    paramHandleDrag: {
      active: false,
      entry: null,
      handleId: '',
      pointerId: null,
      previewShape: null,
      hint: '',
      degenerate: false,
      moved: false,
    },
    canvasClipboard: null,
    lastPointerCanvas: null,
    lastPenActivityAt: 0,
    sliderPreviewRaf: 0,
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
    axesPrompt: {
      visible: false,
      arrowA: null,
      arrowB: null,
      pairKey: '',
      originCanvas: null,
      timer: null,
      checkTimer: null,
      hovering: false,
    },
    dismissedAxesPairs: new Set(),
    lastConsumedInkAt: 0,
    activeSnapRing: null,
    fxParticles: [],
    laserState: {
      rafId: 0,
      pointerDown: false,
      pointerId: null,
      hoverPt: null,
      trailPoints: [],
      lingerStrokes: [],
      activeLinger: null,
      spotlightRadius: 118,
    },
    ruler: {
      visible: false,
      cx: 480,
      cy: 320,
      angleDeg: 0,
      length: 480,
      height: 58,
      initialized: false,
    },
    curtain: {
      visible: false,
      side: 'bottom',
      ratio: 0.52,
    },
    spaceDrag: {
      active: false,
      pointerId: null,
      startScreenY: 0,
      curScreenY: 0,
      startCanvasY: 0,
      targets: [],
    },
    keyHold: {
      shift: false,
      tempTool: null,
      prevTool: null,
      holdKey: null,
      holdStartedAt: 0,
      holdSwitched: false,
    },
    lassoBarVisible: false,
    questionQueue: [],
    questionIndex: 0,
    board: null,
    siblings: [],
    paperStyle: 'blank',
    palmReject: false,
    dirty: false,
    saving: false,
    saveTimer: null,
    suppressCommandEvents: false,
    companionPluginActive: false,
    companionOpen: false,
    companionApi: {
      api_ready: false,
      vision_ready: false,
      supports_images: false,
      stickers_enabled: false,
      reason: '',
      dual_mode: 'dual',
      fast_mode: 'auto',
      persona: 'lively',
      persona_label: '活泼同桌',
      custom_persona_name: '',
      custom_persona_prompt: '',
      fast_brain: { ready: false, model: '', provider: '', provider_label: '', mode_label: '' },
      deep_brain: { ready: false, model: '', provider: '', provider_label: '', source_label: '' },
    },
    companionBusy: false,
    companionBusyBrain: '',
    companionBusyIsAuto: false,
    companionSeq: 0,
    companionTurnId: 0,
    pendingUser: null,
    chatAttachment: null, // { dataUrl, teachSticker, isAnimated, name }
    fastAbortController: null,
    deepAbortController: null,
    deepStartedStrokeCount: 0,
    streamRafId: null,
    streamPendingTipId: '',
    prethinkTimer: null,
    prethinkAbortController: null,
    greetingTimer: null,
    greetedBoardIds: new Set(),
    lastGreetingAt: 0,
    lastUserActivityAt: 0,
    unansweredGreetingCount: 0,
    lastCompanionSpokenAt: 0,
    strokesAtLastCompanionTip: null,
    unansweredAutoTips: 0,
    lastSentStrokeSnapshot: null,
    memoryInteractionEpoch: 0,
    memoryDreamedEpoch: 0,
    activeThinkingCaption: '',
    customPersonaEditing: false,
    brainSettings: null,
    brainEngines: [],
    intakeConfig: null,
    intakeEngines: [],
    intakeModels: {},
    brainFastEditing: false,
    brainSlowDirty: false,
    brainBusy: false,
    companionTips: [],
    spatialPins: [],
    questionCardElement: null,
    questionCardRegions: [],
    questionCardRegionsQuestionId: '',
    cardFigureWidth: CARD_FIGURE_WIDTH_DEFAULT,
    activeCardLayout: null,
    cardFigBarOpen: false,
    cardFigBarFigureIdx: 0,
    cardResizing: false,
    pendingCardFigureWidth: null,
    cardFigDrag: {
      active: false,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startFigW: CARD_FIGURE_WIDTH_DEFAULT,
      targetFigW: CARD_FIGURE_WIDTH_DEFAULT,
      startFigScreen: null,
      vpScale: 1,
      aspect: 1.5,
      isImageOnly: false,
      startLayoutMode: 'row',
      minW: CARD_FIGURE_WIDTH_MIN,
      maxW: CARD_FIGURE_WIDTH_MAX,
      moved: false,
    },
    activeImageOverlay: null, // { element, showPill, subtle, armedMove }
    imageDrag: {
      active: false,
      kind: null, // 'resize' | 'move'
      mode: null, // 'left' | 'right' | 'handle'
      handle: null, // 'nw' | 'ne' | 'sw' | 'se'
      element: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      origBBox: null,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: null,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    },
    suppressStrokeTelemetry: false,
    suppressPhotoOutsideClickUntil: 0,
    selectClickDown: null,
    gestureTracker: {
      pointerId: null,
      points: [],
      lastStroke: null,
      pendingTimer: null,
      lastTriggeredAt: 0,
      askChipEl: null,
      askChipTimer: null,
    },
    lastCheckedSnapshot: '',
    seenStrokeElements: new Set(),
    lastBatchStrokeElements: [],
    strokeMetaMap: new Map(),
    strokeSeq: 0,
    recentEraseTrail: [],
    lastStrokeKinematics: null,
    canvasHistoryFrames: [],
    historyFrameTimer: null,
    ephemeralCues: [],
    ephemeralCueTimer: null,
    quietNodText: '',
    quietNodUntil: 0,
    avatarMood: 'calm',
    avatarMoodUntil: 0,
    avatarPreset: 'auto',
    useInlinePresetAvatars: false,
    solutionRevealed: false,
    monitor: null,
    tickTimer: null,
    toastTimer: null,
    embeddedKatexCssPromise: null,
    autoPlaceToken: 0,
    autoPlaceSaveTimer: null,
    boardLoadToken: 0,
    lastStageWidth: 0,
    lastAutoScale: 1,
    resizingPanel: false,
  };

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  const QB_TYPESET_CARD_CSS = [
    '.qb-typeset{white-space:pre-wrap;overflow-wrap:anywhere;}',
    '.qb-text-run{display:block;}',
    '.qb-blank{display:inline-block;width:3.8em;height:1.05em;margin:0 .2em;border-bottom:1px solid currentColor;vertical-align:baseline;}',
    '.qb-math{margin:0 .12em;}',
    '.qb-math.is-display{display:block;margin:.38em 0;text-align:center;}',
    '.qb-math-display-group{display:block;margin:.38em 0;text-align:center;}',
    '.qb-parallelogram-symbol{display:inline-block;margin:0 .08em;font-family:"Segoe UI Symbol","Noto Sans Symbols 2",sans-serif;font-size:1.05em;line-height:1;}',
    '.qb-table-wrap{display:block;max-width:100%;margin:.45em 0 .55em;}',
    '.qb-table{border-collapse:collapse;margin:0 auto;white-space:normal;line-height:1.55;font-size:13.5px;}',
    '.qb-table td,.qb-table th{min-width:2.2em;height:1.9em;padding:.2em .6em;border:1px solid #161b22;text-align:center;vertical-align:middle;font-weight:400;}',
  ].join('');

  function renderMathText(container, rawText) {
    if (!container) return;
    const text = String(rawText || '').trim();
    if (!text) {
      container.replaceChildren();
      return;
    }
    if (window.QBRender && typeof window.QBRender.renderTypeset === 'function') {
      window.QBRender.renderTypeset(container, text, { empty: '' });
      return;
    }
    container.textContent = text;
    container.style.whiteSpace = 'pre-wrap';
    if (typeof window.renderMathInElement === 'function') {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '\\[', right: '\\]', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      } catch (_) {
        /* KaTeX fallback to plain text */
      }
    }
  }

  function showToast(message, kind = 'info', durationMs = 2600) {
    const el = els.toast;
    if (!el) return;
    el.textContent = String(message || '');
    el.className = `wb-toast is-visible${kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : ''}`;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.remove('is-visible');
    }, durationMs);
  }

  function readPref(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch (_) {
      return fallback;
    }
  }

  function writePref(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  async function apiJson(url, options = {}) {
    const headers = Object.assign({ 'X-QB-Request': '1' }, options.headers || {});
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(url, { ...options, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  async function apiStreamCompanion(url, payload, { signal, onDelta, onThinking } = {}) {
    const resp = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'X-QB-Request': '1',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify({ ...payload, stream: true }),
    });
    const contentType = String(resp.headers.get('Content-Type') || '').toLowerCase();
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      const err = new Error(errData.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = errData;
      throw err;
    }
    if (!contentType.includes('text/event-stream') || !resp.body || typeof resp.body.getReader !== 'function') {
      const data = await resp.json().catch(() => ({}));
      if (data.ok === false) {
        const err = new Error(data.error || '伴学请求失败');
        err.payload = data;
        throw err;
      }
      return data;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalPayload = null;
    let streamError = null;

    const handleBlock = (rawBlock) => {
      const block = rawBlock.replace(/\r\n/g, '\n').trim();
      if (!block) return;
      let eventName = 'message';
      const dataLines = [];
      block.split('\n').forEach((line) => {
        if (line.startsWith(':')) return;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      });
      if (dataLines.length === 0) return;
      let obj = null;
      try {
        obj = JSON.parse(dataLines.join('\n'));
      } catch (_) {
        return;
      }
      if (eventName === 'delta') {
        const piece = typeof obj?.text === 'string' ? obj.text : '';
        if (piece && typeof onDelta === 'function') onDelta(piece);
      } else if (eventName === 'thinking') {
        const cap = typeof obj?.caption === 'string' ? obj.caption : '';
        if (cap && typeof onThinking === 'function') onThinking(cap);
      } else if (eventName === 'done') {
        finalPayload = obj;
      } else if (eventName === 'error') {
        streamError = new Error(obj?.error || '伴学流式回复中断');
      }
    };

    try {
      let reading = true;
      while (reading) {
        const { done, value } = await reader.read();
        if (done) {
          reading = false;
          buffer += decoder.decode();
        } else if (value) {
          buffer += decoder.decode(value, { stream: true });
        }
        const normalized = buffer.replace(/\r\n/g, '\n');
        const parts = normalized.split('\n\n');
        buffer = parts.pop() || '';
        parts.forEach(handleBlock);
        if (streamError) throw streamError;
      }
      if (buffer.trim()) handleBlock(buffer);
      if (streamError) throw streamError;
      if (!finalPayload) {
        throw new Error('伴学流式回复未收到完成信号');
      }
      if (finalPayload.ok === false) {
        const err = new Error(finalPayload.error || '伴学分析未完成');
        err.payload = finalPayload;
        throw err;
      }
      return finalPayload;
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        /* reader already released */
      }
    }
  }

  function setSaveBadge(text, mode = 'clean') {
    if (!els.saveBadge) return;
    els.saveBadge.setAttribute('data-tip', text);
    els.saveBadge.setAttribute('aria-label', text);
    els.saveBadge.className = `wb-save-dot${mode === 'dirty' ? ' is-dirty' : mode === 'error' ? ' is-error' : ''}`;
  }

  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || Boolean(target.isContentEditable);
  }

  // ------------------------- js-draw 画布适配层 -------------------------

  function applyPaperStyle(style, { persist = true, applyToEditor = true } = {}) {
    const valid = ['blank', 'grid', 'dot', 'ruled'];
    const next = valid.includes(style) ? style : 'blank';
    state.paperStyle = next;
    writePref(STORAGE_KEYS.paperStyle, next);

    if (els.canvasStage) {
      els.canvasStage.classList.remove('paper-blank', 'paper-grid', 'paper-dot', 'paper-ruled');
      els.canvasStage.classList.add(`paper-${next}`);
    }
    if (els.paperSegmented) {
      els.paperSegmented.querySelectorAll('button[data-paper]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.paper === next);
      });
    }

    if (applyToEditor && state.editor && window.jsdraw) {
      const { BackgroundComponentBackgroundType, Color4 } = window.jsdraw;
      const bgType =
        next === 'grid'
          ? BackgroundComponentBackgroundType.Grid
          : next === 'blank'
            ? BackgroundComponentBackgroundType.SolidColor
            : BackgroundComponentBackgroundType.None;
      const bgColor =
        next === 'grid' || next === 'blank'
          ? Color4.ofRGBA(0.992, 0.996, 0.994, 1)
          : Color4.transparent;
      state.suppressCommandEvents = true;
      try {
        state.editor.dispatchNoAnnounce(
          state.editor.setBackgroundStyle({
            color: bgColor,
            type: bgType,
            autoresize: true,
          }),
          false,
        );
      } finally {
        state.suppressCommandEvents = false;
      }
      if (persist && state.board) scheduleAutoSave();
    }
  }

  function applyPalmRejection(enabled) {
    state.palmReject = Boolean(enabled);
    writePref(STORAGE_KEYS.palmReject, state.palmReject ? '1' : '0');
    if (els.palmRejectBtn) {
      els.palmRejectBtn.setAttribute('aria-pressed', String(state.palmReject));
      els.palmRejectBtn.classList.toggle('is-active', state.palmReject);
    }
    if (els.palmRejectState) {
      els.palmRejectState.textContent = state.palmReject ? '开' : '关';
    }
    if (state.editor && window.jsdraw) {
      const panTools = state.editor.toolController.getMatchingTools(window.jsdraw.PanZoomTool);
      panTools.forEach((tool) => {
        if (typeof tool.setModeEnabled === 'function') {
          tool.setModeEnabled(window.jsdraw.PanZoomMode.OneFingerTouchGestures, state.palmReject);
        }
      });
    }
  }

  function getStylusTelemetry() {
    if (!state.stylusTelemetry && window.WhiteboardInkEngine && typeof window.WhiteboardInkEngine.createStylusTelemetryTracker === 'function') {
      state.stylusTelemetry = window.WhiteboardInkEngine.createStylusTelemetryTracker();
    }
    return state.stylusTelemetry;
  }

  function getActivePenSlot() {
    if (!state.activeTool || !state.activeTool.startsWith('pen-')) return null;
    const idx = Number(state.activeTool.slice(4));
    const tool = state.tools.pens[idx];
    const cfg = state.penConfigs[idx];
    if (!tool || !cfg) return null;
    return { idx, tool, cfg };
  }

  function updateStylusStatusUi({ force = false } = {}) {
    if (!els.stylusStatusBar || !els.stylusStatusText) return;
    if (!force && (!els.toolPopover || els.toolPopover.hidden || !els.popPen || els.popPen.hidden)) return;
    const now = performance.now();
    if (!force && now - state.stylusUiUpdateAt < 40) return;
    state.stylusUiUpdateAt = now;

    const tracker = getStylusTelemetry();
    const info = tracker ? tracker.getState() : null;
    const kind = info ? info.statusKind : 'idle';
    els.stylusStatusBar.classList.toggle('is-ready', kind === 'ready');
    els.stylusStatusBar.classList.toggle('is-warn', kind === 'warn');
    els.stylusStatusText.textContent = info ? info.statusText : '落笔自动检测数位笔压感与采样率';
    if (els.stylusMeterFill) {
      const pct = info && info.samples > 0 ? Math.max(4, Math.min(100, Math.round(info.lastPressure * 100))) : 0;
      els.stylusMeterFill.style.width = `${pct}%`;
    }
  }

  function attachCoalescedPenPipeline(editor) {
    if (!editor || typeof editor.handleHTMLPointerEvent !== 'function' || editor.__wbCoalescedPatched) return;
    editor.__wbCoalescedPatched = true;
    const origHandle = editor.handleHTMLPointerEvent.bind(editor);

    editor.handleHTMLPointerEvent = function (kind, evt) {
      const tracker = getStylusTelemetry();
      const isDown = kind === 'pointerdown';
      const isMove = kind === 'pointermove' && evt && evt.buttons !== 0;

      if (tracker && evt && (isDown || isMove)) {
        const coalescedForTel = isMove && typeof evt.getCoalescedEvents === 'function'
          ? evt.getCoalescedEvents()
          : null;
        if (coalescedForTel && coalescedForTel.length > 0) {
          for (let i = 0; i < coalescedForTel.length; i += 1) {
            const ce = coalescedForTel[i];
            tracker.record({
              pointerType: ce.pointerType || evt.pointerType,
              pressure: ce.pressure,
              timeStamp: ce.timeStamp,
              isDown: false,
              isMove: true,
            });
          }
        } else {
          tracker.record({
            pointerType: evt.pointerType,
            pressure: evt.pressure,
            timeStamp: evt.timeStamp,
            isDown,
            isMove,
          });
        }
        updateStylusStatusUi();
      }

      if (isMove && evt && window.jsdraw && window.jsdraw.Pointer && typeof window.jsdraw.Pointer.ofEvent === 'function') {
        const activeSlot = getActivePenSlot();
        const activePen = activeSlot ? activeSlot.tool : null;
        if (activePen && typeof activePen.__wbCanAcceptCoalesced === 'function' && activePen.__wbCanAcceptCoalesced(evt.pointerId)) {
          const coalesced = typeof evt.getCoalescedEvents === 'function' ? evt.getCoalescedEvents() : [];
          let pushedIntermediate = false;
          if (coalesced.length > 1) {
            for (let i = 0; i < coalesced.length - 1; i += 1) {
              const ptr = window.jsdraw.Pointer.ofEvent(coalesced[i], true, editor.viewport, editor.renderingRegion);
              if (activePen.__wbPushCoalescedPointer(ptr)) {
                pushedIntermediate = true;
              }
            }
          }
          const pushPredicted = () => {
            if (!activePen.builder || typeof activePen.builder.setPredictedPoints !== 'function') return;
            if (typeof evt.getPredictedEvents !== 'function') return;
            const rawPred = evt.getPredictedEvents();
            if (!rawPred || !rawPred.length) {
              activePen.builder.setPredictedPoints([]);
              return;
            }
            const predStrokePts = [];
            const limit = Math.min(2, rawPred.length);
            for (let i = 0; i < limit; i += 1) {
              const p = window.jsdraw.Pointer.ofEvent(rawPred[i], true, editor.viewport, editor.renderingRegion);
              if (p) predStrokePts.push(activePen.toStrokePoint(p));
            }
            activePen.builder.setPredictedPoints(predStrokePts);
          };

          // 合并单次 pointermove 内的湿墨重绘：拦截 origHandle 内部的 previewStroke，注入预测帧后统一只重绘一次
          const hasPreviewFn = typeof activePen.previewStroke === 'function';
          const realPreviewStroke = hasPreviewFn ? activePen.previewStroke : null;
          const hasOwnPreview = hasPreviewFn && Object.prototype.hasOwnProperty.call(activePen, 'previewStroke');
          let deferredPreview = false;
          if (hasPreviewFn) {
            activePen.previewStroke = function deferredPreviewShim() {
              deferredPreview = true;
            };
          }
          let handled = false;
          try {
            handled = origHandle(kind, evt);
          } finally {
            if (hasPreviewFn) {
              if (hasOwnPreview) activePen.previewStroke = realPreviewStroke;
              else delete activePen.previewStroke;
            }
          }
          if (!handled) {
            // js-draw 内置 2px 位移截断会吞掉写小汉字/下标时的细微笔画（笔/鼠/触控均适用），补回 >= 0.45px 细节并仅重绘一次
            const finalPtr = window.jsdraw.Pointer.ofEvent(evt, true, editor.viewport, editor.renderingRegion);
            const pushedFinal = activePen.__wbPushCoalescedPointer(finalPtr);
            if (pushedIntermediate || pushedFinal) {
              if (editor.pointers) editor.pointers[evt.pointerId] = finalPtr;
              pushPredicted();
              if (typeof activePen.previewStroke === 'function') activePen.previewStroke();
              if (typeof evt.preventDefault === 'function') evt.preventDefault();
              return true;
            }
            if (deferredPreview && typeof activePen.previewStroke === 'function') {
              activePen.previewStroke();
            }
          } else {
            if (typeof evt.getPredictedEvents === 'function') {
              pushPredicted();
              deferredPreview = true;
            }
            if (deferredPreview && typeof activePen.previewStroke === 'function') {
              activePen.previewStroke();
            }
          }
          return handled;
        }
      }

      return origHandle(kind, evt);
    };
  }

  function attachWebViewInkBoost(editor) {
    if (typeof state.inkCleanup === 'function') {
      state.inkCleanup();
      state.inkCleanup = null;
    }
    // #79 Part 2: js-draw 内置的 Pi Delegated Ink Presenter 已经通过 builder.inkTrailStyle()
    // 接管了 .imageEditorRenderArea 的硬件低延迟笔迹呈现；此处不再重复调用
    // navigator.ink.requestPresenter()，彻底消除双 presenter 竞争造成的光标闪烁与坐标跳动。
    void editor;
  }

  function hexToColor4(hex, alpha = 1) {
    const { Color4 } = window.jsdraw;
    const base = Color4.fromHex(hex || '#1e293b');
    if (alpha >= 0.999) return base;
    return Color4.ofRGBA(base.r, base.g, base.b, alpha);
  }

  function loadSavedPenConfigs() {
    try {
      const raw = readPref(STORAGE_KEYS.penConfigs, '');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (let i = 0; i < Math.min(state.penConfigs.length, parsed.length); i += 1) {
        const saved = parsed[i];
        if (!saved || typeof saved !== 'object') continue;
        const cfg = state.penConfigs[i];
        if (typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color)) cfg.color = saved.color;
        if (Number.isFinite(Number(saved.thickness)) && Number(saved.thickness) >= 1) {
          cfg.thickness = Math.min(cfg.max || 36, Math.max(1, Number(saved.thickness)));
        }
        if (typeof saved.nib === 'string' && ['fountain', 'ballpoint', 'marker'].includes(saved.nib) && !cfg.isHighlighter) {
          cfg.nib = saved.nib;
        }
        if (typeof saved.dashed === 'boolean') cfg.dashed = saved.dashed;
        if (typeof saved.stabilization === 'boolean') cfg.stabilization = saved.stabilization;
        if (typeof saved.autocorrect === 'boolean') cfg.autocorrect = saved.autocorrect;
        if (typeof saved.scratchErase === 'boolean') cfg.scratchErase = saved.scratchErase;
        if (typeof saved.snapAnchors === 'boolean') cfg.snapAnchors = saved.snapAnchors;
        if (typeof saved.pressure === 'boolean') cfg.pressure = saved.pressure;
      }
      // 一次性低延迟迁移：旧版默认开启弹簧防抖（造成数位板明显跟手滞后），升级后默认切换为直出低延迟，此后仍尊重用户手动开启
      if (readPref(STORAGE_KEYS.stylusLowLatencyMigrated, '') !== '1') {
        state.penConfigs.forEach((cfg) => { cfg.stabilization = false; });
        writePref(STORAGE_KEYS.stylusLowLatencyMigrated, '1');
        savePenConfigs();
      }
    } catch (_) {
      /* ignore corrupted pen prefs */
    }
    try {
      if (readPref(STORAGE_KEYS.stylusLowLatencyMigrated, '') !== '1') {
        writePref(STORAGE_KEYS.stylusLowLatencyMigrated, '1');
      }
      const savedCurve = readPref(STORAGE_KEYS.pressureCurve, 'standard');
      if (['soft', 'standard', 'firm'].includes(savedCurve)) {
        state.pressureCurve = savedCurve;
      }
      state.velocityPressure = readPref(STORAGE_KEYS.velocityPressure, '0') === '1';
      const rawLaser = readPref(STORAGE_KEYS.laserConfig, '');
      if (rawLaser) {
        const parsedLaser = JSON.parse(rawLaser);
        if (parsedLaser && ['trail', 'linger', 'spotlight'].includes(parsedLaser.mode)) {
          state.laserConfig.mode = parsedLaser.mode;
        }
        if (parsedLaser && typeof parsedLaser.color === 'string' && /^#[0-9a-f]{6}$/i.test(parsedLaser.color)) {
          state.laserConfig.color = parsedLaser.color;
        }
      }
      const savedHold = Number(readPref(STORAGE_KEYS.holdDelayMs, '750'));
      if ([500, 750, 1100].includes(savedHold)) {
        state.holdDelayMs = savedHold;
      }
    } catch (_) {
      /* ignore corrupted laser prefs */
    }
  }

  function savePenConfigs() {
    try {
      const payload = state.penConfigs.map((cfg) => ({
        color: cfg.color,
        thickness: cfg.thickness,
        nib: cfg.nib || (cfg.isHighlighter ? 'highlighter' : 'fountain'),
        dashed: Boolean(cfg.dashed),
        stabilization: Boolean(cfg.stabilization),
        autocorrect: Boolean(cfg.autocorrect),
        scratchErase: Boolean(cfg.scratchErase),
        snapAnchors: Boolean(cfg.snapAnchors),
        pressure: Boolean(cfg.pressure),
      }));
      writePref(STORAGE_KEYS.penConfigs, JSON.stringify(payload));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  function saveLaserConfig() {
    try {
      writePref(STORAGE_KEYS.laserConfig, JSON.stringify(state.laserConfig));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  function resolveStrokeFactory(shape, pressure, cfg) {
    const jd = window.jsdraw;
    if (!jd) return null;
    const useCustomDirect = ['line', 'arrow', 'rect', 'circle', 'triangle', 'axes'].includes(shape);
    if (useCustomDirect && window.WhiteboardInkEngine) {
      return createDirectShapeStrokeFactory(shape, cfg);
    }
    if (shape === 'line') return jd.makeLineBuilder;
    if (shape === 'arrow') return jd.makeArrowBuilder;
    if (shape === 'rect') return jd.makeOutlinedRectangleBuilder;
    if (shape === 'circle') return jd.makeOutlinedCircleBuilder;
    if (window.WhiteboardInkEngine && typeof window.WhiteboardInkEngine.createWritingStrokeFactory === 'function') {
      return window.WhiteboardInkEngine.createWritingStrokeFactory(jd, {
        nib: cfg?.isHighlighter ? 'highlighter' : (cfg?.nib || 'fountain'),
        pressureEnabled: Boolean(pressure),
        isHighlighter: Boolean(cfg?.isHighlighter),
        stabilization: Boolean(cfg?.stabilization),
      });
    }
    return pressure ? jd.makePressureSensitiveFreehandLineBuilder : jd.makeFreehandLineBuilder;
  }

  function createDirectShapeStrokeFactory(shapeType, cfg) {
    return (startPoint, viewport) => {
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      let endPoint = startPoint;
      let builtShapeScreen = null;

      const buildStroke = () => {
        if (!jd || !engine || !viewport) return null;
        const p0 = viewport.canvasToScreen(startPoint.pos);
        const p1 = viewport.canvasToScreen(endPoint.pos);
        const s0 = { x: p0.x, y: p0.y };
        let s1 = { x: p1.x, y: p1.y };
        const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
        const widthCanvas = Math.max(0.8, (cfg?.thickness || 3) / scale);
        const dashLen = Math.max(9, (cfg?.thickness || 3) * 3.1);
        const gapLen = Math.max(6, (cfg?.thickness || 3) * 2.2);
        const isDashed = Boolean(cfg?.dashed);
        const shiftHeld = Boolean(state.keyHold.shift);

        let shape = null;
        if (shapeType === 'triangle' || shapeType === 'axes') {
          shape = engine.buildDirectShape(shapeType, s0, s1, { dashed: isDashed, shiftHeld });
        } else if (shapeType === 'line' || shapeType === 'arrow') {
          if (engine.dist(s0, s1) < 2) return null;
          const snapped = engine.snapSegmentAngle(s0, s1, {
            forceStepDeg: shiftHeld ? 15 : null,
            softOrthoDeg: 4,
            softDiagDeg: 2.5,
          });
          s1 = snapped.end;
          const len = engine.dist(snapped.start, snapped.end);
          shape = engine.recomputeAnchors({
            kind: shapeType,
            label: shapeType === 'arrow' ? '箭头' : '直线',
            start: snapped.start,
            end: snapped.end,
            headSize: Math.max(10, Math.min(26, len * 0.22)),
            dashed: isDashed,
          });
        } else if (shapeType === 'rect') {
          let w = s1.x - s0.x;
          let h = s1.y - s0.y;
          if (Math.abs(w) < 2 && Math.abs(h) < 2) return null;
          if (shiftHeld) {
            const side = Math.max(Math.abs(w), Math.abs(h));
            w = (w >= 0 ? 1 : -1) * side;
            h = (h >= 0 ? 1 : -1) * side;
          }
          shape = engine.recomputeAnchors({
            kind: 'rect',
            label: shiftHeld ? '正方形' : '矩形',
            vertices: [
              { x: s0.x, y: s0.y },
              { x: s0.x + w, y: s0.y },
              { x: s0.x + w, y: s0.y + h },
              { x: s0.x, y: s0.y + h },
            ],
            dashed: isDashed,
          });
        } else if (shapeType === 'circle') {
          const diam = engine.dist(s0, s1);
          if (diam < 4) return null;
          const cx = (s0.x + s1.x) / 2;
          const cy = (s0.y + s1.y) / 2;
          const r = Math.max(2, diam / 2);
          shape = engine.recomputeAnchors({
            kind: 'circle',
            label: '圆形',
            cx,
            cy,
            rx: r,
            ry: r,
            rotation: 0,
            dashed: isDashed,
            dashedBackHalf: false,
          });
        }

        builtShapeScreen = shape;
        if (!shape) return null;
        const subpaths = engine.buildShapeSubpaths(shape, { dashLen, gapLen });
        return engine.buildJsDrawStrokeFromSubpaths(jd, viewport, subpaths, {
          color: startPoint.color,
          widthCanvas,
          isScreenSpace: true,
        });
      };

      return {
        getBBox() {
          const st = buildStroke();
          return st ? st.getBBox() : new jd.Rect2(startPoint.pos.x, startPoint.pos.y, 1, 1);
        },
        addPoint(pt) {
          endPoint = pt;
        },
        preview(renderer) {
          const st = buildStroke();
          if (st) st.render(renderer, viewport.visibleRect);
        },
        build() {
          const st = buildStroke();
          if (st && builtShapeScreen) {
            const shapeCanvas = convertShapeScreenToCanvas(builtShapeScreen, viewport, jd);
            if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
              state.shapeAnchorMap.set(st.getId(), shapeCanvas.anchors);
            }
            if (shapeCanvas) {
              const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
              const entry = registerSnappedShape({
                element: st,
                rawStroke: null,
                shapeScreen: shapeCanvas,
                color: startPoint.color,
                widthCanvas: Math.max(0.8, (cfg?.thickness || 3) / scale),
                dashLen: Math.max(9, (cfg?.thickness || 3) * 3.1) / scale,
                gapLen: Math.max(6, (cfg?.thickness || 3) * 2.2) / scale,
              });
              if (entry && shapeCanvas.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
                schedulePerpendicularAxesCheck(entry);
              }
            }
          }
          if (st) return st;
          return jd.makeLineBuilder(startPoint, viewport).build();
        },
      };
    };
  }

  function applyPenConfig(index, { persist = false } = {}) {
    const tool = state.tools.pens[index];
    const cfg = state.penConfigs[index];
    if (!tool || !cfg || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(cfg.color, cfg.alpha));
    if (typeof tool.setThickness === 'function') tool.setThickness(cfg.thickness);
    if (typeof tool.setPressureSensitivityEnabled === 'function') tool.setPressureSensitivityEnabled(Boolean(cfg.pressure));
    if (typeof tool.setHasStabilization === 'function') tool.setHasStabilization(Boolean(cfg.stabilization));
    if (cfg.stabilization && typeof tool.getInputMapper === 'function') {
      const mapper = tool.getInputMapper();
      const lowLagOpts = window.WhiteboardInkEngine && window.WhiteboardInkEngine.LOW_LAG_STABILIZER_OPTIONS;
      if (mapper && mapper.options && lowLagOpts) {
        Object.assign(mapper.options, lowLagOpts);
      }
    }
    // 由我们自定义的智能停顿图形引擎接管 Draw & Hold，关闭 js-draw 内置的简易矩形纠偏以免冲突
    if (typeof tool.setStrokeAutocorrectEnabled === 'function') tool.setStrokeAutocorrectEnabled(false);
    const factory = resolveStrokeFactory(cfg.shape, cfg.pressure, cfg);
    if (factory && typeof tool.setStrokeFactory === 'function') tool.setStrokeFactory(factory);

    const btn = els.toolDock && els.toolDock.querySelector(`button[data-tool="pen-${index}"]`);
    if (btn) {
      btn.classList.toggle('is-dashed-pen', Boolean(cfg.dashed));
      btn.style.setProperty('--pen-bar-color', cfg.color);
    }
    const dot = els.toolDock && els.toolDock.querySelector(`[data-dot="pen-${index}"]`);
    if (dot) dot.style.backgroundColor = cfg.color;
    if (state.activeTool === `pen-${index}`) syncCanvasStageCursorAttr();
    if (persist) savePenConfigs();
  }

  function syncCanvasStageCursorAttr() {
    if (!els.canvasStage) return;
    const toolKey = String(state.activeTool || 'pen-0');
    els.canvasStage.dataset.tool = toolKey;
    if (toolKey.startsWith('pen-')) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (cfg) {
        els.canvasStage.dataset.nib = cfg.isHighlighter ? 'highlighter' : (cfg.nib || 'fountain');
      } else {
        delete els.canvasStage.dataset.nib;
      }
    } else {
      delete els.canvasStage.dataset.nib;
    }
  }

  function updatePenSizeSliderPreviewLightweight(idx) {
    const cfg = state.penConfigs[idx];
    if (!cfg) return;
    if (els.popSizeValue) els.popSizeValue.textContent = `${cfg.thickness}px`;
    if (els.popStrokePath) {
      const strokePx = Math.max(1.4, Math.min(cfg.isHighlighter ? 16 : 10, cfg.thickness * (cfg.isHighlighter ? 0.52 : 0.95)));
      els.popStrokePath.setAttribute('d', 'M12 16 C 58 6, 98 22, 148 12 S 188 10, 208 14');
      els.popStrokePath.setAttribute('fill', 'none');
      els.popStrokePath.setAttribute('stroke', cfg.color);
      els.popStrokePath.setAttribute('stroke-width', String(strokePx));
      els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
      if (cfg.dashed) {
        els.popStrokePath.setAttribute('stroke-dasharray', `${Math.max(7, strokePx * 2.5)} ${Math.max(5, strokePx * 1.8)}`);
      } else {
        els.popStrokePath.removeAttribute('stroke-dasharray');
      }
    }
    if (els.popPen) {
      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
    }
  }

  function applyEraserConfig() {
    const tool = state.tools.eraser;
    if (!tool) return;
    if (typeof tool.setThickness === 'function') tool.setThickness(state.eraserConfig.thickness);
    const modeVal = typeof tool.getModeValue === 'function' ? tool.getModeValue() : null;
    if (modeVal && typeof modeVal.set === 'function') {
      modeVal.set(state.eraserConfig.mode);
    }
  }

  function applySelectConfig() {
    const tool = state.tools.select;
    if (!tool || !tool.modeValue || typeof tool.modeValue.set !== 'function') return;
    tool.modeValue.set(state.selectConfig.mode);
  }

  function applyTextConfig() {
    const tool = state.tools.text;
    if (!tool || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(state.textConfig.color, 1));
    if (typeof tool.setFontSize === 'function') tool.setFontSize(state.textConfig.size);
  }

  function syncUndoRedoButtons() {
    const hist = state.editor && state.editor.history;
    if (els.undoBtn) els.undoBtn.disabled = !(hist && hist.undoStackSize > 0);
    if (els.redoBtn) els.redoBtn.disabled = !(hist && hist.redoStackSize > 0);
  }

  function closeToolPopover() {
    state.openPopoverTool = null;
    if (els.toolPopover) els.toolPopover.hidden = true;
    if (els.canvasStage) els.canvasStage.classList.remove('has-popover');
  }

  function renderSwatchRow(container, swatches, activeHex, onPick, { allowCustom = true } = {}) {
    if (!container) return;
    container.innerHTML = '';
    const normActive = String(activeHex || '').toLowerCase();
    let matchedPreset = false;
    swatches.forEach((sw) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = sw.hex.toLowerCase() === normActive;
      if (isActive) matchedPreset = true;
      btn.className = `wb-swatch${isActive ? ' is-active' : ''}`;
      btn.style.backgroundColor = sw.hex;
      btn.style.setProperty('--swatch-ring', sw.hex);
      btn.setAttribute('data-tip', sw.name);
      btn.setAttribute('aria-label', sw.name);
      btn.addEventListener('click', () => onPick(sw.hex));
      container.appendChild(btn);
    });
    if (allowCustom) {
      const wrap = document.createElement('label');
      wrap.className = `wb-swatch-custom${!matchedPreset ? ' is-active' : ''}`;
      wrap.setAttribute('data-tip', '自定义颜色');
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = /^#[0-9a-f]{6}$/i.test(activeHex || '') ? activeHex : '#1e293b';
      picker.setAttribute('aria-label', '自定义颜色');
      picker.addEventListener('input', () => onPick(picker.value));
      wrap.appendChild(picker);
      container.appendChild(wrap);
    }
  }

  function syncPopoverContents(toolKey) {
    const panes = [els.popPen, els.popLaser, els.popSpace, els.popEraser, els.popSelect, els.popText];
    panes.forEach((p) => { if (p) p.hidden = true; });

    if (toolKey.startsWith('pen-')) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg || !els.popPen) return;
      els.popPen.hidden = false;
      const swatches = cfg.isHighlighter ? HIGHLIGHT_SWATCHES : INK_SWATCHES;
      renderSwatchRow(els.popColors, swatches, cfg.color, (hex) => {
        cfg.color = hex;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(toolKey);
      });
      els.popSizeSlider.max = String(cfg.max || 24);
      els.popSizeSlider.value = String(cfg.thickness);
      els.popSizeValue.textContent = `${cfg.thickness}px`;
      if (els.popStrokePath) {
        const strokePx = Math.max(1.4, Math.min(20, cfg.thickness * (cfg.isHighlighter ? 0.56 : 1.05)));
        const engine = window.WhiteboardInkEngine;
        const canPreviewNib = Boolean(
          !cfg.isHighlighter
          && !cfg.dashed
          && engine
          && typeof engine.computeWritingStrokeOutline === 'function'
          && typeof engine.outlineToSvgPathD === 'function'
        );
        if (canPreviewNib) {
          const demoSamples = [];
          for (let k = 0; k <= 24; k += 1) {
            const u = k / 24;
            const x = 14 + u * 192;
            const y = 14 + Math.sin(u * Math.PI * 2.15) * 5.2;
            const speedBoost = u > 0.72 ? 4 : 18;
            const w = strokePx * (0.86 + Math.sin(u * Math.PI) * 0.28);
            demoSamples.push({ x, y, width: w, time: k * speedBoost });
          }
          const demoOutline = engine.computeWritingStrokeOutline(demoSamples, {
            nib: cfg.nib || 'fountain',
            scale: 1,
            isFinal: true,
            pressureEnabled: Boolean(cfg.pressure),
          });
          const demoD = engine.outlineToSvgPathD(demoOutline);
          if (demoD) {
            els.popStrokePath.setAttribute('d', demoD);
            els.popStrokePath.setAttribute('fill', cfg.color);
            els.popStrokePath.setAttribute('fill-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
            els.popStrokePath.setAttribute('stroke', 'none');
            els.popStrokePath.removeAttribute('stroke-dasharray');
          }
        } else {
          els.popStrokePath.setAttribute('d', 'M12 16 C 58 6, 98 22, 148 12 S 188 10, 208 14');
          els.popStrokePath.setAttribute('fill', 'none');
          els.popStrokePath.setAttribute('stroke', cfg.color);
          els.popStrokePath.setAttribute('stroke-width', String(strokePx));
          els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
          if (cfg.dashed) {
            els.popStrokePath.setAttribute('stroke-dasharray', `${Math.max(7, strokePx * 2.5)} ${Math.max(5, strokePx * 1.8)}`);
          } else {
            els.popStrokePath.removeAttribute('stroke-dasharray');
          }
        }
      }

      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
      if (els.popNibRow) {
        els.popNibRow.hidden = Boolean(cfg.isHighlighter);
      }
      if (els.popNib) {
        const activeNib = cfg.nib || 'fountain';
        els.popNib.querySelectorAll('button[data-nib]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.nib === activeNib);
        });
      }
      if (els.popLineStyle) {
        els.popLineStyle.querySelectorAll('button[data-line-style]').forEach((btn) => {
          btn.classList.toggle('is-active', (btn.dataset.lineStyle === 'dashed') === Boolean(cfg.dashed));
        });
      }
      els.popShapes.querySelectorAll('button[data-shape]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.shape === cfg.shape);
      });
      if (els.popStabBtn) els.popStabBtn.setAttribute('aria-pressed', String(Boolean(cfg.stabilization)));
      if (els.popAutoShapeBtn) els.popAutoShapeBtn.setAttribute('aria-pressed', String(Boolean(cfg.autocorrect)));
      if (els.popScratchBtn) els.popScratchBtn.setAttribute('aria-pressed', String(Boolean(cfg.scratchErase)));
      if (els.popSnapBtn) els.popSnapBtn.setAttribute('aria-pressed', String(Boolean(cfg.snapAnchors)));
      if (els.popPressureBtn) els.popPressureBtn.setAttribute('aria-pressed', String(Boolean(cfg.pressure)));
      if (els.popVelocityPressureBtn) {
        els.popVelocityPressureBtn.hidden = Boolean(cfg.isHighlighter);
        els.popVelocityPressureBtn.setAttribute('aria-pressed', String(Boolean(state.velocityPressure)));
      }
      if (els.popPressureCurveRow) {
        els.popPressureCurveRow.hidden = Boolean(cfg.isHighlighter || !cfg.pressure);
      }
      if (els.popPressureCurve) {
        els.popPressureCurve.querySelectorAll('button[data-pressure-curve]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.pressureCurve === state.pressureCurve);
        });
      }
      if (els.stylusStatusBar) {
        els.stylusStatusBar.hidden = Boolean(cfg.isHighlighter || !cfg.pressure);
        if (!els.stylusStatusBar.hidden) updateStylusStatusUi({ force: true });
      }
      if (els.popHoldDelayRow) els.popHoldDelayRow.hidden = !cfg.autocorrect;
      if (els.popHoldDelay) {
        els.popHoldDelay.querySelectorAll('button[data-hold-ms]').forEach((btn) => {
          btn.classList.toggle('is-active', Number(btn.dataset.holdMs) === state.holdDelayMs);
        });
      }
    } else if (toolKey === 'laser' && els.popLaser) {
      els.popLaser.hidden = false;
      if (els.popLaserMode) {
        els.popLaserMode.querySelectorAll('button[data-laser-mode]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.laserMode === state.laserConfig.mode);
        });
      }
      renderSwatchRow(els.popLaserColors, LASER_SWATCHES, state.laserConfig.color, (hex) => {
        state.laserConfig.color = hex;
        saveLaserConfig();
        syncPopoverContents('laser');
      }, { allowCustom: false });
    } else if (toolKey === 'space' && els.popSpace) {
      els.popSpace.hidden = false;
    } else if (toolKey === 'eraser' && els.popEraser) {
      els.popEraser.hidden = false;
      els.popEraserMode.querySelectorAll('button[data-eraser-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.eraserMode === state.eraserConfig.mode);
      });
      els.popEraserSlider.value = String(state.eraserConfig.thickness);
      els.popEraserValue.textContent = `${state.eraserConfig.thickness}px`;
    } else if (toolKey === 'select' && els.popSelect) {
      els.popSelect.hidden = false;
      els.popSelectMode.querySelectorAll('button[data-select-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.selectMode === state.selectConfig.mode);
      });
    } else if (toolKey === 'text' && els.popText) {
      els.popText.hidden = false;
      renderSwatchRow(els.popTextColors, INK_SWATCHES, state.textConfig.color, (hex) => {
        state.textConfig.color = hex;
        applyTextConfig();
        syncPopoverContents(toolKey);
      });
      els.popTextSizes.querySelectorAll('button[data-text-size]').forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.textSize) === state.textConfig.size);
      });
    }
  }

  function openToolPopover(toolKey, anchorBtn) {
    if (!els.toolPopover || !els.canvasStage) return;
    const supported = ['pen-0', 'pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser', 'space', 'eraser', 'select', 'text'];
    if (!supported.includes(toolKey)) {
      closeToolPopover();
      return;
    }
    state.openPopoverTool = toolKey;
    syncPopoverContents(toolKey);
    els.toolPopover.hidden = false;
    els.canvasStage.classList.add('has-popover');

    // 紧贴点击图标的正下方对齐，且指向箭头精确对准按钮中心
    const stageRect = els.canvasStage.getBoundingClientRect();
    const btnRect = anchorBtn ? anchorBtn.getBoundingClientRect() : null;
    const popW = els.toolPopover.offsetWidth || 256;
    const anchorCenterX = btnRect
      ? (btnRect.left - stageRect.left) + (btnRect.width / 2)
      : stageRect.width / 2;
    let left = anchorCenterX - (popW / 2);
    left = Math.max(12, Math.min(stageRect.width - popW - 12, left));
    els.toolPopover.style.left = `${Math.round(left)}px`;
    if (els.popoverArrow) {
      const arrowLeft = Math.max(18, Math.min(popW - 18, anchorCenterX - left));
      els.popoverArrow.style.left = `${Math.round(arrowLeft)}px`;
    }
  }

  function selectTool(toolKey, { togglePopover = false, anchorBtn = null } = {}) {
    const wasActive = state.activeTool === toolKey;
    state.activeTool = toolKey;
    syncCanvasStageCursorAttr();
    if (els.toolDock) {
      els.toolDock.querySelectorAll('button[data-tool]').forEach((btn) => {
        const active = btn.dataset.tool === toolKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    const isLaser = toolKey === 'laser';
    const isSpace = toolKey === 'space';

    if (els.laserCanvas) {
      els.laserCanvas.classList.toggle('is-interactive', isLaser);
      if (!isLaser) {
        state.laserState.pointerDown = false;
        state.laserState.hoverPt = null;
        state.laserState.activeLinger = null;
      } else {
        ensureLaserLoop();
      }
    }
    syncInsertSpaceOverlay(isSpace);

    if (!isLaser && !isSpace) {
      let target = null;
      if (toolKey.startsWith('pen-')) target = state.tools.pens[Number(toolKey.slice(4))];
      else if (toolKey === 'eraser') target = state.tools.eraser;
      else if (toolKey === 'select') target = state.tools.select;
      else if (toolKey === 'text') target = state.tools.text;
      else if (toolKey === 'pan') target = state.tools.pan;

      if (target && typeof target.setEnabled === 'function') {
        target.setEnabled(true);
      }
    }

    if (toolKey !== 'select') {
      hideLassoMagicBar();
    } else {
      setTimeout(() => syncLassoMagicBar(), 20);
    }
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
    if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();

    if (togglePopover && wasActive) {
      if (state.openPopoverTool === toolKey) closeToolPopover();
      else openToolPopover(toolKey, anchorBtn);
    } else {
      closeToolPopover();
    }
  }

  function clearCurrentCanvas() {
    if (!state.editor || !window.jsdraw || !window.jsdraw.Erase) return;
    const elements = typeof state.editor.image?.getAllElements === 'function'
      ? state.editor.image.getAllElements()
      : [];
    if (!elements.length) {
      showToast('当前画布已经是空白的', 'info', 1800);
      closeToolPopover();
      return;
    }
    state.editor.dispatch(new window.jsdraw.Erase(elements));
    state.shapeAnchorMap.clear();
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof clearCanvasImageOverlay === 'function') clearCanvasImageOverlay();
    if (typeof hideCardFigBar === 'function') hideCardFigBar();
    if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (state.dismissedAxesPairs) state.dismissedAxesPairs.clear();
    hideSnapPill();
    hideLassoMagicBar();
    closeToolPopover();
    showToast('已清空当前页（按 Ctrl+Z 可撤销）', 'info', 2400);
  }

  // ------------------------- OneNote 级智能图形 / 划拉擦除 / 磁吸 / 激光笔 / 教具引擎 -------------------------

  function collectCanvasAnchorsInScreenSpace(excludeId = null) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!editor?.image || !editor?.viewport || !jd?.Vec2) return [];
    const vp = editor.viewport;
    const visible = vp.visibleRect;
    const elems = typeof editor.image.getElementsIntersectingRegion === 'function' && visible
      ? editor.image.getElementsIntersectingRegion(visible)
      : (typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : []);
    const out = [];
    const seen = new Set();
    const pushPt = (canvasPt, kind) => {
      if (!canvasPt || !Number.isFinite(canvasPt.x) || !Number.isFinite(canvasPt.y)) return;
      const sp = vp.canvasToScreen(jd.Vec2.of(canvasPt.x, canvasPt.y));
      const key = `${Math.round(sp.x / 4)}:${Math.round(sp.y / 4)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ x: sp.x, y: sp.y, kind });
    };

    for (let i = 0; i < elems.length; i += 1) {
      const el = elems[i];
      if (!el || (excludeId && el.getId?.() === excludeId)) continue;
      if (typeof el.isBackground === 'function' && el.isBackground()) continue;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) continue;
      const elId = typeof el.getId === 'function' ? el.getId() : null;
      if (elId && state.shapeAnchorMap.has(elId)) {
        const stored = state.shapeAnchorMap.get(elId);
        for (let j = 0; j < stored.length; j += 1) pushPt(stored[j], stored[j].kind || 'vertex');
        continue;
      }
      // 对于从 SVG 载入或普通手写笔迹，提取起止端点便于辅助线对齐
      if (Array.isArray(el.parts) && el.parts.length > 0 && el.parts.length <= 16) {
        const firstPart = el.parts[0];
        const lastPart = el.parts[el.parts.length - 1];
        if (firstPart?.startPoint) pushPt(firstPart.startPoint, 'endpoint');
        const cmds = lastPart?.commands;
        if (Array.isArray(cmds) && cmds.length > 0) {
          const tail = cmds[cmds.length - 1];
          const tailPt = tail?.endPoint || tail?.point || null;
          if (tailPt) pushPt(tailPt, 'endpoint');
        }
      }
    }
    return out;
  }

  function showActiveSnapRing(screenPt) {
    state.activeSnapRing = screenPt ? { x: screenPt.x, y: screenPt.y, at: performance.now() } : null;
    if (screenPt) ensureLaserLoop();
  }

  function triggerFxRipple(screenX, screenY, color = '#157a5e') {
    state.fxParticles.push({
      kind: 'ripple',
      x: screenX,
      y: screenY,
      color,
      bornAt: performance.now(),
      duration: 460,
    });
    ensureLaserLoop();
  }

  function triggerEraseDissolveFx(bbox) {
    if (!bbox) return;
    const now = performance.now();
    const count = 14;
    for (let i = 0; i < count; i += 1) {
      const x = bbox.minX + Math.random() * Math.max(12, bbox.width);
      const y = bbox.minY + Math.random() * Math.max(12, bbox.height);
      const ang = Math.random() * Math.PI * 2;
      const spd = 18 + Math.random() * 44;
      state.fxParticles.push({
        kind: 'crumb',
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 16,
        r: 2 + Math.random() * 2.5,
        bornAt: now,
        duration: 420 + Math.random() * 180,
      });
    }
    ensureLaserLoop();
  }

  function snapshotElementBBox(el) {
    const b = el?.getBBox?.();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return null;
    return { x: b.x, y: b.y, w: b.w, h: b.h };
  }

  function translateShapeGeometry(shape, dx, dy) {
    if (!shape || (!dx && !dy)) return shape;
    const shiftPt = (p) => (p ? { ...p, x: p.x + dx, y: p.y + dy } : p);
    if (shape.start) shape.start = shiftPt(shape.start);
    if (shape.end) shape.end = shiftPt(shape.end);
    if (typeof shape.cx === 'number') shape.cx += dx;
    if (typeof shape.cy === 'number') shape.cy += dy;
    if (Array.isArray(shape.vertices)) shape.vertices = shape.vertices.map(shiftPt);
    if (Array.isArray(shape.anchors)) shape.anchors = shape.anchors.map(shiftPt);
    if (shape.origin) shape.origin = shiftPt(shape.origin);
    if (typeof shape.minX === 'number') shape.minX += dx;
    if (typeof shape.maxX === 'number') shape.maxX += dx;
    if (typeof shape.minY === 'number') shape.minY += dy;
    if (typeof shape.maxY === 'number') shape.maxY += dy;
    return shape;
  }

  function attachParametricMetadata(element, shape) {
    const engine = window.WhiteboardInkEngine;
    if (!element || !shape || !engine || typeof engine.serializeParametricShape !== 'function') return;
    const json = engine.serializeParametricShape(shape);
    if (!json) return;
    if (typeof element.getLoadSaveData === 'function' && typeof element.attachLoadSaveData === 'function') {
      const store = element.getLoadSaveData();
      if (store && Array.isArray(store.svgAttrs)) {
        const existing = store.svgAttrs.find((pair) => Array.isArray(pair) && pair[0] === 'data-wb-shape');
        if (existing) {
          existing[1] = json;
          return;
        }
      }
      element.attachLoadSaveData('svgAttrs', ['data-wb-shape', json]);
    }
  }

  function restoreParametricShapesFromSvg(svgText, editor) {
    const engine = window.WhiteboardInkEngine;
    if (!svgText || !editor?.image || !engine || typeof engine.deserializeParametricShape !== 'function') return 0;
    if (typeof DOMParser !== 'function') return 0;
    let doc;
    try {
      doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    } catch (_) {
      return 0;
    }
    const taggedPaths = Array.from(doc.querySelectorAll('path[data-wb-shape]'));
    if (!taggedPaths.length) return 0;
    const allElements = editor.image.getAllElements?.() || [];
    const strokes = allElements.filter((el) => el && typeof el.getParts === 'function' && !isQuestionCardComponent(el));
    if (!strokes.length) return 0;

    const usedStrokes = new Set();
    let restored = 0;
    for (let i = 0; i < taggedPaths.length; i += 1) {
      const raw = taggedPaths[i].getAttribute('data-wb-shape');
      const shape = engine.deserializeParametricShape(raw);
      if (!shape) continue;
      const solidSubpaths = engine.buildShapeSubpaths({ ...shape, dashed: false, dashedBackHalf: false });
      const pts = [];
      solidSubpaths.forEach((sp) => (sp.points || []).forEach((p) => pts.push(p)));
      if (!pts.length) continue;
      const expectedBox = engine.bboxOfPoints(pts);

      let bestStroke = null;
      let bestScore = Infinity;
      for (let j = 0; j < strokes.length; j += 1) {
        const st = strokes[j];
        if (usedStrokes.has(st)) continue;
        const b = st.getBBox?.();
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
        const dx = Math.abs(b.x - expectedBox.minX) + Math.abs((b.x + b.w) - expectedBox.maxX);
        const dy = Math.abs(b.y - expectedBox.minY) + Math.abs((b.y + b.h) - expectedBox.maxY);
        const score = dx + dy;
        if (score < bestScore) {
          bestScore = score;
          bestStroke = st;
        }
      }
      if (!bestStroke || bestScore > 28) continue;
      usedStrokes.add(bestStroke);
      const firstPart = bestStroke.getParts?.()[0];
      const strokeColor = firstPart?.style?.stroke?.color || firstPart?.style?.fill || hexToColor4('#1c242b', 1);
      const strokeWidth = Math.max(0.8, Number(firstPart?.style?.stroke?.width) || 3);
      registerSnappedShape({
        element: bestStroke,
        rawStroke: null,
        shapeScreen: shape,
        color: strokeColor,
        widthCanvas: strokeWidth,
        dashLen: 12,
        gapLen: 8,
      });
      if (Array.isArray(shape.anchors) && typeof bestStroke.getId === 'function') {
        state.shapeAnchorMap.set(bestStroke.getId(), shape.anchors);
      }
      restored += 1;
    }
    return restored;
  }

  function registerSnappedShape(entry) {
    const elId = entry?.element?.getId?.();
    if (!elId || !entry.shapeScreen) return null;
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(entry.element, entry.shapeScreen);
    }
    entry.lastBBox = snapshotElementBBox(entry.element);
    entry.createdAt = entry.createdAt || Date.now();
    state.snappedShapeMap.set(elId, entry);
    // 防止超长会话累积过多已删除的旧记录
    if (state.snappedShapeMap.size > 240) {
      const liveSet = new Set(state.editor?.image?.getAllElements?.() || []);
      for (const [key, item] of state.snappedShapeMap.entries()) {
        if (state.snappedShapeMap.size <= 180) break;
        if (!liveSet.has(item.element)) state.snappedShapeMap.delete(key);
      }
    }
    return entry;
  }

  function tryUpgradeToInscribedPolygon(newLineEntry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (
      !newLineEntry?.element ||
      newLineEntry.shapeScreen?.kind !== 'line' ||
      !editor?.image ||
      !editor?.viewport ||
      !jd ||
      !engine ||
      typeof engine.detectInscribedPolygonOnCircle !== 'function'
    ) {
      return null;
    }
    const liveSet = new Set(editor.image.getAllElements?.() || []);
    const liveCircles = [];
    const liveLines = [];
    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element) || !entry.shapeScreen) continue;
      syncSnappedEntryGeometry(entry);
      if (entry.shapeScreen.kind === 'circle') liveCircles.push(entry);
      else if (entry.shapeScreen.kind === 'line' && entry !== newLineEntry) {
        liveLines.push({ id: entry.element.getId(), entry, shape: entry.shapeScreen });
      }
    }
    if (!liveCircles.length || liveLines.length < 2) return null;
    liveLines.push({ id: newLineEntry.element.getId(), entry: newLineEntry, shape: newLineEntry.shapeScreen });

    const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const tolCanvas = 12 / scale;
    for (let i = liveCircles.length - 1; i >= 0; i -= 1) {
      const circleEntry = liveCircles[i];
      const detected = engine.detectInscribedPolygonOnCircle(circleEntry.shapeScreen, liveLines, tolCanvas);
      if (!detected || !detected.shape || !Array.isArray(detected.consumedItems) || detected.consumedItems.length < 3) {
        continue;
      }
      const consumedEntries = detected.consumedItems.map((it) => it.entry).filter(Boolean);
      const consumedElements = consumedEntries.map((e) => e.element).filter((el) => liveSet.has(el));
      if (consumedElements.length < 3) continue;

      const subpaths = engine.buildShapeSubpaths(detected.shape, {
        dashLen: newLineEntry.dashLen || 12 / scale,
        gapLen: newLineEntry.gapLen || 8 / scale,
      });
      const polyStroke = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
        color: newLineEntry.color,
        widthCanvas: newLineEntry.widthCanvas,
        isScreenSpace: false,
      });
      if (!polyStroke) continue;
      attachParametricMetadata(polyStroke, detected.shape);

      const cmd = jd.uniteCommands([
        new jd.Erase(consumedElements),
        jd.EditorImage.addComponent(polyStroke, true),
      ]);
      editor.dispatch(cmd);
      consumedElements.forEach((el) => {
        const cid = el.getId?.();
        if (cid) {
          state.shapeAnchorMap.delete(cid);
          state.snappedShapeMap.delete(cid);
        }
      });
      const polyEntry = registerSnappedShape({
        element: polyStroke,
        rawStroke: null,
        rawElements: consumedElements,
        shapeScreen: detected.shape,
        color: newLineEntry.color,
        widthCanvas: newLineEntry.widthCanvas,
        dashLen: newLineEntry.dashLen || 12 / scale,
        gapLen: newLineEntry.gapLen || 8 / scale,
      });
      if (polyEntry && Array.isArray(detected.shape.anchors)) {
        state.shapeAnchorMap.set(polyStroke.getId(), detected.shape.anchors);
      }
      state.activeParamShapeEntry = polyEntry;
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(`已识别为${detected.shape.label}（可拖动顶点沿圆周滑动 · Ctrl+Z 改回自由画）`, 'info', 2800);
      return polyEntry;
    }
    return null;
  }

  function getActiveParametricShapeEntry() {
    const entry = state.activeParamShapeEntry || state.lastSnappedEntry;
    if (!entry?.element || !entry.shapeScreen) return null;
    const liveElems = state.editor?.image?.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) {
      if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = null;
      return null;
    }
    syncSnappedEntryGeometry(entry);
    return entry;
  }

  function hitParametricHandleAtClient(clientX, clientY) {
    const entry = getActiveParametricShapeEntry();
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry || !editor?.viewport || !jd?.Vec2 || !engine?.getParametricHandles) return null;
    const screenPt = getCanvasHitPointFromClient(clientX, clientY);
    if (!screenPt) return null;
    const handles = engine.getParametricHandles(entry.shapeScreen);
    if (!handles.length) return null;
    let best = null;
    let bestDist = 13;
    for (let i = 0; i < handles.length; i += 1) {
      const h = handles[i];
      const sp = editor.viewport.canvasToScreen(jd.Vec2.of(h.x, h.y));
      const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
      if (d <= bestDist) {
        bestDist = d;
        best = { entry, handle: h, dist: d };
      }
    }
    return best;
  }

  function beginParametricHandleDrag(evt, entry, handle) {
    state.paramHandleDrag = {
      active: true,
      entry,
      handleId: handle.id,
      pointerId: evt.pointerId,
      previewShape: window.WhiteboardInkEngine.cloneShape(entry.shapeScreen),
      hint: '',
      degenerate: false,
      moved: false,
    };
    state.activeParamShapeEntry = entry;
    hideSnapPill();
    els.canvasStage?.classList.add('is-param-handle-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function updateParametricHandleDrag(evt) {
    const drag = state.paramHandleDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!drag?.active || !drag.entry || !editor?.viewport || !jd?.Vec2 || !engine?.applyParametricHandleDrag) return;
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return;
    const canvasVec = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const res = engine.applyParametricHandleDrag(
      drag.entry.shapeScreen,
      drag.handleId,
      { x: canvasVec.x, y: canvasVec.y },
      { shiftKey: Boolean(evt.shiftKey || state.keyHold.shift) },
    );
    drag.previewShape = res.shape;
    drag.hint = res.hint || '';
    drag.degenerate = Boolean(res.degenerate);
    drag.moved = true;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function cancelParametricHandleDrag() {
    if (!state.paramHandleDrag?.active) return;
    state.paramHandleDrag.active = false;
    state.paramHandleDrag.entry = null;
    state.paramHandleDrag.previewShape = null;
    state.paramHandleDrag.pointerId = null;
    els.canvasStage?.classList.remove('is-param-handle-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function finishParametricHandleDrag() {
    const drag = state.paramHandleDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!drag?.active) return;
    const { entry, previewShape, hint, degenerate, moved } = drag;
    cancelParametricHandleDrag();
    if (!moved || !entry?.element || !previewShape || !editor?.image || !jd || !engine) return;
    if (degenerate) {
      showToast('顶点接近重合或共线退化，已取消本次变形', 'info', 2000);
      return;
    }
    const subpaths = engine.buildShapeSubpaths(previewShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return;
    attachParametricMetadata(rebuilt, previewShape);
    const cmd = jd.uniteCommands([
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ]);
    editor.dispatch(cmd);
    const oldId = entry.element.getId?.();
    if (oldId) {
      state.shapeAnchorMap.delete(oldId);
      state.snappedShapeMap.delete(oldId);
    }
    const nextEntry = registerSnappedShape({
      ...entry,
      element: rebuilt,
      shapeScreen: previewShape,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    });
    if (nextEntry && Array.isArray(previewShape.anchors)) {
      state.shapeAnchorMap.set(rebuilt.getId(), previewShape.anchors);
    }
    state.activeParamShapeEntry = nextEntry;
    if (hint) showToast(`${hint}（Ctrl+Z 可撤销）`, 'info', 1800);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function syncSnappedEntryGeometry(entry) {
    if (!entry?.element || !entry.shapeScreen) return;
    const curBBox = snapshotElementBBox(entry.element);
    if (!curBBox) return;
    if (entry.lastBBox) {
      const dx = curBBox.x - entry.lastBBox.x;
      const dy = curBBox.y - entry.lastBBox.y;
      const dw = Math.abs(curBBox.w - entry.lastBBox.w);
      const dh = Math.abs(curBBox.h - entry.lastBBox.h);
      if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && dw < 2 && dh < 2) {
        translateShapeGeometry(entry.shapeScreen, dx, dy);
        if (typeof attachParametricMetadata === 'function') {
          attachParametricMetadata(entry.element, entry.shapeScreen);
        }
        const elId = entry.element.getId?.();
        if (elId && state.shapeAnchorMap.has(elId)) {
          state.shapeAnchorMap.set(
            elId,
            state.shapeAnchorMap.get(elId).map((a) => ({ ...a, x: a.x + dx, y: a.y + dy })),
          );
        }
      }
    }
    entry.lastBBox = curBBox;
  }

  function pointToCanvasSegmentDist(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
    return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
  }

  function distanceToShapeCanvas(ptCanvas, shapeCanvas, engine) {
    if (!ptCanvas || !shapeCanvas || !engine) return Infinity;
    // 命测时按实线路径计算，确保右键点在虚线间隙上也能稳定命中
    const solidShape = { ...shapeCanvas, dashed: false, dashedBackHalf: false };
    const subpaths = engine.buildShapeSubpaths(solidShape);
    let best = Infinity;
    for (let i = 0; i < subpaths.length; i += 1) {
      const pts = subpaths[i]?.points;
      if (!Array.isArray(pts) || pts.length < 2) continue;
      for (let j = 1; j < pts.length; j += 1) {
        const d = pointToCanvasSegmentDist(ptCanvas.x, ptCanvas.y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y);
        if (d < best) best = d;
      }
    }
    return best;
  }

  function isPointInsideClosedShape(ptCanvas, shapeCanvas) {
    if (!ptCanvas || !shapeCanvas) return false;
    if (shapeCanvas.kind === 'circle' || shapeCanvas.kind === 'ellipse') {
      const rx = Math.max(1e-6, Number(shapeCanvas.rx) || 0);
      const ry = Math.max(1e-6, Number(shapeCanvas.ry) || 0);
      const dx = ptCanvas.x - shapeCanvas.cx;
      const dy = ptCanvas.y - shapeCanvas.cy;
      const rot = -(Number(shapeCanvas.rotation) || 0);
      const lx = dx * Math.cos(rot) - dy * Math.sin(rot);
      const ly = dx * Math.sin(rot) + dy * Math.cos(rot);
      return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
    }
    if (Array.isArray(shapeCanvas.vertices) && shapeCanvas.vertices.length >= 3) {
      const verts = shapeCanvas.vertices;
      let inside = false;
      for (let i = 0, j = verts.length - 1; i < verts.length; j = i, i += 1) {
        const xi = verts[i].x;
        const yi = verts[i].y;
        const xj = verts[j].x;
        const yj = verts[j].y;
        const intersect = ((yi > ptCanvas.y) !== (yj > ptCanvas.y))
          && (ptCanvas.x < ((xj - xi) * (ptCanvas.y - yi)) / ((yj - yi) || 1e-9) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    }
    return false;
  }

  function extractPartPointsCanvas(part) {
    const pts = [];
    const pushPt = (p) => {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        pts.push({ x: p.x, y: p.y });
      }
    };
    if (part?.startPoint) pushPt(part.startPoint);
    const cmds = Array.isArray(part?.commands) ? part.commands : [];
    for (let i = 0; i < cmds.length; i += 1) {
      const cmd = cmds[i];
      if (!cmd) continue;
      if (cmd.controlPoint) pushPt(cmd.controlPoint);
      if (cmd.controlPoint1) pushPt(cmd.controlPoint1);
      if (cmd.controlPoint2) pushPt(cmd.controlPoint2);
      if (cmd.point) pushPt(cmd.point);
      else if (cmd.endPoint) pushPt(cmd.endPoint);
    }
    if (pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-4) {
      pts.pop();
    }
    return pts;
  }

  function inferStraightLineEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const baseHitTolCanvas = 24 / scale;
    if (
      canvasPt.x < bbox.x - baseHitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + baseHitTolCanvas ||
      canvasPt.y < bbox.y - baseHitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + baseHitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || !parts.length || parts.length > 120) return null;

    const fitCanvasPointsAsLine = (pts) => {
      if (!pts || pts.length < 2) return null;
      let mx = 0;
      let my = 0;
      for (let i = 0; i < pts.length; i += 1) {
        mx += pts[i].x;
        my += pts[i].y;
      }
      mx /= pts.length;
      my /= pts.length;
      let cxx = 0;
      let cyy = 0;
      let cxy = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const dx = pts[i].x - mx;
        const dy = pts[i].y - my;
        cxx += dx * dx;
        cyy += dy * dy;
        cxy += dx * dy;
      }
      const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const nx = -uy;
      const ny = ux;

      let minT = Infinity;
      let maxT = -Infinity;
      let maxPerp = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const dx = pts[i].x - mx;
        const dy = pts[i].y - my;
        const t = dx * ux + dy * uy;
        const p = Math.abs(dx * nx + dy * ny);
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
        if (p > maxPerp) maxPerp = p;
      }
      const lenCanvas = maxT - minT;
      const lenScreen = lenCanvas * scale;
      if (lenScreen < 20) return null;
      return {
        start: { x: mx + ux * minT, y: my + uy * minT },
        end: { x: mx + ux * maxT, y: my + uy * maxT },
        lenCanvas,
        lenScreen,
        maxPerpCanvas: maxPerp,
        maxPerpScreen: maxPerp * scale,
        mx,
        my,
        ux,
        uy,
        nx,
        ny,
        minT,
        maxT,
      };
    };

    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;

    let inferredStart = null;
    let inferredEnd = null;
    let isDashed = false;
    let color = null;
    let widthCanvas = 3 / scale;

    if (strokeStyle && parts.length === 1) {
      const pts = extractPartPointsCanvas(parts[0]);
      if (pts.length < 2) return null;
      const isExactSegment = pts.length === 2;
      const fit = fitCanvasPointsAsLine(pts);
      if (!fit) return null;
      if (!isExactSegment) {
        if (fit.lenScreen < 28) return null;
        const pathLen = engine.polylineLength(pts);
        const chord = engine.dist(pts[0], pts[pts.length - 1]);
        if (chord * scale < 24 || pathLen / Math.max(1e-6, chord) > 1.18) return null;
        if (fit.maxPerpScreen > Math.max(8, fit.lenScreen * 0.065)) return null;
      }
      inferredStart = isExactSegment ? pts[0] : fit.start;
      inferredEnd = isExactSegment ? pts[1] : fit.end;
      color = strokeStyle.color;
      widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    } else if (strokeStyle && parts.length >= 2) {
      const allPts = [];
      for (let i = 0; i < parts.length; i += 1) {
        const pStyle = parts[i]?.style;
        if (!pStyle?.stroke || pStyle.stroke.width <= 0) return null;
        const pts = extractPartPointsCanvas(parts[i]);
        if (pts.length < 2 || pts.length > 4) return null;
        for (let j = 0; j < pts.length; j += 1) allPts.push(pts[j]);
      }
      const fit = fitCanvasPointsAsLine(allPts);
      const strokeScreenW = (Number(strokeStyle.width) || (3 / scale)) * scale;
      if (!fit || fit.lenScreen < 24 || fit.maxPerpScreen > Math.max(5, strokeScreenW + 2.5)) return null;
      inferredStart = fit.start;
      inferredEnd = fit.end;
      isDashed = true;
      color = strokeStyle.color;
      widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    } else if (!strokeStyle && fillStyle && parts.length === 1) {
      const pts = extractPartPointsCanvas(parts[0]);
      if (pts.length < 4) return null;
      const fit = fitCanvasPointsAsLine(pts);
      if (!fit || fit.lenScreen < 28) return null;
      if (fit.maxPerpScreen > Math.max(10, fit.lenScreen * 0.075)) return null;
      if (fit.lenScreen / Math.max(1, fit.maxPerpScreen * 2) < 4.5) return null;

      let estWidthCanvas = fit.maxPerpCanvas * 2;
      if (pts.length > 6) {
        const slices = [];
        for (let s = 0; s < 3; s += 1) {
          const centerT = fit.minT + fit.lenCanvas * (0.25 + s * 0.25);
          const halfWin = fit.lenCanvas * 0.12;
          let lo = Infinity;
          let hi = -Infinity;
          let count = 0;
          for (let i = 0; i < pts.length; i += 1) {
            const dx = pts[i].x - fit.mx;
            const dy = pts[i].y - fit.my;
            const t = dx * fit.ux + dy * fit.uy;
            if (Math.abs(t - centerT) <= halfWin) {
              const p = dx * fit.nx + dy * fit.ny;
              if (p < lo) lo = p;
              if (p > hi) hi = p;
              count += 1;
            }
          }
          if (count >= 2 && hi > lo) slices.push(hi - lo);
        }
        if (slices.length) {
          slices.sort((a, b) => a - b);
          estWidthCanvas = slices[Math.floor(slices.length / 2)];
        }
      }
      inferredStart = fit.start;
      inferredEnd = fit.end;
      color = fillStyle;
      widthCanvas = Math.max(0.8, Math.min(28 / scale, estWidthCanvas || (3 / scale)));
    } else {
      return null;
    }

    if (!inferredStart || !inferredEnd || !color) return null;
    const strokeScreenW = widthCanvas * scale;
    const hitTolScreen = Math.max(24, strokeScreenW / 2 + 16);
    const distCanvas = pointToCanvasSegmentDist(
      canvasPt.x,
      canvasPt.y,
      inferredStart.x,
      inferredStart.y,
      inferredEnd.x,
      inferredEnd.y,
    );
    if (distCanvas * scale > hitTolScreen) return null;

    const shapeCanvas = engine.recomputeAnchors({
      kind: 'line',
      label: '直线',
      start: inferredStart,
      end: inferredEnd,
      dashed: isDashed,
    });
    const thicknessPx = Math.max(1.5, strokeScreenW);
    return {
      distScreen: distCanvas * scale,
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function inferAxesEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const hitTolScreen = 24;
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || parts.length < 4 || parts.length > 180) return null;
    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;
    if (!strokeStyle || fillStyle) return null;

    const p0 = extractPartPointsCanvas(parts[0]);
    const p1 = extractPartPointsCanvas(parts[1]);
    const p2 = extractPartPointsCanvas(parts[2]);
    const p3 = extractPartPointsCanvas(parts[3]);
    if (p0.length !== 2 || p1.length !== 3 || p2.length !== 2 || p3.length !== 3) return null;
    if (Math.abs(p0[0].y - p0[1].y) * scale > 2 || Math.abs(p2[0].x - p2[1].x) * scale > 2) return null;

    const minX = Math.min(p0[0].x, p0[1].x);
    const maxX = Math.max(p0[0].x, p0[1].x);
    const minY = Math.min(p2[0].y, p2[1].y);
    const maxY = Math.max(p2[0].y, p2[1].y);
    if ((maxX - minX) * scale < 24 || (maxY - minY) * scale < 24) return null;

    const origin = { x: (p2[0].x + p2[1].x) / 2, y: (p0[0].y + p0[1].y) / 2 };
    if (origin.x < minX - 2 / scale || origin.x > maxX + 2 / scale) return null;
    if (origin.y < minY - 2 / scale || origin.y > maxY + 2 / scale) return null;

    // 校验坐标轴箭头尖端（parts[1][1] 在 +x 端，parts[3][1] 在 +y 端）
    const xTip = { x: maxX, y: origin.y };
    const yTip = { x: origin.x, y: minY };
    if (
      Math.hypot(p1[1].x - xTip.x, p1[1].y - xTip.y) * scale > 4 ||
      Math.hypot(p3[1].x - yTip.x, p3[1].y - yTip.y) * scale > 4
    ) {
      return null;
    }

    const distX = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, minX, origin.y, maxX, origin.y);
    const distY = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, origin.x, maxY, origin.x, minY);
    const distScreen = Math.min(distX, distY) * scale;
    const widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    const effectiveTol = Math.max(hitTolScreen, (widthCanvas * scale) / 2 + 16);
    if (distScreen > effectiveTol) return null;

    const shapeCanvas = engine.recomputeAnchors({
      kind: 'axes',
      label: '直角坐标系',
      minX,
      maxX,
      minY,
      maxY,
      origin,
      dashed: false,
    });
    const thicknessPx = Math.max(1.5, widthCanvas * scale);
    return {
      distScreen,
      isOutline: true,
      area: Math.max(1, bbox.w * bbox.h),
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color: strokeStyle.color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function inferClosedShapeEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const diagScreen = Math.hypot(bbox.w, bbox.h) * scale;
    if (diagScreen < 22) return null;

    const hitTolScreen = 18;
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || !parts.length || parts.length > 140) return null;
    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;
    // 仅识别规则描边图形，绝不误判自由压感手写曲线/半圆/字母
    if (!strokeStyle || fillStyle) return null;

    for (let i = 1; i < parts.length; i += 1) {
      const ps = parts[i]?.style;
      if (!ps?.stroke || ps.stroke.width <= 0 || (ps.fill && ps.fill.a > 0)) return null;
    }

    const widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    const thicknessPx = Math.max(1.5, widthCanvas * scale);
    const effectiveTol = Math.max(hitTolScreen, thicknessPx / 2 + 12);

    let shapeCanvas = null;
    if (parts.length === 1) {
      const part = parts[0];
      const cmds = Array.isArray(part?.commands) ? part.commands : [];
      if (!part?.startPoint || cmds.length < 3) return null;
      const tailCmd = cmds[cmds.length - 1];
      const tailPt = tailCmd?.point || tailCmd?.endPoint || null;
      if (!tailPt) return null;
      const closeGapScreen = Math.hypot(part.startPoint.x - tailPt.x, part.startPoint.y - tailPt.y) * scale;
      if (closeGapScreen > Math.max(8, diagScreen * 0.06)) return null;

      const pts = extractPartPointsCanvas(part);
      if (pts.length === 3) {
        shapeCanvas = engine.recomputeAnchors({
          kind: 'triangle',
          label: '三角形',
          vertices: pts.map((p) => ({ x: p.x, y: p.y })),
          dashed: false,
        });
      } else if (pts.length === 4) {
        shapeCanvas = engine.recomputeAnchors({
          kind: 'rect',
          label: '矩形',
          vertices: pts.map((p) => ({ x: p.x, y: p.y })),
          dashed: false,
        });
      } else if (pts.length >= 10 && typeof engine.recognizeShape === 'function') {
        const scaledLoop = pts.concat([pts[0]]).map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const rec = engine.recognizeShape(scaledLoop, { minDimPx: 20 });
        if (rec && !['line', 'arrow', 'arc'].includes(rec.kind)) {
          shapeCanvas = scaleShapeCoordinates(rec, 1 / scale, engine);
        }
      }
    } else if (parts.length === 2) {
      // 重载后的实线箭头（parts[0] 为 2 点箭杆，parts[1] 为 3 点箭头 V 字折线 [left, tip, right]）
      const s0 = extractPartPointsCanvas(parts[0]);
      const head = extractPartPointsCanvas(parts[1]);
      if (s0.length === 2 && head.length === 3) {
        const shaftLen = Math.hypot(s0[1].x - s0[0].x, s0[1].y - s0[0].y);
        const h1Len = Math.hypot(head[0].x - head[1].x, head[0].y - head[1].y);
        const h2Len = Math.hypot(head[2].x - head[1].x, head[2].y - head[1].y);
        const tipDistScreen = Math.hypot(head[1].x - s0[1].x, head[1].y - s0[1].y) * scale;
        if (
          shaftLen * scale >= 24 &&
          h1Len * scale >= 6 && h2Len * scale >= 6 &&
          Math.max(h1Len, h2Len) <= shaftLen * 0.48 &&
          tipDistScreen <= 4
        ) {
          shapeCanvas = engine.recomputeAnchors({
            kind: 'arrow',
            label: '箭头',
            start: { x: s0[0].x, y: s0[0].y },
            end: { x: s0[1].x, y: s0[1].y },
            headSize: (h1Len + h2Len) / 2,
            dashed: false,
          });
        }
      }
    }

    if (!shapeCanvas && parts.length >= 2 && typeof engine.recognizeShape === 'function') {
      // 重载后的虚线圆/椭圆/三角形/四边形或 3D 半虚线圆
      const allPts = [];
      for (let i = 0; i < parts.length; i += 1) {
        const pts = extractPartPointsCanvas(parts[i]);
        for (let j = 0; j < pts.length; j += 1) allPts.push(pts[j]);
      }
      if (allPts.length >= 6) {
        const closeGapScreen = Math.hypot(allPts[0].x - allPts[allPts.length - 1].x, allPts[0].y - allPts[allPts.length - 1].y) * scale;
        if (closeGapScreen <= Math.max(48, diagScreen * 0.35)) {
          const scaledLoop = allPts.concat([allPts[0]]).map((p) => ({ x: p.x * scale, y: p.y * scale }));
          const rec = engine.recognizeShape(scaledLoop, { minDimPx: 20 });
          if (rec && !['line', 'arrow', 'arc'].includes(rec.kind)) {
            shapeCanvas = scaleShapeCoordinates(rec, 1 / scale, engine);
            const firstPts = extractPartPointsCanvas(parts[0]);
            if ((shapeCanvas.kind === 'circle' || shapeCanvas.kind === 'ellipse') && firstPts.length >= 16) {
              shapeCanvas.dashedBackHalf = true;
              shapeCanvas.dashed = false;
            } else {
              shapeCanvas.dashed = true;
              shapeCanvas.dashedBackHalf = false;
            }
          }
        }
      }
    }

    if (!shapeCanvas) return null;
    const isArrow = shapeCanvas.kind === 'arrow';
    const tol = isArrow ? Math.max(24, thicknessPx / 2 + 16) : effectiveTol;
    const distScreen = distanceToShapeCanvas(canvasPt, shapeCanvas, engine) * scale;
    const hitOutline = distScreen <= tol;
    const hitInterior = !isArrow && isPointInsideClosedShape(canvasPt, shapeCanvas);
    if (!hitOutline && !hitInterior) return null;

    return {
      distScreen: hitOutline ? distScreen : Infinity,
      isOutline: hitOutline,
      area: Math.max(1, bbox.w * bbox.h),
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color: strokeStyle.color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function scaleShapeCoordinates(shape, factor, engine) {
    if (!shape || !Number.isFinite(factor)) return shape;
    const copy = engine.cloneShape(shape);
    const sc = (p) => (p ? { ...p, x: p.x * factor, y: p.y * factor } : p);
    if (copy.start) copy.start = sc(copy.start);
    if (copy.end) copy.end = sc(copy.end);
    if (typeof copy.cx === 'number') copy.cx *= factor;
    if (typeof copy.cy === 'number') copy.cy *= factor;
    if (typeof copy.rx === 'number') copy.rx *= factor;
    if (typeof copy.ry === 'number') copy.ry *= factor;
    if (typeof copy.r === 'number') copy.r *= factor;
    if (typeof copy.headSize === 'number') copy.headSize *= factor;
    if (Array.isArray(copy.vertices)) copy.vertices = copy.vertices.map(sc);
    if (copy.origin) copy.origin = sc(copy.origin);
    if (typeof copy.minX === 'number') copy.minX *= factor;
    if (typeof copy.maxX === 'number') copy.maxX *= factor;
    if (typeof copy.minY === 'number') copy.minY *= factor;
    if (typeof copy.maxY === 'number') copy.maxY *= factor;
    return engine.recomputeAnchors(copy);
  }

  function findSnappedShapeAtScreenPoint(screenPt) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!screenPt || !editor?.image || !editor?.viewport || !jd?.Vec2 || !engine) {
      return null;
    }
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.length) return null;
    const liveSet = new Set(liveElems);

    let bestOutline = null;
    let bestOutlineDist = Infinity;
    let bestInterior = null;
    let bestInteriorArea = Infinity;

    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element)) continue;
      syncSnappedEntryGeometry(entry);
      const bbox = entry.lastBBox || snapshotElementBBox(entry.element);
      if (!bbox) continue;
      const strokeScreenW = (entry.widthCanvas || 2) * scale;
      const kind = entry.shapeScreen?.kind || '';
      const isOpenShape = kind === 'line' || kind === 'arrow' || kind === 'arc' || kind === 'axes';
      const hitTolScreen = Math.max(isOpenShape ? 24 : 18, strokeScreenW / 2 + (isOpenShape ? 16 : 12));
      const hitTolCanvas = hitTolScreen / scale;

      if (
        canvasPt.x < bbox.x - hitTolCanvas ||
        canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
        canvasPt.y < bbox.y - hitTolCanvas ||
        canvasPt.y > bbox.y + bbox.h + hitTolCanvas
      ) {
        continue;
      }

      const distCanvas = distanceToShapeCanvas(canvasPt, entry.shapeScreen, engine);
      const distScreen = distCanvas * scale;
      if (distScreen <= hitTolScreen) {
        const isCloser = distScreen < bestOutlineDist - 2;
        const isTieNewer = Math.abs(distScreen - bestOutlineDist) <= 2 && (!bestOutline || (entry.createdAt || 0) > (bestOutline.createdAt || 0));
        if (isCloser || isTieNewer) {
          bestOutline = entry;
          bestOutlineDist = distScreen;
        }
        continue;
      }

      if (!bestOutline && isPointInsideClosedShape(canvasPt, entry.shapeScreen)) {
        const area = Math.max(1, bbox.w * bbox.h);
        if (area < bestInteriorArea) {
          bestInterior = entry;
          bestInteriorArea = area;
        }
      }
    }
    if (bestOutline || bestInterior) {
      return bestOutline || bestInterior;
    }

    // 兜底识别画布上未登记的规则图形（重载后的圆/三角形/矩形/坐标系/箭头，以及直拉/手绘快画直线）
    let bestFallbackOutline = null;
    let bestFallbackDist = Infinity;
    let bestFallbackInterior = null;
    let bestFallbackArea = Infinity;
    for (let i = liveElems.length - 1; i >= 0; i -= 1) {
      const el = liveElems[i];
      const elId = el?.getId?.();
      if (elId && state.snappedShapeMap.has(elId)) continue;
      let inferred = null;
      if (typeof inferAxesEntryFromElement === 'function') {
        inferred = inferAxesEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred && typeof inferClosedShapeEntryFromElement === 'function') {
        inferred = inferClosedShapeEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred) {
        inferred = inferStraightLineEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred) continue;
      const isOutline = inferred.isOutline !== false && Number.isFinite(inferred.distScreen);
      if (isOutline) {
        if (inferred.distScreen < bestFallbackDist - 2) {
          bestFallbackOutline = inferred.entry;
          bestFallbackDist = inferred.distScreen;
        }
      } else if (!bestFallbackOutline) {
        const area = inferred.area || Infinity;
        if (area < bestFallbackArea) {
          bestFallbackInterior = inferred.entry;
          bestFallbackArea = area;
        }
      }
    }
    const chosenFallback = bestFallbackOutline || bestFallbackInterior;
    if (chosenFallback) {
      registerSnappedShape(chosenFallback);
      return chosenFallback;
    }
    return null;
  }

  function getCanvasHitPointFromClient(clientX, clientY) {
    if (!els.canvasHost || !els.canvasStage) return null;
    const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
    const hitRect = (renderArea || els.canvasStage).getBoundingClientRect();
    if (!hitRect || (!hitRect.width && !hitRect.height)) return null;
    return { x: clientX - hitRect.left, y: clientY - hitRect.top };
  }

  function isScreenPointOnShapeEntry(screenPt, entry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!screenPt || !entry?.element || !entry.shapeScreen || !editor?.image || !editor?.viewport || !jd?.Vec2 || !engine) {
      return false;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) return false;
    syncSnappedEntryGeometry(entry);
    const bbox = entry.lastBBox || snapshotElementBBox(entry.element);
    if (!bbox) return false;
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const strokeScreenW = (entry.widthCanvas || 2) * scale;
    const kind = entry.shapeScreen?.kind || '';
    const isOpenShape = kind === 'line' || kind === 'arrow' || kind === 'arc' || kind === 'axes';
    const hitTolScreen = Math.max(isOpenShape ? 24 : 18, strokeScreenW / 2 + (isOpenShape ? 16 : 12));
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return false;
    }
    const distScreen = distanceToShapeCanvas(canvasPt, entry.shapeScreen, engine) * scale;
    if (distScreen <= hitTolScreen) return true;
    return isPointInsideClosedShape(canvasPt, entry.shapeScreen);
  }

  function getActiveMovableShapeEntry() {
    if (state.armedShapeMoveEntry) return state.armedShapeMoveEntry;
    if (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden) {
      return state.lastSnappedEntry;
    }
    return null;
  }

  function setShapeMoveHover(active) {
    if (els.canvasStage) {
      els.canvasStage.classList.toggle('is-shape-move-hover', Boolean(active));
    }
  }

  function armShapeForMove(entry) {
    state.armedShapeMoveEntry = entry || null;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function clearArmedShapeMove() {
    if (!state.armedShapeMoveEntry) {
      if (!state.lastSnappedEntry || !els.snapPill || els.snapPill.hidden) {
        setShapeMoveHover(false);
      }
      return;
    }
    state.armedShapeMoveEntry = null;
    setShapeMoveHover(false);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function translateSnappedEntryBy(entry, dxCanvas, dyCanvas) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!entry?.element || !editor || !jd?.Mat33 || !jd?.Vec2) return false;
    if (!Number.isFinite(dxCanvas) || !Number.isFinite(dyCanvas)) return false;
    if (Math.hypot(dxCanvas, dyCanvas) <= 1e-4) return false;
    const liveElems = editor.image?.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) return false;
    if (typeof entry.element.transformBy !== 'function') return false;

    const mat = jd.Mat33.translation(jd.Vec2.of(dxCanvas, dyCanvas));
    editor.dispatch(entry.element.transformBy(mat));
    translateShapeGeometry(entry.shapeScreen, dxCanvas, dyCanvas);
    entry.lastBBox = snapshotElementBBox(entry.element);

    const elId = entry.element.getId?.();
    if (elId && state.shapeAnchorMap.has(elId)) {
      state.shapeAnchorMap.set(
        elId,
        state.shapeAnchorMap.get(elId).map((a) => ({ ...a, x: a.x + dxCanvas, y: a.y + dyCanvas })),
      );
    }
    return true;
  }

  function renderShapeDragWetInk(drag) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.entry?.element || !editor?.display?.getWetInkRenderer || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) {
      return;
    }
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    const mat = jd.Mat33.translation(jd.Vec2.of(drag.dxCanvas, drag.dyCanvas));
    wet.pushTransform(mat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(mat.inverse())
        : vis;
      drag.entry.element.render(wet, clip);
    } finally {
      wet.popTransform();
    }
  }

  function resetShapeDragState() {
    state.shapeDrag = {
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
    };
  }

  function restoreDetachedDragElement(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !drag.entry?.element || !editor?.image) return;
    drag.detached = false;
    const el = drag.entry.element;
    const alreadyIn = typeof editor.image.findParent === 'function'
      ? Boolean(editor.image.findParent(el))
      : (editor.image.getAllElements?.() || []).includes(el);
    if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
      editor.image.addComponentDirectly(el);
    }
  }

  function cancelShapeDrag() {
    const drag = state.shapeDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedDragElement(drag);
    resetShapeDragState();
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function beginShapeDrag(evt, entry, { mode = 'left', fromSnapPill = false, fromArmedMove = false } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !entry?.element || !editor?.viewport || !jd?.Vec2) return false;
    cancelShapeDrag();
    syncSnappedEntryGeometry(entry);
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return false;
    const startCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    state.shapeDrag = {
      active: true,
      mode,
      entry,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: { x: startCanvas.x, y: startCanvas.y },
      curCanvas: { x: startCanvas.x, y: startCanvas.y },
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: Boolean(fromSnapPill),
      wasFromArmedMove: Boolean(fromArmedMove),
    };
    return true;
  }

  function updateShapeDrag(evt) {
    const drag = state.shapeDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    const thresholdPx = drag.mode === 'right' ? 5 : 3;
    if (!drag.moved) {
      if (moveDistPx < thresholdPx) return true;
      drag.moved = true;
      if (drag.mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      hideSnapPill({ keepArmedMove: true });
      hideAxesPrompt();
      setShapeMoveHover(false);
      if (els.canvasStage) els.canvasStage.classList.add('is-dragging-shape');
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.entry?.element) {
        editor.image.removeElementDirectly(drag.entry.element);
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.shapeDrag === drag && drag.active && drag.moved) {
            renderShapeDragWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    let dx = curCanvas.x - drag.startCanvas.x;
    let dy = curCanvas.y - drag.startCanvas.y;
    if (state.keyHold.shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    drag.curCanvas = { x: drag.startCanvas.x + dx, y: drag.startCanvas.y + dy };
    drag.dxCanvas = dx;
    drag.dyCanvas = dy;
    if (drag.mode === 'right') {
      state.suppressContextMenuUntil = Date.now() + 700;
    }
    renderShapeDragWetInk(drag);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    return true;
  }

  function finishShapeDrag(evt) {
    const drag = state.shapeDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;

    const { entry, mode, moved, dxCanvas, dyCanvas, wasFromSnapPill, wasFromArmedMove } = drag;
    restoreDetachedDragElement(drag);
    resetShapeDragState();
    editor?.clearWetInk?.();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');

    if (moved) {
      if (mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      const committed = translateSnappedEntryBy(entry, dxCanvas, dyCanvas);
      if (!committed) editor?.queueRerender?.();
      clearArmedShapeMove();
      setShapeMoveHover(false);
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      if (committed && entry?.shapeScreen?.kind === 'arrow') {
        schedulePerpendicularAxesCheck(entry);
      }
      return true;
    }

    if (mode === 'left') {
      if (wasFromSnapPill) {
        hideSnapPill();
      } else if (wasFromArmedMove && entry) {
        // 刚点了「拖动位置」时轻点图形不误取消，便于直接按住拖动
        armShapeForMove(entry);
      }
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    return true;
  }

  function hideSnapPill({ keepArmedMove = false } = {}) {
    clearTimeout(state.snapPillTimer);
    state.snapPillTimer = null;
    state.lastSnappedEntry = null;
    state.snapPillAnchorCanvas = null;
    if (els.snapPill) {
      els.snapPill.hidden = true;
      els.snapPill.classList.remove('is-below');
    }
    if (!keepArmedMove && state.armedShapeMoveEntry) {
      state.armedShapeMoveEntry = null;
    }
    if (!state.armedShapeMoveEntry && els.canvasStage) {
      els.canvasStage.classList.remove('is-shape-move-hover');
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function showSnapPill(entry, { anchorScreen = null } = {}) {
    if (!els.snapPill || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2 || !entry) return;
    clearTimeout(state.snapPillTimer);
    state.snapPillTimer = null;
    state.lastSnappedEntry = entry;
    state.activeParamShapeEntry = entry;
    state.armedShapeMoveEntry = null;
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    const vp = state.editor.viewport;
    if (anchorScreen && Number.isFinite(anchorScreen.x) && Number.isFinite(anchorScreen.y)) {
      state.snapPillAnchorCanvas = vp.screenToCanvas(window.jsdraw.Vec2.of(anchorScreen.x, anchorScreen.y));
    }

    let anchorPt = null;
    if (state.snapPillAnchorCanvas) {
      anchorPt = vp.canvasToScreen(state.snapPillAnchorCanvas);
    } else {
      const bbox = entry.element?.getBBox?.();
      if (!bbox) return;
      anchorPt = vp.canvasToScreen(window.jsdraw.Vec2.of(bbox.x + bbox.w / 2, bbox.y));
    }

    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const left = Math.max(156, Math.min(stageW - 156, anchorPt.x));
    const placeBelow = anchorPt.y < 76;
    const top = placeBelow
      ? Math.max(18, Math.min(stageH - 44, anchorPt.y + 14))
      : Math.max(54, Math.min(stageH - 28, anchorPt.y - 12));

    els.snapPill.classList.toggle('is-below', placeBelow);
    els.snapPill.style.left = `${Math.round(left)}px`;
    els.snapPill.style.top = `${Math.round(top)}px`;
    if (els.snapPillLabel) els.snapPillLabel.textContent = entry.shapeScreen?.label || '已规整';

    const kind = entry.shapeScreen?.kind || '';
    const moveBtn = els.snapPill.querySelector('[data-snap-action="move"]');
    const dashBtn = els.snapPill.querySelector('[data-snap-action="dashed"]');
    const arrowBtn = els.snapPill.querySelector('[data-snap-action="arrow"]');
    const backDashBtn = els.snapPill.querySelector('[data-snap-action="back-dash"]');
    const labelsBtn = els.snapPill.querySelector('[data-snap-action="labels"]');
    const revertBtn = els.snapPill.querySelector('[data-snap-action="revert"]');
    if (moveBtn) {
      moveBtn.hidden = false;
      moveBtn.classList.remove('is-active');
    }
    if (dashBtn) {
      dashBtn.hidden = kind === 'axes';
      dashBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.dashed));
      dashBtn.textContent = entry.shapeScreen?.dashed ? '实线' : '虚线';
    }
    if (arrowBtn) {
      arrowBtn.hidden = !(kind === 'line' || kind === 'arrow');
      arrowBtn.classList.toggle('is-active', kind === 'arrow');
      arrowBtn.textContent = kind === 'arrow' ? '去箭头' : '加箭头';
    }
    if (backDashBtn) {
      backDashBtn.hidden = !(kind === 'ellipse' || kind === 'circle');
      backDashBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.dashedBackHalf));
    }
    if (labelsBtn) {
      const hasVerts = kind === 'inscribedPolygon' || (Array.isArray(entry.shapeScreen?.vertices) && entry.shapeScreen.vertices.length >= 3);
      labelsBtn.hidden = !hasVerts;
      labelsBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.showLabels));
      labelsBtn.textContent = entry.shapeScreen?.showLabels ? '隐藏字母' : '标字母';
    }
    if (revertBtn) {
      revertBtn.hidden = !entry.rawStroke && !(Array.isArray(entry.rawElements) && entry.rawElements.length);
    }

    els.snapPill.hidden = false;
    if (typeof setShapeMoveHover === 'function' && anchorScreen) {
      setShapeMoveHover(true);
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function applySnapPillAction(action) {
    const entry = state.lastSnappedEntry;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry || !editor || !jd || !engine) return;

    const currentElems = editor.image?.getAllElements?.() || [];
    if (!currentElems.includes(entry.element)) {
      hideSnapPill();
      return;
    }

    if (action === 'move') {
      if (typeof armShapeForMove === 'function') {
        armShapeForMove(entry);
      } else {
        state.armedShapeMoveEntry = entry;
      }
      hideSnapPill({ keepArmedMove: true });
      if (typeof setShapeMoveHover === 'function') setShapeMoveHover(true);
      showToast('按住图形拖动调整位置（按 Esc 或点空白处结束）', 'info', 2200);
      return;
    }

    if (action === 'labels') {
      entry.shapeScreen.showLabels = !entry.shapeScreen.showLabels;
      attachParametricMetadata(entry.element, entry.shapeScreen);
      state.dirty = true;
      scheduleAutoSave();
      hideSnapPill();
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(entry.shapeScreen.showLabels ? '已开启顶点字母标注（A/B/C…）' : '已隐藏顶点字母标注', 'info', 1600);
      return;
    }

    if (action === 'revert') {
      if (!entry.rawStroke && Array.isArray(entry.rawElements) && entry.rawElements.length) {
        const cmd = jd.uniteCommands([
          new jd.Erase([entry.element]),
          ...entry.rawElements.map((el) => jd.EditorImage.addComponent(el, true)),
        ]);
        editor.dispatch(cmd);
        state.shapeAnchorMap.delete(entry.element.getId());
        state.snappedShapeMap.delete(entry.element.getId());
        if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = null;
        hideSnapPill();
        showToast('已还原为独立线段', 'info', 1600);
        return;
      }
      if (!entry.rawStroke) {
        hideSnapPill();
        return;
      }
      let strokeToRestore = entry.rawStroke;
      const curBox = entry.element.getBBox?.();
      const rawBox = entry.rawStroke.getBBox?.();
      if (
        curBox &&
        rawBox &&
        typeof entry.rawStroke.clone === 'function' &&
        typeof entry.rawStroke.applyTransformation === 'function' &&
        jd.Mat33 &&
        jd.Vec2
      ) {
        const dx = (curBox.x + curBox.w / 2) - (rawBox.x + rawBox.w / 2);
        const dy = (curBox.y + curBox.h / 2) - (rawBox.y + rawBox.h / 2);
        if (Math.hypot(dx, dy) > 1) {
          strokeToRestore = entry.rawStroke.clone();
          strokeToRestore.applyTransformation(jd.Mat33.translation(jd.Vec2.of(dx, dy)));
        }
      }
      const cmd = jd.uniteCommands([
        new jd.Erase([entry.element]),
        jd.EditorImage.addComponent(strokeToRestore, true),
      ]);
      editor.dispatch(cmd);
      state.shapeAnchorMap.delete(entry.element.getId());
      hideSnapPill();
      showToast('已还原手绘笔迹', 'info', 1600);
      return;
    }

    const nextShape = engine.cloneShape(entry.shapeScreen);
    if (action === 'dashed') {
      nextShape.dashed = !nextShape.dashed;
      if (nextShape.dashed) nextShape.dashedBackHalf = false;
    } else if (action === 'arrow') {
      if (nextShape.kind === 'line') {
        const vpScale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
        nextShape.kind = 'arrow';
        nextShape.label = '箭头';
        nextShape.headSize = Math.max(11 / vpScale, Math.min(26 / vpScale, engine.dist(nextShape.start, nextShape.end) * 0.22));
      } else if (nextShape.kind === 'arrow') {
        nextShape.kind = 'line';
        nextShape.label = '直线';
      }
    } else if (action === 'back-dash') {
      nextShape.dashedBackHalf = !nextShape.dashedBackHalf;
      if (nextShape.dashedBackHalf) nextShape.dashed = false;
    }

    const subpaths = engine.buildShapeSubpaths(nextShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, entry.viewportSnapshot || editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) {
      hideSnapPill();
      return;
    }
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(rebuilt, nextShape);
    }

    const cmd = jd.uniteCommands([
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ]);
    editor.dispatch(cmd);
    const oldId = entry.element.getId();
    const oldAnchors = state.shapeAnchorMap.get(oldId);
    state.shapeAnchorMap.delete(oldId);
    if (oldAnchors) state.shapeAnchorMap.set(rebuilt.getId(), oldAnchors);

    // 保留旧 element 的历史快照，确保 Ctrl+Z / Ctrl+Y 后右键微调依然精准匹配当前版本
    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: nextShape,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    state.snappedShapeMap.set(rebuilt.getId(), nextEntry);
    hideSnapPill();
    if (nextShape.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
      schedulePerpendicularAxesCheck(nextEntry);
    }
  }

  // ------------------------- 垂直双箭头轻提示生成可移动坐标系 -------------------------

  function arrowShapeToScreen(shapeCanvas, vp, jd) {
    if (!shapeCanvas || shapeCanvas.kind !== 'arrow' || !shapeCanvas.start || !shapeCanvas.end || !vp || !jd?.Vec2) {
      return null;
    }
    const s = vp.canvasToScreen(jd.Vec2.of(shapeCanvas.start.x, shapeCanvas.start.y));
    const e = vp.canvasToScreen(jd.Vec2.of(shapeCanvas.end.x, shapeCanvas.end.y));
    return {
      kind: 'arrow',
      start: { x: s.x, y: s.y },
      end: { x: e.x, y: e.y },
    };
  }

  function findPerpendicularArrowCandidate(anchorEntry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (
      !anchorEntry?.element ||
      anchorEntry.shapeScreen?.kind !== 'arrow' ||
      !editor?.image ||
      !editor?.viewport ||
      !jd?.Vec2 ||
      !engine?.detectPerpendicularAxesFromArrows
    ) {
      return null;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(anchorEntry.element)) return null;
    const liveSet = new Set(liveElems);
    const vp = editor.viewport;
    syncSnappedEntryGeometry(anchorEntry);
    const aScreen = arrowShapeToScreen(anchorEntry.shapeScreen, vp, jd);
    if (!aScreen) return null;
    const anchorId = anchorEntry.element.getId?.() || '';

    let best = null;
    for (const other of state.snappedShapeMap.values()) {
      if (!other?.element || other.element === anchorEntry.element || !liveSet.has(other.element)) continue;
      if (other.shapeScreen?.kind !== 'arrow') continue;
      const otherId = other.element.getId?.() || '';
      const pairKey = [anchorId, otherId].sort().join('|');
      if (state.dismissedAxesPairs && state.dismissedAxesPairs.has(pairKey)) continue;
      syncSnappedEntryGeometry(other);
      const bScreen = arrowShapeToScreen(other.shapeScreen, vp, jd);
      if (!bScreen) continue;
      const detection = engine.detectPerpendicularAxesFromArrows(aScreen, bScreen, { scale: 1 });
      if (!detection) continue;
      const better = !best
        || detection.gapPx < best.detection.gapPx - 3
        || (Math.abs(detection.gapPx - best.detection.gapPx) <= 3 && (other.createdAt || 0) > (best.arrowB.createdAt || 0));
      if (better) {
        best = {
          arrowA: anchorEntry,
          arrowB: other,
          pairKey,
          detection,
        };
      }
    }
    return best;
  }

  function hideAxesPrompt() {
    const ap = state.axesPrompt;
    if (!ap) return;
    clearTimeout(ap.timer);
    clearTimeout(ap.checkTimer);
    ap.timer = null;
    ap.checkTimer = null;
    ap.visible = false;
    ap.arrowA = null;
    ap.arrowB = null;
    ap.pairKey = '';
    ap.originCanvas = null;
    ap.hovering = false;
    if (els.axesPrompt) {
      els.axesPrompt.hidden = true;
      els.axesPrompt.classList.remove('is-below');
    }
  }

  function positionAxesPrompt() {
    const ap = state.axesPrompt;
    if (!ap?.visible || !ap.originCanvas || !els.axesPrompt || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2) {
      return;
    }
    const vp = state.editor.viewport;
    const pt = vp.canvasToScreen(window.jsdraw.Vec2.of(ap.originCanvas.x, ap.originCanvas.y));
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const left = Math.max(170, Math.min(stageW - 170, pt.x));
    const placeBelow = pt.y < 96;
    const top = placeBelow
      ? Math.max(24, Math.min(stageH - 46, pt.y + 20))
      : Math.max(60, Math.min(stageH - 30, pt.y - 18));
    els.axesPrompt.classList.toggle('is-below', placeBelow);
    els.axesPrompt.style.left = `${Math.round(left)}px`;
    els.axesPrompt.style.top = `${Math.round(top)}px`;
  }

  function armAxesPromptAutoHide() {
    const ap = state.axesPrompt;
    if (!ap || !ap.visible) return;
    clearTimeout(ap.timer);
    ap.timer = setTimeout(() => {
      if (state.axesPrompt?.visible && !state.axesPrompt.hovering) {
        hideAxesPrompt();
      }
    }, 9000);
  }

  function showAxesPrompt(candidate) {
    if (!candidate || !els.axesPrompt || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2) return;
    const ap = state.axesPrompt;
    clearTimeout(ap.timer);
    ap.timer = null;
    const originScreen = candidate.detection.origin;
    const originCanvas = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(originScreen.x, originScreen.y));
    ap.visible = true;
    ap.arrowA = candidate.arrowA;
    ap.arrowB = candidate.arrowB;
    ap.pairKey = candidate.pairKey;
    ap.originCanvas = { x: originCanvas.x, y: originCanvas.y };
    ap.hovering = false;
    positionAxesPrompt();
    els.axesPrompt.hidden = false;
    if (typeof triggerFxRipple === 'function') {
      triggerFxRipple(originScreen.x, originScreen.y, '#157a5e');
    }
    armAxesPromptAutoHide();
  }

  function dismissAxesPrompt({ remember = true } = {}) {
    if (remember && state.axesPrompt?.pairKey && state.dismissedAxesPairs) {
      state.dismissedAxesPairs.add(state.axesPrompt.pairKey);
    }
    hideAxesPrompt();
  }

  function schedulePerpendicularAxesCheck(arrowEntry) {
    const ap = state.axesPrompt;
    if (!ap || !arrowEntry || arrowEntry.shapeScreen?.kind !== 'arrow') return;
    clearTimeout(ap.checkTimer);
    ap.checkTimer = setTimeout(() => {
      ap.checkTimer = null;
      const candidate = findPerpendicularArrowCandidate(arrowEntry);
      if (candidate) {
        showAxesPrompt(candidate);
      }
    }, 40);
  }

  function confirmCreateAxesFromPrompt() {
    const ap = state.axesPrompt;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!ap?.visible || !ap.arrowA?.element || !ap.arrowB?.element || !editor?.image || !editor?.viewport || !jd || !engine) {
      hideAxesPrompt();
      return null;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(ap.arrowA.element) || !liveElems.includes(ap.arrowB.element)) {
      hideAxesPrompt();
      return null;
    }

    const vp = editor.viewport;
    syncSnappedEntryGeometry(ap.arrowA);
    syncSnappedEntryGeometry(ap.arrowB);
    const aScreen = arrowShapeToScreen(ap.arrowA.shapeScreen, vp, jd);
    const bScreen = arrowShapeToScreen(ap.arrowB.shapeScreen, vp, jd);
    const detection = engine.detectPerpendicularAxesFromArrows(aScreen, bScreen, { scale: 1 });
    if (!detection || !detection.axesShape) {
      hideAxesPrompt();
      return null;
    }

    const color = ap.arrowA.color || ap.arrowB.color || hexToColor4('#1c242b', 1);
    const widthCanvas = ap.arrowA.widthCanvas || ap.arrowB.widthCanvas || (3 / Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1));
    const subpaths = engine.buildShapeSubpaths(detection.axesShape);
    const axesStroke = engine.buildJsDrawStrokeFromSubpaths(jd, vp, subpaths, {
      color,
      widthCanvas,
      isScreenSpace: true,
    });
    if (!axesStroke) {
      hideAxesPrompt();
      return null;
    }

    const arrowA = ap.arrowA;
    const arrowB = ap.arrowB;
    const cmd = jd.uniteCommands([
      new jd.Erase([arrowA.element, arrowB.element]),
      jd.EditorImage.addComponent(axesStroke, true),
    ]);
    editor.dispatch(cmd);

    state.shapeAnchorMap.delete(arrowA.element.getId?.());
    state.shapeAnchorMap.delete(arrowB.element.getId?.());

    const shapeCanvas = convertShapeScreenToCanvas(detection.axesShape, vp, jd);
    if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
      state.shapeAnchorMap.set(axesStroke.getId(), shapeCanvas.anchors);
    }
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const axesEntry = {
      element: axesStroke,
      rawStroke: null,
      shapeScreen: shapeCanvas,
      color,
      widthCanvas,
      dashLen: Math.max(9, widthCanvas * scale * 3.1) / scale,
      gapLen: Math.max(6, widthCanvas * scale * 2.2) / scale,
    };
    registerSnappedShape(axesEntry);
    hideAxesPrompt();
    if (typeof triggerFxRipple === 'function') {
      triggerFxRipple(detection.origin.x, detection.origin.y, '#157a5e');
    }
    showToast('已生成直角坐标系（右键可拖动位置，Ctrl+Z 可还原）', 'info', 2400);
    return axesEntry;
  }

  /**
   * 尝试执行 OneNote 乱划擦除：
   * 检测单笔急折返涂抹，若实际穿过已有笔迹（且非题面卡），撤销涂抹本身并一次性擦除被盖笔迹
   */
  function tryScratchEraseAfterFreehand(rawScreenPts, durationMs, addedStroke) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor?.image || !editor?.viewport || !jd || !engine) return false;

    const res = engine.detectScratchEraseGesture(rawScreenPts, { durationMs });
    if (!res.detected) return false;

    const vp = editor.viewport;
    const pad = 4;
    const box = res.coreBBox || res.bbox;
    const tl = vp.screenToCanvas(jd.Vec2.of(box.minX - pad, box.minY - pad));
    const br = vp.screenToCanvas(jd.Vec2.of(box.maxX + pad, box.maxY + pad));
    const searchRect = jd.Rect2.fromCorners(tl, br);
    const candidates = editor.image.getElementsIntersectingRegion(searchRect);
    const addedId = addedStroke && typeof addedStroke.getId === 'function' ? addedStroke.getId() : null;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const hitHalfCanvas = 5.5 / scale;
    const coreDiagCanvas = Math.max(1, (box.diag || Math.hypot(box.w || 1, box.h || 1)) / scale);

    const sampleCanvasRects = (res.hitPoints || rawScreenPts).map((p) => {
      const cp = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
      return new jd.Rect2(cp.x - hitHalfCanvas, cp.y - hitHalfCanvas, hitHalfCanvas * 2, hitHalfCanvas * 2);
    });

    const victims = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el) continue;
      if (addedId && el.getId?.() === addedId) continue;
      if (typeof el.isBackground === 'function' && el.isBackground()) continue;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) continue;
      // #79 Part 1: 要求密集涂抹核心区多点命中，避免引笔/收笔尾巴轻擦 1px 就整条删掉旁边的字或坐标轴
      let hitCount = 0;
      const elBox = el.getBBox?.();
      for (let j = 0; j < sampleCanvasRects.length; j += 1) {
        const sr = sampleCanvasRects[j];
        if (elBox && !elBox.intersects(sr)) continue;
        if (typeof el.intersectsRect === 'function') {
          if (el.intersectsRect(sr)) hitCount += 1;
        } else {
          hitCount += 1;
        }
      }
      if (hitCount === 0) continue;
      const elMaxDim = elBox ? Math.max(elBox.w || 0, elBox.h || 0) : 0;
      const elDiag = elBox ? Math.hypot(elBox.w || 0, elBox.h || 0) : 0;
      const isTinyMark = elMaxDim <= 28 / scale;
      if (!isTinyMark && hitCount < 2) continue;
      // 对远大于涂抹区的长直线/坐标系/大图形要求足够比例的重叠，防止擦字时顺带删掉穿过的坐标轴
      if (elDiag > coreDiagCanvas * 2.4 && hitCount < Math.max(3, Math.ceil(sampleCanvasRects.length * 0.28))) {
        continue;
      }
      victims.push(el);
    }

    if (!victims.length) return false;

    // 先静默回退刚落下的涂抹笔迹，再派发一次干净的 Erase(victims)
    // 这样按一次 Ctrl+Z 只会复原被擦掉的笔记，涂抹本身绝不会重新出现！
    state.lastConsumedInkAt = Date.now();
    state.suppressCommandEvents = true;
    try {
      if (editor.history && editor.history.undoStackSize > 0) {
        editor.history.undo();
      }
    } finally {
      state.suppressCommandEvents = false;
    }

    editor.dispatch(new jd.Erase(victims));
    victims.forEach((v) => {
      if (typeof v.getId === 'function') state.shapeAnchorMap.delete(v.getId());
    });
    triggerEraseDissolveFx(res.bbox);
    showToast(`已划拉擦除 ${victims.length} 笔（Ctrl+Z 可复原）`, 'info', 1800);
    return true;
  }

  function convertShapeScreenToCanvas(shapeScreen, vp, jd) {
    const engine = window.WhiteboardInkEngine;
    if (!shapeScreen || !vp || !jd || !engine) return null;
    const toC = (p) => {
      const v = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
      return { x: v.x, y: v.y };
    };
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const out = engine.cloneShape(shapeScreen);
    if (out.start) out.start = toC(out.start);
    if (out.end) out.end = toC(out.end);
    if (typeof out.cx === 'number' && typeof out.cy === 'number') {
      const c = toC({ x: out.cx, y: out.cy });
      out.cx = c.x;
      out.cy = c.y;
    }
    if (typeof out.rx === 'number') out.rx /= scale;
    if (typeof out.ry === 'number') out.ry /= scale;
    if (typeof out.r === 'number') out.r /= scale;
    if (typeof out.headSize === 'number') out.headSize /= scale;
    if (Array.isArray(out.vertices)) out.vertices = out.vertices.map(toC);
    if (out.origin) out.origin = toC(out.origin);
    if (typeof out.minX === 'number' && typeof out.minY === 'number') {
      const tl = toC({ x: out.minX, y: out.minY });
      const br = toC({ x: out.maxX, y: out.maxY });
      out.minX = tl.x;
      out.minY = tl.y;
      out.maxX = br.x;
      out.maxY = br.y;
    }
    return engine.recomputeAnchors(out);
  }

  /**
   * 为每支 js-draw PenTool 注入 OneNote 级能力：
   *  - 停顿 380ms 智能规整（直线/箭头/正圆/椭圆/三角形/四边形/圆弧）
   *  - 规整后不抬笔继续拖动实时橡皮筋微调
   *  - Shift 直拉 15° 锁角直线、虚拟直尺贴边划线、端点/圆心磁吸
   *  - 虚线笔自由绘制与图形虚线
   *  - 抬笔后 OneNote 乱划擦除
   */
  function enhancePenTool(tool, penIndex) {
    if (!tool || tool.__wbEnhanced) return;
    tool.__wbEnhanced = true;

    const origDown = tool.onPointerDown.bind(tool);
    const origMove = tool.onPointerMove.bind(tool);
    const origUp = tool.onPointerUp.bind(tool);
    const origCleanup = tool.postGestureCleanup.bind(tool);

    let session = null;
    let smoothedPressure = null;
    let lastRawScreenPt = null;
    let lastRawTime = 0;
    let velocityEma = 0;

    const resetPressureSmoothing = () => {
      smoothedPressure = null;
      lastRawScreenPt = null;
      lastRawTime = 0;
      velocityEma = 0;
    };

    // 覆盖 js-draw 内置 toStrokePoint：消除 0.3 轻压死区，使用针对高漫/Wacom 等 8192 级数位板校准的非线性压感曲线
    tool.toStrokePoint = function (pointer) {
      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const pressureOn = typeof tool.getPressureSensitivityEnabled === 'function'
        ? tool.getPressureSensitivityEnabled()
        : Boolean(cfg?.pressure);
      const multiplier = typeof tool.getPressureMultiplier === 'function'
        ? tool.getPressureMultiplier()
        : ((cfg?.thickness || 3) / Math.max(0.05, tool.editor?.viewport?.getScaleFactor?.() || 1));
      const color = (tool.style && tool.style.color) || hexToColor4(cfg?.color || '#1c242b', cfg?.alpha ?? 1);

      if (!pressureOn || cfg?.isHighlighter || !engine || typeof engine.computeStylusWidthFactor !== 'function') {
        return {
          pos: pointer.canvasPos,
          width: 0.5 * multiplier,
          color,
          time: pointer.timeStamp,
        };
      }

      const rawP = Number.isFinite(Number(pointer.pressure)) ? Number(pointer.pressure) : 0.5;
      const isPen = pointer.device === 0;
      const curScreen = pointer.screenPos ? { x: pointer.screenPos.x, y: pointer.screenPos.y } : null;
      const curTime = Number(pointer.timeStamp) || 0;
      if (curScreen && lastRawScreenPt && curTime > lastRawTime) {
        const dt = curTime - lastRawTime;
        if (dt >= 0.5 && dt <= 200) {
          const speed = engine.dist(lastRawScreenPt, curScreen) / dt;
          velocityEma = velocityEma > 0 ? (velocityEma * 0.55 + speed * 0.45) : speed;
        }
      }
      if (curScreen) lastRawScreenPt = curScreen;
      if (curTime > 0) lastRawTime = curTime;

      const tracker = getStylusTelemetry();
      const telState = tracker ? tracker.getState() : null;
      const hardwareLive = isPen && (Boolean(telState?.hasRealPressure) || Math.abs(rawP - 0.5) > 0.004);

      const activeNib = cfg?.nib || 'fountain';
      let factor;
      if (hardwareLive) {
        smoothedPressure = smoothedPressure === null ? rawP : (smoothedPressure * 0.42 + rawP * 0.58);
        factor = engine.computeStylusWidthFactor(smoothedPressure, {
          curve: state.pressureCurve,
          pressureEnabled: true,
          nib: activeNib,
          calibratedMin: telState?.calibratedMin ?? null,
          calibratedMax: telState?.calibratedMax ?? null,
        });
      } else if (state.velocityPressure || telState?.autoVelocityFallback) {
        factor = engine.computeStylusWidthFactor(0.5, {
          curve: state.pressureCurve,
          useVelocity: true,
          velocityPxPerMs: velocityEma,
          pressureEnabled: true,
          nib: activeNib,
        });
      } else {
        factor = 0.5;
      }

      return {
        pos: pointer.canvasPos,
        width: factor * multiplier,
        color,
        time: pointer.timeStamp,
      };
    };

    const ensureSessionAnchors = () => {
      if (!session) return [];
      if (Array.isArray(session.anchors)) return session.anchors;
      const cfg = state.penConfigs[penIndex];
      session.anchors = (cfg && cfg.snapAnchors) ? collectCanvasAnchorsInScreenSpace() : [];
      return session.anchors;
    };

    tool.__wbCanAcceptCoalesced = (pointerId) => {
      const cfg = state.penConfigs[penIndex];
      return Boolean(
        session
        && session.pointerId === pointerId
        && !session.rulerMode
        && !session.shiftLine
        && !session.snapped
        && cfg
        && cfg.shape === 'freehand'
        && !cfg.dashed
        && tool.builder
        && !(typeof tool.getInputMapper === 'function' && tool.getInputMapper())
      );
    };

    tool.__wbPushCoalescedPointer = (pointer) => {
      if (!tool.builder || !session || !pointer) return false;
      const engine = window.WhiteboardInkEngine;
      const pt = { x: pointer.screenPos.x, y: pointer.screenPos.y };
      const prev = session.lastCoalescedScreenPt || session.lastScreenPt;
      if (prev && engine && engine.dist(prev, pt) < 0.45) return false;
      session.lastCoalescedScreenPt = pt;
      session.lastScreenPt = pt;
      const rawPrev = session.rawScreenPts[session.rawScreenPts.length - 1];
      if (!rawPrev || (engine && engine.dist(rawPrev, pt) >= 2.2)) {
        session.rawScreenPts.push(pt);
        if (session.rawScreenPts.length > 600 && engine) {
          session.rawScreenPts = engine.resamplePolyline(session.rawScreenPts, 4);
        }
      }
      const strokePt = tool.toStrokePoint(pointer);
      tool.builder.addPoint(strokePt);
      tool.lastPoint = strokePt;
      return true;
    };

    const clearSessionTimers = () => {
      if (session && session.holdTimer) {
        clearTimeout(session.holdTimer);
        session.holdTimer = null;
      }
      if (state.activePenRawMove === handleRawDomMove) {
        state.activePenRawMove = null;
      }
      showActiveSnapRing(null);
    };

    const buildStrokeForScreenShape = (shapeScreen, cfg, color, widthCanvas, vp) => {
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      if (!jd || !engine || !shapeScreen) return null;
      const dashLen = Math.max(9, (cfg?.thickness || 3) * 3.1);
      const gapLen = Math.max(6, (cfg?.thickness || 3) * 2.2);
      const subpaths = engine.buildShapeSubpaths(shapeScreen, { dashLen, gapLen });
      return engine.buildJsDrawStrokeFromSubpaths(jd, vp, subpaths, {
        color,
        widthCanvas,
        isScreenSpace: true,
      });
    };

    const triggerHoldRecognition = () => {
      if (!session || session.snapped || !tool.builder) return;
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;
      if (!engine || !jd || !vp) return;

      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;

      if (session.rawPhysicalPt && session.rawScreenPts.length) {
        const tail = session.rawScreenPts[session.rawScreenPts.length - 1];
        if (engine.dist(tail, session.rawPhysicalPt) >= 4) {
          session.rawScreenPts.push({ ...session.rawPhysicalPt });
          session.lastScreenPt = { ...session.rawPhysicalPt };
        }
      }

      const recognized = engine.recognizeShape(session.rawScreenPts, { minDimPx: 28 });
      if (!recognized) return;

      recognized.dashed = Boolean(cfg.dashed);

      // 直线/箭头起止端点磁吸
      if (cfg.snapAnchors && (recognized.kind === 'line' || recognized.kind === 'arrow')) {
        const anchors = ensureSessionAnchors();
        if (anchors.length) {
          const sSnap = engine.findNearestAnchor(recognized.start, anchors, 14);
          const eSnap = engine.findNearestAnchor(recognized.end, anchors, 14);
          if (sSnap) recognized.start = { x: sSnap.x, y: sSnap.y };
          if (eSnap) {
            recognized.end = { x: eSnap.x, y: eSnap.y };
            showActiveSnapRing(eSnap);
          }
          engine.recomputeAnchors(recognized);
        }
      }

      const stroke = buildStrokeForScreenShape(recognized, cfg, session.color, session.widthCanvas, vp);
      if (!stroke || stroke.getBBox().area <= 0) return;

      session.snapped = true;
      session.baseShape = engine.cloneShape(recognized);
      session.currentShape = recognized;
      session.holdAnchorPt = { ...session.lastScreenPt };
      tool.autocorrectedShape = stroke;
      tool.lastAutocorrectedShape = stroke;
      tool.previewStroke();

      const lastPt = session.lastScreenPt;
      triggerFxRipple(lastPt.x, lastPt.y, cfg.color || '#157a5e');
    };

    const armHoldTimer = (originPt) => {
      if (!session || session.snapped || session.rulerMode || session.shiftLine) return;
      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;
      if (session.holdTimer) clearTimeout(session.holdTimer);
      session.holdOrigin = originPt ? { ...originPt } : { ...session.lastScreenPt };
      const delayMs = Math.max(400, Number(state.holdDelayMs) || 750);
      session.holdTimer = setTimeout(() => {
        if (!session || session.snapped) return;
        triggerHoldRecognition();
      }, delayMs);
    };

    // 原始 DOM pointermove 回调：绕过防抖弹簧滞后，用 7px 严格静止半径防止慢画三角函数/曲线误触发
    const handleRawDomMove = (rawPt) => {
      if (!session || session.snapped || session.rulerMode || session.shiftLine) return;
      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;
      const engine = window.WhiteboardInkEngine;
      if (!engine) return;
      session.rawPhysicalPt = rawPt;
      session.hasRawDomMove = true;
      if (!session.rawHoldOrigin || engine.dist(session.rawHoldOrigin, rawPt) > 7 || !session.holdTimer) {
        session.rawHoldOrigin = rawPt;
        armHoldTimer(rawPt);
      }
    };

    tool.onPointerDown = function (evt) {
      hideSnapPill();
      clearSessionTimers();

      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;
      const cur = evt?.current;

      // 虚拟直尺贴边判定（刻度条已透传，贴尺边或尺外 30px 内均可直接吸附拉直线）
      let rulerSnap = null;
      if (cur && cfg && cfg.shape === 'freehand' && state.ruler.visible && engine && vp && jd) {
        const proj = engine.projectPointOntoRulerEdge(
          { x: cur.screenPos.x, y: cur.screenPos.y },
          state.ruler,
          { snapBandPx: 30, paddingPx: 14 },
        );
        if (proj) {
          rulerSnap = proj;
          const snappedCanvas = vp.screenToCanvas(jd.Vec2.of(proj.x, proj.y));
          evt = {
            ...evt,
            current: cur.withScreenPosition
              ? cur.withScreenPosition(jd.Vec2.of(proj.x, proj.y), vp)
              : { ...cur, screenPos: jd.Vec2.of(proj.x, proj.y), canvasPos: snappedCanvas },
          };
        }
      }

      const accepted = (() => {
        resetPressureSmoothing();
        return origDown(evt);
      })();
      if (!accepted || !cur || !vp || !jd) return accepted;

      const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
      const startScreen = rulerSnap
        ? { x: rulerSnap.x, y: rulerSnap.y }
        : { x: cur.screenPos.x, y: cur.screenPos.y };
      const needEagerAnchors = Boolean(cfg && cfg.snapAnchors && (state.keyHold.shift || cfg.shape === 'line' || cfg.shape === 'arrow'));
      const anchors = needEagerAnchors ? collectCanvasAnchorsInScreenSpace() : null;
      let snappedStart = startScreen;
      if (needEagerAnchors && anchors && anchors.length) {
        const hit = engine?.findNearestAnchor(startScreen, anchors, 14);
        if (hit) {
          snappedStart = { x: hit.x, y: hit.y };
          showActiveSnapRing(hit);
        }
      }

      session = {
        pointerId: cur.id,
        startedAt: Date.now(),
        startScreenPt: snappedStart,
        lastScreenPt: snappedStart,
        lastCoalescedScreenPt: snappedStart,
        rawScreenPts: [snappedStart],
        holdOrigin: snappedStart,
        holdTimer: null,
        snapped: false,
        baseShape: null,
        currentShape: null,
        holdAnchorPt: null,
        rulerMode: Boolean(rulerSnap),
        rulerEdge: rulerSnap ? rulerSnap.edge : null,
        shiftLine: Boolean(state.keyHold.shift && cfg && cfg.shape === 'freehand' && !rulerSnap),
        anchors,
        color: hexToColor4(cfg?.color || '#1c242b', cfg?.alpha ?? 1),
        widthCanvas: Math.max(0.8, (cfg?.thickness || 3) / scale),
      };
      state.activePenRawMove = handleRawDomMove;
      // 落笔瞬间立即预览起笔墨点，消除小数点/轻点顿笔时的“落笔空白感”
      if (cfg && cfg.shape === 'freehand' && !cfg.dashed && !rulerSnap && !session.shiftLine && typeof tool.previewStroke === 'function') {
        tool.previewStroke();
      }
      return accepted;
    };

    tool.onPointerMove = function (evt) {
      const cur = evt?.current;
      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;

      if (!session || !cur || cur.id !== session.pointerId || !tool.builder || !engine || !jd || !vp) {
        return origMove(evt);
      }

      let pt = { x: cur.screenPos.x, y: cur.screenPos.y };

      // 1. 虚拟直尺贴边划线模式：起笔锁边，实时拉出绝对贴边的直线（支持实线与虚线）
      if (session.rulerMode && state.ruler.visible) {
        const proj = engine.projectPointOntoRulerEdge(pt, state.ruler, {
          forceEdge: session.rulerEdge,
          paddingPx: 28,
        });
        if (proj) pt = { x: proj.x, y: proj.y };
        session.lastScreenPt = pt;
        const shape = engine.recomputeAnchors({
          kind: 'line',
          label: '直尺直线',
          start: session.startScreenPt,
          end: pt,
          dashed: Boolean(cfg?.dashed),
        });
        const stroke = buildStrokeForScreenShape(shape, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = shape;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 2. Shift 按住直拉直线模式（锁 15° 角 + 端点磁吸）
      if (session.shiftLine) {
        let targetPt = pt;
        let snapHit = null;
        if (cfg?.snapAnchors) {
          const anchors = ensureSessionAnchors();
          if (anchors.length) {
            snapHit = engine.findNearestAnchor(pt, anchors, 14);
            if (snapHit) targetPt = { x: snapHit.x, y: snapHit.y };
          }
        }
        const snapped = snapHit
          ? { start: session.startScreenPt, end: targetPt }
          : engine.snapSegmentAngle(session.startScreenPt, targetPt, { forceStepDeg: 15 });
        showActiveSnapRing(snapHit);
        session.lastScreenPt = snapped.end;
        const shape = engine.recomputeAnchors({
          kind: 'line',
          label: '直线',
          start: snapped.start,
          end: snapped.end,
          dashed: Boolean(cfg?.dashed),
        });
        const stroke = buildStrokeForScreenShape(shape, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = shape;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 3. 停顿已规整后不抬笔继续拖动 → 橡皮筋实时微调（绝不取消规整！）
      if (session.snapped && session.baseShape) {
        let dragPt = pt;
        let snapHit = null;
        if (cfg?.snapAnchors && (session.baseShape.kind === 'line' || session.baseShape.kind === 'arrow')) {
          const anchors = ensureSessionAnchors();
          if (anchors.length) {
            snapHit = engine.findNearestAnchor(pt, anchors, 14);
            if (snapHit) dragPt = { x: snapHit.x, y: snapHit.y };
          }
        }
        showActiveSnapRing(snapHit);
        const adjusted = engine.adjustShapeWithPointer(
          session.baseShape,
          session.holdAnchorPt,
          dragPt,
          { shiftHeld: Boolean(state.keyHold.shift) },
        );
        if (snapHit && (adjusted.kind === 'line' || adjusted.kind === 'arrow')) {
          adjusted.end = { x: snapHit.x, y: snapHit.y };
          engine.recomputeAnchors(adjusted);
        }
        const stroke = buildStrokeForScreenShape(adjusted, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = adjusted;
          session.lastScreenPt = dragPt;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 4. 正常自由书写路径记录 + 380ms 静止检测
      const prev = session.rawScreenPts[session.rawScreenPts.length - 1];
      if (!prev || engine.dist(prev, pt) >= 2.2) {
        session.rawScreenPts.push(pt);
        if (session.rawScreenPts.length > 600) {
          session.rawScreenPts = engine.resamplePolyline(session.rawScreenPts, 4);
        }
      }
      session.lastScreenPt = pt;

      if (cfg && cfg.autocorrect && cfg.shape === 'freehand' && !session.hasRawDomMove) {
        const movedFromHold = engine.dist(session.holdOrigin, pt);
        if (movedFromHold > 7 || !session.holdTimer) {
          armHoldTimer(pt);
        }
      }

      // 虚线自由书写实时预览
      if (cfg && cfg.dashed && cfg.shape === 'freehand' && session.rawScreenPts.length >= 2) {
        const dashStroke = engine.buildDashedFreehandStroke(jd, vp, session.rawScreenPts, {
          color: session.color,
          widthCanvas: session.widthCanvas,
          dashPx: Math.max(9, cfg.thickness * 3.1),
          gapPx: Math.max(6, cfg.thickness * 2.2),
        });
        if (dashStroke) {
          tool.autocorrectedShape = dashStroke;
          tool.previewStroke();
          return;
        }
      }

      return origMove(evt);
    };

    tool.onPointerUp = function (evt) {
      const curSession = session;
      clearSessionTimers();

      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;

      if (!curSession || !evt?.current || evt.current.id !== curSession.pointerId) {
        session = null;
        return origUp(evt);
      }

      const durationMs = Date.now() - curSession.startedAt;
      let rawFreehandStroke = null;
      if (curSession.snapped) {
        try {
          if (cfg && cfg.dashed && engine && jd && vp && curSession.rawScreenPts.length >= 2) {
            rawFreehandStroke = engine.buildDashedFreehandStroke(jd, vp, curSession.rawScreenPts, {
              color: curSession.color,
              widthCanvas: curSession.widthCanvas,
              dashPx: Math.max(9, cfg.thickness * 3.1),
              gapPx: Math.max(6, cfg.thickness * 2.2),
            });
          } else if (tool.builder) {
            rawFreehandStroke = tool.builder.build();
          }
        } catch (_) {
          rawFreehandStroke = null;
        }
      }

      const finalSnappedStroke = (curSession.snapped || curSession.rulerMode || curSession.shiftLine)
        ? tool.autocorrectedShape
        : null;

      // 自由虚线笔落定
      if (!finalSnappedStroke && cfg && cfg.dashed && cfg.shape === 'freehand' && engine && jd && vp && curSession.rawScreenPts.length >= 2) {
        const dashedFinal = engine.buildDashedFreehandStroke(jd, vp, curSession.rawScreenPts, {
          color: curSession.color,
          widthCanvas: curSession.widthCanvas,
          dashPx: Math.max(9, cfg.thickness * 3.1),
          gapPx: Math.max(6, cfg.thickness * 2.2),
        });
        if (dashedFinal) {
          tool.autocorrectedShape = dashedFinal;
          tool.lastAutocorrectedShape = dashedFinal;
        }
      }

      const beforeElems = tool.editor?.image?.getAllElements?.() || [];
      const ret = origUp(evt);
      session = null;

      // 刚提交的笔迹元素
      const afterElems = tool.editor?.image?.getAllElements?.() || [];
      const newlyAdded = finalSnappedStroke || (afterElems.length > beforeElems.length ? afterElems[afterElems.length - 1] : null);

      // A. 若为智能规整图形 / 直尺线 / Shift 直线：静默记录几何锚点与右键微调元数据（不自动弹浮条打断后续书写）
      if ((curSession.snapped || curSession.rulerMode || curSession.shiftLine) && curSession.currentShape && newlyAdded && vp && jd) {
        state.lastConsumedInkAt = Date.now();
        const shapeCanvas = convertShapeScreenToCanvas(curSession.currentShape, vp, jd);
        if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
          state.shapeAnchorMap.set(newlyAdded.getId(), shapeCanvas.anchors);
        }
        if (shapeCanvas) {
          const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
          const entry = registerSnappedShape({
            element: newlyAdded,
            rawStroke: curSession.snapped ? rawFreehandStroke : null,
            shapeScreen: shapeCanvas,
            color: curSession.color,
            widthCanvas: curSession.widthCanvas,
            dashLen: Math.max(9, (cfg?.thickness || 3) * 3.1) / scale,
            gapLen: Math.max(6, (cfg?.thickness || 3) * 2.2) / scale,
          });
          if (entry && shapeCanvas.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
            schedulePerpendicularAxesCheck(entry);
          } else if (entry && shapeCanvas.kind === 'line') {
            tryUpgradeToInscribedPolygon(entry);
          }
        }
        return ret;
      }

      // B. 若为正常自由书写且开启了「划拉擦除」：检查是否触发 OneNote 涂抹擦除
      if (cfg && cfg.scratchErase && !cfg.isHighlighter && cfg.shape === 'freehand' && !cfg.dashed && newlyAdded) {
        tryScratchEraseAfterFreehand(curSession.rawScreenPts, durationMs, newlyAdded);
      }
      return ret;
    };

    tool.postGestureCleanup = function () {
      clearSessionTimers();
      resetPressureSmoothing();
      session = null;
      return origCleanup();
    };
  }

  // ------------------------- 60/120fps 激光笔 + 磁吸光圈 + 动效 Canvas -------------------------

  function resizeLaserCanvas() {
    const canvas = els.laserCanvas;
    const stage = els.canvasStage;
    if (!canvas || !stage) return;
    const w = Math.max(1, stage.clientWidth || 1);
    const h = Math.max(1, stage.clientHeight || 1);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
  }

  function ensureLaserLoop() {
    if (state.laserState.rafId) return;
    state.laserState.rafId = window.requestAnimationFrame(renderLaserFrame);
  }

  function renderLaserFrame(now) {
    state.laserState.rafId = 0;
    const canvas = els.laserCanvas;
    if (!canvas) return;
    resizeLaserCanvas();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    let keepRunning = false;
    const ls = state.laserState;
    const isLaserActive = state.activeTool === 'laser';
    const laserColor = state.laserConfig.color || '#ef4444';

    // 1. 聚光灯模式（轻压暗周边，圆形亮斑聚焦讲解区）
    if (isLaserActive && state.laserConfig.mode === 'spotlight' && ls.hoverPt) {
      keepRunning = true;
      const r = ls.spotlightRadius || 118;
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.44)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-out';
      const grad = ctx.createRadialGradient(ls.hoverPt.x, ls.hoverPt.y, r * 0.72, ls.hoverPt.x, ls.hoverPt.y, r * 1.12);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(ls.hoverPt.x, ls.hoverPt.y, r * 1.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 亮斑边缘微光圈
      ctx.save();
      ctx.strokeStyle = laserColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ls.hoverPt.x, ls.hoverPt.y, r * 0.94, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. 激光拖尾光点（trail 模式）
    const trailLifetime = 760;
    if (ls.trailPoints.length) {
      ls.trailPoints = ls.trailPoints.filter((p) => now - p.t < trailLifetime);
      if (ls.trailPoints.length >= 2) {
        keepRunning = true;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < ls.trailPoints.length; i += 1) {
          const p0 = ls.trailPoints[i - 1];
          const p1 = ls.trailPoints[i];
          if (p1.breakBefore) continue;
          const life = Math.max(0, 1 - (now - p1.t) / trailLifetime);
          if (life <= 0) continue;
          ctx.strokeStyle = p1.color || laserColor;
          ctx.globalAlpha = life * 0.34;
          ctx.lineWidth = 10 * life + 2;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();

          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = life * 0.85;
          ctx.lineWidth = 3.2 * life + 0.8;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (ls.trailPoints.length) keepRunning = true;
    }

    // 3. 激光滞留圈画（linger 模式：停留 1.8s 后 0.7s 平滑淡出）
    if (ls.lingerStrokes.length) {
      const holdMs = 1800;
      const fadeMs = 700;
      ls.lingerStrokes = ls.lingerStrokes.filter((st) => !st.endedAt || now - st.endedAt < holdMs + fadeMs);
      if (ls.lingerStrokes.length) {
        keepRunning = true;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let s = 0; s < ls.lingerStrokes.length; s += 1) {
          const st = ls.lingerStrokes[s];
          if (st.points.length < 2) continue;
          let alpha = 1;
          if (st.endedAt) {
            const elapsed = now - st.endedAt;
            if (elapsed > holdMs) alpha = Math.max(0, 1 - (elapsed - holdMs) / fadeMs);
          }
          if (alpha <= 0.01) continue;
          ctx.beginPath();
          ctx.moveTo(st.points[0].x, st.points[0].y);
          for (let i = 1; i < st.points.length; i += 1) {
            ctx.lineTo(st.points[i].x, st.points[i].y);
          }
          ctx.strokeStyle = st.color || laserColor;
          ctx.globalAlpha = alpha * 0.34;
          ctx.lineWidth = 12;
          ctx.stroke();

          ctx.globalAlpha = alpha * 0.92;
          ctx.lineWidth = 4.2;
          ctx.stroke();

          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = alpha * 0.75;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 激光笔当前光斑头
    if (isLaserActive && state.laserConfig.mode !== 'spotlight' && ls.hoverPt) {
      keepRunning = true;
      const pt = ls.hoverPt;
      ctx.save();
      const halo = ctx.createRadialGradient(pt.x, pt.y, 1, pt.x, pt.y, ls.pointerDown ? 18 : 13);
      halo.addColorStop(0, laserColor);
      halo.addColorStop(0.45, `${laserColor}66`);
      halo.addColorStop(1, `${laserColor}00`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, ls.pointerDown ? 18 : 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, ls.pointerDown ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. 端点/圆心磁吸光圈
    if (state.activeSnapRing) {
      const sr = state.activeSnapRing;
      keepRunning = true;
      ctx.save();
      ctx.strokeStyle = '#157a5e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sr.x, sr.y, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(21, 122, 94, 0.24)';
      ctx.beginPath();
      ctx.arc(sr.x, sr.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 5. 垂直插空目标预览虚线框
    if (state.spaceDrag.active && state.spaceDrag.targets.length && state.editor?.viewport && window.jsdraw?.Vec2) {
      keepRunning = true;
      const dyScreen = state.spaceDrag.curScreenY - state.spaceDrag.startScreenY;
      const vp = state.editor.viewport;
      ctx.save();
      ctx.strokeStyle = 'rgba(21, 122, 94, 0.55)';
      ctx.fillStyle = 'rgba(21, 122, 94, 0.06)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.25;
      for (let i = 0; i < Math.min(40, state.spaceDrag.targets.length); i += 1) {
        const b = state.spaceDrag.targets[i].getBBox?.();
        if (!b) continue;
        const tl = vp.canvasToScreen(window.jsdraw.Vec2.of(b.x, b.y));
        const br = vp.canvasToScreen(window.jsdraw.Vec2.of(b.x + b.w, b.y + b.h));
        ctx.fillRect(tl.x, tl.y + dyScreen, Math.max(4, br.x - tl.x), Math.max(4, br.y - tl.y));
        ctx.strokeRect(tl.x, tl.y + dyScreen, Math.max(4, br.x - tl.x), Math.max(4, br.y - tl.y));
      }
      ctx.restore();
    }

    // 5b. 右键选中 / 拖动规整图形或坐标系时的柔和高亮轮廓
    const dragHighlightEntry = state.shapeDrag?.active && state.shapeDrag.moved ? state.shapeDrag.entry : null;
    const staticHighlightEntry = !dragHighlightEntry ? getActiveMovableShapeEntry() : null;
    const highlightEntry = dragHighlightEntry || staticHighlightEntry;
    if (highlightEntry?.shapeScreen && state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const liveElems = state.editor.image?.getAllElements?.() || [];
      const isLiveOrDetached = Boolean(dragHighlightEntry) || liveElems.includes(highlightEntry.element);
      if (isLiveOrDetached) {
        const vp = state.editor.viewport;
        const jd = window.jsdraw;
        const engine = window.WhiteboardInkEngine;
        const dxC = dragHighlightEntry ? (state.shapeDrag.dxCanvas || 0) : 0;
        const dyC = dragHighlightEntry ? (state.shapeDrag.dyCanvas || 0) : 0;
        const renderArea = els.canvasHost?.querySelector('.imageEditorRenderArea');
        const hitRect = (renderArea || els.canvasStage)?.getBoundingClientRect?.();
        const stageRect = els.canvasStage?.getBoundingClientRect?.();
        const offX = hitRect && stageRect ? (hitRect.left - stageRect.left) : 0;
        const offY = hitRect && stageRect ? (hitRect.top - stageRect.top) : 0;
        const toStage = (ptCanvas) => {
          const sp = vp.canvasToScreen(jd.Vec2.of(ptCanvas.x + dxC, ptCanvas.y + dyC));
          return { x: sp.x + offX, y: sp.y + offY };
        };

        const shape = highlightEntry.shapeScreen;
        ctx.save();
        ctx.strokeStyle = dragHighlightEntry
          ? 'rgba(21, 122, 94, 0.82)'
          : (state.armedShapeMoveEntry ? 'rgba(21, 122, 94, 0.78)' : 'rgba(21, 122, 94, 0.56)');
        ctx.fillStyle = dragHighlightEntry ? 'rgba(21, 122, 94, 0.08)' : 'rgba(21, 122, 94, 0.045)';
        ctx.lineWidth = dragHighlightEntry ? 1.8 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (shape.kind === 'axes' && typeof shape.minX === 'number' && typeof shape.maxX === 'number') {
          const tl = toStage({ x: shape.minX, y: shape.minY });
          const br = toStage({ x: shape.maxX, y: shape.maxY });
          const pad = 10;
          ctx.fillRect(tl.x - pad, tl.y - pad, Math.max(8, br.x - tl.x) + pad * 2, Math.max(8, br.y - tl.y) + pad * 2);
          ctx.strokeRect(tl.x - pad, tl.y - pad, Math.max(8, br.x - tl.x) + pad * 2, Math.max(8, br.y - tl.y) + pad * 2);
          if (shape.origin) {
            const oPt = toStage(shape.origin);
            ctx.setLineDash([]);
            ctx.fillStyle = 'rgba(21, 122, 94, 0.85)';
            ctx.beginPath();
            ctx.arc(oPt.x, oPt.y, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          const solidShape = { ...shape, dashed: false, dashedBackHalf: false };
          const subpaths = engine.buildShapeSubpaths(solidShape);
          const isClosed = shape.kind === 'circle' || shape.kind === 'ellipse' || (Array.isArray(shape.vertices) && shape.vertices.length >= 3);
          for (let i = 0; i < subpaths.length; i += 1) {
            const pts = subpaths[i]?.points;
            if (!Array.isArray(pts) || pts.length < 2) continue;
            ctx.beginPath();
            const first = toStage(pts[0]);
            ctx.moveTo(first.x, first.y);
            for (let j = 1; j < pts.length; j += 1) {
              const sp = toStage(pts[j]);
              ctx.lineTo(sp.x, sp.y);
            }
            if (isClosed) {
              ctx.closePath();
              ctx.fill();
            }
            ctx.stroke();
          }
          if (dragHighlightEntry && state.keyHold.shift && state.shapeDrag.startCanvas && state.shapeDrag.curCanvas) {
            const s0 = vp.canvasToScreen(jd.Vec2.of(state.shapeDrag.startCanvas.x, state.shapeDrag.startCanvas.y));
            const s1 = vp.canvasToScreen(jd.Vec2.of(state.shapeDrag.curCanvas.x, state.shapeDrag.curCanvas.y));
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = 'rgba(21, 122, 94, 0.42)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(s0.x + offX, s0.y + offY);
            ctx.lineTo(s1.x + offX, s1.y + offY);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // 5c. #87 P0 参数化几何控制手柄、拖拽实时预览与 A/B/C 顶点字母标注
    if (state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const vp = state.editor.viewport;
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      const renderArea = els.canvasHost?.querySelector('.imageEditorRenderArea');
      const hitRect = (renderArea || els.canvasStage)?.getBoundingClientRect?.();
      const stageRect = els.canvasStage?.getBoundingClientRect?.();
      const offX = hitRect && stageRect ? (hitRect.left - stageRect.left) : 0;
      const offY = hitRect && stageRect ? (hitRect.top - stageRect.top) : 0;
      const toStageP = (ptCanvas) => {
        const sp = vp.canvasToScreen(jd.Vec2.of(ptCanvas.x, ptCanvas.y));
        return { x: sp.x + offX, y: sp.y + offY };
      };
      const liveSetP = new Set(state.editor.image?.getAllElements?.() || []);

      // 渲染所有开启了 showLabels 的规整图形顶点字母（A / B / C …）
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (const entry of state.snappedShapeMap.values()) {
        if (!entry?.element || !liveSetP.has(entry.element) || !entry.shapeScreen?.showLabels) continue;
        const sh = (state.paramHandleDrag?.active && state.paramHandleDrag.entry === entry && state.paramHandleDrag.previewShape)
          ? state.paramHandleDrag.previewShape
          : entry.shapeScreen;
        const verts = sh.kind === 'inscribedPolygon'
          ? engine.inscribedPolygonVertices(sh)
          : (Array.isArray(sh.vertices) ? sh.vertices : []);
        if (verts.length < 2) continue;
        const cx = verts.reduce((s, v) => s + v.x, 0) / verts.length;
        const cy = verts.reduce((s, v) => s + v.y, 0) / verts.length;
        const cStage = toStageP({ x: cx, y: cy });
        ctx.save();
        ctx.font = '600 13px "Cambria Math", "Times New Roman", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        verts.forEach((v, idx) => {
          const sv = toStageP(v);
          const vx = sv.x - cStage.x;
          const vy = sv.y - cStage.y;
          const len = Math.max(1, Math.hypot(vx, vy));
          const lx = sv.x + (vx / len) * 16;
          const ly = sv.y + (vy / len) * 16;
          const ch = letters[idx % letters.length];
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.beginPath();
          ctx.arc(lx, ly, 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.fillText(ch, lx, ly + 0.5);
        });
        ctx.restore();
      }

      // 渲染当前活跃参数化图形的交互控制点（+ 拖拽时的实时虚线预览与吸附提示）
      const paramEntry = state.paramHandleDrag?.active ? state.paramHandleDrag.entry : getActiveParametricShapeEntry();
      if (paramEntry && engine.getParametricHandles) {
        const activeShape = (state.paramHandleDrag?.active && state.paramHandleDrag.previewShape)
          ? state.paramHandleDrag.previewShape
          : paramEntry.shapeScreen;
        if (state.paramHandleDrag?.active && state.paramHandleDrag.previewShape) {
          keepRunning = true;
          const previewSub = engine.buildShapeSubpaths({ ...activeShape, dashed: false, dashedBackHalf: false });
          ctx.save();
          ctx.strokeStyle = state.paramHandleDrag.degenerate ? '#dc2626' : '#157a5e';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 4]);
          previewSub.forEach((sp) => {
            const pts = sp?.points;
            if (!Array.isArray(pts) || pts.length < 2) return;
            ctx.beginPath();
            const p0 = toStageP(pts[0]);
            ctx.moveTo(p0.x, p0.y);
            for (let j = 1; j < pts.length; j += 1) {
              const pj = toStageP(pts[j]);
              ctx.lineTo(pj.x, pj.y);
            }
            ctx.stroke();
          });
          ctx.restore();
        }
        const handles = engine.getParametricHandles(activeShape);
        if (handles.length) {
          ctx.save();
          handles.forEach((h) => {
            const sp = toStageP(h);
            const isDraggingThis = state.paramHandleDrag?.active && state.paramHandleDrag.handleId === h.id;
            const r = isDraggingThis ? 7 : 5.5;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
            ctx.fillStyle = h.role === 'center' ? '#ecfdf5' : '#ffffff';
            ctx.fill();
            ctx.lineWidth = isDraggingThis ? 2.4 : 2;
            ctx.strokeStyle = (state.paramHandleDrag?.degenerate && isDraggingThis) ? '#dc2626' : '#157a5e';
            ctx.stroke();
            if (h.role === 'inscribed-vertex' || h.role === 'center') {
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, 2, 0, Math.PI * 2);
              ctx.fillStyle = '#157a5e';
              ctx.fill();
            }
          });
          if (state.paramHandleDrag?.active && (state.paramHandleDrag.hint || state.paramHandleDrag.degenerate)) {
            const dragH = handles.find((x) => x.id === state.paramHandleDrag.handleId) || handles[0];
            const sp = toStageP(dragH);
            const badge = state.paramHandleDrag.degenerate ? '顶点重合' : state.paramHandleDrag.hint;
            ctx.font = '600 11px system-ui, sans-serif';
            const tw = ctx.measureText(badge).width + 14;
            const bx = sp.x - tw / 2;
            const by = sp.y - 26;
            ctx.fillStyle = state.paramHandleDrag.degenerate ? '#dc2626' : '#157a5e';
            ctx.beginPath();
            ctx.roundRect ? ctx.roundRect(bx, by, tw, 20, 6) : ctx.fillRect(bx, by, tw, 20);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(badge, sp.x, by + 10);
          }
          ctx.restore();
        }
      }
    }

    // 6. 规整脉冲波纹 & 划拉擦除纸屑消散粒子
    if (state.fxParticles.length) {
      state.fxParticles = state.fxParticles.filter((p) => now - p.bornAt < p.duration);
      if (state.fxParticles.length) {
        keepRunning = true;
        ctx.save();
        for (let i = 0; i < state.fxParticles.length; i += 1) {
          const p = state.fxParticles[i];
          const t = Math.max(0, Math.min(1, (now - p.bornAt) / p.duration));
          if (p.kind === 'ripple') {
            ctx.strokeStyle = p.color || '#157a5e';
            ctx.globalAlpha = (1 - t) * 0.72;
            ctx.lineWidth = 2.2 * (1 - t * 0.5);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 7 + t * 24, 0, Math.PI * 2);
            ctx.stroke();
          } else if (p.kind === 'crumb') {
            const sec = (now - p.bornAt) / 1000;
            const px = p.x + p.vx * sec;
            const py = p.y + p.vy * sec + 42 * sec * sec;
            ctx.fillStyle = '#64748b';
            ctx.globalAlpha = (1 - t) * 0.65;
            ctx.beginPath();
            ctx.arc(px, py, p.r * (1 - t * 0.5), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    ctx.restore();
    if (keepRunning) {
      state.laserState.rafId = window.requestAnimationFrame(renderLaserFrame);
    }
  }

  function setupLaserPointer() {
    const canvas = els.laserCanvas;
    if (!canvas) return;

    const getPt = (evt) => {
      const rect = canvas.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    canvas.addEventListener('pointerdown', (evt) => {
      if (state.activeTool !== 'laser') return;
      evt.preventDefault();
      closeToolPopover();
      const pt = getPt(evt);
      const ls = state.laserState;
      ls.pointerDown = true;
      ls.pointerId = evt.pointerId;
      ls.hoverPt = pt;
      try { canvas.setPointerCapture(evt.pointerId); } catch (_) {}

      const now = performance.now();
      if (state.laserConfig.mode === 'trail') {
        ls.trailPoints.push({ x: pt.x, y: pt.y, t: now, color: state.laserConfig.color, breakBefore: true });
      } else if (state.laserConfig.mode === 'linger') {
        const stroke = { color: state.laserConfig.color, points: [pt], endedAt: 0 };
        ls.activeLinger = stroke;
        ls.lingerStrokes.push(stroke);
      }
      ensureLaserLoop();
    });

    canvas.addEventListener('pointermove', (evt) => {
      if (state.activeTool !== 'laser') return;
      const pt = getPt(evt);
      const ls = state.laserState;
      ls.hoverPt = pt;
      if (ls.pointerDown && evt.pointerId === ls.pointerId) {
        const now = performance.now();
        if (state.laserConfig.mode === 'trail') {
          ls.trailPoints.push({ x: pt.x, y: pt.y, t: now, color: state.laserConfig.color });
          if (ls.trailPoints.length > 260) ls.trailPoints.shift();
        } else if (state.laserConfig.mode === 'linger' && ls.activeLinger) {
          const pts = ls.activeLinger.points;
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 2.5) {
            pts.push(pt);
          }
        }
      }
      ensureLaserLoop();
    });

    const endLaser = (evt) => {
      const ls = state.laserState;
      if (!ls.pointerDown || (evt && evt.pointerId !== ls.pointerId)) return;
      ls.pointerDown = false;
      ls.pointerId = null;
      if (ls.activeLinger) {
        ls.activeLinger.endedAt = performance.now();
        ls.activeLinger = null;
      }
      ensureLaserLoop();
    };

    canvas.addEventListener('pointerup', endLaser);
    canvas.addEventListener('pointercancel', endLaser);
    canvas.addEventListener('pointerleave', () => {
      if (!state.laserState.pointerDown) {
        state.laserState.hoverPt = null;
      }
    });
    canvas.addEventListener('wheel', (evt) => {
      if (state.activeTool === 'laser' && state.laserConfig.mode === 'spotlight') {
        evt.preventDefault();
        const delta = evt.deltaY < 0 ? 14 : -14;
        state.laserState.spotlightRadius = Math.max(54, Math.min(280, (state.laserState.spotlightRadius || 118) + delta));
        ensureLaserLoop();
      }
    }, { passive: false });
  }

  // ------------------------- OneNote 垂直插空工具 -------------------------

  function syncInsertSpaceOverlay(visible) {
    if (!els.spaceGuide) return;
    els.spaceGuide.hidden = !visible;
    if (!visible) {
      state.spaceDrag.active = false;
      state.spaceDrag.targets = [];
      if (els.spaceBand) els.spaceBand.style.height = '0px';
    } else {
      const h = els.canvasStage?.clientHeight || 600;
      if (els.spaceLine) els.spaceLine.style.top = `${Math.round(h * 0.45)}px`;
      if (els.spaceBand) {
        els.spaceBand.style.top = `${Math.round(h * 0.45)}px`;
        els.spaceBand.style.height = '0px';
      }
      if (els.spaceBadge) els.spaceBadge.textContent = '↕ 按住上下拖动：下方笔迹同步腾空 / 收紧';
    }
  }

  function setupInsertSpaceOverlay() {
    if (!els.spaceGuide) return;
    const getRelY = (evt) => {
      const rect = els.canvasStage.getBoundingClientRect();
      return evt.clientY - rect.top;
    };

    els.spaceGuide.addEventListener('pointermove', (evt) => {
      if (state.activeTool !== 'space') return;
      const y = getRelY(evt);
      if (!state.spaceDrag.active) {
        if (els.spaceLine) els.spaceLine.style.top = `${Math.round(y)}px`;
        if (els.spaceBand) {
          els.spaceBand.style.top = `${Math.round(y)}px`;
          els.spaceBand.style.height = '0px';
        }
        return;
      }
      if (evt.pointerId !== state.spaceDrag.pointerId) return;
      state.spaceDrag.curScreenY = y;
      const dy = Math.round(y - state.spaceDrag.startScreenY);
      const top = Math.min(state.spaceDrag.startScreenY, y);
      const height = Math.abs(dy);
      if (els.spaceBand) {
        els.spaceBand.style.top = `${Math.round(top)}px`;
        els.spaceBand.style.height = `${Math.round(height)}px`;
      }
      if (els.spaceLine) els.spaceLine.style.top = `${Math.round(y)}px`;
      if (els.spaceBadge) {
        const count = state.spaceDrag.targets.length;
        if (dy >= 0) els.spaceBadge.textContent = `↓ 向下腾空 +${dy}px（移动 ${count} 笔）`;
        else els.spaceBadge.textContent = `↑ 向上收紧 ${dy}px（移动 ${count} 笔）`;
      }
      ensureLaserLoop();
    });

    els.spaceGuide.addEventListener('pointerdown', (evt) => {
      if (state.activeTool !== 'space' || !state.editor?.image || !state.editor?.viewport || !window.jsdraw?.Vec2) return;
      evt.preventDefault();
      closeToolPopover();
      const y = getRelY(evt);
      const vp = state.editor.viewport;
      const startCanvas = vp.screenToCanvas(window.jsdraw.Vec2.of(0, y));
      const allElems = state.editor.image.getAllElements();
      const targets = allElems.filter((el) => {
        if (!el) return false;
        if (typeof el.isBackground === 'function' && el.isBackground()) return false;
        if (isActualQuestionCardElement(el)) return false;
        const b = el.getBBox?.();
        if (!b) return false;
        return (b.y + b.h * 0.35) >= startCanvas.y;
      });
      state.spaceDrag = {
        active: true,
        pointerId: evt.pointerId,
        startScreenY: y,
        curScreenY: y,
        startCanvasY: startCanvas.y,
        targets,
      };
      try { els.spaceGuide.setPointerCapture(evt.pointerId); } catch (_) {}
      ensureLaserLoop();
    });

    const finishSpaceDrag = (evt) => {
      if (!state.spaceDrag.active || (evt && evt.pointerId !== state.spaceDrag.pointerId)) return;
      const drag = state.spaceDrag;
      const dyScreen = drag.curScreenY - drag.startScreenY;
      state.spaceDrag = { active: false, pointerId: null, startScreenY: 0, curScreenY: 0, startCanvasY: 0, targets: [] };
      if (els.spaceBand) els.spaceBand.style.height = '0px';
      if (els.spaceBadge) els.spaceBadge.textContent = '↕ 按住上下拖动：下方笔迹同步腾空 / 收紧';

      const editor = state.editor;
      const jd = window.jsdraw;
      if (Math.abs(dyScreen) < 6 || !drag.targets.length || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) {
        if (Math.abs(dyScreen) >= 6 && !drag.targets.length) {
          showToast('分界线下方没有可移动的手写笔迹', 'info', 1800);
        }
        return;
      }

      const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
      const dyCanvas = dyScreen / scale;
      const transform = jd.Mat33.translation(jd.Vec2.of(0, dyCanvas));
      const cmds = drag.targets
        .filter((el) => typeof el.transformBy === 'function')
        .map((el) => el.transformBy(transform));
      if (!cmds.length) return;
      editor.dispatch(jd.uniteCommands(cmds));

      // 同步更新受影响图形的磁吸锚点坐标与右键微调几何坐标
      drag.targets.forEach((el) => {
        const id = el.getId?.();
        if (id && state.shapeAnchorMap.has(id)) {
          state.shapeAnchorMap.set(
            id,
            state.shapeAnchorMap.get(id).map((a) => ({ ...a, y: a.y + dyCanvas })),
          );
        }
        if (id && state.snappedShapeMap.has(id)) {
          const entry = state.snappedShapeMap.get(id);
          translateShapeGeometry(entry.shapeScreen, 0, dyCanvas);
          entry.lastBBox = snapshotElementBBox(el);
        }
      });
      showToast(
        dyScreen > 0
          ? `已向下腾出空白（移动 ${cmds.length} 笔，Ctrl+Z 可还原）`
          : `已向上收紧留白（移动 ${cmds.length} 笔，Ctrl+Z 可还原）`,
        'info',
        2100,
      );
    };

    els.spaceGuide.addEventListener('pointerup', finishSpaceDrag);
    els.spaceGuide.addEventListener('pointercancel', finishSpaceDrag);
  }

  // ------------------------- 虚拟数学直尺 -------------------------

  function updateRulerTransform() {
    if (!els.ruler) return;
    const r = state.ruler;
    els.ruler.style.width = `${Math.round(r.length)}px`;
    els.ruler.style.height = `${Math.round(r.height)}px`;
    els.ruler.style.transform = `translate(${Math.round(r.cx - r.length / 2)}px, ${Math.round(r.cy - r.height / 2)}px) rotate(${r.angleDeg}deg)`;
    if (els.rulerAngle) {
      const displayDeg = Math.round(r.angleDeg * 10) / 10;
      els.rulerAngle.textContent = `${displayDeg}°`;
    }
  }

  function toggleRuler(force) {
    const next = typeof force === 'boolean' ? force : !state.ruler.visible;
    state.ruler.visible = next;
    if (next && !state.ruler.initialized && els.canvasStage) {
      state.ruler.cx = Math.round((els.canvasStage.clientWidth || 960) / 2);
      state.ruler.cy = Math.round((els.canvasStage.clientHeight || 640) * 0.54);
      state.ruler.angleDeg = 0;
      state.ruler.initialized = true;
    }
    if (els.ruler) els.ruler.hidden = !next;
    if (els.rulerBtn) {
      els.rulerBtn.classList.toggle('is-active', next);
      els.rulerBtn.setAttribute('aria-pressed', String(next));
    }
    if (next) updateRulerTransform();
  }

  function setupVirtualRuler() {
    if (!els.ruler) return;
    let dragMode = null; // 'move' | 'rotate'
    let dragPointerId = null;
    let startClient = { x: 0, y: 0 };
    let startCenter = { cx: 0, cy: 0 };
    let startAngleDeg = 0;
    let startPointerAngle = 0;

    els.ruler.addEventListener('pointerdown', (evt) => {
      if (evt.target.closest('#wbRulerCloseBtn')) return;
      evt.preventDefault();
      evt.stopPropagation();
      const isRot = Boolean(evt.target.closest('[data-ruler-rotate]'));
      dragMode = isRot ? 'rotate' : 'move';
      dragPointerId = evt.pointerId;
      startClient = { x: evt.clientX, y: evt.clientY };
      startCenter = { cx: state.ruler.cx, cy: state.ruler.cy };
      startAngleDeg = state.ruler.angleDeg;
      const stageRect = els.canvasStage.getBoundingClientRect();
      startPointerAngle = Math.atan2(
        (evt.clientY - stageRect.top) - state.ruler.cy,
        (evt.clientX - stageRect.left) - state.ruler.cx,
      );
      els.ruler.classList.add('is-dragging');
      try { els.ruler.setPointerCapture(evt.pointerId); } catch (_) {}
    });

    els.ruler.addEventListener('pointermove', (evt) => {
      if (!dragMode || evt.pointerId !== dragPointerId) return;
      if (dragMode === 'move') {
        state.ruler.cx = startCenter.cx + (evt.clientX - startClient.x);
        state.ruler.cy = startCenter.cy + (evt.clientY - startClient.y);
      } else if (dragMode === 'rotate') {
        const stageRect = els.canvasStage.getBoundingClientRect();
        const curAng = Math.atan2(
          (evt.clientY - stageRect.top) - state.ruler.cy,
          (evt.clientX - stageRect.left) - state.ruler.cx,
        );
        const rawDeg = startAngleDeg + ((curAng - startPointerAngle) * 180) / Math.PI;
        state.ruler.angleDeg = window.WhiteboardInkEngine
          ? window.WhiteboardInkEngine.snapRulerAngleDeg(rawDeg, 3.5)
          : Math.round(rawDeg);
      }
      updateRulerTransform();
    });

    const endRulerDrag = (evt) => {
      if (!dragMode || (evt && evt.pointerId !== dragPointerId)) return;
      dragMode = null;
      dragPointerId = null;
      els.ruler.classList.remove('is-dragging');
    };
    els.ruler.addEventListener('pointerup', endRulerDrag);
    els.ruler.addEventListener('pointercancel', endRulerDrag);

    els.ruler.addEventListener('wheel', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      const step = evt.shiftKey ? 15 : 5;
      const raw = state.ruler.angleDeg + (evt.deltaY > 0 ? step : -step);
      state.ruler.angleDeg = window.WhiteboardInkEngine
        ? window.WhiteboardInkEngine.snapRulerAngleDeg(raw, 2)
        : raw;
      updateRulerTransform();
    }, { passive: false });

    if (els.rulerCloseBtn) {
      els.rulerCloseBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleRuler(false);
      });
    }
  }

  // ------------------------- 讲课渐进遮罩帘 -------------------------

  function renderCurtainPosition() {
    if (!els.curtain) return;
    const pct = Math.max(10, Math.min(90, Math.round(state.curtain.ratio * 100)));
    els.curtain.classList.toggle('is-bottom', state.curtain.side === 'bottom');
    els.curtain.classList.toggle('is-top', state.curtain.side === 'top');
    if (state.curtain.side === 'bottom') {
      els.curtain.style.top = `${pct}%`;
      els.curtain.style.bottom = '0px';
    } else {
      els.curtain.style.top = '0px';
      els.curtain.style.bottom = `${100 - pct}%`;
    }
  }

  function toggleCurtain(force) {
    const next = typeof force === 'boolean' ? force : !state.curtain.visible;
    state.curtain.visible = next;
    if (els.curtain) els.curtain.hidden = !next;
    if (els.curtainBtn) {
      els.curtainBtn.classList.toggle('is-active', next);
      els.curtainBtn.setAttribute('aria-pressed', String(next));
    }
    if (next) renderCurtainPosition();
  }

  function setupClassroomCurtain() {
    if (!els.curtain || !els.curtainGrip) return;
    let dragging = false;
    let pointerId = null;

    els.curtainGrip.addEventListener('pointerdown', (evt) => {
      if (evt.target.closest('button')) return;
      evt.preventDefault();
      evt.stopPropagation();
      dragging = true;
      pointerId = evt.pointerId;
      try { els.curtainGrip.setPointerCapture(evt.pointerId); } catch (_) {}
    });

    els.curtainGrip.addEventListener('pointermove', (evt) => {
      if (!dragging || evt.pointerId !== pointerId || !els.canvasStage) return;
      const rect = els.canvasStage.getBoundingClientRect();
      const rel = (evt.clientY - rect.top) / Math.max(1, rect.height);
      state.curtain.ratio = Math.max(0.12, Math.min(0.88, rel));
      renderCurtainPosition();
    });

    const endDrag = (evt) => {
      if (!dragging || (evt && evt.pointerId !== pointerId)) return;
      dragging = false;
      pointerId = null;
    };
    els.curtainGrip.addEventListener('pointerup', endDrag);
    els.curtainGrip.addEventListener('pointercancel', endDrag);

    if (els.curtainFlipBtn) {
      els.curtainFlipBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        state.curtain.side = state.curtain.side === 'bottom' ? 'top' : 'bottom';
        renderCurtainPosition();
      });
    }
    if (els.curtainCloseBtn) {
      els.curtainCloseBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleCurtain(false);
      });
    }
  }

  // ------------------------- 套索魔法操作条（改色 / 复制 / 变虚线 / 存为解析图 / 删） -------------------------

  function hideLassoMagicBar() {
    state.lassoBarVisible = false;
    if (els.lassoBar) els.lassoBar.hidden = true;
  }

  function getActiveSelectedElements() {
    const selTool = state.tools.select;
    const box = selTool && selTool.selectionBox;
    if (!box || typeof box.getSelectedObjects !== 'function') return [];
    return box.getSelectedObjects().filter(Boolean);
  }

  function syncLassoMagicBar() {
    if (!els.lassoBar || !els.canvasStage || state.activeTool !== 'select') {
      hideLassoMagicBar();
      return;
    }
    const selTool = state.tools.select;
    const box = selTool && selTool.selectionBox;
    const elems = getActiveSelectedElements();
    if (!box || !elems.length) {
      hideLassoMagicBar();
      return;
    }
    const screenRegion = typeof box.getScreenRegion === 'function' ? box.getScreenRegion() : null;
    if (!screenRegion) {
      hideLassoMagicBar();
      return;
    }
    const imagesOnly = elems.length > 0 && elems.every((el) => isCanvasImageComponent(el));
    els.lassoBar.classList.toggle('is-images-only', imagesOnly);
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const barHalfW = imagesOnly ? 135 : 195;
    const centerX = screenRegion.x + screenRegion.w / 2;
    const left = Math.max(barHalfW, Math.min(stageW - barHalfW, centerX));
    const preferredTop = screenRegion.y - 30;
    const top = preferredTop >= 76 ? preferredTop : Math.min(stageH - 22, screenRegion.y + screenRegion.h + 46);

    els.lassoBar.style.left = `${Math.round(left)}px`;
    els.lassoBar.style.top = `${Math.round(top)}px`;
    els.lassoBar.hidden = false;
    state.lassoBarVisible = true;
    const pasteBtn = els.lassoBar.querySelector('button[data-lasso-action="paste"]');
    if (pasteBtn) {
      pasteBtn.hidden = !(state.canvasClipboard && Array.isArray(state.canvasClipboard.elements) && state.canvasClipboard.elements.length > 0);
    }
    if (elems.length === 1) {
      const singleId = elems[0]?.getId?.();
      const paramEntry = singleId ? state.snappedShapeMap.get(singleId) : null;
      if (paramEntry) {
        state.activeParamShapeEntry = paramEntry;
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
    }
  }

  function copyElementsToCanvasClipboard(elems) {
    const engine = window.WhiteboardInkEngine;
    if (!Array.isArray(elems) || !elems.length) return false;
    let union = null;
    const clonedElements = [];
    const clonedShapes = [];
    elems.forEach((el) => {
      if (!el || typeof el.clone !== 'function') return;
      const copy = el.clone();
      clonedElements.push(copy);
      const b = el.getBBox?.();
      if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
        union = union ? union.union(b) : b;
      }
      const origId = el.getId?.();
      const entry = origId ? state.snappedShapeMap.get(origId) : null;
      clonedShapes.push(
        entry && entry.shapeScreen && engine
          ? {
              shapeScreen: engine.cloneShape(entry.shapeScreen),
              color: entry.color,
              widthCanvas: entry.widthCanvas,
              dashLen: entry.dashLen,
              gapLen: entry.gapLen,
            }
          : null,
      );
    });
    if (!clonedElements.length || !union) return false;
    state.canvasClipboard = {
      elements: clonedElements,
      shapes: clonedShapes,
      unionBox: { x: union.x, y: union.y, w: union.w, h: union.h },
      copiedAt: Date.now(),
      pasteCount: 0,
    };
    const pasteBtn = els.lassoBar?.querySelector?.('button[data-lasso-action="paste"]');
    if (pasteBtn) pasteBtn.hidden = false;
    showToast(`已复制 ${clonedElements.length} 项，按 Ctrl+V 在鼠标位置粘贴`, 'info', 2000);
    return true;
  }

  function pasteCanvasClipboardAt(targetCanvasPt = null) {
    const clip = state.canvasClipboard;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!clip || !Array.isArray(clip.elements) || !clip.elements.length || !editor?.image || !editor?.viewport || !jd) {
      return false;
    }
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    let destCenter = targetCanvasPt;
    if (!destCenter || !Number.isFinite(destCenter.x) || !Number.isFinite(destCenter.y)) {
      if (state.lastPointerCanvas && Number.isFinite(state.lastPointerCanvas.x) && Number.isFinite(state.lastPointerCanvas.y)) {
        destCenter = { x: state.lastPointerCanvas.x, y: state.lastPointerCanvas.y };
      } else {
        const stageW = els.canvasStage?.clientWidth || 1000;
        const stageH = els.canvasStage?.clientHeight || 700;
        const c = vp.screenToCanvas(jd.Vec2.of(stageW / 2, stageH / 2));
        destCenter = { x: c.x, y: c.y };
      }
    }
    const srcCx = clip.unionBox.x + clip.unionBox.w / 2;
    const srcCy = clip.unionBox.y + clip.unionBox.h / 2;
    const jitter = (clip.pasteCount || 0) * (12 / scale);
    const dx = (destCenter.x - srcCx) + (Math.hypot(destCenter.x - srcCx, destCenter.y - srcCy) < 8 / scale ? (24 / scale + jitter) : 0);
    const dy = (destCenter.y - srcCy) + (Math.hypot(destCenter.x - srcCx, destCenter.y - srcCy) < 8 / scale ? (18 / scale + jitter) : 0);
    const transMat = jd.Mat33.translation(jd.Vec2.of(dx, dy));

    const freshCopies = [];
    const addCmds = [];
    const metaPairs = [];
    clip.elements.forEach((templateEl, idx) => {
      if (!templateEl || typeof templateEl.clone !== 'function') return;
      const cloneEl = templateEl.clone();
      if (typeof cloneEl.applyTransformation === 'function') {
        cloneEl.applyTransformation(transMat);
      }
      const shapeMeta = clip.shapes && clip.shapes[idx];
      if (shapeMeta && shapeMeta.shapeScreen && engine) {
        const movedShape = engine.cloneShape(shapeMeta.shapeScreen);
        translateShapeGeometry(movedShape, dx, dy);
        attachParametricMetadata(cloneEl, movedShape);
        metaPairs.push({ element: cloneEl, shapeMeta, movedShape });
      }
      freshCopies.push(cloneEl);
      addCmds.push(jd.EditorImage.addComponent(cloneEl, true));
    });
    if (!addCmds.length) return false;

    editor.dispatch(jd.uniteCommands(addCmds));
    clip.pasteCount = (clip.pasteCount || 0) + 1;

    metaPairs.forEach(({ element, shapeMeta, movedShape }) => {
      const reg = registerSnappedShape({
        element,
        rawStroke: null,
        shapeScreen: movedShape,
        color: shapeMeta.color,
        widthCanvas: shapeMeta.widthCanvas,
        dashLen: shapeMeta.dashLen,
        gapLen: shapeMeta.gapLen,
      });
      if (reg && Array.isArray(movedShape.anchors)) {
        state.shapeAnchorMap.set(element.getId(), movedShape.anchors);
      }
    });

    if (typeof state.tools.select?.setSelection === 'function') {
      if (state.activeTool !== 'select') selectTool('select');
      state.tools.select.setSelection(freshCopies);
      setTimeout(() => syncLassoMagicBar(), 20);
    }
    showToast(`已粘贴 ${freshCopies.length} 项（Ctrl+Z 可撤销）`, 'info', 1600);
    return true;
  }

  function duplicateSelectedElementsOffset(elems) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor || !jd || !Array.isArray(elems) || !elems.length) return false;
    const scale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const dx = 32 / scale;
    const dy = 22 / scale;
    const dupCmd = new jd.Duplicate(elems);
    const offset = jd.Mat33.translation(jd.Vec2.of(dx, dy));
    const shiftCmds = dupCmd.duplicates
      .filter((d) => typeof d.transformBy === 'function')
      .map((d) => d.transformBy(offset));
    editor.dispatch(jd.uniteCommands([dupCmd, ...shiftCmds]));

    if (engine && Array.isArray(dupCmd.duplicates)) {
      dupCmd.duplicates.forEach((dupEl, idx) => {
        const srcEl = elems[idx];
        const srcEntry = srcEl?.getId ? state.snappedShapeMap.get(srcEl.getId()) : null;
        if (srcEntry && srcEntry.shapeScreen && dupEl) {
          const movedShape = engine.cloneShape(srcEntry.shapeScreen);
          translateShapeGeometry(movedShape, dx, dy);
          registerSnappedShape({
            ...srcEntry,
            element: dupEl,
            rawStroke: null,
            shapeScreen: movedShape,
          });
        }
      });
    }
    if (typeof state.tools.select?.setSelection === 'function' && dupCmd.duplicates?.length) {
      state.tools.select.setSelection(dupCmd.duplicates);
      setTimeout(() => syncLassoMagicBar(), 20);
    } else {
      state.tools.select?.clearSelection?.();
      hideLassoMagicBar();
    }
    showToast(`已再放一份（${elems.length} 项，可直接拖动）`, 'info', 1800);
    return true;
  }

  async function saveSelectedRegionAsSolutionImage(elems) {
    if (!state.board || !state.board.publication_id) {
      showToast('自由白板未绑定题目，请使用菜单下载 PNG/SVG', 'info', 2400);
      return;
    }
    const jd = window.jsdraw;
    if (!jd || !elems.length) return;
    let union = null;
    elems.forEach((el) => {
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      union = union ? union.union(b) : b;
    });
    if (!union || union.w <= 0 || union.h <= 0) return;

    const pad = 20;
    const dpr = 2;
    const outW = Math.min(2200, Math.max(80, Math.round((union.w + pad * 2) * dpr)));
    const outH = Math.min(2200, Math.max(80, Math.round((union.h + pad * 2) * dpr)));
    const scale = Math.min(outW / (union.w + pad * 2), outH / (union.h + pad * 2));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(outW, outH));
    vp.resetTransform(
      jd.Mat33.scaling2D(scale).rightMul(jd.Mat33.translation(jd.Vec2.of(-union.x + pad, -union.y + pad))),
    );
    const renderer = new jd.CanvasRenderer(ctx, vp);
    elems.forEach((el) => {
      try { el.render(renderer, vp.visibleRect); } catch (_) {}
    });

    const dataUrl = canvas.toDataURL('image/png');
    try {
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/save-solution-image`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_data_url: dataUrl }),
      });
      showToast(data.message || '已将选区图形存为本题解析配图', 'success', 3400);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 'error', 3600);
    }
  }

  function convertSelectedStrokesToDashed(elems) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor || !jd || !engine) return;

    const strokes = elems.filter((el) => el instanceof jd.Stroke && Array.isArray(el.parts) && el.parts.length > 0);
    if (!strokes.length) {
      showToast('请选中至少一条手写笔迹', 'info', 1800);
      return;
    }

    const scale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const dashCanvas = 11 / scale;
    const gapCanvas = 7.5 / scale;
    const toAdd = [];
    const toErase = [];

    strokes.forEach((st) => {
      const styleInfo = st.getStyle ? st.getStyle() : {};
      const color = styleInfo.color || jd.Color4.fromHex('#1c242b');
      const firstPart = st.parts[0];
      const strokeWidth = firstPart?.style?.stroke?.width || (3 / scale);
      const subpaths = [];

      st.parts.forEach((part) => {
        const pts = [];
        if (part.startPoint) pts.push({ x: part.startPoint.x, y: part.startPoint.y });
        if (Array.isArray(part.commands)) {
          part.commands.forEach((cmd) => {
            if (cmd.point) pts.push({ x: cmd.point.x, y: cmd.point.y });
            else if (cmd.endPoint) pts.push({ x: cmd.endPoint.x, y: cmd.endPoint.y });
          });
        }
        if (pts.length >= 2) {
          const dashedSegs = engine.dashPolyline(pts, dashCanvas, gapCanvas);
          dashedSegs.forEach((seg) => subpaths.push({ points: seg, closed: false }));
        }
      });

      const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
        color,
        widthCanvas: strokeWidth,
        isScreenSpace: false,
      });
      if (rebuilt) {
        toErase.push(st);
        toAdd.push(rebuilt);
      }
    });

    if (!toAdd.length) return;
    const cmds = [
      new jd.Erase(toErase),
      ...toAdd.map((s) => jd.EditorImage.addComponent(s, true)),
    ];
    editor.dispatch(jd.uniteCommands(cmds));
    state.tools.select?.clearSelection?.();
    hideLassoMagicBar();
    showToast(`已将 ${toAdd.length} 笔转为虚线`, 'info', 1800);
  }

  function setupLassoMagicBar() {
    if (!els.lassoBar) return;
    els.lassoBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    els.lassoBar.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const editor = state.editor;
      const jd = window.jsdraw;
      const elems = getActiveSelectedElements();
      if (!editor || !jd || !elems.length) {
        hideLassoMagicBar();
        return;
      }

      const colorBtn = evt.target.closest('button[data-lasso-color]');
      if (colorBtn) {
        const color = hexToColor4(colorBtn.dataset.lassoColor, 1);
        const cmds = elems
          .filter((el) => typeof el.updateStyle === 'function')
          .map((el) => el.updateStyle({ color }));
        if (cmds.length) {
          editor.dispatch(jd.uniteCommands(cmds));
          showToast('已批量更换选中笔迹颜色', 'info', 1600);
        }
        return;
      }

      const actBtn = evt.target.closest('button[data-lasso-action]');
      if (!actBtn) return;
      const action = actBtn.dataset.lassoAction;

      if (action === 'scale-down' || action === 'scale-up') {
        const factor = action === 'scale-up' ? 1.18 : 0.85;
        let union = null;
        elems.forEach((el) => {
          const b = el.getBBox?.();
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
          union = union ? union.union(b) : b;
        });
        if (!union || union.w <= 0 || union.h <= 0) return;
        const nextW = union.w * factor;
        const nextH = union.h * factor;
        if (Math.min(nextW, nextH) < 32 || Math.max(nextW, nextH) > 4200) {
          showToast(action === 'scale-up' ? '已达到最大缩放尺寸' : '已达到最小缩放尺寸', 'info', 1400);
          return;
        }
        const center = jd.Vec2.of(union.x + union.w / 2, union.y + union.h / 2);
        const scaleMat = jd.Mat33.scaling2D(factor, center);
        const cmds = elems
          .map((el) => {
            if (typeof el.setZIndexAndTransformBy === 'function' && typeof el.getZIndex === 'function') {
              const z = el.getZIndex();
              return el.setZIndexAndTransformBy(scaleMat, z, z);
            }
            if (typeof el.transformBy === 'function') return el.transformBy(scaleMat);
            return null;
          })
          .filter(Boolean);
        if (cmds.length) {
          state.suppressStrokeTelemetry = elems.every((el) => isCanvasImageComponent(el));
          try {
            editor.dispatch(jd.uniteCommands(cmds));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          if (typeof state.tools.select?.setSelection === 'function') {
            state.tools.select.setSelection(elems);
          }
          setTimeout(() => syncLassoMagicBar(), 20);
        }
      } else if (action === 'copy') {
        copyElementsToCanvasClipboard(elems);
      } else if (action === 'duplicate-offset' || action === 'duplicate') {
        duplicateSelectedElementsOffset(elems);
      } else if (action === 'paste') {
        pasteCanvasClipboardAt();
      } else if (action === 'dashed') {
        convertSelectedStrokesToDashed(elems);
      } else if (action === 'save-solution-fig') {
        void saveSelectedRegionAsSolutionImage(elems);
      } else if (action === 'delete') {
        editor.dispatch(new jd.Erase(elems));
        state.tools.select?.clearSelection?.();
        hideLassoMagicBar();
        showToast(`已删除 ${elems.length} 项（Ctrl+Z 可恢复）`, 'info', 1800);
      }
    });
  }

  function fitAllContentToView({ fromShortcut = false } = {}) {
    if (
      fromShortcut &&
      (els.canvasStage?.classList.contains('is-ink-drawing') || Date.now() - (state.lastPenActivityAt || 0) < 550)
    ) {
      return;
    }
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!editor?.image || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) return;
    const elems = editor.image.getAllElements().filter((el) => el && !(typeof el.isBackground === 'function' && el.isBackground()));
    if (!elems.length) {
      editor.viewport.resetTransform(jd.Mat33.identity);
      editor.queueRerender?.();
      showToast('已回到默认画布视野', 'info', 1400);
      return;
    }
    let union = null;
    elems.forEach((el) => {
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      union = union ? union.union(b) : b;
    });
    if (!union || union.w <= 0 || union.h <= 0) return;

    const stageW = els.canvasStage?.clientWidth || 1000;
    const stageH = els.canvasStage?.clientHeight || 700;
    const padX = 48;
    const topPad = 76;
    const botPad = 36;
    const availW = Math.max(120, stageW - padX * 2);
    const availH = Math.max(120, stageH - topPad - botPad);
    const scale = Math.max(0.2, Math.min(1.8, Math.min(availW / union.w, availH / union.h)));
    const tx = Math.round((stageW - union.w * scale) / 2 - union.x * scale);
    const ty = Math.round(topPad + (availH - union.h * scale) / 2 - union.y * scale);
    applyViewportSpec({ scale, tx, ty });
    showToast('已缩放适应全部板书', 'info', 1400);
  }

  function toggleShortcutsModal(force) {
    if (!els.shortcutsModal) return;
    const willOpen = typeof force === 'boolean' ? force : els.shortcutsModal.hidden;
    els.shortcutsModal.hidden = !willOpen;
    if (willOpen) {
      closeToolPopover();
      if (els.exportMenu) els.exportMenu.hidden = true;
    }
  }

  function adjustActivePenThickness(delta) {
    if (state.activeTool && state.activeTool.startsWith('pen-')) {
      const idx = Number(state.activeTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      const step = cfg.isHighlighter ? 4 : (delta > 0 ? 0.5 : -0.5);
      const next = Math.max(1, Math.min(cfg.max || 24, Math.round((cfg.thickness + (delta > 0 ? Math.abs(step) : -Math.abs(step))) * 2) / 2));
      cfg.thickness = next;
      applyPenConfig(idx, { persist: true });
      if (state.openPopoverTool === state.activeTool) syncPopoverContents(state.activeTool);
      showToast(`当前画笔粗细：${next}px`, 'info', 1100);
    } else if (state.activeTool === 'eraser') {
      const next = Math.max(4, Math.min(60, state.eraserConfig.thickness + (delta > 0 ? 4 : -4)));
      state.eraserConfig.thickness = next;
      applyEraserConfig();
      if (state.openPopoverTool === 'eraser') syncPopoverContents('eraser');
      showToast(`橡皮擦范围：${next}px`, 'info', 1100);
    }
  }

  function toggleActivePenDashed() {
    if (!state.activeTool || !state.activeTool.startsWith('pen-')) {
      showToast('切换到画笔后再按 D 切换虚线', 'info', 1500);
      return;
    }
    const idx = Number(state.activeTool.slice(4));
    const cfg = state.penConfigs[idx];
    if (!cfg) return;
    cfg.dashed = !cfg.dashed;
    applyPenConfig(idx, { persist: true });
    if (state.openPopoverTool === state.activeTool) syncPopoverContents(state.activeTool);
    showToast(cfg.dashed ? '已切为虚线（辅助线模式）' : '已切回实线', 'info', 1500);
  }

  function mountEditor() {
    if (!window.jsdraw || !window.jsdraw.Editor) {
      showToast('未能加载 js-draw 白板引擎，请刷新重试', 'error', 5000);
      return null;
    }
    if (state.editor) {
      if (typeof state.inkCleanup === 'function') {
        state.inkCleanup();
        state.inkCleanup = null;
      }
      try {
        state.editor.remove();
      } catch (_) {
        /* ignore cleanup errors */
      }
      state.editor = null;
    }
    els.canvasHost.innerHTML = '';
    state.shapeAnchorMap.clear();
    state.snappedShapeMap.clear();
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
    if (typeof clearCanvasImageOverlay === 'function') clearCanvasImageOverlay();
    if (typeof hideCardFigBar === 'function') hideCardFigBar();
    if (els.cardFigHandle) els.cardFigHandle.hidden = true;
    if (state.dismissedAxesPairs) state.dismissedAxesPairs.clear();
    hideSnapPill();
    hideLassoMagicBar();

    const {
      Editor,
      EditorEventType,
      PenTool,
      EraserTool,
      SelectionTool,
      TextTool,
      PanZoomTool,
      Erase,
      getLocalizationTable,
    } = window.jsdraw;
    const editor = new Editor(els.canvasHost, {
      localization: getLocalizationTable(['zh', 'zh-CN']),
      wheelEventsEnabled: true,
      minZoom: 0.15,
      maxZoom: 8,
      appInfo: {
        name: '题有据 · 内置白板',
        description: '离线数学手写白板（基于 MIT 开源引擎 js-draw）',
      },
    });
    // 使用题有据定制悬浮工具台，不再挂载 js-draw 默认工具栏与移动弹窗
    // #70 Part 2: 修复 Windows HiDPI（125%/150%/200%）下 js-draw RenderingCache 把
    // maxScale 钳死在 Math.max(1, 1.3/dpr) 导致 2 次打开白板后题卡与笔迹退化为 1× 模糊瓦片的问题，
    // 同时在干/湿墨水层和瓦片渲染器上启用高质量重采样（imageSmoothingQuality = 'high'）。
    try {
      const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
      const disp = editor.display;
      const applyHighQuality = (renderer) => {
        const c = renderer && renderer.ctx;
        if (c) {
          c.imageSmoothingEnabled = true;
          if ('imageSmoothingQuality' in c) c.imageSmoothingQuality = 'high';
        }
        return renderer;
      };
      if (disp) {
        applyHighQuality(disp.dryInkRenderer);
        applyHighQuality(disp.wetInkRenderer);
        const cacheProps = disp.cache?.sharedState?.props;
        if (cacheProps) {
          cacheProps.maxScale = Math.min(1, 1.05 / dpr);
          if (typeof cacheProps.createRenderer === 'function') {
            const origCreate = cacheProps.createRenderer;
            cacheProps.createRenderer = () => applyHighQuality(origCreate());
          }
        }
      }
    } catch (_) {
      /* graceful fallback on older/mocked display */
    }

    const basePens = editor.toolController.getMatchingTools(PenTool);
    // 扩展到 5 支 OneNote 风格独立画笔槽（墨黑 / 朱红 / 钴蓝 / 松翠 / 荧光笔）
    const extraPens = [];
    while (basePens.length + extraPens.length < state.penConfigs.length) {
      const slotIdx = basePens.length + extraPens.length;
      const newPen = new PenTool(editor, `画笔 ${slotIdx + 1}`, {
        color: hexToColor4(state.penConfigs[slotIdx].color, state.penConfigs[slotIdx].alpha),
        thickness: state.penConfigs[slotIdx].thickness,
      });
      if (typeof newPen.setToolGroup === 'function' && editor.toolController.primaryToolGroup) {
        newPen.setToolGroup(editor.toolController.primaryToolGroup);
      }
      extraPens.push(newPen);
    }
    if (extraPens.length && basePens.length && typeof editor.toolController.insertToolsAfter === 'function') {
      editor.toolController.insertToolsAfter(basePens[basePens.length - 1], extraPens);
    } else {
      extraPens.forEach((p) => editor.toolController.addPrimaryTool?.(p));
    }

    const pens = editor.toolController.getMatchingTools(PenTool);
    const eraser = editor.toolController.getMatchingTools(EraserTool)[0] || null;
    const select = editor.toolController.getMatchingTools(SelectionTool)[0] || null;
    const text = editor.toolController.getMatchingTools(TextTool)[0] || null;
    const panTools = editor.toolController.getMatchingTools(PanZoomTool);
    const primaryPan = panTools.find((t) => editor.toolController.getPrimaryTools().includes(t)) || panTools[1] || null;
    // 禁用 js-draw 内置的键盘旋转/缩放/单键切工具（会与 R 直尺 / I 插空 / L 激光笔 / 1-5 画笔冲突）
    panTools.forEach((t) => {
      if (t !== primaryPan && typeof t.setModeEnabled === 'function' && window.jsdraw.PanZoomMode) {
        t.setModeEnabled(window.jsdraw.PanZoomMode.Keyboard, false);
      }
    });
    if (window.jsdraw.ToolSwitcherShortcut) {
      editor.toolController.getMatchingTools(window.jsdraw.ToolSwitcherShortcut).forEach((t) => {
        if (typeof t.setEnabled === 'function') t.setEnabled(false);
      });
    }

    state.tools = { pens, eraser, select, text, pan: primaryPan };
    for (let i = 0; i < Math.min(state.penConfigs.length, pens.length); i += 1) {
      enhancePenTool(pens[i], i);
      applyPenConfig(i);
    }
    applyEraserConfig();
    applySelectConfig();
    applyTextConfig();

    editor.notifier.on(EditorEventType.ViewportChanged, () => {
      repositionSpatialPins();
      repositionVisualCues();
      if (state.lassoBarVisible) syncLassoMagicBar();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden) {
        showSnapPill(state.lastSnappedEntry);
      }
      if (state.axesPrompt?.visible) {
        positionAxesPrompt();
      }
      if (state.armedShapeMoveEntry || (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden)) {
        ensureLaserLoop();
      }
    });

    editor.notifier.on(EditorEventType.UndoRedoStackUpdated, () => {
      syncUndoRedoButtons();
    });

    editor.notifier.on(EditorEventType.CommandDone, (evt) => {
      syncUndoRedoButtons();
      if (typeof syncQuestionCardReference === 'function') syncQuestionCardReference();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      const nowMs = Date.now();
      state.lastUserActivityAt = nowMs;
      state.unansweredGreetingCount = 0;
      const cmd = evt && evt.command;
      const isErase = Boolean(Erase && cmd instanceof Erase);
      if (!state.suppressStrokeTelemetry) {
        syncStrokeTimeline({ now: nowMs });
        scheduleHistoryFrameCapture({ force: isErase });
        if (state.monitor) {
          if (isErase) {
            state.monitor.recordErase();
          } else {
            const slotHit = detectLatestStrokeAnswerSlot();
            state.monitor.recordStroke(
              nowMs,
              slotHit ? { answerZone: slotHit.zone, answerTarget: slotHit.target } : undefined,
            );
          }
        }
      }
      // Barge-In 打断：仅后台静默自动巡检的慢脑推演期间，学生又连续落了 4 笔以上才静默取消过期巡检；
      // 用户主动提问或点击按钮后即使继续写字也不中途“放鸽子”，且绝不删除已说出的气泡
      if (
        !state.suppressStrokeTelemetry &&
        !isErase &&
        state.companionBusy &&
        state.companionBusyBrain === 'deep' &&
        state.companionBusyIsAuto &&
        state.monitor
      ) {
        const tel = typeof state.monitor.telemetry === 'function'
          ? state.monitor.telemetry(nowMs)
          : state.monitor.getTelemetry?.(nowMs);
        const curStrokes = Number(tel?.stroke_count || 0);
        if (curStrokes - state.deepStartedStrokeCount >= 4) {
          abortPendingDeepThink({ removeStallTip: false });
        }
      }
      updateRhythmUI();
      scheduleAutoSave();
      if (state.activeTool === 'select') setTimeout(() => syncLassoMagicBar(), 30);
    });

    editor.notifier.on(EditorEventType.CommandUndone, () => {
      syncUndoRedoButtons();
      cancelShapeDrag();
      clearArmedShapeMove();
      hideAxesPrompt();
      hideSnapPill();
      if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
      if (typeof syncQuestionCardReference === 'function') syncQuestionCardReference();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      syncStrokeTimeline({ now: Date.now() });
      scheduleHistoryFrameCapture({ force: true });
      if (state.monitor) state.monitor.recordUndo();
      updateRhythmUI();
      scheduleAutoSave();
      if (state.activeTool === 'select') setTimeout(() => syncLassoMagicBar(), 30);
    });

    state.editor = editor;
    selectTool(state.activeTool || 'pen-0');
    applyPalmRejection(state.palmReject);
    attachCoalescedPenPipeline(editor);
    attachWebViewInkBoost(editor);
    syncUndoRedoButtons();
    resizeLaserCanvas();
    return editor;
  }

  function downscaleDataUrl(dataUrl, maxEdge = 720) {
    if (!dataUrl) return Promise.resolve('');
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w = Math.max(1, img.naturalWidth || img.width);
          const h = Math.max(1, img.naturalHeight || img.height);
          const longest = Math.max(w, h);
          const ratio = longest > maxEdge ? maxEdge / longest : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * ratio));
          canvas.height = Math.max(1, Math.round(h * ratio));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/png'));
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function computeTightSnapshotCrop(
    contentRects,
    screenW,
    screenH,
    { pad = 36, minW = 320, minH = 200, maxAreaRatio = 0.78 } = {},
  ) {
    const sw = Math.max(1, Number(screenW) || 1);
    const sh = Math.max(1, Number(screenH) || 1);
    const full = { x: 0, y: 0, w: sw, h: sh, cropped: false };
    if (!Array.isArray(contentRects) || contentRects.length === 0) return full;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = false;
    contentRects.forEach((r) => {
      if (!r) return;
      const rx = Number(r.x);
      const ry = Number(r.y);
      const rw = Number(r.w);
      const rh = Number(r.h);
      if (![rx, ry, rw, rh].every(Number.isFinite) || rw <= 0 || rh <= 0) return;
      const ix1 = Math.max(0, rx);
      const iy1 = Math.max(0, ry);
      const ix2 = Math.min(sw, rx + rw);
      const iy2 = Math.min(sh, ry + rh);
      if (ix2 <= ix1 || iy2 <= iy1) return;
      minX = Math.min(minX, ix1);
      minY = Math.min(minY, iy1);
      maxX = Math.max(maxX, ix2);
      maxY = Math.max(maxY, iy2);
      found = true;
    });
    if (!found) return full;

    let x1 = Math.max(0, minX - pad);
    let y1 = Math.max(0, minY - pad);
    let x2 = Math.min(sw, maxX + pad);
    let y2 = Math.min(sh, maxY + pad);

    const effMinW = Math.min(sw, Math.max(1, minW));
    const effMinH = Math.min(sh, Math.max(1, minH));
    if (x2 - x1 < effMinW) {
      const cx = (x1 + x2) / 2;
      x1 = cx - effMinW / 2;
      x2 = cx + effMinW / 2;
      if (x1 < 0) { x2 = Math.min(sw, x2 - x1); x1 = 0; }
      if (x2 > sw) { x1 = Math.max(0, x1 - (x2 - sw)); x2 = sw; }
    }
    if (y2 - y1 < effMinH) {
      const cy = (y1 + y2) / 2;
      y1 = cy - effMinH / 2;
      y2 = cy + effMinH / 2;
      if (y1 < 0) { y2 = Math.min(sh, y2 - y1); y1 = 0; }
      if (y2 > sh) { y1 = Math.max(0, y1 - (y2 - sh)); y2 = sh; }
    }

    const x = Math.max(0, Math.floor(x1));
    const y = Math.max(0, Math.floor(y1));
    const w = Math.max(1, Math.min(sw - x, Math.ceil(x2) - x));
    const h = Math.max(1, Math.min(sh - y, Math.ceil(y2) - y));
    if ((w * h) >= (sw * sh * maxAreaRatio)) return full;
    return { x, y, w, h, cropped: true };
  }

  function formatQuestionCardLabel({ figureWidth = 0, cardWidth = 0, layoutMode = 'row' } = {}) {
    const fw = Math.max(0, Math.round(Number(figureWidth) || 0));
    const cw = Math.max(0, Math.round(Number(cardWidth) || 0));
    const ly = layoutMode === 'column' ? 'column' : 'row';
    return `${CARD_LABEL_PREFIX}|fw=${fw}|cw=${cw}|ly=${ly}`;
  }

  function parseQuestionCardLabel(rawLabel) {
    const text = String(rawLabel || '').trim();
    if (!text.startsWith(CARD_LABEL_PREFIX)) {
      return { isCard: false, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    }
    const meta = { isCard: true, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    text.split('|').slice(1).forEach((part) => {
      const idx = part.indexOf('=');
      if (idx <= 0) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 'fw') {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) meta.figureWidth = n;
      } else if (k === 'cw') {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) meta.cardWidth = n;
      } else if (k === 'ly' && (v === 'row' || v === 'column')) {
        meta.layoutMode = v;
      }
    });
    return meta;
  }

  function isCanvasImageComponent(el) {
    if (!el) return false;
    const ImageComp = window.jsdraw && window.jsdraw.ImageComponent;
    return Boolean(ImageComp && el instanceof ImageComp);
  }

  function isActualQuestionCardElement(el) {
    if (!el) return false;
    if (state.questionCardElement && el === state.questionCardElement) return true;
    if (!isCanvasImageComponent(el)) return false;
    const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
    if (alt.startsWith(CARD_LABEL_PREFIX)) return true;
    if (alt) return false;
    if (!state.board || !state.board.question) return false;
    const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
    return Boolean(b && b.w >= 260 && b.h >= 60);
  }

  function findLiveQuestionCardElement(elementsOverride = null) {
    const elements = Array.isArray(elementsOverride)
      ? elementsOverride
      : (state.editor && state.editor.image && typeof state.editor.image.getAllElements === 'function'
          ? state.editor.image.getAllElements()
          : []);
    if (!elements.length) return null;
    if (state.questionCardElement && elements.includes(state.questionCardElement)) {
      return state.questionCardElement;
    }
    const tagged = elements.find((el) => {
      if (!isCanvasImageComponent(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      return alt.startsWith(CARD_LABEL_PREFIX);
    });
    if (tagged) {
      state.questionCardElement = tagged;
      return tagged;
    }
    if (!state.board || !state.board.question) return null;
    const legacy = elements.find((el) => {
      if (!isCanvasImageComponent(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      if (alt) return false;
      const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
      return Boolean(b && b.w >= 260 && b.h >= 60);
    }) || null;
    if (legacy) state.questionCardElement = legacy;
    return legacy;
  }

  function isQuestionCardComponent(el) {
    if (!el) return false;
    if (state.questionCardElement && el === state.questionCardElement) return true;
    return isCanvasImageComponent(el);
  }

  function elementToScreenRect(el, vp) {
    if (!el || typeof el.getBBox !== 'function' || !vp || typeof vp.canvasToScreen !== 'function') {
      return null;
    }
    if (!window.jsdraw || !window.jsdraw.Vec2) return null;
    const b = el.getBBox();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w < 0 || b.h < 0) return null;
    const w = Math.max(0.5, b.w);
    const h = Math.max(0.5, b.h);
    const Vec2 = window.jsdraw.Vec2;
    const corners = [
      vp.canvasToScreen(Vec2.of(b.x, b.y)),
      vp.canvasToScreen(Vec2.of(b.x + w, b.y)),
      vp.canvasToScreen(Vec2.of(b.x, b.y + h)),
      vp.canvasToScreen(Vec2.of(b.x + w, b.y + h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (corners.length === 0) return null;
    const minX = Math.min(...corners.map((p) => p.x));
    const minY = Math.min(...corners.map((p) => p.y));
    const maxX = Math.max(...corners.map((p) => p.x));
    const maxY = Math.max(...corners.map((p) => p.y));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY), canvasBBox: b };
  }

  function collectCanvasScreenRects(vp) {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const rects = [];
    state.editor.image.getAllElements().forEach((el) => {
      const r = elementToScreenRect(el, vp);
      if (r && r.canvasBBox && r.canvasBBox.w > 0 && r.canvasBBox.h > 0) {
        rects.push({ x: r.x, y: r.y, w: r.w, h: r.h });
      }
    });
    return rects;
  }

  function collectActiveStrokeElements() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const elements = state.editor.image.getAllElements();
    return elements.filter((el) => el && el !== state.questionCardElement && !isQuestionCardComponent(el));
  }

  function safeElementBBox(el) {
    if (!el || typeof el.getBBox !== 'function') return null;
    const b = el.getBBox();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.w) || !Number.isFinite(b.h)) {
      return null;
    }
    return { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
  }

  function syncStrokeTimeline({ now = Date.now(), isHydrate = false, savedTimeline = null } = {}) {
    const activeEls = collectActiveStrokeElements();
    if (isHydrate) {
      state.strokeMetaMap.clear();
      state.recentEraseTrail = [];
      state.strokeSeq = 0;
      const saved = Array.isArray(savedTimeline) ? savedTimeline : [];
      const usedSaved = new Set();
      let maxSeq = 0;
      activeEls.forEach((el, idx) => {
        const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
        let matched = null;
        if (saved[idx] && !usedSaved.has(idx)) {
          const cand = saved[idx];
          if (Math.hypot((cand.x || 0) - bbox.x, (cand.y || 0) - bbox.y) <= 18) {
            matched = { idx, item: cand };
          }
        }
        if (!matched) {
          let bestDist = 20;
          for (let j = 0; j < saved.length; j += 1) {
            if (usedSaved.has(j)) continue;
            const cand = saved[j];
            if (!cand) continue;
            const d = Math.hypot((cand.x || 0) - bbox.x, (cand.y || 0) - bbox.y);
            if (d < bestDist) {
              bestDist = d;
              matched = { idx: j, item: cand };
            }
          }
        }
        if (matched) {
          usedSaved.add(matched.idx);
          const seq = Math.max(1, Number(matched.item.seq) || (idx + 1));
          const createdAt = Number(matched.item.created_at) || 0;
          maxSeq = Math.max(maxSeq, seq);
          state.strokeMetaMap.set(el, {
            seq,
            createdAt,
            timestampKnown: createdAt > 0,
            bbox,
          });
        } else {
          const seq = maxSeq + 1;
          maxSeq = seq;
          state.strokeMetaMap.set(el, {
            seq,
            createdAt: 0,
            timestampKnown: false,
            bbox,
          });
        }
      });
      state.strokeSeq = maxSeq;
      return;
    }

    const activeSet = new Set(activeEls);
    for (const [el, meta] of Array.from(state.strokeMetaMap.entries())) {
      if (!activeSet.has(el)) {
        if (meta && meta.bbox) {
          const erasedPaths = Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
            ? meta.pathStrings
            : extractElementPathStrings(el);
          state.recentEraseTrail.push({
            at: now,
            x: meta.bbox.x,
            y: meta.bbox.y,
            w: meta.bbox.w,
            h: meta.bbox.h,
            pathStrings: erasedPaths.slice(0, 6),
          });
          if (state.recentEraseTrail.length > 16) {
            state.recentEraseTrail = state.recentEraseTrail.slice(-16);
          }
        }
        state.strokeMetaMap.delete(el);
      }
    }

    const recentKin =
      state.lastStrokeKinematics && now - state.lastStrokeKinematics.endedAt <= 2500
        ? state.lastStrokeKinematics
        : null;
    activeEls.forEach((el) => {
      const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
      const existing = state.strokeMetaMap.get(el);
      if (!existing) {
        state.strokeSeq += 1;
        state.strokeMetaMap.set(el, {
          seq: state.strokeSeq,
          createdAt: now,
          timestampKnown: true,
          bbox,
          pathStrings: extractElementPathStrings(el),
          hesitant: Boolean(recentKin && recentKin.hesitant),
          durationMs: recentKin ? recentKin.durationMs : 0,
        });
      } else {
        existing.bbox = bbox;
        if (!Array.isArray(existing.pathStrings) || existing.pathStrings.length === 0) {
          existing.pathStrings = extractElementPathStrings(el);
        }
      }
    });
  }

  function serializeStrokeTimeline() {
    syncStrokeTimeline({ now: Date.now() });
    const activeEls = collectActiveStrokeElements();
    const out = [];
    activeEls.forEach((el) => {
      const meta = state.strokeMetaMap.get(el);
      const bbox = safeElementBBox(el);
      if (!meta || !bbox) return;
      out.push({
        seq: meta.seq,
        created_at: meta.timestampKnown ? Math.round(meta.createdAt) : 0,
        x: Math.round(bbox.x),
        y: Math.round(bbox.y),
        w: Math.round(bbox.w),
        h: Math.round(bbox.h),
      });
    });
    return out.slice(-150);
  }

  function resolveQuestionCardBox() {
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl) return null;
    const b = safeElementBBox(cardEl);
    return b && b.w > 0 && b.h > 0 ? b : null;
  }

  function computeCanvasSpatiotemporalState(now = Date.now()) {
    syncStrokeTimeline({ now });
    const cardBox = resolveQuestionCardBox();
    const activeEls = collectActiveStrokeElements();
    const records = [];
    activeEls.forEach((el, idx) => {
      const bbox = safeElementBBox(el);
      if (!bbox) return;
      const meta = state.strokeMetaMap.get(el);
      records.push({
        el,
        seq: meta ? meta.seq : (idx + 1),
        createdAt: meta ? meta.createdAt : 0,
        timestampKnown: Boolean(meta && meta.timestampKnown),
        hesitant: Boolean(meta && meta.hesitant),
        x: bbox.x,
        y: bbox.y,
        w: bbox.w,
        h: bbox.h,
      });
    });
    const builder = window.WhiteboardCompanion && window.WhiteboardCompanion.buildStrokeSpatiotemporalGroups;
    if (typeof builder !== 'function') {
      return { groups: [], latestGroup: null, recentErases: [], timelineSummary: '', cardBox };
    }
    const built = builder(records, cardBox, state.questionCardRegions, {
      now,
      recentErases: state.recentEraseTrail,
      maxGroups: 8,
    });
    return { ...built, cardBox };
  }

  function canvasBBoxToScreenRect(bbox, vp) {
    if (!bbox || !vp || typeof vp.canvasToScreen !== 'function' || !window.jsdraw || !window.jsdraw.Vec2) {
      return null;
    }
    const Vec2 = window.jsdraw.Vec2;
    const w = Math.max(1, bbox.w);
    const h = Math.max(1, bbox.h);
    const corners = [
      vp.canvasToScreen(Vec2.of(bbox.x, bbox.y)),
      vp.canvasToScreen(Vec2.of(bbox.x + w, bbox.y)),
      vp.canvasToScreen(Vec2.of(bbox.x, bbox.y + h)),
      vp.canvasToScreen(Vec2.of(bbox.x + w, bbox.y + h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (corners.length === 0) return null;
    const minX = Math.min(...corners.map((p) => p.x));
    const minY = Math.min(...corners.map((p) => p.y));
    const maxX = Math.max(...corners.map((p) => p.x));
    const maxY = Math.max(...corners.map((p) => p.y));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function extractElementPathStrings(el) {
    if (!el || typeof el.getParts !== 'function') return [];
    const out = [];
    try {
      const parts = el.getParts();
      if (!Array.isArray(parts)) return [];
      parts.forEach((part) => {
        const p = part && part.path;
        if (!p) return;
        const d =
          typeof p.toString === 'function'
            ? p.toString()
            : (typeof p.serialize === 'function' ? p.serialize() : '');
        if (d && d.length > 2) out.push(d);
      });
    } catch (_) {
      return [];
    }
    return out;
  }

  function applyWorldToOutputTransform(ctx, outW, outH, crop, vp) {
    if (!ctx || !crop || crop.w <= 0 || crop.h <= 0 || !vp || typeof vp.canvasToScreen !== 'function') {
      return false;
    }
    if (!window.jsdraw || !window.jsdraw.Vec2) return false;
    const Vec2 = window.jsdraw.Vec2;
    const p0 = vp.canvasToScreen(Vec2.of(0, 0));
    const px = vp.canvasToScreen(Vec2.of(1, 0));
    const py = vp.canvasToScreen(Vec2.of(0, 1));
    if (!p0 || !px || !py || ![p0.x, p0.y, px.x, px.y, py.x, py.y].every(Number.isFinite)) {
      return false;
    }
    const sxScale = outW / crop.w;
    const syScale = outH / crop.h;
    ctx.setTransform(
      (px.x - p0.x) * sxScale,
      (px.y - p0.y) * syScale,
      (py.x - p0.x) * sxScale,
      (py.y - p0.y) * syScale,
      (p0.x - crop.x) * sxScale,
      (p0.y - crop.y) * syScale,
    );
    return true;
  }

  function drawFlowArrow(ctx, fromBox, toBox, isLatestHop) {
    const fx = fromBox.x + fromBox.w / 2;
    const fy = fromBox.y + fromBox.h / 2;
    const tx = toBox.x + toBox.w / 2;
    const ty = toBox.y + toBox.h / 2;
    const dx = tx - fx;
    const dy = ty - fy;
    const dist = Math.hypot(dx, dy);
    if (dist < 40) return false;
    const ux = dx / dist;
    const uy = dy / dist;

    // 起点与终点停在各自框边缘之外，绝不穿透框内文字
    const startOff = Math.min(dist * 0.35, Math.hypot((fromBox.w / 2) * ux, (fromBox.h / 2) * uy) + 8);
    const endOff = Math.min(dist * 0.35, Math.hypot((toBox.w / 2) * ux, (toBox.h / 2) * uy) + 10);
    if (startOff + endOff >= dist - 14) return false;

    const sx = fx + ux * startOff;
    const sy = fy + uy * startOff;
    const ex = tx - ux * endOff;
    const ey = ty - uy * endOff;
    const curve = Math.min(28, dist * 0.14);
    const mx = (sx + ex) / 2 - uy * curve;
    const my = (sy + ey) / 2 + ux * curve;

    ctx.save();
    ctx.strokeStyle = isLatestHop ? 'rgba(234, 88, 12, 0.52)' : 'rgba(100, 116, 139, 0.42)';
    ctx.fillStyle = isLatestHop ? 'rgba(234, 88, 12, 0.62)' : 'rgba(100, 116, 139, 0.50)';
    ctx.lineWidth = isLatestHop ? 2 : 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.stroke();

    const angle = Math.atan2(ey - my, ex - mx);
    const headLen = 7;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - headLen * Math.cos(angle - Math.PI / 6), ey - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(ex - headLen * Math.cos(angle + Math.PI / 6), ey - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return true;
  }

  /**
   * 离屏二维时空感官引擎（绝不改动学生真实画布）：
   *   1. 离屏分色通道：印刷题面淡化灰黑 / 较早手写藏青 / 最新手写朱砂橙
   *   2. 犹豫热力光晕：反复擦改或写得犹豫处底衬淡琥珀光晕
   *   3. 幽灵墨迹：刚擦掉的矢量笔迹绘成淡玫瑰红虚线残影 + 已擦时间标
   *   4. 思考轨迹连线：淡虚线弯箭头串联 ① ⇢ ② ⇢ ③ ⇢ ④
   *   5. 时空编号框：外置非遮挡标签清晰区分先后与最新
   */
  function drawPerceptualLayersOnCanvas(
    ctx,
    outW,
    outH,
    crop,
    vp,
    { groups = [], ghostErases = [], colorChannels = true, boxesAndFlow = true } = {},
  ) {
    const flags = {
      hasTemporalOverlay: false,
      hasColorChannels: false,
      hasGhostInk: false,
      hasFlowArrows: false,
      hasHesitationHalo: false,
      hasCoordRuler: false,
      adaptiveDenseMode: false,
    };
    if (!ctx || !crop || crop.w <= 0 || crop.h <= 0 || !vp) return flags;

    const list = Array.isArray(groups) ? groups : [];
    const ghosts = Array.isArray(ghostErases) ? ghostErases : [];
    const densityPlan =
      typeof window.WhiteboardCompanion?.planPerceptualOverlayDensity === 'function'
        ? window.WhiteboardCompanion.planPerceptualOverlayDensity(list)
        : {
            denseMode: list.length >= 5,
            flowStartIndex: list.length >= 5 ? Math.max(0, list.length - 3) : 0,
            items: list.map((g, idx) => ({
              index: idx,
              isLatest: Boolean(g && g.is_latest),
              isRecentFocus: list.length < 5 || idx >= Math.max(0, list.length - 3),
              showBox: list.length < 5 || idx >= Math.max(0, list.length - 3),
              compactBadge: list.length >= 5 && idx < Math.max(0, list.length - 3),
              inkColor: g && g.is_latest ? '#ea580c' : '#1d4ed8',
              badgeText: String(g?.badge_text || g?.marker || ''),
            })),
          };
    flags.adaptiveDenseMode = Boolean(densityPlan.denseMode);

    // 预投影各组在输出画布中的像素矩形
    const projectedGroups = list
      .map((g, idx) => {
        const sr = canvasBBoxToScreenRect(g.bbox, vp);
        if (!sr) return null;
        const ox = ((sr.x - crop.x) / crop.w) * outW;
        const oy = ((sr.y - crop.y) / crop.h) * outH;
        const ow = (sr.w / crop.w) * outW;
        const oh = (sr.h / crop.h) * outH;
        if (ox + ow < 0 || oy + oh < 0 || ox > outW || oy > outH) return null;
        const pad = g.is_latest ? 7 : 5;
        const fx = Math.max(2, Math.floor(ox - pad));
        const fy = Math.max(2, Math.floor(oy - pad));
        const fx2 = Math.min(outW - 2, Math.ceil(ox + ow + pad));
        const fy2 = Math.min(outH - 2, Math.ceil(oy + oh + pad));
        const planItem = densityPlan.items[idx] || {
          showBox: true,
          compactBadge: false,
          inkColor: g.is_latest ? '#ea580c' : '#1d4ed8',
          badgeText: String(g.badge_text || g.marker || ''),
        };
        return { g, idx, planItem, box: { x: fx, y: fy, w: Math.max(8, fx2 - fx), h: Math.max(8, fy2 - fy) } };
      })
      .filter(Boolean);

    // 1. 离屏分色通道 + 犹豫热力底衬 + 幽灵墨迹（矢量级精确渲染）
    const canPath2D = typeof Path2D === 'function';
    if (canPath2D && (colorChannels || ghosts.length > 0)) {
      const coloredBatches = [];
      if (colorChannels) {
        list.forEach((g, idx) => {
          const elsInGroup = Array.isArray(g.elements) ? g.elements : [];
          const paths = [];
          elsInGroup.forEach((el) => {
            const meta = state.strokeMetaMap.get(el);
            const pList =
              meta && Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
                ? meta.pathStrings
                : extractElementPathStrings(el);
            if (pList.length > 0) paths.push(...pList);
          });
          if (paths.length > 0) {
            const planItem = densityPlan.items[idx];
            coloredBatches.push({
              isLatest: Boolean(g.is_latest),
              inkColor: planItem?.inkColor || (g.is_latest ? '#ea580c' : '#1d4ed8'),
              paths,
            });
          }
        });
      }

      if (coloredBatches.length > 0) {
        // 柔和降淡印刷题面对比度，让彩色手写笔迹瞬间与印刷横线/符号/原图剥离
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(0, 0, outW, outH);
        ctx.restore();
      }

      // 1b. 犹豫/反复涂改热力光晕（画在笔迹底层，零遮挡）
      if (boxesAndFlow) {
        projectedGroups.forEach(({ g, box }) => {
          if (!g.hesitant) return;
          ctx.save();
          ctx.fillStyle = 'rgba(251, 191, 36, 0.16)';
          drawRoundedRectPath(ctx, Math.max(0, box.x - 4), Math.max(0, box.y - 4), box.w + 8, box.h + 8, 10);
          ctx.fill();
          ctx.restore();
          flags.hasHesitationHalo = true;
        });
      }

      // 1c. 幽灵墨迹（最近刚擦掉的矢量笔迹，淡玫瑰红残影）
      if (boxesAndFlow && ghosts.length > 0) {
        ctx.save();
        if (applyWorldToOutputTransform(ctx, outW, outH, crop, vp)) {
          ghosts.forEach((gh) => {
            const pList = Array.isArray(gh.pathStrings) ? gh.pathStrings : [];
            pList.forEach((d) => {
              try {
                const p2d = new Path2D(d);
                ctx.fillStyle = 'rgba(225, 29, 72, 0.24)';
                ctx.fill(p2d);
                ctx.strokeStyle = 'rgba(225, 29, 72, 0.44)';
                ctx.lineWidth = 0.8;
                ctx.setLineDash([4, 3]);
                ctx.stroke(p2d);
                flags.hasGhostInk = true;
              } catch (_) {}
            });
          });
        }
        ctx.restore();
      }

      // 1d. 重绘分色手写笔迹：较早藏青(密草稿时更柔和浅蓝) / 最新朱砂橙 #ea580c
      if (coloredBatches.length > 0) {
        ctx.save();
        if (applyWorldToOutputTransform(ctx, outW, outH, crop, vp)) {
          coloredBatches.forEach((batch) => {
            const inkColor = batch.inkColor || (batch.isLatest ? '#ea580c' : '#1d4ed8');
            ctx.fillStyle = inkColor;
            ctx.strokeStyle = inkColor;
            ctx.lineWidth = batch.isLatest ? 0.65 : 0.45;
            batch.paths.forEach((d) => {
              try {
                const p2d = new Path2D(d);
                ctx.fill(p2d);
                ctx.stroke(p2d);
                flags.hasColorChannels = true;
              } catch (_) {}
            });
          });
        }
        ctx.restore();
      }
    }

    if (!boxesAndFlow) return flags;

    // 1e. 内边缘极淡 0~1000 归一化刻度尺（不增加画幅偏移，零坐标畸变校准视觉模型定位）
    if (outW >= 320 && outH >= 180) {
      ctx.save();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
      ctx.fillStyle = 'rgba(71, 85, 105, 0.48)';
      ctx.font = '600 9px "Consolas", "Segoe UI", monospace';
      ctx.lineWidth = 1;
      [200, 400, 600, 800].forEach((tick) => {
        const tx = Math.round((tick / 1000) * outW);
        ctx.beginPath();
        ctx.moveTo(tx + 0.5, 0);
        ctx.lineTo(tx + 0.5, 5);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(tick), tx, 5);

        const ty = Math.round((tick / 1000) * outH);
        ctx.beginPath();
        ctx.moveTo(0, ty + 0.5);
        ctx.lineTo(5, ty + 0.5);
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(tick), 6, ty);
      });
      ctx.restore();
      flags.hasCoordRuler = true;
    }

    // 2. 思考轨迹弯箭头 ① ⇢ ② ⇢ ③ ⇢ ④（密草稿时仅连结最近关键步，保持高信噪比）
    const arrowStart = Math.max(0, Number(densityPlan.flowStartIndex || 0));
    for (let i = 0; i < projectedGroups.length - 1; i += 1) {
      if (projectedGroups[i].idx < arrowStart) continue;
      const drawn = drawFlowArrow(
        ctx,
        projectedGroups[i].box,
        projectedGroups[i + 1].box,
        i === projectedGroups.length - 2,
      );
      if (drawn) flags.hasFlowArrows = true;
    }

    const fontSize = Math.max(11, Math.min(14, Math.round(outW / 80)));
    const pillH = fontSize + 8;
    const placedBadges = [];
    const placeBadge = (fx, fy, fw, fh, label, bgColor) => {
      ctx.save();
      ctx.setLineDash([]);
      ctx.font = `700 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      const textW = Math.ceil(ctx.measureText(label).width);
      const pw = Math.min(outW - 4, textW + 12);
      let px = Math.max(2, Math.min(outW - pw - 2, fx));
      let py = fy - pillH - 3;
      if (py < 2) py = fy + fh + 3;
      if (py + pillH > outH - 2) py = Math.max(2, Math.min(outH - pillH - 2, fy + 2));

      const collides = (x, y) =>
        placedBadges.some((b) => !(x + pw + 2 < b.x || x > b.x + b.w + 2 || y + pillH + 2 < b.y || y > b.y + b.h + 2));
      for (let attempt = 0; attempt < 4 && collides(px, py); attempt += 1) {
        if (px + pw + 6 < outW - pw) px += pw + 4;
        else py = Math.min(outH - pillH - 2, py + pillH + 3);
      }
      placedBadges.push({ x: px, y: py, w: pw, h: pillH });

      ctx.fillStyle = bgColor;
      drawRoundedRectPath(ctx, px, py, pw, pillH, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + 6, py + pillH / 2 + 0.5);
      ctx.restore();
    };

    // 3. 幽灵墨迹外置轻标（已擦·XX秒前）
    if (flags.hasGhostInk) {
      ghosts.forEach((gh) => {
        if (!gh.bbox || !Array.isArray(gh.pathStrings) || gh.pathStrings.length === 0) return;
        const sr = canvasBBoxToScreenRect(gh.bbox, vp);
        if (!sr) return;
        const ox = ((sr.x - crop.x) / crop.w) * outW;
        const oy = ((sr.y - crop.y) / crop.h) * outH;
        const ow = (sr.w / crop.w) * outW;
        const oh = (sr.h / crop.h) * outH;
        if (ox + ow < 0 || oy + oh < 0 || ox > outW || oy > outH) return;
        const label = `已擦·${gh.time_label || '刚刚'}`;
        placeBadge(Math.max(2, ox), Math.max(2, oy), Math.max(12, ow), Math.max(12, oh), label, 'rgba(190, 18, 60, 0.72)');
      });
    }

    // 4. 时空虚线框与编号时间胶囊（自适应信噪比：密草稿旧簇省去虚线框，仅留轻量数字徽标）
    projectedGroups.forEach(({ g, planItem, box }) => {
      if (planItem.showBox) {
        ctx.save();
        ctx.strokeStyle = g.is_latest ? 'rgba(234, 88, 12, 0.92)' : 'rgba(29, 78, 216, 0.45)';
        ctx.lineWidth = g.is_latest ? 2.4 : 1.4;
        ctx.setLineDash(g.is_latest ? [8, 4] : [5, 4]);
        drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, 6);
        ctx.stroke();
        ctx.restore();
      }

      const label = String(planItem.badgeText || g.badge_text || g.marker || '');
      const bg = g.is_latest
        ? 'rgba(234, 88, 12, 0.92)'
        : (planItem.compactBadge ? 'rgba(71, 85, 105, 0.62)' : 'rgba(30, 64, 175, 0.78)');
      placeBadge(box.x, box.y, box.w, box.h, label, bg);
      flags.hasTemporalOverlay = true;
    });

    return flags;
  }

  /**
   * 去底纯墨双拼特写：当最新落笔直接压在印刷题干/下划线/选项上时，
   * 上格保留淡灰底图语境，下格纯白底只渲染该组手写矢量路径，彻底剥离下划线与印刷干扰。
   */
  function renderDeUnderlinedCloseup(canvases, screenW, screenH, crop, latestGroup, vp) {
    if (!latestGroup || !vp || typeof Path2D !== 'function') return null;
    const elsInGroup = Array.isArray(latestGroup.elements) ? latestGroup.elements : [];
    const paths = [];
    elsInGroup.forEach((el) => {
      const meta = state.strokeMetaMap.get(el);
      const pList =
        meta && Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
          ? meta.pathStrings
          : extractElementPathStrings(el);
      if (pList.length > 0) paths.push(...pList);
    });
    if (paths.length === 0) return null;

    const dprHints = canvases.map((c) => c.width / screenW).filter((r) => Number.isFinite(r) && r > 0);
    const backingDpr = dprHints.length > 0 ? Math.max(1, ...dprHints) : 1;
    const desiredScale = Math.max(2, Math.min(2.5, backingDpr));
    const maxPanelW = 900;
    const maxPanelH = 420;
    const scale = Math.min(desiredScale, maxPanelW / Math.max(1, crop.w), maxPanelH / Math.max(1, crop.h));
    const panelW = Math.max(160, Math.round(crop.w * scale));
    const panelH = Math.max(88, Math.round(crop.h * scale));
    const headH = 22;
    const gap = 6;
    const totalW = panelW + 8;
    const totalH = (headH + panelH) * 2 + gap + 8;

    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, totalW, totalH);

    const drawHeader = (y, text, bg) => {
      ctx.fillStyle = bg;
      drawRoundedRectPath(ctx, 4, y, panelW, headH, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 11px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 12, y + headH / 2 + 0.5);
    };

    // 上格：带原题位置语境（保留真实笔色，无伪着色覆盖）
    const topHeadY = 4;
    const topBodyY = topHeadY + headH;
    drawHeader(topHeadY, '① [后台辅助·学生不可见] 原题位置语境', '#475569');
    ctx.save();
    ctx.translate(4, topBodyY);
    ctx.beginPath();
    ctx.rect(0, 0, panelW, panelH);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, panelW, panelH);
    const rx = crop.x / screenW;
    const ry = crop.y / screenH;
    const rw = crop.w / screenW;
    const rh = crop.h / screenH;
    canvases.forEach((c) => {
      if (c.width > 0 && c.height > 0) {
        ctx.drawImage(
          c,
          rx * c.width,
          ry * c.height,
          Math.max(1, rw * c.width),
          Math.max(1, rh * c.height),
          0,
          0,
          panelW,
          panelH,
        );
      }
    });
    ctx.restore();

    // 下格：纯白底去印刷字纯手写（彻底剥离横线/选项文字/题干符号干扰，中性深墨色）
    const botHeadY = topBodyY + panelH + gap;
    const botBodyY = botHeadY + headH;
    drawHeader(botHeadY, '② [后台辅助·学生不可见] 去底纯手写（已剥离印刷横线与底图）', '#334155');
    ctx.save();
    ctx.translate(4, botBodyY);
    ctx.beginPath();
    ctx.rect(0, 0, panelW, panelH);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, panelW, panelH);
    if (applyWorldToOutputTransform(ctx, panelW, panelH, crop, vp)) {
      ctx.fillStyle = '#111827';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 0.85;
      paths.forEach((d) => {
        try {
          const p2d = new Path2D(d);
          ctx.fill(p2d);
          ctx.stroke(p2d);
        } catch (_) {}
      });
    }
    ctx.restore();

    return out.toDataURL('image/png');
  }

  function buildSemanticAnchorMap(groups) {
    const anchorMap = {
      clusters: (Array.isArray(groups) ? groups : []).map((g) => ({
        index: g.index,
        marker: g.marker,
        bbox: g.bbox,
      })),
      options: {},
      stem: null,
      figures: [],
    };
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return anchorMap;
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    if (!cardBox || !Number.isFinite(cardBox.x) || cardBox.w <= 0 || cardBox.h <= 0) {
      return anchorMap;
    }
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    regions.forEach((r) => {
      if (!r) return;
      const box = {
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(4, r.rw * cardBox.w),
        h: Math.max(4, r.rh * cardBox.h),
      };
      if (r.kind === 'stem') {
        anchorMap.stem = box;
      } else if (r.kind === 'option' && r.key) {
        anchorMap.options[String(r.key).toUpperCase()] = box;
      } else if (r.kind === 'figure') {
        anchorMap.figures.push(box);
      }
    });
    return anchorMap;
  }

  function renderCanvasesCrop(
    canvases,
    screenW,
    screenH,
    crop,
    {
      maxEdge = 1280,
      minZoomScale = 1,
      overlayGroups = null,
      ghostErases = null,
      colorChannels = false,
      boxesAndFlow = false,
      vp = null,
    } = {},
  ) {
    const dprHints = canvases.map((c) => c.width / screenW).filter((r) => Number.isFinite(r) && r > 0);
    const backingDpr = dprHints.length > 0 ? Math.max(1, ...dprHints) : 1;
    const desiredScale = crop.cropped ? Math.max(minZoomScale, Math.min(2, backingDpr)) : 1;
    const scale = Math.min(desiredScale, maxEdge / Math.max(1, Math.max(crop.w, crop.h)));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(crop.w * scale));
    out.height = Math.max(1, Math.round(crop.h * scale));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    const rx = crop.x / screenW;
    const ry = crop.y / screenH;
    const rw = crop.w / screenW;
    const rh = crop.h / screenH;
    canvases.forEach((c) => {
      if (c.width > 0 && c.height > 0) {
        ctx.drawImage(
          c,
          rx * c.width,
          ry * c.height,
          Math.max(1, rw * c.width),
          Math.max(1, rh * c.height),
          0,
          0,
          out.width,
          out.height,
        );
      }
    });
    let perceptualFlags = {
      hasTemporalOverlay: false,
      hasColorChannels: false,
      hasGhostInk: false,
      hasFlowArrows: false,
      hasHesitationHalo: false,
      hasCoordRuler: false,
      adaptiveDenseMode: false,
    };
    if (vp && (colorChannels || boxesAndFlow)) {
      perceptualFlags = drawPerceptualLayersOnCanvas(ctx, out.width, out.height, crop, vp, {
        groups: overlayGroups || [],
        ghostErases: ghostErases || [],
        colorChannels,
        boxesAndFlow,
      });
    }
    return { dataUrl: out.toDataURL('image/png'), ...perceptualFlags };
  }

  function scheduleHistoryFrameCapture({ force = false } = {}) {
    clearTimeout(state.historyFrameTimer);
    state.historyFrameTimer = setTimeout(() => {
      state.historyFrameTimer = null;
      captureHistoryFrameNow({ force });
    }, force ? 450 : 1600);
  }

  function captureHistoryFrameNow({ force = false } = {}) {
    if (!state.editor || !els.canvasHost) return;
    const activeEls = collectActiveStrokeElements();
    if (activeEls.length === 0) return;
    const now = Date.now();
    const last = state.canvasHistoryFrames[state.canvasHistoryFrames.length - 1];
    if (!force && last && now - last.at < 18_000 && Math.abs(activeEls.length - last.strokeCount) < 3) {
      return;
    }
    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length === 0) return;
    try {
      const vp = state.editor.viewport;
      const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
      const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
      const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
      const crop = computeTightSnapshotCrop(collectCanvasScreenRects(vp), screenW, screenH);
      const frame = renderCanvasesCrop(canvases, screenW, screenH, crop, { maxEdge: 440, minZoomScale: 1 });
      if (!frame.dataUrl) return;
      state.canvasHistoryFrames.push({ at: now, strokeCount: activeEls.length, dataUrl: frame.dataUrl });
      if (state.canvasHistoryFrames.length > 10) {
        state.canvasHistoryFrames = state.canvasHistoryFrames.slice(-10);
      }
    } catch (_) {
      /* ignore background thumbnail failure */
    }
  }

  function loadImageForCanvas(dataUrl) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  /**
   * 三格漫画式时间折叠：将关键历史帧 [较早 | 刚才 | 此刻] 拼成单张横幅给慢脑，
   * 仅占 1 张图成本，却能完整呈现做题思路的演变和涂改历程。
   */
  async function buildTemporalFilmstripDataUrl(currentCleanDataUrl, now = Date.now()) {
    const frames = state.canvasHistoryFrames;
    if (!currentCleanDataUrl || frames.length < 2) return '';
    const oldest = frames[0];
    if (!oldest || now - oldest.at < 18_000) return '';
    const midCandidate = frames.length >= 3 ? frames[Math.floor(frames.length / 2)] : frames[frames.length - 1];
    const fmtAge = window.WhiteboardCompanion?.formatRelativeAge || ((s) => `${s}秒前`);
    const panels = [
      { label: `① 较早 · ${fmtAge(Math.round((now - oldest.at) / 1000))}`, url: oldest.dataUrl },
      { label: `② 刚才 · ${fmtAge(Math.round((now - midCandidate.at) / 1000))}`, url: midCandidate.dataUrl },
      { label: '③ 此刻最新', url: currentCleanDataUrl },
    ];
    const imgs = await Promise.all(panels.map((p) => loadImageForCanvas(p.url)));
    if (imgs.some((im) => !im)) return '';

    const panelW = 400;
    const panelH = 260;
    const headH = 26;
    const gap = 8;
    const totalW = panelW * 3 + gap * 4;
    const totalH = headH + panelH + gap * 2;
    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, totalW, totalH);

    panels.forEach((panel, idx) => {
      const im = imgs[idx];
      const px = gap + idx * (panelW + gap);
      const py = gap;
      ctx.fillStyle = idx === 2 ? '#ea580c' : '#475569';
      drawRoundedRectPath(ctx, px, py, panelW, headH, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 12px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(panel.label, px + 10, py + headH / 2 + 0.5);

      const boxY = py + headH + 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px, boxY, panelW, panelH);
      const iw = Math.max(1, im.naturalWidth || im.width);
      const ih = Math.max(1, im.naturalHeight || im.height);
      const scale = Math.min(panelW / iw, panelH / ih);
      const dw = Math.round(iw * scale);
      const dh = Math.round(ih * scale);
      ctx.drawImage(im, px + Math.round((panelW - dw) / 2), boxY + Math.round((panelH - dh) / 2), dw, dh);
      ctx.strokeStyle = idx === 2 ? '#fb923c' : '#cbd5e1';
      ctx.lineWidth = idx === 2 ? 2 : 1;
      ctx.strokeRect(px + 0.5, boxY + 0.5, panelW - 1, panelH - 1);
    });
    return out.toDataURL('image/png');
  }

  const strokeDiffIds = new WeakMap();
  let nextStrokeDiffId = 1;

  function getStrokeDiffId(el) {
    if (!el || (typeof el !== 'object' && typeof el !== 'function')) return '';
    let id = strokeDiffIds.get(el);
    if (!id) {
      id = `s-${nextStrokeDiffId}`;
      nextStrokeDiffId += 1;
      strokeDiffIds.set(el, id);
    }
    return id;
  }

  function detectOffscreenElements(elementBoxes, viewportBounds, margin = 12) {
    const out = { above: 0, below: 0, left: 0, right: 0, total: 0 };
    if (!Array.isArray(elementBoxes) || elementBoxes.length === 0) return out;
    const vx = Number(viewportBounds?.x) || 0;
    const vy = Number(viewportBounds?.y) || 0;
    const vw = Math.max(1, Number(viewportBounds?.w) || 0);
    const vh = Math.max(1, Number(viewportBounds?.h) || 0);
    const m = Math.max(0, Number(margin) || 0);
    const vRight = vx + vw;
    const vBottom = vy + vh;
    elementBoxes.forEach((b) => {
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const bw = Math.max(0, Number(b.w) || 0);
      const bh = Math.max(0, Number(b.h) || 0);
      const isLeft = b.x + bw < vx - m;
      const isRight = b.x > vRight + m;
      const isAbove = b.y + bh < vy - m;
      const isBelow = b.y > vBottom + m;
      if (isLeft) out.left += 1;
      if (isRight) out.right += 1;
      if (isAbove) out.above += 1;
      if (isBelow) out.below += 1;
      if (isLeft || isRight || isAbove || isBelow) out.total += 1;
    });
    return out;
  }

  function computeCanvasSpatialDiff(prevEntries, currEntries, { recentErases = 0, recentUndos = 0 } = {}) {
    const currList = Array.isArray(currEntries) ? currEntries : [];
    const eraseBurst = (Number(recentErases) || 0) + (Number(recentUndos) || 0) >= 3;
    const collectZones = (list) => {
      const seen = new Set();
      const zones = [];
      list.forEach((item) => {
        const z = String(item?.zone || '').trim();
        if (z && !seen.has(z)) {
          seen.add(z);
          if (zones.length < 6) zones.push(z);
        }
      });
      return zones;
    };

    if (!Array.isArray(prevEntries)) {
      const addedZones = collectZones(currList);
      const addedCount = currList.length;
      let summary = '';
      if (addedCount > 0) {
        summary = `首次查看当前画布，共有 ${addedCount} 笔`;
        if (addedZones.length > 0) summary += `（分布在 ${addedZones.slice(0, 3).join('、')}）`;
      }
      return {
        has_changes: addedCount > 0 || eraseBurst,
        added_count: addedCount,
        removed_count: 0,
        added_zones: addedZones,
        removed_zones: [],
        summary,
        recent_erase_burst: eraseBurst,
      };
    }

    const prevMap = new Map();
    prevEntries.forEach((item) => {
      if (item && item.id) prevMap.set(item.id, item);
    });
    const currMap = new Map();
    currList.forEach((item) => {
      if (item && item.id) currMap.set(item.id, item);
    });

    const added = currList.filter((item) => item && item.id && !prevMap.has(item.id));
    const removed = prevEntries.filter((item) => item && item.id && !currMap.has(item.id));
    const addedZones = collectZones(added);
    const removedZones = collectZones(removed);
    const recentEraseBurst = eraseBurst || removed.length >= 3;
    const hasChanges = added.length > 0 || removed.length > 0 || recentEraseBurst;

    const parts = [];
    if (added.length > 0) {
      parts.push(`新增 ${added.length} 笔${addedZones.length > 0 ? `（落在 ${addedZones.slice(0, 3).join('、')}）` : ''}`);
    }
    if (removed.length > 0) {
      parts.push(`擦除/改写 ${removed.length} 笔${removedZones.length > 0 ? `（原在 ${removedZones.slice(0, 3).join('、')}）` : ''}`);
    } else if (recentEraseBurst) {
      parts.push('近期有连续擦改动作');
    }

    return {
      has_changes: hasChanges,
      added_count: added.length,
      removed_count: removed.length,
      added_zones: addedZones,
      removed_zones: removedZones,
      summary: parts.join('；').slice(0, 200),
      recent_erase_burst: recentEraseBurst,
    };
  }

  function shouldScheduleEntryGreeting({
    boardId = '',
    hasTips = false,
    hasUserMessages = false,
    strokeCount = 0,
    lastGreetingAt = 0,
    lastUserActivityAt = 0,
    unansweredCount = 0,
    nowMs = Date.now(),
    persona = 'lively',
    apiReady = true,
    panelOpen = true,
    alreadyGreetedBoard = false,
  } = {}) {
    if (!boardId || !apiReady || !panelOpen) return { allow: false, reason: 'unavailable' };
    if (String(persona || 'lively') === 'minimal') return { allow: false, reason: 'minimal_persona' };
    if (alreadyGreetedBoard || hasTips || hasUserMessages) return { allow: false, reason: 'already_present' };
    if (Number(unansweredCount || 0) >= 2) return { allow: false, reason: 'unanswered_backoff' };
    const lastGreet = Number(lastGreetingAt || 0);
    const now = Number(nowMs || 0);
    if (lastGreet > 0 && now >= lastGreet) {
      const cooldownMs = Number(strokeCount || 0) > 0 ? 60_000 : 180_000;
      const elapsed = now - lastGreet;
      const hadUserReplyAfterGreet = Number(lastUserActivityAt || 0) > lastGreet && Number(unansweredCount || 0) === 0;
      if (!hadUserReplyAfterGreet && elapsed < cooldownMs) {
        return { allow: false, reason: 'cooldown' };
      }
      if (hadUserReplyAfterGreet && elapsed < 45_000) {
        return { allow: false, reason: 'cooldown' };
      }
    }
    return { allow: true, reason: 'ok' };
  }

  function expandSameLineFocusElements(baseElements, allStrokeElements) {
    const base = Array.isArray(baseElements) ? baseElements.filter(Boolean) : [];
    const pool = Array.isArray(allStrokeElements) ? allStrokeElements.filter(Boolean) : [];
    if (base.length === 0 || pool.length <= base.length) return base;
    const getBox = (el) => {
      if (!el || typeof el.getBBox !== 'function') return null;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w < 0 || b.h < 0) return null;
      return b;
    };
    let minY = Infinity;
    let maxY = -Infinity;
    base.forEach((el) => {
      const b = getBox(el);
      if (!b) return;
      minY = Math.min(minY, b.y);
      maxY = Math.max(maxY, b.y + Math.max(1, b.h));
    });
    if (!Number.isFinite(minY)) return base;
    const bandH = Math.max(28, maxY - minY);
    const padY = Math.max(24, bandH * 0.65);
    const chosen = new Set(base);
    pool.forEach((el) => {
      if (chosen.has(el)) return;
      const b = getBox(el);
      if (!b) return;
      const cy = b.y + b.h / 2;
      if (cy >= minY - padY && cy <= maxY + padY) {
        chosen.add(el);
      }
    });
    return [...chosen];
  }

  async function captureViewportSnapshotForCompanion({ interactive = false, fullBoard = false, spatiotemporal = null } = {}) {
    if (!state.editor) {
      return {
        dataUrl: '',
        recentCloseupDataUrl: '',
        diagnosticOverlayDataUrl: '',
        hasTemporalOverlay: false,
        capturedStrokeElements: [],
        newStrokeElements: [],
        viewport: null,
        screenW: 0,
        screenH: 0,
        crop: null,
        capturedFullBoard: false,
        canvasBounds: null,
      };
    }
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
    const clonedVp = vp && typeof vp.getTemporaryClone === 'function' ? vp.getTemporaryClone() : null;
    const useVp = clonedVp || vp;

    const screenRects = collectCanvasScreenRects(useVp);
    const offscreenInfo = detectOffscreenElements(screenRects, { x: 0, y: 0, w: screenW, h: screenH });
    const crop = computeTightSnapshotCrop(screenRects, screenW, screenH);
    const fullCrop = { x: 0, y: 0, w: screenW, h: screenH, cropped: false };

    const stState = spatiotemporal || computeCanvasSpatiotemporalState(Date.now());
    const groups = Array.isArray(stState.groups) ? stState.groups : [];
    const latestGroup = stState.latestGroup || null;

    const capturedStrokeElements = collectActiveStrokeElements();
    const newStrokeElements = capturedStrokeElements.filter((el) => !state.seenStrokeElements.has(el));
    // 特写焦点优先瞄准「时间上最新的一批笔迹」(latestGroup)，即使自动巡检刚刚看过、用户随即追问依然精准聚焦
    let focusCandidates = [];
    if (latestGroup && Array.isArray(latestGroup.elements) && latestGroup.elements.length > 0) {
      focusCandidates = latestGroup.elements;
    } else if (newStrokeElements.length > 0) {
      focusCandidates = newStrokeElements;
    } else if (interactive) {
      focusCandidates = state.lastBatchStrokeElements.filter((el) => capturedStrokeElements.includes(el));
    }

    const anchorMap = buildSemanticAnchorMap(groups);
    if (
      fullBoard &&
      offscreenInfo.total > 0 &&
      state.editor.image &&
      typeof state.editor.image.getAllElements === 'function' &&
      typeof state.editor.image.setExportRectDirectly === 'function' &&
      typeof state.editor.image.getImportExportRect === 'function' &&
      window.jsdraw &&
      window.jsdraw.Rect2
    ) {
      const worldBoxes = state.editor.image
        .getAllElements()
        .map((el) => (el && typeof el.getBBox === 'function' ? el.getBBox() : null))
        .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0);
      if (worldBoxes.length > 0) {
        const pad = 28;
        const minX = Math.min(...worldBoxes.map((b) => b.x)) - pad;
        const minY = Math.min(...worldBoxes.map((b) => b.y)) - pad;
        const maxX = Math.max(...worldBoxes.map((b) => b.x + Math.max(1, b.w))) + pad;
        const maxY = Math.max(...worldBoxes.map((b) => b.y + Math.max(1, b.h))) + pad;
        const width = Math.max(200, maxX - minX);
        const height = Math.max(160, maxY - minY);
        const prevRect = state.editor.image.getImportExportRect();
        let fullDataUrl = '';
        try {
          state.editor.image.setExportRectDirectly(new window.jsdraw.Rect2(minX, minY, width, height));
          const rawFull = await exportCompositedPngDataUrl();
          fullDataUrl = rawFull ? await downscaleDataUrl(rawFull, 1440) : '';
        } catch (_) {
          fullDataUrl = '';
        } finally {
          if (prevRect) {
            try {
              state.editor.image.setExportRectDirectly(prevRect);
            } catch (_) {
              /* ignore restore failure */
            }
          }
        }
        if (fullDataUrl) {
          return {
            dataUrl: fullDataUrl,
            recentCloseupDataUrl: '',
            diagnosticOverlayDataUrl: '',
            hasTemporalOverlay: false,
            perceptualLayers: {
              clean_main_canvas: true,
              diagnostic_overlay: false,
              figure_anchors: anchorMap.figures.length > 0,
            },
            capturedStrokeElements,
            newStrokeElements,
            viewport: clonedVp,
            screenW,
            screenH,
            crop: fullCrop,
            capturedFullBoard: true,
            canvasBounds: { minX, minY, width, height },
            anchorMap,
          };
        }
      }
    }

    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length > 0) {
      try {
        const ghostErases = Array.isArray(stState.ghostErases) ? stState.ghostErases : [];
        // 图 1：学生真实原画布（100% 保留真实笔色与完整式子，零伪色覆盖、零框线遮挡）
        const renderedMain = renderCanvasesCrop(canvases, screenW, screenH, crop, {
          maxEdge: 1280,
          minZoomScale: 1.5,
          colorChannels: false,
          boxesAndFlow: false,
        });
        const cleanMainForFilmstrip =
          state.canvasHistoryFrames.length >= 2
            ? renderCanvasesCrop(canvases, screenW, screenH, crop, { maxEdge: 440, minZoomScale: 1 }).dataUrl
            : '';
        let recentCloseupDataUrl = '';
        let diagnosticOverlayDataUrl = '';
        let hasInkOnlyCloseup = false;
        let diagFlags = {
          hasTemporalOverlay: false,
          hasColorChannels: false,
          hasGhostInk: false,
          hasFlowArrows: false,
          hasHesitationHalo: false,
          hasCoordRuler: false,
          adaptiveDenseMode: false,
        };
        const overlapsCard = Boolean(
          latestGroup &&
          (
            latestGroup.location === 'on_stem' ||
            String(latestGroup.location || '').startsWith('on_option') ||
            String(latestGroup.location || '').startsWith('on_blank')
          ),
        );
        // 图 2A：最新落笔压在印刷题卡/横线/选项上时，发送包含同一行完整语境的去底双拼图（剥离印刷干扰）
        if (overlapsCard && focusCandidates.length > 0) {
          const lineFocusEls = expandSameLineFocusElements(focusCandidates, capturedStrokeElements);
          const allFocusRects = lineFocusEls
            .map((el) => elementToScreenRect(el, useVp))
            .filter(Boolean);
          const meaningfulFocusRects = allFocusRects.filter(
            (r) => r.canvasBBox && Math.max(r.canvasBBox.w, r.canvasBBox.h) >= 4,
          );
          const targetRects = meaningfulFocusRects.length > 0 ? meaningfulFocusRects : allFocusRects;
          if (targetRects.length > 0) {
            const closeupCrop = computeTightSnapshotCrop(
              targetRects.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h })),
              screenW,
              screenH,
              { pad: 52, minW: 260, minH: 140, maxAreaRatio: 0.78 },
            );
            const lineGroup = latestGroup ? { ...latestGroup, elements: lineFocusEls } : { elements: lineFocusEls };
            const dualInkUrl = renderDeUnderlinedCloseup(canvases, screenW, screenH, closeupCrop, lineGroup, useVp);
            if (dualInkUrl) {
              recentCloseupDataUrl = dualInkUrl;
              hasInkOnlyCloseup = true;
            }
          }
        }
        // 图 2B：空白手写区有手写或近期擦改时，发送全画布后台诊断层（标注先后顺序/擦除残影/刻度，供 AI 拼出整题图景）
        if (!recentCloseupDataUrl && (groups.length > 0 || ghostErases.length > 0)) {
          const renderedDiag = renderCanvasesCrop(canvases, screenW, screenH, crop, {
            maxEdge: 1120,
            minZoomScale: 1.4,
            overlayGroups: groups,
            ghostErases,
            colorChannels: groups.length > 0,
            boxesAndFlow: true,
            vp: useVp,
          });
          diagnosticOverlayDataUrl = renderedDiag.dataUrl || '';
          diagFlags = renderedDiag;
        }
        return {
          dataUrl: renderedMain.dataUrl,
          cleanMainForFilmstrip,
          recentCloseupDataUrl,
          diagnosticOverlayDataUrl,
          hasTemporalOverlay: diagFlags.hasTemporalOverlay,
          perceptualLayers: {
            clean_main_canvas: true,
            diagnostic_overlay: Boolean(diagnosticOverlayDataUrl),
            color_channels: Boolean(diagFlags.hasColorChannels),
            ghost_ink: Boolean(diagFlags.hasGhostInk),
            flow_arrows: Boolean(diagFlags.hasFlowArrows),
            hesitation_halo: Boolean(diagFlags.hasHesitationHalo),
            temporal_overlay: Boolean(diagFlags.hasTemporalOverlay),
            coord_ruler: Boolean(diagFlags.hasCoordRuler),
            adaptive_dense_mode: Boolean(diagFlags.adaptiveDenseMode),
            ink_only_closeup: Boolean(hasInkOnlyCloseup),
            figure_anchors: anchorMap.figures.length > 0,
          },
          capturedStrokeElements,
          newStrokeElements,
          viewport: clonedVp,
          screenW,
          screenH,
          crop,
          capturedFullBoard: false,
          canvasBounds: null,
          anchorMap,
        };
      } catch (_) {
        /* fallback to js-draw export */
      }
    }
    const fallbackUrl = await exportCompositedPngDataUrl();
    return {
      dataUrl: fallbackUrl,
      recentCloseupDataUrl: '',
      diagnosticOverlayDataUrl: '',
      hasTemporalOverlay: false,
      perceptualLayers: {
        clean_main_canvas: true,
        diagnostic_overlay: false,
        figure_anchors: anchorMap.figures.length > 0,
      },
      capturedStrokeElements,
      newStrokeElements,
      viewport: clonedVp,
      screenW,
      screenH,
      crop: fullCrop,
      capturedFullBoard: false,
      canvasBounds: null,
      anchorMap,
    };
  }

  function classifyStrokesAgainstQuestionCard(cardBox, regions, strokeBoxes, newStrokeBoxes = null) {
    if (!cardBox || !Number.isFinite(cardBox.x) || !Number.isFinite(cardBox.y) || cardBox.w <= 0 || cardBox.h <= 0) {
      return null;
    }
    const strokes = Array.isArray(strokeBoxes)
      ? strokeBoxes.filter((s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.w >= 0 && s.h >= 0)
      : [];
    if (strokes.length === 0) {
      return {
        total_strokes: 0,
        on_options: [],
        on_stem_strokes: 0,
        below_card_strokes: 0,
        latest_location: 'none',
        summary: '',
      };
    }

    const regList = Array.isArray(regions) ? regions : [];
    const blankRegions = regList
      .filter((r) => r && r.kind === 'blank')
      .map((r, idx) => ({
        index: Number(r.index || (idx + 1)),
        slot_kind: String(r.slot_kind || 'parens'),
        label: String(r.label || (r.slot_kind === 'underline' ? '题干横线作答空' : '题干括号作答区')),
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(12, r.rw * cardBox.w),
        h: Math.max(14, r.rh * cardBox.h),
      }));
    const optionRegions = regList
      .filter((r) => r && r.kind === 'option' && r.key)
      .map((r) => ({
        key: String(r.key),
        text: String(r.text || '').trim().slice(0, 60),
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(1, r.rw * cardBox.w),
        h: Math.max(1, r.rh * cardBox.h),
      }));
    const stemReg = regList.find((r) => r && r.kind === 'stem');
    const stemRect = stemReg
      ? {
          x: cardBox.x + stemReg.rx * cardBox.w,
          y: cardBox.y + stemReg.ry * cardBox.h,
          w: Math.max(1, stemReg.rw * cardBox.w),
          h: Math.max(1, stemReg.rh * cardBox.h),
        }
      : cardBox;

    const overlapArea = (a, b) => {
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      return ix * iy;
    };

    const describeStemZone = (cx) => {
      const rel = (cx - stemRect.x) / Math.max(1, stemRect.w);
      if (rel < 0.36) return '题干左侧';
      if (rel < 0.68) return '题干中部';
      return '题干右侧';
    };

    const classifySingle = (sb) => {
      const cx = sb.x + sb.w / 2;
      const cy = sb.y + sb.h / 2;
      const strokeBox = { x: sb.x, y: sb.y, w: Math.max(4, sb.w), h: Math.max(4, sb.h) };

      // 优先探测选择题括号作答区 / 填空横线作答空（允许手写字母略大于印刷括号）
      let matchedBlank = null;
      let bestBlankScore = -1;
      blankRegions.forEach((blank) => {
        const padX = Math.max(16, blank.w * 0.45);
        const padY = Math.max(14, blank.h * 0.65);
        const expanded = {
          x: blank.x - padX,
          y: blank.y - padY,
          w: blank.w + padX * 2,
          h: blank.h + padY * 2,
        };
        const ov = overlapArea(strokeBox, expanded);
        const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
        if (ov <= 0 && !inside) return;
        const exactOv = overlapArea(strokeBox, blank);
        const bCx = blank.x + blank.w / 2;
        const bCy = blank.y + blank.h / 2;
        const distSq = (cx - bCx) * (cx - bCx) + (cy - bCy) * (cy - bCy);
        const score = exactOv * 1200 + ov * 12 + (inside ? 600 : 0) - distSq * 0.01;
        if (score > bestBlankScore) {
          bestBlankScore = score;
          matchedBlank = blank;
        }
      });
      if (matchedBlank) {
        const zoneLabel = blankRegions.length > 1
          ? `题干第 ${matchedBlank.index} 个作答空`
          : matchedBlank.label;
        return { kind: 'blank', blank: matchedBlank, option: null, location: `on_blank:${matchedBlank.index}`, zone: zoneLabel };
      }

      let matchedOpt = null;
      let bestScore = -1;
      optionRegions.forEach((opt) => {
        const padX = Math.max(16, cardBox.w * 0.025);
        const padY = Math.max(10, opt.h * 0.4);
        const expanded = {
          x: opt.x - padX,
          y: opt.y - padY,
          w: opt.w + padX * 2,
          h: opt.h + padY * 2,
        };
        const ov = overlapArea(strokeBox, expanded);
        const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
        if (ov <= 0 && !inside) return;
        const exactOv = overlapArea(strokeBox, opt);
        const optCx = opt.x + opt.w / 2;
        const optCy = opt.y + opt.h / 2;
        const distSq = (cx - optCx) * (cx - optCx) + (cy - optCy) * (cy - optCy);
        const score = exactOv * 1000 + ov * 10 + (inside ? 500 : 0) - distSq * 0.01;
        if (score > bestScore) {
          bestScore = score;
          matchedOpt = opt;
        }
      });

      if (matchedOpt) {
        return { kind: 'option', option: matchedOpt, location: `on_option:${matchedOpt.key}`, zone: '' };
      }

      const stemExpanded = {
        x: stemRect.x - 10,
        y: stemRect.y - 8,
        w: stemRect.w + 20,
        h: stemRect.h + 16,
      };
      const cardExpanded = {
        x: cardBox.x - 10,
        y: cardBox.y - 8,
        w: cardBox.w + 20,
        h: cardBox.h + 16,
      };
      if (overlapArea(strokeBox, stemExpanded) > 0 || overlapArea(strokeBox, cardExpanded) > 0) {
        return { kind: 'stem', option: null, location: 'on_stem', zone: describeStemZone(cx) };
      }
      if (cy > cardBox.y + cardBox.h + 4) {
        return { kind: 'below', option: null, location: 'below_card', zone: '题卡下方手写区' };
      }
      return { kind: 'around', option: null, location: 'around_card', zone: '题卡旁边空白区' };
    };

    const hasMeaningful = strokes.some((s) => Math.max(s.w, s.h) >= 4);
    const blankCounts = new Map();
    const optionCounts = new Map();
    let onStemStrokes = 0;
    let belowCardStrokes = 0;
    let latestLocation = 'around_card';
    let latestOption = null;
    let latestBlank = null;
    let latestZone = '';

    strokes.forEach((sb) => {
      const cls = classifySingle(sb);
      const isTinyDot = hasMeaningful && Math.max(sb.w, sb.h) < 4;
      if (cls.kind === 'blank' && cls.blank) {
        const prev = blankCounts.get(cls.blank.index) || {
          index: cls.blank.index,
          slot_kind: cls.blank.slot_kind,
          label: cls.zone,
          strokes: 0,
        };
        prev.strokes += 1;
        blankCounts.set(cls.blank.index, prev);
        onStemStrokes += 1;
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestBlank = prev;
          latestOption = null;
          latestZone = cls.zone;
        }
        return;
      }
      if (cls.kind === 'option' && cls.option) {
        const prev = optionCounts.get(cls.option.key) || { key: cls.option.key, text: cls.option.text, strokes: 0 };
        prev.strokes += 1;
        optionCounts.set(cls.option.key, prev);
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestOption = prev;
          latestBlank = null;
          latestZone = '';
        }
        return;
      }
      if (cls.kind === 'stem') {
        onStemStrokes += 1;
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestOption = null;
          latestBlank = null;
          latestZone = cls.zone;
        }
        return;
      }
      if (cls.kind === 'below') {
        belowCardStrokes += 1;
      }
      if (!isTinyDot) {
        latestLocation = cls.location;
        latestOption = null;
        latestBlank = null;
        latestZone = cls.zone;
      }
    });

    const onBlanks = Array.from(blankCounts.values());
    const onOptions = Array.from(optionCounts.values());
    let summary = '';
    if (latestBlank) {
      summary = `最新笔迹落在「${latestBlank.label}」内`;
    } else if (latestOption) {
      const optDesc = latestOption.text ? `选项 ${latestOption.key}（${latestOption.text}）` : `选项 ${latestOption.key}`;
      summary = `最新笔迹落在题卡「${optDesc}」区域上`;
    } else if (latestLocation === 'on_stem') {
      summary = latestZone ? `最新笔迹直接标注在题卡${latestZone}上` : '最新笔迹直接标注在题卡题干区域上';
    } else if (latestLocation === 'below_card') {
      summary = '最新笔迹写在题卡下方手写区';
    } else {
      summary = '最新笔迹落在题卡旁边空白区';
    }

    const out = {
      total_strokes: strokes.length,
      on_blanks: onBlanks,
      on_options: onOptions,
      on_stem_strokes: onStemStrokes,
      below_card_strokes: belowCardStrokes,
      latest_location: latestLocation,
      answer_zone_hit: latestBlank ? 'blank' : (latestOption ? 'option' : ''),
      answer_zone_detail: latestBlank
        ? latestBlank.label
        : (latestOption ? `选项 ${latestOption.key} 附近` : ''),
      summary,
    };

    if (Array.isArray(newStrokeBoxes) && newStrokeBoxes.length > 0) {
      const validNew = newStrokeBoxes.filter(
        (s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.w >= 0 && s.h >= 0,
      );
      const meaningfulNew = validNew.filter((s) => Math.max(s.w, s.h) >= 4);
      const effectiveNew = meaningfulNew.length > 0 ? meaningfulNew : validNew;
      if (effectiveNew.length > 0) {
        const lastNewCls = classifySingle(effectiveNew[effectiveNew.length - 1]);
        let newDesc = '';
        if (lastNewCls.kind === 'blank' && lastNewCls.blank) {
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在「${lastNewCls.zone}」内`;
          out.answer_zone_hit = 'blank';
          out.answer_zone_detail = lastNewCls.zone;
        } else if (lastNewCls.kind === 'option' && lastNewCls.option) {
          const optText = lastNewCls.option.text
            ? `选项 ${lastNewCls.option.key}（${lastNewCls.option.text}）`
            : `选项 ${lastNewCls.option.key}`;
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在题卡「${optText}」区域上`;
          out.answer_zone_hit = 'option';
          out.answer_zone_detail = `选项 ${lastNewCls.option.key} 附近`;
        } else if (lastNewCls.kind === 'stem') {
          newDesc = `本次新增 ${effectiveNew.length} 笔，直接写在${lastNewCls.zone || '题卡题干区域'}上`;
        } else if (lastNewCls.kind === 'below') {
          newDesc = `本次新增 ${effectiveNew.length} 笔，写在题卡下方手写区`;
        } else {
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在题卡旁边空白区`;
        }
        out.new_strokes_count = effectiveNew.length;
        out.new_strokes_location = lastNewCls.location;
        out.new_strokes_zone = lastNewCls.zone || '';
        out.new_strokes_summary = newDesc;
      }
    }

    return out;
  }

  function collectCanvasSpatialContext(
    newStrokeElements = null,
    spatiotemporal = null,
    hasTemporalOverlay = false,
    perceptualLayers = null,
  ) {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return null;
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost?.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost?.clientHeight || 600));
    const newSet = Array.isArray(newStrokeElements) ? new Set(newStrokeElements) : null;
    const strokeBoxes = [];
    const newStrokeBoxes = [];
    const strokeScreenBoxes = [];
    elements.forEach((el) => {
      if (!el || el === cardEl || typeof el.getBBox !== 'function') return;
      if (isQuestionCardComponent(el)) return;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const box = { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
      strokeBoxes.push(box);
      if (newSet && newSet.has(el)) {
        newStrokeBoxes.push(box);
      }
      if (vp) {
        const sr = elementToScreenRect(el, vp);
        if (sr) strokeScreenBoxes.push({ x: sr.x, y: sr.y, w: sr.w, h: sr.h });
      }
    });
    const offscreen = vp
      ? detectOffscreenElements(strokeScreenBoxes, { x: 0, y: 0, w: screenW, h: screenH })
      : { above: 0, below: 0, left: 0, right: 0, total: 0 };

    const st = spatiotemporal || computeCanvasSpatiotemporalState(Date.now());
    const clusters = (Array.isArray(st?.groups) ? st.groups : []).map((g) => ({
      index: g.index,
      marker: g.marker,
      is_latest: Boolean(g.is_latest),
      stroke_count: g.stroke_count,
      location: g.location,
      zone: g.zone,
      relative_to_latest: String(g.relative_to_latest || ''),
      rework_count: Number(g.rework_count || 0),
      hesitant: Boolean(g.hesitant),
      hesitation_note: String(g.hesitation_note || ''),
      timestamp_known: Boolean(g.timestamp_known),
      age_seconds: g.age_seconds,
      time_label: g.time_label,
      badge_text: g.badge_text,
      bbox: g.bbox,
    }));
    const latestCluster = clusters.length > 0 ? clusters[clusters.length - 1] : null;
    const temporalFields = {
      clusters,
      latest_cluster: latestCluster,
      recent_erases_trail: Array.isArray(st?.recentErases) ? st.recentErases : [],
      timeline_summary: String(st?.timelineSummary || ''),
      has_temporal_overlay: Boolean(hasTemporalOverlay),
      perceptual_layers: perceptualLayers || null,
    };

    if (!cardEl || typeof cardEl.getBBox !== 'function') {
      if (offscreen.total > 0 || clusters.length > 0) {
        return {
          total_strokes: strokeBoxes.length,
          on_options: [],
          on_stem_strokes: 0,
          below_card_strokes: 0,
          latest_location: latestCluster?.location || '',
          summary: clusters.length > 0 ? `自由白板上共有 ${strokeBoxes.length} 笔手写内容` : '',
          ...(offscreen.total > 0 ? { offscreen } : {}),
          ...temporalFields,
        };
      }
      return null;
    }
    const cardBox = cardEl.getBBox();
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const out = classifyStrokesAgainstQuestionCard(cardBox, state.questionCardRegions, strokeBoxes, newStrokeBoxes);
    if (!out) return null;
    if (offscreen.total > 0) {
      out.offscreen = offscreen;
    }
    return { ...out, ...temporalFields };
  }

  function detectLatestStrokeAnswerSlot() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return null;
    }
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    if (regions.length === 0) return null;
    const hasAnswerSlots = regions.some((r) => r && (r.kind === 'blank' || r.kind === 'option'));
    if (!hasAnswerSlots) return null;
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    if (!cardEl || typeof cardEl.getBBox !== 'function') return null;
    const cardBox = cardEl.getBBox();
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;

    let latestBox = null;
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      const el = elements[i];
      if (!el || el === cardEl || isQuestionCardComponent(el) || typeof el.getBBox !== 'function') continue;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      latestBox = { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
      break;
    }
    if (!latestBox) return null;

    const res = classifyStrokesAgainstQuestionCard(cardBox, regions, [latestBox], [latestBox]);
    if (!res || !res.answer_zone_hit) return null;
    return {
      zone: res.answer_zone_hit,
      target: res.answer_zone_detail || (res.answer_zone_hit === 'blank' ? '题干作答空' : '选项附近'),
    };
  }

  function buildStrokeDiffEntries() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    const blankRegions = cardBox
      ? regions
          .filter((r) => r && r.kind === 'blank')
          .map((r, idx) => {
            const bw = Math.max(12, r.rw * cardBox.w);
            const bh = Math.max(14, r.rh * cardBox.h);
            const padX = Math.max(16, bw * 0.45);
            const padY = Math.max(14, bh * 0.65);
            return {
              label: String(r.label || (r.slot_kind === 'underline' ? '题干横线作答空' : '题干括号作答区')),
              index: Number(r.index || (idx + 1)),
              x: cardBox.x + r.rx * cardBox.w - padX,
              y: cardBox.y + r.ry * cardBox.h - padY,
              w: bw + padX * 2,
              h: bh + padY * 2,
            };
          })
      : [];
    const optionRegions = cardBox
      ? regions
          .filter((r) => r && r.kind === 'option' && r.key)
          .map((r) => ({
            key: String(r.key),
            x: cardBox.x + r.rx * cardBox.w - Math.max(16, cardBox.w * 0.025),
            y: cardBox.y + r.ry * cardBox.h - Math.max(10, r.rh * cardBox.h * 0.4),
            w: Math.max(1, r.rw * cardBox.w) + Math.max(16, cardBox.w * 0.025) * 2,
            h: Math.max(1, r.rh * cardBox.h) + Math.max(10, r.rh * cardBox.h * 0.4) * 2,
          }))
      : [];

    const resolveZone = (b) => {
      if (!cardBox || !b) return '画布手写区';
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      for (let i = 0; i < blankRegions.length; i += 1) {
        const blk = blankRegions[i];
        if (cx >= blk.x && cx <= blk.x + blk.w && cy >= blk.y && cy <= blk.y + blk.h) {
          return blankRegions.length > 1 ? `题干第 ${blk.index} 空` : blk.label;
        }
      }
      for (let i = 0; i < optionRegions.length; i += 1) {
        const opt = optionRegions[i];
        if (cx >= opt.x && cx <= opt.x + opt.w && cy >= opt.y && cy <= opt.y + opt.h) {
          return `选项 ${opt.key}`;
        }
      }
      if (cx >= cardBox.x - 10 && cx <= cardBox.x + cardBox.w + 10 && cy >= cardBox.y - 8 && cy <= cardBox.y + cardBox.h + 8) {
        const rel = (cx - cardBox.x) / Math.max(1, cardBox.w);
        if (rel < 0.36) return '题干左侧';
        if (rel < 0.68) return '题干中部';
        return '题干右侧';
      }
      if (cy > cardBox.y + cardBox.h + 4) return '题卡下方手写区';
      return '题卡旁边空白区';
    };

    const entries = [];
    elements.forEach((el) => {
      if (!el || el === cardEl || typeof el.getBBox !== 'function' || isQuestionCardComponent(el)) return;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      if (Math.max(b.w, b.h) < 4) return;
      entries.push({ id: getStrokeDiffId(el), zone: resolveZone(b) });
    });
    return entries;
  }

  function clearSpatialPins() {
    state.spatialPins = [];
    if (els.pinLayer) els.pinLayer.innerHTML = '';
  }

  function clearVisualCues() {
    clearTimeout(state.ephemeralCueTimer);
    state.ephemeralCueTimer = null;
    state.ephemeralCues = [];
    if (els.cueOverlay) els.cueOverlay.innerHTML = '';
  }

  function normPointToCanvasWorld(normX, normY, captureInfo) {
    const nx = Math.max(0, Math.min(1000, Number(normX) || 500));
    const ny = Math.max(0, Math.min(1000, Number(normY) || 500));
    const hasScreen = Boolean(captureInfo && captureInfo.screenW > 0 && captureInfo.screenH > 0);
    if (
      captureInfo &&
      captureInfo.canvasBounds &&
      captureInfo.canvasBounds.width > 0 &&
      captureInfo.canvasBounds.height > 0
    ) {
      return {
        canvasX: captureInfo.canvasBounds.minX + (nx / 1000) * captureInfo.canvasBounds.width,
        canvasY: captureInfo.canvasBounds.minY + (ny / 1000) * captureInfo.canvasBounds.height,
        normX: nx,
        normY: ny,
      };
    }
    const crop =
      captureInfo && captureInfo.crop && captureInfo.crop.w > 0 && captureInfo.crop.h > 0
        ? captureInfo.crop
        : (hasScreen ? { x: 0, y: 0, w: captureInfo.screenW, h: captureInfo.screenH } : null);
    const sx = crop ? crop.x + (nx / 1000) * crop.w : nx;
    const sy = crop ? crop.y + (ny / 1000) * crop.h : ny;
    if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
      const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
      if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
        return {
          canvasX: worldPt.x,
          canvasY: worldPt.y,
          normX: (sx / captureInfo.screenW) * 1000,
          normY: (sy / captureInfo.screenH) * 1000,
        };
      }
    }
    return {
      canvasX: NaN,
      canvasY: NaN,
      normX: hasScreen ? (sx / captureInfo.screenW) * 1000 : nx,
      normY: hasScreen ? (sy / captureInfo.screenH) * 1000 : ny,
    };
  }

  function resolveCueScreenPoint(pt) {
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 600) : 600;
    if (
      state.editor &&
      state.editor.viewport &&
      window.jsdraw &&
      window.jsdraw.Vec2 &&
      Number.isFinite(pt.canvasX) &&
      Number.isFinite(pt.canvasY)
    ) {
      const s = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(pt.canvasX, pt.canvasY));
      if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) {
        return { x: s.x, y: s.y };
      }
    }
    return { x: (pt.normX / 1000) * stageW, y: (pt.normY / 1000) * stageH };
  }

  function renderVisualCues() {
    if (!els.cueOverlay) return;
    const ns = 'http://www.w3.org/2000/svg';
    els.cueOverlay.innerHTML = '';
    if (!Array.isArray(state.ephemeralCues) || state.ephemeralCues.length === 0) return;

    const appendLabel = (group, x, y, text, isLink) => {
      if (!text) return;
      const safeText = String(text).slice(0, 22);
      const pillW = Math.max(44, safeText.length * 11 + 16);
      const pillH = 22;
      const px = Math.max(6, x - pillW / 2);
      const py = Math.max(6, y - pillH - 8);
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', String(px));
      rect.setAttribute('y', String(py));
      rect.setAttribute('width', String(pillW));
      rect.setAttribute('height', String(pillH));
      rect.setAttribute('rx', '6');
      rect.setAttribute('class', `wb-cue-pill-bg${isLink ? ' is-link' : ''}`);
      const labelEl = document.createElementNS(ns, 'text');
      labelEl.setAttribute('x', String(px + pillW / 2));
      labelEl.setAttribute('y', String(py + pillH / 2 + 4));
      labelEl.setAttribute('text-anchor', 'middle');
      labelEl.setAttribute('class', 'wb-cue-pill-text');
      labelEl.textContent = safeText;
      group.append(rect, labelEl);
    };

    state.ephemeralCues.forEach((cue) => {
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('class', `wb-cue-group${cue.fading ? ' is-fading' : ''}`);
      if (cue.kind === 'pulse_ring') {
        const p = resolveCueScreenPoint(cue.p1);
        const r = Math.max(18, Math.min(72, Number(cue.r) || 34));
        const outer = document.createElementNS(ns, 'circle');
        outer.setAttribute('cx', String(p.x));
        outer.setAttribute('cy', String(p.y));
        outer.setAttribute('r', String(r));
        outer.setAttribute('class', 'wb-cue-ring-outer');
        const ring = document.createElementNS(ns, 'circle');
        ring.setAttribute('cx', String(p.x));
        ring.setAttribute('cy', String(p.y));
        ring.setAttribute('r', String(r));
        ring.setAttribute('class', 'wb-cue-ring');
        g.append(outer, ring);
        appendLabel(g, p.x, p.y - r, cue.label, false);
      } else if (cue.kind === 'dashed_guide') {
        const p1 = resolveCueScreenPoint(cue.p1);
        const p2 = resolveCueScreenPoint(cue.p2);
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', String(p1.x));
        line.setAttribute('y1', String(p1.y));
        line.setAttribute('x2', String(p2.x));
        line.setAttribute('y2', String(p2.y));
        line.setAttribute('class', 'wb-cue-guide');
        g.append(line);
        appendLabel(g, (p1.x + p2.x) / 2, Math.min(p1.y, p2.y), cue.label, false);
      } else if (cue.kind === 'link_focus') {
        const p1 = resolveCueScreenPoint(cue.p1);
        const p2 = resolveCueScreenPoint(cue.p2);
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2 - Math.min(36, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.22);
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`);
        path.setAttribute('class', 'wb-cue-link');
        const c1 = document.createElementNS(ns, 'circle');
        c1.setAttribute('cx', String(p1.x));
        c1.setAttribute('cy', String(p1.y));
        c1.setAttribute('r', '5.5');
        c1.setAttribute('class', 'wb-cue-dot');
        const c2 = document.createElementNS(ns, 'circle');
        c2.setAttribute('cx', String(p2.x));
        c2.setAttribute('cy', String(p2.y));
        c2.setAttribute('r', '5.5');
        c2.setAttribute('class', 'wb-cue-dot');
        g.append(path, c1, c2);
        appendLabel(g, mx, my, cue.label, true);
      }
      els.cueOverlay.appendChild(g);
    });
  }

  function repositionVisualCues() {
    if (state.ephemeralCues.length > 0) renderVisualCues();
  }

  function resolveCueEndpoint(anchorSpec, normX, normY, captureInfo) {
    const resolver = window.WhiteboardCompanion?.resolveSemanticAnchorPoint;
    if (anchorSpec && typeof resolver === 'function' && captureInfo?.anchorMap) {
      const hit = resolver(anchorSpec, captureInfo.anchorMap);
      if (hit && Number.isFinite(hit.canvasX) && Number.isFinite(hit.canvasY)) {
        return {
          canvasX: hit.canvasX,
          canvasY: hit.canvasY,
          normX: Number.isFinite(Number(normX)) ? Number(normX) : 500,
          normY: Number.isFinite(Number(normY)) ? Number(normY) : 500,
          radius: hit.radius,
          matchedAnchor: hit.matched,
        };
      }
    }
    if (normX == null || normY == null || !Number.isFinite(Number(normX)) || !Number.isFinite(Number(normY))) {
      return null;
    }
    return normPointToCanvasWorld(normX, normY, captureInfo);
  }

  function showVisualCues(rawCues, captureInfo) {
    if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
    clearVisualCues();
    const mapped = [];
    rawCues.slice(0, 2).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const kind = String(item.kind || '').trim();
      const label = String(item.label || '').trim().slice(0, 24);
      if (kind === 'pulse_ring') {
        const p1 = resolveCueEndpoint(item.target, item.x, item.y, captureInfo);
        if (!p1) return;
        const explicitR = item.r != null && Number.isFinite(Number(item.r)) ? Number(item.r) : null;
        const r = Math.max(18, Math.min(72, explicitR || p1.radius || 34));
        mapped.push({
          kind,
          p1,
          r,
          label,
          fading: false,
        });
      } else if (kind === 'dashed_guide' || kind === 'link_focus') {
        const fromSpec = item.from || item.figure_from || '';
        const toSpec = item.to || item.figure_to || '';
        const p1 = resolveCueEndpoint(fromSpec, item.x1, item.y1, captureInfo);
        const p2 = resolveCueEndpoint(toSpec, item.x2, item.y2, captureInfo);
        if (!p1 || !p2) return;
        mapped.push({
          kind,
          p1,
          p2,
          label,
          fading: false,
        });
      }
    });
    if (mapped.length === 0) return [];
    state.ephemeralCues = mapped;
    renderVisualCues();
    state.ephemeralCueTimer = setTimeout(() => {
      state.ephemeralCues.forEach((c) => { c.fading = true; });
      renderVisualCues();
      state.ephemeralCueTimer = setTimeout(() => {
        clearVisualCues();
      }, 650);
    }, 7_500);
    return mapped.map((c) => ({ ...c, fading: false }));
  }

  function replayVisualCues(mappedCues) {
    if (!Array.isArray(mappedCues) || mappedCues.length === 0) return;
    clearVisualCues();
    state.ephemeralCues = mappedCues.map((c) => ({ ...c, fading: false }));
    renderVisualCues();
    state.ephemeralCueTimer = setTimeout(() => {
      state.ephemeralCues.forEach((c) => { c.fading = true; });
      renderVisualCues();
      state.ephemeralCueTimer = setTimeout(() => {
        clearVisualCues();
      }, 650);
    }, 7_500);
  }

  function positionPinElement(pin, el) {
    if (!el || !els.canvasStage) return;
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 600;
    let sx = (pin.normX / 1000) * stageW;
    let sy = (pin.normY / 1000) * stageH;
    if (
      state.editor &&
      state.editor.viewport &&
      window.jsdraw &&
      window.jsdraw.Vec2 &&
      Number.isFinite(pin.canvasX) &&
      Number.isFinite(pin.canvasY)
    ) {
      const pt = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(pin.canvasX, pin.canvasY));
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        sx = pt.x;
        sy = pt.y;
      }
    }
    const offscreen = sx < -24 || sy < -24 || sx > stageW + 24 || sy > stageH + 24;
    el.hidden = offscreen;
    if (offscreen) return;
    el.style.left = `${Math.round(sx)}px`;
    el.style.top = `${Math.round(sy)}px`;
    el.classList.toggle('is-flip-top', sy > stageH - 140);
    el.classList.toggle('is-align-left', sx < 130);
    el.classList.toggle('is-align-right', sx > stageW - 130);
  }

  function repositionSpatialPins() {
    if (!els.pinLayer) return;
    state.spatialPins.forEach((pin) => {
      const el = els.pinLayer.querySelector(`[data-pin-id="${pin.id}"]`);
      if (el) positionPinElement(pin, el);
    });
  }

  function renderSpatialPins() {
    if (!els.pinLayer) return;
    els.pinLayer.innerHTML = '';
    state.spatialPins.forEach((pin) => {
      const wrap = document.createElement('div');
      wrap.className = `wb-spot-pin${pin.open ? ' is-open' : ''}`;
      wrap.dataset.pinId = pin.id;

      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'wb-spot-pin-dot';
      dot.setAttribute('aria-label', `伴学画布提示：${pin.note}`);
      dot.addEventListener('click', (evt) => {
        evt.stopPropagation();
        pin.open = !pin.open;
        wrap.classList.toggle('is-open', pin.open);
      });

      const bubble = document.createElement('div');
      bubble.className = 'wb-spot-pin-bubble';
      bubble.addEventListener('click', (evt) => evt.stopPropagation());
      bubble.addEventListener('pointerdown', (evt) => evt.stopPropagation());

      const noteEl = document.createElement('div');
      noteEl.className = 'wb-spot-pin-note';
      renderMathText(noteEl, pin.note);

      const foot = document.createElement('div');
      foot.className = 'wb-spot-pin-foot';
      const tag = document.createElement('span');
      tag.className = 'wb-spot-pin-tag';
      tag.textContent = '伴学标注';

      const actions = document.createElement('div');
      actions.className = 'wb-spot-pin-actions';
      if (pin.tipId) {
        const detailBtn = document.createElement('button');
        detailBtn.type = 'button';
        detailBtn.className = 'wb-spot-pin-btn is-primary';
        detailBtn.textContent = '看详解';
        detailBtn.addEventListener('click', () => {
          toggleCompanionPanel(true);
          const match = state.companionTips.find((t) => t.id === pin.tipId);
          if (match) {
            match.collapsed = false;
            match.dismissed = false;
            renderCompanionFeed();
          }
        });
        actions.appendChild(detailBtn);
      }
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'wb-spot-pin-btn';
      closeBtn.textContent = '知道了';
      closeBtn.addEventListener('click', () => {
        state.spatialPins = state.spatialPins.filter((item) => item.id !== pin.id);
        renderSpatialPins();
      });
      actions.appendChild(closeBtn);
      foot.append(tag, actions);
      bubble.append(noteEl, foot);
      wrap.append(dot, bubble);
      els.pinLayer.appendChild(wrap);
      positionPinElement(pin, wrap);
    });
  }

  function addSpatialPin(pinData, captureInfo, tipId = '') {
    if (!pinData || !pinData.note) return;
    const rawNormX = Math.max(12, Math.min(988, Number(pinData.x) || 500));
    const rawNormY = Math.max(12, Math.min(988, Number(pinData.y) || 350));
    const hasScreen = Boolean(captureInfo && captureInfo.screenW > 0 && captureInfo.screenH > 0);
    let normX = rawNormX;
    let normY = rawNormY;
    let canvasX = NaN;
    let canvasY = NaN;

    if (
      captureInfo &&
      captureInfo.canvasBounds &&
      captureInfo.canvasBounds.width > 0 &&
      captureInfo.canvasBounds.height > 0
    ) {
      canvasX = captureInfo.canvasBounds.minX + (rawNormX / 1000) * captureInfo.canvasBounds.width;
      canvasY = captureInfo.canvasBounds.minY + (rawNormY / 1000) * captureInfo.canvasBounds.height;
      if (captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
        const pt = captureInfo.viewport.canvasToScreen(window.jsdraw.Vec2.of(canvasX, canvasY));
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          normX = Math.max(24, Math.min(976, (pt.x / captureInfo.screenW) * 1000));
          normY = Math.max(24, Math.min(976, (pt.y / captureInfo.screenH) * 1000));
        }
      }
    } else {
      const crop = (captureInfo && captureInfo.crop && captureInfo.crop.w > 0 && captureInfo.crop.h > 0)
        ? captureInfo.crop
        : (hasScreen ? { x: 0, y: 0, w: captureInfo.screenW, h: captureInfo.screenH } : null);
      const sx = crop ? (crop.x + (rawNormX / 1000) * crop.w) : rawNormX;
      const sy = crop ? (crop.y + (rawNormY / 1000) * crop.h) : rawNormY;
      normX = hasScreen ? Math.max(24, Math.min(976, (sx / captureInfo.screenW) * 1000)) : rawNormX;
      normY = hasScreen ? Math.max(24, Math.min(976, (sy / captureInfo.screenH) * 1000)) : rawNormY;
      if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
        const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
        if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
          canvasX = worldPt.x;
          canvasY = worldPt.y;
        }
      }
    }
    const nextPin = {
      id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      normX,
      normY,
      canvasX,
      canvasY,
      note: String(pinData.note).trim(),
      tipId,
      open: false,
    };
    state.spatialPins.push(nextPin);
    if (state.spatialPins.length > 3) {
      state.spatialPins = state.spatialPins.slice(-3);
    }
    renderSpatialPins();
  }

  async function exportCompositedPngDataUrl() {
    if (!state.editor) return '';
    const raw = state.editor.toDataURL('image/png');
    if (!raw) return '';
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, img.naturalWidth || img.width);
          canvas.height = Math.max(1, img.naturalHeight || img.height);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch (_) {
          resolve(raw);
        }
      };
      img.onerror = () => resolve(raw);
      img.src = raw;
    });
  }

  function exportSvgText() {
    if (!state.editor) return '';
    const svgEl = state.editor.toSVG({ minDimension: 600 });
    return svgEl ? svgEl.outerHTML : '';
  }

  function extractVisibleQuestionMedia(question) {
    if (!question) return [];
    const content = question.content || {};
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const sourceImages = Array.isArray(content.question_images) ? content.question_images : [];
    const out = [];
    const seen = new Set();
    const pushItem = (rawUrl, label, isOriginalCrop = false) => {
      const url = String(rawUrl || '').trim();
      if (!url || seen.has(url)) return;
      seen.add(url);
      out.push({ url, label, isOriginalCrop });
    };
    figures.forEach((fig, idx) => {
      if (fig && typeof fig === 'object') {
        if (String(fig.position || '').toLowerCase() === 'answer' || fig.missing) return;
      }
      const fileName = typeof fig === 'object' && fig ? (fig.file || fig.name || `figure-${idx + 1}.png`) : '';
      const url = typeof fig === 'string'
        ? fig
        : ((fig && fig.url) || (fileName ? `/api/library/${question.id}/figures/${encodeURIComponent(fileName)}` : ''));
      pushItem(url, `配图 ${idx + 1}`, false);
    });
    const isSourceImageMode = String(content.body_mode || '').toLowerCase() === 'source_image';
    sourceImages.forEach((img, idx) => {
      if (typeof img === 'object' && img && !img.url && !isSourceImageMode) return;
      const fileName = typeof img === 'object' && img ? (img.file || img.name || `question-${idx + 1}.png`) : '';
      const url = typeof img === 'string'
        ? img
        : ((img && img.url) || (fileName ? `/api/library/${question.id}/question-images/${encodeURIComponent(fileName)}` : ''));
      pushItem(url, `原图 ${idx + 1}`, true);
    });
    return out;
  }

  async function fetchAsDataUrl(url) {
    if (!url) return '';
    if (String(url).startsWith('data:')) return url;
    try {
      const resp = await fetch(url);
      if (!resp.ok) return '';
      const blob = await resp.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
    } catch (_) {
      return '';
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function getEmbeddedKatexCss() {
    if (state.embeddedKatexCssPromise) return state.embeddedKatexCssPromise;
    state.embeddedKatexCssPromise = (async () => {
      const CACHE_NAME = 'tiyouju-wb-katex-css-v1';
      const CACHE_KEY = '/__wb_cache__/embedded-katex.css';
      try {
        if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
          const cache = await caches.open(CACHE_NAME);
          const cached = await cache.match(CACHE_KEY);
          if (cached) {
            const txt = await cached.text();
            if (txt && txt.length > 200) return txt;
          }
        }
      } catch (_) {
        /* ignore Cache API unavailable */
      }
      try {
        const resp = await fetch('/vendor/katex/katex.min.css');
        if (!resp.ok) return '';
        const rawCss = await resp.text();
        const urlMatches = [...rawCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/['"]/g, '').trim());
        const woff2Urls = [...new Set(urlMatches.filter((u) => /\.woff2(?:[?#].*)?$/i.test(u)))];
        const fontDataMap = {};
        await Promise.all(
          woff2Urls.map(async (rel) => {
            try {
              const cleanPath = rel.startsWith('/') ? rel : `/vendor/katex/${rel.replace(/^\.\//, '')}`;
              const r = await fetch(cleanPath);
              if (!r.ok) return;
              const buf = await r.arrayBuffer();
              fontDataMap[rel] = `data:font/woff2;base64,${arrayBufferToBase64(buf)}`;
            } catch (_) {
              /* skip missing font subset */
            }
          }),
        );
        // 内联 woff2 字体，并清理未内联的 woff/ttf 相对路径，防止 SVG foreignObject 产生外部资源拦截
        const compiled = rawCss
          .replace(/url\(([^)]+)\)\s*format\(["']?(?:woff|truetype)["']?\)\s*,?\s*/gi, '')
          .replace(/url\(([^)]+)\)/g, (full, inner) => {
            const key = inner.replace(/['"]/g, '').trim();
            return fontDataMap[key] ? `url("${fontDataMap[key]}")` : full;
          });
        try {
          if (compiled && typeof caches !== 'undefined' && typeof caches.open === 'function' && typeof Response !== 'undefined') {
            const cache = await caches.open(CACHE_NAME);
            void cache.put(CACHE_KEY, new Response(compiled, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })).catch(() => {});
          }
        } catch (_) {
          /* ignore cache write failure */
        }
        return compiled;
      } catch (_) {
        return '';
      }
    })();
    return state.embeddedKatexCssPromise;
  }

  async function buildFallbackQuestionCardPng(question, targetCssWidth) {
    const content = (question && question.content) || {};
    const stem = String(content.stem || '').trim();
    const options = content.options && typeof content.options === 'object' ? content.options : {};
    const lines = [];
    const header = [question.number ? `第 ${question.number} 题` : '题目', question.question_type_label || '', question.source_filename || '']
      .filter((s) => s && s !== '其他')
      .join(' · ');
    lines.push(header);
    if (stem) lines.push(stem);
    Object.keys(options).forEach((key) => {
      const val = String(options[key] || '').trim();
      if (val) lines.push(`${key}. ${val}`);
    });

    const width = Math.round(targetCssWidth * 2);
    const padX = 48;
    const padY = 40;
    const lineHeight = 46;
    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    const wrapped = [];
    lines.forEach((rawLine, idx) => {
      mctx.font = idx === 0
        ? '600 26px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '30px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      rawLine.split('\n').forEach((segment) => {
        let cur = '';
        for (const ch of segment) {
          if (mctx.measureText(cur + ch).width > width - padX * 2) {
            wrapped.push({ text: cur, header: idx === 0 });
            cur = ch;
          } else {
            cur += ch;
          }
        }
        wrapped.push({ text: cur, header: idx === 0 });
      });
    });

    const height = Math.max(180, padY * 2 + wrapped.length * lineHeight + 16);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#d6e0db';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
    ctx.fillStyle = '#157a5e';
    ctx.fillRect(0, 0, 8, height);

    let y = padY + 28;
    wrapped.forEach((row) => {
      ctx.font = row.header
        ? '600 26px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '30px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      ctx.fillStyle = row.header ? '#0e5c47' : '#161b22';
      ctx.fillText(row.text, padX, y);
      y += lineHeight;
    });
    return { dataUrl: canvas.toDataURL('image/png'), logicalWidth: targetCssWidth, logicalHeight: height / 2 };
  }

  function extractCardRegionsFromDom(card, cardW, cardH) {
    if (!card || cardW <= 0 || cardH <= 0) return [];
    const baseRect = card.getBoundingClientRect();
    const ox = baseRect.left || 0;
    const oy = baseRect.top || 0;
    const w = Math.max(1, baseRect.width || cardW);
    const h = Math.max(1, baseRect.height || cardH);
    const regions = [];
    const stemEl = card.querySelector('[data-wb-region="stem"]');
    if (stemEl) {
      const r = stemEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        regions.push({
          kind: 'stem',
          rx: (r.left - ox) / w,
          ry: (r.top - oy) / h,
          rw: r.width / w,
          rh: r.height / h,
        });
      }
      // 探测题干内的作答括号（qb-bracket）与填空横线（qb-blank），支持纯本地 0-Token 作答区感知
      let blankIdx = 0;
      stemEl.querySelectorAll('.qb-bracket, .qb-blank').forEach((slotEl) => {
        const sr = slotEl.getBoundingClientRect();
        if (sr.width <= 0 || sr.height <= 0) return;
        blankIdx += 1;
        const isUnderline = slotEl.classList.contains('qb-blank');
        regions.push({
          kind: 'blank',
          index: blankIdx,
          slot_kind: isUnderline ? 'underline' : 'parens',
          label: isUnderline ? '题干横线作答空' : '题干括号作答区',
          rx: (sr.left - ox) / w,
          ry: (sr.top - oy) / h,
          rw: sr.width / w,
          rh: sr.height / h,
        });
      });
      if (blankIdx === 0 && typeof document.createTreeWalker === 'function' && typeof document.createRange === 'function') {
        const walker = document.createTreeWalker(stemEl, NodeFilter.SHOW_TEXT);
        const slotRe = /[（(][\s\u3000]*[)）]|_{2,}|＿{2,}/g;
        let node = walker.nextNode();
        while (node) {
          const parent = node.parentElement;
          if (!parent || !parent.closest('.katex')) {
            const text = String(node.nodeValue || '');
            let m = slotRe.exec(text);
            while (m) {
              try {
                const rng = document.createRange();
                rng.setStart(node, m.index);
                rng.setEnd(node, m.index + m[0].length);
                const sr = rng.getBoundingClientRect();
                if (sr.width > 0 && sr.height > 0) {
                  blankIdx += 1;
                  const isUnderline = /^[_＿]/.test(m[0]);
                  regions.push({
                    kind: 'blank',
                    index: blankIdx,
                    slot_kind: isUnderline ? 'underline' : 'parens',
                    label: isUnderline ? '题干横线作答空' : '题干括号作答区',
                    rx: (sr.left - ox) / w,
                    ry: (sr.top - oy) / h,
                    rw: sr.width / w,
                    rh: sr.height / h,
                  });
                }
              } catch (_) {
                /* ignore range error */
              }
              m = slotRe.exec(text);
            }
            slotRe.lastIndex = 0;
          }
          node = walker.nextNode();
        }
      }
    }
    card.querySelectorAll('[data-wb-option-key]').forEach((optEl) => {
      const key = String(optEl.dataset.wbOptionKey || '').trim();
      if (!key) return;
      const r = optEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      regions.push({
        kind: 'option',
        key,
        text: String(optEl.dataset.wbOptionText || '').trim().slice(0, 60),
        rx: (r.left - ox) / w,
        ry: (r.top - oy) / h,
        rw: r.width / w,
        rh: r.height / h,
      });
    });
    card.querySelectorAll('[data-wb-figure-idx]').forEach((figEl) => {
      const idx = Number(figEl.dataset.wbFigureIdx || 0);
      const r = figEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      regions.push({
        kind: 'figure',
        index: idx,
        rx: (r.left - ox) / w,
        ry: (r.top - oy) / h,
        rw: r.width / w,
        rh: r.height / h,
      });
    });
    return regions;
  }

  function isImageOnlyQuestion(question, mediaListOverride = null) {
    if (!question) return false;
    const content = question.content || {};
    const rawStem = String(content.stem || '').trim();
    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    const media = Array.isArray(mediaListOverride) ? mediaListOverride : extractVisibleQuestionMedia(question);
    return !rawStem && optKeys.length === 0 && media.length > 0;
  }

  function computeFigureDisplayDimensions(naturalW, naturalH, targetW, maxH) {
    const nw = Number(naturalW) || 0;
    const nh = Number(naturalH) || 0;
    const tw = Math.max(80, Number(targetW) || CARD_FIGURE_WIDTH_DEFAULT);
    const mh = Math.max(80, Number(maxH) || Math.round(tw * 1.25));
    if (nw <= 0 || nh <= 0) {
      return { width: Math.round(tw), height: Math.round(Math.min(mh, tw * 0.68)) };
    }
    const aspect = nw / nh;
    let w = tw;
    let h = w / aspect;
    if (h > mh) {
      h = mh;
      w = h * aspect;
    }
    return {
      width: Math.max(40, Math.round(w)),
      height: Math.max(40, Math.round(h)),
    };
  }

  function computeQuestionCardLayout(
    stageW,
    { hasDiagrams = false, isImageOnly = false, figureWidthPref = 0, forceLayoutMode = null } = {},
  ) {
    const sw = Math.max(360, Number(stageW) || 1000);
    const minCardW = Math.min(460, Math.max(280, sw - 48));
    if (!hasDiagrams) {
      const cardWidth = Math.round(Math.max(minCardW, Math.min(700, sw - 88)));
      return { cardWidth, figureWidth: 0, layoutMode: 'row', isImageOnly: false };
    }
    if (isImageOnly) {
      const maxCardW = Math.max(minCardW, Math.min(CARD_IMAGE_ONLY_WIDTH_MAX + 44, sw - 48));
      const maxFigW = Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, maxCardW - 44);
      const rawPref = Number(figureWidthPref);
      const defaultFigW = Math.min(CARD_IMAGE_ONLY_WIDTH_DEFAULT, maxFigW);
      const figureWidth = Math.round(
        Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, Math.min(maxFigW, rawPref > 0 ? rawPref : defaultFigW)),
      );
      const cardWidth = Math.round(Math.max(minCardW, Math.min(maxCardW, Math.max(540, figureWidth + 44))));
      return {
        cardWidth,
        figureWidth: Math.min(figureWidth, Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, cardWidth - 44)),
        layoutMode: 'column',
        isImageOnly: true,
      };
    }
    const maxStageCardW = Math.max(minCardW, Math.min(920, sw - 64));
    const maxFigW = Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(CARD_FIGURE_WIDTH_MAX, maxStageCardW - 44));
    const rawPref = Number(figureWidthPref);
    const figureWidth = Math.round(
      Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(maxFigW, rawPref > 0 ? rawPref : CARD_FIGURE_WIDTH_DEFAULT)),
    );
    const desiredRowCardW = Math.max(minCardW, Math.min(Math.max(760, figureWidth + 452), maxStageCardW));
    const remainingTextW = desiredRowCardW - 32 - 16 - (figureWidth + 12);
    const canUseRow = figureWidth <= CARD_FIGURE_ROW_MAX && remainingTextW >= 290;
    const useRow = forceLayoutMode === 'row' ? remainingTextW >= 220 : (forceLayoutMode === 'column' ? false : canUseRow);
    if (useRow) {
      return {
        cardWidth: Math.round(desiredRowCardW),
        figureWidth,
        layoutMode: 'row',
        isImageOnly: false,
      };
    }
    const colCardW = Math.round(Math.max(minCardW, Math.min(Math.max(760, figureWidth + 52), maxStageCardW)));
    const clampedFigW = Math.round(Math.min(figureWidth, Math.max(CARD_FIGURE_WIDTH_MIN, colCardW - 44)));
    return {
      cardWidth: colCardW,
      figureWidth: clampedFigW,
      layoutMode: 'column',
      isImageOnly: false,
    };
  }

  function loadImageDimensions(src, timeoutMs = 450) {
    if (!src) return Promise.resolve({ width: 0, height: 0 });
    return new Promise((resolve) => {
      let settled = false;
      const done = (w, h) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ width: Number(w) || 0, height: Number(h) || 0 });
      };
      const timer = setTimeout(() => done(0, 0), timeoutMs);
      const img = new Image();
      img.onload = () => done(img.naturalWidth || img.width, img.naturalHeight || img.height);
      img.onerror = () => done(0, 0);
      img.src = src;
    });
  }

  function buildQuestionCardDomTree(question, maxCssWidth, validMedia, options = {}) {
    const content = (question && question.content) || {};
    const rawStem = String(content.stem || '').trim();
    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());

    const numText = question.number ? `第 ${question.number} 题` : (question.display_name || '题目');
    const rawType = String(question.question_type || '').toLowerCase();
    const typeLabel = String(question.question_type_label || '').trim();
    const showType = Boolean(typeLabel) && rawType !== 'other' && rawType !== 'unknown' && typeLabel.toLowerCase() !== 'other';
    const sourceText = String(question.source_filename || question.origin || '').trim();
    const isImageOnly = !rawStem && optKeys.length === 0 && validMedia.length > 0;
    const isLegacy = Boolean(options.legacy);
    const effectiveLayout = isImageOnly
      ? 'column'
      : (options.layoutMode === 'column' ? 'column' : 'row');
    const effectiveFigW = isLegacy
      ? 192
      : (Number(options.figureWidth) > 0
          ? Number(options.figureWidth)
          : (isImageOnly ? Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, maxCssWidth - 44) : CARD_FIGURE_WIDTH_DEFAULT));

    // 离屏构造与视觉完全一致的 HTML+KaTeX DOM 节点进行精确高度测量与 XHTML 序列化
    const xhtmlNs = 'http://www.w3.org/1999/xhtml';
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${maxCssWidth}px;pointer-events:none;z-index:-1;`;

    const card = document.createElementNS(xhtmlNs, 'div');
    card.setAttribute('xmlns', xhtmlNs);
    card.style.cssText = [
      'box-sizing:border-box',
      `width:${maxCssWidth}px`,
      'background:#ffffff',
      'border:1px solid #d5e0db',
      'border-left:4px solid #157a5e',
      'border-radius:12px',
      'overflow:hidden',
      'color:#161b22',
      'font-family:"HarmonyOS Sans SC","Noto Sans SC","Microsoft YaHei UI","PingFang SC",sans-serif',
    ].join(';');

    const head = document.createElementNS(xhtmlNs, 'div');
    head.style.cssText = [
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'gap:10px',
      'padding:8px 16px',
      'background:#f7faf8',
      'border-bottom:1px solid #e6ede9',
    ].join(';');

    const headLeft = document.createElementNS(xhtmlNs, 'div');
    headLeft.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';

    const numBadge = document.createElementNS(xhtmlNs, 'span');
    numBadge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:#ebf5f0;color:#0e5c47;font-size:11.5px;font-weight:700;white-space:nowrap;';
    numBadge.textContent = numText;
    headLeft.appendChild(numBadge);

    if (showType) {
      const typeBadge = document.createElementNS(xhtmlNs, 'span');
      typeBadge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;background:#eef2f1;color:#475569;font-size:11px;font-weight:500;white-space:nowrap;';
      typeBadge.textContent = typeLabel;
      headLeft.appendChild(typeBadge);
    } else if (isImageOnly) {
      const imgBadge = document.createElementNS(xhtmlNs, 'span');
      imgBadge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;background:#eef2f1;color:#475569;font-size:11px;font-weight:500;white-space:nowrap;';
      imgBadge.textContent = '原卷裁片';
      headLeft.appendChild(imgBadge);
    }

    head.appendChild(headLeft);
    if (sourceText) {
      const srcEl = document.createElementNS(xhtmlNs, 'span');
      srcEl.style.cssText = 'font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:240px;';
      srcEl.textContent = sourceText;
      head.appendChild(srcEl);
    }
    card.appendChild(head);

    const body = document.createElementNS(xhtmlNs, 'div');
    body.style.cssText = [
      'display:flex',
      effectiveLayout === 'column' ? 'flex-direction:column' : 'flex-direction:row',
      'align-items:flex-start',
      effectiveLayout === 'column' ? 'gap:12px' : 'gap:16px',
      'padding:13px 16px 15px',
    ].join(';');

    if (!isImageOnly) {
      const mainCol = document.createElementNS(xhtmlNs, 'div');
      mainCol.style.cssText = effectiveLayout === 'column' ? 'width:100%;min-width:0;' : 'flex:1;min-width:0;';

      const stemDiv = document.createElementNS(xhtmlNs, 'div');
      stemDiv.dataset.wbRegion = 'stem';
      stemDiv.style.cssText = 'font-size:15.5px;line-height:1.72;color:#161b22;word-break:break-word;';
      renderMathText(stemDiv, rawStem || '（暂无文字题干）');
      stemDiv.querySelectorAll('p').forEach((p, idx, arr) => {
        p.style.margin = idx === arr.length - 1 ? '0' : '0 0 6px 0';
      });
      mainCol.appendChild(stemDiv);

      if (optKeys.length > 0) {
        const maxOptLen = Math.max(...optKeys.map((k) => String(opts[k] || '').trim().length));
        const hasNewline = optKeys.some((k) => String(opts[k] || '').includes('\n'));
        let cols = 1;
        if (!hasNewline) {
          if (maxOptLen <= 10 && optKeys.length >= 3 && (validMedia.length === 0 || effectiveLayout === 'column')) cols = Math.min(4, optKeys.length);
          else if (maxOptLen <= 24 && optKeys.length >= 2) cols = 2;
        }
        const optGrid = document.createElementNS(xhtmlNs, 'div');
        optGrid.style.cssText = [
          'margin-top:9px',
          'display:grid',
          `grid-template-columns:repeat(${cols},minmax(0,1fr))`,
          'gap:5px 16px',
          'font-size:14.5px',
          'line-height:1.6',
          'color:#24303c',
        ].join(';');
        optKeys.forEach((key) => {
          const item = document.createElementNS(xhtmlNs, 'div');
          item.dataset.wbOptionKey = key;
          item.dataset.wbOptionText = String(opts[key] || '').trim().slice(0, 60);
          item.style.cssText = 'display:flex;align-items:baseline;gap:5px;min-width:0;';
          const kEl = document.createElementNS(xhtmlNs, 'span');
          kEl.style.cssText = 'font-weight:700;color:#0e5c47;flex-shrink:0;';
          kEl.textContent = `${key}.`;
          const vEl = document.createElementNS(xhtmlNs, 'span');
          vEl.style.cssText = 'min-width:0;word-break:break-word;';
          renderMathText(vEl, opts[key]);
          vEl.querySelectorAll('p').forEach((p) => {
            p.style.margin = '0';
          });
          item.append(kEl, vEl);
          optGrid.appendChild(item);
        });
        mainCol.appendChild(optGrid);
      }
      body.appendChild(mainCol);
    }

    if (validMedia.length > 0) {
      const figCol = document.createElementNS(xhtmlNs, 'div');
      const useTwoColGrid = effectiveLayout === 'column' && validMedia.length >= 2;
      if (useTwoColGrid) {
        figCol.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;width:100%;align-items:start;';
      } else if (effectiveLayout === 'column') {
        figCol.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;align-items:flex-start;gap:10px;width:100%;';
      } else {
        const colW = isLegacy ? 205 : Math.round(effectiveFigW + 12);
        figCol.style.cssText = `width:${colW}px;flex-shrink:0;display:flex;flex-direction:column;gap:8px;`;
      }
      const itemFigW = useTwoColGrid
        ? Math.max(140, Math.min(effectiveFigW, Math.floor((maxCssWidth - 44 - 16) / 2)))
        : effectiveFigW;
      validMedia.forEach((m, figIdx) => {
        const figBox = document.createElementNS(xhtmlNs, 'div');
        figBox.style.cssText = 'padding:5px;border:1px solid #e2e8f0;border-radius:8px;background:#ffffff;display:flex;align-items:center;justify-content:center;max-width:100%;box-sizing:border-box;';
        const maxFigH = isLegacy
          ? (isImageOnly ? 280 : 170)
          : (effectiveLayout === 'column'
              ? Math.round(itemFigW * (isImageOnly ? 1.35 : 1.05))
              : Math.round(itemFigW * 1.15));
        const dims = isLegacy
          ? {
              width: isImageOnly ? Math.min(maxCssWidth - 44, m.naturalWidth || 320) : Math.min(192, m.naturalWidth || 192),
              height: isImageOnly
                ? Math.min(280, m.naturalHeight || 200)
                : Math.min(170, m.naturalWidth && m.naturalHeight ? Math.round((Math.min(192, m.naturalWidth) * m.naturalHeight) / m.naturalWidth) : 120),
            }
          : computeFigureDisplayDimensions(m.naturalWidth, m.naturalHeight, itemFigW, maxFigH);
        if (m.dataUrl) {
          const imgEl = document.createElementNS(xhtmlNs, 'img');
          imgEl.dataset.wbFigureIdx = String(figIdx);
          imgEl.setAttribute('src', m.dataUrl);
          imgEl.setAttribute('alt', m.label || '');
          if (isLegacy) {
            imgEl.style.cssText = isImageOnly
              ? 'max-width:100%;max-height:280px;object-fit:contain;display:block;'
              : 'max-width:192px;max-height:170px;object-fit:contain;display:block;';
          } else {
            imgEl.style.cssText = `width:${dims.width}px;height:${dims.height}px;max-width:100%;object-fit:contain;display:block;`;
          }
          figBox.appendChild(imgEl);
        } else {
          const ph = document.createElementNS(xhtmlNs, 'div');
          ph.dataset.wbFigureIdx = String(figIdx);
          ph.style.cssText = `width:${dims.width}px;height:${dims.height}px;max-width:100%;`;
          figBox.appendChild(ph);
        }
        figCol.appendChild(figBox);
      });
      body.appendChild(figCol);
    }

    card.appendChild(body);
    host.appendChild(card);
    return { host, card };
  }

  async function ensureQuestionCardRegions({ force = false } = {}) {
    const q = state.board && state.board.question;
    if (!q) return [];
    const cardEl = findLiveQuestionCardElement();
    const labelMeta = cardEl && typeof cardEl.getAltText === 'function'
      ? parseQuestionCardLabel(cardEl.getAltText())
      : { isCard: false, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const mediaList = extractVisibleQuestionMedia(q);
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const isLegacyCard = Boolean(cardEl && !labelMeta.isCard);
    let targetWidth;
    let figureWidth;
    let layoutMode;
    if (labelMeta.isCard && labelMeta.cardWidth) {
      targetWidth = labelMeta.cardWidth;
      figureWidth = Number(labelMeta.figureWidth) || 0;
      layoutMode = labelMeta.layoutMode || (isImageOnly ? 'column' : 'row');
    } else if (isLegacyCard) {
      const legacyMaxCap = mediaList.length > 0 ? 760 : 700;
      const imgNatW = Number(cardEl?.image?.image?.width || 0);
      targetWidth = imgNatW >= 400 ? Math.round(imgNatW / 2) : Math.max(460, Math.min(legacyMaxCap, stageW - 88));
      figureWidth = mediaList.length > 0 ? 192 : 0;
      layoutMode = isImageOnly ? 'column' : 'row';
    } else {
      const layout = computeQuestionCardLayout(stageW, {
        hasDiagrams: mediaList.length > 0,
        isImageOnly,
        figureWidthPref: state.cardFigureWidth,
      });
      targetWidth = layout.cardWidth;
      figureWidth = layout.figureWidth;
      layoutMode = layout.layoutMode;
    }

    const qid = `${String(q.id || '')}|${targetWidth}|${figureWidth}|${layoutMode}|${isLegacyCard ? '1' : '0'}`;
    if (!force && state.questionCardRegions.length > 0 && state.questionCardRegionsQuestionId === qid) {
      return state.questionCardRegions;
    }
    const placeholders = await Promise.all(
      mediaList.map(async (m) => {
        const dims = await loadImageDimensions(m.url, 400);
        return { ...m, dataUrl: '', naturalWidth: dims.width, naturalHeight: dims.height };
      }),
    );
    const { host, card } = buildQuestionCardDomTree(q, targetWidth, placeholders, {
      figureWidth,
      layoutMode,
      legacy: isLegacyCard,
    });
    document.body.appendChild(host);
    try {
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height));
      state.questionCardRegions = extractCardRegionsFromDom(card, targetWidth, cardH);
      state.questionCardRegionsQuestionId = qid;
      state.activeCardLayout = { cardWidth: targetWidth, figureWidth, layoutMode, isImageOnly, legacy: isLegacyCard };
      if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
      if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
      return state.questionCardRegions;
    } finally {
      host.remove();
    }
  }

  async function renderQuestionCardImage(question, maxCssWidth = 680, options = {}) {
    const mediaList = extractVisibleQuestionMedia(question);
    const embeddedMedia = await Promise.all(
      mediaList.map(async (m) => {
        const dataUrl = await fetchAsDataUrl(m.url);
        const dims = dataUrl ? await loadImageDimensions(dataUrl, 800) : { width: 0, height: 0 };
        return {
          ...m,
          dataUrl,
          naturalWidth: dims.width,
          naturalHeight: dims.height,
        };
      }),
    );
    const validMedia = embeddedMedia.filter((m) => Boolean(m.dataUrl));
    const { host, card } = buildQuestionCardDomTree(question, maxCssWidth, validMedia, options);
    document.body.appendChild(host);

    try {
      const hasMath = Boolean(card.querySelector('.katex'));
      const [katexCss] = await Promise.all([
        hasMath ? getEmbeddedKatexCss() : Promise.resolve(''),
        // 等待内嵌图片尺寸稳定后再读取精确高度
        Promise.all(
          [...card.querySelectorAll('img')].map((imgEl) => (
            imgEl.complete ? Promise.resolve() : new Promise((res) => { imgEl.onload = res; imgEl.onerror = res; })
          )),
        ),
      ]);
      const cardW = maxCssWidth;
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height));
      const regions = extractCardRegionsFromDom(card, cardW, cardH);
      const serializer = new XMLSerializer();
      const cardXhtml = serializer.serializeToString(card);
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW}" height="${cardH}" viewBox="0 0 ${cardW} ${cardH}">
        <foreignObject width="100%" height="100%">
          <div xmlns="http://www.w3.org/1999/xhtml" style="margin:0;padding:0;">
            <style>${katexCss}\n${QB_TYPESET_CARD_CSS}</style>
            ${cardXhtml}
          </div>
        </foreignObject>
      </svg>`;
      const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
      const rasterImg = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('SVG foreignObject rasterize error'));
        el.src = svgUrl;
      });
      const dpr = Math.min(3, Math.max(2, Math.ceil(Number(window.devicePixelRatio) || 1)));
      const outCanvas = document.createElement('canvas');
      outCanvas.width = cardW * dpr;
      outCanvas.height = cardH * dpr;
      const outCtx = outCanvas.getContext('2d');
      outCtx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in outCtx) outCtx.imageSmoothingQuality = 'high';
      outCtx.scale(dpr, dpr);
      outCtx.drawImage(rasterImg, 0, 0, cardW, cardH);
      return { dataUrl: outCanvas.toDataURL('image/png'), logicalWidth: cardW, logicalHeight: cardH, regions };
    } catch (_) {
      const fb = await buildFallbackQuestionCardPng(question, maxCssWidth);
      return { ...fb, regions: [] };
    } finally {
      host.remove();
    }
  }

  async function insertImageUrlOntoCanvas(url, label = '插入题目配图', options = {}) {
    if (!state.editor || !window.jsdraw) return null;
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片加载失败'));
        el.src = url;
      });
      const cleanLabel = String(label || '白板图片').trim() || '白板图片';
      img.setAttribute('alt', cleanLabel);
      img.setAttribute('aria-label', cleanLabel);

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
      const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 700) : 700;
      const vpScale = typeof vp.getScaleFactor === 'function' ? Math.max(0.05, vp.getScaleFactor() || 1) : 1;
      const natW = Math.max(1, img.naturalWidth || img.width);
      const natH = Math.max(1, img.naturalHeight || img.height);

      let desiredScreenW = Number(options.targetScreenWidth) || 0;
      if (desiredScreenW <= 0) {
        const minComfortW = Math.min(420, Math.max(280, stageW * 0.42));
        const maxComfortW = Math.min(680, Math.max(360, stageW * 0.62));
        desiredScreenW = natW < 320 ? minComfortW : Math.min(maxComfortW, Math.max(minComfortW, natW));
      }
      const maxScreenH = Math.max(220, stageH * 0.62);
      let imgScaleScreen = desiredScreenW / natW;
      if (natH * imgScaleScreen > maxScreenH) {
        imgScaleScreen = maxScreenH / natH;
      }
      const canvasScale = Math.max(0.05, imgScaleScreen / vpScale);
      const dispWCanvas = natW * canvasScale;
      const dispHCanvas = natH * canvasScale;

      let topLeftCanvas;
      const cardBox = options.belowCard ? resolveQuestionCardBox() : null;
      if (cardBox) {
        const cx = cardBox.x + cardBox.w / 2;
        topLeftCanvas = jd.Vec2.of(cx - dispWCanvas / 2, cardBox.y + cardBox.h + 24);
      } else {
        const vis = vp.visibleRect;
        if (vis && Number.isFinite(vis.x) && Number.isFinite(vis.y)) {
          topLeftCanvas = jd.Vec2.of(
            vis.x + (vis.w - dispWCanvas) / 2,
            vis.y + Math.max(72 / vpScale, (vis.h - dispHCanvas) / 2),
          );
        } else {
          const centerScreen = jd.Vec2.of((stageW - dispWCanvas * vpScale) / 2, Math.max(88, (stageH - dispHCanvas * vpScale) / 2));
          topLeftCanvas = vp.screenToCanvas(centerScreen);
        }
      }

      const transform = jd.Mat33.translation(topLeftCanvas).rightMul(jd.Mat33.scaling2D(canvasScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      state.suppressStrokeTelemetry = true;
      try {
        state.editor.dispatch(jd.EditorImage.addComponent(comp, false));
      } finally {
        state.suppressStrokeTelemetry = false;
      }
      if (typeof selectCanvasImage === 'function') {
        selectCanvasImage(comp, { showPill: true, subtle: false, armedMove: false });
      }
      showToast('已贴入白板，拖四角可自由缩放，右键可拖动位置，直接落笔可画辅助线', 'success', 3200);
      return comp;
    } catch (err) {
      showToast(err.message || '图片贴入白板失败', 'error');
      return null;
    }
  }

  function resolveBoardFocusBox(cardBox, elementBoxes, stageW, stageH = 700) {
    const validCard =
      cardBox && Number.isFinite(cardBox.x) && Number.isFinite(cardBox.y) && cardBox.w > 0 && cardBox.h > 0
        ? cardBox
        : null;
    const boxes = Array.isArray(elementBoxes)
      ? elementBoxes.filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0)
      : [];
    if (boxes.length === 0) return validCard;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    boxes.forEach((b) => {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + Math.max(1, b.w));
      maxY = Math.max(maxY, b.y + Math.max(1, b.h));
    });
    const unionBox = {
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY),
    };
    if (!validCard) return unionBox;
    const sw = Math.max(320, Number(stageW) || 1000);
    const sh = Math.max(240, Number(stageH) || 700);
    // 若板面主笔迹紧贴题卡四周且总宽能被当前可用舞台容纳，连同题卡和周围笔迹一起居中展示；否则以题卡本身为居中锚点
    if (unionBox.w <= Math.max(validCard.w + 180, sw - 64) && unionBox.h <= sh * 1.45) {
      return {
        x: unionBox.x,
        y: Math.min(unionBox.y, validCard.y),
        w: unionBox.w,
        h: Math.max(validCard.h, unionBox.h),
      };
    }
    return validCard;
  }

  function computeStageCenteredViewportSpec(
    focusBox,
    currentView,
    stageSize,
    { mode = 'reflow', prevStageWidth = 0 } = {},
  ) {
    if (!focusBox || !Number.isFinite(focusBox.x) || !Number.isFinite(focusBox.y) || focusBox.w <= 0 || focusBox.h <= 0) {
      return null;
    }
    const stageW = Math.max(320, Number(stageSize?.width) || 1000);
    const stageH = Math.max(240, Number(stageSize?.height) || 700);
    const padX = stageW < 760 ? 18 : 32;
    const topClearance = 64;
    const rawFitScale = Math.min(1, Math.max(0.42, (stageW - padX * 2) / Math.max(1, focusBox.w)));
    const fitScale = rawFitScale >= 0.96 && focusBox.w <= stageW - 24 ? 1 : rawFitScale;

    const curScale = Number.isFinite(Number(currentView?.scale)) && Number(currentView.scale) > 0 ? Number(currentView.scale) : 1;
    const curTx = Number.isFinite(Number(currentView?.tx)) ? Number(currentView.tx) : 0;
    const curTy = Number.isFinite(Number(currentView?.ty)) ? Number(currentView.ty) : 0;
    const wasAutoScaled = Boolean(currentView?.wasAutoScaled);

    if (mode === 'initial') {
      const targetScale = fitScale;
      const desiredLeft = Math.round((stageW - focusBox.w * targetScale) / 2);
      const tx = Math.round(desiredLeft - focusBox.x * targetScale);
      const normalTopBand = Math.abs(targetScale - 1) < 0.01 && focusBox.y >= 56 && focusBox.y <= Math.max(120, stageH * 0.22);
      const ty = normalTopBand ? 0 : Math.round(topClearance - focusBox.y * targetScale);
      return { scale: targetScale, tx, ty, isAutoFit: targetScale < 0.995 };
    }

    const prevW = Number(prevStageWidth) > 0 ? Number(prevStageWidth) : stageW;
    const curLeft = curScale * focusBox.x + curTx;
    const curRight = curLeft + focusBox.w * curScale;
    const curTop = curScale * focusBox.y + curTy;
    const curBottom = curTop + focusBox.h * curScale;
    // 若用户已经把画布手动平移到远离题卡的位置，不强行拉回视野
    if (curRight < -48 || curLeft > prevW + 48 || curBottom < -140 || curTop > stageH + 140) {
      return null;
    }

    const isDefaultOrAutoZoom = wasAutoScaled || Math.abs(curScale - 1) <= 0.08;
    const targetScale = isDefaultOrAutoZoom ? fitScale : Math.min(curScale, fitScale);
    let tx;
    if (isDefaultOrAutoZoom || curScale > fitScale) {
      const desiredLeft = Math.round((stageW - focusBox.w * targetScale) / 2);
      tx = Math.round(desiredLeft - focusBox.x * targetScale);
    } else {
      const shiftedLeft = curLeft + (stageW - prevW) / 2;
      const maxLeft = Math.max(padX, stageW - padX - focusBox.w * targetScale);
      const clampedLeft = Math.max(padX, Math.min(maxLeft, shiftedLeft));
      tx = Math.round(clampedLeft - focusBox.x * targetScale);
    }
    const keepTop =
      Math.abs(targetScale - curScale) > 0.01 && curTop >= 48 && curTop <= 88
        ? topClearance
        : Math.round(curTop);
    const ty = Math.round(keepTop - focusBox.y * targetScale);
    return { scale: targetScale, tx, ty, isAutoFit: targetScale < 0.995 };
  }

  function readCurrentViewportState(vp) {
    if (!vp || !window.jsdraw?.Vec2) return { scale: 1, tx: 0, ty: 0 };
    const scale = typeof vp.getScaleFactor === 'function' ? Number(vp.getScaleFactor() || 1) : 1;
    const origin = vp.canvasToScreen(window.jsdraw.Vec2.of(0, 0));
    return {
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
      tx: origin && Number.isFinite(origin.x) ? origin.x : 0,
      ty: origin && Number.isFinite(origin.y) ? origin.y : 0,
    };
  }

  function applyViewportSpec(spec) {
    const editor = state.editor;
    if (!spec || !editor?.viewport || !window.jsdraw?.Mat33 || !window.jsdraw?.Vec2) return false;
    const jd = window.jsdraw;
    const cur = readCurrentViewportState(editor.viewport);
    if (
      Math.abs(cur.scale - spec.scale) < 0.002 &&
      Math.abs(cur.tx - spec.tx) < 1.5 &&
      Math.abs(cur.ty - spec.ty) < 1.5
    ) {
      return false;
    }
    const matrix = jd.Mat33.translation(jd.Vec2.of(spec.tx, spec.ty)).rightMul(jd.Mat33.scaling2D(spec.scale));
    editor.viewport.resetTransform(matrix);
    if (typeof editor.queueRerender === 'function') editor.queueRerender();
    state.lastAutoScale = spec.scale;
    return true;
  }

  function reframeBoardForStage({ mode = 'reflow', prevStageWidth = 0 } = {}) {
    const editor = state.editor;
    if (!editor?.image || !editor?.viewport) return false;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 700) : 700;
    const elements = typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : [];
    if (elements.length === 0) return false;

    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    const boxes = elements
      .map((el) => (el && typeof el.getBBox === 'function' ? el.getBBox() : null))
      .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0);

    const focusBox = resolveBoardFocusBox(cardBox, boxes, stageW, stageH);
    if (!focusBox) return false;

    if (mode === 'initial') {
      const unionMinX = Math.min(...boxes.map((b) => b.x));
      const unionMinY = Math.min(...boxes.map((b) => b.y));
      const unionMaxX = Math.max(...boxes.map((b) => b.x + Math.max(1, b.w)));
      const unionMaxY = Math.max(...boxes.map((b) => b.y + Math.max(1, b.h)));
      const refW = prevStageWidth > 0 ? prevStageWidth : stageW;
      const withinInitialRegion =
        unionMaxX > -100 && unionMinX < Math.max(refW, 1400) * 1.4 && unionMaxY > -100 && unionMinY < stageH * 2;
      if (!withinInitialRegion && !cardBox) {
        return false;
      }
    }

    const cur = readCurrentViewportState(editor.viewport);
    const wasAutoScaled = Math.abs(cur.scale - (state.lastAutoScale || 1)) < 0.015;
    const spec = computeStageCenteredViewportSpec(
      focusBox,
      { ...cur, wasAutoScaled },
      { width: stageW, height: stageH },
      { mode, prevStageWidth: prevStageWidth || state.lastStageWidth || stageW },
    );
    if (!spec) return false;
    state.lastStageWidth = stageW;
    return applyViewportSpec(spec);
  }

  async function placeQuestionCardOnCanvas({ auto = false, figureWidthOverride = null } = {}) {
    const q = state.board && state.board.question;
    if (!q || !state.editor || !window.jsdraw) return false;
    const token = state.autoPlaceToken;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const mediaList = extractVisibleQuestionMedia(q);
    const hasDiagrams = mediaList.length > 0;
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const prefFigW = Number(figureWidthOverride) > 0
      ? Number(figureWidthOverride)
      : (isImageOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : state.cardFigureWidth);
    const layout = computeQuestionCardLayout(stageW, {
      hasDiagrams,
      isImageOnly,
      figureWidthPref: prefFigW,
    });

    try {
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        layoutMode: layout.layoutMode,
      });
      if (!rendered || !rendered.dataUrl) return false;
      if (auto && (token !== state.autoPlaceToken || !state.editor || state.editor.image.getAllElements().length > 0)) {
        return false;
      }

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡图像装载失败'));
        el.src = rendered.dataUrl;
      });
      if (auto && (token !== state.autoPlaceToken || !state.editor || state.editor.image.getAllElements().length > 0)) {
        return false;
      }

      img.setAttribute('aria-label', formatQuestionCardLabel(layout));
      img.setAttribute('alt', formatQuestionCardLabel(layout));

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      // #70 Part 3: 异步渲染题卡期间右侧伴学侧栏可能刚展开，重新读取实时舞台宽度以确保严格居中
      const liveStageW = els.canvasStage ? (els.canvasStage.clientWidth || stageW) : stageW;
      const leftScreen = Math.max(24, Math.round((liveStageW - rendered.logicalWidth) / 2));
      const topScreen = 64;
      const worldTopLeft = vp.screenToCanvas(jd.Vec2.of(leftScreen, topScreen));
      const vpScale = typeof vp.getScaleFactor === 'function' ? (vp.getScaleFactor() || 1) : 1;
      const imgScale = rendered.logicalWidth / (Math.max(1, img.naturalWidth || img.width) * vpScale);
      const transform = jd.Mat33.translation(worldTopLeft).rightMul(jd.Mat33.scaling2D(imgScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      const addCmd = state.editor.image.addElement(comp);
      state.questionCardElement = comp;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0`;
      state.activeCardLayout = { ...layout, legacy: false };
      state.lastStageWidth = liveStageW;
      state.lastAutoScale = vpScale;

      if (auto) {
        state.suppressCommandEvents = true;
        try {
          state.editor.dispatchNoAnnounce(addCmd, false);
        } finally {
          state.suppressCommandEvents = false;
        }
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
        if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
        // 延迟 500ms 静默落盘初始题卡，避免刚打开/重开白板瞬间做 2x PNG 合成阻塞主线程导致卡顿
        clearTimeout(state.autoPlaceSaveTimer);
        const expectedBoardId = state.board?.id || '';
        state.autoPlaceSaveTimer = setTimeout(() => {
          state.autoPlaceSaveTimer = null;
          if (!state.board || state.board.id !== expectedBoardId || state.autoPlaceToken !== token) return;
          void saveCurrentBoard({ silent: true, markQuestionPlaced: true });
        }, 500);
      } else {
        state.suppressStrokeTelemetry = true;
        try {
          state.editor.dispatch(addCmd);
        } finally {
          state.suppressStrokeTelemetry = false;
        }
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
        if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
        showToast('已将题卡贴入当前视野顶部，可用钢笔批注或拖动配图右下角调大小', 'success');
      }
      return true;
    } catch (err) {
      if (!auto) showToast(err.message || '题卡贴入白板失败', 'error');
      return false;
    }
  }

  async function resizeQuestionCardFigure(targetFigureWidth, { persist = true, silent = false } = {}) {
    const q = state.board && state.board.question;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!q || !editor?.image || !editor?.viewport || !jd) return false;
    const mediaList = extractVisibleQuestionMedia(q);
    if (mediaList.length === 0) return false;
    const oldCard = findLiveQuestionCardElement();
    if (!oldCard) {
      return placeQuestionCardOnCanvas({ auto: false, figureWidthOverride: targetFigureWidth });
    }
    if (state.cardResizing) {
      state.pendingCardFigureWidth = { targetFigureWidth, persist, silent };
      return false;
    }

    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const layout = computeQuestionCardLayout(stageW, {
      hasDiagrams: true,
      isImageOnly,
      figureWidthPref: targetFigureWidth,
    });
    const oldMeta = typeof oldCard.getAltText === 'function' ? parseQuestionCardLabel(oldCard.getAltText()) : { isCard: false };
    if (
      oldMeta.isCard &&
      Number(oldMeta.figureWidth) === layout.figureWidth &&
      Number(oldMeta.cardWidth) === layout.cardWidth &&
      oldMeta.layoutMode === layout.layoutMode
    ) {
      if (!silent) showToast(`当前配图已是 ${layout.figureWidth}px`, 'info', 1400);
      return true;
    }

    const oldBox = safeElementBBox(oldCard);
    if (!oldBox || oldBox.w <= 0 || oldBox.h <= 0) return false;
    const oldNatW = Number(oldCard?.image?.image?.width || 0);
    const oldLogicalW = oldMeta.cardWidth || (oldNatW >= 400 ? oldNatW / 2 : oldBox.w);
    const canvasPerCss = Math.max(0.25, Math.min(4, oldBox.w / Math.max(1, oldLogicalW)));
    const oldZ = typeof oldCard.getZIndex === 'function' ? oldCard.getZIndex() : 0;

    state.cardResizing = true;
    try {
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        layoutMode: layout.layoutMode,
      });
      if (!rendered || !rendered.dataUrl) return false;
      const liveElems = editor.image.getAllElements?.() || [];
      if (!liveElems.includes(oldCard)) return false;

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡图像重绘失败'));
        el.src = rendered.dataUrl;
      });
      const cardLabel = formatQuestionCardLabel(layout);
      img.setAttribute('aria-label', cardLabel);
      img.setAttribute('alt', cardLabel);

      const newCanvasW = rendered.logicalWidth * canvasPerCss;
      const imgScale = newCanvasW / Math.max(1, img.naturalWidth || img.width);
      const transform = jd.Mat33.translation(jd.Vec2.of(oldBox.x, oldBox.y)).rightMul(jd.Mat33.scaling2D(imgScale));
      const newComp = await jd.ImageComponent.fromImage(img, transform);
      const cmds = [
        new jd.Erase([oldCard]),
        jd.EditorImage.addComponent(newComp, false),
      ];
      if (typeof newComp.setZIndex === 'function') {
        cmds.push(newComp.setZIndex(oldZ));
      } else {
        newComp.zIndex = oldZ;
      }

      state.questionCardElement = newComp;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0`;
      state.activeCardLayout = { ...layout, legacy: false };
      if (!isImageOnly && persist) {
        state.cardFigureWidth = layout.figureWidth;
        writePref(STORAGE_KEYS.cardFigureWidth, layout.figureWidth);
      }

      state.suppressStrokeTelemetry = true;
      try {
        editor.dispatch(jd.uniteCommands(cmds));
      } finally {
        state.suppressStrokeTelemetry = false;
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncCardFigureOverlay();
      syncPopoverFigureSizeUI();
      if (!silent) {
        const modeHint = !isImageOnly && layout.layoutMode === 'column' ? ' · 下方大图模式' : '';
        showToast(`配图已调整为 ${layout.figureWidth}px${modeHint}（Ctrl+Z 可还原）`, 'info', 1800);
      }
      return true;
    } catch (err) {
      if (!silent) showToast(err.message || '调整题卡配图大小失败', 'error');
      return false;
    } finally {
      state.cardResizing = false;
      const queued = state.pendingCardFigureWidth;
      if (queued) {
        state.pendingCardFigureWidth = null;
        void resizeQuestionCardFigure(queued.targetFigureWidth, {
          persist: queued.persist,
          silent: queued.silent,
        });
      }
    }
  }

  // ------------------------- 照片 / 配图自由缩放与拖动交互 -------------------------

  function computeCornerResizeTransformSpec(origBBox, handle, pointerCanvas, { minDim = 36, maxDim = 3600 } = {}) {
    if (!origBBox || origBBox.w <= 0 || origBBox.h <= 0 || !pointerCanvas) return null;
    const h = String(handle || 'se');
    const signX = h === 'se' || h === 'ne' ? 1 : -1;
    const signY = h === 'se' || h === 'sw' ? 1 : -1;
    const anchor = {
      x: signX > 0 ? origBBox.x : origBBox.x + origBBox.w,
      y: signY > 0 ? origBBox.y : origBBox.y + origBBox.h,
    };
    const rawW = (Number(pointerCanvas.x) - anchor.x) * signX;
    const rawH = (Number(pointerCanvas.y) - anchor.y) * signY;
    const sx = rawW / Math.max(1, origBBox.w);
    const sy = rawH / Math.max(1, origBBox.h);
    let factor = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
    if (!Number.isFinite(factor)) factor = 1;
    const minSide = Math.max(1, Math.min(origBBox.w, origBBox.h));
    const maxSide = Math.max(1, Math.max(origBBox.w, origBBox.h));
    const minFactor = Math.max(0.08, minDim / minSide);
    const maxFactor = Math.min(12, maxDim / maxSide);
    factor = Math.max(minFactor, Math.min(maxFactor, factor));
    const nextW = origBBox.w * factor;
    const nextH = origBBox.h * factor;
    return {
      anchor,
      factor,
      nextBox: {
        x: signX > 0 ? anchor.x : anchor.x - nextW,
        y: signY > 0 ? anchor.y : anchor.y - nextH,
        w: nextW,
        h: nextH,
      },
    };
  }

  function getRenderAreaStageOffset() {
    if (!els.canvasStage || !els.canvasHost) return { dx: 0, dy: 0 };
    const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
    if (!renderArea) return { dx: 0, dy: 0 };
    const rRect = renderArea.getBoundingClientRect();
    const sRect = els.canvasStage.getBoundingClientRect();
    return { dx: rRect.left - sRect.left, dy: rRect.top - sRect.top };
  }

  function canvasBoxToStageRect(box) {
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!box || !vp || !jd?.Vec2 || box.w <= 0 || box.h <= 0) return null;
    const off = getRenderAreaStageOffset();
    const corners = [
      vp.canvasToScreen(jd.Vec2.of(box.x, box.y)),
      vp.canvasToScreen(jd.Vec2.of(box.x + box.w, box.y)),
      vp.canvasToScreen(jd.Vec2.of(box.x, box.y + box.h)),
      vp.canvasToScreen(jd.Vec2.of(box.x + box.w, box.y + box.h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (!corners.length) return null;
    const minX = Math.min(...corners.map((p) => p.x)) + off.dx;
    const minY = Math.min(...corners.map((p) => p.y)) + off.dy;
    const maxX = Math.max(...corners.map((p) => p.x)) + off.dx;
    const maxY = Math.max(...corners.map((p) => p.y)) + off.dy;
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  function getCardFigureScreenMetrics() {
    const q = state.board && state.board.question;
    if (!q || !state.editor?.viewport) return null;
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl) return null;
    const cardBox = safeElementBBox(cardEl);
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const figRegions = (Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [])
      .filter((r) => r && r.kind === 'figure' && r.rw > 0 && r.rh > 0);
    if (!figRegions.length) return null;

    let minRx = Infinity;
    let minRy = Infinity;
    let maxRx = -Infinity;
    let maxRy = -Infinity;
    const perFigStage = [];
    figRegions.forEach((r, idx) => {
      minRx = Math.min(minRx, r.rx);
      minRy = Math.min(minRy, r.ry);
      maxRx = Math.max(maxRx, r.rx + r.rw);
      maxRy = Math.max(maxRy, r.ry + r.rh);
      const cBox = {
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(4, r.rw * cardBox.w),
        h: Math.max(4, r.rh * cardBox.h),
      };
      const sBox = canvasBoxToStageRect(cBox);
      if (sBox) perFigStage.push({ index: Number(r.index ?? idx), stageRect: sBox, canvasBox: cBox });
    });
    const unionCanvas = {
      x: cardBox.x + minRx * cardBox.w,
      y: cardBox.y + minRy * cardBox.h,
      w: Math.max(4, (maxRx - minRx) * cardBox.w),
      h: Math.max(4, (maxRy - minRy) * cardBox.h),
    };
    const figScreen = canvasBoxToStageRect(unionCanvas);
    if (!figScreen) return null;

    const labelMeta = typeof cardEl.getAltText === 'function' ? parseQuestionCardLabel(cardEl.getAltText()) : { isCard: false };
    const isImageOnly = isImageOnlyQuestion(q);
    const figureWidth = labelMeta.isCard && Number(labelMeta.figureWidth) > 0
      ? Math.round(labelMeta.figureWidth)
      : (state.activeCardLayout?.figureWidth > 0 ? Math.round(state.activeCardLayout.figureWidth) : (isImageOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : 192));
    const layoutMode = labelMeta.isCard && labelMeta.layoutMode
      ? labelMeta.layoutMode
      : (state.activeCardLayout?.layoutMode || (isImageOnly ? 'column' : 'row'));

    return {
      cardEl,
      cardBox,
      figCanvas: unionCanvas,
      figScreen,
      perFigStage,
      figureWidth,
      layoutMode,
      isImageOnly,
    };
  }

  function findCardFigureAtStagePoint(stagePt) {
    if (!stagePt) return null;
    const metrics = getCardFigureScreenMetrics();
    if (!metrics) return null;
    for (let i = 0; i < metrics.perFigStage.length; i += 1) {
      const r = metrics.perFigStage[i].stageRect;
      if (
        stagePt.x >= r.x - 6 &&
        stagePt.x <= r.x + r.w + 6 &&
        stagePt.y >= r.y - 6 &&
        stagePt.y <= r.y + r.h + 6
      ) {
        return { ...metrics, hitFigureIdx: metrics.perFigStage[i].index };
      }
    }
    const u = metrics.figScreen;
    if (
      stagePt.x >= u.x - 6 &&
      stagePt.x <= u.x + u.w + 6 &&
      stagePt.y >= u.y - 6 &&
      stagePt.y <= u.y + u.h + 6
    ) {
      return { ...metrics, hitFigureIdx: 0 };
    }
    return null;
  }

  function findStandaloneImageAtScreenPoint(screenPt) {
    if (!screenPt || !state.editor?.image || !state.editor?.viewport) return null;
    const vp = state.editor.viewport;
    const elems = state.editor.image.getAllElements?.() || [];
    for (let i = elems.length - 1; i >= 0; i -= 1) {
      const el = elems[i];
      if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) continue;
      const r = elementToScreenRect(el, vp);
      if (!r) continue;
      if (
        screenPt.x >= r.x - 4 &&
        screenPt.x <= r.x + r.w + 4 &&
        screenPt.y >= r.y - 4 &&
        screenPt.y <= r.y + r.h + 4
      ) {
        return el;
      }
    }
    return null;
  }

  function findAnyCanvasImageAtScreenPoint(screenPt) {
    if (!screenPt || !state.editor?.image || !state.editor?.viewport) return null;
    const vp = state.editor.viewport;
    const elems = state.editor.image.getAllElements?.() || [];
    for (let i = elems.length - 1; i >= 0; i -= 1) {
      const el = elems[i];
      if (!el || !isCanvasImageComponent(el)) continue;
      const r = elementToScreenRect(el, vp);
      if (!r) continue;
      if (
        screenPt.x >= r.x &&
        screenPt.x <= r.x + r.w &&
        screenPt.y >= r.y &&
        screenPt.y <= r.y + r.h
      ) {
        return el;
      }
    }
    return null;
  }

  function hideCardFigBar() {
    state.cardFigBarOpen = false;
    if (els.cardFigBar) els.cardFigBar.hidden = true;
    if (els.cardFigHandle) els.cardFigHandle.classList.remove('is-active');
  }

  function openCardFigBar(figureIdx = 0) {
    state.cardFigBarOpen = true;
    state.cardFigBarFigureIdx = Math.max(0, Number(figureIdx) || 0);
    clearCanvasImageOverlay();
    hideSnapPill();
    syncCardFigureOverlay();
  }

  function syncCardFigureOverlay() {
    if (!els.cardFigHandle || !els.canvasStage) return;
    if (
      state.activeTool === 'select' ||
      state.cardFigDrag?.active ||
      state.imageDrag?.active ||
      state.shapeDrag?.active
    ) {
      els.cardFigHandle.hidden = true;
      if (els.cardFigBar) els.cardFigBar.hidden = true;
      return;
    }
    const metrics = getCardFigureScreenMetrics();
    if (!metrics) {
      els.cardFigHandle.hidden = true;
      hideCardFigBar();
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const r = metrics.figScreen;
    const hx = r.x + r.w;
    const hy = r.y + r.h;
    const visible = hx >= 20 && hx <= stageW - 10 && hy >= 58 && hy <= stageH - 12 && r.w >= 28 && r.h >= 24;
    if (!visible) {
      els.cardFigHandle.hidden = true;
      if (els.cardFigBar) els.cardFigBar.hidden = true;
      return;
    }
    els.cardFigHandle.style.left = `${Math.round(hx)}px`;
    els.cardFigHandle.style.top = `${Math.round(hy)}px`;
    els.cardFigHandle.hidden = false;
    els.cardFigHandle.classList.toggle('is-active', Boolean(state.cardFigBarOpen));

    if (els.cardFigBar) {
      if (!state.cardFigBarOpen) {
        els.cardFigBar.hidden = true;
      } else {
        if (els.cardFigSizeLabel) els.cardFigSizeLabel.textContent = `${metrics.figureWidth}px`;
        if (els.cardFigPresetBtn) {
          const isBig = metrics.isImageOnly ? metrics.figureWidth >= 620 : metrics.figureWidth >= 420;
          els.cardFigPresetBtn.textContent = isBig ? '紧凑' : '大图';
          els.cardFigPresetBtn.classList.toggle('is-active', isBig);
        }
        const barHalfW = 148;
        const left = Math.max(barHalfW, Math.min(stageW - barHalfW, r.x + r.w / 2));
        const preferBelow = r.y + r.h + 14;
        const showBelow = preferBelow + 38 <= stageH || r.y - 10 < 92;
        const top = showBelow ? Math.min(stageH - 42, preferBelow) : (r.y - 10);
        els.cardFigBar.style.left = `${Math.round(left)}px`;
        els.cardFigBar.style.top = `${Math.round(top)}px`;
        els.cardFigBar.classList.toggle('is-below', showBelow);
        els.cardFigBar.hidden = false;
      }
    }
  }

  function syncPopoverFigureSizeUI() {
    if (!els.popoverFigSizeRow || !els.popoverFigSizeSeg) return;
    const q = state.board && state.board.question;
    const hasMedia = Boolean(q && extractVisibleQuestionMedia(q).length > 0);
    els.popoverFigSizeRow.hidden = !hasMedia;
    if (!hasMedia) return;
    const curW = state.activeCardLayout?.figureWidth || state.cardFigureWidth || CARD_FIGURE_WIDTH_DEFAULT;
    let bestBtn = null;
    let bestDiff = Infinity;
    els.popoverFigSizeSeg.querySelectorAll('button[data-card-fig-preset]').forEach((btn) => {
      const v = Number(btn.dataset.cardFigPreset) || 280;
      const diff = Math.abs(v - curW);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestBtn = btn;
      }
      btn.classList.remove('is-active');
    });
    if (bestBtn) bestBtn.classList.add('is-active');
  }

  function clearCanvasImageOverlay() {
    state.activeImageOverlay = null;
    if (els.imageFrame) {
      els.imageFrame.hidden = true;
      els.imageFrame.classList.remove('is-subtle', 'is-armed-move');
    }
    if (els.imagePill) els.imagePill.hidden = true;
    if (!getActiveMovableShapeEntry()) setShapeMoveHover(false);
  }

  function selectCanvasImage(el, { showPill = true, subtle = false, armedMove = false } = {}) {
    if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) {
      clearCanvasImageOverlay();
      return;
    }
    state.activeImageOverlay = {
      element: el,
      showPill: Boolean(showPill),
      subtle: Boolean(subtle),
      armedMove: Boolean(armedMove),
    };
    if (showPill) {
      hideCardFigBar();
      hideSnapPill();
    }
    syncCanvasImageOverlay();
  }

  function syncCanvasImageOverlay() {
    if (!els.imageFrame || !els.imagePill || !els.canvasStage) return;
    const overlay = state.activeImageOverlay;
    if (
      !overlay?.element ||
      state.activeTool === 'select' ||
      state.imageDrag?.active ||
      state.cardFigDrag?.active ||
      state.shapeDrag?.active
    ) {
      els.imageFrame.hidden = true;
      els.imagePill.hidden = true;
      return;
    }
    const elems = state.editor?.image?.getAllElements?.() || [];
    if (!elems.includes(overlay.element)) {
      clearCanvasImageOverlay();
      return;
    }
    const box = safeElementBBox(overlay.element);
    const rect = box ? canvasBoxToStageRect(box) : null;
    if (!rect || rect.w < 12 || rect.h < 12) {
      els.imageFrame.hidden = true;
      els.imagePill.hidden = true;
      return;
    }
    els.imageFrame.style.left = `${Math.round(rect.x)}px`;
    els.imageFrame.style.top = `${Math.round(rect.y)}px`;
    els.imageFrame.style.width = `${Math.round(rect.w)}px`;
    els.imageFrame.style.height = `${Math.round(rect.h)}px`;
    els.imageFrame.classList.toggle('is-subtle', Boolean(overlay.subtle && !overlay.showPill));
    els.imageFrame.classList.toggle('is-armed-move', Boolean(overlay.armedMove));
    els.imageFrame.hidden = false;

    if (!overlay.showPill) {
      els.imagePill.hidden = true;
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    if (els.imageSizeLabel) els.imageSizeLabel.textContent = `${Math.round(box.w)}px`;
    const moveBtn = els.imagePill.querySelector('button[data-img-action="move"]');
    if (moveBtn) moveBtn.classList.toggle('is-active', Boolean(overlay.armedMove));
    const barHalfW = 136;
    const left = Math.max(barHalfW, Math.min(stageW - barHalfW, rect.x + rect.w / 2));
    const preferAbove = rect.y - 12;
    const showBelow = preferAbove < 92;
    const top = showBelow ? Math.min(stageH - 42, rect.y + rect.h + 12) : preferAbove;
    els.imagePill.style.left = `${Math.round(left)}px`;
    els.imagePill.style.top = `${Math.round(top)}px`;
    els.imagePill.classList.toggle('is-below', showBelow);
    els.imagePill.hidden = false;
  }

  function syncPhotoOverlays() {
    syncCardFigureOverlay();
    syncCanvasImageOverlay();
  }

  function syncQuestionCardReference() {
    const editor = state.editor;
    if (!editor?.image || typeof editor.image.getAllElements !== 'function') return;
    const elems = editor.image.getAllElements();
    if (state.questionCardElement && elems.includes(state.questionCardElement)) return;
    state.questionCardElement = null;
    const found = findLiveQuestionCardElement(elems);
    if (found) {
      state.questionCardRegionsQuestionId = '';
      void ensureQuestionCardRegions({ force: true });
    } else {
      state.questionCardRegions = [];
      state.questionCardRegionsQuestionId = '';
      state.activeCardLayout = null;
      syncCardFigureOverlay();
    }
  }

  function detachCardFigureToCanvas(figureIdx = 0) {
    const q = state.board && state.board.question;
    if (!q) return;
    const media = extractVisibleQuestionMedia(q);
    if (!media.length) return;
    const target = media[Math.min(Math.max(0, Number(figureIdx) || 0), media.length - 1)];
    if (!target || !target.url) return;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    hideCardFigBar();
    void insertImageUrlOntoCanvas(target.url, target.label || '题目配图', {
      belowCard: true,
      targetScreenWidth: Math.min(540, Math.max(380, Math.round(stageW * 0.5))),
    });
  }

  function scaleCanvasImageElement(el, factor) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!el || !editor || !jd?.Mat33 || !jd?.Vec2) return false;
    const elems = editor.image?.getAllElements?.() || [];
    if (!elems.includes(el)) return false;
    const box = safeElementBBox(el);
    if (!box || box.w <= 0 || box.h <= 0) return false;
    const nextW = box.w * factor;
    const nextH = box.h * factor;
    if (Math.min(nextW, nextH) < 36 || Math.max(nextW, nextH) > 3600) {
      showToast(factor > 1 ? '图片已放大到上限' : '图片已缩小到下限', 'info', 1400);
      return false;
    }
    const center = jd.Vec2.of(box.x + box.w / 2, box.y + box.h / 2);
    const mat = jd.Mat33.scaling2D(factor, center);
    const origZ = typeof el.getZIndex === 'function' ? el.getZIndex() : 0;
    const cmd = typeof el.setZIndexAndTransformBy === 'function'
      ? el.setZIndexAndTransformBy(mat, origZ, origZ)
      : el.transformBy(mat);
    state.suppressStrokeTelemetry = true;
    try {
      editor.dispatch(cmd);
    } finally {
      state.suppressStrokeTelemetry = false;
    }
    syncCanvasImageOverlay();
    return true;
  }

  function resetCanvasImageSize(el) {
    const box = safeElementBBox(el);
    if (!box || box.w <= 0) return false;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const vpScale = state.editor?.viewport?.getScaleFactor ? Math.max(0.25, state.editor.viewport.getScaleFactor()) : 1;
    const natW = Number(el?.image?.image?.width || 440);
    const targetScreenW = Math.min(520, Math.max(360, Math.min(natW, stageW * 0.48)));
    const targetCanvasW = targetScreenW / vpScale;
    const factor = targetCanvasW / box.w;
    if (Math.abs(factor - 1) < 0.02) return true;
    return scaleCanvasImageElement(el, factor);
  }

  function resetImageDragState() {
    state.imageDrag = {
      active: false,
      kind: null,
      mode: null,
      handle: null,
      element: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      origBBox: null,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: null,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    };
  }

  function restoreDetachedImageDrag(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !drag.element || !editor?.image) return;
    drag.detached = false;
    const el = drag.element;
    const alreadyIn = typeof editor.image.findParent === 'function'
      ? Boolean(editor.image.findParent(el))
      : (editor.image.getAllElements?.() || []).includes(el);
    if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
      editor.image.addComponentDirectly(el);
    }
  }

  function renderImageDragWetInk(drag) {
    const editor = state.editor;
    if (!drag?.element || !drag.currentMat || !editor?.display?.getWetInkRenderer || !editor?.viewport) return;
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    wet.pushTransform(drag.currentMat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(drag.currentMat.inverse())
        : vis;
      drag.element.render(wet, clip);
    } finally {
      wet.popTransform();
    }
  }

  function hidePhotoResizePreview() {
    if (els.photoResizePreview) els.photoResizePreview.hidden = true;
  }

  function showPhotoResizePreview(stageRect, badgeText) {
    if (!els.photoResizePreview || !stageRect) return;
    els.photoResizePreview.style.left = `${Math.round(stageRect.x)}px`;
    els.photoResizePreview.style.top = `${Math.round(stageRect.y)}px`;
    els.photoResizePreview.style.width = `${Math.max(16, Math.round(stageRect.w))}px`;
    els.photoResizePreview.style.height = `${Math.max(16, Math.round(stageRect.h))}px`;
    if (els.photoResizeBadge) els.photoResizeBadge.textContent = String(badgeText || '');
    els.photoResizePreview.hidden = false;
  }

  function cancelImageDrag() {
    const drag = state.imageDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedImageDrag(drag);
    resetImageDragState();
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    hidePhotoResizePreview();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');
    syncPhotoOverlays();
  }

  function cancelCardFigDrag() {
    if (!state.cardFigDrag?.active) return;
    state.cardFigDrag.active = false;
    state.cardFigDrag.pointerId = null;
    state.cardFigDrag.moved = false;
    hidePhotoResizePreview();
    syncCardFigureOverlay();
  }

  function cancelPhotoManipulations() {
    cancelCardFigDrag();
    cancelImageDrag();
  }

  function beginImageMoveDrag(evt, el, { mode = 'right', fromPill = false, fromArmedMove = false } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !el || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    cancelPhotoManipulations();
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    const origBBox = safeElementBBox(el);
    if (!screenPt || !origBBox) return false;
    const startCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    state.imageDrag = {
      active: true,
      kind: 'move',
      mode,
      handle: null,
      element: el,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: { x: startCanvas.x, y: startCanvas.y },
      origBBox,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: Boolean(fromPill),
      wasFromArmedMove: Boolean(fromArmedMove),
    };
    return true;
  }

  function beginImageResizeDrag(evt, el, handle) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !el || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    cancelPhotoManipulations();
    const origBBox = safeElementBBox(el);
    if (!origBBox || origBBox.w <= 0 || origBBox.h <= 0) return false;
    state.imageDrag = {
      active: true,
      kind: 'resize',
      mode: 'handle',
      handle: String(handle || 'se'),
      element: el,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: null,
      origBBox,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    };
    return true;
  }

  function updateImageDrag(evt) {
    const drag = state.imageDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    const thresholdPx = drag.mode === 'right' ? 5 : 2;
    if (!drag.moved) {
      if (moveDistPx < thresholdPx) return true;
      drag.moved = true;
      if (drag.mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      if (els.imageFrame) els.imageFrame.hidden = true;
      if (els.imagePill) els.imagePill.hidden = true;
      hideCardFigBar();
      hideSnapPill();
      if (els.canvasStage && drag.kind === 'move') els.canvasStage.classList.add('is-dragging-shape');
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.element) {
        editor.image.removeElementDirectly(drag.element);
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.imageDrag === drag && drag.active && drag.moved) {
            renderImageDragWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));

    if (drag.kind === 'move') {
      let dx = curCanvas.x - drag.startCanvas.x;
      let dy = curCanvas.y - drag.startCanvas.y;
      if (state.keyHold.shift) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      drag.dxCanvas = dx;
      drag.dyCanvas = dy;
      drag.currentMat = jd.Mat33.translation(jd.Vec2.of(dx, dy));
      if (drag.mode === 'right') state.suppressContextMenuUntil = Date.now() + 700;
      renderImageDragWetInk(drag);
      return true;
    }

    if (drag.kind === 'resize') {
      const spec = computeCornerResizeTransformSpec(drag.origBBox, drag.handle, { x: curCanvas.x, y: curCanvas.y });
      if (!spec) return true;
      drag.scaleFactor = spec.factor;
      drag.currentMat = jd.Mat33.scaling2D(spec.factor, jd.Vec2.of(spec.anchor.x, spec.anchor.y));
      renderImageDragWetInk(drag);
      const previewRect = canvasBoxToStageRect(spec.nextBox);
      if (previewRect) {
        showPhotoResizePreview(
          previewRect,
          `${Math.round(spec.nextBox.w)} × ${Math.round(spec.nextBox.h)}`,
        );
      }
      return true;
    }
    return true;
  }

  function finishImageDrag(evt) {
    const drag = state.imageDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;
    const { element, kind, mode, moved, currentMat, dxCanvas, dyCanvas, scaleFactor, wasFromArmedMove } = drag;
    restoreDetachedImageDrag(drag);
    resetImageDragState();
    editor?.clearWetInk?.();
    hidePhotoResizePreview();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');

    if (moved && element && currentMat) {
      state.suppressPhotoOutsideClickUntil = Date.now() + 280;
      if (mode === 'right') state.suppressContextMenuUntil = Date.now() + 700;
      const changed = kind === 'move' ? Math.hypot(dxCanvas, dyCanvas) > 1e-3 : Math.abs(scaleFactor - 1) > 1e-3;
      if (changed) {
        const origZ = typeof element.getZIndex === 'function' ? element.getZIndex() : 0;
        const cmd = typeof element.setZIndexAndTransformBy === 'function'
          ? element.setZIndexAndTransformBy(currentMat, origZ, origZ)
          : element.transformBy(currentMat);
        state.suppressStrokeTelemetry = true;
        try {
          editor.dispatch(cmd);
        } finally {
          state.suppressStrokeTelemetry = false;
        }
      } else {
        editor?.queueRerender?.();
      }
      selectCanvasImage(element, { showPill: true, subtle: false, armedMove: false });
      return true;
    }

    if (kind === 'move' && mode === 'left' && wasFromArmedMove && element) {
      selectCanvasImage(element, { showPill: true, subtle: false, armedMove: true });
    } else if (element && state.activeImageOverlay?.element === element) {
      syncCanvasImageOverlay();
    }
    return true;
  }

  function setupPhotoResizeInteractions() {
    if (els.cardFigHandle) {
      els.cardFigHandle.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0) return;
        evt.preventDefault();
        evt.stopPropagation();
        const metrics = getCardFigureScreenMetrics();
        if (!metrics) return;
        const vpScale = state.editor?.viewport?.getScaleFactor ? Math.max(0.25, state.editor.viewport.getScaleFactor()) : 1;
        const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
        const maxW = metrics.isImageOnly
          ? Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, Math.min(CARD_IMAGE_ONLY_WIDTH_MAX, stageW - 92))
          : Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(CARD_FIGURE_WIDTH_MAX, stageW - 108));
        const minW = metrics.isImageOnly ? CARD_IMAGE_ONLY_WIDTH_MIN : CARD_FIGURE_WIDTH_MIN;
        const aspect = metrics.figScreen.w / Math.max(1, metrics.figScreen.h);
        state.cardFigDrag = {
          active: true,
          pointerId: evt.pointerId,
          startClientX: evt.clientX,
          startClientY: evt.clientY,
          startFigW: metrics.figureWidth,
          targetFigW: metrics.figureWidth,
          startFigScreen: { ...metrics.figScreen },
          vpScale,
          aspect: Math.max(0.45, Math.min(3.2, aspect)),
          isImageOnly: metrics.isImageOnly,
          startLayoutMode: metrics.layoutMode,
          minW,
          maxW,
          moved: false,
        };
        try { els.cardFigHandle.setPointerCapture(evt.pointerId); } catch (_) {}
      });
    }

    if (els.cardFigBar) {
      els.cardFigBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.cardFigBar.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.cardFigBar.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-card-fig-action]');
        if (!btn) return;
        const action = btn.dataset.cardFigAction;
        const metrics = getCardFigureScreenMetrics();
        const isImgOnly = Boolean(metrics?.isImageOnly);
        const curW = metrics?.figureWidth || (isImgOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : state.cardFigureWidth || CARD_FIGURE_WIDTH_DEFAULT);
        if (action === 'shrink') {
          const step = curW >= 440 ? 80 : 60;
          void resizeQuestionCardFigure(curW - step);
        } else if (action === 'grow') {
          const step = curW >= 360 ? 80 : 60;
          void resizeQuestionCardFigure(curW + step);
        } else if (action === 'reset') {
          void resizeQuestionCardFigure(isImgOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : CARD_FIGURE_WIDTH_DEFAULT);
        } else if (action === 'toggle-large') {
          if (isImgOnly) {
            void resizeQuestionCardFigure(curW >= 620 ? 440 : 720);
          } else {
            void resizeQuestionCardFigure(curW >= 420 ? CARD_FIGURE_WIDTH_DEFAULT : 480);
          }
        } else if (action === 'detach') {
          detachCardFigureToCanvas(state.cardFigBarFigureIdx);
        }
      });
    }

    if (els.popoverFigSizeSeg) {
      els.popoverFigSizeSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-card-fig-preset]');
        if (!btn) return;
        const presetW = Number(btn.dataset.cardFigPreset) || CARD_FIGURE_WIDTH_DEFAULT;
        void resizeQuestionCardFigure(presetW);
      });
    }

    if (els.imageFrame) {
      els.imageFrame.addEventListener('pointerdown', (evt) => {
        const handleBtn = evt.target.closest('button[data-img-handle]');
        if (!handleBtn || evt.button !== 0) return;
        const targetEl = state.activeImageOverlay?.element;
        if (!targetEl) return;
        evt.preventDefault();
        evt.stopPropagation();
        beginImageResizeDrag(evt, targetEl, handleBtn.dataset.imgHandle);
      });
    }

    if (els.imagePill) {
      els.imagePill.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.imagePill.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.imagePill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-img-action]');
        if (!btn) return;
        const action = btn.dataset.imgAction;
        const targetEl = state.activeImageOverlay?.element;
        if (!targetEl || !state.editor || !window.jsdraw) {
          clearCanvasImageOverlay();
          return;
        }
        if (action === 'move') {
          const nextArmed = !state.activeImageOverlay?.armedMove;
          selectCanvasImage(targetEl, { showPill: true, subtle: false, armedMove: nextArmed });
          if (nextArmed) {
            showToast('按住图片拖动调整位置（也可直接右键拖动图片）', 'info', 2000);
          }
        } else if (action === 'shrink') {
          scaleCanvasImageElement(targetEl, 0.85);
        } else if (action === 'grow') {
          scaleCanvasImageElement(targetEl, 1.18);
        } else if (action === 'reset') {
          resetCanvasImageSize(targetEl);
        } else if (action === 'delete') {
          state.suppressStrokeTelemetry = true;
          try {
            state.editor.dispatch(new window.jsdraw.Erase([targetEl]));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          clearCanvasImageOverlay();
          showToast('已删除图片（Ctrl+Z 可恢复）', 'info', 1800);
        }
      });
    }
  }

  // ------------------------- 保存与载入 -------------------------

  function scheduleAutoSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      void saveCurrentBoard({ silent: true });
    }, 1800);
  }

  async function saveCurrentBoard({ silent = false, markQuestionPlaced = false } = {}) {
    if (!state.board || !state.editor) return false;
    if (state.saving) return false;
    clearTimeout(state.saveTimer);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    state.saving = true;
    setSaveBadge('正在保存…', 'dirty');
    try {
      const svg = exportSvgText();
      const tel = state.monitor
        ? (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry() : state.monitor.getTelemetry?.())
        : null;
      const strokeCount = tel && typeof tel.stroke_count === 'number'
        ? tel.stroke_count
        : (state.board.stroke_count || 0);
      // #70 Part 5: 初始自动贴题且 0 笔迹时跳过耗时的 2x PNG 二次编码，避免打开白板 500ms 后主线程掉帧
      const skipHeavyPreview = Boolean(markQuestionPlaced && strokeCount === 0);
      const previewDataUrl = skipHeavyPreview ? '' : await exportCompositedPngDataUrl();
      const body = {
        svg,
        preview_data_url: previewDataUrl,
        paper_style: state.paperStyle,
        stroke_count: strokeCount,
        stroke_timeline: serializeStrokeTimeline(),
      };
      if (markQuestionPlaced) body.mark_question_placed = true;
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      state.board = { ...state.board, ...data.board };
      state.dirty = false;
      setSaveBadge(markQuestionPlaced ? '已就绪' : '已自动保存', 'clean');
      if (!silent) showToast('白板已保存', 'success');
      return true;
    } catch (err) {
      setSaveBadge('保存失败', 'error');
      if (!silent) showToast(err.message || '保存白板失败', 'error');
      return false;
    } finally {
      state.saving = false;
    }
  }

  function setQuestionPopoverOpen(open) {
    const hasQuestion = Boolean(state.board && state.board.question);
    const show = hasQuestion && Boolean(open);
    if (els.questionBar) {
      els.questionBar.hidden = !show;
      els.questionBar.classList.toggle('is-collapsed', !show);
    }
    if (els.questionToggleBtn) {
      els.questionToggleBtn.setAttribute('aria-expanded', String(show));
    }
    if (els.questionCaret) {
      els.questionCaret.hidden = !hasQuestion;
    }
  }

  function renderQuestionHeader(question) {
    if (!question) {
      setQuestionPopoverOpen(false);
      els.saveSolutionImgBtn.disabled = true;
      els.headerTitle.textContent = (state.board && state.board.title) || '白板';
      return;
    }
    els.saveSolutionImgBtn.disabled = false;
    const numText = question.number ? `第 ${question.number} 题` : (question.display_name || '题目');
    els.headerTitle.textContent = numText;
    els.questionNumberChip.textContent = numText;
    const rawType = String(question.question_type || '').toLowerCase();
    const typeLabel = String(question.question_type_label || '').trim();
    const showType = Boolean(typeLabel) && rawType !== 'other' && rawType !== 'unknown' && typeLabel.toLowerCase() !== 'other';
    els.questionTypeChip.hidden = !showType;
    els.questionTypeChip.textContent = showType ? typeLabel : '';
    els.questionSource.textContent = question.source_filename || question.origin || '';
    els.questionSource.title = els.questionSource.textContent;
    // 默认收起浮卡，留出最大书写空白；点击左上角题号随时展开或贴入画布
    setQuestionPopoverOpen(false);

    const content = question.content || {};
    renderMathText(els.stemContent, content.stem || '（本题为原图题或暂无文字题干，可点击下方原图贴入画布）');

    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    els.optionsGrid.innerHTML = '';
    optKeys.forEach((key) => {
      const row = document.createElement('div');
      row.className = 'wb-option-item';
      const kSpan = document.createElement('span');
      kSpan.className = 'wb-option-key';
      kSpan.textContent = `${key}.`;
      const vSpan = document.createElement('span');
      renderMathText(vSpan, opts[key]);
      row.append(kSpan, vSpan);
      els.optionsGrid.appendChild(row);
    });

    els.figuresStrip.innerHTML = '';
    const allMedia = extractVisibleQuestionMedia(question);

    allMedia.forEach((item, idx) => {
      const label = `贴入${item.label || `配图 ${idx + 1}`}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-figure-chip';
      btn.title = '点击贴入白板，可直接在图上画辅助线';
      btn.innerHTML = `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(label)}"><span>+ ${escapeHtml(label)}</span>`;
      btn.addEventListener('click', () => {
        setQuestionPopoverOpen(false);
        void insertImageUrlOntoCanvas(item.url, label, { belowCard: true });
      });
      els.figuresStrip.appendChild(btn);
    });
    syncPopoverFigureSizeUI();
  }

  function renderBoardSelector() {
    const sel = els.boardSelect;
    sel.innerHTML = '';
    const list = state.siblings.length ? state.siblings : (state.board ? [state.board] : []);
    list.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.title || '白板草稿';
      if (state.board && item.id === state.board.id) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function updateQuestionNavUI() {
    const total = state.questionQueue.length;
    if (total <= 1) {
      els.questionNav.hidden = true;
      return;
    }
    els.questionNav.hidden = false;
    els.questionCounter.textContent = `${state.questionIndex + 1}/${total}`;
    els.prevQuestionBtn.disabled = state.questionIndex <= 0;
    els.nextQuestionBtn.disabled = state.questionIndex >= total - 1;
  }

  function triggerSilentDream(trigger = 'idle', boardIdOverride = '') {
    const targetBoardId = boardIdOverride || state.board?.id || '';
    if (!targetBoardId) return;
    if (state.memoryInteractionEpoch <= state.memoryDreamedEpoch) return;
    if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;
    state.memoryDreamedEpoch = state.memoryInteractionEpoch;
    void fetch('/api/whiteboards/companion/memory/dream', {
      method: 'POST',
      keepalive: trigger === 'switch_board',
      headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger, board_id: targetBoardId, force: false }),
    }).catch(() => {
      /* 后台静默记忆整合失败绝不打扰正常做题 */
    });
  }

  async function loadBoardById(boardId) {
    const loadToken = (state.boardLoadToken += 1);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    if (state.board?.id && state.board.id !== boardId) {
      triggerSilentDream('switch_board', state.board.id);
    }
    if (state.dirty) await saveCurrentBoard({ silent: true });
    if (loadToken !== state.boardLoadToken) return;
    setSaveBadge('正在载入…');
    const data = await apiJson(`/api/whiteboards/${encodeURIComponent(boardId)}`);
    if (loadToken !== state.boardLoadToken) return;
    await hydrateBoard(data.board);
  }

  async function openOrCreateForQuestion(publicationId, { forceNew = false } = {}) {
    const loadToken = (state.boardLoadToken += 1);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    if (state.board?.id) {
      triggerSilentDream('switch_board', state.board.id);
    }
    if (state.dirty) await saveCurrentBoard({ silent: true });
    if (loadToken !== state.boardLoadToken) return;
    setSaveBadge('正在打开…');
    const data = await apiJson('/api/whiteboards', {
      method: 'POST',
      body: JSON.stringify({
        publication_id: publicationId || null,
        ensure_latest: !forceNew,
        paper_style: readPref(STORAGE_KEYS.paperStyle, 'blank'),
      }),
    });
    if (loadToken !== state.boardLoadToken) return;
    await hydrateBoard(data.board);
  }

  function cancelPendingPrethink() {
    clearTimeout(state.prethinkTimer);
    state.prethinkTimer = null;
    if (state.prethinkAbortController) {
      try {
        state.prethinkAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.prethinkAbortController = null;
    }
  }

  function cancelPendingGreeting() {
    if (state.greetingTimer) {
      clearTimeout(state.greetingTimer);
      state.greetingTimer = null;
    }
  }

  function scheduleBoardGreeting(boardData) {
    cancelPendingGreeting();
    if (!state.companionPluginActive) return;
    if (!boardData || !boardData.id) return;
    const apiReady = Boolean(state.companionApi && (state.companionApi.api_ready || state.companionApi.fast_brain?.ready));
    const personaKey = String(state.companionApi?.persona || state.companionApi?.persona?.key || 'lively');
    const hasTips = Array.isArray(state.companionTips) && state.companionTips.length > 0;
    const hasUserMessages = Array.isArray(state.companionTips) && state.companionTips.some((t) => Boolean(t?.user_message));
    const preCheck = shouldScheduleEntryGreeting({
      boardId: boardData.id,
      hasTips,
      hasUserMessages,
      strokeCount: Number(boardData.stroke_count || 0),
      lastGreetingAt: state.lastGreetingAt,
      lastUserActivityAt: state.lastUserActivityAt,
      unansweredCount: state.unansweredGreetingCount,
      nowMs: Date.now(),
      persona: personaKey,
      apiReady,
      panelOpen: !els.companionPanel?.hidden,
      alreadyGreetedBoard: state.greetedBoardIds.has(boardData.id),
    });
    if (!preCheck.allow) return;

    const targetBoardId = boardData.id;
    state.greetingTimer = setTimeout(() => {
      state.greetingTimer = null;
      if (!state.board || state.board.id !== targetBoardId) return;
      const curApiReady = Boolean(state.companionApi && (state.companionApi.api_ready || state.companionApi.fast_brain?.ready));
      const curPersona = String(state.companionApi?.persona || state.companionApi?.persona?.key || 'lively');
      const curHasTips = Boolean(state.companionTips && state.companionTips.length > 0);
      const curHasUserMsgs = Boolean(state.companionTips && state.companionTips.some((t) => Boolean(t?.user_message)));
      const check = shouldScheduleEntryGreeting({
        boardId: targetBoardId,
        hasTips: curHasTips,
        hasUserMessages: curHasUserMsgs,
        strokeCount: Number(state.board.stroke_count || 0),
        lastGreetingAt: state.lastGreetingAt,
        lastUserActivityAt: state.lastUserActivityAt,
        unansweredCount: state.unansweredGreetingCount,
        nowMs: Date.now(),
        persona: curPersona,
        apiReady: curApiReady && !state.companionBusy,
        panelOpen: !els.companionPanel?.hidden,
        alreadyGreetedBoard: state.greetedBoardIds.has(targetBoardId),
      });
      if (!check.allow) return;
      state.greetedBoardIds.add(targetBoardId);
      void requestCompanionCheck({ trigger: 'auto_greeting', hintLevel: 1 });
    }, 1100);
  }

  function scheduleSilentPrethink(boardData) {
    cancelPendingPrethink();
    if (!state.companionPluginActive) return;
    if (!boardData || !boardData.id || !boardData.publication_id) return;
    if (boardData.companion_state?.blackboard?.prethink?.ready) return;
    if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;

    const targetBoardId = boardData.id;
    // 600ms 轻防抖：快速连翻多题时不浪费慢脑额度，停下看题的瞬间潜意识慢脑立刻启动后台推演与验算答案
    state.prethinkTimer = setTimeout(() => {
      state.prethinkTimer = null;
      if (!state.board || state.board.id !== targetBoardId) return;
      if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;
      const controller = new AbortController();
      state.prethinkAbortController = controller;
      void fetch(`/api/whiteboards/${encodeURIComponent(targetBoardId)}/companion/prethink`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then((resp) => resp.json().catch(() => ({})))
        .then((data) => {
          if (state.prethinkAbortController === controller) state.prethinkAbortController = null;
          if (data && data.ready && state.board && state.board.id === targetBoardId) {
            state.board.companion_state = state.board.companion_state || {};
            state.board.companion_state.blackboard = state.board.companion_state.blackboard || {};
            state.board.companion_state.blackboard.prethink = { ready: true };
          }
        })
        .catch(() => {
          if (state.prethinkAbortController === controller) state.prethinkAbortController = null;
        });
    }, 600);
  }

  async function hydrateBoard(boardData) {
    state.autoPlaceToken += 1;
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    cancelPendingPrethink();
    cancelPendingGreeting();
    abortPendingDeepThink({ removeStallTip: false, silent: true });
    clearGesturePending();
    state.board = boardData;
    state.memoryInteractionEpoch = 0;
    state.memoryDreamedEpoch = 0;
    state.companionTurnId = Number(boardData.companion_state?.blackboard?.latest_turn_id || 0);
    state.siblings = Array.isArray(boardData.siblings) ? boardData.siblings : [boardData];
    state.dirty = false;
    state.solutionRevealed = false;
    state.lastCheckedSnapshot = '';
    state.lastSentStrokeSnapshot = null;
    state.seenStrokeElements.clear();
    state.lastBatchStrokeElements = [];
    state.questionCardElement = null;
    state.questionCardRegions = [];
    state.questionCardRegionsQuestionId = '';
    state.activeCardLayout = null;
    hideCardFigBar();
    clearCanvasImageOverlay();
    state.quietNodText = '';
    state.quietNodUntil = 0;
    state.lastCompanionSpokenAt = 0;
    state.strokesAtLastCompanionTip = null;
    state.unansweredAutoTips = 0;
    state.avatarMood = 'calm';
    state.avatarMoodUntil = 0;
    clearSpatialPins();
    clearVisualCues();
    state.canvasHistoryFrames = [];
    clearTimeout(state.historyFrameTimer);
    state.historyFrameTimer = null;
    state.companionTips = Array.isArray(boardData.companion_state?.tips)
      ? boardData.companion_state.tips.map((tip) => ({ ...tip, collapsed: false }))
      : [];

    const editor = mountEditor();
    if (!editor) return;

    state.suppressCommandEvents = true;
    try {
      applyPaperStyle(boardData.paper_style || 'blank', { persist: false, applyToEditor: true });
      if (boardData.svg && boardData.svg.trim()) {
        if (window.jsdraw && window.jsdraw.SVGLoader && typeof window.jsdraw.SVGLoader.fromString === 'function') {
          const loader = window.jsdraw.SVGLoader.fromString(boardData.svg, {
            sanitize: true,
            loadMethod: 'domparser',
          });
          await editor.loadFrom(loader);
        } else {
          await editor.loadFromSVG(boardData.svg, true);
        }
        // #87 P0: 从保存的 SVG data-wb-shape 属性无损恢复参数化几何与圆内接多边形元数据
        restoreParametricShapesFromSvg(boardData.svg, editor);
        // loadFrom 默认会把导出矩形居中缩放，恢复 1:1 顶部对齐视野并在当前可用舞台内自适应居中，避免被右侧伴学栏遮挡
        reframeBoardForStage({ mode: 'initial' });
      }
    } catch (err) {
      showToast(`载入旧笔迹时遇到格式异常：${err.message || ''}`, 'error');
    } finally {
      state.suppressCommandEvents = false;
    }

    if (state.monitor) {
      state.monitor.reset(Date.now(), Number(boardData.stroke_count || 0));
    }

    renderQuestionHeader(boardData.question || null);
    renderBoardSelector();
    updateQuestionNavUI();
    renderCompanionFeed();
    updateRhythmUI();
    setProgressPercent(Number(boardData.companion_state?.last_progress || 0));
    setSaveBadge('已就绪', 'clean');

    const elements = typeof editor.image?.getAllElements === 'function' ? editor.image.getAllElements() : [];
    const existingCard = findLiveQuestionCardElement(elements);
    if (existingCard) {
      state.questionCardElement = existingCard;
      const regionBoardId = boardData.id;
      const scheduleRegions = () => {
        if (state.board && state.board.id === regionBoardId) {
          void ensureQuestionCardRegions({ force: true });
        }
      };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(scheduleRegions, { timeout: 600 });
      } else {
        setTimeout(scheduleRegions, 300);
      }
    }
    syncStrokeTimeline({
      now: Date.now(),
      isHydrate: true,
      savedTimeline: boardData.companion_state?.stroke_timeline,
    });
    const alreadyPlaced = Boolean(boardData.companion_state?.question_placed);
    const isFreshEmpty =
      !String(boardData.svg || '').trim() &&
      elements.length === 0 &&
      Number(boardData.stroke_count || 0) === 0 &&
      !boardData.has_preview &&
      !alreadyPlaced;
    if (els.stampQuestionBtn) {
      els.stampQuestionBtn.textContent = alreadyPlaced || elements.length > 0 || isFreshEmpty ? '再贴一份' : '贴入画布';
    }
    if (boardData.question && isFreshEmpty) {
      const expectedToken = state.autoPlaceToken;
      requestAnimationFrame(() => {
        if (state.autoPlaceToken === expectedToken) {
          void placeQuestionCardOnCanvas({ auto: true });
        }
      });
    }

    // 更新浏览器地址栏，刷新不丢当前白板
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('board', boardData.id);
      window.history.replaceState({}, '', url.toString());
    } catch (_) {
      /* ignore history update errors */
    }
    if (els.monitorLink && boardData && boardData.id) {
      els.monitorLink.href = `/whiteboard/monitor?board=${encodeURIComponent(boardData.id)}`;
    }
    scheduleSilentPrethink(boardData);
    scheduleBoardGreeting(boardData);
  }

  // ------------------------- 右侧伴学 Agent 逻辑 -------------------------

  function setCompanionMode(mode) {
    const normalized = (state.monitor && typeof state.monitor.setMode === 'function' ? state.monitor.setMode(mode) : null) || 'manual';
    writePref(STORAGE_KEYS.companionMode, normalized);
    if (els.companionModeSeg) {
      els.companionModeSeg.querySelectorAll('button[data-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.mode === normalized);
      });
    }
    updateRhythmUI();
    renderCompanionFeed();
    if (state.companionPluginActive && normalized === 'restrained') {
      if (!state.companionApi.api_ready) {
        showToast('已开启本地观察；请先在设置里配置伴学模型', 'info', 3400);
      } else {
        showToast('已开启自主伴学：你写顺时我保持静默，卡住或画 ? 时轻声提醒', 'success', 3200);
      }
    }
  }

  function setProgressPercent(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    if (els.progressFill) els.progressFill.style.width = `${clamped}%`;
  }

  function setCompanionDots(stateClass) {
    if (els.companionDot) {
      els.companionDot.className = `wb-status-dot ${stateClass}`;
    }
    if (els.topCompanionDot) {
      els.topCompanionDot.className = `wb-status-dot ${stateClass} wb-companion-corner-dot`;
    }
  }

  const VALID_AVATAR_MOODS = new Set(['cheer', 'proud', 'pat', 'sweat', 'shock', 'smug', 'think', 'coffee']);

  function setTransientAvatarMood(mood, durationMs = 18_000) {
    const clean = String(mood || '').trim().toLowerCase();
    if (!VALID_AVATAR_MOODS.has(clean)) return;
    state.avatarMood = clean;
    state.avatarMoodUntil = Date.now() + Math.max(4_000, Number(durationMs) || 18_000);
  }

  function updateRhythmUI() {
    if (!state.monitor) return;
    const now = Date.now();
    const info = (typeof state.monitor.describePhase === 'function' ? state.monitor.describePhase(now) : null) || {};
    const telemetry = info.telemetry
      || (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry(now) : state.monitor.getTelemetry?.(now))
      || { stroke_count: 0, elapsed_seconds: 0 };
    const sched = typeof state.monitor.scheduleInfo === 'function' ? state.monitor.scheduleInfo(now) : null;
    const nodActive = Boolean(state.quietNodText && state.quietNodUntil > now);
    const modelConnected = Boolean(state.companionApi && (state.companionApi.api_ready || state.companionApi.fast_brain?.ready));
    if (els.rhythmPhase) {
      if (state.companionBusy) {
        if (state.companionBusyBrain === 'deep') {
          els.rhythmPhase.textContent = state.activeThinkingCaption || '正在仔细思考…';
        } else {
          els.rhythmPhase.textContent = '正在看一眼画布…';
        }
      } else if (!modelConnected) {
        els.rhythmPhase.textContent = '未接入模型';
      } else if (nodActive) {
        els.rhythmPhase.textContent = `✓ ${state.quietNodText}`;
      } else {
        els.rhythmPhase.textContent = info.label || '手动模式';
      }
      if (!modelConnected && !state.companionBusy) {
        els.rhythmPhase.setAttribute('data-tip', '尚未配置并测通伴学模型，请先前往设置接入');
      } else if (state.monitor.getMode() === 'restrained' && info.budget) {
        const nextHint = sched && sched.hasSchedule && sched.secondsUntilNext !== null
          ? `约 ${sched.secondsUntilNext}s 后回看`
          : '等待有新笔迹后自主观察';
        els.rhythmPhase.setAttribute(
          'data-tip',
          `自主伴学 · ${nextHint} · 本页剩余 ${info.budget.remaining}/${info.budget.limit} 次`,
        );
      } else {
        els.rhythmPhase.setAttribute('data-tip', '手动模式 · 随时点下方按钮看进度');
      }
    }
    if (els.strokeMetric) els.strokeMetric.textContent = `${Number(telemetry.stroke_count || 0)} 笔`;
    if (els.timerMetric) els.timerMetric.textContent = window.WhiteboardCompanion.formatDuration(Number(telemetry.elapsed_seconds || 0));

    if (els.snoozeBtn) {
      const snoozed = info.code === 'snoozed';
      els.snoozeBtn.classList.toggle('is-active', snoozed);
      const label = snoozed ? '免打扰中（点击恢复）' : '免打扰 5 分钟';
      els.snoozeBtn.setAttribute('data-tip', label);
      els.snoozeBtn.setAttribute('aria-label', label);
    }

    const hasUnreadCollapsed = state.companionTips.some((item) => item.collapsed && !item.dismissed);
    const moodActive = Boolean(state.avatarMood && state.avatarMood !== 'calm' && state.avatarMoodUntil > now);
    let panelMood = 'calm';
    if (info.code === 'snoozed') {
      setCompanionDots('is-snoozed');
      panelMood = 'snoozed';
    } else if (state.companionBusy || state.pendingUser) {
      setCompanionDots('is-watching');
      panelMood = 'thinking';
    } else if (nodActive) {
      setCompanionDots('is-nod');
      panelMood = 'nod';
    } else if (moodActive) {
      setCompanionDots(state.avatarMood === 'shock' ? 'is-tip' : 'is-calm');
      panelMood = state.avatarMood;
    } else if (hasUnreadCollapsed || state.spatialPins.length > 0) {
      setCompanionDots('is-tip');
      panelMood = 'tip';
    } else {
      setCompanionDots('is-calm');
    }
    if (els.companionPanel) els.companionPanel.dataset.mood = panelMood;
  }

  function abortPendingDeepThink({ removeStallTip = false, silent = false } = {}) {
    state.pendingUser = null;
    if (state.fastAbortController) {
      try {
        state.fastAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.fastAbortController = null;
    }
    if (state.deepAbortController) {
      try {
        state.deepAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.deepAbortController = null;
    }
    if (state.streamRafId) {
      cancelAnimationFrame(state.streamRafId);
      state.streamRafId = null;
      state.streamPendingTipId = '';
    }
    state.companionSeq += 1;
    // 永不撤回已有正文或挂有用户提问的气泡，仅清理纯空白占位并熄灭思考指示
    state.companionTips = state.companionTips.filter((t) => {
      const hasVisibleText = Boolean(String(t.suggestion || t.headline || '').trim());
      const hasUserTurn = Boolean(t.user_message || t.user_image_url);
      if (hasVisibleText || hasUserTurn) {
        if (t.deepPending) t.deepPending = false;
        if (t.streaming) t.streaming = false;
        if (t.thinkingCaption) t.thinkingCaption = '';
        return true;
      }
      return !(removeStallTip || t.deepPending || t.streaming);
    });
    state.companionBusy = false;
    state.companionBusyBrain = '';
    state.companionBusyIsAuto = false;
    state.activeThinkingCaption = '';
    if (state.monitor) state.monitor.setInFlight(false);
    if (!silent) {
      renderCompanionFeed();
      updateRhythmUI();
    }
  }

  function isCompanionStickersEnabled() {
    return Boolean(state.companionApi?.stickers_enabled);
  }

  function activePersonaKey() {
    const raw = String(state.companionApi?.persona || 'lively');
    return PERSONA_COPY[raw] ? raw : 'lively';
  }

  function syncPersonaUI() {
    const key = activePersonaKey();
    const copy = PERSONA_COPY[key] || PERSONA_COPY.lively;
    const customName = String(state.companionApi?.custom_persona_name || '').trim();
    const customPrompt = String(state.companionApi?.custom_persona_prompt || '').trim();
    const displayLabel = key === 'custom'
      ? (customName || state.companionApi?.persona_label || copy.label)
      : (state.companionApi?.persona_label || copy.label);
    if (els.personaPillText) {
      els.personaPillText.textContent = displayLabel;
    }
    if (els.companionPanel) {
      els.companionPanel.dataset.persona = key;
    }
    if (els.askInput) {
      els.askInput.placeholder = `跟${displayLabel}聊聊这题…（按 C 聚焦）`;
    }
    if (els.customPersonaPreview) {
      if (customPrompt) {
        const snippet = customPrompt.length > 24 ? `${customPrompt.slice(0, 24)}…` : customPrompt;
        els.customPersonaPreview.textContent = customName ? `${customName} · ${snippet}` : snippet;
      } else {
        els.customPersonaPreview.textContent = '写一句话，定制专属称呼和说话风格';
      }
    }
    const highlightKey = state.customPersonaEditing ? 'custom' : key;
    if (els.personaOptions) {
      els.personaOptions.querySelectorAll('button[data-persona]').forEach((btn) => {
        const active = btn.dataset.persona === highlightKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', String(active));
      });
    }
    if (els.customPersonaBox) {
      const showBox = state.customPersonaEditing || key === 'custom';
      els.customPersonaBox.hidden = !showBox;
      if (showBox && document.activeElement !== els.customPersonaName && document.activeElement !== els.customPersonaPrompt) {
        if (els.customPersonaName && !els.customPersonaName.value && customName) {
          els.customPersonaName.value = customName;
        }
        if (els.customPersonaPrompt && !els.customPersonaPrompt.value && customPrompt) {
          els.customPersonaPrompt.value = customPrompt;
        }
      }
    }
    syncAvatarUI();
  }

  function normalizeAvatarPreset(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    return PRESET_AVATAR_META[clean] ? clean : 'auto';
  }

  function resolvePresetAvatarKey(personaKey = activePersonaKey(), presetPref = state.avatarPreset) {
    const pinned = normalizeAvatarPreset(presetPref);
    if (pinned !== 'auto') return pinned;
    const pKey = String(personaKey || '').trim().toLowerCase();
    if (PRESET_AVATAR_META[pKey]) return pKey;
    return 'gentle';
  }

  function presetAvatarUrl(presetKey) {
    const key = PRESET_AVATAR_META[presetKey] ? presetKey : 'gentle';
    if (state.useInlinePresetAvatars && PRESET_AVATAR_FALLBACK_DATA[key]) {
      return PRESET_AVATAR_FALLBACK_DATA[key];
    }
    return PRESET_AVATAR_META[key].url;
  }

  function activeCustomAvatarUrl() {
    return String(state.companionApi?.avatar_url || '').trim();
  }

  function activeAvatarInfo() {
    const customUrl = activeCustomAvatarUrl();
    if (customUrl) {
      return { mode: 'custom', presetKey: null, url: customUrl };
    }
    const presetKey = resolvePresetAvatarKey();
    const pinned = normalizeAvatarPreset(state.avatarPreset);
    return {
      mode: pinned === 'auto' ? 'auto' : 'preset',
      presetKey,
      url: presetAvatarUrl(presetKey),
    };
  }

  function applyInlinePresetFallbackToDom() {
    if (!els.companionPanel) return;
    els.companionPanel.querySelectorAll('img[data-avatar-preset]').forEach((img) => {
      const key = String(img.dataset.avatarPreset || '').trim();
      const fallback = PRESET_AVATAR_FALLBACK_DATA[key];
      if (fallback && img.getAttribute('src') !== fallback) {
        img.src = fallback;
      }
    });
  }

  function syncAvatarUI() {
    const info = activeAvatarInfo();
    const hasImg = Boolean(info.url);
    if (els.heroAvatarSvg) {
      els.heroAvatarSvg.hidden = hasImg;
    }
    if (els.heroAvatarImg) {
      els.heroAvatarImg.hidden = !hasImg;
      if (hasImg) {
        if (info.presetKey) {
          els.heroAvatarImg.dataset.avatarPreset = info.presetKey;
        } else {
          delete els.heroAvatarImg.dataset.avatarPreset;
        }
        if (els.heroAvatarImg.getAttribute('src') !== info.url) {
          els.heroAvatarImg.src = info.url;
        }
      } else {
        delete els.heroAvatarImg.dataset.avatarPreset;
        els.heroAvatarImg.removeAttribute('src');
      }
    }
    if (els.avatarBtn) {
      els.avatarBtn.classList.toggle('has-custom-avatar', info.mode === 'custom');
    }
    if (els.avatarModeBadge) {
      if (info.mode === 'custom') {
        els.avatarModeBadge.textContent = '自定义图片';
      } else if (info.mode === 'preset' && info.presetKey && PRESET_AVATAR_META[info.presetKey]) {
        els.avatarModeBadge.textContent = `已固定 · ${PRESET_AVATAR_META[info.presetKey].label}`;
      } else {
        els.avatarModeBadge.textContent = '随人设自动切换';
      }
    }
    if (els.avatarPresetGrid) {
      els.avatarPresetGrid.querySelectorAll('button[data-avatar-preset]').forEach((btn) => {
        const key = String(btn.dataset.avatarPreset || '');
        const active = info.mode !== 'custom' && info.presetKey === key;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', String(active));
        const img = btn.querySelector('img[data-avatar-preset]');
        const expectedSrc = presetAvatarUrl(key);
        if (img && expectedSrc && img.getAttribute('src') !== expectedSrc) {
          img.src = expectedSrc;
        }
      });
    }
    if (els.resetAvatarBtn) {
      els.resetAvatarBtn.disabled = info.mode === 'auto';
    }
  }

  async function selectPresetAvatar(presetKey) {
    const clean = normalizeAvatarPreset(presetKey);
    if (clean === 'auto') return;
    state.avatarPreset = clean;
    writePref(STORAGE_KEYS.avatarPreset, clean);

    // 若之前上传过服务端自定义头像，一并清除以免刷新后盖掉所选精选头像
    if (activeCustomAvatarUrl()) {
      try {
        const data = await apiJson('/api/whiteboards/companion/avatar', { method: 'DELETE' });
        if (data?.status) {
          state.companionApi = data.status;
        } else {
          state.companionApi = { ...(state.companionApi || {}), avatar_url: '' };
        }
      } catch (_) {
        state.companionApi = { ...(state.companionApi || {}), avatar_url: '' };
      }
    }
    syncAvatarUI();
    renderCompanionFeed();
    toggleAvatarPopover(false);
    const label = PRESET_AVATAR_META[clean]?.label || '人设';
    showToast(`已切换为「${label}」头像`, 'success', 1800);
  }

  function toggleAvatarPopover(forceOpen) {
    if (!els.avatarPopover || !els.avatarBtn) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.avatarPopover.hidden;
    if (willOpen) {
      togglePersonaDrawer(false);
      toggleBrainDrawer(false);
    }
    els.avatarPopover.hidden = !willOpen;
    els.avatarBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) syncAvatarUI();
  }

  async function uploadCompanionAvatar(file) {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      showToast('头像图片不能超过 4 MB', 'error', 2800);
      return;
    }
    if (els.uploadAvatarBtn) els.uploadAvatarBtn.disabled = true;
    try {
      const formData = new FormData();
      formData.append('file', file);
      const resp = await fetch('/api/whiteboards/companion/avatar', {
        method: 'POST',
        body: formData,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `上传失败 (${resp.status})`);
      }
      if (data.status) {
        applyCompanionStatusUI(data.status);
      } else {
        state.companionApi = { ...(state.companionApi || {}), avatar_url: data.avatar_url || '' };
        syncAvatarUI();
        renderCompanionFeed();
      }
      toggleAvatarPopover(false);
      showToast('已更换伴学头像', 'success', 2000);
    } catch (err) {
      showToast(err.message || '更换头像失败', 'error', 3000);
    } finally {
      if (els.uploadAvatarBtn) els.uploadAvatarBtn.disabled = false;
      if (els.avatarFileInput) els.avatarFileInput.value = '';
    }
  }

  async function resetCompanionAvatar() {
    const hasCustom = Boolean(activeCustomAvatarUrl());
    const hasPinned = normalizeAvatarPreset(state.avatarPreset) !== 'auto';
    if (!hasCustom && !hasPinned) return;
    if (els.resetAvatarBtn) els.resetAvatarBtn.disabled = true;
    state.avatarPreset = 'auto';
    writePref(STORAGE_KEYS.avatarPreset, 'auto');
    try {
      if (hasCustom) {
        const data = await apiJson('/api/whiteboards/companion/avatar', { method: 'DELETE' });
        if (data.status) {
          applyCompanionStatusUI(data.status);
        } else {
          state.companionApi = { ...(state.companionApi || {}), avatar_url: '' };
          syncAvatarUI();
          renderCompanionFeed();
        }
      } else {
        syncAvatarUI();
        renderCompanionFeed();
      }
      toggleAvatarPopover(false);
      showToast('已恢复跟随当前人设头像', 'success', 2000);
    } catch (err) {
      showToast(err.message || '恢复默认头像失败', 'error', 3000);
      syncAvatarUI();
    }
  }

  function syncBrainPillUI() {
    if (!els.brainBtn) return;
    const api = state.companionApi || {};
    const dualMode = String(api.dual_mode || 'dual');
    const pillLabel = dualMode === 'fast_only'
      ? '仅快脑'
      : dualMode === 'deep_only'
        ? '仅慢脑'
        : '双脑';
    if (els.brainPillText) {
      els.brainPillText.textContent = pillLabel;
    }
    const fastReady = Boolean(api.fast_brain?.ready);
    const slowReady = Boolean(api.deep_brain?.ready);
    const isUnready = !api.api_ready;
    els.brainBtn.classList.toggle('is-unready', isUnready);
    const fastDesc = dualMode === 'deep_only'
      ? '已关闭'
      : (fastReady && api.fast_brain?.model ? api.fast_brain.model : '未就绪');
    const slowDesc = dualMode === 'fast_only'
      ? '已关闭'
      : (slowReady && api.deep_brain?.model ? api.deep_brain.model : '未测通');
    els.brainBtn.dataset.tip = `快脑：${fastDesc} · 慢脑：${slowDesc}（点击切换）`;
  }

  const WB_CUSTOM_MODEL_OPT = '__custom__';

  function wbSettingsHrefWithReturn(hash = '#apiSettingsCredentialPanel') {
    const ret = `${window.location.pathname}${window.location.search || ''}`;
    return `/settings?return=${encodeURIComponent(ret)}${hash}`;
  }

  function syncWhiteboardSettingsLinks() {
    document.querySelectorAll('a[href^="/settings"]').forEach((anchor) => {
      const raw = anchor.getAttribute('href') || '';
      const hashIdx = raw.indexOf('#');
      const hash = hashIdx >= 0 ? raw.slice(hashIdx) : '#apiSettingsCredentialPanel';
      anchor.setAttribute('href', wbSettingsHrefWithReturn(hash));
    });
  }

  function fillBrainModelSelect(selectEl, inputEl, models, targetValue) {
    if (!selectEl) return;
    const clean = Array.from(new Set((models || []).map((m) => String(m || '').trim()).filter(Boolean)));
    const val = String(targetValue || '').trim();
    selectEl.innerHTML = '';
    clean.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      selectEl.appendChild(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = WB_CUSTOM_MODEL_OPT;
    customOpt.textContent = '自定义模型 ID…';
    selectEl.appendChild(customOpt);

    const isCustom = Boolean(val) && !clean.includes(val);
    if (isCustom) {
      selectEl.value = WB_CUSTOM_MODEL_OPT;
    } else if (val && clean.includes(val)) {
      selectEl.value = val;
    } else if (clean.length) {
      selectEl.value = clean[0];
    } else {
      selectEl.value = WB_CUSTOM_MODEL_OPT;
    }
    if (inputEl) {
      inputEl.value = selectEl.value === WB_CUSTOM_MODEL_OPT ? val : selectEl.value;
      inputEl.hidden = selectEl.value !== WB_CUSTOM_MODEL_OPT;
    }
  }

  function currentBrainModelValue(selectEl, inputEl) {
    if (selectEl && selectEl.value && selectEl.value !== WB_CUSTOM_MODEL_OPT) {
      return String(selectEl.value).trim();
    }
    return String(inputEl?.value || '').trim();
  }

  function setBrainStatusText(el, text, tone = '') {
    if (!el) return;
    el.textContent = String(text || '');
    el.className = `wb-brain-status${tone ? ` ${tone}` : ''}`;
  }

  function renderBrainDrawer({ preserveInputs = false } = {}) {
    if (!els.brainPopover) return;
    const settings = state.brainSettings || {};
    const api = state.companionApi || {};
    const dualMode = String(settings.dual_mode || api.dual_mode || 'dual');

    if (els.brainDualSeg) {
      els.brainDualSeg.querySelectorAll('button[data-dual]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.dual === dualMode);
        btn.disabled = state.brainBusy;
      });
    }
    if (els.brainFastSection) {
      els.brainFastSection.hidden = dualMode === 'deep_only';
    }
    if (els.brainSlowSection) {
      els.brainSlowSection.hidden = dualMode === 'fast_only';
    }

    // 快脑区域
    const fastMode = state.brainFastEditing
      ? 'custom'
      : String(settings.fast_mode || api.fast_mode || 'auto');
    if (els.brainFastModeSeg) {
      els.brainFastModeSeg.querySelectorAll('button[data-fast-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.fastMode === fastMode);
        btn.disabled = state.brainBusy;
      });
    }
    if (els.brainFastAutoNote) {
      els.brainFastAutoNote.hidden = fastMode === 'custom';
      const fb = api.fast_brain || {};
      if (fb.ready && fb.model) {
        const prov = fb.provider_label ? `${fb.provider_label} · ` : '';
        els.brainFastAutoNote.textContent = `当前自动：${prov}${fb.model}（${fb.mode_label || '极速档'}）`;
      } else {
        els.brainFastAutoNote.textContent = '自动优先使用已配置的极速看图模型，或同引擎低思考档';
      }
    }
    if (els.brainFastCustomBox) {
      els.brainFastCustomBox.hidden = fastMode !== 'custom';
      const engines = Array.isArray(state.brainEngines) ? state.brainEngines : [];
      if (els.brainFastProvider && engines.length) {
        const prevProv = preserveInputs ? els.brainFastProvider.value : '';
        const targetProv = (prevProv && engines.some((e) => e.provider === prevProv))
          ? prevProv
          : (settings.fast_provider && engines.some((e) => e.provider === settings.fast_provider))
            ? settings.fast_provider
            : ((engines.find((e) => e.configured) || engines[0])?.provider || '');
        els.brainFastProvider.innerHTML = '';
        engines.forEach((eng) => {
          const opt = document.createElement('option');
          opt.value = eng.provider;
          opt.textContent = `${eng.label}${eng.configured ? '' : '（未填密钥）'}`;
          els.brainFastProvider.appendChild(opt);
        });
        els.brainFastProvider.value = targetProv;
        els.brainFastProvider.disabled = state.brainBusy;

        const selectedEng = engines.find((e) => e.provider === targetProv);
        if (!preserveInputs) {
          const savedModel = settings.fast_provider === targetProv ? (settings.fast_model || '') : '';
          fillBrainModelSelect(
            els.brainFastModelSelect,
            els.brainFastModel,
            selectedEng?.models || [],
            savedModel || selectedEng?.models?.[0] || '',
          );
        }
        if (els.brainFastModelSelect) els.brainFastModelSelect.disabled = state.brainBusy;
        if (els.brainFastModel) els.brainFastModel.disabled = state.brainBusy;
        if (selectedEng && !selectedEng.configured) {
          setBrainStatusText(els.brainFastStatus, '该服务商还没填密钥，请先点下方去填写', 'is-error');
        } else if (!preserveInputs) {
          const fb = api.fast_brain || {};
          if (settings.fast_mode === 'custom' && fb.ready && fb.model) {
            setBrainStatusText(els.brainFastStatus, `当前：${fb.model}`, 'is-ok');
          } else {
            setBrainStatusText(els.brainFastStatus, '');
          }
        }
        if (els.brainFastSaveBtn) {
          els.brainFastSaveBtn.disabled = state.brainBusy || Boolean(selectedEng && !selectedEng.configured);
        }
        if (els.brainFastTestBtn) {
          els.brainFastTestBtn.disabled = state.brainBusy || Boolean(selectedEng && !selectedEng.configured);
        }
      }
    }

    // 慢脑区域
    const intakeEngines = Array.isArray(state.intakeEngines) ? state.intakeEngines : [];
    const intakeCfg = state.intakeConfig;
    if (els.brainSlowProvider && intakeEngines.length) {
      const prevSlowProv = preserveInputs ? els.brainSlowProvider.value : '';
      const targetSlowProv = (prevSlowProv && intakeEngines.some((e) => e.provider === prevSlowProv))
        ? prevSlowProv
        : (intakeCfg?.provider && intakeEngines.some((e) => e.provider === intakeCfg.provider))
          ? intakeCfg.provider
          : (intakeEngines[0]?.provider || '');
      els.brainSlowProvider.innerHTML = '';
      intakeEngines.forEach((eng) => {
        const opt = document.createElement('option');
        opt.value = eng.provider;
        opt.textContent = `${eng.label}${eng.available || eng.provider === intakeCfg?.provider ? '' : '（缺少 Key）'}`;
        els.brainSlowProvider.appendChild(opt);
      });
      els.brainSlowProvider.value = targetSlowProv;
      els.brainSlowProvider.disabled = state.brainBusy;

      const selectedSlowEng = intakeEngines.find((e) => e.provider === targetSlowProv);
      const modelChoices = state.intakeModels?.[targetSlowProv] || selectedSlowEng?.models || [];
      if (!preserveInputs) {
        const targetSlowModel = (intakeCfg && intakeCfg.provider === targetSlowProv)
          ? (intakeCfg.model || '')
          : (selectedSlowEng?.default_model || modelChoices[0] || '');
        fillBrainModelSelect(els.brainSlowModelSelect, els.brainSlowModel, modelChoices, targetSlowModel);
      }
      if (els.brainSlowModelSelect) els.brainSlowModelSelect.disabled = state.brainBusy;
      if (els.brainSlowModel) els.brainSlowModel.disabled = state.brainBusy;
      const currentModel = currentBrainModelValue(els.brainSlowModelSelect, els.brainSlowModel);
      const sameAsSaved = Boolean(
        intakeCfg && intakeCfg.provider === targetSlowProv && currentModel === String(intakeCfg.model || '').trim(),
      );
      const hasKey = Boolean(selectedSlowEng ? selectedSlowEng.available : intakeCfg?.key_configured);
      if (els.brainSlowBadge) {
        if (!intakeCfg) {
          els.brainSlowBadge.textContent = '读取中…';
          els.brainSlowBadge.className = 'wb-brain-badge';
        } else if (!hasKey) {
          els.brainSlowBadge.textContent = '缺 Key';
          els.brainSlowBadge.className = 'wb-brain-badge is-error';
        } else if (sameAsSaved && intakeCfg.ready) {
          els.brainSlowBadge.textContent = '已测通';
          els.brainSlowBadge.className = 'wb-brain-badge is-ok';
        } else if (sameAsSaved) {
          els.brainSlowBadge.textContent = '已生效';
          els.brainSlowBadge.className = 'wb-brain-badge is-ok';
        } else {
          els.brainSlowBadge.textContent = '未保存';
          els.brainSlowBadge.className = 'wb-brain-badge';
        }
      }
      if (!preserveInputs) {
        if (!hasKey) {
          setBrainStatusText(els.brainSlowStatus, '这个引擎还没填密钥，请先点下方填写', 'is-error');
        } else if (sameAsSaved && intakeCfg?.ready) {
          setBrainStatusText(els.brainSlowStatus, `已就绪 · ${intakeCfg.resolved_model || intakeCfg.model}`, 'is-ok');
        } else if (sameAsSaved) {
          setBrainStatusText(els.brainSlowStatus, `当前：${intakeCfg.model}（可随时测速）`, 'is-ok');
        } else {
          setBrainStatusText(els.brainSlowStatus, '选完下拉模型即自动生效');
        }
      }
      if (els.brainSlowTestBtn) {
        els.brainSlowTestBtn.disabled = state.brainBusy || !hasKey;
      }
    } else if (els.brainSlowBadge) {
      els.brainSlowBadge.textContent = api.deep_brain?.ready ? '已测通' : '读取中…';
      els.brainSlowBadge.className = `wb-brain-badge${api.deep_brain?.ready ? ' is-ok' : ''}`;
    }
  }

  async function loadBrainDrawerData() {
    const [compRes, intakeRes] = await Promise.allSettled([
      apiJson('/api/whiteboards/companion/settings'),
      apiJson('/api/intake-agent/config'),
    ]);
    if (compRes.status === 'fulfilled' && compRes.value) {
      state.brainSettings = compRes.value.settings || state.brainSettings;
      state.brainEngines = Array.isArray(compRes.value.engines) ? compRes.value.engines : state.brainEngines;
      if (compRes.value.status) {
        state.companionApi = compRes.value.status;
        syncBrainPillUI();
      }
    }
    if (intakeRes.status === 'fulfilled' && intakeRes.value) {
      state.intakeConfig = intakeRes.value.config || state.intakeConfig;
      state.intakeEngines = Array.isArray(intakeRes.value.engines) ? intakeRes.value.engines : state.intakeEngines;
      state.intakeModels = intakeRes.value.models || state.intakeModels;
    }
    renderBrainDrawer({ preserveInputs: false });
  }

  function toggleBrainDrawer(forceOpen) {
    if (!els.brainPopover || !els.brainBtn) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.brainPopover.hidden;
    if (willOpen) {
      togglePersonaDrawer(false);
      toggleAvatarPopover(false);
    } else {
      state.brainFastEditing = false;
    }
    els.brainPopover.hidden = !willOpen;
    els.brainBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      syncWhiteboardSettingsLinks();
      renderBrainDrawer({ preserveInputs: false });
      void loadBrainDrawerData();
    }
  }

  async function selectBrainDualMode(dualMode) {
    if (state.brainBusy || !['dual', 'fast_only', 'deep_only'].includes(dualMode)) return;
    state.brainBusy = true;
    renderBrainDrawer({ preserveInputs: true });
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({ dual_mode: dualMode }),
      });
      if (data.settings) state.brainSettings = data.settings;
      if (data.status) applyCompanionStatusUI(data.status);
      const label = dualMode === 'fast_only' ? '仅快脑' : dualMode === 'deep_only' ? '仅慢脑' : '双脑协作';
      showToast(`已切换为${label}`, 'success', 2000);
    } catch (err) {
      showToast(err.message || '切换快慢脑模式失败', 'error', 3000);
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: false });
    }
  }

  async function selectBrainFastMode(fastMode) {
    if (state.brainBusy) return;
    if (fastMode === 'custom') {
      state.brainFastEditing = true;
      renderBrainDrawer({ preserveInputs: false });
      if (els.brainFastModel) els.brainFastModel.focus();
      return;
    }
    if (fastMode !== 'auto') return;
    state.brainFastEditing = false;
    state.brainBusy = true;
    renderBrainDrawer({ preserveInputs: true });
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({ fast_mode: 'auto' }),
      });
      if (data.settings) state.brainSettings = data.settings;
      if (data.status) applyCompanionStatusUI(data.status);
      showToast('快脑已切回自动极速档', 'success', 2000);
    } catch (err) {
      showToast(err.message || '切换快脑模式失败', 'error', 3000);
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: false });
    }
  }

  async function saveBrainFastCustom() {
    if (state.brainBusy) return;
    const provider = String(els.brainFastProvider?.value || '').trim();
    const model = currentBrainModelValue(els.brainFastModelSelect, els.brainFastModel);
    if (!provider || !model) {
      setBrainStatusText(els.brainFastStatus, '请选择服务商并填写模型 ID', 'is-error');
      return;
    }
    state.brainBusy = true;
    setBrainStatusText(els.brainFastStatus, '正在应用快脑…');
    renderBrainDrawer({ preserveInputs: true });
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({
          fast_mode: 'custom',
          fast_provider: provider,
          fast_model: model,
        }),
      });
      state.brainFastEditing = false;
      if (data.settings) state.brainSettings = data.settings;
      if (data.status) applyCompanionStatusUI(data.status);
      setBrainStatusText(els.brainFastStatus, `已应用 · ${model}`, 'is-ok');
      showToast(`快脑已切换为 ${model}`, 'success', 2200);
    } catch (err) {
      setBrainStatusText(els.brainFastStatus, err.message || '保存快脑失败', 'is-error');
      showToast(err.message || '保存快脑失败', 'error', 3000);
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: true });
    }
  }

  async function saveBrainSlowModel({ silent = false } = {}) {
    if (state.brainBusy) return false;
    const provider = String(els.brainSlowProvider?.value || '').trim();
    const model = currentBrainModelValue(els.brainSlowModelSelect, els.brainSlowModel);
    if (!provider || !model) {
      setBrainStatusText(els.brainSlowStatus, '请选择服务商并填写慢脑模型 ID', 'is-error');
      return false;
    }
    state.brainBusy = true;
    setBrainStatusText(els.brainSlowStatus, '正在保存慢脑…');
    renderBrainDrawer({ preserveInputs: true });
    try {
      const payload = await apiJson('/api/intake-agent/config', {
        method: 'POST',
        body: JSON.stringify({ action: 'save', provider, model }),
      });
      state.intakeConfig = payload.config || state.intakeConfig;
      state.intakeEngines = Array.isArray(payload.engines) ? payload.engines : state.intakeEngines;
      state.intakeModels = payload.models || state.intakeModels;
      await refreshCompanionApiStatus();
      setBrainStatusText(els.brainSlowStatus, `已切换 · ${model}`, 'is-ok');
      if (!silent) showToast(`慢脑已切换为 ${model}`, 'success', 2000);
      return true;
    } catch (err) {
      setBrainStatusText(els.brainSlowStatus, err.message || '保存慢脑失败', 'is-error');
      showToast(err.message || '保存慢脑失败', 'error', 3000);
      return false;
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: true });
    }
  }

  async function testBrainModelNonBlocking(role) {
    const isSlow = role === 'slow';
    const provider = String((isSlow ? els.brainSlowProvider : els.brainFastProvider)?.value || '').trim();
    const model = currentBrainModelValue(
      isSlow ? els.brainSlowModelSelect : els.brainFastModelSelect,
      isSlow ? els.brainSlowModel : els.brainFastModel,
    );
    const statusEl = isSlow ? els.brainSlowStatus : els.brainFastStatus;
    if (!provider || !model) {
      setBrainStatusText(statusEl, '请先选择服务商与模型 ID', 'is-error');
      return;
    }
    setBrainStatusText(statusEl, '正在测试连通性…');
    try {
      const res = await apiJson('/api/whiteboards/companion/test', {
        method: 'POST',
        body: JSON.stringify({ provider, model, role: isSlow ? 'slow' : 'fast' }),
      });
      if (res.ok) {
        setBrainStatusText(statusEl, res.message || `测通 · ${res.latency_ms ?? 0}ms`, 'is-ok');
      } else {
        setBrainStatusText(statusEl, res.error || '探测未通过（不影响使用）', 'is-warn');
      }
    } catch (err) {
      setBrainStatusText(statusEl, `${err.message || '测试异常'}（不影响使用）`, 'is-warn');
    }
  }

  async function saveAndTestBrainSlow() {
    if (state.brainBusy) return;
    const saved = await saveBrainSlowModel({ silent: true });
    if (saved) await testBrainModelNonBlocking('slow');
  }

  function loadDynamicScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`脚本加载失败：${src}`));
      document.head.append(script);
    });
  }

  async function handleCompanionHotInstalled() {
    const bust = Date.now();
    const prevTel = state.monitor && typeof state.monitor.telemetry === 'function'
      ? state.monitor.telemetry(Date.now())
      : null;
    const preservedStrokes = Number(prevTel?.stroke_count ?? state.board?.stroke_count ?? 0);
    try {
      await loadDynamicScript(`/whiteboard-companion.js?v=${bust}`);
      await loadDynamicScript(`/whiteboard-stickers.js?v=${bust}`);
    } catch (_) {
      /* fallback: still attempt status refresh */
    }
    if (window.WhiteboardCompanion?.createCompanionMonitor) {
      state.monitor = window.WhiteboardCompanion.createCompanionMonitor();
      state.monitor.reset?.(Date.now(), preservedStrokes);
    }
    if (window.TugPlugins?.loadActive) {
      await window.TugPlugins.loadActive({ force: true }).catch(() => null);
    }
    await refreshCompanionApiStatus();
    if (state.companionPluginActive) {
      setCompanionMode(readPref(STORAGE_KEYS.companionMode, 'manual'));
      toggleCompanionPanel(true, { persist: true });
      if (state.board) {
        scheduleSilentPrethink(state.board);
        scheduleBoardGreeting(state.board);
      }
    }
  }

  function applyCompanionPluginAvailability(isActive) {
    const active = Boolean(isActive);
    const wasActive = state.companionPluginActive;
    state.companionPluginActive = active;

    if (els.toggleCompanionBtn) els.toggleCompanionBtn.hidden = !active;
    if (els.companionDivider) els.companionDivider.hidden = !active;

    if (!active) {
      state.companionOpen = false;
      if (els.companionPanel) els.companionPanel.hidden = true;
      if (els.resizer) els.resizer.hidden = true;
      if (els.discoverySlot && window.TugPlugins?.renderDiscoveryPrompt) {
        window.TugPlugins.renderDiscoveryPrompt({
          pluginId: 'tiyouju-companion',
          container: els.discoverySlot,
          onInstalled: () => {
            void handleCompanionHotInstalled();
          },
        });
      }
      requestAnimationFrame(() => repositionSpatialPins());
      return;
    }

    if (els.discoverySlot) {
      els.discoverySlot.replaceChildren();
      els.discoverySlot.hidden = true;
    }
    if (!wasActive) {
      const wantOpen = readPref(STORAGE_KEYS.companionOpen, '1') !== '0';
      toggleCompanionPanel(wantOpen, { persist: false });
    }
  }

  function applyCompanionStatusUI(data) {
    state.companionApi = data || state.companionApi;
    const installed = !(data?.engine_installed === false);
    applyCompanionPluginAvailability(installed);
    if (!installed) {
      return;
    }
    syncPersonaUI();
    syncAvatarUI();
    syncBrainPillUI();
    if (els.monitorLink) {
      els.monitorLink.hidden = !data?.monitor_enabled;
    }
    if (els.askAttachTeachBtn) {
      els.askAttachTeachBtn.hidden = !isCompanionStickersEnabled();
    }
    if (!data?.api_ready || !data?.vision_ready) {
      els.apiNotice.hidden = false;
      els.apiNoticeText.textContent = data?.api_ready ? '当前模型不支持看图' : '未配伴学模型';
      els.apiNotice.title = data?.reason || '请在「设置 → API 配置」或伴学插件设置中配置看图模型';
    } else {
      els.apiNotice.hidden = true;
    }
    renderCompanionFeed();
  }

  async function refreshCompanionApiStatus() {
    const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
    try {
      if (window.TugPlugins?.loadActive) {
        const snap = await window.TugPlugins.loadActive({ force: true }).catch(() => null);
        const compInfo = snap?.plugins?.['tiyouju-companion'];
        if (compInfo && (!compInfo.enabled || !compInfo.installed)) {
          applyCompanionStatusUI({ engine_installed: false });
          return;
        }
      }
      const data = await apiJson('/api/whiteboards/companion/status');
      applyCompanionStatusUI(data);
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (prevStageW > 0 && nextStageW > 0 && Math.abs(nextStageW - prevStageW) > 12) {
        requestAnimationFrame(() => reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW }));
      }
      if (state.board && state.companionPluginActive) {
        scheduleSilentPrethink(state.board);
        scheduleBoardGreeting(state.board);
      }
    } catch (_) {
      applyCompanionPluginAvailability(false);
    }
  }

  let _companionSettingsLoadPromise = null;
  function ensureCompanionPluginSettingsLoaded() {
    if (window.CompanionPluginSettings?.openModal) return Promise.resolve(window.CompanionPluginSettings);
    if (_companionSettingsLoadPromise) return _companionSettingsLoadPromise;
    _companionSettingsLoadPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = '/static/companion-plugin-settings.js?v=2';
      script.async = true;
      script.onload = () => resolve(window.CompanionPluginSettings || null);
      script.onerror = () => {
        _companionSettingsLoadPromise = null;
        resolve(null);
      };
      document.head.appendChild(script);
    });
    return _companionSettingsLoadPromise;
  }

  function togglePersonaDrawer(forceOpen) {
    if (!els.personaPopover || !els.personaPill) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.personaPopover.hidden;
    if (willOpen) {
      toggleAvatarPopover(false);
      toggleBrainDrawer(false);
    }
    if (!willOpen) {
      state.customPersonaEditing = false;
    } else {
      if (els.customPersonaName) {
        els.customPersonaName.value = String(state.companionApi?.custom_persona_name || '');
      }
      if (els.customPersonaPrompt) {
        els.customPersonaPrompt.value = String(state.companionApi?.custom_persona_prompt || '');
      }
    }
    els.personaPopover.hidden = !willOpen;
    els.personaPill.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) syncPersonaUI();
  }

  async function saveCustomPersona() {
    const name = String(els.customPersonaName?.value || '').trim();
    const prompt = String(els.customPersonaPrompt?.value || '').trim();
    if (!prompt) {
      showToast('请先用一句话描述想要的伴学性格或说话风格', 'info', 2600);
      if (els.customPersonaPrompt) els.customPersonaPrompt.focus();
      return;
    }
    if (els.saveCustomPersonaBtn) els.saveCustomPersonaBtn.disabled = true;
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({
          persona: 'custom',
          custom_persona_name: name,
          custom_persona_prompt: prompt,
        }),
      });
      state.customPersonaEditing = false;
      if (data.status) applyCompanionStatusUI(data.status);
      togglePersonaDrawer(false);
      renderCompanionFeed();
      showToast(`已切换伴学性格：${data.status?.persona_label || name || '自定义伙伴'}`, 'success', 2200);
    } catch (err) {
      showToast(err.message || '保存自定义性格失败', 'error', 3000);
    } finally {
      if (els.saveCustomPersonaBtn) els.saveCustomPersonaBtn.disabled = false;
    }
  }

  async function selectCompanionPersona(personaKey) {
    if (!PERSONA_COPY[personaKey]) return;
    if (personaKey === 'custom') {
      state.customPersonaEditing = true;
      if (els.customPersonaName && !els.customPersonaName.value) {
        els.customPersonaName.value = String(state.companionApi?.custom_persona_name || '');
      }
      if (els.customPersonaPrompt && !els.customPersonaPrompt.value) {
        els.customPersonaPrompt.value = String(state.companionApi?.custom_persona_prompt || '');
      }
      syncPersonaUI();
      if (els.customPersonaPrompt) {
        (els.customPersonaName && !els.customPersonaName.value ? els.customPersonaName : els.customPersonaPrompt).focus();
      }
      return;
    }
    state.customPersonaEditing = false;
    const prev = activePersonaKey();
    const prevLabel = state.companionApi.persona_label;
    state.companionApi.persona = personaKey;
    state.companionApi.persona_label = PERSONA_COPY[personaKey].label;
    syncPersonaUI();
    togglePersonaDrawer(false);
    renderCompanionFeed();
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({ persona: personaKey }),
      });
      if (data.status) applyCompanionStatusUI(data.status);
      showToast(`已切换伴学性格：${PERSONA_COPY[personaKey].label}`, 'success', 2000);
    } catch (err) {
      state.companionApi.persona = prev;
      state.companionApi.persona_label = prevLabel || PERSONA_COPY[prev].label;
      syncPersonaUI();
      renderCompanionFeed();
      showToast(err.message || '切换伴学性格失败', 'error', 3000);
    }
  }

  function clearGesturePending() {
    const g = state.gestureTracker;
    if (!g) return;
    clearTimeout(g.pendingTimer);
    g.pendingTimer = null;
    clearTimeout(g.askChipTimer);
    g.askChipTimer = null;
    if (g.askChipEl) {
      g.askChipEl.remove();
      g.askChipEl = null;
    }
    g.lastStroke = null;
    g.points = [];
    g.pointerId = null;
  }

  function clearManualGestureChip() {
    const g = state.gestureTracker;
    if (!g) return;
    clearTimeout(g.askChipTimer);
    g.askChipTimer = null;
    if (g.askChipEl) {
      g.askChipEl.remove();
      g.askChipEl = null;
    }
  }

  function showGestureRipple(screenX, screenY) {
    if (!els.pinLayer) return;
    const ring = document.createElement('div');
    ring.className = 'wb-gesture-ripple';
    ring.style.left = `${Math.round(screenX)}px`;
    ring.style.top = `${Math.round(screenY)}px`;
    els.pinLayer.appendChild(ring);
    setTimeout(() => ring.remove(), 1200);
  }

  function showManualGestureAskChip(screenX, screenY, gesture) {
    if (!els.pinLayer) return;
    clearManualGestureChip();
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wb-gesture-ask-chip';
    chip.style.left = `${Math.round(Math.max(76, Math.min((els.canvasStage?.clientWidth || 800) - 76, screenX)))}px`;
    chip.style.top = `${Math.round(Math.max(92, screenY))}px`;
    chip.innerHTML = '<span>?</span><span>问伴学这里</span>';
    chip.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    chip.addEventListener('click', (evt) => {
      evt.stopPropagation();
      clearManualGestureChip();
      toggleCompanionPanel(true);
      void requestCompanionCheck({ trigger: 'gesture_question', hintLevel: 1, gesture });
    });
    els.pinLayer.appendChild(chip);
    state.gestureTracker.askChipEl = chip;
    state.gestureTracker.askChipTimer = setTimeout(() => clearManualGestureChip(), 8500);
  }

  function setupQuestionMarkGestureTracker() {
    if (!els.canvasHost || !window.WhiteboardCompanion?.analyzeStroke) return;
    const tracker = state.gestureTracker;
    const getRelPos = (evt) => {
      const rect = els.canvasStage.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    els.canvasHost.addEventListener('pointerdown', (evt) => {
      clearTimeout(tracker.pendingTimer);
      tracker.pendingTimer = null;
      clearManualGestureChip();
      if (!String(state.activeTool || '').startsWith('pen-')) return;
      if (evt.pointerType === 'mouse' && evt.button !== 0) return;
      tracker.pointerId = evt.pointerId;
      tracker.startedAt = Date.now();
      tracker.lastMoveAt = tracker.startedAt;
      tracker.pauseCount = 0;
      tracker.points = [getRelPos(evt)];
    }, { passive: true });

    els.canvasHost.addEventListener('pointermove', (evt) => {
      if (tracker.pointerId === null || evt.pointerId !== tracker.pointerId) return;
      const nowMove = Date.now();
      if (tracker.lastMoveAt && nowMove - tracker.lastMoveAt >= 480) {
        tracker.pauseCount = (tracker.pauseCount || 0) + 1;
      }
      tracker.lastMoveAt = nowMove;
      const pt = getRelPos(evt);
      const prev = tracker.points[tracker.points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 3) {
        tracker.points.push(pt);
        if (tracker.points.length > 240) tracker.points.shift();
      }
    }, { passive: true });

    const finishStroke = (evt) => {
      if (tracker.pointerId === null || evt.pointerId !== tracker.pointerId) return;
      const pt = getRelPos(evt);
      tracker.points.push(pt);
      const points = tracker.points;
      const startedAt = tracker.startedAt || Date.now();
      const pauseCount = tracker.pauseCount || 0;
      tracker.pointerId = null;
      tracker.points = [];

      const now = Date.now();
      if (now - (state.lastConsumedInkAt || 0) < 420) return;
      if (!window.WhiteboardCompanion || typeof window.WhiteboardCompanion.analyzeStroke !== 'function') return;
      const analyzed = window.WhiteboardCompanion.analyzeStroke(points, now);
      if (!analyzed) return;
      const durationMs = Math.max(1, now - startedAt);
      const avgSpeed = (analyzed.pathLen / durationMs) * 1000;
      state.lastStrokeKinematics = {
        startedAt,
        endedAt: now,
        durationMs,
        pathLen: analyzed.pathLen,
        avgSpeed,
        pauseCount,
        hesitant: Boolean(pauseCount >= 1 || (durationMs >= 1600 && avgSpeed < 95 && analyzed.pathLen >= 24)),
      };

      const detected = window.WhiteboardCompanion.detectQuestionMarkGesture(tracker.lastStroke, analyzed);
      if (detected) {
        tracker.lastStroke = null;
        const stageW = els.canvasStage.clientWidth || 1000;
        const stageH = els.canvasStage.clientHeight || 600;
        const normX = Math.round(Math.max(24, Math.min(976, (detected.centerX / stageW) * 1000)));
        const normY = Math.round(Math.max(24, Math.min(976, (detected.centerY / stageH) * 1000)));
        const gesture = { kind: 'question_mark', x: normX, y: normY };

        showGestureRipple(detected.centerX, detected.centerY);

        const isAutoMode = Boolean(state.monitor && state.monitor.getMode() === 'restrained');
        const hasAnyBrain = Boolean(state.companionApi.api_ready || state.companionApi.fast_brain?.ready);
        if (isAutoMode && hasAnyBrain && now - tracker.lastTriggeredAt >= 4000) {
          if (els.rhythmPhase) els.rhythmPhase.textContent = '收到你的小问号…';
          clearTimeout(tracker.pendingTimer);
          tracker.pendingTimer = setTimeout(() => {
            tracker.pendingTimer = null;
            tracker.lastTriggeredAt = Date.now();
            toggleCompanionPanel(true);
            void requestCompanionCheck({ trigger: 'gesture_question', hintLevel: 1, gesture });
          }, 850);
        } else {
          showManualGestureAskChip(detected.centerX, detected.centerY, gesture);
        }
        return;
      }
      tracker.lastStroke = analyzed;
    };

    els.canvasHost.addEventListener('pointerup', finishStroke, { passive: true });
    els.canvasHost.addEventListener('pointercancel', () => {
      tracker.pointerId = null;
      tracker.points = [];
    }, { passive: true });
  }

  function buddyAvatarMarkup(size = 26) {
    const info = activeAvatarInfo();
    if (info.url) {
      const presetAttr = info.presetKey ? ` data-avatar-preset="${escapeHtml(info.presetKey)}"` : '';
      return `<img class="wb-avatar-img" src="${escapeHtml(info.url)}"${presetAttr} width="${size}" height="${size}" alt="" aria-hidden="true">`;
    }
    return [
      `<svg class="wb-buddy-svg" viewBox="0 0 48 48" width="${size}" height="${size}" fill="none" aria-hidden="true">`,
      '  <path class="wb-buddy-stem" d="M24 13.5C24 9.5 25.8 7 27.6 5.8" stroke="#166534" stroke-width="2.4" stroke-linecap="round"/>',
      '  <path class="wb-buddy-leaf" d="M25.6 10.6C27.2 4.6 34.4 3.4 37.8 6.8C35.8 11.4 30.2 13.2 25.6 10.6Z" fill="#22B573"/>',
      '  <path d="M27.4 9.8C30 8.6 32.8 7.7 35.4 7.2" stroke="#D1FAE5" stroke-width="1.2" stroke-linecap="round"/>',
      '  <circle class="wb-buddy-body" cx="24" cy="27.5" r="15.8" fill="#FF842D"/>',
      '  <ellipse cx="18.2" cy="19.6" rx="5.2" ry="2.7" transform="rotate(-24 18.2 19.6)" fill="#FFF4E6" opacity="0.52"/>',
      '  <ellipse cx="15.2" cy="29.8" rx="2.7" ry="1.6" fill="#FF5A36" opacity="0.34"/>',
      '  <ellipse cx="32.8" cy="29.8" rx="2.7" ry="1.6" fill="#FF5A36" opacity="0.34"/>',
      '  <g class="wb-buddy-eyes">',
      '    <rect x="17.3" y="23.8" width="3.1" height="4.4" rx="1.55" fill="#2C1A0E"/>',
      '    <rect x="27.6" y="23.8" width="3.1" height="4.4" rx="1.55" fill="#2C1A0E"/>',
      '    <circle cx="18.3" cy="25.0" r="0.75" fill="#FFFFFF"/>',
      '    <circle cx="28.6" cy="25.0" r="0.75" fill="#FFFFFF"/>',
      '  </g>',
      '  <g class="wb-buddy-glasses">',
      '    <circle cx="18.9" cy="26.0" r="4.1" stroke="#3F2A1D" stroke-width="1.4" fill="rgba(255,255,255,0.18)"/>',
      '    <circle cx="29.1" cy="26.0" r="4.1" stroke="#3F2A1D" stroke-width="1.4" fill="rgba(255,255,255,0.18)"/>',
      '    <path d="M23.0 26.0H25.0" stroke="#3F2A1D" stroke-width="1.4"/>',
      '  </g>',
      '  <path class="wb-buddy-mouth" d="M21.0 31.3Q24 33.9 27.0 31.3" stroke="#2C1A0E" stroke-width="1.8" stroke-linecap="round"/>',
      '</svg>',
    ].join('');
  }

  function wrapWithBuddyAvatar(contentNode, { thinking = false, continuation = false } = {}) {
    const row = document.createElement('div');
    row.className = `wb-tip-row${thinking ? ' is-thinking' : ''}${continuation ? ' is-followup' : ''}`;
    const avatar = document.createElement('div');
    avatar.className = `wb-mini-avatar${continuation ? ' is-spacer' : ''}`;
    avatar.setAttribute('aria-hidden', 'true');
    if (!continuation) {
      avatar.innerHTML = buddyAvatarMarkup(24);
    }
    row.append(avatar, contentNode);
    return row;
  }

  function renderCompanionFeed() {
    const feed = els.companionFeed;
    if (!feed) return;
    const visibleTips = state.companionTips.filter((t) => !t.dismissed);
    feed.innerHTML = '';

    if (visibleTips.length === 0 && !state.solutionRevealed && !state.pendingUser) {
      const card = document.createElement('div');
      card.id = 'wbCalmEmpty';
      card.className = 'wb-calm-card';
      const isAutoMode = Boolean(state.monitor && state.monitor.getMode() === 'restrained');
      const pCopy = PERSONA_COPY[activePersonaKey()] || PERSONA_COPY.lively;
      const subText = isAutoMode ? pCopy.calmAuto : pCopy.calmManual;
      card.innerHTML = [
        `<div class="wb-calm-mascot" aria-hidden="true">${buddyAvatarMarkup(58)}</div>`,
        `<div class="wb-calm-title">${escapeHtml(pCopy.calmTitle)}</div>`,
        `<div id="wbCalmSub" class="wb-calm-sub">${escapeHtml(subText)}</div>`,
      ].join('');
      const starters = document.createElement('div');
      starters.className = 'wb-starter-pills';
      const s1 = document.createElement('button');
      s1.type = 'button';
      s1.className = 'wb-starter-pill';
      s1.textContent = '这题从哪下手？';
      s1.addEventListener('click', () => {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 1 });
      });
      const s2 = document.createElement('button');
      s2.type = 'button';
      s2.className = 'wb-starter-pill is-sage';
      s2.textContent = '先看一眼画布';
      s2.addEventListener('click', () => {
        void requestCompanionCheck({ trigger: 'manual_check', hintLevel: 1 });
      });
      starters.append(s1, s2);
      card.appendChild(starters);
      feed.appendChild(card);
      return;
    }

    visibleTips.forEach((tip, tipIdx) => {
      const isLatestTip = tipIdx === visibleTips.length - 1;
      if (tip.user_message || tip.user_image_url) {
        const userBubble = document.createElement('div');
        userBubble.className = `wb-msg-user${tip.user_image_url ? ' has-image' : ''}`;
        if (tip.user_image_url) {
          const uImg = document.createElement('img');
          uImg.className = 'wb-msg-user-img';
          uImg.src = String(tip.user_image_url);
          uImg.alt = '我发送的图片';
          uImg.loading = 'lazy';
          userBubble.appendChild(uImg);
        }
        if (tip.user_message) {
          const uText = document.createElement('span');
          uText.textContent = tip.user_message;
          userBubble.appendChild(uText);
        }
        feed.appendChild(userBubble);
      }

      const card = document.createElement('article');
      const isCelebrate = tip.action === 'celebrate_wrap' || tip.status === 'completed';
      const statusCls = isCelebrate
        ? 'is-celebrate'
        : tip.status === 'minor_slip'
          ? 'is-minor_slip'
          : tip.urgency === 'nudge'
            ? 'is-nudge'
            : '';
      const isContinuation = Boolean(
        tip.is_followup && !tip.user_message && !tip.user_image_url && tipIdx > 0,
      );
      card.className = `wb-tip-card ${statusCls}${tip.collapsed ? ' is-collapsed' : ''}${tip.streaming ? ' is-streaming' : ''}${isContinuation ? ' is-followup' : ''}`;
      card.dataset.tipId = tip.id;

      if (tip.collapsed) {
        const row = document.createElement('div');
        row.className = 'wb-tip-collapsed-row';
        const preview = document.createElement('span');
        preview.className = 'wb-tip-collapsed-text';
        renderMathText(preview, tip.headline || '有个小想法，要听听吗？');
        row.appendChild(preview);
        card.appendChild(row);

        const actions = document.createElement('div');
        actions.className = 'wb-tip-actions';
        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        expandBtn.className = 'wb-inline-chip is-primary';
        expandBtn.textContent = '听听看';
        expandBtn.addEventListener('click', () => {
          tip.collapsed = false;
          state.unansweredAutoTips = 0;
          state.lastUserActivityAt = Date.now();
          renderCompanionFeed();
          updateRhythmUI();
        });
        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'wb-inline-chip is-quiet';
        dismissBtn.textContent = '我再想想';
        dismissBtn.addEventListener('click', () => {
          tip.dismissed = true;
          if (state.monitor) state.monitor.snooze(5 * 60_000);
          renderCompanionFeed();
          updateRhythmUI();
        });
        actions.append(expandBtn, dismissBtn);
        card.appendChild(actions);
        feed.appendChild(wrapWithBuddyAvatar(card));
        return;
      }

      const body = document.createElement('div');
      body.className = 'wb-tip-body';
      const msgText = String(tip.suggestion || tip.headline || '').trim();
      const sg = document.createElement('div');
      sg.className = 'wb-stream-text';
      if (tip.streaming) {
        renderStreamingText(sg, tip.suggestion || '');
      } else {
        renderMathText(sg, msgText);
      }
      body.appendChild(sg);

      if (isCompanionStickersEnabled() && !tip.streaming && !tip.deepPending && tip.sticker && window.WhiteboardStickers) {
        const stickerEl = window.WhiteboardStickers.createStickerElement(tip.sticker);
        if (stickerEl) body.appendChild(stickerEl);
      }
      if (isCompanionStickersEnabled() && !tip.streaming && !tip.deepPending && tip.learned_sticker) {
        const ls = tip.learned_sticker;
        const pill = document.createElement('div');
        pill.className = 'wb-learned-sticker-pill';
        const emLabel = ls.emotion_label || ls.emotion || '已归类';
        pill.textContent = ls.duplicate
          ? `已认识这张表情包 · ${emLabel}`
          : `已学会表情包 · ${emLabel}`;
        body.appendChild(pill);
      }

      const lv = Number(tip.hint_level || 1);
      const actions = document.createElement('div');
      actions.className = 'wb-tip-actions';
      if (tip.streaming) {
        /* streaming in progress: hold action chips until final done */
      } else if (tip.isGreetingCheck && !tip.deepPending) {
        const helpBtn = document.createElement('button');
        helpBtn.type = 'button';
        helpBtn.className = 'wb-inline-chip is-primary';
        helpBtn.textContent = '给点方向';
        helpBtn.addEventListener('click', () => {
          tip.isGreetingCheck = false;
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 1 });
        });
        const laterBtn = document.createElement('button');
        laterBtn.type = 'button';
        laterBtn.className = 'wb-inline-chip is-quiet';
        laterBtn.textContent = '我再想想';
        laterBtn.addEventListener('click', () => {
          tip.isGreetingCheck = false;
          renderCompanionFeed();
        });
        actions.append(helpBtn, laterBtn);
      } else if (isCelebrate) {
        if (state.questionIndex < state.questionQueue.length - 1) {
          const nextBtn = document.createElement('button');
          nextBtn.type = 'button';
          nextBtn.className = 'wb-inline-chip';
          nextBtn.textContent = '下一题 ›';
          nextBtn.addEventListener('click', () => {
            state.questionIndex += 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          });
          actions.appendChild(nextBtn);
        }
      } else if (isLatestTip && lv < 4 && !tip.isLocalSystem && !tip.deepPending && !tip.wasGreeting && !tip.is_bridge) {
        const nextLv = Math.min(4, Math.max(lv + 1, Number(tip.next_hint_level || lv + 1)));
        const deeperBtn = document.createElement('button');
        deeperBtn.type = 'button';
        deeperBtn.className = 'wb-inline-chip is-quiet';
        deeperBtn.textContent = '再点拨一步 ›';
        deeperBtn.addEventListener('click', () => {
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: nextLv });
        });
        actions.appendChild(deeperBtn);
      }

      if (Array.isArray(tip.mappedVisualCues) && tip.mappedVisualCues.length > 0 && !tip.deepPending) {
        const cueBtn = document.createElement('button');
        cueBtn.type = 'button';
        cueBtn.className = 'wb-inline-chip';
        cueBtn.textContent = '重显指引';
        cueBtn.addEventListener('click', () => replayVisualCues(tip.mappedVisualCues));
        actions.appendChild(cueBtn);
      }
      card.appendChild(body);
      if (actions.childElementCount > 0) card.appendChild(actions);
      feed.appendChild(
        wrapWithBuddyAvatar(card, {
          thinking: Boolean(tip.streaming),
          continuation: isContinuation,
        }),
      );
      if (tip.deepPending && !tip.streaming) {
        const thinkBubble = document.createElement('div');
        thinkBubble.className = 'wb-typing-bubble wb-deep-thinking-bubble';
        thinkBubble.dataset.forTipId = tip.id;
        thinkBubble.setAttribute('aria-label', tip.thinkingCaption || '思考中…');
        thinkBubble.innerHTML = `<span class="wb-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="wb-typing-caption">${escapeHtml(tip.thinkingCaption || '思考中…')}</span>`;
        feed.appendChild(wrapWithBuddyAvatar(thinkBubble, { thinking: true, continuation: true }));
      }
    });

    if (state.pendingUser) {
      // 乐观上屏：点发送的瞬间就显示用户气泡（含刚发的图片/表情包）与「正在输入」
      const pendingBubble = document.createElement('div');
      pendingBubble.className = `wb-msg-user${state.pendingUser.imageUrl ? ' has-image' : ''}`;
      if (state.pendingUser.imageUrl) {
        const pImg = document.createElement('img');
        pImg.className = 'wb-msg-user-img';
        pImg.src = state.pendingUser.imageUrl;
        pImg.alt = '待发送图片';
        pendingBubble.appendChild(pImg);
      }
      if (state.pendingUser.text) {
        const pText = document.createElement('span');
        pText.textContent = state.pendingUser.text;
        pendingBubble.appendChild(pText);
      }
      feed.appendChild(pendingBubble);
      const typing = document.createElement('div');
      typing.className = 'wb-typing-bubble';
      typing.setAttribute('aria-label', '正在输入');
      typing.innerHTML = '<span class="wb-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>';
      feed.appendChild(wrapWithBuddyAvatar(typing, { thinking: true }));
    }

    if (state.solutionRevealed) {
      renderReferenceSolutionCard(feed);
    }

    feed.scrollTop = feed.scrollHeight;
  }

  function renderReferenceSolutionCard(feed) {
    const q = state.board && state.board.question;
    const ref = q && q.reference_solution;
    const box = document.createElement('section');
    box.className = 'wb-ref-card';
    const title = document.createElement('div');
    title.className = 'wb-ref-title';
    title.innerHTML = `<span>${escapeHtml((ref && ref.source_label) || '参考解析')}</span>`;
    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'wb-btn is-sm is-ghost';
    hideBtn.textContent = '收起';
    hideBtn.addEventListener('click', () => {
      state.solutionRevealed = false;
      renderCompanionFeed();
    });
    title.appendChild(hideBtn);
    box.appendChild(title);

    if (ref && (ref.answer || ref.analysis || (ref.figures && ref.figures.length))) {
      if (ref.answer) {
        const ans = document.createElement('div');
        ans.className = 'wb-ref-section';
        renderMathText(ans, `答案：${ref.answer}`);
        box.appendChild(ans);
      }
      if (ref.analysis) {
        const ana = document.createElement('div');
        ana.className = 'wb-ref-section';
        renderMathText(ana, ref.analysis);
        box.appendChild(ana);
      }
      if (Array.isArray(ref.figures) && ref.figures.length) {
        const figs = document.createElement('div');
        figs.className = 'wb-ref-figures';
        ref.figures.forEach((fig) => {
          if (fig && fig.url) {
            const img = document.createElement('img');
            img.src = fig.url;
            img.alt = '参考解析配图';
            figs.appendChild(img);
          }
        });
        box.appendChild(figs);
      }
    } else {
      const emptyRef = document.createElement('div');
      emptyRef.className = 'wb-ref-section';
      emptyRef.textContent = '这道题目前还没有保存参考解析。可以点击下方「Lv.3 验算」或直接向伴学助手提问。';
      box.appendChild(emptyRef);
    }
    feed.appendChild(box);
  }

  function hasBalancedInlineMath(text) {
    const str = String(text || '');
    if (!str.includes('$')) return false;
    let count = 0;
    for (let i = 0; i < str.length; i += 1) {
      if (str[i] === '\\') {
        i += 1;
        continue;
      }
      if (str[i] === '$') count += 1;
    }
    return count >= 2 && count % 2 === 0;
  }

  function renderStreamingText(container, text) {
    if (!container) return;
    const content = String(text || '');
    if (content && hasBalancedInlineMath(content)) {
      renderMathText(container, content);
    } else {
      container.textContent = content;
      container.style.whiteSpace = 'pre-wrap';
    }
    const caret = document.createElement('span');
    caret.className = 'wb-stream-caret';
    caret.setAttribute('aria-hidden', 'true');
    container.appendChild(caret);
  }

  function scheduleStreamingTipPaint(tip) {
    if (!tip) return;
    if (typeof tip.streamTarget !== 'string') {
      tip.streamTarget = String(tip.suggestion || '');
    }
    const reducedMotion = Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
    state.streamPendingTipId = tip.id;
    if (state.streamRafId) return;

    const stepFrame = () => {
      state.streamRafId = null;
      const targetId = state.streamPendingTipId;
      const activeTip = state.companionTips.find((item) => item.id === targetId);
      if (!activeTip || !activeTip.streaming || !els.companionFeed) {
        state.streamPendingTipId = '';
        return;
      }
      const target = String(activeTip.streamTarget || '');
      const current = String(activeTip.suggestion || '');
      if (current.length < target.length) {
        const remaining = target.length - current.length;
        const step = reducedMotion ? remaining : Math.max(1, Math.min(8, Math.ceil(remaining / 8)));
        activeTip.suggestion = target.slice(0, current.length + step);
      }
      const card = els.companionFeed.querySelector(`.wb-tip-card[data-tip-id="${targetId}"]`);
      const textEl = card ? card.querySelector('.wb-stream-text') : null;
      if (textEl) {
        renderStreamingText(textEl, activeTip.suggestion || '');
        els.companionFeed.scrollTop = els.companionFeed.scrollHeight;
      } else {
        renderCompanionFeed();
      }
      if ((activeTip.suggestion || '').length < target.length) {
        state.streamRafId = requestAnimationFrame(stepFrame);
      } else {
        state.streamPendingTipId = '';
        if (typeof activeTip._onStreamDrain === 'function') {
          const cb = activeTip._onStreamDrain;
          activeTip._onStreamDrain = null;
          cb();
        }
      }
    };

    state.streamRafId = requestAnimationFrame(stepFrame);
  }

  function waitForStreamReveal(tip, finalText, { maxWaitMs = 420 } = {}) {
    if (!tip || !tip.streaming) return Promise.resolve();
    const target = String(finalText || tip.streamTarget || tip.suggestion || '');
    tip.streamTarget = target;
    if ((tip.suggestion || '').length >= target.length) return Promise.resolve();
    scheduleStreamingTipPaint(tip);
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        tip._onStreamDrain = null;
        resolve();
      };
      tip._onStreamDrain = finish;
      setTimeout(finish, maxWaitMs);
    });
  }

  function collectCompanionSocialContext(nowMs, currentStrokeCount) {
    const visibleTips = Array.isArray(state.companionTips) ? state.companionTips.filter((t) => !t.dismissed) : [];
    const hasUnreadCollapsed = visibleTips.some((t) => Boolean(t.collapsed));
    const out = {
      unanswered_auto_tips: Math.max(0, Number(state.unansweredAutoTips || 0)),
      has_unread_collapsed: hasUnreadCollapsed,
    };
    if (Number(state.lastCompanionSpokenAt || 0) > 0 && nowMs >= state.lastCompanionSpokenAt) {
      out.last_spoken_age_seconds = Math.max(0, Math.floor((nowMs - state.lastCompanionSpokenAt) / 1000));
      if (state.strokesAtLastCompanionTip !== null && Number.isFinite(Number(state.strokesAtLastCompanionTip))) {
        out.strokes_since_last_tip = Math.max(
          0,
          Number(currentStrokeCount || 0) - Number(state.strokesAtLastCompanionTip),
        );
      }
    }
    return out;
  }

  function recordCompanionSpoken({ nowMs = Date.now(), strokeCount = 0, isAuto = false } = {}) {
    state.lastCompanionSpokenAt = nowMs;
    state.strokesAtLastCompanionTip = Math.max(0, Number(strokeCount || 0));
    if (isAuto) {
      state.unansweredAutoTips = Number(state.unansweredAutoTips || 0) + 1;
    } else {
      state.unansweredAutoTips = 0;
    }
  }

  async function requestCompanionCheck({
    trigger = 'manual_check',
    hintLevel = 1,
    userMessage = '',
    userImageDataUrl = '',
    teachSticker = false,
    blankPrompt = false,
    gesture = null,
  } = {}) {
    if (!state.board) return;
    const isAuto = trigger.startsWith('auto_');
    const isSilentAuto = isAuto && trigger !== 'auto_greeting';
    if (isAuto && state.companionBusy) return;
    const dualMode = state.companionApi.dual_mode || 'dual';
    const fastReady = Boolean(state.companionApi.fast_brain?.ready);
    const deepReady = Boolean(state.companionApi.deep_brain?.ready);
    if (isAuto && !state.companionApi.api_ready && !fastReady) return;
    // Barge-In：正在流式输出或深度思考时用户主动发新提问/点按钮，中断旧轮次但绝不撤回已说出的旧气泡
    if (!isAuto && state.companionBusy) {
      abortPendingDeepThink({ removeStallTip: false });
    }
    if (!isAuto && trigger !== 'auto_greeting') {
      state.lastUserActivityAt = Date.now();
      state.unansweredGreetingCount = 0;
      state.unansweredAutoTips = 0;
    }

    const seq = ++state.companionSeq;
    const turnId = ++state.companionTurnId;
    const boardId = state.board.id;
    const firstBrain = (dualMode === 'deep_only' || !fastReady) ? 'deep' : 'fast';
    if ((userMessage || userImageDataUrl) && !isAuto) {
      state.pendingUser = { seq, text: userMessage, imageUrl: userImageDataUrl };
      renderCompanionFeed();
    }
    const clearPendingUser = () => {
      if (state.pendingUser && state.pendingUser.seq === seq) {
        state.pendingUser = null;
        renderCompanionFeed();
      }
    };

    const fastController = new AbortController();
    state.fastAbortController = fastController;
    state.companionBusy = true;
    state.companionBusyBrain = firstBrain;
    state.companionBusyIsAuto = isSilentAuto;
    state.activeThinkingCaption = '';
    if (state.monitor) state.monitor.setInFlight(true);
    if (!isAuto && state.monitor && typeof state.monitor.extendBudget === 'function') {
      const b = state.monitor.budgetInfo ? state.monitor.budgetInfo() : null;
      if (b && b.exhausted) state.monitor.extendBudget(5);
    }
    updateRhythmUI();

    let handoffStarted = false;
    let tip = null;
    const tipId = `${Date.now()}-${seq}`;
    try {
      await ensureQuestionCardRegions();
      const nowCapture = Date.now();
      const spatiotemporal = computeCanvasSpatiotemporalState(nowCapture);
      const captureInfo = await captureViewportSnapshotForCompanion({
        interactive: !isAuto,
        fullBoard: trigger === 'done_check',
        spatiotemporal,
      });
      const snapshot = captureInfo.dataUrl;
      const recentCloseupSnapshot = captureInfo.recentCloseupDataUrl || '';
      const diagnosticOverlaySnapshot = captureInfo.diagnosticOverlayDataUrl || '';
      const capturedStrokeEls = Array.isArray(captureInfo.capturedStrokeElements) ? captureInfo.capturedStrokeElements : [];
      const newStrokeEls = Array.isArray(captureInfo.newStrokeElements) ? captureInfo.newStrokeElements : [];
      const previousSnapshot = state.lastCheckedSnapshot || '';
      const telemetry = state.monitor ? state.monitor.telemetry(nowCapture) : {};
      const socialContext = collectCompanionSocialContext(nowCapture, telemetry.stroke_count);
      const spatialContext = collectCanvasSpatialContext(
        newStrokeEls,
        spatiotemporal,
        Boolean(captureInfo.hasTemporalOverlay),
        captureInfo.perceptualLayers || null,
      );
      if (spatialContext) {
        telemetry.spatial_context = spatialContext;
      }
      const filmstripDataUrl =
        firstBrain === 'deep' && captureInfo.cleanMainForFilmstrip
          ? await buildTemporalFilmstripDataUrl(captureInfo.cleanMainForFilmstrip, nowCapture)
          : '';
      const currDiffEntries = buildStrokeDiffEntries();
      const canvasDiff = computeCanvasSpatialDiff(state.lastSentStrokeSnapshot, currDiffEntries, {
        recentErases: telemetry.recent_erases,
        recentUndos: telemetry.recent_undos,
      });
      const capturedFullBoard = Boolean(captureInfo.capturedFullBoard);

      const markCapturedStrokesSeen = () => {
        if (trigger === 'auto_greeting') return;
        if (newStrokeEls.length > 0) {
          state.lastBatchStrokeElements = newStrokeEls.slice();
        }
        capturedStrokeEls.forEach((el) => state.seenStrokeElements.add(el));
        state.lastSentStrokeSnapshot = currDiffEntries;
      };

      let payloadGesture = gesture;
      if (
        gesture &&
        captureInfo &&
        captureInfo.screenW > 0 &&
        captureInfo.screenH > 0
      ) {
        if (captureInfo.canvasBounds && captureInfo.viewport && window.jsdraw?.Vec2) {
          const gxPx = (Number(gesture.x || 500) / 1000) * captureInfo.screenW;
          const gyPx = (Number(gesture.y || 500) / 1000) * captureInfo.screenH;
          const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(gxPx, gyPx));
          if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
            const rx = Math.round(Math.max(0, Math.min(1000, ((worldPt.x - captureInfo.canvasBounds.minX) / captureInfo.canvasBounds.width) * 1000)));
            const ry = Math.round(Math.max(0, Math.min(1000, ((worldPt.y - captureInfo.canvasBounds.minY) / captureInfo.canvasBounds.height) * 1000)));
            payloadGesture = { ...gesture, x: rx, y: ry };
          }
        } else if (captureInfo.crop && captureInfo.crop.cropped) {
          const gxPx = (Number(gesture.x || 500) / 1000) * captureInfo.screenW;
          const gyPx = (Number(gesture.y || 500) / 1000) * captureInfo.screenH;
          const rx = Math.round(Math.max(0, Math.min(1000, ((gxPx - captureInfo.crop.x) / captureInfo.crop.w) * 1000)));
          const ry = Math.round(Math.max(0, Math.min(1000, ((gyPx - captureInfo.crop.y) / captureInfo.crop.h) * 1000)));
          payloadGesture = { ...gesture, x: rx, y: ry };
        }
      }

      const data = await apiStreamCompanion(
        `/api/whiteboards/${encodeURIComponent(boardId)}/companion/check`,
        {
          trigger,
          hint_level: hintLevel,
          brain: firstBrain,
          turn_id: turnId,
          user_message: userMessage,
          user_image_data_url: userImageDataUrl,
          teach_sticker: Boolean(isCompanionStickersEnabled() && teachSticker),
          gesture: payloadGesture,
          snapshot_data_url: snapshot,
          previous_snapshot_data_url: firstBrain === 'deep' ? previousSnapshot : '',
          recent_strokes_snapshot_data_url: recentCloseupSnapshot,
          diagnostic_overlay_data_url: diagnosticOverlaySnapshot,
          temporal_filmstrip_data_url: filmstripDataUrl,
          canvas_diff: canvasDiff,
          captured_full_board: capturedFullBoard,
          social_context: socialContext,
          telemetry,
        },
        {
          signal: fastController.signal,
          onThinking: (caption) => {
            if (seq !== state.companionSeq) return;
            state.activeThinkingCaption = caption;
            updateRhythmUI();
          },
          onDelta: (piece) => {
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (!tip) {
              const firstChars = piece.slice(0, 2);
              tip = {
                id: tipId,
                trigger,
                brain: firstBrain,
                action: 'soft_whisper',
                hint_level: hintLevel,
                status: 'on_track',
                urgency: 'gentle',
                detected_stage: '沟通中',
                headline: '',
                suggestion: firstChars,
                streamTarget: piece,
                streaming: true,
                deepPending: false,
                is_bridge: false,
                is_followup: false,
                thinkingCaption: '',
                isGreetingCheck: false,
                wasGreeting: false,
                next_hint_level: Math.min(4, hintLevel + 1),
                user_message: userMessage,
                user_image_url: userImageDataUrl,
                collapsed: false,
                dismissed: false,
              };
              if (state.pendingUser && state.pendingUser.seq === seq) state.pendingUser = null;
              state.companionTips.push(tip);
              renderCompanionFeed();
              updateRhythmUI();
              if (piece.length > firstChars.length) scheduleStreamingTipPaint(tip);
            } else {
              tip.streamTarget = `${tip.streamTarget ?? tip.suggestion ?? ''}${piece}`;
              scheduleStreamingTipPaint(tip);
            }
          },
        },
      );
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;

      const now = Date.now();
      if (state.monitor) {
        state.monitor.markChecked(now, {
          countAsBlankPrompt: blankPrompt,
          isAuto: isAuto && trigger !== 'auto_greeting',
          isGreeting: trigger === 'auto_greeting',
        });
      }

      const res = data.result || {};
      if (trigger === 'auto_greeting' && !data.skipped && res.should_speak) {
        state.lastGreetingAt = now;
        state.unansweredGreetingCount = Number(state.unansweredGreetingCount || 0) + 1;
      }
      const shouldHandoff = Boolean(
        firstBrain === 'fast' &&
        dualMode === 'dual' &&
        deepReady &&
        !data.skipped &&
        res.need_deep === true,
      );
      const thinkingCaption = String(res.thinking_caption || '').trim() || '思考中…';

      if (!shouldHandoff && !data.skipped) {
        if (snapshot) {
          state.lastCheckedSnapshot = await downscaleDataUrl(snapshot, 720);
        }
        markCapturedStrokesSeen();
      }

      if (trigger !== 'auto_greeting' && state.monitor && typeof state.monitor.applyAgentSchedule === 'function') {
        state.monitor.applyAgentSchedule(
          {
            nextCheckInSeconds: res.next_check_in_seconds,
            wakeOn: res.wake_on,
            action: res.action,
          },
          now,
        );
      }
      if (data.skipped) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        return;
      }

      if (typeof res.progress_percent === 'number' && res.progress_percent > 0) {
        setProgressPercent(res.progress_percent);
      }

      const action = String(res.action || (res.should_speak ? 'soft_whisper' : 'stay_silent'));

      if (action === 'stay_silent' && !res.should_speak && !shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        return;
      }

      if (action === 'quiet_nod' && !res.should_speak && !shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        state.quietNodText = String(res.headline || '思路很稳').slice(0, 12);
        state.quietNodUntil = Date.now() + 8_000;
        if (res.avatar_mood) setTransientAvatarMood(res.avatar_mood, 8_000);
        updateRhythmUI();
        return;
      }

      const hasCardText = Boolean(res.suggestion || res.headline);
      if (isSilentAuto && shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          tip = null;
          renderCompanionFeed();
        }
      } else if ((res.should_speak || shouldHandoff) && hasCardText) {
        const finalCollapsed = shouldHandoff
          ? false
          : window.WhiteboardCompanion.shouldStartCollapsed({
              trigger,
              action,
              knock: typeof res.knock === 'boolean' ? res.knock : undefined,
              status: res.status || 'on_track',
              urgency: res.urgency || 'gentle',
            });
        if (tip) {
          const finalText = res.suggestion || (res.pin && res.pin.note) || res.headline || tip.suggestion;
          if (tip.streaming && !finalCollapsed) {
            await waitForStreamReveal(tip, finalText);
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
          }
          tip.streaming = false;
          tip.streamTarget = finalText;
          tip.action = action;
          tip.status = res.status || 'on_track';
          tip.urgency = res.urgency || 'gentle';
          tip.detected_stage = res.detected_stage || '';
          tip.headline = res.headline || '';
          tip.suggestion = finalText;
          tip.avatar_mood = res.avatar_mood || '';
          tip.sticker = !isCompanionStickersEnabled() || shouldHandoff ? null : (res.sticker || null);
          tip.learned_sticker = isCompanionStickersEnabled() ? (res.learned_sticker || null) : null;
          if (tip.learned_sticker?.url) tip.user_image_url = tip.learned_sticker.url;
          else if (userImageDataUrl && !tip.user_image_url) tip.user_image_url = userImageDataUrl;
          tip.deepPending = shouldHandoff;
          tip.is_bridge = shouldHandoff;
          tip.thinkingCaption = shouldHandoff ? thinkingCaption : '';
          tip.isGreetingCheck = Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff);
          tip.wasGreeting = Boolean(
            (trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff) || trigger === 'auto_greeting',
          );
          tip.next_hint_level = Math.min(4, Math.max(hintLevel + 1, Number(res.next_hint_level || hintLevel + 1)));
          tip.collapsed = finalCollapsed;
        } else {
          tip = {
            id: tipId,
            trigger,
            brain: firstBrain,
            action,
            hint_level: hintLevel,
            status: res.status || 'on_track',
            urgency: res.urgency || 'gentle',
            detected_stage: res.detected_stage || '',
            headline: res.headline || '',
            suggestion: res.suggestion || (res.pin && res.pin.note) || res.headline || '',
            avatar_mood: res.avatar_mood || '',
            sticker: !isCompanionStickersEnabled() || shouldHandoff ? null : (res.sticker || null),
            learned_sticker: isCompanionStickersEnabled() ? (res.learned_sticker || null) : null,
            streaming: false,
            deepPending: shouldHandoff,
            is_bridge: shouldHandoff,
            thinkingCaption: shouldHandoff ? thinkingCaption : '',
            isGreetingCheck: Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff),
            wasGreeting: Boolean(
              (trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff) || trigger === 'auto_greeting',
            ),
            next_hint_level: Math.min(4, Math.max(hintLevel + 1, Number(res.next_hint_level || hintLevel + 1))),
            user_message: userMessage,
            user_image_url: (isCompanionStickersEnabled() ? res.learned_sticker?.url : '') || userImageDataUrl,
            collapsed: finalCollapsed,
            dismissed: false,
          };
          if (state.pendingUser && state.pendingUser.seq === seq) state.pendingUser = null;
          state.companionTips.push(tip);
        }
        renderCompanionFeed();
        if (!shouldHandoff && res.should_speak) {
          const curStrokes = state.monitor ? state.monitor.telemetry(now).stroke_count : telemetry.stroke_count || 0;
          recordCompanionSpoken({ nowMs: now, strokeCount: curStrokes, isAuto });
        }
      }

      const suppressAutoOverlay = isSilentAuto && (shouldHandoff || Boolean(tip && tip.collapsed));
      if (res.pin && res.pin.note && !suppressAutoOverlay) {
        addSpatialPin(res.pin, captureInfo, hasCardText ? tipId : '');
      }
      if (Array.isArray(res.visual_cues) && res.visual_cues.length > 0 && !suppressAutoOverlay) {
        const mappedCues = showVisualCues(res.visual_cues, captureInfo);
        if (tip && mappedCues.length > 0) {
          tip.mappedVisualCues = mappedCues;
          renderCompanionFeed();
        }
      }
      if (!shouldHandoff) {
        if (res.avatar_mood) setTransientAvatarMood(res.avatar_mood);
        state.memoryInteractionEpoch += 1;
        if (action === 'celebrate_wrap' || res.status === 'completed') {
          triggerSilentDream('wrap_up', boardId);
        }
      }
      updateRhythmUI();

      // Stage 2：快脑判断需要认真推演时，后台接力推理脑并以紧邻新气泡流式续说（绝不撤回或覆写第一条气泡）
      if (shouldHandoff) {
        handoffStarted = true;
        state.companionBusyBrain = 'deep';
        state.companionBusyIsAuto = isSilentAuto;
        state.activeThinkingCaption = thinkingCaption;
        state.deepStartedStrokeCount = Number(
          state.monitor ? state.monitor.telemetry(Date.now()).stroke_count : telemetry.stroke_count || 0,
        );
        const deepController = new AbortController();
        state.deepAbortController = deepController;
        updateRhythmUI();
        const fastTip = isSilentAuto ? null : tip;
        const fastSummary = String(res.suggestion || res.headline || '').trim();
        const deepFocus = String(res.deep_focus || '').trim();
        void (async () => {
          let deepStreamStarted = false;
          let deepTip = null;
          try {
            const deepFilmstripUrl =
              captureInfo.cleanMainForFilmstrip
                ? await buildTemporalFilmstripDataUrl(captureInfo.cleanMainForFilmstrip, Date.now())
                : '';
            const deepData = await apiStreamCompanion(
              `/api/whiteboards/${encodeURIComponent(boardId)}/companion/check`,
              {
                trigger,
                hint_level: hintLevel,
                brain: 'deep',
                turn_id: turnId,
                deep_focus: deepFocus,
                user_message: userMessage,
                user_image_data_url: userImageDataUrl,
                teach_sticker: Boolean(isCompanionStickersEnabled() && teachSticker && !res.learned_sticker),
                fast_reply: isSilentAuto ? '' : fastSummary,
                gesture: payloadGesture,
                snapshot_data_url: snapshot,
                previous_snapshot_data_url: previousSnapshot,
                recent_strokes_snapshot_data_url: recentCloseupSnapshot,
                diagnostic_overlay_data_url: diagnosticOverlaySnapshot,
                temporal_filmstrip_data_url: deepFilmstripUrl,
                canvas_diff: canvasDiff,
                captured_full_board: capturedFullBoard,
                social_context: socialContext,
                telemetry,
              },
              {
                signal: deepController.signal,
                onThinking: (caption) => {
                  if (seq !== state.companionSeq) return;
                  state.activeThinkingCaption = caption;
                  if (fastTip && fastTip.deepPending && !deepStreamStarted) {
                    fastTip.thinkingCaption = caption;
                    const capEl = els.companionFeed?.querySelector(
                      `.wb-deep-thinking-bubble[data-for-tip-id="${fastTip.id}"] .wb-typing-caption`,
                    );
                    if (capEl) capEl.textContent = caption;
                  }
                  updateRhythmUI();
                },
                onDelta: (piece) => {
                  if (isSilentAuto) return;
                  if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
                  if (!deepStreamStarted) {
                    deepStreamStarted = true;
                    const firstChars = piece.slice(0, 2);
                    if (fastTip) {
                      fastTip.deepPending = false;
                      fastTip.thinkingCaption = '';
                    }
                    deepTip = {
                      id: `${Date.now()}-${seq}-d`,
                      trigger,
                      brain: 'deep',
                      is_bridge: false,
                      is_followup: Boolean(fastTip),
                      action: 'soft_whisper',
                      hint_level: hintLevel,
                      status: 'on_track',
                      urgency: 'gentle',
                      detected_stage: '推导中',
                      headline: '',
                      suggestion: firstChars,
                      streamTarget: piece,
                      streaming: true,
                      deepPending: false,
                      thinkingCaption: '',
                      isGreetingCheck: false,
                      next_hint_level: Math.min(4, hintLevel + 1),
                      user_message: fastTip ? '' : userMessage,
                      user_image_url: fastTip ? '' : userImageDataUrl,
                      collapsed: false,
                      dismissed: false,
                    };
                    state.companionTips.push(deepTip);
                    renderCompanionFeed();
                    if (piece.length > firstChars.length) scheduleStreamingTipPaint(deepTip);
                    updateRhythmUI();
                  } else if (deepTip) {
                    deepTip.streamTarget = `${deepTip.streamTarget ?? deepTip.suggestion ?? ''}${piece}`;
                    scheduleStreamingTipPaint(deepTip);
                  }
                },
              },
            );
            if (state.deepAbortController === deepController) state.deepAbortController = null;
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (deepData.skipped) {
              if (fastTip) {
                fastTip.deepPending = false;
                fastTip.thinkingCaption = '';
              }
              if (deepTip) {
                deepTip.streaming = false;
                if (!String(deepTip.suggestion || '').trim()) {
                  state.companionTips = state.companionTips.filter((t) => t.id !== deepTip.id);
                  deepTip = null;
                }
              }
              renderCompanionFeed();
              return;
            }
            if (snapshot) {
              state.lastCheckedSnapshot = await downscaleDataUrl(snapshot, 720);
            }
            markCapturedStrokesSeen();
            const deepRes = deepData.result || {};
            if (state.monitor && typeof state.monitor.applyAgentSchedule === 'function') {
              state.monitor.applyAgentSchedule(
                {
                  nextCheckInSeconds: deepRes.next_check_in_seconds,
                  wakeOn: deepRes.wake_on,
                  action: deepRes.action,
                },
                Date.now(),
              );
            }
            if (typeof deepRes.progress_percent === 'number' && deepRes.progress_percent > 0) {
              setProgressPercent(deepRes.progress_percent);
            }
            const deepAction = String(deepRes.action || 'soft_whisper');
            const deepCollapsed = window.WhiteboardCompanion.shouldStartCollapsed({
              trigger,
              action: deepAction,
              knock: typeof deepRes.knock === 'boolean' ? deepRes.knock : undefined,
              status: deepRes.status || 'on_track',
              urgency: deepRes.urgency || 'gentle',
            });
            if (fastTip) {
              fastTip.deepPending = false;
              fastTip.thinkingCaption = '';
            }
            if (isSilentAuto && !deepRes.should_speak && (deepAction === 'stay_silent' || deepAction === 'quiet_nod')) {
              if (deepTip) {
                state.companionTips = state.companionTips.filter((t) => t.id !== deepTip.id);
                deepTip = null;
                renderCompanionFeed();
              }
              if (deepAction === 'quiet_nod') {
                state.quietNodText = String(deepRes.headline || '思路很稳').slice(0, 12);
                state.quietNodUntil = Date.now() + 8_000;
                if (deepRes.avatar_mood) setTransientAvatarMood(deepRes.avatar_mood, 8_000);
                updateRhythmUI();
              }
            } else if (deepTip) {
              const deepFinalText = deepRes.should_speak
                ? (deepRes.suggestion || (deepRes.pin && deepRes.pin.note) || deepTip.suggestion)
                : deepTip.suggestion;
              if (deepTip.streaming) {
                await waitForStreamReveal(deepTip, deepFinalText);
                if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
              }
              deepTip.deepPending = false;
              deepTip.streaming = false;
              deepTip.streamTarget = deepFinalText;
              deepTip.thinkingCaption = '';
              deepTip.isGreetingCheck = false;
              if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
                deepTip.brain = 'deep';
                deepTip.action = deepAction;
                deepTip.status = deepRes.status || deepTip.status;
                deepTip.urgency = deepRes.urgency || deepTip.urgency;
                deepTip.detected_stage = deepRes.detected_stage || deepTip.detected_stage;
                deepTip.headline = deepRes.headline || deepTip.headline;
                deepTip.suggestion = deepFinalText;
                deepTip.avatar_mood = deepRes.avatar_mood || deepTip.avatar_mood || '';
                deepTip.sticker = isCompanionStickersEnabled() ? (deepRes.sticker || null) : null;
                if (isCompanionStickersEnabled() && deepRes.learned_sticker) {
                  deepTip.learned_sticker = deepRes.learned_sticker;
                  if (deepRes.learned_sticker.url) {
                    if (fastTip && !fastTip.user_image_url) fastTip.user_image_url = deepRes.learned_sticker.url;
                    else if (!fastTip) deepTip.user_image_url = deepRes.learned_sticker.url;
                  }
                }
                deepTip.next_hint_level = Math.min(
                  4,
                  Math.max(hintLevel + 1, Number(deepRes.next_hint_level || hintLevel + 1)),
                );
                if (isSilentAuto) deepTip.collapsed = deepCollapsed;
              }
              renderCompanionFeed();
            } else if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
              const newTipId = `${Date.now()}-${seq}-d`;
              if (isCompanionStickersEnabled() && deepRes.learned_sticker?.url && fastTip && !fastTip.user_image_url) {
                fastTip.user_image_url = deepRes.learned_sticker.url;
              }
              deepTip = {
                id: newTipId,
                trigger,
                brain: 'deep',
                is_bridge: false,
                is_followup: Boolean(fastTip),
                action: deepAction,
                hint_level: hintLevel,
                status: deepRes.status || 'on_track',
                urgency: deepRes.urgency || 'gentle',
                detected_stage: deepRes.detected_stage || '',
                headline: deepRes.headline || '',
                suggestion: deepRes.suggestion || (deepRes.pin && deepRes.pin.note) || deepRes.headline || '',
                avatar_mood: deepRes.avatar_mood || '',
                sticker: isCompanionStickersEnabled() ? (deepRes.sticker || null) : null,
                learned_sticker: isCompanionStickersEnabled() ? (deepRes.learned_sticker || null) : null,
                streaming: false,
                deepPending: false,
                thinkingCaption: '',
                isGreetingCheck: false,
                next_hint_level: Math.min(
                  4,
                  Math.max(hintLevel + 1, Number(deepRes.next_hint_level || hintLevel + 1)),
                ),
                user_message: fastTip ? '' : userMessage,
                user_image_url: fastTip ? '' : ((isCompanionStickersEnabled() ? deepRes.learned_sticker?.url : '') || userImageDataUrl),
                collapsed: isSilentAuto ? deepCollapsed : false,
                dismissed: false,
              };
              state.companionTips.push(deepTip);
              renderCompanionFeed();
            } else if (fastTip) {
              renderCompanionFeed();
            }
            const activeDeepTip = deepTip || fastTip;
            if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
              const nowDeep = Date.now();
              const curStrokes = state.monitor ? state.monitor.telemetry(nowDeep).stroke_count : telemetry.stroke_count || 0;
              recordCompanionSpoken({ nowMs: nowDeep, strokeCount: curStrokes, isAuto });
            }
            if (deepRes.pin && deepRes.pin.note && !(isSilentAuto && deepCollapsed)) {
              addSpatialPin(deepRes.pin, captureInfo, activeDeepTip ? activeDeepTip.id : '');
            }
            if (Array.isArray(deepRes.visual_cues) && deepRes.visual_cues.length > 0 && !(isSilentAuto && deepCollapsed)) {
              const mappedCues = showVisualCues(deepRes.visual_cues, captureInfo);
              if (activeDeepTip && mappedCues.length > 0) {
                activeDeepTip.mappedVisualCues = mappedCues;
                renderCompanionFeed();
              }
            }
            if (deepRes.avatar_mood) setTransientAvatarMood(deepRes.avatar_mood);
            state.memoryInteractionEpoch += 1;
            if (deepAction === 'celebrate_wrap' || deepRes.status === 'completed') {
              triggerSilentDream('wrap_up', boardId);
            }
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            if (seq === state.companionSeq) {
              if (fastTip) {
                fastTip.deepPending = false;
                fastTip.thinkingCaption = '';
              }
              if (deepTip) {
                deepTip.streaming = false;
                if (!String(deepTip.suggestion || '').trim()) {
                  state.companionTips = state.companionTips.filter((t) => t.id !== deepTip.id);
                }
              }
              renderCompanionFeed();
              if (!isAuto) {
                showToast(err.message || '深入核查暂时未完成，可稍后再试', 'error', 3400);
              }
            }
          } finally {
            if (state.deepAbortController === deepController) state.deepAbortController = null;
            if (seq === state.companionSeq) {
              state.companionBusy = false;
              state.companionBusyBrain = '';
              state.companionBusyIsAuto = false;
              state.activeThinkingCaption = '';
              if (state.monitor) state.monitor.setInFlight(false);
              updateRhythmUI();
            }
          }
        })();
      }
    } catch (err) {
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      if (err && err.name === 'AbortError') return;
      if (tip) {
        tip.streaming = false;
        if (!String(tip.suggestion || '').trim()) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
        }
        renderCompanionFeed();
      }
      if (!isAuto) {
        showToast(err.message || '伴学助手暂时不可用', 'error', 3600);
      }
      if (state.monitor) {
        state.monitor.markChecked(Date.now(), {
          countAsBlankPrompt: blankPrompt,
          isAuto: isAuto && trigger !== 'auto_greeting',
          isGreeting: trigger === 'auto_greeting',
        });
      }
    } finally {
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      clearPendingUser();
      if (!handoffStarted && seq === state.companionSeq) {
        state.companionBusy = false;
        state.companionBusyBrain = '';
        state.companionBusyIsAuto = false;
        state.activeThinkingCaption = '';
        if (state.monitor) state.monitor.setInFlight(false);
        updateRhythmUI();
      }
    }
  }

  function startCompanionTicker() {
    clearInterval(state.tickTimer);
    state.tickTimer = setInterval(() => {
      updateRhythmUI();
      if (!state.companionPluginActive || !state.monitor || state.companionBusy || !state.board) return;
      const tel = typeof state.monitor.telemetry === 'function'
        ? state.monitor.telemetry(Date.now())
        : state.monitor.getTelemetry?.(Date.now());
      if (
        state.memoryInteractionEpoch > state.memoryDreamedEpoch &&
        Number(tel?.idle_seconds || 0) >= 180
      ) {
        triggerSilentDream('idle', state.board.id);
      }
      const decision = typeof state.monitor.evaluateTick === 'function' ? state.monitor.evaluateTick(Date.now()) : null;
      if (decision) {
        void requestCompanionCheck({
          trigger: decision.trigger,
          hintLevel: decision.hintLevel,
          blankPrompt: Boolean(decision.blankPrompt),
        });
      }
    }, 1000);
  }

  // ------------------------- 导出与题库回写 -------------------------

  async function downloadPng() {
    const url = await exportCompositedPngDataUrl();
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(state.board?.title || '白板笔记').replace(/[\\/:*?"<>|]/g, '_')}.png`;
    link.click();
    showToast('已导出 PNG 图片', 'success');
  }

  function downloadSvg() {
    const svg = exportSvgText();
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(state.board?.title || '白板笔记').replace(/[\\/:*?"<>|]/g, '_')}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已导出矢量 SVG', 'success');
  }

  async function saveAsSolutionImage() {
    if (!state.board || !state.board.publication_id) {
      showToast('自由白板未绑定题目，请直接下载 PNG/SVG', 'info');
      return;
    }
    const snapshot = await exportCompositedPngDataUrl();
    try {
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/save-solution-image`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_data_url: snapshot }),
      });
      showToast(data.message || '已存为本题解析配图', 'success', 3400);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 'error', 3600);
    }
  }

  async function deleteCurrentBoard() {
    if (!state.board) return;
    const label = state.board.title || '当前草稿页';
    if (!window.confirm(`确定要删除「${label}」吗？删除后无法恢复。`)) return;
    const pubId = state.board.publication_id;
    try {
      await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}`, { method: 'DELETE' });
      state.dirty = false;
      showToast('已删除当前草稿页', 'success');
      if (pubId) {
        await openOrCreateForQuestion(pubId, { forceNew: false });
      } else {
        await openOrCreateForQuestion(null, { forceNew: true });
      }
    } catch (err) {
      showToast(err.message || '删除草稿页失败', 'error');
    }
  }

  // ------------------------- 布局与事件绑定 -------------------------

  function setupGlobalTooltip() {
    const tipEl = els.tooltip;
    if (!tipEl) return;
    let activeTarget = null;

    const hide = () => {
      activeTarget = null;
      tipEl.classList.remove('is-visible');
      tipEl.setAttribute('aria-hidden', 'true');
    };

    const show = (target) => {
      const text = target && target.getAttribute('data-tip');
      if (!text) {
        hide();
        return;
      }
      if (state.openPopoverTool && els.toolDock && els.toolDock.contains(target)) {
        hide();
        return;
      }
      if (els.exportMenu && !els.exportMenu.hidden && els.exportMenuBtn && els.exportMenuBtn.contains(target)) {
        hide();
        return;
      }
      if (els.questionBar && !els.questionBar.hidden && els.questionToggleBtn && els.questionToggleBtn.contains(target)) {
        hide();
        return;
      }
      if (els.personaPopover && !els.personaPopover.hidden && els.personaPill && els.personaPill.contains(target)) {
        hide();
        return;
      }
      activeTarget = target;
      tipEl.textContent = text;
      const preferTop = target.getAttribute('data-tip-pos') === 'top';
      tipEl.classList.toggle('is-above', preferTop);
      tipEl.style.left = '-9999px';
      tipEl.style.top = '-9999px';
      tipEl.classList.add('is-visible');
      tipEl.setAttribute('aria-hidden', 'false');

      const rect = target.getBoundingClientRect();
      const tipRect = tipEl.getBoundingClientRect();
      const gap = 8;
      const pad = 8;

      let left = rect.left + (rect.width - tipRect.width) / 2;
      left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));

      let useTop = preferTop;
      let top = useTop ? rect.top - tipRect.height - gap : rect.bottom + gap;
      if (!useTop && top + tipRect.height > window.innerHeight - pad) {
        useTop = true;
        top = rect.top - tipRect.height - gap;
      } else if (useTop && top < pad) {
        useTop = false;
        top = rect.bottom + gap;
      }
      top = Math.max(pad, Math.min(window.innerHeight - tipRect.height - pad, top));

      tipEl.classList.toggle('is-above', useTop);
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };

    document.addEventListener('pointerover', (evt) => {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-tip]') : null;
      if (!target) return;
      if (target !== activeTarget) show(target);
    });
    document.addEventListener('pointerout', (evt) => {
      if (!activeTarget) return;
      const related = evt.relatedTarget && evt.relatedTarget.closest ? evt.relatedTarget.closest('[data-tip]') : null;
      if (related === activeTarget) return;
      if (related) show(related);
      else hide();
    });
    document.addEventListener('focusin', (evt) => {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-tip]') : null;
      if (target) show(target);
    });
    document.addEventListener('focusout', () => hide());
    document.addEventListener('pointerdown', () => hide(), true);
    document.addEventListener('click', () => hide(), true);
    document.addEventListener('scroll', () => hide(), true);
    window.addEventListener('blur', () => hide());
  }

  function setupResizer() {
    const rawSaved = readPref(STORAGE_KEYS.companionWidth, '');
    const savedWidth = rawSaved ? Number(rawSaved) : 324;
    const initialWidth = rawSaved === '266' || rawSaved === '308' ? 324 : savedWidth;
    if (Number.isFinite(initialWidth) && initialWidth >= 256 && initialWidth <= 460) {
      els.companionPanel.style.width = `${initialWidth}px`;
    }
    state.lastStageWidth = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
    let dragging = false;
    els.resizer.addEventListener('pointerdown', (evt) => {
      dragging = true;
      state.resizingPanel = true;
      els.resizer.classList.add('is-dragging');
      els.resizer.setPointerCapture(evt.pointerId);
    });
    els.resizer.addEventListener('pointermove', (evt) => {
      if (!dragging) return;
      const prevW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth) : state.lastStageWidth;
      const next = Math.max(256, Math.min(460, window.innerWidth - evt.clientX));
      els.companionPanel.style.width = `${Math.round(next)}px`;
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || prevW) : prevW;
      if (Math.abs(nextW - prevW) >= 2) {
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
        state.lastStageWidth = nextW;
      }
      if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      state.resizingPanel = false;
      els.resizer.classList.remove('is-dragging');
      writePref(STORAGE_KEYS.companionWidth, parseInt(els.companionPanel.style.width, 10) || 324);
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextW > 0 && nextW !== state.lastStageWidth) {
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: state.lastStageWidth });
        state.lastStageWidth = nextW;
      }
      if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
    };
    els.resizer.addEventListener('pointerup', finish);
    els.resizer.addEventListener('pointercancel', finish);
    if (typeof ResizeObserver === 'function' && els.companionPanel) {
      const ro = new ResizeObserver(() => {
        if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
      });
      ro.observe(els.companionPanel);
    }
    if (typeof ResizeObserver === 'function' && els.canvasStage) {
      const stageRo = new ResizeObserver(() => {
        const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
        if (nextW > 0 && Math.abs(nextW - (state.lastStageWidth || 0)) >= 4) {
          const prevW = state.lastStageWidth || nextW;
          state.lastStageWidth = nextW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
        }
        repositionSpatialPins();
        repositionVisualCues();
        syncPhotoOverlays();
      });
      stageRo.observe(els.canvasStage);
    }
  }

  function focusAskInput() {
    if (els.companionPanel?.hidden) {
      toggleCompanionPanel(true);
    }
    if (!els.askInput) return;
    els.askInput.focus();
    const len = els.askInput.value.length;
    try {
      els.askInput.setSelectionRange(len, len);
    } catch {}
  }

  function computeUpwardPopoverPosition(triggerRect, popSize, viewportSize, { margin = 8, gap = 6 } = {}) {
    const vw = Math.max(margin * 2 + 1, Number(viewportSize?.width) || 0);
    const vh = Math.max(margin * 2 + 1, Number(viewportSize?.height) || 0);
    const pw = Math.min(Math.max(1, Number(popSize?.width) || 0), vw - margin * 2);
    const rawPh = Math.max(1, Number(popSize?.height) || 0);

    let left = Number(triggerRect?.left);
    if (!Number.isFinite(left)) left = margin;
    if (left + pw > vw - margin) {
      left = vw - margin - pw;
    }
    left = Math.max(margin, left);

    const trigTop = Number(triggerRect?.top) || 0;
    const trigBottom = Number(triggerRect?.bottom) || trigTop;
    const availAbove = Math.max(0, trigTop - gap - margin);
    const availBelow = Math.max(0, vh - margin - (trigBottom + gap));

    let placement = 'top';
    let maxHeight = Math.max(60, Math.floor(vh - margin * 2));
    let top = margin;

    if (rawPh <= availAbove) {
      placement = 'top';
      maxHeight = Math.max(60, Math.floor(availAbove));
      top = trigTop - gap - rawPh;
    } else if (rawPh <= availBelow) {
      placement = 'bottom';
      maxHeight = Math.max(60, Math.floor(availBelow));
      top = trigBottom + gap;
    } else if (availAbove >= availBelow) {
      placement = 'top';
      maxHeight = Math.max(60, Math.floor(availAbove));
      const usedH = Math.min(rawPh, maxHeight);
      top = Math.max(margin, trigTop - gap - usedH);
    } else {
      placement = 'bottom';
      maxHeight = Math.max(60, Math.floor(availBelow));
      top = trigBottom + gap;
    }
    return {
      left: Math.round(left),
      top: Math.round(top),
      placement,
      maxHeight,
    };
  }

  function positionToolsPopover() {
    if (!els.toolsPopover || !els.toolsToggleBtn || els.toolsPopover.hidden) return;
    const tRect = els.toolsToggleBtn.getBoundingClientRect();
    const pRect = els.toolsPopover.getBoundingClientRect();
    const pos = computeUpwardPopoverPosition(
      tRect,
      { width: pRect.width || 204, height: pRect.height || 220 },
      { width: window.innerWidth, height: window.innerHeight },
    );
    els.toolsPopover.style.left = `${pos.left}px`;
    els.toolsPopover.style.top = `${pos.top}px`;
    els.toolsPopover.style.maxHeight = `${pos.maxHeight}px`;
  }

  function toggleToolsPopover(forceOpen) {
    if (!els.toolsPopover || !els.toolsToggleBtn) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.toolsPopover.hidden;
    if (willOpen) {
      toggleAvatarPopover(false);
      togglePersonaDrawer(false);
      toggleBrainDrawer(false);
      els.toolsPopover.hidden = false;
      els.toolsToggleBtn.setAttribute('aria-expanded', 'true');
      positionToolsPopover();
      requestAnimationFrame(positionToolsPopover);
    } else {
      els.toolsPopover.hidden = true;
      els.toolsToggleBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleCompanionPanel(forceOpen, { persist = true } = {}) {
    const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth || 0) : 0;
    if (!state.companionPluginActive) {
      state.companionOpen = false;
      if (els.companionPanel) els.companionPanel.hidden = true;
      if (els.resizer) els.resizer.hidden = true;
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextStageW > 0 && prevStageW > 0 && Math.abs(nextStageW - prevStageW) >= 4) {
        state.lastStageWidth = nextStageW;
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW });
      }
      return;
    }
    const next = typeof forceOpen === 'boolean' ? forceOpen : !state.companionOpen;
    state.companionOpen = next;
    els.companionPanel.hidden = !next;
    els.resizer.hidden = !next;
    els.toggleCompanionBtn.classList.toggle('is-active', next);
    els.toggleCompanionBtn.setAttribute('aria-expanded', String(next));
    if (persist) writePref(STORAGE_KEYS.companionOpen, next ? '1' : '0');
    if (!next) {
      toggleToolsPopover(false);
    } else if (state.board) {
      scheduleBoardGreeting(state.board);
    }
    const syncLayoutViewport = () => {
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextStageW > 0) {
        const refPrevW = prevStageW || state.lastStageWidth || nextStageW;
        if (Math.abs(nextStageW - refPrevW) >= 4) {
          state.lastStageWidth = nextStageW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: refPrevW });
        } else {
          state.lastStageWidth = nextStageW;
        }
      }
      repositionSpatialPins();
      repositionVisualCues();
    };
    syncLayoutViewport();
    requestAnimationFrame(syncLayoutViewport);
  }

  function bindEvents() {
    // 定制悬浮工具台事件
    els.undoBtn.addEventListener('click', () => {
      if (state.editor && state.editor.history) state.editor.history.undo();
      syncUndoRedoButtons();
    });
    els.redoBtn.addEventListener('click', () => {
      if (state.editor && state.editor.history) state.editor.history.redo();
      syncUndoRedoButtons();
    });

    els.toolDock.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      selectTool(btn.dataset.tool, { togglePopover: true, anchorBtn: btn });
    });
    els.toolDock.addEventListener('contextmenu', (evt) => {
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      evt.preventDefault();
      evt.stopPropagation();
      const toolKey = btn.dataset.tool;
      selectTool(toolKey);
      openToolPopover(toolKey, btn);
    });

    els.toolPopover.addEventListener('click', (evt) => {
      evt.stopPropagation();
    });
    els.toolPopover.addEventListener('pointerdown', (evt) => {
      evt.stopPropagation();
    });

    els.popSizeSlider.addEventListener('input', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.thickness = Number(els.popSizeSlider.value) || 3;
      // #79 Part 3: 拖动期间仅做 O(1) 轻量 rAF 预览，不调 syncPopoverContents 隐藏面板/重建色板/写 localStorage
      if (state.sliderPreviewRaf) window.cancelAnimationFrame(state.sliderPreviewRaf);
      state.sliderPreviewRaf = window.requestAnimationFrame(() => {
        state.sliderPreviewRaf = 0;
        applyPenConfig(idx, { persist: false });
        updatePenSizeSliderPreviewLightweight(idx);
      });
    });
    els.popSizeSlider.addEventListener('change', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.thickness = Number(els.popSizeSlider.value) || 3;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.thickness = cfg.presets[btn.dataset.sizePreset] || cfg.thickness;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    });
    if (els.popNib) {
      els.popNib.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-nib]');
        if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg || cfg.isHighlighter) return;
        const nib = btn.dataset.nib;
        if (!['fountain', 'ballpoint', 'marker'].includes(nib)) return;
        cfg.nib = nib;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popLineStyle) {
      els.popLineStyle.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-line-style]');
        if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.dashed = btn.dataset.lineStyle === 'dashed';
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    els.popShapes.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-shape]');
      if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.shape = btn.dataset.shape;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    });
    els.popStabBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.stabilization = !cfg.stabilization;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    els.popAutoShapeBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.autocorrect = !cfg.autocorrect;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    if (els.popScratchBtn) {
      els.popScratchBtn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.scratchErase = !cfg.scratchErase;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popSnapBtn) {
      els.popSnapBtn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.snapAnchors = !cfg.snapAnchors;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    els.popPressureBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.pressure = !cfg.pressure;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    if (els.popVelocityPressureBtn) {
      els.popVelocityPressureBtn.addEventListener('click', () => {
        state.velocityPressure = !state.velocityPressure;
        writePref(STORAGE_KEYS.velocityPressure, state.velocityPressure ? '1' : '0');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popPressureCurve) {
      els.popPressureCurve.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-pressure-curve]');
        if (!btn) return;
        const curve = btn.dataset.pressureCurve;
        if (!['soft', 'standard', 'firm'].includes(curve)) return;
        state.pressureCurve = curve;
        writePref(STORAGE_KEYS.pressureCurve, curve);
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popHoldDelay) {
      els.popHoldDelay.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-hold-ms]');
        if (!btn) return;
        const ms = Number(btn.dataset.holdMs);
        if (![500, 750, 1100].includes(ms)) return;
        state.holdDelayMs = ms;
        writePref(STORAGE_KEYS.holdDelayMs, String(ms));
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popLaserMode) {
      els.popLaserMode.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-laser-mode]');
        if (!btn) return;
        state.laserConfig.mode = btn.dataset.laserMode;
        saveLaserConfig();
        syncPopoverContents('laser');
        ensureLaserLoop();
      });
    }
    if (els.rulerBtn) {
      els.rulerBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        toggleRuler();
      });
    }
    if (els.curtainBtn) {
      els.curtainBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        toggleCurtain();
      });
    }
    if (els.snapPill) {
      els.snapPill.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.snapPill.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.snapPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-snap-action]');
        if (btn) applySnapPillAction(btn.dataset.snapAction);
      });
    }
    if (els.axesPrompt) {
      els.axesPrompt.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.axesPrompt.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.axesPrompt.addEventListener('pointerenter', () => {
        if (state.axesPrompt) {
          state.axesPrompt.hovering = true;
          clearTimeout(state.axesPrompt.timer);
          state.axesPrompt.timer = null;
        }
      });
      els.axesPrompt.addEventListener('pointerleave', () => {
        if (state.axesPrompt) {
          state.axesPrompt.hovering = false;
          armAxesPromptAutoHide();
        }
      });
      els.axesPrompt.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-axes-action]');
        if (!btn) return;
        if (btn.dataset.axesAction === 'create') {
          confirmCreateAxesFromPrompt();
        } else if (btn.dataset.axesAction === 'dismiss') {
          dismissAxesPrompt({ remember: true });
        }
      });
    }
    if (els.stylusSettingsBtn) {
      els.stylusSettingsBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (els.exportMenu) els.exportMenu.hidden = true;
        if (els.exportMenuBtn) {
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        const targetPenKey = String(state.activeTool || '').startsWith('pen-') ? state.activeTool : 'pen-0';
        if (state.activeTool !== targetPenKey) selectTool(targetPenKey);
        const anchorBtn = els.toolDock?.querySelector(`button[data-tool="${targetPenKey}"]`);
        openToolPopover(targetPenKey, anchorBtn);
        if (els.stylusStatusBar && typeof els.stylusStatusBar.scrollIntoView === 'function') {
          els.stylusStatusBar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
    if (typeof window !== 'undefined') {
      const syncExternalWbPrefs = () => {
        loadSavedPenConfigs();
        for (let i = 0; i < state.penConfigs.length; i += 1) {
          applyPenConfig(i);
        }
        applyPaperStyle(readPref(STORAGE_KEYS.paperStyle, 'blank'), { persist: false, applyToEditor: true });
        applyPalmRejection(readPref(STORAGE_KEYS.palmReject, '0') === '1');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      };
      window.addEventListener('storage', (evt) => {
        if (evt && evt.key && Object.values(STORAGE_KEYS).includes(evt.key)) {
          syncExternalWbPrefs();
        }
      });
      window.addEventListener('tug:whiteboard-settings-changed', syncExternalWbPrefs);
    }
    if (els.fitViewBtn) {
      els.fitViewBtn.addEventListener('click', () => {
        els.exportMenu.hidden = true;
        fitAllContentToView();
      });
    }
    const feedbackSnapBtn = document.getElementById('wbFeedbackSnapBtn');
    if (feedbackSnapBtn) {
      feedbackSnapBtn.addEventListener('click', () => {
        if (els.exportMenu) els.exportMenu.hidden = true;
        window.setTimeout(() => {
          window.TugFeedback?.captureNow?.('whiteboard-menu');
        }, 40);
      });
    }
    if (els.shortcutsBtn) {
      els.shortcutsBtn.addEventListener('click', () => {
        els.exportMenu.hidden = true;
        toggleShortcutsModal(true);
      });
    }
    if (els.shortcutsCloseBtn) {
      els.shortcutsCloseBtn.addEventListener('click', () => toggleShortcutsModal(false));
    }
    if (els.shortcutsModal) {
      els.shortcutsModal.addEventListener('click', (evt) => {
        if (evt.target === els.shortcutsModal) toggleShortcutsModal(false);
      });
    }

    els.popEraserMode.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-eraser-mode]');
      if (!btn) return;
      state.eraserConfig.mode = btn.dataset.eraserMode;
      applyEraserConfig();
      syncPopoverContents('eraser');
    });
    els.popEraserSlider.addEventListener('input', () => {
      state.eraserConfig.thickness = Number(els.popEraserSlider.value) || 14;
      applyEraserConfig();
      if (els.popEraserValue) els.popEraserValue.textContent = `${state.eraserConfig.thickness}px`;
    });
    els.clearCanvasBtn.addEventListener('click', () => clearCurrentCanvas());

    els.popSelectMode.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-select-mode]');
      if (!btn) return;
      state.selectConfig.mode = btn.dataset.selectMode;
      applySelectConfig();
      syncPopoverContents('select');
    });
    els.popTextSizes.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-text-size]');
      if (!btn) return;
      state.textConfig.size = Number(btn.dataset.textSize) || 26;
      applyTextConfig();
      syncPopoverContents('text');
    });

    els.insertImageBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeToolPopover();
      els.insertImageInput.click();
    });
    els.insertImageInput.addEventListener('change', () => {
      const file = els.insertImageInput.files && els.insertImageInput.files[0];
      els.insertImageInput.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          void insertImageUrlOntoCanvas(reader.result, file.name || '插入图片');
        }
      };
      reader.readAsDataURL(file);
    });

    // 在纸面上落笔时立即收起属性浮卡、更多菜单与展开的画布锚点气泡，完全不挡写字
    let stylusBarrelPrevTool = null;
    let rightClickDownPt = null;
    els.canvasHost.addEventListener('pointerdown', (evt) => {
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
      } else if (evt.pointerType === 'mouse' && Date.now() - (state.lastPenActivityAt || 0) < 320) {
        return;
      }
      if (state.editor?.viewport && window.jsdraw?.Vec2) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (sp) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.lastPointerCanvas = { x: cp.x, y: cp.y };
        }
      }
      closeToolPopover();
      toggleToolsPopover(false);
      state.spatialPins.forEach((pin) => { pin.open = false; });
      if (els.pinLayer) {
        els.pinLayer.querySelectorAll('.wb-spot-pin.is-open').forEach((node) => node.classList.remove('is-open'));
      }
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
      togglePersonaDrawer(false);
      toggleAvatarPopover(false);
      toggleBrainDrawer(false);
      toggleToolsPopover(false);
      hideAxesPrompt();

      // 右键按下：命中规整图形/坐标系时截停画布平移，按住直接拖动图形位置，松手未拖则交由 contextmenu 弹出微调菜单
      if (evt.button === 2 && evt.pointerType !== 'pen') {
        rightClickDownPt = { x: evt.clientX, y: evt.clientY };
        const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const hit = screenPt ? findSnappedShapeAtScreenPoint(screenPt) : null;
        if (hit) {
          evt.stopPropagation();
          evt.preventDefault();
          beginShapeDrag(evt, hit, { mode: 'right' });
          return;
        }
        const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
        if (hitImg) {
          evt.stopPropagation();
          evt.preventDefault();
          hideSnapPill();
          hideCardFigBar();
          beginImageMoveDrag(evt, hitImg, { mode: 'right' });
          return;
        }
        hideSnapPill();
      } else {
        rightClickDownPt = null;
        if (evt.button === 0) {
          const paramHit = hitParametricHandleAtClient(evt.clientX, evt.clientY);
          if (paramHit) {
            evt.stopPropagation();
            evt.preventDefault();
            beginParametricHandleDrag(evt, paramHit.entry, paramHit.handle);
            return;
          }
        }
        const movable = evt.button === 0 ? getActiveMovableShapeEntry() : null;
        if (movable) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          if (screenPt && isScreenPointOnShapeEntry(screenPt, movable)) {
            evt.stopPropagation();
            evt.preventDefault();
            beginShapeDrag(evt, movable, {
              mode: 'left',
              fromSnapPill: !state.armedShapeMoveEntry,
              fromArmedMove: Boolean(state.armedShapeMoveEntry),
            });
            return;
          }
        }
        if (evt.button === 0 && state.activeImageOverlay?.armedMove && state.activeImageOverlay.element) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (hitImg && hitImg === state.activeImageOverlay.element) {
            evt.stopPropagation();
            evt.preventDefault();
            beginImageMoveDrag(evt, hitImg, { mode: 'left', fromPill: true, fromArmedMove: true });
            return;
          }
        }
        hideSnapPill();
        hideCardFigBar();
        if (state.activeImageOverlay?.showPill) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (!hitImg || hitImg !== state.activeImageOverlay.element) {
            clearCanvasImageOverlay();
          } else {
            // 在已选中的独立图片上直接落笔写字：收起操作胶囊，保留淡框方便画完再调
            selectCanvasImage(hitImg, { showPill: false, subtle: true, armedMove: false });
          }
        }
        if (evt.button === 0 && state.activeTool === 'select') {
          state.selectClickDown = { clientX: evt.clientX, clientY: evt.clientY, pointerId: evt.pointerId };
        } else {
          state.selectClickDown = null;
        }
        if (
          evt.button === 0 &&
          (String(state.activeTool || '').startsWith('pen-') || state.activeTool === 'eraser' || state.activeTool === 'laser')
        ) {
          els.canvasStage?.classList.add('is-ink-drawing');
        }
      }

      // 数位笔侧键（barrel button，兼容压下笔尖同时按侧键的位掩码 buttons & 2）与尾部橡皮擦（buttons & 32）
      if (
        evt.pointerType === 'pen' &&
        ((evt.buttons & 2) !== 0 || (evt.buttons & 32) !== 0 || evt.button === 5) &&
        String(state.activeTool || '').startsWith('pen-')
      ) {
        stylusBarrelPrevTool = state.activeTool;
        selectTool('eraser');
      }
    }, true);

    // 右键画布上的规整图形/坐标系时弹出微调胶囊（拖动位置 / 虚线 / 加箭头 / 半虚线 / 还原手绘）；若命中题卡配图或独立照片则弹出照片缩放条
    els.canvasHost.addEventListener('contextmenu', (evt) => {
      const downPt = rightClickDownPt;
      rightClickDownPt = null;
      evt.preventDefault();
      if (Date.now() < (state.suppressContextMenuUntil || 0)) {
        evt.stopPropagation();
        return;
      }
      if (state.shapeDrag?.active && state.shapeDrag.mode === 'right' && state.shapeDrag.moved) {
        evt.stopPropagation();
        return;
      }
      if (state.imageDrag?.active && state.imageDrag.mode === 'right' && state.imageDrag.moved) {
        evt.stopPropagation();
        return;
      }
      if (downPt && Math.hypot(evt.clientX - downPt.x, evt.clientY - downPt.y) > 16) {
        return;
      }
      if (!els.canvasStage) return;
      const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
      const hitRect = (renderArea || els.canvasStage).getBoundingClientRect();
      const stageRect = els.canvasStage.getBoundingClientRect();
      const screenPt = { x: evt.clientX - hitRect.left, y: evt.clientY - hitRect.top };
      const anchorScreen = { x: evt.clientX - stageRect.left, y: evt.clientY - stageRect.top };
      const hit = findSnappedShapeAtScreenPoint(screenPt);
      if (hit) {
        evt.stopPropagation();
        closeToolPopover();
        togglePersonaDrawer(false);
        toggleAvatarPopover(false);
        toggleBrainDrawer(false);
        toggleToolsPopover(false);
        hideCardFigBar();
        clearCanvasImageOverlay();
        showSnapPill(hit, { anchorScreen });
      } else {
        hideSnapPill();
        const hitImg = findStandaloneImageAtScreenPoint(screenPt);
        if (hitImg) {
          evt.stopPropagation();
          closeToolPopover();
          togglePersonaDrawer(false);
          toggleAvatarPopover(false);
          toggleBrainDrawer(false);
          toggleToolsPopover(false);
          selectCanvasImage(hitImg, { showPill: true, subtle: false, armedMove: false });
          return;
        }
        const hitCardFig = findCardFigureAtStagePoint(anchorScreen);
        if (hitCardFig) {
          evt.stopPropagation();
          closeToolPopover();
          togglePersonaDrawer(false);
          toggleAvatarPopover(false);
          toggleBrainDrawer(false);
          toggleToolsPopover(false);
          openCardFigBar(hitCardFig.hitFigureIdx);
        } else {
          hideCardFigBar();
        }
      }
    }, true);

    els.canvasHost.addEventListener('pointermove', (evt) => {
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
      } else if (evt.pointerType === 'mouse' && Date.now() - (state.lastPenActivityAt || 0) < 320) {
        return;
      }
      if (state.editor?.viewport && window.jsdraw?.Vec2) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (sp) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.lastPointerCanvas = { x: cp.x, y: cp.y };
        }
      }
      if (state.paramHandleDrag?.active || state.shapeDrag?.active || state.imageDrag?.active || state.cardFigDrag?.active) return;
      if (evt.buttons === 0) {
        const paramHover = Boolean(hitParametricHandleAtClient(evt.clientX, evt.clientY));
        els.canvasStage?.classList.toggle('is-param-handle-hover', paramHover);
        const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const movable = getActiveMovableShapeEntry();
        let moveHover = false;
        if (movable && screenPt && isScreenPointOnShapeEntry(screenPt, movable)) {
          moveHover = true;
        }
        if (state.activeTool !== 'select' && screenPt) {
          const hitImg = findStandaloneImageAtScreenPoint(screenPt);
          if (state.activeImageOverlay?.armedMove && hitImg === state.activeImageOverlay.element) {
            moveHover = true;
          }
          if (!state.activeImageOverlay || !state.activeImageOverlay.showPill) {
            if (hitImg) {
              if (!state.activeImageOverlay || state.activeImageOverlay.element !== hitImg) {
                selectCanvasImage(hitImg, { showPill: false, subtle: true, armedMove: false });
              }
            } else if (state.activeImageOverlay?.subtle) {
              clearCanvasImageOverlay();
            }
          }
        }
        if (moveHover !== Boolean(els.canvasStage?.classList.contains('is-shape-move-hover'))) {
          setShapeMoveHover(moveHover);
        }
      }
      if (!state.activePenRawMove || !els.canvasStage) return;
      const rect = els.canvasStage.getBoundingClientRect();
      state.activePenRawMove({ x: evt.clientX - rect.left, y: evt.clientY - rect.top });
    }, { passive: true });

    window.addEventListener('pointermove', (evt) => {
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        const drag = state.cardFigDrag;
        const dx = evt.clientX - drag.startClientX;
        const dy = evt.clientY - drag.startClientY;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        if (!drag.moved) {
          drag.moved = true;
          hideCardFigBar();
          if (els.cardFigHandle) els.cardFigHandle.hidden = true;
        }
        const deltaScreen = Math.abs(dx) >= Math.abs(dy * 0.85)
          ? dx
          : dy * Math.max(0.6, Math.min(2.2, drag.aspect));
        const nextFigW = Math.round(
          Math.max(drag.minW, Math.min(drag.maxW, drag.startFigW + deltaScreen / Math.max(0.25, drag.vpScale))),
        );
        drag.targetFigW = nextFigW;
        const previewW = nextFigW * drag.vpScale;
        const previewH = (nextFigW / Math.max(0.35, drag.aspect)) * drag.vpScale;
        const willStack = !drag.isImageOnly && nextFigW > CARD_FIGURE_ROW_MAX;
        const badgeText = willStack && drag.startLayoutMode === 'row'
          ? `${nextFigW}px · 下方大图`
          : `${nextFigW}px`;
        showPhotoResizePreview(
          {
            x: drag.startFigScreen.x,
            y: drag.startFigScreen.y,
            w: previewW,
            h: previewH,
          },
          badgeText,
        );
        return;
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateImageDrag(evt);
        return;
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateParametricHandleDrag(evt);
        return;
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateShapeDrag(evt);
      }
    }, true);

    window.addEventListener('pointercancel', (evt) => {
      els.canvasStage?.classList.remove('is-ink-drawing');
      state.selectClickDown = null;
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        cancelCardFigDrag();
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        cancelImageDrag();
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        cancelParametricHandleDrag();
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        cancelShapeDrag();
      }
      if (stylusBarrelPrevTool) {
        const restore = stylusBarrelPrevTool;
        stylusBarrelPrevTool = null;
        selectTool(restore);
      }
    }, true);

    window.addEventListener('pointerup', (evt) => {
      els.canvasStage?.classList.remove('is-ink-drawing');
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        const drag = state.cardFigDrag;
        const moved = drag.moved;
        const targetFigW = drag.targetFigW;
        drag.active = false;
        drag.pointerId = null;
        drag.moved = false;
        hidePhotoResizePreview();
        state.suppressPhotoOutsideClickUntil = Date.now() + 280;
        if (moved) {
          void resizeQuestionCardFigure(targetFigW);
        } else if (state.cardFigBarOpen) {
          hideCardFigBar();
        } else {
          openCardFigBar(0);
        }
        return;
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        if (state.imageDrag.moved) {
          rightClickDownPt = null;
        }
        finishImageDrag(evt);
        return;
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        finishParametricHandleDrag();
        return;
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        if (state.shapeDrag.moved) {
          rightClickDownPt = null;
        }
        finishShapeDrag(evt);
      }
      if (stylusBarrelPrevTool) {
        const restore = stylusBarrelPrevTool;
        stylusBarrelPrevTool = null;
        selectTool(restore);
      }
      if (state.activeTool === 'select') {
        const down = state.selectClickDown;
        state.selectClickDown = null;
        if (
          down &&
          down.pointerId === evt.pointerId &&
          Math.hypot(evt.clientX - down.clientX, evt.clientY - down.clientY) <= 6
        ) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          setTimeout(() => {
            if (state.activeTool !== 'select') return;
            if (getActiveSelectedElements().length === 0 && screenPt) {
              const hitImg = findAnyCanvasImageAtScreenPoint(screenPt);
              if (hitImg && typeof state.tools.select?.setSelection === 'function') {
                state.tools.select.setSelection([hitImg]);
              }
            }
            syncLassoMagicBar();
          }, 25);
        } else {
          setTimeout(() => syncLassoMagicBar(), 30);
        }
      }
    }, true);

    window.addEventListener('copy', (evt) => {
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;
      const elems = getActiveSelectedElements();
      if (!elems.length) return;
      if (copyElementsToCanvasClipboard(elems)) {
        evt.preventDefault();
        try {
          evt.clipboardData?.setData('application/x-tiyouju-wb', String(state.canvasClipboard.copiedAt));
          evt.clipboardData?.setData('text/plain', '');
        } catch (_) {}
      }
    }, true);

    window.addEventListener('paste', (evt) => {
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;
      const dt = evt.clipboardData;
      const types = dt && dt.types ? Array.from(dt.types) : [];
      if (types.includes('application/x-tiyouju-wb') && state.canvasClipboard?.elements?.length) {
        evt.preventDefault();
        evt.stopPropagation();
        pasteCanvasClipboardAt();
        return;
      }
      const items = dt && dt.items;
      if (items && items.length) {
        for (const item of items) {
          if (item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            evt.preventDefault();
            evt.stopPropagation();
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string') {
                void insertImageUrlOntoCanvas(reader.result, '粘贴图片');
              }
            };
            reader.readAsDataURL(file);
            return;
          }
        }
      }
      if (state.canvasClipboard?.elements?.length) {
        evt.preventDefault();
        evt.stopPropagation();
        pasteCanvasClipboardAt();
      }
    }, true);

    els.boardSelect.addEventListener('change', () => {
      const nextId = els.boardSelect.value;
      if (nextId && (!state.board || nextId !== state.board.id)) {
        void loadBoardById(nextId);
      }
    });

    els.newBoardBtn.addEventListener('click', () => {
      const pubId = state.board ? state.board.publication_id : (state.questionQueue[state.questionIndex] || null);
      void openOrCreateForQuestion(pubId, { forceNew: true });
    });

    els.paperSegmented.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-paper]');
      if (!btn) return;
      applyPaperStyle(btn.dataset.paper, { persist: true, applyToEditor: true });
    });

    els.palmRejectBtn.addEventListener('click', () => {
      applyPalmRejection(!state.palmReject);
      showToast(state.palmReject ? '防误触已开启：单指仅平移，笔/鼠标书写' : '已关闭防误触', 'info', 2000);
    });

    els.saveBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      els.exportMenuBtn.setAttribute('aria-expanded', 'false');
      void saveCurrentBoard({ silent: false });
    });

    els.exportMenu.addEventListener('click', (evt) => {
      evt.stopPropagation();
    });
    els.exportMenuBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeToolPopover();
      toggleToolsPopover(false);
      const willOpen = els.exportMenu.hidden;
      els.exportMenu.hidden = !willOpen;
      els.exportMenuBtn.setAttribute('aria-expanded', String(willOpen));
      els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.toggle('is-open', willOpen);
    });
    document.addEventListener('click', (evt) => {
      closeToolPopover();
      const inCanvas = Boolean(els.canvasHost && evt.target instanceof Node && els.canvasHost.contains(evt.target));
      hideSnapPill({ keepArmedMove: inCanvas });
      if (!els.axesPrompt || !(evt.target instanceof Node) || !els.axesPrompt.contains(evt.target)) {
        hideAxesPrompt();
      }
      const inPhotoUi =
        evt.target instanceof Node &&
        Boolean(
          (els.cardFigHandle && els.cardFigHandle.contains(evt.target)) ||
          (els.cardFigBar && els.cardFigBar.contains(evt.target)) ||
          (els.imageFrame && els.imageFrame.contains(evt.target)) ||
          (els.imagePill && els.imagePill.contains(evt.target)),
        );
      if (!inPhotoUi && !inCanvas && Date.now() >= (state.suppressPhotoOutsideClickUntil || 0)) {
        hideCardFigBar();
        clearCanvasImageOverlay();
      }
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
      togglePersonaDrawer(false);
      toggleAvatarPopover(false);
      toggleBrainDrawer(false);
      toggleToolsPopover(false);
    });
    els.exportPngBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void downloadPng();
    });
    els.exportSvgBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      downloadSvg();
    });
    els.saveSolutionImgBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void saveAsSolutionImage();
    });
    els.deleteBoardBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void deleteCurrentBoard();
    });

    els.toggleCompanionBtn.addEventListener('click', () => toggleCompanionPanel());
    if (els.closeCompanionBtn) {
      els.closeCompanionBtn.addEventListener('click', () => toggleCompanionPanel(false));
    }
    if (els.companionSettingsBtn) {
      els.companionSettingsBtn.addEventListener('click', async () => {
        const mod = await ensureCompanionPluginSettingsLoaded();
        if (mod && typeof mod.openModal === 'function') {
          mod.openModal();
        }
      });
    }
    window.addEventListener('tug:companion-settings-changed', () => {
      void refreshCompanionApiStatus();
    });
    window.addEventListener('tug:plugins-changed', () => {
      void refreshCompanionApiStatus();
    });

    if (els.questionToggleBtn) {
      els.questionToggleBtn.addEventListener('click', () => {
        if (!state.board || !state.board.question) return;
        setQuestionPopoverOpen(els.questionBar.hidden);
      });
    }

    els.collapseQuestionBtn.addEventListener('click', () => {
      setQuestionPopoverOpen(false);
    });

    els.stampQuestionBtn.addEventListener('click', () => {
      setQuestionPopoverOpen(false);
      void placeQuestionCardOnCanvas({ auto: false });
    });

    els.prevQuestionBtn.addEventListener('click', () => {
      if (state.questionIndex > 0) {
        state.questionIndex -= 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });
    els.nextQuestionBtn.addEventListener('click', () => {
      if (state.questionIndex < state.questionQueue.length - 1) {
        state.questionIndex += 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });

    els.companionModeSeg.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-mode]');
      if (!btn) return;
      setCompanionMode(btn.dataset.mode);
    });

    els.snoozeBtn.addEventListener('click', () => {
      if (!state.monitor) return;
      if (state.monitor.isSnoozed()) {
        state.monitor.clearSnooze();
        showToast('已恢复伴学轻巡检', 'info', 1800);
      } else {
        state.monitor.snooze(5 * 60_000);
        showToast('已开启免打扰 5 分钟，专心做题吧', 'info', 2200);
      }
      updateRhythmUI();
    });

    if (els.doneCheckBtn) {
      els.doneCheckBtn.addEventListener('click', () => {
        toggleToolsPopover(false);
        void requestCompanionCheck({ trigger: 'done_check', hintLevel: 3 });
      });
    }

    const getToolsMenuItems = () => (
      els.toolsPopover
        ? Array.from(els.toolsPopover.querySelectorAll('button[role="menuitem"]:not(:disabled)'))
        : []
    );

    if (els.toolsToggleBtn) {
      els.toolsToggleBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleToolsPopover();
      });
      els.toolsToggleBtn.addEventListener('keydown', (evt) => {
        if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
          evt.preventDefault();
          toggleToolsPopover(true);
          const items = getToolsMenuItems();
          if (items.length > 0) {
            (evt.key === 'ArrowUp' ? items[items.length - 1] : items[0]).focus();
          }
        }
      });
    }
    if (els.toolsPopover) {
      els.toolsPopover.addEventListener('click', (evt) => evt.stopPropagation());
      els.toolsPopover.addEventListener('keydown', (evt) => {
        const items = getToolsMenuItems();
        if (evt.key === 'Escape') {
          evt.preventDefault();
          evt.stopPropagation();
          toggleToolsPopover(false);
          els.toolsToggleBtn?.focus();
          return;
        }
        if (items.length === 0) return;
        const curIdx = items.indexOf(document.activeElement);
        if (evt.key === 'ArrowDown') {
          evt.preventDefault();
          items[(curIdx + 1) % items.length].focus();
        } else if (evt.key === 'ArrowUp') {
          evt.preventDefault();
          items[(curIdx - 1 + items.length) % items.length].focus();
        } else if (evt.key === 'Home') {
          evt.preventDefault();
          items[0].focus();
        } else if (evt.key === 'End') {
          evt.preventDefault();
          items[items.length - 1].focus();
        }
      });
    }
    window.addEventListener('resize', () => {
      if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
    });

    if (els.manualCheckBtn) {
      els.manualCheckBtn.addEventListener('click', () => {
        toggleToolsPopover(false);
        void requestCompanionCheck({ trigger: 'manual_check', hintLevel: 1 });
      });
    }

    document.querySelectorAll('.wb-ladder-btn[data-hint-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleToolsPopover(false);
        const level = Number(btn.dataset.hintLevel || 1);
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: level });
      });
    });

    if (els.avatarBtn) {
      els.avatarBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleAvatarPopover();
      });
    }
    if (els.avatarPopover) {
      els.avatarPopover.addEventListener('click', (evt) => evt.stopPropagation());
    }
    if (els.avatarPresetGrid) {
      els.avatarPresetGrid.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-avatar-preset]');
        if (!btn) return;
        void selectPresetAvatar(btn.dataset.avatarPreset);
      });
    }
    if (els.companionPanel) {
      // 兼容 --noreload 尚未重启后端时，内置人设头像自动切换至内联 WebP 兜底
      els.companionPanel.addEventListener('error', (evt) => {
        const target = evt.target;
        if (!target || target.tagName !== 'IMG') return;
        const presetKey = String(target.dataset?.avatarPreset || '').trim();
        if (!presetKey || !PRESET_AVATAR_FALLBACK_DATA[presetKey]) return;
        if (target.getAttribute('src') === PRESET_AVATAR_FALLBACK_DATA[presetKey]) return;
        state.useInlinePresetAvatars = true;
        applyInlinePresetFallbackToDom();
      }, true);
    }
    if (els.uploadAvatarBtn && els.avatarFileInput) {
      els.uploadAvatarBtn.addEventListener('click', () => {
        els.avatarFileInput.click();
      });
      els.avatarFileInput.addEventListener('change', () => {
        const file = els.avatarFileInput.files && els.avatarFileInput.files[0];
        if (file) void uploadCompanionAvatar(file);
      });
    }
    if (els.resetAvatarBtn) {
      els.resetAvatarBtn.addEventListener('click', () => {
        void resetCompanionAvatar();
      });
    }

    if (els.brainBtn) {
      els.brainBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleBrainDrawer();
      });
    }
    if (els.brainPopover) {
      els.brainPopover.addEventListener('click', (evt) => evt.stopPropagation());
    }
    if (els.brainDualSeg) {
      els.brainDualSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-dual]');
        if (!btn) return;
        void selectBrainDualMode(btn.dataset.dual);
      });
    }
    if (els.brainFastModeSeg) {
      els.brainFastModeSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-fast-mode]');
        if (!btn) return;
        void selectBrainFastMode(btn.dataset.fastMode);
      });
    }
    if (els.brainFastProvider) {
      els.brainFastProvider.addEventListener('change', () => {
        const prov = els.brainFastProvider.value;
        const eng = (state.brainEngines || []).find((e) => e.provider === prov);
        fillBrainModelSelect(els.brainFastModelSelect, els.brainFastModel, eng?.models || [], eng?.models?.[0] || '');
        if (eng && !eng.configured) {
          setBrainStatusText(els.brainFastStatus, '该服务商还没填密钥，请先点下方去填写', 'is-error');
        } else if (eng?.models?.[0]) {
          void saveBrainFastCustom();
        }
        if (els.brainFastSaveBtn) {
          els.brainFastSaveBtn.disabled = state.brainBusy || Boolean(eng && !eng.configured);
        }
        if (els.brainFastTestBtn) {
          els.brainFastTestBtn.disabled = state.brainBusy || Boolean(eng && !eng.configured);
        }
      });
    }
    if (els.brainFastModelSelect) {
      els.brainFastModelSelect.addEventListener('change', () => {
        if (els.brainFastModelSelect.value === WB_CUSTOM_MODEL_OPT) {
          if (els.brainFastModel) {
            els.brainFastModel.hidden = false;
            els.brainFastModel.focus();
          }
        } else {
          if (els.brainFastModel) {
            els.brainFastModel.hidden = true;
            els.brainFastModel.value = els.brainFastModelSelect.value;
          }
          void saveBrainFastCustom();
        }
      });
    }
    if (els.brainFastModel) {
      els.brainFastModel.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter') {
          evt.preventDefault();
          void saveBrainFastCustom();
        }
      });
    }
    if (els.brainFastSaveBtn) {
      els.brainFastSaveBtn.addEventListener('click', () => {
        void saveBrainFastCustom();
      });
    }
    if (els.brainFastTestBtn) {
      els.brainFastTestBtn.addEventListener('click', () => {
        void testBrainModelNonBlocking('fast');
      });
    }
    if (els.brainSlowProvider) {
      els.brainSlowProvider.addEventListener('change', () => {
        const prov = els.brainSlowProvider.value;
        const eng = (state.intakeEngines || []).find((e) => e.provider === prov);
        const choices = state.intakeModels?.[prov] || eng?.models || [];
        const nextModel = eng?.default_model || choices[0] || '';
        fillBrainModelSelect(els.brainSlowModelSelect, els.brainSlowModel, choices, nextModel);
        renderBrainDrawer({ preserveInputs: true });
        if (eng && !eng.available) {
          setBrainStatusText(els.brainSlowStatus, '这个引擎还没填密钥，请先点下方填写', 'is-error');
        } else if (nextModel) {
          void saveBrainSlowModel();
        }
      });
    }
    if (els.brainSlowModelSelect) {
      els.brainSlowModelSelect.addEventListener('change', () => {
        if (els.brainSlowModelSelect.value === WB_CUSTOM_MODEL_OPT) {
          if (els.brainSlowModel) {
            els.brainSlowModel.hidden = false;
            els.brainSlowModel.focus();
          }
          renderBrainDrawer({ preserveInputs: true });
        } else {
          if (els.brainSlowModel) {
            els.brainSlowModel.hidden = true;
            els.brainSlowModel.value = els.brainSlowModelSelect.value;
          }
          void saveBrainSlowModel();
        }
      });
    }
    if (els.brainSlowModel) {
      els.brainSlowModel.addEventListener('input', () => {
        renderBrainDrawer({ preserveInputs: true });
      });
      els.brainSlowModel.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter') {
          evt.preventDefault();
          void saveBrainSlowModel();
        }
      });
      els.brainSlowModel.addEventListener('blur', () => {
        if (!els.brainSlowModel.hidden && String(els.brainSlowModel.value || '').trim()) {
          void saveBrainSlowModel({ silent: true });
        }
      });
    }
    if (els.brainSlowTestBtn) {
      els.brainSlowTestBtn.addEventListener('click', () => {
        void saveAndTestBrainSlow();
      });
    }

    if (els.personaPill) {
      els.personaPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        togglePersonaDrawer();
      });
    }
    if (els.personaPopover) {
      els.personaPopover.addEventListener('click', (evt) => evt.stopPropagation());
    }
    if (els.personaOptions) {
      els.personaOptions.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-persona]');
        if (!btn) return;
        void selectCompanionPersona(btn.dataset.persona);
      });
    }
    if (els.saveCustomPersonaBtn) {
      els.saveCustomPersonaBtn.addEventListener('click', () => {
        void saveCustomPersona();
      });
    }
    if (els.customPersonaName) {
      els.customPersonaName.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter') {
          evt.preventDefault();
          if (els.customPersonaPrompt && !String(els.customPersonaPrompt.value || '').trim()) {
            els.customPersonaPrompt.focus();
          } else {
            void saveCustomPersona();
          }
        }
      });
    }
    if (els.customPersonaPrompt) {
      els.customPersonaPrompt.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter' && (evt.ctrlKey || evt.metaKey)) {
          evt.preventDefault();
          void saveCustomPersona();
        }
      });
    }

    els.revealSolutionBtn.addEventListener('click', () => {
      toggleToolsPopover(false);
      const q = state.board && state.board.question;
      if (q && q.has_reference_solution) {
        state.solutionRevealed = true;
        renderCompanionFeed();
      } else {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 4 });
      }
    });

    const renderChatAttachmentUI = () => {
      const att = state.chatAttachment;
      if (!els.askAttachment) return;
      if (!att) {
        els.askAttachment.hidden = true;
        if (els.askAttachPreview) els.askAttachPreview.removeAttribute('src');
        return;
      }
      els.askAttachment.hidden = false;
      if (els.askAttachPreview) els.askAttachPreview.src = att.dataUrl;
      const stickersEnabled = isCompanionStickersEnabled();
      if (els.askAttachTeachBtn) {
        els.askAttachTeachBtn.hidden = !stickersEnabled;
        els.askAttachTeachBtn.classList.toggle('is-active', Boolean(stickersEnabled && att.teachSticker));
        els.askAttachTeachBtn.setAttribute('aria-pressed', String(Boolean(stickersEnabled && att.teachSticker)));
      }
      if (els.askAttachHint) {
        els.askAttachHint.textContent = stickersEnabled
          ? (att.teachSticker
              ? '发给她就会记住并用上这张表情包'
              : '直接发图聊天（点上方可教她收为表情包）')
          : '发送图片，陪你一起看图解答';
      }
    };

    const clearChatAttachment = () => {
      state.chatAttachment = null;
      renderChatAttachmentUI();
    };

    const attachChatImageFile = (file) => {
      if (!file) return;
      const mime = String(file.type || '').toLowerCase();
      if (!/^image\/(png|gif|webp|jpeg|jpg)$/.test(mime)) {
        showToast(
          isCompanionStickersEnabled() ? '仅支持 PNG、GIF、WebP 或 JPG 图片/表情包' : '仅支持 PNG、GIF、WebP 或 JPG 图片',
          'error',
          2600,
        );
        return;
      }
      if (file.size > 4 * 1024 * 1024) {
        showToast('单张聊天图片不能超过 4 MB', 'error', 2600);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        if (!dataUrl.startsWith('data:image/')) return;
        const isAnimatedLike = mime === 'image/gif' || mime === 'image/webp';
        const setAttachment = (autoTeach) => {
          state.chatAttachment = {
            dataUrl,
            teachSticker: Boolean(isCompanionStickersEnabled() && autoTeach),
            isAnimated: isAnimatedLike,
            name: String(file.name || ''),
          };
          renderChatAttachmentUI();
          if (els.askInput) els.askInput.focus();
        };
        if (!isCompanionStickersEnabled()) {
          setAttachment(false);
          return;
        }
        if (isAnimatedLike) {
          setAttachment(true);
          return;
        }
        // 静态小方图（常见表情包尺寸）自动高亮「收为表情包」，宽幅题目截图默认不勾
        const probe = new Image();
        probe.onload = () => {
          const ratio = probe.width && probe.height ? Math.max(probe.width, probe.height) / Math.min(probe.width, probe.height) : 2;
          const looksLikeSticker = probe.width <= 540 && probe.height <= 540 && ratio <= 1.45;
          setAttachment(looksLikeSticker);
        };
        probe.onerror = () => setAttachment(false);
        probe.src = dataUrl;
      };
      reader.readAsDataURL(file);
    };

    if (els.askImageBtn && els.askImageInput) {
      els.askImageBtn.addEventListener('click', () => els.askImageInput.click());
      els.askImageInput.addEventListener('change', () => {
        const file = els.askImageInput.files && els.askImageInput.files[0];
        if (file) attachChatImageFile(file);
        els.askImageInput.value = '';
      });
    }
    if (els.askAttachTeachBtn) {
      els.askAttachTeachBtn.addEventListener('click', () => {
        if (!isCompanionStickersEnabled() || !state.chatAttachment) return;
        state.chatAttachment.teachSticker = !state.chatAttachment.teachSticker;
        renderChatAttachmentUI();
      });
    }
    if (els.askAttachClearBtn) {
      els.askAttachClearBtn.addEventListener('click', clearChatAttachment);
    }

    const autoGrowAskInput = () => {
      if (!els.askInput) return;
      els.askInput.style.height = 'auto';
      els.askInput.style.height = `${Math.min(92, Math.max(24, els.askInput.scrollHeight))}px`;
    };
    const sendQuestion = () => {
      const text = String(els.askInput.value || '').trim();
      const att = state.chatAttachment;
      if (!text && !att) return;
      els.askInput.value = '';
      autoGrowAskInput();
      clearChatAttachment();
      const wantsTeach = Boolean(
        isCompanionStickersEnabled() &&
          att &&
          (att.teachSticker || /表情包|收下|学会|以后.*发这个|存下来/.test(text)),
      );
      void requestCompanionCheck({
        trigger: 'user_question',
        hintLevel: 2,
        userMessage: text,
        userImageDataUrl: att ? att.dataUrl : '',
        teachSticker: wantsTeach,
      });
    };
    els.askSendBtn.addEventListener('click', sendQuestion);
    els.askInput.addEventListener('input', autoGrowAskInput);
    els.askInput.addEventListener('paste', (evt) => {
      const items = evt.clipboardData && evt.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === 'file' && String(item.type || '').startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            evt.preventDefault();
            evt.stopPropagation();
            attachChatImageFile(file);
            return;
          }
        }
      }
    });
    if (els.composerBox) {
      els.composerBox.addEventListener('dragover', (evt) => {
        if (evt.dataTransfer && Array.from(evt.dataTransfer.types || []).includes('Files')) {
          evt.preventDefault();
          els.composerBox.classList.add('is-dragover');
        }
      });
      els.composerBox.addEventListener('dragleave', () => {
        els.composerBox.classList.remove('is-dragover');
      });
      els.composerBox.addEventListener('drop', (evt) => {
        els.composerBox.classList.remove('is-dragover');
        const files = evt.dataTransfer && evt.dataTransfer.files;
        if (!files || !files.length) return;
        const imgFile = Array.from(files).find((f) => String(f.type || '').startsWith('image/'));
        if (imgFile) {
          evt.preventDefault();
          evt.stopPropagation();
          attachChatImageFile(imgFile);
        }
      });
    }
    els.askInput.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === 'Enter' && !evt.shiftKey) {
        evt.preventDefault();
        sendQuestion();
      }
    });

    const releaseTempHoldTool = ({ force = false } = {}) => {
      const kh = state.keyHold;
      if (!kh.tempTool || !kh.prevTool) {
        kh.tempTool = null;
        kh.prevTool = null;
        kh.holdKey = null;
        return;
      }
      const heldMs = Date.now() - (kh.holdStartedAt || 0);
      const isSpace = kh.holdKey === ' ';
      const shouldBounceBack = force || isSpace || heldMs >= 230;
      const restore = kh.prevTool;
      kh.tempTool = null;
      kh.prevTool = null;
      kh.holdKey = null;
      kh.holdStartedAt = 0;
      if (shouldBounceBack) {
        selectTool(restore);
      }
    };

    document.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === 'Shift') state.keyHold.shift = true;
      if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === 's') {
        evt.preventDefault();
        evt.stopPropagation();
        void saveCurrentBoard({ silent: false });
        return;
      }
      if (evt.key === 'Escape') {
        if (document.activeElement === els.askInput) {
          els.askInput.blur();
        }
        toggleShortcutsModal(false);
        closeToolPopover();
        cancelParametricHandleDrag();
        state.activeParamShapeEntry = null;
        cancelShapeDrag();
        clearArmedShapeMove();
        cancelPhotoManipulations();
        hideCardFigBar();
        clearCanvasImageOverlay();
        hideAxesPrompt();
        hideSnapPill();
        togglePersonaDrawer(false);
        toggleAvatarPopover(false);
        toggleBrainDrawer(false);
        const toolsWasOpen = Boolean(els.toolsPopover && !els.toolsPopover.hidden);
        const focusInTools = Boolean(toolsWasOpen && els.toolsPopover.contains(document.activeElement));
        toggleToolsPopover(false);
        if (focusInTools) els.toolsToggleBtn?.focus();
        if (!els.exportMenu.hidden) {
          els.exportMenu.hidden = true;
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        return;
      }
      if (isEditableTarget(document.activeElement)) return;

      const consume = () => {
        evt.preventDefault();
        evt.stopPropagation();
      };

      // Delete / Backspace 删除当前套索选区或已选中的独立照片
      if (evt.key === 'Delete' || evt.key === 'Backspace') {
        if (state.activeTool === 'select') {
          const elems = getActiveSelectedElements();
          if (elems.length && state.editor && window.jsdraw?.Erase) {
            consume();
            state.editor.dispatch(new window.jsdraw.Erase(elems));
            state.tools.select?.clearSelection?.();
            hideLassoMagicBar();
            return;
          }
        } else if (
          state.activeImageOverlay?.showPill &&
          state.activeImageOverlay.element &&
          state.editor &&
          window.jsdraw?.Erase
        ) {
          consume();
          const targetEl = state.activeImageOverlay.element;
          state.suppressStrokeTelemetry = true;
          try {
            state.editor.dispatch(new window.jsdraw.Erase([targetEl]));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          clearCanvasImageOverlay();
          showToast('已删除图片（Ctrl+Z 可恢复）', 'info', 1800);
          return;
        }
      }

      // #86: 套索选区 Ctrl+C / Ctrl+X / Ctrl+D 与 Ctrl+0 适应视野
      if ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey) {
        const ctrlKey = evt.key.toLowerCase();
        if (ctrlKey === '0') {
          consume();
          fitAllContentToView({ fromShortcut: true });
          return;
        }
        if (ctrlKey === 'c') {
          const elems = getActiveSelectedElements();
          if (elems.length) {
            consume();
            copyElementsToCanvasClipboard(elems);
            return;
          }
        }
        if (ctrlKey === 'x') {
          const elems = getActiveSelectedElements();
          if (elems.length && state.editor && window.jsdraw?.Erase) {
            consume();
            if (copyElementsToCanvasClipboard(elems)) {
              state.editor.dispatch(new window.jsdraw.Erase(elems));
              state.tools.select?.clearSelection?.();
              hideLassoMagicBar();
              showToast(`已剪切 ${elems.length} 项，按 Ctrl+V 粘贴`, 'info', 1800);
            }
            return;
          }
        }
        if (ctrlKey === 'd') {
          const elems = getActiveSelectedElements();
          if (elems.length) {
            consume();
            duplicateSelectedElementsOffset(elems);
            return;
          }
        }
      }

      if (!evt.ctrlKey && !evt.metaKey && !evt.altKey) {
        if (evt.key === '?' || (evt.shiftKey && evt.key === '/')) {
          consume();
          toggleShortcutsModal();
          return;
        }
        if (evt.key === ' ' && !evt.repeat) {
          consume();
          if (state.activeTool !== 'pan' && !state.keyHold.tempTool) {
            state.keyHold.prevTool = state.activeTool;
            state.keyHold.tempTool = 'pan';
            state.keyHold.holdKey = ' ';
            state.keyHold.holdStartedAt = Date.now();
            selectTool('pan');
          }
          return;
        }
        const lower = evt.key.toLowerCase();
        if (lower === '1') { consume(); selectTool('pen-0'); return; }
        if (lower === '2') { consume(); selectTool('pen-1'); return; }
        if (lower === '3') { consume(); selectTool('pen-2'); return; }
        if (lower === '4') { consume(); selectTool('pen-3'); return; }
        if (lower === '5') { consume(); selectTool('pen-4'); return; }
        if ((lower === 'l' || lower === 'e') && !evt.repeat) {
          consume();
          const targetTool = lower === 'l' ? 'laser' : 'eraser';
          if (state.activeTool !== targetTool && !state.keyHold.tempTool) {
            state.keyHold.prevTool = state.activeTool;
            state.keyHold.tempTool = targetTool;
            state.keyHold.holdKey = lower;
            state.keyHold.holdStartedAt = Date.now();
          }
          selectTool(targetTool);
          return;
        }
        if (lower === 's') { consume(); selectTool('select'); return; }
        if (lower === 'i') { consume(); selectTool('space'); return; }
        if (lower === 't') { consume(); selectTool('text'); return; }
        if (lower === 'h') { consume(); selectTool('pan'); return; }
        if (lower === 'd') { consume(); toggleActivePenDashed(); return; }
        if (lower === '[') { consume(); adjustActivePenThickness(-1); return; }
        if (lower === ']') { consume(); adjustActivePenThickness(1); return; }
        if (lower === 'r') { consume(); toggleRuler(); return; }
        if (lower === 'm') { consume(); toggleCurtain(); return; }
        if (lower === 'c') {
          consume();
          focusAskInput();
          return;
        }
      }
      const isPrevQuestionKey =
        ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && (evt.key === 'PageUp' || evt.key === 'ArrowLeft' || evt.key === ',')) ||
        (!evt.ctrlKey && !evt.metaKey && evt.altKey && !evt.shiftKey && (evt.key === 'ArrowLeft' || evt.key === 'ArrowUp')) ||
        ((evt.ctrlKey || evt.metaKey) && evt.altKey && !evt.shiftKey && evt.key === 'ArrowUp');
      const isNextQuestionKey =
        ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && (evt.key === 'PageDown' || evt.key === 'ArrowRight' || evt.key === '.')) ||
        (!evt.ctrlKey && !evt.metaKey && evt.altKey && !evt.shiftKey && (evt.key === 'ArrowRight' || evt.key === 'ArrowDown')) ||
        ((evt.ctrlKey || evt.metaKey) && evt.altKey && !evt.shiftKey && evt.key === 'ArrowDown');
      if (state.questionQueue.length > 1 && (isPrevQuestionKey || isNextQuestionKey)) {
        consume();
        if (isPrevQuestionKey) {
          if (state.questionIndex > 0) {
            state.questionIndex -= 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          } else {
            showToast('已经是本组第 1 题', 'info', 1400);
          }
        } else if (state.questionIndex < state.questionQueue.length - 1) {
          state.questionIndex += 1;
          void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
        } else {
          showToast('已经是本组最后 1 题', 'info', 1400);
        }
      }
    }, true);

    document.addEventListener('keyup', (evt) => {
      if (evt.key === 'Shift') state.keyHold.shift = false;
      const lower = evt.key === ' ' ? ' ' : evt.key.toLowerCase();
      if (state.keyHold.holdKey && lower === state.keyHold.holdKey) {
        releaseTempHoldTool({ force: false });
      }
    });

    window.addEventListener('blur', () => {
      state.keyHold.shift = false;
      els.canvasStage?.classList.remove('is-ink-drawing');
      cancelShapeDrag();
      cancelPhotoManipulations();
      if (state.keyHold.holdKey === ' ') releaseTempHoldTool({ force: true });
    });

    window.addEventListener('resize', () => {
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextW > 0 && Math.abs(nextW - (state.lastStageWidth || 0)) >= 4) {
        const prevW = state.lastStageWidth || nextW;
        state.lastStageWidth = nextW;
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
      }
      resizeLaserCanvas();
      if (state.axesPrompt?.visible) positionAxesPrompt();
      if (state.armedShapeMoveEntry || (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden)) {
        ensureLaserLoop();
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncPhotoOverlays();
      if (state.lassoBarVisible) syncLassoMagicBar();
    });

    window.addEventListener('beforeunload', (evt) => {
      if (state.dirty) {
        evt.preventDefault();
        evt.returnValue = '';
      }
    });
  }

  async function init() {
    els.toolDock = $('wbToolDock');
    els.undoBtn = $('wbUndoBtn');
    els.redoBtn = $('wbRedoBtn');
    els.insertImageBtn = $('wbInsertImageBtn');
    els.insertImageInput = $('wbInsertImageInput');
    els.toolPopover = $('wbToolPopover');
    els.popoverArrow = $('wbPopoverArrow');
    els.popPen = $('wbPopPen');
    els.popColors = $('wbPopColors');
    els.popStrokePath = $('wbPopStrokePath');
    els.popSizeSlider = $('wbPopSizeSlider');
    els.popSizeValue = $('wbPopSizeValue');
    els.popShapes = $('wbPopShapes');
    els.popNibRow = $('wbPopNibRow');
    els.popNib = $('wbPopNib');
    els.popLineStyle = $('wbPopLineStyle');
    els.popStabBtn = $('wbPopStabBtn');
    els.popAutoShapeBtn = $('wbPopAutoShapeBtn');
    els.popScratchBtn = $('wbPopScratchBtn');
    els.popSnapBtn = $('wbPopSnapBtn');
    els.popPressureBtn = $('wbPopPressureBtn');
    els.popVelocityPressureBtn = $('wbPopVelocityPressureBtn');
    els.popPressureCurveRow = $('wbPopPressureCurveRow');
    els.popPressureCurve = $('wbPopPressureCurve');
    els.stylusStatusBar = $('wbStylusStatusBar');
    els.stylusStatusText = $('wbStylusStatusText');
    els.stylusMeterFill = $('wbStylusMeterFill');
    els.popHoldDelayRow = $('wbPopHoldDelayRow');
    els.popHoldDelay = $('wbPopHoldDelay');
    els.popLaser = $('wbPopLaser');
    els.popLaserMode = $('wbPopLaserMode');
    els.popLaserColors = $('wbPopLaserColors');
    els.popSpace = $('wbPopSpace');
    els.popEraser = $('wbPopEraser');
    els.popEraserMode = $('wbPopEraserMode');
    els.popEraserSlider = $('wbPopEraserSlider');
    els.popEraserValue = $('wbPopEraserValue');
    els.clearCanvasBtn = $('wbClearCanvasBtn');
    els.popSelect = $('wbPopSelect');
    els.popSelectMode = $('wbPopSelectMode');
    els.popText = $('wbPopText');
    els.popTextColors = $('wbPopTextColors');
    els.popTextSizes = $('wbPopTextSizes');
    els.rulerBtn = $('wbRulerBtn');
    els.curtainBtn = $('wbCurtainBtn');
    els.laserCanvas = $('wbLaserCanvas');
    els.ruler = $('wbRuler');
    els.rulerAngle = $('wbRulerAngle');
    els.rulerCloseBtn = $('wbRulerCloseBtn');
    els.spaceGuide = $('wbSpaceGuide');
    els.spaceBand = els.spaceGuide ? els.spaceGuide.querySelector('.wb-space-band') : null;
    els.spaceLine = els.spaceGuide ? els.spaceGuide.querySelector('.wb-space-line') : null;
    els.spaceBadge = $('wbSpaceBadge');
    els.snapPill = $('wbSnapPill');
    els.snapPillLabel = $('wbSnapPillLabel');
    els.axesPrompt = $('wbAxesPrompt');
    els.lassoBar = $('wbLassoBar');
    els.cardFigHandle = $('wbCardFigHandle');
    els.cardFigBar = $('wbCardFigBar');
    els.cardFigSizeLabel = $('wbCardFigSizeLabel');
    els.cardFigPresetBtn = $('wbCardFigPresetBtn');
    els.imageFrame = $('wbImageFrame');
    els.imagePill = $('wbImagePill');
    els.imagePillLabel = $('wbImagePillLabel');
    els.imageSizeLabel = $('wbImageSizeLabel');
    els.photoResizePreview = $('wbPhotoResizePreview');
    els.photoResizeBadge = $('wbPhotoResizeBadge');
    els.popoverFigSizeRow = $('wbPopoverFigSizeRow');
    els.popoverFigSizeSeg = $('wbPopoverFigSizeSeg');
    els.curtain = $('wbCurtain');
    els.curtainGrip = $('wbCurtainGrip');
    els.curtainFlipBtn = $('wbCurtainFlipBtn');
    els.curtainCloseBtn = $('wbCurtainCloseBtn');
    els.fitViewBtn = $('wbFitViewBtn');
    els.shortcutsBtn = $('wbShortcutsBtn');
    els.shortcutsModal = $('wbShortcutsModal');
    els.shortcutsCloseBtn = $('wbShortcutsCloseBtn');
    els.headerTitle = $('wbHeaderTitle');
    els.questionToggleBtn = $('wbQuestionToggleBtn');
    els.questionCaret = $('wbQuestionCaret');
    els.questionNav = $('wbQuestionNav');
    els.prevQuestionBtn = $('wbPrevQuestionBtn');
    els.nextQuestionBtn = $('wbNextQuestionBtn');
    els.questionCounter = $('wbQuestionCounter');
    els.boardSelect = $('wbBoardSelect');
    els.newBoardBtn = $('wbNewBoardBtn');
    els.paperSegmented = $('wbPaperSegmented');
    els.stylusSettingsBtn = $('wbStylusSettingsBtn');
    els.palmRejectBtn = $('wbPalmRejectBtn');
    els.palmRejectState = $('wbPalmRejectState');
    els.saveBadge = $('wbSaveBadge');
    els.saveBtn = $('wbSaveBtn');
    els.exportMenuBtn = $('wbExportMenuBtn');
    els.exportMenu = $('wbExportMenu');
    els.exportPngBtn = $('wbExportPngBtn');
    els.exportSvgBtn = $('wbExportSvgBtn');
    els.saveSolutionImgBtn = $('wbSaveSolutionImgBtn');
    els.deleteBoardBtn = $('wbDeleteBoardBtn');
    els.toggleCompanionBtn = $('wbToggleCompanionBtn');
    els.closeCompanionBtn = $('wbCloseCompanionBtn');
    els.topCompanionDot = $('wbTopCompanionDot');
    els.questionBar = $('wbQuestionBar');
    els.questionNumberChip = $('wbQuestionNumberChip');
    els.questionTypeChip = $('wbQuestionTypeChip');
    els.questionSource = $('wbQuestionSource');
    els.stampQuestionBtn = $('wbStampQuestionBtn');
    els.collapseQuestionBtn = $('wbCollapseQuestionBtn');
    els.stemContent = $('wbStemContent');
    els.optionsGrid = $('wbOptionsGrid');
    els.figuresStrip = $('wbFiguresStrip');
    els.canvasStage = $('wbCanvasStage');
    els.canvasHost = $('wbCanvasHost');
    els.cueOverlay = $('wbCueOverlay');
    els.pinLayer = $('wbPinLayer');
    els.resizer = $('wbResizer');
    els.companionPanel = $('wbCompanionPanel');
    els.companionDivider = $('wbCompanionDivider');
    els.discoverySlot = $('wbCompanionDiscoverySlot');
    els.companionSettingsBtn = $('wbCompanionSettingsBtn');
    els.companionDot = $('wbCompanionDot');
    els.snoozeBtn = $('wbSnoozeBtn');
    els.companionModeSeg = $('wbCompanionModeSeg');
    els.doneCheckBtn = $('wbDoneCheckBtn');
    els.toolsToggleBtn = $('wbToolsToggleBtn');
    els.toolsPopover = $('wbToolsPopover');
    els.manualCheckBtn = $('wbManualCheckBtn');
    els.rhythmPhase = $('wbRhythmPhase');
    els.strokeMetric = $('wbStrokeMetric');
    els.timerMetric = $('wbTimerMetric');
    els.avatarBtn = $('wbAvatarBtn');
    els.heroAvatarSvg = $('wbHeroAvatarSvg');
    els.heroAvatarImg = $('wbHeroAvatarImg');
    els.avatarFileInput = $('wbAvatarFileInput');
    els.avatarPopover = $('wbAvatarPopover');
    els.avatarModeBadge = $('wbAvatarModeBadge');
    els.avatarPresetGrid = $('wbAvatarPresetGrid');
    els.uploadAvatarBtn = $('wbUploadAvatarBtn');
    els.resetAvatarBtn = $('wbResetAvatarBtn');
    els.personaPill = $('wbPersonaPill');
    els.personaPillText = $('wbPersonaPillText');
    els.brainBtn = $('wbBrainBtn');
    els.brainPillText = $('wbBrainPillText');
    els.brainPopover = $('wbBrainPopover');
    els.brainDualSeg = $('wbBrainDualSeg');
    els.brainFastSection = $('wbBrainFastSection');
    els.brainFastModeSeg = $('wbBrainFastModeSeg');
    els.brainFastAutoNote = $('wbBrainFastAutoNote');
    els.brainFastCustomBox = $('wbBrainFastCustomBox');
    els.brainFastProvider = $('wbBrainFastProvider');
    els.brainFastModelSelect = $('wbBrainFastModelSelect');
    els.brainFastModel = $('wbBrainFastModel');
    els.brainFastStatus = $('wbBrainFastStatus');
    els.brainFastTestBtn = $('wbBrainFastTestBtn');
    els.brainFastSaveBtn = $('wbBrainFastSaveBtn');
    els.brainSlowSection = $('wbBrainSlowSection');
    els.brainSlowBadge = $('wbBrainSlowBadge');
    els.brainSlowProvider = $('wbBrainSlowProvider');
    els.brainSlowModelSelect = $('wbBrainSlowModelSelect');
    els.brainSlowModel = $('wbBrainSlowModel');
    els.brainSlowStatus = $('wbBrainSlowStatus');
    els.brainSlowTestBtn = $('wbBrainSlowTestBtn');
    els.monitorLink = $('wbMonitorLink');
    els.personaPopover = $('wbPersonaPopover');
    els.personaOptions = $('wbPersonaOptions');
    els.customPersonaPreview = $('wbCustomPersonaPreview');
    els.customPersonaBox = $('wbCustomPersonaBox');
    els.customPersonaName = $('wbCustomPersonaName');
    els.customPersonaPrompt = $('wbCustomPersonaPrompt');
    els.saveCustomPersonaBtn = $('wbSaveCustomPersonaBtn');
    els.progressFill = $('wbProgressFill');
    els.apiNotice = $('wbApiNotice');
    els.apiNoticeText = $('wbApiNoticeText');
    els.companionFeed = $('wbCompanionFeed');
    els.revealSolutionBtn = $('wbRevealSolutionBtn');
    els.composerBox = $('wbComposerBox');
    els.askAttachment = $('wbAskAttachment');
    els.askAttachPreview = $('wbAskAttachPreview');
    els.askAttachTeachBtn = $('wbAskAttachTeachBtn');
    els.askAttachHint = $('wbAskAttachHint');
    els.askAttachClearBtn = $('wbAskAttachClearBtn');
    els.askImageInput = $('wbAskImageInput');
    els.askImageBtn = $('wbAskImageBtn');
    els.askInput = $('wbAskInput');
    els.askSendBtn = $('wbAskSendBtn');
    els.tooltip = $('wbTooltip');
    els.toast = $('wbToast');

    state.monitor = window.WhiteboardCompanion.createCompanionMonitor();
    state.palmReject = readPref(STORAGE_KEYS.palmReject, '0') === '1';
    state.paperStyle = readPref(STORAGE_KEYS.paperStyle, 'blank');
    const savedCardFigW = Number(readPref(STORAGE_KEYS.cardFigureWidth, String(CARD_FIGURE_WIDTH_DEFAULT)));
    if (Number.isFinite(savedCardFigW) && savedCardFigW >= CARD_FIGURE_WIDTH_MIN && savedCardFigW <= CARD_FIGURE_WIDTH_MAX) {
      state.cardFigureWidth = Math.round(savedCardFigW);
    }
    state.avatarPreset = normalizeAvatarPreset(readPref(STORAGE_KEYS.avatarPreset, 'auto'));
    syncAvatarUI();
    try {
      setCompanionMode(readPref(STORAGE_KEYS.companionMode, 'manual'));
    } catch (_) {
      /* never block board loading if companion stub differs */
    }
    // 默认无侧栏全宽画布；仅在确认伴学插件已安装并启用后再展开侧栏
    toggleCompanionPanel(false, { persist: false });

    window.TugWhiteboardHost = {
      captureSnapshot: (opts) => captureViewportSnapshotForCompanion(opts || {}),
      getQuestionMeta: () => state.board?.question || null,
      isCompanionActive: () => Boolean(state.companionPluginActive),
      openCompanionSettings: () => {
      void ensureCompanionPluginSettingsLoaded().then((mod) => mod?.openModal?.());
    },
      refreshPluginState: () => refreshCompanionApiStatus(),
    };

    loadSavedPenConfigs();
    setupGlobalTooltip();
    setupResizer();
    setupLaserPointer();
    setupInsertSpaceOverlay();
    setupVirtualRuler();
    setupClassroomCurtain();
    setupLassoMagicBar();
    setupPhotoResizeInteractions();
    setupQuestionMarkGestureTracker();
    bindEvents();
    startCompanionTicker();
    // 伴学插件状态检测与画布首屏载入并行执行，避免进入/重开白板时被伴学健康探测串联阻塞卡顿
    void refreshCompanionApiStatus();

    const params = new URLSearchParams(window.location.search);
    const boardId = (params.get('board') || '').trim();
    const qidsRaw = (params.get('qids') || '').trim();
    const qid = (params.get('qid') || params.get('publication_id') || '').trim();
    const qqueueMode = (params.get('qqueue') || '').trim();
    const forceNew = params.get('new') === '1';

    if (qqueueMode === 'session') {
      try {
        const rawQueue = sessionStorage.getItem('tiyouju_wb_pending_queue_v1') || '';
        const parsedQueue = rawQueue ? JSON.parse(rawQueue) : [];
        if (Array.isArray(parsedQueue) && parsedQueue.length > 0) {
          state.questionQueue = parsedQueue.map((s) => String(s || '').trim()).filter(Boolean);
        }
      } catch (_) {
        /* ignore corrupted session queue */
      }
    }
    if (state.questionQueue.length === 0) {
      if (qidsRaw) {
        state.questionQueue = qidsRaw.split(',').map((s) => s.trim()).filter(Boolean);
      } else if (qid) {
        state.questionQueue = [qid];
      }
    }
    if (qid && state.questionQueue.length > 0) {
      const idx = state.questionQueue.indexOf(qid);
      if (idx >= 0) state.questionIndex = idx;
    }

    try {
      if (boardId) {
        await loadBoardById(boardId);
      } else if (state.questionQueue.length > 0) {
        await openOrCreateForQuestion(state.questionQueue[0], { forceNew });
      } else {
        // 打开最近的自由白板，如果没有则新建一张
        const list = await apiJson('/api/whiteboards?standalone=1');
        if (Array.isArray(list.boards) && list.boards.length > 0 && !forceNew) {
          await loadBoardById(list.boards[0].id);
        } else {
          await openOrCreateForQuestion(null, { forceNew: true });
        }
      }
    } catch (err) {
      setSaveBadge('载入失败', 'error');
      showToast(err.message || '打开白板失败', 'error', 4000);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    void init();
  });
})();
