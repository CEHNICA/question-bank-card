"use strict";

// 3.8.16 统一零选择录题窗口契约测试：
//   1. 录题弹窗不再让用户手选「本机提取 / 整页直出 / 推理录题」或勾选 MinerU；
//   2. 侧栏「上传资料」统一收口 PDF / Word / 多张照片，隐藏冗余的「普通上传」按钮；
//   3. 引擎/模型/中转站/调用上限折叠进「调整模型或高级设置」；
//   4. 首次发云端需显式确认，勾选「记住我的确认」后拖入资料自动直通录题。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");

test("index.html 移除了三选一录题单选框与前置 MinerU 勾选，并统一侧栏上传入口", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /name="intakeMode"/, "不应再让用户手动三选一录题模式");
  assert.doesNotMatch(html, /id="intakeMineru"/, "不应在上传前把 MinerU 开关甩给用户");
  assert.match(html, /id="intakeSummary"/);
  assert.match(html, /id="intakeRememberCloud"/);
  assert.match(html, /<details id="intakeAdvanced"[^>]*>[\s\S]*?id="intakeEngineFields"[\s\S]*?id="intakeBudget"/);
  assert.match(html, /id="dropZone"[\s\S]*?PDF \/ Word \/ 多张照片/);
  assert.match(html, /id="uploadClassic"[^>]*hidden/);
  assert.match(html, /id="intakeFile"[^>]*multiple/);
});

test("intake-agent.js 支持自动路由、记住云确认免点击以及多照片手递整页直出", () => {
  const agent = read("intake-agent.js");
  const app = read("app.js");
  assert.match(agent, /body\.mode = body\.action === "resume" \? info\.job\.mode : "auto"/);
  assert.match(agent, /const autoCloudKey = "qb-intake-auto-cloud"/);
  assert.match(agent, /mineruConfigured = Boolean\(result\.mineru\)/);
  assert.match(agent, /parse_mode", allowCloud && mineruConfigured \? "mineru" : "native"/);
  assert.match(agent, /window\.QBIntakeAgent\.openAndStart =/);
  assert.match(agent, /window\.QBIntakeAgent\.canAutoFast =/);
  assert.match(app, /window\.QBIntakeAgent\.canAutoFast\(\)/);
  assert.match(app, /window\.QBIntakeAgent\.openAndStart\(paper\.id\)/);
});

console.log("unified zero-choice intake UI checks: OK");
