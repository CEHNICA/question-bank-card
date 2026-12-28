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

    function buildGeomComponent(jd, ed, node, val) {
      if (!val) return null;
      const scale = viewportScale();
      const dash = { dashLen: 9 / scale, gapLen: 6.5 / scale };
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

    function buildLabelComponent(jd, node, pos, scale) {
      if (!node.label || node.showLabel === false || !pos) return null;
      const tc = new jd.TextComponent(
        [String(node.label)],
        jd.Mat33.translation(jd.Vec2.of(pos.x, pos.y)),
        {
          size: LABEL_FONT_PX / scale,
          fontFamily: LABEL_FONT,
          fontWeight: '600',
          fontStyle: 'italic',
          renderingStyle: { fill: jd.Color4.fromHex('#0f172a') },
        },
      );
      setSvgAttr(tc, GEO_LABEL_ATTR, node.id);
      return tc;
    }

    // 为一批节点生成新组件（不写画布），返回 { geom: Map, label: Map, all: [], nodeIdsWithNoGeom: [] }
    function buildComponentsForNodes(targetNodes, nodesMap, valuesMap) {
      const jd = JD();
      const ed = getEditor();
      const scale = viewportScale();
      const nodesList = Array.from(nodesMap.values());
      const geom = new Map();
      const label = new Map();
      const all = [];
      for (const node of targetNodes) {
        const val = valuesMap[node.id];
        if (!val) continue;
        const g = buildGeomComponent(jd, ed, node, val);
        if (!g) continue;
        setSvgAttr(g, GEO_ATTR, E().serializeGeoNode(node));
        geom.set(node.id, g);
        all.push(g);
        const pos = computeLabelPos(node.id, nodesList, valuesMap, scale);
        const l = buildLabelComponent(jd, node, pos, scale);
        if (l) {
          label.set(node.id, l);
          all.push(l);
        }
      }
      return { geom, label, all };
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
        const labelOwner = getSvgAttr(el, GEO_LABEL_ATTR);
        if (labelOwner && !labelMap.has(labelOwner)) {
          labelMap.set(labelOwner, el);
          idMap.set(el.getId(), { nodeId: labelOwner, isLabel: true });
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
        const l = model.labelCompByNode.get(n.id);
        if (g) oldEls.push(g);
        if (l) oldEls.push(l);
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

    function beginPointDrag(nodeId, canvasPt, pointerId, host) {
      const eng = E();
      const node = model.nodes.get(nodeId);
      if (!node) return;
      if (!eng.isDraggablePointNode(node)) {
        const label = node.label || '该点';
        setHint(`${label} 是由母对象确定的约束点（${opLabel(node.op)}），请拖动它的母点；或按住它的母点调整。`);
        notify(`${label} 是约束点，拖不动位置；可拖动生成它的点`, 'info', 2200);
        return;
      }
      const oldComps = [];
      for (const n of model.nodes.values()) {
        const g = model.geomCompByNode.get(n.id);
        const l = model.labelCompByNode.get(n.id);
        if (g) oldComps.push(g);
        if (l) oldComps.push(l);
      }
      model.drag = {
        nodeId,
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
      const patch = eng.computeDraggedNodeUpdate(curNode, d.origValues, canvasPt);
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
      setHint('已更新几何构造（Ctrl+Z 可一步撤回本次拖动）');
    }

    function opLabel(op) {
      const names = {
        midpoint: '中点', intersect: '交点', foot: '垂足', 'on-segment': '线上点', 'on-circle': '圆上点',
        free: '自由点', seg: '线段', line: '直线', 'perp-line': '垂线', 'parallel-line': '平行线',
        'perp-bisector': '中垂线', 'angle-bisector': '角平分线', 'tangent-line': '切线', 'circle-2': '圆', circumcircle: '外接圆',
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
          beginPointDrag(hit.id, canvasPt, evt.pointerId, evt.currentTarget || getEditor()?.host);
          setHint(`正在拖动 ${hit.label || '点'}：相连的线、圆、垂线、交点会实时联动`);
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
      if (model.subTool !== 'move') drawOverlay();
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

      // 悬停几何点高亮圈
      if (model.hoverNodeId && model.values[model.hoverNodeId]) {
        const val = model.values[model.hoverNodeId];
        if (val.kind === 'point') {
          const sp = canvasToOverlayPt(val);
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

      const brand = document.createElement('span');
      brand.className = 'wb-geo-brand';
      brand.textContent = '几何画板';
      bar.appendChild(brand);

      const list = document.createElement('div');
      list.className = 'wb-geo-tools';
      for (const t of E().TOOL_DEFS) {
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
      }
      bar.appendChild(list);

      const side = document.createElement('div');
      side.className = 'wb-geo-side';
      const labelToggle = document.createElement('button');
      labelToggle.type = 'button';
      labelToggle.className = 'wb-geo-btn wb-geo-btn-minor';
      labelToggle.textContent = '字母';
      labelToggle.title = '显示/隐藏当前几何字母标注';
      labelToggle.addEventListener('click', (ev) => {
        ev.preventDefault();
        toggleAllLabels();
      });
      side.appendChild(labelToggle);
      model.toggleLabelsBtn = labelToggle;

      const exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.className = 'wb-geo-btn wb-geo-btn-minor';
      exitBtn.textContent = '退出几何';
      exitBtn.title = '回到手写画笔（Esc 也可先取消取点或退出）';
      exitBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        if (typeof env.selectTool === 'function') env.selectTool('pen-0');
      });
      side.appendChild(exitBtn);
      bar.appendChild(side);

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

    function updateStatus() {
      if (!model.statusEl) return;
      const pts = Object.values(model.values).filter((v) => v && v.kind === 'point').length;
      model.statusEl.textContent = model.nodes.size ? `图对象 ${model.nodes.size} · 点 ${pts}` : '尚未放置几何对象';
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

    function toggleAllLabels() {
      const ed = getEditor();
      if (!ed) return;
      const anyVisible = Array.from(model.nodes.values()).some((n) => n.label && n.showLabel !== false);
      const nextShow = !anyVisible;
      const changed = [];
      for (const n of model.nodes.values()) {
        if (n.label) {
          n.showLabel = nextShow;
          const el = model.geomCompByNode.get(n.id);
          if (el) setSvgAttr(el, GEO_ATTR, E().serializeGeoNode(n));
          changed.push(n);
        }
      }
      const oldLabels = Array.from(model.labelCompByNode.values());
      const built = buildComponentsForNodes(changed, model.nodes, model.values);
      safeDispatch(makeReplaceCommand(oldLabels, Array.from(built.label.values())), true);
      syncIndexFromCanvas({ recompute: true });
      updateStatus();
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
        labelCount: model.labelCompByNode.size,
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
    }

    return {
      onToolChanged,
      setSubTool,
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
