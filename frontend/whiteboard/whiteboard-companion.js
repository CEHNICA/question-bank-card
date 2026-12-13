/* ==========================================================================
 * 题有据 · 白板右侧「克制型伴学 Agent」本地节律与触发门控引擎
 * --------------------------------------------------------------------------
 * 纯前端零成本行为观察器：
 *   1. 本地记录落笔、停顿、连续擦除/撤销等书写节奏（0 Token，不发请求）；
 *   2. 仅当用户显式开启「克制伴学」且满足冷却期 + 真实卡壳/涂改/阶段阈值时，
 *      才向后端发出一次轻巡检；
 *   3. 思路顺畅时完全静默；发现问题时默认折叠轻卡片，绝不抢焦点、绝不剧透。
 * ========================================================================== */
((root) => {
  'use strict';

  const DEFAULT_OPTIONS = Object.freeze({
    cooldownMs: 45_000,
    pauseAfterWriteMs: 30_000,
    pauseBlankMs: 60_000,
    eraseWindowMs: 20_000,
    eraseBurstCount: 3,
    eraseSettleMs: 3_500,
    milestoneStrokes: 26,
    milestoneSettleMs: 6_000,
    minStrokesForPause: 3,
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
    let snoozeUntil = 0;
    let strokeCount = 0;
    let strokeCountAtLastCheck = 0;
    let eraseEvents = [];
    let undoEvents = [];
    let blankPausePrompted = false;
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
      snoozeUntil = 0;
      strokeCount = Math.max(0, Number(initialStrokeCount) || 0);
      strokeCountAtLastCheck = strokeCount;
      eraseEvents = [];
      undoEvents = [];
      blankPausePrompted = false;
      inFlight = false;
    }

    function setMode(nextMode) {
      mode = nextMode === 'restrained' ? 'restrained' : 'manual';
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

    function markChecked(now = Date.now(), { countAsBlankPrompt = false } = {}) {
      lastCheckAt = now;
      strokeCountAtLastCheck = strokeCount;
      eraseEvents = [];
      undoEvents = [];
      if (countAsBlankPrompt) blankPausePrompted = true;
    }

    function telemetry(now = Date.now()) {
      pruneWindow(eraseEvents, now);
      pruneWindow(undoEvents, now);
      const idleSeconds = Math.max(0, Math.floor((now - lastActivityAt) / 1000));
      const elapsedSeconds = Math.max(0, Math.floor((now - sessionStartedAt) / 1000));
      return {
        stroke_count: strokeCount,
        stroke_delta: Math.max(0, strokeCount - strokeCountAtLastCheck),
        idle_seconds: idleSeconds,
        recent_erases: eraseEvents.length,
        recent_undos: undoEvents.length,
        elapsed_seconds: elapsedSeconds,
      };
    }

    function describePhase(now = Date.now()) {
      const t = telemetry(now);
      if (isSnoozed(now)) {
        const remain = Math.ceil((snoozeUntil - now) / 1000);
        return {
          code: 'snoozed',
          label: `免打扰中（余 ${formatDuration(remain)}）`,
          telemetry: t,
        };
      }
      if (t.stroke_count === 0) {
        return {
          code: t.idle_seconds >= 30 ? 'thinking_blank' : 'reading',
          label: t.idle_seconds >= 30 ? `审题思考中 · ${t.idle_seconds}s` : '审题中',
          telemetry: t,
        };
      }
      if (t.idle_seconds <= 5) {
        return { code: 'writing', label: '书写推导中', telemetry: t };
      }
      if (t.idle_seconds >= 25) {
        return { code: 'paused', label: `停顿思考 · ${t.idle_seconds}s`, telemetry: t };
      }
      return { code: 'steady', label: '思考推进中', telemetry: t };
    }

    function evaluateTick(now = Date.now()) {
      if (mode !== 'restrained' || inFlight || isSnoozed(now)) return null;
      if (lastCheckAt > 0 && now - lastCheckAt < cfg.cooldownMs) return null;

      const t = telemetry(now);
      const idleMs = now - lastActivityAt;
      const burstCount = t.recent_erases + t.recent_undos;

      // 1. 连续涂改/撤销信号：等笔停下短暂片刻再轻检，避免正在擦字时打扰。
      if (
        burstCount >= cfg.eraseBurstCount &&
        strokeCount >= 2 &&
        idleMs >= cfg.eraseSettleMs
      ) {
        return { trigger: 'auto_erase', hintLevel: 1, telemetry: t };
      }

      // 2. 写了一段后明显停顿（疑似卡壳），且相对上次巡检有新笔迹。
      if (
        t.stroke_delta >= cfg.minStrokesForPause &&
        lastStrokeAt > 0 &&
        idleMs >= cfg.pauseAfterWriteMs
      ) {
        return { trigger: 'auto_pause', hintLevel: 1, telemetry: t };
      }

      // 3. 阶段性里程碑：连续写了不少步骤后稍作停顿，静默核对方向（无错则完全静默）。
      if (t.stroke_delta >= cfg.milestoneStrokes && idleMs >= cfg.milestoneSettleMs) {
        return { trigger: 'auto_milestone', hintLevel: 1, telemetry: t };
      }

      // 4. 一直没动笔且看题时间较长：最多温和提示一次是否需要切入方向。
      if (strokeCount === 0 && !blankPausePrompted && idleMs >= cfg.pauseBlankMs) {
        return { trigger: 'auto_pause', hintLevel: 1, telemetry: t, blankPrompt: true };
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
      telemetry,
      describePhase,
      evaluateTick,
      config: cfg,
    };
  }

  function shouldStartCollapsed(item) {
    if (!item || typeof item !== 'object') return false;
    const trigger = String(item.trigger || '');
    return trigger.startsWith('auto_');
  }

  const api = Object.freeze({
    DEFAULT_OPTIONS,
    formatDuration,
    createCompanionMonitor,
    shouldStartCollapsed,
  });

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.WhiteboardCompanion = api;
  }
})(typeof window === 'undefined' ? globalThis : window);
