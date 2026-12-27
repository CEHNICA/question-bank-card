/* ==========================================================================
 * 题有据 · 智能手写几何与手势引擎（纯算法层，零外部依赖，可独立单测）
 *
 * 覆盖能力：
 *  1. Draw & Hold 智能图形规整：直线 / 箭头 / 正圆 / 椭圆 / 三角形 /
 *     矩形与正方形 / 平行四边形 / 菱形 / 梯形 / 圆弧 / 抛物线 / 双曲线 / 直角坐标系
 *  2. 规整后不抬笔橡皮筋微调（端点 / 角度 / 半径 / 开口 / 缩放与旋转）
 *  3. OneNote 风格「乱划擦除」（Scratch-to-Erase）多保险防误触识别
 *  4. 实线 / 虚线 / 立体几何半虚线椭圆 / 焦点准线与渐近线路径生成
 *  5. 顶点 / 端点 / 圆心 / 焦点 / 相切 / 对齐的对象靠近磁吸（含滞回拉脱）与虚拟数学直尺贴边投影
 * ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.WhiteboardInkEngine = api;
    if (api && api.MathEngine) {
      root.WhiteboardMathEngine = api.MathEngine;
    }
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

  function segmentIntersectionPoint(a, b, c, d) {
    const rx = b.x - a.x;
    const ry = b.y - a.y;
    const sx = d.x - c.x;
    const sy = d.y - c.y;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) <= 1e-8) return null;
    const qpx = c.x - a.x;
    const qpy = c.y - a.y;
    const t = (qpx * sy - qpy * sx) / den;
    const u = (qpx * ry - qpy * rx) / den;
    return {
      x: a.x + t * rx,
      y: a.y + t * ry,
      t,
      u,
    };
  }

  function resampleToCount(pts, targetCount = 24) {
    if (!Array.isArray(pts) || pts.length < 2) return pts ? pts.slice() : [];
    const count = Math.max(3, Math.round(Number(targetCount) || 24));
    const total = polylineLength(pts);
    if (total <= 1e-6) return pts.map((p) => ({ x: p.x, y: p.y }));
    const step = total / (count - 1);
    const out = [{ x: pts[0].x, y: pts[0].y }];
    let acc = 0;
    let prev = pts[0];
    for (let i = 1; i < pts.length && out.length < count - 1; i += 1) {
      const cur = pts[i];
      let segLen = dist(prev, cur);
      if (segLen <= 1e-6) continue;
      while (acc + segLen >= step && out.length < count - 1) {
        const remain = step - acc;
        const ratio = remain / segLen;
        const np = {
          x: prev.x + (cur.x - prev.x) * ratio,
          y: prev.y + (cur.y - prev.y) * ratio,
        };
        out.push(np);
        prev = np;
        segLen = dist(prev, cur);
        acc = 0;
      }
      acc += segLen;
      prev = cur;
    }
    const last = pts[pts.length - 1];
    out.push({ x: last.x, y: last.y });
    return out;
  }

  /**
   * PaleoSketch 尺度无关方向特征：
   * - DCR (Direction Change Ratio): 最大局部转向 / 平均局部转向，区分平滑曲线与尖角折线
   * - NDDE (Normalized Distance between Direction Extremes): 方向极值间弧长 / 总弧长
   */
  function computeDirectionFeatures(pts) {
    if (!Array.isArray(pts) || pts.length < 3) {
      return { dcr: 1, ndde: 1, maxTurnRad: 0, meanTurnRad: 0, cornerCount: 0, rdpPts: pts ? pts.slice() : [] };
    }
    const bbox = bboxOfPoints(pts);
    const pathLen = polylineLength(pts);
    // 密集笔迹均匀重采样至 24 点并用跨步弦向量算转向；稀疏笔迹（<12 点）直接按原顶点算转向，避免线性插值制造虚假 0° 折段抬高 DCR
    const isSparse = pts.length < 12;
    const work = isSparse ? pts : resampleToCount(pts, 24);
    const stride = isSparse ? 1 : Math.max(1, Math.min(3, Math.floor((work.length - 1) / 6)));
    const segAngles = [];
    for (let i = 0; i + stride < work.length; i += stride) {
      const dx = work[i + stride].x - work[i].x;
      const dy = work[i + stride].y - work[i].y;
      if (Math.hypot(dx, dy) > 1e-5) {
        segAngles.push(Math.atan2(dy, dx));
      }
    }
    if (segAngles.length < 2) {
      const rdpPts = simplifyRDP(pts, Math.max(3, bbox.maxDim * 0.07));
      return { dcr: 1, ndde: 1, maxTurnRad: 0, meanTurnRad: 0, cornerCount: Math.max(0, rdpPts.length - 2), rdpPts };
    }
    let sumTurn = 0;
    let maxTurnRad = 0;
    const unwrapped = [segAngles[0]];
    for (let i = 1; i < segAngles.length; i += 1) {
      const delta = normalizeAngle(segAngles[i] - segAngles[i - 1]);
      const absDelta = Math.abs(delta);
      sumTurn += absDelta;
      if (absDelta > maxTurnRad) maxTurnRad = absDelta;
      unwrapped.push(unwrapped[i - 1] + delta);
    }
    const meanTurnRad = sumTurn / Math.max(1, segAngles.length - 1);
    const dcr = meanTurnRad > 1e-4 ? (maxTurnRad / meanTurnRad) : 1;

    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 1; i < unwrapped.length; i += 1) {
      if (unwrapped[i] < unwrapped[minIdx]) minIdx = i;
      if (unwrapped[i] > unwrapped[maxIdx]) maxIdx = i;
    }
    const ndde = Math.abs(maxIdx - minIdx) / Math.max(1, unwrapped.length - 1);
    const rdpEps = Math.max(2.5, Math.min(bbox.maxDim * 0.08, pathLen * 0.045));
    const rdpPts = simplifyRDP(pts, rdpEps);
    return {
      dcr,
      ndde,
      maxTurnRad,
      meanTurnRad,
      cornerCount: Math.max(0, rdpPts.length - 2),
      rdpPts,
    };
  }

  /**
   * Taubin 代数圆拟合（对 30°~150° 小弧零收缩偏差，远稳于三点定圆）
   */
  function fitCircleAlgebraic(pts) {
    if (!Array.isArray(pts) || pts.length < 3) return null;
    const n = pts.length;
    let meanX = 0;
    let meanY = 0;
    for (let i = 0; i < n; i += 1) {
      meanX += pts[i].x;
      meanY += pts[i].y;
    }
    meanX /= n;
    meanY /= n;

    let Mxx = 0;
    let Myy = 0;
    let Mxy = 0;
    let Mxz = 0;
    let Myz = 0;
    let Mzz = 0;
    for (let i = 0; i < n; i += 1) {
      const u = pts[i].x - meanX;
      const v = pts[i].y - meanY;
      const z = u * u + v * v;
      Mxx += u * u;
      Myy += v * v;
      Mxy += u * v;
      Mxz += u * z;
      Myz += v * z;
      Mzz += z * z;
    }
    Mxx /= n;
    Myy /= n;
    Mxy /= n;
    Mxz /= n;
    Myz /= n;
    Mzz /= n;

    const Mz = Mxx + Myy;
    const CovXY = Mxx * Myy - Mxy * Mxy;
    if (Mz <= 1e-9) return null;

    const A3 = 4 * Mz;
    const A2 = -3 * Mz * Mz - Mzz;
    const A1 = Mzz * Mz + 4 * CovXY * Mz - Mxz * Mxz - Myz * Myz - Mz * Mz * Mz;
    const A0 = Mxz * Mxz * Myy + Myz * Myz * Mxx - Mzz * CovXY - 2 * Mxz * Myz * Mxy + Mz * Mz * CovXY;
    const A22 = A2 + A2;
    const A33 = A3 + A3 + A3;

    let x = 0;
    let y = A0;
    for (let iter = 0; iter < 20; iter += 1) {
      const dy = A1 + x * (A22 + x * A33);
      if (Math.abs(dy) <= 1e-12) break;
      const xNew = x - y / dy;
      if (!Number.isFinite(xNew)) break;
      const yNew = A0 + xNew * (A1 + xNew * (A2 + xNew * A3));
      if (Math.abs(yNew) >= Math.abs(y)) break;
      x = xNew;
      y = yNew;
      if (Math.abs(y) <= 1e-10) break;
    }

    const det = x * x - x * Mz + CovXY;
    if (Math.abs(det) <= 1e-10) return null;
    const ux = (Mxz * (Myy - x) - Myz * Mxy) / (2 * det);
    const uy = (Myz * (Mxx - x) - Mxz * Mxy) / (2 * det);
    const r = Math.sqrt(Math.max(0, ux * ux + uy * uy + Mz));
    if (!Number.isFinite(ux) || !Number.isFinite(uy) || !Number.isFinite(r) || r <= 1e-4) return null;
    return {
      cx: ux + meanX,
      cy: uy + meanY,
      r,
    };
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
   * 预筛末尾轻回锋（#93）：判断最后 ~28% 采样点是否存在明确方向反转（>95°）且位移 >=2.3px 且不再前进
   */
  function detectTailFlickCandidate(pts) {
    if (!Array.isArray(pts) || pts.length < 3) return null;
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
    if (maxD < 34 || tipIdx < 2 || tipIdx >= pts.length - 1) return null;
    const tip = pts[tipIdx];
    const end = pts[pts.length - 1];
    const flickVec = { x: end.x - tip.x, y: end.y - tip.y };
    const flickDisp = Math.hypot(flickVec.x, flickVec.y);
    if (flickDisp < 2.3) return null;
    const headPts = pts.slice(tipIdx);
    const headLen = polylineLength(headPts);
    const inTailWindow = tipIdx >= Math.floor(pts.length * 0.72) || headLen <= Math.max(14, maxD * 0.14);
    if (!inTailWindow) return null;

    const shaftDir = { x: (tip.x - start.x) / maxD, y: (tip.y - start.y) / maxD };
    const angleFromShaftDeg = angleBetweenVectors(shaftDir, flickVec) / DEG;
    if (angleFromShaftDeg < 95) return null;

    for (let i = 1; i < headPts.length; i += 1) {
      const proj = (headPts[i].x - tip.x) * shaftDir.x + (headPts[i].y - tip.y) * shaftDir.y;
      if (proj > 1.2) return null;
    }
    if (headLen / Math.max(1e-6, flickDisp) > 1.85) return null;
    return { tipIdx, maxD, flickDisp, headLen, angleFromShaftDeg };
  }

  /**
   * #93: 去除末尾真正静止停顿产生的抖动点，绝不吃掉末尾方向反转的轻回锋
   */
  function trimStationaryTail(pts, radiusPx = 4.5) {
    if (!Array.isArray(pts) || pts.length < 4) return pts ? pts.slice() : [];
    const hasFlick = Boolean(detectTailFlickCandidate(pts));

    // 1. 先检查末尾是否存在连续微小位移（< 0.8px 持续 >= 3 帧），遇到方向反转 (>90°) 立即停止裁剪
    let cut = pts.length - 1;
    let tinyRun = 0;
    while (cut > 2) {
      const stepLen = dist(pts[cut - 1], pts[cut]);
      if (stepLen < 0.8) {
        tinyRun += 1;
        cut -= 1;
      } else {
        break;
      }
    }
    let work = tinyRun >= 3 ? pts.slice(0, cut + 1) : pts.slice();
    if (hasFlick) {
      return work.length >= 2 ? work : pts.slice();
    }

    // 2. 非回锋场景：仅当末尾点真正来回震荡停留在小抖动团内（尾部路径长 >= 2.0 × 净位移）才裁掉，绝不裁掉干净小弧的单向运动末端
    const maxBall = Math.min(Number(radiusPx) || 4.5, 2.4);
    const end = work[work.length - 1];
    let ballCut = work.length - 1;
    while (ballCut > 2) {
      const prev = work[ballCut - 1];
      if (dist(prev, end) > maxBall) break;
      if (ballCut >= 2 && ballCut < work.length - 1) {
        const vPrev = { x: work[ballCut].x - prev.x, y: work[ballCut].y - prev.y };
        const vNext = { x: work[ballCut + 1].x - work[ballCut].x, y: work[ballCut + 1].y - work[ballCut].y };
        if (Math.hypot(vPrev.x, vPrev.y) >= 1.5 && Math.hypot(vNext.x, vNext.y) >= 1.5) {
          if (angleBetweenVectors(vPrev, vNext) > Math.PI * 0.5) break;
        }
      }
      ballCut -= 1;
    }
    if (ballCut < work.length - 2) {
      const tailSlice = work.slice(ballCut);
      const tailLen = polylineLength(tailSlice);
      const tailDisp = dist(tailSlice[0], tailSlice[tailSlice.length - 1]);
      if (tailLen >= Math.max(2.0, tailDisp * 2.0)) {
        work = work.slice(0, Math.min(work.length, ballCut + 2));
      }
    }
    return work.length >= 2 ? work : pts.slice();
  }

  // =========================== 图形拟合器 ===========================

  function fitLine(pts, bbox) {
    const start = pts[0];
    const end = pts[pts.length - 1];
    const chord = dist(start, end);
    if (chord < 24) return null;
    const pathLen = polylineLength(pts);
    // #98: 收紧弦弧比（1.24 会把 90°~120° 弧误放进直线候选）
    if (pathLen / chord > 1.14) return null;

    const ux = (end.x - start.x) / chord;
    const uy = (end.y - start.y) / chord;
    let sumSq = 0;
    let maxErr = 0;
    const signedOffsets = [];
    for (let i = 0; i < pts.length; i += 1) {
      const d = pointToSegmentDist(pts[i], start, end);
      sumSq += d * d;
      if (d > maxErr) maxErr = d;
      const sd = (pts[i].x - start.x) * (-uy) + (pts[i].y - start.y) * ux;
      signedOffsets.push(sd);
    }
    const rms = Math.sqrt(sumSq / pts.length);
    const sagittaRatio = maxErr / chord;

    let posCount = 0;
    let negCount = 0;
    const sigFloor = Math.max(0.3, maxErr * 0.12);
    for (let i = 1; i < signedOffsets.length - 1; i += 1) {
      if (signedOffsets[i] > sigFloor) posCount += 1;
      else if (signedOffsets[i] < -sigFloor) negCount += 1;
    }
    const totalSig = posCount + negCount;
    const oneSidedRatio = totalSig > 0 ? Math.max(posCount, negCount) / totalSig : 0;

    // #98: 尺度无关的矢高/弦长闸门 —— 单侧弯曲超过 5%（对应 θ > 22°）一律不判直线
    if (oneSidedRatio >= 0.80 && totalSig >= 2 && sagittaRatio > 0.05) {
      return null;
    }

    const maxTol = Math.max(4.5, chord * 0.065);
    const rmsTol = Math.max(2.6, chord * 0.038);
    if (maxErr > maxTol || rms > rmsTol) return null;

    const snapped = snapSegmentAngle(start, end);
    const mid = lerpPt(snapped.start, snapped.end, 0.5);
    return {
      kind: 'line',
      label: '直线',
      start: snapped.start,
      end: snapped.end,
      dashed: false,
      sagittaRatio,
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
    if (totalLen < 38 || bbox.maxDim < 32) return null;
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
    if (maxD < 34 || tipIdx < 2 || tipIdx >= pts.length - 1) return null;

    const shaftPts = pts.slice(0, tipIdx + 1);
    const headPts = pts.slice(tipIdx);
    const shaftLen = polylineLength(shaftPts);
    const headLen = polylineLength(headPts);
    if (shaftLen / maxD > 1.18) return null;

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

    const end = pts[pts.length - 1];
    const lastDistToStart = dist(end, start);
    if (lastDistToStart < maxD * 0.48) return null;
    for (let i = 0; i < headPts.length; i += 1) {
      if (dist(headPts[i], tip) > maxD * 0.48) return null;
    }

    const shaftDir = { x: (tip.x - start.x) / maxD, y: (tip.y - start.y) / maxD };
    const revDir = { x: -shaftDir.x, y: -shaftDir.y };

    // 档位一：明显回勾（原有行为，静默出箭头）
    const isObviousHead = headLen >= Math.max(10, maxD * 0.09) && headLen <= maxD * 0.85 && tipIdx >= 3 && tipIdx < pts.length - 1;
    if (isObviousHead) {
      const headSimple = simplifyRDP(headPts, Math.max(3, maxD * 0.035));
      if (headSimple.length >= 2 && headSimple.length <= 5) {
        const firstBarb = { x: headSimple[1].x - tip.x, y: headSimple[1].y - tip.y };
        const barbLen = Math.hypot(firstBarb.x, firstBarb.y);
        const barbAng = angleBetweenVectors(revDir, firstBarb) / DEG;
        if (barbLen >= Math.max(8, maxD * 0.07) && barbLen <= maxD * 0.45 && barbAng >= 10 && barbAng <= 72) {
          const snapped = snapSegmentAngle(start, tip);
          const headSize = Math.max(11, Math.min(26, barbLen * 0.85, maxD * 0.24));
          return {
            kind: 'arrow',
            label: '箭头',
            start: snapped.start,
            end: snapped.end,
            headSize,
            dashed: false,
            mildFlick: false,
            error: shaftRms / maxD,
            anchors: [
              { x: snapped.start.x, y: snapped.start.y, kind: 'endpoint' },
              { x: snapped.end.x, y: snapped.end.y, kind: 'endpoint' },
            ],
          };
        }
      }
    }

    // 档位二（#93）：末尾轻回锋（2.5~18px、方向与箭杆夹角 95°~178°、末尾发生且不再前进）
    const flickVec = { x: end.x - tip.x, y: end.y - tip.y };
    const flickDisp = Math.hypot(flickVec.x, flickVec.y);
    const inTailWindow = tipIdx >= Math.floor(pts.length * 0.72) || headLen <= Math.max(16, maxD * 0.16);
    if (inTailWindow && flickDisp >= 2.5 && flickDisp <= Math.max(18, maxD * 0.20) && headLen / flickDisp <= 1.85) {
      const angleFromShaftDeg = angleBetweenVectors(shaftDir, flickVec) / DEG;
      if (angleFromShaftDeg >= 95 && angleFromShaftDeg <= 178) {
        let forwardOvershoot = false;
        for (let i = 1; i < headPts.length; i += 1) {
          const proj = (headPts[i].x - tip.x) * shaftDir.x + (headPts[i].y - tip.y) * shaftDir.y;
          if (proj > 1.2) {
            forwardOvershoot = true;
            break;
          }
        }
        if (!forwardOvershoot) {
          const snapped = snapSegmentAngle(start, tip);
          const headSize = Math.max(11, Math.min(22, maxD * 0.14));
          return {
            kind: 'arrow',
            label: '向量',
            start: snapped.start,
            end: snapped.end,
            headSize,
            dashed: false,
            mildFlick: true,
            flickDisp,
            flickAngleDeg: angleFromShaftDeg,
            error: shaftRms / maxD,
            anchors: [
              { x: snapped.start.x, y: snapped.start.y, kind: 'endpoint' },
              { x: snapped.end.x, y: snapped.end.y, kind: 'endpoint' },
            ],
          };
        }
      }
    }

    return null;
  }

  /**
   * #102: 手写对号 ✓ 识别（单折角开放折线：短右下笔 + 长右上挑）
   */
  function fitCheck(pts, bbox, features) {
    if (!Array.isArray(pts) || pts.length < 3) return null;
    if (bbox.maxDim < 24) return null;
    const start = pts[0];
    const end = pts[pts.length - 1];
    const pathLen = polylineLength(pts);
    if (pathLen < 28) return null;
    const gap = dist(start, end);
    if (gap / pathLen < 0.35) return null;

    const rdp = simplifyRDP(pts, Math.max(3, bbox.maxDim * 0.065));
    let corner = null;
    if (rdp.length === 3) {
      corner = rdp[1];
    } else if (rdp.length === 4) {
      const d1 = pointToSegmentDist(rdp[1], start, end);
      const d2 = pointToSegmentDist(rdp[2], start, end);
      const dominant = d1 >= d2 ? rdp[1] : rdp[2];
      const minorLen = d1 >= d2 ? dist(rdp[2], rdp[3]) : dist(rdp[0], rdp[1]);
      if (minorLen <= pathLen * 0.12) {
        corner = dominant;
      }
    }
    if (!corner) return null;

    let cornerIdx = -1;
    let bestCornerD = Infinity;
    for (let i = 1; i < pts.length - 1; i += 1) {
      const d = dist(pts[i], corner);
      if (d < bestCornerD) {
        bestCornerD = d;
        cornerIdx = i;
      }
    }
    if (cornerIdx <= 0 || cornerIdx >= pts.length - 1) return null;
    corner = pts[cornerIdx];

    const v1 = { x: corner.x - start.x, y: corner.y - start.y };
    const v2 = { x: end.x - corner.x, y: end.y - corner.y };
    const shortLen = Math.hypot(v1.x, v1.y);
    const longLen = Math.hypot(v2.x, v2.y);
    if (shortLen < 8 || longLen < 18) return null;
    if (longLen / shortLen < 1.55) return null;

    if (corner.y <= start.y + 3 || corner.y <= end.y + 5) return null;
    const arm1Deg = Math.atan2(v1.y, v1.x) / DEG;
    const arm2Deg = Math.atan2(v2.y, v2.x) / DEG;
    if (arm1Deg < 12 || arm1Deg > 86) return null;
    if (arm2Deg < -80 || arm2Deg > -8) return null;

    const cornerAng = angleBetweenVectors({ x: start.x - corner.x, y: start.y - corner.y }, v2) / DEG;
    if (cornerAng < 35 || cornerAng > 135) return null;

    const evalArm = (armPts, a, b, len) => {
      const aPath = polylineLength(armPts);
      if (aPath / Math.max(1e-6, len) > 1.18) return null;
      let sumSq = 0;
      let maxErr = 0;
      for (let i = 0; i < armPts.length; i += 1) {
        const d = pointToSegmentDist(armPts[i], a, b);
        sumSq += d * d;
        if (d > maxErr) maxErr = d;
      }
      const rms = Math.sqrt(sumSq / armPts.length);
      if (rms > Math.max(5.5, len * 0.068) || maxErr > Math.max(10, len * 0.15)) return null;
      return { rms, maxErr };
    };
    const e1 = evalArm(pts.slice(0, cornerIdx + 1), start, corner, shortLen);
    const e2 = evalArm(pts.slice(cornerIdx), corner, end, longLen);
    if (!e1 || !e2) return null;

    const combinedRms = Math.sqrt((e1.rms * e1.rms + e2.rms * e2.rms) / 2);
    const feat = features || computeDirectionFeatures(pts);
    if (feat.dcr < 1.85 && combinedRms / Math.max(24, pathLen) > 0.024) return null;

    const verts = [
      { x: start.x, y: start.y },
      { x: corner.x, y: corner.y },
      { x: end.x, y: end.y },
    ];
    return {
      kind: 'check',
      label: '对号',
      vertices: verts,
      open: true,
      dashed: false,
      error: combinedRms / Math.max(24, pathLen),
      anchors: [
        { x: verts[0].x, y: verts[0].y, kind: 'endpoint' },
        { x: verts[1].x, y: verts[1].y, kind: 'vertex' },
        { x: verts[2].x, y: verts[2].y, kind: 'endpoint' },
      ],
    };
  }

  /**
   * 校验两条线段是否构成有效叉号 ×（含防 + 混淆守卫：两臂必须均离轴 20°~70°）
   */
  function validateCrossSegments(a0, a1, b0, b1, baseError = 0.01) {
    const lenA = dist(a0, a1);
    const lenB = dist(b0, b1);
    if (lenA < 16 || lenB < 16) return null;
    const shortLen = Math.min(lenA, lenB);
    const longLen = Math.max(lenA, lenB);
    const ratio = longLen / shortLen;
    if (ratio > 1.72) return null;

    const midA = lerpPt(a0, a1, 0.5);
    const midB = lerpPt(b0, b1, 0.5);
    if (dist(midA, midB) >= shortLen * 0.35) return null;

    const ix = segmentIntersectionPoint(a0, a1, b0, b1);
    if (!ix || ix.t < 0.12 || ix.t > 0.88 || ix.u < 0.12 || ix.u > 0.88) return null;

    const vA = { x: a1.x - a0.x, y: a1.y - a0.y };
    const vB = { x: b1.x - b0.x, y: b1.y - b0.y };
    const crossAng = angleBetweenVectors(vA, vB) / DEG;
    if (crossAng < 55 || crossAng > 125) return null;

    const axisAcuteDeg = (vx, vy) => {
      let deg = Math.abs(Math.atan2(vy, vx) / DEG);
      if (deg > 90) deg = 180 - deg;
      return deg;
    };
    const degA = axisAcuteDeg(vA.x, vA.y);
    const degB = axisAcuteDeg(vB.x, vB.y);
    if (degA <= 20 || degA >= 70 || degB <= 20 || degB >= 70) return null;

    const center = { x: ix.x, y: ix.y };
    const segs = [
      [{ x: a0.x, y: a0.y }, { x: a1.x, y: a1.y }],
      [{ x: b0.x, y: b0.y }, { x: b1.x, y: b1.y }],
    ];
    return {
      kind: 'cross',
      label: '叉号',
      segments: segs,
      center,
      dashed: false,
      error: baseError,
      anchors: [
        { x: center.x, y: center.y, kind: 'center' },
        { x: a0.x, y: a0.y, kind: 'endpoint' },
        { x: a1.x, y: a1.y, kind: 'endpoint' },
        { x: b0.x, y: b0.y, kind: 'endpoint' },
        { x: b1.x, y: b1.y, kind: 'endpoint' },
      ],
    };
  }

  /**
   * #102: 一笔连画叉号 ×（RDP 并合并共线中间点后为 4 点且首尾两条对角臂自交）
   */
  function fitCrossSingleStroke(pts, bbox) {
    if (!Array.isArray(pts) || pts.length < 4 || bbox.maxDim < 24) return null;
    const rawRdp = simplifyRDP(pts, Math.max(3.5, bbox.maxDim * 0.08));
    // 合并近似共线的中间分割点（避免轻微抖动把直边拆成两段）
    const rdp = [rawRdp[0]];
    for (let i = 1; i < rawRdp.length - 1; i += 1) {
      const prev = rdp[rdp.length - 1];
      const cur = rawRdp[i];
      const next = rawRdp[i + 1];
      const v1 = { x: cur.x - prev.x, y: cur.y - prev.y };
      const v2 = { x: next.x - cur.x, y: next.y - cur.y };
      if (angleBetweenVectors(v1, v2) / DEG > 18) {
        rdp.push(cur);
      }
    }
    rdp.push(rawRdp[rawRdp.length - 1]);
    if (rdp.length !== 4) return null;
    const [p0, p1, p2, p3] = rdp;
    if (!segmentsIntersect(p0, p1, p2, p3)) return null;
    const pathLen = polylineLength(pts);
    const rdpLen = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
    if (pathLen / Math.max(1e-6, rdpLen) > 1.18) return null;
    let sumSq = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const d = Math.min(
        pointToSegmentDist(pts[i], p0, p1),
        pointToSegmentDist(pts[i], p1, p2),
        pointToSegmentDist(pts[i], p2, p3),
      );
      sumSq += d * d;
    }
    const rms = Math.sqrt(sumSq / pts.length);
    if (rms > Math.max(5.5, bbox.maxDim * 0.065)) return null;
    return validateCrossSegments(p0, p1, p2, p3, rms / Math.max(24, bbox.maxDim));
  }

  /**
   * #102: 多笔手势识别入口（当前支持两笔交叉叉号 ×，严格防 + / 字母 x 误判）
   * @param {Array<Array<{x:number,y:number}>>} strokes
   */
  function recognizeMultiStroke(strokes, options = {}) {
    if (!Array.isArray(strokes) || strokes.length !== 2) return null;
    const minArmPx = Math.max(14, Number(options.minArmPx) || 18);

    const fitStraightArm = (raw) => {
      if (!Array.isArray(raw) || raw.length < 2) return null;
      const pts = trimStationaryTail(raw, 3.5);
      const start = pts[0];
      const end = pts[pts.length - 1];
      const chord = dist(start, end);
      if (chord < minArmPx) return null;
      const pathLen = polylineLength(pts);
      if (pathLen / chord > 1.16) return null;
      let sumSq = 0;
      let maxErr = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const d = pointToSegmentDist(pts[i], start, end);
        sumSq += d * d;
        if (d > maxErr) maxErr = d;
      }
      const rms = Math.sqrt(sumSq / pts.length);
      if (rms > Math.max(4.5, chord * 0.058) || maxErr > Math.max(8, chord * 0.115)) return null;
      return { start, end, chord, err: rms / Math.max(18, chord) };
    };

    const armA = fitStraightArm(strokes[0]);
    const armB = fitStraightArm(strokes[1]);
    if (armA && armB) {
      const cross = validateCrossSegments(
        armA.start,
        armA.end,
        armB.start,
        armB.end,
        (armA.err + armB.err) / 2,
      );
      if (cross) {
        cross.score = Math.max(0, Math.min(1, 1 - cross.error * 4));
        return cross;
      }
    }

    // 两笔背向弯弧自动合体识别为标准双曲线（支持左右、上下及 45° 反比例双支）
    const hyp = fitHyperbolaFromTwoBranches(strokes[0], strokes[1], options);
    if (hyp) {
      hyp.score = Math.max(0, Math.min(1, 1 - Math.max(0, hyp.error) * 4));
      return hyp;
    }
    return null;
  }

  function isRoughlyClosed(pts, bbox) {
    if (pts.length < 6 || bbox.maxDim < 24) return false;
    const pathLen = polylineLength(pts);
    const gap = dist(pts[0], pts[pts.length - 1]);
    // #102 + #98: 尺度无关闭合判定，防止小半径大扫角开放圆弧（如 R=15, θ=150°）或开放折线被误判闭合
    if (gap <= Math.max(12, bbox.maxDim * 0.24) && (pathLen <= 1e-6 || gap / pathLen <= 0.22)) return true;
    const n = pts.length;
    const headEnd = Math.max(2, Math.ceil(n * 0.28));
    const tailStart = Math.min(n - 2, Math.floor(n * 0.72));
    const closeTol = Math.min(28, Math.max(6, bbox.maxDim * 0.22));
    const minSpan = Math.max(5, Math.floor(n * 0.52));
    for (let i = 0; i < headEnd; i += 1) {
      for (let j = tailStart; j < n; j += 1) {
        if (j - i < minSpan) continue;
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

    // 校验每条边中段确实都被笔迹覆写过（#102: 要求投影落在 [0.16, 0.84] 内段，杜绝开放两段折线靠端点冒充第三边）
    const edgeHits = new Array(n).fill(0);
    const edgeMidHits = new Array(n).fill(0);
    const hitTol = Math.max(10, bbox.maxDim * 0.12);
    for (let i = 0; i < loop.length; i += 1) {
      let bestE = 0;
      let bestD = Infinity;
      let bestT = 0;
      for (let e = 0; e < n; e += 1) {
        const a = verts[e];
        const b = verts[(e + 1) % n];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((loop[i].x - a.x) * dx + (loop[i].y - a.y) * dy) / len2)) : 0;
        const d = Math.hypot(loop[i].x - (a.x + dx * t), loop[i].y - (a.y + dy * t));
        if (d < bestD) {
          bestD = d;
          bestE = e;
          bestT = t;
        }
      }
      if (bestD <= hitTol) {
        edgeHits[bestE] += 1;
        if (bestT >= 0.16 && bestT <= 0.84) edgeMidHits[bestE] += 1;
      }
    }
    if (edgeHits.some((c) => c < 2) || edgeMidHits.some((c) => c < 1)) return null;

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

  function detectAngleMarkingContext(arc, contextSegments) {
    if (!arc || !Array.isArray(contextSegments) || contextSegments.length < 2) return null;
    const centerTol = Math.max(18, arc.r * 0.72);
    for (let i = 0; i < contextSegments.length; i += 1) {
      const sA = contextSegments[i];
      if (!sA?.start || !sA?.end) continue;
      for (let j = i + 1; j < contextSegments.length; j += 1) {
        const sB = contextSegments[j];
        if (!sB?.start || !sB?.end) continue;
        const ix = segmentIntersectionPoint(sA.start, sA.end, sB.start, sB.end);
        if (!ix) continue;
        if (ix.t < -0.25 || ix.t > 1.25 || ix.u < -0.25 || ix.u > 1.25) continue;
        const vDist = dist({ x: arc.cx, y: arc.cy }, ix);
        if (vDist > centerTol) continue;
        const angA = Math.atan2(sA.end.y - sA.start.y, sA.end.x - sA.start.x);
        const angB = Math.atan2(sB.end.y - sB.start.y, sB.end.x - sB.start.x);
        const diff = Math.abs(normalizeAngle(angA - angB)) / DEG;
        const acute = diff > 90 ? 180 - diff : diff;
        if (acute >= 12 && acute <= 165) {
          return {
            vertex: { x: ix.x, y: ix.y },
            suggestedLabel: '∠1',
            candidates: ['∠1', '∠2', '∠3'],
          };
        }
      }
    }
    return null;
  }

  function fitArc(pts, bbox, features = null, options = {}) {
    if (!Array.isArray(pts) || pts.length < 3 || isRoughlyClosed(pts, bbox)) return null;
    // #98: 采样点不足先均匀重采样到 ≥16 点，防止小弧被直接丢弃或拟合失稳
    const work = pts.length < 16 ? resampleToCount(pts, 24) : pts;
    const start = work[0];
    const end = work[work.length - 1];
    const chord = dist(start, end);
    const pathLen = polylineLength(work);
    if (chord < 6 || pathLen < 7) return null;
    // 尺度无关弦弧比（θ=25° 对应 1.008，θ=30° 对应 1.0115）
    if (pathLen / chord < 1.008 || pathLen / chord > 3.2) return null;

    const uxChord = (end.x - start.x) / chord;
    const uyChord = (end.y - start.y) / chord;
    let maxAbsOff = 0;
    let posCnt = 0;
    let negCnt = 0;
    const offs = [];
    for (let i = 1; i < work.length - 1; i += 1) {
      const sd = (work[i].x - start.x) * (-uyChord) + (work[i].y - start.y) * uxChord;
      offs.push(sd);
      if (Math.abs(sd) > maxAbsOff) maxAbsOff = Math.abs(sd);
    }
    const sagittaRatio = maxAbsOff / chord;
    if (sagittaRatio < 0.052) return null;
    const offFloor = Math.max(0.2, maxAbsOff * 0.12);
    for (let i = 0; i < offs.length; i += 1) {
      if (offs[i] > offFloor) posCnt += 1;
      else if (offs[i] < -offFloor) negCnt += 1;
    }
    const totalOff = posCnt + negCnt;
    const oneSidedRatio = totalOff > 0 ? Math.max(posCnt, negCnt) / totalOff : 0;
    if (oneSidedRatio < 0.78) return null;

    const feat = features || computeDirectionFeatures(work);
    if (feat.dcr > 2.65 || feat.ndde < 0.50) return null;

    // #98: Taubin 代数圆拟合，取代对单点抖动敏感的三点定圆
    const circle = fitCircleAlgebraic(work);
    if (!circle) return null;
    const { cx: ux, cy: uy, r } = circle;
    const scaleRef = Math.max(bbox.maxDim, pathLen, chord);
    if (!Number.isFinite(r) || r < 4 || r > scaleRef * 6) return null;

    let sumSq = 0;
    let maxErr = 0;
    for (let i = 0; i < work.length; i += 1) {
      const e = Math.abs(Math.hypot(work[i].x - ux, work[i].y - uy) - r);
      sumSq += e * e;
      if (e > maxErr) maxErr = e;
    }
    const rms = Math.sqrt(sumSq / work.length);
    const rmsTol = Math.max(1.8, r * 0.085);
    const maxTol = Math.max(4.0, r * 0.17);
    if (rms > rmsTol || maxErr > maxTol) return null;

    let swept = 0;
    let posSteps = 0;
    let negSteps = 0;
    for (let i = 1; i < work.length; i += 1) {
      const a0 = Math.atan2(work[i - 1].y - uy, work[i - 1].x - ux);
      const a1 = Math.atan2(work[i].y - uy, work[i].x - ux);
      const da = normalizeAngle(a1 - a0);
      swept += da;
      if (da > 1e-3) posSteps += 1;
      else if (da < -1e-3) negSteps += 1;
    }
    if (Math.abs(swept) < 24 * DEG || Math.abs(swept) > 295 * DEG) return null;
    const totalAngSteps = posSteps + negSteps;
    const monoRatio = totalAngSteps > 0 ? Math.max(posSteps, negSteps) / totalAngSteps : 0;
    if (monoRatio < 0.78) return null;

    const startAngle = Math.atan2(start.y - uy, start.x - ux);
    const arcShape = {
      kind: 'arc',
      label: '圆弧',
      cx: ux,
      cy: uy,
      r,
      startAngle,
      sweepAngle: swept,
      dashed: false,
      sagittaRatio,
      error: rms / Math.max(12, r),
      pxNormRms: rms / Math.max(24, bbox.maxDim),
      anchors: [
        { x: ux, y: uy, kind: 'center' },
        { x: ux + Math.cos(startAngle) * r, y: uy + Math.sin(startAngle) * r, kind: 'endpoint' },
        { x: ux + Math.cos(startAngle + swept) * r, y: uy + Math.sin(startAngle + swept) * r, kind: 'endpoint' },
      ],
    };

    const angleCtx = detectAngleMarkingContext(arcShape, options.contextSegments);
    if (angleCtx) {
      arcShape.angleContext = true;
      arcShape.angleVertex = angleCtx.vertex;
      arcShape.suggestedAngleLabel = angleCtx.suggestedLabel;
      arcShape.angleLabelCandidates = angleCtx.candidates;
    }
    return arcShape;
  }

  // =========================== 圆锥曲线：抛物线与双曲线 ===========================

  /**
   * 3x3 线性方程组部分主元高斯消元（用于二次曲线最小二乘拟合，防病态奇异）
   */
  function solveLinear3x3(mat, rhs) {
    const a = [
      [mat[0][0], mat[0][1], mat[0][2], rhs[0]],
      [mat[1][0], mat[1][1], mat[1][2], rhs[1]],
      [mat[2][0], mat[2][1], mat[2][2], rhs[2]],
    ];
    for (let col = 0; col < 3; col += 1) {
      let pivot = col;
      let maxAbs = Math.abs(a[col][col]);
      for (let r = col + 1; r < 3; r += 1) {
        const v = Math.abs(a[r][col]);
        if (v > maxAbs) {
          maxAbs = v;
          pivot = r;
        }
      }
      if (!Number.isFinite(maxAbs) || maxAbs < 1e-12) return null;
      if (pivot !== col) {
        const tmp = a[col];
        a[col] = a[pivot];
        a[pivot] = tmp;
      }
      const diag = a[col][col];
      for (let c = col; c < 4; c += 1) a[col][c] /= diag;
      for (let r = 0; r < 3; r += 1) {
        if (r === col) continue;
        const factor = a[r][col];
        if (Math.abs(factor) < 1e-15) continue;
        for (let c = col; c < 4; c += 1) a[r][c] -= factor * a[col][c];
      }
    }
    const sol = [a[0][3], a[1][3], a[2][3]];
    if (sol.some((v) => !Number.isFinite(v))) return null;
    return sol;
  }

  /**
   * 计算标准抛物线上横向局部坐标 u 处的世界点
   * 局部坐标系：vertex 为原点，ev = (cos(axisAngle), sin(axisAngle)) 为开口对称轴正方向，eu = (-sin, cos)
   */
  function parabolaPointAt(shape, u) {
    const vtx = shape?.vertex || { x: 0, y: 0 };
    const ang = Number(shape?.axisAngle) || 0;
    const a = Math.max(1e-6, Number(shape?.a) || 0.01);
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const v = a * u * u;
    return {
      x: vtx.x - u * sinA + v * cosA,
      y: vtx.y + u * cosA + v * sinA,
    };
  }

  function parabolaFocus(shape) {
    const vtx = shape?.vertex || { x: 0, y: 0 };
    const ang = Number(shape?.axisAngle) || 0;
    const a = Math.max(1e-6, Number(shape?.a) || 0.01);
    // 焦距 f = p/2 = 1/(4a)，限幅避免极扁抛物线焦点飘到画布外太远
    const uMax = Math.max(12, Number(shape?.uMax) || 60);
    const f = Math.min(uMax * 4, Math.max(4, 1 / (4 * a)));
    return {
      x: vtx.x + Math.cos(ang) * f,
      y: vtx.y + Math.sin(ang) * f,
    };
  }

  function parabolaDirectrixSegment(shape) {
    const vtx = shape?.vertex || { x: 0, y: 0 };
    const ang = Number(shape?.axisAngle) || 0;
    const a = Math.max(1e-6, Number(shape?.a) || 0.01);
    const uMax = Math.max(12, Number(shape?.uMax) || 60);
    const f = Math.min(uMax * 3.2, Math.max(6, 1 / (4 * a)));
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const footX = vtx.x - cosA * f;
    const footY = vtx.y - sinA * f;
    const halfSpan = Math.max(uMax * 1.08, 28);
    return [
      { x: footX + sinA * halfSpan, y: footY - cosA * halfSpan },
      { x: footX - sinA * halfSpan, y: footY + cosA * halfSpan },
    ];
  }

  function sampleParabolaPoints(shape, steps = 48) {
    const uMax = Math.max(6, Number(shape?.uMax) || 60);
    const n = Math.max(16, steps);
    const out = [];
    for (let i = 0; i <= n; i += 1) {
      const u = -uMax + (2 * uMax * i) / n;
      out.push(parabolaPointAt(shape, u));
    }
    return out;
  }

  /**
   * 计算标准双曲线上某一支（sign = +1 或 -1）在双曲角 t 处的世界点
   * 局部坐标系：中心 (cx, cy)，实轴沿 rotation 方向：u = sign * a * cosh(t), v = b * sinh(t)
   */
  function hyperbolaBranchPoint(shape, sign, t) {
    const cx = Number(shape?.cx) || 0;
    const cy = Number(shape?.cy) || 0;
    const a = Math.max(4, Number(shape?.a) || 30);
    const b = Math.max(4, Number(shape?.b) || 30);
    const rot = Number(shape?.rotation) || 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const u = (sign >= 0 ? 1 : -1) * a * Math.cosh(t);
    const v = b * Math.sinh(t);
    return {
      x: cx + u * cosR - v * sinR,
      y: cy + u * sinR + v * cosR,
    };
  }

  function sampleHyperbolaBranch(shape, sign, steps = 40) {
    const tMax = Math.max(0.45, Math.min(2.2, Number(shape?.tMax) || 1.25));
    const n = Math.max(14, steps);
    const out = [];
    for (let i = 0; i <= n; i += 1) {
      const t = -tMax + (2 * tMax * i) / n;
      out.push(hyperbolaBranchPoint(shape, sign, t));
    }
    return out;
  }

  function hyperbolaFoci(shape) {
    const cx = Number(shape?.cx) || 0;
    const cy = Number(shape?.cy) || 0;
    const a = Math.max(4, Number(shape?.a) || 30);
    const b = Math.max(4, Number(shape?.b) || 30);
    const c = Math.hypot(a, b);
    const rot = Number(shape?.rotation) || 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    return [
      { x: cx + c * cosR, y: cy + c * sinR },
      { x: cx - c * cosR, y: cy - c * sinR },
    ];
  }

  function hyperbolaAsymptoteSegments(shape) {
    const cx = Number(shape?.cx) || 0;
    const cy = Number(shape?.cy) || 0;
    const a = Math.max(4, Number(shape?.a) || 30);
    const b = Math.max(4, Number(shape?.b) || 30);
    const tMax = Math.max(0.45, Math.min(2.2, Number(shape?.tMax) || 1.25));
    const rot = Number(shape?.rotation) || 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const uSpan = a * Math.cosh(tMax) * 1.04;
    const vSpan = (b / a) * uSpan;
    const toWorld = (u, v) => ({
      x: cx + u * cosR - v * sinR,
      y: cy + u * sinR + v * cosR,
    });
    return [
      [toWorld(-uSpan, -vSpan), toWorld(uSpan, vSpan)],
      [toWorld(-uSpan, vSpan), toWorld(uSpan, -vSpan)],
    ];
  }

  function buildFocusMarkerSubpaths(pt, radius = 4.5) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return [];
    const r = Math.max(2.5, Number(radius) || 4.5);
    return [
      {
        points: [
          { x: pt.x, y: pt.y - r },
          { x: pt.x + r, y: pt.y },
          { x: pt.x, y: pt.y + r },
          { x: pt.x - r, y: pt.y },
          { x: pt.x, y: pt.y - r },
        ],
        closed: false,
      },
    ];
  }

  /**
   * 给定候选对称轴角 theta，将点列投影到局部坐标系并执行二次多项式最小二乘拟合 v = c2*u^2 + c1*u + c0
   */
  function evaluateParabolaAxisCandidate(work, theta, bboxMaxDim) {
    const cosA = Math.cos(theta);
    const sinA = Math.sin(theta);
    const n = work.length;
    const us = new Array(n);
    const vs = new Array(n);
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const p = work[i];
      // eu = (-sinA, cosA), ev = (cosA, sinA)
      const u = -p.x * sinA + p.y * cosA;
      const v = p.x * cosA + p.y * sinA;
      us[i] = u;
      vs[i] = v;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    const spanU = uMax - uMin;
    const spanV = vMax - vMin;
    if (spanU < 16 || spanV < 10) return null;

    // 校验沿 u 方向单调推进（排除超过 180° 内卷的 C 形圆弧、闭合环和 S 形曲线）
    let posSteps = 0;
    let negSteps = 0;
    const uStepFloor = Math.max(0.25, spanU * 0.008);
    for (let i = 1; i < n; i += 1) {
      const du = us[i] - us[i - 1];
      if (du > uStepFloor) posSteps += 1;
      else if (du < -uStepFloor) negSteps += 1;
    }
    const totalDirSteps = posSteps + negSteps;
    if (totalDirSteps < 4) return null;
    const monoRatio = Math.max(posSteps, negSteps) / totalDirSteps;
    if (monoRatio < 0.84) return null;

    // 归一化局部横坐标以保证正规方程数值稳定
    const uMid = (uMin + uMax) / 2;
    const halfU = Math.max(1, spanU / 2);
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    for (let i = 0; i < n; i += 1) {
      const x = (us[i] - uMid) / halfU;
      const x2 = x * x;
      const y = vs[i];
      s0 += 1;
      s1 += x;
      s2 += x2;
      s3 += x2 * x;
      s4 += x2 * x2;
      t0 += y;
      t1 += x * y;
      t2 += x2 * y;
    }
    const sol = solveLinear3x3(
      [
        [s4, s3, s2],
        [s3, s2, s1],
        [s2, s1, s0],
      ],
      [t2, t1, t0],
    );
    if (!sol) return null;
    const [k2, k1, k0] = sol;
    // 要求开口向 +ev 方向（k2 > 0）
    const a = k2 / (halfU * halfU);
    if (!Number.isFinite(a) || a <= 1e-6) return null;

    const x0 = -k1 / (2 * k2);
    const u0 = uMid + x0 * halfU;
    const v0 = k0 - (k1 * k1) / (4 * k2);

    // 校验顶点必须落在曲线内部而非边缘，确保画的是对称双臂抛物线而非半段斜弧
    const leftSpan = u0 - uMin;
    const rightSpan = uMax - u0;
    if (leftSpan <= 0 || rightSpan <= 0) return null;
    const minorWingRatio = Math.min(leftSpan, rightSpan) / spanU;
    if (minorWingRatio < 0.24) return null;

    // 计算正交近似几何距离（比纯垂直残差对陡峭两翼精准得多）
    let sumSq = 0;
    let maxErr = 0;
    let apexIdx = 0;
    let minAbsDu = Infinity;
    for (let i = 0; i < n; i += 1) {
      const du = us[i] - u0;
      if (Math.abs(du) < minAbsDu) {
        minAbsDu = Math.abs(du);
        apexIdx = i;
      }
      const predV = v0 + a * du * du;
      const slope = 2 * a * du;
      const orthoErr = Math.abs(vs[i] - predV) / Math.hypot(1, slope);
      sumSq += orthoErr * orthoErr;
      if (orthoErr > maxErr) maxErr = orthoErr;
    }
    const orthoRms = Math.sqrt(sumSq / n);
    const symUMax = Math.max(10, (leftSpan + rightSpan) * 0.5);
    const depth = a * symUMax * symUMax;
    const depthWidthRatio = depth / Math.max(1, symUMax * 2);

    const vertex = {
      x: -u0 * sinA + v0 * cosA,
      y: u0 * cosA + v0 * sinA,
    };
    return {
      theta,
      vertex,
      a,
      uMax: symUMax,
      depth,
      depthWidthRatio,
      minorWingRatio,
      orthoRms,
      maxErr,
      pxNormRms: orthoRms / Math.max(24, bboxMaxDim),
      pxNormMax: maxErr / Math.max(24, bboxMaxDim),
      apexIdx,
    };
  }

  /**
   * 标准抛物线识别器（开放单笔 U / ∩ / ⊂ / ⊃）
   * 核心防误判策略：
   *  1. 双段折线 V 对照检验：抛物线每翼均呈二次弯曲，其 RMS 必然远小于折线 [start->apex->end]（挡住全部 V/L/对号 ✓）；
   *  2. 深度跨度比 >= 0.28（挡住 30°~115° 浅圆弧与轻微弯直线）；
   *  3. 沿横轴单调推进 >= 84%（挡住超 180° 内卷 C 形圆弧）；
   *  4. 与 fitArc 共享同一像素级归一化误差 pxNormRms，供 recognizeShape 公平裁决并互留 alternatives。
   */
  function fitParabola(pts, bbox, features = null, options = {}) {
    if (!Array.isArray(pts) || pts.length < 5 || isRoughlyClosed(pts, bbox)) return null;
    if (bbox.maxDim < 28) return null;
    const work = pts.length < 24 ? resampleToCount(pts, 32) : resampleToCount(pts, Math.min(64, pts.length));
    const start = work[0];
    const end = work[work.length - 1];
    const chord = dist(start, end);
    const pathLen = polylineLength(work);
    if (chord < 18 || pathLen < 34) return null;
    // 太直的线绝不是抛物线
    if (pathLen / chord < 1.07 || pathLen / chord > 4.2) return null;

    // 构造初始候选对称轴角：弦法向正反、四正交轴、四对角轴
    const chordAng = Math.atan2(end.y - start.y, end.x - start.x);
    const seedAngles = [
      normalizeAngle(chordAng + Math.PI / 2),
      normalizeAngle(chordAng - Math.PI / 2),
      0,
      Math.PI / 2,
      -Math.PI / 2,
      Math.PI,
      Math.PI / 4,
      -Math.PI / 4,
      (3 * Math.PI) / 4,
      -(3 * Math.PI) / 4,
    ];

    let best = null;
    for (let i = 0; i < seedAngles.length; i += 1) {
      const cand = evaluateParabolaAxisCandidate(work, seedAngles[i], bbox.maxDim);
      if (!cand) continue;
      if (!best || cand.orthoRms < best.orthoRms) best = cand;
    }
    if (!best) return null;

    // 在最佳轴向附近做精细角度搜索（±12° 内逐步细化至 1°）
    let centerTheta = best.theta;
    for (const stepDeg of [4, 1.5]) {
      let improved = best;
      for (let k = -3; k <= 3; k += 1) {
        if (k === 0) continue;
        const cand = evaluateParabolaAxisCandidate(work, normalizeAngle(centerTheta + k * stepDeg * DEG), bbox.maxDim);
        if (cand && cand.orthoRms < improved.orthoRms) {
          improved = cand;
        }
      }
      best = improved;
      centerTheta = best.theta;
    }

    // 轴向规整：接近水平/竖直（±13°）或 ±45°（±5°）时吸附为标准方位并重拟合
    let snappedTheta = snapAngleRad(best.theta, 90, 13);
    if (snappedTheta === best.theta) {
      snappedTheta = snapAngleRad(best.theta, 45, 5);
    }
    if (snappedTheta !== best.theta) {
      const snappedFit = evaluateParabolaAxisCandidate(work, snappedTheta, bbox.maxDim);
      if (snappedFit && snappedFit.orthoRms <= Math.max(best.orthoRms * 1.45, best.orthoRms + 2.4)) {
        best = snappedFit;
      }
    }

    // 深度/开口宽比门槛：浅弧（θ <= 115°）归圆弧，典型抛物线要求 H/W >= 0.28
    const minDepthRatio = Number(options.minDepthWidthRatio) || 0.28;
    if (best.depthWidthRatio < minDepthRatio || best.depthWidthRatio > 3.2) return null;
    if (best.pxNormRms > 0.062 || best.pxNormMax > 0.165) return null;

    // 双段折线 V 对照基线：100% 排除 V 形折线、L 折角、对号 ✓
    const apexPt = work[Math.max(1, Math.min(work.length - 2, best.apexIdx))];
    let vSumSq = 0;
    for (let i = 0; i < work.length; i += 1) {
      const d = i <= best.apexIdx
        ? pointToSegmentDist(work[i], start, apexPt)
        : pointToSegmentDist(work[i], apexPt, end);
      vSumSq += d * d;
    }
    const vCornerRms = Math.sqrt(vSumSq / work.length);
    if (best.orthoRms > vCornerRms * 0.80) return null;

    // 防止尖锐单折角仍以微弱优势混入
    const feat = features || computeDirectionFeatures(work);
    if (feat.dcr > 3.6 && best.orthoRms > vCornerRms * 0.62) return null;

    const shape = recomputeAnchors({
      kind: 'parabola',
      label: '抛物线',
      vertex: best.vertex,
      axisAngle: best.theta,
      a: best.a,
      uMax: best.uMax,
      showFocusDirectrix: false,
      dashed: false,
      depthWidthRatio: best.depthWidthRatio,
      error: best.pxNormRms,
      pxNormRms: best.pxNormRms,
    });
    return shape;
  }

  /**
   * 双曲线单支轻量特征拟合（允许比完整抛物线更浅的对称弯曲，如双曲线单支或反比例单支）
   */
  function fitSingleHyperbolaBranchFeature(rawPts) {
    if (!Array.isArray(rawPts) || rawPts.length < 4) return null;
    const pts = trimStationaryTail(rawPts, 3.5);
    const bbox = bboxOfPoints(pts);
    if (bbox.maxDim < 22 || isRoughlyClosed(pts, bbox)) return null;
    const work = resampleToCount(pts, Math.min(48, Math.max(20, pts.length)));
    const start = work[0];
    const end = work[work.length - 1];
    const chord = dist(start, end);
    const pathLen = polylineLength(work);
    if (chord < 16 || pathLen < 24 || pathLen / chord < 1.05 || pathLen / chord > 3.8) return null;

    const chordAng = Math.atan2(end.y - start.y, end.x - start.x);
    const seeds = [
      normalizeAngle(chordAng + Math.PI / 2),
      normalizeAngle(chordAng - Math.PI / 2),
      0, Math.PI / 2, -Math.PI / 2, Math.PI,
      Math.PI / 4, -Math.PI / 4, (3 * Math.PI) / 4, -(3 * Math.PI) / 4,
    ];
    let best = null;
    for (let i = 0; i < seeds.length; i += 1) {
      const c = evaluateParabolaAxisCandidate(work, seeds[i], bbox.maxDim);
      if (c && (!best || c.orthoRms < best.orthoRms)) best = c;
    }
    if (!best) return null;
    if (best.depthWidthRatio < 0.14 || best.pxNormRms > 0.085) return null;

    // 排除纯直线 V 折角（防止把两个尖括号 < > 误判成双曲线）
    const apexPt = work[Math.max(1, Math.min(work.length - 2, best.apexIdx))];
    let vSumSq = 0;
    for (let i = 0; i < work.length; i += 1) {
      const d = i <= best.apexIdx
        ? pointToSegmentDist(work[i], start, apexPt)
        : pointToSegmentDist(work[i], apexPt, end);
      vSumSq += d * d;
    }
    const vCornerRms = Math.sqrt(vSumSq / work.length);
    if (best.orthoRms > vCornerRms * 0.88) return null;

    return {
      work,
      bbox,
      vertex: best.vertex,
      axisAngle: best.theta,
      openDir: { x: Math.cos(best.theta), y: Math.sin(best.theta) },
      uMax: best.uMax,
      depth: best.depth,
      chord,
    };
  }

  /**
   * 创造性双曲线识别：两笔背向弯弧自动合体为标准双曲线（左右 / 上下 / ±45° 反比例双支）
   * 严格防误判：
   *  - 两支不得相交；
   *  - 两支开口必须严格背向向外（(V1 - O)·d1 > 0 且 (V2 - O)·d2 > 0，绝不误判合抱括号 ()）；
   *  - 支持附近直角坐标系原点自动微吸对齐。
   */
  function fitHyperbolaFromTwoBranches(rawPtsA, rawPtsB, options = {}) {
    const brA = fitSingleHyperbolaBranchFeature(rawPtsA);
    const brB = fitSingleHyperbolaBranchFeature(rawPtsB);
    if (!brA || !brB) return null;

    // 1. 开口方向必须近似相反（夹角 >= 134°）
    const dirDot = brA.openDir.x * brB.openDir.x + brA.openDir.y * brB.openDir.y;
    if (dirDot > -0.68) return null;

    // 2. 两支不能相交
    const segA = resampleToCount(brA.work, 14);
    const segB = resampleToCount(brB.work, 14);
    for (let i = 1; i < segA.length; i += 1) {
      for (let j = 1; j < segB.length; j += 1) {
        if (segmentsIntersect(segA[i - 1], segA[i], segB[j - 1], segB[j])) return null;
      }
    }

    // 3. 核心背向校验：两顶点连线方向必须与开口方向一致，且各自背离中心向外张开（排除 () 括号）
    const vDist = dist(brA.vertex, brB.vertex);
    const maxSpan = Math.max(brA.chord, brB.chord);
    const minSpan = Math.min(brA.chord, brB.chord);
    if (minSpan < 16 || maxSpan / Math.max(1, minSpan) > 2.65) return null;
    if (vDist < 14 || vDist > maxSpan * 4.2) return null;

    let cx = (brA.vertex.x + brB.vertex.x) / 2;
    let cy = (brA.vertex.y + brB.vertex.y) / 2;
    const wA = { x: (brA.vertex.x - cx) / (vDist / 2), y: (brA.vertex.y - cy) / (vDist / 2) };
    const wB = { x: (brB.vertex.x - cx) / (vDist / 2), y: (brB.vertex.y - cy) / (vDist / 2) };
    const outA = wA.x * brA.openDir.x + wA.y * brA.openDir.y;
    const outB = wB.x * brB.openDir.x + wB.y * brB.openDir.y;
    if (outA < 0.62 || outB < 0.62) return null;

    // 4. 实轴方向融合（顶点连线 + 开口方向均值），规范到 [-π/2, π/2) 并吸附 0°/90°/±45°
    const axisDirX = wA.x + (brA.openDir.x - brB.openDir.x) * 0.5;
    const axisDirY = wA.y + (brA.openDir.y - brB.openDir.y) * 0.5;
    let rot = Math.atan2(axisDirY, axisDirX);
    while (rot >= Math.PI / 2) rot -= Math.PI;
    while (rot < -Math.PI / 2) rot += Math.PI;
    const snappedOrtho = snapAngleRad(rot, 90, 14);
    if (snappedOrtho !== rot) {
      rot = snappedOrtho;
    } else {
      rot = snapAngleRad(rot, 45, 13);
    }
    while (rot >= Math.PI / 2) rot -= Math.PI;
    while (rot < -Math.PI / 2) rot += Math.PI;

    // 若附近有直角坐标系且中心靠近原点，自动微吸到坐标原点
    const axesTol = Number(options.axesOriginSnapPx) || 26;
    if (Array.isArray(options.contextAxes)) {
      let bestOrigin = null;
      let bestOD = axesTol;
      for (let i = 0; i < options.contextAxes.length; i += 1) {
        const ax = options.contextAxes[i];
        const o = ax?.origin;
        if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.y)) continue;
        const d = Math.hypot(o.x - cx, o.y - cy);
        if (d <= bestOD) {
          bestOD = d;
          bestOrigin = o;
        }
      }
      if (bestOrigin) {
        cx = bestOrigin.x;
        cy = bestOrigin.y;
      }
    }

    // 5. 投影两支点列到 (u, v) 局部坐标，拟合实半轴 a、虚半轴 b 与对称截断角 tMax
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const allPts = brA.work.concat(brB.work);
    const posPts = [];
    const negPts = [];
    for (let i = 0; i < allPts.length; i += 1) {
      const dx = allPts[i].x - cx;
      const dy = allPts[i].y - cy;
      const u = dx * cosR + dy * sinR;
      const v = -dx * sinR + dy * cosR;
      if (u >= 0) posPts.push({ u, v, raw: allPts[i] });
      else negPts.push({ u, v, raw: allPts[i] });
    }
    if (posPts.length < 4 || negPts.length < 4) return null;

    const minPosU = Math.min(...posPts.map((p) => p.u));
    const minNegU = Math.min(...negPts.map((p) => -p.u));
    // 顶点实半轴取两支最近点的均衡值，确保非负且不过度收缩
    let a = Math.max(8, (minPosU + minNegU) * 0.5);
    if (!Number.isFinite(a) || a < 8) return null;

    // 最小二乘 + 中位数稳健拟合 k = b^2 / a^2，基于 v^2 = k * (u^2 - a^2)
    let num = 0;
    let den = 0;
    const kSamples = [];
    const mergedUV = posPts.concat(negPts);
    for (let i = 0; i < mergedUV.length; i += 1) {
      const absU = Math.abs(mergedUV[i].u);
      const absV = Math.abs(mergedUV[i].v);
      const du2 = absU * absU - a * a;
      if (du2 <= a * a * 0.08 || absV < 2) continue;
      const v2 = absV * absV;
      num += du2 * v2;
      den += du2 * du2;
      kSamples.push(v2 / du2);
    }
    if (!kSamples.length || den <= 1e-6) return null;
    kSamples.sort((x, y) => x - y);
    const medK = kSamples[Math.floor(kSamples.length * 0.5)];
    const lsK = num / den;
    const k = Math.max(0.06, Math.min(13, medK * 0.55 + lsK * 0.45));
    let b = a * Math.sqrt(k);
    if (!Number.isFinite(b) || b < 6) return null;

    // 45° 反比例双曲线若接近等轴（b/a ∈ [0.74, 1.35]），规整为标准等轴双曲线 a = b
    const isDiag45 = Math.abs(Math.abs(rot) - Math.PI / 4) < 3 * DEG;
    if (isDiag45 && b / a >= 0.74 && b / a <= 1.35) {
      const eq = (a + b) * 0.5;
      a = eq;
      b = eq;
    }

    // 估算对称截断范围 tMax
    const tVals = [];
    for (let i = 0; i < mergedUV.length; i += 1) {
      const tu = Math.acosh(Math.max(1, Math.abs(mergedUV[i].u) / a));
      const tv = Math.asinh(Math.abs(mergedUV[i].v) / b);
      tVals.push(Math.max(tu, tv));
    }
    tVals.sort((x, y) => x - y);
    const p95T = tVals[Math.min(tVals.length - 1, Math.floor(tVals.length * 0.95))] || 1.2;
    const tMax = Math.max(0.68, Math.min(1.85, p95T));

    const candidate = recomputeAnchors({
      kind: 'hyperbola',
      label: isDiag45 ? '反比例双曲线' : '双曲线',
      cx,
      cy,
      a,
      b,
      rotation: rot,
      tMax,
      showAsymptotes: true,
      showFoci: false,
      dashed: false,
    });

    // 6. 计算所有原始点到拟合双曲线两支的最近几何距离，严格验收拟合质量
    const polyPos = sampleHyperbolaBranch(candidate, 1, 36);
    const polyNeg = sampleHyperbolaBranch(candidate, -1, 36);
    const combinedBox = bboxOfPoints(allPts);
    const scaleRef = Math.max(28, combinedBox.maxDim);
    let sumSq = 0;
    let maxErr = 0;
    for (let i = 0; i < posPts.length; i += 1) {
      const d = pointToPolygonDist(posPts[i].raw, polyPos, false);
      sumSq += d * d;
      if (d > maxErr) maxErr = d;
    }
    for (let i = 0; i < negPts.length; i += 1) {
      const d = pointToPolygonDist(negPts[i].raw, polyNeg, false);
      sumSq += d * d;
      if (d > maxErr) maxErr = d;
    }
    const rms = Math.sqrt(sumSq / allPts.length);
    const normRms = rms / scaleRef;
    const normMax = maxErr / scaleRef;
    if (normRms > 0.088 || normMax > 0.24) return null;

    candidate.error = normRms;
    return candidate;
  }

  /**
   * 支持“第一支已停顿规整为抛物线/圆弧，紧接着在对面画第二支”自动合体为双曲线
   */
  function detectHyperbolaFromExistingBranch(existingShape, newBranchPtsOrShape, options = {}) {
    if (!existingShape || (existingShape.kind !== 'parabola' && existingShape.kind !== 'arc')) return null;
    const sampleExisting = (sh) => {
      if (sh.kind === 'parabola') return sampleParabolaPoints(sh, 36);
      if (sh.kind === 'arc') {
        return sampleEllipsePoints(sh.cx, sh.cy, sh.r, sh.r, 0, sh.startAngle, sh.startAngle + sh.sweepAngle, 36);
      }
      return null;
    };
    const ptsA = sampleExisting(existingShape);
    if (!ptsA || ptsA.length < 6) return null;
    const ptsB = Array.isArray(newBranchPtsOrShape)
      ? newBranchPtsOrShape
      : sampleExisting(newBranchPtsOrShape);
    if (!ptsB || ptsB.length < 4) return null;
    return fitHyperbolaFromTwoBranches(ptsA, ptsB, options);
  }

  /**
   * 综合图形识别入口（Draw & Hold）—— #93 + #98 + #102 + 圆锥曲线并行候选打分排序 + 多解释返回
   * @param {Array<{x:number,y:number}>} rawScreenPoints 屏幕像素坐标点列
   * @param {Object} [options]
   */
  function recognizeShape(rawScreenPoints, options = {}) {
    const minDimPx = Number(options.minDimPx) || 28;
    if (!Array.isArray(rawScreenPoints) || rawScreenPoints.length < 2) return null;

    const pts = trimStationaryTail(rawScreenPoints, 4.5);
    const bbox = bboxOfPoints(pts);
    const allowSmallArcOnly = bbox.maxDim < minDimPx;
    if (bbox.maxDim < Math.min(minDimPx, 6)) return null;

    const features = computeDirectionFeatures(pts);
    const candidates = [];

    if (!allowSmallArcOnly) {
      const line = fitLine(pts, bbox);
      if (line) candidates.push(line);

      const arrow = fitArrow(pts, bbox);
      if (arrow) candidates.push(arrow);

      const check = fitCheck(pts, bbox, features);
      if (check) candidates.push(check);

      const cross1 = fitCrossSingleStroke(pts, bbox);
      if (cross1) candidates.push(cross1);

      if (isRoughlyClosed(pts, bbox)) {
        const ell = fitCircleOrEllipse(pts, bbox);
        const tri = fitTriangle(pts, bbox);
        const quad = fitQuad(pts, bbox);
        if (tri) candidates.push(tri);
        if (quad) candidates.push(quad);
        if (ell) candidates.push(ell);
      }
    }

    if (!isRoughlyClosed(pts, bbox)) {
      const arc = fitArc(pts, bbox, features, options);
      if (arc) {
        if (!allowSmallArcOnly || (arc.r >= 4 && arc.error <= 0.055 && Math.abs(arc.sweepAngle) >= 25 * DEG)) {
          candidates.push(arc);
        }
      }
      if (!allowSmallArcOnly) {
        const parabola = fitParabola(pts, bbox, features, options);
        if (parabola) candidates.push(parabola);
      }
    }

    if (!candidates.length) return null;

    const hasMildArrow = candidates.some((c) => c.kind === 'arrow' && c.mildFlick);
    const arcCand = candidates.find((c) => c.kind === 'arc');
    const parabCand = candidates.find((c) => c.kind === 'parabola');
    // 圆弧 vs 抛物线同尺度公平裁决：使用像素级归一化误差 pxNormRms 对比，标角弧无条件让位给圆弧
    let parabolaBeatsArc = false;
    if (parabCand && arcCand && !arcCand.angleContext) {
      const arcPxErr = Number.isFinite(arcCand.pxNormRms) ? arcCand.pxNormRms : arcCand.error;
      const parabPxErr = Number.isFinite(parabCand.pxNormRms) ? parabCand.pxNormRms : parabCand.error;
      if (parabPxErr < arcPxErr * 0.86 || (arcPxErr > 0.022 && parabPxErr < arcPxErr * 0.94)) {
        parabolaBeatsArc = true;
      }
    }

    const rankScore = (c) => {
      let err = Number.isFinite(c.error) ? c.error : 0.1;
      // #102 D: 三角形折角偏好改为有条件（只有高精度拟合 <0.030 才给偏好）
      if (c.kind === 'triangle' && err < 0.030) err -= 0.004;
      if (
        (c.kind === 'rect' || c.kind === 'parallelogram' || c.kind === 'diamond' || c.kind === 'trapezoid')
        && err < 0.035
      ) {
        err -= 0.002;
      }
      // #93: 明显/轻回锋箭头优先于直线候选（直线保留在 alternatives 供一键改回）
      if (c.kind === 'arrow') err -= c.mildFlick ? 0.018 : 0.012;
      if (c.kind === 'line' && hasMildArrow) err += 0.012;
      // #102: 明确开放对号与一笔叉号优先于弱匹配候选
      if (c.kind === 'check' && features.dcr >= 2.0) err -= 0.010;
      if (c.kind === 'cross') err -= 0.010;
      // #98 F: 标角场景先验 —— 靠近两条射线顶点的圆弧优先于直线与抛物线
      if (c.kind === 'arc' && c.angleContext) err -= 0.025;
      // 抛物线 vs 圆弧竞争调节：两者均保留于 candidates，败者自动进入 alternatives 供一键互切
      if (c.kind === 'parabola' && arcCand) {
        if (arcCand.angleContext) err += 0.05;
        else if (parabolaBeatsArc) err = Math.min(err, (arcCand.error || 0.03) - 0.008);
        else err = Math.max(err, (arcCand.error || 0.01) + 0.008);
      }
      return err;
    };

    candidates.sort((a, b) => rankScore(a) - rankScore(b));

    const best = candidates[0];
    best.score = Math.max(0, Math.min(1, 1 - Math.max(0, best.error) * 4));
    const alternatives = [];
    const seenKinds = new Set([best.kind]);
    for (let i = 1; i < candidates.length && alternatives.length < 2; i += 1) {
      const alt = candidates[i];
      if (!alt || seenKinds.has(alt.kind)) continue;
      seenKinds.add(alt.kind);
      alt.score = Math.max(0, Math.min(1, 1 - Math.max(0, alt.error) * 4));
      alternatives.push(alt);
    }
    best.alternatives = alternatives;
    return best;
  }

  // =========================== 规整后不抬笔微调 ===========================

  function cloneShape(shape) {
    if (!shape) return null;
    const copy = { ...shape };
    if (shape.start) copy.start = { ...shape.start };
    if (shape.end) copy.end = { ...shape.end };
    if (shape.origin) copy.origin = { ...shape.origin };
    if (shape.center) copy.center = { ...shape.center };
    if (shape.apex) copy.apex = { ...shape.apex };
    if (shape.vertex) copy.vertex = { ...shape.vertex };
    if (shape.lastCircle) copy.lastCircle = { ...shape.lastCircle };
    if (shape.rightAngleMark) {
      copy.rightAngleMark = {
        ...shape.rightAngleMark,
        vertex: shape.rightAngleMark.vertex ? { ...shape.rightAngleMark.vertex } : null,
        dirA: shape.rightAngleMark.dirA ? { ...shape.rightAngleMark.dirA } : null,
        dirB: shape.rightAngleMark.dirB ? { ...shape.rightAngleMark.dirB } : null,
      };
    }
    if (Array.isArray(shape.angles)) copy.angles = shape.angles.slice();
    if (Array.isArray(shape.vertices)) copy.vertices = shape.vertices.map((p) => ({ ...p }));
    if (Array.isArray(shape.base)) copy.base = shape.base.map((p) => ({ ...p }));
    if (Array.isArray(shape.vertexLabels)) copy.vertexLabels = shape.vertexLabels.slice();
    if (Array.isArray(shape.segments)) copy.segments = shape.segments.map((seg) => (Array.isArray(seg) ? seg.map((p) => ({ ...p })) : { ...seg }));
    if (Array.isArray(shape.points)) copy.points = shape.points.map((p) => ({ ...p }));
    if (Array.isArray(shape.graphs)) copy.graphs = shape.graphs.map((g) => ({ ...g }));
    if (Array.isArray(shape.anchors)) copy.anchors = shape.anchors.map((a) => ({ ...a }));
    if (Array.isArray(shape.alternatives)) copy.alternatives = shape.alternatives.map((a) => cloneShape(a));
    return copy;
  }

  function cuboidVertices(shape) {
    if (!shape || shape.kind !== 'cuboid') return [];
    const x = Number(shape.x) || 0;
    const y = Number(shape.y) || 0;
    const w = Math.max(12, Number(shape.w) || 0);
    const h = Math.max(12, Number(shape.h) || 0);
    const dx = Number(shape.depthX) || 0;
    const dy = Number(shape.depthY) || 0;
    // 前面 4 顶点（顺时针：左上/右上/右下/左下），后面 4 顶点对应平移 (dx, dy)
    return [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
      { x: x + dx, y: y + dy },
      { x: x + w + dx, y: y + dy },
      { x: x + w + dx, y: y + h + dy },
      { x: x + dx, y: y + h + dy },
    ];
  }

  function pyramidBaseCenter(shape) {
    if (!shape || !Array.isArray(shape.base) || shape.base.length < 4) {
      return { x: Number(shape?.cx) || 0, y: Number(shape?.cy) || 0 };
    }
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < shape.base.length; i += 1) {
      sx += shape.base[i].x;
      sy += shape.base[i].y;
    }
    return { x: sx / shape.base.length, y: sy / shape.base.length };
  }

  function buildRightAngleMarkSubpath(mark) {
    if (!mark || !mark.vertex || !mark.dirA || !mark.dirB) return null;
    const lenA = Math.hypot(mark.dirA.x, mark.dirA.y);
    const lenB = Math.hypot(mark.dirB.x, mark.dirB.y);
    if (lenA < 1e-6 || lenB < 1e-6) return null;
    const s = Math.max(5, Math.min(24, Number(mark.size) || 10));
    const ux = (mark.dirA.x / lenA) * s;
    const uy = (mark.dirA.y / lenA) * s;
    const vx = (mark.dirB.x / lenB) * s;
    const vy = (mark.dirB.y / lenB) * s;
    const o = mark.vertex;
    return {
      points: [
        { x: o.x + ux, y: o.y + uy },
        { x: o.x + ux + vx, y: o.y + uy + vy },
        { x: o.x + vx, y: o.y + vy },
      ],
      closed: false,
    };
  }

  function snapPointToGrid(pt, step) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return pt;
    const s = Number(step);
    if (!Number.isFinite(s) || s <= 1) return { x: pt.x, y: pt.y };
    return {
      x: Math.round(pt.x / s) * s,
      y: Math.round(pt.y / s) * s,
    };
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

  // =========================== 可交互数学坐标系（整点/连线/函数绘图） ===========================

  function getAxesUnitPx(axes) {
    if (!axes) return 28;
    if (Number.isFinite(Number(axes.unitPx)) && Number(axes.unitPx) >= 8) {
      return Number(axes.unitPx);
    }
    const w = Math.max(40, (Number(axes.maxX) || 0) - (Number(axes.minX) || 0));
    const h = Math.max(40, (Number(axes.maxY) || 0) - (Number(axes.minY) || 0));
    return Math.max(18, Math.min(32, Math.round(Math.min(w, h) / 10)));
  }

  function getAxesYUnitValue(axes) {
    const raw = Number(axes?.stepValue);
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  }

  function getAxesXUnitValue(axes) {
    return axes?.scaleMode === 'pi' ? (Math.PI / 2) : getAxesYUnitValue(axes);
  }

  function axesGridToCanvas(axes, gridX, gridY) {
    const o = axes?.origin || { x: 0, y: 0 };
    const u = getAxesUnitPx(axes);
    return {
      x: o.x + gridX * u,
      y: o.y - gridY * u,
    };
  }

  function axesMathToCanvas(axes, gx, gy) {
    const xUnitVal = getAxesXUnitValue(axes);
    const yUnitVal = getAxesYUnitValue(axes);
    return axesGridToCanvas(axes, gx / xUnitVal, gy / yUnitVal);
  }

  function axesCanvasToMath(axes, cx, cy) {
    const o = axes?.origin || { x: 0, y: 0 };
    const u = getAxesUnitPx(axes);
    const xUnitVal = getAxesXUnitValue(axes);
    const yUnitVal = getAxesYUnitValue(axes);
    const gridX = (cx - o.x) / u;
    const gridY = (o.y - cy) / u;
    return {
      gx: gridX * xUnitVal,
      gy: gridY * yUnitVal,
      gridX,
      gridY,
    };
  }

  function getAxesMathBounds(axes) {
    if (!axes || !axes.origin) return null;
    const u = getAxesUnitPx(axes);
    const head = Math.max(9, Math.min(16, Math.min(axes.maxX - axes.minX, axes.maxY - axes.minY) * 0.08));
    const padRight = head * 1.15;
    const padTop = head * 1.15;
    const padLeft = 4;
    const padBottom = 4;
    const xUnitVal = getAxesXUnitValue(axes);
    const yUnitVal = getAxesYUnitValue(axes);
    const gridXMin = (axes.minX + padLeft - axes.origin.x) / u;
    const gridXMax = (axes.maxX - padRight - axes.origin.x) / u;
    const gridYMin = (axes.origin.y - (axes.maxY - padBottom)) / u;
    const gridYMax = (axes.origin.y - (axes.minY + padTop)) / u;
    return {
      xMin: gridXMin * xUnitVal,
      xMax: gridXMax * xUnitVal,
      yMin: gridYMin * yUnitVal,
      yMax: gridYMax * yUnitVal,
      gridXMin,
      gridXMax,
      gridYMin,
      gridYMax,
    };
  }

  /**
   * Liang-Barsky 矩形窗口直线裁剪：将两点确定的无限直线裁剪到坐标系显示区域内
   */
  function clipInfiniteLineToBox(p1, p2, minX, minY, maxX, maxY) {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    let t0 = -1e6;
    let t1 = 1e6;
    const p = [-dx, dx, -dy, dy];
    const q = [p1.x - minX, maxX - p1.x, p1.y - minY, maxY - p1.y];
    for (let i = 0; i < 4; i += 1) {
      if (Math.abs(p[i]) < 1e-9) {
        if (q[i] < 0) return null;
      } else {
        const r = q[i] / p[i];
        if (p[i] < 0) {
          if (r > t1) return null;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return null;
          if (r < t1) t1 = r;
        }
      }
    }
    if (t1 < t0) return null;
    return [
      { x: p1.x + t0 * dx, y: p1.y + t0 * dy },
      { x: p1.x + t1 * dx, y: p1.y + t1 * dy },
    ];
  }

  function resolveMathEngine(explicit) {
    if (explicit && typeof explicit.parseMathEquation === 'function') return explicit;
    if (typeof MathEngine === 'object' && MathEngine) return MathEngine;
    if (typeof globalThis !== 'undefined' && globalThis.WhiteboardMathEngine) return globalThis.WhiteboardMathEngine;
    return null;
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
    } else if (shape.kind === 'check' && Array.isArray(shape.vertices) && shape.vertices.length >= 3) {
      shape.anchors = [
        { x: shape.vertices[0].x, y: shape.vertices[0].y, kind: 'endpoint' },
        { x: shape.vertices[1].x, y: shape.vertices[1].y, kind: 'vertex' },
        { x: shape.vertices[2].x, y: shape.vertices[2].y, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'cross' && Array.isArray(shape.segments) && shape.segments.length === 2) {
      const [s0, s1] = shape.segments;
      const ix = segmentIntersectionPoint(s0[0], s0[1], s1[0], s1[1]);
      const cx = ix ? ix.x : (s0[0].x + s0[1].x + s1[0].x + s1[1].x) / 4;
      const cy = ix ? ix.y : (s0[0].y + s0[1].y + s1[0].y + s1[1].y) / 4;
      shape.center = { x: cx, y: cy };
      shape.anchors = [
        { x: cx, y: cy, kind: 'center' },
        { x: s0[0].x, y: s0[0].y, kind: 'endpoint' },
        { x: s0[1].x, y: s0[1].y, kind: 'endpoint' },
        { x: s1[0].x, y: s1[0].y, kind: 'endpoint' },
        { x: s1[1].x, y: s1[1].y, kind: 'endpoint' },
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
    } else if (shape.kind === 'parabola' && shape.vertex) {
      const focus = parabolaFocus(shape);
      const uMax = Math.max(8, Number(shape.uMax) || 60);
      const leftEnd = parabolaPointAt(shape, -uMax);
      const rightEnd = parabolaPointAt(shape, uMax);
      shape.anchors = [
        { x: shape.vertex.x, y: shape.vertex.y, kind: 'vertex' },
        { x: focus.x, y: focus.y, kind: 'focus' },
        { x: leftEnd.x, y: leftEnd.y, kind: 'endpoint' },
        { x: rightEnd.x, y: rightEnd.y, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'hyperbola') {
      const vPos = hyperbolaBranchPoint(shape, 1, 0);
      const vNeg = hyperbolaBranchPoint(shape, -1, 0);
      const [fPos, fNeg] = hyperbolaFoci(shape);
      const tMax = Math.max(0.45, Math.min(2.2, Number(shape.tMax) || 1.25));
      shape.anchors = [
        { x: shape.cx, y: shape.cy, kind: 'center' },
        { x: vPos.x, y: vPos.y, kind: 'vertex' },
        { x: vNeg.x, y: vNeg.y, kind: 'vertex' },
        { x: fPos.x, y: fPos.y, kind: 'focus' },
        { x: fNeg.x, y: fNeg.y, kind: 'focus' },
        { ...hyperbolaBranchPoint(shape, 1, tMax), kind: 'endpoint' },
        { ...hyperbolaBranchPoint(shape, 1, -tMax), kind: 'endpoint' },
        { ...hyperbolaBranchPoint(shape, -1, tMax), kind: 'endpoint' },
        { ...hyperbolaBranchPoint(shape, -1, -tMax), kind: 'endpoint' },
      ];
    } else if (shape.kind === 'axes') {
      const anchors = [
        { x: shape.origin.x, y: shape.origin.y, kind: 'center' },
      ];
      if (Array.isArray(shape.points)) {
        for (let i = 0; i < shape.points.length; i += 1) {
          const pt = shape.points[i];
          if (!pt || !Number.isFinite(pt.gx) || !Number.isFinite(pt.gy)) continue;
          const cp = axesMathToCanvas(shape, pt.gx, pt.gy);
          anchors.push({ x: cp.x, y: cp.y, kind: 'vertex', pointId: pt.id, label: pt.label });
        }
      }
      shape.anchors = anchors;
    } else if (shape.kind === 'cuboid') {
      const verts = cuboidVertices(shape);
      shape.vertices = verts;
      if (!Array.isArray(shape.vertexLabels) || shape.vertexLabels.length !== 8) {
        shape.vertexLabels = ['A', 'B', 'C', 'D', "A'", "B'", "C'", "D'"];
      }
      const cx = (verts[0].x + verts[6].x) / 2;
      const cy = (verts[0].y + verts[6].y) / 2;
      shape.anchors = [
        ...verts.map((v) => ({ x: v.x, y: v.y, kind: 'vertex' })),
        { x: cx, y: cy, kind: 'center' },
      ];
    } else if (shape.kind === 'cylinder') {
      const halfH = Math.max(8, (Number(shape.height) || 80) / 2);
      const topY = shape.cy - halfH;
      const botY = shape.cy + halfH;
      shape.anchors = [
        { x: shape.cx, y: shape.cy, kind: 'center' },
        { x: shape.cx, y: topY, kind: 'center' },
        { x: shape.cx, y: botY, kind: 'center' },
        { x: shape.cx - shape.rx, y: topY, kind: 'endpoint' },
        { x: shape.cx + shape.rx, y: topY, kind: 'endpoint' },
        { x: shape.cx - shape.rx, y: botY, kind: 'endpoint' },
        { x: shape.cx + shape.rx, y: botY, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'cone') {
      const apex = shape.apex || { x: shape.cx, y: shape.cy - Math.max(40, shape.rx * 1.8) };
      shape.apex = { x: apex.x, y: apex.y };
      shape.anchors = [
        { x: apex.x, y: apex.y, kind: 'vertex' },
        { x: shape.cx, y: shape.cy, kind: 'center' },
        { x: shape.cx - shape.rx, y: shape.cy, kind: 'endpoint' },
        { x: shape.cx + shape.rx, y: shape.cy, kind: 'endpoint' },
      ];
    } else if (shape.kind === 'pyramid' && shape.apex && Array.isArray(shape.base) && shape.base.length === 4) {
      const baseO = pyramidBaseCenter(shape);
      shape.vertices = [{ x: shape.apex.x, y: shape.apex.y }, ...shape.base.map((p) => ({ x: p.x, y: p.y }))];
      if (!Array.isArray(shape.vertexLabels) || shape.vertexLabels.length !== 5) {
        shape.vertexLabels = ['P', 'A', 'B', 'C', 'D'];
      }
      shape.anchors = [
        { x: shape.apex.x, y: shape.apex.y, kind: 'vertex' },
        ...shape.base.map((p) => ({ x: p.x, y: p.y, kind: 'vertex' })),
        { x: baseO.x, y: baseO.y, kind: 'center' },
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

    if (next.kind === 'parabola' && next.vertex) {
      const ang = Number(next.axisAngle) || 0;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const dx = curScreenPt.x - next.vertex.x;
      const dy = curScreenPt.y - next.vertex.y;
      const u = Math.max(14, Math.abs(-dx * sinA + dy * cosA));
      const v = Math.max(12, dx * cosA + dy * sinA);
      next.uMax = u;
      if (!shiftHeld) {
        next.a = Math.max(1e-4, Math.min(0.25, v / (u * u)));
      }
      return recomputeAnchors(next);
    }

    if (next.kind === 'hyperbola') {
      const ref = anchorScreenPt || curScreenPt;
      const baseDist = Math.max(14, Math.hypot(ref.x - next.cx, ref.y - next.cy));
      const curDist = Math.max(12, Math.hypot(curScreenPt.x - next.cx, curScreenPt.y - next.cy));
      const sc = Math.max(0.35, Math.min(3.5, curDist / baseDist));
      next.a = Math.max(8, baseShape.a * sc);
      next.b = Math.max(8, baseShape.b * sc);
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
  function buildShapeSubpaths(shape, { dashLen = 12, gapLen = 8, mathEngine = null } = {}) {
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
      const out = emit([shape.start, shape.end]);
      const mark = buildRightAngleMarkSubpath(shape.rightAngleMark);
      if (mark) out.push(mark);
      return out;
    }

    if (shape.kind === 'arrow') {
      const shaft = emit([shape.start, shape.end]);
      const heads = buildArrowHeadSegments(shape.start, shape.end, shape.headSize);
      const out = shaft.concat(heads.map((h) => ({ points: h, closed: false })));
      const mark = buildRightAngleMarkSubpath(shape.rightAngleMark);
      if (mark) out.push(mark);
      return out;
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

    if (shape.kind === 'parabola' && shape.vertex) {
      const curvePts = sampleParabolaPoints(shape, 52);
      const out = emit(curvePts);
      if (shape.showFocusDirectrix) {
        const dirSeg = parabolaDirectrixSegment(shape);
        out.push(...emit(dirSeg, { forceDashed: true }));
        const focus = parabolaFocus(shape);
        const markerR = Math.max(3, Math.min(6, (Number(shape.uMax) || 50) * 0.065));
        out.push(...buildFocusMarkerSubpaths(focus, markerR));
      }
      return out;
    }

    if (shape.kind === 'hyperbola') {
      const posPts = sampleHyperbolaBranch(shape, 1, 42);
      const negPts = sampleHyperbolaBranch(shape, -1, 42);
      const out = [
        ...emit(posPts),
        ...emit(negPts),
      ];
      if (shape.showAsymptotes) {
        const asym = hyperbolaAsymptoteSegments(shape);
        out.push(...emit(asym[0], { forceDashed: true }));
        out.push(...emit(asym[1], { forceDashed: true }));
      }
      if (shape.showFoci) {
        const [fPos, fNeg] = hyperbolaFoci(shape);
        const markerR = Math.max(3, Math.min(6, Math.min(shape.a || 30, shape.b || 30) * 0.14));
        out.push(...buildFocusMarkerSubpaths(fPos, markerR));
        out.push(...buildFocusMarkerSubpaths(fNeg, markerR));
      }
      return out;
    }

    if (shape.kind === 'axes') {
      // 标准二维直角坐标系（保留前 4 段轴线+箭头兼容结构，追加淡网格、刻度、函数曲线、点间连线与实心落点）
      const o = shape.origin;
      const xLeft = { x: shape.minX, y: o.y };
      const xRight = { x: shape.maxX, y: o.y };
      const yBottom = { x: o.x, y: shape.maxY };
      const yTop = { x: o.x, y: shape.minY };
      const head = Math.max(9, Math.min(16, Math.min(shape.maxX - shape.minX, shape.maxY - shape.minY) * 0.08));
      const tick = Math.max(3.5, head * 0.34);
      const tickStep = getAxesUnitPx(shape);
      const out = [
        ...emit([xLeft, xRight], { forceSolid: true }),
        ...buildArrowHeadSegments(xLeft, xRight, head).map((h) => ({ points: h, closed: false })),
        ...emit([yBottom, yTop], { forceSolid: true }),
        ...buildArrowHeadSegments(yBottom, yTop, head).map((h) => ({ points: h, closed: false })),
      ];

      // 可选坐标系内部淡网格（便于鼠标一眼定位整点）
      if (shape.showSubGrid) {
        const gridStyle = { colorHex: '#94a3b8', alpha: 0.28, widthRatio: 0.38 };
        for (let x = o.x + tickStep; x < shape.maxX - head * 1.1; x += tickStep) {
          out.push({ points: [{ x, y: shape.minY + head * 0.9 }, { x, y: shape.maxY - 2 }], closed: false, ...gridStyle });
        }
        for (let x = o.x - tickStep; x > shape.minX + 4; x -= tickStep) {
          out.push({ points: [{ x, y: shape.minY + head * 0.9 }, { x, y: shape.maxY - 2 }], closed: false, ...gridStyle });
        }
        for (let y = o.y - tickStep; y > shape.minY + head * 1.1; y -= tickStep) {
          out.push({ points: [{ x: shape.minX + 2, y }, { x: shape.maxX - head * 0.9, y }], closed: false, ...gridStyle });
        }
        for (let y = o.y + tickStep; y < shape.maxY - 4; y += tickStep) {
          out.push({ points: [{ x: shape.minX + 2, y }, { x: shape.maxX - head * 0.9, y }], closed: false, ...gridStyle });
        }
      }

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

      // 坐标系内挂载的数学函数/方程曲线
      if (Array.isArray(shape.graphs) && shape.graphs.length) {
        const me = resolveMathEngine(mathEngine);
        const bounds = me ? getAxesMathBounds(shape) : null;
        if (me && bounds) {
          for (let gi = 0; gi < shape.graphs.length; gi += 1) {
            const g = shape.graphs[gi];
            if (!g || g.visible === false || !g.expr) continue;
            const parsed = me.parseMathEquation(g.expr);
            if (!parsed?.ok) continue;
            const mathLines = me.sampleEquationMathPolylines(parsed, bounds);
            const gColor = g.color || '#2255cc';
            for (let li = 0; li < mathLines.length; li += 1) {
              const canvasPts = mathLines[li].map((p) => axesMathToCanvas(shape, p.x, p.y));
              const segs = emit(canvasPts, { forceSolid: !g.dashed, forceDashed: Boolean(g.dashed) });
              for (let si = 0; si < segs.length; si += 1) {
                out.push({ ...segs[si], colorHex: gColor, alpha: 0.96, widthRatio: 0.98 });
              }
            }
          }
        }
      }

      // 坐标系内点到点连线（支持线段与 Shift 延展的整条直线）
      const ptMap = new Map();
      if (Array.isArray(shape.points)) {
        for (let pi = 0; pi < shape.points.length; pi += 1) {
          const pt = shape.points[pi];
          if (pt && pt.id && Number.isFinite(pt.gx) && Number.isFinite(pt.gy)) {
            ptMap.set(pt.id, axesMathToCanvas(shape, pt.gx, pt.gy));
          }
        }
      }
      if (Array.isArray(shape.segments) && shape.segments.length) {
        const pad = 4;
        for (let si = 0; si < shape.segments.length; si += 1) {
          const seg = shape.segments[si];
          if (!seg || typeof seg !== 'object' || Array.isArray(seg)) continue;
          const pA = ptMap.get(seg.fromId);
          const pB = ptMap.get(seg.toId);
          if (!pA || !pB) continue;
          const pair = seg.extendLine
            ? (clipInfiniteLineToBox(pA, pB, shape.minX + pad, shape.minY + head, shape.maxX - head, shape.maxY - pad) || [pA, pB])
            : [pA, pB];
          const segPaths = emit(pair, { forceSolid: !seg.dashed, forceDashed: Boolean(seg.dashed) });
          const sColor = seg.color || '#157a5e';
          for (let k = 0; k < segPaths.length; k += 1) {
            out.push({ ...segPaths[k], colorHex: sColor, alpha: 0.96, widthRatio: 0.92 });
          }
        }
      }

      // 坐标系内已落下的整点/特征点（实心饱满圆点）
      if (Array.isArray(shape.points) && shape.points.length) {
        const dotR = Math.max(3.6, Math.min(5.5, tickStep * 0.13));
        for (let pi = 0; pi < shape.points.length; pi += 1) {
          const pt = shape.points[pi];
          if (!pt || !Number.isFinite(pt.gx) || !Number.isFinite(pt.gy)) continue;
          const cp = axesMathToCanvas(shape, pt.gx, pt.gy);
          const ring = sampleEllipsePoints(cp.x, cp.y, dotR, dotR, 0, 0, TAU, 12);
          out.push({
            points: ring,
            closed: true,
            fillHex: pt.color || '#157a5e',
            colorHex: '#ffffff',
            alpha: 1,
            widthRatio: 0.45,
          });
        }
      }

      return out;
    }

    if (shape.kind === 'check' && Array.isArray(shape.vertices) && shape.vertices.length >= 2) {
      return emit(shape.vertices, { closed: false });
    }

    if (shape.kind === 'cross' && Array.isArray(shape.segments) && shape.segments.length === 2) {
      return emit(shape.segments[0], { closed: false }).concat(emit(shape.segments[1], { closed: false }));
    }

    if (shape.kind === 'cuboid') {
      const v = cuboidVertices(shape);
      if (v.length !== 8) return [];
      const dx = Number(shape.depthX) || 0;
      const dy = Number(shape.depthY) || 0;
      // 根据斜二测透视方向自动判定被前面遮挡的后角索引（默认 dx>=0, dy<=0 时后左下角 v[7] 被遮挡）
      const hiddenCorner = dx >= 0
        ? (dy <= 0 ? 7 : 4)
        : (dy <= 0 ? 6 : 5);
      const allEdges = [
        // 前面四棱（恒实线）
        [0, 1], [1, 2], [2, 3], [3, 0],
        // 后面四棱
        [4, 5], [5, 6], [6, 7], [7, 4],
        // 前后连接四棱
        [0, 4], [1, 5], [2, 6], [3, 7],
      ];
      const out = [];
      for (let i = 0; i < allEdges.length; i += 1) {
        const [a, b] = allEdges[i];
        const occluded = !isDashed && (a === hiddenCorner || b === hiddenCorner);
        out.push(...emit([v[a], v[b]], { forceDashed: occluded }));
      }
      return out;
    }

    if (shape.kind === 'cylinder') {
      const rx = Math.max(8, Number(shape.rx) || 40);
      const ry = Math.max(4, Number(shape.ry) || Math.round(rx * 0.34));
      const halfH = Math.max(8, (Number(shape.height) || 96) / 2);
      const topY = shape.cy - halfH;
      const botY = shape.cy + halfH;
      const topRing = sampleEllipsePoints(shape.cx, topY, rx, ry, 0, 0, TAU, 48);
      const botFront = sampleEllipsePoints(shape.cx, botY, rx, ry, 0, 0, Math.PI, 28);
      const botBack = sampleEllipsePoints(shape.cx, botY, rx, ry, 0, Math.PI, TAU, 28);
      const out = [
        ...emit(topRing, { forceSolid: !isDashed }),
        ...emit([{ x: shape.cx - rx, y: topY }, { x: shape.cx - rx, y: botY }], { forceSolid: !isDashed }),
        ...emit([{ x: shape.cx + rx, y: topY }, { x: shape.cx + rx, y: botY }], { forceSolid: !isDashed }),
        ...emit(botFront, { forceSolid: !isDashed }),
        ...emit(botBack, { forceDashed: true }),
      ];
      if (shape.showAxis) {
        out.push(...emit([{ x: shape.cx, y: topY }, { x: shape.cx, y: botY }], { forceDashed: true }));
        const markSize = Math.max(6, Math.min(12, Math.min(rx, halfH) * 0.22));
        const mark = buildRightAngleMarkSubpath({
          vertex: { x: shape.cx, y: botY },
          dirA: { x: 0, y: -1 },
          dirB: { x: 1, y: 0 },
          size: markSize,
        });
        if (mark) out.push(mark);
      }
      return out;
    }

    if (shape.kind === 'cone') {
      const rx = Math.max(8, Number(shape.rx) || 44);
      const ry = Math.max(4, Number(shape.ry) || Math.round(rx * 0.34));
      const apex = shape.apex || { x: shape.cx, y: shape.cy - Math.max(48, rx * 2) };
      const botFront = sampleEllipsePoints(shape.cx, shape.cy, rx, ry, 0, 0, Math.PI, 28);
      const botBack = sampleEllipsePoints(shape.cx, shape.cy, rx, ry, 0, Math.PI, TAU, 28);
      const out = [
        ...emit([apex, { x: shape.cx - rx, y: shape.cy }], { forceSolid: !isDashed }),
        ...emit([apex, { x: shape.cx + rx, y: shape.cy }], { forceSolid: !isDashed }),
        ...emit(botFront, { forceSolid: !isDashed }),
        ...emit(botBack, { forceDashed: true }),
      ];
      if (shape.showAxis) {
        out.push(...emit([apex, { x: shape.cx, y: shape.cy }], { forceDashed: true }));
        const footDir = { x: apex.x - shape.cx, y: apex.y - shape.cy };
        const markSize = Math.max(6, Math.min(12, rx * 0.22));
        const mark = buildRightAngleMarkSubpath({
          vertex: { x: shape.cx, y: shape.cy },
          dirA: footDir,
          dirB: { x: 1, y: 0 },
          size: markSize,
        });
        if (mark) out.push(mark);
      }
      return out;
    }

    if (shape.kind === 'pyramid' && shape.apex && Array.isArray(shape.base) && shape.base.length === 4) {
      const [b0, b1, b2, b3] = shape.base;
      const apex = shape.apex;
      const out = [
        // 可见底边与可见侧棱（实线）
        ...emit([b0, b1], { forceSolid: !isDashed }),
        ...emit([b1, b2], { forceSolid: !isDashed }),
        ...emit([apex, b0], { forceSolid: !isDashed }),
        ...emit([apex, b1], { forceSolid: !isDashed }),
        ...emit([apex, b2], { forceSolid: !isDashed }),
        // 被遮挡后底边与后侧棱（虚线）
        ...emit([b2, b3], { forceDashed: true }),
        ...emit([b3, b0], { forceDashed: true }),
        ...emit([apex, b3], { forceDashed: true }),
      ];
      if (shape.showAxis) {
        const baseO = pyramidBaseCenter(shape);
        out.push(...emit([apex, baseO], { forceDashed: true }));
        const markSize = Math.max(6, Math.min(12, dist(b0, b1) * 0.14));
        const mark = buildRightAngleMarkSubpath({
          vertex: baseO,
          dirA: { x: apex.x - baseO.x, y: apex.y - baseO.y },
          dirB: { x: b1.x - b0.x, y: b1.y - b0.y },
          size: markSize,
        });
        if (mark) out.push(mark);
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
    const parseHexToColor4 = (hex, alpha = 1) => {
      if (!hex || typeof hex !== 'string') return color;
      const clean = hex.replace('#', '').trim();
      if (clean.length === 6) {
        const r = parseInt(clean.slice(0, 2), 16) / 255;
        const g = parseInt(clean.slice(2, 4), 16) / 255;
        const b = parseInt(clean.slice(4, 6), 16) / 255;
        const a = Math.max(0, Math.min(1, Number.isFinite(Number(alpha)) ? Number(alpha) : 1));
        if (typeof jd.Color4.ofRGBA === 'function') return jd.Color4.ofRGBA(r, g, b, a);
        if (typeof jd.Color4.fromHex === 'function') return jd.Color4.fromHex(hex);
      }
      return color;
    };
    const toCanvasVec = (p) => {
      const v = jd.Vec2.of(p.x, p.y);
      const cv = isScreenSpace && viewport ? viewport.screenToCanvas(v) : v;
      return viewport ? viewport.roundPoint(cv) : cv;
    };

    for (let i = 0; i < subpaths.length; i += 1) {
      const sp = subpaths[i];
      const pts = sp.points;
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
      let partStyle = style;
      if (sp.colorHex || sp.fillHex || Number.isFinite(Number(sp.widthRatio))) {
        const wRatio = Number.isFinite(Number(sp.widthRatio)) ? Math.max(0.15, Number(sp.widthRatio)) : 1;
        partStyle = {
          fill: sp.fillHex ? parseHexToColor4(sp.fillHex, sp.alpha ?? 1) : jd.Color4.transparent,
          stroke: {
            width: Math.max(0.35, safeWidth * wRatio),
            color: sp.colorHex ? parseHexToColor4(sp.colorHex, sp.alpha ?? 1) : color,
          },
        };
      }
      parts.push(jd.pathToRenderable(path, partStyle));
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
   * 从直接图形工具的两个拖曳端点生成三角形 / 直角坐标系 / 立体几何线框等规范图形
   */
  function buildDirectShape(shapeType, startPt, endPt, { dashed = false, shiftHeld = false, gridStep = 0 } = {}) {
    if (!startPt || !endPt) return null;
    const pStart = gridStep > 1 ? snapPointToGrid(startPt, gridStep) : startPt;
    const pEnd = gridStep > 1 ? snapPointToGrid(endPt, gridStep) : endPt;
    if (shapeType === 'triangle') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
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
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      if (maxX - minX < 20 || maxY - minY < 20) return null;
      const origin = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
      const unitPx = Math.max(18, Math.min(32, Math.round(Math.min(maxX - minX, maxY - minY) / 10)));
      return recomputeAnchors({
        kind: 'axes',
        label: '直角坐标系',
        minX,
        maxX,
        minY,
        maxY,
        origin,
        unitPx,
        stepValue: 1,
        scaleMode: 'numeric',
        showNumbers: true,
        showSubGrid: true,
        points: [],
        segments: [],
        graphs: [],
        dashed: false,
      });
    }

    if (shapeType === 'check') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      const w = maxX - minX;
      const h = maxY - minY;
      if (Math.max(w, h) < 12) return null;
      const effW = Math.max(w, h * 1.15);
      const effH = Math.max(h, effW * 0.65);
      const p0 = { x: minX, y: minY + effH * 0.56 };
      const p1 = { x: minX + effW * 0.34, y: minY + effH };
      const p2 = { x: minX + effW, y: minY };
      return recomputeAnchors({
        kind: 'check',
        label: '对号',
        vertices: [p0, p1, p2],
        open: true,
        dashed,
      });
    }

    if (shapeType === 'cross') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      let w = maxX - minX;
      let h = maxY - minY;
      if (Math.max(w, h) < 12) return null;
      if (shiftHeld) {
        const side = Math.max(w, h);
        w = side;
        h = side;
      }
      return recomputeAnchors({
        kind: 'cross',
        label: '叉号',
        segments: [
          [{ x: minX, y: minY }, { x: minX + w, y: minY + h }],
          [{ x: minX + w, y: minY }, { x: minX, y: minY + h }],
        ],
        dashed,
      });
    }

    if (shapeType === 'cuboid') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      let totalW = maxX - minX;
      let totalH = maxY - minY;
      if (totalW < 24 || totalH < 24) return null;
      if (shiftHeld) {
        const side = Math.max(totalW, totalH);
        totalW = side;
        totalH = side;
      }
      const w = totalW * 0.72;
      const h = totalH * 0.74;
      const depthX = totalW - w;
      const depthY = -(totalH - h);
      return recomputeAnchors({
        kind: 'cuboid',
        label: shiftHeld ? '正方体' : '长方体',
        x: minX,
        y: minY + (totalH - h),
        w,
        h,
        depthX,
        depthY,
        showLabels: false,
        dashed,
      });
    }

    if (shapeType === 'cylinder') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      const w = maxX - minX;
      const h = maxY - minY;
      if (w < 20 || h < 28) return null;
      const rx = w / 2;
      const ry = Math.max(6, Math.min(rx * 0.36, h * 0.22));
      const bodyH = Math.max(16, h - ry * 2);
      return recomputeAnchors({
        kind: 'cylinder',
        label: '圆柱',
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        rx,
        ry,
        height: bodyH,
        showAxis: false,
        dashed,
      });
    }

    if (shapeType === 'cone') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      const w = maxX - minX;
      const h = maxY - minY;
      if (w < 20 || h < 28) return null;
      const rx = w / 2;
      const ry = Math.max(6, Math.min(rx * 0.34, h * 0.2));
      const cx = (minX + maxX) / 2;
      const cy = maxY - ry;
      return recomputeAnchors({
        kind: 'cone',
        label: '圆锥',
        cx,
        cy,
        rx,
        ry,
        apex: { x: cx, y: minY },
        showAxis: true,
        dashed,
      });
    }

    if (shapeType === 'pyramid') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      const w = maxX - minX;
      const h = maxY - minY;
      if (w < 24 || h < 28) return null;
      const skewX = w * 0.24;
      const baseDepthY = Math.max(12, Math.min(h * 0.34, w * 0.34));
      const b0 = { x: minX, y: maxY };
      const b1 = { x: maxX - skewX, y: maxY };
      const b2 = { x: maxX, y: maxY - baseDepthY };
      const b3 = { x: minX + skewX, y: maxY - baseDepthY };
      const baseCenterX = (b0.x + b2.x) / 2;
      return recomputeAnchors({
        kind: 'pyramid',
        label: '正四棱锥',
        apex: { x: baseCenterX, y: minY },
        base: [b0, b1, b2, b3],
        showAxis: true,
        showLabels: false,
        dashed,
      });
    }

    if (shapeType === 'parabola') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      const w = maxX - minX;
      const h = maxY - minY;
      if (w < 20 || h < 16) return null;
      // 从上往下拖默认开口向上（y = ax^2 常见教科书形态）；从下往上拖开口向下
      const openUp = pEnd.y >= pStart.y;
      const uMax = w / 2;
      const effH = shiftHeld ? uMax * 1.15 : h;
      const a = effH / (uMax * uMax);
      const vx = (minX + maxX) / 2;
      const vy = openUp ? maxY : minY;
      return recomputeAnchors({
        kind: 'parabola',
        label: '抛物线',
        vertex: { x: vx, y: vy },
        axisAngle: openUp ? -Math.PI / 2 : Math.PI / 2,
        a,
        uMax,
        showFocusDirectrix: false,
        dashed,
      });
    }

    if (shapeType === 'hyperbola') {
      const minX = Math.min(pStart.x, pEnd.x);
      const maxX = Math.max(pStart.x, pEnd.x);
      const minY = Math.min(pStart.y, pEnd.y);
      const maxY = Math.max(pStart.y, pEnd.y);
      const w = maxX - minX;
      const h = maxY - minY;
      if (w < 28 || h < 24) return null;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const vertical = !shiftHeld && h > w * 1.25;
      const tMax = 1.25;
      const halfMajor = (vertical ? h : w) / 2;
      const halfMinor = (vertical ? w : h) / 2;
      const a = Math.max(10, halfMajor / Math.cosh(tMax));
      const b = shiftHeld ? a : Math.max(10, halfMinor / Math.sinh(tMax));
      return recomputeAnchors({
        kind: 'hyperbola',
        label: '双曲线',
        cx,
        cy,
        a,
        b,
        rotation: vertical ? Math.PI / 2 : 0,
        tMax,
        showAsymptotes: true,
        showFoci: false,
        dashed,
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
        unitPx: Math.max(18, Math.min(32, Math.round(Math.min(maxX - minX, maxY - minY) / 10))),
        stepValue: 1,
        scaleMode: 'numeric',
        showNumbers: true,
        showSubGrid: true,
        points: [],
        segments: [],
        graphs: [],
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

      // #98 H: 去除对 effScale 的反比缩放依赖，改为按当前笔粗细派生的世界坐标阈值，确保 50%/100%/200% zoom 行为一致
      const minR = Math.max(0.18, avgWidth * 0.5 * preset.minRadiusFactor * (isFinal ? 0.55 : 0.8));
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
   * 解除圆内接多边形的圆周约束，降级为自由三角形 / 自由多边形
   */
  function unbindInscribedPolygon(shape, { overrideVertexIdx = -1, overridePoint = null } = {}) {
    if (!shape || shape.kind !== 'inscribedPolygon' || !Array.isArray(shape.angles) || shape.angles.length < 3) {
      return null;
    }
    const verts = inscribedPolygonVertices(shape).map((v) => ({ x: v.x, y: v.y }));
    if (
      overrideVertexIdx >= 0
      && overrideVertexIdx < verts.length
      && overridePoint
      && Number.isFinite(overridePoint.x)
      && Number.isFinite(overridePoint.y)
    ) {
      verts[overrideVertexIdx] = { x: overridePoint.x, y: overridePoint.y };
    }
    const n = verts.length;
    return recomputeAnchors({
      kind: n === 3 ? 'triangle' : (n === 4 ? 'quad' : 'polygon'),
      label: n === 3 ? '三角形' : (n === 4 ? '四边形' : `${n} 边形`),
      vertices: verts,
      showLabels: Boolean(shape.showLabels),
      dashed: Boolean(shape.dashed),
      lastCircle: { cx: shape.cx, cy: shape.cy, r: shape.r },
    });
  }

  /**
   * 将自由多边形重新吸附到目标圆周上，升级回圆内接多边形
   */
  function rebindPolygonToCircle(polyShape, circleShape) {
    if (!polyShape || !circleShape) return null;
    const verts = polyShape.kind === 'inscribedPolygon'
      ? inscribedPolygonVertices(polyShape)
      : (Array.isArray(polyShape.vertices) ? polyShape.vertices : []);
    if (verts.length < 3) return null;
    const cx = Number(circleShape.cx);
    const cy = Number(circleShape.cy);
    const rx = Number(circleShape.rx || circleShape.r || 0);
    const ry = Number(circleShape.ry || rx);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || rx < 12) return null;
    const r = (rx + ry) / 2;
    const angles = verts.map((v) => normalizeAnglePos(Math.atan2(v.y - cy, v.x - cx))).sort((a, b) => a - b);
    const tau = Math.PI * 2;
    for (let i = 0; i < angles.length; i += 1) {
      const gap = i === angles.length - 1 ? (tau - angles[i] + angles[0]) : (angles[i + 1] - angles[i]);
      if (gap < 0.08) return null;
    }
    return recomputeAnchors({
      kind: 'inscribedPolygon',
      label: inscribedPolygonLabel(angles.length),
      cx,
      cy,
      r,
      angles,
      showLabels: Boolean(polyShape.showLabels),
      dashed: Boolean(polyShape.dashed),
    });
  }

  // =========================== #87 P1 几何辅助构造（中垂线 / 高 / 角平分线 / 中线 / 外接圆 / 切线） ===========================

  function _triangleVertices(shape) {
    if (!shape) return null;
    const verts = shape.kind === 'inscribedPolygon'
      ? inscribedPolygonVertices(shape)
      : (Array.isArray(shape.vertices) ? shape.vertices : null);
    if (!verts || verts.length !== 3) return null;
    return verts.map((p) => ({ x: p.x, y: p.y }));
  }

  function buildPerpendicularBisector(lineShape, { lengthRatio = 0.85, markSize = 10 } = {}) {
    if (!lineShape || !lineShape.start || !lineShape.end) return null;
    const dx = lineShape.end.x - lineShape.start.x;
    const dy = lineShape.end.y - lineShape.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 12) return null;
    const mid = { x: (lineShape.start.x + lineShape.end.x) / 2, y: (lineShape.start.y + lineShape.end.y) / 2 };
    const nx = -dy / len;
    const ny = dx / len;
    const half = Math.max(24, len * lengthRatio * 0.5);
    const mSize = Math.max(6, Math.min(14, Number(markSize) || len * 0.09));
    return recomputeAnchors({
      kind: 'line',
      label: '中垂线',
      start: { x: mid.x - nx * half, y: mid.y - ny * half },
      end: { x: mid.x + nx * half, y: mid.y + ny * half },
      dashed: true,
      rightAngleMark: {
        vertex: mid,
        dirA: { x: dx / len, y: dy / len },
        dirB: { x: nx, y: ny },
        size: mSize,
      },
    });
  }

  function buildTriangleAltitude(triShape, vertexIdx = 0, { markSize = 10 } = {}) {
    const verts = _triangleVertices(triShape);
    if (!verts) return null;
    const idx = ((Number(vertexIdx) || 0) % 3 + 3) % 3;
    const A = verts[idx];
    const B = verts[(idx + 1) % 3];
    const C = verts[(idx + 2) % 3];
    const bcx = C.x - B.x;
    const bcy = C.y - B.y;
    const bcLenSq = bcx * bcx + bcy * bcy;
    if (bcLenSq < 1e-4) return null;
    const t = ((A.x - B.x) * bcx + (A.y - B.y) * bcy) / bcLenSq;
    const foot = { x: B.x + bcx * t, y: B.y + bcy * t };
    const hLen = dist(A, foot);
    if (hLen < 4) return null;
    const bcLen = Math.sqrt(bcLenSq);
    const dirAlongSide = t <= 0.5 ? { x: bcx / bcLen, y: bcy / bcLen } : { x: -bcx / bcLen, y: -bcy / bcLen };
    const dirToApex = { x: (A.x - foot.x) / hLen, y: (A.y - foot.y) / hLen };
    const mSize = Math.max(6, Math.min(13, Number(markSize) || Math.min(hLen, bcLen) * 0.14));
    return recomputeAnchors({
      kind: 'line',
      label: '三角形的高',
      start: { x: A.x, y: A.y },
      end: foot,
      dashed: true,
      rightAngleMark: {
        vertex: foot,
        dirA: dirAlongSide,
        dirB: dirToApex,
        size: mSize,
      },
    });
  }

  function buildTriangleAngleBisector(triShape, vertexIdx = 0) {
    const verts = _triangleVertices(triShape);
    if (!verts) return null;
    const idx = ((Number(vertexIdx) || 0) % 3 + 3) % 3;
    const A = verts[idx];
    const B = verts[(idx + 1) % 3];
    const C = verts[(idx + 2) % 3];
    const lenAB = dist(A, B);
    const lenAC = dist(A, C);
    if (lenAB < 4 || lenAC < 4) return null;
    // 角平分线定理：BD / DC = AB / AC => D = (AC*B + AB*C) / (AB + AC)
    const sum = lenAB + lenAC;
    const D = {
      x: (lenAC * B.x + lenAB * C.x) / sum,
      y: (lenAC * B.y + lenAB * C.y) / sum,
    };
    if (dist(A, D) < 4) return null;
    return recomputeAnchors({
      kind: 'line',
      label: '角平分线',
      start: { x: A.x, y: A.y },
      end: D,
      dashed: true,
    });
  }

  function buildTriangleMedian(triShape, vertexIdx = 0) {
    const verts = _triangleVertices(triShape);
    if (!verts) return null;
    const idx = ((Number(vertexIdx) || 0) % 3 + 3) % 3;
    const A = verts[idx];
    const B = verts[(idx + 1) % 3];
    const C = verts[(idx + 2) % 3];
    const M = { x: (B.x + C.x) / 2, y: (B.y + C.y) / 2 };
    if (dist(A, M) < 4) return null;
    return recomputeAnchors({
      kind: 'line',
      label: '中线',
      start: { x: A.x, y: A.y },
      end: M,
      dashed: true,
    });
  }

  function buildTriangleCircumcircle(triShape) {
    const verts = _triangleVertices(triShape);
    if (!verts) return null;
    const [A, B, C] = verts;
    const d = 2 * (A.x * (B.y - C.y) + B.x * (C.y - A.y) + C.x * (A.y - B.y));
    if (Math.abs(d) < 1e-4) return null;
    const a2 = A.x * A.x + A.y * A.y;
    const b2 = B.x * B.x + B.y * B.y;
    const c2 = C.x * C.x + C.y * C.y;
    const ux = (a2 * (B.y - C.y) + b2 * (C.y - A.y) + c2 * (A.y - B.y)) / d;
    const uy = (a2 * (C.x - B.x) + b2 * (A.x - C.x) + c2 * (B.x - A.x)) / d;
    const r = Math.hypot(A.x - ux, A.y - uy);
    if (!Number.isFinite(r) || r < 8 || r > 8000) return null;
    return recomputeAnchors({
      kind: 'circle',
      label: '外接圆',
      cx: ux,
      cy: uy,
      rx: r,
      ry: r,
      r,
      rotation: 0,
      dashed: false,
      dashedBackHalf: false,
    });
  }

  function buildCircleTangent(circleShape, angleRad = -Math.PI / 4, { halfLength = 0, markSize = 10 } = {}) {
    if (!circleShape || (circleShape.kind !== 'circle' && circleShape.kind !== 'ellipse')) return null;
    const cx = Number(circleShape.cx);
    const cy = Number(circleShape.cy);
    const r = Number(circleShape.rx || circleShape.r || 0);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || r < 10) return null;
    const ang = Number.isFinite(Number(angleRad)) ? Number(angleRad) : -Math.PI / 4;
    const rx = Math.cos(ang);
    const ry = Math.sin(ang);
    const T = { x: cx + rx * r, y: cy + ry * r };
    const tx = -ry;
    const ty = rx;
    const half = Math.max(36, Number(halfLength) || r * 1.15);
    const mSize = Math.max(6, Math.min(13, Number(markSize) || r * 0.14));
    return recomputeAnchors({
      kind: 'line',
      label: '圆的切线',
      start: { x: T.x - tx * half, y: T.y - ty * half },
      end: { x: T.x + tx * half, y: T.y + ty * half },
      dashed: false,
      rightAngleMark: {
        vertex: T,
        dirA: { x: -rx, y: -ry },
        dirB: { x: tx, y: ty },
        size: mSize,
      },
    });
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
      // 圆优先使用独立的半径手柄角度 handleAngle，既可 360° 旋转对准任意点，又不影响立体底面半虚线朝向
      const rot = shape.kind === 'circle'
        ? Number(Number.isFinite(Number(shape.handleAngle)) ? shape.handleAngle : (shape.rotation || 0))
        : Number(shape.rotation || 0);
      handles.push({ id: 'center', role: 'center', x: shape.cx, y: shape.cy });
      handles.push({ id: 'rx', role: 'radius', x: shape.cx + rx * Math.cos(rot), y: shape.cy + rx * Math.sin(rot) });
      if (shape.kind === 'ellipse') {
        handles.push({ id: 'ry', role: 'radius', x: shape.cx - ry * Math.sin(rot), y: shape.cy + ry * Math.cos(rot) });
      }
    } else if (shape.kind === 'cuboid') {
      const v = cuboidVertices(shape);
      if (v.length === 8) {
        handles.push({ id: 'center', role: 'center', x: shape.x + shape.w / 2, y: shape.y + shape.h / 2 });
        handles.push({ id: 'corner', role: 'vertex', x: v[2].x, y: v[2].y });
        handles.push({ id: 'depth', role: 'vertex', x: v[5].x, y: v[5].y });
      }
    } else if (shape.kind === 'cylinder') {
      const halfH = Math.max(8, (Number(shape.height) || 80) / 2);
      handles.push({ id: 'center', role: 'center', x: shape.cx, y: shape.cy });
      handles.push({ id: 'top', role: 'vertex', x: shape.cx, y: shape.cy - halfH });
      handles.push({ id: 'radius', role: 'radius', x: shape.cx + shape.rx, y: shape.cy + halfH });
    } else if (shape.kind === 'cone') {
      const apex = shape.apex || { x: shape.cx, y: shape.cy - 60 };
      handles.push({ id: 'apex', role: 'vertex', x: apex.x, y: apex.y });
      handles.push({ id: 'baseCenter', role: 'center', x: shape.cx, y: shape.cy });
      handles.push({ id: 'radius', role: 'radius', x: shape.cx + shape.rx, y: shape.cy });
    } else if (shape.kind === 'pyramid' && shape.apex && Array.isArray(shape.base) && shape.base.length === 4) {
      const baseO = pyramidBaseCenter(shape);
      handles.push({ id: 'apex', role: 'vertex', x: shape.apex.x, y: shape.apex.y });
      handles.push({ id: 'baseCenter', role: 'center', x: baseO.x, y: baseO.y });
      handles.push({ id: 'baseCorner', role: 'vertex', x: shape.base[1].x, y: shape.base[1].y });
    } else if (shape.kind === 'parabola' && shape.vertex) {
      const uMax = Math.max(8, Number(shape.uMax) || 60);
      const focus = parabolaFocus(shape);
      const rightWing = parabolaPointAt(shape, uMax);
      const leftWing = parabolaPointAt(shape, -uMax);
      handles.push({ id: 'vertex', role: 'vertex', x: shape.vertex.x, y: shape.vertex.y });
      handles.push({ id: 'focus', role: 'focus', x: focus.x, y: focus.y });
      handles.push({ id: 'wing', role: 'endpoint', x: rightWing.x, y: rightWing.y });
      handles.push({ id: 'wingL', role: 'endpoint', x: leftWing.x, y: leftWing.y });
    } else if (shape.kind === 'hyperbola') {
      const vPos = hyperbolaBranchPoint(shape, 1, 0);
      const rot = Number(shape.rotation) || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const tMax = Math.max(0.45, Math.min(2.2, Number(shape.tMax) || 1.25));
      const bHandle = {
        x: shape.cx + shape.a * cosR - shape.b * sinR,
        y: shape.cy + shape.a * sinR + shape.b * cosR,
      };
      const extHandle = hyperbolaBranchPoint(shape, 1, tMax);
      handles.push({ id: 'center', role: 'center', x: shape.cx, y: shape.cy });
      handles.push({ id: 'vertexA', role: 'vertex', x: vPos.x, y: vPos.y });
      handles.push({ id: 'asymptoteB', role: 'focus', x: bHandle.x, y: bHandle.y });
      handles.push({ id: 'extent', role: 'endpoint', x: extHandle.x, y: extHandle.y });
    } else if (shape.kind === 'axes' && shape.origin) {
      const u = getAxesUnitPx(shape);
      handles.push({ id: 'origin', role: 'center', x: shape.origin.x, y: shape.origin.y });
      if (shape.origin.x + u < shape.maxX - 10) {
        handles.push({ id: 'scaleUnit', role: 'focus', x: shape.origin.x + u, y: shape.origin.y });
      }
      handles.push({ id: 'boundsTL', role: 'vertex', x: shape.minX, y: shape.minY });
      handles.push({ id: 'boundsBR', role: 'vertex', x: shape.maxX, y: shape.maxY });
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
   * 拖拽某个参数化手柄后的新图形几何状态（纯函数，支持实时预览、格点吸附、Alt 临时解绑与一步撤销提交）
   */
  function applyParametricHandleDrag(shape, handleId, targetPt, { shiftKey = false, altKey = false, gridStep = 0 } = {}) {
    if (!shape || !targetPt || !Number.isFinite(targetPt.x) || !Number.isFinite(targetPt.y)) {
      return { shape, hint: '', degenerate: false };
    }
    const effTarget = (gridStep > 1 && !altKey) ? snapPointToGrid(targetPt, gridStep) : { x: targetPt.x, y: targetPt.y };
    const next = cloneShape(shape);
    let hint = '';
    let degenerate = false;

    if ((next.kind === 'line' || next.kind === 'arrow') && (handleId === 'start' || handleId === 'end')) {
      const fixed = handleId === 'start' ? next.end : next.start;
      let pt = { x: effTarget.x, y: effTarget.y };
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
        next.cx = effTarget.x;
        next.cy = effTarget.y;
      } else if (handleId === 'rx') {
        const dx = effTarget.x - next.cx;
        const dy = effTarget.y - next.cy;
        const rawDist = Math.hypot(dx, dy);
        const r = Math.max(8, rawDist);
        next.rx = r;
        if (next.kind === 'circle') {
          next.ry = r;
          if (next.r !== undefined) next.r = r;
          // 圆的外侧半径控制点支持绕圆心旋转，便于旋转对准并吸附坐标系内的已知点或整点
          if (rawDist > 1e-4) {
            let ang = Math.atan2(dy, dx);
            if (shiftKey) {
              ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
            }
            next.handleAngle = ang;
            if (!next.dashedBackHalf) {
              next.rotation = ang;
            }
          }
        } else if (next.r !== undefined) {
          next.r = r;
        }
      } else if (handleId === 'ry' && next.kind === 'ellipse') {
        next.ry = Math.max(8, Math.hypot(effTarget.x - next.cx, effTarget.y - next.cy));
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'cuboid') {
      if (handleId === 'center') {
        next.x = effTarget.x - next.w / 2;
        next.y = effTarget.y - next.h / 2;
      } else if (handleId === 'corner') {
        let newW = Math.max(20, effTarget.x - next.x);
        let newH = Math.max(20, effTarget.y - next.y);
        if (shiftKey) {
          const side = Math.max(newW, newH);
          newW = side;
          newH = side;
          hint = '正方体';
        }
        next.w = newW;
        next.h = newH;
      } else if (handleId === 'depth') {
        next.depthX = effTarget.x - (next.x + next.w);
        next.depthY = effTarget.y - next.y;
        if (Math.hypot(next.depthX, next.depthY) < 8) {
          next.depthX = 12;
          next.depthY = -12;
        }
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'cylinder') {
      if (handleId === 'center') {
        next.cx = effTarget.x;
        next.cy = effTarget.y;
      } else if (handleId === 'top') {
        const halfH = Math.max(12, Math.abs(next.cy - effTarget.y));
        next.height = halfH * 2;
      } else if (handleId === 'radius') {
        const newRx = Math.max(12, Math.abs(effTarget.x - next.cx));
        const ratio = next.rx > 0 ? (next.ry / next.rx) : 0.34;
        next.rx = newRx;
        next.ry = Math.max(5, Math.min(newRx * 0.55, newRx * ratio));
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'cone') {
      if (handleId === 'apex') {
        next.apex = shiftKey
          ? { x: next.cx, y: effTarget.y }
          : { x: effTarget.x, y: effTarget.y };
        if (Math.abs(next.apex.y - next.cy) < 12 && Math.abs(next.apex.x - next.cx) < next.rx) {
          degenerate = true;
        }
      } else if (handleId === 'baseCenter') {
        const dx = effTarget.x - next.cx;
        const dy = effTarget.y - next.cy;
        next.cx = effTarget.x;
        next.cy = effTarget.y;
        if (next.apex) next.apex = { x: next.apex.x + dx, y: next.apex.y + dy };
      } else if (handleId === 'radius') {
        const newRx = Math.max(12, Math.abs(effTarget.x - next.cx));
        const ratio = next.rx > 0 ? (next.ry / next.rx) : 0.34;
        next.rx = newRx;
        next.ry = Math.max(5, Math.min(newRx * 0.55, newRx * ratio));
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'pyramid' && Array.isArray(next.base) && next.base.length === 4) {
      const baseO = pyramidBaseCenter(next);
      if (handleId === 'apex') {
        next.apex = shiftKey
          ? { x: baseO.x, y: effTarget.y }
          : { x: effTarget.x, y: effTarget.y };
      } else if (handleId === 'baseCenter') {
        const dx = effTarget.x - baseO.x;
        const dy = effTarget.y - baseO.y;
        next.base = next.base.map((p) => ({ x: p.x + dx, y: p.y + dy }));
        if (next.apex) next.apex = { x: next.apex.x + dx, y: next.apex.y + dy };
      } else if (handleId === 'baseCorner') {
        const oldR = Math.max(10, dist(baseO, next.base[1]));
        const newR = Math.max(14, dist(baseO, effTarget));
        const sc = newR / oldR;
        next.base = next.base.map((p) => ({
          x: baseO.x + (p.x - baseO.x) * sc,
          y: baseO.y + (p.y - baseO.y) * sc,
        }));
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'parabola' && next.vertex) {
      const ang = Number(next.axisAngle) || 0;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      if (handleId === 'vertex') {
        next.vertex = { x: effTarget.x, y: effTarget.y };
        hint = '平移顶点';
      } else if (handleId === 'focus') {
        const dx = effTarget.x - next.vertex.x;
        const dy = effTarget.y - next.vertex.y;
        const fProj = dx * cosA + dy * sinA;
        if (Math.abs(fProj) < 4) {
          degenerate = true;
        } else {
          if (fProj < 0) {
            next.axisAngle = normalizeAngle(ang + Math.PI);
          }
          const f = Math.max(4, Math.abs(fProj));
          next.a = 1 / (4 * f);
          hint = `焦距 p/2 ≈ ${Math.round(f)}`;
        }
      } else if (handleId === 'wing' || handleId === 'wingL') {
        const dx = effTarget.x - next.vertex.x;
        const dy = effTarget.y - next.vertex.y;
        const u = Math.max(10, Math.abs(-dx * sinA + dy * cosA));
        const v = dx * cosA + dy * sinA;
        if (v < 6) {
          degenerate = true;
        } else {
          next.uMax = u;
          if (!shiftKey) {
            next.a = Math.max(1e-5, Math.min(0.4, v / (u * u)));
            hint = '调整开口与宽度';
          } else {
            hint = '锁定焦距延展臂长';
          }
        }
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'hyperbola') {
      const rot = Number(next.rotation) || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      if (handleId === 'center') {
        next.cx = effTarget.x;
        next.cy = effTarget.y;
        hint = '平移中心';
      } else if (handleId === 'vertexA') {
        const dx = effTarget.x - next.cx;
        const dy = effTarget.y - next.cy;
        const u = Math.abs(dx * cosR + dy * sinR);
        if (u < 6) {
          degenerate = true;
        } else {
          next.a = u;
          if (shiftKey) {
            next.b = u;
            hint = '等轴双曲线 (a = b)';
          } else {
            hint = `实半轴 a ≈ ${Math.round(u)}`;
          }
        }
      } else if (handleId === 'asymptoteB') {
        const dx = effTarget.x - next.cx;
        const dy = effTarget.y - next.cy;
        const v = Math.abs(-dx * sinR + dy * cosR);
        if (v < 6) {
          degenerate = true;
        } else {
          next.b = v;
          const slope = (next.b / Math.max(1, next.a)).toFixed(2);
          hint = `渐近线斜率 b/a ≈ ${slope}`;
        }
      } else if (handleId === 'extent') {
        const dx = effTarget.x - next.cx;
        const dy = effTarget.y - next.cy;
        const u = Math.abs(dx * cosR + dy * sinR);
        const v = Math.abs(-dx * sinR + dy * cosR);
        const tu = Math.acosh(Math.max(1, u / Math.max(4, next.a)));
        const tv = Math.asinh(v / Math.max(4, next.b));
        next.tMax = Math.max(0.55, Math.min(2.1, Math.max(tu, tv)));
        hint = '调整两支延伸长度';
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'axes' && next.origin) {
      if (handleId === 'origin') {
        const dx = effTarget.x - next.origin.x;
        const dy = effTarget.y - next.origin.y;
        next.origin = { x: effTarget.x, y: effTarget.y };
        next.minX += dx;
        next.maxX += dx;
        next.minY += dy;
        next.maxY += dy;
        hint = '平移坐标系';
      } else if (handleId === 'scaleUnit') {
        const newUnit = Math.max(14, Math.min(84, Math.round(effTarget.x - next.origin.x)));
        if (newUnit < 14) {
          degenerate = true;
        } else {
          next.unitPx = newUnit;
          hint = `单位刻度 ${newUnit}px`;
        }
      } else if (handleId === 'boundsTL') {
        const newMinX = Math.min(next.origin.x - 24, effTarget.x);
        const newMinY = Math.min(next.origin.y - 40, effTarget.y);
        if (shiftKey) {
          const dxL = next.origin.x - newMinX;
          const dyT = next.origin.y - newMinY;
          next.minX = newMinX;
          next.maxX = next.origin.x + dxL;
          next.minY = newMinY;
          next.maxY = next.origin.y + dyT;
          hint = '对称调整范围';
        } else {
          next.minX = newMinX;
          next.minY = newMinY;
          hint = '调整坐标范围';
        }
      } else if (handleId === 'boundsBR') {
        const newMaxX = Math.max(next.origin.x + 48, effTarget.x);
        const newMaxY = Math.max(next.origin.y + 40, effTarget.y);
        if (shiftKey) {
          // Shift 对称扩张四周范围
          const dxR = newMaxX - next.origin.x;
          const dyB = newMaxY - next.origin.y;
          next.maxX = newMaxX;
          next.minX = next.origin.x - dxR;
          next.maxY = newMaxY;
          next.minY = next.origin.y - dyB;
          hint = '对称调整范围';
        } else {
          next.maxX = newMaxX;
          next.maxY = newMaxY;
          hint = '调整坐标范围';
        }
      }
      recomputeAnchors(next);
      return { shape: next, hint, degenerate };
    }

    if (next.kind === 'inscribedPolygon' && String(handleId).startsWith('v:')) {
      const idx = Number(String(handleId).slice(2));
      if (Number.isInteger(idx) && idx >= 0 && idx < (next.angles || []).length) {
        if (altKey) {
          const radialErr = Math.abs(Math.hypot(targetPt.x - next.cx, targetPt.y - next.cy) - next.r);
          if (radialErr > 12) {
            const unbound = unbindInscribedPolygon(next, { overrideVertexIdx: idx, overridePoint: targetPt });
            if (unbound) {
              return {
                shape: unbound,
                hint: '松手解除圆约束',
                degenerate: false,
                detached: true,
              };
            }
          }
        }
        const rawAng = Math.atan2(targetPt.y - next.cy, targetPt.x - next.cx);
        const snapped = snapInscribedAngle(next.angles, idx, rawAng, { shiftKey });
        next.angles[idx] = snapped.angle;
        const deg = Math.round(((snapped.angle * 180) / Math.PI) % 360);
        hint = snapped.regularHint || `沿圆周 ${deg}°`;
        degenerate = snapped.degenerate;
        recomputeAnchors(next);
      }
      return { shape: next, hint, degenerate };
    }

    if (Array.isArray(next.vertices) && String(handleId).startsWith('v:')) {
      const idx = Number(String(handleId).slice(2));
      if (Number.isInteger(idx) && idx >= 0 && idx < next.vertices.length) {
        next.vertices[idx] = { x: effTarget.x, y: effTarget.y };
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
    if (shape.showAxis) out.showAxis = true;
    if (shape.showFocusDirectrix) out.showFocusDirectrix = true;
    if (shape.showAsymptotes) out.showAsymptotes = true;
    if (shape.showFoci) out.showFoci = true;
    if (shape.showEquation) out.showEquation = true;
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
    if (Number.isFinite(shape.handleAngle) && Math.abs(shape.handleAngle) > 1e-4) out.handleAngle = Math.round(shape.handleAngle * 10000) / 10000;
    if (shape.kind === 'cuboid') {
      out.x = r2(shape.x);
      out.y = r2(shape.y);
      out.w = r2(shape.w);
      out.h = r2(shape.h);
      out.depthX = r2(shape.depthX);
      out.depthY = r2(shape.depthY);
    } else if (shape.kind === 'cylinder') {
      out.height = r2(shape.height);
    } else if (shape.kind === 'cone' && shape.apex) {
      out.apex = [r2(shape.apex.x), r2(shape.apex.y)];
    } else if (shape.kind === 'pyramid' && shape.apex && Array.isArray(shape.base)) {
      out.apex = [r2(shape.apex.x), r2(shape.apex.y)];
      out.base = shape.base.map((p) => [r2(p.x), r2(p.y)]);
    } else if (shape.kind === 'parabola' && shape.vertex) {
      out.vertex = [r2(shape.vertex.x), r2(shape.vertex.y)];
      out.axisAngle = Math.round((Number(shape.axisAngle) || 0) * 10000) / 10000;
      out.a = Math.round((Number(shape.a) || 0.01) * 1000000) / 1000000;
      out.uMax = r2(shape.uMax);
    } else if (shape.kind === 'hyperbola') {
      out.a = r2(shape.a);
      out.b = r2(shape.b);
      out.tMax = Math.round((Number(shape.tMax) || 1.25) * 10000) / 10000;
    } else if (Array.isArray(shape.angles)) {
      out.angles = shape.angles.map((a) => Math.round(Number(a) * 10000) / 10000);
    } else if (Array.isArray(shape.vertices)) {
      out.vertices = shape.vertices.map((p) => [r2(p.x), r2(p.y)]);
    }
    if (Array.isArray(shape.vertexLabels) && shape.vertexLabels.length) {
      out.vertexLabels = shape.vertexLabels.map((lbl) => String(lbl));
    }
    if (shape.rightAngleMark && shape.rightAngleMark.vertex && shape.rightAngleMark.dirA && shape.rightAngleMark.dirB) {
      out.rightAngleMark = {
        v: [r2(shape.rightAngleMark.vertex.x), r2(shape.rightAngleMark.vertex.y)],
        a: [r2(shape.rightAngleMark.dirA.x), r2(shape.rightAngleMark.dirA.y)],
        b: [r2(shape.rightAngleMark.dirB.x), r2(shape.rightAngleMark.dirB.y)],
        s: r2(shape.rightAngleMark.size || 10),
      };
    }
    if (shape.lastCircle && Number.isFinite(shape.lastCircle.cx) && Number.isFinite(shape.lastCircle.r)) {
      out.lastCircle = [r2(shape.lastCircle.cx), r2(shape.lastCircle.cy), r2(shape.lastCircle.r)];
    }
    if (Array.isArray(shape.segments)) {
      if (shape.kind === 'axes') {
        out.axesSegments = shape.segments
          .filter((seg) => seg && typeof seg === 'object' && !Array.isArray(seg) && seg.fromId && seg.toId)
          .map((seg) => ({
            id: String(seg.id || ''),
            fromId: String(seg.fromId),
            toId: String(seg.toId),
            extendLine: Boolean(seg.extendLine),
            dashed: Boolean(seg.dashed),
            color: seg.color ? String(seg.color) : '#157a5e',
          }));
      } else {
        out.segments = shape.segments.map((seg) => seg.map((p) => [r2(p.x), r2(p.y)]));
      }
    }
    if (shape.open) out.open = true;
    if (Number.isFinite(Number(shape.equationLabelDx)) && Number(shape.equationLabelDx) !== 0) {
      out.eqLabelDx = Math.round(Number(shape.equationLabelDx) * 10) / 10;
    }
    if (Number.isFinite(Number(shape.equationLabelDy)) && Number(shape.equationLabelDy) !== 0) {
      out.eqLabelDy = Math.round(Number(shape.equationLabelDy) * 10) / 10;
    }
    if (shape.origin) {
      out.origin = [r2(shape.origin.x), r2(shape.origin.y)];
      out.minX = r2(shape.minX);
      out.maxX = r2(shape.maxX);
      out.minY = r2(shape.minY);
      out.maxY = r2(shape.maxY);
      if (Number.isFinite(Number(shape.unitPx))) out.unitPx = r2(shape.unitPx);
      if (Number.isFinite(Number(shape.stepValue)) && Number(shape.stepValue) !== 1) out.stepValue = Number(shape.stepValue);
      if (shape.scaleMode === 'pi') out.scaleMode = 'pi';
      if (shape.showNumbers === false) out.showNumbers = false;
      else if (shape.showNumbers === true) out.showNumbers = true;
      if (shape.showSubGrid) out.showSubGrid = true;
      if (Array.isArray(shape.points) && shape.points.length) {
        out.points = shape.points.map((p) => ({
          id: String(p.id || ''),
          label: String(p.label || ''),
          gx: Math.round(Number(p.gx) * 10000) / 10000,
          gy: Math.round(Number(p.gy) * 10000) / 10000,
          color: p.color ? String(p.color) : '#157a5e',
        }));
      }
      if (Array.isArray(shape.graphs) && shape.graphs.length) {
        out.graphs = shape.graphs.map((g) => ({
          id: String(g.id || ''),
          expr: String(g.expr || ''),
          latex: g.latex ? String(g.latex) : '',
          color: g.color ? String(g.color) : '#2255cc',
          dashed: Boolean(g.dashed),
          visible: g.visible !== false,
        }));
      }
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
        showAxis: Boolean(data.showAxis),
        showFocusDirectrix: Boolean(data.showFocusDirectrix),
        showAsymptotes: Boolean(data.showAsymptotes),
        showFoci: Boolean(data.showFoci),
        showEquation: Boolean(data.showEquation),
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
      if (Number.isFinite(Number(data.handleAngle))) shape.handleAngle = Number(data.handleAngle);
      if (shape.kind === 'cuboid') {
        shape.x = Number(data.x) || 0;
        shape.y = Number(data.y) || 0;
        shape.w = Number(data.w) || 80;
        shape.h = Number(data.h) || 80;
        shape.depthX = Number(data.depthX) || 28;
        shape.depthY = Number(data.depthY) || -22;
      } else if (shape.kind === 'cylinder') {
        shape.height = Number(data.height) || 96;
      } else if (shape.kind === 'cone' && Array.isArray(data.apex) && data.apex.length === 2) {
        shape.apex = { x: Number(data.apex[0]), y: Number(data.apex[1]) };
      } else if (shape.kind === 'pyramid' && Array.isArray(data.apex) && data.apex.length === 2 && Array.isArray(data.base)) {
        shape.apex = { x: Number(data.apex[0]), y: Number(data.apex[1]) };
        shape.base = data.base
          .filter((p) => Array.isArray(p) && p.length === 2)
          .map((p) => ({ x: Number(p[0]), y: Number(p[1]) }));
      } else if (shape.kind === 'parabola' && Array.isArray(data.vertex) && data.vertex.length === 2) {
        shape.vertex = { x: Number(data.vertex[0]), y: Number(data.vertex[1]) };
        shape.axisAngle = Number(data.axisAngle) || 0;
        shape.a = Math.max(1e-6, Number(data.a) || 0.01);
        shape.uMax = Math.max(8, Number(data.uMax) || 60);
      } else if (shape.kind === 'hyperbola') {
        shape.a = Math.max(4, Number(data.a) || 30);
        shape.b = Math.max(4, Number(data.b) || 30);
        shape.tMax = Math.max(0.45, Math.min(2.2, Number(data.tMax) || 1.25));
      }
      if (Array.isArray(data.angles)) shape.angles = data.angles.map(Number).filter(Number.isFinite);
      if (Array.isArray(data.vertices)) {
        shape.vertices = data.vertices
          .filter((p) => Array.isArray(p) && p.length === 2)
          .map((p) => ({ x: Number(p[0]), y: Number(p[1]) }));
      }
      if (Array.isArray(data.vertexLabels)) {
        shape.vertexLabels = data.vertexLabels.map((lbl) => String(lbl));
      }
      if (data.rightAngleMark && Array.isArray(data.rightAngleMark.v) && Array.isArray(data.rightAngleMark.a) && Array.isArray(data.rightAngleMark.b)) {
        shape.rightAngleMark = {
          vertex: { x: Number(data.rightAngleMark.v[0]), y: Number(data.rightAngleMark.v[1]) },
          dirA: { x: Number(data.rightAngleMark.a[0]), y: Number(data.rightAngleMark.a[1]) },
          dirB: { x: Number(data.rightAngleMark.b[0]), y: Number(data.rightAngleMark.b[1]) },
          size: Number(data.rightAngleMark.s) || 10,
        };
      }
      if (Array.isArray(data.lastCircle) && data.lastCircle.length === 3) {
        shape.lastCircle = {
          cx: Number(data.lastCircle[0]),
          cy: Number(data.lastCircle[1]),
          r: Number(data.lastCircle[2]),
        };
      }
      if (Array.isArray(data.segments)) {
        shape.segments = data.segments
          .filter((seg) => Array.isArray(seg) && seg.length === 2)
          .map((seg) => seg.map((p) => ({ x: Number(p[0]), y: Number(p[1]) })));
      }
      if (data.open) shape.open = true;
      if (Number.isFinite(Number(data.eqLabelDx))) shape.equationLabelDx = Number(data.eqLabelDx);
      else if (Number.isFinite(Number(data.equationLabelDx))) shape.equationLabelDx = Number(data.equationLabelDx);
      if (Number.isFinite(Number(data.eqLabelDy))) shape.equationLabelDy = Number(data.eqLabelDy);
      else if (Number.isFinite(Number(data.equationLabelDy))) shape.equationLabelDy = Number(data.equationLabelDy);
      if (Array.isArray(data.origin) && data.origin.length === 2) {
        shape.origin = { x: Number(data.origin[0]), y: Number(data.origin[1]) };
        shape.minX = Number(data.minX);
        shape.maxX = Number(data.maxX);
        shape.minY = Number(data.minY);
        shape.maxY = Number(data.maxY);
        if (Number.isFinite(Number(data.unitPx))) shape.unitPx = Number(data.unitPx);
        shape.stepValue = (Number.isFinite(Number(data.stepValue)) && Number(data.stepValue) > 0) ? Number(data.stepValue) : 1;
        shape.scaleMode = data.scaleMode === 'pi' ? 'pi' : 'numeric';
        shape.showNumbers = data.showNumbers !== false;
        shape.showSubGrid = Boolean(data.showSubGrid);
        shape.points = Array.isArray(data.points)
          ? data.points
            .filter((p) => p && Number.isFinite(Number(p.gx)) && Number.isFinite(Number(p.gy)))
            .map((p) => ({
              id: String(p.id || `pt_${Math.random().toString(36).slice(2, 7)}`),
              label: String(p.label || ''),
              gx: Number(p.gx),
              gy: Number(p.gy),
              color: p.color ? String(p.color) : '#157a5e',
            }))
          : [];
        shape.segments = Array.isArray(data.axesSegments)
          ? data.axesSegments
            .filter((s) => s && s.fromId && s.toId)
            .map((s) => ({
              id: String(s.id || `seg_${Math.random().toString(36).slice(2, 7)}`),
              fromId: String(s.fromId),
              toId: String(s.toId),
              extendLine: Boolean(s.extendLine),
              dashed: Boolean(s.dashed),
              color: s.color ? String(s.color) : '#157a5e',
            }))
          : [];
        shape.graphs = Array.isArray(data.graphs)
          ? data.graphs
            .filter((g) => g && g.expr)
            .map((g) => ({
              id: String(g.id || `gr_${Math.random().toString(36).slice(2, 7)}`),
              expr: String(g.expr),
              latex: g.latex ? String(g.latex) : '',
              color: g.color ? String(g.color) : '#2255cc',
              dashed: Boolean(g.dashed),
              visible: g.visible !== false,
            }))
          : [];
      }
      return recomputeAnchors(shape);
    } catch (_) {
      return null;
    }
  }

  // =========================== 对象靠近磁吸与滞回拉脱 ===========================

  const SNAP_ANCHOR_LABEL_MAP = Object.freeze({
    origin: '原点',
    center: '圆心/中心',
    vertex: '顶点',
    focus: '焦点',
    midpoint: '中点',
    endpoint: '端点',
    cardinal: '象限点',
    anchor: '锚点',
  });

  const SNAP_ANCHOR_PRIORITY = Object.freeze({
    origin: 0,
    center: 1,
    vertex: 1,
    focus: 1,
    endpoint: 2,
    midpoint: 3,
    cardinal: 3,
    anchor: 4,
  });

  function getShapeAnchorsWithSemantics(shape) {
    if (!shape) return [];
    const anchors = Array.isArray(shape.anchors) && shape.anchors.length
      ? shape.anchors
      : (recomputeAnchors(cloneShape(shape))?.anchors || []);
    return anchors.map((a, idx) => {
      let kind = a.kind || 'anchor';
      if (shape.kind === 'axes' && kind === 'center') kind = 'origin';
      return { x: a.x, y: a.y, kind, idx };
    });
  }

  function getShapeCenterPoint(shape) {
    if (!shape) return null;
    if (shape.kind === 'axes' && shape.origin) return { x: shape.origin.x, y: shape.origin.y };
    if (shape.kind === 'parabola' && shape.vertex) return { x: shape.vertex.x, y: shape.vertex.y };
    if (Number.isFinite(shape.cx) && Number.isFinite(shape.cy)) return { x: shape.cx, y: shape.cy };
    if (shape.center && Number.isFinite(shape.center.x) && Number.isFinite(shape.center.y)) {
      return { x: shape.center.x, y: shape.center.y };
    }
    if ((shape.kind === 'line' || shape.kind === 'arrow') && shape.start && shape.end) {
      return lerpPt(shape.start, shape.end, 0.5);
    }
    if (shape.kind === 'cuboid') {
      return { x: (Number(shape.x) || 0) + (Number(shape.w) || 0) / 2, y: (Number(shape.y) || 0) + (Number(shape.h) || 0) / 2 };
    }
    if (Array.isArray(shape.vertices) && shape.vertices.length) {
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < shape.vertices.length; i += 1) {
        sx += shape.vertices[i].x;
        sy += shape.vertices[i].y;
      }
      return { x: sx / shape.vertices.length, y: sy / shape.vertices.length };
    }
    return null;
  }

  /**
   * 收集图形上可用于相切/落线吸附的直线段（含多边形各边、直角坐标系 x/y 轴）
   */
  function collectShapeLinearSegments(shape) {
    if (!shape) return [];
    const segs = [];
    if ((shape.kind === 'line' || shape.kind === 'arrow') && shape.start && shape.end) {
      segs.push({ a: shape.start, b: shape.end, role: 'edge' });
    } else if (shape.kind === 'axes' && shape.origin && Number.isFinite(shape.minX) && Number.isFinite(shape.maxX)) {
      segs.push({ a: { x: shape.minX, y: shape.origin.y }, b: { x: shape.maxX, y: shape.origin.y }, role: 'axis' });
      segs.push({ a: { x: shape.origin.x, y: shape.minY }, b: { x: shape.origin.x, y: shape.maxY }, role: 'axis' });
    } else if (shape.kind === 'inscribedPolygon' && Array.isArray(shape.angles) && shape.angles.length >= 3) {
      const verts = inscribedPolygonVertices(shape);
      for (let i = 0; i < verts.length; i += 1) {
        segs.push({ a: verts[i], b: verts[(i + 1) % verts.length], role: 'edge' });
      }
    } else if (!shape.open && shape.kind !== 'check' && shape.kind !== 'cross' && Array.isArray(shape.vertices) && shape.vertices.length >= 3) {
      for (let i = 0; i < shape.vertices.length; i += 1) {
        segs.push({ a: shape.vertices[i], b: shape.vertices[(i + 1) % shape.vertices.length], role: 'edge' });
      }
    }
    return segs;
  }

  function projectPointToSegment(pt, a, b, clampToSeg = true) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-9) return { x: a.x, y: a.y, t: 0, dist: dist(pt, a) };
    let t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq;
    if (clampToSeg) t = Math.max(0, Math.min(1, t));
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    return { x: px, y: py, t, dist: Math.hypot(pt.x - px, pt.y - py) };
  }

  /**
   * 计算任意点到目标图形轮廓（边线 / 坐标轴 / 圆周 / 抛物线 / 双曲线 / 圆弧）的最近落点
   */
  function nearestPointOnShapeContour(pt, shape) {
    if (!pt || !shape) return null;
    let best = null;
    const tryHit = (x, y, d, role, label) => {
      if (!Number.isFinite(d)) return;
      if (!best || d < best.dist) {
        best = { x, y, dist: d, role, label };
      }
    };

    const segs = collectShapeLinearSegments(shape);
    for (let i = 0; i < segs.length; i += 1) {
      const proj = projectPointToSegment(pt, segs[i].a, segs[i].b, true);
      tryHit(proj.x, proj.y, proj.dist, segs[i].role, segs[i].role === 'axis' ? '坐标轴' : '边线');
    }

    if (shape.kind === 'circle' && Number.isFinite(shape.cx) && Number.isFinite(shape.cy)) {
      const r = Math.max(2, Number(shape.rx || shape.r) || 0);
      const dx = pt.x - shape.cx;
      const dy = pt.y - shape.cy;
      const dCenter = Math.hypot(dx, dy);
      if (dCenter > 1e-4) {
        tryHit(
          shape.cx + (dx / dCenter) * r,
          shape.cy + (dy / dCenter) * r,
          Math.abs(dCenter - r),
          'circle',
          '圆周',
        );
      }
    } else if (shape.kind === 'arc' && Number.isFinite(shape.cx) && Number.isFinite(shape.cy)) {
      const r = Math.max(2, Number(shape.r) || 0);
      const pts = sampleEllipsePoints(shape.cx, shape.cy, r, r, 0, shape.startAngle, shape.startAngle + shape.sweepAngle, 36);
      for (let i = 1; i < pts.length; i += 1) {
        const proj = projectPointToSegment(pt, pts[i - 1], pts[i], true);
        tryHit(proj.x, proj.y, proj.dist, 'curve', '圆弧');
      }
    } else if (shape.kind === 'ellipse' && Number.isFinite(shape.cx) && Number.isFinite(shape.cy)) {
      const pts = sampleEllipsePoints(shape.cx, shape.cy, shape.rx, shape.ry, shape.rotation || 0, 0, TAU, 48);
      for (let i = 1; i < pts.length; i += 1) {
        const proj = projectPointToSegment(pt, pts[i - 1], pts[i], true);
        tryHit(proj.x, proj.y, proj.dist, 'curve', '椭圆');
      }
    } else if (shape.kind === 'parabola' && shape.vertex) {
      const pts = sampleParabolaPoints(shape, 40);
      for (let i = 1; i < pts.length; i += 1) {
        const proj = projectPointToSegment(pt, pts[i - 1], pts[i], true);
        tryHit(proj.x, proj.y, proj.dist, 'curve', '抛物线');
      }
    } else if (shape.kind === 'hyperbola') {
      const pPos = sampleHyperbolaBranch(shape, 1, 32);
      const pNeg = sampleHyperbolaBranch(shape, -1, 32);
      for (let i = 1; i < pPos.length; i += 1) {
        const proj = projectPointToSegment(pt, pPos[i - 1], pPos[i], true);
        tryHit(proj.x, proj.y, proj.dist, 'curve', '双曲线');
      }
      for (let i = 1; i < pNeg.length; i += 1) {
        const proj = projectPointToSegment(pt, pNeg[i - 1], pNeg[i], true);
        tryHit(proj.x, proj.y, proj.dist, 'curve', '双曲线');
      }
    }
    return best;
  }

  /**
   * 三层几何对象靠近磁吸算法（全画布坐标，阈值由调用方按 px/scale 归一化，缩放无关）：
   *  Layer 1: 关键特征点 ↔ 关键特征点（原点/圆心/顶点/焦点/端点/中点）
   *  Layer 2: 几何相切（圆↔线、圆↔圆外切/内切）与核心特征点落在线/圆/坐标轴/曲线上
   *  Layer 3: 对象中心水平 / 竖直对齐参考线
   */
  function computeObjectSnap(movingShape, rawDx, rawDy, targetShapes, options = {}) {
    if (!movingShape || !Array.isArray(targetShapes) || !targetShapes.length) return null;
    const pointTol = Math.max(2, Number(options.pointTol) || 12);
    const tangentTol = Math.max(2, Number(options.tangentTol) || 10);
    const curveTol = Math.max(2, Number(options.curveTol) || 9);
    const alignTol = Math.max(2, Number(options.alignTol) || 7);
    const allowAlign = options.allowAlign !== false;
    const allowTangent = options.allowTangent !== false;

    const movingAnchors = getShapeAnchorsWithSemantics(movingShape);
    const movingCenter = getShapeCenterPoint(movingShape);

    // ---- Layer 1: 核心关键特征点 ↔ 关键特征点（原点/圆心/顶点/焦点/端点/中点优先；普通象限点让位于几何相切） ----
    let bestCorePoint = null;
    let bestCardinalPoint = null;
    for (let ti = 0; ti < targetShapes.length; ti += 1) {
      const target = targetShapes[ti];
      const tShape = target?.shape || target;
      if (!tShape) continue;
      const tid = target?.id ?? `t${ti}`;
      const tAnchors = getShapeAnchorsWithSemantics(tShape);
      for (let mi = 0; mi < movingAnchors.length; mi += 1) {
        const ma = movingAnchors[mi];
        const mx = ma.x + rawDx;
        const my = ma.y + rawDy;
        for (let ai = 0; ai < tAnchors.length; ai += 1) {
          const ta = tAnchors[ai];
          const d = Math.hypot(ta.x - mx, ta.y - my);
          if (d > pointTol) continue;
          const prio = (SNAP_ANCHOR_PRIORITY[ta.kind] ?? 4) + (SNAP_ANCHOR_PRIORITY[ma.kind] ?? 4);
          const weighted = d + prio * 0.45;
          const name = SNAP_ANCHOR_LABEL_MAP[ta.kind] || '锚点';
          const hit = {
            dx: ta.x - ma.x,
            dy: ta.y - ma.y,
            key: `pt:${tid}:${ta.idx}:${ma.idx}`,
            tier: 'point',
            label: `吸附 · ${name}`,
            snapPoint: { x: ta.x, y: ta.y },
            guides: [],
            dist: d,
            weighted,
          };
          const isCardinalPair = ma.kind === 'cardinal' || ta.kind === 'cardinal';
          if (isCardinalPair) {
            if (!bestCardinalPoint || weighted < bestCardinalPoint.weighted) bestCardinalPoint = hit;
          } else if (!bestCorePoint || weighted < bestCorePoint.weighted) {
            bestCorePoint = hit;
          }
        }
      }
    }
    if (bestCorePoint) return bestCorePoint;

    // ---- Layer 2: 几何相切（圆↔线 / 圆↔圆）与核心点落曲线/坐标轴 ----
    let bestGeom = null;
    const tryGeom = (cand) => {
      if (!cand) return;
      if (!bestGeom || cand.weighted < bestGeom.weighted) bestGeom = cand;
    };

    if (allowTangent) {
      // 2a. 被拖对象是圆：吸附与直线/边线/坐标轴相切，或与另一圆外切/内切
      if (movingShape.kind === 'circle' && Number.isFinite(movingShape.cx) && Number.isFinite(movingShape.cy)) {
        const r1 = Math.max(2, Number(movingShape.rx || movingShape.r) || 0);
        const c1x = movingShape.cx + rawDx;
        const c1y = movingShape.cy + rawDy;
        for (let ti = 0; ti < targetShapes.length; ti += 1) {
          const target = targetShapes[ti];
          const tShape = target?.shape || target;
          if (!tShape) continue;
          const tid = target?.id ?? `t${ti}`;

          // 圆 ↔ 圆 外切 / 内切
          if (tShape.kind === 'circle' && Number.isFinite(tShape.cx) && Number.isFinite(tShape.cy)) {
            const r2 = Math.max(2, Number(tShape.rx || tShape.r) || 0);
            const vx = c1x - tShape.cx;
            const vy = c1y - tShape.cy;
            const dCenters = Math.hypot(vx, vy);
            if (dCenters > 1e-4) {
              const ux = vx / dCenters;
              const uy = vy / dCenters;
              const extTarget = r1 + r2;
              const extErr = Math.abs(dCenters - extTarget);
              if (extErr <= tangentTol) {
                const newCx = tShape.cx + ux * extTarget;
                const newCy = tShape.cy + uy * extTarget;
                tryGeom({
                  dx: newCx - movingShape.cx,
                  dy: newCy - movingShape.cy,
                  key: `tan-cc-ext:${tid}`,
                  tier: 'tangent',
                  label: '吸附 · 外切',
                  snapPoint: { x: tShape.cx + ux * r2, y: tShape.cy + uy * r2 },
                  guides: [{ from: { x: tShape.cx, y: tShape.cy }, to: { x: newCx, y: newCy }, axis: 'tangent' }],
                  dist: extErr,
                  weighted: extErr,
                });
              }
              const intTarget = Math.abs(r1 - r2);
              if (intTarget >= 6) {
                const intErr = Math.abs(dCenters - intTarget);
                if (intErr <= tangentTol) {
                  const newCx = tShape.cx + ux * intTarget;
                  const newCy = tShape.cy + uy * intTarget;
                  const touchSign = r2 >= r1 ? 1 : -1;
                  tryGeom({
                    dx: newCx - movingShape.cx,
                    dy: newCy - movingShape.cy,
                    key: `tan-cc-int:${tid}`,
                    tier: 'tangent',
                    label: '吸附 · 内切',
                    snapPoint: { x: tShape.cx + ux * r2 * touchSign, y: tShape.cy + uy * r2 * touchSign },
                    guides: [{ from: { x: tShape.cx, y: tShape.cy }, to: { x: newCx, y: newCy }, axis: 'tangent' }],
                    dist: intErr,
                    weighted: intErr + 0.5,
                  });
                }
              }
            }
          }

          // 圆 ↔ 直线 / 多边形边 / 坐标轴相切
          const segs = collectShapeLinearSegments(tShape);
          for (let si = 0; si < segs.length; si += 1) {
            const proj = projectPointToSegment({ x: c1x, y: c1y }, segs[si].a, segs[si].b, true);
            const err = Math.abs(proj.dist - r1);
            if (err <= tangentTol && proj.dist > 1e-4) {
              const nx = (c1x - proj.x) / proj.dist;
              const ny = (c1y - proj.y) / proj.dist;
              const newCx = proj.x + nx * r1;
              const newCy = proj.y + ny * r1;
              tryGeom({
                dx: newCx - movingShape.cx,
                dy: newCy - movingShape.cy,
                key: `tan-cl:${tid}:${si}`,
                tier: 'tangent',
                label: segs[si].role === 'axis' ? '吸附 · 切于坐标轴' : '吸附 · 相切',
                snapPoint: { x: proj.x, y: proj.y },
                guides: [{ from: { x: newCx, y: newCy }, to: { x: proj.x, y: proj.y }, axis: 'tangent' }],
                dist: err,
                weighted: err + 0.3,
              });
            }
          }
        }
      }

      // 2b. 被拖对象是直线/箭头：吸附与目标圆相切
      if ((movingShape.kind === 'line' || movingShape.kind === 'arrow') && movingShape.start && movingShape.end) {
        const aMoved = { x: movingShape.start.x + rawDx, y: movingShape.start.y + rawDy };
        const bMoved = { x: movingShape.end.x + rawDx, y: movingShape.end.y + rawDy };
        for (let ti = 0; ti < targetShapes.length; ti += 1) {
          const target = targetShapes[ti];
          const tShape = target?.shape || target;
          if (!tShape || tShape.kind !== 'circle') continue;
          const tid = target?.id ?? `t${ti}`;
          const r = Math.max(2, Number(tShape.rx || tShape.r) || 0);
          const proj = projectPointToSegment({ x: tShape.cx, y: tShape.cy }, aMoved, bMoved, true);
          const err = Math.abs(proj.dist - r);
          if (err <= tangentTol && proj.dist > 1e-4) {
            const nx = (proj.x - tShape.cx) / proj.dist;
            const ny = (proj.y - tShape.cy) / proj.dist;
            const touch = { x: tShape.cx + nx * r, y: tShape.cy + ny * r };
            tryGeom({
              dx: rawDx + (touch.x - proj.x),
              dy: rawDy + (touch.y - proj.y),
              key: `tan-lc:${tid}`,
              tier: 'tangent',
              label: '吸附 · 相切',
              snapPoint: touch,
              guides: [{ from: { x: tShape.cx, y: tShape.cy }, to: touch, axis: 'tangent' }],
              dist: err,
              weighted: err + 0.3,
            });
          }
        }
      }
    }

    // 2c. 核心特征点落在线段 / 坐标轴 / 圆周 / 抛物线 / 双曲线上
    const coreAnchors = movingAnchors.filter((a) => ['origin', 'center', 'vertex', 'focus', 'endpoint'].includes(a.kind));
    for (let ti = 0; ti < targetShapes.length; ti += 1) {
      const target = targetShapes[ti];
      const tShape = target?.shape || target;
      if (!tShape) continue;
      const tid = target?.id ?? `t${ti}`;
      for (let mi = 0; mi < coreAnchors.length; mi += 1) {
        const ma = coreAnchors[mi];
        const pt = { x: ma.x + rawDx, y: ma.y + rawDy };
        const hit = nearestPointOnShapeContour(pt, tShape);
        if (!hit || hit.dist > curveTol) continue;
        tryGeom({
          dx: hit.x - ma.x,
          dy: hit.y - ma.y,
          key: `crv:${tid}:${hit.role}:${ma.idx}`,
          tier: 'curve',
          label: `吸附 · 落在${hit.label}`,
          snapPoint: { x: hit.x, y: hit.y },
          guides: [],
          dist: hit.dist,
          weighted: hit.dist + 1.8,
        });
      }
    }
    // 若存在几何相切则优先于普通象限点；否则在象限点与轮廓落点中择优
    if (bestGeom && bestGeom.tier === 'tangent') return bestGeom;
    if (bestCardinalPoint) return bestCardinalPoint;
    if (bestGeom) return bestGeom;

    // ---- Layer 3: 对象中心水平 / 竖直对齐参考线 ----
    if (allowAlign && movingCenter) {
      const curCx = movingCenter.x + rawDx;
      const curCy = movingCenter.y + rawDy;
      let bestX = null;
      let bestY = null;
      for (let ti = 0; ti < targetShapes.length; ti += 1) {
        const target = targetShapes[ti];
        const tShape = target?.shape || target;
        if (!tShape) continue;
        const tid = target?.id ?? `t${ti}`;
        const tc = getShapeCenterPoint(tShape);
        if (!tc) continue;
        const ex = Math.abs(tc.x - curCx);
        if (ex <= alignTol && (!bestX || ex < bestX.err)) {
          bestX = { tid, err: ex, tc, dx: tc.x - movingCenter.x };
        }
        const ey = Math.abs(tc.y - curCy);
        if (ey <= alignTol && (!bestY || ey < bestY.err)) {
          bestY = { tid, err: ey, tc, dy: tc.y - movingCenter.y };
        }
      }
      if (bestX || bestY) {
        const finalDx = bestX ? bestX.dx : rawDx;
        const finalDy = bestY ? bestY.dy : rawDy;
        const newCenter = { x: movingCenter.x + finalDx, y: movingCenter.y + finalDy };
        const guides = [];
        if (bestX) guides.push({ from: bestX.tc, to: newCenter, axis: 'x' });
        if (bestY) guides.push({ from: bestY.tc, to: newCenter, axis: 'y' });
        const key = `align:${bestX ? bestX.tid : '-'}:${bestY ? bestY.tid : '-'}`;
        const label = bestX && bestY ? '对齐 · 中心' : (bestX ? '对齐 · 竖直中心' : '对齐 · 水平中心');
        return {
          dx: finalDx,
          dy: finalDy,
          key,
          tier: 'align',
          label,
          snapPoint: newCenter,
          guides,
          dist: Math.hypot(bestX ? bestX.err : 0, bestY ? bestY.err : 0),
        };
      }
    }

    return null;
  }

  function formatAxesSnapCoordText(gx, gy, axes) {
    const me = resolveMathEngine();
    const scaleMode = axes?.scaleMode === 'pi' ? 'pi' : 'numeric';
    const xText = me && typeof me.formatCoordNumber === 'function'
      ? me.formatCoordNumber(gx, scaleMode)
      : String(Math.round(gx * 100) / 100);
    const yText = me && typeof me.formatCoordNumber === 'function'
      ? me.formatCoordNumber(gy, 'numeric')
      : String(Math.round(gy * 100) / 100);
    return `(${xText}, ${yText})`;
  }

  /**
   * 计算圆在坐标系中的精确半径表述（支持整点/半整点下的根式精确值，如 r = 5、r = √5）
   */
  function describeCircleRadiusInAxes(circleShape, axesShape, snapMeta = null) {
    if (!circleShape || circleShape.kind !== 'circle' || !axesShape || axesShape.kind !== 'axes' || !axesShape.origin) {
      return null;
    }
    const unitPx = getAxesUnitPx(axesShape);
    const xUnitVal = getAxesXUnitValue(axesShape);
    const yUnitVal = getAxesYUnitValue(axesShape);
    const rPx = Math.max(0, Number(circleShape.rx || circleShape.r) || 0);
    if (!Number.isFinite(rPx) || rPx <= 0 || !Number.isFinite(unitPx) || unitPx <= 0) return null;

    const cMath = axesCanvasToMath(axesShape, circleShape.cx, circleShape.cy);
    const isUniformNumeric = axesShape.scaleMode !== 'pi' && Math.abs(xUnitVal - yUnitVal) < 1e-6;
    const scalePx = unitPx / yUnitVal;
    const numericR = rPx / scalePx;
    const roundedR = Math.round(numericR * 100) / 100;

    let exactText = formatCleanParam(numericR, 2);
    let isExact = false;

    // 当圆心接近整数坐标且吸附点坐标精确已知（或落在整点）时，优先用无理根式给出精确半径
    if (isUniformNumeric && snapMeta && Number.isFinite(snapMeta.gx) && Number.isFinite(snapMeta.gy)) {
      const cxInt = Math.round(cMath.gx);
      const cyInt = Math.round(cMath.gy);
      const centerNearInt = Math.abs(cMath.gx - cxInt) <= 0.04 && Math.abs(cMath.gy - cyInt) <= 0.04;
      const pxInt = Math.round(snapMeta.gx);
      const pyInt = Math.round(snapMeta.gy);
      const ptIsInt = Math.abs(snapMeta.gx - pxInt) <= 1e-3 && Math.abs(snapMeta.gy - pyInt) <= 1e-3;
      const me = resolveMathEngine();
      if (centerNearInt && ptIsInt && me && typeof me.describeTwoPointsGeometry === 'function') {
        const geom = me.describeTwoPointsGeometry({ gx: cxInt, gy: cyInt }, { gx: pxInt, gy: pyInt });
        if (geom && geom.exactDist && geom.exactDist !== '0') {
          exactText = geom.exactDist;
          isExact = true;
        }
      }
    }

    return {
      r: roundedR,
      exactText,
      isExact,
      centerMath: { gx: Math.round(cMath.gx * 100) / 100, gy: Math.round(cMath.gy * 100) / 100 },
      label: `r = ${exactText}`,
    };
  }

  /**
   * 单点吸附（专用于拖拽参数化控制手柄靠近其他对象的特征点、坐标系落点/整点、坐标轴或曲线）
   */
  function computePointSnap(rawPt, targetShapes, options = {}) {
    if (!rawPt || !Array.isArray(targetShapes) || !targetShapes.length) return null;
    const pointTol = Math.max(2, Number(options.pointTol) || 12);
    const curveTol = Math.max(2, Number(options.curveTol) || 9);
    const alignTol = Math.max(2, Number(options.alignTol) || 7);
    const allowAxesGrid = Boolean(options.allowAxesGrid);

    // Layer 1A: 关键锚点 + 坐标系已落点 + 外部传入的坐标系函数特征点（最高优先）
    let bestPt = null;
    const tryBestPoint = (cand) => {
      if (!cand) return;
      if (!bestPt || cand.weighted < bestPt.weighted) bestPt = cand;
    };

    for (let ti = 0; ti < targetShapes.length; ti += 1) {
      const target = targetShapes[ti];
      const tShape = target?.shape || target;
      if (!tShape) continue;
      const tid = target?.id ?? `t${ti}`;

      // 坐标系中已落下的点 A(3, -4)、B(0, 0) 等，优先级与原点同级（确保拖圆半径直接精准落到已知点）
      if (tShape.kind === 'axes' && tShape.origin && Array.isArray(tShape.points) && tShape.points.length) {
        for (let pi = 0; pi < tShape.points.length; pi += 1) {
          const ap = tShape.points[pi];
          if (!ap || !Number.isFinite(ap.gx) || !Number.isFinite(ap.gy)) continue;
          const cp = axesMathToCanvas(tShape, ap.gx, ap.gy);
          const d = Math.hypot(cp.x - rawPt.x, cp.y - rawPt.y);
          if (d > pointTol) continue;
          const coordText = formatAxesSnapCoordText(ap.gx, ap.gy, tShape);
          const ptName = ap.label ? `${ap.label}${coordText}` : coordText;
          tryBestPoint({
            x: cp.x,
            y: cp.y,
            key: `haxpt:${tid}:${ap.id || pi}`,
            tier: 'point',
            label: `吸附 · 点 ${ptName}`,
            snapPoint: { x: cp.x, y: cp.y },
            guides: [],
            dist: d,
            weighted: d - 0.35,
            axesMeta: {
              axesId: tid,
              kind: 'point',
              gx: ap.gx,
              gy: ap.gy,
              label: ap.label || '',
              pointId: ap.id || '',
              axes: tShape,
            },
          });
        }
      }

      const anchors = getShapeAnchorsWithSemantics(tShape);
      for (let ai = 0; ai < anchors.length; ai += 1) {
        const ta = anchors[ai];
        const d = Math.hypot(ta.x - rawPt.x, ta.y - rawPt.y);
        if (d > pointTol) continue;
        const prio = SNAP_ANCHOR_PRIORITY[ta.kind] ?? 4;
        const w = d + prio * 0.4;
        const isAxesOrigin = tShape.kind === 'axes' && ta.kind === 'origin';
        const name = isAxesOrigin ? '原点 O(0, 0)' : (SNAP_ANCHOR_LABEL_MAP[ta.kind] || '锚点');
        tryBestPoint({
          x: ta.x,
          y: ta.y,
          key: `hpt:${tid}:${ta.idx}`,
          tier: 'point',
          label: `吸附 · ${name}`,
          snapPoint: { x: ta.x, y: ta.y },
          guides: [],
          dist: d,
          weighted: w,
          ...(isAxesOrigin ? {
            axesMeta: {
              axesId: tid,
              kind: 'origin',
              gx: 0,
              gy: 0,
              label: 'O',
              axes: tShape,
            },
          } : {}),
        });
      }
    }

    // 外部传入的坐标系函数特征点（交点 / 零点 / 截距 / 极值点）
    if (Array.isArray(options.extraSnapPoints) && options.extraSnapPoints.length) {
      for (let ei = 0; ei < options.extraSnapPoints.length; ei += 1) {
        const ep = options.extraSnapPoints[ei];
        if (!ep || !Number.isFinite(ep.x) || !Number.isFinite(ep.y)) continue;
        const d = Math.hypot(ep.x - rawPt.x, ep.y - rawPt.y);
        if (d > pointTol) continue;
        const prio = Number.isFinite(ep.priority) ? ep.priority : 0.6;
        tryBestPoint({
          x: ep.x,
          y: ep.y,
          key: `hextra:${ep.id || ei}`,
          tier: 'point',
          label: ep.label ? `吸附 · ${ep.label}` : '吸附 · 特征点',
          snapPoint: { x: ep.x, y: ep.y },
          guides: [],
          dist: d,
          weighted: d + prio * 0.4,
          axesMeta: ep.axesMeta || null,
        });
      }
    }
    if (bestPt) return bestPt;

    // Layer 1B: 坐标系整点格点（优先级高于坐标轴线与普通轮廓，方便直接沿轴或网格拉出确定半径的圆）
    if (allowAxesGrid) {
      let bestGrid = null;
      for (let ti = 0; ti < targetShapes.length; ti += 1) {
        const target = targetShapes[ti];
        const tShape = target?.shape || target;
        if (!tShape || tShape.kind !== 'axes' || !tShape.origin) continue;
        const tid = target?.id ?? `t${ti}`;
        if (
          rawPt.x < tShape.minX - pointTol
          || rawPt.x > tShape.maxX + pointTol
          || rawPt.y < tShape.minY - pointTol
          || rawPt.y > tShape.maxY + pointTol
        ) {
          continue;
        }
        const unitPx = getAxesUnitPx(tShape);
        if (!Number.isFinite(unitPx) || unitPx < 8) continue;
        const head = Math.max(9, Math.min(16, Math.min(tShape.maxX - tShape.minX, tShape.maxY - tShape.minY) * 0.08));
        const mathPt = axesCanvasToMath(tShape, rawPt.x, rawPt.y);
        const xUnit = getAxesXUnitValue(tShape);
        const yUnit = getAxesYUnitValue(tShape);
        const ix = Math.round(mathPt.gx / xUnit);
        const iy = Math.round(mathPt.gy / yUnit);
        const gx = ix * xUnit;
        const gy = iy * yUnit;
        const gCanvas = axesMathToCanvas(tShape, gx, gy);
        const inSafeInner = gCanvas.x >= tShape.minX + 4
          && gCanvas.x <= tShape.maxX - head * 1.1
          && gCanvas.y >= tShape.minY + head * 1.1
          && gCanvas.y <= tShape.maxY - 4;
        if (!inSafeInner) continue;
        const gridTol = Math.min(pointTol, Math.max(5.5, unitPx * 0.44));
        const d = Math.hypot(gCanvas.x - rawPt.x, gCanvas.y - rawPt.y);
        if (d > gridTol) continue;
        if (!bestGrid || d < bestGrid.dist) {
          const guides = [];
          if (ix !== 0 && iy !== 0) {
            guides.push({ from: gCanvas, to: { x: gCanvas.x, y: tShape.origin.y }, axis: 'y' });
            guides.push({ from: gCanvas, to: { x: tShape.origin.x, y: gCanvas.y }, axis: 'x' });
          }
          const coordText = formatAxesSnapCoordText(gx, gy, tShape);
          bestGrid = {
            x: gCanvas.x,
            y: gCanvas.y,
            key: `haxgrid:${tid}:${ix}:${iy}`,
            tier: 'point',
            label: `吸附 · 整点 ${coordText}`,
            snapPoint: { x: gCanvas.x, y: gCanvas.y },
            guides,
            dist: d,
            // 整点释放圈按格距收紧，相邻整点切换时顺滑不粘手
            releaseTol: Math.max(gridTol * 1.18, Math.min(pointTol * 1.5, unitPx * 0.56)),
            axesMeta: {
              axesId: tid,
              kind: 'grid',
              ix,
              iy,
              gx,
              gy,
              axes: tShape,
            },
          };
        }
      }
      if (bestGrid) return bestGrid;
    }

    // Layer 2: 目标轮廓 / 坐标轴 / 圆周 / 曲线
    let bestCrv = null;
    for (let ti = 0; ti < targetShapes.length; ti += 1) {
      const target = targetShapes[ti];
      const tShape = target?.shape || target;
      if (!tShape) continue;
      const tid = target?.id ?? `t${ti}`;
      const hit = nearestPointOnShapeContour(rawPt, tShape);
      if (!hit || hit.dist > curveTol) continue;
      if (!bestCrv || hit.dist < bestCrv.dist) {
        bestCrv = {
          x: hit.x,
          y: hit.y,
          key: `hcrv:${tid}:${hit.role}`,
          tier: 'curve',
          label: `吸附 · 落在${hit.label}`,
          snapPoint: { x: hit.x, y: hit.y },
          guides: [],
          dist: hit.dist,
        };
      }
    }
    if (bestCrv) return bestCrv;

    // Layer 3: 与其他对象中心水平/竖直对齐
    if (options.allowAlign !== false) {
      let bx = null;
      let by = null;
      for (let ti = 0; ti < targetShapes.length; ti += 1) {
        const target = targetShapes[ti];
        const tShape = target?.shape || target;
        if (!tShape) continue;
        const tid = target?.id ?? `t${ti}`;
        const tc = getShapeCenterPoint(tShape);
        if (!tc) continue;
        const ex = Math.abs(tc.x - rawPt.x);
        if (ex <= alignTol && (!bx || ex < bx.err)) bx = { tid, err: ex, tc };
        const ey = Math.abs(tc.y - rawPt.y);
        if (ey <= alignTol && (!by || ey < by.err)) by = { tid, err: ey, tc };
      }
      if (bx || by) {
        const x = bx ? bx.tc.x : rawPt.x;
        const y = by ? by.tc.y : rawPt.y;
        const guides = [];
        if (bx) guides.push({ from: bx.tc, to: { x, y }, axis: 'x' });
        if (by) guides.push({ from: by.tc, to: { x, y }, axis: 'y' });
        return {
          x,
          y,
          key: `halign:${bx ? bx.tid : '-'}:${by ? by.tid : '-'}`,
          tier: 'align',
          label: bx && by ? '对齐 · 中心' : (bx ? '对齐 · 竖直' : '对齐 · 水平'),
          snapPoint: { x, y },
          guides,
          dist: Math.hypot(bx ? bx.err : 0, by ? by.err : 0),
        };
      }
    }
    return null;
  }

  /**
   * 对象拖动滞回磁吸状态机：
   *  - 进入阈值（默认 12）：靠近立即精准吸附；
   *  - 保持与拉脱（默认 22）：吸附后轻抖稳住不掉，继续用力拖过释放圈瞬间顺滑拉脱；
   *  - 起步脱磁（默认 14）：若拖动前两对象本就贴合在一起，降低初次拉脱阈值避免粘手；
   *  - 防抖冷却：刚拉脱的目标必须拖离释放圈外才允许再次回吸，杜绝边界震荡。
   */
  function resolveSnapWithHysteresis(snapState, rawDx, rawDy, movingShape, targetShapes, options = {}) {
    const prev = snapState && typeof snapState === 'object' ? snapState : {};
    const enabled = options.enabled !== false && !options.altKey;
    if (!enabled || !movingShape || !Array.isArray(targetShapes) || !targetShapes.length) {
      return {
        dx: rawDx,
        dy: rawDy,
        snapped: false,
        snap: null,
        nextState: { lock: null, cooldownKey: null, cooldownOrigin: null },
      };
    }

    const enterTol = Math.max(2, Number(options.pointTol) || 12);
    const releaseTol = Math.max(enterTol * 1.45, Number(options.releaseTol) || enterTol * 1.85);
    const initialReleaseTol = Math.max(enterTol * 1.05, Number(options.initialReleaseTol) || enterTol * 1.2);

    let lock = prev.lock || null;
    let cooldownKey = prev.cooldownKey || null;
    let cooldownOrigin = prev.cooldownOrigin || null;

    // 1. 当前处于吸附锁定态：判断是否仍在磁吸缓冲带内，或已用力拉脱
    if (lock) {
      const effRelease = lock.startedAttached ? initialReleaseTol : releaseTol;
      // 滑轨式滞回：对于沿轮廓/坐标轴落点（curve）或沿切线滑动（tangent），沿轨道方向自由丝滑滑动，仅对法向拉偏施放滞回释放圈
      if (lock.tier === 'curve' || lock.tier === 'tangent') {
        const reEval = computeObjectSnap(movingShape, rawDx, rawDy, targetShapes, {
          ...options,
          pointTol: 0.001,
          tangentTol: effRelease,
          curveTol: effRelease,
          allowAlign: false,
        });
        if (reEval && reEval.key === lock.key) {
          const offRail = Math.hypot(rawDx - reEval.dx, rawDy - reEval.dy);
          if (offRail <= effRelease) {
            const updated = { ...reEval, startedAttached: lock.startedAttached };
            return {
              dx: updated.dx,
              dy: updated.dy,
              snapped: true,
              snap: updated,
              nextState: { lock: updated, cooldownKey: null, cooldownOrigin: null },
            };
          }
        }
        // 已沿法向拉离当前轨道，进入短防抖冷却
        cooldownKey = lock.key;
        cooldownOrigin = { dx: lock.dx, dy: lock.dy };
        lock = null;
      } else {
        const pullDist = Math.hypot(rawDx - lock.dx, rawDy - lock.dy);
        if (pullDist <= effRelease) {
          // 对齐类单轴吸附：未锁定的另一轴继续自由跟随指针，手感自然
          let outDx = lock.dx;
          let outDy = lock.dy;
          let outSnap = lock;
          if (lock.tier === 'align' && Array.isArray(lock.guides) && lock.guides.length === 1) {
            const axis = lock.guides[0].axis;
            const movingCenter = getShapeCenterPoint(movingShape);
            if (axis === 'x') {
              outDy = rawDy;
              const perpDist = Math.abs(rawDx - lock.dx);
              if (perpDist > effRelease) {
                lock = null;
              } else if (movingCenter) {
                const nc = { x: movingCenter.x + outDx, y: movingCenter.y + outDy };
                outSnap = { ...lock, dy: outDy, snapPoint: nc, guides: [{ ...lock.guides[0], to: nc }] };
              }
            } else if (axis === 'y') {
              outDx = rawDx;
              const perpDist = Math.abs(rawDy - lock.dy);
              if (perpDist > effRelease) {
                lock = null;
              } else if (movingCenter) {
                const nc = { x: movingCenter.x + outDx, y: movingCenter.y + outDy };
                outSnap = { ...lock, dx: outDx, snapPoint: nc, guides: [{ ...lock.guides[0], to: nc }] };
              }
            }
          }
          if (lock) {
            return {
              dx: outDx,
              dy: outDy,
              snapped: true,
              snap: outSnap,
              nextState: { lock: outSnap, cooldownKey: null, cooldownOrigin: null },
            };
          }
        }
        // 超过释放阈值：瞬间顺滑拉脱，进入短防抖冷却避免在边界鬼畜回弹
        cooldownKey = prev.lock.key;
        cooldownOrigin = { dx: prev.lock.dx, dy: prev.lock.dy };
        lock = null;
      }
    }

    // 2. 若在冷却中，必须先远离上次拉脱点超过释放圈 1.15 倍才解除同目标冷却
    if (cooldownKey && cooldownOrigin) {
      if (Math.hypot(rawDx - cooldownOrigin.dx, rawDy - cooldownOrigin.dy) > releaseTol * 1.15) {
        cooldownKey = null;
        cooldownOrigin = null;
      }
    }

    // 3. 正常探测附近吸附目标
    const cand = computeObjectSnap(movingShape, rawDx, rawDy, targetShapes, options);
    if (cand && cand.key !== cooldownKey) {
      const startedAttached = Boolean(options.isInitialMove) && Math.hypot(cand.dx, cand.dy) <= 2.5;
      const locked = { ...cand, startedAttached };
      return {
        dx: locked.dx,
        dy: locked.dy,
        snapped: true,
        snap: locked,
        nextState: { lock: locked, cooldownKey: null, cooldownOrigin: null },
      };
    }

    return {
      dx: rawDx,
      dy: rawDy,
      snapped: false,
      snap: null,
      nextState: { lock: null, cooldownKey, cooldownOrigin },
    };
  }

  /**
   * 参数化手柄单点滞回吸附状态机
   */
  function resolvePointSnapWithHysteresis(snapState, rawPt, targetShapes, options = {}) {
    const prev = snapState && typeof snapState === 'object' ? snapState : {};
    const enabled = options.enabled !== false && !options.altKey;
    if (!enabled || !rawPt || !Array.isArray(targetShapes) || !targetShapes.length) {
      return {
        pt: rawPt,
        snapped: false,
        snap: null,
        nextState: { lock: null, cooldownKey: null, cooldownOrigin: null },
      };
    }

    const enterTol = Math.max(2, Number(options.pointTol) || 12);
    const releaseTol = Math.max(enterTol * 1.4, Number(options.releaseTol) || enterTol * 1.75);
    let lock = prev.lock || null;
    let cooldownKey = prev.cooldownKey || null;
    let cooldownOrigin = prev.cooldownOrigin || null;

    if (lock) {
      if (lock.tier === 'curve') {
        // 沿坐标轴/曲线滑轨滑动时，若进入更高优先级的已落点或坐标系整点范围内，立即升级吸附到该点
        const upgradePt = computePointSnap(rawPt, targetShapes, {
          ...options,
          curveTol: 0.001,
          allowAlign: false,
        });
        if (upgradePt && upgradePt.tier === 'point' && upgradePt.key !== cooldownKey) {
          return {
            pt: { x: upgradePt.x, y: upgradePt.y },
            snapped: true,
            snap: upgradePt,
            nextState: { lock: upgradePt, cooldownKey: null, cooldownOrigin: null },
          };
        }
        const reEval = computePointSnap(rawPt, targetShapes, {
          ...options,
          pointTol: 0.001,
          allowAxesGrid: false,
          extraSnapPoints: [],
          curveTol: releaseTol,
          allowAlign: false,
        });
        if (reEval && reEval.key === lock.key && Math.hypot(rawPt.x - reEval.x, rawPt.y - reEval.y) <= releaseTol) {
          return {
            pt: { x: reEval.x, y: reEval.y },
            snapped: true,
            snap: reEval,
            nextState: { lock: reEval, cooldownKey: null, cooldownOrigin: null },
          };
        }
        cooldownKey = lock.key;
        cooldownOrigin = { x: lock.x, y: lock.y };
        lock = null;
      } else {
        const effReleaseTol = Number.isFinite(lock.releaseTol) ? Math.min(releaseTol, lock.releaseTol) : releaseTol;
        const pullDist = Math.hypot(rawPt.x - lock.x, rawPt.y - lock.y);
        if (pullDist <= effReleaseTol) {
          return {
            pt: { x: lock.x, y: lock.y },
            snapped: true,
            snap: lock,
            nextState: { lock, cooldownKey: null, cooldownOrigin: null },
          };
        }
        cooldownKey = lock.key;
        cooldownOrigin = { x: lock.x, y: lock.y };
        lock = null;
      }
    }

    if (cooldownKey && cooldownOrigin) {
      if (Math.hypot(rawPt.x - cooldownOrigin.x, rawPt.y - cooldownOrigin.y) > releaseTol * 1.15) {
        cooldownKey = null;
        cooldownOrigin = null;
      }
    }

    const cand = computePointSnap(rawPt, targetShapes, options);
    if (cand && cand.key !== cooldownKey) {
      return {
        pt: { x: cand.x, y: cand.y },
        snapped: true,
        snap: cand,
        nextState: { lock: cand, cooldownKey: null, cooldownOrigin: null },
      };
    }

    return {
      pt: rawPt,
      snapped: false,
      snap: null,
      nextState: { lock: null, cooldownKey, cooldownOrigin },
    };
  }

  // =========================== 圆锥曲线 ↔ 坐标系双向方程与参数引擎 ===========================

  /**
   * 安全解析正数参数输入（支持数字、分数 3/2、根式 √3 / sqrt(3) / 2√2 等，禁止 eval）
   */
  function parsePositiveParamExpr(raw, { allowZero = false, allowNegative = false } = {}) {
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) return NaN;
      if (!allowNegative && raw < 0) return NaN;
      if (!allowZero && raw === 0) return NaN;
      return raw;
    }
    const txt = String(raw ?? '').trim();
    if (!txt) return NaN;
    const direct = Number(txt);
    if (Number.isFinite(direct)) {
      if (!allowNegative && direct < 0) return NaN;
      if (!allowZero && direct === 0) return NaN;
      return direct;
    }
    const me = resolveMathEngine();
    if (!me || typeof me.parseMathEquation !== 'function') return NaN;
    const parsed = me.parseMathEquation(`y = ${txt}`);
    if (!parsed?.ok || typeof parsed.evalY !== 'function') return NaN;
    const val = parsed.evalY(0);
    if (!Number.isFinite(val)) return NaN;
    if (!allowNegative && val < 0) return NaN;
    if (!allowZero && Math.abs(val) < 1e-6) return NaN;
    return val;
  }

  /**
   * 查找包含当前圆锥曲线中心/顶点的最近坐标系
   */
  function findHostAxesForShape(shape, axesList) {
    if (!shape || !Array.isArray(axesList) || !axesList.length) return null;
    let refPt = null;
    if ((shape.kind === 'hyperbola' || shape.kind === 'circle' || shape.kind === 'ellipse')
      && Number.isFinite(shape.cx) && Number.isFinite(shape.cy)) {
      refPt = { x: shape.cx, y: shape.cy };
    } else if (shape.kind === 'parabola' && shape.vertex && Number.isFinite(shape.vertex.x) && Number.isFinite(shape.vertex.y)) {
      refPt = { x: shape.vertex.x, y: shape.vertex.y };
    }
    if (!refPt) return null;

    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < axesList.length; i += 1) {
      const ax = axesList[i];
      if (!ax || ax.kind !== 'axes' || !ax.origin) continue;
      const pad = 20;
      if (refPt.x < ax.minX - pad || refPt.x > ax.maxX + pad || refPt.y < ax.minY - pad || refPt.y > ax.maxY + pad) {
        continue;
      }
      const dOrigin = Math.hypot(refPt.x - ax.origin.x, refPt.y - ax.origin.y);
      const area = Math.max(1, (ax.maxX - ax.minX) * (ax.maxY - ax.minY));
      const score = dOrigin * 2 + Math.sqrt(area) * 0.1;
      if (score < bestScore) {
        bestScore = score;
        best = ax;
      }
    }
    if (!best) return null;
    const unitPx = getAxesUnitPx(best);
    const originDist = Math.hypot(refPt.x - best.origin.x, refPt.y - best.origin.y);
    return {
      axes: best,
      isOriginAligned: originDist <= Math.max(8, unitPx * 0.25),
      originDist,
    };
  }



  function extractDataWbShapeFromLoadSaveData(loadSaveData) {
    if (!loadSaveData || typeof loadSaveData !== 'object') return '';
    const attrs = loadSaveData.svgAttrs;
    if (!Array.isArray(attrs)) return '';
    for (let i = attrs.length - 1; i >= 0; i -= 1) {
      const pair = attrs[i];
      if (Array.isArray(pair) && pair[0] === 'data-wb-shape' && pair[1]) return String(pair[1]);
    }
    return '';
  }

  function decodeXmlEntities(str) {
    return String(str || '')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function extractDataWbShapeFromSvgMarkup(markup) {
    if (!markup || typeof markup !== 'string') return '';
    const m = markup.match(/data-wb-shape="([^"]*)"/);
    if (m) return decodeXmlEntities(m[1]);
    const m2 = markup.match(/data-wb-shape='([^']*)'/);
    return m2 ? decodeXmlEntities(m2[1]) : '';
  }

  function rectsOverlapArea(a, b) {
    const x0 = Math.max(a.x, b.x);
    const x1 = Math.min(a.x + a.w, b.x + b.w);
    const y0 = Math.max(a.y, b.y);
    const y1 = Math.min(a.y + a.h, b.y + b.h);
    if (x1 <= x0 || y1 <= y0) return 0;
    return (x1 - x0) * (y1 - y0);
  }

  function clampLabelRectToBounds(x, y, w, h, bounds) {
    if (!bounds) return { x, y, w, h };
    const minX = Number.isFinite(bounds.minX) ? bounds.minX : 8;
    const minY = Number.isFinite(bounds.minY) ? bounds.minY : 8;
    const maxX = Math.max(minX, Number.isFinite(bounds.maxX) ? bounds.maxX : (minX + w)) - w;
    const maxY = Math.max(minY, Number.isFinite(bounds.maxY) ? bounds.maxY : (minY + h)) - h;
    return { x: Math.min(maxX, Math.max(minX, x)), y: Math.min(maxY, Math.max(minY, y)), w, h };
  }

  /**
   * 选择方程标签框位置：用户拖过则尊重 userOffset；否则在候选位中挑遮挡最小、最靠近默认锚点的位置。
   */
  function chooseEquationLabelRect(anchorOut, tw, th, bounds, obstacles = [], userOffset = null) {
    const s = Number(bounds?.scale) || 1;
    const baseX = anchorOut.x - tw / 2;
    const baseY = anchorOut.y - th;
    const hasUserOffset = userOffset && (Math.abs(Number(userOffset.dx) || 0) > 0.001 || Math.abs(Number(userOffset.dy) || 0) > 0.001);
    if (hasUserOffset) {
      const baseClamped = clampLabelRectToBounds(baseX, baseY, tw, th, bounds);
      return clampLabelRectToBounds(baseClamped.x + Number(userOffset.dx || 0), baseClamped.y + Number(userOffset.dy || 0), tw, th, bounds);
    }
    const off = (dx, dy) => ({ x: baseX + dx, y: baseY + dy });
    const candidates = [
      off(0, 0),
      off(tw * 0.3, 0),
      off(-tw * 0.3, 0),
      off(tw * 0.55 + 16 * s, th * 0.5),
      off(-tw * 0.55 - 16 * s, th * 0.5),
      off(0, th + 14 * s),
      off(tw * 0.45, -th - 8 * s),
      off(-tw - 14 * s, -th - 8 * s),
    ];
    let best = null;
    let bestScore = Infinity;
    for (const c of candidates) {
      const clamped = clampLabelRectToBounds(c.x, c.y, tw, th, bounds);
      // 被 clamp 拉回也要算惩罚，鼓励优先选不压到边界外内容的原位置
      const pushBack = Math.hypot(clamped.x - c.x, clamped.y - c.y);
      let overlap = 0;
      for (const ob of obstacles) overlap += rectsOverlapArea(clamped, ob);
      const distFromBase = Math.hypot(clamped.x - baseX, clamped.y - baseY);
      const score = overlap * 1000 + pushBack * pushBack * 6 + distFromBase * 0.35;
      if (score < bestScore) {
        bestScore = score;
        best = clamped;
      }
    }
    return best || clampLabelRectToBounds(baseX, baseY, tw, th, bounds);
  }

  /**
   * 计算所有「持久教学标注」的绘制图元（轴刻度数字、x/y/O、落点标签、圆锥曲线方程标签）。
   * 纯函数、不含任何瞬时交互层（激光轨迹、聚光灯、悬停提示、橡皮筋预览），屏幕与导出/回放共用。
   */
  function computeBoardAnnotationPrimitives({
    axes = [],
    conics = [],
    bounds = { minX: 8, minY: 8, maxX: 1000, maxY: 700 },
    fontScale = 1,
    toOut = (p) => p,
    formatTickNumber = null,
    formatPointLabel = null,
    measurePlainText = null,
    rasterSizeOfLatex = null,
    fitToBounds = true,
    visibleBounds = null,
  } = {}) {
    const primitives = [];
    const s = Math.max(0.3, Number(fontScale) || 1);
    const obstacles = [];
    const fmtTick = typeof formatTickNumber === 'function'
      ? formatTickNumber
      : (val) => String(Math.round(val * 100) / 100);
    const fmtPt = typeof formatPointLabel === 'function'
      ? formatPointLabel
      : (pt) => (pt.label || '') + '(' + pt.gx + ', ' + pt.gy + ')';

    for (const item of axes) {
      const sh = item?.shape;
      if (!sh || sh.kind !== 'axes' || !sh.origin) continue;
      const oOut = toOut(sh.origin);
      const xEndOut = toOut({ x: sh.maxX, y: sh.origin.y });
      const yEndOut = toOut({ x: sh.origin.x, y: sh.minY });
      const xMinOut = toOut({ x: sh.minX, y: sh.origin.y });
      const yMaxOut = toOut({ x: sh.origin.x, y: sh.maxY });
      const unitPx = getAxesUnitPx(sh);
      const unitOut = Math.hypot(xEndOut.x - oOut.x, xEndOut.y - oOut.y);
      const unitScreen = unitOut;

      // 轴线条与刻度数字占用带作为方程标签的避障区（不覆盖坐标轴线、箭头和 y/x 标号）
      const bandY = {
        x: oOut.x - 22 * s,
        y: Math.min(oOut.y, yEndOut.y, yMaxOut.y) - 28 * s,
        w: 44 * s,
        h: Math.abs(yMaxOut.y - yEndOut.y) + 52 * s,
      };
      const bandX = {
        x: Math.min(oOut.x, xMinOut.x, xEndOut.x) - 24 * s,
        y: oOut.y - 14 * s,
        w: Math.abs(xEndOut.x - xMinOut.x) + 48 * s,
        h: 40 * s,
      };
      obstacles.push(bandY, bandX);

      if (sh.showNumbers === false) continue;
      const px = (n) => Math.max(1, n * s);
      primitives.push({ type: 'text', x: xEndOut.x - 4 * s, y: xEndOut.y + 13 * s, text: 'x', font: 'italic 600 ' + px(13).toFixed(1) + 'px "Cambria Math", "Times New Roman", serif', align: 'center', color: '#1e293b', halo: true });
      primitives.push({ type: 'text', x: yEndOut.x + 12 * s, y: yEndOut.y + 4 * s, text: 'y', font: 'italic 600 ' + px(13).toFixed(1) + 'px "Cambria Math", "Times New Roman", serif', align: 'center', color: '#1e293b', halo: true });
      primitives.push({ type: 'text', x: oOut.x - 10 * s, y: oOut.y + 12 * s, text: 'O', font: 'italic 600 ' + px(12).toFixed(1) + 'px "Cambria Math", "Times New Roman", serif', align: 'center', color: '#334155', halo: true });

      if (unitScreen >= 14) {
        const isPi = sh.scaleMode === 'pi';
        const xStride = isPi ? (unitScreen >= 40 ? 1 : 2) : (unitScreen >= 28 ? 1 : (unitScreen >= 18 ? 2 : 5));
        const yStride = unitScreen >= 26 ? 1 : (unitScreen >= 17 ? 2 : 5);
        const numFont = '500 ' + px(10.5).toFixed(1) + 'px ui-sans-serif, system-ui, sans-serif';
        const xUnitVal = getAxesXUnitValue(sh);
        const yUnitVal = getAxesYUnitValue(sh);
        const headC = Math.max(9, Math.min(16, Math.min(sh.maxX - sh.minX, sh.maxY - sh.minY) * 0.08));
        for (let k = 1; sh.origin.x + k * unitPx < sh.maxX - headC * 1.4; k += 1) {
          if (k % xStride !== 0) continue;
          const sp = toOut({ x: sh.origin.x + k * unitPx, y: sh.origin.y });
          primitives.push({ type: 'text', x: sp.x, y: sp.y + 13 * s, text: fmtTick(k * xUnitVal, isPi ? 'pi' : 'numeric'), font: numFont, align: 'center', color: '#475569', halo: true });
        }
        for (let k = 1; sh.origin.x - k * unitPx > sh.minX + 10; k += 1) {
          if (k % xStride !== 0) continue;
          const sp = toOut({ x: sh.origin.x - k * unitPx, y: sh.origin.y });
          primitives.push({ type: 'text', x: sp.x, y: sp.y + 13 * s, text: fmtTick(-k * xUnitVal, isPi ? 'pi' : 'numeric'), font: numFont, align: 'center', color: '#475569', halo: true });
        }
        for (let k = 1; sh.origin.y - k * unitPx > sh.minY + headC * 1.4; k += 1) {
          if (k % yStride !== 0) continue;
          const sp = toOut({ x: sh.origin.x, y: sh.origin.y - k * unitPx });
          primitives.push({ type: 'text', x: sp.x - 10 * s, y: sp.y, text: fmtTick(k * yUnitVal, 'numeric'), font: numFont, align: 'right', color: '#475569', halo: true });
        }
        for (let k = 1; sh.origin.y + k * unitPx < sh.maxY - 10; k += 1) {
          if (k % yStride !== 0) continue;
          const sp = toOut({ x: sh.origin.x, y: sh.origin.y + k * unitPx });
          primitives.push({ type: 'text', x: sp.x - 10 * s, y: sp.y, text: fmtTick(-k * yUnitVal, 'numeric'), font: numFont, align: 'right', color: '#475569', halo: true });
        }
      }

      const pts = Array.isArray(sh.points) ? sh.points : [];
      for (const pt of pts) {
        if (!pt || !Number.isFinite(pt.gx) || !Number.isFinite(pt.gy)) continue;
        const cp = axesMathToCanvas(sh, pt.gx, pt.gy);
        const sp = toOut(cp);
        primitives.push({
          type: 'text',
          x: sp.x + 8 * s,
          y: sp.y - 11 * s,
          text: fmtPt(pt, sh),
          font: '600 ' + px(11.5).toFixed(1) + 'px ui-sans-serif, system-ui, sans-serif',
          align: 'left',
          color: '#0f172a',
          halo: true,
        });
      }
    }

    // 方程标签按稳定顺序（key 字典序）排布，避免相邻帧互相抢位闪烁
    const sortedConics = conics.slice().sort((a, b) => String(a.key || '').localeCompare(String(b.key || '')));
    for (const item of sortedConics) {
      const infoEq = item?.info;
      if (!infoEq || !infoEq.linkedToAxes || !infoEq.latex) continue;
      const anchorC = computeConicEquationAnchorCanvas(item.shape);
      if (!anchorC) continue;
      const anchorOut = toOut(anchorC);
      const raster = typeof rasterSizeOfLatex === 'function' ? rasterSizeOfLatex(infoEq.latex) : null;
      const padX = 8 * s, padY = 5 * s;
      let tw, th;
      if (raster && raster.cssW > 0 && raster.cssH > 0) {
        tw = raster.cssW * s + padX * 2;
        th = raster.cssH * s + padY * 2;
      } else {
        const measured = typeof measurePlainText === 'function' ? measurePlainText(infoEq.plainText) : 0;
        tw = (measured > 0 ? measured : String(infoEq.plainText).length * 7.4) + padX * 2 + 2 * s;
        th = 26 * s;
      }
      const defaultClamped = clampLabelRectToBounds(anchorOut.x - tw / 2, anchorOut.y - th, tw, th, fitToBounds ? bounds : null);
      const userOff = item.previewOffset || item.userOffset || null;
      const rect = fitToBounds
        ? chooseEquationLabelRect(anchorOut, tw, th, { ...bounds, scale: s }, obstacles, userOff)
        : chooseEquationLabelRect(anchorOut, tw, th, null, obstacles, userOff);
      if (!fitToBounds && visibleBounds) {
        const inter = rectsOverlapArea(rect, { x: visibleBounds.minX, y: visibleBounds.minY, w: visibleBounds.maxX - visibleBounds.minX, h: visibleBounds.maxY - visibleBounds.minY });
        if (!(inter >= rect.w * rect.h * 0.12)) continue;
      }
      obstacles.push({ x: rect.x, y: rect.y, w: rect.w, h: rect.h });
      primitives.push({
        type: 'label',
        key: String(item.key || ''),
        x: rect.x, y: rect.y, w: rect.w, h: rect.h,
        defaultX: defaultClamped.x, defaultY: defaultClamped.y,
        padX, padY,
        fontScale: s,
        latex: infoEq.latex,
        plainText: infoEq.plainText,
        activeDrag: Boolean(item.activeDrag),
      });
    }
    return primitives;
  }

  function computeConicEquationAnchorCanvas(evalSh) {
    if (!evalSh) return null;
    if (evalSh.kind === 'hyperbola') {
      const tm = Math.min(Number(evalSh.tMax) || 1.2, 1.05);
      const topOffset = evalSh.b * Math.sinh(tm);
      const rightOffset = evalSh.a * Math.cosh(tm) * 0.5;
      const lx = rightOffset, ly = -(topOffset + 12);
      const rot = Number(evalSh.rotation) || 0;
      return { x: evalSh.cx + lx * Math.cos(rot) - ly * Math.sin(rot), y: evalSh.cy + lx * Math.sin(rot) + ly * Math.cos(rot) };
    }
    if (evalSh.kind === 'parabola' && evalSh.vertex) {
      const uMax = Number(evalSh.uMax) || 60;
      const pL = parabolaPointAt(evalSh, -uMax);
      const pR = parabolaPointAt(evalSh, uMax);
      const minY = Math.min(evalSh.vertex.y, pL.y, pR.y);
      const maxX = Math.max(evalSh.vertex.x, pL.x, pR.x);
      const minX = Math.min(evalSh.vertex.x, pL.x, pR.x);
      return { x: minX + (maxX - minX) * 0.72, y: minY - 12 };
    }
    if (evalSh.kind === 'circle') {
      const rr = Number(evalSh.r) || Number(evalSh.rx) || 40;
      return { x: evalSh.cx + rr * 0.65, y: evalSh.cy - rr * 0.85 - 10 };
    }
    if (evalSh.kind === 'ellipse') {
      const rx = Number(evalSh.rx) || 50, ry = Number(evalSh.ry) || 35;
      const lx = rx * 0.65, ly = -(ry * 0.88 + 10);
      const rot = Number(evalSh.rotation) || 0;
      return { x: evalSh.cx + lx * Math.cos(rot) - ly * Math.sin(rot), y: evalSh.cy + lx * Math.sin(rot) + ly * Math.cos(rot) };
    }
    return null;
  }

  function formatCleanParam(v, digits = 2) {
    if (!Number.isFinite(Number(v))) return '0';
    const factor = 10 ** digits;
    const rounded = Math.round(Number(v) * factor) / factor;
    return Object.is(rounded, -0) ? '0' : String(rounded);
  }

  function gcdInt(a, b) {
    let x = Math.abs(Math.round(a));
    let y = Math.abs(Math.round(b));
    while (y !== 0) {
      const t = x % y;
      x = y;
      y = t;
    }
    return x || 1;
  }

  // 优先给出简单分数（分母 <= 16 且误差 < 1e-5），否则保留至多 3 位小数
  function simpleFractionOf(v, maxDen = 16) {
    if (!Number.isFinite(v)) return null;
    const r = Math.round(v * 1000) / 1000;
    if (Math.abs(v - r) > 1e-6) return null;
    if (Number.isInteger(r)) return null;
    for (let d = 2; d <= maxDen; d += 1) {
      const m = Math.round(r * d);
      if (m === 0) return null;
      if (Math.abs(m / d - v) < 1e-5) {
        const g = gcdInt(m, d);
        const num = m / g;
        const den = d / g;
        if (den <= maxDen && den >= 2) return { num, den };
      }
    }
    return null;
  }

  function formatLatexNum(v) {
    if (!Number.isFinite(Number(v))) return '0';
    const num = Number(v);
    if (Math.abs(num) < 1e-9) return '0';
    const r3 = Math.round(num * 1000) / 1000;
    if (Math.abs(num - r3) > 1e-5) {
      const fr = simpleFractionOf(num, 16);
      if (fr) return fr.den === 1 ? String(fr.num) : '\\frac{' + fr.num + '}{' + fr.den + '}';
    }
    const fr = simpleFractionOf(num, 16);
    if (fr) return '\\frac{' + fr.num + '}{' + fr.den + '}';
    return formatCleanParam(num, 3);
  }

  function cleanSquareVal(v) {
    const r = Math.round(v);
    return Math.abs(v - r) <= 1e-10 * Math.max(1, Math.abs(v)) ? r : v;
  }

  function formatDenomLatex(v) {
    const num = Number(v);
    if (!Number.isFinite(num)) return '1';
    if (Math.abs(num) < 1e-4) return formatLatexNum(num);
    return formatCleanParam(num, 4);
  }

  function formatDenomPlain(v) {
    const num = Number(v);
    if (!Number.isFinite(num)) return '1';
    return formatCleanParam(num, 4);
  }

  function formatPlainMathNum(v) {
    if (!Number.isFinite(Number(v))) return '0';
    const num = Number(v);
    if (Math.abs(num) < 1e-9) return '0';
    const fr = simpleFractionOf(num, 16);
    if (fr) return fr.num + '/' + fr.den;
    return formatCleanParam(num, 3);
  }

  // 不带括号的移位变量核：h=0 返回 x，否则返回 x - 1 形式（负号合并）
  function shiftCorePlain(varName, h) {
    const s = Number(h) || 0;
    if (Math.abs(s) < 1e-4) return varName;
    return s > 0 ? (varName + ' - ' + formatPlainMathNum(s)) : (varName + ' + ' + formatPlainMathNum(Math.abs(s)));
  }

  function shiftCoreLatex(varName, h) {
    const s = Number(h) || 0;
    if (Math.abs(s) < 1e-4) return varName;
    return s > 0 ? (varName + ' - ' + formatLatexNum(s)) : (varName + ' + ' + formatLatexNum(Math.abs(s)));
  }

  function shiftParenPlain(varName, h) {
    const s = Number(h) || 0;
    if (Math.abs(s) < 1e-4) return varName;
    return '(' + shiftCorePlain(varName, s) + ')';
  }

  function shiftParenLatex(varName, h) {
    const s = Number(h) || 0;
    if (Math.abs(s) < 1e-4) return varName;
    return '(' + shiftCoreLatex(varName, s) + ')';
  }

  function shiftSqPlain(varName, h) {
    return shiftParenPlain(varName, h) + '^2';
  }

  function shiftSqLatex(varName, h) {
    return shiftParenLatex(varName, h) + '^2';
  }

  // 把线性系数乘变量写成干净形式（系数为 ±1 时省略 1）
  function coeffTimesPlain(coeff, varExpr) {
    const c = Number(coeff) || 0;
    if (Math.abs(c - 1) < 1e-6) return varExpr;
    if (Math.abs(c + 1) < 1e-6) return '-' + varExpr;
    return formatPlainMathNum(c) + '*' + varExpr;
  }

  function coeffTimesLatex(coeff, varExpr) {
    const c = Number(coeff) || 0;
    if (Math.abs(c - 1) < 1e-6) return varExpr;
    if (Math.abs(c + 1) < 1e-6) return '-' + varExpr;
    return formatLatexNum(c) + varExpr;
  }

  // 拼接加减项（terms: [{ coef, tex, plain, forceFrac? }]，省略绝对值过小的零项）
  function joinPolynomialTerms(terms, scale = null) {
    const refScale = scale || Math.max(1e-9, ...terms.map((t) => Math.abs(t.coef)));
    const active = terms.filter((t) => Math.abs(t.coef) > Math.max(1e-4 * refScale, 1e-9));
    if (!active.length) return { latex: '0', plain: '0' };
    let latex = '';
    let plain = '';
    active.forEach((t, idx) => {
      const neg = t.coef < 0;
      const posT = { coef: Math.abs(t.coef) };
      const tLatex = t.buildLatex(posT.coef);
      const tPlain = t.buildPlain(posT.coef);
      if (idx === 0) {
        latex = (neg ? '-' : '') + tLatex;
        plain = (neg ? '-' : '') + tPlain;
      } else {
        latex += (neg ? ' - ' : ' + ') + tLatex;
        plain += (neg ? ' - ' : ' + ') + tPlain;
      }
    });
    return { latex, plain };
  }

  function buildGeneralEquationStrings(model) {
    const { A, B, C, D, E, F } = model;
    // 纯交叉项等轴形式：(x-h)(y-k) = K（已由 rect-xy 类型覆盖）；此处为一般式
    const x2 = 'x^2', y2 = 'y^2', xy = 'xy';
    const terms = [
      { coef: A, buildLatex: (c) => coeffTimesLatex(c, x2), buildPlain: (c) => coeffTimesPlain(c, 'x^2') },
      { coef: B, buildLatex: (c) => coeffTimesLatex(c, xy), buildPlain: (c) => coeffTimesPlain(c, 'x*y') },
      { coef: C, buildLatex: (c) => coeffTimesLatex(c, y2), buildPlain: (c) => coeffTimesPlain(c, 'y^2') },
      { coef: D, buildLatex: (c) => coeffTimesLatex(c, 'x'), buildPlain: (c) => coeffTimesPlain(c, 'x') },
      { coef: E, buildLatex: (c) => coeffTimesLatex(c, 'y'), buildPlain: (c) => coeffTimesPlain(c, 'y') },
      { coef: F, buildLatex: (c) => formatLatexNum(c), buildPlain: (c) => formatPlainMathNum(c) },
    ];
    // 常数项不乘 1 的省略规则由 buildLatex 内部已处理；对纯数字项需直接给数值
    terms[5].buildLatex = (c) => formatLatexNum(c);
    terms[5].buildPlain = (c) => formatPlainMathNum(c);
    const joined = joinPolynomialTerms(terms);
    return { latex: joined.latex + ' = 0', plain: joined.plain + ' = 0' };
  }

  /**
   * 计算方程残差：曲线上点的 (x, y) 代入结果应接近 0（eqModel 存精确数值，与显示字符串同源）
   */
  function evaluateConicEquation(model, x, y) {
    if (!model) return NaN;
    const X = x - (Number(model.h) || 0);
    const Y = y - (Number(model.k) || 0);
    switch (model.type) {
      case 'hyperbola-x':
        return (X * X) / model.a2 - (Y * Y) / model.b2 - 1;
      case 'hyperbola-y':
        return (Y * Y) / model.a2 - (X * X) / model.b2 - 1;
      case 'ellipse':
        return (X * X) / model.x2 + (Y * Y) / model.y2 - 1;
      case 'circle':
        return X * X + Y * Y - model.r2;
      case 'parabola':
        return model.axis === 'x' ? (Y * Y - model.coeff * X) : (X * X - model.coeff * Y);
      case 'rect-xy':
        return X * Y - model.c;
      case 'general':
        return model.A * x * x + model.B * x * y + model.C * y * y + model.D * x + model.E * y + model.F;
      default:
        return NaN;
    }
  }

  function getParabolaCardinalDir(axisAngle) {
    const a = Number(axisAngle) || 0;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
    return dy <= 0 ? 'up' : 'down';
  }

  function parabolaAngleFromCardinal(dir) {
    if (dir === 'up') return -Math.PI / 2;
    if (dir === 'down') return Math.PI / 2;
    if (dir === 'left') return Math.PI;
    return 0;
  }

  function invertLinear2x2(m00, m01, m10, m11) {
    const det = m00 * m11 - m01 * m10;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-15) return null;
    return {
      u00: m11 / det, u01: -m01 / det,
      u10: -m10 / det, u11: m00 / det,
    };
  }

  function angleNear(a, target, tol = 0.035) {
    return Math.abs(Math.atan2(Math.sin(a - target), Math.cos(a - target))) <= tol;
  }

  function expandShiftedQuadratic(c20, c11, c02, c10, c01, c00, hc, kc) {
    return {
      type: 'general',
      A: c20,
      B: c11,
      C: c02,
      D: c10 - 2 * c20 * hc - c11 * kc,
      E: c01 - c11 * hc - 2 * c02 * kc,
      F: c20 * hc * hc + c11 * hc * kc + c02 * kc * kc - c10 * hc - c01 * kc + c00,
    };
  }

  function formatGeneralWithCenter(hc, kc, Ac, Bc, Cc) {
    const scale = Math.max(Math.abs(Ac), Math.abs(Bc), Math.abs(Cc), 1e-9);
    if (Math.abs(Ac) < 1e-4 * scale && Math.abs(Cc) < 1e-4 * scale && Math.abs(Bc) > 1e-9) {
      const K = 1 / Bc;
      const xp = shiftParenLatex('x', hc);
      const yp = shiftParenLatex('y', kc);
      const prodL = (xp === 'x' && yp === 'y') ? 'xy' : (xp + ' \\cdot ' + yp);
      const prodP = (shiftParenPlain('x', hc) === 'x' && shiftParenPlain('y', kc) === 'y')
        ? 'xy'
        : (shiftParenPlain('x', hc) + '*' + shiftParenPlain('y', kc));
      return {
        model: { type: 'rect-xy', h: hc, k: kc, c: K },
        latex: prodL + ' = ' + formatLatexNum(K),
        plainText: prodP + ' = ' + formatPlainMathNum(K),
      };
    }
    const general = expandShiftedQuadratic(Ac, Bc, Cc, 0, 0, -1, hc, kc);
    const s = buildGeneralEquationStrings(general);
    return { model: general, latex: s.latex, plainText: s.plain };
  }

  // 精确未四舍五入的数学坐标（用于旋转图形的一般式模型，避免中心舍入引起线性项偏移）
  function exactMathPoint(hostAxes, cx, cy) {
    const m = axesCanvasToMath(hostAxes, cx, cy);
    return { gx: m.gx, gy: m.gy };
  }

  /**
   * 提取双曲线 / 抛物线 / 圆 / 椭圆的标准方程（或精确的一般式）与可编辑参数
   * 坐标换算严格区分 x 轴与 y 轴每单位像素（π 模式下 x 一格为 π/2、y 一格为 stepValue，二者不同）。
   * 未关联坐标系时不提供绝对坐标标准方程（linkedToAxes=false），避免在空白纸上印出虚构坐标方程。
   */
  function extractConicEquationInfo(shape, hostAxes = null) {
    if (!shape) return null;
    const linked = Boolean(hostAxes && hostAxes.kind === 'axes' && hostAxes.origin);
    const unitPx = linked ? getAxesUnitPx(hostAxes) : 36;
    const xUnitVal = linked ? getAxesXUnitValue(hostAxes) : 1;
    const yUnitVal = linked ? getAxesYUnitValue(hostAxes) : 1;
    const xScalePx = unitPx / xUnitVal; // 每 1 个数学 x 单位对应的画布像素数
    const yScalePx = unitPx / yUnitVal; // 每 1 个数学 y 单位对应的画布像素数
    const scalePx = yScalePx; // 兼容旧字段
    const toMath = (cx, cy) => {
      if (linked && typeof axesCanvasToMath === 'function') {
        const m = axesCanvasToMath(hostAxes, cx, cy);
        return {
          gx: Math.round(m.gx * 100) / 100,
          gy: Math.round(m.gy * 100) / 100,
          gridX: m.gridX,
          gridY: m.gridY,
        };
      }
      return {
        gx: Math.round((cx / xScalePx) * 100) / 100,
        gy: Math.round((-cy / yScalePx) * 100) / 100,
        gridX: cx / unitPx,
        gridY: -cy / unitPx,
      };
    };
    const angleDeg = (rad) => Math.round((rad * 180 / Math.PI) * 10) / 10;
    const isPiMode = Boolean(linked && hostAxes.scaleMode === 'pi');

    if (shape.kind === 'hyperbola') {
      const cx = Number(shape.cx) || 0;
      const cy = Number(shape.cy) || 0;
      const rot = Number(shape.rotation) || 0;
      const centerM = toMath(cx, cy);
      const rawA = Math.max(4, Number(shape.a) || 30);
      const rawB = Math.max(4, Number(shape.b) || 30);
      // 局部实轴方向 (cos rot, sin rot) 在数学坐标中的方向与长度换算
      const transDirX = Math.cos(rot) / xScalePx;
      const transDirY = -Math.sin(rot) / yScalePx;
      const thetaM = Math.atan2(transDirY, transDirX);
      let align = null;
      if (angleNear(thetaM, 0) || angleNear(thetaM, Math.PI)) align = 'x';
      else if (angleNear(thetaM, Math.PI / 2) || angleNear(thetaM, -Math.PI / 2)) align = 'y';

      let out;
      if (!linked) {
        out = {
          model: null,
          latex: '\\text{请先关联坐标系}',
          plainText: '请先关联坐标系后贴出标准方程',
          summary: '当前为自由比例（未关联坐标系），放入坐标系后可贴出标准方程',
          unlinked: true,
        };
      } else if (align === 'x') {
        const aLen = rawA / xScalePx; // 实半轴沿 x
        const bLen = rawB / yScalePx; // 虚半轴沿 y
        const a2Exact = cleanSquareVal(aLen * aLen);
        const b2Exact = cleanSquareVal(bLen * bLen);
        const a2L = formatDenomLatex(a2Exact), b2L = formatDenomLatex(b2Exact);
        const a2P = formatDenomPlain(a2Exact), b2P = formatDenomPlain(b2Exact);
        const xL = shiftSqLatex('x', centerM.gx), yL = shiftSqLatex('y', centerM.gy);
        const xP = shiftSqPlain('x', centerM.gx), yP = shiftSqPlain('y', centerM.gy);
        const a = Math.sqrt(a2Exact), b = Math.sqrt(b2Exact);
        const c = Math.hypot(a, b);
        const e = c / a;
        const slope = b / a;
        out = {
          model: { type: 'hyperbola-x', h: centerM.gx, k: centerM.gy, a2: a2Exact, b2: b2Exact },
          latex: '\\frac{' + xL + '}{' + a2L + '} - \\frac{' + yL + '}{' + b2L + '} = 1',
          plainText: xP + '/' + a2P + ' - ' + yP + '/' + b2P + ' = 1',
          summary: 'a=' + formatCleanParam(a, 3) + ' · b=' + formatCleanParam(b, 3) + ' · c≈' + formatCleanParam(c, 3) + ' · e≈' + formatCleanParam(e, 3) + ' · 渐近线 y=±' + formatCleanParam(slope, 3) + 'x',
          orientation: 'x',
          params: { a, b, c, e, h: centerM.gx, k: centerM.gy, tMax: Number(shape.tMax) || 1.25, orientation: 'x', direction: 'x', showAsymptotes: shape.showAsymptotes !== false, showFoci: Boolean(shape.showFoci) },
        };
      } else if (align === 'y') {
        const aLen = rawA / yScalePx; // 实半轴沿画布 y 方向（数学 y 轴）
        const bLen = rawB / xScalePx; // 虚半轴沿画布 x 方向
        const a2Exact = cleanSquareVal(aLen * aLen);
        const b2Exact = cleanSquareVal(bLen * bLen);
        const a2L = formatDenomLatex(a2Exact), b2L = formatDenomLatex(b2Exact);
        const a2P = formatDenomPlain(a2Exact), b2P = formatDenomPlain(b2Exact);
        const yL = shiftSqLatex('y', centerM.gy), xL = shiftSqLatex('x', centerM.gx);
        const yP = shiftSqPlain('y', centerM.gy), xP = shiftSqPlain('x', centerM.gx);
        const a = Math.sqrt(a2Exact), b = Math.sqrt(b2Exact);
        const c = Math.hypot(a, b);
        const e = c / a;
        const slope = a / b;
        out = {
          model: { type: 'hyperbola-y', h: centerM.gx, k: centerM.gy, a2: a2Exact, b2: b2Exact },
          latex: '\\frac{' + yL + '}{' + a2L + '} - \\frac{' + xL + '}{' + b2L + '} = 1',
          plainText: yP + '/' + a2P + ' - ' + xP + '/' + b2P + ' = 1',
          summary: 'a=' + formatCleanParam(a, 3) + ' · b=' + formatCleanParam(b, 3) + ' · c≈' + formatCleanParam(c, 3) + ' · e≈' + formatCleanParam(e, 3) + ' · 渐近线 y=±' + formatCleanParam(slope, 3) + 'x',
          orientation: 'y',
          params: { a, b, c, e, h: centerM.gx, k: centerM.gy, tMax: Number(shape.tMax) || 1.25, orientation: 'y', direction: 'y', showAsymptotes: shape.showAsymptotes !== false, showFoci: Boolean(shape.showFoci) },
        };
      } else {
        // 旋转双曲线：局部 (u, v) -> 数学偏移 (X, Y) = (dx/xScalePx, -dy/yScalePx)
        const cosR = Math.cos(rot), sinR = Math.sin(rot);
        const inv = invertLinear2x2(cosR / xScalePx, -sinR / xScalePx, -sinR / yScalePx, -cosR / yScalePx);
        const Aq = (inv.u00 * inv.u00) / (rawA * rawA) - (inv.u10 * inv.u10) / (rawB * rawB);
        const Bq = 2 * ((inv.u00 * inv.u01) / (rawA * rawA) - (inv.u10 * inv.u11) / (rawB * rawB));
        const Cq = (inv.u01 * inv.u01) / (rawA * rawA) - (inv.u11 * inv.u11) / (rawB * rawB);
        const exactC = exactMathPoint(hostAxes, cx, cy);
        const fmt = formatGeneralWithCenter(exactC.gx, exactC.gy, Aq, Bq, Cq);
        const orientHint = Math.abs(Math.cos(rot)) >= Math.abs(Math.sin(rot)) ? 'x' : 'y';
        const transScalePx = 1 / Math.hypot(cosR / xScalePx, sinR / yScalePx);
        const conjScalePx = 1 / Math.hypot(sinR / xScalePx, cosR / yScalePx);
        out = {
          ...fmt,
          summary: '旋转双曲线（实轴方向角约 ' + angleDeg(thetaM) + '°，按旋转后精确方程给出）' + (isPiMode ? ' · π 刻度横纵比例已计入' : ''),
          orientation: orientHint,
          params: { a: rawA / transScalePx, b: rawB / conjScalePx, c: rawB / conjScalePx, e: (rawB > 0 ? Math.hypot(rawA / transScalePx, rawB / conjScalePx) / (rawA / transScalePx) : 1), h: centerM.gx, k: centerM.gy, tMax: Number(shape.tMax) || 1.25, orientation: orientHint, direction: orientHint, showAsymptotes: shape.showAsymptotes !== false, showFoci: Boolean(shape.showFoci) },
        };
      }
      return {
        kind: 'hyperbola',
        eqForm: out.model ? out.model.type : 'unlinked',
        latex: out.latex,
        plainText: out.plainText,
        summary: out.summary,
        eqModel: out.model,
        linkedToAxes: linked,
        isOriginAligned: Boolean(linked && Math.hypot(centerM.gx, centerM.gy) <= 0.12),
        orientation: out.orientation || 'x',
        params: out.params || { a: rawA / scalePx, b: rawB / scalePx, c: Math.hypot(rawA, rawB) / scalePx, e: 1, h: centerM.gx, k: centerM.gy, tMax: Number(shape.tMax) || 1.25, orientation: 'x', direction: 'x', showAsymptotes: shape.showAsymptotes !== false, showFoci: Boolean(shape.showFoci) },
      };
    }

    if (shape.kind === 'parabola' && shape.vertex) {
      const vx = Number(shape.vertex.x) || 0;
      const vy = Number(shape.vertex.y) || 0;
      const centerM = toMath(vx, vy);
      const rawA = Math.max(1e-6, Number(shape.a) || 0.01);
      const dir = getParabolaCardinalDir(shape.axisAngle);
      const cardinalAngle = parabolaAngleFromCardinal(dir);
      const aligned = linked && angleNear(Number(shape.axisAngle) || 0, cardinalAngle);
      const dirLabel = dir === 'up' ? '上' : dir === 'down' ? '下' : dir === 'left' ? '左' : '右';
      let out;

      if (!linked) {
        out = {
          model: null,
          latex: '\\text{请先关联坐标系}',
          plainText: '请先关联坐标系后贴出标准方程',
          summary: '当前为自由比例（未关联坐标系），放入坐标系后可贴出标准方程',
        };
      } else if (aligned && (dir === 'up' || dir === 'down')) {
        const twoP = yScalePx / (rawA * xScalePx * xScalePx) * (dir === 'up' ? 1 : -1);
        const x2L = shiftSqLatex('x', centerM.gx), yL = shiftParenLatex('y', centerM.gy);
        const x2P = shiftSqPlain('x', centerM.gx), yP = shiftParenPlain('y', centerM.gy);
        out = {
          model: { type: 'parabola', axis: 'y', coeff: twoP, h: centerM.gx, k: centerM.gy },
          latex: x2L + ' = ' + coeffTimesLatex(twoP, yL),
          plainText: x2P + ' = ' + coeffTimesPlain(twoP, yP).replace('*', ''),
          summary: '开口' + dirLabel + ' · p=' + formatCleanParam(twoP / 2, 3) + ' · 2p=' + formatPlainMathNum(twoP),
          coeff: twoP,
          p: twoP / 2,
        };
      } else if (aligned && (dir === 'left' || dir === 'right')) {
        const twoP = xScalePx / (rawA * yScalePx * yScalePx) * (dir === 'right' ? 1 : -1);
        const y2L = shiftSqLatex('y', centerM.gy), xL = shiftParenLatex('x', centerM.gx);
        const y2P = shiftSqPlain('y', centerM.gy), xP = shiftParenPlain('x', centerM.gx);
        out = {
          model: { type: 'parabola', axis: 'x', coeff: twoP, h: centerM.gx, k: centerM.gy },
          latex: y2L + ' = ' + coeffTimesLatex(twoP, xL),
          plainText: y2P + ' = ' + coeffTimesPlain(twoP, xP).replace('*', ''),
          summary: '开口' + dirLabel + ' · p=' + formatCleanParam(twoP / 2, 3) + ' · 2p=' + formatPlainMathNum(twoP),
          coeff: twoP,
          p: twoP / 2,
        };
      } else {
        const sinA = Math.sin(Number(shape.axisAngle) || 0), cosA = Math.cos(Number(shape.axisAngle) || 0);
        const inv = invertLinear2x2(-sinA / xScalePx, cosA / xScalePx, -cosA / yScalePx, -sinA / yScalePx);
        // 局部方程 v - a*u^2 = 0，其中 u = u00*X + u01*Y，v = u10*X + u11*Y
        const c20 = -rawA * inv.u00 * inv.u00;
        const c11 = -2 * rawA * inv.u00 * inv.u01;
        const c02 = -rawA * inv.u01 * inv.u01;
        const c10 = inv.u10;
        const c01 = inv.u11;
        const exactV = exactMathPoint(hostAxes, vx, vy);
        const general = expandShiftedQuadratic(c20, c11, c02, c10, c01, 0, exactV.gx, exactV.gy);
        const s = buildGeneralEquationStrings(general);
        out = {
          model: general,
          latex: s.latex,
          plainText: s.plain,
          summary: '斜置抛物线（对称轴倾角约 ' + angleDeg(Number(shape.axisAngle) || 0) + '°，非横纵标准方位，已按精确一般式给出）',
          coeff: null,
          p: null,
        };
      }

      const axisForU = (dir === 'left' || dir === 'right') ? yScalePx : xScalePx;
      const approxTwoP = out.coeff != null ? out.coeff : (yScalePx / (rawA * xScalePx * xScalePx));
      const approxP = Math.abs(approxTwoP) / 2;
      return {
        kind: 'parabola',
        eqForm: out.model ? out.model.type : 'unlinked',
        latex: out.latex,
        plainText: out.plainText,
        summary: out.summary,
        eqModel: out.model,
        linkedToAxes: linked,
        isOriginAligned: Boolean(linked && Math.hypot(centerM.gx, centerM.gy) <= 0.12),
        params: {
          p: Number.isFinite(out.p) ? out.p : approxP,
          uMaxUnits: (Number(shape.uMax) || 60) / axisForU,
          h: centerM.gx,
          k: centerM.gy,
          direction: dir,
          showFocusDirectrix: Boolean(shape.showFocusDirectrix),
          showEquation: Boolean(shape.showEquation),
        },
      };
    }

    if (shape.kind === 'circle') {
      const cx = Number(shape.cx) || 0;
      const cy = Number(shape.cy) || 0;
      const rPx = Math.max(1, Number(shape.r) || Number(shape.rx) || 30);
      const centerM = toMath(cx, cy);
      const equalScale = Math.abs(xScalePx - yScalePx) < 1e-6;
      let latex, plainText, summary, model;
      if (!linked) {
        latex = '\\text{请先关联坐标系}';
        plainText = '请先关联坐标系后贴出标准方程';
        summary = '当前为自由比例（未关联坐标系），放入坐标系后可贴出标准方程';
      } else if (equalScale) {
        const rLen = rPx / xScalePx;
        const r2Exact = cleanSquareVal(rLen * rLen);
        model = { type: 'circle', h: centerM.gx, k: centerM.gy, r2: r2Exact };
        latex = shiftSqLatex('x', centerM.gx) + ' + ' + shiftSqLatex('y', centerM.gy) + ' = ' + formatLatexNum(r2Exact);
        plainText = shiftSqPlain('x', centerM.gx) + ' + ' + shiftSqPlain('y', centerM.gy) + ' = ' + formatPlainMathNum(r2Exact);
        summary = '圆心 (' + formatCleanParam(centerM.gx, 2) + ', ' + formatCleanParam(centerM.gy, 2) + ') · 半径 r=' + formatCleanParam(rLen, 3);
      } else {
        // π 刻度下屏幕圆在数学坐标中横纵比例不同，诚实给出椭圆方程
        const x2Exact = cleanSquareVal((rPx / xScalePx) ** 2);
        const y2Exact = cleanSquareVal((rPx / yScalePx) ** 2);
        model = { type: 'ellipse', h: centerM.gx, k: centerM.gy, x2: x2Exact, y2: y2Exact };
        latex = '\\frac{' + shiftSqLatex('x', centerM.gx) + '}{' + formatDenomLatex(x2Exact) + '} + \\frac{' + shiftSqLatex('y', centerM.gy) + '}{' + formatDenomLatex(y2Exact) + '} = 1';
        plainText = shiftSqPlain('x', centerM.gx) + '/' + formatDenomPlain(x2Exact) + ' + ' + shiftSqPlain('y', centerM.gy) + '/' + formatDenomPlain(y2Exact) + ' = 1';
        summary = '当前 π 刻度下横纵单位比例不同，屏幕上的圆对应标准椭圆';
      }
      return {
        kind: 'circle',
        eqForm: model ? model.type : 'unlinked',
        latex, plainText, summary, eqModel: model,
        linkedToAxes: linked,
        isOriginAligned: Boolean(linked && Math.hypot(centerM.gx, centerM.gy) <= 0.12),
        params: { r: rPx / scalePx, h: centerM.gx, k: centerM.gy, showEquation: Boolean(shape.showEquation) },
      };
    }

    if (shape.kind === 'ellipse') {
      const cx = Number(shape.cx) || 0;
      const cy = Number(shape.cy) || 0;
      const rot = Number(shape.rotation) || 0;
      const rxPx = Math.max(4, Number(shape.rx) || 60);
      const ryPx = Math.max(4, Number(shape.ry) || 40);
      const centerM = toMath(cx, cy);
      const cosR = Math.cos(rot), sinR = Math.sin(rot);
      const thetaM = Math.atan2(-sinR / yScalePx, cosR / xScalePx);
      let align = null;
      if (angleNear(thetaM, 0) || angleNear(thetaM, Math.PI)) align = 'x';
      else if (angleNear(thetaM, Math.PI / 2) || angleNear(thetaM, -Math.PI / 2)) align = 'y';

      let latex, plainText, summary, model, extraNote = '';
      if (!linked) {
        latex = '\\text{请先关联坐标系}';
        plainText = '请先关联坐标系后贴出标准方程';
        summary = '当前为自由比例（未关联坐标系），放入坐标系后可贴出标准方程';
      } else if (align === 'x') {
        const x2Exact = cleanSquareVal((rxPx / xScalePx) ** 2);
        const y2Exact = cleanSquareVal((ryPx / yScalePx) ** 2);
        model = { type: 'ellipse', h: centerM.gx, k: centerM.gy, x2: x2Exact, y2: y2Exact };
        latex = '\\frac{' + shiftSqLatex('x', centerM.gx) + '}{' + formatDenomLatex(x2Exact) + '} + \\frac{' + shiftSqLatex('y', centerM.gy) + '}{' + formatDenomLatex(y2Exact) + '} = 1';
        plainText = shiftSqPlain('x', centerM.gx) + '/' + formatDenomPlain(x2Exact) + ' + ' + shiftSqPlain('y', centerM.gy) + '/' + formatDenomPlain(y2Exact) + ' = 1';
        const a = Math.sqrt(Math.max(x2Exact, y2Exact)), b = Math.sqrt(Math.min(x2Exact, y2Exact));
        const c = Math.sqrt(Math.max(0, a * a - b * b));
        summary = 'a=' + formatCleanParam(a, 3) + ' · b=' + formatCleanParam(b, 3) + ' · c≈' + formatCleanParam(c, 3) + ' · e≈' + formatCleanParam(c / a, 3) + (y2Exact > x2Exact ? ' · 长轴在 y 方向' : '');
      } else if (align === 'y') {
        // 局部 rx 沿画布 y -> 数学 y 轴；局部 ry 沿画布 x -> 数学 x 轴
        const x2Exact = cleanSquareVal((ryPx / xScalePx) ** 2);
        const y2Exact = cleanSquareVal((rxPx / yScalePx) ** 2);
        model = { type: 'ellipse', h: centerM.gx, k: centerM.gy, x2: x2Exact, y2: y2Exact };
        latex = '\\frac{' + shiftSqLatex('x', centerM.gx) + '}{' + formatDenomLatex(x2Exact) + '} + \\frac{' + shiftSqLatex('y', centerM.gy) + '}{' + formatDenomLatex(y2Exact) + '} = 1';
        plainText = shiftSqPlain('x', centerM.gx) + '/' + formatDenomPlain(x2Exact) + ' + ' + shiftSqPlain('y', centerM.gy) + '/' + formatDenomPlain(y2Exact) + ' = 1';
        const a = Math.sqrt(Math.max(x2Exact, y2Exact)), b = Math.sqrt(Math.min(x2Exact, y2Exact));
        const c = Math.sqrt(Math.max(0, a * a - b * b));
        summary = 'a=' + formatCleanParam(a, 3) + ' · b=' + formatCleanParam(b, 3) + ' · c≈' + formatCleanParam(c, 3) + ' · e≈' + formatCleanParam(c / a, 3) + (y2Exact > x2Exact ? ' · 长轴在 y 方向' : '');
      } else {
        const inv = invertLinear2x2(cosR / xScalePx, -sinR / xScalePx, -sinR / yScalePx, -cosR / yScalePx);
        const Aq = (inv.u00 * inv.u00) / (rxPx * rxPx) + (inv.u10 * inv.u10) / (ryPx * ryPx);
        const Bq = 2 * ((inv.u00 * inv.u01) / (rxPx * rxPx) + (inv.u10 * inv.u11) / (ryPx * ryPx));
        const Cq = (inv.u01 * inv.u01) / (rxPx * rxPx) + (inv.u11 * inv.u11) / (ryPx * ryPx);
        const exactE = exactMathPoint(hostAxes, cx, cy);
        const general = expandShiftedQuadratic(Aq, Bq, Cq, 0, 0, -1, exactE.gx, exactE.gy);
        model = general;
        const s = buildGeneralEquationStrings(general);
        latex = s.latex;
        plainText = s.plain;
        extraNote = '旋转椭圆（局部长半轴方向约 ' + angleDeg(thetaM) + '°，已按旋转后精确一般式给出）';
        summary = extraNote;
      }
      return {
        kind: 'ellipse',
        eqForm: model ? model.type : 'unlinked',
        latex, plainText, summary, eqModel: model,
        linkedToAxes: linked,
        isOriginAligned: Boolean(linked && Math.hypot(centerM.gx, centerM.gy) <= 0.12),
        params: { rx: rxPx * Math.hypot(cosR / xScalePx, sinR / yScalePx), ry: ryPx * Math.hypot(sinR / xScalePx, cosR / yScalePx), h: centerM.gx, k: centerM.gy, showEquation: Boolean(shape.showEquation) },
      };
    }

    return null;
  }

  /**
   * 将新的数学参数应用到双曲线 / 抛物线 / 圆 / 椭圆并返回更新后的几何对象
   */
  function applyConicParameters(shape, updates = {}, hostAxes = null) {
    if (!shape || !['hyperbola', 'parabola', 'circle', 'ellipse'].includes(shape.kind)) return shape;
    const next = cloneShape(shape);
    const linked = Boolean(hostAxes && hostAxes.kind === 'axes' && hostAxes.origin);
    const unitPx = linked ? getAxesUnitPx(hostAxes) : 36;
    const xUnitVal = linked ? getAxesXUnitValue(hostAxes) : 1;
    const yUnitVal = linked ? getAxesYUnitValue(hostAxes) : 1;
    const xScalePx = unitPx / xUnitVal;
    const yScalePx = unitPx / yUnitVal;

    if (typeof updates.showEquation === 'boolean') next.showEquation = updates.showEquation;
    if (updates.equationLabelDx !== undefined && Number.isFinite(Number(updates.equationLabelDx))) {
      next.equationLabelDx = Math.max(-1200, Math.min(1200, Math.round(Number(updates.equationLabelDx) * 10) / 10));
    }
    if (updates.equationLabelDy !== undefined && Number.isFinite(Number(updates.equationLabelDy))) {
      next.equationLabelDy = Math.max(-1200, Math.min(1200, Math.round(Number(updates.equationLabelDy) * 10) / 10));
    }

    if (next.kind === 'hyperbola') {
      const rot = Number(next.rotation) || 0;
      const transScalePx = 1 / Math.hypot(Math.cos(rot) / xScalePx, Math.sin(rot) / yScalePx);
      const conjScalePx = 1 / Math.hypot(Math.sin(rot) / xScalePx, Math.cos(rot) / yScalePx);
      if (updates.a !== undefined) {
        const val = parsePositiveParamExpr(updates.a);
        if (Number.isFinite(val)) next.a = Math.max(6, Math.min(480, val * transScalePx));
      }
      if (updates.b !== undefined) {
        const val = parsePositiveParamExpr(updates.b);
        if (Number.isFinite(val)) next.b = Math.max(6, Math.min(480, val * conjScalePx));
      }
      if (updates.tMax !== undefined && Number.isFinite(Number(updates.tMax))) {
        next.tMax = Math.max(0.5, Math.min(2.1, Number(updates.tMax)));
      }
      if (updates.orientation === 'x') next.rotation = 0;
      else if (updates.orientation === 'y') next.rotation = Math.PI / 2;
      if (typeof updates.showAsymptotes === 'boolean') next.showAsymptotes = updates.showAsymptotes;
      if (typeof updates.showFoci === 'boolean') next.showFoci = updates.showFoci;
      if (linked && (updates.h !== undefined || updates.k !== undefined)) {
        const curM = axesCanvasToMath(hostAxes, next.cx, next.cy);
        const nh = updates.h !== undefined ? parsePositiveParamExpr(updates.h, { allowZero: true, allowNegative: true }) : curM.gx;
        const nk = updates.k !== undefined ? parsePositiveParamExpr(updates.k, { allowZero: true, allowNegative: true }) : curM.gy;
        if (Number.isFinite(nh) && Number.isFinite(nk)) {
          const cp = axesMathToCanvas(hostAxes, nh, nk);
          next.cx = cp.x;
          next.cy = cp.y;
        }
      }
      return recomputeAnchors(next);
    }

    if (next.kind === 'parabola' && next.vertex) {
      const curDir = getParabolaCardinalDir(next.axisAngle);
      const nextDir = (updates.direction && ['up', 'down', 'left', 'right'].includes(updates.direction)) ? updates.direction : curDir;
      const uScalePx = (nextDir === 'left' || nextDir === 'right') ? yScalePx : xScalePx;
      if (updates.p !== undefined) {
        const pVal = parsePositiveParamExpr(updates.p);
        if (Number.isFinite(pVal)) {
          const clampedP = Math.max(0.1, Math.min(40, pVal));
          const twoP = 2 * clampedP; // 2p（标准方程一次项系数绝对值）
          next.a = nextDir === 'up' || nextDir === 'down'
            ? (yScalePx / (twoP * xScalePx * xScalePx))
            : (xScalePx / (twoP * yScalePx * yScalePx));
        }
      }
      if (updates.uMaxUnits !== undefined) {
        const uVal = parsePositiveParamExpr(updates.uMaxUnits);
        if (Number.isFinite(uVal)) {
          next.uMax = Math.max(16, Math.min(480, uVal * uScalePx));
        }
      }
      if (updates.direction && ['up', 'down', 'left', 'right'].includes(updates.direction)) {
        next.axisAngle = parabolaAngleFromCardinal(updates.direction);
      }
      if (typeof updates.showFocusDirectrix === 'boolean') next.showFocusDirectrix = updates.showFocusDirectrix;
      if (linked && (updates.h !== undefined || updates.k !== undefined)) {
        const curM = axesCanvasToMath(hostAxes, next.vertex.x, next.vertex.y);
        const nh = updates.h !== undefined ? parsePositiveParamExpr(updates.h, { allowZero: true, allowNegative: true }) : curM.gx;
        const nk = updates.k !== undefined ? parsePositiveParamExpr(updates.k, { allowZero: true, allowNegative: true }) : curM.gy;
        if (Number.isFinite(nh) && Number.isFinite(nk)) {
          const cp = axesMathToCanvas(hostAxes, nh, nk);
          next.vertex = { x: cp.x, y: cp.y };
        }
      }
      return recomputeAnchors(next);
    }

    if (next.kind === 'circle') {
      if (updates.r !== undefined) {
        const rVal = parsePositiveParamExpr(updates.r);
        if (Number.isFinite(rVal)) {
          const rPx = Math.max(8, Math.min(480, rVal * yScalePx));
          next.r = rPx;
          next.rx = rPx;
          next.ry = rPx;
        }
      }
      if (linked && (updates.h !== undefined || updates.k !== undefined)) {
        const curM = axesCanvasToMath(hostAxes, next.cx, next.cy);
        const nh = updates.h !== undefined ? parsePositiveParamExpr(updates.h, { allowZero: true, allowNegative: true }) : curM.gx;
        const nk = updates.k !== undefined ? parsePositiveParamExpr(updates.k, { allowZero: true, allowNegative: true }) : curM.gy;
        if (Number.isFinite(nh) && Number.isFinite(nk)) {
          const cp = axesMathToCanvas(hostAxes, nh, nk);
          next.cx = cp.x;
          next.cy = cp.y;
        }
      }
      return recomputeAnchors(next);
    }

    if (next.kind === 'ellipse') {
      const rot = Number(next.rotation) || 0;
      const rxScalePx = 1 / Math.hypot(Math.cos(rot) / xScalePx, Math.sin(rot) / yScalePx);
      const ryScalePx = 1 / Math.hypot(Math.sin(rot) / xScalePx, Math.cos(rot) / yScalePx);
      if (updates.rx !== undefined) {
        const v = parsePositiveParamExpr(updates.rx);
        if (Number.isFinite(v)) next.rx = Math.max(8, Math.min(480, v * rxScalePx));
      }
      if (updates.ry !== undefined) {
        const v = parsePositiveParamExpr(updates.ry);
        if (Number.isFinite(v)) next.ry = Math.max(8, Math.min(480, v * ryScalePx));
      }
      if (linked && (updates.h !== undefined || updates.k !== undefined)) {
        const curM = axesCanvasToMath(hostAxes, next.cx, next.cy);
        const nh = updates.h !== undefined ? parsePositiveParamExpr(updates.h, { allowZero: true, allowNegative: true }) : curM.gx;
        const nk = updates.k !== undefined ? parsePositiveParamExpr(updates.k, { allowZero: true, allowNegative: true }) : curM.gy;
        if (Number.isFinite(nh) && Number.isFinite(nk)) {
          const cp = axesMathToCanvas(hostAxes, nh, nk);
          next.cx = cp.x;
          next.cy = cp.y;
        }
      }
      return recomputeAnchors(next);
    }

    return next;
  }

  /**
   * 一键规整圆锥曲线参数：优先让标准方程分母 a²/b²/r²（或抛物线 2p）成为干净整数，
   * 避免把 a、b 取成半整数后平方得到 2.25、6.25 之类的碎分母。
   */
  function snapConicParametersToClean(shape, hostAxes = null) {
    const info = extractConicEquationInfo(shape, hostAxes);
    if (!info) return shape;
    const snapPosInt = (v, minV = 1) => Math.max(minV, Math.round(Number(v) || minV));
    const snapCoord = (v) => (Math.abs(v) <= 0.45 ? 0 : Math.round(v * 2) / 2);
    const p = info.params;
    const centerUpdates = info.linkedToAxes ? { h: snapCoord(p.h), k: snapCoord(p.k) } : {};
    if (info.kind === 'hyperbola') {
      const model = info.eqModel;
      let aSq = (p.a || 1) * (p.a || 1);
      let bSq = (p.b || 1) * (p.b || 1);
      if (model && model.type === 'hyperbola-x') { aSq = model.a2; bSq = model.b2; }
      else if (model && model.type === 'hyperbola-y') { aSq = model.a2; bSq = model.b2; }
      const next = applyConicParameters(shape, {
        a: Math.sqrt(snapPosInt(aSq)),
        b: Math.sqrt(snapPosInt(bSq)),
        ...centerUpdates,
      }, hostAxes);
      return next;
    }
    if (info.kind === 'parabola') {
      const curTwoP = info.eqModel && info.eqModel.type === 'parabola' ? Math.abs(info.eqModel.coeff) : (2 * (p.p || 1));
      return applyConicParameters(shape, {
        p: snapPosInt(curTwoP, 1) / 2,
        ...centerUpdates,
      }, hostAxes);
    }
    if (info.kind === 'circle') {
      const curR2 = info.eqModel && info.eqModel.type === 'circle' ? info.eqModel.r2 : ((p.r || 1) * (p.r || 1));
      const rClean = Math.sqrt(snapPosInt(curR2, 1));
      return applyConicParameters(shape, {
        r: rClean,
        ...centerUpdates,
      }, hostAxes);
    }
    if (info.kind === 'ellipse') {
      return applyConicParameters(shape, {
        rx: Math.sqrt(snapPosInt((p.rx || 1) * (p.rx || 1))),
        ry: Math.sqrt(snapPosInt((p.ry || 1) * (p.ry || 1))),
        ...centerUpdates,
      }, hostAxes);
    }
    return shape;
  }

  /**
   * 调整坐标系画幅尺寸、单位长度、步长与象限模式（纯函数）
   */
  function updateAxesProperties(axes, updates = {}) {
    if (!axes || axes.kind !== 'axes' || !axes.origin) return axes;
    const next = cloneShape(axes);
    if (Number.isFinite(Number(updates.unitPx))) {
      next.unitPx = Math.max(14, Math.min(72, Math.round(Number(updates.unitPx))));
    }
    if (Number.isFinite(Number(updates.stepValue)) && Number(updates.stepValue) > 0) {
      next.stepValue = Number(updates.stepValue);
      if (updates.scaleMode === undefined) next.scaleMode = 'numeric';
    }
    if (updates.scaleMode === 'pi' || updates.scaleMode === 'numeric') {
      next.scaleMode = updates.scaleMode;
      if (updates.scaleMode === 'pi') next.stepValue = 1;
    }
    if (typeof updates.showSubGrid === 'boolean') next.showSubGrid = updates.showSubGrid;
    if (typeof updates.showNumbers === 'boolean') next.showNumbers = updates.showNumbers;
    if (Number.isFinite(Number(updates.sizeFactor)) && Number(updates.sizeFactor) > 0) {
      const f = Math.max(0.5, Math.min(2.0, Number(updates.sizeFactor)));
      const ox = next.origin.x;
      const oy = next.origin.y;
      const leftSpan = Math.max(24, (ox - next.minX) * f);
      const rightSpan = Math.max(60, (next.maxX - ox) * f);
      const topSpan = Math.max(60, (oy - next.minY) * f);
      const bottomSpan = Math.max(24, (next.maxY - oy) * f);
      next.minX = ox - leftSpan;
      next.maxX = ox + rightSpan;
      next.minY = oy - topSpan;
      next.maxY = oy + bottomSpan;
    }
    if (updates.quadrantMode === 'first') {
      const u = getAxesUnitPx(next);
      const margin = Math.max(26, Math.min(44, u * 1.15));
      next.origin = {
        x: Math.min(next.maxX - 80, next.minX + margin),
        y: Math.max(next.minY + 80, next.maxY - margin),
      };
    } else if (updates.quadrantMode === 'all') {
      next.origin = {
        x: (next.minX + next.maxX) / 2,
        y: (next.minY + next.maxY) / 2,
      };
    }
    return recomputeAnchors(next);
  }

  // =========================== 坐标系内置安全数学引擎 ===========================
  // NOTE: 单源内嵌于 whiteboard-ink-engine.js，确保本机已打包服务端静态白名单零 404，
  // 同时在浏览器中暴露为 window.WhiteboardMathEngine，并由 whiteboard-math-engine.js 复导出。

  function createWhiteboardMathEngine() {
    const MATH_FUNCS = Object.freeze({
      sin: (x) => Math.sin(x),
      cos: (x) => Math.cos(x),
      tan: (x) => Math.tan(x),
      cot: (x) => 1 / Math.tan(x),
      sec: (x) => 1 / Math.cos(x),
      csc: (x) => 1 / Math.sin(x),
      asin: (x) => Math.asin(x),
      acos: (x) => Math.acos(x),
      atan: (x) => Math.atan(x),
      sinh: (x) => Math.sinh(x),
      cosh: (x) => Math.cosh(x),
      tanh: (x) => Math.tanh(x),
      sqrt: (x) => (x < 0 ? NaN : Math.sqrt(x)),
      cbrt: (x) => Math.cbrt(x),
      abs: (x) => Math.abs(x),
      ln: (x) => (x <= 0 ? NaN : Math.log(x)),
      log: (x, base) => {
        if (x <= 0) return NaN;
        if (base !== undefined) {
          if (base <= 0 || Math.abs(base - 1) < 1e-12) return NaN;
          return Math.log(x) / Math.log(base);
        }
        return Math.log10(x);
      },
      log10: (x) => (x <= 0 ? NaN : Math.log10(x)),
      log2: (x) => (x <= 0 ? NaN : Math.log2(x)),
      exp: (x) => Math.exp(x),
      floor: (x) => Math.floor(x),
      ceil: (x) => Math.ceil(x),
      round: (x) => Math.round(x),
      sign: (x) => Math.sign(x),
    });

    const FUNC_NAMES = Object.keys(MATH_FUNCS).sort((a, b) => b.length - a.length);

    function readBraceGroup(str, idx) {
      let i = idx;
      while (i < str.length && /\s/.test(str[i])) i += 1;
      if (i >= str.length) return null;
      if (str[i] !== '{') {
        if (str[i] === '\\') {
          const m = str.slice(i).match(/^\\[a-zA-Z]+/);
          if (m) return { content: m[0], nextIdx: i + m[0].length };
        }
        return { content: str[i], nextIdx: i + 1 };
      }
      let depth = 0;
      const start = i + 1;
      for (let j = i; j < str.length; j += 1) {
        if (str[j] === '{') depth += 1;
        else if (str[j] === '}') {
          depth -= 1;
          if (depth === 0) {
            return { content: str.slice(start, j), nextIdx: j + 1 };
          }
        }
      }
      return null;
    }

    function expandLatexMacros(raw) {
      let s = String(raw || '');
      for (let pass = 0; pass < 10; pass += 1) {
        let changed = false;

        const fracIdx = s.search(/\\[dt]?frac(?![a-zA-Z])/);
        if (fracIdx >= 0) {
          const cmdMatch = s.slice(fracIdx).match(/^\\[dt]?frac/);
          const afterCmd = fracIdx + cmdMatch[0].length;
          const g1 = readBraceGroup(s, afterCmd);
          const g2 = g1 ? readBraceGroup(s, g1.nextIdx) : null;
          if (g1 && g2) {
            s = `${s.slice(0, fracIdx)}((${g1.content})/(${g2.content}))${s.slice(g2.nextIdx)}`;
            changed = true;
            continue;
          }
        }

        const sqrtIdx = s.search(/\\sqrt(?![a-zA-Z])/);
        if (sqrtIdx >= 0) {
          let pos = sqrtIdx + 5;
          while (pos < s.length && /\s/.test(s[pos])) pos += 1;
          let rootN = null;
          if (s[pos] === '[') {
            const closeBr = s.indexOf(']', pos + 1);
            if (closeBr > pos) {
              rootN = s.slice(pos + 1, closeBr).trim();
              pos = closeBr + 1;
            }
          }
          const g = readBraceGroup(s, pos);
          if (g) {
            const repl = rootN ? `((${g.content})^(1/(${rootN})))` : `sqrt(${g.content})`;
            s = `${s.slice(0, sqrtIdx)}${repl}${s.slice(g.nextIdx)}`;
            changed = true;
            continue;
          }
        }

        const logBaseMatch = s.match(/(?:\\)?log_\{([^}]+)\}\s*(\{[^}]+\}|\([^)]+\)|[a-zA-Z0-9.]+)/);
        if (logBaseMatch) {
          const base = logBaseMatch[1];
          let arg = logBaseMatch[2];
          if (arg.startsWith('{') && arg.endsWith('}')) arg = arg.slice(1, -1);
          else if (arg.startsWith('(') && arg.endsWith(')')) arg = arg.slice(1, -1);
          s = s.slice(0, logBaseMatch.index) + `log((${arg}),(${base}))` + s.slice(logBaseMatch.index + logBaseMatch[0].length);
          changed = true;
          continue;
        }

        if (!changed) break;
      }
      return s;
    }

    function convertAbsBars(expr) {
      const s = String(expr || '');
      if (!s.includes('|')) return s;
      const out = [];
      let openCount = 0;
      for (let i = 0; i < s.length; i += 1) {
        if (s[i] !== '|') {
          out.push(s[i]);
          continue;
        }
        let prev = '';
        for (let j = out.length - 1; j >= 0; j -= 1) {
          if (!/\s/.test(out[j])) {
            prev = out[j];
            break;
          }
        }
        const startsAbs = openCount === 0 || !prev || '+-*/^=(,'.includes(prev);
        if (startsAbs) {
          out.push('abs(');
          openCount += 1;
        } else {
          out.push(')');
          openCount = Math.max(0, openCount - 1);
        }
      }
      while (openCount > 0) {
        out.push(')');
        openCount -= 1;
      }
      return out.join('');
    }

    function normalizeMathExpression(raw) {
      let s = String(raw || '').trim();
      if (!s) return '';
      s = s.replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '');
      s = s.replace(/^\\\(|\\\)$/g, '').replace(/^\\\[|\\\]$/g, '').trim();
      s = s
        .replace(/[＝]/g, '=')
        .replace(/[＋]/g, '+')
        .replace(/[－−–—]/g, '-')
        .replace(/[×·•∗]/g, '*')
        .replace(/[÷／]/g, '/')
        .replace(/[（]/g, '(')
        .replace(/[）]/g, ')')
        .replace(/[，]/g, ',')
        .replace(/²/g, '^2')
        .replace(/³/g, '^3')
        .replace(/⁴/g, '^4')
        .replace(/π/g, 'pi')
        .replace(/√\s*\(/g, 'sqrt(')
        .replace(/√\s*([a-zA-Z0-9.]+)/g, 'sqrt($1)');

      s = s
        .replace(/\\left\s*\|/g, '|')
        .replace(/\\right\s*\|/g, '|')
        .replace(/\\left\b/g, '')
        .replace(/\\right\b/g, '')
        .replace(/\\(?:displaystyle|textstyle|quad|qquad|space)\b/g, ' ')
        .replace(/\\[,;:!]/g, ' ')
        .replace(/\\cdot\b|\\times\b/g, '*')
        .replace(/\\div\b/g, '/')
        .replace(/\\pm\b/g, '+')
        .replace(/\\pi\b/g, 'pi')
        .replace(/\\arcsin\b/g, 'asin')
        .replace(/\\arccos\b/g, 'acos')
        .replace(/\\arctan\b/g, 'atan')
        .replace(/\\(sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|ln|log|exp|abs|floor|ceil|round)\b/g, '$1')
        .replace(/\\lvert\b|\\rvert\b|\\mid\b/g, '|');

      s = expandLatexMacros(s);
      s = s.replace(/\{/g, '(').replace(/\}/g, ')');

      s = s.replace(
        /\b(sin|cos|tan|cot|sec|csc|ln|log)\s*\^\s*(\([^)]+\)|-?\d+(?:\.\d+)?)\s*(\([^)]+\)|[a-zA-Z](?:\^\d+)?)/g,
        '($1($3))^($2)',
      );

      s = s.replace(/^[fghFGH]\s*\(\s*x\s*\)\s*=/, 'y=');
      s = s.replace(/^[fghFGH]\s*\(\s*y\s*\)\s*=/, 'x=');

      s = convertAbsBars(s);
      return s.replace(/\s+/g, ' ').trim();
    }

    /**
     * 将日常或混合 LaTeX 数学输入转为适合 KaTeX 渲染的 LaTeX 字符串
     */
    function expressionToLatex(raw) {
      let s = String(raw || '').trim();
      if (!s) return '';
      s = s.replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '');
      s = s.replace(/^\\\(|\\\)$/g, '').replace(/^\\\[|\\\]$/g, '').trim();
      s = s
        .replace(/[＝]/g, '=')
        .replace(/[＋]/g, '+')
        .replace(/[－−–—]/g, '-')
        .replace(/[×]/g, '\\times ')
        .replace(/[÷]/g, '\\div ')
        .replace(/[（]/g, '(')
        .replace(/[）]/g, ')')
        .replace(/²/g, '^2')
        .replace(/³/g, '^3')
        .replace(/⁴/g, '^4')
        .replace(/π/g, '\\pi ')
        .replace(/√\s*\(([^()]+)\)/g, '\\sqrt{$1}')
        .replace(/√\s*([a-zA-Z0-9.]+)/g, '\\sqrt{$1}');
      // 保留已有 LaTeX 命令，补全裸函数与常量
      s = s
        .replace(/(^|[^\\])\b(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|cot|sec|csc|ln|log)\b/g, '$1\\$2')
        .replace(/(^|[^\\])\bpi\b/gi, '$1\\pi ')
        .replace(/(^|[^\\])\bsqrt\s*\(([^()]+)\)/g, '$1\\sqrt{$2}')
        .replace(/\^\s*\(([^()]+)\)/g, '^{$1}')
        .replace(/\^\s*(-[a-zA-Z0-9.]+)/g, '^{$1}')
        .replace(/\*/g, '\\cdot ');
      return s;
    }

    function tokenizeExpression(expr) {
      const rawTokens = [];
      let i = 0;
      const n = expr.length;
      while (i < n) {
        const ch = expr[i];
        if (/\s/.test(ch)) {
          i += 1;
          continue;
        }
        if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(expr[i + 1]))) {
          let j = i;
          while (j < n && /[0-9.]/.test(expr[j])) j += 1;
          const val = Number(expr.slice(i, j));
          if (!Number.isFinite(val)) return { error: `非法数字: ${expr.slice(i, j)}` };
          rawTokens.push({ type: 'num', value: val });
          i = j;
          continue;
        }
        if (/[a-zA-Z]/.test(ch)) {
          let matched = false;
          const tail = expr.slice(i);
          for (let fi = 0; fi < FUNC_NAMES.length; fi += 1) {
            const fn = FUNC_NAMES[fi];
            if (tail.toLowerCase().startsWith(fn)) {
              const after = tail[fn.length] || '';
              if (!/[a-zA-Z]/.test(after) || after === 'x' || after === 'y' || after === 'X' || after === 'Y') {
                rawTokens.push({ type: 'func', value: fn });
                i += fn.length;
                matched = true;
                break;
              }
            }
          }
          if (matched) continue;
          if (/^pi(?![a-zA-Z])/i.test(tail)) {
            rawTokens.push({ type: 'const', value: Math.PI, name: 'pi' });
            i += 2;
            continue;
          }
          const lower = ch.toLowerCase();
          if (lower === 'x' || lower === 'y') {
            rawTokens.push({ type: 'var', value: lower });
            i += 1;
            continue;
          }
          if (lower === 'e') {
            rawTokens.push({ type: 'const', value: Math.E, name: 'e' });
            i += 1;
            continue;
          }
          return { error: `暂不支持未知符号「${ch}」，请使用 x、y 及常用初等函数` };
        }
        if ('+-*/^'.includes(ch)) {
          rawTokens.push({ type: 'op', value: ch });
          i += 1;
          continue;
        }
        if (ch === '(') {
          rawTokens.push({ type: 'lparen', value: '(' });
          i += 1;
          continue;
        }
        if (ch === ')') {
          rawTokens.push({ type: 'rparen', value: ')' });
          i += 1;
          continue;
        }
        if (ch === ',') {
          rawTokens.push({ type: 'comma', value: ',' });
          i += 1;
          continue;
        }
        return { error: `无法识别字符「${ch}」` };
      }

      const tokens = [];
      const isLeftValue = (t) => t.type === 'num' || t.type === 'var' || t.type === 'const' || t.type === 'rparen';
      const isRightValue = (t) => t.type === 'num' || t.type === 'var' || t.type === 'const' || t.type === 'func' || t.type === 'lparen';
      for (let k = 0; k < rawTokens.length; k += 1) {
        const cur = rawTokens[k];
        if (tokens.length > 0) {
          const prev = tokens[tokens.length - 1];
          if (isLeftValue(prev) && isRightValue(cur)) {
            tokens.push({ type: 'op', value: '*', implicit: true });
          }
        }
        tokens.push(cur);
      }
      return { tokens };
    }

    function parseAstFromTokens(tokens) {
      let pos = 0;
      const peek = (offset = 0) => tokens[pos + offset] || null;
      const consume = () => {
        const t = tokens[pos];
        pos += 1;
        return t;
      };

      function parseAddSub() {
        let left = parseMulDiv();
        while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
          const op = consume().value;
          const right = parseMulDiv();
          left = { kind: 'bin', op, left, right };
        }
        return left;
      }

      function parseMulDiv() {
        let left = parseUnary();
        while (peek() && peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
          const op = consume().value;
          const right = parseUnary();
          left = { kind: 'bin', op, left, right };
        }
        return left;
      }

      function parseUnary() {
        if (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
          const op = consume().value;
          const arg = parseUnary();
          return op === '-' ? { kind: 'neg', arg } : arg;
        }
        return parsePower();
      }

      function parsePower() {
        const base = parsePrimary();
        if (peek() && peek().type === 'op' && peek().value === '^') {
          consume();
          const exp = parseUnary();
          return { kind: 'bin', op: '^', left: base, right: exp };
        }
        return base;
      }

      function parsePrimary() {
        const t = peek();
        if (!t) throw new Error('表达式不完整');
        if (t.type === 'num' || t.type === 'const') {
          consume();
          return { kind: 'num', value: t.value };
        }
        if (t.type === 'var') {
          consume();
          return { kind: 'var', name: t.value };
        }
        if (t.type === 'func') {
          const fn = consume().value;
          if (peek() && peek().type === 'lparen') {
            consume();
            const args = [parseAddSub()];
            while (peek() && peek().type === 'comma') {
              consume();
              args.push(parseAddSub());
            }
            if (!peek() || peek().type !== 'rparen') throw new Error(`函数 ${fn} 缺少右括号`);
            consume();
            return { kind: 'call', fn, args };
          }
          // 无括号惯例（如 sin x, sin 2x），紧邻隐式系数乘法绑定进参数，但不吞并后续新函数（如 sin x cos x）
          let arg = parsePower();
          while (
            peek()
            && peek().type === 'op'
            && peek().value === '*'
            && peek().implicit
            && peek(1)
            && peek(1).type !== 'func'
          ) {
            consume();
            const rhs = parsePower();
            arg = { kind: 'bin', op: '*', left: arg, right: rhs };
          }
          return { kind: 'call', fn, args: [arg] };
        }
        if (t.type === 'lparen') {
          consume();
          const inner = parseAddSub();
          if (!peek() || peek().type !== 'rparen') throw new Error('括号未闭合');
          consume();
          return inner;
        }
        throw new Error(`意外符号: ${t.value}`);
      }

      const root = parseAddSub();
      if (pos < tokens.length) {
        throw new Error(`存在多余符号: ${tokens[pos].value}`);
      }
      return root;
    }

    function collectAstVars(node, out = new Set()) {
      if (!node) return out;
      if (node.kind === 'var') out.add(node.name);
      else if (node.kind === 'neg') collectAstVars(node.arg, out);
      else if (node.kind === 'bin') {
        collectAstVars(node.left, out);
        collectAstVars(node.right, out);
      } else if (node.kind === 'call') {
        for (let i = 0; i < node.args.length; i += 1) collectAstVars(node.args[i], out);
      }
      return out;
    }

    function evalAst(node, x, y = 0) {
      if (!node) return NaN;
      switch (node.kind) {
        case 'num':
          return node.value;
        case 'var':
          return node.name === 'x' ? x : y;
        case 'neg':
          return -evalAst(node.arg, x, y);
        case 'bin': {
          const l = evalAst(node.left, x, y);
          const r = evalAst(node.right, x, y);
          if (!Number.isFinite(l) || !Number.isFinite(r)) return NaN;
          if (node.op === '+') return l + r;
          if (node.op === '-') return l - r;
          if (node.op === '*') return l * r;
          if (node.op === '/') return Math.abs(r) < 1e-12 ? NaN : l / r;
          if (node.op === '^') {
            if (l < 0 && !Number.isInteger(r)) {
              const inv = 1 / r;
              if (Number.isFinite(inv) && Math.abs(inv - Math.round(inv)) < 1e-6 && Math.round(inv) % 2 !== 0) {
                return -Math.pow(-l, r);
              }
              return NaN;
            }
            return Math.pow(l, r);
          }
          return NaN;
        }
        case 'call': {
          const fn = MATH_FUNCS[node.fn];
          if (!fn) return NaN;
          const a0 = evalAst(node.args[0], x, y);
          if (node.args.length >= 2) {
            const a1 = evalAst(node.args[1], x, y);
            return fn(a0, a1);
          }
          return fn(a0);
        }
        default:
          return NaN;
      }
    }

    function compileSubExpression(exprStr) {
      const tokRes = tokenizeExpression(exprStr);
      if (tokRes.error) return { error: tokRes.error };
      if (!tokRes.tokens.length) return { error: '公式不能为空' };
      try {
        const ast = parseAstFromTokens(tokRes.tokens);
        return { ast, vars: collectAstVars(ast) };
      } catch (err) {
        return { error: err?.message || '无法解析该数学表达式' };
      }
    }

    function parseMathEquation(rawInput) {
      const normalized = normalizeMathExpression(rawInput);
      if (!normalized) return { ok: false, error: '请输入或手写数学公式' };
      const eqParts = normalized.split('=');
      if (eqParts.length > 2) {
        return { ok: false, error: '暂不支持连等式，请输入单个方程（如 y = x^2 - 1）' };
      }

      if (eqParts.length === 1) {
        const compiled = compileSubExpression(eqParts[0]);
        if (compiled.error) return { ok: false, error: compiled.error };
        if (compiled.vars.has('y') && !compiled.vars.has('x')) {
          return {
            ok: true,
            mode: 'explicit_x',
            normalized: `x = ${eqParts[0]}`,
            displayExpr: rawInput.trim(),
            evalX: (y) => evalAst(compiled.ast, 0, y),
            evalImplicit: (x, y) => x - evalAst(compiled.ast, 0, y),
            ast: compiled.ast,
          };
        }
        return {
          ok: true,
          mode: 'explicit_y',
          normalized: `y = ${eqParts[0]}`,
          displayExpr: rawInput.trim(),
          evalY: (x) => evalAst(compiled.ast, x, 0),
          evalImplicit: (x, y) => y - evalAst(compiled.ast, x, 0),
          ast: compiled.ast,
        };
      }

      const lhsStr = eqParts[0].trim();
      const rhsStr = eqParts[1].trim();
      const lhs = compileSubExpression(lhsStr);
      if (lhs.error) return { ok: false, error: `等号左侧：${lhs.error}` };
      const rhs = compileSubExpression(rhsStr);
      if (rhs.error) return { ok: false, error: `等号右侧：${rhs.error}` };

      if (lhs.ast.kind === 'var' && lhs.ast.name === 'y' && !rhs.vars.has('y')) {
        return {
          ok: true,
          mode: 'explicit_y',
          normalized,
          displayExpr: rawInput.trim(),
          evalY: (x) => evalAst(rhs.ast, x, 0),
          evalImplicit: (x, y) => y - evalAst(rhs.ast, x, 0),
          ast: rhs.ast,
        };
      }
      if (rhs.ast.kind === 'var' && rhs.ast.name === 'y' && !lhs.vars.has('y')) {
        return {
          ok: true,
          mode: 'explicit_y',
          normalized,
          displayExpr: rawInput.trim(),
          evalY: (x) => evalAst(lhs.ast, x, 0),
          evalImplicit: (x, y) => y - evalAst(lhs.ast, x, 0),
          ast: lhs.ast,
        };
      }

      if (lhs.ast.kind === 'var' && lhs.ast.name === 'x' && !rhs.vars.has('x')) {
        return {
          ok: true,
          mode: 'explicit_x',
          normalized,
          displayExpr: rawInput.trim(),
          evalX: (y) => evalAst(rhs.ast, 0, y),
          evalImplicit: (x, y) => x - evalAst(rhs.ast, 0, y),
          ast: rhs.ast,
        };
      }
      if (rhs.ast.kind === 'var' && rhs.ast.name === 'x' && !lhs.vars.has('x')) {
        return {
          ok: true,
          mode: 'explicit_x',
          normalized,
          displayExpr: rawInput.trim(),
          evalX: (y) => evalAst(lhs.ast, 0, y),
          evalImplicit: (x, y) => x - evalAst(lhs.ast, 0, y),
          ast: lhs.ast,
        };
      }

      const diffAst = { kind: 'bin', op: '-', left: lhs.ast, right: rhs.ast };
      return {
        ok: true,
        mode: 'implicit',
        normalized,
        displayExpr: rawInput.trim(),
        evalImplicit: (x, y) => evalAst(diffAst, x, y),
        ast: diffAst,
      };
    }

    function stitchSegmentsToPolylines(segs, eps = 1e-4) {
      if (!segs.length) return [];
      const bucket = Math.max(1e-5, eps * 2);
      const cellKey = (ix, iy) => `${ix}:${iy}`;
      const used = new Uint8Array(segs.length);
      const endpointMap = new Map();
      const addMap = (p, idx) => {
        const ix = Math.floor(p.x / bucket);
        const iy = Math.floor(p.y / bucket);
        const key = cellKey(ix, iy);
        let arr = endpointMap.get(key);
        if (!arr) {
          arr = [];
          endpointMap.set(key, arr);
        }
        arr.push(idx);
      };
      for (let i = 0; i < segs.length; i += 1) {
        addMap(segs[i][0], i);
        addMap(segs[i][1], i);
      }

      const chains = [];
      const popNext = (pt) => {
        const ix = Math.floor(pt.x / bucket);
        const iy = Math.floor(pt.y / bucket);
        let bestIdx = -1;
        let bestDist = bucket * 1.45;
        let bestOther = null;
        for (let dx = -1; dx <= 1; dx += 1) {
          for (let dy = -1; dy <= 1; dy += 1) {
            const list = endpointMap.get(cellKey(ix + dx, iy + dy));
            if (!list) continue;
            for (let i = 0; i < list.length; i += 1) {
              const idx = list[i];
              if (used[idx]) continue;
              const [a, b] = segs[idx];
              const da = Math.hypot(a.x - pt.x, a.y - pt.y);
              const db = Math.hypot(b.x - pt.x, b.y - pt.y);
              const d = Math.min(da, db);
              if (d <= bestDist) {
                bestDist = d;
                bestIdx = idx;
                bestOther = da <= db ? b : a;
              }
            }
          }
        }
        if (bestIdx >= 0) {
          used[bestIdx] = 1;
          return bestOther;
        }
        return null;
      };

      for (let i = 0; i < segs.length; i += 1) {
        if (used[i]) continue;
        used[i] = 1;
        const chain = [segs[i][0], segs[i][1]];
        let nextPt = popNext(chain[chain.length - 1]);
        while (nextPt) {
          chain.push(nextPt);
          nextPt = popNext(nextPt);
        }
        let prevPt = popNext(chain[0]);
        while (prevPt) {
          chain.unshift(prevPt);
          prevPt = popNext(prevPt);
        }
        if (chain.length >= 2) chains.push(chain);
      }
      return chains;
    }

    function sampleEquationMathPolylines(parsed, bounds, options = {}) {
      if (!parsed || !parsed.ok || !bounds) return [];
      const xMin = Number(bounds.xMin);
      const xMax = Number(bounds.xMax);
      const yMin = Number(bounds.yMin);
      const yMax = Number(bounds.yMax);
      if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || !Number.isFinite(yMin) || !Number.isFinite(yMax)) return [];
      const spanX = xMax - xMin;
      const spanY = yMax - yMin;
      if (spanX <= 1e-4 || spanY <= 1e-4) return [];

      if (parsed.mode === 'explicit_y') {
        const steps = Math.max(120, Math.min(480, Number(options.steps) || 260));
        const clipMargin = spanY * 0.04;
        const loY = yMin - clipMargin;
        const hiY = yMax + clipMargin;
        const jumpLimit = spanY * 0.72;
        const polylines = [];
        let current = [];
        let prevX = null;
        let prevY = null;

        const pushSeg = () => {
          if (current.length >= 2) polylines.push(current);
          current = [];
        };

        const clampY = (y) => Math.max(yMin, Math.min(yMax, y));

        const refineBoundary = (xa, ya, xb, yb, targetY) => {
          let a = xa;
          let b = xb;
          let fa = ya - targetY;
          for (let iter = 0; iter < 10; iter += 1) {
            const m = (a + b) * 0.5;
            const ym = parsed.evalY(m);
            if (!Number.isFinite(ym)) break;
            const fm = ym - targetY;
            if ((fa <= 0 && fm <= 0) || (fa >= 0 && fm >= 0)) {
              a = m;
              fa = fm;
            } else {
              b = m;
            }
          }
          return { x: (a + b) * 0.5, y: clampY(targetY) };
        };

        for (let i = 0; i <= steps; i += 1) {
          const x = xMin + (spanX * i) / steps;
          const y = parsed.evalY(x);
          const valid = Number.isFinite(y) && Math.abs(y) < 1e7;
          const inView = valid && y >= loY && y <= hiY;

          if (!valid) {
            pushSeg();
            prevX = null;
            prevY = null;
            continue;
          }

          if (prevX !== null && prevY !== null) {
            const dy = Math.abs(y - prevY);
            const midY = parsed.evalY((prevX + x) * 0.5);
            const isAsymptoteJump = dy > jumpLimit
              && (!Number.isFinite(midY) || Math.abs(midY) > Math.max(Math.abs(y), Math.abs(prevY)) * 0.9 || (y * prevY < 0 && dy > spanY * 1.1));
            if (isAsymptoteJump) {
              pushSeg();
              if (inView) current.push({ x, y: clampY(y) });
              prevX = x;
              prevY = y;
              continue;
            }

            const prevIn = prevY >= loY && prevY <= hiY;
            if (!prevIn && inView) {
              const boundY = prevY > hiY ? yMax : yMin;
              current.push(refineBoundary(prevX, prevY, x, y, boundY));
              current.push({ x, y: clampY(y) });
            } else if (prevIn && !inView) {
              const boundY = y > hiY ? yMax : yMin;
              current.push(refineBoundary(prevX, prevY, x, y, boundY));
              pushSeg();
            } else if (inView) {
              current.push({ x, y: clampY(y) });
            }
          } else if (inView) {
            current.push({ x, y: clampY(y) });
          }

          prevX = x;
          prevY = y;
        }
        pushSeg();
        return polylines;
      }

      if (parsed.mode === 'explicit_x') {
        const steps = Math.max(120, Math.min(480, Number(options.steps) || 240));
        const clipMargin = spanX * 0.04;
        const loX = xMin - clipMargin;
        const hiX = xMax + clipMargin;
        const jumpLimit = spanX * 0.72;
        const polylines = [];
        let current = [];
        let prevX = null;
        const pushSeg = () => {
          if (current.length >= 2) polylines.push(current);
          current = [];
        };
        const clampX = (x) => Math.max(xMin, Math.min(xMax, x));

        for (let i = 0; i <= steps; i += 1) {
          const y = yMin + (spanY * i) / steps;
          const x = parsed.evalX(y);
          const valid = Number.isFinite(x) && Math.abs(x) < 1e7;
          const inView = valid && x >= loX && x <= hiX;
          if (!valid) {
            pushSeg();
            prevX = null;
            continue;
          }
          if (prevX !== null && Math.abs(x - prevX) > jumpLimit) {
            pushSeg();
          }
          if (inView) {
            current.push({ x: clampX(x), y });
          } else {
            pushSeg();
          }
          prevX = x;
        }
        pushSeg();
        return polylines;
      }

      const gridN = Math.max(36, Math.min(96, Number(options.implicitGrid) || 68));
      const vals = new Float64Array((gridN + 1) * (gridN + 1));
      const dx = spanX / gridN;
      const dy = spanY / gridN;
      for (let gy = 0; gy <= gridN; gy += 1) {
        const y = yMin + gy * dy;
        const rowOff = gy * (gridN + 1);
        for (let gx = 0; gx <= gridN; gx += 1) {
          const x = xMin + gx * dx;
          vals[rowOff + gx] = parsed.evalImplicit(x, y);
        }
      }

      const rawSegs = [];
      const interpEdge = (x0, y0, v0, x1, y1, v1) => {
        const denom = v0 - v1;
        const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, v0 / denom)) : 0.5;
        return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t };
      };

      for (let gy = 0; gy < gridN; gy += 1) {
        const y0 = yMin + gy * dy;
        const y1 = y0 + dy;
        const r0 = gy * (gridN + 1);
        const r1 = (gy + 1) * (gridN + 1);
        for (let gx = 0; gx < gridN; gx += 1) {
          const v00 = vals[r0 + gx];
          const v10 = vals[r0 + gx + 1];
          const v11 = vals[r1 + gx + 1];
          const v01 = vals[r1 + gx];
          if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v11) || !Number.isFinite(v01)) continue;
          const maxAbs = Math.max(Math.abs(v00), Math.abs(v10), Math.abs(v11), Math.abs(v01));
          if (maxAbs > 1e6) continue;

          const mask = (v00 > 0 ? 1 : 0) | (v10 > 0 ? 2 : 0) | (v11 > 0 ? 4 : 0) | (v01 > 0 ? 8 : 0);
          if (mask === 0 || mask === 15) continue;

          const x0 = xMin + gx * dx;
          const x1 = x0 + dx;
          const pts = [];
          if ((v00 > 0) !== (v10 > 0)) pts.push(interpEdge(x0, y0, v00, x1, y0, v10));
          if ((v10 > 0) !== (v11 > 0)) pts.push(interpEdge(x1, y0, v10, x1, y1, v11));
          if ((v11 > 0) !== (v01 > 0)) pts.push(interpEdge(x1, y1, v11, x0, y1, v01));
          if ((v01 > 0) !== (v00 > 0)) pts.push(interpEdge(x0, y1, v01, x0, y0, v00));

          if (pts.length === 2) {
            rawSegs.push([pts[0], pts[1]]);
          } else if (pts.length === 4) {
            const vc = parsed.evalImplicit((x0 + x1) * 0.5, (y0 + y1) * 0.5);
            if (Number.isFinite(vc) && ((vc > 0) === (v00 > 0))) {
              rawSegs.push([pts[0], pts[3]]);
              rawSegs.push([pts[1], pts[2]]);
            } else {
              rawSegs.push([pts[0], pts[1]]);
              rawSegs.push([pts[2], pts[3]]);
            }
          }
        }
      }

      return stitchSegmentsToPolylines(rawSegs, Math.min(dx, dy) * 0.18);
    }

    function findEquationFeatures(parsed, bounds) {
      if (!parsed || !parsed.ok || !bounds) return [];
      const { xMin, xMax, yMin, yMax } = bounds;
      const features = [];
      const pushUnique = (gx, gy, kind, label) => {
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) return;
        if (gx < xMin - 1e-4 || gx > xMax + 1e-4 || gy < yMin - 1e-4 || gy > yMax + 1e-4) return;
        const rx = Math.abs(gx) < 1e-4 ? 0 : Math.round(gx * 1000) / 1000;
        const ry = Math.abs(gy) < 1e-4 ? 0 : Math.round(gy * 1000) / 1000;
        if (features.some((f) => Math.hypot(f.gx - rx, f.gy - ry) < 0.08)) return;
        features.push({ gx: rx, gy: ry, kind, label });
      };

      if (parsed.mode === 'explicit_y') {
        if (xMin <= 0 && xMax >= 0) {
          const y0 = parsed.evalY(0);
          if (Number.isFinite(y0) && y0 >= yMin && y0 <= yMax) {
            pushUnique(0, y0, 'intercept', '截距');
          }
        }
        const steps = 180;
        const spanX = xMax - xMin;
        const xs = new Array(steps + 1);
        const ys = new Array(steps + 1);
        for (let i = 0; i <= steps; i += 1) {
          xs[i] = xMin + (spanX * i) / steps;
          ys[i] = parsed.evalY(xs[i]);
        }

        const bisectRoot = (a, b, fa) => {
          let lo = a;
          let hi = b;
          let flo = fa;
          for (let k = 0; k < 22; k += 1) {
            const m = (lo + hi) * 0.5;
            const fm = parsed.evalY(m);
            if (!Number.isFinite(fm)) return NaN;
            if ((flo <= 0 && fm <= 0) || (flo >= 0 && fm >= 0)) {
              lo = m;
              flo = fm;
            } else {
              hi = m;
            }
          }
          const root = (lo + hi) * 0.5;
          return Math.abs(parsed.evalY(root)) < 0.25 ? root : NaN;
        };

        const refineExtremum = (a, b, isMax) => {
          const phi = 0.6180339887498949;
          let lo = a;
          let hi = b;
          for (let k = 0; k < 18; k += 1) {
            const c = hi - (hi - lo) * phi;
            const d = lo + (hi - lo) * phi;
            const fc = parsed.evalY(c);
            const fd = parsed.evalY(d);
            if (!Number.isFinite(fc) || !Number.isFinite(fd)) return NaN;
            if (isMax ? (fc > fd) : (fc < fd)) hi = d;
            else lo = c;
          }
          return (lo + hi) * 0.5;
        };

        for (let i = 1; i <= steps; i += 1) {
          const yA = ys[i - 1];
          const yB = ys[i];
          if (!Number.isFinite(yA) || !Number.isFinite(yB)) continue;
          if ((yA <= 0 && yB >= 0) || (yA >= 0 && yB <= 0)) {
            if (Math.abs(yB - yA) < (yMax - yMin) * 0.8) {
              const r = bisectRoot(xs[i - 1], xs[i], yA);
              if (Number.isFinite(r)) pushUnique(r, 0, 'root', '零点');
            }
          }
          if (i >= 2 && Number.isFinite(ys[i - 2])) {
            const y0 = ys[i - 2];
            const isLocalMax = yA > y0 && yA >= yB && (yA - y0) < (yMax - yMin) * 0.5;
            const isLocalMin = yA < y0 && yA <= yB && (y0 - yA) < (yMax - yMin) * 0.5;
            if (isLocalMax || isLocalMin) {
              const ex = refineExtremum(xs[i - 2], xs[i], isLocalMax);
              const ey = parsed.evalY(ex);
              if (Number.isFinite(ex) && Number.isFinite(ey)) {
                pushUnique(ex, ey, Math.abs(ey) < 1e-3 ? 'root' : 'extremum', Math.abs(ey) < 1e-3 ? '零点/顶点' : '极值点');
              }
            }
          }
        }
      }
      return features;
    }

    function findPairwiseIntersections(parsedA, parsedB, bounds, polylinesA = null, polylinesB = null) {
      if (!parsedA?.ok || !parsedB?.ok || !bounds) return [];
      const { xMin, xMax, yMin, yMax } = bounds;
      const out = [];
      const pushUnique = (gx, gy) => {
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) return;
        if (gx < xMin - 1e-3 || gx > xMax + 1e-3 || gy < yMin - 1e-3 || gy > yMax + 1e-3) return;
        const rx = Math.abs(gx) < 1e-4 ? 0 : Math.round(gx * 1000) / 1000;
        const ry = Math.abs(gy) < 1e-4 ? 0 : Math.round(gy * 1000) / 1000;
        if (out.some((p) => Math.hypot(p.gx - rx, p.gy - ry) < 0.08)) return;
        out.push({ gx: rx, gy: ry, kind: 'intersection', label: '交点' });
      };

      if (parsedA.mode === 'explicit_y' || parsedB.mode === 'explicit_y') {
        const exp = parsedA.mode === 'explicit_y' ? parsedA : parsedB;
        const other = parsedA.mode === 'explicit_y' ? parsedB : parsedA;
        const evalDiff = (x) => {
          const y = exp.evalY(x);
          if (!Number.isFinite(y)) return NaN;
          if (other.mode === 'explicit_y') {
            const y2 = other.evalY(x);
            return Number.isFinite(y2) ? (y - y2) : NaN;
          }
          return other.evalImplicit(x, y);
        };
        const steps = 220;
        const spanX = xMax - xMin;
        let prevX = xMin;
        let prevD = evalDiff(prevX);
        for (let i = 1; i <= steps; i += 1) {
          const curX = xMin + (spanX * i) / steps;
          const curD = evalDiff(curX);
          if (Number.isFinite(prevD) && Number.isFinite(curD)) {
            if (Math.abs(curD) < 1e-6) {
              pushUnique(curX, exp.evalY(curX));
            } else if ((prevD < 0 && curD > 0) || (prevD > 0 && curD < 0)) {
              let lo = prevX;
              let hi = curX;
              let flo = prevD;
              for (let k = 0; k < 24; k += 1) {
                const m = (lo + hi) * 0.5;
                const fm = evalDiff(m);
                if (!Number.isFinite(fm)) break;
                if ((flo <= 0 && fm <= 0) || (flo >= 0 && fm >= 0)) {
                  lo = m;
                  flo = fm;
                } else {
                  hi = m;
                }
              }
              const mx = (lo + hi) * 0.5;
              const md = evalDiff(mx);
              if (Number.isFinite(md) && Math.abs(md) < 0.35) {
                pushUnique(mx, exp.evalY(mx));
              }
            }
          }
          prevX = curX;
          prevD = curD;
        }
        return out;
      }

      const linesA = polylinesA || sampleEquationMathPolylines(parsedA, bounds, { implicitGrid: 48 });
      const linesB = polylinesB || sampleEquationMathPolylines(parsedB, bounds, { implicitGrid: 48 });
      const segCross = (a, b, c, d) => {
        const rx = b.x - a.x;
        const ry = b.y - a.y;
        const sx = d.x - c.x;
        const sy = d.y - c.y;
        const den = rx * sy - ry * sx;
        if (Math.abs(den) < 1e-10) return null;
        const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
        const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
          return { x: a.x + t * rx, y: a.y + t * ry };
        }
        return null;
      };
      for (let i = 0; i < linesA.length; i += 1) {
        const pa = linesA[i];
        for (let ai = 1; ai < pa.length; ai += 1) {
          for (let j = 0; j < linesB.length; j += 1) {
            const pb = linesB[j];
            for (let bi = 1; bi < pb.length; bi += 1) {
              const ix = segCross(pa[ai - 1], pa[ai], pb[bi - 1], pb[bi]);
              if (ix) pushUnique(ix.x, ix.y);
            }
          }
        }
      }
      return out;
    }

    function gcdInt(a, b) {
      let x = Math.abs(Math.round(a));
      let y = Math.abs(Math.round(b));
      while (y !== 0) {
        const t = x % y;
        x = y;
        y = t;
      }
      return x || 1;
    }

    function formatExactSqrtInt(n) {
      const num = Math.round(n);
      if (num <= 0) return '0';
      const r = Math.round(Math.sqrt(num));
      if (r * r === num) return String(r);
      let out = 1;
      let rem = num;
      for (let d = 2; d * d <= rem; d += 1) {
        while (rem % (d * d) === 0) {
          out *= d;
          rem /= d * d;
        }
      }
      return out === 1 ? `√${rem}` : `${out}√${rem}`;
    }

    function formatFraction(num, den) {
      if (den === 0) return '∞';
      if (num === 0) return '0';
      const sign = (num * den < 0) ? '-' : '';
      const g = gcdInt(num, den);
      const n = Math.abs(num) / g;
      const d = Math.abs(den) / g;
      return d === 1 ? `${sign}${n}` : `${sign}${n}/${d}`;
    }

    function formatCoordNumber(v, scaleMode = 'numeric') {
      if (!Number.isFinite(v)) return '0';
      if (Math.abs(v) < 1e-4) return '0';
      if (scaleMode === 'pi') {
        const halfPiUnits = v / (Math.PI / 2);
        const nearest = Math.round(halfPiUnits);
        if (Math.abs(halfPiUnits - nearest) < 0.02) {
          if (nearest === 0) return '0';
          const sign = nearest < 0 ? '-' : '';
          const absN = Math.abs(nearest);
          if (absN === 1) return `${sign}π/2`;
          if (absN === 2) return `${sign}π`;
          if (absN % 2 === 0) return `${sign}${absN / 2}π`;
          return `${sign}${absN}π/2`;
        }
      }
      const rounded = Math.round(v * 100) / 100;
      return Number.isInteger(rounded) ? String(rounded) : String(rounded);
    }

    function describeTwoPointsGeometry(p1, p2) {
      if (!p1 || !p2) return null;
      const x1 = Number(p1.gx);
      const y1 = Number(p1.gy);
      const x2 = Number(p2.gx);
      const y2 = Number(p2.gy);
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) return null;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const distVal = Math.hypot(dx, dy);
      const bothInt = Number.isInteger(x1) && Number.isInteger(y1) && Number.isInteger(x2) && Number.isInteger(y2);
      const exactDist = bothInt ? formatExactSqrtInt(dx * dx + dy * dy) : String(Math.round(distVal * 100) / 100);
      const mid = { gx: (x1 + x2) / 2, gy: (y1 + y2) / 2 };

      let slopeText = '不存在';
      let equation = '';
      if (Math.abs(dx) < 1e-6) {
        equation = `x = ${formatCoordNumber(x1)}`;
      } else if (Math.abs(dy) < 1e-6) {
        slopeText = '0';
        equation = `y = ${formatCoordNumber(y1)}`;
      } else {
        const kVal = dy / dx;
        const bVal = y1 - kVal * x1;
        if (bothInt) {
          slopeText = formatFraction(dy, dx);
          const kTerm = slopeText === '1' ? 'x' : (slopeText === '-1' ? '-x' : `${slopeText}x`);
          const bNum = y1 * dx - dy * x1;
          const bStr = formatFraction(bNum, dx);
          if (bStr === '0') equation = `y = ${kTerm}`;
          else if (bStr.startsWith('-')) equation = `y = ${kTerm} - ${bStr.slice(1)}`;
          else equation = `y = ${kTerm} + ${bStr}`;
        } else {
          const kr = Math.round(kVal * 100) / 100;
          const br = Math.round(bVal * 100) / 100;
          slopeText = String(kr);
          const kTerm = kr === 1 ? 'x' : (kr === -1 ? '-x' : `${kr}x`);
          if (Math.abs(br) < 1e-4) equation = `y = ${kTerm}`;
          else if (br < 0) equation = `y = ${kTerm} - ${Math.abs(br)}`;
          else equation = `y = ${kTerm} + ${br}`;
        }
      }

      return {
        distance: distVal,
        exactDist,
        slopeText,
        equation,
        midpoint: mid,
      };
    }

    return {
      normalizeMathExpression,
      expressionToLatex,
      parseMathEquation,
      sampleEquationMathPolylines,
      findEquationFeatures,
      findPairwiseIntersections,
      formatCoordNumber,
      describeTwoPointsGeometry,
    };
  }

  const MathEngine = createWhiteboardMathEngine();

  return {
    MathEngine,
    dist,
    polylineLength,
    bboxOfPoints,
    pointToSegmentDist,
    segmentIntersectionPoint,
    resamplePolyline,
    resampleToCount,
    simplifyRDP,
    snapAngleRad,
    snapSegmentAngle,
    trimStationaryTail,
    computeDirectionFeatures,
    fitCircleAlgebraic,
    parabolaPointAt,
    parabolaFocus,
    parabolaDirectrixSegment,
    sampleParabolaPoints,
    hyperbolaBranchPoint,
    sampleHyperbolaBranch,
    hyperbolaFoci,
    hyperbolaAsymptoteSegments,
    fitParabola,
    fitHyperbolaFromTwoBranches,
    detectHyperbolaFromExistingBranch,
    recognizeShape,
    recognizeMultiStroke,
    adjustShapeWithPointer,
    detectScratchEraseGesture,
    dashPolyline,
    buildShapeSubpaths,
    buildJsDrawStrokeFromSubpaths,
    buildDashedFreehandStroke,
    findNearestAnchor,
    getShapeCenterPoint,
    nearestPointOnShapeContour,
    computeObjectSnap,
    computePointSnap,
    describeCircleRadiusInAxes,
    resolveSnapWithHysteresis,
    resolvePointSnapWithHysteresis,
    snapRulerAngleDeg,
    projectPointOntoRulerEdge,
    buildDirectShape,
    detectPerpendicularAxesFromArrows,
    getAxesUnitPx,
    getAxesYUnitValue,
    getAxesXUnitValue,
    axesGridToCanvas,
    axesMathToCanvas,
    axesCanvasToMath,
    getAxesMathBounds,
    clipInfiniteLineToBox,
    parsePositiveParamExpr,
    findHostAxesForShape,
    extractDataWbShapeFromLoadSaveData,
    extractDataWbShapeFromSvgMarkup,
    computeBoardAnnotationPrimitives,
    chooseEquationLabelRect,
    computeConicEquationAnchorCanvas,
    extractConicEquationInfo,
    evaluateConicEquation,
    formatLatexNum,
    applyConicParameters,
    snapConicParametersToClean,
    updateAxesProperties,
    recomputeAnchors,
    cloneShape,
    cuboidVertices,
    pyramidBaseCenter,
    snapPointToGrid,
    buildRightAngleMarkSubpath,
    inscribedPolygonVertices,
    detectInscribedPolygonOnCircle,
    snapInscribedAngle,
    unbindInscribedPolygon,
    rebindPolygonToCircle,
    buildPerpendicularBisector,
    buildTriangleAltitude,
    buildTriangleAngleBisector,
    buildTriangleMedian,
    buildTriangleCircumcircle,
    buildCircleTangent,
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
