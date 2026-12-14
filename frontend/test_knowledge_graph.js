"use strict";

// 知识图谱扩展（tiyouju-knowledge-graph）布局算法与 Zero-Ghost-UI 前端契约测试。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const layout = require("./knowledge-graph/knowledge-graph-layout.js");

test("computeLayout arranges prerequisite depths left-to-right without vertical overlap", () => {
  const result = layout.computeLayout({
    mode: "focus",
    focus_id: "t_focus",
    nodes: [
      { id: "t_root", name: "完全平方公式", depth: -2, question_count: 1, on_hard_spine: true },
      { id: "t_pre1", name: "配方法", depth: -1, question_count: 3, on_hard_spine: true },
      { id: "t_pre2", name: "因式分解", depth: -1, question_count: 0, on_hard_spine: false },
      { id: "t_focus", name: "一元二次方程", depth: 0, question_count: 5, on_hard_spine: true },
      { id: "t_co", name: "二次函数最值", depth: 0, question_count: 2, on_hard_spine: false },
      { id: "t_next", name: "二次不等式", depth: 1, question_count: 4, on_hard_spine: false },
    ],
    edges: [
      { source: "t_root", target: "t_pre1", strength: "hard", on_hard_spine: true },
      { source: "t_pre1", target: "t_focus", strength: "hard", on_hard_spine: true },
      { source: "t_pre2", target: "t_focus", strength: "soft", on_hard_spine: false },
      { source: "t_focus", target: "t_next", strength: "hard", on_hard_spine: false },
      { source: "t_focus", target: "t_co", strength: "cooccurrence", weight: 4 },
    ],
  });

  assert.equal(result.columns.length, 4);
  const byId = new Map(result.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get("t_root").x < byId.get("t_pre1").x, "2层先修应在1层先修左侧");
  assert.ok(byId.get("t_pre1").x < byId.get("t_focus").x, "直接前置应在焦点左侧");
  assert.ok(byId.get("t_focus").x < byId.get("t_next").x, "后续延伸应在焦点右侧");

  // Same-column nodes must never overlap vertically
  const colNeg1 = [byId.get("t_pre1"), byId.get("t_pre2")].sort((a, b) => a.y - b.y);
  assert.ok(colNeg1[1].y >= colNeg1[0].y + layout.NODE_H, "同列节点不得重叠");

  // All edges receive valid cubic Bezier SVG paths
  assert.equal(result.edges.length, 5);
  for (const e of result.edges) {
    assert.match(e.pathD, /^M\s+[-\d.]+\s+[-\d.]+\s+C\s+/, `边 ${e.edgeKey} 应生成有效贝塞尔路径`);
  }
});

test("computeFitTransform clamps zoom scale cleanly for tiny and large bounds", () => {
  const tiny = layout.computeFitTransform({ minX: 0, minY: 0, width: 200, height: 100 }, 1000, 700);
  assert.ok(tiny.scale <= 1.15 && tiny.scale >= 0.28);

  const huge = layout.computeFitTransform({ minX: 0, minY: 0, width: 8000, height: 5000 }, 800, 600);
  assert.ok(huge.scale >= 0.28 && huge.scale <= 1.15);
});

test("Zero-Ghost-UI slots, CC BY-NC 4.0 acknowledgment, and whiteboard queue wiring", () => {
  const eagleHtml = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");
  const kgHtml = fs.readFileSync(path.join(__dirname, "knowledge-graph", "index.html"), "utf8");
  const kgJs = fs.readFileSync(path.join(__dirname, "knowledge-graph", "knowledge-graph.js"), "utf8");
  const pluginsJs = fs.readFileSync(path.join(__dirname, "plugins.js"), "utf8");

  assert.match(
    eagleHtml,
    /data-plugin-slot="tiyouju-knowledge-graph"/,
    "Eagle 菜单与首页知识图谱入口必须绑定 tiyouju-knowledge-graph 插件槽"
  );
  assert.match(kgHtml, /id="kgDisabledGate"[^>]*\bhidden\b/, "知识图谱页应提供未开启引导门");
  assert.match(kgHtml, /id="kgAckNonCommercialChk"/, "在线导入 cn-math-taxonomy 前必须提供 CC BY-NC 4.0 协议确认勾选");
  assert.match(kgHtml, /CC BY-NC 4\.0/, "导入界面必须明确展示 CC BY-NC 4.0 协议说明与署名要求");
  assert.match(kgJs, /tiyouju_wb_pending_queue_v1/, "知识图谱去白板刷题应复用统一 sessionStorage 队列");
  assert.match(pluginsJs, /tiyouju-knowledge-graph/, "扩展中心应支持知识图谱说明与直达按钮");
});
