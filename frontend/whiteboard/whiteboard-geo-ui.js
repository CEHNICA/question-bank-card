/* ==========================================================================
 * 题有据 · 原生几何画板交互控制器与浮动工具条（方案 A · 第一期）
 *
 * 与 js-draw 主画布深度融合：
 *  - 线段/圆/点标记使用原生 jd.Stroke，字母使用原生 jd.TextComponent，
 *    因此原生参与撤销重做、toSVG 导出、toDataURL 图片导出与场景序列化。
 *  - 拖点时预览通过 editor.dispatchNoAnnounce(cmd, false) 实时替换原画布组件，
 *    松手先恢复原始组件再一次性 editor.dispatch(replaceCmd, true)，
 *    所以 Ctrl+Z 精确一步撤回整个拖动，且历史栈里没有任何中间帧。
 *  - 节点规格持久化在各组件 loadSaveData.svgAttrs 的 ['data-wb-geo', json]，
 *    字母组件记 ['data-wb-geo-label', nodeId]。索引始终从画布活元素重建。
 * ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.WhiteboardGeoUI = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GEO_ATTR = 'data-wb-geo';
  const GEO_LABEL_ATTR = 'data-wb-geo-label';
  const LABEL_FONT = 'Cambria Math, Georgia, serif';
  const LABEL_FONT_PX = 15;
  const AXES_INK = '#334155';
  const AXES_HANDLE_INK = '#1d4ed8';

  function getSvgAttr(comp, key) {
    if (!comp || typeof comp.getLoadSaveData !== 'function') return '';
    const store = comp.getLoadSaveData();
    if (!store || !Array.isArray(store.svgAttrs)) return '';
    const pair = store.svgAttrs.find((p) => Array.isArray(p) && p[0] === key);
    return pair && typeof pair[1] === 'string' ? pair[1] : '';
  }

  function setSvgAttr(comp, key, value) {
    if (!comp || typeof comp.getLoadSaveData !== 'function' || typeof comp.attachLoadSaveData !== 'function') return;
    const store = comp.getLoadSaveData();
    if (store && Array.isArray(store.svgAttrs)) {
      const pair = store.svgAttrs.find((p) => Array.isArray(p) && p[0] === key);
      if (pair) {
        pair[1] = value;
        return;
      }
    }
    comp.attachLoadSaveData('svgAttrs', [key, value]);
  }

  function deepCloneNode(n) {
    return {
      ...n,
      parents: Array.isArray(n.parents) ? n.parents.slice() : [],
    };
  }

  function valuesRoughlyEqual(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    const near = (x, y) => Math.abs(x - y) < 0.02;
    if (a.kind === 'point') return near(a.x, b.x) && near(a.y, b.y);
    if (a.kind === 'circle') return near(a.cx, b.cx) && near(a.cy, b.cy) && near(a.r, b.r);
    return near(a.start.x, b.start.x) && near(a.start.y, b.start.y) && near(a.end.x, b.end.x) && near(a.end.y, b.end.y);
  }

  function createGeoController(env) {
    const getState = env.getState || (() => ({}));
    const getEditor = env.getEditor || (() => null);
    const getCanvasHost = env.getCanvasHost || (() => null);
    const notify = env.showToast || (() => {});

    const model = {
      boundEditor: null,
      mounted: false,
      active: false,
      subTool: 'move',
      session: null,
      nodes: new Map(),          // nodeId -> nodeSpec（当前最新规格，含自由点实时 x/y）
      values: {},               // nodeId -> 计算结果
      geomCompByNode: new Map(), // nodeId -> component
      labelCompByNode: new Map(),// nodeId -> TextComponent
      compIdToNode: new Map(),   // component.getId() -> { nodeId, isLabel }
      hoverPt: null,            // 画布坐标
      hoverNodeId: null,
      drag: null,
      internalDispatch: false,
      syncScheduled: false,
      rafId: 0,
      overlayCanvas: null,
      overlayCtx: null,
      barEl: null,
      hintEl: null,
      statusEl: null,
      subButtons: new Map(),
      toggleLabelsBtn: null,
      axesBtn: null,
      hoverAxesHandle: null,
      boundDocumentKey: null,
      boundOverlayResize: null,
    };

    function E() {
      return window.WhiteboardGeoEngine;
    }
    function IE() {
      return window.WhiteboardInkEngine;
    }
    function JD() {
      return window.jsdraw;
    }

    function isGeoActive() {
      const st = getState();
      return Boolean(model.active && st.activeTool === 'geo' && getEditor());
    }

    function viewportScale() {
      const ed = getEditor();
      const f = ed?.viewport?.getScaleFactor ? ed.viewport.getScaleFactor() : 1;
      return Math.max(0.05, f || 1);
    }

    function clientToCanvas(clientX, clientY) {
      const ed = getEditor();
      const host = getCanvasHost();
      const jd = JD();
      if (!ed || !host || !jd?.Vec2) return null;
      const renderArea = host.querySelector('.imageEditorRenderArea');
      const rect = (renderArea || host).getBoundingClientRect();
      if (!rect) return null;
      const v = ed.viewport.screenToCanvas(jd.Vec2.of(clientX - rect.left, clientY - rect.top));
      return { x: v.x, y: v.y };
    }

    function canvasToOverlayPt(ptCanvas) {
      const ed = getEditor();
      const host = getCanvasHost();
      const jd = JD();
      if (!ed || !host || !jd?.Vec2 || !model.overlayCanvas) return { x: 0, y: 0 };
      const renderArea = host.querySelector('.imageEditorRenderArea');
      const canvasRect = model.overlayCanvas.getBoundingClientRect();
      const areaRect = (renderArea || host).getBoundingClientRect();
      const sp = ed.viewport.canvasToScreen(jd.Vec2.of(ptCanvas.x, ptCanvas.y));
      // viewport.canvasToScreen 返回相对渲染区左上角的屏幕像素
      return { x: sp.x + (areaRect.left - canvasRect.left), y: sp.y + (areaRect.top - canvasRect.top) };
    }

    // ----------------------- 组件构造 -----------------------

    function buildPointMarker(jd, ed, pt, hex, radiusScreen, labelHex) {
      const scale = viewportScale();
      const r = radiusScreen / scale;
      const pts = [];
      for (let i = 0; i < 28; i += 1) {
        const a = (Math.PI * 2 * i) / 28;
        pts.push({ x: pt.x + Math.cos(a) * r, y: pt.y + Math.sin(a) * r });
      }
      pts.push({ x: pts[0].x, y: pts[0].y });
      const subpaths = [{ points: pts, closed: false, fillHex: hex, colorHex: labelHex || '#ffffff', widthRatio: 0.28 }];
      return IE().buildJsDrawStrokeFromSubpaths(jd, ed.viewport, subpaths, {
        color: jd.Color4.fromHex(hex),
        widthCanvas: (1.5 / scale) / 0.28,
        isScreenSpace: false,
      });
    }

    // 视口可见范围（画布坐标）：坐标系按当前视野铺开、刻度贴着可见区域画
    function getViewportCanvasBounds() {
      const host = getCanvasHost();
      const renderArea = host?.querySelector?.('.imageEditorRenderArea') || host;
      if (!renderArea?.getBoundingClientRect) return null;
      const rect = renderArea.getBoundingClientRect();
      if (!(rect.width > 2 && rect.height > 2)) return null;
      const tl = clientToCanvas(rect.left, rect.top);
      const br = clientToCanvas(rect.right, rect.bottom);
      if (!tl || !br) return null;
      const b = {
        minX: Math.min(tl.x, br.x),
        maxX: Math.max(tl.x, br.x),
        minY: Math.min(tl.y, br.y),
        maxY: Math.max(tl.y, br.y),
      };
      if (![b.minX, b.maxX, b.minY, b.maxY].every(Number.isFinite)) return null;
      return b;
    }

    // 坐标轴可用的“安全可见范围”：顶部让开几何工具坞 + 提示条，避免 y 轴箭头和字母被工具条盖住
    function getAxesSafeBounds() {
      const b = getViewportCanvasBounds();
      if (!b) return null;
      const bar = model.barEl;
      const host = getCanvasHost();
      const area = host?.querySelector?.('.imageEditorRenderArea') || host;
      if (!bar || !area?.getBoundingClientRect) return b;
      const br = bar.getBoundingClientRect();
      const ar = area.getBoundingClientRect();
      if (!(br.width > 0 && br.height > 0) || !(ar.height > 0)) return b;
      if (br.bottom <= ar.top + ar.height * 0.45) {
        const pt = clientToCanvas(ar.left, br.bottom + 10);
        if (pt && Number.isFinite(pt.y) && pt.y > b.minY && pt.y < (b.minY + b.maxY) / 2) b.minY = pt.y;
      }
      return b;
    }

    function rayRectExit(origin, dir, rect) {
      let t = Infinity;
      if (dir.x > 1e-9) t = Math.min(t, (rect.maxX - origin.x) / dir.x);
      else if (dir.x < -1e-9) t = Math.min(t, (rect.minX - origin.x) / dir.x);
      if (dir.y > 1e-9) t = Math.min(t, (rect.maxY - origin.y) / dir.y);
      else if (dir.y < -1e-9) t = Math.min(t, (rect.minY - origin.y) / dir.y);
      return Number.isFinite(t) && t > 0 ? t : 0;
    }

    function axesExtent(frame, bounds, scale) {
      const o = frame.origin;
      const pad = 10 / scale;
      if (bounds) {
        const rect = { minX: bounds.minX + pad, maxX: bounds.maxX - pad, minY: bounds.minY + pad, maxY: bounds.maxY - pad };
        if (o.x > rect.minX && o.x < rect.maxX && o.y > rect.minY && o.y < rect.maxY) {
          return {
            inside: true,
            fwd: rayRectExit(o, frame.e1, rect),
            back: rayRectExit(o, { x: -frame.e1.x, y: -frame.e1.y }, rect),
            up: rayRectExit(o, frame.e2, rect),
            down: rayRectExit(o, { x: -frame.e2.x, y: -frame.e2.y }, rect),
          };
        }
      }
      const fb = Math.max(120, 360 / scale);
      return { inside: false, fwd: fb, back: fb, up: fb, down: fb };
    }

    function pushCircleSubpath(out, center, r, style) {
      const pts = [];
      for (let i = 0; i < 22; i += 1) {
        const a = (Math.PI * 2 * i) / 22;
        pts.push({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
      }
      pts.push({ x: pts[0].x, y: pts[0].y });
      out.push({ points: pts, closed: false, ...style });
    }

    function buildAxesSubpaths(frame, bounds, scale) {
      const ext = axesExtent(frame, bounds, scale);
      const o = frame.origin;
      const { e1, e2, unit } = frame;
      const at = (a, b) => ({ x: o.x + e1.x * a + e2.x * b, y: o.y + e1.y * a + e2.y * b });
      const xNeg = at(-ext.back, 0);
      const xPos = at(ext.fwd, 0);
      const yNeg = at(0, -ext.down);
      const yPos = at(0, ext.up);
      const out = [
        { points: [xNeg, xPos], closed: false },
        { points: [yNeg, yPos], closed: false },
      ];
      const pushHead = (tip, dir, len) => {
        if (!(len > 1)) return;
        const bx = tip.x - dir.x * len;
        const by = tip.y - dir.y * len;
        const half = len * 0.42;
        out.push({
          points: [
            { x: bx - dir.y * half, y: by + dir.x * half },
            { x: tip.x, y: tip.y },
            { x: bx + dir.y * half, y: by - dir.x * half },
          ],
          closed: false,
        });
      };
      const headLen = Math.min(9.5 / scale, Math.max(5 / scale, Math.min(ext.fwd, ext.up) * 0.06));
      if (ext.fwd > 4 / scale) pushHead(xPos, e1, Math.min(headLen, ext.fwd * 0.4));
      if (ext.up > 4 / scale) pushHead(yPos, e2, Math.min(headLen, ext.up * 0.4));

      // 刻度：步长按屏幕像素自适应，避免缩小时刻度过密
      const tick = 4.5 / scale;
      const stepN = Math.max(1, Math.ceil(13 / scale / unit));
      const tickMargin = headLen * 1.75 + tick * 0.6;
      for (let n = stepN; n * unit <= ext.fwd - tickMargin; n += stepN) {
        const t = n * unit;
        out.push({ points: [at(t, -tick), at(t, tick)], closed: false, widthRatio: 0.72 });
      }
      for (let n = stepN; n * unit <= ext.back - tickMargin; n += stepN) {
        const t = -n * unit;
        out.push({ points: [at(t, -tick), at(t, tick)], closed: false, widthRatio: 0.72 });
      }
      for (let n = stepN; n * unit <= ext.up - tickMargin; n += stepN) {
        const t = n * unit;
        out.push({ points: [at(-tick, t), at(tick, t)], closed: false, widthRatio: 0.72 });
      }
      for (let n = stepN; n * unit <= ext.down - tickMargin; n += stepN) {
        const t = -n * unit;
        out.push({ points: [at(-tick, t), at(tick, t)], closed: false, widthRatio: 0.72 });
      }

      // 手柄：实心蓝点 = 原点（拖动平移），空心圆点 = 单位点（拖动缩放 + 旋转）
      pushCircleSubpath(out, o, 4.2 / scale, { fillHex: AXES_HANDLE_INK, colorHex: '#ffffff', widthRatio: 0.7 });
      pushCircleSubpath(out, frame.unitPoint, Math.max(3.6 / scale, Math.min(5 / scale, unit * 0.16)), {
        fillHex: '#ffffff', colorHex: AXES_HANDLE_INK, widthRatio: 0.85,
      });
      return out;
    }

    function buildGeomComponent(jd, ed, node, val, bounds) {
      if (!val) return null;
      const scale = viewportScale();
      const dash = { dashLen: 9 / scale, gapLen: 6.5 / scale };
      if (val.kind === 'axes') {
        const frame = E().axesFrame(val);
        if (!frame) return null;
        const subpaths = buildAxesSubpaths(frame, bounds, scale);
        if (!subpaths.length) return null;
        return IE().buildJsDrawStrokeFromSubpaths(jd, ed.viewport, subpaths, {
          color: jd.Color4.fromHex(AXES_INK),
          widthCanvas: 1.9 / scale,
          isScreenSpace: false,
        });
      }
      if (val.kind === 'point') {
        const freeLike = node.op === 'free';
        return buildPointMarker(jd, ed, val, freeLike ? '#1d4ed8' : '#157a5e', 4.6, freeLike ? '#1d4ed8' : '#157a5e');
      }
      if (val.kind === 'circle') {
        const subpaths = IE().buildShapeSubpaths(
          { kind: 'circle', cx: val.cx, cy: val.cy, rx: val.r, ry: val.r, rotation: 0 },
          dash,
        );
        if (!subpaths.length) return null;
        return IE().buildJsDrawStrokeFromSubpaths(jd, ed.viewport, subpaths, {
          color: jd.Color4.fromHex(node.op === 'circle-2' ? '#1e40af' : '#1e293b'),
          widthCanvas: 2 / scale,
          isScreenSpace: false,
        });
      }
      // line / segment
      const rightAngleMark = val.rightAngle
        ? { vertex: val.rightAngle.vertex, dirA: val.rightAngle.dirA, dirB: val.rightAngle.dirB, size: 11 / scale }
        : null;
      const subpaths = IE().buildShapeSubpaths(
        { kind: 'line', start: val.start, end: val.end, dashed: val.dashed, rightAngleMark },
        dash,
      );
      if (!subpaths.length) return null;
      const colorHex = (node.op === 'seg' || node.op === 'line') ? '#1e293b' : '#0f766e';
      return IE().buildJsDrawStrokeFromSubpaths(jd, ed.viewport, subpaths, {
        color: jd.Color4.fromHex(colorHex),
        widthCanvas: (val.isSegment ? 2.4 : 2) / scale,
        isScreenSpace: false,
      });
    }

    function computeLabelPos(nodeId, nodesList, valuesMap, scale) {
      const eng = E();
      const val = valuesMap[nodeId];
      if (!val || val.kind !== 'point') return null;
      const dir = eng.computeLabelDirection(nodeId, nodesList, valuesMap);
      const offset = 17 / scale;
      return { x: val.x + dir.x * offset, y: val.y + dir.y * offset + 5 / scale };
    }

    function buildTextLabel(jd, text, pos, scale, opts = {}) {
      if (!text || !pos) return null;
      const size = Number.isFinite(opts.size) ? opts.size : LABEL_FONT_PX;
      const fillHex = opts.fill || '#0f172a';
      return new jd.TextComponent(
        [String(text)],
        jd.Mat33.translation(jd.Vec2.of(pos.x, pos.y)),
        {
          size: size / scale,
          fontFamily: LABEL_FONT,
          fontWeight: opts.weight || '600',
          fontStyle: opts.italic === false ? 'normal' : 'italic',
          renderingStyle: { fill: jd.Color4.fromHex(fillHex) },
        },
      );
    }

    function buildAxesLabelSpecs(node, frame, bounds, scale) {
      if (node.showLabel === false) return [];
      const ext = axesExtent(frame, bounds, scale);
      const o = frame.origin;
      const { e1, e2 } = frame;
      const at = (a, b) => ({ x: o.x + e1.x * a + e2.x * b, y: o.y + e1.y * a + e2.y * b });
      const tipX = at(ext.fwd, 0);
      const tipY = at(0, ext.up);
      const place = (p, da, db) => ({ x: p.x + e1.x * da + e2.x * db, y: p.y + e1.y * da + e2.y * db });
      const specs = [
        { key: 'x', text: 'x', pos: place(tipX, -20 / scale, 9 / scale), size: 15.5, italic: true, weight: '700', fill: AXES_INK },
        { key: 'y', text: 'y', pos: place(tipY, 7 / scale, -20 / scale), size: 15.5, italic: true, weight: '700', fill: AXES_INK },
        { key: 'o', text: 'O', pos: place(o, -16 / scale, -16 / scale), size: 14, italic: true, weight: '600', fill: AXES_INK },
      ];
      if (frame.unit * scale >= 18) {
        specs.push({
          key: 'unit', text: '1',
          pos: place(frame.unitPoint, -3.5 / scale, -13 / scale),
          size: 11.5, italic: false, weight: '500', fill: '#475569',
        });
      }
      return specs;
    }

    function buildLabelSpecsForNode(node, val, nodesList, valuesMap, scale, bounds) {
      if (val && val.kind === 'axes') {
        const frame = E().axesFrame(val);
        if (!frame) return [];
        return buildAxesLabelSpecs(node, frame, bounds, scale).map((s) => ({ ...s, attrValue: `${node.id}#${s.key}` }));
      }
      const pos = computeLabelPos(node.id, nodesList, valuesMap, scale);
      if (!node.label || node.showLabel === false || !pos) return [];
      return [{ text: String(node.label), pos, size: LABEL_FONT_PX, italic: true, weight: '600', fill: '#0f172a', attrValue: node.id }];
    }

    // 为一批节点生成新组件（不写画布），返回 { geom: Map, label: Map<nodeId, TextComponent[]>, all: [] }
    function buildComponentsForNodes(targetNodes, nodesMap, valuesMap) {
      const jd = JD();
      const ed = getEditor();
      const scale = viewportScale();
      const bounds = getAxesSafeBounds();
      const nodesList = Array.from(nodesMap.values());
      const geom = new Map();
      const label = new Map();
      const all = [];
      for (const node of targetNodes) {
        const val = valuesMap[node.id];
        if (!val) continue;
        const g = buildGeomComponent(jd, ed, node, val, bounds);
        if (!g) continue;
        setSvgAttr(g, GEO_ATTR, E().serializeGeoNode(node));
        geom.set(node.id, g);
        all.push(g);
        const specs = buildLabelSpecsForNode(node, val, nodesList, valuesMap, scale, bounds);
        const labelComps = [];
        for (const spec of specs) {
          const tc = buildTextLabel(jd, spec.text, spec.pos, scale, spec);
          if (!tc) continue;
          setSvgAttr(tc, GEO_LABEL_ATTR, spec.attrValue || node.id);
          labelComps.push(tc);
          all.push(tc);
        }
        if (labelComps.length) label.set(node.id, labelComps);
      }
      return { geom, label, all };
    }

    // 标签组件展平（labelCompByNode 的值是数组：坐标系一个节点有 x / y / O / 1 多个文字）
    function flattenLabelComps(map) {
      const out = [];
      for (const v of map.values()) {
        if (Array.isArray(v)) {
          for (const c of v) if (c) out.push(c);
        } else if (v) {
          out.push(v);
        }
      }
      return out;
    }

    function makeReplaceCommand(oldComps, newComps) {
      const jd = JD();
      const cmds = [];
      if (oldComps && oldComps.length) cmds.push(new jd.Erase(oldComps));
      for (const c of newComps) cmds.push(jd.EditorImage.addComponent(c, false));
      if (!cmds.length) return null;
      return cmds.length === 1 ? cmds[0] : jd.uniteCommands(cmds);
    }

    function safeDispatch(cmd, addToHistory) {
      if (!cmd || !getEditor()) return;
      const ed = getEditor();
      model.internalDispatch = true;
      try {
        if (addToHistory) ed.dispatch(cmd, true);
        else ed.dispatchNoAnnounce(cmd, false);
      } finally {
        model.internalDispatch = false;
      }
    }

    // ----------------------- 索引同步与重算 -----------------------

    function extractGeomBBoxCenter(el) {
      try {
        const b = el.getBBox?.();
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.w)) return null;
        return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      } catch (_) {
        return null;
      }
    }

    // 从画布活元素重建节点表和组件映射。
    // 自由点的位置以其组件当前 bbox 中心为准（自动兼容套索整体移动/橡皮删点后恢复）。
    function syncIndexFromCanvas({ recompute = true } = {}) {
      const eng = E();
      const ed = getEditor();
      if (!ed?.image || !eng) return;
      const elements = ed.image.getAllElements ? ed.image.getAllElements() : [];
      const liveSet = new Set(elements);
      const nextNodes = new Map();
      const geomMap = new Map();
      const labelMap = new Map();
      const idMap = new Map();
      const freePointBBoxFix = [];

      for (const el of elements) {
        const rawGeo = getSvgAttr(el, GEO_ATTR);
        if (rawGeo) {
          const parsed = eng.parseGeoNode(rawGeo);
          if (!parsed || nextNodes.has(parsed.id)) continue;
          nextNodes.set(parsed.id, parsed);
          geomMap.set(parsed.id, el);
          idMap.set(el.getId(), { nodeId: parsed.id, isLabel: false });
          continue;
        }
        const labelOwnerRaw = getSvgAttr(el, GEO_LABEL_ATTR);
        if (labelOwnerRaw) {
          // 坐标系一个节点有 x / y / O / 1 多个文字组件，属性值格式 nodeId#key；普通点标签仍是 nodeId
          let labelOwner = labelOwnerRaw;
          for (const k of ['unit', 'x', 'y', 'o']) {
            if (labelOwnerRaw.endsWith(`#${k}`)) {
              labelOwner = labelOwnerRaw.slice(0, -(k.length + 1));
              break;
            }
          }
          if (nextNodes.has(labelOwner) || !labelMap.has(labelOwner)) {
            const list = labelMap.get(labelOwner) || [];
            list.push(el);
            labelMap.set(labelOwner, list);
            idMap.set(el.getId(), { nodeId: labelOwner, isLabel: true });
          }
          continue;
        }
      }

      // 自由点以画布真实 bbox 修正 node.x/y，并让 svgAttrs 中的序列化规格同步一致（原地改 metadata，不污染撤销栈）
      for (const [nid, node] of nextNodes) {
        if (node.op !== 'free') continue;
        const el = geomMap.get(nid);
        if (!el || !liveSet.has(el)) continue;
        const c = extractGeomBBoxCenter(el);
        if (c && (Math.abs(c.x - node.x) > 0.5 || Math.abs(c.y - node.y) > 0.5)) {
          node.x = Math.round(c.x * 1000) / 1000;
          node.y = Math.round(c.y * 1000) / 1000;
          setSvgAttr(el, GEO_ATTR, eng.serializeGeoNode(node));
          freePointBBoxFix.push(nid);
        }
      }

      model.nodes = nextNodes;
      model.geomCompByNode = geomMap;
      model.labelCompByNode = labelMap;
      model.compIdToNode = idMap;

      if (recompute) {
        const prev = model.values;
        const res = eng.evaluateGeoGraph(Array.from(nextNodes.values()), prev);
        model.values = res.values;
      }
      return { freePointBBoxFix };
    }

    // 外部命令（例如套索移动、删除）完成后：
    // 1) 索引里被删掉的母对象对应的派生对象如果母依赖已断，先保持现状（其原 Stroke 仍在画布上）；
    // 2) 若被移动的母点带动的派生节点几何位置跟画布上该节点的组件位置不一致（比如套索只圈了部分对象），
    //    重算派生对象组件并一次性提交进历史栈，使后续保存/导出也是最新约束位置。
    function reconcileAfterExternalChange() {
      if (model.internalDispatch || !getEditor()) return;
      const eng = E();
      const beforeNodes = Array.from(model.nodes.values());
      const beforeVals = model.values;
      const { freePointBBoxFix } = syncIndexFromCanvas({ recompute: false }) || {};
      if (!beforeNodes.length && !model.nodes.size) return;
      const nodesList = Array.from(model.nodes.values());
      const res = eng.evaluateGeoGraph(nodesList, beforeVals);
      model.values = res.values;

      // 只处理在 free 点发生外部位移后、几何值与当前组件位置显著偏离的派生节点
      if (!freePointBBoxFix || !freePointBBoxFix.length) return;
      const stale = [];
      for (const node of nodesList) {
        const val = model.values[node.id];
        const prev = beforeVals[node.id];
        const geomEl = model.geomCompByNode.get(node.id);
        if (!geomEl || !val || !prev || valuesRoughlyEqual(val, prev)) continue;
        stale.push(node);
      }
      if (!stale.length) return;
      const built = buildComponentsForNodes(stale, model.nodes, model.values);
      const oldEls = [];
      for (const n of stale) {
        const g = model.geomCompByNode.get(n.id);
        const ls = model.labelCompByNode.get(n.id);
        if (g) oldEls.push(g);
        if (ls) for (const l of (Array.isArray(ls) ? ls : [ls])) if (l) oldEls.push(l);
      }
      const cmd = makeReplaceCommand(oldEls, built.all);
      safeDispatch(cmd, true);
      syncIndexFromCanvas({ recompute: true });
    }

    function scheduleExternalSync() {
      if (model.syncScheduled || model.internalDispatch) return;
      model.syncScheduled = true;
      setTimeout(() => {
        model.syncScheduled = false;
        reconcileAfterExternalChange();
      }, 30);
    }

    // ----------------------- 画布拾取 -----------------------

    function hitTestAt(canvasPt) {
      const eng = E();
      const scale = viewportScale();
      if (!eng || !canvasPt) return { type: 'empty' };
      let bestNodeId = null;
      let bestDist = 15 / scale;
      for (const [nid, val] of Object.entries(model.values)) {
        if (val && val.kind === 'point') {
          const d = Math.hypot(val.x - canvasPt.x, val.y - canvasPt.y);
          if (d < bestDist) { bestDist = d; bestNodeId = nid; }
        }
      }
      if (bestNodeId) {
        const n = model.nodes.get(bestNodeId);
        return { type: 'point', id: bestNodeId, label: n?.label || '', node: n };
      }

      // 拖点工具下，坐标系的两个手柄可拖：原点（平移）、单位点（缩放 + 旋转）
      const axesHit = model.subTool === 'move' ? hitAxesHandle(canvasPt) : null;
      if (axesHit) return axesHit;

      // 曲线：先近后远，优先线段/直线，其次圆
      let bestCurve = null;
      let bestCurveDist = 10 / scale;
      for (const [nid, val] of Object.entries(model.values)) {
        if (!val || (val.kind !== 'segment' && val.kind !== 'line' && val.kind !== 'circle')) continue;
        const d = eng.distanceToCurveValue(canvasPt, val);
        if (d < bestCurveDist) { bestCurveDist = d; bestCurve = { nid, val }; }
      }
      if (bestCurve) {
        return {
          type: 'curve',
          curveType: bestCurve.val.kind === 'circle' ? 'circle' : bestCurve.val.kind,
          id: bestCurve.nid,
          value: bestCurve.val,
        };
      }
      return { type: 'empty' };
    }

    function hitAxesHandle(canvasPt) {
      const eng = E();
      if (!eng?.axesFrame || !canvasPt) return null;
      const tol = 13 / viewportScale();
      let best = null;
      let bestD = tol;
      for (const [nid, val] of Object.entries(model.values)) {
        if (!val || val.kind !== 'axes') continue;
        const fr = eng.axesFrame(val);
        if (!fr) continue;
        const dO = Math.hypot(fr.origin.x - canvasPt.x, fr.origin.y - canvasPt.y);
        const dU = Math.hypot(fr.unitPoint.x - canvasPt.x, fr.unitPoint.y - canvasPt.y);
        const node = model.nodes.get(nid);
        if (dO < bestD) {
          bestD = dO;
          best = { type: 'point', id: nid, label: '原点 O', node, axesHandle: 'origin' };
        }
        if (dU < bestD) {
          bestD = dU;
          best = { type: 'point', id: nid, label: '单位点', node, axesHandle: 'unit' };
        }
      }
      return best;
    }

    
    // 判断点击位置是否命中槽位所需要的「非点对象」，避免线段中点与已有点重叠时难以选中已有线段
    function findCurveHitEvenOverPoint(canvasPt, slotType) {
      const eng = E();
      if (!canvasPt) return null;
      const scale = viewportScale();
      const tol = 12 / scale;
      let best = null, bestD = tol;
      for (const [nid, val] of Object.entries(model.values)) {
        if (!val || (val.kind !== 'segment' && val.kind !== 'line' && val.kind !== 'circle')) continue;
        if (slotType === 'line' && val.kind === 'circle') continue;
        if (slotType === 'circle' && val.kind !== 'circle') continue;
        const d = eng.distanceToCurveValue(canvasPt, val);
        if (d < bestD) {
          bestD = d;
          best = { type: 'curve', curveType: val.kind === 'circle' ? 'circle' : val.kind, id: nid, value: val };
        }
      }
      return best;
    }

    // ----------------------- 落画布与拖拽 -----------------------

    function commitConstructedNodes(commitNodes) {
      const eng = E();
      const jd = JD();
      const ed = getEditor();
      if (!commitNodes?.length || !jd || !ed) return [];

      // 当前几何条件下不可解的节点（两曲线不相交、圆内点作切线、共线三点外接圆等）不进模型也不进存档，
      // 否则会留下没有可见组件、在画布上点不到也删不掉的悬空节点；整次构造作废时给出明确提示。
      const solvable = eng.filterSolvableCommitNodes
        ? eng.filterSolvableCommitNodes(commitNodes, Array.from(model.nodes.values()), model.values)
        : commitNodes;
      if (!solvable.length) {
        const toolLabel = findToolDef(model.subTool)?.label || '几何构造';
        notify(`当前几何条件无法生成「${toolLabel}」（如两曲线不相交、点在圆内或三点共线），未创建对象`, 'info', 2600);
        return [];
      }

      // 分配正式唯一 id，映射所有临时 id（t0、t1、t-result）
      const mapId = new Map();
      const existingIds = new Set(model.nodes.keys());
      const makeUniqueId = () => {
        let id = `geo${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
        while (existingIds.has(id)) id = `g${Math.random().toString(36).slice(2, 12)}`;
        existingIds.add(id);
        return id;
      };
      for (const n of solvable) mapId.set(n.id, makeUniqueId());

      const labelSet = eng.collectUsedLabels(Array.from(model.nodes.values()));
      const finalNodes = solvable.map((raw) => {
        const n = { ...raw, parents: (raw.parents || []).map((pid) => mapId.get(pid) || pid) };
        n.id = mapId.get(raw.id);
        if (n.label) {
          n.label = eng.nextAvailableLabel(labelSet);
          labelSet.add(n.label);
        }
        return n;
      });

      const mergedNodes = new Map(model.nodes);
      for (const n of finalNodes) mergedNodes.set(n.id, n);
      const res = eng.evaluateGeoGraph(Array.from(mergedNodes.values()), model.values);
      const builtReal = buildComponentsForNodes(finalNodes, mergedNodes, res.values);
      const cmd = makeReplaceCommand([], builtReal.all);
      safeDispatch(cmd, true);
      model.nodes = mergedNodes;
      model.values = res.values;
      syncIndexFromCanvas({ recompute: true });
      setHint(findToolDef(model.subTool)?.hint || '');
      return finalNodes;
    }

    function findToolDef(key) {
      return E().TOOL_DEFS.find((t) => t.key === key) || null;
    }

    function beginPointDrag(nodeId, canvasPt, pointerId, host, axesHandle) {
      const eng = E();
      const node = model.nodes.get(nodeId);
      if (!node) return;
      if (!eng.isDraggablePointNode(node)) {
        const label = node.label || '该点';
        setHint(`${label} 是由母对象确定的约束点（${opLabel(node.op)}），请拖动它的母点；或按住它的母点调整。`);
        notify(`${label} 是约束点，拖不动位置；可拖动生成它的点`, 'info', 2200);
        return;
      }
      let handle = axesHandle || null;
      if (node.op === 'axes' && !handle) {
        const fr = eng.axesFrame(model.values[nodeId]);
        if (fr) {
          const dO = Math.hypot(fr.origin.x - canvasPt.x, fr.origin.y - canvasPt.y);
          const dU = Math.hypot(fr.unitPoint.x - canvasPt.x, fr.unitPoint.y - canvasPt.y);
          handle = dO <= dU ? 'origin' : 'unit';
        }
      }
      const oldComps = [];
      for (const n of model.nodes.values()) {
        const g = model.geomCompByNode.get(n.id);
        const ls = model.labelCompByNode.get(n.id);
        if (g) oldComps.push(g);
        if (ls) for (const l of (Array.isArray(ls) ? ls : [ls])) if (l) oldComps.push(l);
      }
      model.drag = {
        nodeId,
        axesHandle: handle,
        pointerId,
        startPt: { ...canvasPt },
        lastPt: { ...canvasPt },
        origNodes: new Map(Array.from(model.nodes.entries()).map(([k, v]) => [k, deepCloneNode(v)])),
        origValues: { ...model.values },
        oldComps,
        previewComps: [],
        previewMap: null,
        previewValues: null,
        moved: false,
      };
      model.hoverNodeId = nodeId;
      void pointerId;
      void host;
    }

    function movePointDrag(canvasPt) {
      const d = model.drag;
      const eng = E();
      if (!d || !canvasPt) return;
      const curNode = d.origNodes.get(d.nodeId);
      if (!curNode) return;
      const delta = Math.hypot(canvasPt.x - d.startPt.x, canvasPt.y - d.startPt.y);
      if (!d.moved && delta < 1.2 / viewportScale()) return;
      d.moved = true;
      d.lastPt = { ...canvasPt };

      // 基于 origNodes + 当前拖动点目标位置求最新约束图
      let patch;
      if (curNode.op === 'axes') {
        patch = eng.computeAxesDragUpdate(d.origValues[d.nodeId], d.axesHandle || 'origin', canvasPt, 12 / viewportScale());
      } else {
        patch = eng.computeDraggedNodeUpdate(curNode, d.origValues, canvasPt);
      }
      if (!patch) return;
      const nextNodes = new Map(Array.from(d.origNodes.entries()).map(([k, v]) => [k, { ...v, parents: v.parents.slice() }]));
      nextNodes.set(d.nodeId, { ...nextNodes.get(d.nodeId), ...patch });
      const res = eng.evaluateGeoGraph(Array.from(nextNodes.values()), d.origValues);
      const allTarget = Array.from(nextNodes.values());
      const oldForPreview = d.previewComps.length ? d.previewComps : d.oldComps;
      // 用 dispatchNoAnnounce 把原组件替换为全量实时预览组件（仅动 geo 对象，其它手写笔迹不碰）
      d.previewComps = [];
      const built = buildComponentsForNodes(allTarget, nextNodes, res.values);
      const cmd = makeReplaceCommand(oldForPreview, built.all);
      safeDispatch(cmd, false);
      d.previewComps = built.all;
      d.previewGeom = built.geom;
      d.previewLabel = built.label;
      d.previewNodes = nextNodes;
      d.previewValues = res.values;
      // 临时更新 model 供 hover 命中检测使用
      model.values = res.values;
      model.geomCompByNode = built.geom;
      model.labelCompByNode = built.label;
    }

    function finishPointDrag(cancelled) {
      const d = model.drag;
      const ed = getEditor();
      if (!d) return;
      const draggedNode = d.origNodes.get(d.nodeId);
      model.drag = null;
      model.pointerDownForClick = null;
      model.values = d.origValues;
      if (!ed) return;

      if (cancelled || !d.moved || !d.previewComps) {
        // 恢复原始组件（不进入历史栈）
        const currentComps = (d.previewComps && d.previewComps.length) ? d.previewComps : [];
        if (d.moved || currentComps.length) {
          safeDispatch(makeReplaceCommand(currentComps, d.oldComps), false);
        }
        syncIndexFromCanvas({ recompute: true });
        return;
      }

      // 先恢复原始组件，再同步一次性 dispatch 到终态并入历史栈：Ctrl+Z 一步回到拖动前
      safeDispatch(makeReplaceCommand(d.previewComps, d.oldComps), false);
      const finalNodesMap = d.previewNodes;
      const finalNodes = Array.from(finalNodesMap.values());
      const builtFinal = buildComponentsForNodes(finalNodes, finalNodesMap, d.previewValues);
      safeDispatch(makeReplaceCommand(d.oldComps, builtFinal.all), true);
      syncIndexFromCanvas({ recompute: true });
      setHint(draggedNode?.op === 'axes'
        ? '已更新坐标系（Ctrl+Z 可一步撤回本次拖动）'
        : '已更新几何构造（Ctrl+Z 可一步撤回本次拖动）');
    }

    function opLabel(op) {
      const names = {
        midpoint: '中点', intersect: '交点', foot: '垂足', 'on-segment': '线上点', 'on-circle': '圆上点',
        free: '自由点', seg: '线段', line: '直线', 'perp-line': '垂线', 'parallel-line': '平行线',
        'perp-bisector': '中垂线', 'angle-bisector': '角平分线', 'tangent-line': '切线', 'circle-2': '圆', circumcircle: '外接圆',
        axes: '坐标系',
      };
      return names[op] || op;
    }

    function handleCanvasClick(canvasPt, hitForTool) {
      const eng = E();
      if (model.subTool === 'move') {
        // move 工具在 pointerdown 已处理点拖动；点在曲线空白处时不做额外动作
        return;
      }
      const hit = hitForTool || hitTestAt(canvasPt);
      const next = eng.advanceGeoTool(model.session, hit, canvasPt, {
        existingNodes: Array.from(model.nodes.values()),
        existingValues: model.values,
      });
      model.session = next.session;
      if (next.blockedReason) {
        setHint(next.hint);
        notify(next.blockedReason, 'info', 1800);
        drawOverlay();
        return;
      }
      if (next.commitNodes) {
        const committed = commitConstructedNodes(next.commitNodes);
        model.session = E().createToolSession(model.subTool);
        if (!committed.length) {
          setHint('本次构造未生成对象（几何条件不满足），请换个位置再试；按 Esc 可取消');
          drawOverlay();
          return;
        }
      }
      setHint(next.hint);
      drawOverlay();
    }

    // ----------------------- 指针事件接管 -----------------------

    function patchEditor(editor) {
      if (!editor || editor.__wbGeoPatched) return;
      editor.__wbGeoPatched = true;
      const orig = editor.handleHTMLPointerEvent.bind(editor);
      editor.handleHTMLPointerEvent = function (kind, evt) {
        if (!model.active || getState().activeTool !== 'geo') {
          return orig(kind, evt);
        }
        if (!evt) return orig(kind, evt);
        // 中键/右键及滚轮缩放平移放行给 js-draw；左键（含触屏单指）交给几何控制器
        const isLeft = evt.button === 0 || kind !== 'pointerdown';
        if (!isLeft) return orig(kind, evt);
        if (kind === 'pointerdown' && evt.button !== 0) return orig(kind, evt);

        try {
          if (kind === 'pointerdown') {
            evt.preventDefault?.();
            evt.stopPropagation?.();
            handleGeoPointerDown(evt);
            return;
          }
          if (kind === 'pointermove') {
            handleGeoPointerMove(evt);
            return;
          }
          if (kind === 'pointerup' || kind === 'pointercancel') {
            handleGeoPointerUp(evt, kind === 'pointercancel');
            return;
          }
        } catch (err) {
          notify(`几何工具异常：${err.message || err}`, 'error', 3000);
        }
      };

      const jd = JD();
      if (editor.notifier && jd?.EditorEventType) {
        const et = jd.EditorEventType;
        const onCmd = () => {
          if (model.internalDispatch) return;
          scheduleExternalSync();
        };
        const onUndo = () => {
          if (model.internalDispatch) return;
          if (model.drag) finishPointDrag(true);
          setTimeout(() => {
            syncIndexFromCanvas({ recompute: true });
            updateStatus();
          }, 0);
        };
        editor.notifier.on(et.CommandDone, onCmd);
        if (et.CommandUndone !== undefined) editor.notifier.on(et.CommandUndone, onUndo);
        if (et.UndoRedoStackUpdated !== undefined) editor.notifier.on(et.UndoRedoStackUpdated, onUndo);
      }
    }

    function handleGeoPointerDown(evt) {
      if (model.drag) {
        // 上一次拖拽没收到 pointerup（拖出窗口、窗口失焦、指针被系统回收）：先安全取消残留拖拽，再响应本次点击
        finishPointDrag(true);
        drawOverlay();
      }
      const canvasPt = clientToCanvas(evt.clientX, evt.clientY);
      if (!canvasPt) return;
      model.hoverPt = canvasPt;

      if (model.subTool === 'move') {
        const hit = hitTestAt(canvasPt);
        if (hit.type === 'point' && hit.id) {
          beginPointDrag(hit.id, canvasPt, evt.pointerId, evt.currentTarget || getEditor()?.host, hit.axesHandle);
          if (hit.axesHandle) {
            setHint(hit.axesHandle === 'origin'
              ? '拖动坐标系原点 O：整副坐标轴平移'
              : '拖动单位点：坐标系等比缩放，还可绕原点旋转');
          } else {
            setHint(`正在拖动 ${hit.label || '点'}：相连的线、圆、垂线、交点会实时联动`);
          }
          return;
        }
        setHint('拖动蓝色自由点或绿色线上/圆上点；也可切换到上方构造工具画几何');
        return;
      }

      // 非 move 构造工具：根据当前槽位类型智能挑选 hit（比如槽位要线时优先找附近的线而不是线上的点）
      const def = findToolDef(model.subTool);
      const slots = def?.slots || [];
      const stepIdx = model.session.picks.length;
      const expected = slots[stepIdx]?.type || 'point';
      let hit = hitTestAt(canvasPt);
      if (expected === 'line' || expected === 'circle' || expected === 'curve') {
        // 交点等曲线的槽位也优先拾取曲线：点恰好压在已有字母点/端点旁时，不应被点抢走命中
        const curveHit = findCurveHitEvenOverPoint(canvasPt, expected);
        if (curveHit) hit = curveHit;
      }
      model.pendingClickHit = hit;
      model.pointerDownForClick = { x: evt.clientX, y: evt.clientY, canvasPt, hit };
      drawOverlay();
    }

    function handleGeoPointerMove(evt) {
      const canvasPt = clientToCanvas(evt.clientX, evt.clientY);
      if (!canvasPt) return;
      model.hoverPt = canvasPt;
      if (model.drag) {
        movePointDrag(canvasPt);
        return;
      }
      const hit = hitTestAt(canvasPt);
      model.hoverNodeId = hit.type === 'point' ? hit.id : null;
      model.hoverAxesHandle = hit.axesHandle || null;
      if (model.subTool !== 'move' || model.hoverAxesHandle) drawOverlay();
    }

    function handleGeoPointerUp(evt, cancelled) {
      if (model.drag) {
        if (cancelled) finishPointDrag(true);
        else finishPointDrag(false);
        drawOverlay();
        return;
      }
      if (model.subTool !== 'move' && model.pointerDownForClick) {
        const down = model.pointerDownForClick;
        model.pointerDownForClick = null;
        if (!cancelled && Math.hypot(evt.clientX - down.x, evt.clientY - down.y) < 10) {
          const canvasPt = clientToCanvas(evt.clientX, evt.clientY) || down.canvasPt;
          handleCanvasClick(canvasPt, down.hit);
        }
      }
    }

    // ----------------------- 叠加预览层（取点橡皮筋、悬停高亮） -----------------------

    function resizeOverlay() {
      const c = model.overlayCanvas;
      const ed = getEditor();
      if (!c || !ed?.display) return;
      const host = getCanvasHost();
      const renderArea = host?.querySelector('.imageEditorRenderArea') || host;
      if (!renderArea) return;
      const rect = renderArea.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      model.overlayDpr = dpr;
    }

    function drawOverlay() {
      const c = model.overlayCanvas;
      const ctx = model.overlayCtx;
      if (!c || !ctx || !model.active) return;
      resizeOverlay();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      const dpr = model.overlayDpr || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 悬停几何点 / 坐标系手柄高亮圈
      if (model.hoverNodeId && model.values[model.hoverNodeId]) {
        const val = model.values[model.hoverNodeId];
        let hoverCanvasPt = null;
        if (val.kind === 'point') hoverCanvasPt = val;
        else if (val.kind === 'axes' && model.hoverAxesHandle) {
          const fr = E().axesFrame(val);
          if (fr) hoverCanvasPt = model.hoverAxesHandle === 'origin' ? fr.origin : fr.unitPoint;
        }
        if (hoverCanvasPt) {
          const sp = canvasToOverlayPt(hoverCanvasPt);
          ctx.save();
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 11, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(29, 78, 216, 0.75)';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 多步工具进行中：把本次会话临时自由点画出来，并连橡皮筋虚线提示
      const sess = model.session;
      if (sess && sess.picks.length > 0 && model.hoverPt) {
        ctx.save();
        ctx.strokeStyle = 'rgba(15, 118, 110, 0.75)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 4]);
        let prevPt = null;
        for (const p of sess.picks) {
          const pid = p.tempId;
          let pos = null;
          if (pid) {
            const tn = (sess.tempNodes || []).find((n) => n.id === pid);
            if (tn) pos = { x: tn.x, y: tn.y };
          } else if (p.nodeId) {
            pos = model.values[p.nodeId];
          }
          if (pos && pos.kind !== 'circle' && typeof pos.x === 'number') {
            const sp = canvasToOverlayPt(pos);
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = '#0f766e';
            ctx.fill();
            if (prevPt) {
              ctx.beginPath();
              ctx.moveTo(prevPt.x, prevPt.y);
              ctx.lineTo(sp.x, sp.y);
              ctx.stroke();
            }
            prevPt = sp;
          } else if (pos && pos.kind === 'circle') {
            prevPt = canvasToOverlayPt({ x: pos.cx, y: pos.cy });
          }
        }
        if (prevPt) {
          const spHover = canvasToOverlayPt(model.hoverPt);
          ctx.beginPath();
          ctx.moveTo(prevPt.x, prevPt.y);
          ctx.lineTo(spHover.x, spHover.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    function startRenderLoop() {
      if (model.rafId) return;
      const tick = () => {
        model.rafId = 0;
        if (!model.active) return;
        // 叠加层在取点/悬停期间保持刷新，保证缩放平移时橡皮筋贴合
        drawOverlay();
        model.rafId = window.requestAnimationFrame(tick);
      };
      model.rafId = window.requestAnimationFrame(tick);
    }

    function stopRenderLoop() {
      if (model.rafId) {
        window.cancelAnimationFrame(model.rafId);
        model.rafId = 0;
      }
      if (model.overlayCtx && model.overlayCanvas) {
        model.overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
        model.overlayCtx.clearRect(0, 0, model.overlayCanvas.width, model.overlayCanvas.height);
      }
    }

    // ----------------------- 工具条 UI -----------------------

    function ensureMounted() {
      if (model.mounted) {
        const host0 = getCanvasHost();
        const renderArea0 = host0?.querySelector('.imageEditorRenderArea') || host0;
        if (model.overlayCanvas && renderArea0 && !model.overlayCanvas.isConnected) {
          renderArea0.appendChild(model.overlayCanvas);
        }
        if (model.barEl && !model.barEl.isConnected) {
          (host0?.parentElement || document.body).appendChild(model.barEl);
        }
        bindEditorIfNeeded();
        return true;
      }
      const host = getCanvasHost();
      const ed = getEditor();
      if (!host || !ed) return false;
      const renderArea = host.querySelector('.imageEditorRenderArea') || host;
      if (renderArea && getComputedStyle(renderArea).position === 'static') {
        renderArea.style.position = 'relative';
      }

      const c = document.createElement('canvas');
      c.className = 'wb-geo-overlay';
      c.setAttribute('aria-hidden', 'true');
      renderArea.appendChild(c);
      model.overlayCanvas = c;
      model.overlayCtx = c.getContext('2d');

      const bar = document.createElement('div');
      bar.id = 'wbGeoBar';
      bar.className = 'wb-geo-bar';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', '几何画板构造工具');
      bar.style.display = 'none';

      const dock = document.createElement('div');
      dock.className = 'wb-geo-dock';

      const list = document.createElement('div');
      list.className = 'wb-geo-tools';
      const defByKey = new Map(E().TOOL_DEFS.map((t) => [t.key, t]));
      const toolGroups = [
        ['move', 'point'],
        ['seg', 'line', 'circle-2'],
        ['midpoint', 'intersect', 'perp-line', 'parallel-line', 'perp-bisector', 'angle-bisector', 'tangent-line', 'circumcircle'],
      ];
      const usedToolKeys = new Set();
      const appendSep = (parent) => {
        const sep = document.createElement('span');
        sep.className = 'wb-geo-sep';
        sep.setAttribute('aria-hidden', 'true');
        parent.appendChild(sep);
      };
      const appendToolBtn = (t) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wb-geo-btn';
        btn.dataset.geoTool = t.key;
        btn.textContent = t.label;
        btn.title = t.hint;
        btn.setAttribute('aria-pressed', String(t.key === model.subTool));
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          setSubTool(t.key);
        });
        list.appendChild(btn);
        model.subButtons.set(t.key, btn);
      };
      for (const group of toolGroups) {
        const keys = group.filter((k) => defByKey.has(k) && !usedToolKeys.has(k));
        if (!keys.length) continue;
        if (usedToolKeys.size) appendSep(list);
        for (const key of keys) {
          usedToolKeys.add(key);
          appendToolBtn(defByKey.get(key));
        }
      }
      for (const t of E().TOOL_DEFS) {
        if (usedToolKeys.has(t.key)) continue;
        usedToolKeys.add(t.key);
        appendToolBtn(t);
      }
      dock.appendChild(list);

      appendSep(dock);
      const axesBtn = document.createElement('button');
      axesBtn.id = 'wbGeoAxesBtn';
      axesBtn.type = 'button';
      axesBtn.className = 'wb-geo-btn wb-geo-btn-axes';
      axesBtn.dataset.geoAction = 'axes';
      axesBtn.textContent = '坐标系';
      axesBtn.title = '一键召唤坐标系：自动贴合当前图形居中并配好单位长度；已有坐标系时按当前图形重新对齐';
      axesBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        summonAxes();
      });
      dock.appendChild(axesBtn);
      model.axesBtn = axesBtn;

      const labelToggle = document.createElement('button');
      labelToggle.type = 'button';
      labelToggle.className = 'wb-geo-btn wb-geo-btn-minor';
      labelToggle.dataset.geoAction = 'labels';
      labelToggle.textContent = '字母';
      labelToggle.title = '显示/隐藏当前几何字母标注（含坐标系 x / y / O）';
      labelToggle.setAttribute('aria-pressed', 'true');
      labelToggle.addEventListener('click', (ev) => {
        ev.preventDefault();
        toggleAllLabels();
      });
      dock.appendChild(labelToggle);
      model.toggleLabelsBtn = labelToggle;

      const exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.className = 'wb-geo-btn wb-geo-btn-minor';
      exitBtn.dataset.geoAction = 'exit';
      exitBtn.textContent = '退出';
      exitBtn.title = '退出几何画板，回到手写画笔（Esc 也可先取消取点或退出）';
      exitBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        if (typeof env.selectTool === 'function') env.selectTool('pen-0');
      });
      dock.appendChild(exitBtn);
      bar.appendChild(dock);

      const hintRow = document.createElement('div');
      hintRow.className = 'wb-geo-hint-row';
      const hint = document.createElement('span');
      hint.className = 'wb-geo-hint';
      hint.textContent = E().TOOL_DEFS[0].hint;
      hintRow.appendChild(hint);
      const status = document.createElement('span');
      status.className = 'wb-geo-status';
      hintRow.appendChild(status);
      bar.appendChild(hintRow);

      // 挂到画布舞台层（避免被 canvasHost 内部元素盖住，又不挡指针）
      const stage = host.parentElement || document.body;
      stage.appendChild(bar);
      model.barEl = bar;
      model.hintEl = hint;
      model.statusEl = status;

      model.boundDocumentKey = (ev) => {
        if (!isGeoActive()) return;
        if (ev.key === 'Escape') {
          // 若有多步取点进行中，优先取消取点；否则退回 move 子工具
          if (model.session && model.session.picks.length) {
            model.session = E().createToolSession(model.subTool);
            setHint('已取消本次取点');
            drawOverlay();
          } else if (model.subTool !== 'move') {
            setSubTool('move');
          } else if (model.drag) {
            finishPointDrag(true);
          } else {
            if (typeof env.selectTool === 'function') env.selectTool('pen-0');
          }
          ev.preventDefault();
          ev.stopPropagation();
        } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
          // 几何模式不劫持 Delete，避免误删整板
        }
      };
      document.addEventListener('keydown', model.boundDocumentKey, true);

      // 拦截几何模式下的右键弹出参数图形胶囊（避免在 geo 辅助线上弹旧参数框）
      host.addEventListener('contextmenu', (ev) => {
        if (!isGeoActive()) return;
        // 保留 js-draw 空白处右键平移，不主动阻止默认，但确保不弹参数图形菜单
        if (getState().openPopoverTool) env.closeToolPopover?.();
      }, true);

      model.onWinPointerDown = (evt) => {
        if (!isGeoActive() || evt.button !== 0) return;
        const hostEl = getCanvasHost();
        if (!model.drag && hostEl && evt.target && !hostEl.contains(evt.target)) return;
        evt.preventDefault();
        evt.stopPropagation();
        handleGeoPointerDown(evt);
      };
      model.onWinPointerMove = (evt) => {
        if (!isGeoActive()) return;
        if (model.drag) {
          evt.preventDefault();
          evt.stopPropagation();
          handleGeoPointerMove(evt);
          return;
        }
        const hostEl = getCanvasHost();
        if (!hostEl || !evt.target || !hostEl.contains(evt.target)) {
          model.hoverNodeId = null;
          model.hoverAxesHandle = null;
          model.hoverPt = null;
          return;
        }
        handleGeoPointerMove(evt);
      };
      model.onWinPointerUp = (evt) => {
        if (!model.drag && !model.pointerDownForClick) return;
        evt.preventDefault();
        evt.stopPropagation();
        handleGeoPointerUp(evt, evt.type === 'pointercancel');
      };
      window.addEventListener('pointerdown', model.onWinPointerDown, true);
      window.addEventListener('pointermove', model.onWinPointerMove, true);
      window.addEventListener('pointerup', model.onWinPointerUp, true);
      window.addEventListener('pointercancel', model.onWinPointerUp, true);
      model.onWindowBlur = () => {
        if (!isGeoActive()) return;
        model.pointerDownForClick = null;
        model.hoverNodeId = null;
        model.hoverAxesHandle = null;
        model.hoverPt = null;
        if (model.drag) finishPointDrag(true);
        drawOverlay();
      };
      window.addEventListener('blur', model.onWindowBlur);

      model.mounted = true;
      bindEditorIfNeeded();
      return true;
    }

    function bindEditorIfNeeded() {
      const ed = getEditor();
      if (!ed || model.boundEditor === ed) return;
      model.boundEditor = ed;
      patchEditor(ed);
      syncIndexFromCanvas({ recompute: true });
    }

    function setHint(text) {
      if (model.hintEl) model.hintEl.textContent = text || '';
    }

    function refreshLabelToggleState() {
      if (!model.toggleLabelsBtn) return;
      const labelable = Array.from(model.nodes.values()).filter((n) => n.op === 'axes' || n.label);
      const visible = labelable.length ? labelable.some((n) => n.showLabel !== false) : false;
      model.toggleLabelsBtn.classList.toggle('is-on', visible);
      model.toggleLabelsBtn.setAttribute('aria-pressed', String(visible));
    }

    function updateStatus() {
      if (!model.statusEl) return;
      const pts = Object.values(model.values).filter((v) => v && v.kind === 'point').length;
      let axesCount = 0;
      for (const n of model.nodes.values()) if (n.op === 'axes') axesCount += 1;
      if (!model.nodes.size) {
        model.statusEl.textContent = '尚未放置几何对象';
      } else if (axesCount) {
        model.statusEl.textContent = `坐标系已就位 · 图对象 ${model.nodes.size - axesCount} · 点 ${pts}`;
      } else {
        model.statusEl.textContent = `图对象 ${model.nodes.size} · 点 ${pts}`;
      }
    }

    function refreshSubToolButtons() {
      for (const [key, btn] of model.subButtons) {
        const on = key === model.subTool;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', String(on));
      }
      const def = findToolDef(model.subTool);
      setHint(def?.hint || '');
    }

    function setSubTool(key) {
      const eng = E();
      if (!findToolDef(key)) key = 'move';
      model.subTool = key;
      model.session = eng.createToolSession(key);
      model.pointerDownForClick = null;
      if (model.drag) finishPointDrag(true);
      refreshSubToolButtons();
      updateStatus();
      drawOverlay();
    }

    // ----------------------- 坐标系一键召唤 -----------------------

    // 把原始单位长度（画布坐标）取整到屏幕 18–96px 之间的整齐值，刻度观感更干净
    function niceAxesUnit(spanCanvas) {
      const scale = viewportScale();
      const rawScreen = spanCanvas * scale;
      const clamped = Math.max(18, Math.min(96, Number.isFinite(rawScreen) ? rawScreen : 40));
      const choices = [18, 20, 24, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 96];
      let pick = 40;
      let best = Infinity;
      for (const c of choices) {
        const d = Math.abs(c - clamped);
        if (d < best) { best = d; pick = c; }
      }
      return Math.round((pick / scale) * 100) / 100;
    }

    function collectFigureBBox() {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let count = 0;
      const add = (x, y) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        count += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      };
      for (const n of model.nodes.values()) {
        if (n.op === 'axes') continue;
        const v = model.values[n.id];
        if (!v) continue;
        if (v.kind === 'point') {
          add(v.x, v.y);
        } else if (v.kind === 'circle') {
          add(v.cx - v.r, v.cy - v.r);
          add(v.cx + v.r, v.cy + v.r);
        } else if (v.refStart && v.refEnd) {
          add(v.refStart.x, v.refStart.y);
          add(v.refEnd.x, v.refEnd.y);
        } else if (v.start && v.end) {
          add(v.start.x, v.start.y);
          add(v.end.x, v.end.y);
        }
      }
      return count ? { minX, minY, maxX, maxY } : null;
    }

    function axesNodeOf() {
      for (const n of model.nodes.values()) if (n && n.op === 'axes') return n;
      return null;
    }

    // 一键召唤坐标系：已有图形就按图形的包围盒居中、按大小配单位长度；没有图形就落在当前视野中央。
    // 已有坐标系时不重复叠加，而是原地重新对齐。
    function summonAxes() {
      const eng = E();
      const ed = getEditor();
      if (!eng || !ed) return null;
      // 召唤后直接进入「拖点」，可以立刻拖动原点平移或拖单位点缩放/旋转
      if (model.subTool !== 'move') {
        model.subTool = 'move';
        model.session = eng.createToolSession('move');
        model.pointerDownForClick = null;
        refreshSubToolButtons();
      }
      const scale = viewportScale();
      const box = collectFigureBBox();
      const bounds = getAxesSafeBounds();
      let ox = 0;
      let oy = 0;
      let unit = 48 / scale;
      if (box) {
        ox = (box.minX + box.maxX) / 2;
        oy = (box.minY + box.maxY) / 2;
        const span = Math.max(box.maxX - box.minX, box.maxY - box.minY, 12 / scale);
        unit = niceAxesUnit(span / 6);
      } else if (bounds) {
        ox = (bounds.minX + bounds.maxX) / 2;
        oy = (bounds.minY + bounds.maxY) / 2;
        unit = niceAxesUnit(Math.min(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) / 10);
      }
      ox = Math.round(ox * 100) / 100;
      oy = Math.round(oy * 100) / 100;

      const existing = axesNodeOf();
      if (existing) {
        const updated = { ...deepCloneNode(existing), x: ox, y: oy, unit, angle: 0 };
        const merged = new Map(model.nodes);
        merged.set(existing.id, updated);
        const res = eng.evaluateGeoGraph(Array.from(merged.values()), model.values);
        const oldEls = [];
        const g0 = model.geomCompByNode.get(existing.id);
        if (g0) oldEls.push(g0);
        for (const l of (model.labelCompByNode.get(existing.id) || [])) if (l) oldEls.push(l);
        const built = buildComponentsForNodes([updated], merged, res.values);
        safeDispatch(makeReplaceCommand(oldEls, built.all), true);
        model.nodes = merged;
        model.values = res.values;
        syncIndexFromCanvas({ recompute: true });
        updateStatus();
        refreshLabelToggleState();
        notify(box ? '坐标系已重新贴合到图形并居中' : '坐标系已重新对齐到画布中央', 'info', 2400);
        setHint('拖动蓝点平移坐标系，拖空心圆点缩放/旋转（Ctrl+Z 可撤销）');
        drawOverlay();
        return updated;
      }

      const id = `axes${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const node = { id, op: 'axes', parents: [], x: ox, y: oy, unit, angle: 0, showLabel: true };
      const merged = new Map(model.nodes);
      merged.set(id, node);
      const res = eng.evaluateGeoGraph(Array.from(merged.values()), model.values);
      const built = buildComponentsForNodes([node], merged, res.values);
      safeDispatch(makeReplaceCommand([], built.all), true);
      model.nodes = merged;
      model.values = res.values;
      syncIndexFromCanvas({ recompute: true });
      updateStatus();
      refreshLabelToggleState();
      notify(box ? '已按图形位置召唤坐标系：拖蓝点平移，拖空心圆点缩放/旋转' : '已在画布中央放置坐标系：拖蓝点平移，拖空心圆点缩放/旋转', 'info', 2800);
      setHint('拖动蓝点平移坐标系，拖空心圆点缩放/旋转（Ctrl+Z 可撤销）');
      drawOverlay();
      return node;
    }

    function toggleAllLabels() {
      const ed = getEditor();
      if (!ed) return;
      const labelable = Array.from(model.nodes.values()).filter((n) => n.op === 'axes' || n.label);
      if (!labelable.length) return;
      const anyVisible = labelable.some((n) => n.showLabel !== false);
      const nextShow = !anyVisible;
      const changed = [];
      for (const n of labelable) {
        n.showLabel = nextShow;
        const el = model.geomCompByNode.get(n.id);
        if (el) setSvgAttr(el, GEO_ATTR, E().serializeGeoNode(n));
        changed.push(n);
      }
      const oldLabels = flattenLabelComps(model.labelCompByNode);
      const built = buildComponentsForNodes(changed, model.nodes, model.values);
      safeDispatch(makeReplaceCommand(oldLabels, flattenLabelComps(built.label)), true);
      syncIndexFromCanvas({ recompute: true });
      updateStatus();
      refreshLabelToggleState();
    }

    // ----------------------- 对外接口 -----------------------

    function onToolChanged(toolKey) {
      const wasActive = model.active;
      if (toolKey === 'geo') {
        model.active = true;
        if (!ensureMounted()) return;
        const st = getState();
        // 关闭原生画笔/橡皮/套索/文字工具，避免几何模式误落墨
        for (const key of ['pens', 'eraser', 'select', 'text']) {
          const t = st.tools?.[key];
          if (Array.isArray(t)) t.forEach((p) => p?.setEnabled?.(false));
          else t?.setEnabled?.(false);
        }
        st.tools?.pan?.setEnabled?.(true); // 保留右键/双指平移
        if (typeof env.hideSnapPill === 'function') env.hideSnapPill();
        if (typeof env.hideLassoMagicBar === 'function') env.hideLassoMagicBar();

        bindEditorIfNeeded();
        syncIndexFromCanvas({ recompute: true });
        if (model.barEl) model.barEl.style.display = 'flex';
        if (model.overlayCanvas) model.overlayCanvas.style.display = 'block';
        hostClass(true);
        refreshSubToolButtons();
        updateStatus();
        refreshLabelToggleState();
        startRenderLoop();
        if (!wasActive) {
          notify('几何画板已开启：用顶部几何工具条作图，字母随导出一起保存', 'info', 2600);
        }
      } else if (wasActive) {
        model.active = false;
        if (model.drag) finishPointDrag(true);
        model.session = E().createToolSession('move');
        if (model.barEl) model.barEl.style.display = 'none';
        if (model.overlayCanvas) model.overlayCanvas.style.display = 'none';
        hostClass(false);
        stopRenderLoop();
      }
    }

    function hostClass(on) {
      const host = getCanvasHost();
      if (!host) return;
      host.classList.toggle('wb-geo-mode-active', Boolean(on));
      const renderArea = host.querySelector('.imageEditorRenderArea');
      if (renderArea) renderArea.classList.toggle('wb-geo-mode-active', Boolean(on));
    }

    function serializeNodesForSave() {
      syncIndexFromCanvas({ recompute: false });
      return Array.from(model.nodes.values()).map(deepCloneNode);
    }

    function getDebugSnapshot() {
      return {
        active: model.active,
        subTool: model.subTool,
        sessionPicks: model.session ? model.session.picks.length : 0,
        nodes: Array.from(model.nodes.values()).map(deepCloneNode),
        values: JSON.parse(JSON.stringify(model.values)),
        geomCount: model.geomCompByNode.size,
        labelCount: flattenLabelComps(model.labelCompByNode).length,
        axesCount: axesNodeOf() ? 1 : 0,
        dragging: Boolean(model.drag),
      };
    }

    // 测试/调试辅助：直接在画布上执行一批节点（也供未来解析配图一键贴入接口调用）
    function addNodesProgrammatic(nodesArray) {
      if (!Array.isArray(nodesArray) || !nodesArray.length) return;
      const eng = E();
      const merged = new Map(model.nodes);
      for (const raw of nodesArray) {
        if (!raw || !raw.id) continue;
        merged.set(String(raw.id), deepCloneNode(raw));
      }
      const res = eng.evaluateGeoGraph(Array.from(merged.values()), model.values);
      const built = buildComponentsForNodes(nodesArray.map((n) => merged.get(String(n.id))).filter(Boolean), merged, res.values);
      safeDispatch(makeReplaceCommand([], built.all), true);
      model.nodes = merged;
      model.values = res.values;
      syncIndexFromCanvas({ recompute: true });
      updateStatus();
      refreshLabelToggleState();
    }

    function parseSimplePathBBox(dText) {
      if (!dText || typeof dText !== 'string') return null;
      const tokens = dText.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/g) || [];
      let cx = 0, cy = 0, sx = 0, sy = 0, cmd = '';
      const xs = [], ys = [];
      for (let i = 0; i < tokens.length;) {
        const tk = tokens[i];
        if (/^[a-zA-Z]$/.test(tk)) { cmd = tk; i += 1; continue; }
        if (!cmd) break;
        const isRel = cmd === cmd.toLowerCase();
        const c = cmd.toUpperCase();
        if (c === 'M' || c === 'L' || c === 'T') {
          const x = Number(tokens[i]), y = Number(tokens[i + 1]);
          i += 2;
          if (!Number.isFinite(x) || !Number.isFinite(y)) break;
          cx = isRel ? cx + x : x;
          cy = isRel ? cy + y : y;
          if (c === 'M') { sx = cx; sy = cy; cmd = isRel ? 'l' : 'L'; }
          xs.push(cx); ys.push(cy);
        } else if (c === 'H') {
          const x = Number(tokens[i]); i += 1;
          cx = isRel ? cx + x : x;
          xs.push(cx); ys.push(cy);
        } else if (c === 'V') {
          const y = Number(tokens[i]); i += 1;
          cy = isRel ? cy + y : y;
          xs.push(cx); ys.push(cy);
        } else if (c === 'Z') {
          cx = sx; cy = sy;
          i += 1;
          if (!xs.length) { xs.push(cx); ys.push(cy); }
          i = tokens.length;
        } else {
          // 其它曲线命令跳过一个坐标对，保证不无限循环
          i += 2;
        }
      }
      if (!xs.length) return null;
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    }

    function restoreFromSvg(svgText) {
      const ed = getEditor();
      if (!svgText || !ed?.image || typeof DOMParser !== 'function') return 0;
      let doc;
      try { doc = new DOMParser().parseFromString(svgText, 'image/svg+xml'); } catch (_) { return 0; }
      // 同一对象的多个子路径（如虚线分段）会带相同的 data-wb-geo JSON，按 JSON 分组还原一个整体 Stroke
      const groups = new Map();
      for (const el of Array.from(doc.querySelectorAll(`[${GEO_ATTR}]`))) {
        const raw = el.getAttribute(GEO_ATTR);
        if (!raw) continue;
        if (!groups.has(raw)) groups.set(raw, []);
        groups.get(raw).push(el);
      }
      const labelTags = Array.from(doc.querySelectorAll(`[${GEO_LABEL_ATTR}]`));
      if (!groups.size && !labelTags.length) return 0;

      const elements = ed.image.getAllElements?.() || [];
      const unusedStrokes = new Set(elements.filter((el) => el && typeof el.getParts === 'function' && !getSvgAttr(el, GEO_ATTR)));
      const unusedTexts = new Set(elements.filter((el) => el && JD()?.TextComponent && el instanceof JD().TextComponent && !getSvgAttr(el, GEO_LABEL_ATTR)));
      let count = 0;

      for (const [raw, nodes] of groups) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of nodes) {
          const b = parseSimplePathBBox(n.getAttribute('d'));
          if (!b) continue;
          minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
          minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
        }
        if (!Number.isFinite(minX)) continue;
        let best = null, bestScore = Infinity;
        for (const st of unusedStrokes) {
          const b = st.getBBox?.();
          if (!b) continue;
          const score = Math.abs(b.x - minX) + Math.abs(b.x + b.w - maxX) + Math.abs(b.y - minY) + Math.abs(b.y + b.h - maxY);
          if (score < bestScore) { bestScore = score; best = st; }
        }
        if (best && bestScore < 36) {
          setSvgAttr(best, GEO_ATTR, raw);
          unusedStrokes.delete(best);
          count += 1;
        }
      }

      for (const node of labelTags) {
        const owner = node.getAttribute(GEO_LABEL_ATTR);
        const txt = (node.textContent || '').replace(/\s+/g, '');
        let found = null;
        for (const t of unusedTexts) {
          const content = Array.isArray(t.text) ? t.text.join('') : String(t.getText?.() || '');
          if (content.replace(/\s+/g, '') === txt) { found = t; break; }
        }
        if (found) {
          setSvgAttr(found, GEO_LABEL_ATTR, owner);
          unusedTexts.delete(found);
          count += 1;
        }
      }
      if (count) syncFromCanvasSafe();
      return count;
    }

    function syncFromCanvasSafe() {
      syncIndexFromCanvas({ recompute: true });
      updateStatus();
      refreshLabelToggleState();
    }

    return {
      onToolChanged,
      setSubTool,
      summonAxes,
      syncFromCanvas: () => {
        // 宿主 DOM 重建（如换板清空 canvasHost）后，把叠加层与工具条重新挂回新宿主
        if (model.mounted) ensureMounted();
        bindEditorIfNeeded();
        if (model.session?.picks?.length) model.session = E().createToolSession(model.subTool);
        syncFromCanvasSafe();
      },
      restoreFromSvg,
      reconcileNow: reconcileAfterExternalChange,
      serializeNodesForSave,
      getDebugSnapshot,
      addNodesProgrammatic,
      clientToCanvas,
      canvasToClient: (x, y) => {
        const ed = getEditor();
        const host = getCanvasHost();
        const jd = JD();
        if (!ed || !host || !jd?.Vec2) return null;
        const renderArea = host.querySelector('.imageEditorRenderArea') || host;
        const rect = renderArea.getBoundingClientRect();
        const sp = ed.viewport.canvasToScreen(jd.Vec2.of(x, y));
        return { x: rect.left + sp.x, y: rect.top + sp.y };
      },
      screenClickForTest: (clientX, clientY) => {
        const pt = clientToCanvas(clientX, clientY);
        if (!pt) return;
        const eng = E();
        if (model.subTool === 'move') return;
        const hit = hitTestAt(pt);
        const next = eng.advanceGeoTool(model.session, hit, pt, {
          existingNodes: Array.from(model.nodes.values()),
          existingValues: model.values,
        });
        model.session = next.session;
        if (next.commitNodes) commitConstructedNodes(next.commitNodes);
        setHint(next.hint);
      },
      destroy: () => {
        stopRenderLoop();
        if (model.boundDocumentKey) document.removeEventListener('keydown', model.boundDocumentKey, true);
        if (model.onWinPointerDown) window.removeEventListener('pointerdown', model.onWinPointerDown, true);
        if (model.onWinPointerMove) window.removeEventListener('pointermove', model.onWinPointerMove, true);
        if (model.onWinPointerUp) {
          window.removeEventListener('pointerup', model.onWinPointerUp, true);
          window.removeEventListener('pointercancel', model.onWinPointerUp, true);
        }
        if (model.onWindowBlur) window.removeEventListener('blur', model.onWindowBlur);
        if (model.barEl) model.barEl.remove();
        if (model.overlayCanvas) model.overlayCanvas.remove();
        model.mounted = false;
        model.barEl = null;
        model.overlayCanvas = null;
      },
    };
  }

  return { createGeoController };
}));
