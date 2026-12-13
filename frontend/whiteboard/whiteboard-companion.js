/* ==========================================================================
 * 题有据 · 白板右侧「自主伴学 Agent」本地节律与 LLM 自主排程引擎
 * --------------------------------------------------------------------------
 * 职责分工：
 *   1. 纯前端 0 Token 行为感知：落笔、停顿、连擦/撤销、当前预算与书写保护；
 *   2. 每次大模型看完画布后，由大模型自主返回 next_check_in_seconds 与 wake_on，
 *      本引擎执行模型的自排程，同时严守三条硬护栏：
 *      - 落笔中绝不打断（抬笔停顿 >= 2.5s 才唤醒）
 *      - 最小冷却下限 12s（防过密调用）
 *      - 无新笔迹不盲目重复调用 + 单页自动巡检轻预算上限（默认 10 次）
 * ========================================================================== */
((root) => {
  'use strict';

  const VALID_WAKE_EVENTS = new Set(['erase_burst', 'long_pause', 'milestone', 'stroke_stop']);

  const DEFAULT_OPTIONS = Object.freeze({
    cooldownMs: 45_000,
    minCooldownMs: 12_000,
    maxScheduleMs: 180_000,
    writingSettleMs: 2_500,
    pauseAfterWriteMs: 30_000,
    pauseBlankMs: 60_000,
    eraseWindowMs: 20_000,
    eraseBurstCount: 3,
    eraseSettleMs: 3_500,
    milestoneStrokes: 26,
    milestoneSettleMs: 6_000,
    minStrokesForPause: 3,
    maxAutoChecks: 10,
  });

  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function createCompanionMonitor(customOptions = {}) {
    const cfg = { ...DEFAULT_OPTIONS, ...(customOptions || {}) };
    let mode = 'manual'; // 'manual' | 'restrained'
    let sessionStartedAt = Date.now();
    let lastActivityAt = sessionStartedAt;
    let lastStrokeAt = 0;
    let lastCheckAt = 0;
    let nextScheduledAt = 0;
    let scheduledIntervalMs = 0;
    let wakeOn = new Set(['erase_burst', 'long_pause', 'milestone']);
    let lastAgentAction = 'stay_silent';
    let snoozeUntil = 0;
    let strokeCount = 0;
    let strokeCountAtLastCheck = 0;
    let autoChecksUsed = 0;
    let eraseEvents = [];
    let undoEvents = [];
    let blankPausePrompted = false;
    let idleCheckedAtStroke = -1;
    let inFlight = false;

    function pruneWindow(list, now) {
      const cutoff = now - cfg.eraseWindowMs;
      while (list.length && list[0] < cutoff) list.shift();
      return list;
    }

    function reset(now = Date.now(), initialStrokeCount = 0) {
      sessionStartedAt = now;
      lastActivityAt = now;
      lastStrokeAt = 0;
      lastCheckAt = 0;
      nextScheduledAt = 0;
      scheduledIntervalMs = 0;
      wakeOn = new Set(['erase_burst', 'long_pause', 'milestone']);
      lastAgentAction = 'stay_silent';
      snoozeUntil = 0;
      strokeCount = Math.max(0, Number(initialStrokeCount) || 0);
      strokeCountAtLastCheck = strokeCount;
      autoChecksUsed = 0;
      eraseEvents = [];
      undoEvents = [];
      blankPausePrompted = false;
      idleCheckedAtStroke = -1;
      inFlight = false;
    }

    function setMode(nextMode) {
      mode = nextMode === 'restrained' || nextMode === 'autonomous' ? 'restrained' : 'manual';
      return mode;
    }

    function getMode() {
      return mode;
    }

    function snooze(durationMs = 5 * 60_000, now = Date.now()) {
      snoozeUntil = Math.max(snoozeUntil, now + Math.max(0, Number(durationMs) || 0));
      return snoozeUntil;
    }

    function clearSnooze() {
      snoozeUntil = 0;
    }

    function isSnoozed(now = Date.now()) {
      return snoozeUntil > now;
    }

    function setInFlight(flag) {
      inFlight = Boolean(flag);
    }

    function recordStroke(now = Date.now()) {
      strokeCount += 1;
      lastStrokeAt = now;
      lastActivityAt = now;
      blankPausePrompted = false;
    }

    function recordErase(now = Date.now()) {
      lastActivityAt = now;
      pruneWindow(eraseEvents, now);
      eraseEvents.push(now);
    }

    function recordUndo(now = Date.now()) {
      lastActivityAt = now;
      pruneWindow(undoEvents, now);
      undoEvents.push(now);
    }

    function markChecked(now = Date.now(), { countAsBlankPrompt = false, isAuto = false } = {}) {
      lastCheckAt = now;
      if (strokeCount === strokeCountAtLastCheck) {
        idleCheckedAtStroke = strokeCount;
      } else {
        idleCheckedAtStroke = -1;
      }
      strokeCountAtLastCheck = strokeCount;
      eraseEvents = [];
      undoEvents = [];
      if (countAsBlankPrompt) blankPausePrompted = true;
      if (isAuto) {
        autoChecksUsed += 1;
      }
    }

    function applyAgentSchedule(schedule = {}, now = Date.now()) {
      const rawSec = Number(schedule.nextCheckInSeconds ?? schedule.next_check_in_seconds);
      if (Number.isFinite(rawSec) && rawSec > 0) {
        const minSec = Math.ceil(cfg.minCooldownMs / 1000);
        const maxSec = Math.floor(cfg.maxScheduleMs / 1000);
        const clampedSec = Math.max(minSec, Math.min(maxSec, Math.round(rawSec)));
        scheduledIntervalMs = clampedSec * 1000;
        nextScheduledAt = now + scheduledIntervalMs;
      }
      if (Array.isArray(schedule.wakeOn || schedule.wake_on)) {
        const list = (schedule.wakeOn || schedule.wake_on).filter((k) => VALID_WAKE_EVENTS.has(k));
        wakeOn = new Set(list);
      }
      if (typeof schedule.action === 'string' && schedule.action) {
        lastAgentAction = schedule.action;
      }
      return scheduleInfo(now);
    }

    function extendBudget(extra = 5) {
      const add = Math.max(0, Number(extra) || 0);
      autoChecksUsed = Math.max(0, autoChecksUsed - add);
    }

    function budgetInfo() {
      const limit = Math.max(1, Number(cfg.maxAutoChecks) || 10);
      const remaining = Math.max(0, limit - autoChecksUsed);
      return {
        used: autoChecksUsed,
        limit,
        remaining,
        exhausted: remaining === 0,
      };
    }

    function scheduleInfo(now = Date.now()) {
      const hasSchedule = nextScheduledAt > 0;
      const secondsUntilNext = hasSchedule ? Math.max(0, Math.ceil((nextScheduledAt - now) / 1000)) : null;
      return {
        hasSchedule,
        secondsUntilNext,
        intervalSeconds: scheduledIntervalMs ? Math.round(scheduledIntervalMs / 1000) : null,
        wakeOn: [...wakeOn],
        lastAction: lastAgentAction,
      };
    }

    function telemetry(now = Date.now()) {
      pruneWindow(eraseEvents, now);
      pruneWindow(undoEvents, now);
      const idleSeconds = Math.max(0, Math.floor((now - lastActivityAt) / 1000));
      const elapsedSeconds = Math.max(0, Math.floor((now - sessionStartedAt) / 1000));
      const budget = budgetInfo();
      return {
        stroke_count: strokeCount,
        stroke_delta: Math.max(0, strokeCount - strokeCountAtLastCheck),
        idle_seconds: idleSeconds,
        recent_erases: eraseEvents.length,
        recent_undos: undoEvents.length,
        elapsed_seconds: elapsedSeconds,
        auto_checks_used: budget.used,
        auto_checks_limit: budget.limit,
      };
    }

    function describePhase(now = Date.now()) {
      const t = telemetry(now);
      const budget = budgetInfo();
      if (isSnoozed(now)) {
        const remain = Math.ceil((snoozeUntil - now) / 1000);
        return {
          code: 'snoozed',
          label: `免打扰 · ${formatDuration(remain)}`,
          telemetry: t,
          budget,
        };
      }
      if (mode === 'restrained' && budget.exhausted) {
        return {
          code: 'budget_paused',
          label: '本页已巡检满额 · 可手动点看进度',
          telemetry: t,
          budget,
        };
      }
      if (t.stroke_count === 0) {
        return {
          code: t.idle_seconds >= 30 ? 'thinking_blank' : 'reading',
          label: t.idle_seconds >= 30 ? `审题 · ${t.idle_seconds}s` : '审题中',
          telemetry: t,
          budget,
        };
      }
      if (t.idle_seconds <= 5) {
        return { code: 'writing', label: '书写推导中', telemetry: t, budget };
      }
      if (t.idle_seconds >= 25) {
        return { code: 'paused', label: `停顿思考 · ${t.idle_seconds}s`, telemetry: t, budget };
      }
      return { code: 'steady', label: '思考推进中', telemetry: t, budget };
    }

    function evaluateTick(now = Date.now()) {
      if (mode !== 'restrained' || inFlight || isSnoozed(now)) return null;
      if (autoChecksUsed >= cfg.maxAutoChecks) return null;

      // 护栏 1：正在落笔绝不打断
      if (lastStrokeAt > 0 && now - lastStrokeAt < cfg.writingSettleMs) return null;

      const t = telemetry(now);
      const idleMs = now - lastActivityAt;
      const burstCount = t.recent_erases + t.recent_undos;

      // 模式 A：大模型已经给出自主排程（nextScheduledAt > 0）
      if (nextScheduledAt > 0) {
        // 护栏 2：严格遵守硬最小冷却下限
        if (lastCheckAt > 0 && now - lastCheckAt < cfg.minCooldownMs) return null;

        // 提前唤醒 1：连续擦除/撤销
        if (
          wakeOn.has('erase_burst') &&
          burstCount >= cfg.eraseBurstCount &&
          strokeCount >= 2 &&
          idleMs >= cfg.eraseSettleMs
        ) {
          return { trigger: 'auto_erase', hintLevel: 1, telemetry: t };
        }

        // 到达模型约定的回看时机
        if (now >= nextScheduledAt) {
          // 护栏 3：有新笔迹才做常规回看
          if (t.stroke_delta >= 1 && idleMs >= cfg.writingSettleMs) {
            return { trigger: 'auto_watch', hintLevel: 1, telemetry: t };
          }
          // 无新笔迹但学生确实卡顿停留较久，且本笔数尚未做过停顿确认
          if (
            wakeOn.has('long_pause') &&
            strokeCount >= 2 &&
            idleCheckedAtStroke !== strokeCount &&
            idleMs >= Math.max(cfg.pauseAfterWriteMs, scheduledIntervalMs)
          ) {
            return { trigger: 'auto_pause', hintLevel: 1, telemetry: t };
          }
        }

        // 提前唤醒 2：写了一段后明显卡壳停顿
        if (
          wakeOn.has('long_pause') &&
          t.stroke_delta >= cfg.minStrokesForPause &&
          lastStrokeAt > 0 &&
          idleMs >= cfg.pauseAfterWriteMs
        ) {
          return { trigger: 'auto_pause', hintLevel: 1, telemetry: t };
        }

        // 提前唤醒 3：短时间内写出一大段新步骤（阶段里程碑）
        if (
          wakeOn.has('milestone') &&
          t.stroke_delta >= cfg.milestoneStrokes &&
          idleMs >= cfg.milestoneSettleMs
        ) {
          return { trigger: 'auto_milestone', hintLevel: 1, telemetry: t };
        }

        // 提前唤醒 4：模型明确要求盯紧下一步停笔
        if (
          wakeOn.has('stroke_stop') &&
          t.stroke_delta >= 2 &&
          lastStrokeAt > 0 &&
          idleMs >= 4_500 &&
          now - lastCheckAt >= cfg.minCooldownMs
        ) {
          return { trigger: 'auto_watch', hintLevel: 1, telemetry: t };
        }

        return null;
      }

      // 模式 B：首次自检之前（尚无模型排程时），沿用温和的初始唤醒门控
      if (lastCheckAt > 0 && now - lastCheckAt < cfg.cooldownMs) return null;

      if (
        burstCount >= cfg.eraseBurstCount &&
        strokeCount >= 2 &&
        idleMs >= cfg.eraseSettleMs
      ) {
        return { trigger: 'auto_erase', hintLevel: 1, telemetry: t };
      }

      if (
        t.stroke_delta >= cfg.minStrokesForPause &&
        lastStrokeAt > 0 &&
        idleMs >= cfg.pauseAfterWriteMs
      ) {
        return { trigger: 'auto_pause', hintLevel: 1, telemetry: t };
      }

      if (t.stroke_delta >= cfg.milestoneStrokes && idleMs >= cfg.milestoneSettleMs) {
        return { trigger: 'auto_milestone', hintLevel: 1, telemetry: t };
      }

      if (strokeCount === 0 && !blankPausePrompted && idleMs >= cfg.pauseBlankMs) {
        return { trigger: 'auto_blank', hintLevel: 1, telemetry: t, blankPrompt: true };
      }

      return null;
    }

    return {
      reset,
      setMode,
      getMode,
      snooze,
      clearSnooze,
      isSnoozed,
      setInFlight,
      recordStroke,
      recordErase,
      recordUndo,
      markChecked,
      applyAgentSchedule,
      extendBudget,
      budgetInfo,
      scheduleInfo,
      telemetry,
      describePhase,
      evaluateTick,
    };
  }

  function shouldStartCollapsed(tip) {
    if (!tip) return true;
    const action = String(tip.action || '');
    const status = String(tip.status || '');
    const urgency = String(tip.urgency || '');
    if (action === 'celebrate_wrap' || action === 'spot_pin' || status === 'minor_slip' || urgency === 'nudge') {
      return false;
    }
    const trigger = String(tip.trigger || '');
    if (trigger.startsWith('auto_')) return true;
    return false;
  }

  /**
   * 0-Token 本地笔迹几何特征提取（用于实时识别手绘问号 `?` 召唤手势）。
   * points: [{ x, y }, ...]（画布屏幕相对坐标）
   */
  function analyzeStroke(points, endedAt = Date.now()) {
    if (!Array.isArray(points) || points.length === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let pathLen = 0;
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (i > 0) {
        const prev = points[i - 1];
        if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y)) {
          pathLen += Math.hypot(p.x - prev.x, p.y - prev.y);
        }
      }
    }
    if (!Number.isFinite(minX)) return null;
    const first = points[0];
    const last = points[points.length - 1];
    const width = maxX - minX;
    const height = maxY - minY;
    const upperCutY = minY + height * 0.68;
    let upperMaxX = -Infinity;
    let upperMinY = Infinity;
    points.forEach((p) => {
      if (p.y <= upperCutY && p.x > upperMaxX) upperMaxX = p.x;
      if (p.y < upperMinY) upperMinY = p.y;
    });
    return {
      minX,
      maxX,
      minY,
      maxY,
      width,
      height,
      centerX: (minX + maxX) / 2,
      centerY: (minY + maxY) / 2,
      startX: first.x,
      startY: first.y,
      endX: last.x,
      endY: last.y,
      upperMaxX: Number.isFinite(upperMaxX) ? upperMaxX : maxX,
      pathLen,
      pointCount: points.length,
      endedAt: Number(endedAt) || Date.now(),
    };
  }

  /**
   * 检测「上弯钩 + 下方小点」两笔手绘问号 `?`，严格过滤 `!`、`i`、`j`、小数点 `2.` 等常见数学写法。
   * 命中后返回 { kind: 'question_mark', centerX, centerY, bbox }；未命中返回 null。
   */
  function detectQuestionMarkGesture(prevStroke, currStroke, maxGapMs = 3800) {
    if (!prevStroke || !currStroke) return null;
    const gap = currStroke.endedAt - prevStroke.endedAt;
    if (gap < 0 || gap > maxGapMs) return null;

    const hook = prevStroke;
    const dot = currStroke;

    // 1. 钩部尺寸与纵横比（排除噪点、巨幅曲线和水平短横）
    if (hook.height < 16 || hook.height > 340) return null;
    if (hook.width < Math.max(7, hook.height * 0.22) || hook.width > hook.height * 1.55) return null;
    if (hook.pathLen < hook.height * 1.12) return null;

    // 2. 钩部必须具有「上半段向右拱出 + 下半段折回向下收笔」的特征（过滤竖直叹号 `!` 和斜杠 `/`）
    const startsInUpper = hook.startY <= hook.minY + hook.height * 0.65;
    const archesRight = hook.upperMaxX >= hook.startX + Math.max(4, hook.width * 0.14);
    const endsInLower = hook.endY >= hook.minY + hook.height * 0.55;
    const curvesBackFromRight = hook.endX <= hook.maxX - Math.max(3, hook.width * 0.08);
    if (!startsInUpper || !archesRight || !endsInLower || !curvesBackFromRight) return null;

    // 3. 点部必须足够小（允许鼠标轻点、短顿笔或小圆圈点）
    const dotMaxSpan = Math.max(dot.width, dot.height);
    if (dotMaxSpan > Math.max(20, hook.height * 0.42)) return null;
    if (dot.pathLen > Math.max(60, hook.height * 1.45)) return null;

    // 4. 点部必须位于钩部收笔正下方（排除 `i/j` 上方点，也排除 `2.` 右侧小数点）
    const minDotY = hook.endY - Math.max(4, hook.height * 0.1);
    const maxDotY = hook.maxY + Math.max(38, hook.height * 0.98);
    if (dot.centerY < minDotY || dot.centerY > maxDotY) return null;

    const horizTolerance = Math.max(24, hook.width * 0.85);
    const alignedToEnd = Math.abs(dot.centerX - hook.endX) <= horizTolerance;
    const withinHookX = dot.centerX >= hook.minX - 10 && dot.centerX <= hook.maxX + 10;
    // 排除小数点：点部不能明显落在钩部最右侧之外
    if (dot.centerX > hook.maxX + Math.max(10, hook.width * 0.22)) return null;
    if (!alignedToEnd && !withinHookX) return null;

    const minX = Math.min(hook.minX, dot.minX);
    const maxX = Math.max(hook.maxX, dot.maxX);
    const minY = Math.min(hook.minY, dot.minY);
    const maxY = Math.max(hook.maxY, dot.maxY);
    return {
      kind: 'question_mark',
      centerX: (minX + maxX) / 2,
      centerY: (minY + maxY) / 2,
      bbox: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
    };
  }

  const api = Object.freeze({
    DEFAULT_OPTIONS,
    formatDuration,
    createCompanionMonitor,
    shouldStartCollapsed,
    analyzeStroke,
    detectQuestionMarkGesture,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.WhiteboardCompanion = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
