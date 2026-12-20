"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const libraryHtml = fs.readFileSync(path.join(__dirname, "library.html"), "utf8");
const js = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");
const layout = fs.readFileSync(path.join(__dirname, "original-paper-layout.js"), "utf8");

// 1.26.15：API 配置页顶上有三步进度（云端切题／看图读题／生成标签和答案），
// 打开这一页就知道配到哪一步了；重新排版单独一个样式文件，方便整页回退。
assert.match(html, /id="settingsServiceSteps"/, "the API page shows a three-step progress track");
assert.match(html, /apiStepTrack-mineru/, "step one is the cloud cut");
assert.match(html, /apiStepTrack-reader/, "step two is the reader");
assert.match(html, /apiStepTrack-answers/, "step three is the answers");
assert.match(html, /api-redesign\.css/, "the redesigned layout lives in its own stylesheet");
// API 配置卡片底部操作流不再绝对定位，避免遮挡测试按钮。
const redesign = fs.readFileSync(path.join(__dirname, "api-redesign.css"), "utf8");
assert.match(redesign, /\.api-unified-root\b/, "the redesign stylesheet styles the unified root");
assert.doesNotMatch(redesign, /\.credential-service-actions\s*\{[^}]*position:\s*absolute/,
  "删除密钥不再绝对定位 —— 绝对定位会压住测试连接按钮");
// 1.26.16：每个区一句引导，页头按区换。
assert.match(html, /id="settingsPageLead"/, "the page header carries a per-area lead sentence");
const leads = js.slice(js.indexOf("const SETTINGS_AREA_LEADS"), js.indexOf("};", js.indexOf("const SETTINGS_AREA_LEADS")));
for (const area of ["settingsGeneral", "settingsDisplay", "settingsTransfer", "settingsLan", "settingsPlugins", "settingsReview", "settingsFeedback", "settingsAbout"]) {
  assert.ok(leads.includes(area), `每个区都有一句引导：${area}`);
}

