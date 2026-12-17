"use strict";

// 录题卡住时的界面反馈：停滞提示、文字模型提醒、空状态出口、诊断信息。
// 背景：网友截图里原卷停在「正在生成中」、下方写着「可点击下方按钮」却没有按钮，
// 题卡区也只说「题卡还没生成」—— 人只能怀疑自己 API 配错了。这里把这几处钉死。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const Feedback = require("./intake-feedback.js");
const SplitCanvas = require("./intake-split-canvas.js");
const App = require("./app.js");
const { node, el } = require("./credential-test-dom.js");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
const NOW = Date.parse("2026-12-17T10:00:00+08:00");
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();

test("停滞提示：只有排队/运行中超过阈值才出现，并说清楚在等什么", () => {
  assert.equal(Feedback.stallNote({ state: "running", updated_at: ago(89) }, NOW), "");
  const running = Feedback.stallNote({ state: "running", updated_at: ago(95) }, NOW);
  assert.match(running, /没有新的进度更新/);
  assert.match(running, /1 分 35 秒/);
  assert.match(running, /不等于失败/);
  assert.match(running, /复制诊断信息/);

  const queued = Feedback.stallNote({ state: "queued", updated_at: ago(150) }, NOW);
  assert.match(queued, /已排队 2 分 30 秒/);
  assert.match(queued, /主程序仍在运行/);

  for (const state of ["paused", "failed", "stopped", "done"]) {
    assert.equal(Feedback.stallNote({ state, updated_at: ago(9999) }, NOW), "", `${state} 不该提示停滞`);
  }
  assert.equal(Feedback.stallNote({ state: "running" }, NOW), "", "没有 updated_at 的老数据不能报假停滞");
  assert.match(Feedback.stallNote({ state: "running", updated_at: ago(30) }, NOW, 10), /没有新的进度更新/, "阈值可调");
  assert.equal(Feedback.formatWait(59), "59 秒");
  assert.equal(Feedback.formatWait(3600 + 120), "1 小时 2 分");
});

test("文字模型提醒：开始前就说清不看图的后果，图文模型不啰嗦", () => {
  const textOnly = Feedback.modelCapabilityNote({ ready: true, vision: false, model: "deepseek-v4-pro" });
  assert.match(textOnly, /deepseek-v4-pro/);
  assert.match(textOnly, /不能看图/);
  assert.match(textOnly, /MinerU 版面块建卡/);
  assert.match(textOnly, /对照原卷核对/);
  assert.equal(Feedback.modelCapabilityNote({ ready: true, vision: true, model: "gpt-vision" }), "");
  assert.equal(Feedback.modelCapabilityNote({ ready: false, vision: false, model: "deepseek-v4-pro" }), "");
  assert.equal(Feedback.modelCapabilityNote(null), "");
});

test("诊断信息：带齐任务现场，但绝不带 Key / Token", () => {
  const text = Feedback.diagnosticText({
    now: NOW,
    name: "高一期中数学",
    paperId: "paper-1",
    pages: 7,
    count: 0,
    status: "ready",
    statusLabel: "原卷就绪",
    job: {
      run: "run-abc",
      state: "running",
      mode: "ai",
      model: "deepseek-v4-pro",
      calls: 2,
      budget: 28,
      progress: 1,
      message: "第 2 页 · 对照原卷复核",
      updated_at: ago(120),
      report: { notes: ["第 1 页直接采用 MinerU 版面块建卡（未调用看图模型），请核对公式。"] },
    },
    config: { provider: "deepseek", model: "deepseek-v4-pro", vision: false, ready: true, token: "sk-secret-token-xyz", api_key: "sk-secret-key-xyz" },
  });
  for (const piece of [
    "高一期中数学",
    "7 页，0 张题卡",
    "原卷状态：ready（原卷就绪）",
    "录题任务：运行中 · 已核查 1 / 7 页",
    "调用次数：2 / 28",
    "使用模型：deepseek-v4-pro",
    "任务消息：第 2 页 · 对照原卷复核",
    "最近更新：",
    "2 分 0 秒 前",
    "提示（1 条）",
    "MinerU 版面块建卡",
    "任务编号：run-abc",
    "录题引擎：deepseek / deepseek-v4-pro（文字模型，不看图）",
  ]) {
    assert.ok(text.includes(piece), `诊断信息缺少「${piece}」：\n${text}`);
  }
  assert.ok(!text.includes("sk-secret"), "诊断信息绝不能包含 token / api_key");
  const fresh = Feedback.diagnosticText({ pages: 3, job: { state: "done", mode: "local", progress: 3 } });
  assert.match(fresh, /录题任务：已完成 · 已核查 3 \/ 3 页/);
  assert.match(fresh, /使用模型：本机提取/);
});

