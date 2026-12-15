const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

test("右栏打开时按题对一次题库链接，不用硬刷新才看得见", () => {
  const js = read("eagle/workbench.js");
  assert.match(js, /function syncInspectorLinksFromServer\(q, options\)/, "要有按题对齐链接的函数");
  assert.ok(js.includes("/api/library/${encodeURIComponent(key)}"), "要读单题详情拿 publication.links");
  assert.ok(js.includes("const links = Array.isArray(pub.links)"), "取返回体里的 publication.links");
  assert.ok(js.includes("syncInspectorLinksFromServer(curr);"), "渲染右栏时要触发一次对齐");
  assert.ok(js.includes("addEventListener('focus'"), "回到页面时再对一次，覆盖「在别处写入」的情况");
  assert.match(js, /const INSPECTOR_LINK_SYNC_TTL_MS = \d+/, "要节流，别每次渲染都打接口");
});

test("对齐同时带回名称/备注，且不得抢正在编辑的输入框", () => {
  const js = read("eagle/workbench.js");
  assert.ok(
    js.includes("const hasLocal = !!(local('url') || local('name') || local('note'));"),
    "本机有没同步上的值时本机优先"
  );
  assert.ok(
    js.includes("const typing = !!(active && /^(INPUT|TEXTAREA)$/.test(active.tagName));"),
    "正在输入时不覆盖"
  );
  assert.ok(js.includes("updateInspectorUrlActions();"), "填入链接后要同步按钮状态");
  assert.ok(js.includes("q.userName = pub.display_name;"), "题库里的名称要带回来");
  assert.ok(js.includes("if (metaChanged) renderRightInspector();"), "名称变了要重画右栏");
});
