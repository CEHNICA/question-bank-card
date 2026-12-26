const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { eagleSource } = require("./test_eagle_source");

const FRONTEND = path.resolve(__dirname);
const update = fs.readFileSync(path.join(FRONTEND, "qb-update.js"), "utf8");

test("Eagle workspace renders a floating update popup with separate download and confirmed install", () => {
  const html = eagleSource();
  for (const id of [
    "eagleUpdatePopup",
    "eagleUpdatePopupTitle",
    "eagleUpdatePopupSub",
    "eagleUpdatePopupHighlights",
    "eagleUpdatePopupStatus",
    "eagleUpdatePopupProgress",
    "eagleUpdatePopupProgressStage",
    "eagleUpdatePopupProgressPct",
    "eagleUpdatePopupProgressFill",
    "eagleUpdatePopupProgressBytes",
    "eagleUpdatePopupProgressSpeed",
    "eagleUpdatePopupInstall",
    "eagleUpdatePopupLater",
    "eagleUpdatePopupClose",
    "eagleUpdatePopupAbout",
    "eaglePrefUpdateProgress",
    "eaglePrefUpdateProgressFill",
    "eaglePrefUpdateCancelBtn",
    "eagleUpdatePopupCancel",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing #${id} in eagle/index.html`);
  }
  assert.match(html, /function showEagleUpdatePopup\(data\)/);
  assert.match(html, /function applyOfficialUpdateState\(data/);
  assert.match(html, /function syncEagleUpdateProgressUI\(progress\)/);
  assert.match(html, /href="https:\/\/tiyouju\.com\/"/);
  assert.match(html, /src="\/qb-update.js"/);
  assert.match(update, /\/api\/update\/download\/start/);
  assert.match(update, /\/api\/update\/install\/confirm/);
  assert.doesNotMatch(update, /\/api\/update\/install\/start/);
  assert.match(html, /\/api\/update`/);
  assert.match(html, /\/api\/update\/settings/);
  assert.doesNotMatch(html, /eaglePrefAutoUpdate[\s\S]{0,600}api\/settings\/features/);
});

test("Main workspace & settings page render a matching floating update popup", () => {
  const html = fs.readFileSync(path.join(FRONTEND, "index.html"), "utf8");
  const js = fs.readFileSync(path.join(FRONTEND, "app.js"), "utf8");
  const css = fs.readFileSync(path.join(FRONTEND, "styles.css"), "utf8");
  for (const id of [
    "updateFloatCard",
    "updateFloatTitle",
    "updateFloatSub",
    "updateFloatHighlights",
    "updateFloatStatus",
    "updateFloatProgress",
    "updateFloatProgressFill",
    "updateFloatInstall",
    "updateFloatLater",
    "updateFloatClose",
    "updateFloatAbout",
    "updateAboutProgress",
    "updateAboutProgressFill",
    "updateCancelButton",
    "updateFloatCancel",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing #${id} in frontend/index.html`);
  }
  assert.match(html, /href="https:\/\/tiyouju\.com\/"/);
  assert.match(css, /\.update-float-card\s*\{/);
  assert.match(css, /\.update-progress-box\s*\{/);
  assert.match(js, /const showFloatPopup = \(data\) =>/);
  assert.match(js, /showFloatPopup\(data\);/);
  assert.match(js, /window.QBUpdate.create/);
  assert.match(update, /\/api\/update\/progress/);
  assert.match(js, /tiyouju-update-dismissed:/);

  // #133：弹窗不能被按钮撑破，日志可完整滚动，进度阶段文案不重复渲染。
  assert.match(css, /\.update-float-card\s*\{[^}]*box-sizing:\s*border-box;[^}]*width:\s*min\(372px,\s*calc\(100vw - 24px\)\);[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(css, /\.update-float-card > \*\s*\{[^}]*min-width:\s*0;/);
  assert.match(css, /\.update-float-actions\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(css, /\.update-float-list\s*\{[^}]*max-height:\s*min\(220px,\s*34vh\);[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;[^}]*scrollbar-width:\s*thin;[^}]*background-attachment:\s*local,\s*local,\s*scroll,\s*scroll;/);
  assert.match(css, /\.update-progress-box\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(css, /\.update-progress-head > span\s*\{[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(js, /const duplicateStage = !state\.error[\s\S]{0,260}state\.message === state\.progress\.stage_label/);
  assert.match(js, /setFloatStatus\(duplicateStage \? "" : state\.message, state\.error\)/);
});

test("安装确认弹窗在 Eagle 页面自带完整按钮与警告样式，不依赖全局 styles.css", () => {
  const apiCss = fs.readFileSync(path.join(FRONTEND, "api-redesign.css"), "utf8");
  const dialogBlock = apiCss.match(/dialog\.qb-update-confirm\s*\{[\s\S]*?\n\}/);
  assert.ok(dialogBlock, "Missing dialog.qb-update-confirm rule");
  assert.match(apiCss, /\.qb-update-confirm-actions \.button\s*\{[^}]*display:\s*inline-flex;[^}]*min-height:\s*40px;[^}]*padding:\s*0 18px;[^}]*border-radius:\s*10px;[^}]*font-size:\s*13\.5px;/);
  assert.match(apiCss, /\.qb-update-confirm-actions \.button\.primary\s*\{[^}]*background:\s*#047857;[^}]*border-color:\s*#047857;[^}]*color:\s*#ffffff;/);
  assert.match(apiCss, /\.qb-update-confirm-actions \.button\.primary:disabled\s*\{[^}]*background:\s*#e7eeea;[^}]*cursor:\s*not-allowed;/);
  assert.match(apiCss, /\.qb-update-confirm-warn\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  for (const page of ["index.html", "eagle/index.html", "whiteboard/index.html"]) {
    assert.match(fs.readFileSync(path.join(FRONTEND, page), "utf8"), /api-redesign\.css\?v=9/, `${page} should bust api-redesign.css cache`);
  }
});
