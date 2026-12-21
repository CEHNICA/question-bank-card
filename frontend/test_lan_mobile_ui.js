"use strict";

// 局域网手机端（lan/index.html + mobile.css + mobile.js）的界面接线检查：
// 顶栏/底栏去歧义、题卡详情与答案、图片放大、滚动自动加载、文件夹弹层去空壳。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const lan = path.join(__dirname, "lan");
const html = fs.readFileSync(path.join(lan, "index.html"), "utf8");
const css = fs.readFileSync(path.join(lan, "mobile.css"), "utf8");
const js = fs.readFileSync(path.join(lan, "mobile.js"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");

// ---- 顶栏：状态与「更多」各归其位，不再有重复的刷新按钮 ----
assert.match(html, /<button id="connect" aria-label="连接状态，点按刷新连接" title="点按刷新连接">连接中<\/button>/, "连接状态按钮说明它会刷新连接");
assert.match(html, /<button id="install" aria-label="更多：添加到桌面、全屏显示、从相册上传" title="更多">更多<\/button>/, "「更多」不再写成容易误解的「桌面」");
assert.match(html, /<h2>手机端设置<\/h2>/, "更多弹层的标题说清里面是什么");
assert.doesNotMatch(html, /id="refresh"/, "搜索栏不再放重复的「刷新」");
assert.doesNotMatch(js, /\$\('refresh'\)/, "脚本不再给已移除的刷新按钮挂事件");
assert.match(js, /\$\('connect'\)\.onclick = start;/, "点已连接即刷新连接并重读列表");

// ---- 底栏：「拍照录题」是操作入口，不再染成当前选中的样子 ----
assert.match(html, /<button id="capture" aria-label="拍照录题，拍完自动上传电脑">/, "拍照录题按钮保留在底栏");
assert.doesNotMatch(css, /#capture\s*\{\s*background:\s*var\(--green\)/, "拍照录题不再是铺满主色的实心块");
assert.match(css, /#capture\s*\{\s*color:\s*var\(--green\)\s*\}/, "拍照录题只保留绿色图标与文字");

// ---- 题卡详情：点开看答案与解析、点图放大 ----
assert.match(js, /function openDetail\(q\)/, "点题卡打开详情");
assert.match(js, /article\.onclick = event => \{/, "题卡可点按");
assert.match(js, /点按查看答案与解析 ›/, "题卡上写清点按能得到什么");
assert.match(js, /function answerOf\(q\)/, "详情优先取已保存解析，再退回题面答案");
assert.match(js, /if \(solution && \(text\(solution\.answer\)/, "有已保存解析版本时先显示它");
assert.match(js, /solution-images\/\$\{encodeURIComponent\(fig\.id\)\}/, "解析配图走局域网白名单里的 solution-images");
assert.match(js, /\/api\/library\/\$\{q\.id\}\/figures\/\$\{encodeURIComponent\(file\)\}/, "答案区题面配图走 figures 接口");
assert.match(js, /function openZoom\(src\)/, "图片可点开放大");
assert.match(html, /<dialog id="detail" aria-label="题目详情">/, "详情弹层存在");
assert.match(html, /<dialog id="zoom" aria-label="查看大图">/, "大图弹层存在");
assert.match(css, /#detail\s*\{[^}]*height:\s*100dvh/, "详情弹层在手机上是全屏的");
assert.match(js, /box\.className = 'answerBox'/, "答案盒子存在");
assert.match(css, /\.answerBox\s*\{[^}]*border-radius:\s*17px/, "答案盒子有卡片样式");
assert.doesNotMatch(js, /document\.createElement\('section'\);\s*\n\s*box\.className = 'answerBox'/, "答案盒子不能用 section（全局 section 高度 100%，会把短答案撑成整屏）");

// ---- 加载更多：滚到底附近自动加载，按钮仍可点 ----
assert.match(js, /IntersectionObserver/, "滚动到列表底部附近自动加载下一批");
assert.match(js, /rootMargin: '600px 0px'/, "提前 600px 触发自动加载");
assert.match(js, /\$\('more'\)\.onclick = \(\) => load\(true\)/, "「加载更多」按钮仍保留为兜底");
assert.match(js, /if \(append && loadingMore\) return;/, "自动加载不会并发重复请求");

// ---- 文件夹弹层：隐藏 0 题空壳，计数和名称分层 ----
assert.match(js, /const subtreeCount = \(raw, depth = 0\) => \{/, "按子树总量判断空文件夹");
assert.match(js, /if \(!term && subtreeCount\(raw\) === 0\) return;/, "不搜索时隐藏 0 题空文件夹");
assert.match(js, /badge\.className = 'fcount';/, "题数以次要样式跟在名称后面");
assert.match(css, /\.fcount\s*\{[^}]*color:\s*#667d74/, "题数字号更小、颜色更浅");
assert.match(css, /#folderList button\s*\{[^}]*min-height:\s*40px/, "文件夹行更紧凑");
assert.match(js, /selectFolder\.setAttribute\('aria-label'/, "文件夹按钮有包含题数的完整读屏名称");

// ---- 局域网白名单里要有手机详情用到的接口（防止详情在局域网被 403） ----
const lanAccess = fs.readFileSync(path.join(__dirname, "..", "backend", "core", "lan_access.py"), "utf8");
assert.match(lanAccess, /_LIBRARY_IMAGE = re\.compile\(rf"\^\/api\/library\/\{_UUID\}\/\(\?:figures\|question-images\)\/\[A-Za-z0-9_\.-\]\+\$"\)/, "局域网允许读题图与配图");
assert.match(lanAccess, /_LIBRARY_SOLUTION_IMAGE = re\.compile\(rf"\^\/api\/library\/\{_UUID\}\/solution-images\/\{_UUID\}\$"\)/, "局域网允许读解析配图");
assert.match(app, /function readerUnavailable\(\)/, "桌面端读题不可用判定仍在（本测试顺带确认脚本未被破坏）");
console.log("lan mobile UI checks passed");