"use strict";

// 回归守卫：#154 笔/鼠输入模式、#155 共享顶点联动与分解、#156 暖灰纸感主题与动态笔尖光标、
// #157 统一 24x24 / 1.75px 工具栏 SVG 规范、#124 伴学聊天引用追问。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const WB_DIR = path.join(__dirname, "whiteboard");
const html = fs.readFileSync(path.join(WB_DIR, "index.html"), "utf8");
const css = fs.readFileSync(path.join(WB_DIR, "whiteboard.css"), "utf8");
const js = fs.readFileSync(path.join(WB_DIR, "whiteboard.js"), "utf8");

test("#154: inputMode distinguishes pen and mouse and hides subtle image hover frame in pen mode", () => {
  assert.match(js, /inputMode:\s*'mouse'/);
  assert.match(js, /function setInputMode\(mode\)/);
  assert.match(js, /setInputMode\('pen'\)/);
  assert.match(js, /setInputMode\('mouse'\)/);
  assert.match(js, /const isPenHover = evt\.pointerType === 'pen' \|\| state\.inputMode === 'pen'/);
  assert.match(css, /\.wb-canvas-stage\[data-input-mode="pen"\] \.wb-image-frame\.is-subtle\s*\{[\s\S]*?opacity:\s*0\s*!important/);
});

test("#155: shared node merging, linked parametric drag, dual-ring highlight, and split cooldown are wired", () => {
  assert.match(js, /sharedNodes:\s*new Map\(\)/);
  assert.match(js, /function mergeLineEndpointsIntoSharedNodes\(entry\)/);
  assert.match(js, /function splitSharedNode\(nodeId\)/);
  assert.match(js, /state\.splitIgnorePairs\.set\(/);
  assert.match(js, /function showSharedNodeSplitPill\(nodeId\)/);
  assert.match(js, /pill\.textContent = '分解'/);
  assert.match(css, /\.wb-shared-node-pill\b/);
});

test("#156: warm gray paper theme, 5 dynamic SVG tool cursors, drawing hide, and collapsed current pen pill", () => {
  assert.match(css, /--wb-paper:\s*#f7f6f2;/i);
  assert.match(css, /\.wb-canvas-stage\.is-ink-drawing\s*\{[\s\S]*?cursor:\s*none\s*!important;/);
  assert.match(css, /\.wb-canvas-stage\[data-tool-cursor\]\s*\{[\s\S]*?cursor:\s*var\(--wb-tool-cursor/);
  assert.match(html, /<button id="wbCurrentPenPill"[^>]*\bhidden\b/);
  for (const kind of ["fountain", "brush", "pencil", "highlighter", "eraser"]) {
    assert.match(js, new RegExp(`\\b${kind}:\\s*\\{\\s*hx:\\s*\\d+`), `缺少 ${kind} 光标模板`);
  }
  assert.match(js, /function buildToolCursorUrl\(kind, inkHex = '#1F2933'\)/);
});

test("#157: toolbar SVGs share 24x24 / 1.75px spec, 45deg bottom-left pen alignment, 1-to-1 cursors, and slim aids menu", () => {
  const dockStart = html.indexOf('id="wbToolDock"');
  const dockEnd = html.indexOf('id="wbPenHud"', dockStart);
  assert.ok(dockStart > 0 && dockEnd > dockStart);
  const dock = html.slice(dockStart, dockEnd);
  const svgs = dock.match(/<svg[\s\S]*?<\/svg>/g) || [];
  assert.ok(svgs.length >= 15, `期望工具栏包含 >=15 个 SVG，实际 ${svgs.length}`);
  for (const svg of svgs) {
    assert.match(svg, /viewBox="0 0 24 24"/, `工具栏 SVG 需统一 24x24: ${svg.slice(0, 80)}`);
    assert.match(svg, /stroke-width="1\.75"/, `工具栏 SVG 需统一 stroke-width=1.75: ${svg.slice(0, 80)}`);
  }
  const penPaths = [];
  for (let i = 0; i <= 4; i += 1) {
    const m = dock.match(new RegExp(`data-tool="pen-${i}"[\\s\\S]*?(<svg[\\s\\S]*?<\\/svg>)`));
    assert.ok(m, `缺少 pen-${i} 图标`);
    penPaths.push(m[1].replace(/\s+/g, " ").trim());
  }
  assert.equal(new Set(penPaths).size, 5, "5 支画笔的 SVG 图标应互不重复");
  // pen-0 钢笔应统一 45° 朝左下（笔尖位于左下角 (3.5, 20.5)），不再反向朝左上 (2, 2)
  assert.match(penPaths[0], /M3\.5 20\.5/, "pen-0 钢笔笔尖应统一朝左下");
  assert.doesNotMatch(penPaths[0], /M2 2L9\.5 9\.5/, "pen-0 不应再使用朝左上的反向路径");
  // 顶部主栏保持高频直达，低频讲课教具收进 #wbAidsPopover 下拉菜单，入口使用下拉箭头而非四宫格
  assert.match(dock, /id="wbAidsMenuBtn"/, "顶栏应提供讲课教具下拉入口 #wbAidsMenuBtn");
  assert.match(dock, /id="wbAidsMenuBtn"[\s\S]*?class="wb-aids-chevron"/, "折叠入口应使用下拉箭头图标 .wb-aids-chevron");
  assert.match(css, /\.wb-aids-btn\[aria-expanded="true"\]\s+\.wb-aids-chevron\s*\{[\s\S]*?rotate\(180deg\)/);
  assert.match(dock, /id="wbAidsPopover"/, "低频教具应收纳在 #wbAidsPopover 内");
  const aidsStart = dock.indexOf('id="wbAidsPopover"');
  const aidsHtml = dock.slice(aidsStart);
  for (const marker of ['data-tool="laser"', 'data-tool="space"', 'id="wbRulerBtn"', 'id="wbCurtainBtn"', 'id="wbInsertImageBtn"', 'id="wbCyclePenBtn"']) {
    assert.ok(aidsHtml.includes(marker), `低频教具 ${marker} 应收纳在 #wbAidsPopover 内`);
  }
  // 1:1 图标 ↔ 光标映射校验（pen-0 fountain / pen-1 pencil / pen-2 fineliner / pen-3 brush / pen-4 highlighter / eraser）
  assert.match(js, /\bfineliner:\s*\{\s*hx:\s*3/, "应包含 45° 朝左下的制图针管笔光标 fineliner");
  assert.match(js, /function resolveToolCursorKind\(toolKey/);
  assert.match(js, /if \(idx === 1\) return 'pencil';/);
  assert.match(js, /if \(idx === 2\) return 'fineliner';/);
  assert.match(js, /if \(idx === 3\) return 'brush';/);
});

test("all frontend CSS files have strictly balanced braces and closed comments", () => {
  const walkCss = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === "node_modules" || ent.name === "vendor" || ent.name === "dist") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkCss(full, out);
      else if (ent.name.endsWith(".css")) out.push(full);
    }
    return out;
  };
  const cssFiles = walkCss(__dirname);
  assert.ok(cssFiles.length >= 15, `期望扫描到 >=15 份 CSS，实际 ${cssFiles.length}`);
  for (const file of cssFiles) {
    const rel = path.relative(__dirname, file);
    const src = fs.readFileSync(file, "utf8");
    const cleaned = src.replace(/\/\*[\s\S]*?\*\//g, (m) => "\n".repeat((m.match(/\n/g) || []).length));
    assert.equal(cleaned.includes("/*"), false, `${rel} 存在未闭合 /* 注释`);
    let depth = 0;
    let inStr = null;
    let escaped = false;
    for (let i = 0; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === "'" || ch === '"') inStr = ch;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        assert.ok(depth >= 0, `${rel} 出现多余闭合大括号 '}'`);
      }
    }
    assert.equal(depth, 0, `${rel} 存在 ${depth} 个未闭合 '{'`);
  }
});

test("#124: host whiteboard delegates Escape and companion UI slot cleanly to decoupled sidecar plugin", () => {
  assert.match(html, /id="wbCompanionMount"[^>]*\bhidden\b/);
  assert.doesNotMatch(html, /id="wbAskQuote"|id="wbCompanionPanel"/);
  assert.match(js, /emitCompanionEvent\('escape',\s*\{\}\)/);
  assert.match(js, /emitCompanionEvent\('close-popovers',\s*\{\}\)/);
});

test("companion style sync: host plugin dialog keeps warm stone + graphite tokens and whiteboard strips proprietary companion UI", () => {
  const pluginsCss = fs.readFileSync(path.join(__dirname, "plugins.css"), "utf8");

  // 1. 宿主白板已彻底剥离伴学侧栏 HTML/CSS（由闭源侧车仓按需加载），仅保留空挂载槽
  assert.doesNotMatch(css, /rgba\(255,\s*148,\s*66/, "白板宿主样式不应保留高饱和橙色径向渐变");
  assert.doesNotMatch(css, /linear-gradient\(135deg,\s*#ff8f3f/, "白板宿主样式不应保留强橙色渐变");
  assert.match(css, /\.wb-companion-mount\s*\{[\s\S]*?background:\s*var\(--wb-rail\);/);
  assert.doesNotMatch(html, /id="wbCompanionPanel"/, "伴学侧栏 HTML 应已剥离至闭源侧车仓");

  // 2. 开源宿主插件弹窗保持暖灰纸感 + 石墨灰，且伴学设置脚本已剥离至闭源插件仓
  assert.match(pluginsCss, /--comp-paper:\s*#f7f6f2;/i);
  assert.match(pluginsCss, /--comp-pine:\s*#26313b;/i);
  assert.doesNotMatch(pluginsCss, /#0e7c5c|#095f46/i, "宿主插件弹窗不应残留旧冷薄荷绿硬编码");
  assert.equal(
    fs.existsSync(path.join(__dirname, "companion-plugin-settings.js")),
    false,
    "companion-plugin-settings.js 应已剥离迁入闭源侧车仓"
  );
});
