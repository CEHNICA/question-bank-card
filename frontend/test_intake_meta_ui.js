"use strict";
// #106 审核页「打知识点 / 评星」的静态守卫。
// 这些断言都是因为踩过一次才写的：接口齐了、按钮画出来了，但标签目录那一步
// 是用 GET 拉的，api() 默认只给非 GET 加 X-QB-Request，后端 _guard 于是 403，
// 浮层永远显示「标签目录读取失败」——功能看着在、一点就废。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");

test("#106 审核页打标签与评星：目录要能读、写入要带请求头", () => {
  // 1. 标签目录（GET）必须显式带 X-QB-Request，否则后端 _guard 返回 403。
  const row = appJs.match(/intakeTagCache\.inflight = api\(\s*"\/api\/library\/tags"(.*?)\)\s*\n/s);
  assert.ok(row, "找不到打知识点浮层读取标签目录的那次请求");
  assert.match(row[1], /X-QB-Request/, "标签目录是 GET，必须显式带 X-QB-Request");

  // 2. 保存元数据走 intake-meta，并且带请求头（改动类请求本来就该带）。
  assert.match(appJs, /\/intake-meta`/, "应当调用 /api/questions/<id>/intake-meta");
  const save = appJs.match(/function saveIntakeMeta[\s\S]{0,1200}?\n\s{2}\}/);
  assert.ok(save, "找不到 saveIntakeMeta");
  assert.match(save[0], /X-QB-Request|api\(/, "saveIntakeMeta 必须真的发请求");

  // 3. 星级只认数据库字段，不再读 localStorage 覆盖表。
  assert.doesNotMatch(appJs, /qb-difficulty-overrides/, "星级不许再回到 localStorage 双源");
});
