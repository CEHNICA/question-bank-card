"use strict";
// A4 试卷预览弹窗的导出入口：
// 老版把「导出 Word / 导出 PDF / 关闭」并排压在右下角，软件全屏时会被任务栏盖住。
// 现在只留标题栏右上角一个「导出」按钮，点开再选 Word 或 PDF；状态条紧跟标题栏，
// 弹窗底部不再有按钮条。
const test = require("node:test");
const assert = require("node:assert/strict");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();

function previewMarkup() {
  const start = html.indexOf('id="basketPreviewModal"');
  assert.ok(start >= 0, "应找到 A4 预览弹窗");
  const end = html.indexOf("<!-- ================= 历史组卷用题记录模态框", start);
  assert.ok(end > start, "应能截出 A4 预览弹窗的范围");
  return html.slice(start, end);
}

test("A4 试卷预览：导出收进右上角一个折叠菜单", async (t) => {
  const markup = previewMarkup();

  await t.test("1. 标题栏有「重新排版 / 导出 / 关闭」，导出菜单默认折叠", () => {
    const headStart = markup.indexOf('class="pvm-head"');
    const headEnd = markup.indexOf('class="pvm-status"', headStart);
    assert.ok(headStart >= 0 && headEnd > headStart, "应能找到预览标题栏");
    const head = markup.slice(headStart, headEnd);
    assert.match(head, /refreshBasketPreview\(\)/, "标题栏应保留「重新排版」");
    assert.match(head, /id="previewExportMenuTrigger"/, "标题栏应有唯一的导出触发按钮");
    assert.match(head, /aria-expanded="false"/, "导出菜单默认应折叠");
    assert.match(head, /id="previewExportMenuPanel"[^>]*role="menu"/, "导出菜单应有 menu 语义");
    assert.match(head, /id="previewExportWordBtn"/, "菜单里应有导出 Word");
    assert.match(head, /id="previewExportPdfBtn"/, "菜单里应有导出 PDF");
    assert.match(head, /class="pvm-close"[^>]*aria-label="关闭预览"/, "关闭按钮应回到标题栏右上角");
  });

  await t.test("2. 弹窗底部不再压一排导出/关闭按钮", () => {
    const iframePos = markup.indexOf('id="eaglePreviewFrame"');
    assert.ok(iframePos > 0, "应能找到预览 iframe");
    const afterFrame = markup.slice(iframePos);
    assert.ok(!/id="previewExportWordBtn"/.test(afterFrame), "导出 Word 不应出现在预览区下方");
    assert.ok(!/id="previewExportPdfBtn"/.test(afterFrame), "导出 PDF 不应出现在预览区下方");
    assert.ok(!/>关闭</.test(afterFrame), "底部不应再放一个「关闭」按钮");
  });

  await t.test("3. 导出菜单靠右上角向下展开，不靠悬停自己弹开", () => {
    assert.match(
      html,
      /#basketPreviewModal \.pvm-menu-panel\s*\{[^}]*position:\s*absolute[^}]*right:\s*0/,
      "菜单面板应挂在触发按钮下方并向右对齐"
    );
    assert.match(
      html,
      /#basketPreviewModal \.pvm-menu\[data-open\]:not\(\[data-busy\]\) \.pvm-menu-panel\s*\{[^}]*display:\s*block/,
      "只有带 data-open 时才展开菜单"
    );
    assert.ok(
      !/#basketPreviewModal \.pvm-menu[^{]*:hover[^{]*\.pvm-menu-panel/.test(html),
      "预览页菜单不该像试题篮导出菜单那样悬停就展开"
    );
  });

  await t.test("4. 底部关闭按钮撤掉后，Esc 仍然能退出预览", () => {
    assert.match(
      html,
      /closeBasketExportModal\(\);\s*closeBasketPreviewModal\(\);/,
      "Esc 的关闭链里应包含预览弹窗"
    );
  });

  await t.test("5. 选完格式先收起菜单，导出中锁住触发按钮", () => {
    assert.match(
      html,
      /function previewExportFromMenu\(format\)\s*\{[\s\S]{0,160}?closePreviewExportMenu\(\);[\s\S]{0,160}?runBasketExport\(format\);/,
      "菜单项应先收起菜单再调用导出"
    );
    assert.match(html, /function initPreviewExportMenu\(\)/, "应初始化点击展开与点外面收起");
    assert.match(html, /previewTrigger\.disabled = Boolean\(busy\)/, "导出中应禁用触发按钮");
    assert.match(
      html,
      /previewTriggerLabel\.textContent = busy \? '⏳ 导出中…' : '📤 导出'/,
      "导出中触发按钮应显示「导出中…」"
    );
  });
});
