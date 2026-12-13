"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");

const companion = require("./whiteboard/whiteboard-companion.js");
const { eagleSource } = require("./test_eagle_source");

describe("内置白板右侧克制型伴学 Agent 节律引擎", () => {
  it("1. 默认仅手动模式绝不自动触发巡检", () => {
    const mon = companion.createCompanionMonitor();
    const t0 = 1_000_000;
    mon.reset(t0, 0);
    assert.equal(mon.getMode(), "manual");
    for (let i = 0; i < 6; i += 1) mon.recordStroke(t0 + i * 500);
    assert.equal(mon.evaluateTick(t0 + 45_000), null);
  });

  it("2. 克制伴学模式下：书写中保持静默，停顿 30 秒且有新增笔迹才轻检，并严格遵守 45 秒冷却", () => {
    const mon = companion.createCompanionMonitor();
    const t0 = 2_000_000;
    mon.reset(t0, 0);
    mon.setMode("restrained");

    mon.recordStroke(t0 + 1_000);
    mon.recordStroke(t0 + 2_000);
    mon.recordStroke(t0 + 3_000);
    // 刚写完 5 秒仍在推进，不应打扰
    assert.equal(mon.evaluateTick(t0 + 8_000), null);
    // 停顿满 30 秒 -> 触发一次 auto_pause
    const pauseEvt = mon.evaluateTick(t0 + 33_500);
    assert.ok(pauseEvt, "停顿 30 秒后应触发轻巡检");
    assert.equal(pauseEvt.trigger, "auto_pause");
    assert.equal(pauseEvt.hintLevel, 1);

    mon.markChecked(t0 + 34_000);
    // 冷却期内即使再写再停也不重复打扰
    mon.recordStroke(t0 + 36_000);
    mon.recordStroke(t0 + 37_000);
    mon.recordStroke(t0 + 38_000);
    assert.equal(mon.evaluateTick(t0 + 70_000), null);
    // 冷却满 45 秒且距上次落笔已超 30 秒 -> 可再次巡检
    const secondEvt = mon.evaluateTick(t0 + 80_000);
    assert.ok(secondEvt);
    assert.equal(secondEvt.trigger, "auto_pause");
  });

  it("3. 短时间连续擦除/撤销触发 auto_erase，免打扰期间全部静默", () => {
    const mon = companion.createCompanionMonitor();
    const t0 = 3_000_000;
    mon.reset(t0, 0);
    mon.setMode("restrained");

    mon.recordStroke(t0 + 500);
    mon.recordStroke(t0 + 1_000);
    mon.recordErase(t0 + 2_000);
    mon.recordUndo(t0 + 3_000);
    mon.recordErase(t0 + 4_000);
    // 刚擦完不到 3.5 秒先等用户停手
    assert.equal(mon.evaluateTick(t0 + 5_500), null);
    const eraseEvt = mon.evaluateTick(t0 + 8_000);
    assert.ok(eraseEvt);
    assert.equal(eraseEvt.trigger, "auto_erase");

    // 开启免打扰 5 分钟后全部静默
    mon.snooze(300_000, t0 + 8_500);
    assert.equal(mon.isSnoozed(t0 + 10_000), true);
    assert.equal(mon.evaluateTick(t0 + 120_000), null);
    assert.equal(mon.describePhase(t0 + 10_000).code, "snoozed");
  });

  it("4. 自动提示默认折叠，笔误提醒与手动求助直接展开", () => {
    assert.equal(companion.shouldStartCollapsed({ trigger: "auto_pause" }), true);
    assert.equal(companion.shouldStartCollapsed({ trigger: "auto_erase" }), true);
    assert.equal(companion.shouldStartCollapsed({ trigger: "auto_pause", status: "minor_slip" }), false);
    assert.equal(companion.shouldStartCollapsed({ trigger: "auto_watch", urgency: "nudge" }), false);
    assert.equal(companion.shouldStartCollapsed({ trigger: "auto_watch", action: "spot_pin" }), false);
    assert.equal(companion.shouldStartCollapsed({ trigger: "manual_check" }), false);
    assert.equal(companion.shouldStartCollapsed({ trigger: "hint_step" }), false);
    assert.equal(companion.shouldStartCollapsed({ trigger: "user_question" }), false);
    assert.equal(companion.formatDuration(125), "02:05");
  });

  it("5. Eagle 工作台已正确接入单题、批量与主菜单内置白板入口，且白板静态页完整", () => {
    const eagle = eagleSource();
    assert.ok(eagle.includes('id="metaWhiteboardBox"'), "详情栏应含内置白板容器");
    assert.ok(eagle.includes("openQuestionWhiteboard("), "应支持单题进入白板");
    assert.ok(eagle.includes("batchOpenWhiteboard()"), "批量底栏应支持白板连续做题");
    assert.ok(eagle.includes('href="/whiteboard"'), "主菜单应含内置白板入口");

    const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.ok(wbHtml.includes("/vendor/js-draw/js-draw.bundle.js"), "白板页必须加载本地离线 js-draw");
    assert.ok(wbHtml.includes('id="wbCompanionPanel"'), "白板页必须包含右侧伴学面板");
    assert.ok(wbHtml.includes('id="wbPinLayer"'), "白板页应包含空间微锚点层");
    assert.ok(wbHtml.includes('id="wbTooltip"'), "白板页应包含全局防裁切 Tooltip 容器");
    assert.ok(wbJs.includes("placeQuestionCardOnCanvas"), "打开题目白板应支持直接将题卡放入画布");
    assert.ok(wbJs.includes("renderQuestionCardImage"), "题卡嵌入应使用 KaTeX 与配图高保真栅格化");
    assert.ok(fs.existsSync(path.join(__dirname, "vendor/js-draw/js-draw.bundle.js")));
    assert.ok(fs.existsSync(path.join(__dirname, "vendor/js-draw/LICENSE")));
  });

  it("6. 支持大模型自主排程（next_check_in_seconds + 落笔护栏 + 连擦提前唤醒 + 预算上限）", () => {
    const mon = companion.createCompanionMonitor({ maxAutoChecks: 2 });
    const t0 = 4_000_000;
    mon.reset(t0, 0);
    mon.setMode("restrained");

    // 首次自检后，模型要求 15 秒后盯紧下一步，并允许连擦提前唤醒
    mon.recordStroke(t0 + 1_000);
    mon.markChecked(t0 + 2_000, { isAuto: true });
    mon.applyAgentSchedule({ next_check_in_seconds: 15, wake_on: ["erase_burst"], action: "spot_pin" }, t0 + 2_000);

    // 10 秒时写了一笔：还没到 15 秒，不唤醒
    mon.recordStroke(t0 + 10_000);
    assert.equal(mon.evaluateTick(t0 + 13_000), null);

    // 17 秒时到达 15 秒排程，但 16.5 秒刚落笔（< 2.5s 落笔护栏）绝不打断
    mon.recordStroke(t0 + 16_500);
    assert.equal(mon.evaluateTick(t0 + 17_500), null, "正在落笔时绝对不能打断");

    // 停笔满 2.5s 后立即触发 auto_watch
    const watchEvt = mon.evaluateTick(t0 + 19_500);
    assert.ok(watchEvt);
    assert.equal(watchEvt.trigger, "auto_watch");

    // 消耗完 2 次预算后彻底静默，直到手动续杯
    mon.markChecked(t0 + 19_600, { isAuto: true });
    assert.equal(mon.budgetInfo().exhausted, true);
    mon.recordStroke(t0 + 25_000);
    assert.equal(mon.evaluateTick(t0 + 90_000), null, "预算耗尽后绝不再自动刷 API");

    mon.extendBudget(3);
    assert.equal(mon.budgetInfo().exhausted, false);
    assert.equal(companion.shouldStartCollapsed({ trigger: "auto_watch", action: "celebrate_wrap" }), false);
  });

  it("7. 0-Token 手绘问号 `?` 识别：精准命中弯钩+下点，不误判叹号 `!`、字母 `i` 与小数点 `2.`", () => {
    const t0 = 5_000_000;
    // 典型两笔 `?`：上弯钩 + 下方小点
    const qHook = companion.analyzeStroke(
      [
        { x: 200, y: 120 },
        { x: 214, y: 102 },
        { x: 236, y: 105 },
        { x: 238, y: 124 },
        { x: 218, y: 142 },
        { x: 218, y: 162 },
      ],
      t0,
    );
    const qDot = companion.analyzeStroke(
      [
        { x: 217, y: 176 },
        { x: 220, y: 179 },
      ],
      t0 + 450,
    );
    const hit = companion.detectQuestionMarkGesture(qHook, qDot);
    assert.ok(hit, "标准手绘问号应立刻命中");
    assert.equal(hit.kind, "question_mark");
    assert.ok(hit.centerX > 200 && hit.centerX < 240);
    assert.ok(hit.centerY > 120 && hit.centerY < 165);

    // 叹号 `!`（直竖线 + 下方点）：不应误触发
    const bangStem = companion.analyzeStroke(
      [
        { x: 300, y: 100 },
        { x: 301, y: 130 },
        { x: 300, y: 160 },
      ],
      t0 + 1000,
    );
    const bangDot = companion.analyzeStroke([{ x: 300, y: 174 }, { x: 302, y: 176 }], t0 + 1300);
    assert.equal(companion.detectQuestionMarkGesture(bangStem, bangDot), null, "叹号不应误判为问号");

    // 字母 `i`（点在上方）：不应误触发
    const iDot = companion.analyzeStroke([{ x: 218, y: 85 }, { x: 220, y: 87 }], t0 + 400);
    assert.equal(companion.detectQuestionMarkGesture(qHook, iDot), null, "上方点不应误判为问号");

    // 小数点 `2.`（点在右侧）：不应误触发
    const decDot = companion.analyzeStroke([{ x: 262, y: 162 }, { x: 264, y: 164 }], t0 + 400);
    assert.equal(companion.detectQuestionMarkGesture(qHook, decDot), null, "右侧小数点不应误判为问号");

    // 隔了 5 秒再点一个点：超时不应误触发
    const lateDot = companion.analyzeStroke([{ x: 218, y: 176 }], t0 + 5000);
    assert.equal(companion.detectQuestionMarkGesture(qHook, lateDot), null, "间隔过长不应误判为问号");
  });
});
