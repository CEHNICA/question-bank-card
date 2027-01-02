"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { describe, it } = require("node:test");

const { eagleSource, functionSource } = require("./test_eagle_source");

describe("内置白板前端壳层与 Sidecar 伴学协议对接测试", () => {
  it("1. Eagle 工作台已正确接入单题、批量与主菜单内置白板入口，且白板静态页完整", () => {
    const eagle = eagleSource();
    assert.ok(eagle.includes('id="metaWhiteboardBox"'), "详情栏应含内置白板容器");
    assert.ok(eagle.includes("openQuestionWhiteboard("), "应支持单题进入白板");
    assert.ok(eagle.includes("batchOpenWhiteboard()"), "批量底栏应支持白板连续做题");
    assert.ok(eagle.includes('href="/whiteboard"'), "主菜单应含内置白板入口");

    const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.ok(wbHtml.includes("/vendor/js-draw/js-draw.bundle.js"), "白板页必须加载本地离线 js-draw");
    assert.ok(!wbHtml.includes("/whiteboard-companion.js"), "白板静态页不应默认预加载闭源伴学脚本");
    assert.ok(wbHtml.includes('id="wbCompanionMount"'), "白板页必须包含零占位伴学动态挂载槽");
    assert.ok(!wbHtml.includes('id="wbCompanionPanel"'), "伴学右侧栏 HTML 应由闭源插件按需挂载");
    assert.ok(wbHtml.includes('id="wbPinLayer"'), "白板页应包含空间微锚点层");
    assert.ok(wbHtml.includes('id="wbTooltip"'), "白板页应包含全局防裁切 Tooltip 容器");
    assert.ok(wbJs.includes("placeQuestionCardOnCanvas"), "打开题目白板应支持直接将题卡放入画布");
    assert.ok(wbJs.includes("renderQuestionCardImage"), "题卡嵌入应使用 KaTeX 与配图高保真栅格化");
    assert.ok(wbJs.includes("loadCompanionWhiteboardPlugin"), "白板宿主应按需懒加载伴学侧栏 UI");
  });

  it("2. 顶部控制条去除冗余双绿点，仅在异常或伴学折叠提醒时轻量露点", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");

    assert.match(html, /id="wbToggleCompanionBtn"[\s\S]*?<svg class="wb-companion-icon"[\s\S]*?id="wbTopCompanionDot"[^>]*wb-companion-corner-dot/);
    assert.match(css, /\.wb-save-dot:not\(\.is-dirty\):not\(\.is-error\)\s*\{\s*display:\s*none;/);
    assert.match(css, /\.wb-companion-corner-dot\s*\{\s*display:\s*none;/);
  });

  it("3. 宿主白板暴露标准 TugWhiteboardHost v2 协议，并在旧版 Sidecar 缺侧栏包时渲染优雅升级提示", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.match(js, /function buildTugWhiteboardHost\(/);
    assert.match(js, /version:\s*2\b/);
    assert.match(js, /reloadCompanionPlugin:\s*\(\)\s*=>\s*handleCompanionHotInstalled\(\)/);
    assert.match(js, /engine_installed === false/);

    // 真实执行后端旧版 Sidecar 降级桩 _FALLBACK_COMPANION_UI_JS_STUB，验证挂载与卸载零崩溃
    const py = fs.readFileSync(
      path.join(__dirname, "..", "backend", "core", "companion_client.py"),
      "utf8",
    );
    const match = py.match(/_FALLBACK_COMPANION_UI_JS_STUB\s*=\s*"""([\s\S]*?)"""/);
    assert.ok(match, "应找到 _FALLBACK_COMPANION_UI_JS_STUB");

    let mountedNodes = [];
    let closedCalled = 0;
    const fakeEl = (tag) => ({
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      disabled: false,
      children: [],
      listeners: {},
      append(...items) { this.children.push(...items); },
      appendChild(item) { this.children.push(item); return item; },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener(name, fn) { this.listeners[name] = fn; },
    });
    const mountEl = {
      replaceChildren(...items) { mountedNodes = [...items]; },
    };
    const sandbox = {
      window: { TugPlugins: { updatePluginOnline: async () => {} } },
      document: { createElement: fakeEl },
      Object,
    };
    sandbox.globalThis = sandbox.window;
    vm.runInNewContext(match[1], sandbox);

    const stubApi = sandbox.window.TiyoujuCompanionWhiteboardUI;
    assert.equal(stubApi.__stub, true);
    assert.equal(stubApi.version, 2);
    stubApi.mount({ mountEl, setPanelOpen: (v) => { if (v === false) closedCalled += 1; } });
    assert.equal(mountedNodes.length, 1);
    assert.match(mountedNodes[0].className, /wb-companion-upgrade-card/);
    const closeBtn = mountedNodes[0].children[2].children[1];
    closeBtn.listeners.click();
    assert.equal(closedCalled, 1);
    stubApi.unmount();
    assert.equal(mountedNodes.length, 0);
  });

  it("4. 新增笔迹空间增量与误触噪点过滤：区分题干左/中/右新增笔迹，不被 1.6px 误触小点带偏", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const fnSrc = functionSource(js, "classifyStrokesAgainstQuestionCard");
    assert.ok(fnSrc, "应存在 classifyStrokesAgainstQuestionCard");

    const ctx = { Math, Number, Array, Map, String, Boolean };
    vm.runInNewContext(fnSrc, ctx);

    const cardBox = { x: 140, y: 64, w: 760, h: 229 };
    const regions = [{ kind: "stem", rx: 0, ry: 0.15, rw: 1, rh: 0.7 }];
    const oldBelow = [
      { x: 500, y: 320, w: 22, h: 78 },
      { x: 549, y: 322, w: 46, h: 88 },
    ];
    const newOnStemLeft = [
      { x: 300, y: 92, w: 30, h: 58 },
      { x: 332, y: 99, w: 38, h: 75 },
    ];
    const tinyStrayDot = { x: 817, y: 41, w: 1.6, h: 1.6 };

    const res = ctx.classifyStrokesAgainstQuestionCard(
      cardBox,
      regions,
      [...oldBelow, ...newOnStemLeft, tinyStrayDot],
      [...newOnStemLeft, tinyStrayDot],
    );
    assert.equal(res.latest_location, "on_stem");
    assert.equal(res.new_strokes_count, 2);
    assert.equal(res.new_strokes_location, "on_stem");
    assert.equal(res.new_strokes_zone, "题干左侧");
    assert.match(res.new_strokes_summary, /本次新增 2 笔.*题干左侧/);
  });

  it("5. 宿主画布快照向插件开放全板采集与动态加载防 FOUC 样式等待", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.match(js, /capturedFullBoard/);
    assert.match(js, /function loadDynamicStylesheet\(id, href\)/);
    assert.match(js, /\/whiteboard-companion-ui\.css\?v=/);
    assert.match(js, /\/whiteboard-companion-ui\.js\?v=/);
  });

  it("6. 未安装伴学插件时降级 stub 与隐藏规则完整，不会阻断白板载入题目", () => {
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    assert.match(css, /\.wb-companion-toggle\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
    assert.match(css, /\.wb-divider\[hidden\]\s*\{\s*display:\s*none\s*!important;/);

    const py = fs.readFileSync(
      path.join(__dirname, "..", "backend", "core", "companion_client.py"),
      "utf8",
    );
    const match = py.match(/_FALLBACK_COMPANION_JS_STUB\s*=\s*"""([\s\S]*?)"""/);
    assert.ok(match, "应找到 _FALLBACK_COMPANION_JS_STUB");

    const sandbox = { window: {}, Date, Math, Number, String, Object, Set };
    sandbox.globalThis = sandbox.window;
    vm.runInNewContext(match[1], sandbox);
    const api = sandbox.window.WhiteboardCompanion;
    assert.ok(api && typeof api.createCompanionMonitor === "function");
    const mon = api.createCompanionMonitor({});
    assert.equal(mon.setMode("restrained"), "manual");
    mon.reset(1000, 3);
    mon.recordStroke(2000);
    const phase = mon.describePhase(3000);
    assert.ok(phase && phase.telemetry, "describePhase 必须返回 telemetry");
    assert.equal(phase.telemetry.stroke_count, 4);
    assert.equal(mon.telemetry(3000).stroke_count, 4);
    assert.equal(typeof mon.clearSnooze, "function");
    assert.equal(typeof api.analyzeStroke, "function");
    assert.equal(api.analyzeStroke([], 3000), null);
    assert.deepEqual(Array.from(api.buildStrokeSpatiotemporalGroups().groups), []);
    assert.deepEqual(Array.from(api.planPerceptualOverlayDensity().items), []);
  });

  it("7. 伴学侧栏开关与调宽时，题卡与视野自动在剩余画布内居中适应，不被右侧栏遮挡", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const boxFn = functionSource(js, "resolveBoardFocusBox");
    const vpFn = functionSource(js, "computeStageCenteredViewportSpec");
    assert.ok(boxFn && vpFn, "应包含 resolveBoardFocusBox 与 computeStageCenteredViewportSpec");

    const ctx = { Math, Number, Array, Boolean, Infinity };
    vm.runInNewContext(`${boxFn}\n${vpFn}`, ctx);

    const card = { x: 325, y: 64, w: 700, h: 171.5 };
    const strokeC = { x: 665, y: 144, w: 135, h: 92 };
    const focus = ctx.resolveBoardFocusBox(card, [card, strokeC], 1023, 720);
    assert.deepEqual({ x: focus.x, y: focus.y, w: focus.w, h: focus.h }, { x: 325, y: 64, w: 700, h: 172 });

    // 1. 全宽放置后展开右侧 324px 伴学栏（剩余 1023px），画布向左平移居中，左右各留 ~162px 呼吸感
    const reflowSpec = ctx.computeStageCenteredViewportSpec(
      focus,
      { scale: 1, tx: 0, ty: 0, wasAutoScaled: false },
      { width: 1023, height: 720 },
      { mode: "reflow", prevStageWidth: 1350 },
    );
    assert.equal(reflowSpec.scale, 1);
    const screenLeft = reflowSpec.tx + card.x;
    const screenRight = screenLeft + card.w;
    assert.ok(screenLeft >= 150 && screenRight <= 880, `期望居中留白，实际 [${screenLeft}, ${screenRight}]`);

    // 2. 窄屏/伴学栏拉宽导致舞台仅剩 640px（窄于 700px 题卡）时，平滑微缩确保右侧不被遮挡
    const narrowSpec = ctx.computeStageCenteredViewportSpec(
      focus,
      { scale: 1, tx: reflowSpec.tx, ty: reflowSpec.ty, wasAutoScaled: true },
      { width: 640, height: 720 },
      { mode: "reflow", prevStageWidth: 1023 },
    );
    assert.ok(narrowSpec.scale < 1 && narrowSpec.isAutoFit);
    const narrowLeft = narrowSpec.tx + card.x * narrowSpec.scale;
    const narrowRight = narrowLeft + card.w * narrowSpec.scale;
    assert.ok(narrowLeft >= 16 && narrowRight <= 624, `窄屏右缘应完整可见，实际 [${narrowLeft}, ${narrowRight}]`);

    // 3. 用户向下滚动做演算时，打开/关闭侧栏保持纵向滚动位置不跳变
    const scrolledSpec = ctx.computeStageCenteredViewportSpec(
      focus,
      { scale: 1, tx: 0, ty: -104, wasAutoScaled: false },
      { width: 1023, height: 720 },
      { mode: "reflow", prevStageWidth: 1350 },
    );
    assert.equal(scrolledSpec.ty, -104);

    // 4. 若用户已手动把画布拖离题卡区域，切换侧栏不强行拉回视野
    const offscreen = ctx.computeStageCenteredViewportSpec(
      focus,
      { scale: 1, tx: -1800, ty: 0, wasAutoScaled: false },
      { width: 1023, height: 720 },
      { mode: "reflow", prevStageWidth: 1350 },
    );
    assert.equal(offscreen, null);
  });

  it("8. 详情栏手写白板按钮与 OneNote 同款风格：无草稿仅显示打开白板，有草稿显示打开与 +，多页支持下拉选页", () => {
    const eagle = eagleSource();
    const css = fs.readFileSync(path.join(__dirname, "eagle", "workbench.css"), "utf8");
    const renderSrc = functionSource(eagle, "renderInspectorWhiteboardBox");
    const sortSrc = functionSource(eagle, "sortWhiteboardsLatestFirst");
    const openSrc = functionSource(eagle, "openQuestionWhiteboard");
    assert.ok(renderSrc && sortSrc && openSrc, "应包含白板详情栏与排序/打开函数");

    assert.match(css, /\.onenote-open-add\s*\{/, "CSS 应定义与 .onenote-open-main 等高的 .onenote-open-add");
    assert.match(css, /\.note-status-dot\.is-whiteboard/, "CSS 应定义右下角白板亮翠状态点");
    assert.match(css, /\.note-status-dot\.is-onenote/, "CSS 应定义右下角 OneNote 淡紫状态点");
    assert.match(renderSrc, /class="onenote-open-split"/);
    assert.match(renderSrc, /class="onenote-open-main/);
    assert.match(renderSrc, /class="onenote-open-toggle"/);
    assert.match(renderSrc, /class="onenote-open-add"/);
    assert.doesNotMatch(renderSrc, /bg-emerald-50/, "详情栏白板按钮不应再使用突兀的浅绿底样式");

    // 真实执行 renderInspectorWhiteboardBox 验证 0 / 1 / 2 页三种形态与右下角提示点/计数微标
    const box = {
      innerHTML: "",
      hidden: true,
      classList: {
        add(c) { if (c === "hidden") box.hidden = true; },
        remove(c) { if (c === "hidden") box.hidden = false; },
      },
    };
    const cache = new Map();
    let lastHref = "";
    const ctx = {
      Map,
      Array,
      String,
      Number,
      Boolean,
      Math,
      encodeURIComponent,
      ONENOTE_HISTORY_CHEVRON: "<svg></svg>",
      API_BASE: "",
      currentActiveQuestionId: "q-1",
      whiteboardBoardsCache: cache,
      isEaglePluginEnabled: () => true,
      escapeInlineJsArg: (v) => String(v),
      escapeHtml: (v) => String(v),
      closeWhiteboardHistory: () => {},
      document: {
        getElementById: (id) => (id === "metaWhiteboardBox" ? box : null),
      },
      window: {
        location: {
          set href(v) { lastHref = v; },
          get href() { return lastHref; },
        },
      },
    };
    vm.runInNewContext(`${sortSrc}\n${openSrc}\n${renderSrc}`, ctx);

    // 0 张白板：空心微点 + 单颗「打开白板」，无计数胶囊、无 +、无下拉箭头
    cache.set("q-1", []);
    ctx.renderInspectorWhiteboardBox({ id: "q-1", whiteboardCount: 0 });
    assert.match(box.innerHTML, /note-status-dot is-idle/);
    assert.doesNotMatch(box.innerHTML, /note-status-pill/);
    assert.match(box.innerHTML, /<span>打开白板<\/span>/);
    assert.doesNotMatch(box.innerHTML, /onenote-open-add/);
    assert.doesNotMatch(box.innerHTML, /onenote-open-toggle/);

    // 1 张白板：亮翠微点 +「1 页」+「打开」+「+」，无下拉箭头
    cache.set("q-1", [{ id: "b-1", title: "草稿 1 · 12-12", updated_at: "2026-12-12T10:00:00Z", stroke_count: 18 }]);
    ctx.renderInspectorWhiteboardBox({ id: "q-1", whiteboardCount: 1 });
    assert.match(box.innerHTML, /note-status-dot is-whiteboard/);
    assert.match(box.innerHTML, /note-status-pill is-whiteboard">1 页<\/span>/);
    assert.match(box.innerHTML, /<span>打开<\/span>/);
    assert.match(box.innerHTML, /class="onenote-open-add"/);
    assert.doesNotMatch(box.innerHTML, /onenote-open-toggle/);

    // 多张白板：亮翠微点 +「2 页」+「打开 | ▾」+「+」
    const sorted = ctx.sortWhiteboardsLatestFirst([
      { id: "b-old", title: "草稿 1", updated_at: "2026-12-10T10:00:00Z", stroke_count: 10 },
      { id: "b-new", title: "重做 2", updated_at: "2026-12-13T09:00:00Z", stroke_count: 42 },
    ]);
    assert.equal(sorted[0].id, "b-new");
    cache.set("q-1", sorted);
    ctx.renderInspectorWhiteboardBox({ id: "q-1", whiteboardCount: 2 });
    assert.match(box.innerHTML, /note-status-pill is-whiteboard">2 页<\/span>/);
    assert.match(box.innerHTML, /<span>打开<\/span>/);
    assert.match(box.innerHTML, /class="onenote-open-toggle"/);
    assert.match(box.innerHTML, /toggleWhiteboardHistory\('q-1', event\)/);
    assert.match(box.innerHTML, /class="onenote-open-add"/);

    // 打开指定历史白板页与新建重做页 URL 构造正确
    ctx.openQuestionWhiteboard("q-1");
    assert.equal(lastHref, "/whiteboard?qid=q-1");
    ctx.openQuestionWhiteboard("q-1", true);
    assert.equal(lastHref, "/whiteboard?qid=q-1&new=1");
    ctx.openQuestionWhiteboard("q-1", false, "b-old");
    assert.equal(lastHref, "/whiteboard?qid=q-1&board=b-old");
  });

  it("9. 手写白板快捷键与 OneNote 成对设计（Ctrl+H 打开 / Ctrl+Shift+H 新建重做页）并录入快捷键指南", () => {
    const eagle = eagleSource();
    const setup = functionSource(eagle, "setupEventListeners");
    assert.ok(setup, "应能取到 setupEventListeners");

    assert.match(setup, /if \(lower === 'h'\)/, "应注册 Ctrl+H 打开当前题手写白板");
    assert.match(setup, /openQuestionWhiteboard\(targetId\)/, "Ctrl+H 应调用 openQuestionWhiteboard(targetId)");
    assert.match(
      setup,
      /e\.ctrlKey && e\.shiftKey && !e\.altKey && !e\.metaKey && \(e\.key === 'H' \|\| e\.key === 'h'\)/,
      "应注册 Ctrl+Shift+H 新建空白重做页",
    );
    assert.match(setup, /openQuestionWhiteboard\(targetId, true\)/, "Ctrl+Shift+H 应调用 openQuestionWhiteboard(targetId, true)");
    assert.match(eagle, /手写白板做题 \/ 打开白板[\s\S]*?Ctrl \+ H/, "快捷键指南应记录 Ctrl + H");
    assert.match(eagle, /手写白板新建重做页[\s\S]*?Ctrl \+ Shift \+ H/, "快捷键指南应记录 Ctrl + Shift + H");

    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.match(wbJs, /evt\.altKey && !evt\.shiftKey && evt\.key === 'ArrowUp'/, "白板连续做题应兼容 Ctrl+Alt+↑ 翻题");
    assert.match(wbJs, /evt\.altKey && !evt\.shiftKey && evt\.key === 'ArrowDown'/, "白板连续做题应兼容 Ctrl+Alt+↓ 翻题");
  });

  it("10. 宿主通过事件总线向伴学插件透传笔迹、切板与载入事件，且未装伴学时零额外轮询", () => {
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.match(wbJs, /emitCompanionEvent\('ink',/);
    assert.match(wbJs, /emitCompanionEvent\('board-before-switch',/);
    assert.match(wbJs, /emitCompanionEvent\('board-hydrate-reset',/);
    assert.match(wbJs, /emitCompanionEvent\('board-loaded',/);
    assert.match(wbJs, /emitCompanionEvent\('pin-detail',/);
    assert.doesNotMatch(wbJs, /pauseAfterWriteMs:\s*8_000/, "前端不得再用 8s 激进覆盖伴学默认感官采样");
  });

  it("11. 选择题括号作答区与选项附近落笔探测（0-Token 注意力引导）", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const fnSrc = functionSource(js, "classifyStrokesAgainstQuestionCard");
    assert.ok(fnSrc, "应存在 classifyStrokesAgainstQuestionCard");

    const ctx = { Math, Number, Array, Map, String, Boolean };
    vm.runInNewContext(fnSrc, ctx);

    const cardBox = { x: 100, y: 50, w: 680, h: 180 };
    const regions = [
      { kind: "stem", rx: 0, ry: 0.12, rw: 1, rh: 0.35 },
      { kind: "blank", index: 1, slot_kind: "parens", label: "题干括号作答区", rx: 0.72, ry: 0.2, rw: 0.08, rh: 0.14 },
      { kind: "option", key: "D", text: "{x|-1<=x<=2}", rx: 0.52, ry: 0.68, rw: 0.4, rh: 0.18 },
    ];
    // 1. 落在题干括号空内（写下 D）
    const strokeInBlank = { x: 592, y: 80, w: 28, h: 36 };
    const resBlank = ctx.classifyStrokesAgainstQuestionCard(cardBox, regions, [strokeInBlank], [strokeInBlank]);
    assert.equal(resBlank.latest_location, "on_blank:1");
    assert.equal(resBlank.answer_zone_hit, "blank");
    assert.equal(resBlank.on_blanks.length, 1);
    assert.match(resBlank.new_strokes_summary, /题干括号作答区/);

    // 2. 落在选项 D 附近（圈选 D）
    const strokeOnD = { x: 460, y: 175, w: 34, h: 28 };
    const resOpt = ctx.classifyStrokesAgainstQuestionCard(cardBox, regions, [strokeOnD], [strokeOnD]);
    assert.equal(resOpt.latest_location, "on_option:D");
    assert.equal(resOpt.answer_zone_hit, "option");
    assert.match(resOpt.answer_zone_detail, /选项 D/);
  });

  it("12. 伴学预设头像与人设文案已完全迁入闭源侧车仓，开源宿主无残留", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.doesNotMatch(html + js, /wbAvatarPresetGrid|wbPersonaPopover|活泼同桌|温柔学姐|沉稳名师|极简安静/);
    assert.equal(fs.existsSync(path.join(__dirname, "whiteboard", "avatars")), false);
  });

  it("13. 文件夹右键支持「去白板做题」，白板兼容无 PageUp 键盘翻题并优化重开流畅度", () => {
    const eagle = eagleSource();
    const folderJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench-folder.js"), "utf8");
    const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 1. 文件夹右键菜单（单选/多选/试卷/用户文件夹/智能夹/标签/章节）均提供「去白板做题」
    assert.ok(folderJs.includes("whiteboard:"), "treeMenuItem 应包含 whiteboard 图标");
    assert.match(eagle, /async function openFolderNodesWhiteboard\(/, "workbench.js 应实现 openFolderNodesWhiteboard");
    assert.match(eagle, /window\.openFolderNodesWhiteboard\s*=\s*openFolderNodesWhiteboard/, "应导出 window.openFolderNodesWhiteboard");
    const multiMenu = functionSource(eagle, "openMultiFolderContextMenu");
    const paperMenu = functionSource(eagle, "openEagleContextMenu");
    const treeMenu = functionSource(eagle, "handleFolderTreeContextMenu");
    assert.match(multiMenu, /openFolderNodesWhiteboard/, "多选文件夹右键菜单应包含去白板做题");
    assert.match(paperMenu, /openFolderNodesWhiteboard/, "试卷/教材右键菜单应包含去白板做题");
    assert.ok((treeMenu.match(/openFolderNodesWhiteboard/g) || []).length >= 6, "用户文件夹/标签/智能夹/章节右键菜单均应包含去白板做题");

    // 2. 紧凑键盘无 PageUp/PageDown 时支持 Ctrl+←/→、Alt+←/→、Ctrl+,/. 切题
    assert.match(wbJs, /evt\.key === 'PageUp' \|\| evt\.key === 'ArrowLeft' \|\| evt\.key === ','/, "上一题应兼容 Ctrl+← 与 Ctrl+,");
    assert.match(wbJs, /evt\.key === 'PageDown' \|\| evt\.key === 'ArrowRight' \|\| evt\.key === '\.'/, "下一题应兼容 Ctrl+→ 与 Ctrl+.");
    assert.match(wbJs, /evt\.altKey && !evt\.shiftKey && \(evt\.key === 'ArrowLeft' \|\| evt\.key === 'ArrowUp'\)/, "上一题应兼容 Alt+← 与 Alt+↑");
    assert.match(wbJs, /evt\.altKey && !evt\.shiftKey && \(evt\.key === 'ArrowRight' \|\| evt\.key === 'ArrowDown'\)/, "下一题应兼容 Alt+→ 与 Alt+↓");
    assert.match(wbHtml, /id="wbPrevQuestionBtn"[^>]*Ctrl\+←/, "上一题按钮提示应展示 Ctrl+←");
    assert.match(wbHtml, /id="wbNextQuestionBtn"[^>]*Ctrl\+→/, "下一题按钮提示应展示 Ctrl+→");
    assert.match(wbHtml, /多题切换（兼容无 PgUp 键盘/, "白板快捷键速查弹窗应说明无 PgUp 切题快捷键");

    // 3. 消除重开/切题卡顿：伴学状态探测不阻塞首屏画布载入、KaTeX CSS 跨页缓存、潜意识预思考 600ms 轻防抖
    assert.match(wbJs, /void refreshCompanionApiStatus\(\);/, "init 不应串行 await refreshCompanionApiStatus 阻塞画布首屏");
    assert.match(wbJs, /tiyouju-wb-katex-css-v1/, "KaTeX 内联字体 CSS 应使用 Cache API 跨页缓存");
    assert.match(wbJs, /const hasMath = Boolean\(card\.querySelector\('\.katex'\)\)/, "无数学公式题卡应跳过内联 700KB KaTeX 字体");
    assert.match(wbJs, /boardLoadToken/, "快速切题应具备过期请求令牌防并发覆盖");
    assert.match(wbJs, /tiyouju_wb_pending_queue_v1/, "超过 50 题大文件夹应通过 sessionStorage 队列平滑接入白板");
  });

  it("14. 双层视野（真实原画布 + 后台诊断层）与同行语境扩展保持完整", () => {
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 1. 双层视野：图 1 保留真实原画布，图 2 发送后台诊断层；去底图标题栏不再出现「朱砂橙」
    assert.match(wbJs, /diagnosticOverlayDataUrl/, "白板快照采集应提供全画布后台诊断层图");
    assert.match(wbJs, /clean_main_canvas:\s*true/, "应向伴学引擎声明图 1 为未改色真实原画布");
    assert.doesNotMatch(wbJs, /drawHeader\(topHeadY,\s*'[^']*朱砂橙/, "去底图顶栏不得出现容易被模型复读的「朱砂橙」字样");

    // 2. 真实执行 expandSameLineFocusElements：聚焦末尾 -2 时自动带入同一行前面的 3[a(x+1)+b]，不带入下方无关行
    const expandSrc = functionSource(wbJs, "expandSameLineFocusElements");
    assert.ok(expandSrc, "应存在 expandSameLineFocusElements");
    const expandCtx = { Array, Boolean, Number, Math, Set, Infinity };
    vm.runInNewContext(expandSrc, expandCtx);
    const leftExpr = { id: "left", getBBox: () => ({ x: 140, y: 260, w: 220, h: 38 }) };
    const tailMinusTwo = { id: "tail", getBBox: () => ({ x: 374, y: 274, w: 46, h: 24 }) };
    const lowerLine = { id: "lower", getBBox: () => ({ x: 145, y: 410, w: 180, h: 36 }) };
    const expanded = expandCtx.expandSameLineFocusElements([tailMinusTwo], [leftExpr, tailMinusTwo, lowerLine]);
    assert.deepEqual(
      Array.from(expanded, (el) => el.id).sort(),
      ["left", "tail"],
      "同行聚焦应自动包含同一行的前半段式子，并排除远在下方的其他行",
    );
  });

  it("15. 白板内题卡配图与独立照片支持自由调整大小、放大自动换行与 zIndex/零误计笔保护", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 1. HTML / CSS / JS 关键控件与防遮挡契约
    for (const id of [
      "wbCardFigHandle",
      "wbCardFigBar",
      "wbCardFigSizeLabel",
      "wbCardFigPresetBtn",
      "wbImageFrame",
      "wbImagePill",
      "wbImageSizeLabel",
      "wbPhotoResizePreview",
      "wbPhotoResizeBadge",
      "wbPopoverFigSizeRow",
      "wbPopoverFigSizeSeg",
    ]) {
      assert.ok(html.includes(`id="${id}"`), `白板页面应包含 #${id}`);
    }
    assert.ok(html.includes('data-lasso-action="scale-down"'), "套索条应支持缩小");
    assert.ok(html.includes('data-lasso-action="scale-up"'), "套索条应支持放大");
    assert.match(css, /\.wb-canvas-stage\.is-ink-drawing\s+\.wb-card-fig-handle[\s\S]*?pointer-events:\s*none\s*!important;/, "落笔书写期间必须隐藏配图控件不挡笔迹");
    assert.match(css, /\.wb-image-frame\s*\{[\s\S]*?pointer-events:\s*none;/, "独立照片缩放框内部必须透传指针，不挡在图上画辅助线");
    assert.match(css, /\.wb-image-handle\s*\{[\s\S]*?pointer-events:\s*auto;/, "独立照片四角手柄应可拖拽缩放");
    assert.match(js, /setZIndexAndTransformBy\(mat,\s*origZ,\s*origZ\)/, "独立照片缩放应保持原 zIndex，不覆盖上方已画辅助线");
    assert.match(js, /newComp\.setZIndex\(oldZ\)/, "题卡配图重绘应保持原 zIndex，不覆盖上方笔迹");
    assert.match(js, /state\.suppressStrokeTelemetry\s*=\s*true/, "调整照片大小与移动不应误计为学生新笔迹");
    assert.match(js, /window\.addEventListener\('paste',[\s\S]*?insertImageUrlOntoCanvas\(reader\.result,\s*'粘贴图片'\)[\s\S]*?,\s*true\)/, "全局 Ctrl+V 粘贴图片应在捕获阶段拦截避免重复贴入");

    // 2. 真实执行题卡配图排版与尺寸计算逻辑
    const helpers = [
      "const CARD_LABEL_PREFIX = 'tiyouju-question-card';",
      "const CARD_FIGURE_WIDTH_MIN = 140;",
      "const CARD_FIGURE_WIDTH_MAX = 780;",
      "const CARD_FIGURE_WIDTH_DEFAULT = 280;",
      "const CARD_FIGURE_ROW_MAX = 340;",
      "const CARD_IMAGE_ONLY_WIDTH_MIN = 220;",
      "const CARD_IMAGE_ONLY_WIDTH_MAX = 960;",
      "const CARD_IMAGE_ONLY_WIDTH_DEFAULT = 560;",
      functionSource(js, "formatQuestionCardLabel"),
      functionSource(js, "parseQuestionCardLabel"),
      functionSource(js, "computeFigureDisplayDimensions"),
      functionSource(js, "computeQuestionCardLayout"),
      functionSource(js, "computeCornerResizeTransformSpec"),
    ].join("\n");
    const ctx = { Math, Number, String, Boolean, Array, Infinity };
    vm.runInNewContext(helpers, ctx);

    // 默认带图题卡配图宽度由旧 192px 提升至 280px，宽屏采用左右排布
    const defLayout = ctx.computeQuestionCardLayout(1040, { hasDiagrams: true, isImageOnly: false, figureWidthPref: 0 });
    assert.equal(defLayout.figureWidth, 280);
    assert.equal(defLayout.layoutMode, "row");
    assert.ok(defLayout.cardWidth >= 760);

    // 放大配图超过 340px 时自动切换为上下排布（题干在上、大图在下），不挤压题干
    const bigLayout = ctx.computeQuestionCardLayout(1040, { hasDiagrams: true, isImageOnly: false, figureWidthPref: 500 });
    assert.equal(bigLayout.figureWidth, 500);
    assert.equal(bigLayout.layoutMode, "column");
    assert.ok(bigLayout.cardWidth >= 540);

    // 窄屏下即使 280px 也不把题干挤爆，自动折为上下排布
    const narrowLayout = ctx.computeQuestionCardLayout(600, { hasDiagrams: true, isImageOnly: false, figureWidthPref: 280 });
    assert.equal(narrowLayout.layoutMode, "column");
    assert.ok(narrowLayout.figureWidth <= narrowLayout.cardWidth - 40);

    // 纯原图裁片题卡默认 560px 且支持拉大到 760px（打破旧 max-height:280px 限制）
    const imgOnlyLayout = ctx.computeQuestionCardLayout(1040, { hasDiagrams: true, isImageOnly: true, figureWidthPref: 720 });
    assert.equal(imgOnlyLayout.isImageOnly, true);
    assert.equal(imgOnlyLayout.layoutMode, "column");
    assert.equal(imgOnlyLayout.figureWidth, 720);

    // 小像素原始裁图（如 160x80）应按比例真实放大到目标宽度，细长竖图受 maxH 约束且保比例
    const upscaled = ctx.computeFigureDisplayDimensions(160, 80, 480, 500);
    assert.deepEqual({ width: upscaled.width, height: upscaled.height }, { width: 480, height: 240 });
    const tallClamped = ctx.computeFigureDisplayDimensions(100, 400, 300, 280);
    assert.deepEqual({ width: tallClamped.width, height: tallClamped.height }, { width: 70, height: 280 });

    // aria-label 元数据编解码与独立图片区分
    const label = ctx.formatQuestionCardLabel({ figureWidth: 480, cardWidth: 800, layoutMode: "column" });
    const parsed = ctx.parseQuestionCardLabel(label);
    assert.equal(parsed.isCard, true);
    assert.equal(parsed.figureWidth, 480);
    assert.equal(parsed.cardWidth, 800);
    assert.equal(parsed.layoutMode, "column");
    assert.equal(ctx.parseQuestionCardLabel("粘贴图片").isCard, false);
    assert.equal(ctx.parseQuestionCardLabel("").isCard, false);

    // 3. 独立照片四角等比拖拽缩放几何验证（锚点固定对角、等比缩放、最小边界夹紧）
    const orig = { x: 100, y: 200, w: 200, h: 100 };
    const seGrow = ctx.computeCornerResizeTransformSpec(orig, "se", { x: 500, y: 300 });
    assert.deepEqual({ x: seGrow.anchor.x, y: seGrow.anchor.y }, { x: 100, y: 200 });
    assert.equal(seGrow.factor, 2);
    assert.deepEqual(
      { x: seGrow.nextBox.x, y: seGrow.nextBox.y, w: seGrow.nextBox.w, h: seGrow.nextBox.h },
      { x: 100, y: 200, w: 400, h: 200 },
    );

    const nwShrink = ctx.computeCornerResizeTransformSpec(orig, "nw", { x: 200, y: 250 });
    assert.deepEqual({ x: nwShrink.anchor.x, y: nwShrink.anchor.y }, { x: 300, y: 300 });
    assert.equal(nwShrink.factor, 0.5);
    assert.deepEqual(
      { x: nwShrink.nextBox.x, y: nwShrink.nextBox.y, w: nwShrink.nextBox.w, h: nwShrink.nextBox.h },
      { x: 200, y: 250, w: 100, h: 50 },
    );

    // 拖过头反向压缩时应夹紧到最小安全尺寸，绝不坍缩成 0 或翻转
    const clampedMin = ctx.computeCornerResizeTransformSpec(orig, "se", { x: 50, y: 150 }, { minDim: 40 });
    assert.ok(clampedMin.nextBox.h >= 39.9 && clampedMin.nextBox.w >= 79.9, "最小尺寸应被安全夹紧");
  });

  it("10. 宿主通用套索扩展点 registerLassoAction 保持插件无关、零占位、可按图过滤并支持规范化矢量笔画提取", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const regSrc = functionSource(js, "registerLassoAction");
    const renSrc = functionSource(js, "renderLassoExtensionSlot");
    const extSrc = functionSource(js, "extractNormalizedStrokesFromElements");
    assert.ok(regSrc && renSrc && extSrc, "应包含通用套索扩展点与规范化笔画提取函数");
    assert.doesNotMatch(regSrc + renSrc + extSrc, /伴学|教认字|handwriting/i, "宿主套索扩展实现不应包含任何伴学业务词");

    const slot = {
      hidden: true,
      children: [],
      replaceChildren(...items) { this.children = [...items]; },
      appendChild(el) { this.children.push(el); return el; },
    };
    class FakeStroke {
      constructor(parts) { this.parts = parts; }
    }
    const ctx = {
      Map,
      Array,
      Math,
      Number,
      String,
      Boolean,
      lassoExtensionActions: new Map(),
      els: { lassoExtSlot: slot, lassoBar: { classList: { contains: () => false } } },
      window: { jsdraw: { Stroke: FakeStroke } },
      document: {
        createElement: (tag) => ({ tagName: tag.toUpperCase(), className: "", dataset: {}, textContent: "", title: "" }),
      },
    };
    vm.runInNewContext(`${renSrc}\n${regSrc}\n${extSrc}`, ctx);

    // 1. 注册前零占位；注册后动态渲染按钮；imagesOnly 时隐藏 hideWhenImagesOnly 按钮；卸载后自动恢复 hidden
    const unreg = ctx.registerLassoAction({
      id: "demo-ext",
      label: "示例操作",
      title: "示例扩展按钮",
      hideWhenImagesOnly: true,
      onSelect: () => {},
    });
    assert.equal(slot.hidden, false);
    assert.equal(slot.children.length, 1);
    assert.equal(slot.children[0].dataset.lassoExtId, "demo-ext");
    assert.equal(slot.children[0].textContent, "示例操作");

    ctx.renderLassoExtensionSlot(true);
    assert.equal(slot.hidden, true, "仅选中图片时应隐藏 hideWhenImagesOnly 扩展按钮");
    assert.equal(slot.children.length, 0);

    ctx.renderLassoExtensionSlot(false);
    assert.equal(slot.hidden, false);

    unreg();
    assert.equal(slot.hidden, true, "插件卸载注销扩展按钮后应恢复零占位 hidden");
    assert.equal(slot.children.length, 0);

    // 2. 矢量笔画提取应按正方形外框保比例归一化到 [0, 1]
    const stroke = new FakeStroke([
      {
        startPoint: { x: 100, y: 200 },
        commands: [{ point: { x: 200, y: 250 } }, { endPoint: { x: 150, y: 300 } }],
      },
    ]);
    const normStrokes = ctx.extractNormalizedStrokesFromElements([stroke], { x: 100, y: 200, w: 100, h: 100 });
    assert.ok(Array.isArray(normStrokes) && normStrokes.length === 1);
    assert.deepEqual(Array.from(normStrokes[0][0]), [0, 0]);
    assert.deepEqual(Array.from(normStrokes[0][1]), [1, 0.5]);
    assert.deepEqual(Array.from(normStrokes[0][2]), [0.5, 1]);

    // 3. 套索扩展回调透传 screenRegion/widthPx/heightPx，且空白演算区与全板导出均附带最新一行高清特写
    assert.match(js, /screenRegion,\s*\r?\n\s*widthPx:/, "套索扩展点应向插件传递选区屏幕区域与宽高");
    assert.match(js, /let fullBoardCloseupUrl = '';/, "全板全景导出分支应同步生成最新一行 2x 高清特写");
    assert.match(js, /minZoomScale:\s*1\.85/, "空白手写区最新一行笔迹应生成 1.85x 高清局部特写");
  });

  it("16. 题目导入白板支持鼠标模式右下角按钮缩放（联动锚定配图、笔模式自动隐藏、Ctrl+Z 原子撤销）", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 1. HTML / CSS 契约：题目右下角按钮与快捷缩放条存在，且在笔模式与书写态强制隐藏
    for (const id of ["wbCardResizeHandle", "wbCardResizeBar", "wbCardResizeScaleLabel"]) {
      assert.ok(html.includes(`id="${id}"`), `白板页面应包含 #${id}`);
    }
    assert.match(
      css,
      /\.wb-canvas-stage\[data-input-mode="pen"\]\s+\.wb-card-resize-handle[\s\S]*?pointer-events:\s*none\s*!important;/,
      "手写笔模式下必须隐藏题卡右下角缩放按钮",
    );
    assert.match(
      css,
      /\.wb-canvas-stage\.is-ink-drawing\s+\.wb-card-fig-handle[\s\S]*?\.wb-card-resize-handle[\s\S]*?pointer-events:\s*none\s*!important;/,
      "落笔书写期间必须隐藏题卡右下角缩放按钮",
    );
    assert.match(
      js,
      /function syncQuestionCardResizeOverlay\(\)[\s\S]*?state\.inputMode === 'mouse'/,
      "syncQuestionCardResizeOverlay 必须严格仅在 mouse 输入模式下显示",
    );
    assert.match(
      js,
      /function setInputMode\(mode\)[\s\S]*?syncQuestionCardResizeOverlay\(\)/,
      "切换笔/鼠标输入模式时必须同步更新题卡右下角缩放按钮显示状态",
    );

    // 2. 真实执行 computeQuestionCardResizeSpec 与 collectAnchoredCardFigures 几何与联动测试
    const helpers = [
      "const CARD_SCALE_MIN = 0.55;",
      "const CARD_SCALE_MAX = 2.4;",
      "const CARD_WIDTH_MIN = 260;",
      "const CARD_WIDTH_MAX = 2200;",
      functionSource(js, "computeQuestionCardResizeSpec"),
      functionSource(js, "collectAnchoredCardFigures"),
    ].join("\n");
    const ctx = { Math, Number, Array, Boolean, Infinity };
    vm.runInNewContext(helpers, ctx);

    const cardBox = { x: 32, y: 64, w: 680, h: 180 };
    // 向右下拖拉放大至 1.5 倍：左上角锚点固定，等比放大
    const grown = ctx.computeQuestionCardResizeSpec(
      cardBox,
      { x: 32 + 680 * 1.5, y: 64 + 180 * 1.5 },
      { baseWidth: 680 },
    );
    assert.deepEqual({ x: grown.anchor.x, y: grown.anchor.y }, { x: 32, y: 64 });
    assert.ok(Math.abs(grown.factor - 1.5) < 1e-6);
    assert.ok(Math.abs(grown.scaleRatio - 1.5) < 1e-6);
    assert.deepEqual(
      { x: grown.nextBox.x, y: grown.nextBox.y, w: Math.round(grown.nextBox.w), h: Math.round(grown.nextBox.h) },
      { x: 32, y: 64, w: 1020, h: 270 },
    );

    // 极端缩小与极端放大均应安全夹紧在合理比例范围内
    const tooSmall = ctx.computeQuestionCardResizeSpec(cardBox, { x: 40, y: 70 }, { baseWidth: 680 });
    assert.ok(tooSmall.nextBox.w >= 680 * 0.55 - 0.5, "题卡缩小不得低于最小安全比例");
    const tooLarge = ctx.computeQuestionCardResizeSpec(cardBox, { x: 5000, y: 2000 }, { baseWidth: 680 });
    assert.ok(tooLarge.nextBox.w <= 680 * 2.4 + 0.5, "题卡放大不得超过最大安全上限");

    // 锚定在题卡内的独立配图随题卡一起缩放，已拖离至下方草稿区的独立配图不受影响
    const anchoredFig = { id: "fig-in-card", bbox: { x: 500, y: 80, w: 180, h: 140 } };
    const detachedFig = { id: "fig-detached", bbox: { x: 120, y: 480, w: 260, h: 180 } };
    const linked = ctx.collectAnchoredCardFigures(cardBox, [anchoredFig, detachedFig]);
    assert.deepEqual(Array.from(linked, (item) => item.id), ["fig-in-card"]);
  });

  it("17. 收起右侧伴学栏时彻底停止白板反应监测（问号手势、停顿巡检、笔迹事件、指针采样与露点全静音）", () => {
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 1. CSS 与宿主事件流契约：收起时不再透传 ink，也不再点亮折叠露点
    assert.match(
      css,
      /\.wb-companion-toggle\[aria-expanded="false"\]\s+\.wb-companion-corner-dot\.is-watching[\s\S]*?display:\s*none\s*!important;/,
      "伴学栏收起时不得继续点亮后台监测/提示露点",
    );
    assert.match(
      js,
      /if \(companionMonitoring\)\s*\{\s*emitCompanionEvent\('ink',/,
      "CommandDone 仅在伴学栏展开监测开启时才向伴学透传 ink 事件",
    );
    assert.match(
      js,
      /if \(isCompanionMonitoringEnabled\(\)\)\s*\{\s*emitCompanionEvent\('ink',\s*\{\s*kind:\s*'undo'/,
      "CommandUndone 仅在伴学栏展开监测开启时才向伴学透传 undo 事件",
    );
    assert.match(
      js,
      /markAllCurrentStrokesSeenForCompanion\(\)/,
      "重新展开伴学栏时应将收起期间写下的笔迹记为已见，避免事后误触发旧问号",
    );

    // 2. 真实执行 wrapWhiteboardCompanionApi、mountCompanionUiWithGatedInputListeners 与 isProactiveCompanionCheckRequest
    const helpers = [
      "const COMPANION_GATED_INPUT_EVENTS = new Set(['pointerdown','pointermove','pointerup','mousedown','mousemove','mouseup','touchstart','touchmove','touchend']);",
      functionSource(js, "isProactiveCompanionCheckRequest"),
      functionSource(js, "wrapWhiteboardCompanionApi"),
      functionSource(js, "mountCompanionUiWithGatedInputListeners"),
      functionSource(js, "clearCompanionGatedListeners"),
    ].join("\n");

    const fakeTarget = () => {
      const listeners = [];
      return {
        listeners,
        addEventListener(type, fn, opts) {
          listeners.push({ type, fn, opts });
        },
        removeEventListener(type, fn) {
          const idx = listeners.findIndex((item) => item.type === type && item.fn === fn);
          if (idx >= 0) listeners.splice(idx, 1);
        },
        dispatch(type, evt) {
          listeners.filter((item) => item.type === type).forEach((item) => item.fn(evt));
        },
      };
    };

    const canvasHost = fakeTarget();
    const canvasStage = fakeTarget();
    const fakeDoc = fakeTarget();
    const fakeWin = fakeTarget();
    const state = { companionGatedListeners: [] };
    const ctx = {
      Set,
      Array,
      Object,
      String,
      Boolean,
      JSON,
      Proxy,
      Reflect,
      els: { canvasHost, canvasStage },
      document: fakeDoc,
      window: fakeWin,
      state,
    };
    vm.runInNewContext(helpers, ctx);

    // 2a. 验证问号手势、笔画分析、入场问候与定时巡检监视器在收起时全静音，展开后立即恢复
    let panelOpen = false;
    let recordedStrokes = 0;
    let recordedErases = 0;
    const rawApi = Object.freeze({
      analyzeStroke: (pts) => ({ hesitant: true, count: pts.length }),
      detectQuestionMarkGesture: () => ({ detected: true, kind: "question_mark" }),
      shouldScheduleEntryGreeting: () => ({ allow: true, should: true, delayMs: 800 }),
      formatRelativeAge: (s) => `${s}秒前`,
      createCompanionMonitor: () => ({
        recordStroke: () => { recordedStrokes += 1; },
        recordErase: () => { recordedErases += 1; },
        recordUndo: () => {},
        evaluateTick: () => ({ reason: "pause" }),
      }),
    });
    const wrappedApi = ctx.wrapWhiteboardCompanionApi(rawApi, () => panelOpen);
    const mon = wrappedApi.createCompanionMonitor();

    // 收起状态：写问号、笔画分析、入场问候、监视器记笔与定时触发全部静默返回 null / 无副作用
    assert.equal(wrappedApi.detectQuestionMarkGesture([{ x: 1, y: 1 }]), null);
    assert.equal(wrappedApi.analyzeStroke([{ x: 1, y: 1 }]), null);
    assert.deepEqual(
      JSON.parse(JSON.stringify(wrappedApi.shouldScheduleEntryGreeting())),
      { allow: false, should: false, delayMs: 0 },
    );
    mon.recordStroke();
    mon.recordErase();
    assert.equal(recordedStrokes, 0);
    assert.equal(recordedErases, 0);
    assert.equal(mon.evaluateTick(Date.now()), null);
    assert.equal(wrappedApi.formatRelativeAge(12), "12秒前", "无状态格式化辅助函数不受影响");

    // 展开状态：一切反应监测立即恢复正常
    panelOpen = true;
    assert.equal(wrappedApi.detectQuestionMarkGesture([{ x: 1, y: 1 }]).detected, true);
    assert.equal(wrappedApi.analyzeStroke([{ x: 1, y: 1 }]).hesitant, true);
    mon.recordStroke();
    assert.equal(recordedStrokes, 1);
    assert.equal(mon.evaluateTick(Date.now()).reason, "pause");

    // 2b. 验证插件在画布上直接挂载的指针监听在收起期间被门控拦截，卸载时自动回收
    let pointerHits = 0;
    let clickHits = 0;
    panelOpen = false;
    ctx.mountCompanionUiWithGatedInputListeners(
      {
        mount(host) {
          host.canvasHostEl.addEventListener("pointerdown", () => { pointerHits += 1; });
          host.canvasHostEl.addEventListener("pointerup", () => { pointerHits += 1; });
          host.canvasHostEl.addEventListener("click", () => { clickHits += 1; });
          return { unmount() {} };
        },
      },
      { canvasHostEl: canvasHost },
      () => panelOpen,
    );
    canvasHost.dispatch("pointerdown", {});
    canvasHost.dispatch("pointerup", {});
    assert.equal(pointerHits, 0, "伴学栏收起时，插件监听到的左画布指针写问号事件必须被拦截");
    canvasHost.dispatch("click", {});
    assert.equal(clickHits, 1, "非手写采样事件不受误伤");

    panelOpen = true;
    canvasHost.dispatch("pointerdown", {});
    canvasHost.dispatch("pointerup", {});
    assert.equal(pointerHits, 2, "伴学栏展开后，指针采样监测恢复");

    ctx.clearCompanionGatedListeners();
    canvasHost.dispatch("pointerdown", {});
    assert.equal(pointerHits, 2, "卸载伴学插件后应自动回收门控监听器无泄漏");

    // 2c. 验证自动触发请求识别（拦截自动问号/停顿检查，放行显式手动追问）
    assert.equal(
      ctx.isProactiveCompanionCheckRequest("/api/whiteboards/b1/companion/check", {
        body: JSON.stringify({ trigger: "question_mark" }),
      }),
      true,
    );
    assert.equal(
      ctx.isProactiveCompanionCheckRequest("/api/whiteboards/b1/companion/check", {
        body: JSON.stringify({ trigger: "pause" }),
      }),
      true,
    );
    assert.equal(
      ctx.isProactiveCompanionCheckRequest("/api/whiteboards/b1/companion/check", {
        body: JSON.stringify({ trigger: "manual", user_message: "这步怎么来的" }),
      }),
      false,
    );
    assert.equal(
      ctx.isProactiveCompanionCheckRequest("/api/whiteboards/b1/companion/check/cancel", {
        body: JSON.stringify({ request_id: "r1" }),
      }),
      false,
    );
  });

  it("18. 数位笔入场寻笔光环 + 悬停高对比焦点准星 + 空白新题起写锚点（落笔即隐、不干扰连续写字）", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 1. HTML / CSS 契约：起写锚点零遮挡且落笔即隐
    assert.ok(html.includes('id="wbStartWriteCue"'), "白板页面应包含空白新题起写锚点 #wbStartWriteCue");
    assert.match(css, /\.wb-start-write-cue\s*\{[\s\S]*?pointer-events:\s*none;/, "起写锚点必须透传指针绝不挡笔");
    assert.match(
      css,
      /\.wb-canvas-stage\.is-ink-drawing\s+\.wb-card-fig-handle[\s\S]*?\.wb-start-write-cue[\s\S]*?opacity:\s*0\s*!important;/,
      "落笔书写瞬间必须隐藏起写锚点",
    );
    assert.match(js, /function updatePenHoverFromEvent\(evt\)/, "应实现数位笔悬停焦点与寻笔光环更新函数");
    assert.match(js, /function clearPenHoverState\(/, "落笔、离屏或切回鼠标时应立即清理悬停焦点");

    // 2. 真实执行 shouldTriggerPenEntryBeacon 与 computeBlankBoardStartCuePos
    const helpers = [
      functionSource(js, "shouldTriggerPenEntryBeacon"),
      functionSource(js, "computeBlankBoardStartCuePos"),
    ].join("\n");
    const ctx = { Math, Number, Boolean, Date };
    vm.runInNewContext(helpers, ctx);

    // 首次进入感应区：触发寻笔光环
    assert.equal(ctx.shouldTriggerPenEntryBeacon({ prevSeenAt: 0, wasInside: false, nowMs: 1000 }), true);
    // 正在悬停移动中：不重复触发
    assert.equal(ctx.shouldTriggerPenEntryBeacon({ prevSeenAt: 1000, wasInside: true, nowMs: 2500 }), false);
    // 写字中途短暂抬笔（< 800ms）：不乱闪打扰
    assert.equal(ctx.shouldTriggerPenEntryBeacon({ prevSeenAt: 2000, wasInside: false, nowMs: 2500, minAwayMs: 800 }), false);
    // 离开超过 800ms 后重新靠近：立刻触发寻笔光环
    assert.equal(ctx.shouldTriggerPenEntryBeacon({ prevSeenAt: 2000, wasInside: false, nowMs: 3000, minAwayMs: 800 }), true);

    // 空白新题起写锚点稳稳落在题卡下方左侧；题卡出屏时自动隐藏
    const pos = ctx.computeBlankBoardStartCuePos({ x: 32, y: 64, w: 680, h: 180 }, { width: 1200, height: 800 });
    assert.deepEqual({ x: pos.x, y: pos.y }, { x: 46, y: 272 });
    const offscreen = ctx.computeBlankBoardStartCuePos({ x: 32, y: 620, w: 680, h: 180 }, { width: 1200, height: 800 });
    assert.equal(offscreen, null);
  });
});
