"use strict";

// 题有据（TUG）插件体系、零占位白板与场景化借机提示前端契约测试。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
const apiJs = fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const eagleHtml = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");
const eagleJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
const pluginsJs = fs.readFileSync(path.join(__dirname, "plugins.js"), "utf8");
const urlsPy = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");
const companionClientPy = fs.readFileSync(path.join(__dirname, "..", "backend", "core", "companion_client.py"), "utf8");

// 1. 白板零占位（Zero Ghost UI）：未装伴学时默认无侧栏、无分隔条、无顶部伴学按钮
assert.match(wbHtml, /<aside id="wbCompanionPanel"[^>]*\bhidden\b/, "白板伴学侧栏默认必须 hidden");
assert.match(wbHtml, /<div id="wbResizer"[^>]*\bhidden\b/, "白板分隔条默认必须 hidden");
assert.match(wbHtml, /<button id="wbToggleCompanionBtn"[^>]*\bhidden\b/, "白板顶部伴学按钮默认必须 hidden");
assert.match(wbHtml, /id="wbCompanionDiscoverySlot"[^>]*\bhidden\b/, "白板应提供伴学借机轻提示槽");
assert.match(wbHtml, /id="wbCompanionSettingsBtn"/, "白板伴学栏顶部应提供插件设置齿轮入口");
assert.match(wbJs, /window\.TugWhiteboardHost\s*=/, "whiteboard.js 应暴露标准 TugWhiteboardHost 接口");
assert.match(wbJs, /handleCompanionHotInstalled/, "whiteboard.js 应支持同意安装后原地热加载伴学");

// 2. 主设置页 API 配置（api-settings.js）已彻底剥离伴学快脑/记忆/贴纸面板
assert.doesNotMatch(apiJs, /apiCompanionMemoryPanel/, "主设置 api-settings.js 不应保留伴学记忆面板");
assert.doesNotMatch(apiJs, /apiCompanionStickerPanel/, "主设置 api-settings.js 不应保留伴学贴纸面板");
assert.doesNotMatch(apiJs, /apiCompanionDualMode/, "主设置 api-settings.js 不应保留伴学双脑开关");

// 3. 伴学插件独立设置弹窗 JS/CSS 已彻底剥离迁入闭源侧车仓，由宿主按需代理懒加载并提供优雅降级桩
assert.equal(
  fs.existsSync(path.join(__dirname, "companion-plugin-settings.js")),
  false,
  "开源主仓不应保留伴学专属设置弹窗源码 frontend/companion-plugin-settings.js"
);
assert.doesNotMatch(indexHtml, /companion-plugin-settings\.js/, "/settings 首页不应静态预加载伴学设置脚本");
assert.doesNotMatch(eagleHtml, /companion-plugin-settings\.js/, "/eagle 首页不应静态预加载伴学设置脚本");
assert.match(pluginsJs, /function ensureCompanionSettingsLoaded/, "plugins.js 应提供伴学设置按需懒加载器");
assert.match(pluginsJs, /\/static\/companion-plugin-settings\.css/, "plugins.js 应按需加载伴学设置样式");
assert.match(pluginsJs, /\/static\/companion-plugin-settings\.js/, "plugins.js 应按需加载伴学设置脚本");
assert.match(urlsPy, /companion_asset_view\("companion-plugin-settings\.js"\)/, "后端应通过 Sidecar 资产代理下发伴学设置脚本");
assert.match(urlsPy, /companion_asset_view\("companion-plugin-settings\.css"\)/, "后端应通过 Sidecar 资产代理下发伴学设置样式");
assert.match(companionClientPy, /_FALLBACK_COMPANION_SETTINGS_JS_STUB/, "未安装或旧版 Sidecar 时应提供伴学设置优雅降级桩");

