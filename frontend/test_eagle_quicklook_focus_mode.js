"use strict";
const { eagleSource } = require("./test_eagle_source");
// 快速审题弹窗由两层拼成：题卡（.ql-stem）和周围的白底外壳。
// 鼠标移到周围黑色遮罩上满 2 秒后，外壳按减速曲线淡出并轻轻滑开，只留题卡。
// 指针还在白底或题卡上时不淡出。回到按钮上再同样缓动淡入。
//
// 外壳只改底色、边框、阴影和栏的透明度。
// 不撤布局、不重新居中，题卡的大小和位置不动。
//
// 关键约束：
//   · 题卡必须像素级零衰减 → 祖先不能挂 CSS filter，也不能把面板 opacity 收成 0。
//   · 四周不能刻意压黑 → 遮罩保持原样，外壳变透明后透出原来的遮罩。
//   · 按钮仍占原来的位置，鼠标才能回到按钮上把外壳叫出来。
//
// 三档状态：
//   指针在按钮 / 顶栏 / 底栏上 → 外壳按同一段缓动淡入
//   指针离开这些区域满 2 秒   → 外壳淡出，题卡留在原地
//   触屏（hover:none）        → 永远全亮
//
// 判定必须锚在白色卡片（.ql-panel）而不是遮罩容器：
// 遮罩容器是 inset-0 铺满视口，用它判 :hover 的话指针停在遮罩上仍算
// 「在界面上」。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");


const html = eagleSource();

function quickLookSection() {
  const start = html.indexOf('id="quickLookModal"');
  assert.ok(start > -1, "应包含 quickLookModal 弹窗");
  const end = html.indexOf('id="originalPaperModal"', start);
  assert.ok(end > start, "应找到 quickLookModal 结束边界");
  return html.slice(start, end);
}

