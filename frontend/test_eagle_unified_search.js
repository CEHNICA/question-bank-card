"use strict";

// 电脑端顶栏搜索与左侧文件夹树共用同一个关键词（与平板统一搜索对齐）：
// 输入「必修」时，题目列表和文件夹树同时收窄；清空、删筛选胶囊、全部重置、
// 定位/跳转文件夹时两处一起复位，避免树还在过滤但题目已清空的错位状态。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const eagle = path.join(__dirname, "eagle");
const html = fs.readFileSync(path.join(eagle, "index.html"), "utf8");
const js = fs.readFileSync(path.join(eagle, "workbench.js"), "utf8");

// ---- 顶栏搜索框文案：说清它同时搜题目和文件夹 ----
assert.match(html, /id="globalSearchInput"[\s\S]{0,120}aria-label="搜索题目、文件夹、标签与详情字段"/, "顶栏搜索框的读屏名称包含文件夹");
assert.match(html, /id="globalSearchInput"[\s\S]{0,200}title="搜索题目、文件夹、标签与详情字段，按 \/ 聚焦"/, "悬停提示说明可搜文件夹");
assert.match(html, /id="globalSearchInput"[\s\S]{0,260}placeholder="搜索题目或文件夹"/, "占位文案与平板一致");
assert.match(js, /input\.placeholder = '搜索题目或文件夹';/, "离开特殊视图时恢复统一搜索占位文案");

// ---- 输入即同步筛文件夹树，带 90ms 防抖 ----
assert.match(js, /function syncFolderTreeKeyword\(keyword, \{ immediate = false \} = \{\}\) \{/, "统一的文件夹搜索同步函数存在");
assert.match(js, /folderTreeState\.search = next;\s*\n\s*if \(typeof renderFolderTree === 'function'\) renderFolderTree\(\);/, "关键词变化后重绘左侧文件夹树");
assert.match(js, /folderTreeKeywordTimer = setTimeout\(apply, 90\);/, "输入时防抖 90ms 再筛文件夹树");
assert.match(js, /const commitSearch = \(val\) => \{\s*\n\s*syncSearchClearUI\(\);\s*\n\s*filterState\.keyword = val;\s*\n\s*syncFolderTreeKeyword\(val, \{ immediate: !val \}\);/, "顶栏搜索提交时同步驱动题目和文件夹树，清空立即恢复");

// ---- 清空 / 删胶囊 / 全部重置 / 定位文件夹都成对复位 ----
assert.match(js, /function clearUnifiedSearchKeyword\(\) \{\s*\n\s*filterState\.keyword = '';\s*\n\s*resetServerLibrarySearchState\(\);[\s\S]{0,350}syncFolderTreeKeyword\('', \{ immediate: true \}\);/, "统一清空同时复位题目关键词、输入框和文件夹树");
assert.match(js, /function clearKeywordFilter\(\) \{\s*\n\s*clearUnifiedSearchKeyword\(\);\s*\n\s*applyFilters\(\);/, "筛选栏清空搜索走统一复位");
assert.match(js, /case 'keyword':\s*\n\s*clearUnifiedSearchKeyword\(\);\s*\n\s*break;/, "删掉搜索胶囊时文件夹树一起恢复");
assert.match(js, /folderTreeState\.activeId = 'all';\s*\n\s*folderTreeState\.search = '';/, "全部重置清空文件夹树过滤词");
assert.match(js, /folderTreeState\.search = String\(filterState\.keyword \|\| ''\)\.trim\(\)\.toLowerCase\(\);/, "恢复上次浏览状态时文件夹树沿用当时搜索词");
assert.match(js, /if \(folderTreeState\.search \|\| filterState\.keyword\) \{\s*\n\s*if \(typeof clearUnifiedSearchKeyword === 'function'\) clearUnifiedSearchKeyword\(\);[\s\S]{0,260}\}\s*\n\s*if \(typeof expandFolderAncestors === 'function'\) expandFolderAncestors\(targetNodeId\);/, "定位题目文件夹时先清空统一搜索再展开目录");

console.log("eagle unified folder search checks passed");