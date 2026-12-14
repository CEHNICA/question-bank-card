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
    assert.ok(wbHtml.includes("/whiteboard-companion.js"), "白板页应加载 Sidecar 伴学脚本入口");
    assert.ok(wbHtml.includes('id="wbCompanionPanel"'), "白板页必须包含右侧伴学面板");
    assert.ok(wbHtml.includes('id="wbPinLayer"'), "白板页应包含空间微锚点层");
    assert.ok(wbHtml.includes('id="wbTooltip"'), "白板页应包含全局防裁切 Tooltip 容器");
    assert.ok(wbJs.includes("placeQuestionCardOnCanvas"), "打开题目白板应支持直接将题卡放入画布");
    assert.ok(wbJs.includes("renderQuestionCardImage"), "题卡嵌入应使用 KaTeX 与配图高保真栅格化");
  });

  it("2. 顶部控制条去除冗余双绿点，仅在异常或伴学折叠提醒时轻量露点", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    assert.match(html, /id="wbToggleCompanionBtn"[\s\S]*?<svg class="wb-companion-icon"[\s\S]*?id="wbTopCompanionDot"[^>]*wb-companion-corner-dot/);
    assert.match(css, /\.wb-save-dot:not\(\.is-dirty\):not\(\.is-error\)\s*\{\s*display:\s*none;/);
    assert.match(css, /\.wb-companion-corner-dot\s*\{\s*display:\s*none;/);

    const fnStart = js.indexOf("function setCompanionDots(");
    assert.ok(fnStart >= 0, "应存在 setCompanionDots");
    const fnEnd = js.indexOf("\n  }", fnStart) + 4;
    const fnCode = js.slice(fnStart, fnEnd);
    const companionDot = { className: "" };
    const topCompanionDot = { className: "" };
    vm.runInNewContext(`${fnCode}\nsetCompanionDots('is-watching');`, {
      els: { companionDot, topCompanionDot },
    });
    assert.equal(companionDot.className, "wb-status-dot is-watching");
    assert.equal(topCompanionDot.className, "wb-status-dot is-watching wb-companion-corner-dot");
  });

  it("3. 白板 HTML/CSS/JS 已折叠点拨菜单并加入「我做完了」、进门打招呼与优雅降级", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    assert.match(html, /id="wbDoneCheckBtn"/);
    assert.match(html, /我做完了/);
    assert.match(html, /id="wbToolsToggleBtn"/);
    assert.match(html, /id="wbToolsPopover"/);
    assert.match(
      html,
      /class="wb-composer-left"[\s\S]*?id="wbDoneCheckBtn"[\s\S]*?<\/button>\s*<button id="wbManualCheckBtn"[\s\S]*?看一眼画布[\s\S]*?<\/button>\s*<button id="wbToolsToggleBtn"[^>]*is-icon-only[\s\S]*?wb-tools-chevron[\s\S]*?<\/button>\s*<\/div>/,
      "「看一眼画布」应单独摘出并位于箭头展开按钮左侧，展开按钮仅保留上下箭头不显示「点拨」文字",
    );
    const toolsTriggerMatch = html.match(/<button id="wbToolsToggleBtn"[\s\S]*?<\/button>/);
    assert.ok(toolsTriggerMatch, "应能定位展开菜单按钮");
    assert.doesNotMatch(toolsTriggerMatch[0], />点拨</, "展开菜单按钮不应再显示「点拨」二字");
    const popoverMatch = html.match(/<div id="wbToolsPopover"[\s\S]*?<\/div>\s*<!-- 快捷键与手势速查弹窗/);
    assert.ok(popoverMatch, "应能定位点拨折叠菜单");
    assert.doesNotMatch(popoverMatch[0], /id="wbManualCheckBtn"/, "点拨折叠菜单内不应再重复包含「看一眼画布」");
    assert.match(html, /id="wbMonitorLink"[^>]*hidden/);
    assert.doesNotMatch(html, /class="wb-quick-strip"/);
    assert.match(css, /\.wb-tools-popover\s*\{[\s\S]*?position:\s*fixed;/);
    assert.match(css, /#wbManualCheckBtn:focus-visible/);
    assert.match(js, /function scheduleBoardGreeting/);
    assert.match(js, /trigger:\s*'done_check'/);
    assert.match(js, /engine_installed === false/);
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

  it("5. 折叠菜单在极矮视口下 maxHeight 夹紧不遮挡按钮，且支持键盘导航", () => {
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const posSrc = functionSource(js, "computeUpwardPopoverPosition");
    assert.ok(posSrc, "应存在 computeUpwardPopoverPosition");

    const ctx = { Math, Number };
    vm.runInNewContext(posSrc, ctx);

    const pCramped = ctx.computeUpwardPopoverPosition(
      { left: 900, top: 180, bottom: 208 },
      { width: 204, height: 260 },
      { width: 1000, height: 260 },
    );
    assert.equal(pCramped.placement, "top");
    assert.ok(pCramped.maxHeight <= 166);
    assert.ok(pCramped.top + pCramped.maxHeight <= 180 - 6);
    assert.match(js, /captured_full_board/);
    assert.match(css, /#wbDoneCheckBtn:focus-visible/);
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

  it("10. 自动巡检静默接力、社交感官透传与 knock 决策尊重：不覆写 8s 激进停顿，开场白不误启排程", () => {
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.match(wbJs, /const isSilentAuto = isAuto && trigger !== 'auto_greeting';/, "应区分静默自动巡检与进门打招呼");
    assert.match(
      wbJs,
      /if \(trigger !== 'auto_greeting' && state\.monitor && typeof state\.monitor\.applyAgentSchedule === 'function'\)/,
      "auto_greeting 不得提前启动自动巡检倒计时",
    );
    assert.match(wbJs, /if \(isSilentAuto && shouldHandoff\)/, "静默自动巡检转慢脑时不得先弹出展开的过渡气泡");
    assert.match(wbJs, /fast_reply:\s*isSilentAuto \? '' : fastSummary/, "静默接力时不把未展示的过渡话传给慢脑");
    assert.match(wbJs, /function collectCompanionSocialContext/, "应向伴学引擎透传客观桌边社交实况");
    assert.match(wbJs, /social_context:\s*socialContext/, "快慢脑请求均应透传 social_context");
    assert.match(wbJs, /knock:\s*typeof res\.knock === 'boolean' \? res\.knock : undefined/, "快脑应透传模型 knock 折叠决策");
    assert.match(wbJs, /knock:\s*typeof deepRes\.knock === 'boolean' \? deepRes\.knock : undefined/, "慢脑应透传模型 knock 折叠决策");
    assert.doesNotMatch(wbJs, /pauseAfterWriteMs:\s*8_000/, "前端不得再用 8s 激进覆盖伴学默认感官采样");
    assert.match(
      wbJs,
      /if \(isSilentAuto && !deepRes\.should_speak && \(deepAction === 'stay_silent' \|\| deepAction === 'quiet_nod'\)\)/,
      "静默自动巡检经慢脑核查无误后应安静退隐或仅轻点头",
    );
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

  it("12. 四套人设插画头像资产、浮层一键切换与随人设自动匹配", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const urlsPy = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");

    assert.match(urlsPy, /whiteboard\/avatars\/<path:asset>/, "Django urls.py 应暴露人设头像静态路由");
    assert.match(html, /id="wbAvatarPresetGrid"/, "头像浮层应包含精选人设头像网格");
    assert.match(html, /id="wbAvatarModeBadge"/, "头像浮层应展示当前头像模式徽标");

    for (const key of ["gentle", "lively", "mentor", "minimal"]) {
      const filePath = path.join(__dirname, "whiteboard", "avatars", `${key}.webp`);
      assert.ok(fs.existsSync(filePath), `应存在内置人设头像文件 ${key}.webp`);
      assert.ok(fs.statSync(filePath).size > 2000, `${key}.webp 文件应为有效 WebP 图片`);
      assert.ok(html.includes(`/whiteboard/avatars/${key}.webp`), `HTML 应引用 ${key}.webp`);
    }

    const helpers = [
      "const PRESET_AVATAR_META = { gentle: { label: '温柔学姐', url: '/whiteboard/avatars/gentle.webp?v=1' }, lively: { label: '活泼同桌', url: '/whiteboard/avatars/lively.webp?v=1' }, mentor: { label: '沉稳名师', url: '/whiteboard/avatars/mentor.webp?v=1' }, minimal: { label: '极简安静', url: '/whiteboard/avatars/minimal.webp?v=1' } };",
      "const PRESET_AVATAR_FALLBACK_DATA = { gentle: 'data:image/webp;base64,AAA', lively: 'data:image/webp;base64,BBB', mentor: 'data:image/webp;base64,CCC', minimal: 'data:image/webp;base64,DDD' };",
      "const state = { avatarPreset: 'auto', useInlinePresetAvatars: false, companionApi: { persona: 'gentle', avatar_url: '' } };",
      "function activePersonaKey() { return state.companionApi.persona; }",
      functionSource(js, "normalizeAvatarPreset"),
      functionSource(js, "resolvePresetAvatarKey"),
      functionSource(js, "presetAvatarUrl"),
      functionSource(js, "activeCustomAvatarUrl"),
      functionSource(js, "activeAvatarInfo"),
    ].join("\n");
    const ctx = { String, Boolean };
    vm.runInNewContext(helpers, ctx);

    // 1. 默认自动跟随当前人设
    let info = ctx.activeAvatarInfo();
    assert.equal(info.mode, "auto");
    assert.equal(info.presetKey, "gentle");
    assert.equal(info.url, "/whiteboard/avatars/gentle.webp?v=1");

    // 2. 切换人设自动切对应插画
    vm.runInNewContext("state.companionApi.persona = 'mentor';", ctx);
    info = ctx.activeAvatarInfo();
    assert.equal(info.mode, "auto");
    assert.equal(info.presetKey, "mentor");

    // 3. 手动固定某个精选头像
    vm.runInNewContext("state.avatarPreset = 'minimal';", ctx);
    info = ctx.activeAvatarInfo();
    assert.equal(info.mode, "preset");
    assert.equal(info.presetKey, "minimal");

    // 4. --noreload 兜底模式切至内联 WebP
    vm.runInNewContext("state.useInlinePresetAvatars = true;", ctx);
    info = ctx.activeAvatarInfo();
    assert.equal(info.url, "data:image/webp;base64,DDD");

    // 5. 自定义上传头像优先级最高
    vm.runInNewContext("state.companionApi.avatar_url = '/api/whiteboards/companion/avatar/file?v=9';", ctx);
    info = ctx.activeAvatarInfo();
    assert.equal(info.mode, "custom");
    assert.equal(info.presetKey, null);
    assert.equal(info.url, "/api/whiteboards/companion/avatar/file?v=9");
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
});
