"use strict";

// Eagle 工作台的卡片墙（题库工作台）以前直接拿题号拼一句「第 N 题」。
//
// 同一本教材里题号从小节重新开始，「第 1 题」在书上有一百多处 —— 810 道题里
// 128 道都叫「第 1 题」，老师根本认不出是哪道题。全库只有一套说法
// （frontend/question-locator.js）：大标题说「这是第几题」（identityOf），
// 小字说「在书上第几页、哪一节」（positionOf）。页码是唯一的硬锚点。
//
// 回收站那一头：所有请求都得带 X-QB-Request 头，否则后端守卫一律 403 ——
// 「移入回收站」从来没成功过，面板里的东西自然永远是空。

const assert = require("node:assert/strict");
const vm = require("node:vm");

const L = require("./question-locator.js");
const { eagleSource, functionSource } = require("./test_eagle_source");
const js = eagleSource();

// ---- 1. Eagle 页必须走统一模块 ----
assert.match(js, /QBQuestionLocator/, "Eagle 页必须用统一定位模块 QBQuestionLocator");

// ---- 2. 两个 helper 的行为 ----
const identitySrc = functionSource(js, "questionIdentity");
const positionSrc = functionSource(js, "questionPosition");
assert.ok(identitySrc && positionSrc, "questionIdentity / questionPosition 必须存在");
const scope = { window: { QBQuestionLocator: L } };
vm.runInNewContext(`${identitySrc}\n${positionSrc}`, scope);
assert.equal(typeof scope.questionIdentity, "function");
assert.equal(typeof scope.questionPosition, "function");

// 卡头：这是第几题。教材里题号重号，靠它加上页码才认得出。
assert.equal(scope.questionIdentity({ number: 4 }), "第 4 题");
assert.equal(scope.questionIdentity({ number: null, section: "做一做" }), "做一做");
assert.equal(scope.questionIdentity({}), "栏目题");

// 卡上小字：书上第几页、哪一节。
assert.equal(scope.questionPosition({ number: 4, page: 103 }), "第 103 页");
assert.equal(scope.questionPosition({ number: 4, page: 103, section: "习题3.4" }), "第 103 页 · 习题3.4");
assert.equal(scope.questionPosition({ number: 4 }), "");

// 模块没加载时也不能白屏，给个说得过去的默认值。
const bare = { window: {} };
vm.runInNewContext(`${identitySrc}\n${positionSrc}`, bare);
assert.equal(bare.questionIdentity({ number: 4 }), "第 4 题");
assert.equal(bare.questionPosition({ number: 4 }), "");

