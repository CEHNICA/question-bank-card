"use strict";
// 组卷工作台（2026-12-22 单界面重构）：
// 打开试题篮直接进工作台 —— 左边「题目清单 / 排版设置」，右边实时 A4 预览，
// 顶上一排「重新排版 / 导出 Word / 导出 PDF / 更多 / 关闭」。
// 旧版「试题篮弹窗 → 点预览 → 另开 A4 预览弹窗 → 再点导出」两步走已取消。
const test = require("node:test");
const assert = require("node:assert/strict");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();

function composeMarkup() {
  const start = html.indexOf('id="basketExportModal"');
  assert.ok(start >= 0, "应找到组卷工作台 #basketExportModal");
  const end = html.indexOf("<!-- ================= 历史组卷用题记录模态框", start);
  assert.ok(end > start, "应能截出组卷工作台的范围");
  return html.slice(start, end);
}

test("组卷工作台：单界面（左清单/设置 + 右实时预览 + 顶部直接导出）", async (t) => {
  const markup = composeMarkup();

  await t.test("1. 只剩一个组卷界面，旧的独立预览弹窗已撤掉", () => {
    assert.ok(!/id="basketPreviewModal"/.test(html), "独立的 A4 预览弹窗应已并入组卷工作台");
    assert.ok(!/id="exportPreviewBtn"/.test(html), "不应再有「先点预览另开弹窗」的入口");
    assert.match(markup, /id="eaglePreviewFrame"/, "工作台内应嵌着预览 iframe");
    assert.match(markup, /data-src="\/eagle-print-preview\.html"/, "预览 iframe 仍保持懒加载（data-src）");
    assert.ok(!/\ssrc\s*=\s*"\/eagle-print-preview\.html"/.test(markup), "预览 iframe 仍不能写死 src");
  });

  await t.test("2. 顶部一排：标题 + 页数徽章 + 重新排版 + 导出 Word / 导出 PDF / 更多 / 关闭", () => {
    const headStart = markup.indexOf('class="cwe-head"');
    const headEnd = markup.indexOf('class="bkm-status"', headStart);
    assert.ok(headStart >= 0 && headEnd > headStart, "应能找到工作台标题栏");
    const head = markup.slice(headStart, headEnd);
    assert.match(head, /class="cwe-title"[^>]*>[^<]*组卷工作台/, "标题应为组卷工作台");
    assert.match(head, /id="previewStatusBadge"/, "标题栏应有页数/状态徽章");
    assert.match(head, /refreshBasketPreview\(\)/, "标题栏应有「重新排版」");
    assert.match(head, /id="exportWordBtn"[\s\S]{0,200}?runBasketExport\('docx'\)/, "应能一步直接导出 Word");
    assert.match(head, /id="exportPdfBtn"[\s\S]{0,200}?runBasketExport\('pdf'\)/, "应能一步直接导出 PDF");
    assert.match(head, /id="exportPdfBtnLabel"/, "PDF 按钮文案随纸张规格切换");
    assert.match(head, /id="exportMenuTrigger"/, "更多导出方式收进折叠菜单");
    assert.match(head, /id="exportSplitBtn"[\s\S]{0,200}?runBasketExport\('split'\)/, "分别导出题目卷/答案卷仍在「更多」里");
    assert.match(head, /class="bkm-close cwe-close"[^>]*aria-label="关闭组卷工作台"/, "关闭按钮在标题栏右上角");
  });

  await t.test("3. 左侧：题目清单与排版设置两个标签页，全部设置控件都在左栏", () => {
    const sideStart = markup.indexOf('class="bkm-col-left cwe-side"');
    const sideEnd = markup.indexOf('class="bkm-col-right cwe-preview-pane"', sideStart);
    assert.ok(sideStart >= 0 && sideEnd > sideStart, "应有左栏");
    const side = markup.slice(sideStart, sideEnd);
    assert.match(side, /id="composeTabQuestions"[\s\S]{0,300}?switchComposePanel\('questions'\)/, "应有题目清单标签");
    assert.match(side, /id="composeTabSettings"[\s\S]{0,300}?switchComposePanel\('settings'\)/, "应有排版设置标签");
    for (const id of [
      "basketModalItemList", "paperMainTitle", "exportPaperSpec", "exportDocument",
      "exportAnswerLayout", "exportPagination", "exportOptionLayout", "exportFigureAlign",
      "exportFontSize", "exportAnswerSpace", "exportGroupMode", "exportStudentInfo",
      "exportSealLine", "exportOrigin", "exportAiAnswers", "exportScoringEnabled",
      "exportRecordUsage"
    ]) {
      assert.ok(side.includes(`id="${id}"`), `题目清单/设置控件 ${id} 应在左栏`);
    }
    assert.ok(!side.includes('id="eaglePreviewFrame"'), "预览 iframe 不应在左栏");
    assert.match(side, /onclick="clearAllBasket\(\)"/, "清空试题篮在左栏清单顶部");
  });

  await t.test("4. 右侧：只有实时预览，不再压一排导出/关闭按钮", () => {
    const rightStart = markup.indexOf('class="bkm-col-right cwe-preview-pane"');
    assert.ok(rightStart > 0, "应有右栏");
    const right = markup.slice(rightStart);
    assert.match(right, /id="eaglePreviewFrame"/, "右侧应为预览 iframe");
    assert.ok(!/id="exportWordBtn"/.test(right), "导出 Word 不应出现在预览下方");
    assert.ok(!/id="exportPdfBtn"/.test(right), "导出 PDF 不应出现在预览下方");
    assert.ok(!/>关闭</.test(right), "底部不应再放「关闭」按钮");
  });

  await t.test("5. 打开即同步预览：左边增删/改设置，右边立刻重排", () => {
    assert.match(html, /function openComposeWorkspacePreview\(\)[\s\S]{0,200}?openBasketPreview\(\)/, "打开工作台应触发实时预览");
    assert.match(html, /function scheduleComposePreviewSync\(\)/, "清单增删调序后应同步预览");
    assert.match(html, /function switchComposePanel\(panel\)/, "应有左栏标签切换");
    assert.match(html, /function onExportOptionsChanged\(\)[\s\S]{0,1200}?postPreviewPayload\(\);/, "改排版设置应把新设置发给预览");
  });

  await t.test("6. 点导出直接出文件：导出前先确保预览是最新的同款排版", () => {
    const start = html.indexOf("async function runBasketExport(format)");
    assert.ok(start >= 0, "应能找到 runBasketExport");
    const fn = html.slice(start, start + 5000);
    assert.ok(/waitForPreviewResult\(/.test(fn) && /postPreviewPayload\(\)/.test(fn), "导出前应等预览同步完成（Word 实测宽度 / PDF 页数核对都靠它）");
    assert.ok(/ExamExport\.download\(/.test(fn), "最终仍走 ExamExport.download 直接下载");
  });

  await t.test("7. 工作台样式：两栏同屏、预览占满剩余宽度、更多菜单挂在触发按钮下方", () => {
    assert.match(html, /#basketExportModal \.cwe-body\s*\{[^}]*display:\s*flex/, "工作台主体应为左右两栏 Flex");
    assert.match(html, /#basketExportModal \.cwe-preview-pane\s*\{[^}]*flex:\s*1 1 auto/, "预览区应吃满剩余宽度");
    assert.match(html, /#basketExportModal \.bkm-menu-panel\s*\{[^}]*position:\s*absolute[^}]*right:\s*0/, "更多菜单挂在触发按钮下方右对齐");
    assert.match(html, /#basketExportModal \.bkm-menu\[data-open\]:not\(\[data-collapsed\]\):not\(\[data-busy\]\) \.bkm-menu-panel\s*\{[^}]*display:\s*block/, "点击「更多」应能展开菜单");
  });

  await t.test("8. Esc 关闭链仍能关掉组卷工作台", () => {
    assert.match(html, /closeBasketExportModal\(\);/, "Esc 关闭链里应包含组卷工作台");
    assert.ok(!/closeBasketPreviewModal\(\);/.test(html), "旧预览弹窗的关闭调用应已清理");
  });
});