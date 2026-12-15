"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const tugThemeCss = fs.readFileSync(path.join(__dirname, "tug-theme.css"), "utf8");
const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainScript = scriptMatches.reduce((best, item) => (item[1].length > best[1].length ? item : best))[1];

test("QuickLook 双击放大界面的缩放定位、滚轮转发与二次收敛", async (t) => {
  const syncSrc = functionSource(mainScript, "syncQuickLookStemFrame");
  const installSrc = functionSource(mainScript, "installQuickLookStemFrame");
  assert.ok(syncSrc && installSrc, "应能提取 syncQuickLookStemFrame 与 installQuickLookStemFrame");

  await t.test("1. 弹窗仍隐藏或占位宽为 0 时提前退出，不向题卡写入 0px 宽度", () => {
    const stem = { offsetHeight: 0, style: { width: "800px" }, getBoundingClientRect: () => ({ top: 0, bottom: 0 }) };
    const gap = { style: {}, getBoundingClientRect: () => ({ top: 0, left: 0, width: 0 }) };
    const panel = { offsetWidth: 0, offsetHeight: 0, getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }) };
    const modal = { id: "quickLookModal", classList: { contains: (c) => c === "hidden" } };
    const ctx = {
      document: {
        querySelector: (s) => (s.includes(".ql-panel") ? panel : stem),
        getElementById: (id) => (id === "qlStemGap" ? gap : id === "quickLookModal" ? modal : null),
      },
    };
    vm.createContext(ctx);
    vm.runInContext(syncSrc, ctx);
    ctx.syncQuickLookStemFrame();
    assert.equal(stem.style.width, "800px", "隐藏状态不应覆盖题卡宽度为 0px");
  });

  await t.test("2. 界面缩放 125% 时正确换算 CSS 布局坐标并扣除面板边框", () => {
    const scale = 1.25;
    let stemCssWidth = 0;
    const stem = {
      style: {},
      get offsetHeight() {
        // 宽度收敛后高度由折行决定
        return stemCssWidth > 900 ? 420 : 620;
      },
      getBoundingClientRect: () => ({
        top: 100 * scale,
        bottom: (100 + 420) * scale,
      }),
    };
    Object.defineProperty(stem.style, "width", {
      get: () => (stemCssWidth ? `${stemCssWidth}px` : ""),
      set: (v) => { stemCssWidth = parseFloat(v) || 0; },
      enumerable: true,
    });
    const gap = {
      style: {},
      getBoundingClientRect: () => ({
        top: 100 * scale,
        left: 60 * scale,
        width: 1000 * scale,
      }),
    };
    const panel = {
      offsetWidth: 1100,
      offsetHeight: 700,
      clientLeft: 1,
      clientTop: 1,
      getBoundingClientRect: () => ({
        top: 20 * scale,
        left: 30 * scale,
        width: 1100 * scale,
        height: 700 * scale,
      }),
    };
    const pane = {
      getBoundingClientRect: () => ({
        top: 60 * scale,
        bottom: 460 * scale,
      }),
    };
    const modal = { id: "quickLookModal", classList: { contains: () => false } };
    const ctx = {
      document: {
        querySelector: (s) => (s.includes(".ql-panel") ? panel : stem),
        getElementById: (id) => (id === "qlStemGap" ? gap : id === "qlReadingPane" ? pane : modal),
      },
    };
    vm.createContext(ctx);
    vm.runInContext(syncSrc, ctx);
    ctx.syncQuickLookStemFrame();

    assert.equal(stemCssWidth, 1000, "题卡宽度应为除以 1.25 缩放比后的 CSS 宽度 1000px");
    assert.equal(gap.style.height, "420px", "应先设宽度再量高度，占位槽高度应为 420px");
    assert.equal(stem.style.top, "79px", "top 应为 (100-20) - clientTop(1) = 79px");
    assert.equal(stem.style.left, "29px", "left 应为 (60-30) - clientLeft(1) = 29px");
    assert.equal(stem.style.clipPath, "inset(0px 0px 60px 0px)", "clipPath 底部裁切应换算为 CSS 像素 (520-460)=60px");
  });

  await t.test("3. 鼠标悬停在 .ql-stem 题卡上滚轮滚动时转发至 #qlReadingPane", () => {
    const listeners = {};
    const pane = {
      dataset: {},
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 500,
      addEventListener: (type, fn) => { listeners[`pane:${type}`] = fn; },
      querySelector: () => null,
      getBoundingClientRect: () => ({ top: 60, bottom: 560 }),
    };
    const stem = {
      offsetHeight: 800,
      style: {},
      addEventListener: (type, fn) => { listeners[`stem:${type}`] = fn; },
      getBoundingClientRect: () => ({ top: 100, bottom: 900 }),
    };
    const panel = {
      offsetWidth: 1100,
      offsetHeight: 700,
      addEventListener: (type, fn) => { listeners[`panel:${type}`] = fn; },
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 1100, height: 700 }),
    };
    const gap = { style: {}, getBoundingClientRect: () => ({ top: 100, left: 20, width: 1000 }) };
    const modal = { id: "quickLookModal", classList: { contains: () => false } };
    const ctx = {
      document: {
        querySelector: (s) => (s.includes(".ql-panel") ? panel : stem),
        getElementById: (id) => (id === "qlReadingPane" ? pane : id === "qlStemGap" ? gap : modal),
      },
      window: { addEventListener: () => {} },
    };
    vm.createContext(ctx);
    vm.runInContext(`${syncSrc}\n${installSrc}`, ctx);
    ctx.installQuickLookStemFrame();

    assert.equal(typeof listeners["stem:wheel"], "function", "应在 .ql-stem 上绑定 wheel 转发");
    let prevented = false;
    listeners["stem:wheel"]({
      ctrlKey: false,
      metaKey: false,
      deltaMode: 0,
      deltaX: 0,
      deltaY: 180,
      target: { closest: () => null },
      preventDefault: () => { prevented = true; },
    });
    assert.equal(pane.scrollTop, 180, "滚轮纵向位移应驱动 #qlReadingPane 滚动");
    assert.equal(prevented, true, "有滚动空间时应阻止默认冒泡");

    // Ctrl+滚轮留给全局缩放，不拦截
    let ctrlPrevented = false;
    listeners["stem:wheel"]({
      ctrlKey: true,
      metaKey: false,
      deltaMode: 0,
      deltaX: 0,
      deltaY: 120,
      target: { closest: () => null },
      preventDefault: () => { ctrlPrevented = true; },
    });
    assert.equal(pane.scrollTop, 180, "Ctrl+滚轮不应滚动阅读区");
    assert.equal(ctrlPrevented, false, "Ctrl+滚轮应交给界面缩放");
  });
});

