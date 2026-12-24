"use strict";
// 联想打标：绿条落在哪一条就贴哪一条；没有题目再用的自建标签不进联想。
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { describe, it } = require("node:test");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();

// 按函数名取源码，不靠「下一个函数是谁」定位：脚本拆文件后邻居未必还挨着。
// 一次取多个时按给定顺序拼接，调用方只列出真正被用到的函数。
function extractFunctions(...names) {
  return names
    .map((name) => {
      const code = functionSource(html, name);
      assert.ok(code, "应能抽出 " + name);
      return code;
    })
    .join("\n");
}

describe("标签联想", () => {
  it("绿条优先于输入框里的原文", () => {
    const sandbox = {};
    vm.runInNewContext(
      extractFunctions("pickTagSuggestTarget") +
        "\nthis.pickTagSuggestTarget = pickTagSuggestTarget;",
      sandbox
    );
    const parallel = { id: "short", name: "平行" };
    const parallelogram = { id: "long", name: "平行四边形" };
    const picked = sandbox.pickTagSuggestTarget("平行", [parallel, parallelogram], 1);
    assert.equal(picked.kind, "match");
    assert.equal(picked.tag.id, "long");
    const exact = sandbox.pickTagSuggestTarget("平行", [parallel, parallelogram], -1);
    assert.equal(exact.tag.id, "short");
  });

  it("没有题目再用的自建标签不进入联想，知识点即使还没贴过也保留", () => {
    const sandbox = { questionsData: [] };
    vm.runInNewContext(
      extractFunctions("tagIsUnusedCustom") +
        "\nthis.tagIsUnusedCustom = tagIsUnusedCustom;",
      sandbox
    );
    assert.equal(sandbox.tagIsUnusedCustom({ id: "1", name: "平行", kind: "custom", count: 0 }), true);
    assert.equal(sandbox.tagIsUnusedCustom({ id: "2", name: "平行四边形", kind: "knowledge", count: 0 }), false);
    assert.equal(sandbox.tagIsUnusedCustom({ id: "1", name: "平行", kind: "custom", count: 2 }), false);
    sandbox.questionsData = [{ tags: [{ id: "1" }] }];
    assert.equal(sandbox.tagIsUnusedCustom({ id: "1", name: "平行", kind: "custom", count: 0 }), false);
  });

  it("没输入时不列出标签，输入后才按名字联想", () => {
    const sandbox = {
      questionsData: [],
      currentActiveQuestionId: null,
      selectedQuestionIds: new Set(),
      tagCatalogue: [
        { id: "1", name: "倍长中线", kind: "method", active: true, count: 0 },
        { id: "2", name: "比例尺与相似比", kind: "knowledge", active: true, count: 5, favorite: true },
        { id: "3", name: "向量", kind: "knowledge", active: true, count: 9 },
      ],
    };
    vm.runInNewContext(
      "const TAG_SUGGEST_MAX = 12;\n" +
        extractFunctions(
          "currentQuestionTagIds",
          "tagSearchKeys",
          "matchTagByQuery",
          "tagIsUnusedCustom",
          "computeTagSuggestions"
        ) +
        "\nthis.computeTagSuggestions = computeTagSuggestions;",
      sandbox
    );
    assert.equal(sandbox.computeTagSuggestions("").length, 0);
    assert.equal(sandbox.computeTagSuggestions("   ").length, 0);
    const typed = sandbox.computeTagSuggestions("比例");
    assert.equal(typed.length, 1);
    assert.equal(typed[0].id, "2");
    const exact = sandbox.computeTagSuggestions("向量");
    assert.equal(exact[0].id, "3");
    sandbox.questionsData = [{ id: "a", tags: [{ id: "2" }, { id: "3" }] }, { id: "b", tags: [{ id: "3" }] }];
    sandbox.selectedQuestionIds = new Set(["a", "b"]);
    assert.equal(sandbox.computeTagSuggestions("比例")[0]._alreadyApplied, false);
    assert.equal(sandbox.computeTagSuggestions("向量")[0]._alreadyApplied, true);
  });

  it("空输入框不展开「没有可用标签」", () => {
    const render = extractFunctions("renderTagSuggestDropdown");
    assert.doesNotMatch(render, /没有可用标签/);
    assert.match(render, /if \(!trimmed\)/);
    assert.match(render, /classList\.add\('hidden'\)/);
  });

  it("点下拉时按标签编号贴，看题右栏不放置顶，且不再自动清掉未使用自定义标签", () => {
    assert.match(html, /data-tag-id="/);
    assert.match(html, /pickTagSuggestTarget\(query, tagSuggestMatches, tagSuggestHighlight\)/);
    assert.doesNotMatch(html, /id="pinnedTagsSection"/);
    assert.doesNotMatch(html, />常用</);
    assert.doesNotMatch(html, /scheduleUnusedCustomTagSweep\(\)/, "新建但暂未贴题的自定义标签不能被自动删除");
  });

  it("精确输入已有但暂未贴题的自定义标签时仍能命中，不会引导重复新建", () => {
    const sandbox = {
      questionsData: [],
      currentActiveQuestionId: null,
      selectedQuestionIds: new Set(),
      tagCatalogue: [
        { id: "c1", name: "2024年", kind: "custom", active: true, count: 0 },
        { id: "k1", name: "2024年真题", kind: "knowledge", active: true, count: 0 },
      ],
    };
    vm.runInNewContext(
      "const TAG_SUGGEST_MAX = 12;\n" +
        extractFunctions(
          "currentQuestionTagIds",
          "tagSearchKeys",
          "matchTagByQuery",
          "tagIsUnusedCustom",
          "computeTagSuggestions"
        ) +
        "\nthis.computeTagSuggestions = computeTagSuggestions;",
      sandbox
    );
    const exact = sandbox.computeTagSuggestions("2024年");
    assert.equal(exact[0].id, "c1");
    assert.equal(exact[0].kind, "custom");
  });
});

describe("AI 建议失败提示", () => {
  function renderFailure(message) {
    const sandbox = {};
    vm.runInNewContext(extractFunctions("escapeHtml", "renderAiTagFailure"), sandbox);
    return sandbox.renderAiTagFailure(message);
  }

  it("已保存的 API 配置失败提示提供直达标签与答案的设置链接", () => {
    const render = renderFailure("标签与答案 API 尚未配置并通过显式测试，已暂停 API 生成；请打开“标签与答案”设置。可明确复用已配置的魔搭或 MiniMax。");
    assert.match(render, /标签与答案服务未就绪/);
    assert.match(render, /<a href="\/settings#ai"[^>]*>设置<\/a>/);
    assert.doesNotMatch(render, /可明确复用|is-error/);
    assert.match(extractFunctions("renderRightInspector"), /renderAiTagFailure\(suggestion\.message\)/);
  });

  it("普通失败仍可展开完整原因，且只按文本显示", () => {
    const detail = "请求超时，" + "请检查本地网络。".repeat(12) + "<script>fixture</script>";
    const render = renderFailure(detail);
    assert.match(render, /<details><summary>查看原因<\/summary>/);
    assert.ok(render.includes("请检查本地网络。".repeat(12)));
    assert.match(render, /&lt;script&gt;fixture&lt;\/script&gt;/);
    assert.doesNotMatch(render, /href=|<script>/);
  });

  it("建议真正失效时显示具体原因，且局部失效时不兜底强行贴标", () => {
    const inspector = extractFunctions("renderRightInspector");
    assert.match(inspector, /suggestion\.status === 'stale'[\s\S]{0,240}这批建议已失效：/);
    const acceptFn = extractFunctions("acceptAiTagSuggestion");
    assert.match(acceptFn, /body\.partial_stale \|\| body\.stale/);
  });
});
