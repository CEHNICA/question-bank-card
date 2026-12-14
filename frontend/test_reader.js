"use strict";

// 资料阅读器（tiyouju-reader）Zero-Ghost-UI 与纸笔引擎复用前端契约测试。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("资料阅读器页面、纸笔引擎复用与 Zero-Ghost-UI 工作台入口契约完整", () => {
  const rdHtml = fs.readFileSync(path.join(__dirname, "reader", "index.html"), "utf8");
  const rdCss = fs.readFileSync(path.join(__dirname, "reader", "reader.css"), "utf8");
  const rdJs = fs.readFileSync(path.join(__dirname, "reader", "reader.js"), "utf8");
  const eagleHtml = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");
  const workbenchJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
  const pluginsJs = fs.readFileSync(path.join(__dirname, "plugins.js"), "utf8");
  const urlsPy = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");

  // 1. Zero-Ghost-UI 入口与未开启引导门
  assert.match(rdHtml, /id="rdDisabledGate"[^>]*\bhidden\b/, "资料阅读器页应提供未开启引导门");
  assert.match(rdHtml, /<title>资料阅读器 · 题有据<\/title>/, "页面标题应为资料阅读器");
  assert.match(eagleHtml, /data-plugin-slot="tiyouju-reader"/, "Eagle 首页与主菜单应绑定 tiyouju-reader 插件槽");
  assert.match(eagleHtml, /id="metaReaderBox"/, "Eagle 题目详情栏应包含资料阅读器定位容器");
  assert.match(workbenchJs, /renderInspectorReaderBox/, "workbench.js 应渲染资料阅读器原书定位入口");
  assert.match(workbenchJs, /在资料阅读器中阅读/, "试卷右键菜单在插件启用时应提供资料阅读器入口");
  assert.match(pluginsJs, /tiyouju-reader/, "扩展中心应支持资料阅读器说明与直达按钮");

  // 2. 独立图层、答案遮罩、KaTeX 公式与纸笔引擎复用
  assert.ok(rdHtml.includes("/whiteboard-ink-engine.js"), "资料阅读器应直接复用纸笔级手写墨水引擎");
  assert.ok(rdHtml.includes("/vendor/katex/katex.min.js"), "资料阅读器应内置离线 KaTeX 数学公式渲染");
  for (const tool of ["browse", "pen-0", "pen-1", "pen-2", "text", "mask", "snip", "eraser", "laser"]) {
    assert.ok(rdHtml.includes(`data-rd-tool="${tool}"`), `工具栏应包含 ${tool}`);
  }
  assert.ok(rdJs.includes("computeWritingStrokeOutline"), "资料阅读器应复用纸笔轮廓生成器");
  assert.ok(rdJs.includes("renderWritingOutlineToCtx"), "资料阅读器应复用 Canvas2D 纸笔直绘函数");
  assert.ok(rdJs.includes("renderHighlighterStrokeToCtx"), "资料阅读器荧光笔应复用透字高亮渲染");
  assert.ok(rdJs.includes("createOneEuroFilter2D"), "资料阅读器应使用 One-Euro 自适应滤波");
  assert.ok(rdJs.includes("getPredictedEvents"), "资料阅读器应支持预测帧低延迟预览");
  assert.ok(rdCss.includes("touch-action: none"), "湿墨画布应声明 touch-action: none");

  // 3. V2 增强：页边放大写字框 + 随手框选摘题 + 按图层无损导出 PDF
  for (const id of [
    "rdZoomBoxToggleBtn",
    "rdZoomBoxDrawer",
    "rdZoomMagGroup",
    "rdZoomStaticCanvas",
    "rdZoomWetCanvas",
    "rdZoomAdvanceZone",
    "rdThumbFilters",
    "rdMaskBulkRow",
    "rdToggleMasksBtn",
    "rdSnipModal",
    "rdSnipConfirmBtn",
    "rdExportPdfBtn",
    "rdExportModal",
    "rdExportLayerList",
    "rdExportMasksChk",
  ]) {
    assert.ok(rdHtml.includes(`id="${id}"`), `页面应包含 V2 控件 #${id}`);
  }
  for (const fn of [
    "syncZoomBoxAspect",
    "toggleZoomBox",
    "renderZoomBoxStatic",
    "moveZoomBox",
    "bindZoomBoxCanvasEvents",
    "flushAllDirty",
    "openSnipModal",
    "confirmSnipQuestion",
    "openExportModal",
    "confirmExportPdf",
  ]) {
    assert.ok(rdJs.includes(fn), `reader.js 应实现 ${fn}`);
  }
  assert.ok(rdJs.includes("keepalive: true"), "离开或隐藏页面时应以 keepalive 原子冲刷未保存批注");
  assert.ok(rdJs.includes("is-space-pan"), "应支持空格抓手拖动画布");
  assert.ok(rdJs.includes("/snip-question"), "reader.js 应调用摘题接口");
  assert.ok(rdJs.includes("/export-pdf"), "reader.js 应调用无损导出 PDF 接口");

  // 4. Django 静态与 API 路由接线
  for (const route of [
    '"reader"',
    '"reader/reader.css"',
    '"reader/reader.js"',
    '"api/reader/documents"',
    "snip-question",
    "export-pdf",
  ]) {
    assert.ok(urlsPy.includes(route), `urls.py 应注册 ${route}`);
  }
});
