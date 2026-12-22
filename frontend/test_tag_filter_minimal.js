"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();

function makeElement(id) {
  return {
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
  };
}

function harness() {
  const ids = [
    "dropTagListContainer", "dropTagSearchInput", "dropTagAnd", "dropTagOr",
    "dropTagAllCount", "dropTagSelectedCount", "dropTagViewAll", "dropTagViewSelected",
    "dropTagAgeRow",
  ];
  const elements = new Map(ids.map(id => [id, makeElement(id)]));
  const ctx = {
    document: { getElementById: id => elements.get(id) || null },
    filterState: {
      selectedTagIds: ["t1"],
      excludedTagIds: ["t2"],
      tagLogic: "and",
      tagAgePreset: "older_30d",
    },
    tagCatalogue: [
      { id: "t1", name: "不会", count: 3, active: true, aliases: [], pinyin: "buhui", initials: "bh", search_keys: [] },
      { id: "t2", name: "函数", count: 5, active: true, aliases: [], pinyin: "hanshu", initials: "hs", search_keys: [] },
      { id: "t3", name: "数列", count: 0, active: true, aliases: [], pinyin: "shulie", initials: "sl", search_keys: [] },
    ],
    tagGroupsData: [{ id: "grp_source", name: "真题年份与省份", tags: [] }],
    matchTagByQuery: (tag, query) => {
      const q = String(query || "").trim().toLowerCase();
      return !q || [tag.name, tag.pinyin, tag.initials, ...(tag.search_keys || [])]
        .some(k => String(k || "").toLowerCase().includes(q));
    },
    escapeHtml: s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])),
    triggerKaTeX() {},
    updateFilterPillBadges() {},
    applyFilters() {},
    renderInlineActiveChips() {},
    renderTagAgeFilterRow() {},
  };
  const names = [
    "syncTagLogicButtons", "setTagLogic", "getTagFilterSourceTags", "tagPickerBoxMarkup",
    "syncTagPickerChrome", "updateTagFilterRow", "scheduleTagFilterApply", "renderTagFilterDropdownList",
    "handleTagFilterClick", "setTagFilterView", "clearTagFilters", "handleTagFilterContext",
  ];
  const code = "let tagFilterView = 'all';\nlet tagFilterApplyScheduled = false;\n" + names.map(name => functionSource(html, name)).join("\n");
  const fn = new vm.Script(code + "\nthis.__api = { renderTagFilterDropdownList, setTagFilterView, handleTagFilterClick, handleTagFilterContext, clearTagFilters, setTagLogic };");
  fn.runInNewContext(ctx);
  return { ctx, elements, api: ctx.__api };
}

test("极简标签筛选：平铺列表、搜索过滤、已选计数与空状态", () => {
  const { ctx, elements, api } = harness();
  api.renderTagFilterDropdownList();
  const list = elements.get("dropTagListContainer").innerHTML;
  assert.match(list, /data-tag-id="t1"/);
  assert.match(list, /data-tag-id="t2"/);
  assert.match(list, /data-tag-id="t3"/);
  assert.equal(list.includes("真题年份与省份"), false, "标签列表不再按旧分组标题拼装");
  assert.equal(elements.get("dropTagAllCount").textContent, "3");
  assert.equal(elements.get("dropTagSelectedCount").textContent, "2");
  assert.match(elements.get("dropTagViewAll").className, /is-active/);
  assert.equal(elements.get("dropTagAnd").getAttribute("aria-pressed"), "true");

  elements.get("dropTagSearchInput").value = "hs";
  api.renderTagFilterDropdownList();
  const searched = elements.get("dropTagListContainer").innerHTML;
  assert.match(searched, /data-tag-id="t2"/);
  assert.equal(searched.includes('data-tag-id="t1"'), false);
  assert.equal(searched.includes('data-tag-id="t3"'), false);

  elements.get("dropTagSearchInput").value = "不存在";
  api.renderTagFilterDropdownList();
  assert.match(elements.get("dropTagListContainer").innerHTML, /没有匹配/);
  void ctx;
});

