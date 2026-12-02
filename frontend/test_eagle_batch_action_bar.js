"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const vm = require("node:vm");
const { eagleSource, functionRange } = require("./test_eagle_source");

const eagleHtml = eagleSource();

function extractBatchBarMarkup(source) {
  const start = source.indexOf('<div id="batchActionBar"');
  assert.ok(start >= 0, "页面必须包含 #batchActionBar");
  const end = source.indexOf("<!-- ================= 1. 空格快速审题模态框", start);
  assert.ok(end > start, "能定位 #batchActionBar 结束边界");
  return source.slice(start, end);
}

function makeFakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return !!force;
    },
  };
}

describe("Eagle 批量操作浮动底栏布局与交互", () => {
  it("1. 不再使用会被 50vw 压成竖排字的 rounded-full，且显式设置 max-content 与 nowrap", () => {
    const markup = extractBatchBarMarkup(eagleHtml);
    assert.match(markup, /id="batchActionBar"[^>]*class="batch-dock hidden"/);
    assert.ok(!/id="batchActionBar"[^>]*rounded-full/.test(markup), "浮动底栏不应再用 rounded-full 导致多行畸形胶囊");
    assert.match(
      eagleHtml,
      /#batchActionBar\.batch-dock\s*\{[^}]*width:\s*max-content;[^}]*max-width:\s*calc\(100vw - 24px\);/s,
      "必须显式声明 width: max-content 和 max-width: calc(100vw - 24px)"
    );
    assert.match(
      eagleHtml,
      /\.batch-dock-btn\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s,
      "批量操作按钮必须声明 white-space: nowrap 和 flex-shrink: 0 防止中文竖排折行"
    );
    assert.match(
      eagleHtml,
      /\.batch-dock-count\s*\{[^}]*white-space:\s*nowrap;/s,
      "勾选计数标签不能折行"
    );
  });

  it("2. 保留全部批量入口，高频置前、低频收入向上「更多」弹层，且按钮均具 type=button", () => {
    const markup = extractBatchBarMarkup(eagleHtml);
    const requiredHandlers = [
      "batchAddToBasket()",
      "batchExportPaper()",
      "batchOpenOneNote()",
      "batchAssignToFolder()",
      "batchToggleFavorite()",
      "toggleBatchMoreMenu(event)",
      "batchOcrUpgrade()",
      "batchBindVariantGroup()",
      "batchPublishToCommunity()",
      "confirmDeleteQuestions(Array.from(selectedQuestionIds))",
      "clearBatchSelection()",
    ];
    for (const handler of requiredHandlers) {
      assert.ok(markup.includes(handler), `批量操作底栏必须保留 ${handler}`);
    }

    const menuStart = markup.indexOf('id="batchMoreMenu"');
    assert.ok(menuStart > 0, "必须提供 #batchMoreMenu 向上弹层");
    const menuPart = markup.slice(menuStart);
    assert.ok(menuPart.includes("batchOcrUpgrade()"), "AI 转文字应收入更多弹层");
    assert.ok(menuPart.includes("batchBindVariantGroup()"), "互绑变式组应收入更多弹层");
    assert.ok(menuPart.includes("batchPublishToCommunity()"), "上传社区应收入更多弹层");

    const buttons = markup.match(/<button\b[^>]*>/g) || [];
    assert.ok(buttons.length >= 10, "批量栏应包含主操作、更多项、回收站与取消按钮");
    for (const tag of buttons) {
      assert.match(tag, /\btype="button"/, `按钮缺少 type="button"：${tag}`);
    }
    assert.ok(
      !/[🧺📓📁🖨🤖🔄☁🗑]/u.test(markup),
      "批量操作栏应统一使用矢量 SVG 图标，避免混杂系统 emoji"
    );
  });

  it("3. 「更多」弹层支持开关、视口防裁切、与取消勾选同步收起", () => {
    const closeRange = functionRange(eagleHtml, "closeBatchMoreMenu");
    const toggleRange = functionRange(eagleHtml, "toggleBatchMoreMenu");
    const positionRange = functionRange(eagleHtml, "positionBatchMoreMenu");
    const updateRange = functionRange(eagleHtml, "updateBatchActionBar");
    assert.ok([closeRange, toggleRange, positionRange, updateRange].every(range => range.start >= 0));
    const resizeBinding = eagleHtml.match(/window\.addEventListener\('resize', positionBatchMoreMenu\);/);
    assert.ok(resizeBinding, "窗口缩放时应重新定位展开的更多菜单");

    const code = [
      eagleHtml.slice(closeRange.start, closeRange.end),
      eagleHtml.slice(toggleRange.start, toggleRange.end),
      eagleHtml.slice(positionRange.start, positionRange.end),
      resizeBinding[0],
      eagleHtml.slice(updateRange.start, updateRange.end),
    ].join("\n");

    let focused = false;
    const attrs = { "aria-expanded": "false" };
    const bar = { classList: makeFakeClassList(["batch-dock", "hidden"]) };
    const badge = { innerText: "" };
    const btn = {
      setAttribute: (k, v) => { attrs[k] = String(v); },
      focus: () => { focused = true; },
    };
    let menuRect = { left: -18, right: 226 };
    let repositionOnResize;
    const menu = {
      classList: makeFakeClassList(["batch-dock-menu", "hidden"]),
      style: { translate: "" },
      getBoundingClientRect: () => {
        assert.equal(menu.style.translate, "", "测量前应移除上次定位的偏移");
        return menuRect;
      },
    };

    const selectedQuestionIds = new Set(["q1", "q2"]);
    const sandbox = {
      selectedQuestionIds,
      filteredQuestions: [{ id: "q1" }, { id: "q2" }, { id: "q3" }],
      syncSelectAllCountTip: () => {},
      window: {
        innerWidth: 420,
        addEventListener: (type, listener) => {
          assert.equal(type, "resize");
          repositionOnResize = listener;
        },
      },
      document: {
        getElementById: (id) => ({
          batchActionBar: bar,
          batchCountBadge: badge,
          batchMoreBtn: btn,
          batchMoreMenu: menu,
        }[id] || null),
      },
    };
    vm.runInNewContext(
      `${code}\nthis.closeBatchMoreMenu = closeBatchMoreMenu;\nthis.toggleBatchMoreMenu = toggleBatchMoreMenu;\nthis.updateBatchActionBar = updateBatchActionBar;`,
      sandbox
    );

    sandbox.updateBatchActionBar();
    assert.equal(bar.classList.contains("hidden"), false, "勾选 2 题时应显示批量操作条");
    assert.equal(badge.innerText, "已勾选 2 题");

    let stopped = false;
    sandbox.toggleBatchMoreMenu({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true);
    assert.equal(menu.classList.contains("hidden"), false, "点击更多应展开向上弹层");
    assert.equal(attrs["aria-expanded"], "true");
    assert.equal(menu.style.translate, "30px", "弹层越过左边界时应自动向右修正");

    sandbox.window.innerWidth = 320;
    menuRect = { left: -96, right: 148 };
    repositionOnResize();
    assert.equal(menu.style.translate, "108px", "展开后缩小窗口应重新修正左边界");
    sandbox.window.innerWidth = 1150;
    menuRect = { left: 599, right: 843 };
    repositionOnResize();
    assert.equal(menu.style.translate, "", "放宽窗口后应恢复菜单与按钮对齐");

    sandbox.closeBatchMoreMenu({ restoreFocus: true });
    assert.equal(menu.classList.contains("hidden"), true);
    assert.equal(attrs["aria-expanded"], "false");
    assert.equal(menu.style.translate, "");
    assert.equal(focused, true, "Esc 关闭时应恢复焦点到更多按钮");

    sandbox.toggleBatchMoreMenu();
    assert.equal(menu.classList.contains("hidden"), false);
    selectedQuestionIds.delete("q2");
    sandbox.updateBatchActionBar();
    assert.equal(bar.classList.contains("hidden"), true, "勾选少于 2 题时应隐藏批量操作条");
    assert.equal(menu.classList.contains("hidden"), true, "批量操作条隐藏时必须同步收起更多弹层");
  });
});