test("原卷空状态：文案承诺的按钮必须真的给，失败要说原因，不用重复上传", () => {
  const blank = SplitCanvas.emptyCanvasPresentation(null, { canPrepareManually: true });
  assert.equal(blank.action, null);
  assert.match(blank.title, /请选择或上传/);

  for (const status of ["queued", "parsing", "segmenting", "reading"]) {
    const view = SplitCanvas.emptyCanvasPresentation({ status }, { canPrepareManually: true });
    assert.equal(view.title, "原卷页面正在生成中");
    assert.equal(view.action, "立即本机准备原卷并切题", `${status} 必须给出可点的按钮`);
    assert.match(view.detail, /可点击下方按钮/);
    assert.match(view.detail, /不用重复上传/);
  }
  const labelled = SplitCanvas.emptyCanvasPresentation({ status: "segmenting" }, { canPrepareManually: true });
  assert.match(labelled.detail, /当前阶段：本机切题中/);

  const noButton = SplitCanvas.emptyCanvasPresentation({ status: "segmenting" }, { canPrepareManually: false });
  assert.equal(noButton.action, null);
  assert.doesNotMatch(noButton.detail, /按钮/, "没有按钮时文案不许提「点击下方按钮」");
  assert.match(noButton.detail, /不用重复上传/);

  // 画布工具条上的「切题与校正」：没原页时置灰并写清原因；CTA 防连点；后台录题时提示双路冲突
  const canvas = read("intake-split-canvas.js");
  assert.match(canvas, /cutBtn\.disabled = true;\s*\n\s*cutBtn\.title = !paper/);
  assert.match(canvas, /先选择或上传一份资料/);
  assert.match(canvas, /可点下方「立即本机准备原卷并切题」/);
  assert.match(canvas, /示例资料不支持切题/);
  assert.match(canvas, /if \(cta\.disabled\) return;/);
  assert.match(canvas, /cta\.textContent = "正在准备原卷…"/);
  assert.match(canvas, /现在手工切题，完成后会追加生成题卡并提示核对是否重复/);

  const failed = SplitCanvas.emptyCanvasPresentation({ status: "failed", error: "MinerU 服务暂时不可用。" }, { canPrepareManually: true });
  assert.equal(failed.title, "原卷还没准备好");
  assert.match(failed.detail, /MinerU 服务暂时不可用。/);
  assert.doesNotMatch(failed.detail, /。。/);
  assert.equal(failed.action, "立即本机准备原卷并切题");

  const failedAlone = SplitCanvas.emptyCanvasPresentation({ status: "failed" }, { canPrepareManually: false });
  assert.equal(failedAlone.action, null);
  assert.match(failedAlone.detail, /重新上传/);
});

