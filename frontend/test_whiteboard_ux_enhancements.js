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
  // 顶部主栏保持 12 枚高频直达，低频讲课教具收进 #wbAidsPopover 二级菜单
  assert.match(dock, /id="wbAidsMenuBtn"/, "顶栏应提供讲课教具折叠入口 #wbAidsMenuBtn");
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

test("#124: companion quote UI, Esc clear, payload passthrough, and scroll-to-highlight are wired", () => {
  assert.match(html, /id="wbAskQuote"/);
  assert.match(html, /id="wbAskQuoteText"/);
  assert.match(html, /id="wbAskQuoteClearBtn"/);
  assert.match(css, /\.wb-composer-quote\b/);
  assert.match(css, /\.wb-msg-quote\b/);
  assert.match(css, /\.wb-tip-card\.is-quote-highlight\b/);
  assert.match(js, /function setChatQuote\(tip\)/);
  assert.match(js, /function scrollToQuotedTip\(tipId\)/);
  assert.match(js, /quoted_tip_id:\s*quotedTipId \|\| ''/);
  assert.match(js, /quoted_text:\s*quotedText \|\| ''/);
  assert.match(js, /quoteBtn\.textContent = '引用'/);
});

test("companion style sync: warm stone + graphite tokens and unified 24x24 / 1.75px SVGs across sidebar and settings", () => {
  const pluginsCss = fs.readFileSync(path.join(__dirname, "plugins.css"), "utf8");
  const settingsJs = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");

  // 1. 白板右侧伴学栏移除高饱和橙/绿渐变底纹，用户气泡使用深石墨灰
  assert.doesNotMatch(css, /rgba\(255,\s*148,\s*66/, "伴学侧栏不应保留高饱和橙色径向渐变");
  assert.doesNotMatch(css, /linear-gradient\(135deg,\s*#ff8f3f/, "用户气泡不应保留强橙色渐变");
  assert.match(css, /\.wb-companion\s*\{[\s\S]*?--cp-ivory:\s*var\(--wb-rail\);[\s\S]*?background:\s*var\(--wb-rail\);/);
  assert.match(css, /\.wb-companion \.wb-msg-user\s*\{[\s\S]*?background:\s*#26313b;/i);

  // 2. #wbCompanionPanel 内全部 9 枚操作 SVG 统一 24x24 / 1.75px（排除小橘子角色插画 #wbHeroAvatarSvg）
  const panelStart = html.indexOf('id="wbCompanionPanel"');
  const panelEnd = html.indexOf("</aside>", panelStart);
  assert.ok(panelStart > 0 && panelEnd > panelStart, "应能定位 #wbCompanionPanel");
  const panelHtml = html.slice(panelStart, panelEnd);
  const actionSvgs = (panelHtml.match(/<svg[\s\S]*?<\/svg>/g) || []).filter(
    (svg) => !svg.includes('id="wbHeroAvatarSvg"')
  );
  assert.equal(actionSvgs.length, 9, `期望伴学侧栏包含 9 枚操作 SVG，实际 ${actionSvgs.length}`);
  for (const svg of actionSvgs) {
    assert.match(svg, /viewBox="0 0 24 24"/, `伴学侧栏 SVG 需统一 24x24: ${svg.slice(0, 80)}`);
    assert.match(svg, /stroke-width="1\.75"/, `伴学侧栏 SVG 需统一 stroke-width=1.75: ${svg.slice(0, 80)}`);
  }

  // 3. 伴学插件独立设置弹窗同步暖灰纸感 + 石墨灰，且 7 枚功能图标统一 24x24 / 1.75px
  assert.match(pluginsCss, /--comp-paper:\s*#f7f6f2;/i);
  assert.match(pluginsCss, /--comp-pine:\s*#26313b;/i);
  assert.doesNotMatch(pluginsCss, /#0e7c5c|#095f46/i, "伴学设置弹窗不应残留旧冷薄荷绿硬编码");
  for (const iconKey of ["brain", "key", "usage", "memory", "stickers", "chevron", "close"]) {
    const m = settingsJs.match(new RegExp(`\\b${iconKey}:\\s*'(<svg[\\s\\S]*?<\\/svg>)'`));
    assert.ok(m, `companion-plugin-settings.js 缺少 SECTION_ICONS.${iconKey}`);
    assert.match(m[1], /viewBox="0 0 24 24"/, `SECTION_ICONS.${iconKey} 需统一 24x24`);
    assert.match(m[1], /stroke-width="1\.75"/, `SECTION_ICONS.${iconKey} 需统一 stroke-width=1.75`);
  }
});
