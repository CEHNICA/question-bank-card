// 设置 → 数据备份与迁移：导出、合并、撤销这三件事，界面上必须说人话。
//
// 这里不测"按钮好不好看"，测的是三件要紧的事：
//   1. 合并之前一定先看一份"会发生什么"，看完再点合并；
//   2. 合并的话说得像人话：本机原有的题一道不删、两边的解析都留着；
//   3. 没选文件夹就不导出、没选备份包就不合并。
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "library-transfer.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");

// 最小 DOM：够跑这个文件，不引入整个测试框架。
function makeDom() {
  const make = (tag = "div") => {
    const node = {
      tagName: tag.toUpperCase(), children: [], attributes: {}, style: {}, dataset: {},
      listeners: {}, className: "", textContent: "", hidden: false, value: "", files: null,
      disabled: false, type: "", accept: "", hidden_: false,
      append(...items) { items.forEach((item) => node.children.push(item)); },
      replaceChildren(...items) { node.children = items; },
      addEventListener(name, fn) { (node.listeners[name] ||= []).push(fn); },
      click() { (node.listeners.click || []).forEach((fn) => fn()); },
      focus() { node.focused = true; },
      querySelectorAll() { return []; },
      setAttribute(name, value) { node.attributes[name] = value; },
      getAttribute(name) { return node.attributes[name]; },
      classList: { toggle() {}, add() {}, remove() {} },
    };
    node.classList.toggle = () => {};
    return node;
  };
  const nodes = new Map();
  const document = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, make()); return nodes.get(id); },
    createElement: make,
  };
  return { nodes, document, make };
}

function boot({ inspect = {}, merge = {}, records = { records: [] }, exportBody = {}, choose = { selected: true, directory: "D:/备份" },
  catalog = {
    papers: [{ id: "p-1", title: "高中数学思想导引", filename: "高中数学思想导引.pdf", questions: 512, publications: 500 }],
    folders: [{ id: "t-1", name: "函数与导数", kind: "knowledge", path_label: "知识点 · 函数与导数", questions: 48 }],
  },
  restorePoints = { items: [], max_count: 3, manual_count: 0, total_size: 0, current_db_size: 4 * 1024 * 1024 },
  restoreCreate = null,
  restoreConfig = null,
  restoreInspect = null,
  restoreRun = null,
  restoreDelete = null,
  upgradeBackups = { items: [], max_keep: 2, total_size: 0, current_db_size: 4 * 1024 * 1024 },
  upgradeBackupsClean = null,
} = {}) {
  const dom = makeDom();
  const calls = [];
  const context = vm.createContext({
    window: { location: { pathname: "/settings" } },
    document: dom.document,
    FormData: class { append() {} },
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (url === "/api/backup/papers") return { ok: true, json: async () => catalog };
      if (url === "/api/backup/choose-directory") return { ok: true, json: async () => choose };
      if (url === "/api/backup/export") return { ok: true, json: async () => exportBody };
      if (url === "/api/backup/inspect") return { ok: true, json: async () => inspect };
      if (url === "/api/backup/import") return { ok: true, json: async () => merge };
      if (url === "/api/backup/records" && options.method === "POST") return { ok: true, json: async () => ({ removed: { papers: 1, questions: 2, solutions: 3 } }) };
      if (url === "/api/backup/records") return { ok: true, json: async () => records };
      if (url === "/api/backup/restore-points" && options.method === "POST") return { ok: true, json: async () => (restoreCreate || restorePoints) };
      if (url === "/api/backup/restore-points") return { ok: true, json: async () => restorePoints };
      if (url === "/api/backup/restore-points/config") return { ok: true, json: async () => (restoreConfig || restorePoints) };
      if (url === "/api/backup/restore-points/inspect") return { ok: true, json: async () => (restoreInspect || {}) };
      if (url === "/api/backup/restore-points/restore") return { ok: true, json: async () => (restoreRun || restorePoints) };
      if (url === "/api/backup/restore-points/delete") return { ok: true, json: async () => (restoreDelete || restorePoints) };
      if (url === "/api/backup/upgrade-backups") return { ok: true, json: async () => upgradeBackups };
      if (url === "/api/backup/upgrade-backups/clean") return { ok: true, json: async () => (upgradeBackupsClean || upgradeBackups) };
      return { ok: false, json: async () => ({ error: "不该到这里" }) };
    },
    setTimeout, clearTimeout, console,
  });
  vm.runInContext(source, context);
  return { dom, calls, window: context.window };
}

