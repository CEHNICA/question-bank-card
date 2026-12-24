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
const compSettingsJs = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");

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

// 3. 伴学全部专属配置与可选专用覆盖密钥已收口至 companion-plugin-settings.js
assert.match(compSettingsJs, /companionPluginSettingsDialog/, "伴学插件应提供独立设置弹窗");
assert.match(compSettingsJs, /companionOverrideKeyPanel/, "伴学插件设置应包含可选专用覆盖 API 密钥区");
assert.match(compSettingsJs, /\/api\/plugins\/tiyouju-companion\/override-key/, "伴学设置应对接专用密钥端点");
assert.match(compSettingsJs, /apiCompanionMemoryPanel/, "伴学设置应承载长期记忆管理");
assert.match(compSettingsJs, /apiCompanionStickerPanel/, "伴学设置应承载表情与贴纸管理");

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
assert.match(compSettingsJs, /companionDialogVersionBadge/, "伴学插件弹窗头部应显示版本号徽章");
assert.match(compSettingsJs, /checkCompanionPluginUpdate/, "伴学插件弹窗应内置检查更新入口");
assert.match(compSettingsJs, /tug-model-select/, "伴学插件弹窗应使用标准下拉选择器替代 datalist 过滤与平铺芯片");
assert.match(compSettingsJs, /自定义模型 ID…/, "伴学插件弹窗模型下拉应包含自定义模型 ID 选项");
assert.match(compSettingsJs, /apiSlowProviderSelect/, "伴学插件弹窗应补齐慢脑模型配置入口");
assert.match(compSettingsJs, /\/api\/whiteboards\/companion\/test/, "伴学插件弹窗应接入非阻塞模型连通性测试");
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
assert.doesNotMatch(apiRedesignCss, /data-settings-tab="settingsFeedback"\]::before/, "/settings 不再保留反馈标签图标规则");

// 5. 伴学设置弹窗防窄屏右侧裁切（长模型名、分段胶囊、教学约定均应自适应换行不溢出）
const pluginsCss = fs.readFileSync(path.join(__dirname, "plugins.css"), "utf8");
assert.match(pluginsCss, /\.tug-companion-dialog\s+\.tug-companion-main[\s\S]*?overflow-x:\s*hidden/, "伴学弹窗主区域应阻止横向溢出");
assert.match(pluginsCss, /\.tug-route-model[\s\S]*?overflow-wrap:\s*anywhere/, "路由条长模型名必须允许换行");
assert.match(pluginsCss, /\.teacher-model[\s\S]*?overflow-wrap:\s*anywhere/, "实际使用的模型名称应可换行");
assert.doesNotMatch(compSettingsJs, /apiCompanionPersona|活泼同桌|温柔学姐|沉稳名师|极简安静/);

console.log("test_plugins_system.js passed");
