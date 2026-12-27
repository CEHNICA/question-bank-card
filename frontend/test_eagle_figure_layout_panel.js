"use strict";
// Word 式图片排布面板：单图环绕方式 + 多图排列方式
const assert = require("node:assert/strict");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();

// 1. 设置存取：存本机 localStorage，零后端改动
assert.match(html, /const EAGLE_FIGURE_LAYOUT_KEY = 'eagle_figure_layout_v1';/);
assert.match(html, /const EAGLE_FIGURE_MULTI_KEY = 'eagle_figure_multi_v1';/);
assert.match(html, /function figureLayoutOf\(fig, docId, number\)/);
assert.match(html, /function figureMultiOf\(docId, number\)/);
assert.match(html, /function setFigureLayoutFor\(key, layout\)/);
assert.match(html, /function setFigureMultiFor\(docId, number, multi\)/);

// 2. 六种单图环绕 + 两种多图排列
for (const key of ["auto", "inline", "float", "float-left", "block", "behind"]) {
  assert.match(html, new RegExp(`\\{ key: '${key}',`), `缺单图环绕方式 ${key}`);
}
for (const key of ["grid", "stack"]) {
  assert.match(html, new RegExp(`\\{ key: '${key}',`), `缺多图排列方式 ${key}`);
}

// 3. 渲染分支：每种姿态都有对应的 class
assert.match(html, /\.eagle-q-figure-inline \{/);
assert.match(html, /\.eagle-q-figure-block \{/);
assert.match(html, /\.eagle-q-figure-behind \{/);
assert.match(html, /\.eagle-q-figure-stack \{ display: flex; flex-direction: column;/);
assert.match(html, /options\.layout === 'float'/);
assert.match(html, /options\.layout === 'inline'/);
assert.match(html, /options\.layout === 'block'/);
assert.match(html, /options\.layout === 'behind'/);

// 4. 网格里的图拿不到 float（grid item 会把 float 压成 none），所以要把
//    环绕模式的图从网格里拿出来单独右浮
assert.match(html, /const floated = list\.filter\(f => \{/);
assert.match(html, /layout === 'float' \|\| layout === 'float-left'/);
assert.match(html, /if \(!rest\.length\) return floatedHtml;/);

// 5. 面板：主菜单里两组选择 + 逐图右键菜单
assert.match(html, /id="eagleFigureAlignRow"/);
assert.match(html, /data-figure-layout="auto"/);
assert.match(html, /data-figure-layout="behind"/);
assert.match(html, /data-figure-multi="grid"/);
assert.match(html, /data-figure-multi="stack"/);
assert.match(html, /function openFigureLayoutMenu\(e, key, docId, number\)/);
assert.match(html, /eagle-q-figure-layoutable/);

// 5.1 调大小按钮只锚定图片本体：贴图片右下角，悬停图片才出现，不随整行全宽容器飘到卡片右侧
assert.match(html, /class="eagle-q-fig-media"/);
assert.match(html, /\.eagle-q-fig-media:hover \.eagle-fig-resize-chip/);
assert.doesNotMatch(html, /\.eagle-q-figure-layoutable:hover \.eagle-fig-resize-chip/);
assert.match(html, /@media print \{ \.eagle-fig-resize-chip \{ display: none !important; \} \}/);

// 6. 图上要能右键/双击、点调大小按钮开菜单，但题面 HTML 会被净化器删掉所有 on* 属性，
//    所以必须用 data-* 标记 + document 事件委托，不能依赖 inline onclick/oncontextmenu。
assert.match(html, /data-fig-layout-key="\$\{escapeHtml\(key\)\}"/);
assert.match(html, /data-fig-resize-chip="1"/);
assert.match(html, /ev\.target\.closest\('\.eagle-fig-resize-chip'\)/);
assert.match(html, /addEventListener\('contextmenu', \(ev\) => \{/);
assert.match(html, /addEventListener\('dblclick', \(ev\) => \{/);
assert.doesNotMatch(html, /oncontextmenu="openFigureLayoutMenu\(event,/);
assert.doesNotMatch(html, /ondblclick="openFigureLayoutMenu\(event,/);
assert.doesNotMatch(html, /onclick="openFigureLayoutMenu\(event,/);

// 7. 回归门禁：衬底解死锁 + 搜索同步 + 嵌入/选项图可调 + 多图选中态 + 矮视口可滚 + 编辑台同步
assert.match(html, /\.eagle-q-figure-behind \.eagle-fig-resize-chip \{[^}]*pointer-events:\s*auto/);
assert.match(html, /\.eagle-fig-resize-chip \{[^}]*white-space:\s*nowrap/);
assert.match(html, /#eagleContextMenu\.eagle-fig-layout-menu \{[^}]*overflow-y:\s*auto/);
assert.match(html, /function findEagleQuestionsByPubOrId\(/);
assert.match(html, /function clearLocalFigureLayoutOverridesForQuestion\(/);
assert.match(html, /eagleVirtualList\.invalidateQuestion\(q\.id\)/);
assert.match(html, /kind:\s*'local-layout'/);
assert.match(html, /const currentMulti = figureMultiOf\(/);
assert.match(html, /data-fig-slot="/);
assert.match(html, /\.eagle-q-figure-anchor\.is-preview-wide/);
assert.match(html, /const resolvedUnanchoredLayout = \(f\) => computeWrap\(f, false\);/);
assert.match(html, /\.eagle-q-figure-block:not\(\[data-width-mm=""\]\) \{ max-width: 100%; \}/);
assert.match(html, /\.eagle-q-stem:has\(\.eagle-q-figure-behind\) \{ min-height: 220px; \}/);
assert.match(html, /options\.layout === 'behind'\s*\?\s*` style="max-width:min\(100%, \$\{customW\}mm\);width:auto;max-height:180px;height:auto;"`/);

console.log("配图排布面板：OK");