// 4. 设置页与 Eagle 工作台均接入「扩展中心」与场景化借机提示（带「以后不再提示」）
assert.match(indexHtml, /data-settings-tab="settingsPlugins"/, "/settings 应新增扩展分区标签");
assert.match(indexHtml, /id="pluginsSettingsMount"/, "/settings 应挂载扩展中心容器");
assert.match(appJs, /settingsPlugins:\s*"plugins"/, "app.js 应支持 #plugins 路由直达扩展中心");
assert.match(eagleHtml, /data-pref-tab="plugins"/, "Eagle 偏好弹窗应新增扩展中心标签");
assert.match(eagleHtml, /openEaglePreferencesModal\('plugins'\)/, "Eagle 主菜单应提供扩展中心直达入口");
assert.match(eagleHtml, /data-plugin-slot="tiyouju-onenote"/, "Eagle OneNote 入口应受插件开关控制");
assert.match(eagleHtml, /data-plugin-slot="tiyouju-whiteboard"/, "Eagle 白板入口应受插件开关控制");
assert.match(eagleJs, /applyEaglePluginVisibility/, "workbench.js 应动态按插件开关控制 UI 显隐");
assert.match(pluginsJs, /以后不再提示/, "借机提示必须提供「以后不再提示」永久静默按钮");
assert.match(pluginsJs, /\/dismiss-prompt/, "plugins.js 必须持久化「以后不再提示」状态");
assert.match(pluginsJs, /checkPluginUpdate/, "plugins.js 应提供插件在线检查更新能力");
assert.match(pluginsJs, /updatePluginOnline/, "plugins.js 应提供插件一键在线升级能力");
assert.match(pluginsJs, /\/check-update/, "plugins.js 应调用 /api/plugins/<id>/check-update");
assert.match(pluginsJs, /\/update`/, "plugins.js 应调用 /api/plugins/<id>/update");
assert.match(pluginsJs, /tugWhiteboardSettingsDialog/, "plugins.js 应提供手写白板独立设置弹窗");
assert.match(pluginsJs, /tug-plugin-badge is-version/, "plugins.js 卡片应展示插件版本号徽章");
assert.match(pluginsJs, /tug-plugin-card-status/, "plugins.js 卡片应就地展示更新进度与状态");
assert.match(apiJs, /answer_suggested_models/, "主设置页 api-settings.js 应从后端单点真源读取推荐模型");
assert.doesNotMatch(apiJs, /const ANSWER_SUGGESTED_MODELS\s*=/, "主设置页不再在前端重复硬编码 ANSWER_SUGGESTED_MODELS");
const catalogPy = fs.readFileSync(path.join(__dirname, "..", "backend", "core", "provider_catalog.py"), "utf8");
assert.match(catalogPy, /DeepSeek-Flash/, "后端模型目录单点真源应包含 MiniMax DeepSeek-Flash 候选");
assert.doesNotMatch(apiJs, /MiniMax-M3\.1-Flash-Preview/, "主设置页不再硬编码具体 MiniMax 模型 ID");
assert.match(wbHtml, /id="wbStylusSettingsBtn"/, "白板菜单应提供显式手写板与笔触设置直达入口");
assert.match(appJs, /返回白板/, "/settings 独立页应支持从白板进入后返回原白板");
const tugThemeCss = fs.readFileSync(path.join(__dirname, "tug-theme.css"), "utf8");
assert.match(tugThemeCss, /#settingsTitle:focus-visible\s*\{\s*outline:\s*none/, "/settings 标题不应出现绿色焦点方框");
const apiRedesignCss = fs.readFileSync(path.join(__dirname, "api-redesign.css"), "utf8");
assert.match(apiRedesignCss, /data-settings-tab="settingsFeedback"\]::before/, "/settings 反馈标签应保留矢量图标");

// 5. 宿主 plugins.css 仅保留开源扩展中心与通用弹窗壳层（伴学专属设置样式已剥离迁入闭源插件仓）
const pluginsCss = fs.readFileSync(path.join(__dirname, "plugins.css"), "utf8");
assert.match(pluginsCss, /\.tug-plugin-dialog\b/, "plugins.css 应保留开源通用插件弹窗样式");
assert.match(pluginsCss, /\.tug-wb-settings-dialog\b/, "plugins.css 应保留手写白板设置弹窗样式");
assert.doesNotMatch(pluginsCss, /\.tug-companion-settings-card\b/, "plugins.css 不应保留伴学设置专属样式");
assert.doesNotMatch(pluginsCss, /\.api-memory-item\b/, "plugins.css 不应保留伴学记忆专属样式");

console.log("test_plugins_system.js passed");
