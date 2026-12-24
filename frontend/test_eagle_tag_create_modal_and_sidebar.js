"use strict";
// 标签系统优化：自定义标签进入左侧标签树 + 新建标签使用自定义弹窗（不再调用浏览器 prompt）
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { describe, it } = require("node:test");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();

describe("自定义标签与新建标签弹窗", () => {
  it("左侧标签分区包含自定义分组，并汇总自定义标签计数", () => {
    assert.match(html, /id="tagCreateModal"/, "页面包含新建标签弹窗");
    assert.match(html, /id="tagCreateKindOptions"/, "弹窗提供标签类型选择");
    assert.match(html, /data-tag-kind="custom"/, "弹窗可选自定义类型");
    assert.match(html, /自定义标签可用于年份、考试、易错题等任意分类/, "弹窗说明自定义标签可用于年份等任意分类");

    const rootsFn = functionSource(html, "getFolderTreeRoots");
    assert.ok(rootsFn, "应能找到 getFolderTreeRoots");
    assert.match(rootsFn, /buildTagTreeNodes\('custom',\s*\{\s*includeEmpty:\s*true/, "左侧树构建自定义标签并包含空标签");
    assert.match(rootsFn, /id:\s*'group:custom'/, "标签分区包含自定义分组");
    assert.match(rootsFn, /customTagIds\.concat|concat\(methTagIds,\s*customTagIds\)/, "分区题数合计包含自定义标签");
  });

  it("新建入口统一走自定义弹窗，不再弹 window.prompt", () => {
    const treeFn = functionSource(html, "promptCreateTreeTag");
    const modalFn = functionSource(html, "promptCreateNewTagInModal");
    assert.ok(treeFn && modalFn);
    assert.match(treeFn, /openTagCreateModal\(/, "树内新建标签走弹窗");
    assert.match(modalFn, /openTagCreateModal\(/, "标签管理中心新建标签也走弹窗");
    assert.doesNotMatch(html, /window\.prompt\('新建标签类型/, "旧的原生类型 prompt 已移除");
    assert.doesNotMatch(html, /window\.prompt\('新标签名称/, "旧的原生名称 prompt 已移除");
    assert.match(html, /function openTagCreateModal\(/, "提供弹窗打开函数");
    assert.match(html, /function submitTagCreateModal\(/, "提供弹窗提交函数");
    assert.match(html, /parent_ids:\s*st\.parentId \? \[st\.parentId\] : \[\]/, "支持在父标签下新建子标签");
  });

  it("标签类型分组映射与中文名称覆盖三种类型", () => {
    const sandbox = {};
    vm.runInNewContext(
      ["tagKindLabel", "tagGroupIdForKind", "isTagGroupNodeId"].map((n) => functionSource(html, n)).join("\n") +
        "\nthis.tagKindLabel = tagKindLabel; this.tagGroupIdForKind = tagGroupIdForKind; this.isTagGroupNodeId = isTagGroupNodeId;",
      sandbox
    );
    assert.equal(sandbox.tagGroupIdForKind("knowledge"), "group:knowledge");
    assert.equal(sandbox.tagGroupIdForKind("method"), "group:method");
    assert.equal(sandbox.tagGroupIdForKind("custom"), "group:custom");
    assert.equal(sandbox.tagKindLabel("custom"), "自定义");
    assert.equal(sandbox.tagKindLabel("method"), "解题方法");
    assert.equal(sandbox.tagKindLabel("knowledge"), "知识点");
    assert.equal(sandbox.isTagGroupNodeId("group:custom"), true);
    assert.equal(sandbox.isTagGroupNodeId("section:tags"), false);
  });

  it("未使用的自定义标签不再被自动清理，且精确输入仍能命中", () => {
    assert.doesNotMatch(html, /scheduleUnusedCustomTagSweep\(\)/, "加载目录时不再自动清理未使用自定义标签");
    assert.doesNotMatch(html, /async function sweepUnusedCustomTags\(/, "移除自动清理逻辑");
    const suggest = functionSource(html, "computeTagSuggestions");
    assert.match(suggest, /tagIsUnusedCustom\(t\)[\s\S]{0,120}toLowerCase\(\) === q/, "精确输入未使用的自定义标签仍可命中");
  });

  it("弹窗提交自定义标签会走 create_tag、kind=custom，并展开左侧自定义分组", async () => {
    function fakeEl(extra) {
      const classes = new Set();
      return Object.assign({
        value: "",
        textContent: "",
        disabled: false,
        placeholder: "",
        className: "",
        dataset: {},
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          toggle: (x, force) => {
            if (force === undefined) {
              if (classes.has(x)) classes.delete(x);
              else classes.add(x);
            } else if (force) classes.add(x);
            else classes.delete(x);
          },
          contains: (x) => classes.has(x),
        },
        setAttribute: () => {},
        focus: () => {},
      }, extra || {});
    }
    const elements = {
      tagCreateModal: fakeEl(),
      tagCreateModalTitle: fakeEl(),
      tagCreateModalSubtitle: fakeEl(),
      tagCreateParentHint: fakeEl(),
      tagCreateKindField: fakeEl(),
      tagCreateNameInput: fakeEl(),
      tagCreateError: fakeEl(),
      tagCreateSubmitBtn: fakeEl(),
      tagCreateLevelField: fakeEl(),
    };
    let submitted = null;
    const sandbox = {
      document: {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
      },
      setTimeout: () => {},
      hideEagleContextMenu: () => {},
      showToast: () => {},
      writeExpandedFolderNodes: () => {},
      renderFolderTree: () => {},
      renderModalTags: () => {},
      mutateCatalogue: async (payload) => {
        submitted = payload;
        return true;
      },
      tagCatalogue: [],
      folderTreeState: { expanded: new Set() },
      modalTagGroupKind: "knowledge",
    };
    const names = [
      "tagKindLabel",
      "tagGroupIdForKind",
      "setTagCreateModalError",
      "syncTagCreateModalUi",
      "selectTagCreateKind",
      "toggleTagCreateLevel",
      "closeTagCreateModal",
      "openTagCreateModal",
      "submitTagCreateModal",
    ];
    vm.runInNewContext(
      names.map((n) => functionSource(html, n)).join("\n") +
        "\nconst tagCreateModalState = { open: false, parentId: '', kind: 'knowledge', levels: [], mode: 'tree', submitting: false };" +
        "\nconst folderTreeState = { expanded: new Set() };" +
        "\nlet modalTagGroupKind = 'knowledge';" +
        "\nthis.openTagCreateModal = openTagCreateModal; this.selectTagCreateKind = selectTagCreateKind;" +
        " this.submitTagCreateModal = submitTagCreateModal; this.tagCreateModalState = tagCreateModalState;" +
        " this.folderTreeState = folderTreeState;",
      sandbox
    );
    sandbox.openTagCreateModal({ kind: "knowledge", mode: "tree" });
    assert.equal(elements.tagCreateModal.classList.contains("hidden"), false);
    sandbox.selectTagCreateKind("custom");
    assert.equal(sandbox.tagCreateModalState.kind, "custom");
    sandbox.tagCreateModalState.levels = ["高中"];
    elements.tagCreateNameInput.value = "2024年";
    sandbox.tagCatalogue.push({ id: "k1", name: "2024年", kind: "knowledge", active: true });
    await sandbox.submitTagCreateModal();
    assert.equal(submitted, null, "全局同名（跨分组）时不应提交创建");
    assert.equal(elements.tagCreateModal.classList.contains("hidden"), false, "重名时保持弹窗打开");
    assert.match(elements.tagCreateError.textContent, /已有同名标签「2024年」/, "错误提示说明已有同名标签");
    assert.match(elements.tagCreateError.textContent, /知识点/, "错误提示说明已有标签所在分组");

    sandbox.tagCatalogue.splice(0, sandbox.tagCatalogue.length, { id: "c2", name: "YearTag", kind: "custom", active: true });
    elements.tagCreateNameInput.value = "yeartag";
    await sandbox.submitTagCreateModal();
    assert.equal(submitted, null, "忽略大小写也视为同名");
    assert.match(elements.tagCreateError.textContent, /自定义/, "提示已有自定义标签分组");

    sandbox.tagCatalogue.length = 0;
    elements.tagCreateNameInput.value = "2024年";
    await sandbox.submitTagCreateModal();
    assert.ok(submitted, "应提交 create_tag");
    assert.equal(submitted.action, "create_tag");
    assert.equal(submitted.kind, "custom");
    assert.equal(submitted.name, "2024年");
    assert.deepEqual(submitted.levels, ["高中"]);
    assert.equal(elements.tagCreateModal.classList.contains("hidden"), true, "成功后关闭弹窗");
    assert.equal(sandbox.folderTreeState.expanded.has("section:tags"), true);
    assert.equal(sandbox.folderTreeState.expanded.has("group:custom"), true, "新建自定义标签后展开自定义分组");
  });

  it("左侧栏拖宽手柄不会被 is-near-scrollbar 关掉命中区", () => {
    assert.doesNotMatch(
      html,
      /#leftFolderSidebar\.is-near-scrollbar\s+#sidebarResizeHandle\s*\{[^}]*pointer-events:\s*none/,
      "靠近左栏右边缘时不能禁用拖宽手柄"
    );
    assert.match(
      html,
      /#leftFolderSidebar\.is-near-scrollbar\s+#sidebarResizeHandle\s*\{[^}]*pointer-events:\s*auto/,
      "命中区始终可拖"
    );
    assert.match(html, /#sidebarResizeHandle\s*\{[\s\S]*?right:\s*-4px;[\s\S]*?width:\s*8px;/, "手柄跨在左右边界上并留有可抓宽度");
  });
});