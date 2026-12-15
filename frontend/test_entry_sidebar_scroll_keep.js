const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

const sliceBetween = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `找不到 ${from}`);
  const end = text.indexOf(to, start);
  assert.ok(end > start, `找不到 ${to}`);
  return text.slice(start, end);
};

test("点左边那段试卷列表里的文件，左栏不回弹到顶部", () => {
  const js = read("app.js");
  const body = sliceBetween(js, "function renderPaperList()", "function placePaperContextMenu(");
  assert.ok(/list\.replaceChildren\(\)/.test(body), "列表仍是整块重建");
  const recordAt = body.indexOf("const prevScrollTop = scroller ? scroller.scrollTop : 0");
  const clearAt = body.indexOf("list.replaceChildren()");
  assert.ok(recordAt >= 0, "重建前必须记下原来的滚动位置");
  assert.ok(clearAt > recordAt, "先记后清：记位置的语句必须在 replaceChildren 之前");
  assert.ok(/scroller\.scrollTop = prevScrollTop/.test(body), "重建后必须把滚动位置还回去");
  assert.ok(/restoreListScroll\(\);\s*return;/.test(body), "空列表分支也不能提前 return 掉恢复逻辑");
  const tail = body.slice(body.indexOf("if (chapterNav && !mountedNav)"));
  assert.ok(
    /syncPaperMultiSelectVisuals\(\);[\s\S]{0,200}restoreListScroll\(\);/.test(tail),
    "正常分支末尾要还位置（章节树挂载会再改高度，所以放在最后）"
  );
});

test("轮询刷新试卷列表同样不打断左栏滚动", () => {
  const js = read("app.js");
  const loadFn = sliceBetween(js, "async function loadPapers()", "function listPollDelay(");
  assert.ok(/renderPaperList\(\)/.test(loadFn), "刷新仍通过 renderPaperList 重建");
  assert.ok(
    !/scroller\.scrollTop = prevScrollTop/.test(loadFn),
    "位置记忆已收进 renderPaperList，不要在调用方再复制一份"
  );
});