const find = (node, label) => {
  if (!node) return null;
  if ((node.textContent || "") === label) return node;
  for (const child of node.children || []) { const hit = find(child, label); if (hit) return hit; }
  return null;
};
const text = (node) => {
  const parts = [node.textContent || ""];
  (node.children || []).forEach((child) => parts.push(text(child)));
  return parts.join(" ");
};

async function main() {
// 1. 界面挂在设置里，而且有一节是"数据备份与迁移"。
assert.match(html, /data-settings-tab="settingsTransfer"[^>]*>数据备份与迁移</, "设置里要有一节专管备份和迁移");
assert.match(html, /id="transferSettingsMount"/, "这一节要有挂载点");
assert.match(html, /<script src="\/static\/library-transfer\.js" defer><\/script>/, "要加载这一节的脚本");

// 2. 没选文件夹就不导出 —— 别把备份丢到不知道哪儿去。
{
  const { dom, calls, window } = boot();
  window.LibraryTransfer.mount(dom.nodes.get("transferSettingsMount") || dom.document.getElementById("transferSettingsMount"));
  const exportBox = dom.document.getElementById("transferExport");
  const run = find(exportBox, "导出备份");
  assert.ok(run, "要有导出按钮");
  await run.listeners.click[0]();
  assert.equal(calls.filter((call) => call.url === "/api/backup/export").length, 0, "没选文件夹时不能导出");
  assert.match(dom.document.getElementById("transferStatusexport").textContent, /先选一个文件夹/);
}

// 3. 选了文件夹 → 导出，并且说清楚导出了什么。
{
  const { dom, calls, window } = boot({ exportBody: { name: "题有据备份-1.zip", file: "D:/备份/题有据备份-1.zip", size: 12 * 1024 * 1024, papers: 8, questions: 898, tags: 302, publications: 869 } });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  const exportBox = dom.document.getElementById("transferExport");
  const pick = find(exportBox, "选择文件夹");
  await pick.listeners.click[0]();
  // 选完文件夹界面会重画，按钮是新的。
  const run = find(dom.document.getElementById("transferExport"), "导出备份");
  assert.ok(run, "重新画过之后也要能找到导出按钮");
  await run.listeners.click[0]();
  assert.equal(calls.filter((call) => call.url === "/api/backup/export").length, 1, "选好文件夹就该导出");
  const status = dom.document.getElementById("transferStatusexport").textContent;
  assert.match(status, /8 套卷子/);
  assert.match(status, /898 道题/);
  assert.match(status, /D:\/备份/);
}

// 4. 选了备份包 → 先给一张"会发生什么"的卡片，合并按钮这时候才出现。
{
  const { dom, calls, window } = boot({
    inspect: { papers: 8, questions: 898, tags: 302, publications: 869, created_at: "2026-10-22T09:00:00Z", machine: "办公室电脑", app_version: "1.25.98",
      report: { "新增卷子": 1, "新增题目": 20, "补上答案": 3, "两边都有保留本机": 5, "两版解析都留着": 2, "题号一样内容不同": 1, "新增标签": 4, "多贴的标签": 6 } },
  });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  const mergeBox = dom.document.getElementById("transferMerge");
  const label = find(mergeBox, "选择备份包");
  const input = label.children.find((child) => child.type === "file");
  input.files = [{ name: "题有据备份-1.zip", size: 1024 }];
  await input.listeners.change[0]();
  assert.equal(calls.filter((call) => call.url === "/api/backup/inspect").length, 1, "选包就该先看一眼");
  assert.equal(calls.filter((call) => call.url === "/api/backup/import").length, 0, "看一眼不能就合并");
  const preview = dom.document.getElementById("transferPreview");
  const summary = text(preview);
  assert.match(summary, /新增 1 套卷子/, "要说清会多进来什么");
  assert.match(summary, /给本机 3 道题补上答案或解析/);
  assert.match(summary, /5 道题两边都有，保留本机的/);
  assert.match(summary, /2 道题两边都有解析，两个版本都留着/);
  assert.match(summary, /本机原有的题一道不删/);
  assert.match(summary, /办公室电脑/, "要说清这份备份来自哪台电脑");
  const go = find(preview, "合并进来");
  assert.ok(go, "看完预览才给合并按钮");
}

// 5. 合并完要说人话，而且说清本机没被动过。
{
  const { dom, window } = boot({
    inspect: { papers: 1, questions: 10, tags: 0, publications: 0, report: {} },
    merge: { report: { "新增卷子": 1, "新增题目": 20, "补上答案": 3, "两版解析都留着": 2, "题号一样内容不同": 1, "新增标签": 4, "多贴的标签": 6 }, record: { id: "1" } },
  });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  const mergeBox = dom.document.getElementById("transferMerge");
  const label = find(mergeBox, "选择备份包");
  const input = label.children.find((child) => child.type === "file");
  input.files = [{ name: "b.zip", size: 10 }];
  await input.listeners.change[0]();
  const preview = dom.document.getElementById("transferPreview");
  const go = find(preview, "合并进来");
  await go.listeners.click[0]();
  const status = dom.document.getElementById("transferStatusmerge").textContent;
  assert.match(status, /合并完成/);
  assert.match(status, /新增 1 套卷子/);
  assert.match(status, /两个版本都留着/);
  assert.match(status, /本机原有的题一道没删/);
}

// 6. 合并记录能撤销。
{
  const { dom, window } = boot({ records: { records: [{ id: "1", created_at: "2026-10-22T09:00:00Z", papers: 1, questions: 20, solutions: 2, tags: 4 }] } });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const records = dom.document.getElementById("transferRecords");
  const undo = find(records, "撤销最近一次合并");
  assert.ok(undo, "合并过就要能撤销");
  await undo.listeners.click[0]();
  assert.match(dom.document.getElementById("transferStatusrecords").textContent, /已撤销/);
}

// 7. 1.26.16：导入记录的时间写成人话 —— "3 天前 · 10 月 20 日 09:00"，
// 而不是机器时间戳。合并记录往往是几天前的事，"几天前"才管用。
{
  const threeDaysAgo = new Date(Date.now() - 3 * 86400_000).toISOString();
  const { dom, window } = boot({ records: { records: [{ id: "1", created_at: threeDaysAgo, papers: 1, questions: 20, solutions: 2, tags: 4 }] } });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const records = dom.document.getElementById("transferRecords");
  const summary = text(records);
  assert.match(summary, /前 · |今天 |昨天 /, "导入记录写成人话：今天／昨天／几天前");
  assert.doesNotMatch(summary, /\d{4}\/\d{1,2}\/\d{1,2}\s+\d{2}:\d{2}:\d{2}/, "不再出现机器时间戳");
}

// 8. 1.26.16：这一区不再自带一句引导 —— 页头统一给每个区一句。
{
  const { dom, window } = boot();
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const summary = text(dom.document.getElementById("transferSettingsMount"));
  assert.doesNotMatch(summary, /备份不联网，也不上传/, "页头已经说了这一区，区内不再重复");
}

// 9. 已移除「本机自动备份」区块，只保留手动「导出备份」「从备份合并」「导入记录」。
{
  const { dom, calls, window } = boot();
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const whole = text(dom.document.getElementById("transferSettingsMount"));
  assert.doesNotMatch(whole, /本机自动备份|每天自动打一份备份|现在备份一次/, "界面不再展示自动备份区块");
  assert.match(whole, /导出备份/, "保留手动导出备份");
  assert.match(whole, /从备份合并/, "保留从备份合并");
  assert.match(whole, /导入记录/, "保留导入记录");
  assert.equal(calls.filter((call) => call.url.startsWith("/api/backup/auto")).length, 0, "不再请求自动备份接口");
}

// 10. 按卷/按书导出与按目录文件夹导出，以及预览显示书名/文件夹名。
{
  const { dom, calls, window } = boot({
    exportBody: { name: "题有据题包-高中数学思想导引-1.zip", file: "D:/备份/题有据题包-高中数学思想导引-1.zip", size: 8 * 1024 * 1024, papers: 1, questions: 512, paper_names: ["高中数学思想导引"] },
  });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  const exportBox = dom.document.getElementById("transferExport");
  await find(exportBox, "只选几套卷子或书").listeners.click[0]();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(calls.some((call) => call.url === "/api/backup/papers"), "切到选卷模式就应读取卷子清单");
  const paperOption = find(dom.document.getElementById("transferExport"), "高中数学思想导引");
  assert.ok(paperOption, "列表里应显示书名");
  const pickerList = dom.document.getElementById("transferExport").children.find((child) => child.className === "transfer-paper-list");
  const checkbox = pickerList.children[0].children[0];
  checkbox.checked = true;
  await checkbox.listeners.change[0]();
  await find(dom.document.getElementById("transferExport"), "选择文件夹").listeners.click[0]();
  await find(dom.document.getElementById("transferExport"), "导出备份").listeners.click[0]();
  const exportCall = calls.find((call) => call.url === "/api/backup/export");
  assert.deepEqual(JSON.parse(exportCall.options.body), { directory: "D:/备份", paper_ids: ["p-1"] });
  assert.match(dom.document.getElementById("transferStatusexport").textContent, /高中数学思想导引/);
}

{
  const { dom, calls, window } = boot({
    exportBody: { name: "题有据题包-函数与导数-1.zip", file: "D:/备份/题有据题包-函数与导数-1.zip", size: 2 * 1024 * 1024, papers: 2, questions: 48, folder_names: ["函数与导数"] },
    inspect: {
      papers: 2, questions: 48, tags: 5, publications: 48,
      paper_items: [{ title: "高中数学思想导引", filename: "高中数学思想导引.pdf", questions: 48 }],
      folder_items: [{ name: "函数与导数", kind: "knowledge" }],
      report: { "新增卷子": 1, "新增题目": 48 },
    },
    records: { records: [{ id: "1", created_at: "2026-10-22T09:00:00Z", papers: 1, questions: 48, folder_names: ["函数与导数"] }] },
  });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await find(dom.document.getElementById("transferExport"), "只选目录文件夹").listeners.click[0]();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const folderRow = find(dom.document.getElementById("transferExport"), "知识点 · 函数与导数");
  assert.ok(folderRow, "目录列表里应显示文件夹路径");
  const pickerList = dom.document.getElementById("transferExport").children.find((child) => child.className === "transfer-paper-list");
  const checkbox = pickerList.children[0].children[0];
  checkbox.checked = true;
  await checkbox.listeners.change[0]();
  await find(dom.document.getElementById("transferExport"), "选择文件夹").listeners.click[0]();
  await find(dom.document.getElementById("transferExport"), "导出备份").listeners.click[0]();
  const exportCall = calls.find((call) => call.url === "/api/backup/export");
  assert.deepEqual(JSON.parse(exportCall.options.body), { directory: "D:/备份", tag_ids: ["t-1"] });
  assert.match(dom.document.getElementById("transferStatusexport").textContent, /函数与导数/);

  const label = find(dom.document.getElementById("transferMerge"), "选择备份包");
  const input = label.children.find((child) => child.type === "file");
  input.files = [{ name: "bundle.zip", size: 1024 }];
  await input.listeners.change[0]();
  const previewText = text(dom.document.getElementById("transferPreview"));
  assert.match(previewText, /包含文件夹：「函数与导数」/);
  assert.match(previewText, /包含：《高中数学思想导引》（48 道题）/);
  assert.match(text(dom.document.getElementById("transferRecords")), /「函数与导数」/);
}

// 11. 本机轻量还原点：手动创建、上限调整、恢复前核对再确认恢复、两步删除。
{
  const pt1 = {
    id: "rp-20261207-091500-a1b2c3",
    label: "高三一轮整理前",
    kind: "manual",
    created_at: new Date().toISOString(),
    app_version: "3.3.1",
    size: 4 * 1024 * 1024,
    counts: { papers: 10, questions: 420, publications: 400, tags: 85 },
  };
  const { dom, calls, window } = boot({
    restorePoints: { items: [], max_count: 3, manual_count: 0, total_size: 0, current_db_size: 4 * 1024 * 1024 },
    restoreCreate: { point: pt1, pruned: 0, items: [pt1], max_count: 3, manual_count: 1, total_size: pt1.size, current_db_size: pt1.size },
    restoreConfig: { pruned: 0, items: [pt1], max_count: 1, manual_count: 1, total_size: pt1.size, current_db_size: pt1.size },
    restoreInspect: {
      point: pt1,
      current_counts: { papers: 11, questions: 450, publications: 420, tags: 90 },
      schema_compatible: true,
      incompatible_reason: "",
    },
    restoreRun: {
      restored: pt1,
      safety_point: { ...pt1, id: "rp-20261207-092000-ffffff", label: "恢复前自动留档", kind: "pre_restore" },
      counts: pt1.counts,
      items: [{ ...pt1, id: "rp-20261207-092000-ffffff", label: "恢复前自动留档", kind: "pre_restore" }, pt1],
      max_count: 1,
      manual_count: 1,
      total_size: pt1.size * 2,
      current_db_size: pt1.size,
    },
    restoreDelete: { deleted: pt1.id, freed_bytes: pt1.size, items: [], max_count: 1, manual_count: 0, total_size: 0, current_db_size: pt1.size },
  });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const rpBox = dom.document.getElementById("transferRestorePoints");
  assert.match(text(dom.document.getElementById("transferSettingsMount")), /本机还原点/, "应显示本机还原点区块");
  const createRow = rpBox.children.find((child) => child.className === "transfer-rp-create");
  const labelInput = createRow.children.find((child) => child.tagName === "INPUT");
  labelInput.value = "高三一轮整理前";
  labelInput.listeners.input[0]();
  await find(rpBox, "创建还原点").listeners.click[0]();
  const createCall = calls.find((call) => call.url === "/api/backup/restore-points" && call.options.method === "POST");
  assert.deepEqual(JSON.parse(createCall.options.body), { label: "高三一轮整理前" });
  assert.match(dom.document.getElementById("transferStatusrestore").textContent, /已创建还原点「高三一轮整理前」/);

  // 调整保留上限为 1 份
  await find(dom.document.getElementById("transferRestorePoints"), "最多 1 份").listeners.click[0]();
  const cfgCall = calls.find((call) => call.url === "/api/backup/restore-points/config");
  assert.deepEqual(JSON.parse(cfgCall.options.body), { max_count: 1 });
  assert.match(dom.document.getElementById("transferStatusrestore").textContent, /最多保留 1 份/);

  // 点击恢复到此点 → 先核对，不直接恢复
  await find(dom.document.getElementById("transferRestorePoints"), "恢复到此点").listeners.click[0]();
  assert.equal(calls.filter((call) => call.url === "/api/backup/restore-points/inspect").length, 1);
  assert.equal(calls.filter((call) => call.url === "/api/backup/restore-points/restore").length, 0);
  const rpPreview = dom.document.getElementById("transferRestorePreview");
  const rpPreviewText = text(rpPreview);
  assert.match(rpPreviewText, /恢复前请核对/);
  assert.match(rpPreviewText, /恢复前自动留档/);
  const confirmRestoreBtn = find(rpPreview, "恢复这个还原点");
  assert.ok(confirmRestoreBtn, "确认按钮应以「恢复」开头并与界面桥人工门禁一致");

  // 确认恢复
  await confirmRestoreBtn.listeners.click[0]();
  assert.equal(calls.filter((call) => call.url === "/api/backup/restore-points/restore").length, 1);
  assert.match(dom.document.getElementById("transferStatusrestore").textContent, /已恢复到「高三一轮整理前」/);

  // 两步删除
  const delBtn = find(dom.document.getElementById("transferRestorePoints"), "删除");
  await delBtn.listeners.click[0]();
  const confirmDel = find(dom.document.getElementById("transferRestorePoints"), "删除此还原点");
  assert.ok(confirmDel, "删除应先二次确认且按钮以「删除」开头");
  await confirmDel.listeners.click[0]();
  assert.equal(calls.filter((call) => call.url === "/api/backup/restore-points/delete").length, 1);
  assert.match(dom.document.getElementById("transferStatusrestore").textContent, /已删除还原点/);
}

// 12. 更新与迁移自动备份：展示份数/占用/时间，并能一键清理旧备份（只保留最新 1 份）。
{
  const now = new Date();
  const newer = { name: "pre-migrate-20261223-120000-abcdef12.sqlite3", kind: "migrate", size: 12 * 1024 * 1024, created_at: now.toISOString() };
  const older = { name: "before-update-20261220-080000.sqlite3", kind: "update", size: 10 * 1024 * 1024, created_at: new Date(now.getTime() - 3 * 86400_000).toISOString() };
  const upgradeBackups = { items: [newer, older], count: 2, max_keep: 2, total_size: newer.size + older.size, current_db_size: 12 * 1024 * 1024 };
  const upgradeBackupsClean = { items: [newer], count: 1, max_keep: 2, total_size: newer.size, current_db_size: 12 * 1024 * 1024, cleaned: 1, freed_bytes: older.size };
  const { dom, calls, window } = boot({ upgradeBackups, upgradeBackupsClean });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const whole = text(dom.document.getElementById("transferSettingsMount"));
  assert.match(whole, /更新与迁移备份/, "应显示更新与迁移备份区块");
  const backupBox = dom.document.getElementById("transferUpgradeBackups");
  const backupText = text(backupBox);
  assert.match(backupText, /已保留 2 \/ 2 份更新与迁移备份/, "应说明份数与共用上限");
  assert.match(backupText, /更新前自动备份/);
  assert.match(backupText, /迁移前自动备份/);
  assert.match(backupText, /12\.0 MB/);
  assert.equal(calls.filter((call) => call.url === "/api/backup/upgrade-backups").length, 1);
  const clean = find(backupBox, "清理旧备份（保留最新 1 份）");
  assert.ok(clean, "超过 1 份时应能清理旧备份");
  await clean.listeners.click[0]();
  const cleanCall = calls.find((call) => call.url === "/api/backup/upgrade-backups/clean");
  assert.ok(cleanCall, "应调用清理接口");
  assert.equal(cleanCall.options.method, "POST");
  assert.equal(cleanCall.options.headers["X-QB-Request"], "1");
  assert.match(dom.document.getElementById("transferStatusauto").textContent, /已清理 1 份旧备份，释放 10\.0 MB/);
  assert.equal(find(dom.document.getElementById("transferUpgradeBackups"), "清理旧备份（保留最新 1 份）"), null, "只剩 1 份时不再显示清理按钮");
}
{
  const { dom, window } = boot({ upgradeBackups: { items: [], count: 0, max_keep: 2, total_size: 0, current_db_size: 12 * 1024 * 1024 } });
  window.LibraryTransfer.mount(dom.document.getElementById("transferSettingsMount"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(text(dom.document.getElementById("transferUpgradeBackups")), /还没有更新或迁移备份/);
  assert.equal(find(dom.document.getElementById("transferUpgradeBackups"), "清理旧备份（保留最新 1 份）"), null);
}

console.log("设置 → 数据备份与迁移：所有断言通过");
}
main();



