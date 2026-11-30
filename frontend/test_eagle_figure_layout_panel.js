"use strict";
// Word 式图片排布面板：单图环绕方式 + 多图排列方式
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");

// 1. 设置存取：存本机 localStorage，零后端改动
assert.match(html, /const EAGLE_FIGURE_LAYOUT_KEY = 'eagle_figure_layout_v1';/);
assert.match(html, /const EAGLE_FIGURE_MULTI_KEY = 'eagle_figure_multi_v1';/);
assert.match(html, /function figureLayoutOf\(fig, docId, number\)/);
assert.match(html, /function figureMultiOf\(docId, number\)/);
assert.match(html, /function setFigureLayoutFor\(key, layout\)/);
assert.match(html, /function setFigureMultiFor\(docId, number, multi\)/);

// 2. 五种单图环绕 + 两种多图排列
for (const key of ["auto", "inline", "float", "block", "behind"]) {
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
assert.match(html, /const floated = list\.filter\(f => \(options\.layoutFor \? options\.layoutFor\(f\) : 'auto'\) === 'float'\);/);
assert.match(html, /if \(!rest\.length\) return floatedHtml;/);

// 5. 面板：主菜单里两组选择 + 逐图右键菜单
assert.match(html, /id="eagleFigureAlignRow"/);
assert.match(html, /data-figure-layout="auto"/);
assert.match(html, /data-figure-layout="behind"/);
assert.match(html, /data-figure-multi="grid"/);
assert.match(html, /data-figure-multi="stack"/);
assert.match(html, /function openFigureLayoutMenu\(e, key, docId, number\)/);
assert.match(html, /eagle-q-figure-layoutable/);

// 6. 图上要能右键
assert.match(html, /oncontextmenu="openFigureLayoutMenu\(event,/);

console.log("配图排布面板：OK");
