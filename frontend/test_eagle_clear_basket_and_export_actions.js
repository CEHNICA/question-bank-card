"use strict";
// 2026-12-23 反馈三连：清空试题篮原生 confirm 太丑、导出后打不开文件/文件夹、
// Word 与预览不一致（分页 / 两栏分式选项 / 四图 D 选项掉行）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();
const root = path.join(__dirname, "..");

test("清空试题篮改用工作台统一确认弹窗，不再弹浏览器原生 confirm", () => {
  const start = html.indexOf("function clearAllBasket()");
  assert.ok(start >= 0);
  const body = html.slice(start, html.indexOf("function ", start + 10));
  assert.ok(!/\bconfirm\s*\(/.test(body), "不能再调用 window.confirm");
  assert.match(body, /openDeleteConfirmModal\(\{/, "应复用工作台已有的删除/确认弹窗");
  assert.match(body, /清空试题篮/, "弹窗主按钮要写明清空试题篮");
  assert.match(body, /题库里的题目不会删除/, "要讲清楚只清空试题篮，不删题库");
});

test("导出成功后并列提供「打开文件」和「打开所在文件夹」", () => {
  assert.match(html, /id="exportOpenFileBtn"[\s\S]{0,220}?openBasketExportFile\(this\)/, "应有直接打开文件按钮");
  assert.match(html, /id="exportOpenFolderBtn"[\s\S]{0,220}?openBasketExportFolder\(this\)/, "应有打开所在文件夹按钮");
  assert.match(html, /target: 'launch', file_token: token/, "直接打开文件走 launch 动作");
  assert.match(html, /target: 'file', file_token: token/, "打开文件夹时在资源管理器中选中该文件");
  assert.match(html, /只清空这次组卷已选的题目/, "确认弹窗的影响说明要具体");
});

test("Word 导出带上预览页首与续页小问起点，预览分页不把大题标题孤零零留在页底", () => {
  const exportJs = fs.readFileSync(path.join(root, "frontend/exam-export.js"), "utf8");
  const layoutJs = fs.readFileSync(path.join(root, "frontend/exam-layout.js"), "utf8");
  assert.match(exportJs, /function measurePageStarts\(paper\)/);
  assert.match(exportJs, /function measureFragmentStarts\(paper\)/);
  assert.match(exportJs, /options\.measured_page_starts = measurePageStarts\(paper\)/);
  assert.match(exportJs, /options\.measured_fragment_starts = measureFragmentStarts\(paper\)/);
  assert.match(layoutJs, /restorePendingHeadings\(\)/, "整题挪到下一页时要把 pending 的大题标题一起带过去");
});