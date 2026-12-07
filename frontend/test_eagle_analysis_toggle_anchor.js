"use strict";
// 题卡「查看解析 / 收起解析」按钮位置固定回归测试：
// 操作与标签栏（.qc-card-footer）必须位于展开解析区（#analysis_box_）上方，
// 使解析区在按钮下方展开/收起，点击后「收起解析」仍停留在原位。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const workbenchCss = fs.readFileSync(path.join(__dirname, "eagle", "workbench.css"), "utf8");

test("Eagle 题卡查看解析/收起解析按钮位置固定", async (t) => {
  await t.test("1. renderSingleQuestionCardHtml 将 .qc-card-footer 与 btn_analysis_ 放在 analysis_box_ 之前", () => {
    const cardFn = functionSource(html, "renderSingleQuestionCardHtml");
    assert.ok(cardFn, "应能找到 renderSingleQuestionCardHtml");

    const footerIdx = cardFn.indexOf('class="qc-card-footer');
    const btnIdx = cardFn.indexOf('id="btn_analysis_${q.id}"');
    const analysisBoxIdx = cardFn.indexOf('id="analysis_box_${q.id}"');

    assert.ok(footerIdx > -1, "题卡操作栏应带有 .qc-card-footer 类名");
    assert.ok(btnIdx > -1, "题卡应包含 btn_analysis_ 按钮");
    assert.ok(analysisBoxIdx > -1, "题卡应包含 analysis_box_ 容器");
    assert.ok(
      footerIdx < btnIdx && btnIdx < analysisBoxIdx,
      "操作栏与查看解析按钮必须位于 analysis_box_ 之前，防止展开解析时把按钮顶下去"
    );
    assert.match(
      cardFn,
      /id="btn_analysis_\$\{q\.id\}"[\s\S]{0,200}aria-expanded="\$\{isAnalysisExpanded \? 'true' : 'false'\}"/,
      "查看解析按钮应初始化 aria-expanded 状态"
    );
  });

  await t.test("2. workbench.css 使用 .qc-card-footer 而非 div:last-child 修饰操作栏", () => {
    assert.match(
      workbenchCss,
      /\.eagle-question-card\s*>\s*\.qc-card-footer\s*\{/,
      "workbench.css 应通过 .eagle-question-card > .qc-card-footer 设置操作栏分隔线与间距"
    );
    assert.doesNotMatch(
      workbenchCss,
      /\.eagle-question-card\s*>\s*div:last-child\s*\{/,
      "workbench.css 不得再使用 .eagle-question-card > div:last-child，以免误命中移到末尾的 analysis_box_"
    );
  });

  await t.test("3. toggleAnalysisInstant 仅切换 hidden、文案与 aria-expanded，不改按钮尺寸类", () => {
    const toggleSrc = functionSource(html, "toggleAnalysisInstant");
    assert.ok(toggleSrc, "应能找到 toggleAnalysisInstant");

    const boxClasses = new Set(["hidden"]);
    const btnAttrs = { "aria-expanded": "false" };
    const initialBtnClass =
      "px-2.5 py-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap text-xs";

    const boxEl = {
      dataset: {},
      classList: {
        contains: (cls) => boxClasses.has(cls),
        add: (cls) => boxClasses.add(cls),
        remove: (cls) => boxClasses.delete(cls),
      },
    };
    const btnEl = {
      innerText: "查看解析",
      className: initialBtnClass,
      setAttribute: (k, v) => {
        btnAttrs[k] = String(v);
      },
      getAttribute: (k) => btnAttrs[k],
    };

    const ctx = {
      expandedAnalysisQuestionIds: new Set(),
      questionsData: [{ id: "q1" }],
      triggerKaTeX: () => {},
      markQuestionIntentionallyViewed: () => {},
      eagleVirtualList: {
        cacheExpandedAnalysis: () => {},
        measureMountedCards: () => {},
      },
      document: {
        getElementById(id) {
          if (id === "analysis_box_q1") return boxEl;
          if (id === "btn_analysis_q1") return btnEl;
          return null;
        },
      },
    };

    vm.runInNewContext(toggleSrc, ctx);

    ctx.toggleAnalysisInstant("q1");
    assert.equal(boxClasses.has("hidden"), false, "展开后 analysis_box_ 应移除 hidden");
    assert.equal(btnEl.innerText, "收起解析", "展开后按钮文案应为 收起解析");
    assert.equal(btnAttrs["aria-expanded"], "true", "展开后 aria-expanded 应为 true");
    assert.equal(btnEl.className, initialBtnClass, "展开后不应改动按钮尺寸/样式类");

    ctx.toggleAnalysisInstant("q1");
    assert.equal(boxClasses.has("hidden"), true, "收起后 analysis_box_ 应恢复 hidden");
    assert.equal(btnEl.innerText, "查看解析", "收起后按钮文案应为 查看解析");
    assert.equal(btnAttrs["aria-expanded"], "false", "收起后 aria-expanded 应为 false");
    assert.equal(btnEl.className, initialBtnClass, "收起后不应改动按钮尺寸/样式类");
  });
});
