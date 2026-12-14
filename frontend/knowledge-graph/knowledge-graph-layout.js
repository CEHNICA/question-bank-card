/**
 * TiYouJu Knowledge Graph — Deterministic Layered DAG Cartography Layout Engine.
 *
 * Pure UMD module (runs in both browser window and Node unit tests with zero external deps).
 * Arranges prerequisite graphs left-to-right (foundations -> focus -> downstream applications)
 * with barycenter crossing reduction, lateral co-occurrence placement, and cubic Bezier paths.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.TugKnowledgeGraphLayout = api;
  }
})(typeof window === "object" ? window : globalThis, function () {
  "use strict";

  const NODE_W = 208;
  const NODE_H = 74;
  const COL_GAP = 84;
  const ROW_GAP = 20;
  const PAD_X = 36;
  const PAD_Y = 64;

  function layerLabel(depth, mode, sampleNode) {
    if (mode === "overview") {
      if (sampleNode && sampleNode.grade_label) return sampleNode.grade_label;
      return depth === 0 ? "知识节点" : `学段 ${depth}`;
    }
    if (depth === 0) return "当前焦点 / 综合联结";
    if (depth === -1) return "直接前置";
    if (depth < -1) return `上游先修 · ${Math.abs(depth)}层`;
    if (depth === 1) return "后续延伸";
    return `进阶应用 · ${depth}层`;
  }

  /**
   * Compute positions for all visible nodes and Bezier paths for all edges.
   */
  function computeLayout(payload = {}) {
    const rawNodes = Array.isArray(payload.nodes) ? payload.nodes : [];
    const rawEdges = Array.isArray(payload.edges) ? payload.edges : [];
    const focusId = String(payload.focus_id || payload.focusId || "");
    const mode = String(payload.mode || "focus");

    if (!rawNodes.length) {
      return {
        nodes: [],
        edges: [],
        columns: [],
        bounds: { minX: 0, minY: 0, maxX: 600, maxY: 400, width: 600, height: 400 },
      };
    }

    const nodeById = new Map();
    for (const n of rawNodes) {
      nodeById.set(String(n.id), n);
    }

    // Group nodes by depth column (sorted ascending: deepest prereq left -> focus center -> dependents right)
    const colMap = new Map();
    for (const n of rawNodes) {
      const d = Number.isFinite(Number(n.depth)) ? Number(n.depth) : 0;
      if (!colMap.has(d)) colMap.set(d, []);
      colMap.get(d).push(n);
    }
    const sortedDepths = [...colMap.keys()].sort((a, b) => a - b);

    // Initial stable sort within each column: focus first, then hard-spine, then question count, then name
    for (const d of sortedDepths) {
      colMap.get(d).sort((a, b) => {
        if (String(a.id) === focusId) return -1;
        if (String(b.id) === focusId) return 1;
        if (Boolean(a.on_hard_spine) !== Boolean(b.on_hard_spine)) {
          return a.on_hard_spine ? -1 : 1;
        }
        const qa = Number(a.question_count || 0);
        const qb = Number(b.question_count || 0);
        if (qa !== qb) return qb - qa;
        return String(a.name || "").localeCompare(String(b.name || ""), "zh-CN");
      });
    }

    // Build adjacency lists for barycenter crossing reduction (directed edges only)
    const incoming = new Map();
    const outgoing = new Map();
    for (const id of nodeById.keys()) {
      incoming.set(id, []);
      outgoing.set(id, []);
    }
    for (const e of rawEdges) {
      const src = String(e.source || "");
      const dst = String(e.target || "");
      if (!nodeById.has(src) || !nodeById.has(dst) || src === dst) continue;
      if (e.strength === "cooccurrence") continue;
      outgoing.get(src).push(dst);
      incoming.get(dst).push(src);
    }

    // Two-sweep barycenter ordering to minimize edge crossings
    const rowIndex = new Map();
    const refreshRowIndices = () => {
      for (const d of sortedDepths) {
        const list = colMap.get(d);
        list.forEach((n, idx) => rowIndex.set(String(n.id), idx));
      }
    };
    refreshRowIndices();

    for (let pass = 0; pass < 2; pass += 1) {
      // Forward sweep (left to right)
      for (let c = 1; c < sortedDepths.length; c += 1) {
        const list = colMap.get(sortedDepths[c]);
        list.sort((a, b) => {
          const aid = String(a.id);
          const bid = String(b.id);
          const aParents = incoming.get(aid) || [];
          const bParents = incoming.get(bid) || [];
          const aScore = aParents.length
            ? aParents.reduce((sum, p) => sum + (rowIndex.get(p) ?? 0), 0) / aParents.length
            : (rowIndex.get(aid) ?? 0);
          const bScore = bParents.length
            ? bParents.reduce((sum, p) => sum + (rowIndex.get(p) ?? 0), 0) / bParents.length
            : (rowIndex.get(bid) ?? 0);
          if (Math.abs(aScore - bScore) > 0.01) return aScore - bScore;
          return (rowIndex.get(aid) ?? 0) - (rowIndex.get(bid) ?? 0);
        });
        refreshRowIndices();
      }
      // Backward sweep (right to left)
      for (let c = sortedDepths.length - 2; c >= 0; c -= 1) {
        const list = colMap.get(sortedDepths[c]);
        list.sort((a, b) => {
          const aid = String(a.id);
          const bid = String(b.id);
          const aKids = outgoing.get(aid) || [];
          const bKids = outgoing.get(bid) || [];
          const aScore = aKids.length
            ? aKids.reduce((sum, p) => sum + (rowIndex.get(p) ?? 0), 0) / aKids.length
            : (rowIndex.get(aid) ?? 0);
          const bScore = bKids.length
            ? bKids.reduce((sum, p) => sum + (rowIndex.get(p) ?? 0), 0) / bKids.length
            : (rowIndex.get(bid) ?? 0);
          if (Math.abs(aScore - bScore) > 0.01) return aScore - bScore;
          return (rowIndex.get(aid) ?? 0) - (rowIndex.get(bid) ?? 0);
        });
        refreshRowIndices();
      }
    }

    // Center focus node vertically inside depth=0 column if co-occurring lateral peers exist
    if (mode === "focus" && colMap.has(0)) {
      const zeroList = colMap.get(0);
      const focusIdx = zeroList.findIndex((n) => String(n.id) === focusId);
      if (focusIdx >= 0 && zeroList.length > 2) {
        const [focusNode] = zeroList.splice(focusIdx, 1);
        const mid = Math.floor(zeroList.length / 2);
        zeroList.splice(mid, 0, focusNode);
      }
    }

    // Compute total vertical height per column and vertically center shorter columns
    const colHeights = sortedDepths.map((d) => {
      const count = colMap.get(d).length;
      return count * NODE_H + Math.max(0, count - 1) * ROW_GAP;
    });
    const maxColHeight = Math.max(...colHeights, NODE_H);

    const laidOutNodes = [];
    const posById = new Map();
    const columns = [];

    sortedDepths.forEach((d, colIdx) => {
      const list = colMap.get(d);
      const colX = PAD_X + colIdx * (NODE_W + COL_GAP);
      const colH = colHeights[colIdx];
      const startY = PAD_Y + Math.round((maxColHeight - colH) / 2);

      columns.push({
        depth: d,
        x: colX,
        width: NODE_W,
        label: layerLabel(d, mode, list[0]),
        count: list.length,
        isFocusCol: mode === "focus" && d === 0,
      });

      list.forEach((n, idx) => {
        const x = colX;
        const y = startY + idx * (NODE_H + ROW_GAP);
        const placed = {
          ...n,
          x,
          y,
          width: NODE_W,
          height: NODE_H,
          cx: x + NODE_W / 2,
          cy: y + NODE_H / 2,
        };
        laidOutNodes.push(placed);
        posById.set(String(n.id), placed);
      });
    });

    // Compute curved Bezier edge paths
    const laidOutEdges = [];
    let coArcIdx = 0;
    for (let idx = 0; idx < rawEdges.length; idx += 1) {
      const e = rawEdges[idx];
      const src = posById.get(String(e.source || ""));
      const dst = posById.get(String(e.target || ""));
      if (!src || !dst) continue;

      let pathD = "";
      let mx = 0;
      let my = 0;

      if (Math.abs(src.x - dst.x) < 4) {
        // Same-column connection (typically lateral co-occurrence or sibling relation): arc cleanly on right side
        const sideSign = coArcIdx % 2 === 0 ? 1 : -1;
        coArcIdx += 1;
        const xStart = sideSign > 0 ? src.x + src.width : src.x;
        const xEnd = sideSign > 0 ? dst.x + dst.width : dst.x;
        const yStart = src.cy;
        const yEnd = dst.cy;
        const dy = Math.abs(yEnd - yStart);
        const arcOut = Math.min(110, Math.max(42, dy * 0.28 + 26)) * sideSign;
        const cx1 = xStart + arcOut;
        const cx2 = xEnd + arcOut;
        pathD = `M ${xStart} ${yStart} C ${cx1} ${yStart}, ${cx2} ${yEnd}, ${xEnd} ${yEnd}`;
        mx = xStart + arcOut * 0.75;
        my = (yStart + yEnd) / 2;
      } else {
        const leftToRight = src.cx <= dst.cx;
        const x1 = leftToRight ? src.x + src.width : src.x;
        const y1 = src.cy;
        const x2 = leftToRight ? dst.x : dst.x + dst.width;
        const y2 = dst.cy;
        const span = Math.abs(x2 - x1);
        const bend = Math.max(44, Math.min(span * 0.48, 160));
        const cx1 = leftToRight ? x1 + bend : x1 - bend;
        const cx2 = leftToRight ? x2 - bend : x2 + bend;
        pathD = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;
        mx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
        my = 0.5 * (y1 + y2);
      }

      laidOutEdges.push({
        ...e,
        edgeKey: `${e.source}->${e.target}:${e.strength}:${idx}`,
        pathD,
        mx,
        my,
      });
    }

    const totalWidth = PAD_X * 2 + sortedDepths.length * NODE_W + Math.max(0, sortedDepths.length - 1) * COL_GAP;
    const totalHeight = PAD_Y * 2 + maxColHeight;

    return {
      nodes: laidOutNodes,
      edges: laidOutEdges,
      columns,
      bounds: {
        minX: 0,
        minY: 0,
        maxX: totalWidth,
        maxY: totalHeight,
        width: totalWidth,
        height: totalHeight,
      },
    };
  }

  /**
   * Compute pan/zoom transform to comfortably fit graph bounds inside the SVG stage.
   */
  function computeFitTransform(bounds, viewWidth, viewHeight, padding = 44) {
    const bw = Math.max(1, Number(bounds?.width || 600));
    const bh = Math.max(1, Number(bounds?.height || 400));
    const vw = Math.max(120, Number(viewWidth || 800));
    const vh = Math.max(120, Number(viewHeight || 600));
    const availW = Math.max(80, vw - padding * 2);
    const availH = Math.max(80, vh - padding * 2);
    const scale = Math.max(0.28, Math.min(1.15, Math.min(availW / bw, availH / bh)));
    const tx = Math.round((vw - bw * scale) / 2 - Number(bounds?.minX || 0) * scale);
    const ty = Math.round((vh - bh * scale) / 2 - Number(bounds?.minY || 0) * scale);
    return { scale, tx, ty };
  }

  return {
    NODE_W,
    NODE_H,
    computeLayout,
    computeFitTransform,
  };
});
