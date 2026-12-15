const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");

test("打知识点浮层允许多击就地新建，不再要求先去标签管理", () => {
  assert.match(appJs, /目录里没有的名字，输入后回车就会当场新建并贴上/);
  assert.doesNotMatch(appJs, /目录里没有的名字先到「标签管理」新建/);
  assert.match(appJs, /intake-list-create/);
  assert.match(styles, /\.intake-list-create\s*\{/);
});

test("就地新建走的还是题库右栏那套 POST /api/library/tags 接口", () => {
  const anchor = appJs.indexOf("async function createIntakeTag");
  assert.ok(anchor > 0, "createIntakeTag 应该存在");
  const snippet = appJs.slice(anchor, anchor + 1400);
  assert.ok(snippet.includes('api("/api/library/tags"'), "走的是题库同一个目录接口");
  assert.match(snippet, /action: "create_tag"/);
  assert.match(snippet, /kind: "custom"/);
  assert.match(snippet, /error\?\.status !== 409/);
});

test("create_tag 的 request_id 必须是 UUID，后端会拿它做幂等键", () => {
  const anchor = appJs.indexOf("async function createIntakeTag");
  const snippet = appJs.slice(anchor, anchor + 1400);
  assert.match(snippet, /crypto\.randomUUID/);
  // 以前自拟的 intake-tag- 前缀串会被后端判成“缺少有效的操作编号”
  assert.doesNotMatch(snippet, /`intake-tag-\$\{Date\.now\(\)/);
});
