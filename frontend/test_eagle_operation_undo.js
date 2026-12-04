const vm = require("node:vm");
const assert = require("node:assert/strict");
const test = require("node:test");
const { eagleSource, functionSource } = require("./test_eagle_source");
test("撤销按时间取最近操作，恢复失败后只重试剩余题目", async () => {
  const entries = [], calls = [];
  const ctx = {
    folderOrganizeUndoStack: entries, commitFolderUndo: entry => entries.push(entry),
    postBatchIdsAction: async (_url, ids) => {
      calls.push([...ids]);
      return { skipped: calls.length === 1 ? [{ id: "b", reason: "稍后重试" }] : [] };
    },
    loadInitialLibraryData: async () => {}, refreshLibraryTrash: async () => {},
    showToast() {}, questionsData: [], reloadTagCatalogue: async () => {},
    renderRightInspector() {}, applyFilters() {}, renderFolderTree() {},
    eagleApiPost: async (url, data) => assert.deepEqual([url, data.operation_id], ["/api/library/tags/undo", "tag-op"]),
  };
  const source = eagleSource();
  vm.runInNewContext(["recordQuestionTrashUndo", "recordTagUndo", "undoLastFolderOrganizeAction", "undoServerAction"]
    .map(name => functionSource(source, name)).join("\n"), ctx);
  ctx.recordQuestionTrashUndo(["a", "b"]);
  ctx.recordTagUndo({ operation_id: "tag-op" }, ["a"]);
  assert.equal(await ctx.undoLastFolderOrganizeAction(), true);
  assert.equal(await ctx.undoLastFolderOrganizeAction(), false);
  assert.equal(entries.length, 1);
  assert.equal(await ctx.undoLastFolderOrganizeAction(), true);
  assert.deepEqual(calls, [["a", "b"], ["b"]]);
  assert.equal(entries.length, 0);
});