// ---- 3. 列表转换必须带原卷题号与页码 ----
const convertBody = functionSource(js, "convertLibraryListItem");
assert.ok(convertBody, "convertLibraryListItem 必须能被切出来");
assert.match(convertBody, /number:\s*\(item\.number/, "必须把原卷题号原样带出来（列表序号不是题号）");
assert.match(convertBody, /page:\s*\(item\.page/, "必须带原卷页码");

// ---- 4. Eagle 页不许再自己拼「第 N 题」 ----
const direct = [...js.matchAll(/第 \$\{q\.questionNumber\} 题/g)];
assert.equal(
  direct.length,
  0,
  `Eagle 页里还有直接拼题号的地方：${direct
    .map((m) => js.slice(Math.max(0, m.index - 70), m.index + 20).replace(/\s+/g, " "))
    .join(" | ")}`
);

// ---- 5. 回收站请求必须带守卫头 ----
const TRASH_CALLS = [
  "/api/library/trash",
  "/api/library/withdraw-batch",
  "/api/library/restore-batch",
  "/api/library/purge-batch",
];
for (const url of TRASH_CALLS) {
  const index = js.indexOf(url);
  assert.ok(index > 0, `${url} 必须在 Eagle 页里被调用`);
  const around = js.slice(Math.max(0, index - 500), index + 500);
  assert.match(
    around,
    /X-QB-Request/,
    `${url} 的请求必须带 X-QB-Request 头，否则后端守卫一律 403（移入回收站从来没成功过）`
  );
}

// ---- 6. 回收站读失败不能装作是空的 ----
const trashBody = functionSource(js, "refreshLibraryTrash");
assert.ok(trashBody, "refreshLibraryTrash 必须存在");
assert.ok(
  !/catch \(e\) \{\s*\}/.test(trashBody),
  "回收站读失败不许静默吞掉 —— 静默失败时面板装作是空的，用户以为没删过东西"
);

// ---- 7. 下架试题不能把「没带 ok 字段的成功」当成失败 ----
const moveQBody = functionSource(js, "moveQuestionsToTrash");
assert.ok(moveQBody, "moveQuestionsToTrash 必须存在");
assert.match(
  moveQBody,
  /data\.ok\s*===\s*false/,
  "只把显式 ok:false 当失败；旧后端按 ids 成功时不带 ok，!data.ok 会误报「下架试题失败」"
);
assert.doesNotMatch(
  moveQBody,
  /!resp\.ok\s*\|\|\s*!data\.ok/,
  "不许再用 !data.ok —— 那正是「移入回收站失败：下架试题失败」的根因"
);

// ---- 8. 归档/恢复/彻底删除接口与批处理分片 ----
for (const pattern of [
  /\/api\/papers\/\$\{paperId\}\/archive[\s\S]{0,220}application\/json/,
  /\/api\/papers\/\$\{paperId\}\/restore[\s\S]{0,220}application\/json/,
  /\/api\/library\/\$\{pubId\}\/restore[\s\S]{0,220}application\/json/,
  /\/api\/library\/\$\{pubId\}\/purge[\s\S]{0,220}application\/json/,
]) {
  assert.match(js, pattern, `回收站单条操作请求 (${pattern}) 必须附带 application/json 头以避免 415`);
}
const movePaperFn = functionSource(js, "movePaperToTrash");
assert.ok(movePaperFn, "movePaperToTrash 必须存在");
assert.ok(
  movePaperFn.indexOf("/archive") < movePaperFn.indexOf("/api/library/withdraw-batch"),
  "删整份资料时应先校验归档，避免归档失败却已将试题孤立下架"
);

// Saving a new UUID must locate within current filters, or offer a single-question preview.
const savedLabelSrc = functionSource(js, "savedEagleFieldsLabel");
const savedRevealSrc = functionSource(js, "revealSavedEagleQuestion");
assert.ok(savedLabelSrc && savedRevealSrc, "savedEagleFieldsLabel / revealSavedEagleQuestion 必须存在");
const savedQ = { id: "new-version", questionType: "多选题" };
const savedFields = { B: { before: "$1$", after: "$2$" } };
const saveActions = [];
const view = {
  questionsData: [savedQ], serverSearchItems: [], filteredQuestions: [],
  recentEagleSave: null, recentEagleSaveTimer: 0, expandedAnalysisQuestionIds: new Set(),
  currentViewMode: "card", questionIdentity: () => "第 1 题",
  document: { getElementById: () => null },
  setTimeout: () => 1, clearTimeout() {},
  showToast: (...args) => saveActions.push(["toast", ...args]),
  openSavedEaglePreview: (q, fields) => saveActions.push(["preview", q, fields]),
  eagleVirtualList: { scrollToQuestionId: id => saveActions.push(["scroll", id]) }
};
vm.runInNewContext(savedLabelSrc + "\n" + savedRevealSrc, view);
assert.equal(view.revealSavedEagleQuestion(savedQ.id, savedFields), true);
assert.equal(saveActions.length, 1);
assert.equal(saveActions[0][1], "第 1 题 · 已更新选项 B（多选题）");
assert.equal(saveActions[0][3].label, "查看此题");
saveActions[0][3].run();
assert.deepEqual(saveActions.at(-1), ["preview", savedQ, savedFields]);
assert.deepEqual(view.filteredQuestions, []);
view.filteredQuestions = [savedQ];
const fakeCard = { focus: () => saveActions.push(["focus", savedQ.id]) };
view.document.getElementById = (id) => id === "qcard_new-version" ? fakeCard : null;
view.focusQuestion = (id) => saveActions.push(["select", id]);
view.paintEagleSavedFields = (card, fields) => {
  assert.equal(card, fakeCard);
  saveActions.push(["highlight", fields]);
  return fakeCard;
};
saveActions.length = 0;
assert.equal(view.revealSavedEagleQuestion(savedQ.id, savedFields), true);
assert.deepEqual(saveActions.map(([action]) => action), ["scroll", "select", "highlight", "focus", "toast"]);
assert.deepEqual(saveActions[2][1], savedFields);