test("画布把占位卡片接到 emptyCanvasPresentation 上，不再只在 queued/parsing/failed 画按钮", () => {
  const js = read("intake-split-canvas.js");
  assert.match(js, /const view = emptyCanvasPresentation\(paper, \{/);
  assert.match(js, /if \(view\.action\) \{/);
  assert.match(js, /Promise\.resolve\(onSwitchToManual\(\)\)/);
  assert.doesNotMatch(js, /\["queued", "parsing", "failed"\]\.includes\(paper\.status\)/, "旧的窄条件必须删掉");
  for (const status of ["queued", "parsing", "segmenting", "reading", "failed"]) {
    assert.ok(js.includes(`"${status}"`), `canPrepareManually 应覆盖 ${status}`);
  }
  assert.match(js, /paper\.archived \|\| paper\.demo/, "归档 / 示例卷不给「本机准备原卷」按钮");
});

test("题卡区空状态：在跑就给进度和出口，不再只说一句「题卡还没生成」", () => {
  const source = read("app.js");
  const start = source.indexOf("    if (!shown.length) {");
  const emptyCode = source.slice(start, source.indexOf("    R.fitOptions(container);", start));

  function renderEmpty(paper, extra = {}) {
    const container = node("cards");
    const context = {
      $: () => node("x"),
      state: { paper, paperId: "p1", questions: [], filter: "all", ...extra.state },
      QBCutReading: App,
      QBProgress: App,
      ACTIVE_STATUS: new Set(["queued", "parsing", "segmenting", "reading"]),
      container,
      shown: [],
      el,
      directImageReview: new Set(),
      cutReadingErrors: new Map(),
      cutReadingStopErrors: new Map(),
      cutReadingRequests: new Set(),
      cutReadingStops: new Set(),
      manualSwitches: extra.manualSwitches || new Set(),
      aiCutContinuations: new Set(),
      paperReadSubmissionPending: () => false,
      readerUnavailable: () => null,
      readerUnavailableSentence: () => "not ready",
      openManualCut() {},
      focusCutReview() {},
      readCutQuestions() {},
      stopCutReading() {},
      document: { createTextNode: (value) => value },
      button(label, className, callback) {
        const result = node("", "button", label);
        result.className = className;
        result.callback = callback;
        return result;
      },
      QBIntakeFeedback: Feedback,
    };
    vm.runInNewContext(emptyCode, context);
    const empty = container.children[0];
    const walk = (item) => {
      if (!item || typeof item === "string") return [];
      return [item, ...(item.children || []).flatMap(walk)];
    };
    const nodes = walk(empty);
    return {
      text: nodes.map((item) => item.textContent || "").join(" "),
      buttons: nodes.filter((item) => item.tag === "button"),
      className: empty.className,
    };
  }

  // 录题助手在后台跑：给出第几页、消息、停滞提示、查看进度和跳过等待两个按钮
  const running = renderEmpty({
    id: "p1",
    status: "ready",
    pages: [1, 2, 3, 4, 5, 6, 7],
    intake: {
      state: "running",
      progress: 1,
      message: "第 2 页 · 对照原卷复核",
      updated_at: new Date(Date.now() - 120000).toISOString(),
    },
  });
  assert.equal(running.className, "cards-empty");
  assert.match(running.text, /题卡还没生成/);
  assert.match(running.text, /录题助手已完成 1\/7 页/);
  assert.match(running.text, /第 2 页 · 对照原卷复核/);
  assert.match(running.text, /处理完成后题卡会自动出现在这里，不用重复上传/);
  assert.match(running.text, /没有新的进度更新/, "排了 2 分钟没动静要明说，不能只放个不动的进度条");
  assert.deepEqual(running.buttons.map((b) => b.textContent), ["查看录题进度", "跳过等待，改为手工切题"]);
  assert.equal(running.buttons[1].id, "emptySwitchManual");
  assert.equal(typeof running.buttons[1].callback, "function");

  // 排队中（后台还没轮到）：不能写成「已完成 0 页」，要说在排队
  const queued = renderEmpty({
    id: "p1",
    status: "ready",
    pages: [1, 2, 3],
    intake: { state: "queued", progress: 0, message: "等待后台录题", updated_at: new Date().toISOString() },
  });
  assert.match(queued.text, /录题助手排队中，等待后台开始/);
  assert.match(queued.text, /等待后台录题/);

  // 原卷还在解析（没有录题任务）：同样给出口，并且进度文案来自处理阶段
  const preparing = renderEmpty({ id: "p1", status: "segmenting", pages: [1, 2, 3, 4, 5, 6, 7] });
  assert.match(preparing.text, /题卡还没生成/);
  assert.equal(preparing.buttons.length, 1);
  assert.equal(preparing.buttons[0].textContent, "跳过等待，改为手工切题");

  // 正在切题且用户已经点了切换：按钮禁用并说明正在准备
  const busy = renderEmpty(
    { id: "p1", status: "parsing", pages: [1] },
    { manualSwitches: new Set(["p1"]) },
  );
  assert.equal(busy.buttons[0].textContent, "正在准备原卷…");
  assert.equal(busy.buttons[0].disabled, true);

  // 没在跑、也没有原页：给「准备原卷并手工切题」，不再写一句没有下文的「也可以手工补题」
  const idle = renderEmpty({ id: "p1", status: "ready", pages: [] });
  assert.equal(idle.buttons.length, 1);
  assert.equal(idle.buttons[0].textContent, "准备原卷并手工切题");
  assert.doesNotMatch(idle.text, /也可以手工补题/);

  // 归档卷：只说先恢复，不给会失败的操作
  const archived = renderEmpty({ id: "p1", status: "ready", archived: true, pages: [] });
  assert.equal(archived.buttons.length, 0);
  assert.match(archived.text, /已归档/);
});

test("录题助手弹窗：停滞写进状态行、暂停说明生效时机、停止确认报页数、诊断按钮齐全", () => {
  const agent = read("intake-agent.js");
  const html = read("index.html");
  const app = read("app.js");
  const urls = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");

  assert.match(agent, /globalThis\.QBIntakeFeedback\?\.stallNote\?\.\(job, Date\.now\(\)\)/);
  assert.match(agent, /暂停会在当前页请求完成后生效/);
  assert.match(agent, /el\("Pause"\)\.title = /);
  assert.match(agent, /已核查的 \$\{done\} 页草稿会一并丢弃/);
  assert.match(agent, /已保留前 \$\{job\.progress\} \/ \$\{data\.pages\} 页的进度/);
  assert.match(agent, /已完成的页不会重复调用/);
  assert.match(agent, /Math\.min\(data\.pages, job\.progress \+ 1\)/);
  assert.match(agent, /globalThis\.QBIntakeFeedback\?\.diagnosticText\?\.\(/);
  assert.match(agent, /copyForFeedback\(payload\)/);
  assert.match(agent, /dialog\.append\(area\)/, "弹窗开着时 textarea 要放进 dialog，不然选不中");
  assert.doesNotMatch(agent, /text\("ModelHint",\s*config\.provider \+ " · " \+ config\.model \+ \(config\.ready \? " · 已测试"/, "旧的覆盖写法必须删掉");
  assert.match(agent, /config\.vision \? " · 图文" : " · 文字"/);
  assert.match(agent, /modelCapabilityNote/);

  assert.match(html, /id="intakeDiag"[^>]*>复制诊断信息<\/button>/);
  assert.ok(html.indexOf('src="/intake-feedback.js"') < html.indexOf('src="/intake-agent.js"'), "反馈模块要先于录题助手加载");
  assert.ok(html.indexOf('src="/intake-feedback.js"') < html.indexOf('src="/app.js"'), "反馈模块要先于主程序加载");
  assert.match(urls, /path\("intake-feedback\.js", views\._frontend\(/);

  assert.match(app, /globalThis\.QBIntakeFeedback\?\.stallNote\?\.\(intake, Date\.now\(\)\)/);
  assert.match(app, /el\("span", "processing-stale", stallText\)/);
  assert.match(app, /id = "emptySwitchManual"/);
  assert.match(app, /emptySwitchManual/);
});

test("后端 describe() 暴露 updated_at，界面才能判断多久没有新进展", () => {
  const py = fs.readFileSync(path.join(__dirname, "..", "backend", "core", "intake_agent.py"), "utf8");
  assert.match(py, /result\["updated_at"\] = job\.updated_at\.isoformat\(\) if job\.updated_at else None/);
});

console.log("intake feedback: stall note, text-only model warning, safe diagnostics, empty-state exits: OK");