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
assert.match(css, /\.folderList button\s*\{[^}]*min-height:\s*40px/, "文件夹行更紧凑（弹层与侧栏共用）");
assert.match(js, /selectFolder\.setAttribute\('aria-label'/, "文件夹按钮有包含题数的完整读屏名称");

// ---- 局域网白名单里要有手机详情用到的接口（防止详情在局域网被 403） ----
const lanAccess = fs.readFileSync(path.join(__dirname, "..", "backend", "core", "lan_access.py"), "utf8");
assert.match(lanAccess, /_LIBRARY_IMAGE = re\.compile\(rf"\^\/api\/library\/\{_UUID\}\/\(\?:figures\|question-images\)\/\[A-Za-z0-9_\.-\]\+\$"\)/, "局域网允许读题图与配图");
assert.match(lanAccess, /_LIBRARY_SOLUTION_IMAGE = re\.compile\(rf"\^\/api\/library\/\{_UUID\}\/solution-images\/\{_UUID\}\$"\)/, "局域网允许读解析配图");
assert.match(app, /function readerUnavailable\(\)/, "桌面端读题不可用判定仍在（本测试顺带确认脚本未被破坏）");

// ---- 平板：详情居中卡片、竖屏两列、白板页让出底栏、详情内可直接写/问 ----
assert.match(js, /document\.documentElement\.dataset\.device = phone \? 'phone' : 'tablet';/, "按设备标记 phone/tablet 供样式区分");
assert.match(html, /<body data-page="library">/, "初始页面标记为题库，供平板样式隐藏底栏");
assert.match(html, /<button id="boardBack" hidden aria-label="返回题库">‹ 题库<\/button>/, "平板白板页有返回题库入口");
assert.match(html, /<div class="row" id="detailActions" hidden><button id="detailAsk">问老师<\/button><button id="detailBoard" class="primary">写一写<\/button><\/div>/, "平板详情底部有问老师/写一写操作栏");
assert.match(js, /\$\('boardBack'\)\.hidden = phone;/, "手机没有白板页，不显示返回题库");
assert.match(js, /\$\('boardBack'\)\.onclick = \(\) => go\('library'\);/, "白板返回题库可用");
assert.match(js, /\$\('detailActions'\)\.hidden = phone;/, "手机详情仍保持全屏阅读，不显示底部操作栏");
assert.match(js, /\$\('detailAsk'\)\.hidden = phone \|\| tutorTab\.hidden;/, "未开启伴学时详情不显示问老师");
assert.match(js, /\$\('detailBoard'\)\.onclick = \(\) => \{/, "详情里可直接进入写一写");
assert.match(js, /\$\('detailAsk'\)\.onclick = \(\) => \{/, "详情里可直接进入问老师");
assert.match(js, /if \(phone\) article\.append\(hint\);\s*\n\s*else \{/, "手机把提示放卡底；平板把提示与操作按钮放在同一行");
assert.match(js, /actions\.prepend\(hint\);\s*\n\s*actions\.prepend\(toggle\);/, "平板题卡操作行依次是查看解析、提示、问老师、写一写");
assert.match(js, /document\.body\.dataset\.page = next;/, "切换页面时同步 body[data-page]");
assert.match(css, /@media \(min-width:900px\) \{\s*\n\s*#board:has\(#problem:not\(\[hidden\]\)\) \{ display:grid/, "只有横屏宽平板（≥900px）白板才左右分栏");
assert.match(css, /html\[data-device=tablet\] #cards \{ grid-template-columns:repeat\(auto-fill,minmax\(min\(100%,340px\),1fr\)\) \}/, "竖屏平板题卡可排两列");
assert.match(css, /html\[data-device=tablet\] #detail \{[^}]*width:min\(92vw,840px\);[^}]*height:fit-content;[^}]*max-height:88dvh;[^}]*margin:auto;/, "平板题目详情是居中的内容高度卡片");
assert.match(css, /html\[data-device=tablet\] #detailBody \{[^}]*flex:0 1 auto;/, "平板详情正文按内容收缩，超出才滚动");
assert.match(css, /html\[data-device=tablet\] body\[data-page=board\] nav \{ display:none \}/, "平板白板页隐藏底部导航把高度让给书写区");
assert.match(css, /html\[data-device=phone\] #detailActions \{ display:none \}/, "手机样式兜底隐藏详情底部操作栏");

// ---- 横屏平板借鉴电脑端：顶部横向导航、左侧常驻文件夹栏（可收起）、题卡内展开解析 ----
assert.match(html, /<aside id="sideFolders" aria-label="题库文件夹">/, "题库页有左侧文件夹栏容器");
assert.match(html, /<div class="sideHead"><h3><svg[^>]*>.*?<\/svg>文件夹<\/h3><button id="sideToggle"[^>]*>‹<\/button><\/div>/, "文件夹栏有图标标题和收起按钮");
assert.match(html, /<div id="sideFolderList" class="folderList"><\/div>/, "侧栏文件夹树独立于弹层");
assert.match(js, /function buildAnswerBox\(q, sol = answerOf\(q\)\)/, "答案区抽成可复用构建函数");
assert.match(js, /body\.replaceChildren\(card, buildAnswerBox\(q\)\)/, "题目详情复用答案区构建函数");
assert.match(js, /inline\.className = 'inlineAnswer';/, "横屏题卡内联答案区");
assert.match(js, /toggle\.className = 'detailToggle';/, "题卡底部查看解析按钮");
assert.match(js, /toggle\.textContent = show \? '收起解析' : '查看解析';/, "内联解析可收起");
assert.match(js, /if \(event\.target\.closest\('\.inlineAnswer'\)\) return;/, "点内联解析不误开居中详情");
assert.match(js, /function renderFolderTree\(box, term\)/, "文件夹树可渲染到侧栏或弹层");
assert.match(js, /renderFolderTree\(\$\('sideFolderList'\), \$\('search'\)\.value\.trim\(\)\.toLowerCase\(\)\)/, "侧栏文件夹树与普通搜题共用同一个搜索栏");
assert.match(html, /id="search" placeholder="搜索题目或文件夹" aria-label="搜索题库与文件夹"/, "搜索栏同时提示可搜题目和文件夹");
assert.match(js, /folderSearchTimer = setTimeout\(renderFolders, 100\);/, "输入搜索词时同步筛选文件夹树");
assert.match(js, /RECENT_KEY = 'tyj\.recentFolders\.1'/, "最近打开的文件夹持久化");
assert.match(js, /addSection\('最近打开', 'recent'/, "侧栏顶部显示最近打开分区");
assert.match(js, /collapsedGroups/, "侧栏分区可折叠并记住本次会话状态");
assert.match(css, /html\[data-device=tablet\] #sideFolderList > h3 \{ position:sticky; top:-2px;/, "侧栏分区标题吸顶");
assert.match(css, /html\[data-device=tablet\] #sideFolderList \.folderRow button \{[^}]*font-size:14\.5px;/, "侧栏文件夹字号提升到 14.5px");
assert.match(js, /\$\('sideToggle'\)\.onclick = \(\) => \{ document\.body\.classList\.add\('side-collapsed'\); scheduleCardsLayout\(\); \}/, "侧栏可收起并触发布局更新");
assert.match(js, /document\.body\.classList\.remove\('side-collapsed'\)/, "收起后点「文件夹」重新展开侧栏");
assert.match(js, /all\.classList\.add\('allSelected'\)/, "未选文件夹时高亮「全部题目」");
assert.match(js, /const ICON_FOLDER = /, "侧栏文件夹行有文件夹图标");
assert.match(js, /const ICON_ALL = /, "侧栏「全部题目」有网格图标");
assert.match(js, /if \(side\) all\.prepend\(icon\(ICON_ALL\)\);/, "只在侧栏给「全部题目」加图标");
assert.match(js, /if \(side\) selectFolder\.prepend\(icon\(ICON_FOLDER\)\);/, "只在侧栏给文件夹行加图标");
assert.match(js, /selectFolder\.title = term \? path : node\.name;/, "侧栏截断的长名称可悬停看全名");
assert.match(css, /html\[data-device=tablet\] #sideFolders \{[^}]*border-radius:20px;[^}]*background:linear-gradient\(/, "左侧文件夹栏做成圆角渐变面板");
assert.match(css, /html\[data-device=tablet\] #sideFolderList > button\.allSelected \{[^}]*linear-gradient/, "选中「全部题目」为绿色主按钮");
assert.match(css, /html\[data-device=tablet\] #sideFolderList \.fname \{[^}]*text-overflow:ellipsis;[^}]*white-space:nowrap/, "侧栏长文件夹名单行省略，保持紧凑");
assert.match(css, /html\[data-device=tablet\] #sideFolderList \.fcount \{[^}]*border-radius:999px/, "侧栏题数做成小胶囊");
assert.match(css, /(?:^|\n)#sideFolders \{ display:none \}/, "手机和竖屏默认不显示侧栏");
assert.match(css, /@media \(min-width:900px\) \{\s*\n\s*html\[data-device=tablet\] body \{ display:grid; grid-template-columns:auto minmax\(0,1fr\) auto; grid-template-rows:56px minmax\(0,1fr\) \}/, "横屏平板顶栏品牌、导航与状态合并成 56px 单行");
assert.match(css, /html\[data-device=tablet\] body\[data-page=board\] > header,/, "平板白板页隐藏品牌顶栏，只保留题库返回与书写工具");
assert.match(css, /@media \(min-width:600px\) and \(max-width:899px\) \{\s*\n\s*html\[data-device=tablet\] header \{ padding:4px 16px \}/, "600–899px 竖屏/分屏平板使用精简顶部导航");
assert.match(js, /return !phone && innerWidth >= 600;/, "平板各宽度（含竖屏与分屏）启用瀑布流");
assert.match(css, /html\[data-device=tablet\] #cards\.masonry > article \{[^}]*animation:cardIn/, "瀑布流题卡淡入");
assert.match(js, /img\.loading = 'lazy'; img\.decoding = 'async';/, "题图懒加载并异步解码");
assert.match(js, /requestAnimationFrame\(\(\) => \{ \$\('library'\)\.scrollTop = scrollBefore; \}\)/, "加载更多后保持阅读位置不跳动");
assert.match(css, /html\[data-device=tablet\] #cards \.actions button \{ min-height:44px;/, "平板题卡操作按钮达到 44px 触控目标");
// ---- 大图查看手势、白板工具栏、快捷键 ----
assert.match(js, /img\.addEventListener\('pointerdown'/, "大图查看支持指针手势");
assert.match(js, /zoomGesture = \{type:'pinch'/, "大图支持双指捏合缩放");
assert.match(js, /zoomAt\(e\.clientX, e\.clientY, zoomScale > 1\.01 \? 1 : 2\.5\)/, "大图支持双击放大/还原");
assert.match(js, /zoomX = zoomGesture\.tx \+ \(e\.clientX - zoomGesture\.lastX\)/, "放大后支持拖动平移");
assert.match(css, /#zoomImg \{[^}]*touch-action:none;/, "大图关闭浏览器默认触摸滚动以支持手势");
assert.match(html, /<span class="brushGroup" role="group" aria-label="笔色">/, "白板主工具栏直接放笔色");
assert.match(html, /<span class="brushGroup" role="group" aria-label="笔粗细">/, "白板主工具栏直接放笔粗细");
assert.match(html, /<button id="focusBoard" aria-pressed="false">专注书写<\/button>/, "白板有专注书写按钮");
assert.match(js, /active\.stroke\.width = Math\.round\(widths\[size\] \* \(0\.55 \+ pressure \* 0\.9\)/, "手写笔按压力调整笔画粗细");
assert.match(js, /if \(e\.pointerType === 'pen' && !penOnly\) \{\s*\n\s*setPenOnly\(true\);/, "检测到笔输入时自动忽略手掌");
assert.match(js, /function repeatPress\(el, fn\)/, "撤销/重做支持长按连续执行");
assert.match(js, /const edgeTarget = e\.target\.closest\('#board > aside'\) \|\| e\.target === \$\('board'\);/, "白板左边缘包括留白区域都可起滑");
assert.match(js, /boardEdgeSwipe = t\.clientX <= 24 && edgeTarget \? \{x:t\.clientX, y:t\.clientY\} : null;/, "白板左边缘右滑返回题库");
assert.match(js, /if \(next !== 'board'\) setBoardFocus\(false\);/, "离开白板时自动退出专注模式");
assert.match(js, /document\.addEventListener\('keydown', event => \{/, "键盘快捷键：Esc、方向键、空格翻页");
assert.match(css, /html\[data-device=tablet\] nav button \{ flex:0 0 auto; flex-direction:row;/, "横屏平板导航改为横向标签");
assert.match(css, /html\[data-device=tablet\] #library \{ display:grid; grid-template-columns:244px minmax\(0,1fr\);/, "横屏平板题库页左侧常驻文件栏、右侧题卡");
assert.match(css, /html\[data-device=tablet\] #sideFolders \{ display:flex;/, "横屏平板显示左侧文件栏");
assert.match(css, /html\[data-device=tablet\] #cards \{ grid-template-columns:repeat\(2,minmax\(0,1fr\)\) \}/, "横屏平板题卡默认两列（脚本未启用时也两列）");
assert.match(css, /html\[data-device=tablet\] #cards\.masonry \{ display:block; position:relative \}/, "瀑布流开启后卡片容器改为定位容器");
assert.match(css, /html\[data-device=tablet\] #cards\.masonry > article \{ position:absolute; top:0; left:0;/, "瀑布流卡片由脚本按列绝对定位");
assert.match(js, /function cardsAreWaterfall\(\)/, "只在横屏平板启用瀑布流");
assert.match(js, /function layoutCards\(\)/, "瀑布流布局函数存在");
assert.match(js, /box\.classList\.add\('masonry'\)/, "启用瀑布流时给题卡容器加类");
assert.match(js, /Math\.floor\(\(width \+ gap\) \/ 344\)/, "按宽度在 2–3 列之间自适应");
assert.match(js, /const heights = cards\.map\(card => card\.getBoundingClientRect\(\)\.height\)/, "按每张卡实际高度排布");
assert.match(js, /if \(colY\[c\] < colY\[col\] - 0\.5\) col = c;/, "下一张卡放进当前最矮的一列");
assert.match(js, /new ResizeObserver\(scheduleCardsLayout\)/, "展开解析或图片加载改变高度后自动重排");
assert.match(js, /new MutationObserver\(records => \{/, "新增/清空题卡后自动重排");
assert.match(js, /matchMedia\('\(min-width:900px\)'\)\.addEventListener\?\.\('change', scheduleCardsLayout\)/, "横竖屏切换或尺寸变化后重排");
assert.match(js, /toggle\.setAttribute\('aria-expanded', String\(show\)\);\s*\n\s*scheduleCardsLayout\(\);/, "卡内展开解析后立即重排瀑布流");
assert.match(css, /html\[data-device=tablet\] body\.side-collapsed #sideFolders \{ display:none \}/, "收起后隐藏侧栏");
assert.match(css, /html\[data-device=tablet\] body\.side-collapsed \.search #folder \{ display:flex \}/, "收起后搜索栏出现「文件夹」按钮");
assert.match(css, /html\[data-device=tablet\] #cards \.actions \.detailToggle \{ display:inline-flex;[^}]*margin-right:auto/, "横屏平板题卡底部显示「查看解析」并靠左");
assert.match(css, /html\[data-device=tablet\] #cards \.actions \.cardHint \{ display:none \}/, "横屏平板不再显示文字版点按提示");
// ---- 3.7.3.11 平板白板移植电脑端成果：图形规整、划拉擦除、荧光笔、纸张底纹 ----
assert.match(html, /<button id="highlighter" aria-pressed="false"[^>]*>荧光<\/button>/, "白板有荧光笔");
assert.match(html, /<button id="autoShape" aria-pressed="true"/, "白板有图形规整开关");
assert.match(html, /<button id="scratchErase" aria-pressed="true"/, "白板有划拉擦除开关");
assert.match(html, /<button id="paperStyle"[^>]*>底纹：点阵<\/button>/, "白板可切换纸张底纹");
assert.match(html, /<button class="swatch" data-color="3" aria-label="松绿"/, "笔色补齐电脑端松绿笔");
assert.match(js, /script\.src = '\/whiteboard-ink-engine\.js'/, "白板按需加载电脑端同源笔迹算法引擎");
assert.match(js, /inkEngineObj\.recognizeShape\(/, "图形规整直接调用电脑端 recognizeShape");
assert.match(js, /inkEngineObj\.detectScratchEraseGesture\(/, "乱划擦除直接调用电脑端手势识别");
assert.match(js, /active\.holdTimer = setTimeout\(\(\) => \{\s*\n\s*if \(!active \|\| active\.snapped\) return;\s*\n\s*if \(tryAutoShape\(active\.stroke\)\) active\.snapped = true;\s*\n\s*\}, 480\)/, "图形规整遵循电脑端停笔约半秒再规整，不打断正常连笔");
assert.match(js, /const highWidths = \[14,24,38\];/, "荧光笔沿用电脑端三档宽度");
assert.match(js, /const paperStyles = \[\['dot','点阵'\],\['grid','方格'\],\['ruled','横线'\],\['blank','空白'\]\];/, "纸张底纹与电脑端一致：点阵/方格/横线/空白");
assert.match(css, /#paper\.paper-grid \{/, "方格纸底纹样式存在");
assert.match(css, /#paper\.paper-ruled \{/, "横线纸底纹样式存在");
assert.match(css, /\.tools button\.swatch\[data-color="3"\] \{ background:#157a5e \}/, "松绿笔色与电脑端一致");
console.log("lan mobile UI checks passed");