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
    if (!armA || !armB) return null;

    const cross = validateCrossSegments(
      armA.start,
      armA.end,
      armB.start,
      armB.end,
      (armA.err + armB.err) / 2,
    );
    if (!cross) return null;
    cross.score = Math.max(0, Math.min(1, 1 - cross.error * 4));
    return cross;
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

  /**
   * 综合图形识别入口（Draw & Hold）—— #93 + #98 + #102 并行候选打分排序 + 多解释返回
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
    }

    if (!candidates.length) return null;

    const hasMildArrow = candidates.some((c) => c.kind === 'arrow' && c.mildFlick);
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
      // #98 F: 标角场景先验 —— 靠近两条射线顶点的圆弧优先于直线
      if (c.kind === 'arc' && c.angleContext) err -= 0.025;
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
    if (Array.isArray(shape.segments)) copy.segments = shape.segments.map((seg) => seg.map((p) => ({ ...p })));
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
    } else if (shape.kind === 'axes') {
      shape.anchors = [
        { x: shape.origin.x, y: shape.origin.y, kind: 'center' },
      ];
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
      const rot = Number(shape.rotation || 0);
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
        const r = Math.max(8, Math.hypot(effTarget.x - next.cx, effTarget.y - next.cy));
        next.rx = r;
        if (next.kind === 'circle') next.ry = r;
        if (next.r !== undefined) next.r = r;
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
      out.segments = shape.segments.map((seg) => seg.map((p) => [r2(p.x), r2(p.y)]));
    }
    if (shape.open) out.open = true;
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
        showAxis: Boolean(data.showAxis),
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
    segmentIntersectionPoint,
    resamplePolyline,
    resampleToCount,
    simplifyRDP,
    snapAngleRad,
    snapSegmentAngle,
    trimStationaryTail,
    computeDirectionFeatures,
    fitCircleAlgebraic,
    recognizeShape,
    recognizeMultiStroke,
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