test("极简标签筛选：左键选择、右键排除、已选视图与清除", () => {
  const { ctx, elements, api } = harness();
  api.renderTagFilterDropdownList();

  api.handleTagFilterClick("t3", { stopPropagation() {} });
  assert.deepEqual(ctx.filterState.selectedTagIds, ["t1", "t3"]);
  assert.deepEqual(ctx.filterState.excludedTagIds, ["t2"]);

  api.handleTagFilterContext("t1", { preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(ctx.filterState.selectedTagIds, ["t3"]);
  assert.deepEqual(ctx.filterState.excludedTagIds, ["t2", "t1"]);

  api.setTagFilterView("selected");
  const selectedList = elements.get("dropTagListContainer").innerHTML;
  assert.match(selectedList, /data-tag-id="t1"/);
  assert.match(selectedList, /data-tag-id="t2"/);
  assert.match(selectedList, /data-tag-id="t3"/);
  assert.equal(elements.get("dropTagSelectedCount").textContent, "3");
  assert.match(elements.get("dropTagViewSelected").className, /is-active/);

  api.setTagLogic("or");
  assert.equal(ctx.filterState.tagLogic, "or");
  assert.equal(elements.get("dropTagOr").getAttribute("aria-pressed"), "true");
  assert.equal(elements.get("dropTagAnd").getAttribute("aria-pressed"), "false");

  api.clearTagFilters();
  assert.equal(ctx.filterState.selectedTagIds.length, 0);
  assert.equal(ctx.filterState.excludedTagIds.length, 0);
  assert.equal(ctx.filterState.tagAgePreset, "");
  api.setTagFilterView("all");
  api.renderTagFilterDropdownList();
  assert.equal(elements.get("dropTagSelectedCount").textContent, "0");
});

test("点选标签只更新当前行，复选框立即变对号，题表筛选延后一帧", () => {
  const { ctx, elements, api } = harness();
  const rafQueue = [];
  let applyCalls = 0;
  ctx.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
  ctx.setTimeout = cb => { ctx.__timer = cb; return 1; };
  ctx.applyFilters = () => { applyCalls += 1; };
  api.renderTagFilterDropdownList();
  const beforeHtml = elements.get("dropTagListContainer").innerHTML;
  const box = { innerHTML: "" };
  const row = {
    className: "tag-picker-row",
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    querySelector(sel) { return sel === ".tag-picker-box" ? box : null; },
  };
  api.handleTagFilterClick("t3", { stopPropagation() {} }, row);
  assert.deepEqual(Array.from(ctx.filterState.selectedTagIds), ["t1", "t3"]);
  assert.match(row.className, /is-included/);
  assert.match(box.innerHTML, /<svg/);
  assert.equal(elements.get("dropTagListContainer").innerHTML, beforeHtml, "不重建整张标签列表");
  assert.equal(applyCalls, 0, "重筛题表延后到下一帧");
  assert.equal(rafQueue.length, 1);
  rafQueue.shift()();
  ctx.__timer();
  assert.equal(applyCalls, 1);
});

test("标签筛选弹层结构保持极简：搜索、逻辑图标、两栏列表与底部提示", () => {
  assert.match(html, /id="dropdownTag"[\s\S]*?id="dropTagSearchInput"[\s\S]*?id="dropTagAnd"[\s\S]*?id="dropTagOr"/);
  assert.match(html, /id="dropTagViewAll"[\s\S]*?id="dropTagViewSelected"/);
  assert.match(html, /选择[\s\S]*?左键[\s\S]*?排除[\s\S]*?右键[\s\S]*?关闭[\s\S]*?Esc/);
  assert.equal(html.includes("标签多维过滤"), false);
  assert.equal(html.includes('id="dropTagAgeRow"'), false);
});

test("标签筛选排序、无障碍提示、打标时长可见性与 Esc 关闭保障", () => {
  const { ctx, elements, api } = harness();
  const ageBar = makeElement("dropTagAgeActiveBar");
  ageBar.classList = {
    set: new Set(["hidden"]),
    add(c) { this.set.add(c); },
    remove(c) { this.set.delete(c); },
    contains(c) { return this.set.has(c); },
  };
  elements.set("dropTagAgeActiveBar", ageBar);
  ctx.tagAgePresetLabel = p => (p === "older_30d" ? "30 天前打标" : "");
  ctx.tagCatalogue = [
    { id: "zero", name: "零题预设", count: 0, active: true, aliases: [], pinyin: "ling", initials: "l", search_keys: [] },
    { id: "hot", name: "高频考点", count: 12, active: true, aliases: [], pinyin: "gaopin", initials: "gp", search_keys: [] },
    { id: "t1", name: "不会", count: 3, active: true, aliases: [], pinyin: "buhui", initials: "bh", search_keys: [] },
    { id: "t2", name: "函数", count: 5, active: true, aliases: [], pinyin: "hanshu", initials: "hs", search_keys: [] },
  ];

  api.renderTagFilterDropdownList();
  const listHtml = elements.get("dropTagListContainer").innerHTML;
  const order = [...listHtml.matchAll(/data-tag-id="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(order, ["t2", "t1", "hot", "zero"], "无搜索词时：已选/排除置顶并按题数降序，0 题预设标签沉底");
  assert.match(listHtml, /title="不会（左键选择 · 右键排除）"/);
  assert.match(listHtml, /aria-label="函数（已排除）"/);
  assert.equal(ageBar.classList.contains("hidden"), false, "激活打标时长筛选时在浮层内露出当前状态");
  assert.match(ageBar.innerHTML, /30 天前打标/);

  ctx.filterState.tagAgePreset = "";
  api.renderTagFilterDropdownList();
  assert.equal(ageBar.classList.contains("hidden"), true, "未激活打标时长时状态条保持隐藏");

  // 打开标签浮层时自动聚焦搜索框，且全局 Esc 优先关闭所有打开的下拉浮层
  assert.match(html, /if \(name === 'tag'\) \{\s*const tagSearch = document\.getElementById\('dropTagSearchInput'\);/);
  assert.match(html, /const openDropdowns = Array\.from\(document\.querySelectorAll\('\.dropdown-menu:not\(\.hidden\)'\)\);/);
});
