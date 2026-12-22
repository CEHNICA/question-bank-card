"use strict";
// 左侧空状态别再堆说明文案；文件夹/考题属性悬浮统一走自定义气泡。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();
const tugThemeCss = fs.readFileSync(path.join(__dirname, "tug-theme.css"), "utf8");

describe("左侧空状态与全局悬浮气泡", () => {
  it("1. 智能文件夹/文件夹空态不再塞说明假节点", () => {
    assert.doesNotMatch(html, /组合筛选后点击 \+ 存为智能视图/);
    assert.doesNotMatch(html, /点击 \+ 新建文件夹或拖放题目至此/);
    assert.doesNotMatch(html, /点击 \+ 新建知识点标签/);
    assert.doesNotMatch(html, /点击 \+ 新建方法标签/);
    assert.match(html, /\/\/ 空着就空着：靠分区右侧 \+ 新建/);
    assert.match(html, /children: customSmartNodes/);
    assert.match(html, /children: folderChildren/);
    assert.match(html, /children: knowTags/);
    assert.match(html, /children: methTags/);
  });

  it("2. 目录树与考题属性用 data-tip，不用系统 title", () => {
    assert.match(html, /function setEagleTip\(/);
    assert.match(html, /function installEagleHoverTipDelegation\(/);
    assert.match(html, /installEagleHoverTipDelegation\(\)/);
    assert.match(html, /data-tip-title="\$\{tipTitle\}"/);
    assert.match(html, /whenTruncated:\s*true/);
    assert.match(html, /data-tip-when-truncated="1"/);
    assert.match(html, /function isEagleTipHostTruncated\(/);
    assert.match(html, /data-tip-title="核验证据"/);
    // 左树节点不再拼原生 title=
    assert.doesNotMatch(
      html,
      /const timeTip = node\.createdLabel\s*\?\s*` title="/
    );
  });

  it("3. 全局气泡是半透明毛玻璃，并把原生 title 收进来", () => {
    assert.match(html, /--eagle-tip-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.48\)/);
    assert.match(html, /backdrop-filter:\s*blur\(18px\)/);
    assert.match(html, /data-tip-native/);
    assert.match(html, /closest\('\[title\], \[data-tip-native\]'\)/);
    assert.match(html, /function shouldSkipRedundantNativeTip\(/);
  });

  it("4. 左栏截断文件夹名贴在侧栏右侧，不盖住下方文件夹", () => {
    assert.match(html, /is-tree-peek/);
    assert.match(html, /data-place="right"/);
    assert.match(html, /sideRect\.right \+ 8/);
    assert.match(html, /#folderTreeContainer, #leftFolderSidebar/);
  });

  // 2026-12-01：用户报「第 8 节『综合法』明明有省略号，却没有显示气泡」。
  // 根因是截断判据只看 scrollWidth：文字被省略号裁掉不足 1px 时，
  // Chromium 的 scrollWidth 会等于 clientWidth，判据说「没被挡」，气泡就被跳过。
  it("5. 截断判据必须量文字自己的排版宽度，不能只信 scrollWidth", () => {
    assert.match(html, /function isEagleTextClipped\(/);
    assert.match(html, /document\.createRange\(\)/);
    assert.match(html, /range\.selectNodeContents\(el\)/);
    // 新判据要真的接进 isEagleTipHostTruncated，不能只定义不用。
    const body = html.slice(html.indexOf("function isEagleTipHostTruncated("));
    assert.match(body.slice(0, body.indexOf("\n  }")), /isEagleTextClipped\(el\)/);
    // 旧的宽松判据可以留着当兜底，但不能是唯一的判据。
    assert.match(html, /textOverflow !== 'ellipsis'/, "只有省略号类元素才用量宽法，避免误判");
  });

  it("6. 章节/小节节点的气泡带路径（类型名没有下划线）", () => {
    assert.match(html, /'bookchapter'/);
    assert.match(html, /'booksection'/);
    assert.doesNotMatch(html, /node\.type === 'book_chapter'/);
    assert.doesNotMatch(html, /node\.type === 'book_section'/);
    // 「被挡住才弹」是用户定的规矩：章、节不能因为有路径就无条件弹。
    assert.match(html, /alwaysTipTypes = \['userfolder', 'paper', 'book', 'custom'\]/);
  });

  it("7. 左右栏比例一次性回到题有据默认（左 180 / 右 240）", () => {
    assert.match(html, /eagle_layout_reset_20261201/);
    assert.match(html, /localStorage\.removeItem\('eagle_sidebar_width_px'\)/);
    assert.match(html, /localStorage\.removeItem\('eagle_inspector_width_px'\)/);
    // 默认值本身不能动：左 180、右 240。
    assert.match(html, /const SIDEBAR_WIDTH_DEFAULT = 180;/);
    assert.match(html, /const INSPECTOR_WIDTH_DEFAULT = 240;/);
  });

  it("8. 窄侧栏顶部按钮不能互相覆盖：首页在默认宽度改为纯图标，右侧动作收紧", () => {
    assert.match(html, /class="[^"]*sidebar-head-actions[^"]*"/, "右侧动作组需要独立类名供容器查询压缩");
    assert.match(tugThemeCss, /container-name:\s*left-sidebar;/, "左侧栏应声明容器查询，随拖动宽度自适应");
    assert.match(tugThemeCss, /@container left-sidebar \(max-width: 231px\)/, "默认 180px 侧栏应命中紧凑布局");
    assert.match(
      tugThemeCss,
      /@container left-sidebar \(max-width: 231px\)[\s\S]*?#btnToggleTugHome \.tug-home-nav-label\s*\{\s*display:\s*none;/,
      "窄栏下首页文字应隐藏，避免搜索图标压到文字上"
    );
    assert.match(
      tugThemeCss,
      /@container left-sidebar \(max-width: 177px\)/,
      "极窄侧栏应有更紧一档的按钮尺寸"
    );
    assert.match(
      tugThemeCss,
      /@container left-sidebar \(min-width: 232px\)/,
      "侧栏拖宽后应恢复首页文字和常规按钮尺寸"
    );
  });
});
