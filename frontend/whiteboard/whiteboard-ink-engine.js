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
    if (Array.isArray(shape.vertices)) copy.vertices = shape.vertices.map((p) => ({ ...p }));
    if (Array.isArray(shape.anchors)) copy.anchors = shape.anchors.map((a) => ({ ...a }));
    return copy;
  }

  function recomputeAnchors(shape) {
    if (!shape) return shape;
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

    // 检查自交次数（来回涂抹常常自交，而普通字母 M/W/Z 很少自交）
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

    // 多重保险判定：
    //  - 至少 3 次急折返（即 4 笔来回）
    //  - 且满足：(高往返密度 >= 2.65) 或 (4 次以上折返且密度 >= 2.2) 或 (3 次以上非常尖锐的折返 >= 145° 且密度 >= 2.35 或有自交)
    const strongScribble =
      (reversals >= 3 && density >= 2.65) ||
      (reversals >= 4 && density >= 2.15) ||
      (reversals >= 3 && medianAngle >= 145 && (density >= 2.25 || selfIntersections >= 1));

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
    // 波浪线每次折返都在往前平移，不会来回扫过同一片区域；检查首尾距离是否远小于路径总长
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

    return {
      detected: true,
      bbox,
      reversals,
      density,
      selfIntersections,
      medianAngle,
      hitPoints: sampled,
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
    } = opts;
    if (!pressureEnabled) return 0.5;
    const preset = STYLUS_PRESSURE_PRESETS[curve] || STYLUS_PRESSURE_PRESETS.standard;
    let effectivePressure;
    if (useVelocity) {
      const v = Math.max(0, Math.min(3.5, Number(velocityPxPerMs) || 0));
      effectivePressure = Math.max(0.08, Math.min(0.9, 0.82 * Math.exp(-v * 0.95) + 0.08));
    } else {
      const num = Number(rawPressure);
      effectivePressure = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.5;
    }
    return preset.minScale + Math.pow(effectivePressure, preset.gamma) * (preset.maxScale - preset.minScale);
  }

  /**
   * 实时追踪数位笔事件类型、压感范围与采样率（Hz），用于：
   *  - 识别真硬件压感是否生效；
   *  - 检测高漫 M6 等驱动未勾选「启用 Windows Ink」时始终回报恒定 0.5 压感的情况并给出针对性提示。
   */
  function createStylusTelemetryTracker() {
    let pointerType = '';
    let samples = 0;
    let penSamples = 0;
    let mouseSamples = 0;
    let strokeCount = 0;
    let minPressure = Infinity;
    let maxPressure = -Infinity;
    let lastPressure = 0;
    let varyingSamples = 0;
    let hasRealPressure = false;
    let lastMoveTime = 0;
    let intervalEmaMs = 0;

    function getState() {
      const windowsInkSuspectedOff = !hasRealPressure && (
        penSamples >= 12 || (samples >= 24 && strokeCount >= 2)
      );
      const estimatedHz = intervalEmaMs > 0 ? Math.round(1000 / intervalEmaMs) : 0;
      let statusKind = 'idle';
      let statusText = '落笔自动检测数位笔压感与采样率';
      if (hasRealPressure) {
        statusKind = 'ready';
        statusText = estimatedHz >= 80
          ? `数位笔压感已就绪 · 约 ${estimatedHz}Hz`
          : '数位笔压感已就绪';
      } else if (windowsInkSuspectedOff) {
        statusKind = 'warn';
        statusText = '未收到系统压感（恒定 0.5）· 高漫等数位板请在驱动「工作区域」勾选「启用 Windows Ink」，或开启笔速模拟';
      }
      return {
        pointerType,
        samples,
        penSamples,
        mouseSamples,
        strokeCount,
        hasRealPressure,
        windowsInkSuspectedOff,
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
        if (pType === 'pen') penSamples += 1;
        else if (pType === 'mouse') mouseSamples += 1;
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
      lastPressure = 0;
      varyingSamples = 0;
      hasRealPressure = false;
      lastMoveTime = 0;
      intervalEmaMs = 0;
    }

    return { record, getState, reset };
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
    recomputeAnchors,
    cloneShape,
    STYLUS_PRESSURE_PRESETS,
    LOW_LAG_STABILIZER_OPTIONS,
    computeStylusWidthFactor,
    createStylusTelemetryTracker,
  };
}));