test("QuickLook 渲染原图题、样式与快捷键防穿透校验", async (t) => {
  await t.test("1. renderQuickLookStem 透传 body_mode=source_image、question_images 与 options_layout", () => {
    const renderStemSrc = functionSource(mainScript, "renderQuickLookStem");
    assert.ok(renderStemSrc, "应找到 renderQuickLookStem");
    let capturedContent = null;
    const container = {
      classList: { remove: () => {} },
      querySelectorAll: () => [],
    };
    const ctx = {
      API_BASE: "",
      window: {
        QBRender: {
          renderQuestion: (_el, content) => { capturedContent = content; },
        },
      },
      sanitizeMathHtml: (s) => s,
      questionIdentity: () => "第 2 题",
      previewImageModal: () => {},
      syncQuickLookStemFrame: () => {},
    };
    vm.createContext(ctx);
    vm.runInContext(renderStemSrc, ctx);
    ctx.renderQuickLookStem(container, {
      id: "q-src-1",
      isSourceImage: true,
      questionTypeCode: "free_response",
      questionNumber: 2,
      rawStem: "占位标题",
      rawOptions: {},
      optionsLayout: "two",
      rawFigures: [],
      questionImages: [{ url: "/media/q2.png", page_idx: 1 }],
    });
    assert.ok(capturedContent, "原图题应走 QBRender.renderQuestion");
    assert.equal(capturedContent.body_mode, "source_image");
    assert.equal(capturedContent.question_images.length, 1);
    assert.equal(capturedContent.options_layout, "two");
  });

  await t.test("2. openQuickLookModal 忽略卡片内按钮/标签双击且先显示弹窗再对齐题卡", () => {
    const openSrc = functionSource(mainScript, "openQuickLookModal");
    assert.ok(openSrc, "应找到 openQuickLookModal");
    assert.match(openSrc, /evt\.target\.closest\(/, "应拦截卡片内按钮/输入框/配图触发的误双击");
    const showAt = openSrc.indexOf("modal.classList.remove('hidden')");
    const syncAt = openSrc.indexOf("syncQuickLookStemFrame()");
    assert.ok(showAt > -1 && syncAt > showAt, "应在移除 hidden 后再调用 syncQuickLookStemFrame，避免隐藏态写入 0px");
  });

  await t.test("3. 键盘支持 V 切换解析、上下翻页滚动阅读区、Esc 按层级先关灯箱/原卷", () => {
    assert.match(mainScript, /lower === 'v' && typeof toggleQuickLookAnalysis === 'function'/, "QuickLook 应响应 V 键切换解析");
    assert.match(mainScript, /e\.key === 'ArrowDown' \|\| e\.key === 'ArrowUp' \|\| e\.key === 'PageDown' \|\| e\.key === 'PageUp'/, "QuickLook 打开时上下方向键应滚动阅读区而不穿透背后列表");
    assert.match(mainScript, /if \(lightboxEl && !lightboxEl\.classList\.contains\('hidden'\)\) \{\s*closeImageLightboxModal\(\);\s*return;\s*\}/, "灯箱打开时 Esc 应仅关闭灯箱并保留底层快速审题");
    assert.match(mainScript, /if \(opEl && !opEl\.classList\.contains\('hidden'\)\) \{\s*closeOriginalPaperModal\(\);\s*return;\s*\}/, "原卷弹窗叠在审题窗上时 Esc 应仅关闭原卷弹窗");
  });

  await t.test("4. CSS：缩放高度不溢出、浮图正常右浮、17px 字体不被覆盖、淡出无幽灵外框", () => {
    assert.match(html, /#quickLookModal \.ql-panel \{[^}]*max-height:\s*min\(100%,\s*calc\(92dvh \/ var\(--eagle-ui-scale, 1\)\)\)/, "ql-panel 应按 --eagle-ui-scale 约束最大高度");
    assert.match(html, /#quickLookModal \.ql-question-body \.qb-stem,\s*#quickLookModal \.ql-question-body \.qb-options \{[^}]*font-size:\s*inherit;/, "QuickLook 题干与选项应继承 17px 字号，不被 qb-card.css 压回 12pt");
    assert.match(html, /\.qb-stem:has\(> \.qb-figure\.is-float-right\),\s*\.qb-stem:has\(> \.qb-figure\.is-float-left\) \{ display: flow-root; \}/, "工作台 .qb-stem 应支持环绕配图 flow-root 排版");
    assert.match(html, /#imageLightboxModal \{ z-index: 10010; \}/, "图片灯箱应显式声明高于 quickLookModal 的 z-index");

    const tugPanelRule = tugThemeCss.match(/#quickLookModal:not\(\.hidden\) \.ql-panel \{[^}]*\}/);
    assert.ok(tugPanelRule, "tug-theme.css 应独立定义 #quickLookModal:not(.hidden) .ql-panel");
    assert.doesNotMatch(tugPanelRule[0], /box-shadow|border-color/, "tug-theme.css 不应在 .ql-panel 上挂边框或阴影，否则 .is-idle 淡出后会留幽灵外框");
    assert.match(tugThemeCss, /#quickLookModal:not\(\.hidden\) \.ql-shell,/, "tug-theme.css 应把外框边框和阴影挂在随 .is-idle 一同淡出的 .ql-shell 上");
  });
});