test("快速审题：离开按钮 2 秒后外壳淡出，题卡留在原地", async (t) => {
  const section = quickLookSection();

  await t.test("1. 白色卡片带 ql-panel 钩子，三块非题干区带 ql-chrome 钩子", () => {
    assert.ok(
      /class="[^"]*\bql-panel\b/.test(section),
      "白色卡片应有 ql-panel 钩子（宽度 + 悬停判定的锚点）"
    );
    const chromeCount = (section.match(/\bql-chrome\b/g) || []).length;
    assert.ok(
      chromeCount >= 3,
      `头部 / 题名行 / 底部条三块都应有 ql-chrome 钩子（实际 ${chromeCount} 处）`
    );
  });

  await t.test("2. is-idle 只把栏的透明度收到 0，进出都用减速曲线", () => {
    const curve = "1\\.2s cubic-bezier\\(0\\.32, 0\\.72, 0, 1\\)";
    assert.ok(
      !/#quickLookModal\.is-idle \.ql-chrome[^{]*\{[^}]*opacity:\s*0/.test(html),
      "顶栏和底栏不能再单独淡出，否则会和白底叠成两层"
    );
    assert.ok(
      new RegExp(`#quickLookModal\\.is-idle \\.ql-shell[^{]*\\{[^}]*transition:[^}]*opacity[^}]*${curve}`).test(html),
      "淡出的过渡应写在 .is-idle 上：离开时慢慢淡出"
    );
    const shellBase = html.match(/#quickLookModal \.ql-shell \{[^}]*\}/);
    assert.ok(shellBase && /transition:\s*none/.test(shellBase[0]),
      "白底常态不带过渡，挪回鼠标时瞬间显示");
    assert.ok(
      /#quickLookModal\.is-idle \.ql-shell[^{]*\{[^}]*opacity:\s*0/.test(html),
      "移开时这一张白底应整块变透明"
    );
    const cssRulesForSlide = html.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(
      !/#quickLookModal\.is-idle[^}]*translate3d/.test(cssRulesForSlide),
      "顶栏和底栏不应再各自滑开，否则白底会分成几块"
    );
    const cssRules = html.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(
      !/#quickLookModal\.is-idle[^}]*filter:/.test(cssRules),
      "淡出不再加模糊或压暗，避免发虚、发跳"
    );
  });

  await t.test("2c. 外壳变透明，题卡不撤布局、不重新居中", () => {
    const cssRules = html.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(
      /#quickLookModal \.ql-panel \{[^}]*background-color:\s*transparent/.test(html),
      "面板本身不另画一块白，白底只留在 .ql-shell"
    );
    assert.ok(
      /#quickLookModal \.ql-chrome[^{]*\{[^}]*background-color:\s*transparent/.test(html),
      "顶栏、题名行和底栏不再各画一块底"
    );
    assert.ok(
      /class="ql-shell"/.test(html),
      "应有单独的整块白底 .ql-shell"
    );
    assert.ok(
      !/#quickLookModal\.is-idle[^}]*display:\s*none/.test(cssRules),
      "移开时不能把题名行或解析区撤出布局，否则题干会跳"
    );
    assert.ok(
      !/#quickLookModal\.is-idle[^}]*justify-content:\s*center/.test(cssRules),
      "移开时不能把题干重新垂直居中"
    );
    assert.ok(
      !/#quickLookModal\.is-idle[^}]*\.ql-stem/.test(cssRules),
      "淡出规则不能改到题卡本身"
    );
    assert.ok(
      /class="ql-stem bg-white rounded-xl/.test(html),
      "题卡应有自己的白底，外壳透明后它还在"
    );
  });

  await t.test("2d. 不刻意压黑：遮罩保持原样", () => {
    // 用户明确要求「不用刻意压黑，变成旁边的颜色就行」。
    // 遮罩若被加深，整个视口会比平时更黑，与需求相悖。
    // 判据和 2b 同理：一条规则的「宿主元素」是它的最后一段，
    // 只有最后一段命中 .ql-backdrop 的才是「给遮罩本身改色」；
    // 「#quickLookModal.ql-backdrop ... .ql-panel」命中的是面板，不是遮罩。
    const cssRules = html.replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleBlocks = cssRules.match(/[^{}]+\{[^{}]*\}/g) || [];
    for (const rule of ruleBlocks) {
      const selector = rule.split("{")[0];
      const body = rule.slice(selector.length);
      for (const sel of selector.split(",").map((s) => s.trim())) {
        const parts = sel.split(/[\s:>+~]+/).filter(Boolean);
        const host = parts[parts.length - 1] || "";
        if (host.includes(".ql-backdrop") && /background-color/.test(body)) {
          assert.fail(
            `遮罩不应被改色（会刻意压黑）：${sel} → ${body.trim()}`
          );
        }
      }
    }
    assert.ok(
      !/rgb\(15 23 42 \/ 0\.88\)/.test(cssRules),
      "不应出现把遮罩加深到 0.88 的规则"
    );
    // 遮罩底色由 Eagle 原本的 bg-slate-900/70 决定，不被本 PR 改动
    assert.ok(
      !/background-color:[^;}]*rgb\(15 23 42 \/ 0\.88\)/.test(cssRules),
      "移开态不应把遮罩压得更黑"
    );
  });

  await t.test("2b. 题干区不得挂任何滤镜 —— 题干像素必须零衰减", () => {
    // 踩过的坑：把 brightness 加在 .ql-panel 上想让整卡沉下去，
    // 但 CSS 滤镜没法让子元素反向提亮 → 题干跟着被压了 12%。
    // 外壳可以去掉底色和阴影，但不能给面板加滤镜，也不能改它的尺寸。
    // 扫规则前先剥掉 /* */ 注释，否则本文件的说明文字会被当成规则误伤。
    const cssRules = html.replace(/\/\*[\s\S]*?\*\//g, "");
    // 逐条规则切开看（跨规则匹配会把后面规则的 brightness 一并吞进来）
    const ruleBlocks = cssRules.match(/[^{}]+\{[^{}]*\}/g) || [];
    for (const rule of ruleBlocks) {
      const selector = rule.split("{")[0];
      const body = rule.slice(selector.length);
      // 只看「宿主元素」是不是面板本身：选择器最后一段（去掉伪类/状态后）
      // 必须是 .ql-panel 才会命中面板。:has(.ql-panel:hover) 里出现
      // .ql-panel 只是「面板内部有没有被 hover」，不等于给面板上滤镜。
      const lastPart = selector
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.includes(".ql-panel"))
        .map((s) => s.split(/[\s:>+~]+/).filter(Boolean).pop())
        .filter(Boolean);
      if (lastPart.some((part) => part === ".ql-panel")) {
        assert.ok(
          !/brightness/.test(body),
          `直接命中面板的规则不应带 brightness（题干在面板内部）：${selector.trim()}`
        );
      }
    }
    assert.ok(
      ruleBlocks.some((r) => r.includes(".ql-panel") && /max-width:\s*1200px/.test(r)),
      "应有给 .ql-panel 设 max-width: 1200px 的规则"
    );
    for (const rule of ruleBlocks) {
      const selector = rule.split("{")[0];
      const ruleBody = rule.slice(selector.length);
      for (const part of selector.split(",").map((s) => s.trim())) {
        const host = part.split(/[\s:>+~]+/).filter(Boolean).pop() || "";
        if (host === ".ql-panel" && part.includes(".is-idle")) {
          assert.ok(
            !/\b(?:width|height|padding|margin|display|flex|brightness)\s*:/.test(ruleBody),
            `移开态不能改面板尺寸或给它加滤镜：${ruleBody.trim()}`
          );
        }
      }
    }
  });

  await t.test("3. 题干容器不在淡出规则里（题干必须保持可读）", () => {
    // 题干正文所在的 section 与 #qlContentContainer 都不能被淡出
    assert.ok(
      !/#quickLookModal\.is-idle #qlContentContainer/.test(html),
      "题干容器不应出现在淡出规则里"
    );
    const idleBlocks = html.match(
      /#quickLookModal\.is-idle[^{]*\{[^}]*\}/g
    ) || [];
    for (const block of idleBlocks) {
      assert.ok(
        !block.includes("qlContentContainer"),
        `淡出规则不应命中题干容器：${block.slice(0, 80)}`
      );
      assert.ok(
        !block.includes("ql-stem"),
        `淡出规则不应命中题干卡片：${block.slice(0, 80)}`
      );
    }
    const shellAt = section.indexOf('class="ql-shell"');
    const stemAt = section.indexOf('class="ql-stem ');
    assert.ok(shellAt > -1 && stemAt > shellAt, "题卡应排在整块白底之后");
    const insideShell = section.slice(shellAt, stemAt);
    assert.ok(
      insideShell.includes("qlAnalysisContainer") && insideShell.includes("ql-chrome"),
      "按钮和解析区应包在同一张白底里一起淡出"
    );
    assert.ok(
      !/class="ql-stem /.test(insideShell),
      "题卡不能包进要淡出的白底里"
    );
  });

  await t.test("4. :has() 兜底规则存在（JS 失效时仍能压暗）", () => {
    assert.ok(
      /#quickLookModal(?:\.ql-backdrop)?:not\(\.ql-idle-js\):not\(:has\(\.ql-panel:hover\)\)/.test(html),
      "应有 :has() 兜底规则，判定锚在白色卡片而非遮罩容器"
    );
    assert.ok(
      !/#quickLookModal:not\(:has\(\.ql-panel:hover\)\)/.test(html),
      ":has() 兜底必须先排除 .ql-idle-js，否则空格打开的第一帧会先藏掉顶栏再淡回来"
    );
  });

  await t.test("4b. 遮罩 class 挂在 #quickLookModal 自身，选择器不能写成后代", () => {
    // ql-backdrop 与 #quickLookModal 是同一个元素（它既是遮罩又是容器），
    // 写成 #quickLookModal .ql-backdrop 会匹配不到任何东西 —— 静默失效。
    assert.ok(
      /id="quickLookModal" class="[^"]*\bql-backdrop\b/.test(html),
      "ql-backdrop 应挂在 #quickLookModal 自身上"
    );
    assert.ok(
      /#quickLookModal\.ql-backdrop/.test(html),
      "遮罩规则应用 #quickLookModal.ql-backdrop（复合选择器），不是后代选择器"
    );
    // 只查真正的 CSS 规则（剥掉 /* */ 注释），否则会误伤本文档里举的反例
    const cssRules = html.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(
      !/#quickLookModal \.ql-backdrop/.test(cssRules),
      "不应出现 #quickLookModal .ql-backdrop 后代选择器（匹配不到，规则静默失效）"
    );
  });

  await t.test("5. 触屏（hover: none）强制全亮，不压暗", () => {
    // 仓库里已有一个 @media (hover: none) 块（.qc-evidence-btn），
    // 这里要定位到覆盖 ql-panel 的那个，别抓错块。
    // 用花括号配对截块：固定长度窗口会把下一个 @media 块也吞进来
    // （prefers-reduced-motion 块里有 #quickLookModal.ql-backdrop → 误判）。
    const hoverNoneBlocks = [];
    let from = 0;
    for (;;) {
      const at = html.indexOf("@media (hover: none)", from);
      if (at < 0) break;
      const open = html.indexOf("{", at);
      let depth = 0;
      let end = open;
      for (let i = open; i < html.length; i++) {
        if (html[i] === "{") depth++;
        else if (html[i] === "}") {
          depth--;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      hoverNoneBlocks.push(html.slice(at, end));
      from = at + 1;
    }
    assert.ok(hoverNoneBlocks.length > 0, "应有 @media (hover: none) 媒体查询");
    // 面板不再挂滤镜，这里找的是覆盖 ql-chrome / 阅读区的那个块
    const block = hoverNoneBlocks.find(
      (b) => b.includes("#quickLookModal .ql-chrome") || b.includes("#quickLookModal #qlReadingPane")
    );
    assert.ok(
      block,
      "应有覆盖 #quickLookModal .ql-chrome / #qlReadingPane 的 hover:none 块"
    );
    assert.ok(
      /opacity: 1 !important/.test(block),
      "hover:none 时必须强制 opacity: 1，否则手机上开屏就是一片灰"
    );
    assert.ok(
      /filter: none !important/.test(block),
      "hover:none 时必须去掉压暗滤镜"
    );
    // 遮罩全程保持原样（不刻意压黑），触屏更不该改
    assert.ok(
      !/#quickLookModal\.ql-backdrop/.test(block),
      "hover:none 时也不应改遮罩颜色（遮罩保持原样）"
    );
    // 弹窗壳必须恢复：否则手机上是一片黑
    assert.ok(
      /#quickLookModal \.ql-panel \{[^}]*background-color: #ffffff !important;/.test(block),
      "hover:none 时面板白底必须恢复"
    );
    assert.ok(
      /#quickLookModal \.ql-panel \{[^}]*box-shadow:[^}]*!important;/.test(block),
      "hover:none 时面板阴影必须恢复"
    );
    assert.ok(
      /#quickLookModal #qlReadingPane \{[^}]*display: block !important;/.test(block),
      "hover:none 时阅读区必须恢复常规布局"
    );
    assert.ok(
      /#quickLookModal #qlAnalysisContainer \{[^}]*display: block !important;/.test(block),
      "hover:none 时解析区必须恢复显示"
    );
  });

  await t.test("6. 减少动态效果不能把外壳淡出收成 0 秒", () => {
    const cssRules = html.replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks = [];
    let from = 0;
    for (;;) {
      const at = cssRules.indexOf("@media (prefers-reduced-motion: reduce)", from);
      if (at < 0) break;
      const open = cssRules.indexOf("{", at);
      let depth = 0;
      let end = open;
      for (let i = open; i < cssRules.length; i++) {
        if (cssRules[i] === "{") depth++;
        else if (cssRules[i] === "}") {
          depth--;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      blocks.push(cssRules.slice(at, end));
      from = end;
    }
    assert.ok(blocks.length > 0, "其他界面仍可尊重减少动态效果");
    for (const block of blocks) {
      assert.ok(
        !/#quickLookModal/.test(block),
        "减少动态效果不应关掉快速审题外壳的 1.2 秒过渡"
      );
    }
  });

  await t.test("7. JS 挂 pointerenter/pointerleave 到白色卡片并切 is-idle", () => {
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const mainScript = scriptMatches.reduce((best, item) => (item[1].length > best[1].length ? item : best))[1];

    assert.ok(
      mainScript.includes("function installQuickLookIdleHover"),
      "应定义 installQuickLookIdleHover"
    );
    const fnStart = mainScript.indexOf("const QL_CHROME_HIDE_DELAY_MS");
    const fnEnd = mainScript.indexOf("function openQuickLookModal", fnStart);
    assert.ok(fnStart > -1 && fnEnd > fnStart, "应找到 installQuickLookIdleHover 函数体");
    const fnBody = mainScript.slice(fnStart, fnEnd);

    assert.ok(
      /panel\.addEventListener\('pointerenter'/.test(fnBody),
      "应在白色卡片上挂 pointerenter"
    );
    assert.ok(
      /modal\.addEventListener\('pointerover'/.test(fnBody),
      "应在弹窗上辨认指针是否进入黑色遮罩"
    );
    assert.ok(
      fnBody.includes("isQuickLookBackdrop"),
      "只有进入黑色遮罩才开始隐藏"
    );
    assert.ok(
      !fnBody.includes("pointerout"),
      "在白底或题卡内部移动不能开始隐藏"
    );
    assert.ok(
      /classList\.toggle\('is-idle'/.test(fnBody),
      "应通过 classList 切换 is-idle（状态唯一真源 = DOM class）"
    );
    assert.ok(
      /setTimeout\(/.test(fnBody) && /2000/.test(fnBody),
      "鼠标移到黑色遮罩上后应等 2000 毫秒再隐藏"
    );
    assert.ok(
      /clearTimeout/.test(fnBody),
      "鼠标回到按钮上应取消尚未到期的隐藏"
    );
    assert.ok(
      fnBody.includes("button") && fnBody.includes(".ql-chrome"),
      "显示应认按钮和顶栏/底栏，题干上停留不把栏叫出来"
    );
    assert.ok(
      /panel\.addEventListener\('pointerover'/.test(fnBody),
      "从题干移到按钮时指针仍在卡片内，要用 pointerover 立刻显示"
    );
    assert.ok(
      fnBody.includes(".ql-panel"),
      "监听应挂在 .ql-panel 上（判定锚点不能是铺满视口的遮罩容器）"
    );
    assert.ok(
      fnBody.includes("pointerType") && fnBody.includes("mouse"),
      "只认鼠标指针：触摸的 enter/leave 语义不可靠"
    );
    assert.ok(
      fnBody.includes("classList.add('ql-idle-js')"),
      "挂上监听后应声明 JS 接管，让 :has() 兜底退出"
    );
  });

  await t.test("8. 打开与关闭都会清掉 is-idle（不残留压暗态）", () => {
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const mainScript = scriptMatches.reduce((best, item) => (item[1].length > best[1].length ? item : best))[1];

    const openStart = mainScript.indexOf("function openQuickLookModal");
    const openEnd = mainScript.indexOf("function closeQuickLookModal", openStart);
    const openBody = mainScript.slice(openStart, openEnd);
    assert.ok(
      openBody.includes("classList.remove('is-idle')"),
      "打开时应清掉 is-idle，保证首次显示是全亮"
    );
    assert.ok(
      openBody.includes("clearQuickLookChromeHideTimer()"),
      "打开时应取消上一次留下的 2 秒隐藏计时"
    );
    assert.ok(
      openBody.includes("installQuickLookIdleHover()"),
      "打开时应安装悬停监听"
    );
    const armAt = openBody.indexOf("installQuickLookIdleHover()");
    const showAt = openBody.indexOf("classList.remove('hidden')");
    assert.ok(
      armAt > -1 && showAt > armAt,
      "应先声明 JS 接管再显示弹窗，避免第一帧走 :has() 压暗"
    );

    const closeStart = mainScript.indexOf("function closeQuickLookModal");
    const closeEnd = mainScript.indexOf("function navQuickLook", closeStart);
    const closeBody = mainScript.slice(closeStart, closeEnd);
    assert.ok(
      closeBody.includes("classList.remove('is-idle')"),
      "关闭时应清掉 is-idle，否则下次打开会带着残态"
    );
    assert.ok(
      closeBody.includes("clearQuickLookChromeHideTimer()"),
      "关闭时应取消尚未到期的隐藏，避免关窗后计时还在走"
    );
  });

  await t.test("9. 切题不重置压暗态（指针位置没变，与解析显隐无关）", () => {
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const mainScript = scriptMatches.reduce((best, item) => (item[1].length > best[1].length ? item : best))[1];
    const navStart = mainScript.indexOf("function navQuickLook");
    const navEnd = mainScript.indexOf("function toggleQuickLookAnalysis", navStart);
    const navBody = mainScript.slice(navStart, navEnd);
    assert.ok(
      !navBody.includes("is-idle"),
      "切题不该动压暗态：压暗与指针位置有关，与解析显隐是两套独立机制"
    );
    assert.ok(
      navBody.includes("quickLookShowAnalysis = false"),
      "切题仍应重置答案与解析的显隐（原有行为不变）"
    );
  });

  await t.test("10. 主内联脚本仍能通过语法编译", () => {
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const mainScript = scriptMatches.reduce((best, item) => (item[1].length > best[1].length ? item : best))[1];
    assert.doesNotThrow(
      () => new vm.Script(mainScript),
      "eagle/index.html 主内联脚本应无语法错误"
    );
  });

  await t.test("11. 题干字号放大到 17px，解析 15px", () => {
    // 弹窗加宽到 1200px 后，15px 的题干在宽屏上偏小。
    assert.ok(
      /#quickLookModal \.ql-question-body \{[^}]*font-size: 17px;/.test(html),
      "题干字号应为 17px"
    );
    assert.ok(
      /#quickLookModal \.ql-sol-content \{[^}]*font-size: 15px;/.test(html),
      "解析区字号应为 15px（与题干拉开一级层次）"
    );
    // 行高保持不变：公式多的题靠行高呼吸，字号一加就容易挤成一坨
    assert.ok(
      /#quickLookModal \.ql-question-body \{[^}]*line-height: 1\.85;/.test(html),
      "题干行高应保持 1.85"
    );
  });
});
