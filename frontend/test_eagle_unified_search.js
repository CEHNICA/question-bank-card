"use strict";

// 顶栏搜索只搜题目（题干、答案、解析、标签等），始终走服务端全库检索；
// 左侧文件夹树保留自己的搜索框，两者互不联动。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { functionSource } = require("./test_eagle_source");

const eagle = path.join(__dirname, "eagle");
const html = fs.readFileSync(path.join(eagle, "index.html"), "utf8");
const js = fs.readFileSync(path.join(eagle, "workbench.js"), "utf8");

assert.match(html, /id="globalSearchInput"[\s\S]{0,120}aria-label="搜索题目、答案、解析、标签"/, "顶栏搜索框读屏名称写明搜索范围");
assert.match(html, /id="globalSearchInput"[\s\S]{0,200}title="搜索题目、答案、解析、标签，按 \/ 聚焦"/, "悬停提示写明搜索范围");
assert.match(html, /id="globalSearchInput"[\s\S]{0,260}placeholder="搜索题目、答案、解析、标签…"/, "占位文案写明搜索范围");
assert.match(js, /input\.placeholder = '搜索题目、答案、解析、标签…';/, "离开特殊视图时恢复默认搜索占位");

const commitSearch = js.slice(js.indexOf("const commitSearch = (val) => {"), js.indexOf("if (clearSearchBtn) {"));
assert.ok(commitSearch, "必须定义 commitSearch");
assert.doesNotMatch(commitSearch, /syncFolderTreeKeyword/, "顶栏搜索不再同步过滤文件夹树");
assert.doesNotMatch(commitSearch, /localSearchDebounceTimer/, "不再保留本地关键词防抖分支");
assert.match(commitSearch, /scheduleServerLibrarySearch\(val\)/, "输入后统一走服务端搜索调度");

const clearFn = functionSource(js, "clearUnifiedSearchKeyword");
assert.doesNotMatch(clearFn, /syncFolderTreeKeyword/, "清空顶栏搜索不动文件夹树");
assert.match(js, /function handleTreeSearch\(val\) \{\s*\n\s*folderTreeState\.search = \(val \|\| ''\)\.trim\(\)\.toLowerCase\(\);/s, "文件夹树保留独立搜索入口");
assert.match(html, /id="btnToggleTreeSearch"/, "左侧栏头部提供独立的搜索文件夹按钮");
assert.match(html, /id="treeSearchInput"[\s\S]{0,200}oninput="handleTreeSearch\(this\.value\)"/, "左侧栏提供独立的文件夹过滤输入框");
assert.doesNotMatch(js, /folderTreeState\.search = String\(filterState\.keyword/, "恢复阅读状态时不再把关键词灌进文件夹树");

const computeFn = functionSource(js, "computeFilteredQuestions");
assert.match(computeFn, /if \(hasKeyword\)/, "有关键词时走独立分支");
assert.match(computeFn, /serverSearchItems\.filter/, "关键词结果只来自服务端搜索命中");
assert.doesNotMatch(computeFn, /questionsData\.filter\(q => questionMatchesFilterSpec\(q, filterState, membershipCache\)\)[\s\S]*serverSearchItems/, "不再把本地匹配与服务端结果取并集");

assert.match(js, /function scheduleServerLibrarySearch\(/, "服务端搜索统一调度函数存在");
assert.match(js, /function maybeScheduleServerSearch\(/, "筛选条件变化时会补齐/刷新服务端搜索");
assert.match(js, /serverSearchAbortController\.abort\(\)/, "新请求会取消旧请求");
assert.match(js, /serverSearchAbortController = controller;/, "每次服务端搜索持有 AbortController");
assert.match(js, /signal: controller \? controller\.signal : undefined/, "fetch 传入取消信号");

console.log("eagle search simplification checks passed");
