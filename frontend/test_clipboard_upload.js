"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Upload = require("./app.js");

class FakeFile {
  constructor(parts, name, options = {}) {
    this.parts = parts;
    this.name = name;
    this.type = options.type || "";
    this.lastModified = options.lastModified || 0;
    this.size = parts.reduce((total, part) => total + (part.size || String(part).length), 0);
  }
}

function file(name, type, size = 10) { return { name, type, size, lastModified: 1 }; }

// 输入控件、可编辑区域中的文字粘贴必须保留浏览器原行为。
const input = { closest: () => ({ tagName: "INPUT" }) };
const editable = { closest: (selector) => selector.includes("contenteditable") ? ({}) : null };
const page = { closest: () => null };
assert.equal(Upload.shouldInterceptPaste(input, { files: [file("卷子.pdf", "application/pdf")] }), false);
assert.equal(Upload.shouldInterceptPaste(editable, { files: [file("卷子.pdf", "application/pdf")] }), false);
assert.equal(Upload.shouldInterceptPaste(page, { files: [] }), false);
assert.equal(Upload.shouldInterceptPaste(page, { files: [file("卷子.pdf", "application/pdf")] }), true);
assert.equal(
  Upload.shouldInterceptPaste(page, { files: [], items: [{ kind: "file", getAsFile: () => file("image.png", "image/png") }] }),
  true
);
assert.equal(
  Upload.extractClipboardFiles({ files: [], items: [{ kind: "file", getAsFile: () => file("image.png", "image/png") }] }).length,
  1
);

// 多文件按类型交给原有流程；每一类内部和总清单都保持剪贴板顺序。
const mixed = [
  file("甲.pdf", "application/pdf"),
  file("第1页.jpg", "image/jpeg"),
  file("说明.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
  file("老卷.doc", "application/msword"),
  file("第2页.png", "image/png"),
  file("忽略.exe", "application/octet-stream")
];
const routed = Upload.routeFiles(mixed);
assert.deepEqual(routed.documents.map((item) => item.name), ["甲.pdf", "说明.docx", "老卷.doc"]);
assert.deepEqual(routed.pictures.map((item) => item.name), ["第1页.jpg", "第2页.png"]);
assert.deepEqual(routed.accepted.map((item) => item.name), ["甲.pdf", "第1页.jpg", "说明.docx", "老卷.doc", "第2页.png"]);
assert.deepEqual(routed.unsupported.map((item) => item.name), ["忽略.exe"]);

// 浏览器给截图的通用 image.png 名称会换成清楚且不冲突的时间名称。
const now = new Date(2026, 8, 27, 14, 5, 9);
const screenshots = Upload.prepareClipboardFiles([
  file("image.png", "image/png", 20),
  file("", "image/jpeg", 30),
  file("已有名称.webp", "image/webp", 40)
], now, FakeFile);
assert.equal(screenshots[0].name, "剪贴板截图-20260927-140509.png");
assert.equal(screenshots[1].name, "剪贴板截图-20260927-140509-2.jpg");
assert.equal(screenshots[2].name, "已有名称.webp");

// 取消确认必须停在本机预览，不能进入上传函数。
(async () => {
  let uploads = 0;
  const accepted = [file("卷子.pdf", "application/pdf")];
  const completed = await Upload.runConfirmedPaste(accepted, async () => false, async () => { uploads += 1; });
  assert.equal(completed, false);
  assert.equal(uploads, 0);

  let received = null;
  const uploaded = await Upload.runConfirmedPaste(accepted, async () => true, async (files) => { received = files; });
  assert.equal(uploaded, true);
  assert.equal(received, accepted);

  // 所有上传入口共用同一个资料类型；1.25.36 起不再让人先选，交给后端按页数判断。
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const js = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.doesNotMatch(html, /name="materialType"/, "不再让人先选「试卷」还是「书」");
  assert.match(js, /试卷和整本书由程序自动判断/, "粘贴与拖放提示说清现在由程序判断");
  assert.match(js, /function selectedMaterialType\(\) \{\s*return "auto";/, "上传时交给后端自动判断");
  assert.match(js, /form\.append\("material_type", materialType\)/);
  assert.match(js, /form\.append\("material_type", materialType\)/);
  assert.match(js, /photoUpload\.policy = policy/);
  assert.match(js, /if \(!\$\("photoDialog"\)\.open\) \$\("photoDialog"\)\.showModal\(\)/);
  assert.match(js, /allClipboardScreenshots[\s\S]{0,240}const skipDefaultEnhance = photoUpload\.files\.length === 1 \|\| allClipboardScreenshots;[\s\S]{0,120}\$\("photoEnhance"\)\.checked = !skipDefaultEnhance/);
  assert.match(js, /单张图片先整图识读；MinerU 后台补原图。/, "单图快通道状态文案纳入历史提示忽略清单");
  assert.match(js, /visionReadReady\(\)/);
  assert.match(html, /id="sidePasteButton"/, "侧栏有单击读取剪贴板的入口");
  assert.match(html, /id="emptyPasteButton"/, "空状态有单击读取剪贴板的入口");
  assert.match(html, /clipboard-image\.js/, "剪贴板读取脚本已加载");
  assert.match(js, /async function pasteClipboardScreenshot\(/, "单击粘贴入口有实现");
  assert.match(js, /direct: batch\.accepted\.length === 1/, "单张截图粘贴后直接上传，不再多点一次");
  assert.match(js, /const picturesOnly = batch\.accepted\.every/, "截图粘贴跳过文件确认弹窗");
  const workbenchJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
  const workbenchHtml = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");
  assert.match(workbenchJs, /function extractEagleClipboardImages\(/);
  assert.match(workbenchJs, /function handleEagleScreenshotUpload\(/);
  assert.match(workbenchJs, /const skipEnhance = files\.length === 1 \|\| allScreenshots;[\s\S]{0,260}form\.append\('enhance', skipEnhance \? '0' : '1'\)/, "Eagle 单图粘贴或拖入统一不套扫描件滤镜");
  assert.match(workbenchJs, /askEagleClipboardUploadPermission/, "题库工作台用站内弹窗询问，不再用系统 confirm");
  assert.doesNotMatch(workbenchJs, /window\.confirm\(\s*`检测到/, "粘贴截图不再弹系统「确定」");
  assert.match(workbenchHtml, /id="eagleClipboardUploadModal"/, "站内询问弹窗已就位");

  console.log("clipboard upload regression checks: OK");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
