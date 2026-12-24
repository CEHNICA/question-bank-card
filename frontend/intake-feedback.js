/* 录题任务的等待提示、模型能力提醒与诊断信息（纯函数，页面与 Node 测试共用）。
 *
 * 只回答界面上的三个问题：
 *   1. 录题任务多久没有新进展了 —— 该说「还在等，别当成卡死」，而不是只给一个不动的进度条；
 *   2. 当前模型是不是文字模型（不能看图）—— 开始前就说清楚公式和含图题要人工核对；
 *   3. 网友反馈问题时，「复制诊断信息」带哪些现场信息 —— 只挑白名单字段，绝不带 Key / Token。
 */
(function (root, factory) {
  const value = factory();
  if (typeof module === "object" && module.exports) module.exports = value;
  else root.QBIntakeFeedback = value;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // 超过这么久没有新的进度更新，就在界面上明说「已经等了多久」。轮询仍在继续，不需要用户刷页。
  const STALL_SECONDS = 90;
  const ACTIVE_STATES = ["queued", "running"];
  const STATE_TEXT = {
    queued: "排队中",
    running: "运行中",
    paused: "已暂停",
    failed: "未完成",
    stopped: "已停止",
    done: "已完成",
  };

  function formatWait(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    if (value < 60) return `${value} 秒`;
    if (value < 3600) return `${Math.floor(value / 60)} 分 ${value % 60} 秒`;
    return `${Math.floor(value / 3600)} 小时 ${Math.floor((value % 3600) / 60)} 分`;
  }

  function jobAgeSeconds(job, now) {
    const stamp = Date.parse(job?.updated_at || "");
    if (!Number.isFinite(stamp)) return null;
    const clock = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return Math.max(0, Math.floor((clock - stamp) / 1000));
  }

  // 只有「排队中 / 运行中」的任务才谈得上停滞；已暂停、失败、完成的任务本来就不会再动。
  function stallSeconds(job, now, threshold = STALL_SECONDS) {
    if (!job || !ACTIVE_STATES.includes(job.state)) return null;
    const age = jobAgeSeconds(job, now);
    return age !== null && age >= threshold ? age : null;
  }

  // 返回一句可以直接贴在状态行上的话；没到阈值返回空串。
  function stallNote(job, now, threshold = STALL_SECONDS) {
    const wait = stallSeconds(job, now, threshold);
    if (wait === null) return "";
    if (job.state === "queued") {
      return `已排队 ${formatWait(wait)}，后台还没开始这一份。若一直没动静，请确认题有据主程序仍在运行。`;
    }
    return `已 ${formatWait(wait)} 没有新的进度更新：可能在等模型返回，或这次请求已经超时。这不等于失败，可以再等等；一直停在同一页时，可在录题助手里暂停后继续，或复制诊断信息反馈。`;
  }

  // 文字模型（不支持看图）开始前要讲清楚后果：有文字层的页直接用 MinerU 版面块建卡，
  // 不会调用看图模型；公式、函数图像这类内容只能靠人工对照原卷核对。
  function modelCapabilityNote(config) {
    if (!config || !config.ready || config.vision) return "";
    const name = String(config.model || "").trim() || "当前模型";
    return `${name} 不能看图：有文字层的页会直接用 MinerU 版面块建卡，不调用看图模型，公式和含函数图像的题请对照原卷核对；没有文字层的页需换用支持看图的模型`;
  }

  function diagnosticText(input = {}) {
    const job = input.job || null;
    const config = input.config || null;
    const pages = Number(input.pages) || 0;
    const lines = ["题有据 · 录题诊断信息"];
    if (input.now) {
      const clock = new Date(input.now);
      if (Number.isFinite(clock.getTime())) lines.push(`时间：${clock.toISOString().slice(0, 19).replace("T", " ")}`);
    }
    lines.push(`资料：${input.name || "（未命名）"}（${pages} 页，${Number(input.count) || 0} 张题卡）`);
    if (input.paperId) lines.push(`资料编号：${input.paperId}`);
    const status = String(input.status || "").trim();
    const statusLabel = String(input.statusLabel || "").trim();
    if (status) lines.push(`原卷状态：${status}${statusLabel && statusLabel !== status ? `（${statusLabel}）` : ""}`);
    if (!job) {
      lines.push("录题任务：还没有开始");
    } else {
      const state = STATE_TEXT[job.state] || job.state || "未知";
      lines.push(`录题任务：${state} · 已核查 ${Number(job.progress) || 0} / ${pages} 页`);
      if (job.mode === "ai" || job.mode === "fast") lines.push(`调用次数：${Number(job.calls) || 0} / ${Number(job.budget) || 0}`);
      lines.push(`使用模型：${job.model || (job.mode === "local" ? "本机提取" : "未知")}`);
      if (job.updated_at) {
        const age = jobAgeSeconds(job, input.now);
        lines.push(`最近更新：${job.updated_at}${age === null ? "" : `（${formatWait(age)} 前）`}`);
      }
      if (job.message) lines.push(`任务消息：${job.message}`);
      const notes = Array.isArray(job.report?.notes) ? job.report.notes.map(String).filter(Boolean) : [];
      if (notes.length) {
        const shown = notes.slice(0, 6).join("；");
        lines.push(`提示（${notes.length} 条）：${shown}${notes.length > 6 ? "……" : ""}`);
      }
      if (job.run) lines.push(`任务编号：${job.run}`);
    }
    // 只写白名单字段：config 里可能带 token / api_key，绝不能整份拼进剪贴板。
    if (config) {
      const provider = String(config.provider || "").trim();
      const model = String(config.model || "").trim();
      const kind = config.vision ? "支持看图" : "文字模型，不看图";
      lines.push(`录题引擎：${provider ? `${provider} / ` : ""}${model || "未填写"}（${kind}${config.ready ? "" : "，未测试"}）`);
    }
    return lines.join("\n");
  }

  return {
    STALL_SECONDS,
    STATE_TEXT,
    formatWait,
    jobAgeSeconds,
    stallSeconds,
    stallNote,
    modelCapabilityNote,
    diagnosticText,
  };
});