// 正式题库页仍用公开品牌；录入页顶栏已去掉图标与「题有据」字样，只留场景名。
assert.match(libraryHtml, /<strong>题有据<\/strong>/);
assert.match(libraryHtml, /class="brand-mark"/);
assert.doesNotMatch(libraryHtml, /题库题卡版/);
assert.doesNotMatch(html, /class="brand-mark"/, "录入页顶栏不再放品牌图标");
assert.doesNotMatch(html, /<strong>题有据<\/strong>/, "录入页顶栏不再写题有据");
assert.doesNotMatch(html, /review-scene-label/, "录入页不再写场景名");
assert.match(html, /data-no-drawer/, "核对页顶栏不再挂 ☰ 抽屉");
assert.match(html, /review-topnav/, "左上题库工作台");
assert.match(html, /review-settings-link/, "右上单独放设置");
assert.doesNotMatch(html, /data-drawer="nav"/, "核对页导航不再搬进抽屉");
assert.match(html, /id="aboutVersion"/);
// 1.25.29：只报版本号。原来还缀着「（本机安装）」，在浏览器里跑源码时这句话是假的。
assert.match(js, /题有据 \$\{s\.app_version\}`/);
assert.doesNotMatch(js, /（本机安装）/);

// 两页进入一个常规设置页；API 配置只有一个外层分区和入口。
// 1.25.29：菜单项前面加了图标，所以「>设置</a>」中间允许有 svg。
// 录入页左侧待录栏不再单独设折叠按钮（已有全屏放大审题）。
assert.doesNotMatch(html, /id="entrySidebarToggle"/,
  "entry topbar does not show a redundant left sidebar collapse button");
assert.match(css, /\.review-topbar > \.review-top-actions-start:not\(:has\(> :not\(\[hidden\]\)\)\) \{[\s\S]*?display:\s*none/,
  "empty left topbar actions collapse cleanly");
assert.match(html, /id="settingsButton"[^>]*href="\/settings"[^>]*>[\s\S]*?设置<\/a>/);
assert.match(libraryHtml, /href="\/settings">[\s\S]*?设置<\/a>/);
assert.doesNotMatch(libraryHtml, /data-library-ai-settings/);
for (const id of ["settingsGeneral", "settingsDisplay", "settingsTransfer", "settingsLan", "settingsPlugins", "settingsReview", "settingsFeedback", "settingsAbout"]) {
  assert.match(html, new RegExp(`data-settings-tab="${id}"`));
  assert.match(html, new RegExp(`id="${id}" class="settings-page" role="tabpanel"`));
}
assert.match(html, /id="settingsInterface"/);

// 「设置 → API 配置」以前整页只有一句说明和一个「配置 API」按钮。走进来的人问的
// 是「这台电脑现在能不能用、缺哪家的密钥」，页面一个字都不答。这里跑的是真的那个
// 函数，不是去正则查它写了哪句话 —— 换了措辞但答案仍然是空的，断言要照样失败。
assert.match(html, /id="settingsServiceReadiness"[^>]*role="status"/, "the API tab answers the readiness question in place");
const readinessSource = js.slice(js.indexOf("  function serviceReadiness("), js.indexOf("  function renderServiceReadiness("));
assert.notEqual(readinessSource.indexOf("function serviceReadiness("), -1, "serviceReadiness was moved; update this slice");
const readiness = require("node:vm").runInNewContext(
  readinessSource + "\n;({ serviceReadiness, get: () => null });",
  { state: { status: null } });
const full = readiness.serviceReadiness({
  upload_enabled: true, automatic_parse_ready: true, mineru: true,
  reader: "MiniMax-M3", reader_readiness: { ready: true, label: "MiniMax-M3" } });
assert.equal(full.tone, "ready");
assert.match(full.text, /可以直接上传/, "all services ready still says what you can do");
assert.match(full.text, /自动切题用 MinerU/, "and which service is doing the cutting");
assert.match(full.text, /MiniMax-M3/, "and which one is doing the reading");
const noMineru = readiness.serviceReadiness({
  upload_enabled: true, automatic_parse_ready: true, mineru: false,
  reader_readiness: { ready: false, label: "Qwen3-VL" } });
assert.equal(noMineru.tone, "missing");
assert.match(noMineru.text, /还没配 MinerU/, "a missing key is named, not just flagged");
assert.match(noMineru.text, /Qwen3-VL/, "the chosen-but-keyless service is named too");
assert.match(noMineru.text, /不影响上传/, "and the reader is told what still works without it");
assert.match(readiness.serviceReadiness({ upload_enabled: false, mineru: false, reader_readiness: { ready: false } }).text,
  /还不能上传资料/, "the page says so when uploading itself is off");
assert.equal(readiness.serviceReadiness(null).tone, "plain", "before the status arrives the page waits instead of guessing");
assert.match(js, /renderServiceReadiness\(\);/, "refreshing the status refreshes that line");
assert.match(js, /function showSettingsTab\(id, \{ updateHash = true \} = \{\}\)/);
assert.match(html, /<section id="settingsDialog" class="settings-panel"/);
assert.doesNotMatch(html, /<dialog id="settingsDialog"|id="reopenSettings"/);
assert.match(html, /id="settingsCredentialHost"/);
assert.match(js, /window\.APISettings\?\.mount/);
assert.doesNotMatch(html + js, /libraryAISettingsMount|libraryAIAPISettingsMount/);
// 外层只给真实配置入口，不再重复四家服务的密钥状态清单。
assert.match(html, /data-settings-tab="settingsGeneral"[^>]*>API 配置</);
// 1.26.9：API 配置直接平铺在设置页上，不再是"一个按钮 + 一个弹窗"，也没有标签页了。
assert.match(html, /id="settingsServicesTitle"[^>]*>API 配置</);
assert.match(html, /id="settingsCredentialHost"/);
assert.doesNotMatch(html, /id="settingsCredentialOpen"/);
assert.doesNotMatch(html, /credential-tabs|credentialReadingTab|credentialAnswerTab/);
const outerAPI = html.slice(html.indexOf('id="settingsGeneral"'), html.indexOf('id="settingsDisplay"'));
assert.doesNotMatch(outerAPI, /api-status|settings(?:Mineru|Modelscope|Minimax|Siliconflow)State|settingsFreePlan/);
assert.doesNotMatch(html + js, /settingsAI\b|settingsAPIOpen|libraryAIAPISettingsMount|id="credentialUi"/);
assert.match(fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8"), /window\.APISettings\s*=\s*Object\.freeze/);

// Run the actual settings route and navigation handlers against the tabs parsed
// from the page. Old answer bookmarks must work on both entry and hash changes.
const vm = require("node:vm"), dom = require("./credential-test-dom.js");
// 1.12.9：那行提示和 renderSettingsReady 一起删了，切片终点改用下一个函数。
// 注意：indexOf 找不到会返回 -1，slice(a, -1) 会悄悄切掉最后一个字符还不报错 —���
// 换终点时一定要确认这个字符串还在。
const routeSource = js.slice(js.indexOf("  const SETTINGS_HASHES = {"), js.indexOf("  async function loadFeatureSwitches()"));
const openSource = js.slice(js.indexOf("  function openSettings()"), js.indexOf('  $("settingsButton").addEventListener'));
function routes(hash = "") {
  const listeners = new Map(), nodes = new Map(), opened = [], navigated = [];
  const $ = (id) => { if (!nodes.has(id)) nodes.set(id, dom.node(id)); return nodes.get(id); };
  const tabs = [...html.matchAll(/<button[^>]*data-settings-tab="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map((match) => {
    const tab = dom.node(match[1], "button", match[2]); tab.dataset = { settingsTab: match[1] }; tab.focus = () => { tab.focused = true; }; return tab;
  });
  const pages = [...html.matchAll(/id="([^"]+)" class="settings-page" role="tabpanel"/g)].map((match) => $(match[1]));
  const location = { pathname: "/settings", search: "", hash };
  const context = vm.createContext({ $, window: { location,
    addEventListener(name, fn) { listeners.set(name, fn); },
    history: { replaceState(_state, _title, url) { location.hash = url.slice(url.indexOf("#")); } }
  }, document: {
    querySelectorAll(selector) { if (selector === "[data-settings-tab]") return tabs; if (selector === "#settingsDialog .settings-page") return pages; throw new Error(selector); },
    querySelector(selector) { assert.equal(selector, "#settingsDialog .settings-scroll"); return $("scroll"); }
  }, state: { lens: false, focus: false, autoExpand: true }, modelFormDirty: false,
  openCredentialSettings(tab) { opened.push(tab); $("credentialDialog").open = true; },
  loadFeatureSwitches: () => {}, renderSettingsModels: () => {},
  showModelSaveResult: () => {}, loadStatus: () => {}, showCredentialInline: () => {},
  leaveFor: (url) => navigated.push(url), anyDialogOpen: () => $("credentialDialog").open,
  requestAnimationFrame: (fn) => fn() });
  vm.runInContext(routeSource + openSource, context);
  return { $, context, tabs, pages, location, opened, navigated, listeners,
    selected() { return tabs.filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.id); },
    visible() { return pages.filter((page) => !page.hidden).map((page) => page.id); }
  };
}
for (const hash of ["#ai", "#api", "#services", "", "#display", "#transfer", "#lan", "#plugins", "#help", "#about", "#unknown"]) {
  const entry = routes(hash);
  entry.context.openSettings();
  const expected = ({ "#display": "settingsDisplay", "#transfer": "settingsTransfer", "#lan": "settingsLan", "#plugins": "settingsPlugins", "#help": "settingsReview", "#feedback": "settingsFeedback", "#about": "settingsAbout" })[hash] || "settingsGeneral";
  assert.deepEqual(entry.selected(), [expected]); assert.deepEqual(entry.visible(), [expected]);
  assert.deepEqual(entry.opened, [], "1.26.9：旧书签不再另开一个窗口 —— 配置就摆在设置页上");
  assert.equal(entry.location.hash, hash, "Entry does not replace legacy bookmark before routing");
  for (const nextHash of ["#ai", "#api", "#services", "#display"]) {
    entry.opened.length = 0; entry.location.hash = nextHash; entry.listeners.get("hashchange")();
    assert.deepEqual(entry.selected(), [nextHash === "#display" ? "settingsDisplay" : "settingsGeneral"]);
    assert.deepEqual(entry.visible(), entry.selected());
    assert.deepEqual(entry.opened, [], "1.26.9：改了旧书签也一样，不再另开窗口");
  }
}
const navigation = routes(); navigation.context.openSettings();
assert.deepEqual(navigation.tabs.map((tab) => tab.textContent), ["API 配置", "显示与导出", "数据备份与迁移", "局域网访问", "扩展", "帮助", "反馈", "关于"]);
for (let index = 0; index < navigation.tabs.length; index++) {
  for (const key of ["ArrowLeft", "ArrowRight"]) {
    let prevented = false;
    navigation.tabs.forEach((tab) => { tab.focused = false; });
    navigation.tabs[index].events.keydown[0]({ key, preventDefault() { prevented = true; } });
    const next = navigation.tabs[(index + (key === "ArrowRight" ? 1 : -1) + navigation.tabs.length) % navigation.tabs.length];
    assert.equal(prevented, true); assert.equal(next.focused, true);
    assert.deepEqual(navigation.selected(), [next.id]); assert.deepEqual(navigation.visible(), [next.id]);
    assert.equal(next.tabIndex, 0); assert.ok(navigation.tabs.filter((tab) => tab !== next).every((tab) => tab.tabIndex === -1));
  }
  navigation.tabs[index].events.click[0]();
  assert.deepEqual(navigation.selected(), [navigation.tabs[index].id]); assert.deepEqual(navigation.visible(), [navigation.tabs[index].id]);
}
assert.deepEqual(navigation.opened, [], "Normal outer tab navigation does not open another API entry");
navigation.location.pathname = "/library"; navigation.location.hash = "#ai";
navigation.listeners.get("hashchange")(); assert.deepEqual(navigation.opened, []);
navigation.context.openSettings(); assert.deepEqual(navigation.navigated, ["/settings"]);
// 1.12.9：这行「导入时先在本机切题……」连同 renderSettingsReady 整个删了。
// 上面四家服务的状态列表已经说清谁配了谁没配，再复述一遍内部流程没有新信息。
// 断言只钉「函数和元素不存在」——app.js 里留了一段说明为什么删的注释，
// 那是给人看的，不该被一条「文件里不许出现这几个字」的断言误伤。
assert.doesNotMatch(html, /id="settingsReady"/);
assert.doesNotMatch(js, /function renderSettingsReady/);
assert.match(fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8"), /原图审核或交由 AI 助手读取/);
assert.doesNotMatch(js, /新资料的题卡先用 MinerU 的文字/);
// 放大镜开关在“审核界面”里，与工具栏按钮保持同步。聚光灯入口已从设置页撤掉。
assert.match(html, /id="settingsLens" type="checkbox" role="switch"/);
assert.doesNotMatch(html, /id="settingsFocus"/);
assert.doesNotMatch(js, /\$\("settingsFocus"\)\.checked/);
// 读题模型改了就保存，不再依赖单独的保存按钮。
assert.doesNotMatch(html, /id="settingsModelSave"/);
// API 与模型配置已统一到 api-settings.js，设置页只保留唯一宿主和统一离开守卫。
const unifiedJs = fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8");
assert.match(unifiedJs, /\/api\/settings\/api-config/, "unified settings page uses /api/settings/api-config");
assert.doesNotMatch(js, /settingsCheckerModel|settingsArbiterModel|saveModelSettingsNow/);
assert.doesNotMatch(html, /settingsCheckerModel|settingsArbiterModel|有出入时复核|两次不一致时裁决/);
assert.match(html, /id="settingsCredentialHost"/);
assert.match(html, /id="credentialDialogBody"/);

// 设置直接显示在页面中，键盘焦点落在标题，正常链接经统一离开守卫保护返回。
assert.doesNotMatch(js, /\$\("settingsDialog"\)\.showModal\(\)/);
assert.match(js, /\$\("settingsTitle"\)\.focus\(\{ preventScroll: true \}\)/);
assert.match(html, /id="settingsReturn"[^>]*data-nav-back[^>]*data-nav-fallback="\/eagle"/);
assert.match(js, /async function prepareSettingsLeave\(\)/);
assert.match(js, /window\.APISettings\?\.prepareLeave/);
assert.match(css, /\.settings-home \{ max-width: 1080px/);
assert.match(css, /\.settings-nav \{ display: flex; flex-wrap: wrap/);

// 结构冲突的快捷处理以及新的审核状态文案必须保留。
assert.match(js, /\/api\/papers\/\$\{splitPlan\.paperId\}\/split/);
assert.match(html, /id="settingsConfirmStructure"/);
assert.match(js, /\/api\/papers\/\$\{paper\.id\}\/confirm-structure/);
assert.match(unifiedJs, /data\.reading\?\.readiness\?\.ready/);
assert.doesNotMatch(js, /AI 两次一致|AI 三读多数一致/);

// 手工切题统一由原卷校正器保存；题组选择和 group_id 都在同一布局请求中。
// 题组按当前页自动推导，只有这一页真的横跨两个题组时才让老师选一次。
assert.match(layout, /owners\.forEach\(\(g\) => \{ const o = el\("option"/);
assert.match(layout, /group_id: t\.group_id/);
assert.match(layout, /pickGroupForPages\(groups\(\), pages, state\.questions\)/);
assert.match(js, /openPageDialog\("view"/);
assert.doesNotMatch(js, /api\/papers\/\$\{state\.paperId\}\/questions/);

// 真正的旧任务迁移后默认仍是“试卷”；失败的 PDF 必须给人明确的教材重试入口。
assert.match(js, /按教材重试/);
assert.match(js, /body:\s*materialType\s*\?\s*\{\s*material_type:\s*materialType\s*\}\s*:\s*\{\}/);

// 获取密钥与题面整理开关校验
assert.doesNotMatch(html, /id="settingsFreePlan"/);
assert.match(js, /origin_split: "提取题源", chinese_quotes: "统一中文引号", subquestions: "显示小问数"/);
assert.match(css, /\.free-plan \{/);
assert.match(js, /status\.reader_readiness/);

console.log("settings UI static checks: OK");
