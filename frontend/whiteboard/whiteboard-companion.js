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
    if (action === 'celebrate_wrap') return false;
    const trigger = String(tip.trigger || '');
    if (trigger.startsWith('auto_')) return true;
    return false;
  }

  const api = Object.freeze({
    DEFAULT_OPTIONS,
    formatDuration,
    createCompanionMonitor,
    shouldStartCollapsed,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.WhiteboardCompanion = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
