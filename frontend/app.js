/*
 * 逐题核对页。
 * 一道题 = 一张卡：左边是原卷里这道题的截图，右边是 AI 给出的最终题面和配图。
 * 人只做三件事：对了点"通过"；字错了点"编辑"；截图范围或配图不对就拖一下。
 *
 * 交互：J/K 在题卡间移动，Enter 通过并跳到下一张，Space 放大对照原卷，
 * E 编辑，U 撤销通过，? 查看全部快捷键。题卡原卷截图上悬停会出现放大镜。
 */
const QBUpload = (() => {
  "use strict";

  const RULES = [
    { category: "photo", label: "照片", extension: /\.(jpe?g|png|webp)$/i, mime: /^image\/(jpeg|png|webp)$/i },
    { category: "pdf", label: "PDF", extension: /\.pdf$/i, mime: /^application\/pdf$/i },
    {
      category: "docx", label: "Word", extension: /\.(docx|doc)$/i,
      mime: /^(application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|application\/msword)$/i
    }
  ];

  function classifyFile(file) {
    const name = String(file?.name || "");
    const type = String(file?.type || "");
    const rule = RULES.find((candidate) => candidate.extension.test(name) || candidate.mime.test(type));
    return rule ? { category: rule.category, label: rule.label, supported: true }
      : { category: "unsupported", label: "不支持", supported: false };
  }

  function isEditingTarget(target) {
    if (!target) return false;
    if (typeof target.closest === "function") {
      return Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'));
    }
    const tag = String(target.tagName || "").toLowerCase();
    return ["input", "textarea", "select"].includes(tag) || target.isContentEditable === true;
  }

  function extractClipboardFiles(clipboardData) {
    if (clipboardData?.files?.length) return Array.from(clipboardData.files);
    const items = Array.from(clipboardData?.items || []);
    return items
      .filter((item) => item && item.kind === "file" && typeof item.getAsFile === "function")
      .map((item) => item.getAsFile())
      .filter(Boolean);
  }

  function shouldInterceptPaste(target, clipboardData) {
    if (isEditingTarget(target)) return false;
    return extractClipboardFiles(clipboardData).length > 0;
  }

  function pad(value) { return String(value).padStart(2, "0"); }

  function screenshotName(now, sequence, extension) {
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `剪贴板截图-${stamp}${sequence > 1 ? `-${sequence}` : ""}.${extension}`;
  }

  function imageExtension(file) {
    const fromName = String(file?.name || "").match(/\.(jpe?g|png|webp)$/i)?.[1]?.toLowerCase();
    if (fromName) return fromName === "jpeg" ? "jpg" : fromName;
    const subtype = String(file?.type || "").toLowerCase().split("/")[1];
    return subtype === "jpeg" ? "jpg" : (["jpg", "png", "webp"].includes(subtype) ? subtype : "png");
  }

  function isGenericClipboardImage(file) {
    if (classifyFile(file).category !== "photo") return false;
    const name = String(file?.name || "").trim();
    return !name || /^(image|clipboard|pasted-image)(?:\.(?:jpe?g|png|webp))?$/i.test(name);
  }

  function prepareClipboardFiles(fileList, now = new Date(), FileCtor = globalThis.File) {
    let screenshotSequence = 0;
    return Array.from(fileList || [], (file) => {
      if (!isGenericClipboardImage(file) || typeof FileCtor !== "function") return file;
      screenshotSequence += 1;
      return new FileCtor([file], screenshotName(now, screenshotSequence, imageExtension(file)), {
        type: file.type || `image/${imageExtension(file)}`,
        lastModified: file.lastModified || now.getTime()
      });
    });
  }

  function routeFiles(fileList) {
    const files = Array.from(fileList || []);
    const pictures = [];
    const documents = [];
    const unsupported = [];
    files.forEach((file) => {
      const info = classifyFile(file);
      if (info.category === "photo") pictures.push(file);
      else if (info.supported) documents.push(file);
      else unsupported.push(file);
    });
    return { files, pictures, documents, unsupported, accepted: files.filter((file) => classifyFile(file).supported) };
  }

  function buildClipboardBatch(fileList, now = new Date(), FileCtor = globalThis.File) {
    const files = prepareClipboardFiles(fileList, now, FileCtor);
    const items = files.map((file, index) => ({ index, file, ...classifyFile(file) }));
    const accepted = items.filter((item) => item.supported).map((item) => item.file);
    return { files, items, accepted, unsupported: items.filter((item) => !item.supported).map((item) => item.file) };
  }

  async function runConfirmedPaste(files, confirm, upload) {
    if (!files?.length) return false;
    if (!(await confirm())) return false;
    await upload(files);
    return true;
  }

  async function resolveUploadPolicy({ cloudReady = false, acknowledged = false } = {}, confirmCloud) {
    // Capture permission for this upload. Local import never depends on cloud
    // credentials or agreement to send the original document elsewhere.
    // 1.12.7: cloudReady 现在只代表「MinerU 配好了，能云端切题」。看图读题服务
    // 只在切完之后「AI 识读这题」那一步才需要，缺它不该把切题也一起关掉 ——
    // 照片没有文字层，关掉就等于导入后必然「处理失败」，而且看不出缺什么。
    const allowCloud = Boolean(cloudReady && (acknowledged || (typeof confirmCloud === "function" && await confirmCloud())));
    return Object.freeze({ parseMode: "auto", allowCloud });
  }

  function appendUploadPolicy(form, policy) {
    form.append("parse_mode", "auto");
    form.append("allow_cloud", policy?.allowCloud === true ? "1" : "0");
    if (policy?.cutOnly === true) form.append("cut_only", "1");
  }

  return {
    classifyFile, isEditingTarget, extractClipboardFiles, shouldInterceptPaste, screenshotName,
    prepareClipboardFiles, routeFiles, buildClipboardBatch, runConfirmedPaste,
    resolveUploadPolicy, appendUploadPolicy
  };
})();

const QBProgress = (() => {
  "use strict";

  const STAGES = [
    { key: "queued", label: "排队" },
    { key: "parsing", label: "MinerU 解析" },
    { key: "segmenting", label: "本机切题" },
    { key: "reading", label: "AI 读题" },
    { key: "ready", label: "待审核" }
  ];

  const VISION_DIRECT_STAGES = [
    { key: "queued", label: "排队" },
    { key: "reading", label: "AI 读题" },
    { key: "figure_followup", label: "MinerU 抠图" },
    { key: "ready", label: "待审核" }
  ];

  function safeNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
  }

  function formatDuration(value) {
    const seconds = Math.floor(safeNumber(value));
    if (seconds < 60) return `${seconds}秒`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}小时${Math.floor((seconds % 3600) / 60)}分`;
    return `${Math.floor(seconds / 86400)}天${Math.floor((seconds % 86400) / 3600)}小时`;
  }

  function formatAge(value) {
    const seconds = Math.floor(safeNumber(value));
    return seconds < 3 ? "刚刚" : `${formatDuration(seconds)}前`;
  }

  function pageRanges(chunks) {
    const ranges = Array.isArray(chunks?.active_ranges) ? chunks.active_ranges : [];
    const shown = ranges.slice(0, 3).map((item) => {
      const start = safeNumber(item?.page_start);
      const end = safeNumber(item?.page_end);
      return start === end ? `第 ${start} 页` : `第 ${start}–${end} 页`;
    });
    if (ranges.length > shown.length) shown.push(`另 ${ranges.length - shown.length} 个分片`);
    return shown.join("、");
  }

  function mineruBrief(mineru, extraSeconds = 0) {
    if (!mineru || typeof mineru !== "object") return "";
    const state = mineru.state || "";
    const waited = formatDuration(safeNumber(mineru.for_seconds) + safeNumber(extraSeconds));
    if (state === "uploading") return "正在上传到 MinerU";
    if (["submitted", "waiting-file", "pending"].includes(state)) return `MinerU 排队中 · 已等 ${waited}`;
    if (state === "running") {
      const done = safeNumber(mineru.pages);
      const total = safeNumber(mineru.total_pages);
      return total ? `MinerU 识别中 · 第 ${done}/${total} 页（${waited}）` : `MinerU 识别中 · ${waited}`;
    }
    if (state === "converting") return "MinerU 识别完了，正在打包结果";
    if (state === "downloading") return "正在取回 MinerU 结果";
    return "";
  }

  function processingPresentation(paper, options = {}) {
    const raw = paper?.processing || {};
    const extra = safeNumber(options?.extraSeconds);
    const stage = raw.stage || paper?.status || "";
    const elapsed = safeNumber(raw.elapsed_seconds) + extra;
    const idle = safeNumber(raw.idle_seconds) + extra;
    const completed = safeNumber(raw.completed, safeNumber(paper?.progress));
    const total = safeNumber(raw.total, safeNumber(paper?.total));
    const queueAhead = safeNumber(raw.queue_ahead);
    const parts = [];
    let headline = raw.stage_label || paper?.status_label || "处理中";
    const visionDirectFollowup = Boolean(
      raw.vision_direct_followup
      || (stage === "reading" && paper?.processing_plan?.mode === "vision_direct" && paper?.processing_plan?.figure_followup)
    );

    if (stage === "queued") {
      headline = queueAhead ? `排队中 · 前面还有 ${queueAhead} 项任务` : "排队中 · 即将开始";
      parts.push("程序会按任务创建顺序开始处理");
    } else if (stage === "segmenting" && raw.parsed_ahead) {
      headline = queueAhead ? `MinerU 已解析完 · 等前面 ${queueAhead} 项任务读完` : "MinerU 已解析完 · 即将读题";
      parts.push("排队时已提前完成解析，轮到它时直接切题读题");
    } else if (stage === "parsing") {
      if (raw.parsed_ahead) parts.push(`提前解析中，前面还有 ${queueAhead} 项任务`);
      if (raw.chunks && total > 0) {
        headline = `MinerU 解析中 · 已完成 ${completed}/${total} 个分片`;
        const activePages = pageRanges(raw.chunks);
        if (activePages) parts.push(`正在处理${activePages}`);
        else if (completed >= total) parts.push("所有分片均已解析，正在合并结果");
        else parts.push(`尚有 ${total - completed} 个分片等待开始`);
      } else {
        // 1.10.6: what MinerU itself reports, so a long wait says who is slow.
        const mineru = raw.mineru || null;
        const state = mineru?.state || "";
        const waited = formatDuration(safeNumber(mineru?.for_seconds) + extra);
        if (state === "uploading") {
          headline = "正在把文件传给 MinerU";
          parts.push("传完后由 MinerU 识别版面和文字");
        } else if (["submitted", "waiting-file", "pending"].includes(state)) {
          headline = `在 MinerU 排队中 · 已等 ${waited}`;
          parts.push("文件已经交给 MinerU，正在等它开始识别；要等多久看 MinerU 那边当时有多忙，题有据没有卡住。重新交会从队尾重排，不用重交");
        } else if (state === "running") {
          headline = total ? `MinerU 识别中 · 第 ${completed}/${total} 页` : "MinerU 识别中";
          parts.push(`MinerU 已开始识别 ${waited}`);
        } else if (state === "converting") {
          headline = "MinerU 识别完了，正在打包结果";
          parts.push("打包好就取回来本机切题");
        } else if (state === "downloading") {
          headline = "正在取回 MinerU 的结果";
          parts.push("取回后本机切题");
        } else {
          headline = "MinerU 解析中";
          parts.push("正在准备文件或等待 MinerU 返回；MinerU 没有提供完成百分比");
        }
      }
    } else if (stage === "segmenting") {
      headline = "本机切题中";
      parts.push("正在本机整理题号、题目范围和配图候选；这个阶段没有可靠百分比");
    } else if (stage === "reading" && paper?.processing_plan?.resume_split_mineru) {
      headline = "正在继续补切单题原图";
      const mText = mineruBrief(raw.mineru, extra);
      if (mText) parts.push(mText);
      parts.push("已有题卡可以继续查看");
    } else if (stage === "reading") {
      headline = total ? `AI 读题中 · 已完成 ${completed}/${total}` : "AI 读题中";
      if (total) {
        const remaining = Math.max(0, total - completed);
        parts.push(remaining ? `剩余 ${remaining} 道，完成的题卡会陆续出现` : "全部题目已读完，正在整理结果");
        if (remaining && raw.eta_seconds !== undefined && raw.eta_seconds !== null) {
          parts.push(`按目前速度约还需 ${formatDuration(Math.max(5, safeNumber(raw.eta_seconds)))}`);
        }
      } else parts.push("题目总数尚未确定，完成的题卡会陆续出现");
      if (visionDirectFollowup) {
        const mText = mineruBrief(raw.mineru, extra);
        parts.push(mText ? `同步${mText}` : "MinerU 同步后台抠图，文字出完后会继续计时直到配图送达");
      }
    }

    parts.push(`任务创建至今 ${formatDuration(elapsed)}`);
    parts.push(`本任务状态最近更新 ${formatAge(idle)}`);
    // 排队任务在前一份任务结束前不会改写自己的 updated_at。
    // 队列数正在下降时把这叫作“后台停滞”会误导用户，因此排队阶段不报 stale。
    const stale = stage !== "queued" && !(raw.parsed_ahead && stage === "segmenting") && idle >= 240
      ? `已有 ${formatDuration(idle)}没有新的本任务状态更新；程序仍在等待${stage === "parsing" ? " MinerU 或本机处理" : stage === "reading" ? "模型或后台处理" : "后台处理"}，这不等同于失败。`
      : "";
    const determinate = Boolean(raw.determinate && total > 0 && ["parsing", "reading"].includes(stage));
    // 1.10.7: send one file to MinerU again when that can help: its upload was
    // not picked up (waiting-file), it has been reading for minutes, or we have
    // heard nothing.  Not while MinerU says it is queueing (pending): sending
    // again only puts the file at the back of the queue (1.10.8).
    const mineruState = raw.mineru?.state || "";
    const mineruWait = raw.mineru ? safeNumber(raw.mineru.for_seconds) + extra : elapsed;
    const waitNeeded = { "": 90, submitted: 60, "waiting-file": 60, running: 300 }[mineruState];
    const canReparse = stage === "parsing" && !raw.chunks && !raw.parsed_ahead
      && waitNeeded !== undefined && mineruWait >= waitNeeded;
    const stages = visionDirectFollowup ? VISION_DIRECT_STAGES : STAGES;
    return {
      stage,
      canReparse,
      headline,
      detail: `${parts.join(" · ")}。`,
      stale,
      determinate,
      ratio: determinate ? Math.max(0, Math.min(1, completed / total)) : null,
      stages,
      stageIndex: stages.findIndex((item) => item.key === stage),
      parallelStageIndex: visionDirectFollowup ? stages.findIndex((item) => item.key === "figure_followup") : -1
    };
  }

  function backgroundProcessingPresentation(paper, questions = [], options = {}) {
    if (!paper || paper.status !== "ready") return null;
    const raw = paper.background_processing && typeof paper.background_processing === "object"
      ? paper.background_processing
      : null;
    const list = Array.isArray(questions) ? questions : [];
    const splitFromQs = list.filter((q) => q?.split_range_pending || (q?.flags || []).some((f) => {
      const text = String(f || "");
      return text.includes("MinerU") && text.includes("后台") && text.includes("范围");
    })).length;
    const parallelFromQs = list.filter((q) => Boolean(q?.parallel_figure_pending)).length;
    const activeJobsFromQs = list.filter((q) =>
      Boolean(q?.figure_job_pending || ["queued", "running"].includes(q?.figure_job?.status))
    );
    const mineruJobsFromQs = activeJobsFromQs.filter((q) => q?.figure_job?.kind === "mineru_followup").length;
    const classifyJobsFromQs = activeJobsFromQs.length - mineruJobsFromQs;

    const splitCount = raw ? safeNumber(raw.split_range_count) : splitFromQs;
    const parallelCount = raw ? safeNumber(raw.parallel_figure_count) : parallelFromQs;
    const mineruJobs = raw ? safeNumber(raw.mineru_job_count) : mineruJobsFromQs;
    const classifyJobs = raw ? safeNumber(raw.classify_job_count) : classifyJobsFromQs;
    const totalJobs = raw ? safeNumber(raw.figure_job_count) : activeJobsFromQs.length;
    if (!splitCount && !parallelCount && !totalJobs) return null;

    const phase = raw?.phase
      || (splitCount ? "split_range" : (mineruJobs || parallelCount) ? "mineru_followup" : "classify_bind");
    const extra = safeNumber(options?.extraSeconds);
    const createdMs = paper.created_at ? Date.parse(paper.created_at) : NaN;
    const fallbackElapsed = Number.isFinite(createdMs) ? Math.max(0, Math.floor((Date.now() - createdMs) / 1000)) : 0;
    const elapsed = raw && raw.elapsed_seconds !== undefined
      ? safeNumber(raw.elapsed_seconds) + extra
      : fallbackElapsed;
    const idle = raw && raw.idle_seconds !== undefined ? safeNumber(raw.idle_seconds) + extra : 0;
    const mineru = raw?.mineru || null;
    const mText = mineruBrief(mineru, extra);

    let headline = "";
    let sidebarLabel = "";
    let lead = "";
    if (phase === "split_range") {
      headline = mText ? `文字已读完 · ${mText}（核对题框与配图）` : "文字已读完 · MinerU 后台核对题框与配图中";
      sidebarLabel = "文字已出 · MinerU 核对中";
      lead = "你可以先阅读或修改文字，题框与配图送达后计时停止并自动刷新";
    } else if (phase === "mineru_followup") {
      headline = mText ? `文字已读完 · ${mText}` : "文字已读完 · MinerU 后台抠图中";
      sidebarLabel = "文字已出 · MinerU 抠图中";
      lead = "你可以先阅读或修改文字，配图送达后计时停止并自动刷新";
    } else {
      const remain = classifyJobs || totalJobs;
      headline = remain ? `文字已读完 · 后台筛选配图中（剩余 ${remain} 题）` : "文字已读完 · 后台筛选配图中";
      sidebarLabel = remain ? `配图筛选中（剩 ${remain} 题）` : "配图筛选中";
      lead = "你可以先阅读或修改文字，配图筛选完成后计时停止并自动刷新";
    }
    const parts = [lead, `任务创建至今 ${formatDuration(elapsed)}`];
    const stale = !mineru && idle >= 240
      ? `后台补图已等待 ${formatDuration(idle)}，仍在等待${phase === "classify_bind" ? "配图筛选" : " MinerU 返回"}；你也可以在题卡上手动框图或确认无图。`
      : "";
    const showStages = Boolean(raw?.vision_direct || paper?.processing_plan?.mode === "vision_direct");
    return {
      phase,
      headline,
      sidebarLabel,
      detail: `${parts.join(" · ")}。`,
      elapsed,
      stale,
      showStages,
      stages: VISION_DIRECT_STAGES,
      stageIndex: VISION_DIRECT_STAGES.findIndex((item) => item.key === "figure_followup"),
      parallelStageIndex: -1
    };
  }

  function canStopPaper(paper) {
    return ["queued", "parsing", "segmenting", "reading"].includes(paper?.status);
  }

  // A paper's bar has room for two states, not five.  done is what a person is
  // never asked about again: ticked, or already in the library exactly as it
  // reads on screen.  todo is everything else that exists — including a card
  // the reader read cleanly, because a person still has to tick it.  Cards still
  // being read belong to neither: nobody has looked at them yet.
  //
  // 这两个数只用来画颜色和算宽度。对外说的时候必须用屏幕上的词：卷名那行写的是
  // 「已入库 N · M 题待核对」，所以别再让悬停改口叫「不用再看 N」——同一份卷子同
  // 一个数字换名字，读的人只会以为程序算错了。
  //
  // These two numbers come from the server, the same ones the review page's
  // “需要核查” tab counts.  Deriving them here from green/yellow/red is what
  // produced “列表说 4 题待核对、点进去却是 25 题待核对”.
  function paperProgress(counts) {
    const c = counts || {};
    const total = c.total || 0;
    // 后端已经按“审核页那套判据”算好了；老服务没有这两个数时才退回本地推算，
    // 宁可退回也不要另立一套口径——两边各数一遍就会互相打架。
    const todo = c.todo != null ? c.todo : (c.yellow || 0) + (c.red || 0);
    const done = c.done != null ? c.done : Math.max(0, total - todo - (c.waiting || 0));
    return { total, todo, done };
  }

  function canSwitchMinerUToManual(paper) {
    return paper?.parse_mode === "mineru" && !paper.archived && !paper.demo
      && ["queued", "parsing", "segmenting"].includes(paper.status);
  }

  function canContinueAiCut(paper) {
    if (!paper || paper.archived || paper.demo) return false;
    return canSwitchMinerUToManual(paper)
      || paper.can_resume_split_mineru === true
      || (["manual", "native"].includes(paper.parse_mode) && ["ready", "failed"].includes(paper.status))
      || (paper.parse_mode === "mineru" && paper.status === "failed");
  }

  // 卷名下面那行「还有几页没切出题目」和下面绿色完成条「全部 N 题已处理完」会同时
  // 出现在一屏上。两句话说的不是一回事（有几页原卷没切出题 vs 切出来的题审完了没有），
  // 可写在一起时人只会看见「还有活没干」和「都干完了」摆在一起，以为程序前后打架。
  // 这里把那层关系直接写进句子：这几页不在上面那几道题里。
  function manualPagesNote(manualPageCount) {
    const pages = Number(manualPageCount) || 0;
    if (pages <= 0) return "";
    return `另有 ${pages} 页没切出题，可回原卷补。`;
  }

  return { STAGES, VISION_DIRECT_STAGES, formatDuration, formatAge, mineruBrief, processingPresentation, backgroundProcessingPresentation, paperProgress, canStopPaper, canSwitchMinerUToManual, canContinueAiCut, manualPagesNote };
})();

const QBReviewDiff = (() => {
  "use strict";

  const FIELD_NAMES = { stem: "题干", A: "选项 A", B: "选项 B", C: "选项 C", D: "选项 D", E: "选项 E" };
  const READER_NAMES = { a: "历史识读 1", b: "历史识读 2", c: "其他历史记录" };
  const CONTEXT = 10;

  function readingOk(reading) {
    return reading && !reading.error && typeof reading.stem === "string";
  }

  function mergeRanges(ranges) {
    return [...ranges].sort((left, right) => left.start - right.start || left.end - right.end)
      .reduce((result, range) => {
        const previous = result[result.length - 1];
        if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
        else result.push({ ...range });
        return result;
      }, []);
  }

  function analyze(question, renderer) {
    const empty = { marks: {}, observedOnly: [], hasContentDifference: false, hasVisibleMarks: false };
    if (!question || question.body_mode === "source_image" || question.edited || question.state !== "yellow" || !renderer) return empty;
    const reads = Object.entries(question.reads || {}).filter(([, reading]) => readingOk(reading));
    if (reads.length < 2) return empty;

    const marks = {};
    const observedOnly = [];
    let hasContentDifference = false;
    ["stem", "A", "B", "C", "D", "E"].forEach((field) => {
      const final = field === "stem" ? question.stem : (question.options || {})[field] || "";
      const currentRanges = [];
      reads.forEach(([readerKey, reading]) => {
        const observed = field === "stem" ? reading.stem : (reading.options || {})[field] || "";
        const comparison = renderer.compareTexts(final, observed);
        if (comparison.level !== "content") return;
        hasContentDifference = true;
        comparison.current.forEach((range) => currentRanges.push(range));
        renderer.comparisonHunks(final, observed).forEach((hunk) => {
          if (hunk.current.start !== hunk.current.end || hunk.observed.start === hunk.observed.end) return;
          const value = observed.slice(hunk.observed.start, hunk.observed.end).trim();
          if (!value) return;
          const signature = `${field}:${value}`;
          if (observedOnly.some((item) => item.signature === signature)) return;
          // A lone “、” or “和” means nothing without the words around it.
          const around = (text) => text.replace(/\s+/g, " ");
          observedOnly.push({
            signature, field, fieldName: FIELD_NAMES[field], reader: readerKey,
            readerName: READER_NAMES[readerKey] || readerKey, text: value,
            before: around(observed.slice(Math.max(0, hunk.observed.start - CONTEXT), hunk.observed.start)),
            after: around(observed.slice(hunk.observed.end, hunk.observed.end + CONTEXT)),
          });
        });
      });
      const merged = mergeRanges(currentRanges);
      if (merged.length) marks[field] = merged.map((range) => ({ ...range, kind: "is-change current" }));
    });
    return { marks, observedOnly, hasContentDifference, hasVisibleMarks: Object.keys(marks).length > 0 };
  }

  return { analyze, mergeRanges };
})();

// 1.26.38：重新切题预演那颗灰按钮的话术放在独立文件里 —— 
// 那边能直接被 Node 测，两边也不会各说一套。
const QBResegmentWording = (typeof window !== "undefined" && window.QBResegmentWording)
  ? window.QBResegmentWording
  : (typeof require === "function" ? require("./resegment-preview-wording.js") : null);

// 1.26.39：控件话术集中在一处，「更多」的悬停说明按菜单里实际有的项生成。
const QBControlWording = (typeof window !== "undefined" && window.QBControlWording)
  ? window.QBControlWording
  : (typeof require === "function" ? require("./control-wording.js") : null);

const QBResegment = (() => {
  "use strict";

  const CATEGORIES = [
    { key: "kept", label: "原样保留", detail: "来源和范围不变，不会重新识读", tone: "safe" },
    { key: "added", label: "新增题卡", detail: "新规则新找到的题卡，将进入识读", tone: "change" },
    { key: "locally_trimmed", label: "例题去解", detail: "只去除分析/解答尾部，不调用识读模型", tone: "safe" },
    { key: "range_changed", label: "范围变化", detail: "撤销旧审批并重新识读", tone: "change" },
    { key: "suspected_excluded", label: "系统移入回收站", detail: "新规则未再命中的自动题卡，可恢复", tone: "danger" },
    { key: "protected_unmatched", label: "受保护", detail: "你已通过或入库过，重新切题没有改动它，请对照原卷核对", tone: "warning" },
    { key: "too_long", label: "异常超长", detail: "范围触及安全上限，应用后需优先检查", tone: "warning" },
  ];

  function normalizeReport(value) {
    const report = value && typeof value === "object" ? value : {};
    const summary = report.summary && typeof report.summary === "object" ? report.summary : {};
    const items = report.items && typeof report.items === "object" ? report.items : {};
    return {
      readOnly: report.read_only === true,
      modelCalls: Number.isFinite(Number(report.model_calls)) ? Number(report.model_calls) : null,
      categories: CATEGORIES.map((category) => ({
        ...category,
        count: Math.max(0, Number.parseInt(summary[category.key], 10) || 0),
        items: Array.isArray(items[category.key]) ? items[category.key] : [],
      })),
      notes: Array.isArray(report.notes) ? report.notes.map(String) : [],
    };
  }

  function itemTitle(item) {
    const group = String(item?.group || "").trim();
    const number = item?.number === null || item?.number === undefined ? "题号未定" : `第 ${item.number} 题`;
    const pages = Array.isArray(item?.pages) ? item.pages.filter((page) => Number.isFinite(Number(page))).map(Number) : [];
    const pageText = pages.length ? ` · 第 ${pages.join("、")} 页` : "";
    return `${group ? `${group} · ` : ""}${number}${pageText}`;
  }

  return { CATEGORIES, normalizeReport, itemTitle };
})();

const QBNotify = (() => {
  "use strict";

  const ACTIVE = new Set(["queued", "parsing", "segmenting", "reading"]);

  // Papers that were being processed at the last look and no longer are.
  // The open paper is left out: its own view already shows the change.
  function justFinished(previousStatus, papers, openId) {
    return (papers || []).filter((paper) => {
      const before = previousStatus.get(paper.id);
      return Boolean(before) && ACTIVE.has(before) && !ACTIVE.has(paper.status) && paper.id !== openId;
    });
  }

  function finishedMessage(paper, name) {
    const c = paper.counts || {};
    const { todo } = QBProgress.paperProgress(c);
    if (paper.status === "failed") return paper.stopped ? `“${name}”已停止` : `“${name}”处理失败`;
    if (paper.status === "needs_grouping") return `“${name}”需要确认资料结构`;
    // 数的是题，单位就写「题」：原来这里写「张」，一份卷 12 道题会说成「12 张要看」。
    const bgSuffix = paper.background_processing ? "（配图仍在后台抠取）" : "";
    return `“${name}”已读完：${c.total || 0} 题${todo ? `，${todo} 题待核对` : "，全部识读完成"}${bgSuffix}`;
  }

  function title(base, unseen) {
    return unseen ? `（${unseen} 份读完）${base}` : base;
  }

  // The next paper in list order (after the open one, wrapping around) that
  // is ready and still has cards nobody has marked as passed.
  function nextToReview(papers, openId) {
    const list = papers || [];
    const start = Math.max(0, list.findIndex((paper) => paper.id === openId));
    for (let step = 1; step <= list.length; step += 1) {
      const paper = list[(start + step) % list.length];
      if (!paper || paper.id === openId || paper.status !== "ready") continue;
      const c = paper.counts || {};
      if ((c.total || 0) > (c.approved || 0)) return paper;
    }
    return null;
  }

  return { justFinished, finishedMessage, title, nextToReview };
})();

// Editing a Markdown table in the stem's text box: insert one, add a row or a
// column to the table under the cursor.
const QBTableText = (typeof window !== "undefined" && window.QBEditorHelpers?.QBTableText)
  || (typeof require === "function" ? require("./qb-editor-helpers.js").QBTableText : null);

// 新手教学：在示例试卷上一步步做一遍。每一步什么时候算做对，由这里判断。
const QBTeach = (() => {
  "use strict";

  const VERSION = 4;
  const LESSONS = [
    { key: "cut", section: "basic", title: "先切出第 1 题",
      text: "光标变成十字后，在原卷第 1 题的左上角和右下角各点一下。框出现后可直接调整，再点“保存”（S）。完整保留题干和选项。" },
    { key: "cutComplete", section: "basic", title: "完成这次切题",
      text: "第 1 题已保存。点“返回审核”（Ctrl+Enter），回到题卡。本练习保留原图，不调用 AI 识读。" },
    { key: "fix", section: "basic", title: "改好第 9 题的错字",
      text: "原卷写的是“向右移动 5 个单位”。点第 9 题的“编辑”，把 3 改成 5，再保存。" },
    { key: "tick9", section: "basic", title: "核对并通过第 9 题",
      text: "对照原卷，确认刚改的题干、选项和配图都正确，再点第 9 题左边的方框。通过后自动进入练习题库。" },
    { key: "tick", section: "basic", title: "核对并通过第 1 题",
      text: "确认第 1 题的原图完整、题型正确，再点题号左边的方框。自己的试卷通过后会自动入库；示例只进入练习题库。" },
    { key: "library", section: "basic", title: "到练习题库选题",
      text: "点击“去练习题库”，实际选题、预览并导出。本练习使用单独的题库与选题篮。" },
    { key: "basket", section: "basic", title: "选择要出的题",
      text: "在练习题库勾选题目，再打开组卷预览。" },
    { key: "export", section: "basic", title: "导出这份练习",
      text: "先核对实际 PDF 预览，再点击导出 PDF。" },
    { key: "finish", section: "basic", title: "练习完成", manual: true, final: true,
      text: "你已实际切题、编辑、核对通过、选题并导出。现在可以上传自己的试卷；遇到补图、跨页或答案问题时，再打开帮助中的对应说明。" },
    { key: "figure", section: "figure", title: "补上第 2 题的配图",
      text: "点“补选配图”，在原卷上点蓝色候选图，选择“题干”，再保存。保存后还需重新核对。" }
  ];
  const indexOf = (key) => LESSONS.findIndex((lesson) => lesson.key === key);

  function restore(saved) {
    if (!saved || typeof saved !== "object" || typeof saved.paper !== "string" || !saved.paper) return null;
    // Keep the learner's current step when the wording and shortcuts change;
    // never carry a completion claim across a course revision.
    const current = saved.version === VERSION;
    const key = indexOf(saved.lesson) >= 0 ? saved.lesson : "cut";
    const lesson = LESSONS[indexOf(key)];
    const practiceUrl = typeof saved.practiceUrl === "string" && saved.practiceUrl === `/practice/${saved.paper}`
      ? saved.practiceUrl : `/practice/${saved.paper}`;
    return { paper: saved.paper, index: indexOf(key), active: saved.active !== false, migrated: !current,
      course: lesson.section, practiceUrl,
      completed: current && saved.completed === true ? key : null };
  }

  function progress(index) {
    const lesson = LESSONS[Number.isInteger(index) && index >= 0 && index < LESSONS.length ? index : 0];
    const section = LESSONS.filter((item) => item.section === lesson.section && !item.final);
    return { lesson, label: lesson.section === "basic" ? "手工练习" : "补图练习",
      current: lesson.final ? section.length : section.findIndex((item) => item.key === lesson.key) + 1,
      total: section.length };
  }

  function nextIndex(index) {
    const lesson = LESSONS[index];
    return lesson && LESSONS[index + 1]?.section === lesson.section ? index + 1 : null;
  }

  const FIXED = /向右移动\s*5\s*个单位/;
  function lessonDone(key, event) {
    if (!event || !LESSONS.some((lesson) => lesson.key === key && !lesson.manual)) return false;
    switch (key) {
      case "cut": return event.type === "cut" && event.number === 1;
      case "cutComplete": return event.type === "cutComplete";
      case "tick": return event.type === "approve" && event.number === 1;
      case "tick9": return event.type === "approve" && event.number === 9;
      case "fix": return event.type === "text" && event.number === 9 && FIXED.test(event.stem || "");
      case "figure": return event.type === "figures" && event.number === 2 && event.figures > 0;
      default: return false;
    }
  }

  function lessonHint(key, event) {
    if (key === "fix" && event?.type === "text" && event.number === 9) return "原卷写的是“向右移动 5 个单位”。请对照后再保存。";
    if (key === "cut" && event?.type === "cut") return "这一步练第 1 题：先检查题号，再框完整题目。";
    if (key === "figure" && event?.type === "figures" && event.number === 2) return "还没有配图：点蓝色候选图，选“题干”，再保存。";
    return "";
  }

  return { VERSION, LESSONS, restore, progress, indexOf, nextIndex, lessonDone, lessonHint };
})();

// A figure can continue on the next page (a table cut by a page break).  In
// the figure editor the lower piece is a box "joined" to the figure before it;
// it is saved as a part of that figure and shown as one image.
const QBFigureJoin = (() => {
  "use strict";

  // Page, then column, then top to bottom.
  function readingOrder(boxes) {
    return [...boxes].sort((a, b) => {
      if (a.page_idx !== b.page_idx) return a.page_idx - b.page_idx;
      if (Math.abs(a.bbox[0] - b.bbox[0]) > 150) return a.bbox[0] - b.bbox[0];
      return a.bbox[1] - b.bbox[1];
    });
  }

  // The figure a joined box continues: the nearest figure before it that is
  // not itself a continuation.  A joined box with nothing before it has none.
  function joinHost(box, boxes) {
    let host = null;
    for (const item of readingOrder(boxes)) {
      if (item === box) return host;
      if (!item.join || !host) host = item;
    }
    return null;
  }

  function figuresFromBoxes(boxes) {
    const hosts = new Map();
    const figures = [];
    boxes.forEach((box) => {
      if (box.join && joinHost(box, boxes)) return;
      const item = {
        page_idx: box.page_idx, bbox: [...box.bbox], slot: box.slot,
        ...(box.label_offset ? { label_offset: { ...box.label_offset } } : {}),
        ...(box.candidate_key ? { candidate_key: box.candidate_key } : {}),
        ...(typeof box.caption === "string" ? { caption: box.caption } : {}),
        ...(typeof box.layout === "string" && box.layout ? { layout: box.layout } : {}),
        ...(typeof box.width_mm === "number" && Number.isFinite(box.width_mm) ? { width_mm: box.width_mm } : {}),
        ...(typeof box.align === "string" && box.align ? { align: box.align } : {}),
        ...(typeof box.anchor === "string" ? { anchor: box.anchor } : {}),
        ...(((box.slot === "stem" && (box.anchor_host === "analysis" || box.anchor_host === "stem")) || (typeof box.anchor === "string" && box.anchor_host)) ? { anchor_host: box.anchor_host } : {}),
        ...(typeof box.row_group === "string" ? { row_group: box.row_group } : {})
      };
      hosts.set(box, item);
      figures.push(item);
    });
    readingOrder(boxes).forEach((box) => {
      const host = box.join ? joinHost(box, boxes) : null;
      if (!host) return;
      const item = hosts.get(host);
      item.parts = [...(item.parts || []), {
        page_idx: box.page_idx, bbox: [...box.bbox],
        ...(box.candidate_key ? { candidate_key: box.candidate_key } : {})
      }];
    });
    return figures;
  }

  return { readingOrder, joinHost, figuresFromBoxes };
})();

// 专注模式里“正在看哪张卡”：阅读线平时在屏幕上方三分之一处；滚到顶时
// 贴着顶部，滚到底时一路落到底部，所以第一张和最后一张都轮得到。
const QBFocus = (() => {
  "use strict";

  // top/bottom: the visible band; scrollY: how far the page is scrolled;
  // below: how much page is left under the bottom of the screen.
  function readingLine({ top, bottom, scrollY, below }) {
    const height = bottom - top;
    const third = height / 3;
    return Math.min(bottom - 1, top + Math.min(Math.max(scrollY, 0), third) + Math.max(0, height - third - Math.max(below, 0)));
  }

  // The card under the line, or the one nearest to it.  rects: [{top, bottom}].
  function nearestToLine(rects, line) {
    let best = -1;
    let nearest = Infinity;
    rects.forEach((rect, index) => {
      const distance = rect.top > line ? rect.top - line : rect.bottom <= line ? line - rect.bottom : 0;
      if (distance < nearest) { nearest = distance; best = index; }
    });
    return best;
  }

  // A card counts as being read only while a fair share of it is on screen:
  // at least ``share`` of its height, or of the visible band for a card taller
  // than the screen.  One slid mostly under the toolbar does not.
  function mostlyVisible(rect, top, bottom, share = 0.35) {
    const visible = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
    return visible > 0 && visible >= share * Math.min(rect.bottom - rect.top, bottom - top);
  }

  return { readingLine, nearestToLine, mostlyVisible };
})();

const QBEdits = (() => {
  "use strict";

  // Compare the current form with the values shown when it opened. Returning
  // to those values clears the warning; merely opening an editor is harmless.
  function createEditGuard() {
    const entries = new Map();
    let confirming = false;
    const selected = (ids) => ids == null ? [...entries.values()]
      : ids.map((id) => entries.get(id)).filter(Boolean);
    const dirty = (entry) => JSON.stringify(entry.read()) !== entry.initial;
    return {
      track(id, read, discard, focus = () => {}) {
        entries.set(id, { read, initial: JSON.stringify(read()), discard, focus, saving: false });
      },
      release(id) { entries.delete(id); },
      setSaving(id, saving) { if (entries.has(id)) entries.get(id).saving = saving; },
      hasSaving(ids = null) { return selected(ids).some((entry) => entry.saving); },
      hasPendingWork() { return selected(null).some((entry) => entry.saving || dirty(entry)); },
      async discard(confirm, ids = null) {
        // A repeated click must not reuse the first click's permission for a
        // different destination. A save in flight must finish on this paper.
        if (confirming) return false;
        const active = selected(ids);
        if (active.some((entry) => entry.saving)) return false;
        const changed = active.filter(dirty);
        confirming = true;
        try {
          if (changed.length && !(await confirm(changed.length))) {
            changed[0].focus();
            return false;
          }
          active.forEach((entry) => entry.discard());
          return true;
        } finally { confirming = false; }
      }
    };
  }

  function protectBeforeUnload(event, guard) {
    if (!guard.hasPendingWork()) return false;
    event.preventDefault();
    event.returnValue = "";
    return true;
  }

  // Return a proposed form value only when a reviewed range still matches.
  // This helper performs no save, approval, or change to the original string.
  function reviewedPrefill(original, prefill) {
    const source = String(original ?? "");
    if (!prefill || typeof prefill.value !== "string") return null;
    const ranged = prefill.start !== undefined || prefill.end !== undefined;
    const start = ranged ? prefill.start : 0;
    const end = ranged ? prefill.end : source.length;
    const splitsCharacter = (index) => index > 0 && index < source.length
      && /[\uD800-\uDBFF]/.test(source[index - 1]) && /[\uDC00-\uDFFF]/.test(source[index]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > source.length
      || splitsCharacter(start) || splitsCharacter(end)
      || (ranged && (typeof prefill.before !== "string" || source.slice(start, end) !== prefill.before))
      || (!ranged && prefill.before !== undefined && prefill.before !== source)) return null;
    return { value: source.slice(0, start) + prefill.value + source.slice(end), start, end: start + prefill.value.length };
  }

  return { createEditGuard, protectBeforeUnload, reviewedPrefill };
})();

const QBRegionAssist = (() => {
  "use strict";
  function recommendedPrefill(question, read) {
    const r = read?.recommendation;
    if (read?.status !== "done" || r?.status !== "recommended"
      || !["stem", "A", "B", "C", "D", "E"].includes(r.field)
      || typeof r.before !== "string" || typeof r.after !== "string" || !r.after.trim()
      || r.after !== read.text || typeof r.field_text !== "string"
      || !Number.isInteger(r.start) || !Number.isInteger(r.end)) return null;
    const original = String(r.field === "stem" ? question.stem || "" : question.options?.[r.field] || "");
    if (original !== r.field_text || r.start < 0 || r.end < r.start || r.end > original.length
      || original.slice(r.start, r.end) !== r.before) return null;
    const splitsCharacter = (index) => index > 0 && index < original.length
      && /[\uD800-\uDBFF]/.test(original[index - 1]) && /[\uDC00-\uDFFF]/.test(original[index]);
    if (splitsCharacter(r.start) || splitsCharacter(r.end)) return null;
    if (r.before ? original.indexOf(r.before) !== r.start || original.indexOf(r.before, r.start + 1) !== -1
      : original !== "" || r.field === "stem" || r.start !== 0 || r.end !== 0) return null;
    return { field: r.field, value: r.after, start: r.start, end: r.end, before: r.before };
  }
  return { recommendedPrefill };
})();

// 1.26.33：把读出来的字送进剪贴板。浏览器接口不给用时（窗口没有焦点、没有权限），
// 退回到隐藏文本框那种老办法；两条路都不通就老实说不行，别让老师以为复制成功了。
const QBClipboard = (() => {
  "use strict";
  const FALLBACK_HINT = "这个浏览器不让程序自动复制，请点「复制到剪贴板」自己复制一次。";
  async function copyText(text, env = (typeof globalThis === "object" ? globalThis : {})) {
    const value = String(text ?? "");
    if (!value) return { ok: false, error: "没有文字可复制。" };
    const clipboard = env?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      try { await clipboard.writeText(value); return { ok: true, how: "clipboard" }; }
      catch (error) { /* 落到下面那条老路 */ }
    }
    const doc = env?.document;
    if (doc?.body && typeof doc.execCommand === "function") {
      try {
        const area = doc.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "0";
        area.style.opacity = "0";
        doc.body.append(area);
        area.focus();
        area.select();
        const copied = doc.execCommand("copy");
        area.remove();
        if (copied) return { ok: true, how: "fallback" };
      } catch (error) { /* 落到失败 */ }
    }
    return { ok: false, error: FALLBACK_HINT };
  }
  return { copyText, FALLBACK_HINT };
})();

const QBRegionWait = (() => {
  const REQUEST_TIMEOUT_MS = 15000;
  const JOB_TIMEOUT_MS = 120000;
  function abortError(message = "已取消本次识读，原题没有改变。") {
    const error = new Error(message); error.name = "AbortError"; return error;
  }
  async function boundedRequest(task, { timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
    const controller = new AbortController();
    let timer, onAbort;
    const stopped = new Promise((_, reject) => {
      onAbort = () => { controller.abort(); reject(abortError()); };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        controller.abort();
        const error = new Error("本机服务没有及时回应，请检查软件是否仍在运行，再重试。原题没有改变。");
        error.name = "TimeoutError"; reject(error);
      }, timeoutMs);
    });
    try {
      if (signal?.aborted) return await stopped;
      return await Promise.race([Promise.resolve().then(() => task(controller.signal)), stopped]);
    } finally {
      clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
    }
  }
  function deadline(read, observedAt = Date.now()) {
    const supplied = Date.parse(read?.deadline_at);
    if (Number.isFinite(supplied)) return supplied;
    const created = Date.parse(read?.created_at);
    return (Number.isFinite(created) ? created : observedAt) + JOB_TIMEOUT_MS;
  }
  function isExpired(read, observedAt = Date.now(), now = Date.now()) {
    return ["queued", "running"].includes(read?.status) && now >= deadline(read, observedAt);
  }
  function sameVersion(question, revision) {
    return Boolean(question && Number(question.content_revision || 0) === Number(revision || 0));
  }
  return { REQUEST_TIMEOUT_MS, JOB_TIMEOUT_MS, boundedRequest, deadline, isExpired, sameVersion, abortError };
})();

const QBManualCrop = (() => {
  // Question numbers belong to their group. An automatic group choice must
  // avoid every currently visible number until the server resolves the group.
  // 题号上限：原来卡在 999，用户 2026-12-01 反馈「只能写入 1~999 序号」。
  // 合书后同一题组里的题号会一路往上走，999 先撞上；后端已放宽到同一个数。
  const MAX_CROP_QUESTION_NUMBER = 9999;
  function nextCropNumber(questions, start = 1, groupId = null) {
    const used = new Set((questions || []).filter((q) => groupId == null || Number(q.group?.id) === Number(groupId))
      .map((q) => Number(q.number)));
    const first = Number.isInteger(start) && start >= 1 && start <= MAX_CROP_QUESTION_NUMBER ? start : 1;
    for (let i = 0; i < MAX_CROP_QUESTION_NUMBER; i += 1) {
      const number = (first - 1 + i) % MAX_CROP_QUESTION_NUMBER + 1;
      if (!used.has(number)) return number;
    }
    return null;
  }
  function cropDraftSnapshot(boxes, number = "", group = "", ignored = []) {
    return { number: String(number), group: String(group), boxes: (boxes || []).map((box) => ({
      page_idx: box.page_idx, bbox: [...box.bbox],
      ...(box.slot ? { slot: box.slot } : {}), ...(box.join ? { join: true } : {}),
      ...(box.label_offset ? { label_offset: { ...box.label_offset } } : {}),
      ...(typeof box.caption === "string" && box.caption.trim() ? { caption: box.caption.trim() } : {}),
      ...(typeof box.layout === "string" && box.layout ? { layout: box.layout } : {}),
      ...(typeof box.width_mm === "number" && Number.isFinite(box.width_mm) ? { width_mm: box.width_mm } : {}),
      ...(typeof box.align === "string" && box.align ? { align: box.align } : {}),
      ...(typeof box.anchor === "string" && box.anchor.trim() ? { anchor: box.anchor.trim() } : {}),
      ...(typeof box.row_group === "string" && box.row_group.trim() ? { row_group: box.row_group.trim() } : {})
    })), ignored: [...ignored].sort() };
  }
  function moveCropBox(bbox, dx, dy) {
    const [x0, y0, x1, y1] = bbox;
    const x = Math.max(-x0, Math.min(1000 - x1, dx));
    const y = Math.max(-y0, Math.min(1000 - y1, dy));
    return [x0 + x, y0 + y, x1 + x, y1 + y].map((value) => Math.round(value * 10) / 10);
  }
  function resizeCropBox(bbox, dLeft = 0, dTop = 0, dRight = 0, dBottom = 0, minSize = 12) {
    let [x0, y0, x1, y1] = bbox;
    const minW = Math.min(minSize, Math.max(1, x1 - x0));
    const minH = Math.min(minSize, Math.max(1, y1 - y0));
    if (dLeft) x0 = Math.max(0, Math.min(x1 - minW, x0 + dLeft));
    if (dRight) x1 = Math.min(1000, Math.max(x0 + minW, x1 + dRight));
    if (dTop) y0 = Math.max(0, Math.min(y1 - minH, y0 + dTop));
    if (dBottom) y1 = Math.min(1000, Math.max(y0 + minH, y1 + dBottom));
    return [x0, y0, x1, y1].map((value) => Math.round(value * 10) / 10);
  }
  function orderedFigureIndices(boxes, pageIdx = null) {
    const entries = [];
    (boxes || []).forEach((box, index) => {
      if (!box || !Array.isArray(box.bbox) || box.bbox.length !== 4) return;
      if (pageIdx !== null && pageIdx !== undefined && box.page_idx !== pageIdx) return;
      const [x0, y0, x1, y1] = box.bbox;
      entries.push({ index, x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h: Math.max(1, y1 - y0) });
    });
    entries.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0 || a.index - b.index);
    const rows = [];
    entries.forEach((item) => {
      let placed = null;
      for (const row of rows) {
        const overlaps = row.items.some((other) => {
          const ov = Math.min(item.y1, other.y1) - Math.max(item.y0, other.y0);
          const minH = Math.min(item.h, other.h);
          const maxH = Math.max(item.h, other.h);
          return (minH > 0 && ov / minH >= 0.3) || Math.abs(item.cy - other.cy) <= 0.35 * maxH;
        });
        if (overlaps) { placed = row; break; }
      }
      if (placed) placed.items.push(item);
      else rows.push({ items: [item] });
    });
    rows.forEach((row) => {
      row.items.sort((a, b) => a.cx - b.cx || a.x0 - b.x0 || a.index - b.index);
      row.top = Math.min(...row.items.map((item) => item.y0));
    });
    rows.sort((a, b) => a.top - b.top);
    return rows.flatMap((row) => row.items.map((item) => item.index));
  }
  function pickSpatialNeighborBox(boxes, currentIndex, direction, pageIdx = null) {
    const order = orderedFigureIndices(boxes, pageIdx);
    if (!order.length) return null;
    if (!order.includes(currentIndex)) return order[0];
    if (order.length === 1) return null;
    const curBox = boxes[currentIndex].bbox;
    const curCx = (curBox[0] + curBox[2]) / 2;
    const curCy = (curBox[1] + curBox[3]) / 2;
    let best = null;
    let bestScore = Infinity;
    let bestDist = Infinity;
    order.forEach((idx) => {
      if (idx === currentIndex) return;
      const b = boxes[idx].bbox;
      const dx = (b[0] + b[2]) / 2 - curCx;
      const dy = (b[1] + b[3]) / 2 - curCy;
      let match = false;
      let score = Infinity;
      if (direction === "ArrowRight" && dx > 1) { match = true; score = dx + 2.5 * Math.abs(dy); }
      else if (direction === "ArrowLeft" && dx < -1) { match = true; score = -dx + 2.5 * Math.abs(dy); }
      else if (direction === "ArrowDown" && dy > 1) { match = true; score = dy + 2.5 * Math.abs(dx); }
      else if (direction === "ArrowUp" && dy < -1) { match = true; score = -dy + 2.5 * Math.abs(dx); }
      if (!match) return;
      const dist = Math.hypot(dx, dy);
      if (score < bestScore - 0.01 || (Math.abs(score - bestScore) <= 0.01 && dist < bestDist)) {
        best = idx;
        bestScore = score;
        bestDist = dist;
      }
    });
    return best;
  }
  function quickFillLabels(preset, count) {
    const n = Math.max(0, Number(count) || 0);
    if (preset === "tiangan") {
      const seq = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
      return Array.from({ length: n }, (_, i) => seq[i] || `图${i + 1}`);
    }
    if (preset === "alpha") {
      const seq = ["(a)", "(b)", "(c)", "(d)", "(e)", "(f)", "(g)", "(h)"];
      return Array.from({ length: n }, (_, i) => seq[i] || `(${i + 1})`);
    }
    return Array.from({ length: n }, (_, i) => `图${i + 1}`);
  }
  function cropShortcutAction(event, context = {}) {
    if (!context.open || context.saving || context.closing || context.otherDialog || context.menuOpen
      || context.editing || event.defaultPrevented || event.isComposing || event.keyCode === 229) return null;
    const modified = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.altKey || (event.ctrlKey && event.metaKey)) return null;
    if (modified) {
      if (key === "s" && !event.shiftKey && !event.repeat && context.mode === "new"
        && !context.practiceRead) return "complete";
      if (key === "Enter" && !event.shiftKey && !event.repeat && !context.practiceRead && context.mode !== "view") {
        return context.mode === "new" ? "complete" : "save";
      }
      if (!context.onControl && key === "z" && ["new", "regions", "figures"].includes(context.mode)) return event.shiftKey ? "redo" : "undo";
      if (!context.onControl && ["new", "regions", "figures"].includes(context.mode)
        && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
        if (event.shiftKey) {
          if (key === "ArrowLeft") return "resize-left-dec";
          if (key === "ArrowRight") return "resize-left-inc";
          if (key === "ArrowUp") return "resize-top-dec";
          if (key === "ArrowDown") return "resize-top-inc";
        } else {
          if (key === "ArrowLeft") return "resize-right-dec";
          if (key === "ArrowRight") return "resize-right-inc";
          if (key === "ArrowUp") return "resize-bottom-dec";
          if (key === "ArrowDown") return "resize-bottom-inc";
        }
      }
      return null;
    }
    if (context.onControl) return null;
    if (context.mode === "figures") {
      if ((key === "/" || key === "F2" || (key === "Enter" && !event.shiftKey)) && !event.repeat) return "edit-caption";
      if (key === "m" && !event.shiftKey && !event.repeat) return "open-slot-menu";
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
        const dir = key.slice(5).toLowerCase();
        return event.shiftKey ? `move-${dir}` : `select-${dir}`;
      }
    }
    if (!event.shiftKey && (key === "Enter" || key === "s") && context.mode === "new"
      && context.canvasFocused && !event.repeat && !context.practiceRead) return "next";
    if (key === "PageUp") return "previous-page";
    if (key === "PageDown") return "next-page";
    if (key === " ") return "pan";
    if (["+", "="].includes(key)) return "zoom-in";
    if (["-", "_"].includes(key)) return "zoom-out";
    if (key === "0") return "fit";
    if (key === "w") return "width";
    if (["Delete", "Backspace"].includes(key) && context.mode !== "view") return "delete";
    return null;
  }
  return {
    nextCropNumber, cropDraftSnapshot, moveCropBox, resizeCropBox,
    orderedFigureIndices, pickSpatialNeighborBox, quickFillLabels, cropShortcutAction
  };
})();

const QBReviewGuidance = (() => {
  "use strict";
  function historicalParseReason(paper) {
    if (paper?.status !== "ready") return false;
    return [
      "本地文字层没有可靠题卡，按本次授权尝试已配置的 MinerU。",
      "已从本地文字层准备题卡，请对照原卷核对；未切出的页面可手工补充。",
      "单张图片先整图识读；MinerU 后台补原图。",
      "未配 MinerU，先用整张图片识读。",
      "小截图先整图识读；MinerU 后台补原图。",
      "未配 MinerU，先用整张截图识读。",
      "小尺寸截图已先交由看图读题模型整图识读；MinerU 同时切出每题原图并抠图。",
      "未配置 MinerU，已直接将单张截图整图交由看图读题模型识读；多题时暂用整张截图作原图。"
    ].includes(paper.processing_plan?.fallback_reason);
  }
  return { historicalParseReason };
})();

const QBCutReading = (() => {
  "use strict";

  function hasCurrentReading(q) {
    const suggestion = q.ocr_suggestion;
    return Boolean(suggestion && suggestion.revision === q.content_revision
      && !suggestion.error && String(suggestion.stem || "").trim());
  }

  function hasCurrentReadingFailure(q) {
    const suggestion = q.ocr_suggestion;
    return Boolean(q && q.body_mode === "source_image" && suggestion
      && suggestion.revision === q.content_revision && String(suggestion.error || "").trim());
  }

  // 1.26.47：这道题还能不能让 AI 识读 —— 后端给的判定，页面照着做。
  // 撤回过的入库记录、已经有字的题，前端自己看不出来，只能听后端的。
  function cutReadingGuard(q) {
    const guard = q && q.cut_reading_guard ? q.cut_reading_guard : {};
    return { blocked: Boolean(guard.blocked), reason: String(guard.reason || "") };
  }

  function cutReadingSummary(questions = []) {
    const imageSaved = questions.filter((q) => q.body_mode === "source_image" && q.regions?.length);
    // NOTE: 后端识读成功后会把题卡直接转为 text/manual，若仍有原图裁片在识读或待识读，
    // 需要把已转文字的切题卡片一并计入分母和已完成数，避免分母缩水且已完成恒为 0。
    const manualText = imageSaved.length
      ? questions.filter((q) => q.body_mode === "text" && q.processing_mode === "manual" && q.regions?.length)
      : [];
    const saved = [...imageSaved, ...manualText];
    const pendingList = questions.filter((q) => q.ocr_pending
      && (q.body_mode === "source_image" || (q.body_mode === "text" && q.processing_mode === "manual")));
    const eligible = imageSaved.filter((q) => !q.ocr_pending && !q.approved && !q.publication
      && !hasCurrentReading(q) && !cutReadingGuard(q).blocked);
    const failedCards = imageSaved.filter((q) => !q.ocr_pending && hasCurrentReadingFailure(q));
    const failedRetry = failedCards.filter((q) => !q.approved && !q.publication && !cutReadingGuard(q).blocked);
    const done = imageSaved.filter((q) => !q.ocr_pending && (
      Boolean(q.approved)
      || Boolean(q.publication)
      || hasCurrentReading(q)
      || (!hasCurrentReadingFailure(q) && cutReadingGuard(q).blocked)
    )).length
      + manualText.filter((q) => !q.ocr_pending).length;
    return {
      saved: saved.length,
      pending: pendingList.length,
      done,
      failed: failedCards.length,
      failedIds: failedRetry.map((q) => q.id),
      remaining: eligible.length,
      eligibleIds: eligible.map((q) => q.id),
      revisions: Object.fromEntries(eligible.map((q) => [String(q.id), q.content_revision])),
      stage: pendingList.length || eligible.length ? 2 : questions.length ? 3 : 1,
    };
  }

  function cutReadingRequest(questions, questionIds = null, revision = null) {
    const summary = cutReadingSummary(questions);
    const ids = Array.isArray(questionIds) ? summary.eligibleIds.filter((id) => questionIds.includes(id)) : summary.eligibleIds;
    return { question_ids: ids, revisions: Object.fromEntries(ids.map((id) => [String(id), summary.revisions[String(id)]])),
      ...(Number.isInteger(revision) ? { revision } : {}) };
  }

  function showCutReadingStage(paper, summary) {
    return Boolean(paper && !paper.demo && ["ready", "failed", "reading"].includes(paper.status)
      && (summary.saved || summary.pending || ["manual", "native"].includes(paper.parse_mode)));
  }
  return { hasCurrentReading, hasCurrentReadingFailure, cutReadingGuard, cutReadingSummary, cutReadingRequest, showCutReadingStage };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = { ...QBUpload, ...QBProgress, ...QBReviewDiff, ...QBResegment, ...QBNotify, ...QBFigureJoin, ...QBFocus,
    ...QBEdits,
    ...QBRegionAssist,
    ...QBRegionWait,
    QBClipboard,
    ...QBManualCrop,
    ...QBCutReading,
    ...QBReviewGuidance,
    insertTableText: QBTableText.insert, growTableText: QBTableText.grow,
    TEACH_LESSONS: QBTeach.LESSONS, lessonDone: QBTeach.lessonDone, lessonHint: QBTeach.lessonHint,
    restoreTeaching: QBTeach.restore, teachingProgress: QBTeach.progress };
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const R = window.QBRender;
  const OPTION_KEYS = R?.OPTION_KEYS || ["A", "B", "C", "D", "E", "F", "G", "H"];
  const CHOICE = new Set(["single_choice", "multiple_choice"]);
  const TYPE_NAMES = { single_choice: "单选题", multiple_choice: "多选题", fill_blank: "填空题", true_false: "判断题", free_response: "解答题", unknown: "题型未定" };
  const SLOT_NAMES = { stem: "题干", ...Object.fromEntries(OPTION_KEYS.map((key) => [key, `选项${key}`])) };
  const FILTERS = [
    { key: "all", label: "全部" },
    { key: "todo", label: "需要核查" },
    { key: "doubt", label: "存疑", title: "只看 AI 读题不完整、读取报错、配图阻塞或 MinerU 旁证有差异的题卡" },
    { key: "approved", label: "已入库", title: "题库里已经有这道题的记录（打了勾的，或原来就放着的）" },
    // AI 助手（tiyouju 命令行）打的勾：只在有这样的题时出现，方便人抽查。
    { key: "ai", label: "AI 通过", optional: true }
  ];
  const ACTIVE_STATUS = new Set(["queued", "parsing", "segmenting", "reading"]);
  // Papers that finished in the background while another one was open.  The
  // window title counts them, so a reviewer who uploaded a batch sees from
  // the taskbar when the next paper is ready.
  const finishedUnseen = new Set();
  const BASE_TITLE = document.title;

  const state = {
    status: null, papers: [], paperId: null, paper: null, questions: [], filter: "all",
    archivedPapers: [], archiveNextOffset: null, archiveLoading: false, restoringPaperId: null,
    rendered: new Map(), editing: new Set(), expanded: new Set(), pollTimer: null, figureJobTimer: null, listTimer: null,
    // autoExpanded：J/K 跳过去时自动展开的已通过题，离开时收回；手动展开的不在里面。
    autoExpanded: new Set(), autoExpand: readPref("qb-auto-expand", "1") === "1",
    current: null, lens: readPref("qb-lens", "1") === "1", focus: false, followHold: false,
    deleteBusy: false, trashBusy: false, approveAllBusy: false,
    cropDraftAttention: new Map(),
    // 入库进行中：{ paperId, done, total }，按钮上显示进度。
    publishing: null,
    multiPaperIds: new Set(),
    paperAnchorId: "",
    batchPaperTargets: []
  };
  const editGuard = QBEdits.createEditGuard();
  const splitCanvas = window.QBIntakeSplitCanvas?.createController?.({
    $,
    el,
    getPaper: () => state.paper,
    getQuestions: () => state.questions,
    getCurrentId: () => state.current,
    onSelectQuestion: (qid) => {
      const targetQ = questionById(qid);
      if (!targetQ) return;
      if (isApproved(targetQ) && !state.expanded.has(qid)) {
        state.expanded.add(qid);
        renderCards();
      }
      setCurrent(qid, { scroll: true, focus: true });
    },
    onEditRegions: (qid, pageIdx, regionIndex) => {
      const targetQ = questionById(qid);
      if (!targetQ) return;
      openPageDialog("regions", targetQ, { page: pageIdx, focusRegionIndex: regionIndex });
    },
    onOpenCutDialog: (pageIdx) => {
      if (!state.paper?.pages?.length) return;
      openPageDialog("view", null, { page: pageIdx });
    },
    onSwitchToManual: () => void switchToManual()
  }) || null;
  const splitUserToggledPapers = new Set();
  if (splitCanvas) {
    splitCanvas.bindEvents();
    const wideDesktop = typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1120px)").matches
      : (window.innerWidth || 0) >= 1120;
    const savedSplit = readPref("qb-split-canvas", wideDesktop ? "1" : "0") === "1";
    splitCanvas.setOpen(wideDesktop && savedSplit, { render: false });
    $("splitCanvasToggle")?.addEventListener("click", () => {
      if (state.paperId) splitUserToggledPapers.add(state.paperId);
      writePref("qb-split-canvas", splitCanvas.isOpen() ? "1" : "0");
    });
    $("splitCanvasClose")?.addEventListener("click", () => {
      if (state.paperId) splitUserToggledPapers.add(state.paperId);
      writePref("qb-split-canvas", "0");
    });
  }

  // ---------------------------------------------------------------- 小工具

  function readPref(key, fallback) {
    try { return window.localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  }

  function writePref(key, value) {
    try { window.localStorage.setItem(key, value); } catch { /* 浏览器禁止存储时只在本页有效 */ }
  }

  // 1.12.6：顶栏「正式题库」是整页跳转，筛选、当前题和展开的卡片原本只活在内存里，
  // 从题库点回「录入终审」就回到默认位置。写进 sessionStorage，落地时再读回来。
  // 用 sessionStorage 而不是 localStorage：换一台机器、隔一天回来，不该被旧现场劫持。
  const REVIEW_STATE_KEY = "qb-review-state";

  function storedReviewContexts() {
    try {
      const value = JSON.parse(window.sessionStorage.getItem(REVIEW_STATE_KEY) || "null");
      if (value?.papers && typeof value.papers === "object") return value;
      // Upgrade the single-paper context written by earlier versions.
      return value?.paperId ? { activePaperId: value.paperId, papers: { [value.paperId]: value } } : { activePaperId: null, papers: {} };
    } catch { return { activePaperId: null, papers: {} }; }
  }

  function reviewViewportAnchor() {
    const cards = cardNodes();
    const line = viewTop() + 10;
    const card = cards.find((item) => item.getBoundingClientRect().bottom > line)
      || cards.find((item) => Number(item.dataset.id) === state.current);
    if (!card) return { questionId: state.current, offset: 0 };
    return { questionId: Number(card.dataset.id), offset: Math.round(card.getBoundingClientRect().top - viewTop()) };
  }

  function saveReviewState() {
    if (!state.paperId || (state.paper && state.paper.id !== state.paperId)) return;
    try {
      const saved = storedReviewContexts();
      saved.activePaperId = state.paperId;
      saved.papers[state.paperId] = {
        filter: state.filter, current: state.current, expanded: [...state.expanded],
        finderQuery: $("reviewFindInput")?.value || "", viewport: reviewViewportAnchor(), scrollY: Math.round(window.scrollY), savedAt: Date.now()
      };
      window.sessionStorage.setItem(REVIEW_STATE_KEY, JSON.stringify(saved));
    } catch { /* 浏览器禁止存储时只在本页有效 */ }
  }

  function readReviewState(paperId = null) {
    const saved = storedReviewContexts();
    const id = paperId || saved.activePaperId;
    return id ? (saved.papers?.[id] ? { ...saved.papers[id], paperId: id } : null) : null;
  }

  function clearStaleReviewPaper(paperId) {
    if (!paperId) return;
    try {
      const saved = storedReviewContexts();
      if (saved.papers && Object.prototype.hasOwnProperty.call(saved.papers, paperId)) {
        delete saved.papers[paperId];
      }
      if (saved.activePaperId === paperId) {
        saved.activePaperId = null;
      }
      window.sessionStorage.setItem(REVIEW_STATE_KEY, JSON.stringify(saved));
    } catch { /* 浏览器禁止存储时忽略 */ }
  }

  function restoreReviewState(saved) {
    if (!saved) return;
    (Array.isArray(saved.expanded) ? saved.expanded : [])
      .filter((id) => questionById(id)).forEach((id) => state.expanded.add(id));
    if (FILTERS.some((filter) => filter.key === saved.filter)) state.filter = saved.filter;
    renderPaper();
    if ($("reviewFindInput")) $("reviewFindInput").value = saved.finderQuery || "";
    renderReviewFinder();
    const current = questionById(saved.current);
    const anchorId = saved.viewport?.questionId ?? saved.current;
    const anchor = questionById(anchorId);
    if ((saved.current != null && !current) || (anchorId != null && !anchor)) {
      toast("上次定位的题目已不存在，可能已删除或拆合替代。请用“找题”重新定位。", "warning");
      return;
    }
    if (current && visible(current)) setCurrent(current.id, { focus: true });
    if (anchor && visible(anchor)) requestAnimationFrame(() => {
      const card = document.querySelector(`.card[data-id="${anchor.id}"]`);
      if (!card) return;
      card.scrollIntoView({ block: "start", behavior: "instant" });
      const desired = viewTop() + Number(saved.viewport?.offset || 0);
      window.scrollBy({ top: card.getBoundingClientRect().top - desired, behavior: "instant" });
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function icon(name, extra = "") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", `icon ${extra}`.trim());
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#i-${name}`);
    svg.append(use);
    return svg;
  }

  function button(label, className, onClick, title, { key, iconName } = {}) {
    const node = el("button", `button ${className || ""}`.trim());
    node.type = "button";
    if (iconName) node.append(icon(iconName));
    node.append(document.createTextNode(label));
    if (key) node.append(el("span", "kbd-hint", key));
    if (title) node.title = title;
    node.addEventListener("click", onClick);
    return node;
  }

  const intentPaperPrefetch = new Map();
  const BOOT_PREFETCH_TTL_MS = 8000;
  const INTENT_PREFETCH_TTL_MS = 3500;
  const PAPER_DETAIL_URL_RE = /^\/api\/papers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let earlyBootApplied = null;

  function invalidatePrefetchCaches() {
    intentPaperPrefetch.clear();
    if (window.__qbBootPrefetch?.requests) {
      window.__qbBootPrefetch.requests = {};
    }
  }

  function takePrefetchedRequest(path) {
    const now = Date.now();
    const boot = window.__qbBootPrefetch;
    if (boot?.requests && now - (boot.createdAt || 0) < BOOT_PREFETCH_TTL_MS) {
      const entry = boot.requests[path];
      if (entry?.promise) {
        entry.usesLeft = (entry.usesLeft || 1) - 1;
        if (entry.usesLeft <= 0) delete boot.requests[path];
        return entry.promise;
      }
    }
    const intent = intentPaperPrefetch.get(path);
    if (intent) {
      intentPaperPrefetch.delete(path);
      if (now - intent.createdAt < INTENT_PREFETCH_TTL_MS) return intent.promise;
    }
    return null;
  }

  function readBootPageHint(paperId) {
    if (!paperId) return null;
    try {
      const raw = window.sessionStorage.getItem("qb-boot-page-hints");
      const hints = raw ? JSON.parse(raw) : null;
      const hint = hints && hints[paperId];
      if (hint && typeof hint === "object") return hint;
    } catch { /* ignore storage errors */ }
    return null;
  }

  function preloadPaperPreviewImage(paperId, pagesVersion = "", fallbackPageIdx = 0) {
    if (typeof Image !== "function" || !paperId) return;
    const hint = readBootPageHint(paperId);
    const pageIdx = Number.isInteger(hint?.pageIdx) && hint.pageIdx >= 0
      ? hint.pageIdx
      : (Number.isInteger(fallbackPageIdx) && fallbackPageIdx >= 0 ? fallbackPageIdx : 0);
    const ver = String(pagesVersion || hint?.pagesVersion || "");
    const url = `/api/papers/${paperId}/pages/${pageIdx}/preview${ver ? `?v=${encodeURIComponent(ver)}` : ""}`;
    const img = new Image();
    img.decoding = "async";
    try { img.fetchPriority = "high"; } catch { /* optional hint */ }
    img.src = url;
  }

  function prefetchPaperOnIntent(paper) {
    if (!paper?.id || paper.id === state.paperId) return;
    const path = `/api/papers/${paper.id}`;
    const existing = intentPaperPrefetch.get(path);
    if (existing && Date.now() - existing.createdAt < INTENT_PREFETCH_TTL_MS) return;
    const firstPageIdx = Array.isArray(paper.pages) && paper.pages.length ? paper.pages[0]?.page_idx : 0;
    preloadPaperPreviewImage(paper.id, paper.pages_version || "", firstPageIdx);
    const promise = (window.QBApi?.request
      ? window.QBApi.request(path, { method: "GET", cache: "no-cache" })
      : fetch(path, { method: "GET", cache: "no-cache" }).then(async (resp) => {
          let data = {};
          try { data = await resp.json(); } catch { /* empty */ }
          if (!resp.ok) {
            const err = new Error(data.error || `请求失败（${resp.status}）`);
            err.status = resp.status;
            err.data = data;
            throw err;
          }
          return data;
        }));
    promise.catch(() => {});
    intentPaperPrefetch.set(path, { promise, createdAt: Date.now() });
    if (intentPaperPrefetch.size > 6) {
      intentPaperPrefetch.delete(intentPaperPrefetch.keys().next().value);
    }
  }

  function clearBootGuard() {
    document.documentElement?.classList?.remove("qb-boot-paper");
  }

  function showCardsSkeleton() {
    const container = $("cards");
    if (!container || container.querySelector(".card") || container.querySelector(".tug-card-skeleton")) return;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 3; i += 1) {
      const skel = el("div", "tug-card-skeleton");
      skel.setAttribute("aria-hidden", "true");
      const head = el("div", "tug-skel-head");
      head.append(el("span", "tug-skel-bar tug-skel-chip"), el("span", "tug-skel-bar tug-skel-tag"));
      skel.append(
        head,
        el("span", "tug-skel-bar tug-skel-line"),
        el("span", "tug-skel-bar tug-skel-line is-mid"),
        el("span", "tug-skel-bar tug-skel-line is-short")
      );
      frag.append(skel);
    }
    container.append(frag);
  }

  function clearCardsSkeleton() {
    const container = $("cards");
    if (!container) return;
    container.querySelectorAll(".tug-card-skeleton").forEach((node) => node.remove());
  }

  async function api(path, { method = "GET", body, form, headers, signal, cache } = {}) {
    const normalizedMethod = String(method || "GET").toUpperCase();
    if (normalizedMethod !== "GET") {
      if (!String(path || "").startsWith("/api/update/") && !String(path || "").startsWith("/api/ui/")) {
        invalidatePrefetchCaches();
      }
    } else if (!signal && !headers) {
      const prefetched = takePrefetchedRequest(path);
      if (prefetched) return prefetched;
    }
    const effectiveCache = cache ?? (
      normalizedMethod === "GET" && (path === "/api/papers" || PAPER_DETAIL_URL_RE.test(path))
        ? "no-cache"
        : "no-store"
    );
    if (window.QBApi?.request) {
      return window.QBApi.request(path, { method: normalizedMethod, body, form, headers, signal, cache: effectiveCache });
    }
    const options = { method: normalizedMethod, headers: Object.assign({}, headers || {}), cache: effectiveCache };
    if (signal) options.signal = signal;
    if (normalizedMethod !== "GET") options.headers["X-QB-Request"] = "1";
    if (form) options.body = form;
    else if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    const response = await fetch(path, options);
    let data = {};
    try { data = await response.json(); } catch { /* 空响应 */ }
    if (!response.ok) {
      const error = new Error(data.error || `请求失败（${response.status}）`);
      error.status = response.status; error.data = data;
      throw error;
    }
    return data;
  }

  const paperMutationQueue = window.QBApi?.createMutationQueue?.() || { enqueue: (_key, fn) => fn() };
  function enqueuePaperMutation(paperId, task) {
    return paperMutationQueue.enqueue(`paper:${paperId || state.paperId || "none"}`, task);
  }

  let toastTimer = null;
  function toast(message, kind = "", action = null) {
    const node = $("toast");
    node.replaceChildren(el("span", "toast-text", message));
    if (action) {
      const actionButton = el("button", "toast-action", action.label);
      actionButton.type = "button";
      actionButton.addEventListener("click", () => { showToast(node, false); action.onClick(); });
      node.append(actionButton);
    }
    node.className = `toast ${kind}`.trim();
    showToast(node, true);
    // 重新触发入场动画
    node.style.animation = "none";
    void node.offsetWidth;
    node.style.animation = "";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => showToast(node, false), action ? 6500 : kind === "error" ? 6000 : 3800);
  }

  // 提示条用 popover 放进浏览器顶层，打开对话框时也能看见；旧浏览器退回 hidden。
  function showToast(node, open) {
    if (typeof node.showPopover === "function") {
      try {
        if (node.matches(":popover-open")) node.hidePopover();
        if (open) node.showPopover();
      } catch { /* 已关闭 */ }
    } else node.hidden = !open;
  }

  // 统一样式的确认框，替代浏览器自带的 confirm。
  function confirmDialog({ title, text = "", ok = "确定", cancel = "取消", danger = false, focusCancel = false }) {
    const dialog = $("confirmDialog");
    const cancelButton = dialog.querySelector('[value="cancel"]');
    $("confirmTitle").textContent = title;
    $("confirmText").textContent = text;
    $("confirmText").hidden = !text;
    $("confirmOk").textContent = ok;
    cancelButton.textContent = cancel;
    $("confirmIconUse").setAttribute("href", danger ? "#i-alert" : "#i-question");
    dialog.classList.toggle("danger", danger);
    dialog.returnValue = "";
    dialog.showModal();
    (focusCancel ? cancelButton : $("confirmOk")).focus();
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    });
  }

  async function discardEdits(ids = null) {
    if (editGuard.hasSaving(ids)) {
      toast("题目正在保存，请等保存完成后再离开", "error");
      return false;
    }
    return editGuard.discard((count) => confirmDialog({
      title: "编辑还没保存",
      text: `${count} 道题有未保存的改动。丢弃后不会修改题库里的题目；也可以继续编辑，再点保存。`,
      ok: "丢弃改动", cancel: "继续编辑", danger: true, focusCancel: true
    }), ids);
  }

  async function leaveFor(url) {
    if (!(await prepareSettingsLeave()) || !(await discardEdits())) return false;
    window.location.assign(url);
    return true;
  }

  // Browser refresh/close cannot wait for our dialog. Use its native leave
  // warning there; in-app navigation keeps the clearer two-action dialog.
  window.addEventListener("beforeunload", (event) => {
    QBEdits.protectBeforeUnload(event, editGuard);
    if (window.APISettings?.hasUnsavedChanges?.() || window.APISettings?.isMutating?.()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
      || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
    const url = new URL(link.href, window.location.href);
    const here = new URL(window.location.href);
    if (url.origin === here.origin && url.pathname === here.pathname && link.closest(".topnav") && link.getAttribute("aria-current") === "page") { event.preventDefault(); return; }
    if (!(editGuard.hasPendingWork() || window.location.pathname === "/settings")) return;
    if (url.origin === here.origin && url.pathname === here.pathname && url.search === here.search && url.hash) return;
    event.preventDefault();
    leaveFor(url.href);
  });

  function previewUrl(paperId, page) {
    // 照片卷调整过页序后，同一个页码对应的图变了：带上页序版本，浏览器就不会用旧缓存。
    const version = state.paper && state.paper.id === paperId ? state.paper.pages_version : "";
    return `/api/papers/${paperId}/pages/${page}/preview${version ? `?v=${version}` : ""}`;
  }

  function pageInfo(page) {
    return (state.paper?.pages || []).find((item) => item.page_idx === page) || { width: 1000, height: 1414 };
  }

  function questionCompare(a, b) {
    const group = (a.group?.sequence ?? 0) - (b.group?.sequence ?? 0);
    if (group) return group;
    const number = a.number - b.number;
    return number || a.id - b.id;
  }

  function hasMultipleQuestionGroups() {
    return new Set(state.questions.map((question) => question.group?.id).filter((id) => id != null)).size > 1;
  }

  // 审批绑定到题面版本。兼容尚未返回新字段的旧服务，但只要后端明确
  // 表示哈希失配，就绝不能把旧审批当成当前版本已通过。
  function approvalNeedsReview(q) {
    return Boolean(q.approval_stale || (q.approved && q.approval_valid === false));
  }

  const FIGURE_REVIEW_BLOCKS = new Set(["blocked_missing", "conflict"]);

  function legacyFigureFlag(q) {
    return (q.flags || []).find((flag) => /还没有配图|原卷可能有图没有被找到|选项是图/.test(String(flag))) || "";
  }

  // 新服务会返回结构化的 figure_review；保留对旧 flags/figure_blocked 的兼容，
  // 这样前端和后端分步更新时也不会放过一张明确提示漏图的题卡。
  function figureReview(q) {
    const raw = q.figure_review;
    let review = typeof raw === "string" ? { status: raw }
      : raw && typeof raw === "object" ? { ...raw } : null;
    const legacy = legacyFigureFlag(q);
    if (!review && (q.figure_blocked || legacy)) {
      review = { status: "blocked_missing", reason: legacy };
    }
    if (!review?.status) return null;
    if (!review.reason && legacy && FIGURE_REVIEW_BLOCKS.has(review.status)) review.reason = legacy;
    return review;
  }

  function figureBlocksApproval(q) {
    if (q.body_mode === "source_image") return false;
    return FIGURE_REVIEW_BLOCKS.has(figureReview(q)?.status);
  }

  function figureJob(q) {
    return q && typeof q.figure_job === "object" ? q.figure_job : null;
  }

  function figureJobPending(q) {
    return Boolean(q?.figure_job_pending || ["queued", "running"].includes(figureJob(q)?.status));
  }

  function figureJobFailed(q) {
    const job = figureJob(q);
    if (job?.status !== "failed") return false;
    // A failed background job is history once the card already has figures,
    // or the teacher settled the figure review.  Keep the red “配图失败”
    // banner off those cards; the figures themselves are the result.
    if (Array.isArray(q?.figures) && q.figures.length) return false;
    if (q?.approved) return false;
    const review = q?.figure_review;
    if (review && typeof review === "object" && ["ok", "confirmed_no_figure"].includes(review.status)) return false;
    return true;
  }

  function anyFigureJobPending() {
    return (state.questions || []).some(figureJobPending);
  }

  function isApproved(q) {
    const frozen = state.cropDraftAttention.get(q.id);
    return frozen ? frozen.approved : Boolean(q.approved && q.approval_valid !== false && !q.approval_stale && !figureBlocksApproval(q));
  }

  // 已经入库、而且题库里的那份和现在这张卡一模一样 —— 这道题不用再看第二眼了。
  // 题卡上写“有改动未入库”的不算：那说明你入库之后又改过，还要再看一次。
  // 正在框的草稿也不算：草稿里的东西题库里根本没有。
  function isSettled(q) {
    if (state.cropDraftAttention.get(q.id)) return false;
    return Boolean(q.publication && q.publication.up_to_date);
  }

  // 「不用再看」= 已经通过，或者已经入库且和现在一致。
  function isDone(q) {
    return isApproved(q) || isSettled(q);
  }

  // AI 助手打的勾照常算通过（能入库），但还等人核对；人点一下方框就变成人工通过。
  function isAiApproved(q) {
    const frozen = state.cropDraftAttention.get(q.id);
    return frozen ? frozen.ai : isApproved(q) && q.approved_by === "ai";
  }

  function isHumanApproved(q) {
    return isApproved(q) && !isAiApproved(q);
  }

  function agentLabel(q) {
    return q.approval_agent || "AI";
  }

  function canApprove(q) {
    if (figureJobPending(q)) return false;
    const hasBody = q.body_mode === "source_image" ? Boolean(q.question_images?.length) : Boolean(q.stem);
    return Boolean(hasBody && !figureBlocksApproval(q) && !typeBlocksApproval(q) && !cropDraftNeedsReview(q)
      && (q.state === "green" || q.state === "yellow"));
  }

  // 题型没读出来（题型未定）的题不能通过：先在题号旁边选题型。
  function typeBlocksApproval(q) {
    return Boolean(q.type_blocked) && (q.state === "green" || q.state === "yellow");
  }

  function needsCheck(q) {
    const frozen = state.cropDraftAttention.get(q.id);
    return frozen ? frozen.todo : !isDone(q) && (figureBlocksApproval(q) || typeBlocksApproval(q) || approvalNeedsReview(q) || q.state === "yellow" || q.state === "red");
  }

  function cropDraftNeedsReview(q) {
    return Boolean(state.cropDraftAttention.get(q.id)?.dirty);
  }

  function needsGeneralReview(q) {
    const frozen = state.cropDraftAttention.get(q.id);
    return frozen ? frozen.green : !isDone(q) && !approvalNeedsReview(q) && !figureBlocksApproval(q)
      && !typeBlocksApproval(q) && q.state === "green";
  }

  function needsReview(q) {
    return needsCheck(q) || needsGeneralReview(q);
  }

  function nativeDialogOpen() {
    return [...document.querySelectorAll("dialog")].some((dialog) => dialog.open);
  }

  function anyDialogOpen() {
    return nativeDialogOpen()
      || Boolean(document.getElementById("settingsHome")?.classList.contains("is-modal-overlay"));
  }

  // ---------------------------------------------------------------- 配置与试卷列表

  function brandNotice(text, kind = "") {
    const node = $("engineLine");
    node.textContent = text;
    node.title = text;
    node.hidden = !text;
    node.className = `engine-line${kind ? ` ${kind}` : ""}`;
  }

  let statusRequestToken = 0;
  async function loadStatus() {
    const token = ++statusRequestToken;
    try {
      const received = await api("/api/status");
      if (token !== statusRequestToken) return true;
      state.status = received;
    } catch {
      if (token !== statusRequestToken) return true;
      brandNotice("连不上本机服务：请关掉题有据再重新打开", "error");
      return false;
    }
    const s = state.status;
    brandNotice("");
    renderUploadAvailability();
    $("m3Button").hidden = !s.m3_available;
    if (s.app_version) {
      $("aboutVersion").textContent = `题有据 ${s.app_version}`;
      const topVersion = document.getElementById("entryTopbarVersion");
      if (topVersion) {
        topVersion.textContent = `v${s.app_version}`;
        topVersion.hidden = false;
      }
    }
    renderServiceReadiness();
    // 密钥刚配好时，识读卷头要立刻按 live readiness 重画，别继续灰着「没 Key」。
    if (state.paper) renderCutReadingStage();
    return true;
  }

  function paperSummary(paper) {
    if (ACTIVE_STATUS.has(paper.status)) {
      return QBProgress.processingPresentation(paper).headline;
    }
    if (paper.background_processing && typeof QBProgress.backgroundProcessingPresentation === "function") {
      const bg = QBProgress.backgroundProcessingPresentation(paper);
      if (bg?.sidebarLabel) return bg.sidebarLabel;
    }
    if (paper.status === "failed") return paper.recoverable_pause
      ? (paper.status_label || "额度不足，已暂停") : paper.stopped ? "已停止" : "处理失败";
    if (paper.status === "needs_grouping") return "等待确认资料结构";
    const c = paper.counts || {};
    // 同一个口径：和条子、和审核页的「需要核查」必须是同一个数。
    const { todo } = QBProgress.paperProgress(c);
    const total = c.total || 0;
    const lead = paper.demo ? "练习用 · " : "";
    // 全都还没核对时别把同一个数说两遍：「12 题 · 12 题待核对」读起来像两件事。
    const allPending = Boolean(todo) && todo === total;
    const parts = [allPending ? `${lead}${total} 题待核对` : `${lead}${total} 题`];
    if (todo && !allPending) parts.push(`${todo} 题待核对`);
    const settled = c.settled || 0;
    if (settled && settled >= (c.approved || 0)) parts.push(`已入库 ${settled}`);
    else if (c.approved) parts.push(`通过 ${c.approved}${settled ? ` · 入库 ${settled}` : ""}`);
    return parts.join(" · ");
  }

  // A textbook example is called what the book calls it: the printed “例 1”
  // no longer sits in its task text, so the header carries it.
  function questionLabel(q) {
    return q?.source_kind === "example" ? `例 ${q.number}` : `第 ${q.number} 题`;
  }

  function paperDisplayName(paper) {
    const name = typeof paper?.name === "string" ? paper.name.trim() : "";
    return name || paper?.filename || "未命名试卷";
  }

  function miniMeter(paper) {
    const counts = paper.counts || {};
    const { total, todo, done } = QBProgress.paperProgress(counts);
    const bar = el("span", "mini-meter");
    // Don't show a green “done” bar while every card is still waiting for a
    // read. The processing line above already describes that active state.
    // Nothing to draw at all means no element: an empty .mini-meter still
    // paints its 3px grey track, which reads as a broken progress bar on a
    // failed or empty paper.
    if (!total || Number(counts.waiting || 0) >= total) return null;
    [["done", done, "var(--green-bar)"], ["todo", todo, "var(--amber-bar)"]].forEach(([key, count, color]) => {
      if (!count) return;
      const part = el("span");
      part.dataset.state = key;
      part.style.width = `${(count / total) * 100}%`;
      part.style.background = color;
      bar.append(part);
    });
    // A three-pixel bar has no room for a legend; the hover says which two
    // states it stands for and how many sit in each.
    //
    // 1.25.11：这句以前写「不用再看 N」，可上面那行字写的是「已入库 N」—— 同一个
    // 数字隔 12px 用了两个名字，人读到「不用再看」也不知道是不用再看原卷、不用再
    // 核对，还是不用再入库。这里只说两件事：这条细线是什么、颜色代表什么。颜色只
    // 在真的有那一段时才提，免得出现「绿色 0 题」这种没人见过的东西。
    if (done || todo) {
      bar.title = todo
        ? `这条细线是这份卷子的进度：${done ? `绿色 ${done} 题已经处理完，` : ""}橙色 ${todo} 题还要看。`
        : `这条细线是这份卷子的进度：绿色 ${done} 题都处理完了，没有还要看的题。`;
    }
    return bar;
  }

  // 这份卷是否还有录入活（待核查 / 处理中 / 还没切题）。
  // 只用来标进度和找「下一份」；列表本身展示全部未归档卷，入库完也不自动收起——
  // 归档交给人自己点。
  function paperNeedsEntry(paper) {
    if (!paper || paper.archived) return false;
    if (paper.demo) return true;
    if (ACTIVE_STATUS.has(paper.status)) return true;
    if (paper.status === "failed" || paper.status === "needs_grouping") return true;
    const counts = paper.counts || {};
    const { todo, total } = QBProgress.paperProgress(counts);
    if (Number(counts.waiting || 0) > 0) return true;
    if (todo > 0) return true;
    // 还没切出题：仍是录入活，不能当成做完了。
    if (!total) return true;
    return false;
  }

  function entryPaperList(papers = state.papers) {
    // /api/papers 默认已排除 archived；入库完成的卷也留在列表里，等人归档。
    return papers;
  }

  function closePaperBatchMenu() {
    const menu = $("paperBatchMenu");
    if (menu) menu.hidden = true;
    state.batchPaperTargets = [];
  }

  function syncPaperMultiSelectVisuals() {
    const list = $("paperList");
    if (list) {
      list.querySelectorAll(".paper-item[data-paper-id]").forEach((item) => {
        item.classList.toggle("selected", state.multiPaperIds.has(item.dataset.paperId));
      });
    }
    const bar = $("paperBatchBar");
    const countEl = $("paperBatchCount");
    const count = state.multiPaperIds.size;
    if (bar && countEl) {
      bar.hidden = count < 1;
      countEl.textContent = `已选 ${count} 份`;
    }
  }

  function clearPaperMultiSelection() {
    const hadAny = state.multiPaperIds.size > 0 || Boolean(state.paperAnchorId);
    state.multiPaperIds.clear();
    state.paperAnchorId = "";
    closePaperBatchMenu();
    if (hadAny) syncPaperMultiSelectVisuals();
    return hadAny;
  }

  function placePaperBatchMenu(clientX, clientY) {
    const menu = $("paperBatchMenu");
    if (!menu) return;
    const pad = 8;
    const width = menu.offsetWidth || 210;
    const height = menu.offsetHeight || 160;
    const x = Math.max(pad, Math.min(clientX, window.innerWidth - width - pad));
    const y = Math.max(pad, Math.min(clientY, window.innerHeight - height - pad));
    menu.style.setProperty("--batch-menu-x", `${x}px`);
    menu.style.setProperty("--batch-menu-y", `${y}px`);
  }

  function openPaperBatchMenu(event, ids) {
    if (typeof hideLens === "function") hideLens();
    closePaperContextMenu();
    const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
    if (!list.length) return;
    state.batchPaperTargets = list;
    const head = $("paperBatchMenuHead");
    if (head) head.textContent = `已选 ${list.length} 份试卷`;
    const menu = $("paperBatchMenu");
    if (!menu) return;
    menu.hidden = false;
    placePaperBatchMenu(event?.clientX || 16, event?.clientY || 16);
    requestAnimationFrame(() => placePaperBatchMenu(event?.clientX || 16, event?.clientY || 16));
  }

  function handlePaperItemClick(event, paperId) {
    const visible = entryPaperList();
    const ids = visible.map((p) => p.id);
    const isToggle = Boolean(event && (event.ctrlKey || event.metaKey));
    const isRange = Boolean(event && event.shiftKey);
    if (isRange) {
      event.preventDefault();
      const anchorId = (state.paperAnchorId && ids.includes(state.paperAnchorId))
        ? state.paperAnchorId
        : (state.paperId && ids.includes(state.paperId) ? state.paperId : paperId);
      const from = ids.indexOf(anchorId);
      const to = ids.indexOf(paperId);
      if (from >= 0 && to >= 0) {
        if (!isToggle) state.multiPaperIds.clear();
        const [start, end] = from <= to ? [from, to] : [to, from];
        for (let i = start; i <= end; i += 1) state.multiPaperIds.add(ids[i]);
        state.paperAnchorId = anchorId;
        syncPaperMultiSelectVisuals();
        return;
      }
    }
    if (isToggle) {
      event.preventDefault();
      if (!state.multiPaperIds.size && state.paperId && state.paperId !== paperId && ids.includes(state.paperId)) {
        state.multiPaperIds.add(state.paperId);
      }
      if (state.multiPaperIds.has(paperId)) state.multiPaperIds.delete(paperId);
      else state.multiPaperIds.add(paperId);
      state.paperAnchorId = paperId;
      syncPaperMultiSelectVisuals();
      return;
    }
    clearPaperMultiSelection();
    state.paperAnchorId = paperId;
    void selectPaper(paperId);
  }

  function renderPaperList() {
    const list = $("paperList");
    // 列表每次都是整块 replaceChildren 重建，滚动条跟着内容一起被清掉：
    // 「往下滚 → 点一份试卷」这本是极常见的动作，却会把左栏弹回顶部，
    // 点完就丢了视线。先记下滚动位置，重建（含章节目录挂载）之后再还回去。
    const scroller = list && typeof list.closest === "function" ? list.closest(".sidebar-scroll") : null;
    const prevScrollTop = scroller ? scroller.scrollTop : 0;
    const restoreListScroll = () => {
      if (!scroller) return;
      scroller.scrollTop = prevScrollTop;
      requestAnimationFrame(() => { scroller.scrollTop = prevScrollTop; });
    };
    const chapterNav = typeof $ === "function" ? $("entryChapterNav") : null;
    // 在清空列表前先把章节目录暂存到列表外，避免 replaceChildren 将其销毁
    if (chapterNav && list.contains(chapterNav)) list.after(chapterNav);
    list.replaceChildren();
    const visible = entryPaperList();
    const visibleIds = new Set(visible.map((p) => p.id));
    [...state.multiPaperIds].forEach((id) => {
      if (!visibleIds.has(id)) state.multiPaperIds.delete(id);
    });
    $("paperCount").textContent = visible.length ? String(visible.length) : "";
    if (!visible.length) {
      if (chapterNav) chapterNav.hidden = true;
      list.append(el("li", "side-empty", "没有未归档的试卷"));
      syncPaperMultiSelectVisuals();
      restoreListScroll();
      return;
    }
    let mountedNav = false;
    visible.forEach((paper) => {
      const isActive = paper.id === state.paperId;
      const isSelected = state.multiPaperIds.has(paper.id);
      const item = el("li", `paper-item${isActive ? " active" : ""}${isSelected ? " selected" : ""}${paper.status === "failed" ? " failed" : ""}`);
      item.dataset.paperId = paper.id;
      const link = el("button", "paper-link");
      link.type = "button";
      link.title = paperDisplayName(paper);
      link.append(el("span", "paper-file", paperDisplayName(paper)));
      const meta = el("span", "paper-meta", paperSummary(paper));
      if (ACTIVE_STATUS.has(paper.status) || paper.background_processing) meta.classList.add("busy");
      if (finishedUnseen.has(paper.id)) {
        item.classList.add("fresh");
        link.append(el("span", "fresh-dot", "新"));
      }
      link.append(meta);
      const bar = miniMeter(paper);
      if (bar) link.append(bar);
      if (isActive) link.setAttribute("aria-current", "true");
      let hoverPrefetchTimer = null;
      link.addEventListener("pointerenter", () => {
        if (paper.id === state.paperId) return;
        clearTimeout(hoverPrefetchTimer);
        hoverPrefetchTimer = setTimeout(() => prefetchPaperOnIntent(paper), 45);
      });
      link.addEventListener("pointerleave", () => { clearTimeout(hoverPrefetchTimer); });
      link.addEventListener("pointerdown", () => {
        clearTimeout(hoverPrefetchTimer);
        prefetchPaperOnIntent(paper);
      });
      link.addEventListener("click", (event) => handlePaperItemClick(event, paper.id));
      link.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (state.multiPaperIds.size >= 2 && state.multiPaperIds.has(paper.id)) {
          openPaperBatchMenu(event, [...state.multiPaperIds]);
          return;
        }
        clearPaperMultiSelection();
        void openPaperContextMenu(event, paper.id);
      });
      item.append(link);
      // 章节/小节目录归属当前激活试卷，直接挂在对应试卷项下方呈树形展开
      if (isActive && chapterNav) {
        item.append(chapterNav);
        item.classList.toggle("has-chapters", !chapterNav.hidden);
        mountedNav = true;
      }
      list.append(item);
    });
    if (chapterNav && !mountedNav) chapterNav.hidden = true;
    syncPaperMultiSelectVisuals();
    // 章节树挂到激活那一条下面会再改一次高度，所以放在最后还位置。
    restoreListScroll();
  }

  function placePaperContextMenu(clientX, clientY) {
    const menu = $("paperMenu");
    const panel = menu?.querySelector(".paper-menu-panel");
    const pad = 8;
    const width = panel?.offsetWidth || 240;
    const height = panel?.offsetHeight || 320;
    const x = Math.max(pad, Math.min(clientX, window.innerWidth - width - pad));
    const y = Math.max(pad, Math.min(clientY, window.innerHeight - height - pad));
    menu.style.setProperty("--paper-menu-x", `${x}px`);
    menu.style.setProperty("--paper-menu-y", `${y}px`);
  }

  async function openPaperContextMenu(event, paperId = state.paperId) {
    if (typeof hideLens === "function") hideLens();
    if (!paperId) return;
    if (paperId !== state.paperId) {
      if (!(await discardEdits())) return;
      await selectPaper(paperId);
    }
    renderSettingsTask();
    const menu = $("paperMenu");
    menu.open = true;
    // 先亮出来再量宽高，避免贴边时裁切
    placePaperContextMenu(event.clientX, event.clientY);
    requestAnimationFrame(() => placePaperContextMenu(event.clientX, event.clientY));
  }

  function closePaperContextMenu() {
    const menu = $("paperMenu");
    if (menu?.open) menu.open = false;
  }

  function noteFinishedPapers(previous, papers) {
    QBNotify.justFinished(previous, papers, state.paperId).forEach((paper) => {
      finishedUnseen.add(paper.id);
      toast(QBNotify.finishedMessage(paper, paperDisplayName(paper)), paper.status === "failed" ? "error" : "success",
        { label: "去看看", onClick: () => selectPaper(paper.id) });
    });
    const known = new Set(papers.map((paper) => paper.id));
    [...finishedUnseen].forEach((id) => { if (!known.has(id) || id === state.paperId) finishedUnseen.delete(id); });
    document.title = QBNotify.title(BASE_TITLE, finishedUnseen.size);
  }

  let lastEntryPapersRevision = "";
  let entrySyncInFlight = false;
  let entrySyncTimer = 0;
  const ENTRY_SYNC_POLL_MS = 12000;

  function isEntryEditingBusy() {
    if (state.editing.size > 0) return true;
    if (editGuard?.hasPendingWork?.()) return true;
    if (typeof anyDialogOpen === "function" && anyDialogOpen()) return true;
    if (document.activeElement?.closest?.(".editor")) return true;
    return false;
  }

  async function captureEntrySyncBaseline() {
    try {
      const snap = await api("/api/sync/revision");
      if (snap && typeof snap.papers === "string") lastEntryPapersRevision = snap.papers;
    } catch { /* 下次轮询补采 */ }
  }

  async function checkEntryPapersSync({ force = false } = {}) {
    if (entrySyncInFlight) return false;
    if (!force && document.hidden) return false;
    entrySyncInFlight = true;
    try {
      const snap = await api("/api/sync/revision");
      const nextRev = snap && typeof snap.papers === "string" ? snap.papers : "";
      if (!nextRev) return false;
      if (!lastEntryPapersRevision) {
        lastEntryPapersRevision = nextRev;
        return false;
      }
      if (nextRev === lastEntryPapersRevision) return false;
      if (isEntryEditingBusy()) return false;
      await loadPapers();
      lastEntryPapersRevision = nextRev;
      return true;
    } catch {
      return false;
    } finally {
      entrySyncInFlight = false;
    }
  }

  async function loadPapers() {
    try {
      const data = await api("/api/papers");
      const previous = new Map(state.papers.map((paper) => [paper.id, paper.status]));
      state.papers = data.papers;
      if (state.paper && !state.paper.archived && !state.papers.some((paper) => paper.id === state.paper.id)) {
        state.papers.push(state.paper);
      }
      noteFinishedPapers(previous, state.papers);
      renderPaperList();
    } catch (error) {
      toast(error.message, "error");
    }
    clearTimeout(state.listTimer);
    const busy = state.papers.some((paper) => ACTIVE_STATUS.has(paper.status) || Boolean(paper.background_processing));
    // 1.26.36（性能）：/api/papers 每次都要把 12 份试卷的结构数据重新拼一遍
    // （那套 323 页的《高中数学思想方法导引》一家就占 174 KB），服务端是单线程的
    // dev server，15 秒一轮足以把它占死 —— 页面上任何操作都在排队等它。
    // 空闲时 60 秒一轮，真有任务在跑时 12 秒一轮，窗口缩到后台时干脆停掉。
    state.listTimer = setTimeout(loadPapers, listPollDelay(busy));
  }

  function listPollDelay(busy) {
    if (document.hidden) return 120000;
    return busy ? 12000 : 60000;
  }

  // 窗口从后台回到前台或重新聚焦，立刻轻量检查变更指纹。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void checkEntryPapersSync({ force: true });
  });
  window.addEventListener("focus", () => {
    void checkEntryPapersSync({ force: true });
  });

  function renderArchivedPapers() {
    const list = $("archivedPapersList");
    list.replaceChildren(...state.archivedPapers.map((paper) => {
      const item = el("li", "archived-papers-item");
      item.dataset.paperId = paper.id;
      const info = el("div", "archived-papers-info");
      info.append(el("strong", "archived-papers-name", paperDisplayName(paper)),
        el("span", "hint", paperSummary(paper)));
      const actions = el("div", "archived-papers-actions");
      const view = button("查看", "quiet", async () => {
        if (state.paperId !== paper.id && !(await discardEdits())) return;
        $("archivedPapersDialog").close();
        await selectPaper(paper.id);
      });
      view.setAttribute("aria-label", `查看“${paperDisplayName(paper)}”`);
      const restore = button("恢复并打开", "", () => restoreArchivedPaper(paper.id));
      restore.setAttribute("aria-label", `恢复并打开“${paperDisplayName(paper)}”`);
      actions.append(view, restore);
      item.append(info, actions);
      return item;
    }));
    $("archivedPapersMore").hidden = state.archiveNextOffset === null;
  }

  async function loadArchivedPapers(append = false) {
    if (state.archiveLoading) return;
    state.archiveLoading = true;
    const status = $("archivedPapersState");
    status.textContent = "正在加载归档试卷…";
    $("archivedPapersRetry").hidden = true;
    $("archivedPapersMore").disabled = true;
    try {
      const offset = append ? state.archiveNextOffset : 0;
      const data = await api(`/api/papers?archived=only&offset=${offset || 0}`);
      state.archivedPapers = append ? [...state.archivedPapers, ...data.papers] : data.papers;
      state.archiveNextOffset = data.next_offset ?? null;
      renderArchivedPapers();
      status.textContent = state.archivedPapers.length ? "" : "还没有归档的试卷。";
    } catch (error) {
      status.textContent = `归档列表未能加载：${error.message}`;
      $("archivedPapersRetry").hidden = false;
    } finally {
      state.archiveLoading = false;
      $("archivedPapersMore").disabled = false;
    }
  }

  function openArchivedPapers() {
    if (!$("archivedPapersDialog").open) $("archivedPapersDialog").showModal();
    loadArchivedPapers();
  }

  $("archivedPapersButton").addEventListener("click", openArchivedPapers);
  $("archivedPapersMore").addEventListener("click", () => loadArchivedPapers(true));
  $("archivedPapersRetry").addEventListener("click", () => loadArchivedPapers());
  $("restoreCurrentPaper").addEventListener("click", () => {
    if (state.paperId) restoreArchivedPaper(state.paperId);
  });

  // ---------------------------------------------------------------- 当前试卷

  let paperSelectToken = 0;
  async function selectPaper(id) {
    if (state.paperId !== id && !(await discardEdits())) return;
    const selectToken = ++paperSelectToken;
    const changedPaper = state.paperId !== id;
    if (changedPaper) saveReviewState();
    if (finishedUnseen.delete(id)) document.title = QBNotify.title(BASE_TITLE, finishedUnseen.size);
    if (changedPaper) {
      if (typeof hideLens === "function") hideLens();
      cancelPendingPageOpening();
      if ($("pageDialog").open) closePageDialog();
      state.paperId = id;
      state.rendered.clear();
      state.editing.clear();
      state.expanded.clear();
      state.autoExpanded.clear();
      state.filter = "all";
      state.current = null;
      deferredFigureRefresh = false;
      lastViewerRenderKey = "";
      const url = new URL(window.location.href);
      url.searchParams.set("paper", id);
      url.searchParams.delete("document");
      url.searchParams.delete("draft");
      history.replaceState(null, "", url);
      window.scrollTo({ top: 0 });
      try {
        const saved = storedReviewContexts();
        saved.activePaperId = id;
        window.sessionStorage.setItem(REVIEW_STATE_KEY, JSON.stringify(saved));
      } catch { /* 浏览器禁止存储时只在本页有效 */ }
    }
    renderPaperList();
    const summary = state.papers.find((paper) => paper.id === id) || null;
    if (summary) {
      $("emptyState").hidden = true;
      $("paperView").hidden = false;
      $("paperName").textContent = paperDisplayName(summary);
      const firstPageIdx = Array.isArray(summary.pages) && summary.pages.length ? summary.pages[0]?.page_idx : 0;
      preloadPaperPreviewImage(id, summary.pages_version || "", firstPageIdx);
    }
    // 旧题的卡先留在屏幕上（压暗、不接收点击），等新题到了再整批换掉。
    // 先清空会出现一屏空白，看着像卡住了。
    const cards = $("cards");
    if (!cards.children.length) showCardsSkeleton();
    cards.classList.add("is-loading");
    cards.setAttribute("aria-busy", "true");
    try {
      await refreshPaper();
    } finally {
      clearCardsSkeleton();
      cards.classList.remove("is-loading");
      cards.removeAttribute("aria-busy");
    }
    if (selectToken !== paperSelectToken || state.paperId !== id) return;
    if (changedPaper) {
      const saved = readReviewState(id);
      if (saved) restoreReviewState(saved);
    }
    if (teaching.active) renderTeach();
  }

  async function clearPaperSelection() {
    if (!(await discardEdits())) return false;
    if (typeof hideLens === "function") hideLens();
    saveReviewState();
    cancelPendingPageOpening();
    if ($("pageDialog").open) closePageDialog();
    clearTimeout(state.pollTimer);
    clearTimeout(state.figureJobTimer);
    if (typeof stopStatusTickTimer === "function") stopStatusTickTimer();
    if (typeof R?.renderInBatches === "function") R.renderInBatches([], () => {}, { channel: "cards" });
    state.paperId = null;
    state.paper = null;
    state.questions = [];
    state.current = null;
    deferredFigureRefresh = false;
    lastViewerRenderKey = "";
    state.rendered.clear();
    state.editing.clear();
    state.expanded.clear();
    state.autoExpanded.clear();
    if ($("intakeStepper")) $("intakeStepper").hidden = true;
    splitCanvas?.syncPaper(null);
    $("cards").replaceChildren();
    $("paperView").hidden = true;
    $("emptyState").hidden = false;
    const url = new URL(window.location.href);
    url.searchParams.delete("paper");
    url.searchParams.delete("document");
    url.searchParams.delete("draft");
    history.replaceState(null, "", url);
    renderPaperList();
    renderSettingsTask();
    return true;
  }

  function splitRangePending() {
    return (state.questions || []).some((question) =>
      question.split_range_pending
      || (question.flags || []).some((flag) => {
        const text = String(flag);
        return text.includes("MinerU") && text.includes("后台");
      }));
  }

  // MinerU 在后台抠出的配图会补到题卡上；这里等它回来，别让「稍后刷新」
  // 真的变成让老师自己找刷新入口。
  function parallelFigurePending() {
    return (state.questions || []).some((question) => question.parallel_figure_pending);
  }

  let statusSnapshotAt = Date.now();
  let statusTickTimer = null;
  let intakePollTimer = null;
  const activeBackgroundPapers = new Set();

  function statusExtraSeconds() {
    return Math.max(0, Math.floor((Date.now() - statusSnapshotAt) / 1000));
  }

  function currentBackgroundPresentation(paper = state.paper, questions = state.questions, extraSeconds = statusExtraSeconds()) {
    if (!paper || typeof QBProgress?.backgroundProcessingPresentation !== "function") return null;
    return QBProgress.backgroundProcessingPresentation(paper, questions, { extraSeconds });
  }

  function noteStatusSnapshot(paper, questions, { notifySettled = true } = {}) {
    statusSnapshotAt = Date.now();
    if (!paper?.id) return;
    const isActive = ACTIVE_STATUS.has(paper.status);
    const bg = !isActive ? currentBackgroundPresentation(paper, questions, 0) : null;
    if (bg) {
      activeBackgroundPapers.add(paper.id);
      return;
    }
    if (!isActive && activeBackgroundPapers.has(paper.id)) {
      activeBackgroundPapers.delete(paper.id);
      if (notifySettled && paper.status === "ready" && typeof toast === "function") {
        const createdMs = paper.created_at ? Date.parse(paper.created_at) : NaN;
        const totalSec = Number.isFinite(createdMs) ? Math.max(0, Math.floor((Date.now() - createdMs) / 1000)) : -1;
        const suffix = totalSec >= 0 && totalSec <= 3600 ? `（总用时 ${QBProgress.formatDuration(totalSec)}）` : "";
        toast(`后台配图已全部完成${suffix}`, "success");
      }
    }
  }

  function stopStatusTickTimer() {
    if (statusTickTimer !== null) {
      clearInterval(statusTickTimer);
      statusTickTimer = null;
    }
  }

  function renderSplitRangeNotice() {
    const notice = $("splitRangeNotice");
    if (!notice) return;
    const bg = currentBackgroundPresentation();
    const fullscreen = typeof document !== "undefined" && document.documentElement.classList.contains("review-fullscreen");
    // 非全屏时顶部 #paperStatus 已持续显示阶段与总耗时；仅全屏或 #paperStatus 未显示时保留此横条，避免重复两条黄条。
    if (bg && fullscreen) {
      notice.hidden = false;
      const textEl = $("splitRangeNoticeText");
      if (textEl) textEl.textContent = `${bg.headline} · ${bg.detail}`;
      return;
    }
    notice.hidden = !splitRangePending() || Boolean(bg);
  }

  function renderSplitBatchNotice() {
    const notice = $("splitBatchNotice");
    if (!notice) return;
    const count = splitBatchWarningCount();
    if (count < 1 || splitRangePending()) {
      notice.hidden = true;
      return;
    }
    notice.hidden = false;
    const textEl = $("splitBatchNoticeText");
    if (textEl) {
      textEl.textContent = `本次有 ${count} 张自动拆分卡还没读到完整题文；请对照左侧原卷补读或调整范围，其余已读到完整题文的卡不再重复提示。`;
    }
  }

  function renderActiveStatusClock() {
    const paper = state.paper;
    const statusText = $("paperStatus");
    if (!paper || !statusText) {
      stopStatusTickTimer();
      return;
    }
    const extra = statusExtraSeconds();
    if (ACTIVE_STATUS.has(paper.status)) {
      const processing = QBProgress.processingPresentation(paper, { extraSeconds: extra });
      const headlineEl = statusText.querySelector?.(".processing-headline");
      const detailEl = statusText.querySelector?.(".processing-detail");
      if (headlineEl) headlineEl.textContent = processing.headline;
      if (detailEl) detailEl.textContent = processing.detail;
      return;
    }
    const bg = currentBackgroundPresentation(paper, state.questions, extra);
    if (bg) {
      const headlineEl = statusText.querySelector?.(".processing-headline");
      const detailEl = statusText.querySelector?.(".processing-detail");
      if (headlineEl) headlineEl.textContent = bg.headline;
      if (detailEl) detailEl.textContent = bg.detail;
      renderSplitRangeNotice();
      return;
    }
    stopStatusTickTimer();
  }

  function syncStatusTickTimer() {
    const paper = state.paper;
    const hidden = typeof document !== "undefined" && document.hidden;
    const needsClock = Boolean(paper && !hidden && (ACTIVE_STATUS.has(paper.status) || currentBackgroundPresentation(paper, state.questions, 0)));
    if (!needsClock) {
      stopStatusTickTimer();
      return;
    }
    if (statusTickTimer === null && typeof setInterval === "function") {
      statusTickTimer = setInterval(renderActiveStatusClock, 1000);
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopStatusTickTimer();
      else {
        renderActiveStatusClock();
        syncStatusTickTimer();
      }
    });
  }

  function applyBootPaperImmediately(paperId, data, fromUrl) {
    if (!paperId || !data?.paper || state.paperId) return;
    earlyBootApplied = { id: paperId, data };
    state.paperId = paperId;
    state.paper = data.paper;
    $("archivedPaperNotice").hidden = !data.paper.archived;
    state.questions = (data.questions || []).map(normalizeRegionRead);
    if (typeof noteStatusSnapshot === "function") noteStatusSnapshot(state.paper, state.questions, { notifySettled: false });
    const url = new URL(window.location.href);
    url.searchParams.set("paper", paperId);
    url.searchParams.delete("document");
    history.replaceState(null, "", url);
    try {
      const stored = storedReviewContexts();
      stored.activePaperId = paperId;
      window.sessionStorage.setItem(REVIEW_STATE_KEY, JSON.stringify(stored));
    } catch { /* ignore storage errors */ }
    clearCardsSkeleton();
    const saved = !fromUrl ? readReviewState(paperId) : null;
    if (saved) restoreReviewState(saved);
    else renderPaper();
    clearBootGuard();
    renderPaperList();
  }

  let paperRefreshToken = 0;
  let deferredFigureRefresh = false;
  let lastViewerRenderKey = "";
  async function refreshPaper() {
    clearTimeout(state.pollTimer);
    if (typeof clearTimeout === "function") clearTimeout(state.figureJobTimer);
    if (!state.paperId) return false;
    const paperId = state.paperId;
    const refreshToken = ++paperRefreshToken;
    const reusedEarlyBoot = typeof earlyBootApplied !== "undefined" && earlyBootApplied && earlyBootApplied.id === paperId;
    let data = reusedEarlyBoot ? earlyBootApplied.data : null;
    if (reusedEarlyBoot) {
      earlyBootApplied = null;
      if (typeof window !== "undefined" && window.__qbBootPrefetch?.requests) {
        delete window.__qbBootPrefetch.requests[`/api/papers/${paperId}`];
      }
    } else {
      try {
        data = await api(`/api/papers/${paperId}`);
      } catch (error) {
        if (state.paperId !== paperId || refreshToken !== paperRefreshToken) return false;
        if (error?.status === 404) {
          clearStaleReviewPaper(paperId);
          await clearPaperSelection();
          void loadPapers();
          toast("当前试卷已不存在或已被删除", "error");
          return false;
        }
        toast(error.message, "error");
        // 本机服务短暂重启或网页一次请求失败时，不能让进度永久停在旧画面。
        if (state.paperId === paperId) state.pollTimer = setTimeout(refreshPaper, 5000);
        return false;
      }
      if (state.paperId !== paperId || refreshToken !== paperRefreshToken) return false;
      if (typeof window !== "undefined" && window.__qbBootPrefetch?.requests) {
        delete window.__qbBootPrefetch.requests[`/api/papers/${paperId}`];
      }
      state.paper = data.paper;
      $("archivedPaperNotice").hidden = !data.paper.archived;
      state.questions = data.questions.map(normalizeRegionRead);
      if (typeof noteStatusSnapshot === "function") noteStatusSnapshot(state.paper, state.questions, { notifySettled: true });
    }
    autoCopyClipboardReads(state.questions);
    const index = state.papers.findIndex((paper) => paper.id === data.paper.id);
    if (index >= 0) { state.papers[index] = data.paper; renderPaperList(); }
    if (!reusedEarlyBoot) {
      if (typeof clearCardsSkeleton === "function") clearCardsSkeleton();
      renderPaper();
      if (typeof clearBootGuard === "function") clearBootGuard();
    }
    if ($("viewerDialog").open) {
      const viewed = questionById(viewer.id);
      const nextViewerKey = viewed ? JSON.stringify([viewed, state.paper?.pages_version]) : "";
      if (!viewed || nextViewerKey !== lastViewerRenderKey) renderViewer();
    }
    void readNewlyCutUpload(paperId);
    // 后台补图/切范围都只改题卡字段；题卡还在等它们时继续轮询。
    const backgroundPending = (state.questions || []).some((question) =>
      question.split_range_pending
      || question.parallel_figure_pending
      || (question.flags || []).some((flag) => {
        const text = String(flag);
        return text.includes("MinerU") && text.includes("后台");
      }));
    const busy = ACTIVE_STATUS.has(state.paper.status)
      || backgroundPending
      || state.questions.some((q) => q.state === "waiting" || q.state === "reading" || q.ocr_pending || regionReadPending(q));
    if (busy) {
      const hidden = typeof document !== "undefined" && document.hidden;
      state.pollTimer = setTimeout(refreshPaper, hidden ? 10000 : 2500);
    } else if (typeof scheduleFigureJobPoll === "function") scheduleFigureJobPoll(paperId);
    return true;
  }

  // AI 助手通过、还等你核对的题数，接在“全部通过”后面说一句。
  function aiNote(c) {
    return c.ai ? `其中 ${c.ai} 题是 AI 通过的，在“AI 通过”里核对。` : "";
  }

  function scheduleFigureJobPoll(paperId) {
    clearTimeout(state.figureJobTimer);
    if (!paperId || state.paperId !== paperId || state.paper?.status !== "ready" || !anyFigureJobPending()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    state.figureJobTimer = setTimeout(() => { void pollFigureJobs(paperId); }, 2500);
  }

  async function pollFigureJobs(paperId) {
    if (!paperId || state.paperId !== paperId || state.paper?.status !== "ready") return;
    if (typeof document !== "undefined" && document.hidden) return;
    let data;
    try {
      data = await api(`/api/papers/${paperId}/figure-jobs`);
    } catch {
      if (state.paperId === paperId && anyFigureJobPending()) scheduleFigureJobPoll(paperId);
      return;
    }
    if (state.paperId !== paperId) return;
    const jobs = data?.jobs && typeof data.jobs === "object" ? data.jobs : {};
    if (state.paper && Object.prototype.hasOwnProperty.call(data || {}, "background_processing")) {
      state.paper.background_processing = data.background_processing ?? null;
    }
    let settledAny = false;
    (state.questions || []).forEach((q) => {
      const next = jobs[String(q.id)] || null;
      const wasActive = figureJobPending(q);
      const isActive = Boolean(next && ["queued", "running"].includes(next.status));
      if (wasActive && !isActive) settledAny = true;
    });
    if (settledAny) {
      if (state.editing.size > 0) {
        deferredFigureRefresh = true;
        (state.questions || []).forEach((q) => {
          const next = jobs[String(q.id)] ?? null;
          q.figure_job = next;
          q.figure_job_pending = Boolean(next && ["queued", "running"].includes(next.status));
        });
        if (typeof noteStatusSnapshot === "function") noteStatusSnapshot(state.paper, state.questions, { notifySettled: false });
        renderPaper();
        toast("后台配图已更新，保存当前编辑后将显示最新配图");
        if (Number(data?.active_count || 0) > 0) scheduleFigureJobPoll(paperId);
        return;
      }
      deferredFigureRefresh = false;
      await refreshPaper();
      return;
    }
    if (typeof noteStatusSnapshot === "function") noteStatusSnapshot(state.paper, state.questions, { notifySettled: false });
    if (typeof renderActiveStatusClock === "function") renderActiveStatusClock();
    if (typeof syncStatusTickTimer === "function") syncStatusTickTimer();
    if (Number(data?.active_count || 0) > 0) scheduleFigureJobPoll(paperId);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.paperId && state.paper?.status === "ready" && anyFigureJobPending()) {
        void pollFigureJobs(state.paperId);
      }
    });
  }

  // 1.26.36：这份资料还没处理完（或已归档）时，题目范围改不了。
  // 悬停就先把这件事说清楚，别让老师点了以后才发现是灰的。
  // 说法在 original-paper-layout.js 的 adjustHint 里（面板顶部那块提示也是它那份），
  // 这里只留一份备用文案 —— 两边必须一模一样，测试会盯着。
  const ADJUST_HINT_READY = "调整题目的原卷范围和片段顺序，只保存范围，不调用 AI（R）";

  function rangeAdjustHint() {
    const layout = window.QBOriginalLayout;
    if (layout?.adjustHint) return layout.adjustHint(state.paper);
    return ADJUST_HINT_READY;
  }

  function counts() {
    // NOTE: 大教辅（500+题）下单次单循环统计，避免 8 轮 filter 数组分配与遍历
    const qs = state.questions;
    let todo = 0, attention = 0, green = 0, approved = 0, ai = 0, waiting = 0, red = 0, unpublished = 0, doubt = 0;
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      if (needsReview(q)) todo++;
      if (typeof needsDoubt === "function" && needsDoubt(q)) doubt++;
      if (needsCheck(q)) attention++;
      if (needsGeneralReview(q)) green++;
      if (isDone(q)) approved++;
      if (isAiApproved(q)) ai++;
      const draft = state.cropDraftAttention.get(q.id);
      if (draft?.waiting ?? (q.state === "waiting" || q.state === "reading")) waiting++;
      if (draft?.red ?? (!isApproved(q) && q.state === "red")) red++;
      if (draft?.unpublished ?? (isApproved(q) && !(q.publication && q.publication.up_to_date))) unpublished++;
    }
    return { all: qs.length, todo, doubt, attention, green, approved, ai, waiting, red, unpublished };
  }

  // 这份资料是不是已经全部处理完。进度条、绿色完成条、卷名下面那句话以前各算各的，
  // 同一件事在页面上摆了三遍（一次 46px、一次 60px、一次 20px）。判定收在这里，
  // 一处说了算：全部处理完时只留绿色那条，另外两处让位给题目。
  function paperComplete(c) {
    return c.all > 0 && !c.todo && !c.green && !c.waiting && state.paper.status === "ready";
  }

  function renderMeter(c) {
    // 入库进度条已删：筛选页签本身已有「已通过 / 需要核查」数量，不再另占一条。
    const toolbar = $("toolbarPaper");
    if (!toolbar) return;
    if (!c.all) {
      toolbar.replaceChildren();
      toolbar.title = "";
      return;
    }
    toolbar.replaceChildren(el("strong", "", paperDisplayName(state.paper || {})),
      document.createTextNode(` · ${c.approved} / ${c.all} 已入库`));
    toolbar.title = toolbar.textContent;
  }

  function renderDoneBanner(c) {
    const banner = $("doneBanner");
    const done = paperComplete(c);
    // 全部入库后只提示；是否归档由人自己点，不再自动收起。
    banner.hidden = !done;
    if (banner.hidden || !done) return;
    const trash = Math.max(0, Number(state.paper?.trash_count) || 0);
    const text = el("span");
    text.append(icon("check"), document.createTextNode(
      trash
        ? `全部 ${c.all} 题已处理完（回收站另有 ${trash} 张题卡；归档时会跟着卷一起收起）。`
        : `全部 ${c.all} 题已处理完。需要时再归档，从录入列表收起。`
    ));
    banner.replaceChildren(text);
    const actions = el("span", "done-actions");
    actions.append(button("归档任务", "primary", () => {
      void archivePaper();
    }, "归档后从录入列表收起；题库里的题还在"));
    {
      const link = el("a", "done-library-link", "去题库");
      link.href = "/eagle";
      link.title = "已入库的题在题库工作台查看";
      actions.append(link);
    }
    const nextPool = state.papers.filter(paperNeedsEntry);
    const next = QBNotify.nextToReview(nextPool, state.paperId)
      || QBNotify.nextToReview(state.papers, state.paperId);
    if (next) {
      const c2 = next.counts || {};
      const { todo } = QBProgress.paperProgress(c2);
      actions.append(button(`下一份${todo ? `（${todo} 题）` : ""}`,
        "", () => selectPaper(next.id), `打开「${paperDisplayName(next)}」`));
    }
    banner.append(actions);
  }

  $("settingsRestoreHints").addEventListener("click", () => {
    setCropGuidanceEnabled(true);
    window.QBShortcutHelp?.restoreHints?.();
    toast("画框和各处操作提示已恢复");
  });
  window.addEventListener("qb:hints-restored", () => {
    if (typeof dialog !== "undefined" && dialog.active) configureCropActions();
  });

  function renderPaper() {
    const paper = state.paper;
    if ($("pageDialog").open) renderPageFallbackNotice(paper, dialog.mode);
    $("emptyState").hidden = true;
    $("paperView").hidden = false;
    $("paperName").textContent = paperDisplayName(paper);
    $("renameNudge").hidden = !looksLikeFileName(paperDisplayName(paper));
    syncSimilarityBatchToggle();
    const c = counts();
    const statusText = $("paperStatus");
    const extraSeconds = typeof statusExtraSeconds === "function" ? statusExtraSeconds() : 0;
    const isProcessing = ACTIVE_STATUS.has(paper.status);
    const processing = isProcessing ? QBProgress.processingPresentation(paper, { extraSeconds }) : null;
    const bgProcessing = !isProcessing && typeof currentBackgroundPresentation === "function"
      ? currentBackgroundPresentation(paper, state.questions, extraSeconds)
      : null;
    statusText.classList?.toggle("is-background-busy", Boolean(bgProcessing));
    const intake = paper.intake || null;
    const intakeActive = Boolean(intake && ["queued", "running"].includes(intake.state));
    const intakeAttention = Boolean(intake && ["paused", "failed"].includes(intake.state));
    if (intakePollTimer !== null) { clearTimeout(intakePollTimer); intakePollTimer = null; }
    if (intakeActive) {
      const paperId = paper.id;
      const schedulePoll = () => {
        intakePollTimer = setTimeout(() => {
          intakePollTimer = null;
          if (state.paperId !== paperId) return;
          if (document.hidden) { schedulePoll(); return; }
          void refreshPaper();
        }, 3000);
      };
      schedulePoll();
    }
    if (intakeActive || intakeAttention) {
      // 录题助手在后台干活时，试卷页必须说清楚，不然看起来像“什么也没发生”、
      // 还在催手工框题。弹窗关掉只是收起界面，任务不跟着停（见 intake-agent watch）。
      const pagesTotal = paper.pages?.length || 0;
      const progressText = pagesTotal > 1 && intake.progress != null
        ? `已完成 ${intake.progress}/${pagesTotal} 页 · `
        : "";
      // 录题任务靠后台轮询推进；很久没有新进展时把「在等什么」说出来，
      // 别让一个不动的进度条被当成卡死。
      const stallText = intakeActive ? (globalThis.QBIntakeFeedback?.stallNote?.(intake, Date.now()) || "") : "";
      statusText.replaceChildren(
        el("strong", "processing-headline", intakeActive ? "录题助手中…" : intake.state === "paused" ? "录题助手已暂停" : "录题助手未完成"),
        el("span", "processing-detail", `${progressText}${intake.message || ""}`.trim())
      );
      if (stallText) statusText.append(el("span", "processing-stale", stallText));
      statusText.append(button(
        intakeActive ? "查看进度" : "查看并继续",
        "small",
        () => window.QBIntakeAgent?.open?.(paper.id),
        "打开录题助手查看进度（关闭弹窗不会停止后台任务）"
      ));
    } else if (ACTIVE_STATUS.has(paper.status)) {
      statusText.replaceChildren(
        el("strong", "processing-headline", processing.headline),
        el("span", "processing-detail", processing.detail)
      );
      if (processing.stale) statusText.append(el("span", "processing-stale", processing.stale));
      if (processing.canReparse) {
        const again = button("重新交给 MinerU", "small", reparsePaper, "MinerU 久久没有结果：不再等这一次，把文件重新上传给 MinerU");
        again.classList.add("processing-reparse");
        statusText.append(again);
      }
    } else if (bgProcessing) {
      statusText.replaceChildren(
        el("strong", "processing-headline", bgProcessing.headline),
        el("span", "processing-detail", bgProcessing.detail)
      );
      if (bgProcessing.stale) statusText.append(el("span", "processing-stale", bgProcessing.stale));
    } else if (paper.status === "failed") {
      statusText.textContent = paper.recoverable_pause
        ? (paper.status_label || "额度不足，已暂停") : paper.stopped ? "已停止" : "处理失败";
    } else if (paper.status === "needs_grouping") {
      statusText.textContent = "检测到题号重新开始或页面可能来自不同资料；请在右侧确认这是同一份资料，或按建议拆开后再继续识读。";
    } else if (!c.all) {
      statusText.textContent = paper.pages?.length
        ? "原卷已保存，可以从原卷选取题目。" : "没有题卡";
    } else if (c.todo || c.green) {
      // todo 归零后剩下的就是不用再看的（已通过或已入库），和进度条、上面那排页签
      // 是同一组数字。这句话以前是第三次重复，进度条和页签都已经写清楚，这里让位。
      // 处理中、失败、题号乱序、没有题卡这些真需要单独说一句的状态，都留在上面
      // 各自的分支里，不受这条影响。
      statusText.textContent = "";
    } else if (paperComplete(c)) {
      // 绿色完成条已经把「全部 N 题已处理完」写在下面了，这里不再重复一遍。
      statusText.textContent = "";
    } else {
      statusText.textContent = `全部 ${c.all} 题已处理完。` + aiNote(c);
    }
    if (!isProcessing) {
      const plan = paper.processing_plan || {};
      // 小截图整图识读时，这一页的题已经由看图模型读出来了，不能再说“这页没切出题”。
      const manualPages = plan.mode === "vision_direct"
        ? []
        : (plan.pages || []).filter((page) => page.mode === "manual");
      const noTextLayer = !paper.parse_mode || paper.parse_mode !== "mineru";
      const reason = String(plan.split_mineru_error || plan.fallback_reason || "").trim();
      const inErrorBar = Boolean(reason) && String(paper.error || "").includes(reason);
      const showReason = Boolean(reason) && !inErrorBar && !QBReviewGuidance.historicalParseReason(paper);
      const rawWarnings = Array.isArray(plan.warnings)
        ? plan.warnings.map((w) => String(w || "").trim()).filter(Boolean)
        : [];
      const seenDetails = new Set();
      const details = [];
      const pushDetail = (line) => {
        const clean = String(line || "").trim();
        if (!clean || seenDetails.has(clean)) return;
        if (Array.from(seenDetails).some((item) => item.includes(clean) || clean.includes(item))) return;
        seenDetails.add(clean);
        details.push(clean);
      };
      if (showReason) pushDetail(reason);
      rawWarnings.forEach(pushDetail);
      if (manualPages.length && noTextLayer && !intakeActive) {
        const note = QBProgress.manualPagesNote(manualPages.length, c.all);
        if (!c.all && details.length && paper.pages?.length && paper.status === "ready") {
          statusText.textContent = `共 ${paper.pages.length} 页，请从原卷手工选取题目。`;
          if (note && !plan.native_book_fallback && !plan.native_numbering_fallback) pushDetail(note);
        } else if (note) {
          pushDetail(note);
        }
      }
      details.forEach((line) => statusText.append(el("span", "processing-detail", line)));
      if (paper.can_resume_split_mineru && QBProgress.canContinueAiCut(paper)) {
        statusText.append(button("继续补切原图", "small quiet", () => continueAiCut()));
      }
    }
    const processingPanel = $("processingPanel");
    const stageModel = isProcessing ? processing : (bgProcessing?.showStages ? bgProcessing : null);
    processingPanel.hidden = !stageModel;
    const progress = $("progress");
    if (stageModel) {
      const stages = $("processingStages");
      const stageList = stageModel.stages || QBProgress.STAGES;
      stages.classList?.toggle("is-four-step", stageList.length === 4);
      stages.replaceChildren(...stageList.map((stage, index) => {
        const item = el("span", "processing-stage", stage.label);
        if (index < stageModel.stageIndex) item.classList.add("done");
        if (index === stageModel.stageIndex) {
          item.classList.add("current");
          item.setAttribute("aria-current", "step");
        } else if (index === stageModel.parallelStageIndex) {
          item.classList.add("parallel");
          item.title = "与 AI 读题同步进行中";
        }
        return item;
      }));
      const determinate = Boolean(isProcessing && processing?.determinate);
      progress.hidden = !determinate;
      if (determinate) {
        const percent = Math.round(processing.ratio * 100);
        $("progressBar").style.width = `${percent}%`;
        progress.setAttribute("aria-valuenow", String(percent));
      } else {
        $("progressBar").style.width = "0%";
        progress.removeAttribute("aria-valuenow");
      }
    }
    if (typeof syncStatusTickTimer === "function") syncStatusTickTimer();
    const error = $("paperError");
    error.hidden = paper.status !== "failed";
    error.classList.toggle("paused", Boolean(paper.recoverable_pause));
    if (!error.hidden) {
      // 一张题卡都没有 = 自动切题什么也没切出来：这时最显眼的按钮该是“继续 AI
      // 切题”，它复用已存的解析结果，不重新上传、不再花一次额度。而本地为什么
      // 没切出来，比“处理失败”更值得读，所以先说那句。
      const cutProducedNothing = (paper.error || "").startsWith("自动切题没有切出");
      const actions = el("span", "error-actions");
      const recoverable = cutProducedNothing && QBProgress.canContinueAiCut(paper);
      if (paper.can_resume_split_mineru && QBProgress.canContinueAiCut(paper)) {
        actions.append(button("继续补切原图", "small primary", () => continueAiCut()));
      } else if (recoverable) {
        actions.append(button("继续 AI 切题", "small primary", () => continueAiCut()));
        actions.append(button("准备原卷并切题", "small", () => switchToManual()));
      } else {
        actions.append(button("继续整理", "small primary", () => switchToManual()));
        if (cutProducedNothing && QBProgress.canContinueAiCut(paper)) {
          actions.append(button("继续 AI 切题", "small", () => continueAiCut()));
        }
        actions.append(button(paper.parse_mode === "mineru" ? "重试自动处理" : "重试准备原卷", "small", () => retryPaper()));
      }
      if (paper.kind === "pdf" && paper.material_type !== "book") {
        actions.append(button("按教材重试", "small", () => retryPaper("book")));
      }
      actions.append(button("删除任务", "small danger", deletePaper));
      error.replaceChildren(
        el("span", "", cutProducedNothing
          ? (paper.processing_plan?.fallback_reason || paper.error || "处理失败")
          : (paper.error || "处理失败")),
        actions);
    }
    renderMeter(c);
    renderDoneBanner(c);
    const structureBlocked = paper.status === "needs_grouping";
    renderPublishButton(c, structureBlocked);
    const notes = paper.notes || [];
    // 处理记录集中放在设置中；需要立即处理的失败和结构问题仍保留主界面提示。
    $("notesBox").hidden = true;
    $("notesList").replaceChildren(...notes.map((note) => el("li", "", note)));
    $("resegment").hidden = !["ready", "failed"].includes(paper.status) || paper.has_mineru_blocks === false;
    const canReorder = Boolean(paper.photos) && (paper.pages || []).length > 1 && ["ready", "failed", "needs_grouping"].includes(paper.status);
    $("pageOrder").hidden = !canReorder;
    syncTrashControls();
    // 题号重复/页序黄条不再提示：需要时右键「调整页序」「拆分任务」即可。
    const check = $("orderCheck");
    if (check) {
      check.hidden = true;
      check.replaceChildren();
    }
    renderSettingsTask();
    renderIntakeStepper(paper, c);
    renderCutReadingStage();
    const toolbarEl = $("toolbar");
    if (toolbarEl) toolbarEl.hidden = !c.all && Boolean(paper.pages?.length);
    renderFilters(c);
    renderEntryChapterNav();
    if (splitCanvas && !splitUserToggledPapers.has(paper.id)) {
      const zeroReady = Boolean(!c.all && paper.pages?.length && !ACTIVE_STATUS.has(paper.status) && !paper.archived);
      if (zeroReady) {
        splitCanvas.setOpen(true, { render: false });
      } else {
        const wideDesktop = typeof window.matchMedia === "function"
          ? window.matchMedia("(min-width: 1120px)").matches
          : (window.innerWidth || 0) >= 1120;
        const savedSplit = readPref("qb-split-canvas", wideDesktop ? "1" : "0") === "1";
        splitCanvas.setOpen(wideDesktop && savedSplit, { render: false });
      }
    }
    splitCanvas?.syncPaper(paper);
    renderSplitRangeNotice();
    renderSplitBatchNotice();
    renderCards();
  }

  function renderIntakeStepper(paper, c) {
    const stepper = $("intakeStepper");
    const calc = window.QBIntakeSplitCanvas?.computeStepperState;
    if (!stepper || typeof calc !== "function" || !paper) {
      if (stepper) stepper.hidden = true;
      return;
    }
    const model = calc(paper, c);
    stepper.hidden = false;
    stepper.replaceChildren(...model.steps.map((item) => {
      const li = el("li", `intake-step is-${item.status}${item.step === model.activeStep ? " is-current" : ""}`);
      const btn = el("button", "intake-step-btn");
      btn.type = "button";
      btn.append(el("span", "intake-step-label", item.label), el("span", "intake-step-hint", item.hint));
      btn.addEventListener("click", () => {
        if (item.step === 1) {
          if (splitCanvas && !splitCanvas.isOpen()) splitCanvas.setOpen(true);
          if (paper.pages?.length) openPageDialog("view");
        } else if (item.step === 2) {
          state.filter = "todo";
          renderPaper();
          const firstTodo = (state.questions || []).find((q) => !isApproved(q) && !q.trashed);
          if (firstTodo) setCurrent(firstTodo.id, { scroll: true, focus: true });
        } else {
          if (paperComplete(c)) $("doneBanner")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          else void archivePaper();
        }
      });
      li.append(btn);
      return li;
    }));
  }

  /**
   * 统计当前试卷分组章节，并在存在多章时直接挂载在当前激活试卷下方呈树形目录展示
   */
  function renderEntryChapterNav() {
    const nav = $("entryChapterNav");
    const list = $("entryChapterList");
    const countEl = $("entryChapterCount");
    const toggleBtn = $("entryChapterToggle");
    if (!nav || !list) return;
    const paperList = $("paperList");
    const activeItem = paperList?.querySelector?.(".paper-item.active") || null;
    if (activeItem && nav.parentElement !== activeItem) {
      activeItem.append(nav);
    } else if (!activeItem && paperList && paperList.contains(nav)) {
      paperList.after(nav);
    }
    const questions = (state.questions || []).filter((q) => !q.trashed);
    const chapters = [];
    const byTitle = new Map();
    for (const q of questions) {
      const title = String(q?.group?.title || "").trim();
      if (!title) continue;
      let chapter = byTitle.get(title);
      if (!chapter) {
        chapter = { title, firstId: q.id, firstTodoId: null, total: 0, approved: 0, questionIds: new Set() };
        byTitle.set(title, chapter);
        chapters.push(chapter);
      }
      chapter.total += 1;
      chapter.questionIds.add(q.id);
      if (isDone(q)) chapter.approved += 1;
      else if (chapter.firstTodoId === null) chapter.firstTodoId = q.id;
    }
    if (chapters.length < 2) {
      nav.hidden = true;
      activeItem?.classList?.remove?.("has-chapters");
      list.replaceChildren();
      if (countEl) countEl.textContent = "";
      return;
    }
    nav.hidden = false;
    activeItem?.classList?.add?.("has-chapters");
    if (toggleBtn && !nav.classList.contains("is-collapsed")) {
      toggleBtn.setAttribute("aria-expanded", "true");
    }
    if (countEl) countEl.textContent = `${chapters.length} 节`;
    list.replaceChildren(...chapters.map((chapter) => {
      const item = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "entry-chapter-link";
      if (chapter.approved >= chapter.total) btn.classList.add("is-done");
      if (state.current !== null && chapter.questionIds.has(state.current)) btn.classList.add("is-active");
      btn.dataset.chapterTitle = chapter.title;
      btn.dataset.questionIds = [...chapter.questionIds].join(",");
      const titleSpan = el("span", "entry-chapter-title", chapter.title);
      titleSpan.title = `${chapter.title}（已通过 ${chapter.approved}/${chapter.total} 题）`;
      const badge = el("span", "entry-chapter-badge",
        chapter.approved >= chapter.total ? `✓ ${chapter.total}` : `${chapter.approved}/${chapter.total}`);
      btn.append(titleSpan, badge);
      btn.addEventListener("click", () => {
        // 优先定位本章节在当前筛选下第一张可见的题；若本章节全部被筛选隐藏，则切回「全部」定位章节首题
        const firstVisible = (state.questions || []).find(
          (q) => !q.trashed && chapter.questionIds.has(q.id) && (typeof visible !== "function" || visible(q))
        );
        const targetId = firstVisible ? firstVisible.id : chapter.firstId;
        if (!firstVisible && state.filter !== "all") {
          setFilter("all");
        }
        jumpToChapterQuestion(targetId);
      });
      item.append(btn);
      return item;
    }));
  }

  let pendingChapterJumpId = null;

  /**
   * 稳定滚动并暴露目标题卡至吸顶工具栏正下方（兼容长卷分批渲染与 content-visibility: auto 高度估算偏差）
   * @param {number} targetId 目标题目 ID
   */
  function jumpToChapterQuestion(targetId) {
    if (targetId === null || targetId === undefined) return;
    pendingChapterJumpId = targetId;
    setCurrent(targetId, { scroll: false, focus: false, hold: true });
    let settleLeft = 4;
    let waitFrames = 90;
    const alignStep = () => {
      if (pendingChapterJumpId !== targetId) return;
      const card = document.querySelector(`.card[data-id="${targetId}"]`);
      if (!card) {
        if (waitFrames > 0) {
          waitFrames -= 1;
          requestAnimationFrame(alignStep);
        }
        return;
      }
      card.classList.add("is-current");
      // 首次用 instant 贴近目标位置，随后多帧按 viewTop() 精确微调，避免 content-visibility 重排漂移
      const desiredTop = (typeof viewTop === "function" ? viewTop() : 96) + 12;
      if (settleLeft === 4) {
        card.scrollIntoView({ block: "start", behavior: "instant" });
      }
      const delta = card.getBoundingClientRect().top - desiredTop;
      if (Math.abs(delta) > 2) {
        window.scrollBy({ top: delta, behavior: "instant" });
      }
      if (settleLeft > 0) {
        settleLeft -= 1;
        requestAnimationFrame(alignStep);
      } else {
        pendingChapterJumpId = null;
        card.focus?.({ preventScroll: true });
      }
    };
    requestAnimationFrame(alignStep);
  }

  /**
   * 随当前聚焦题号高亮左侧章节目录对应项，不重绘整份列表
   * @param {number|null} currentId 当前聚焦题目 ID
   */
  function syncActiveChapterNav(currentId) {
    const list = $("entryChapterList");
    if (!list) return;
    const target = currentId !== null && currentId !== undefined ? String(currentId) : "";
    list.querySelectorAll(".entry-chapter-link").forEach((btn) => {
      const ids = String(btn.dataset.questionIds || "").split(",");
      btn.classList.toggle("is-active", Boolean(target) && ids.includes(target));
    });
  }

  const cutReadingRequests = new Set();
  const cutReadingStops = new Set();
  const cutReadingErrors = new Map();
  const cutReadingStopErrors = new Map();
  const directImageReview = new Set();
  const questionReadingRequests = new Set();
  const newUploadReadContinuations = new Set();

  function paperReadSubmissionPending(paperId = state.paperId) {
    return cutReadingRequests.has(paperId) || cutReadingStops.has(paperId) || (state.paperId === paperId
      && state.questions.some((q) => questionReadingRequests.has(q.id)));
  }

  function renderReadingControls() {
    state.questions.forEach((q) => { if (q.body_mode === "source_image" || q.processing_mode === "manual") state.rendered.delete(q.id); });
    renderCards();
    renderCutReadingStage();
  }

  // 题卡上的 reader_not_configured 只用来写失败摘要；能不能点批量按钮只看 live readiness。
  // 以前信任陈旧 suggestion 会在密钥配好后仍锁死「识读未完成题目」。
  function latestReaderConfigFailure() {
    let latest = null;
    for (const question of state.questions || []) {
      const suggestion = question.ocr_suggestion;
      if (!suggestion || suggestion.error_kind !== "reader_not_configured") continue;
      if (suggestion.revision !== question.content_revision) continue;
      if (!latest || Number(suggestion.revision || 0) >= Number(latest.revision || 0)) latest = suggestion;
    }
    return latest;
  }

  function renderCutReadingProgress(summary, { allSettled = false, stage = 2 } = {}) {
    const panel = $("cutReadingProgress");
    if (!panel) return;
    if (allSettled || stage === 1 || !summary.saved) {
      panel.hidden = true;
      panel.replaceChildren();
      return;
    }
    const total = summary.saved;
    const unread = Math.max(0, total - summary.done - summary.pending - summary.failed);
    const completed = Math.min(total, summary.done);
    const percent = total ? Math.round((completed / total) * 100) : 0;
    panel.hidden = false;
    panel.replaceChildren();
    const meter = el("div", "cut-reading-meter");
    meter.setAttribute("role", "progressbar");
    meter.setAttribute("aria-valuemin", "0");
    meter.setAttribute("aria-valuemax", String(total));
    meter.setAttribute("aria-valuenow", String(completed));
    meter.setAttribute("aria-label", `识读进度 ${completed}/${total}`);
    const bar = el("span", "cut-reading-meter-bar");
    bar.style.width = `${percent}%`;
    meter.append(bar);
    const text = el("p", "cut-reading-progress-text",
      `已识读 ${summary.done} · 进行中 ${summary.pending} · 失败 ${summary.failed} · 待识读 ${unread}（共 ${total}）`);
    panel.append(meter, text);
  }

  // 录题页的“能做什么”清单。设置页表单仍由 API 配置模块负责；这里只回答
  // 不配置模型能不能录、Token 是什么、中转站 Base URL 何时需要填。
  function renderCutCapabilityGuide() {
    const node = $("cutCapabilityStatus");
    if (!node) return;
    const status = state.status || {};
    const reading = status.reader_readiness;
    const mineruReady = Boolean(status.mineru);
    const readerReady = Boolean(reading && reading.ready);
    const rows = [
      {
        ready: true,
        title: "手工切题 / 原图入库",
        detail: "始终可用，不需要 API Key。"
      },
      {
        ready: mineruReady,
        title: "MinerU 自动切题",
        detail: mineruReady ? "已保存 Token。" : "未配置 Token；可先手工切题，Token 就是 MinerU 密钥。"
      },
      {
        ready: readerReady,
        title: "AI 看图识题",
        detail: readerReady
          ? `当前可用：${reading.label || status.reader || "已配置服务"}。`
          : "未配置看图模型；切好的原图仍可直接审核入库。"
      }
    ];
    node.replaceChildren(...rows.map((row) => {
      const line = el("div", `cut-cap-row${row.ready ? " is-ready" : ""}`);
      line.append(el("i", "cut-cap-dot", ""), el("b", "", `${row.title}：`), el("span", "", row.detail));
      return line;
    }));
  }

  function renderCutReadingStage() {
    const paper = state.paper;
    const host = $("cutReadingStage");
    const summary = QBCutReading.cutReadingSummary(state.questions);
    host.hidden = !QBCutReading.showCutReadingStage(paper, summary);
    if (host.hidden) {
      const progress = $("cutReadingProgress");
      if (progress) { progress.hidden = true; progress.replaceChildren(); }
      return;
    }
    if (summary.pending) cutReadingErrors.delete(paper.id);
    if (!summary.pending) cutReadingStopErrors.delete(paper.id);
    const stage = directImageReview.has(paper.id) && !summary.pending ? 3 : summary.stage;
    // 单张完整照片、手工卷、还没有任何题卡：给一个整图 AI 识读入口（与后端 single_image_read 准入一致）。
    const singlePhoto = Boolean(paper) && paper.kind === "image" && Array.isArray(paper.pages) && paper.pages.length === 1
      && paper.parse_mode === "manual" && !(paper.processing_plan || {}).cut_only && !(paper.processing_plan || {}).scan_only
      && !paper.demo && ["ready", "failed"].includes(paper.status) && !(state.questions || []).length;
    // 1.25.44：全部入库以后，下面的绿条已经写「全部 N 题已处理完 · 下一份」，
    // 步骤卡里再摆一颗「开始审核」就是两个“下一步”在打架。全部做完就不摆它；
    // 「继续切题与校正」保留 —— 还要从原卷补题时，那是入口。
    const allSettled = state.questions.length > 0 && state.questions.every((q) => Boolean(q.approved) || Boolean(q.publication && q.publication.up_to_date));
    host.dataset.stage = String(stage);
    const stepsEl = $("cutReadingSteps");
    if (stepsEl) {
      stepsEl.hidden = Boolean($("intakeStepper") && !$("intakeStepper").hidden);
      stepsEl.replaceChildren(...["切题", "AI 识读", "审核"].map((label, index) => {
        const step = el("li", index + 1 === stage ? "current" : index + 1 < stage ? "done" : "");
        step.append(el("b", "", String(index + 1)), document.createTextNode(label));
        if (index + 1 === stage) step.setAttribute("aria-current", "step");
        return step;
      }));
    }
    $("cutReadingTitle").textContent = allSettled ? "这份卷子的题都已入库"
      : stage === 1 ? "先切出每道题"
      : summary.pending ? (summary.saved
        ? `正在识读：已完成 ${summary.done} / ${summary.saved}`
        : `${summary.pending} 道题正在 AI 识读`)
        : summary.failed && stage === 2 ? `${summary.failed} 道识读失败，可重试`
          : stage === 2 ? `${summary.eligibleIds.length} 道题尚未识读`
            : "对照原卷核对文字和配图，审核后入库";
    $("cutReadingDetail").textContent = allSettled
      ? "录入已完成。卷还留在左侧列表，需要时再自行归档；要继续从原卷补题用「继续切题与校正」，要看已入库的题去题库工作台。"
      : stage === 1
      ? (singlePhoto
        ? "整图 AI 识读会把这张照片整张发给看图读题模型，先出待核对题卡，不自动入库；也可以手工框题，切题只保存原图范围。"
        : "框出完整题目，跨页或跨栏可以添加多个片段。切题只保存原图范围，不调用 AI。")
      : summary.pending ? "AI 直接读取已保存的题目范围，无需重新框选。识读成功后文字会显示在原图旁，接着核对配图并审核。"
        : stage === 2 ? "题目范围已保存，尚未提交识读。你可以主动识读未完成题目，也可以直接原图审核或继续切题与校正。"
          : "检查文字是否完整、题型及配图是否正确。读错可编辑或重读这题；标签与参考答案仍默认关闭。";
    renderCutReadingProgress(summary, { allSettled, stage });
    const actions = $("cutReadingActions");
    actions.replaceChildren();
    const notReady = readerUnavailable();
    const configFailure = latestReaderConfigFailure();
    if (stage === 1 && singlePhoto) {
      // 局域网拍照默认只建手工卷；在电脑上点这里才把整张照片交给看图模型识读。
      const awaiting = typeof singleImageReads !== "undefined" && singleImageReads.has(paper.id);
      const aiRead = button(awaiting ? "正在提交整图识读……" : "整图 AI 识读这张照片", "primary",
        () => { void singleImageAiRead(); },
        "把这张照片整张发给看图读题模型识读（会使用模型额度），先出待核对题卡，不自动入库");
      aiRead.disabled = awaiting || manualSwitches.has(paper.id) || aiCutContinuations.has(paper.id)
        || paper.status !== "ready" || paperReadSubmissionPending(paper.id) || Boolean(notReady);
      if (notReady) {
        aiRead.title = "先在“设置 → API 配置”里填好密钥，再回来整图识读。";
        cutReadingErrors.set(state.paperId, readerUnavailableSentence(notReady));
      } else if (paper.status !== "ready" && paper.status !== "failed") {
        aiRead.title = "请先等当前处理结束或恢复这份资料，再整图识读。";
      }
      actions.append(aiRead);
    }
    if (stage === 1) {
      const cut = button(manualSwitches.has(paper.id) ? "正在准备原卷…" : "开始切题与校正", singlePhoto ? "" : "primary", openManualCut,
        "在同一原卷画布中框选题目、调框和改题号；完成后由你选择识读或直接审核");
      cut.disabled = manualSwitches.has(paper.id) || aiCutContinuations.has(paper.id);
      actions.append(cut);
    } else if (summary.eligibleIds.length && !summary.pending) {
      const retryFailed = summary.failedIds.length > 0;
      const readIds = retryFailed ? summary.failedIds : null;
      const readLabel = retryFailed
        ? `重新识读失败题目（${summary.failedIds.length}）`
        : `识读未完成题目（${summary.eligibleIds.length} 题）`;
      const read = button(readLabel, "primary", () => readCutQuestions(readIds));
      read.disabled = paperReadSubmissionPending(paper.id) || paper.status !== "ready" || Boolean(notReady);
      if (paper.status !== "ready") read.title = "请先继续手工整理或重试恢复这份资料，再开始 AI 识读。";
      if (notReady) {
        cutReadingErrors.set(state.paperId, readerUnavailableSentence(notReady));
        read.title = "先在“设置 → API 配置”里填好密钥，再回来识读。";
      } else if (configFailure) {
        cutReadingErrors.set(state.paperId, "先前因未配置失败的题目现可重试。");
        read.title = "密钥已就绪，可重新提交识读。";
      } else if (cutReadingErrors.get(state.paperId) && /API\s*Key|没有配置|未配置/.test(cutReadingErrors.get(state.paperId))) {
        cutReadingErrors.delete(state.paperId);
      }
      if (cutReadingRequests.has(paper.id)) read.textContent = "正在提交识读……";
      actions.append(read);
    }
    if (summary.pending) {
      const stop = button(cutReadingStops.has(paper.id) ? "正在停止识读……" : "停止识读", "", stopCutReading, "停止本机等待，保留题目裁片和已经成功的文字；不再采用本轮迟到结果");
      stop.disabled = paperReadSubmissionPending(paper.id);
      actions.append(stop);
    }
    if (stage !== 1 && !summary.pending && stage !== 3) {
      actions.append(button("直接原图审核", "quiet", () => { directImageReview.add(paper.id); renderCutReadingStage(); focusCutReview(); }));
    }
    const cutReadyCards = typeof eligibleCutImageCards === "function"
      ? eligibleCutImageCards()
      : (state.questions || []).filter((q) => (
        q && q.body_mode === "source_image" && q.regions?.length
        && !q.ocr_pending && ["green", "yellow"].includes(q.state)
        && !(q.publication && q.publication.up_to_date)
      ));
    if (stage !== 1 && !summary.pending && cutReadyCards.length) {
      actions.append(button(`原图批量入库（${cutReadyCards.length} 题）`, stage === 3 && !allSettled ? "primary" : "", () => publishCutImages(),
        "将已切好的原图题卡直接存入正式题库（可暂不选题型，后续可在题库随时改题型、打标签或按需转文字）"));
    }
    if (stage === 3 && !allSettled) actions.append(button("开始审核", "", () => focusCutReview()));
    if (stage !== 1) {
      const cut = button(manualSwitches.has(paper.id) ? "正在准备原卷…" : "继续切题与校正", "quiet", openManualCut);
      cut.disabled = manualSwitches.has(paper.id) || aiCutContinuations.has(paper.id);
      actions.append(cut);
    }
    const stopError = cutReadingStopErrors.get(paper.id);
    const error = stopError || cutReadingErrors.get(paper.id);
    $("cutReadingError").hidden = !error;
    $("cutReadingError").textContent = error || "";
    $("cutReadingError").classList.toggle("cut-reading-hint", Boolean(error) && !stopError && !notReady && Boolean(configFailure));
    // 「API Key」也算要人动手去配：readerUnavailableSentence 说的是「还没有 API Key」，
    // 原来那条正则只认「配置/密钥」连用，会把这个链接藏掉。
    $("cutReadingSettings").hidden = !error || Boolean(stopError) || !notReady
      || !/(配置.*(?:读题|看图)|(?:读题|看图).*(?:配置|密钥)|API\s*Key|去“?设置)/i.test(error);
    renderCutCapabilityGuide();
  }

  function openManualCut() {
    if (manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId)) return;
    if (state.paper?.status === "ready") {
      newUploadReadContinuations.delete(state.paperId);
      openPageDialog("view");
    } else void switchToManual();
  }

  function renderPageFallbackNotice(paper, mode) {
    const notice = $("pageFallbackNotice");
    const plan = paper?.processing_plan;
    const reason = ["view", "new"].includes(mode) && plan?.fallback_auto_manual
      ? String(plan.fallback_reason || "").trim()
      : "";
    if (notice.textContent !== reason) notice.textContent = reason;
    notice.hidden = !reason;
  }

  function focusCutReview(questionId = null) {
    state.filter = "all";
    const q = questionById(questionId) || state.questions.find((item) => !isApproved(item)) || state.questions[0];
    if (q) setExpanded(q.id, true);
    renderPaper();
    if (q) setCurrent(q.id, { scroll: true, focus: true });
  }

  // 旧的「切题完成」入口：现在生产上走 returnFromOriginalLayout。
  // 但四个测试（test_manual_cut_complete、test_cut_reading_stages、
  // test_automatic_cut_reading、test_teaching）仍然从源码里把这段取出来跑，
  // 盯的是「切题完成不自动调用 AI 识读」这条安全线。
  // 等那几个测试改成盯新入口，这段就可以删了。
  // eslint-disable-next-line no-unused-vars
  async function enterCutReadingStage(paperId = state.paperId, questionIds = null) {
    if (!paperId || state.paperId !== paperId) return false;
    if ($("pageDialog").open) $("pageDialog").close();
    newUploadReadContinuations.delete(paperId);
    directImageReview.delete(paperId);
    const refreshed = await refreshPaper();
    if (!refreshed || state.paperId !== paperId) return false;
    if (state.paper?.demo) {
      focusCutReview();
      teach({ type: "cutComplete" });
      toast("切题已完成，示例保留原图。对照后即可审核；本次练习未调用 AI。", "success");
      return true;
    }
    if (state.paperId !== paperId) return false;
    $("cutReadingStage").scrollIntoView({ behavior: "smooth", block: "center" });
    $("cutReadingTitle").focus({ preventScroll: true });
    toast("切题已完成；现在可以主动选择 AI 识读或直接原图审核。", "success");
    return true;
  }

  async function readNewlyCutUpload(paperId) {
    if (!newUploadReadContinuations.has(paperId) || state.paperId !== paperId || !state.paper) return;
    if (state.paper.status === "failed" || state.paper.archived || state.paper.demo) {
      newUploadReadContinuations.delete(paperId); return;
    }
    if (state.paper.status !== "ready" || paperReadSubmissionPending(paperId)) return;
    // Only this window's newly uploaded, locally cut paper continues once.
    // Reopening a historic paper or polling a failed reading cannot charge again.
    newUploadReadContinuations.delete(paperId);
    if (state.paper.parse_mode !== "native") return;
    const ids = QBCutReading.cutReadingSummary(state.questions).eligibleIds;
    if (!ids.length) return;
    if (!state.status?.reader || state.status.assistant_mode) {
      cutReadingErrors.set(paperId, "题目已切好并保留原图。自动 AI 识读需要看图读题服务，请在设置 → API 配置里配置；也可编辑或直接原图审核。");
      renderCutReadingStage();
      return;
    }
    await readCutQuestions(ids);
  }

  async function readCutQuestions(questionIds = null) {
    const paperId = state.paperId;
    if (!paperId || paperReadSubmissionPending(paperId) || state.paper?.demo || state.paper?.status !== "ready") return;
    const body = QBCutReading.cutReadingRequest(state.questions, questionIds, state.paper?.processing_plan?.revision);
    if (!body.question_ids.length) return;
    cutReadingRequests.add(paperId);
    cutReadingErrors.delete(paperId);
    cutReadingStopErrors.delete(paperId);
    directImageReview.delete(paperId);
    renderReadingControls();
    try {
      const data = await QBRegionWait.boundedRequest((signal) => api(`/api/papers/${paperId}/read-cut-questions`, {
        method: "POST", signal, body
      }), { timeoutMs: 30000 });
      if (state.paperId !== paperId) return;
      let queued = Number(data.queued || 0);
      let message = data.message || "";
      if (!queued && Array.isArray(data.skipped)) {
        // NOTE: 兼容未重启的旧版后端进程——旧版 read-cut-questions 未按 status='published' 过滤，
        // 会把仅有撤回记录的原图题误判跳过；对这部分候选改走已对齐 cut_guard 的单题 reread。
        const selected = new Set(body.question_ids);
        const fallbackIds = data.skipped
          .filter((item) => item && item.reason === "已审核或有入库记录，已保留" && selected.has(item.id))
          .map((item) => item.id);
        if (fallbackIds.length) {
          let fallbackQueued = 0;
          try {
            for (const id of fallbackIds) {
              if (state.paperId !== paperId) return;
              for (let attempt = 1; ; attempt += 1) {
                try {
                  await QBRegionWait.boundedRequest((signal) => api(`/api/questions/${id}/reread`, {
                    method: "POST", signal, body: { revision: body.revisions[String(id)] }
                  }), { timeoutMs: 30000 });
                  fallbackQueued += 1;
                  break;
                } catch (fallbackError) {
                  if (fallbackError?.status === 409) break;
                  // NOTE: 逐题兜底可能与后台 worker 写库并发撞上 SQLite 锁返回 500，退避重试避免整批中断
                  if (attempt > 3) throw fallbackError;
                  if (typeof setTimeout === "function") {
                    await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
                  }
                  if (state.paperId !== paperId) return;
                }
              }
            }
          } catch (fallbackError) {
            if (fallbackQueued && state.paperId === paperId) void refreshPaper();
            throw fallbackError;
          }
          if (state.paperId !== paperId) return;
          queued = fallbackQueued;
          if (queued) message = `已提交 ${queued} 道已切题目，识读完成后可直接审核。`;
        }
      }
      await refreshPaper();
      toast(message || (queued ? `已提交 ${queued} 道题识读，文字显示后请核对并审核` : "没有需要新识读的题目"), queued ? "success" : "");
    } catch (error) {
      if (state.paperId !== paperId) return;
      const message = error.name === "TimeoutError" ? "识读提交结果尚未确认，请稍后查看题卡。保存的范围与原图都保留。" : error.message;
      cutReadingErrors.set(paperId, message);
      // 红条是常驻的、位置固定、不压住任何按钮；toast 会飘到题卡上盖住
      // 「改字 / 调整范围 / AI 识读这题」，而且和红条是同一句话。
      // 这里以前不重画，红条其实压根没出现，是 toast 在替它兜底 ——
      // 现在红条自己出来，toast 就不必了。
      renderCutReadingStage();
      if (error.name === "TimeoutError") void refreshPaper();
    } finally {
      cutReadingRequests.delete(paperId);
      if (state.paperId === paperId) renderReadingControls();
    }
  }

  async function stopCutReading() {
    const paperId = state.paperId;
    if (!paperId || paperReadSubmissionPending(paperId) || !QBCutReading.cutReadingSummary(state.questions).pending) return;
    cutReadingStops.add(paperId);
    cutReadingStopErrors.delete(paperId);
    renderReadingControls();
    try {
      const data = await QBRegionWait.boundedRequest((signal) => api(`/api/papers/${paperId}/stop-cut-reading`, {
        method: "POST", body: {}, signal
      }), { timeoutMs: 30000 });
      if (state.paperId !== paperId) return;
      cutReadingErrors.delete(paperId);
      await refreshPaper();
      toast(data.message || "已停止本机识读等待，原图裁片和成功的读法保留；本机不再采用本轮迟到结果。", "success");
    } catch (error) {
      if (state.paperId !== paperId) return;
      const message = error.name === "TimeoutError" ? "停止识读的结果尚未确认，请稍后查看状态或重试；原图裁片保留。" : `未能停止识读：${error.message}`;
      cutReadingStopErrors.set(paperId, message);
      // 和上面同一个道理：这块面板自己的红条常驻、不压住按钮，toast 是重复。
      renderCutReadingStage();
      if (error.name === "TimeoutError") void refreshPaper();
    } finally {
      cutReadingStops.delete(paperId);
      if (state.paperId === paperId) renderReadingControls();
    }
  }

  function setFilter(key) {
    teach({ type: "filter", key });
    if (state.filter === key) return;
    if (typeof hideLens === "function") hideLens();
    state.filter = key;
    renderPaper();
    saveReviewState();
  }

  function renderFilters(c) {
    const box = $("filters");
    box.replaceChildren();
    FILTERS.forEach((filter, index) => {
      const active = state.filter === filter.key;
      if (filter.optional && !c[filter.key] && !active) return;
      const tab = el("button", `filter${active ? " active" : ""}${(filter.key === "todo" && c.todo) || (filter.key === "doubt" && c.doubt) ? " attention" : ""}`);
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.id = `filter-${filter.key}`;
      tab.dataset.filter = filter.key;
      tab.title = `${filter.label}（${index + 1}）${filter.title ? ` · ${filter.title}` : ""}`;
      tab.setAttribute("aria-selected", String(active));
      tab.setAttribute("aria-controls", "cards");
      tab.tabIndex = active ? 0 : -1;
      tab.append(el("span", "", filter.label), el("span", "filter-count", String(c[filter.key])));
      tab.addEventListener("click", (event) => {
        setFilter(filter.key);
        // A mouse click leaves focus on the tab, where Space and Enter would
        // press the tab again; hand it to the first card so the review keys work.
        if (event.detail > 0) {
          const first = state.questions.find(visible);
          if (first) requestAnimationFrame(() => setCurrent(first.id, { focus: true }));
        }
      });
      tab.addEventListener("keydown", (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        let next = index;
        if (event.key === "Home") next = 0;
        else if (event.key === "End") next = FILTERS.length - 1;
        else next = (index + (event.key === "ArrowRight" ? 1 : -1) + FILTERS.length) % FILTERS.length;
        setFilter(FILTERS[next].key);
        requestAnimationFrame(() => box.querySelector(`[data-filter="${state.filter}"]`)?.focus());
      });
      box.append(tab);
    });
    $("cards").setAttribute("aria-labelledby", `filter-${state.filter}`);
  }

  function visible(q) {
    if (state.filter === "todo" || state.filter === "green") return needsReview(q);
    if (state.filter === "doubt") return typeof needsDoubt === "function" ? needsDoubt(q) : false;
    // 「已入库」就是上面两段里的“不用再看”：打了勾的，和题库里已经原样放着的。
    if (state.filter === "approved") return isDone(q);
    if (state.filter === "ai") return isAiApproved(q);
    return true;
  }

  function questionDeleteBlockReason(q) {
    if (!q) return "找不到这道题";
    if (state.paper?.status !== "ready") return "任务处理完成后才能删除题卡";
    if (q.state === "waiting" || q.state === "reading") return "这道题仍在识读，完成后才能移到回收站";
    if (q.publication) return "这道题已经入库，为保留来源和版本记录，不能从审题任务中删除";
    return "";
  }

  // 题号左边的方框：打勾就是“标记通过”，已通过的再点一下就是撤销。
  // 1.12.6：方框是一个完整可逆的开关。题库里已经放着这道题（哪怕这道卡
  // 从没被人亲自打过勾）时，方框同样是实心的；取消它就同时把题库里的那版
  // 撤下来。以前这里只管“通过”，题库那条原封不动，所以看着像点了没反应。
  function approvalTick(q) {
    const approved = isHumanApproved(q);
    const byAi = isAiApproved(q);
    const published = isSettled(q);
    const ticked = approved || byAi || published;
    const blocked = !ticked && !figureJobPending(q) && figureBlocksApproval(q);
    const jobPending = !ticked && figureJobPending(q);
    const typeBlocked = !ticked && !blocked && !jobPending && typeBlocksApproval(q);
    const tick = el("button", `card-tick${byAi ? " ai" : ""}${published && !approved ? " published" : ""}`);
    tick.type = "button";
    tick.setAttribute("aria-pressed", byAi ? "mixed" : String(ticked));
    tick.setAttribute("aria-label", ticked ? `撤销第 ${q.number} 题的通过`
      : blocked ? `处理第 ${q.number} 题的配图` : `第 ${q.number} 题标记通过`);
    tick.title = ticked ? (published ? "已通过并入库；取消勾会同时从题库撤回（题卡和原卷都保留）"
      : "已标记通过；再点一下撤销（U）")
      : byAi ? `${agentLabel(q)} 对照原卷后打的勾，你还没核对。核对无误就点一下，变成你的通过（Enter）；不对就按 U 撤销`
        : jobPending ? "配图还在后台处理中；可先编辑文字，或点“手动框图 / 确认无图”立即接管"
        : blocked ? "配图还没处理好，点一下去处理"
          : typeBlocked ? "题型还没定，点一下去选题型"
          : canApprove(q) ? "对照原卷无误就打勾：标记通过（Enter）"
            : q.state === "red" ? "识读失败的题需先编辑或重读，不能直接通过" : "请等待识读完成";
    tick.disabled = !(ticked || blocked || typeBlocked || canApprove(q));
    tick.append(icon("check"));
    tick.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (ticked) revokeQuestion(q);
      else if (blocked) focusFigureReview(q);
      else if (typeBlocked) focusTypePicker(q);
      else approveQuestion(q, true);
    });
    return tick;
  }

  // 题型辅助：统一图标、说明、纠偏建议与单例浮层选择器（避免为几百张卡各挂 6 个 <option>）。
  const FALLBACK_TYPE_META = [
    { code: "single_choice", label: "单选题", short: "单选", key: "1", hint: "仅一项符合题意" },
    { code: "multiple_choice", label: "多选题", short: "多选", key: "2", hint: "多项或不定项选择" },
    { code: "fill_blank", label: "填空题", short: "填空", key: "3", hint: "含横线或括号空位" },
    { code: "true_false", label: "判断题", short: "判断", key: "4", hint: "判断正误 / 对错" },
    { code: "free_response", label: "解答题", short: "解答", key: "5", hint: "书写过程 · 自动留白" },
  ];

  function questionTypeMetaList() {
    return window.QBEditorHelpers?.QUESTION_TYPE_META || FALLBACK_TYPE_META;
  }

  function questionTypeMeta(code) {
    if (window.QBEditorHelpers?.getQuestionTypeMeta) return window.QBEditorHelpers.getQuestionTypeMeta(code);
    return FALLBACK_TYPE_META.find((item) => item.code === code)
      || { code: "unknown", label: TYPE_NAMES[code] || "题型未定", short: "未定", key: "", hint: "请对照原卷选定题型" };
  }

  function questionTypeIcon(code) {
    return window.QBEditorHelpers?.createTypeIcon?.(code, document) || null;
  }

  function questionTypeSuggestion(q) {
    return window.QBEditorHelpers?.suggestQuestionType?.(q) || null;
  }

  function questionHasTypeWarning(q) {
    const parse = window.QBEditorHelpers?.parseTypeFlag;
    if (!parse || !Array.isArray(q?.flags)) return false;
    return q.flags.some((flag) => Boolean(parse(flag)));
  }

  const typePopover = {
    panel: null,
    trigger: null,
    questionId: null,
    inViewer: false,
    activeIndex: 0,
    options: [],
    bound: false,
  };

  function closeTypePopover({ restoreFocus = false } = {}) {
    const prevTrigger = typePopover.trigger;
    if (typePopover.panel) {
      typePopover.panel.classList.remove("is-open");
      typePopover.panel.remove();
    }
    if (prevTrigger) {
      prevTrigger.setAttribute("aria-expanded", "false");
      prevTrigger.classList.remove("is-open");
    }
    typePopover.trigger = null;
    typePopover.questionId = null;
    typePopover.inViewer = false;
    typePopover.options = [];
    if (restoreFocus && prevTrigger && prevTrigger.isConnected) {
      prevTrigger.focus({ preventScroll: true });
    }
  }

  function highlightTypePopoverIndex(index) {
    const list = typePopover.options;
    if (!list.length) return;
    const next = (index + list.length) % list.length;
    typePopover.activeIndex = next;
    list.forEach((btn, i) => {
      const active = i === next;
      btn.classList.toggle("is-focused", active);
      btn.tabIndex = active ? 0 : -1;
    });
    list[next].focus({ preventScroll: true });
  }

  function bindTypePopoverGlobals() {
    if (typePopover.bound) return;
    typePopover.bound = true;
    document.addEventListener("pointerdown", (event) => {
      if (!typePopover.trigger || !typePopover.panel?.isConnected) return;
      if (typePopover.panel.contains(event.target) || typePopover.trigger.contains(event.target)) return;
      closeTypePopover();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (!typePopover.trigger || !typePopover.panel?.isConnected) return;
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key;
      if (key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeTypePopover({ restoreFocus: true });
        return;
      }
      if (key === "Tab") {
        closeTypePopover();
        return;
      }
      if (key >= "1" && key <= "5") {
        const idx = Number(key) - 1;
        const targetBtn = typePopover.options[idx];
        if (targetBtn) {
          event.preventDefault();
          event.stopPropagation();
          targetBtn.click();
        }
        return;
      }
      if (key === "ArrowDown" || key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        highlightTypePopoverIndex(typePopover.activeIndex + 1);
      } else if (key === "ArrowUp" || key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        highlightTypePopoverIndex(typePopover.activeIndex - 1);
      } else if (key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        highlightTypePopoverIndex(0);
      } else if (key === "End") {
        event.preventDefault();
        event.stopPropagation();
        highlightTypePopoverIndex(typePopover.options.length - 1);
      } else if (key === "Enter" || key === " ") {
        const targetBtn = typePopover.options[typePopover.activeIndex];
        if (targetBtn) {
          event.preventDefault();
          event.stopPropagation();
          targetBtn.click();
        }
      }
    }, true);
    window.addEventListener("resize", () => { if (typePopover.trigger) closeTypePopover(); }, { passive: true });
    document.addEventListener("scroll", (event) => {
      if (!typePopover.trigger || !typePopover.panel?.isConnected) return;
      if (typePopover.panel.contains(event.target)) return;
      closeTypePopover();
    }, { capture: true, passive: true });
  }

  function positionTypePopover(panel, trigger) {
    const rect = trigger.getBoundingClientRect();
    const margin = 12;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = panel.offsetWidth || 268;
    const ph = panel.offsetHeight || 280;
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < ph + gap && spaceAbove > spaceBelow;
    const top = openUp
      ? Math.max(margin, rect.top - ph - gap)
      : Math.min(vh - ph - margin, rect.bottom + gap);
    const left = Math.max(margin, Math.min(vw - pw - margin, rect.left));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.classList.toggle("is-above", openUp);
  }

  function openTypePopover(trigger, q, { inViewer = false, focusOption = true } = {}) {
    if (!trigger || !q) return;
    if (typePopover.trigger === trigger && typePopover.panel?.isConnected) {
      closeTypePopover({ restoreFocus: true });
      return;
    }
    bindTypePopoverGlobals();
    closeTypePopover();
    const latest = questionById(q.id) || q;
    const current = typeBlocksApproval(latest) ? "unknown" : (latest.question_type || "unknown");
    const hasWarning = questionHasTypeWarning(latest);
    const suggestion = questionTypeSuggestion(latest);
    const list = questionTypeMetaList();

    const panel = el("div", "qtype-popover");
    panel.setAttribute("role", "listbox");
    panel.setAttribute("aria-label", `选择第 ${latest.number} 题的题型`);

    const header = el("div", "qtype-popover-head");
    header.append(
      el("span", "qtype-popover-title", "选择题型"),
      el("span", "qtype-popover-shortcut", "按 1–5 秒选")
    );
    panel.append(header);

    if (suggestion && (hasWarning || current === "unknown")) {
      const note = el("div", "qtype-popover-note");
      note.append(
        el("span", "qtype-popover-note-dot"),
        el("span", "", `${suggestion.reason} · 推荐「${suggestion.label}」`)
      );
      panel.append(note);
    }

    const itemsWrap = el("div", "qtype-popover-list");
    const optionButtons = [];
    let initialFocusIdx = 0;
    list.forEach((meta, idx) => {
      const isCurrent = meta.code === current;
      const isRecommended = Boolean(suggestion && suggestion.type === meta.code && !isCurrent);
      if (isRecommended) initialFocusIdx = idx;
      else if (isCurrent && !suggestion) initialFocusIdx = idx;

      const opt = el(
        "button",
        `qtype-popover-item${isCurrent ? " is-current-type" : ""}${isRecommended ? " is-recommended" : ""}`
      );
      opt.type = "button";
      opt.setAttribute("role", "option");
      opt.setAttribute("aria-selected", String(isCurrent));
      opt.dataset.qtype = meta.code;

      const iconWell = el("span", "qtype-popover-icon");
      iconWell.dataset.qtype = meta.code;
      const svg = questionTypeIcon(meta.code);
      if (svg) iconWell.append(svg);

      const copy = el("span", "qtype-popover-copy");
      const line = el("span", "qtype-popover-line");
      line.append(el("strong", "qtype-popover-name", meta.label));
      if (isRecommended) line.append(el("span", "qtype-badge-rec", "推荐"));
      else if (isCurrent && hasWarning) line.append(el("span", "qtype-badge-cur warn", "待确认"));
      else if (isCurrent) line.append(el("span", "qtype-badge-cur", "当前"));
      const subText = isCurrent && hasWarning ? "点击确认保留并消除提醒" : meta.hint;
      copy.append(line, el("small", "qtype-popover-hint", subText));

      const tail = el("span", "qtype-popover-tail");
      if (isCurrent) {
        const chk = icon("check");
        chk.classList.add("qtype-popover-check");
        tail.append(chk);
      }
      tail.append(el("kbd", "qtype-popover-key", meta.key));

      opt.append(iconWell, copy, tail);
      opt.addEventListener("pointerenter", () => {
        typePopover.activeIndex = idx;
        optionButtons.forEach((node, i) => node.classList.toggle("is-focused", i === idx));
      });
      opt.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (isCurrent && !hasWarning) {
          closeTypePopover({ restoreFocus: true });
          return;
        }
        void setQuestionType(latest, meta.code, {
          confirm: isCurrent && hasWarning,
          keepViewer: inViewer,
        });
      });
      optionButtons.push(opt);
      itemsWrap.append(opt);
    });
    panel.append(itemsWrap);

    // 挂在当前顶层 <dialog>（如有）内，避免 showModal() 顶层遮罩挡住浮层。
    const host = trigger.closest?.("dialog[open]") || document.body;
    host.append(panel);
    positionTypePopover(panel, trigger);

    trigger.setAttribute("aria-expanded", "true");
    trigger.classList.add("is-open");
    typePopover.panel = panel;
    typePopover.trigger = trigger;
    typePopover.questionId = latest.id;
    typePopover.inViewer = inViewer;
    typePopover.options = optionButtons;
    typePopover.activeIndex = initialFocusIdx;

    requestAnimationFrame(() => {
      if (typePopover.panel !== panel || !panel.isConnected) return;
      panel.classList.add("is-open");
      if (focusOption) highlightTypePopoverIndex(initialFocusIdx);
    });
  }

  // 题号旁边的题型：读完的题可以直接改（只改题型，改了要重新标记通过）。
  function typePicker(q, { inViewer = false } = {}) {
    const code = q.question_type || "unknown";
    const meta = questionTypeMeta(code);
    if (!(q.state === "green" || q.state === "yellow")) {
      const badge = el("span", "qtype qtype-static");
      badge.dataset.qtype = code;
      const svg = questionTypeIcon(code);
      if (svg) badge.append(svg);
      badge.append(el("span", "qtype-label", TYPE_NAMES[code] || code));
      return badge;
    }
    const undecided = typeBlocksApproval(q);
    const hasWarning = !undecided && questionHasTypeWarning(q);
    const displayCode = undecided ? "unknown" : code;
    const labelText = undecided ? "题型未定 · 请选" : (TYPE_NAMES[code] || meta.label);
    const trigger = el(
      "button",
      `qtype qtype-select${undecided ? " undecided" : ""}${hasWarning ? " is-suspect" : ""}`
    );
    trigger.type = "button";
    trigger.dataset.qtype = displayCode;
    trigger.dataset.questionId = String(q.id);
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-label", `第 ${q.number} 题的题型：${undecided ? "题型未定" : labelText}`);
    trigger.title = undecided
      ? "题型没读出来：点击或按 T 选定题型（展开后按 1–5 秒选）"
      : hasWarning
        ? "题型待核对：点击或按 T 快速修改或确认（展开后按 1–5 秒选）"
        : `当前为${labelText} · 点击或按 T 切换题型（1–5 秒选，改后需重新通过）`;

    const svg = questionTypeIcon(displayCode);
    if (svg) trigger.append(svg);
    trigger.append(el("span", "qtype-label", labelText));
    if (hasWarning) trigger.append(el("span", "qtype-suspect-dot"));
    const caret = icon("chevron");
    caret.classList.add("qtype-caret");
    trigger.append(caret);

    trigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openTypePopover(trigger, q, { inViewer, focusOption: true });
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        openTypePopover(trigger, q, { inViewer, focusOption: true });
      }
    });
    return trigger;
  }

  // 审核页的「知识点」「难度」两个胶囊（issue #106）。
  //
  // 以前这两样根本没有落点：`on_intake.tags` 默认关，页面上只剩一句「标签与参考答案
  // 仍默认关闭」；星级只写在浏览器 localStorage 里。于是老师在核对时想顺手打个标
  // 无处可写，想给题评个难度，换台电脑、清个缓存就没了。
  //
  // 现在它们先落在 Question.intake_* 上（审核期的题还没有 PublishedQuestion 快照），
  // 点「入库」那一下由题库侧补成正式标签关系与 difficulty_stars（见 library.publish）。
  // 两者都属题卡元数据，不进 content_hash：打完标不需要重新终审。
  const intakeTagCache = { rows: null, revision: 0, inflight: null };
  const intakePanel = { trigger: null, panel: null, bound: false, qid: null };

  function intakeTagIds(q) {
    return Array.isArray(q.intake_tags) ? q.intake_tags.map(String) : [];
  }

  function intakeStars(q) {
    const stars = Number(q.intake_stars);
    return stars >= 1 && stars <= 5 ? stars : 0;
  }

  function intakeTagRows() {
    if (intakeTagCache.rows) return Promise.resolve(intakeTagCache.rows);
    if (!intakeTagCache.inflight) {
      // 标签目录是 GET，但后端同样要 X-QB-Request 校验（跨站读不到目录）；
      // api() 默认只给非 GET 加这个头，所以这里必须显式带上，否则浮层永远是
      // 「标签目录读取失败」。
      intakeTagCache.inflight = api("/api/library/tags", { headers: { "X-QB-Request": "1" } })
        .then((data) => {
          // revision 是目录的乐观锁版本号，新建标签时要带回去比对；以前丢掉了，
          // 于是「就地新建」只能去标签管理页做。
          const revision = Number(data?.revision);
          if (Number.isFinite(revision) && revision > 0) intakeTagCache.revision = revision;
          const rows = (Array.isArray(data?.tags) ? data.tags : [])
            .filter((row) => row && row.id && row.name && row.active !== false)
            .map((row) => ({
              id: String(row.id),
              name: String(row.name),
              aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
            }));
          intakeTagCache.rows = rows;
          return rows;
        })
        .catch((error) => {
          intakeTagCache.inflight = null;
          throw error;
        });
    }
    return intakeTagCache.inflight;
  }

  function intakeTagRowFromTag(tag) {
    if (!tag || !tag.id || !tag.name) return null;
    return {
      id: String(tag.id),
      name: String(tag.name),
      aliases: Array.isArray(tag.aliases) ? tag.aliases.map(String) : [],
    };
  }

  function adoptIntakeTagRow(row) {
    if (!row) return null;
    const rows = Array.isArray(intakeTagCache.rows) ? intakeTagCache.rows : [];
    const existing = rows.find((item) => item.id === row.id) || rows.find((item) => item.name === row.name);
    if (existing) return existing;
    intakeTagCache.rows = [row, ...rows];
    return row;
  }

  // 目录里没有的名字就地新建：走的是题库右栏「＋新建标签」同一个接口
  // （POST /api/library/tags，action=create_tag），建出来的标签两个页面共用同一份目录。
  async function createIntakeTag(rawName) {
    const name = String(rawName || "").trim();
    if (!name) return null;
    // 后端要求 request_id 是 UUID（会用它做幂等键），自拟的 intake-tag- 前缀串会被判“缺少有效的操作编号”
    const requestId = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
      ? crypto.randomUUID()
      : (() => {
        const rnd = (typeof crypto !== "undefined" && crypto.getRandomValues)
          ? Array.from(crypto.getRandomValues(new Uint8Array(16)))
          : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
        rnd[6] = (rnd[6] & 0x0f) | 0x40;
        rnd[8] = (rnd[8] & 0x3f) | 0x80;
        const hex = rnd.map((b) => b.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      })();
    const post = () => api("/api/library/tags", {
      method: "POST",
      body: {
        action: "create_tag",
        name,
        kind: "custom",
        levels: [],
        aliases: [],
        revision: intakeTagCache.revision,
        request_id: requestId,
      },
    });
    let data = null;
    try {
      data = await post();
    } catch (error) {
      // 目录是乐观锁（后端比对 revision）：别处改过目录会回 409，这时自己拉一份最新的再试一次，
      // 而不是把「请刷新页面」丢给正在打标的老师。
      if (error?.status !== 409) {
        toast(error?.message || "新建知识点失败", "error");
        return null;
      }
      intakeTagCache.rows = null;
      intakeTagCache.inflight = null;
      try {
        await intakeTagRows();
        data = await post();
      } catch (retryError) {
        toast(retryError?.message || "新建知识点失败", "error");
        return null;
      }
    }
    const revision = Number(data?.revision);
    if (Number.isFinite(revision) && revision > 0) intakeTagCache.revision = revision;
    const catalogueTags = Array.isArray(data?.catalogue?.tags) ? data.catalogue.tags : [];
    const created = catalogueTags.find((tag) => String(tag?.name || "") === name) || null;
    const row = adoptIntakeTagRow(intakeTagRowFromTag(created));
    if (row) return row;
    // 有的返回只带操作结果、不带整份目录：重新读一次目录，按名字把它捞出来。
    intakeTagCache.rows = null;
    intakeTagCache.inflight = null;
    const rows = await intakeTagRows().catch(() => null);
    return rows ? adoptIntakeTagRow(rows.find((item) => item.name === name) || null) : null;
  }

  async function saveIntakeMeta(q, payload, { quiet = false } = {}) {
    const target = questionById(q.id) || q;
    try {
      const data = await api(`/api/questions/${q.id}/intake-meta`, { method: "POST", body: payload });
      const saved = data && data.question;
      if (saved) {
        target.intake_tags = Array.isArray(saved.intake_tags) ? saved.intake_tags : [];
        target.intake_stars = saved.intake_stars || null;
      }
      return true;
    } catch (error) {
      if (!quiet) toast(error.message || "没能保存这道题的知识点或评分", "error");
      return false;
    }
  }

  function fillIntakeTagsPill(node, ids) {
    node.classList.toggle("has-tags", ids.length > 0);
    node.replaceChildren(el("span", "intake-pill-label", ids.length > 0 ? `知识点 ${ids.length}` : "打知识点"));
  }

  function refreshIntakePills(q) {
    document.querySelectorAll(`[data-intake-qid="${q.id}"]`).forEach((node) => {
      if (node.dataset.intakePill === "tags") fillIntakeTagsPill(node, intakeTagIds(q));
      else if (node.dataset.intakePill === "stars") node.replaceWith(intakeStarsPill(q));
    });
  }

  function intakeStarsPill(q) {
    const current = intakeStars(q);
    const wrap = el("div", "intake-stars");
    wrap.dataset.intakePill = "stars";
    wrap.dataset.intakeQid = String(q.id);
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", `第 ${q.number} 题的难度评分`);
    for (let star = 1; star <= 5; star += 1) {
      const btn = el("button", `intake-star${star <= current ? " is-on" : ""}`);
      btn.type = "button";
      btn.dataset.star = String(star);
      btn.setAttribute("aria-label", `${star} 星`);
      btn.setAttribute("aria-pressed", String(star <= current));
      btn.title = star === current ? "再点一次取消评分" : `评为 ${star} 星（入库时随题卡落库）`;
      btn.textContent = "★";
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void setIntakeStars(q, current === star ? 0 : star);
      });
      wrap.append(btn);
    }
    wrap.append(el("span", "intake-stars-hint", current > 0 ? `${current}★` : "未评"));
    return wrap;
  }

  async function setIntakeStars(q, stars) {
    const target = questionById(q.id) || q;
    const previous = target.intake_stars;
    target.intake_stars = stars || null;
    refreshIntakePills(target);
    const ok = await saveIntakeMeta(target, { stars }, { quiet: true });
    if (!ok) {
      target.intake_stars = previous;
      refreshIntakePills(target);
      toast("评分没保存成功，稍后再试", "error");
      return;
    }
    if (stars > 0) toast(`第 ${target.number} 题记为 ${stars}★`, "success");
  }

  // 整卷默认知识点：300 题的卷子逐题打标等于没做，先把这道题的标套给全卷待核对的题。
  // 用并集而不是覆盖 —— 每题已经单独打过的标不该被这一下抹掉。
  async function applyIntakeTagsToWholePaper(q) {
    const seed = intakeTagIds(q);
    if (!seed.length) {
      toast("先勾一个知识点，再套到整卷", "warn");
      return;
    }
    // 只套给还没处理完的题。按钮文案是「待核对」，已通过或已入库且和卡片一致的题
    // 不在待核对之列：往它们的草稿上写 intake 标签既改不到快照，又会在下次重出时
    // 突然冒出来。真正需要补标签的已入库题，走题库的标签管理。
    const targets = state.questions.filter(
      (item) => item.id !== q.id
        && (item.state === "green" || item.state === "yellow")
        && !isDone(item)
    );
    if (!targets.length) {
      toast("没有别的待核对题可以套", "info");
      return;
    }
    let saved = 0;
    for (const item of targets) {
      const current = intakeTagIds(item);
      const next = [...new Set([...current, ...seed])].slice(0, 8);
      if (next.length === current.length) continue;
      if (await saveIntakeMeta(item, { tags: next }, { quiet: true })) {
        saved += 1;
        refreshIntakePills(item);
      }
    }
    toast(saved ? `已给 ${saved} 道待核对题挂上这 ${seed.length} 个知识点` : "整卷已经都挂上了", saved ? "success" : "info");
  }

  function intakeTagsPill(q) {
    const ids = intakeTagIds(q);
    const btn = el("button", "intake-pill intake-tags-pill");
    btn.type = "button";
    btn.dataset.intakePill = "tags";
    btn.dataset.intakeQid = String(q.id);
    btn.setAttribute("aria-expanded", "false");
    btn.title = "给这道题打知识点；入库时随题卡落库，不打标也可以直接通过";
    fillIntakeTagsPill(btn, ids);
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openIntakeTagPopover(btn, q);
    });
    return btn;
  }

  function intakeMetaSlot(q) {
    if (!(q.state === "green" || q.state === "yellow")) return null;
    const slot = el("div", "intake-slot");
    slot.append(intakeTagsPill(q), intakeStarsPill(q));
    return slot;
  }

  function closeIntakeTagPopover() {
    if (intakePanel.panel) {
      intakePanel.panel.classList.remove("is-open");
      intakePanel.panel.remove();
    }
    if (intakePanel.trigger) {
      intakePanel.trigger.setAttribute("aria-expanded", "false");
      intakePanel.trigger.classList.remove("is-open");
    }
    intakePanel.trigger = null;
    intakePanel.panel = null;
    intakePanel.qid = null;
  }

  function positionIntakePopover(panel, trigger) {
    const rect = trigger.getBoundingClientRect();
    const margin = 12;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = panel.offsetWidth || 300;
    const ph = panel.offsetHeight || 320;
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < ph + gap && spaceAbove > spaceBelow;
    const top = openUp
      ? Math.max(margin, rect.top - ph - gap)
      : Math.min(vh - ph - margin, rect.bottom + gap);
    const left = Math.max(margin, Math.min(vw - pw - margin, rect.left));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.classList.toggle("is-above", openUp);
  }

  function bindIntakePopoverGlobals() {
    if (intakePanel.bound) return;
    intakePanel.bound = true;
    document.addEventListener("pointerdown", (event) => {
      if (!intakePanel.panel?.isConnected) return;
      if (intakePanel.panel.contains(event.target) || intakePanel.trigger?.contains(event.target)) return;
      closeIntakeTagPopover();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (!intakePanel.panel?.isConnected) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeIntakeTagPopover();
      }
    }, true);
    window.addEventListener("resize", () => { if (intakePanel.panel) closeIntakeTagPopover(); }, { passive: true });
    document.addEventListener("scroll", (event) => {
      if (!intakePanel.panel?.isConnected) return;
      if (intakePanel.panel.contains(event.target)) return;
      closeIntakeTagPopover();
    }, { capture: true, passive: true });
  }

  function openIntakeTagPopover(trigger, q) {
    if (!trigger || !q) return;
    if (intakePanel.trigger === trigger && intakePanel.panel?.isConnected) {
      closeIntakeTagPopover();
      return;
    }
    bindIntakePopoverGlobals();
    closeIntakeTagPopover();
    const latest = questionById(q.id) || q;

    const panel = el("div", "intake-popover");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", `第 ${latest.number} 题的知识点`);

    const head = el("div", "intake-popover-head");
    head.append(
      el("span", "intake-popover-title", "打知识点"),
      el("span", "intake-popover-shortcut", "入库时随题卡落库")
    );
    panel.append(head);

    const selected = el("div", "intake-selected");
    panel.append(selected);

    const search = el("input", "intake-search");
    search.type = "search";
    search.placeholder = "搜知识点（支持拼音首字母与别名）";
    search.autocomplete = "off";
    panel.append(search);

    const list = el("div", "intake-list");
    panel.append(list);

    const foot = el("div", "intake-popover-foot");
    foot.append(el("span", "intake-popover-tip", "最多先挂 8 个；目录里没有的名字，输入后回车就会当场新建并贴上"));
    const applyAll = el("button", "intake-apply-all");
    applyAll.type = "button";
    applyAll.textContent = "套到整卷";
    applyAll.title = "整卷待核对的题都挂上这道题已选的知识点（各题原有标签会保留）";
    applyAll.addEventListener("click", () => { void applyIntakeTagsToWholePaper(latest); });
    foot.append(applyAll);
    panel.append(foot);

    const renderSelected = () => {
      const ids = intakeTagIds(latest);
      selected.replaceChildren();
      if (!ids.length) {
        selected.append(el("span", "intake-selected-empty", "还没挂知识点"));
        return;
      }
      const rows = intakeTagCache.rows || [];
      const byId = new Map(rows.map((row) => [row.id, row]));
      ids.forEach((id) => {
        const chip = el("button", "intake-chip");
        chip.type = "button";
        chip.title = "移除这个知识点";
        chip.append(el("span", "", byId.get(id)?.name || `标签 ${id.slice(0, 8)}`), el("span", "intake-chip-x", "×"));
        chip.addEventListener("click", () => { void toggleIntakeTag(latest, id); });
        selected.append(chip);
      });
    };

    const createTagInline = async (rawName) => {
      const row = await createIntakeTag(rawName);
      if (!row) return;
      search.value = "";
      renderSelected();
      renderList();
      await toggleIntakeTag(latest, row.id);
      if (intakeTagIds(latest).includes(row.id)) toast(`已新建知识点「${row.name}」`, "success");
    };

    const renderList = () => {
      const query = String(search.value || "").trim().toLowerCase();
      const chosen = new Set(intakeTagIds(latest));
      if (!intakeTagCache.rows) {
        list.replaceChildren(el("div", "intake-empty", "正在读标签目录……"));
        return;
      }
      const hits = intakeTagCache.rows
        .filter((row) => !chosen.has(row.id))
        .filter((row) => !query
          || row.name.toLowerCase().includes(query)
          || row.aliases.some((alias) => String(alias).toLowerCase().includes(query)))
        .slice(0, 40);
      if (!hits.length) {
        const typed = String(search.value || "").trim();
        if (!query) {
          list.replaceChildren(el("div", "intake-empty", "知识点已经全挂上了"));
          return;
        }
        // 搜不到就去标签管理新建，本来把人踢出这一屏 —— 就地给一条新建出口，
        // 和题库右栏的「＋新建标签」写的是同一份目录。
        const create = el("button", "intake-list-item intake-list-create");
        create.type = "button";
        create.title = "新建这个知识点并贴到这道题上";
        create.append(
          el("span", "intake-list-name", `＋ 新建知识点「${typed}」`),
          el("span", "intake-list-add", "回车")
        );
        create.addEventListener("click", () => { void createTagInline(typed); });
        list.replaceChildren(el("div", "intake-empty", "目录里没有匹配的知识点"), create);
        return;
      }
      list.replaceChildren();
      hits.forEach((row) => {
        const item = el("button", "intake-list-item");
        item.type = "button";
        item.append(el("span", "intake-list-name", row.name), el("span", "intake-list-add", "+"));
        item.addEventListener("click", () => { void toggleIntakeTag(latest, row.id); });
        list.append(item);
      });
    };

    // 勾选 / 取消：先改界面再写库，写失败就退回原样并说明原因。
    const toggleIntakeTag = async (target, tagId) => {
      const ids = intakeTagIds(target);
      const next = ids.includes(tagId) ? ids.filter((value) => value !== tagId) : [...ids, tagId];
      if (next.length > 8) {
        toast("最多先挂 8 个知识点", "warn");
        return;
      }
      const previous = Array.isArray(target.intake_tags) ? target.intake_tags.slice() : [];
      target.intake_tags = next;
      refreshIntakePills(target);
      renderSelected();
      renderList();
      const ok = await saveIntakeMeta(target, { tags: next }, { quiet: true });
      if (!ok) {
        target.intake_tags = previous;
        refreshIntakePills(target);
        renderSelected();
        renderList();
        toast("知识点没保存成功，稍后再试", "error");
      }
    };

    search.addEventListener("input", renderList);
    search.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const first = list.querySelector(".intake-list-item");
      if (first) first.click();
    });

    const host = trigger.closest?.("dialog[open]") || document.body;
    host.append(panel);
    positionIntakePopover(panel, trigger);

    trigger.setAttribute("aria-expanded", "true");
    trigger.classList.add("is-open");
    intakePanel.panel = panel;
    intakePanel.trigger = trigger;
    intakePanel.qid = latest.id;

    renderSelected();
    renderList();
    void intakeTagRows().then(() => {
      if (intakePanel.panel !== panel || !panel.isConnected) return;
      renderSelected();
      renderList();
    }).catch(() => {
      if (intakePanel.panel !== panel || !panel.isConnected) return;
      list.replaceChildren(el("div", "intake-empty", "标签目录读取失败，稍后再开一次"));
    });

    requestAnimationFrame(() => {
      if (intakePanel.panel !== panel || !panel.isConnected) return;
      panel.classList.add("is-open");
      search.focus({ preventScroll: true });
    });
  }

  // 「题型未定」一键定型条：紧贴题干上方，零下拉 1 次点击直接选定。
  function typeDecisionStrip(q, { inViewer = false } = {}) {
    if (!typeBlocksApproval(q)) return null;
    const suggestion = questionTypeSuggestion(q);
    const bar = el("section", "type-decision-strip");
    bar.setAttribute("aria-label", `第 ${q.number} 题快速选择题型`);

    const head = el("div", "type-decision-head");
    head.append(el("strong", "", "题型未定，点一下直接选定"));
    if (suggestion) {
      head.append(el("span", "type-decision-reason", `· ${suggestion.reason}`));
    } else {
      head.append(el("span", "type-decision-reason", "· 也可按 T 后用 1–5 秒选"));
    }

    const row = el("div", "type-decision-pills");
    questionTypeMetaList().forEach((meta) => {
      const isRec = Boolean(suggestion && suggestion.type === meta.code);
      const pill = el("button", `type-decision-pill${isRec ? " is-recommended" : ""}`);
      pill.type = "button";
      pill.dataset.qtype = meta.code;
      pill.title = `${meta.label} · ${meta.hint}`;
      const svg = questionTypeIcon(meta.code);
      if (svg) pill.append(svg);
      pill.append(el("span", "", meta.label));
      if (isRec) pill.append(el("span", "qtype-badge-rec", "推荐"));
      pill.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void setQuestionType(q, meta.code, { keepViewer: inViewer });
      });
      row.append(pill);
    });

    bar.append(head, row);
    return bar;
  }

  async function setQuestionType(q, kind, { confirm = false, keepViewer = false, isUndo = false } = {}) {
    closeTypePopover();
    const prevType = q.question_type || "unknown";
    const prevDecided = Boolean(prevType && prevType !== "unknown" && prevType !== kind);
    const wasApproved = isApproved(q) || isAiApproved(q);
    const triggers = document.querySelectorAll(`.qtype-select[data-question-id="${q.id}"]`);
    triggers.forEach((node) => { node.disabled = true; node.classList.add("is-saving"); });
    try {
      const payload = confirm ? { question_type: kind, confirm: true } : { question_type: kind };
      const data = await api(`/api/questions/${q.id}/type`, { method: "POST", body: payload });
      applyQuestion(data);
      const viewerOpen = $("viewerDialog").open && viewer.id === q.id;
      if (viewerOpen) renderViewer();
      const fresh = questionById(q.id) || data?.question || q;
      const undoAction = !isUndo && !confirm && prevDecided
        ? {
          label: `撤销（改回${TYPE_NAMES[prevType] || prevType}）`,
          onClick: () => { void setQuestionType(fresh, prevType, { keepViewer: viewerOpen, isUndo: true }); },
        }
        : null;
      if (confirm && kind === prevType) {
        toast(`第 ${q.number} 题已确认为${TYPE_NAMES[kind]}，提醒已消除`, "success");
      } else if (wasApproved) {
        toast(`第 ${q.number} 题改成了${TYPE_NAMES[kind]}；题目内容变了，请重新标记通过`, "success", undoAction);
      } else {
        toast(`第 ${q.number} 题是${TYPE_NAMES[kind]}了，核对无误可按 Enter 通过`, "success", undoAction);
      }
      if (keepViewer && viewerOpen) {
        $("viewerSource")?.focus({ preventScroll: true });
      } else {
        setCurrent(q.id, { focus: true });
      }
    } catch (error) {
      triggers.forEach((node) => { node.disabled = false; node.classList.remove("is-saving"); });
      toast(error.message, "error");
      renderCards();
    }
  }

  function focusTypePicker(q, { open = true, silent = false } = {}) {
    if (!q) return;
    if ($("viewerDialog").open && viewer.id === q.id) {
      const viewerTrigger = $("viewerTypeHost")?.querySelector(".qtype-select");
      if (viewerTrigger) {
        viewerTrigger.focus({ preventScroll: true });
        viewerTrigger.classList.remove("attention");
        requestAnimationFrame(() => viewerTrigger.classList.add("attention"));
        window.setTimeout(() => viewerTrigger.classList.remove("attention"), 1400);
        if (open) openTypePopover(viewerTrigger, q, { inViewer: true, focusOption: true });
        return;
      }
    }
    if ($("viewerDialog").open) $("viewerDialog").close();
    const freshCard = expandCompactCardSynchronously(q);
    const select = (freshCard || document.querySelector(`.card[data-id="${q.id}"]`))?.querySelector(".qtype-select");
    if (!select) { toast("这道题读完以后才能选题型", "error"); return; }
    setCurrent(q.id);
    select.scrollIntoView({ block: "center", behavior: "auto" });
    select.focus({ preventScroll: true });
    select.classList.remove("attention");
    requestAnimationFrame(() => {
      select.classList.add("attention");
      if (open && select.isConnected) openTypePopover(select, q, { inViewer: false, focusOption: true });
    });
    window.setTimeout(() => select.classList.remove("attention"), 1400);
    if (!silent && typeBlocksApproval(q)) {
      toast("题型没读出来：直接点击或按 1–5 选定题型");
    }
  }

  // 1.26.36：几百道题的书（那本 762 道题的数学书）以前是一口气把卡片全画出来：
  // 造卡 2.4 秒，浏览器再把整页重排 5.8 秒，主线程被占住 8 秒多 —— 老师看到的是
  // 「点了试卷没反应」。现在一批一批画：先画头一批，页面马上有东西，后面的分批补，
  // 每批之间浏览器能把画面画出来，也能响应点击。
  // 分批的规矩写在 qb-render.js 的 renderInBatches 里（一批多大、每批之间让不让出
  // 主线程、新的一轮来了旧的怎么收手），那边有行为测试盯着，这里只管画什么。

  // 屏幕外的卡片浏览器根本没排版，量不出选项该排几列（硬量会把整页重排一遍）。
  // 等卡片滚到眼前、浏览器排好版了再量一次，量出来的才是准的。
  const cardOptionObserver = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) R.fitOptions(entry.target);
      }
    }, { rootMargin: "800px 0px" })
    : null;
  const watchedCards = new WeakSet();

  function watchCardOptions(card) {
    if (!cardOptionObserver || watchedCards.has(card)) return;
    watchedCards.add(card);
    cardOptionObserver.observe(card);
  }

  function stopWatchingCardOptions(card) {
    if (card?._figWysiwyg) {
      card._figWysiwyg.destroy();
      card._figWysiwyg = null;
    }
    if (!cardOptionObserver || !watchedCards.has(card)) return;
    watchedCards.delete(card);
    cardOptionObserver.unobserve(card);
  }

  const questionJsonCache = new WeakMap();
  function questionSignature(q) {
    let raw = questionJsonCache.get(q);
    if (raw === undefined) {
      raw = JSON.stringify(q);
      questionJsonCache.set(q, raw);
    }
    return `${raw}|${state.expanded.has(q.id) ? 1 : 0}|${state.paper?.pages_version || ""}`;
  }

  function renderCards() {
    renderSplitBatchNotice();
    const container = $("cards");
    clearCardsSkeleton();
    const shown = state.questions.filter(visible);
    const keep = new Set(shown.map((q) => q.id));
    // Look each card up in a map: a selector search per card is slow for a 600-card book.
    const existing = new Map();
    [...container.children].forEach((child) => {
      const id = Number(child.dataset.id);
      if (!keep.has(id) && !state.editing.has(id)) {
        child.remove(); state.rendered.delete(id); stopWatchingCardOptions(child);
      } else if (child.dataset.id && !existing.has(id)) existing.set(id, child);
    });
    // 有卡片时先收掉「这里还没有题卡」那块，别让它留在新卡片中间。
    if (shown.length) container.querySelectorAll(".cards-empty").forEach((node) => node.remove());
    let previous = null;
    const finish = () => {
      clearCardsSkeleton();
      if (!shown.length) {
      container.querySelectorAll(".cards-empty").forEach((node) => node.remove());
      const empty = el("div", "cards-empty");
      if (!state.questions.length && state.paper?.status === "needs_grouping") {
        // 题号重新开始不是失败：先让老师决定“同一份”还是“拆开”，
        // 不要把人直接丢进手工框题（真正的继续入口以前只藏在试卷操作菜单里）。
        const groups = suggestedSplitGroups(state.paper);
        empty.append(
          el("strong", "", "先确认这份资料是不是同一份"),
          el("span", "", "检测到题号重新开始。很多卷子每个大题都从 1 编号，这很常见；确认后会按题组继续自动切题，重复题号不会互相覆盖。如果其实是几份卷子，就按建议拆开。")
        );
        const actions = el("div", "cards-empty-actions");
        const confirm = button("确认属于同一份资料并继续", "primary", confirmStructure);
        confirm.disabled = manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId);
        actions.append(confirm);
        if (groups.length > 1) actions.append(button(`按建议拆成 ${groups.length} 份`, "", openSplitDialog));
        actions.append(button("调整页序", "", openOrderDialog));
        empty.append(actions);
      } else if (!state.questions.length && state.paper?.pages?.length && !ACTIVE_STATUS.has(state.paper.status) && !["queued", "running"].includes(state.paper?.intake?.state)) {
        // 录题助手正在后台跑时不走这条：下面统一按「题卡还没生成」给出进度和出口，
        // 不再同时递一个「开始切题与校正」，免得两条路一起写同一份题卡。
        const hasStageCard = QBCutReading.showCutReadingStage(state.paper, QBCutReading.cutReadingSummary(state.questions));
        const photoStage = state.paper?.kind === "image" && state.paper?.pages?.length === 1
          && state.paper?.parse_mode === "manual" && !state.paper?.demo;
        empty.append(
          el("strong", "", hasStageCard ? "左侧可直接翻页浏览原卷" : "原卷已保存"),
          el("span", "", hasStageCard
            ? (photoStage
              ? "点上方「整图 AI 识读这张照片」可把整张照片交给看图读题模型识读，先出待核对题卡；也可以点「开始切题与校正」手工框题。"
              : "点击上方「开始切题与校正」或画布工具栏「切题与校正」即可框选题目，完成后可自行选择 AI 识读或原图审核。")
            : "框出题目范围，跨栏或跨页可以继续添加片段。完成后可主动选择 AI 识读或直接原图审核。")
        );
        if (!hasStageCard) {
          const cut = button("开始切题与校正", "primary", openManualCut);
          cut.id = "emptyManualCut";
          cut.disabled = manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId);
          empty.append(cut);
        }
      } else if (!state.questions.length) {
        // 题卡一张都还没有：要么原卷/录题助手还在跑，要么原页没了。
        // 这里不能只说一句「原卷处理完成后会显示题卡」就结束 —— 要给出可点的出口：
        // 看录题进度、跳过等待改为手工切题，并说清楚不用重复上传。
        const paper = state.paper || {};
        const intake = paper.intake || null;
        const intakeRunning = Boolean(intake && ["queued", "running"].includes(intake.state));
        const active = ACTIVE_STATUS.has(paper.status) || intakeRunning;
        empty.append(el("strong", "", "题卡还没生成"));
        if (active) {
          const pageCount = paper.pages?.length || 0;
          const stageText = intakeRunning
            ? (intake.state === "queued"
              ? "录题助手排队中，等待后台开始"
              : intake.progress != null && pageCount
                ? `录题助手已完成 ${intake.progress}/${pageCount} 页`
                : "录题助手正在录题")
            : (QBProgress.processingPresentation(paper).headline || "原卷处理中");
          const stallText = intakeRunning ? (globalThis.QBIntakeFeedback?.stallNote?.(intake, Date.now()) || "") : "";
          empty.append(
            el("span", "", `${stageText}${intake?.message ? ` · ${intake.message}` : ""}。处理完成后题卡会自动出现在这里，不用重复上传。`),
          );
          if (stallText) empty.append(el("span", "processing-stale", stallText));
          const actions = el("div", "cards-empty-actions");
          if (intake) {
            actions.append(button("查看录题进度", "", () => globalThis.QBIntakeAgent?.open?.(paper.id || state.paperId), "打开录题助手查看进度（关闭弹窗不会停止后台任务）"));
          }
          if (!paper.archived && !paper.demo) {
            const sw = button(
              manualSwitches.has(state.paperId) ? "正在准备原卷…" : "跳过等待，改为手工切题",
              "",
              () => void switchToManual(),
              "停止等待自动切题，立即在本机准备原卷并进入手工框题；原文件不会丢",
            );
            sw.id = "emptySwitchManual";
            sw.disabled = manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId);
            actions.append(sw);
          }
          if (actions.children.length) empty.append(actions);
        } else if (paper.archived) {
          empty.append(el("span", "", "这份资料已归档，请先从归档里恢复，再查看题卡。"));
        } else if (!paper.demo) {
          empty.append(el("span", "", "原卷页面还没有就绪。可以在本机准备原卷并手工切题，原文件不会丢。"));
          const sw = button(
            manualSwitches.has(state.paperId) ? "正在准备原卷…" : "准备原卷并手工切题",
            "",
            () => void switchToManual(),
            "在本机准备原卷并进入手工框题",
          );
          sw.id = "emptySwitchManual";
          sw.disabled = manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId);
          const actions = el("div", "cards-empty-actions");
          actions.append(sw);
          empty.append(actions);
        }
      } else if (state.filter === "todo" || state.filter === "green") empty.append(el("strong", "", "没有需要核查的题卡"), el("span", "", "本卷题目已核查完毕。"));
      else empty.append(el("strong", "", "这一栏没有题卡"));
        container.append(empty);
      } else container.querySelectorAll(".cards-empty").forEach((node) => node.remove());
      R.fitOptions(container);
      const currentShown = state.current !== null && shown.some((q) => q.id === state.current);
      markReading();
      if (pendingChapterJumpId !== null && shown.some((q) => q.id === pendingChapterJumpId)) {
        jumpToChapterQuestion(pendingChapterJumpId);
      } else if (state.focus) {
        // Opening, collapsing or filtering moves cards: pick the card being read again.
        requestAnimationFrame(currentShown ? markReading : followReading);
      }
    };
    // 分批画：一批画完就把主线程还给浏览器，下一批再接着画。
    // 首屏先迅速绘出前 5 张可见题卡并排好选项列宽，让老师立刻看到题目，其余再分批补齐。
    // 分批的规矩（每批多大、每批之间让不让出主线程、新的一轮来了旧的怎么收手）
    // 在 qb-render.js 的 renderInBatches 里，那边有行为测试盯着。
    if (typePopover.trigger && !typePopover.inViewer && (!typePopover.trigger.isConnected || !keep.has(typePopover.questionId))) {
      closeTypePopover();
    }
    if (lensTarget && !lensTarget.isConnected) hideLens();
    R.renderInBatches(shown, (q) => {
      const signature = questionSignature(q);
      let card = existing.get(q.id) || null;
      if (!card || (state.rendered.get(q.id) !== signature && !state.editing.has(q.id))) {
        if (typePopover.trigger && !typePopover.inViewer && typePopover.questionId === q.id) closeTypePopover();
        if (lensTarget && card && card.contains?.(lensTarget)) hideLens();
        const fresh = renderCard(q);
        if (card) { stopWatchingCardOptions(card); card.replaceWith(fresh); } else container.append(fresh);
        card = fresh;
        state.rendered.set(q.id, signature);
        watchCardOptions(fresh);
      }
      card.classList.toggle("is-current", q.id === state.current);
      if (previous && previous.nextSibling !== card) previous.after(card);
      else if (!previous && container.firstChild !== card) container.prepend(card);
      previous = card;
    }, {
      channel: "cards",
      firstBatchSize: 5,
      onFirstBatch: () => R.fitOptions(container),
      onDone: finish,
    });
  }

  // ---------------------------------------------------------------- 当前题卡与键盘

  function expandCompactCardSynchronously(q) {
    if (!q) return null;
    const card = document.querySelector(`.card[data-id="${q.id}"]`);
    if (card?.classList.contains("compact")) {
      if (typeof hideLens === "function" && typeof lensTarget !== "undefined" && lensTarget && card.contains?.(lensTarget)) hideLens();
      state.expanded.add(q.id);
      state.rendered.delete(q.id);
      const expanded = renderCard(q);
      stopWatchingCardOptions(card);
      card.replaceWith(expanded);
      state.rendered.set(
        q.id,
        typeof questionSignature === "function"
          ? questionSignature(q)
          : JSON.stringify([q, state.expanded.has(q.id), state.paper?.pages_version])
      );
      watchCardOptions(expanded);
      return expanded;
    }
    return card;
  }

  function cardNodes() {
    return [...$("cards").querySelectorAll(".card")];
  }

  function questionById(id) {
    return state.questions.find((q) => q.id === id) || null;
  }

  function renderReviewFinder() {
    const panel = $("reviewFinderPanel"), results = $("reviewFindResults"), input = $("reviewFindInput");
    if (!panel || !results || !input) return;
    const query = input.value.trim();
    results.replaceChildren();
    if (!query || !state.paperId) { results.hidden = true; return; }
    const matches = window.QBReviewFinder?.search(state.questions, query) || [];
    if (!matches.length) {
      const note = el("p", "review-finder-empty", "没有匹配的题目。原图题没有可搜索的文字，请按题号、题组或页码查找。");
      results.append(note); results.hidden = false; return;
    }
    const fragment = document.createDocumentFragment();
    matches.slice(0, 100).forEach((q) => {
      const pages = window.QBQuestionLocator?.pagesOf(q) || [];
      const firstPage = window.QBQuestionLocator?.pageOf(q);
      // 标题里已经写了书上第几页，这里只补它之外的页，同一个数字不说两遍。
      const otherPages = pages.filter((page) => page !== firstPage);
      const row = button("", "review-finder-result", async () => {
        const current = questionById(q.id);
        if (!current) { toast("这道题已被删除或拆合替代，请刷新找题结果。", "warning"); renderReviewFinder(); return; }
        if (!(await discardEdits())) return;
        const hiddenByFilter = !visible(current);
        if (hiddenByFilter) {
          state.filter = "all";
          renderPaper();
          toast("这道题原本被当前审核筛选隐藏，已切换到“全部”。", "success");
        }
        state.expanded.add(current.id);
        state.autoExpanded.delete(current.id);
        renderCards();
        setCurrent(current.id, { focus: true });
        requestAnimationFrame(() => document.querySelector(`.card[data-id="${current.id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
        saveReviewState();
      });
      row.setAttribute("role", "option");
      row.dataset.questionId = String(q.id);
      row.append(el("span", "review-finder-result-title", window.QBQuestionLocator?.locate(q) || `第 ${q.number} 题`));
      const meta = otherPages.length ? `另在第 ${otherPages.join("、")} 页` : pages.length ? "" : "原图题";
      if (meta) row.append(el("span", "review-finder-result-meta", meta));
      row.append(el("span", "review-finder-result-snippet", window.QBReviewFinder?.snippet(q) || "原图题 · 暂无已保存文字"));
      fragment.append(row);
    });
    if (matches.length > 100) fragment.append(el("p", "hint", `显示前 100 道，共找到 ${matches.length} 道；请增加关键词缩小范围。`));
    results.append(fragment); results.hidden = false;
  }

  function openReviewFinder() {
    const panel = $("reviewFinderPanel"), toggle = $("reviewFindToggle");
    if (!panel || !toggle) return;
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    renderReviewFinder();
    requestAnimationFrame(() => $("reviewFindInput")?.focus({ preventScroll: true }));
  }

  function closeReviewFinder(restoreFocus = true) {
    $("reviewFinderPanel").hidden = true;
    $("reviewFindToggle").setAttribute("aria-expanded", "false");
    if (restoreFocus) $("reviewFindToggle").focus({ preventScroll: true });
  }

  let reviewFinderKeyIdx = -1;
  function syncReviewFinderKeyHighlight(nextIdx) {
    const items = [...($("reviewFindResults")?.querySelectorAll("button[data-question-id]") || [])];
    if (!items.length) { reviewFinderKeyIdx = -1; return null; }
    const clamped = ((nextIdx % items.length) + items.length) % items.length;
    reviewFinderKeyIdx = clamped;
    items.forEach((btn, idx) => {
      const active = idx === clamped;
      btn.classList.toggle("is-key-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    items[clamped].scrollIntoView({ block: "nearest" });
    return items[clamped];
  }

  $("reviewFindToggle")?.addEventListener("click", () => {
    if ($("reviewFinderPanel").hidden) openReviewFinder(); else closeReviewFinder(false);
  });
  $("reviewFindClose")?.addEventListener("click", () => closeReviewFinder());
  $("reviewFindInput")?.addEventListener("input", () => {
    reviewFinderKeyIdx = -1;
    renderReviewFinder();
    saveReviewState();
  });
  $("reviewFindInput")?.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      const input = $("reviewFindInput");
      if (input?.value) {
        input.value = "";
        reviewFinderKeyIdx = -1;
        renderReviewFinder();
        saveReviewState();
      } else {
        closeReviewFinder();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      const hasItems = Boolean($("reviewFindResults")?.querySelector("button[data-question-id]"));
      if (hasItems) {
        event.preventDefault();
        syncReviewFinderKeyHighlight(reviewFinderKeyIdx + 1);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      const hasItems = Boolean($("reviewFindResults")?.querySelector("button[data-question-id]"));
      if (hasItems) {
        event.preventDefault();
        syncReviewFinderKeyHighlight(reviewFinderKeyIdx <= 0 ? -1 : reviewFinderKeyIdx - 1);
      }
      return;
    }
    if (event.key === "Enter") {
      const items = [...($("reviewFindResults")?.querySelectorAll("button[data-question-id]") || [])];
      const chosen = (reviewFinderKeyIdx >= 0 && items[reviewFinderKeyIdx]) || items[0] || null;
      if (chosen) {
        event.preventDefault();
        chosen.click();
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "f"
      || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const target = event.target;
    if (target.closest?.("input, textarea, select, [contenteditable=true], [role=dialog]")
      || document.querySelector("dialog[open]") || !state.paperId) return;
    event.preventDefault();
    openReviewFinder();
  });

  // 1.26.34：报一声「老师此刻在这道题上做什么」，助手据此绕开这道题。
  // 报不上也不影响什么：它只是让助手少动一道题，不是功能的前提。
  let teacherActivityTimer = 0;
  function reportTeacherActivity(questionId, mode) {
    // 报不上也不影响什么：它只是让助手少动一道题，不是功能的前提。
    if (typeof window.setTimeout !== "function" || typeof fetch !== "function") return;
    window.clearTimeout(teacherActivityTimer);
    teacherActivityTimer = window.setTimeout(() => {
      void fetch("/api/teacher-presence", {
        method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify(questionId ? { question_id: questionId, state: mode || "viewing" } : {}) });
    }, 400);
  }

  function setCurrent(id, { scroll = false, focus = false, hold = scroll } = {}) {
    state.current = id;
    // 1.26.34：报一声「老师此刻在看哪道题」，助手据此绕开这道题。
    reportTeacherActivity(id);
    saveReviewState();
    // NOTE: 大卷（如 500+ 题）下精确操作新旧两张卡片，避免全量遍历 500+ 个 DOM 节点触发 classList.toggle
    const container = typeof $ === "function" ? $("cards") : null;
    const query = (sel) => (container?.querySelector ? container.querySelector(sel) : document?.querySelector?.(sel));
    const prev = query(".card.is-current");
    const card = id !== null ? query(`.card[data-id="${id}"]`) : null;
    if (prev && prev !== card) prev.classList?.remove?.("is-current");
    if (card && card !== prev) card.classList?.add?.("is-current");
    // A card the reader jumped to (J/K, N, 通过后下一张, 键盘 Tab 进来) stays lit
    // until they scroll themselves. hold 默认跟着 scroll，老调用点行为不变。
    if (card && hold) state.followHold = true;
    markReading();
    if (typeof syncActiveChapterNav === "function") syncActiveChapterNav(id);
    if (id !== null && typeof splitCanvas === "object" && splitCanvas?.isOpen?.()) {
      const targetQ = questionById(id);
      if (targetQ) splitCanvas.focusQuestionOnCanvas(targetQ);
    }
    if (card && scroll) card.scrollIntoView?.({ behavior: "smooth", block: "start" });
    if (card && focus) card.focus?.({ preventScroll: true });
  }

  // ---------------------------------------------------------------- 专注

  // 专注：正在看的这道题正常显示，其余题暗下来。只有展开的整张卡才算
  // “在看”；已通过收起的一行题是看完的，不会被点亮，也不会让别的题变暗。
  function viewTop() {
    // 全屏时顶栏收起，高度是 0，不能当成没取到。
    const bar = document.querySelector(".topbar");
    return (bar ? bar.offsetHeight : 0) + ($("toolbar")?.offsetHeight || 0);
  }

  function onScreen(card) {
    const rect = card.getBoundingClientRect();
    return rect.bottom > viewTop() && rect.top < window.innerHeight;
  }

  // “正在看的”跟着滚动走：取压在阅读线上的那张整卡（见 QBFocus）；阅读线落在
  // 空隙或收起的题上，就取离它最近的整卡。大半已经滚到工具栏后面（或屏幕下面）、
  // 只露出一小截的整卡不算在看：都正常显示，不变暗。
  function wellInView(card) {
    return QBFocus.mostlyVisible(card.getBoundingClientRect(), viewTop(), window.innerHeight);
  }

  function readingCard() {
    const top = viewTop();
    const bottom = window.innerHeight;
    const height = bottom - top;
    const cards = cardNodes().filter((card) => !card.classList.contains("compact") && wellInView(card));
    if (!cards.length || height <= 0) return null;
    const page = document.scrollingElement || document.documentElement;
    const line = QBFocus.readingLine({ top, bottom, scrollY: window.scrollY, below: page.scrollHeight - bottom - window.scrollY });
    return cards[QBFocus.nearestToLine(cards.map((card) => card.getBoundingClientRect()), line)] || null;
  }

  // 变暗只在“正在看一张整卡”时：当前卡收起了、离开了阅读线（又没在跳过去
  // 的路上），或者屏幕上只剩收起的题，就都正常显示。
  function markReading() {
    const container = $("cards");
    const card = state.current !== null ? container.querySelector(`.card[data-id="${state.current}"]`) : null;
    const reading = Boolean(state.focus && card && !card.classList.contains("compact") && (state.followHold || wellInView(card)));
    container.classList.toggle("reading", reading);
  }

  // 自己滚动（滚轮、触摸、翻页键、拖滚动条）之后才跟着换；跳到某张卡的平滑滚动不算。
  const releaseFollow = () => { state.followHold = false; };
  window.addEventListener("wheel", releaseFollow, { passive: true });
  window.addEventListener("touchmove", releaseFollow, { passive: true });
  window.addEventListener("keydown", (event) => {
    if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) releaseFollow();
  });
  document.addEventListener("pointerdown", (event) => {
    if (event.target === document.documentElement || event.clientX >= document.documentElement.clientWidth) releaseFollow();
  });

  function followReading() {
    if (!state.focus || $("paperView").hidden || anyDialogOpen()) return;
    if (!state.followHold) {
      const card = readingCard();
      const id = card ? Number(card.dataset.id) : null;
      if (id !== null && id !== state.current) setCurrent(id);
    }
    markReading();
  }

  // 工具栏这几个是「开关」，不是编辑目标。鼠标点过一次之后焦点就留在按钮上，
  // 接着按 Enter 会被浏览器当成「再点一次这个按钮」——最荒唐的是全屏那一个：
  // 想按 Enter 通过这道题，屏幕却整个铺开了，而且看不出为什么会这样。
  // 鼠标点完就把焦点交回题卡，Enter 重新变回「通过这道题」。
  // 键盘 Tab 过来按 Enter/空格的（detail 为 0）不抢焦点：那样连按空格反复切
  // 开关是正常用法，Tab 顺序也不该被改。
  function releaseToggleFocus(event) {
    if (event.detail === 0) return;
    const card = state.current !== null ? $("cards").querySelector(`.card[data-id="${state.current}"]`) : null;
    if (card) card.focus({ preventScroll: true });
    else event.currentTarget.blur();
  }

  function setFocus() {
    state.focus = false;
    $("cards")?.classList?.remove("focus-mode", "reading");
  }

  // 全屏审核：收起顶栏、试卷列表和试卷信息，窗口也尽量铺满屏幕。浏览器不让
  // 全屏时（或被 Esc 退出后），界面仍可以单独收起。
  function setReviewFullscreen(on) {
    const root = document.documentElement;
    if (root.classList.contains("review-fullscreen") === on) return;
    if (typeof hideLens === "function") hideLens();
    const card = state.current !== null ? document.querySelector(`.card[data-id="${state.current}"]`) : null;
    root.classList.toggle("review-fullscreen", on);
    if (typeof renderSplitRangeNotice === "function") renderSplitRangeNotice();
    if (typeof renderSplitBatchNotice === "function") renderSplitBatchNotice();
    $("fullscreenToggle").setAttribute("aria-pressed", String(on));
    $("fullscreenToggle").setAttribute("aria-label", on ? "退出全屏" : "全屏");
    $("fullscreenLabel").textContent = on ? "退出全屏" : "全屏";
    if (on && !document.fullscreenElement && root.requestFullscreen) {
      root.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    } else if (!on && document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    // Keep the card being read where the reader is.
    if (card) {
      state.followHold = true;
      requestAnimationFrame(() => card.scrollIntoView({ block: "start" }));
    }
  }

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) setReviewFullscreen(false);
  });
  $("fullscreenToggle").addEventListener("click", (event) => {
    setReviewFullscreen(!document.documentElement.classList.contains("review-fullscreen"));
    releaseToggleFocus(event);
  });

  let reviewStateSaveTimer = 0;
  window.addEventListener("scroll", () => {
    if (!state.paperId || reviewStateSaveTimer) return;
    reviewStateSaveTimer = window.setTimeout(() => { reviewStateSaveTimer = 0; saveReviewState(); }, 180);
  }, { passive: true });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveReviewState(); });

  // 键盘移动：当前卡还在屏幕里就从它往前/往后走一张；
  // 已经滚走了，就先落到屏幕里最上面那张。
  // 刚用 J/K 跳过去、页面还在平滑滚动时，目标卡可能还没进屏幕：这时仍从它
  // 接着走（state.followHold），否则连按会被拉回屏幕最上面那张，来回跳。
  function moveCurrent(step) {
    const cards = cardNodes();
    if (!cards.length) return;
    const top = viewTop();
    const index = cards.findIndex((card) => Number(card.dataset.id) === state.current);
    let next;
    if (index >= 0) next = state.followHold || onScreen(cards[index]) ? index + step : -1;
    else next = -1;
    if (next === -1 && !(index >= 0 && index + step === -1)) {
      next = cards.findIndex((card) => card.getBoundingClientRect().bottom > top + 24);
      if (next < 0) next = cards.length - 1;
    }
    next = Math.min(cards.length - 1, Math.max(0, next));
    const nextId = Number(cards[next].dataset.id);
    autoExpandOnMove(nextId);
    setCurrent(nextId, { scroll: true, focus: true });
  }

  function moveNextCard() {
    const cards = cardNodes();
    if (!cards.length) return;
    const currentIndex = cards.findIndex((card) => Number(card.dataset.id) === state.current);
    // N always advances from the selected card, even if a focus action or
    // scrolling temporarily moved it outside the viewport. Only an unselected
    // list needs the first visible card as its starting point.
    let from = currentIndex >= 0 ? currentIndex
      : cards.findIndex((card) => card.getBoundingClientRect().bottom > viewTop() + 24);
    if (from < 0) from = cards.length - 1;
    const next = cards[from + 1];
    if (!next) { toast("已经是当前列表的最后一题"); return; }
    const nextId = Number(next.dataset.id);
    autoExpandOnMove(nextId);
    // Update immediately: a second separate press must advance from this card,
    // even if the scroll animation or an expansion has not painted yet.
    setCurrent(nextId, { scroll: true, focus: true });
  }

  // N 找的是"需要核查"的题，不是"下一张卡"。已经通过、不用你再看第二眼的题
  // 一律跳过。从当前题往后找，末尾再绕回前面，回头补核查也不用换键。
  function focusNextReview() {
    const cards = cardNodes();
    if (!cards.length) return;
    const currentIndex = cards.findIndex((card) => Number(card.dataset.id) === state.current);
    let from = currentIndex >= 0 ? currentIndex
      : cards.findIndex((card) => card.getBoundingClientRect().bottom > viewTop() + 24);
    if (from < 0) from = cards.length - 1;
    for (let step = 1; step <= cards.length; step += 1) {
      const card = cards[(from + step) % cards.length];
      const question = questionById(Number(card.dataset.id));
      if (!question || !needsReview(question)) continue;
      const nextId = Number(card.dataset.id);
      autoExpandOnMove(nextId);
      setCurrent(nextId, { scroll: true, focus: true });
      return;
    }
    // 这一屏没有，不等于整卷没有：当前筛选可能把需要核查的题藏起来了。
    const hidden = state.questions.filter(needsReview).length;
    const label = FILTERS.find((filter) => filter.key === state.filter)?.label || "当前";
    toast(hidden ? `「${label}」这一栏里没有需要核查的题，另外 ${hidden} 道在别的栏目里。`
      : "这一卷没有需要核查的题了。");
  }

  // ---------------------------------------------------------------- 展开 / 收起

  // 只有人工通过的题会收起；AI 通过的题等你核对，一直展开。
  function canCollapse(q) {
    return Boolean(q) && isApproved(q) && !isAiApproved(q);
  }

  // auto：J/K 自动展开的，离开时收回。手动展开（点“展开”、O 键、改字）的不收回。
  function setExpanded(id, on, { auto = false } = {}) {
    if (on) state.expanded.add(id); else state.expanded.delete(id);
    if (on && auto) state.autoExpanded.add(id); else state.autoExpanded.delete(id);
    saveReviewState();
  }

  // J/K 跳到一张收起的题：展开它；上一张自动展开的收回去，页面不会越翻越长。
  function autoExpandOnMove(nextId) {
    let changed = false;
    [...state.autoExpanded].forEach((id) => {
      if (id === nextId) return;
      setExpanded(id, false);
      changed = true;
    });
    const q = questionById(nextId);
    if (state.autoExpand && canCollapse(q) && !state.expanded.has(nextId)) {
      setExpanded(nextId, true, { auto: true });
      changed = true;
    }
    if (changed) renderCards();
  }

  // O：展开 / 收起当前这张；Shift+O：已通过的题全部展开 / 全部收起。
  function toggleExpanded(q) {
    if (!q) return;
    if (!canCollapse(q)) {
      toast(isAiApproved(q) ? "AI 通过的题等你核对，一直是展开的" : "没通过的题一直是展开的，通过以后才会收起");
      return;
    }
    setExpanded(q.id, !state.expanded.has(q.id));
    renderCards();
    setCurrent(q.id, { scroll: true, focus: true });
  }

  function toggleAllExpanded() {
    const ids = state.questions.filter((item) => visible(item) && canCollapse(item)).map((item) => item.id);
    if (!ids.length) { toast("这里还没有已通过、可以收起的题"); return; }
    const expand = ids.some((id) => !state.expanded.has(id));
    ids.forEach((id) => setExpanded(id, expand));
    renderCards();
    toast(expand ? `已展开 ${ids.length} 道已通过的题，再按 Shift+O 全部收起` : "已通过的题都收起了");
    if (state.current !== null && document.querySelector(`.card[data-id="${state.current}"]`)) {
      setCurrent(state.current, { scroll: true });
    }
  }

  function nextToReview(fromQuestion, { onlyCheck = false } = {}) {
    const candidates = state.questions.filter((q) => visible(q) && !isHumanApproved(q) && (!onlyCheck || needsCheck(q)));
    if (!candidates.length) return null;
    const after = fromQuestion ? candidates.find((q) => q.number > fromQuestion.number) : null;
    return after || candidates[0];
  }

  function goTo(q) {
    if (!q) return;
    if (!visible(q)) setFilter("all");
    requestAnimationFrame(() => setCurrent(q.id, { scroll: true, focus: true }));
  }

  function openShortcutHelp(scene = "review", options = {}) {
    if (!window.QBShortcutHelp?.open(scene, { aiFilter: state.questions.some(isAiApproved), ...options })) $("keysDialog").showModal();
  }

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey
      || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    if (QBUpload.isEditingTarget(target) || target.closest?.(".editor")) return;
    if ($("viewerDialog").open) {
      if (!document.querySelector('dialog[open]:not(#viewerDialog)')) viewerKey(event);
      return;
    }
    if (anyDialogOpen()) return;
    if ($("paperView").hidden) {
      if (event.key === "?") { event.preventDefault(); openShortcutHelp(); }
      return;
    }
    const onControl = target.closest?.("button, a, summary");
    const q = questionById(state.current);
    // Shift + 1–5：给当前这道题直接评星。用 event.code 而不是 event.key ——
    // 按住 Shift 时 Shift+1 的 key 是「!」，用 key 判断会永远打不中。
    if (event.shiftKey && !event.repeat && !onControl && q && /^Digit[1-5]$/.test(event.code || "")) {
      event.preventDefault();
      void setIntakeStars(q, Number(event.code.slice(5)));
      return;
    }
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    switch (key) {
      case "j": event.preventDefault(); moveCurrent(1); break;
      case "k": event.preventDefault(); moveCurrent(-1); break;
      case "o":
        event.preventDefault();
        if (event.shiftKey) toggleAllExpanded(); else toggleExpanded(q);
        break;
      case "Enter":
        if (event.repeat) { event.preventDefault(); return; }
        if (onControl || !q || event.shiftKey) return;
        event.preventDefault();
        if (isHumanApproved(q)) moveNextCard();
        else if (isAiApproved(q) || canApprove(q)) approveQuestion(q, true);
        else if (figureJobPending(q)) toast("配图还在后台处理中，请稍候；也可先编辑文字或手动框图");
        else if (figureBlocksApproval(q)) focusFigureReview(q);
        else if (typeBlocksApproval(q)) focusTypePicker(q);
        else if (sourceImageRecoveryAvailable(q)) toast("可点题卡上的“转原图核对”，保留裁片后直接审核", "error");
        else toast(q.state === "red" ? "识读失败的题需先编辑、重读或调整范围，不能直接通过" : "请等待识读完成", "error");
        break;
      case " ":
        if (onControl) return;
        if (!q) return;
        event.preventDefault(); openViewer(q); break;
      case "u":
        if (!event.repeat && q && (isApproved(q) || isSettled(q))) { event.preventDefault(); revokeQuestion(q); }
        break;
      case "e":
        if (q) {
          event.preventDefault();
          const fresh = expandCompactCardSynchronously(q);
          state.autoExpanded.delete(q.id);    // 正在改的题，离开时不收回
          if (fresh) openEditor(fresh, q);
        }
        break;
      case "t":
        if (q && (q.state === "green" || q.state === "yellow") && !event.repeat) {
          event.preventDefault();
          focusTypePicker(q, { open: true, silent: true });
        }
        break;
      case "r": if (q) { event.preventDefault(); openPageDialog("regions", q); } break;
      case "g":
        if (q && !event.repeat && (q.state === "green" || q.state === "yellow")) {
          event.preventDefault();
          const pill = document.querySelector(`[data-intake-pill="tags"][data-intake-qid="${q.id}"]`);
          if (pill) pill.click();
          else toast("先按 O 展开这张卡，再按 G 打知识点");
        }
        break;
      case "f": if (q) { event.preventDefault(); openPageDialog(q.body_mode === "source_image" ? "regions" : "figures", q); } break;
      // 1.26.33：框选识读，抄到剪贴板。审核页、放大对照页、题库页都能按 C。
      case "c": if (q) { event.preventDefault(); openClipboardRead(q); } break;
      case "n":
        event.preventDefault();
        if (!event.repeat) focusNextReview();
        break;
      case "l": event.preventDefault(); setLens(!state.lens); toast(state.lens ? "放大镜已打开" : "放大镜已关闭"); break;
      case "1": case "2": case "3": case "4":
        event.preventDefault(); setFilter(FILTERS[Number(key) - 1].key); break;
      case "Escape":
        if (document.documentElement.classList.contains("review-fullscreen")) { event.preventDefault(); setReviewFullscreen(false); }
        break;
      case "q":
        event.preventDefault();
        setReviewFullscreen(!document.documentElement.classList.contains("review-fullscreen"));
        break;
      case "?": event.preventDefault(); openShortcutHelp(); break;
      default: break;
    }
  });

  // ---------------------------------------------------------------- 原卷截图

  const PREVIEW_LONG_SIDE = 2000;

  const SPOT_DIGITS = "①②③④⑤⑥⑦⑧⑨⑩";

  function spotNumber(n) {
    return SPOT_DIGITS[n - 1] || String(n);
  }

  // One box per MinerU line, labelled with every spot in it (②③④ on the same line).
  function spotBoxes(spots) {
    const boxes = new Map();
    (Array.isArray(spots) ? spots : []).forEach((spot) => {
      if (!Array.isArray(spot?.bbox) || spot.bbox.length !== 4 || !Number.isInteger(spot.page_idx)) return;
      const key = `${spot.page_idx}:${spot.bbox.join(",")}`;
      if (!boxes.has(key)) boxes.set(key, { page_idx: spot.page_idx, bbox: spot.bbox, numbers: [], notes: [] });
      const box = boxes.get(key);
      box.numbers.push(spotNumber(spot.n));
      box.notes.push(`${spotNumber(spot.n)} 读作“${spot.reading}”，MinerU 读作“${spot.mineru}”`);
    });
    return [...boxes.values()].map((box) => ({
      ...box, label: box.numbers.join(""), title: `对照这一行：${box.notes.join("；")}`
    }));
  }

  // The characters to check, marked in the text (inside a formula: the formula boxed, the character coloured).
  function spotTextMarks(q) {
    const marks = {};
    (q.check_spots || []).forEach((spot) => {
      if (!spot.field || !Number.isInteger(spot.start) || !Number.isInteger(spot.end)) return;
      (marks[spot.field] ||= []).push({ start: spot.start, end: spot.end, kind: "spot", exact: true });
    });
    return marks;
  }

  function reviewMarks(q) {
    const marks = { ...diffMarks(q) };
    Object.entries(spotTextMarks(q)).forEach(([field, list]) => { marks[field] = [...(marks[field] || []), ...list]; });
    return marks;
  }

  function cropView(regions, { figures = [], spots = [], fallbackImages = [], onZoom, capToNatural = false, questionId = null, noSource = false } = {}) {
    const wrap = el("div", "crop");
    if (!regions.length) {
      wrap.append(el("p", "crop-missing", noSource
        ? "这道题来自外部来源，没有原卷范围，请直接核对题面文字。"
        : "这道题还没有原卷范围。点“调整范围”框出题目范围并保存；需要 AI 读字时，再点题卡上的“AI 识读这题”。保存范围不会自动识读。"));
      return wrap;
    }
    const pieces = regions;
    if (questionId != null) regions = globalThis.QBIntakeSplitCanvas?.sourceFrames?.(pieces) ?? pieces;
    const widest = Math.max(...regions.map((r) => r.bbox[2] - r.bbox[0]));
    if (capToNatural) {
      // Never enlarge past the preview image's own pixels: that only blurs.
      const natural = Math.max(...regions.map((r) => {
        const page = pageInfo(r.page_idx);
        const scale = PREVIEW_LONG_SIDE / Math.max(page.width, page.height, 1);
        return ((r.bbox[2] - r.bbox[0]) / 1000) * page.width * scale;
      }));
      // About the size of the typeset text beside it, so characters compare 1:1.
      if (Number.isFinite(natural) && natural > 0) wrap.style.maxWidth = `${Math.round(Math.min(natural * 0.85, 1000))}px`;
    }
    regions.forEach((region, index) => {
      const [x0, y0, x1, y1] = region.bbox;
      const rw = x1 - x0;
      const rh = y1 - y0;
      const page = pageInfo(region.page_idx);
      const segment = el("div", "crop-seg");
      segment.dataset.sourcePage = region.page_idx;
      segment.style.width = `${(rw / widest) * 100}%`;
      segment.style.aspectRatio = `${rw * page.width} / ${rh * page.height}`;
      const image = el("img");
      image.alt = `原卷第 ${region.page_idx + 1} 页局部`;
      image.draggable = false;
      image.loading = "lazy";
      image.decoding = "async";
      // 绝对定位图片在尚未下载时没有自然高度，Chromium 会把它视为
      // 0 高度的懒加载目标而永远不发请求。提供原页固有尺寸，让布局在
      // 图片下载前就可计算，同时保留懒加载性能。
      image.width = Math.max(1, Math.round(page.width));
      image.height = Math.max(1, Math.round(page.height));
      image.src = previewUrl(state.paperId, region.page_idx);
      image.style.width = `${(1000 / rw) * 100}%`;
      image.style.left = `${(-x0 / rw) * 100}%`;
      image.style.top = `${(-y0 / rh) * 100}%`;
      const imageNotice = el("p", "hint");
      imageNotice.hidden = true;
      const indices = region.indices || [index];
      const saved = Array.isArray(fallbackImages) ? fallbackImages[indices[0]] : null;
      // A saved crop is already cut to this region. Match the full source range
      // before using it, so a stale or reordered piece can never stand in for it.
      const canFallback = Boolean(saved?.url && saved.page_idx === region.page_idx
        && Array.isArray(saved.bbox) && saved.bbox.length === 4
        && saved.bbox.every((value, i) => value === region.bbox[i]));
      // 现场重裁：这道题在这一页上的图。原卷预览打不开时，至少还能看到图 ——
      // 1.26.23：备份恢复之后原卷文件没归位，审核页只剩一个白框，什么也核不了。
      const liveIndex = questionId == null ? -1
        : figures.findIndex((figure) => figure && figure.page_idx === region.page_idx);
      // 三步退路：页面预览 → 已保存的整题裁片 → 现场重裁的图。
      let stage = 0;
      image.addEventListener("load", () => {
        if (stage) image.dataset.cropFallback = "ready";
        imageNotice.hidden = true;
      });
      image.addEventListener("error", () => {
        // 整页预览失效时，按原坐标放回已存裁片，不能把某一行拉伸成整题。
        if (stage === 0 && indices.length > 1 && saved?.url && indices.every((i) => {
          const part = fallbackImages[i];
          return part?.url && part.page_idx === region.page_idx && part.bbox?.length === 4
            && pieces[i].bbox.every((value, j) => part.bbox[j] === value);
        })) {
          stage = 1;
          image.dataset.cropFallback = "loading";
          image.dataset.cropSource = "saved";
          indices.forEach((i, n) => {
            const tile = n ? el("img") : image;
            const [left, top, right, bottom] = pieces[i].bbox;
            tile.style.left = `${(left - x0) / rw * 100}%`;
            tile.style.top = `${(top - y0) / rh * 100}%`;
            tile.style.width = `${(right - left) / rw * 100}%`;
            tile.style.height = `${(bottom - top) / rh * 100}%`;
            if (n) {
              tile.alt = `已保存的第 ${n + 1} 段`;
              tile.addEventListener("error", () => {
                imageNotice.textContent = "部分已保存的裁片无法加载，请查看原卷。";
                imageNotice.hidden = false;
              });
              segment.append(tile);
            }
            tile.src = fallbackImages[i].url;
          });
          return;
        }
        if (stage === 0 && canFallback) {
          stage = 1;
          image.dataset.cropSource = "saved";
          image.dataset.cropFallback = "loading";
          imageNotice.textContent = "原卷预览暂不可用，正在加载已保存的题目裁片…";
          imageNotice.hidden = false;
          image.style.width = "100%";
          image.style.left = "0";
          image.style.top = "0";
          if (saved.width > 0 && saved.height > 0) {
            image.width = saved.width;
            image.height = saved.height;
            segment.style.aspectRatio = `${saved.width} / ${saved.height}`;
          }
          image.src = saved.url;
          return;
        }
        if (stage < 2 && liveIndex >= 0 && !(stage === 1 && indices.length > 1)) {
          stage = 2;
          image.dataset.cropSource = "live";
          image.dataset.cropFallback = "recrop";
          imageNotice.textContent = "原卷预览打不开，正在重新裁这道题里的图…";
          imageNotice.hidden = false;
          image.style.width = "100%";
          image.style.height = "100%";
          image.style.objectFit = "contain";
          image.style.left = "0";
          image.style.top = "0";
          image.src = `/api/questions/${questionId}/figures/${liveIndex}`;
          return;
        }
        image.dataset.cropFallback = "failed";
        imageNotice.textContent = "题目图片未能加载。重新打开放大窗口重试，或在“调整范围”里恢复并保存。";
        imageNotice.hidden = false;
      });
      segment.append(image);
      figures.flatMap((figure) => [figure, ...(Array.isArray(figure.parts) ? figure.parts.map((part) => ({ ...part, slot: figure.slot })) : [])])
        .filter((figure) => figure.page_idx === region.page_idx).forEach((figure) => {
        const [fx0, fy0, fx1, fy1] = figure.bbox;
        if (fx1 < x0 || fx0 > x1 || fy1 < y0 || fy0 > y1) return;
        const box = el("span", "crop-figure");
        box.style.left = `${((fx0 - x0) / rw) * 100}%`;
        box.style.top = `${((fy0 - y0) / rh) * 100}%`;
        box.style.width = `${((fx1 - fx0) / rw) * 100}%`;
        box.style.height = `${((fy1 - fy0) / rh) * 100}%`;
        box.title = `配图（${SLOT_NAMES[figure.slot] || figure.slot}）`;
        segment.append(box);
      });
      // 1.10.2: where MinerU read the paper differently — the line to compare, numbered as in the flag.
      spotBoxes(spots).filter((spot) => spot.page_idx === region.page_idx).forEach((spot) => {
        const [sx0, sy0, sx1, sy1] = spot.bbox;
        if (sx1 < x0 || sx0 > x1 || sy1 < y0 || sy0 > y1) return;
        // The number sits just above the line it marks (below when the line is at the top of the crop).
        const box = el("span", `crop-spot${(Math.max(sy0, y0) - y0) / rh < 0.15 ? " label-below" : ""}`);
        box.style.left = `${((Math.max(sx0, x0) - x0) / rw) * 100}%`;
        box.style.top = `${((Math.max(sy0, y0) - y0) / rh) * 100}%`;
        box.style.width = `${((Math.min(sx1, x1) - Math.max(sx0, x0)) / rw) * 100}%`;
        box.style.height = `${((Math.min(sy1, y1) - Math.max(sy0, y0)) / rh) * 100}%`;
        box.title = spot.title;
        box.append(el("span", "crop-spot-label", spot.label));
        segment.append(box);
      });
      if (index > 0) wrap.append(el("div", "crop-join", `接第 ${region.page_idx + 1} 页`));
      wrap.append(segment, imageNotice);
    });
    if (onZoom) {
      wrap.classList.add("zoomable");
      wrap.title = "点击定位到原卷，按空格放大对照";
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "button");
      wrap.setAttribute("aria-label", "在原卷中定位这道题");
      wrap.addEventListener("click", onZoom);
      wrap.addEventListener("keydown", (event) => {
        if (!['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        onZoom(event);
      });
    }
    return wrap;
  }

  // ---------------------------------------------------------------- 放大镜

  const lens = $("lens");
  const LENS_ZOOM = 2.2;
  let lensTarget = null;

  function hideLens() {
    lensTarget = null;
    if (!lens) return;
    lens.classList.remove("on");
    lens.setAttribute("aria-hidden", "true");
  }

  function setLens(on) {
    state.lens = on;
    writePref("qb-lens", on ? "1" : "0");
    $("lensToggle").setAttribute("aria-pressed", String(on));
    $("settingsLens").checked = on;
    if (!on) hideLens();
  }

  $("lensToggle").addEventListener("click", (event) => { setLens(!state.lens); releaseToggleFocus(event); });

  // 试卷操作支持显式按钮点击 + 右键菜单；关闭后把键盘焦点交回当前题卡。
  $("paperMenu").addEventListener("toggle", () => {
    const isOpen = Boolean($("paperMenu").open);
    $("paperMenuTrigger")?.setAttribute("aria-expanded", String(isOpen));
    if (isOpen) { renderSettingsTask(); return; }
    const card = state.current !== null ? $("cards").querySelector(`.card[data-id="${state.current}"]`) : null;
    if (card && $("paperMenu").contains(document.activeElement)) card.focus({ preventScroll: true });
  });

  $("paperMenuTrigger")?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const menu = $("paperMenu");
    if (menu?.open) {
      closePaperContextMenu();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    void openPaperContextMenu({ clientX: rect.left, clientY: rect.bottom + 6 }, state.paperId);
  });

  // 录入页左侧待录列表不再收起（需要大画面审核直接使用「全屏」模式）。
  document.documentElement.classList.remove("entry-sidebar-collapsed");

  $("entryChapterToggle")?.addEventListener("click", () => {
    const nav = $("entryChapterNav");
    if (!nav) return;
    const collapsed = nav.classList.toggle("is-collapsed");
    $("entryChapterToggle")?.setAttribute("aria-expanded", String(!collapsed));
  });

  $("paperName")?.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void openPaperContextMenu(event, state.paperId);
  });
  $("paperView")?.querySelector(".paper-head")?.addEventListener("contextmenu", (event) => {
    if (event.target.closest("a, button, input, textarea, select, summary")) return;
    event.preventDefault();
    void openPaperContextMenu(event, state.paperId);
  });
  document.addEventListener("pointerdown", (event) => {
    const menu = $("paperMenu");
    if (!menu?.open) return;
    if (menu.contains(event.target) || event.target.closest?.("#paperMenuTrigger")) return;
    closePaperContextMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $("paperMenu")?.open) {
      event.preventDefault();
      closePaperContextMenu();
      return;
    }
  }, true);
  $("paperMenu")?.querySelector(".paper-menu-panel")?.addEventListener("click", (event) => {
    if (!event.target.closest("button.link-button")) return;
    // 点菜单项后收起；真正干活的 click 处理器仍会继续跑。
    requestAnimationFrame(() => closePaperContextMenu());
  });

  document.addEventListener("pointermove", (event) => {
    // 放大对照已有 Ctrl+滚轮缩放；放大镜只服务普通题卡，避免两套方式叠加。
    if (
      !state.lens
      || event.pointerType !== "mouse"
      || event.buttons
      || anyDialogOpen()
      || settingsOverlayOpen
      || $("paperMenu")?.open
    ) { hideLens(); return; }
    const segment = event.target?.closest?.("#cards .crop-seg");
    const image = segment?.querySelector("img");
    if (!segment || !segment.isConnected || !image || !image.complete || !image.naturalWidth) { hideLens(); return; }
    const segRect = segment.getBoundingClientRect();
    if (
      segRect.width <= 0
      || segRect.height <= 0
      || event.clientX < segRect.left
      || event.clientX > segRect.right
      || event.clientY < segRect.top
      || event.clientY > segRect.bottom
    ) { hideLens(); return; }
    const rect = image.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) { hideLens(); return; }
    const relX = event.clientX - rect.left;
    const relY = event.clientY - rect.top;
    const width = lens.offsetWidth;
    const height = lens.offsetHeight;
    lensTarget = segment;
    lens.style.backgroundImage = `url("${image.currentSrc || image.src}")`;
    lens.style.backgroundSize = `${rect.width * LENS_ZOOM}px ${rect.height * LENS_ZOOM}px`;
    lens.style.backgroundPosition = `${width / 2 - relX * LENS_ZOOM}px ${height / 2 - relY * LENS_ZOOM}px`;
    // 放大镜放在鼠标上方，不挡住正在看的那一行；靠近顶部时放到下方。
    let left = event.clientX - width / 2;
    let top = event.clientY - height - 22;
    if (top < 64) top = event.clientY + 24;
    left = Math.max(8, Math.min(window.innerWidth - width - 8, left));
    top = Math.max(8, Math.min(window.innerHeight - height - 8, top));
    lens.style.left = `${left}px`;
    lens.style.top = `${top}px`;
    lens.classList.add("on");
    lens.setAttribute("aria-hidden", "false");
  }, { capture: true, passive: true });
  document.documentElement.addEventListener("mouseleave", hideLens);
  document.addEventListener("pointerout", (event) => {
    if (!event.relatedTarget || (lensTarget && !lensTarget.contains?.(event.relatedTarget))) hideLens();
  }, { capture: true });
  document.addEventListener("pointercancel", hideLens);
  document.addEventListener("pointerdown", hideLens, { capture: true });
  document.addEventListener("contextmenu", hideLens, { capture: true });
  document.addEventListener("dragstart", hideLens, { capture: true });
  document.addEventListener("dragenter", hideLens, { capture: true });
  document.addEventListener("focusin", (event) => {
    if (event.target?.closest?.("dialog[open], #settingsHome.is-modal-overlay, #paperMenu[open]")) hideLens();
  }, { capture: true });
  document.addEventListener("scroll", hideLens, { capture: true, passive: true });
  window.addEventListener("scroll", hideLens, { passive: true });
  window.addEventListener("wheel", hideLens, { passive: true });
  window.addEventListener("blur", hideLens);
  window.addEventListener("resize", hideLens, { passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) hideLens(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") hideLens(); }, { capture: true });

  // ---------------------------------------------------------------- 原卷对照（大图）

  const CANVAS_ZOOM_MIN = 0.02;
  const CANVAS_ZOOM_MAX = 4;

  // Keep the same paper point under the pointer when the canvas changes size.
  function anchorCanvasZoom(viewport, canvas, apply, pointer = null) {
    if (!canvas) return;
    const frame = viewport.getBoundingClientRect();
    const x = pointer?.clientX ?? frame.left + viewport.clientWidth / 2;
    const y = pointer?.clientY ?? frame.top + viewport.clientHeight / 2;
    const segment = document.elementFromPoint(x, y)?.closest?.(".crop-seg");
    const target = segment && canvas.contains(segment) ? segment : canvas;
    const before = target.getBoundingClientRect();
    const rx = before.width ? (x - before.left) / before.width : 0;
    const ry = before.height ? (y - before.top) / before.height : 0;
    canvas.classList.add("measuring");
    apply();
    const after = target.getBoundingClientRect();
    viewport.scrollLeft += after.left + rx * after.width - x;
    viewport.scrollTop += after.top + ry * after.height - y;
    canvas.classList.remove("measuring");
  }

  function bindCanvasPan(viewport, canStart, modal) {
    let cleanup = null;
    let suppressClick = false;
    const stop = () => { if (cleanup) cleanup(); };
    viewport.addEventListener("pointerdown", (event) => {
      if (event.target.closest?.("a, button, input, textarea, select, summary, label, [contenteditable='true']")) return;
      if (event.pointerType !== "mouse" || !canStart(event)) return;
      const rect = viewport.getBoundingClientRect();
      if (event.clientX >= rect.left + viewport.clientWidth || event.clientY >= rect.top + viewport.clientHeight) return;
      stop();
      event.preventDefault();
      event.stopPropagation();
      viewport.focus({ preventScroll: true });
      const start = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      let moved = false;
      viewport.classList.add("panning");
      const move = (next) => {
        if (next.pointerId !== event.pointerId) return;
        moved ||= Math.hypot(next.clientX - start.x, next.clientY - start.y) > 3;
        viewport.scrollLeft = start.left - (next.clientX - start.x);
        viewport.scrollTop = start.top - (next.clientY - start.y);
      };
      const end = (next) => {
        if (next.type !== "blur" && next.pointerId !== event.pointerId) return;
        suppressClick = next.type === "pointerup" && moved;
        stop();
        setTimeout(() => { suppressClick = false; }, 0);
      };
      cleanup = () => {
        cleanup = null;
        viewport.classList.remove("panning");
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        window.removeEventListener("blur", end);
        viewport.removeEventListener("lostpointercapture", end);
        if (viewport.hasPointerCapture?.(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      window.addEventListener("blur", end);
      viewport.addEventListener("lostpointercapture", end);
      try { viewport.setPointerCapture(event.pointerId); } catch { /* Window listeners still finish the gesture. */ }
    }, { capture: true });
    viewport.addEventListener("click", (event) => {
      if (!suppressClick) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = false;
    }, { capture: true });
    viewport.addEventListener("dragstart", (event) => event.preventDefault());
    modal.addEventListener("close", stop);
    return stop;
  }

  const viewer = { id: null, zoom: 1, mode: "fit", fitFrame: 0, imageReady: false };

  function viewerList() {
    return state.questions.filter(visible);
  }

  function openViewer(q) {
    teach({ type: "viewer", number: q.number });
    viewer.id = q.id;
    viewer.zoom = 1;
    viewer.mode = "fit";
    setCurrent(q.id);
    hideLens();
    renderViewer();
    if (!$("viewerDialog").open) $("viewerDialog").showModal();
    $("viewerSource").scrollTo({ top: 0, left: 0 });
    $("viewerText").scrollTo({ top: 0, left: 0 });
    requestViewerFit();
    // 焦点放在原卷区域：Enter / 方向键交给对照窗口处理，而不是误按到某个按钮。
    $("viewerSource").focus({ preventScroll: true });
  }

  function syncViewerZoom() {
    $("viewerSource").classList.toggle("fit-mode", viewer.mode === "fit");
    $("zoomFit").setAttribute("aria-pressed", String(viewer.mode === "fit"));
    $("zoomWidth").setAttribute("aria-pressed", String(viewer.mode === "width"));
    $("zoomLevel").textContent = `${Math.round(viewer.zoom * 100)}%`;
    const available = viewer.imageReady;
    $("zoomFit").disabled = $("zoomWidth").disabled = !available;
    $("zoomOut").disabled = !available || viewer.zoom <= CANVAS_ZOOM_MIN;
    $("zoomIn").disabled = !available || viewer.zoom >= CANVAS_ZOOM_MAX;
  }

  function applyZoom() {
    const crop = $("viewerCrop");
    crop.style.width = `${viewer.zoom * 100}%`;
    syncViewerZoom();
  }

  function requestViewerFit() {
    viewer.mode = "fit";
    syncViewerZoom();
    if (viewer.fitFrame) cancelAnimationFrame(viewer.fitFrame);
    viewer.fitFrame = requestAnimationFrame(() => {
      viewer.fitFrame = requestAnimationFrame(() => {
        viewer.fitFrame = 0;
        fitViewer();
      });
    });
  }

  function fitViewer() {
    const dialog = $("viewerDialog");
    const q = questionById(viewer.id);
    if (!dialog.open || viewer.mode !== "fit" || !q?.regions?.length || !viewer.imageReady) return;
    const source = $("viewerSource");
    const crop = $("viewerCrop");
    const style = getComputedStyle(source);
    const width = source.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = source.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (!(width > 0) || !(height > 0)) return;
    crop.classList.add("measuring");
    viewer.zoom = R.fitScale((scale) => {
      crop.style.width = `${scale * 100}%`;
      return { width: crop.offsetWidth, height: crop.offsetHeight };
    }, width, height, { min: 0.02, max: 1, steps: 12 });
    crop.style.width = `${viewer.zoom * 100}%`;
    crop.classList.remove("measuring");
    syncViewerZoom();
    source.scrollTo({ top: 0, left: 0 });
  }

  function renderViewer() {
    stopViewerSourcePan();
    if (stopViewerTextPan) stopViewerTextPan();
    const q = questionById(viewer.id);
    if (!q) { lastViewerRenderKey = ""; $("viewerDialog").close(); return; }
    lastViewerRenderKey = JSON.stringify([q, state.paper?.pages_version]);
    const list = viewerList();
    const index = list.findIndex((item) => item.id === q.id);
    if (typePopover.inViewer) closeTypePopover();
    $("viewerTitle").textContent = `${questionLabel(q)} · 原卷对照`;
    const viewerTypeHost = $("viewerTypeHost");
    if (viewerTypeHost) viewerTypeHost.replaceChildren(typePicker(q, { inViewer: true }));
    $("viewerChip").replaceChildren(stateChip(q));
    const crop = $("viewerCrop");
    const regions = q.regions || [];
    if (!regions.length && viewer.mode === "fit") viewer.zoom = 1;
    viewer.imageReady = false;
    crop.replaceChildren(cropView(regions, { figures: q.figures || [], spots: q.check_spots, fallbackImages: q.body_mode === "source_image" ? q.question_images || [] : [], questionId: q.id, noSource: (q.flags || []).some((f) => String(f).startsWith("本题无原卷位置")) }));
    const images = [...crop.querySelectorAll("img")];
    const imageStates = new Map(images.map((image) => [image, "pending"]));
    const syncImages = () => {
      if (images.length && !crop.contains(images[0])) return;
      const values = [...imageStates.values()];
      viewer.imageReady = values.includes("ready");
      const failed = values.includes("failed");
      const pending = values.includes("pending");
      const status = $("viewerImageState");
      status.hidden = !images.length || (viewer.imageReady && !failed && !pending);
      status.classList.toggle("image-error", failed);
      status.textContent = failed ? (viewer.imageReady ? "部分题目图片未能加载，关闭窗口后重试，或调整范围后保存。" : "题目图片未能加载，关闭窗口后重试，或调整范围后保存。")
        : images.some((image) => image.dataset.cropFallback === "loading") ? "原卷预览暂不可用，正在加载已保存的题目裁片…"
          : images.some((image) => image.dataset.cropFallback === "recrop") ? "原卷预览打不开，正在重新裁这道题里的图…"
            : "正在加载原卷…";
      if (!viewer.imageReady) stopViewerSourcePan();
      syncViewerZoom();
      if (viewer.imageReady && viewer.mode === "fit" && $("viewerDialog").open) requestViewerFit();
    };
    images.forEach((image) => {
      const finish = (result) => { imageStates.set(image, result); syncImages(); };
      // 退路里的图还在路上（已存裁片 / 现场重裁），别当成已经失败。
      const pendingFallback = () => image.dataset.cropFallback === "loading" || image.dataset.cropFallback === "recrop";
      image.addEventListener("load", () => finish("ready"));
      image.addEventListener("error", () => finish(pendingFallback() ? "pending" : "failed"));
      if (image.complete) imageStates.set(image, image.naturalWidth ? "ready" : pendingFallback() ? "pending" : "failed");
    });
    syncImages();
    // 又宽又矮的截图（一两行字的题）改成上下排：原卷能占满整个窗口宽度。
    $("viewerSource").parentElement.classList.toggle("stacked", cropAspect(regions) > 2.5 && window.innerWidth > 1100);
    applyZoom();
    const text = $("viewerText");
    text.replaceChildren();
    const figurePanel = q.body_mode === "source_image" ? null : figureReviewPanel(q);
    if (figurePanel) text.append(figurePanel);
    const jobPanel = q.body_mode === "source_image" ? null : figureJobNotice(q);
    if (jobPanel) text.append(jobPanel);
    const inkPanel = q.body_mode === "source_image" ? null : inkAuditPanel(q);
    if (inkPanel) text.append(inkPanel);
    const typeStrip = typeDecisionStrip(q, { inViewer: true });
    if (typeStrip) text.append(typeStrip);
    const flags = flagsNode(q, { inViewer: true });
    if (flags) text.append(flags);
    const disagreement = disagreementPanel(q);
    if (disagreement) text.append(disagreement);
    if (q.body_mode === "source_image" && regions.length) {
      if (q.ocr_suggestion && Object.keys(q.ocr_suggestion).length) text.append(readingSuggestionPanel(q));
      else text.append(el("p", "hint", q.ocr_pending ? "AI 正在读取左侧原图……" : "原图已保留在左侧。需要文字时，可在题卡上开始 AI 识读。"));
    } else if (q.stem || q.body_mode === "source_image") {
      const body = el("div");
      R.renderQuestion(body, content(q), {
        showNumber: false,
        marks: reviewMarks(q),
        showAnswer: "collapsed",
        answerSummary: (q.answer || q.analysis) ? "原卷答案与解析（已识别）" : "答案与解析",
      });
      text.append(body);
      requestAnimationFrame(() => R.fitOptions(body));
    } else text.append(el("p", "hint", q.state === "waiting" || q.state === "reading" ? "AI 正在读这道题……" : "还没有题面"));
    syncViewerZoom();
    $("viewerPrev").disabled = index <= 0;
    $("viewerNext").disabled = index < 0 || index >= list.length - 1;
    const approve = $("viewerApprove");
    if (isAiApproved(q)) {
      approve.replaceChildren(icon("check"), document.createTextNode("确认通过并下一题"), el("span", "kbd-hint", "Enter"));
      approve.className = "button primary";
      approve.disabled = false;
      approve.title = `${agentLabel(q)} 已通过；你核对无误就确认，变成你的通过`;
    } else if (isApproved(q)) {
      approve.replaceChildren(document.createTextNode("已通过 · 下一题"), el("span", "kbd-hint", "Enter"));
      approve.className = "button";
      approve.disabled = index < 0 || index >= list.length - 1;
      approve.title = "此题已通过；继续看下一题。撤销通过用 U 或取消题卡勾选。";
    } else if (figureJobPending(q)) {
      approve.replaceChildren(icon("check"), document.createTextNode("配图处理中…"));
      approve.className = "button";
      approve.disabled = true;
      approve.title = "配图还在后台处理中；可先编辑文字，或点“手动框图 / 确认无图”立即接管";
    } else {
      const blocked = figureBlocksApproval(q);
      const typeBlocked = !blocked && typeBlocksApproval(q);
      const blockedLabel = figureReview(q)?.status === "conflict" ? "处理配图冲突" : "处理漏图提醒";
      approve.replaceChildren(icon(blocked ? "image" : "check"), document.createTextNode(blocked ? blockedLabel
        : typeBlocked ? "先选题型" : approvalNeedsReview(q) ? "重新标记通过" : "通过并下一题"), el("span", "kbd-hint", "Enter"));
      approve.className = "button primary";
      approve.disabled = blocked || typeBlocked ? false : !canApprove(q);
      approve.title = blocked ? "前往黄色区域，选择保留、调整或移除配图"
        : typeBlocked ? "题型没读出来：回到题卡，在题号旁边选题型"
        : canApprove(q) ? "对照原卷确认无误后通过，并跳到下一题" : "请等待识读完成并确认题面";
    }
    if (viewer.mode === "fit" && $("viewerDialog").open) requestViewerFit();
  }

  function cropAspect(regions) {
    if (!regions.length) return 1;
    regions = window.QBIntakeSplitCanvas?.sourceFrames?.(regions) ?? regions;
    const widest = Math.max(...regions.map((r) => r.bbox[2] - r.bbox[0]));
    const height = regions.reduce((sum, r) => {
      const page = pageInfo(r.page_idx);
      return sum + ((r.bbox[3] - r.bbox[1]) * page.height) / (widest * page.width);
    }, 0);
    return height ? 1 / height : 1;
  }

  function viewerStep(step) {
    const list = viewerList();
    const index = list.findIndex((item) => item.id === viewer.id);
    const next = list[index + step];
    if (!next) return;
    viewer.id = next.id;
    viewer.zoom = 1;
    viewer.mode = "fit";
    setCurrent(next.id);
    hideLens();
    renderViewer();
    $("viewerSource").scrollTo({ top: 0, left: 0 });
    $("viewerText").scrollTo({ top: 0, left: 0 });
  }

  async function viewerApprove() {
    const q = questionById(viewer.id);
    if (!q) return;
    if (isHumanApproved(q)) { viewerStep(1); return; }
    if (figureBlocksApproval(q)) { focusFigureReview(q); return; }
    if (typeBlocksApproval(q)) { focusTypePicker(q); return; }
    if (!canApprove(q)) {
      toast("这道题还不能通过", "error");
      return;
    }
    const before = viewerList().map((item) => item.id);
    const ok = await approveQuestion(q, true, { advance: false });
    if (!ok) return;
    // 通过后跳到下一张没通过的卡；没有了就停在这张并提示。
    const position = before.indexOf(q.id);
    const pending = state.questions.filter((item) => visible(item) && !isHumanApproved(item));
    const next = pending.find((item) => before.indexOf(item.id) > position) || pending[0];
    if (next) { viewer.id = next.id; viewer.zoom = 1; viewer.mode = "fit"; setCurrent(next.id); }
    hideLens();
    renderViewer();
    $("viewerSource").scrollTo({ top: 0, left: 0 });
    $("viewerText").scrollTo({ top: 0, left: 0 });
  }

  function viewerKey(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey
      || QBUpload.isEditingTarget(event.target)) return;
    const key = event.key;
    if ((key === "Enter" && event.shiftKey) || (["Enter", " "].includes(key) && event.target?.closest?.("button, a, summary"))) return;
    if (event.repeat && ["Enter", "u", "U", "n", "N"].includes(key)) { event.preventDefault(); return; }
    const viewerQ = questionById(viewer.id);
    // 对照页也要能评星、打知识点：这两件事跟原卷截图没关系，不该被放大窗口吞掉。
    if (event.shiftKey && !event.repeat && viewerQ
      && /^Digit[1-5]$/.test(event.code || "")
      && !event.target?.closest?.("button, a, summary")) {
      event.preventDefault();
      void setIntakeStars(viewerQ, Number(event.code.slice(5)));
      return;
    }
    if ((key === "g" || key === "G") && !event.repeat && viewerQ) {
      // 浮层挂在卡片上，先关掉对照窗口再开浮层，否则它被压在窗口下面看不见。
      event.preventDefault();
      $("viewerDialog").close();
      const pill = document.querySelector(`[data-intake-pill="tags"][data-intake-qid="${viewerQ.id}"]`);
      if (pill) pill.click();
      else toast("先按 O 展开这张卡，再按 G 打知识点");
      return;
    }
    if (["ArrowLeft", "k", "K"].includes(key)) { event.preventDefault(); viewerStep(-1); }
    else if (["ArrowRight", "j", "J", "n", "N"].includes(key)) {
      event.preventDefault();
      if (!event.repeat || key.toLowerCase() !== "n") viewerStep(1);
    }
    else if (key === "Enter") { event.preventDefault(); viewerApprove(); }
    else if (key.toLowerCase() === "u") {
      const q = questionById(viewer.id);
      if (q && (isApproved(q) || isSettled(q))) { event.preventDefault(); revokeQuestion(q, { advance: false }); }
    }
    else if (key === "?") { event.preventDefault(); openShortcutHelp("review", { comparison: true }); }
    else if (key === " ") { event.preventDefault(); $("viewerDialog").close(); }
    else if (key === "+" || key === "=") { event.preventDefault(); zoomBy(1.25); }
    else if (key === "-" || key === "_") { event.preventDefault(); zoomBy(0.8); }
    else if (key === "0") { event.preventDefault(); requestViewerFit(); }
    else if (key.toLowerCase() === "w") { event.preventDefault(); setViewerWidth(); }
    else if (key.toLowerCase() === "e") { event.preventDefault(); editFromViewer(); }
    else if (key.toLowerCase() === "t" && !event.repeat) {
      const q = questionById(viewer.id);
      if (q && (q.state === "green" || q.state === "yellow")) {
        event.preventDefault();
        focusTypePicker(q, { open: true, silent: true });
      }
    }
    else if (key.toLowerCase() === "c") {
      // 1.26.33：在这里也能框选识别，结果直接进剪贴板。
      event.preventDefault();
      const q = questionById(viewer.id);
      $("viewerDialog").close();
      if (q) openClipboardRead(q);
    }
    else if (key.toLowerCase() === "r" || key.toLowerCase() === "f") {
      event.preventDefault();
      const q = questionById(viewer.id);
      $("viewerDialog").close();
      if (q) openPageDialog(key.toLowerCase() === "r" || q.body_mode === "source_image" ? "regions" : "figures", q);
    }
  }

  function editFromViewer() {
    const q = questionById(viewer.id);
    $("viewerDialog").close();
    if (!q) return;
    const fresh = expandCompactCardSynchronously(q);
    state.autoExpanded.delete(q.id);
    if (fresh) { fresh.scrollIntoView({ block: "start" }); openEditor(fresh, q); }
  }

  function zoomBy(factor, pointer = null) {
    if (!viewer.imageReady) return;
    if (viewer.fitFrame) cancelAnimationFrame(viewer.fitFrame);
    viewer.fitFrame = 0;
    viewer.mode = "manual";
    viewer.zoom = Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, Math.round(viewer.zoom * factor * 1000) / 1000));
    anchorCanvasZoom($("viewerSource"), $("viewerCrop"), applyZoom, pointer);
  }

  function setViewerWidth() {
    if (!viewer.imageReady) return;
    viewer.mode = "width";
    viewer.zoom = 1;
    applyZoom();
    $("viewerSource").scrollTo({ top: 0, left: 0 });
  }

  $("zoomIn").addEventListener("click", () => zoomBy(1.25));
  $("zoomOut").addEventListener("click", () => zoomBy(0.8));
  $("zoomFit").addEventListener("click", requestViewerFit);
  $("zoomWidth").addEventListener("click", setViewerWidth);
  $("viewerEdit").addEventListener("click", editFromViewer);
  $("viewerPrev").addEventListener("click", () => viewerStep(-1));
  $("viewerNext").addEventListener("click", () => viewerStep(1));
  $("viewerApprove").addEventListener("click", viewerApprove);
  $("viewerSource").addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    if (event.deltaY) zoomBy(event.deltaY < 0 ? 1.1 : 0.9, event);
  }, { passive: false });
  const stopViewerSourcePan = bindCanvasPan($("viewerSource"),
    (event) => viewer.imageReady && (event.button === 0 || event.button === 1), $("viewerDialog"));
  let stopViewerTextPan = null;
  // 题面较长时，也可以像拖纸张一样按住鼠标左键上下移动。
  // Alt+拖动仍交给浏览器，方便需要时选择文字；可点击控件保持原有行为。
  $("viewerText").addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType !== "mouse" || event.altKey) return;
    if (event.target.closest?.("a, button, input, textarea, select, summary, label, [contenteditable='true']")) return;
    const text = $("viewerText");
    if (text.scrollHeight <= text.clientHeight + 1 && text.scrollWidth <= text.clientWidth + 1) return;
    const rect = text.getBoundingClientRect();
    const scrollbarWidth = text.offsetWidth - text.clientWidth;
    const scrollbarHeight = text.offsetHeight - text.clientHeight;
    if (scrollbarWidth > 0 && event.clientX >= rect.right - scrollbarWidth) return;
    if (scrollbarHeight > 0 && event.clientY >= rect.bottom - scrollbarHeight) return;
    if (stopViewerTextPan) stopViewerTextPan();
    const start = { x: event.clientX, y: event.clientY, left: text.scrollLeft, top: text.scrollTop };
    let dragging = false;
    const move = (moveEvent) => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      if (!dragging && Math.hypot(dx, dy) < 5) return;
      if (!dragging) {
        dragging = true;
        text.classList.add("panning");
        window.getSelection()?.removeAllRanges();
      }
      moveEvent.preventDefault();
      text.scrollLeft = start.left - dx;
      text.scrollTop = start.top - dy;
    };
    const stop = () => {
      stopViewerTextPan = null;
      text.classList.remove("panning");
      text.removeEventListener("pointermove", move);
      text.removeEventListener("pointerup", stop);
      text.removeEventListener("pointercancel", stop);
      text.removeEventListener("lostpointercapture", stop);
      window.removeEventListener("blur", stop);
      if (text.hasPointerCapture?.(event.pointerId)) text.releasePointerCapture(event.pointerId);
    };
    stopViewerTextPan = stop;
    text.addEventListener("pointermove", move);
    text.addEventListener("pointerup", stop);
    text.addEventListener("pointercancel", stop);
    text.addEventListener("lostpointercapture", stop);
    window.addEventListener("blur", stop);
    try { text.setPointerCapture(event.pointerId); } catch { /* 浏览器不支持时仍可在区域内拖动 */ }
  });
  $("viewerText").addEventListener("dragstart", (event) => {
    if (event.target.closest?.("img")) event.preventDefault();
  });
  // 点过窗口里的按钮后把焦点还给原卷区域，之后按 Enter 仍然是“通过”。
  $("viewerDialog").addEventListener("click", (event) => {
    const clicked = event.target.closest("button");
    if (clicked && !clicked.hasAttribute("data-close") && !clicked.closest(".qtype-popover, .qtype-select, .flag-type-btn.is-more")) {
      $("viewerSource").focus({ preventScroll: true });
    }
  });
  $("viewerDialog").addEventListener("close", () => {
    if (typePopover.inViewer) closeTypePopover();
    if (stopViewerTextPan) stopViewerTextPan();
    if (viewer.fitFrame) cancelAnimationFrame(viewer.fitFrame);
    viewer.fitFrame = 0;
    const card = document.querySelector(`.card[data-id="${state.current}"]`);
    if (card) { card.scrollIntoView({ block: "nearest" }); card.focus({ preventScroll: true }); }
  });

  function syncViewerLayout() {
    const q = questionById(viewer.id);
    const regions = q?.regions || [];
    $("viewerSource").parentElement.classList.toggle("stacked", cropAspect(regions) > 2.5 && window.innerWidth > 1100);
  }

  let optionFitTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(optionFitTimer);
    optionFitTimer = setTimeout(() => R.fitOptions(document.body), 120);
  });
  window.addEventListener("resize", () => {
    hideLens();
    if (!$("viewerDialog").open) return;
    syncViewerLayout();
    if (viewer.mode === "fit") requestViewerFit();
  });

  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      if ($("viewerDialog").open && viewer.mode === "fit") requestViewerFit();
    }).observe($("viewerSource"));
  }

  // ---------------------------------------------------------------- 题卡

  function unclassifiedCandidates(q) {
    const review = figureReview(q) || {};
    const candidates = q.figure_candidates || [];
    const explicit = Array.isArray(review.unclassified_candidates) ? new Set(
      review.unclassified_candidates.map((item) => typeof item === "string" ? item : item?.key).filter(Boolean)
    ) : null;
    if (explicit) return candidates.filter((candidate) => explicit.has(figureCandidateKey(candidate)));
    const pieces = (q.figures || []).flatMap((figure) => [figure, ...(Array.isArray(figure.parts) ? figure.parts : [])]);
    const selected = new Set(pieces.map((figure) => {
      if (hasFigureCandidateKey(q, figure.candidate_key)) return figure.candidate_key;
      const key = figureCandidateKey(figure);
      return hasFigureCandidateKey(q, key) ? key : null;
    }).filter(Boolean));
    const ignored = new Set(Array.isArray(review.ignored_candidates) ? review.ignored_candidates : []);
    const restored = new Set(Array.isArray(review.restored_candidates) ? review.restored_candidates : []);
    const inkCandidates = review.ink_audit?.candidates && typeof review.ink_audit.candidates === "object"
      ? review.ink_audit.candidates : {};
    return candidates.filter((candidate) => {
      const key = figureCandidateKey(candidate);
      const autoExcluded = inkCandidates[key]?.excluded === true && !restored.has(key);
      return !selected.has(key) && !ignored.has(key) && !autoExcluded;
    });
  }

  function candidatePageLabel(candidates) {
    const pages = [...new Set(candidates.map((candidate) => Number(candidate.page_idx) + 1))].sort((a, b) => a - b);
    if (!pages.length) return "";
    const shown = pages.slice(0, 6).join("、");
    return `（第 ${shown}${pages.length > 6 ? ` 等 ${pages.length}` : ""} 页）`;
  }

  function figureReviewCopy(review, q) {
    const count = Number(review.excluded_count) || 0;
    if (review.status === "blocked_missing") return {
      title: "可能漏图，暂时不能通过",
      text: review.reason || "题目文字或现有识读结果表明这里应当有图，但当前没有配图。"
    };
    if (review.status === "conflict") {
      const signals = review.signals || [];
      const uncuedWithFigure = signals.includes("bound_figure_without_text_cue") && (q.figures || []).length > 0;
      return {
        title: uncuedWithFigure ? "请确认配图是否属于本题" : "配图判断有冲突，暂时不能通过",
        text: signals.includes("candidate_unclassified")
          ? `当前已选配图不一定有错；另有 ${unclassifiedCandidates(q).length || Number(review.unclassified_count) || 1} 张候选图尚未归类${candidatePageLabel(unclassifiedCandidates(q))}。请检查它们、修正过长的题目范围，或明确确认其余候选均与本题无关。`
          : signals.includes("bound_figure_without_text_cue")
            ? (uncuedWithFigure
              ? "题干文字没有写“如图”等提示词，系统无法单独区分它是本题印刷图、学生草图还是邻题配图。确认是本题印刷图就点“确认当前配图及归属”；否则点“这些图与本题无关”。"
              : "题目文字没有提到图，但 AI 认为这里有本题的配图。需要配图就点“调整配图或归属”把它框出来；原卷没有就点“这些图与本题无关”。")
            : (review.reason || "程序无法确定候选内容是正式配图还是手写痕迹，请对照原卷确认。")
      };
    }
    // A table crop turned into a text table leaves nothing to check here but the cells.
    if (review.status === "auto_excluded" && q?.stem && R.findTables(q.stem).length && !(q.figures || []).length) return {
      title: "表格已写成文字",
      text: "原卷里的表格已经排成题目里的表格，截图不再作为配图；请对照原卷逐格核对。"
    };
    if (review.status === "auto_excluded") return {
      title: "已自动排除疑似多余图",
      text: review.reason || (count ? `已排除 ${count} 张疑似手写、草图或批注，不需要逐张检查。` : "疑似手写、草图或批注已从本题配图中排除。")
    };
    if (review.status === "confirmed_no_figure") return {
      title: "已人工确认本题无图",
      text: review.reason || "漏图提醒已解除；这项人工判断会随题卡保留。"
    };
    if (review.status === "ok") return null;
    return review.reason ? { title: "配图检查说明", text: review.reason } : null;
  }

  function openFigureEditor(q) {
    if ($("viewerDialog").open) $("viewerDialog").close();
    setCurrent(q.id);
    const current = questionById(q.id) || q;
    const firstCandidate = unclassifiedCandidates(current)[0];
    openPageDialog("figures", current, { page: firstCandidate?.page_idx ?? null });
  }

  function adjustQuestionRegions(q) {
    if ($("viewerDialog").open) $("viewerDialog").close();
    setCurrent(q.id);
    openPageDialog("regions", questionById(q.id) || q);
  }

  function focusFigureReview(q) {
    const panel = $("viewerDialog").open
      ? $("viewerText").querySelector(".figure-review")
      : document.querySelector(`.card[data-id="${q.id}"] .figure-review`);
    if (!panel) { openFigureEditor(q); return; }
    panel.scrollIntoView({ block: "center", behavior: "smooth" });
    panel.focus({ preventScroll: true });
    panel.classList.remove("attention");
    requestAnimationFrame(() => panel.classList.add("attention"));
    window.setTimeout(() => panel.classList.remove("attention"), 900);
    toast("请在黄色区域选择一种处理方式");
  }

  function confirmedFigurePayload(q) {
    const figures = (q.figures || []).map((figure) => ({
      page_idx: figure.page_idx, bbox: [...figure.bbox], slot: figure.slot || "stem",
      ...(figure.slot === "stem" && figure.anchor_host === "analysis" ? { anchor_host: "analysis" } : {}),
      ...(figure.label_offset ? { label_offset: { ...figure.label_offset } } : {}),
      ...(() => {
        if (hasFigureCandidateKey(q, figure.candidate_key)) return { candidate_key: figure.candidate_key };
        const exact = (q.figure_candidates || []).find((candidate) => figureCandidateKey(candidate) === figureCandidateKey(figure));
        return exact ? { candidate_key: figureCandidateKey(exact) } : {};
      })(),
      // Keep a stitched figure stitched when its figures are confirmed.
      ...(Array.isArray(figure.parts) && figure.parts.length ? { parts: figure.parts.map((part) => ({
        page_idx: part.page_idx, bbox: [...part.bbox],
        ...(hasFigureCandidateKey(q, part.candidate_key) ? { candidate_key: part.candidate_key } : {})
      })) } : {})
    }));
    return figures;
  }

  async function confirmCurrentFigures(q, { ignoreRemaining = false } = {}) {
    const figures = confirmedFigurePayload(q);
    const unresolved = unclassifiedCandidates(q);
    // 1.13.3: 「零配图 + 明确其余候选都无关」是一个完整的决定，不是缺了一步。
    // 面板文案一直承诺这个动作，原来这里却把它当成缺步骤弹回去，于是题面本来
    // 就没图的题点不到它。后端收到空配图会记成「已人工确认本题无图」，往下走即可。
    if (!figures.length && !(ignoreRemaining && unresolved.length)) {
      toast("当前还没有已选配图，请先从原卷中选择图片", "error");
      openFigureEditor(q);
      return false;
    }
    if (unresolved.length && !ignoreRemaining) {
      toast(`还有 ${unresolved.length} 张候选图未处理，请逐张检查或明确其余均无关`, "error");
      openFigureEditor(q);
      return false;
    }
    if (ignoreRemaining) {
      const ok = await confirmDialog({
        title: figures.length
          ? `确认其余 ${unresolved.length} 张候选图均与本题无关？`
          : `确认这 ${unresolved.length} 张候选图都与本题无关？`,
        text: figures.length
          ? `将保留当前配图及其“题干/选项”归属，并把其余候选标记为无关${candidatePageLabel(unresolved)}。如果题目范围切到了后面的内容，建议取消并先点“调整题目范围”。`
          : `本题现在一张配图也没有。确认后会记成「已人工确认本题无图」，以后不会再因为这几张图挡住你通过${candidatePageLabel(unresolved)}。如果原卷上其实有图，请取消，改点“检查 ${unresolved.length} 张候选图”。`,
        ok: figures.length ? "确认当前配图" : "确认都无关"
      });
      if (!ok) return false;
    }
    try {
      const ignoredCandidates = new Set(Array.isArray(q.figure_review?.ignored_candidates)
        ? q.figure_review.ignored_candidates.filter((key) => hasFigureCandidateKey(q, key)) : []);
      if (ignoreRemaining) unresolved.forEach((candidate) => ignoredCandidates.add(figureCandidateKey(candidate)));
      const data = await api(`/api/questions/${q.id}/figures`, {
        method: "POST", body: { figures, ignored_candidates: [...ignoredCandidates] }
      });
      applyQuestion(data);
      if ($("viewerDialog").open) renderViewer();
      toast(figures.length
        ? `已确认第 ${q.number} 题的当前配图及归属；请再次核对并标记通过`
        : `已确认这 ${unresolved.length} 张候选图都与第 ${q.number} 题无关；本题记为无图，请再核对并标记通过`, "success");
      return true;
    } catch (error) {
      toast(error.message, "error");
      return false;
    }
  }

  async function confirmNoFigure(q) {
    const ok = await confirmDialog({
      title: `确认第 ${q.number} 题确实无图？`,
      text: "请先对照左侧原卷。确认后不会重新调用 AI，也不会改动原卷；系统只会记录这次人工判断并解除漏图阻止。如果原卷确实有图，请取消并点“配图”。",
      ok: "确认无图"
    });
    if (!ok) return false;
    try {
      const data = await api(`/api/questions/${q.id}/figure-review`, { method: "POST", body: { decision: "confirm_no_figure" } });
      applyQuestion(data);
      if ($("viewerDialog").open) renderViewer();
      toast(`已确认第 ${q.number} 题无图；现在可以继续审核`, "success");
      return true;
    } catch (error) {
      toast(error.message, "error");
      return false;
    }
  }

  async function resetNoFigure(q) {
    try {
      const data = await api(`/api/questions/${q.id}/figure-review`, { method: "POST", body: { decision: "reset" } });
      applyQuestion(data);
      if ($("viewerDialog").open) renderViewer();
      toast(`已撤销第 ${q.number} 题的无图确认，请重新核对配图`);
      return true;
    } catch (error) {
      toast(error.message, "error");
      return false;
    }
  }

  function figureReviewPanel(q) {
    const review = figureReview(q);
    const copy = review && figureReviewCopy(review, q);
    if (!copy) return null;
    const panel = el("section", `figure-review figure-review-${review.status}`);
    panel.setAttribute("aria-label", copy.title);
    panel.dataset.questionId = String(q.id);
    panel.tabIndex = -1;
    const heading = el("strong", "figure-review-title");
    heading.append(icon(FIGURE_REVIEW_BLOCKS.has(review.status) ? "alert" : "check"), document.createTextNode(copy.title));
    panel.append(heading, el("p", "figure-review-copy", copy.text));
    if (FIGURE_REVIEW_BLOCKS.has(review.status)) {
      const actions = el("div", "figure-review-actions");
      const signals = new Set(review.signals || []);
      if (review.status === "conflict" && signals.has("candidate_unclassified")) {
        const unresolved = unclassifiedCandidates(q);
        const count = unresolved.length || Number(review.unclassified_count) || 1;
        actions.append(
          button(`检查 ${count} 张候选图`, "small primary", () => openFigureEditor(q), "逐张确认候选图属于题干、某个选项或与本题无关", { iconName: "image" }),
          button("题目范围切多了 · 调整范围", "small", () => adjustQuestionRegions(q), "如果候选图来自后面的例题或下一题，先缩短本题原卷范围"),
        );
        // 1.13.3: 这个按钮原来被「有配图才显示」挡着，可上面那句文案一直承诺
        // 「或明确确认其余候选均与本题无关」。题面本来就没有图的题（AI 多框了几张
        // 手写或别题的图）点不到这个动作 —— 文案和界面对不上。
        if ((q.figures || []).length) {
          actions.append(button(`当前配图正确，其余 ${count} 张无关`, "small", () => confirmCurrentFigures(q, { ignoreRemaining: true }), "保留当前归属，并明确把所有剩余候选标记为无关"));
        } else {
          actions.append(button(`这 ${count} 张候选图都与本题无关`, "small", () => confirmCurrentFigures(q, { ignoreRemaining: true }), "本题没有配图；明确这几张候选都不是它的图"));
        }
      } else if (review.status === "blocked_missing") {
        actions.append(
          button("补选配图", "small primary", () => openFigureEditor(q), "从原卷中补选缺少的图片", { iconName: "image" }),
        );
        if (q.can_mineru_figure_followup && !figureJobPending(q) && !figureJobFailed(q)) {
          actions.append(
            button("自动补图 (MinerU)", "small", () => { void retryFigureJob(q); }, "在后台调用 MinerU 自动抠出原图中的配图，完成后自动刷新题卡"),
          );
        }
        actions.append(
          button("调整题目范围", "small", () => adjustQuestionRegions(q), "题目范围不完整或切入别题时先调整范围"),
          button("原卷确实无图", "small", () => confirmNoFigure(q), "仅在对照原卷后确认本题确实没有正式配图时使用")
        );
      } else {
        if ((q.figures || []).length) actions.append(button("确认当前配图及归属", "small primary", () => confirmCurrentFigures(q), "保留每张图现有的题干或选项归属", { iconName: "image" }));
        actions.append(
          button("调整配图或归属", "small", () => openFigureEditor(q), "补选、裁剪图片，或明确它属于题干还是某个选项"),
          button("这些图与本题无关", "small", () => confirmNoFigure(q), "移除当前配图，并记录原卷中本题没有正式配图")
        );
      }
      panel.append(actions);
    } else if (review.status === "confirmed_no_figure") {
      const actions = el("div", "figure-review-actions");
      actions.append(button("撤销无图确认", "small", () => resetNoFigure(q), "恢复确认前的自动配图并重新判断"));
      panel.append(actions);
    }
    return panel;
  }

  function excludedInkEntries(q) {
    const review = figureReview(q);
    const candidates = review?.ink_audit?.candidates;
    if (!candidates || typeof candidates !== "object") return [];
    const restored = new Set(Array.isArray(review.restored_candidates) ? review.restored_candidates : []);
    return Object.entries(candidates)
      .filter(([key, entry]) => entry && entry.excluded === true && !restored.has(key))
      .map(([key, entry]) => ({ candidate_key: key, ...entry }));
  }

  async function restoreInkFigure(q, candidateKey) {
    try {
      const data = await api(`/api/questions/${q.id}/restore-ink-figure`, {
        method: "POST",
        body: { candidate_key: candidateKey, slot: "stem" },
      });
      applyQuestion(data);
      if ($("viewerDialog").open) renderViewer();
      toast(`已恢复第 ${q.number} 题被过滤的配图；请对照原卷确认后通过`, "success");
      return true;
    } catch (error) {
      toast(error.message, "error");
      return false;
    }
  }

  async function retryFigureJob(q) {
    try {
      const data = await api(`/api/questions/${q.id}/retry-figure-job`, { method: "POST", body: {} });
      applyQuestion(data);
      const isMineru = data?.question?.figure_job?.kind === "mineru_followup";
      toast(isMineru
        ? `第 ${q.number} 题已提交后台 MinerU 自动抠图，完成后会自动刷新`
        : `第 ${q.number} 题已重新排队配图处理`);
      if ($("viewerDialog").open) renderViewer();
      scheduleFigureJobPoll(state.paperId);
    } catch (error) {
      toast(error.message || "重新排队失败", "error");
    }
  }

  function figureJobNotice(q) {
    if (figureJobPending(q)) {
      const isMineru = figureJob(q)?.kind === "mineru_followup";
      const box = el("div", "figure-job-notice");
      box.append(el("span", "figure-job-text", isMineru
        ? "MinerU 正在后台自动抠图，你可以先修改题干/选项文字；完成后会自动刷新："
        : "配图正在后台筛选与绑定，你可以先修改题干/选项文字；也可直接接管："));
      const actions = el("span", "figure-job-actions");
      actions.append(
        button("刷新题卡", "small", () => { void refreshPendingFigureCard(); }, "立即查看后台配图结果；完成后通常会自动刷新"),
        button("手动框图", "small", () => openFigureEditor(q), "取消后台任务并手动框选配图"),
        button("确认无图", "small", () => confirmNoFigure(q), "确认本题确实无图并解除等待")
      );
      box.append(actions);
      return box;
    }
    if (figureJobFailed(q)) {
      const job = figureJob(q);
      const box = el("div", "figure-job-notice is-failed");
      box.append(el("span", "figure-job-text", `后台配图失败：${job?.error || "请重试或手动框图"}`));
      const actions = el("span", "figure-job-actions");
      actions.append(
        button("重试配图", "small primary", () => { void retryFigureJob(q); }),
        button("手动框图", "small", () => openFigureEditor(q)),
        button("确认无图", "small", () => confirmNoFigure(q))
      );
      box.append(actions);
      return box;
    }
    return null;
  }

  function inkAuditPanel(q) {
    const excluded = excludedInkEntries(q);
    if (!excluded.length) return null;
    const details = el("details", "ink-audit-details");
    const checked = figureReview(q)?.ink_audit?.classifier === "intake_double_check_v1";
    const summary = el("summary", "ink-audit-summary", checked
      ? `已排除 ${excluded.length} 张非配图 · 查看/恢复`
      : `已自动过滤 ${excluded.length} 张疑似手写候选 · 查看/恢复`);
    const list = el("ul", "ink-audit-list");
    excluded.forEach((entry) => {
      const row = el("li", "ink-audit-item");
      const label = entry.label ? `候选图 #${entry.label}` : "候选图";
      const note = checked ? "（两次核对均未发现印刷配图）" : entry.slot_proposed === "stem" ? "（识读曾认领为题干，两次确认为纯手写）" : "（两次确认为纯手写）";
      row.append(
        el("span", "ink-audit-label", `${label} ${note}`),
        button("恢复为配图", "small", () => { void restoreInkFigure(q, entry.candidate_key); },
          "若原卷确实印了这张图，点此恢复到本题配图"),
      );
      list.append(row);
    });
    details.append(summary, list);
    return details;
  }

  // The type picker beside the number already asks for the type (and the button below it).
  const TYPE_REMINDER = /^题型没读出来/;

  const BATCH_SPLIT_FLAG_PREFIXES = [
    "自动拆分，请核对",
    "原题卡范围按 MinerU 版面切到本题",
    "没有印刷题号，已按截图版面分成",
  ];

  function isBatchSplitFlag(text) {
    return BATCH_SPLIT_FLAG_PREFIXES.some((prefix) => String(text || "").startsWith(prefix));
  }

  function aiReadLooksComplete(q) {
    if (!q || q.body_mode === "source_image" || q.ocr_pending) return false;
    if (["waiting", "reading", "red"].includes(String(q.state || ""))) return false;
    if (String(q.error || "").trim()) return false;
    if (!String(q.stem || "").trim()) return false;
    const type = String(q.question_type || "");
    if (["single_choice", "multiple_choice"].includes(type) && !Object.keys(q.options || {}).length) return false;
    const recheckOk = q.doubt_recheck
      && ["confirmed", "corrected"].includes(String(q.doubt_recheck.status || ""));
    if (q.edited || q.text_source === "human" || recheckOk) return true;
    const read = q.reads && typeof q.reads === "object" ? q.reads.a : null;
    return Boolean(read && typeof read === "object" && !read.error && !read.unreadable);
  }

  function mineruWitness(q) {
    const record = q?.reads?.c;
    if (!record || typeof record !== "object" || !String(record.witness || "").trim()) {
      return { state: "missing", count: 0 };
    }
    const objections = Array.isArray(record.objections) ? record.objections : [];
    if (objections.length) return { state: "diff", count: objections.length };
    if (record.agrees === true) return { state: "agree", count: 0 };
    if (record.agrees === false) return { state: "diff", count: 0 };
    return { state: "unknown", count: 0 };
  }

  function needsDoubt(q) {
    if (!q) return false;
    if (typeof isHumanApproved === "function" && isHumanApproved(q)) return false;
    const recheck = q.doubt_recheck && typeof q.doubt_recheck === "object" ? q.doubt_recheck : null;
    if (
      recheck
      && ["queued", "running", "diff", "incomplete", "failed", "cancelled"].includes(String(recheck.status || ""))
    ) {
      return true;
    }
    if (!aiReadLooksComplete(q)) return true;
    if (String(q.error || "").trim()) return true;
    const recheckOk = recheck && ["confirmed", "corrected"].includes(String(recheck.status || ""));
    const read = q.reads && typeof q.reads === "object" ? q.reads.a : null;
    if (!recheckOk && read && typeof read === "object" && read.error) return true;
    if (typeof figureBlocksApproval === "function" && figureBlocksApproval(q)) return true;
    if (typeof typeBlocksApproval === "function" && typeBlocksApproval(q)) return true;
    const flags = Array.isArray(q.flags) ? q.flags : [];
    if (flags.some((flag) => /未取得 MinerU|没有拿到 MinerU|没有印刷题号，已按截图版面/.test(String(flag)))) return true;
    return mineruWitness(q).state === "diff";
  }

  function splitBatchWarningCount() {
    return (state.questions || []).filter((q) => {
      if (!q || (isApproved(q) && q.approved_by !== "ai") || aiReadLooksComplete(q)) return false;
      return (q.flags || []).some((flag) => isBatchSplitFlag(flag));
    }).length;
  }

  function questionFlags(q, { inViewer = false } = {}) {
    const review = figureReview(q);
    const batchSplitCount = typeof splitBatchWarningCount === "function" ? splitBatchWarningCount() : 0;
    return (q.flags || []).filter((flag) => {
      const text = String(flag || "");
      if (
        typeof isBatchSplitFlag === "function"
        && typeof aiReadLooksComplete === "function"
        && isBatchSplitFlag(text)
        && aiReadLooksComplete(q)
      ) {
        return false;
      }
      if (!inViewer && batchSplitCount > 0 && typeof isBatchSplitFlag === "function" && isBatchSplitFlag(text)) {
        return false;
      }
      if (q.parallel_figure_pending && /后台抠图/.test(text)) return false;
      if (/^只有一次识读成功（另一次：/.test(text)) return false;
      if (/^AI 看到的题号是 .+，请确认$/.test(text)) return false;
      if (/^这张卡的范围里还印着第 .+ 题的题号，卡上只有这一道/.test(text)) return false;
      if (/^按章节结构重新提取，.*原审核记录保留在旧版本中/.test(text)) return false;
      if (/^文字是本次候选，/.test(text)) return false;
      if (TYPE_REMINDER.test(text) && typeBlocksApproval(q)) return false;
      if (!review) return true;
      if (flag === review.reason) return false;
      // The figure panel above the text already says this, with the buttons to settle it.
      return !(FIGURE_REVIEW_BLOCKS.has(review.status)
        && /还没有配图|原卷可能有图没有被找到|选项是图|没有发现图像提示词/.test(text));
    });
  }

  function pendingFigureFlagItem(q) {
    if (figureJobPending(q) && figureJob(q)?.kind === "mineru_followup") return null;
    const text = (q.flags || []).find((flag) => /后台抠图/.test(String(flag)));
    if (!text) return null;
    const item = el("li", "flag-pending");
    item.append(document.createTextNode(String(text)), document.createTextNode(" "));
    item.append(button("刷新题卡", "small", () => { void refreshPendingFigureCard(); },
      "立即查看 MinerU 已经抠好的配图；完成后通常会自动刷新"));
    return item;
  }

  async function refreshPendingFigureCard() {
    const refreshed = await refreshPaper();
    if (!refreshed) return refreshed;
    const mineruWaiting = parallelFigurePending()
      || (state.questions || []).some((q) => figureJobPending(q) && figureJob(q)?.kind === "mineru_followup");
    if (mineruWaiting) {
      toast("MinerU 还在后台抠图，完成后会自动刷新到题卡上");
    } else if (anyFigureJobPending()) {
      toast("配图还在后台处理中，完成后会自动刷新到题卡上");
    }
    return refreshed;
  }

  function flagsNode(q, { inViewer = false } = {}) {
    const difference = reviewDiff(q);
    const flags = questionFlags(q, { inViewer }).map((flag) => {
      const text = String(flag);
      if (text.startsWith("没有拿到 MinerU 的单题切分，")) {
        return "未取得 MinerU 单题范围，无法生成原卷文字差分。原题卡暂用整张截图，请点“调整范围”框出本题";
      }
      if (/^两次识读一致，但 MinerU/.test(text)) {
        return text.replace(/^两次识读一致，但 MinerU 在这里读法不同，再看一次也不能确定：/,
          "AI 识读与 MinerU 原始文字有差异，请对照原卷：");
      }
      if (/^第三次识读裁决后/.test(text)) {
        return text.replace(/^第三次识读裁决后，MinerU 在这里读法仍不同，再看一次也不能确定：/,
          "AI 识读与 MinerU 原始文字有差异，请对照原卷：");
      }
      if (!/^两次识读不一致/.test(text)) return flag;
      if (difference.hasVisibleMarks) return "识读结果有差异；请核对题面中标黄的位置";
      if (difference.observedOnly.length) return "识读结果有差异；另一份识读记录可在下方查看";
      // 1.26.33：「更多」里的「查看识读记录」撤了，这里不能再指向那个已经不在的门。
      return "识读记录中曾有出入，现用的是定下来的那一版；请对照原卷确认。";
    });
    // 同一句失败原本出现在两处：题卡上的这串提示，和原图下面“AI 识读结果”
    // 面板里的那句。识读失败只由那个面板负责，这里不再重复。
    const suggested = q.body_mode === "source_image" && q.ocr_suggestion
      && Object.keys(q.ocr_suggestion).length ? q.ocr_suggestion.error : "";
    const owned = suggested && suggested === q.error ? q.error : "";
    const pendingFigure = q.parallel_figure_pending ? pendingFigureFlagItem(q) : null;
    if (!flags.length && !pendingFigure && (!q.error || owned)) return null;
    const list = el("ul", "flags");
    if (pendingFigure) list.append(pendingFigure);
    if (q.error && !owned) list.append(el("li", "", q.error));
    flags.forEach((flag) => list.append(flagItem(flag, q, { inViewer })));
    return list;
  }

  // 识读没跑起来的原因是密钥没配，不是这张题有问题。所以这里说清是哪一家
  // 服务、原图还在，并给一个直接打开本机 API 配置窗口的入口；原图审核流程不变。
  function readerConfigEntry(suggestion) {
    const service = String(suggestion.error_service_label || "").trim();
    const box = el("div", "reading-suggestion-actions");
    box.append(el("p", "hint", `${service ? `“${service}”` : "看图读题服务"}还没有 API Key，所以这次识读没有发出请求。`
      + "原卷、已切好的题目和人工改过的内容都保留着：配好密钥后可以直接重新识读，"
      + "也可以先对照原图审核或编辑，不影响这一份资料。"));
    box.append(button("配置 API", "small primary", () => openCredentialSettings(),
      "在本机填写这家的 API Key；填好后回到题卡点“重新 AI 识读”即可"));
    return box;
  }

  // “…当销售【单】价为1…（MinerU：定）”: the disputed characters stand out.
  // 1.10.2: the spots of “MinerU 读法不同” are numbered ①② like their boxes on the crop.
  const SPOT_FLAG = /^((?:AI 识读与 MinerU 原始文字有差异|两次识读一致|第三次识读裁决后)[^：]*：)([\s\S]*)$/;

  function flagItem(flag, q = null, { inViewer = false } = {}) {
    const canFixType = Boolean(q && (q.state === "green" || q.state === "yellow"));
    const parsedType = canFixType ? window.QBEditorHelpers?.parseTypeFlag?.(flag) : null;
    if (parsedType) {
      const item = el("li", "flag-type-action");
      const currentCode = q.question_type || "unknown";
      const currentLabel = TYPE_NAMES[currentCode] || currentCode;
      const suggestion = questionTypeSuggestion(q);
      const targetCode = parsedType.kind === "section_conflict"
        ? parsedType.expectedType
        : (suggestion?.type && suggestion.type !== currentCode ? suggestion.type : "free_response");
      const targetLabel = TYPE_NAMES[targetCode] || "解答题";
      const headline = parsedType.kind === "fill_no_slot"
        ? "题型标成填空题，但题干里没有可填的空格"
        : `卷面的大题标题写着这一段是${parsedType.expectedLabel}，卡上却是${parsedType.currentLabel}`;

      const copy = el("span", "flag-type-copy", headline);
      const actions = el("div", "flag-type-buttons");

      if (targetCode !== currentCode) {
        const fixBtn = el("button", "flag-type-btn is-primary");
        fixBtn.type = "button";
        fixBtn.dataset.qtype = targetCode;
        fixBtn.title = `一键将第 ${q.number} 题改为${targetLabel}并消除此提醒`;
        const svg = questionTypeIcon(targetCode);
        if (svg) fixBtn.append(svg);
        fixBtn.append(el("span", "", `改为${targetLabel}`));
        fixBtn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void setQuestionType(q, targetCode, { keepViewer: inViewer });
        });
        actions.append(fixBtn);
      }

      if (currentCode && currentCode !== "unknown") {
        const keepLabel = parsedType.kind === "fill_no_slot" ? `仍是${currentLabel}` : `保持${currentLabel}`;
        const keepBtn = el("button", "flag-type-btn is-quiet");
        keepBtn.type = "button";
        keepBtn.title = `对照原卷确认就是${currentLabel}，消除此提醒`;
        keepBtn.textContent = keepLabel;
        keepBtn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void setQuestionType(q, currentCode, { confirm: true, keepViewer: inViewer });
        });
        actions.append(keepBtn);
      }

      const moreBtn = el("button", "flag-type-btn is-more");
      moreBtn.type = "button";
      moreBtn.setAttribute("aria-haspopup", "listbox");
      moreBtn.setAttribute("aria-expanded", "false");
      moreBtn.title = "选择其他题型（快捷键 T）";
      moreBtn.append(el("span", "", "其他题型"));
      const caret = icon("chevron");
      caret.classList.add("qtype-caret");
      moreBtn.append(caret);
      moreBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openTypePopover(moreBtn, q, { inViewer, focusOption: true });
      });
      actions.append(moreBtn);

      item.append(copy, actions);
      return item;
    }

    const item = el("li");
    const appendMarked = (text) => String(text).split(/(【[^】]{1,40}】)/).forEach((part) => {
      if (!part) return;
      if (/^【[^】]+】$/.test(part)) item.append(el("mark", "flag-spot", part.slice(1, -1)));
      else item.append(document.createTextNode(part));
    });
    const spotFlag = SPOT_FLAG.exec(String(flag));
    if (!spotFlag) { appendMarked(flag); return item; }
    item.append(document.createTextNode(spotFlag[1]));
    spotFlag[2].split("；").forEach((piece, index) => {
      if (index) item.append(document.createTextNode("；"));
      item.append(el("span", "flag-spot-number", spotNumber(index + 1)));
      appendMarked(piece);
    });
    const adoptable = q && !state.editing?.has(q.id)
      ? (window.QBEditorHelpers?.adoptableCheckSpots?.(q) || [])
      : [];
    if (adoptable.length) {
      const actions = el("div", "flag-spot-actions");
      const summaryLabel = window.QBEditorHelpers.formatAdoptSpotSummary(adoptable);
      const primaryBtn = el("button", "flag-spot-btn is-primary", summaryLabel);
      primaryBtn.type = "button";
      primaryBtn.title = adoptable.length === 1
        ? `手动将该处改为「${adoptable[0].mineru}」（不会自动通过，请继续核对原卷）`
        : "手动将以上可定位分歧全部改为 MinerU 符号（不会自动通过，请继续核对原卷）";
      primaryBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void adoptCheckSpots(q, adoptable.map((spot) => spot.n), { keepViewer: inViewer, trigger: primaryBtn });
      });
      actions.append(primaryBtn);
      if (adoptable.length > 1) {
        adoptable.forEach((spot) => {
          const singleBtn = el("button", "flag-spot-btn", `${spotNumber(spot.n)}→${spot.mineru}`);
          singleBtn.type = "button";
          singleBtn.title = `仅将第 ${spot.n} 处由「${spot.reading}」改为「${spot.mineru}」（保留其余分歧）`;
          singleBtn.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            void adoptCheckSpots(q, [spot.n], { keepViewer: inViewer, trigger: singleBtn });
          });
          actions.append(singleBtn);
        });
      }
      item.append(actions);
    }
    return item;
  }

  /**
   * 由人工点击后采纳指定编号的 MinerU 符号建议，保存草稿但绝不自动通过。
   */
  async function adoptCheckSpots(q, spotNumbers, { keepViewer = false, trigger = null } = {}) {
    if (!q || !Array.isArray(spotNumbers) || !spotNumbers.length) return;
    const container = trigger?.closest?.(".flag-spot-actions");
    const buttons = container ? Array.from(container.querySelectorAll("button")) : (trigger ? [trigger] : []);
    buttons.forEach((node) => { node.disabled = true; });
    try {
      const data = await api(`/api/questions/${q.id}/adopt-spots`, {
        method: "POST",
        body: { spots: spotNumbers, revision: q.content_revision },
      });
      applyQuestion(data);
      const viewerOpen = $("viewerDialog").open && viewer.id === q.id;
      if (viewerOpen) renderViewer();
      const updated = data?.question || questionById(q.id) || q;
      const remaining = Array.isArray(updated.check_spots) ? updated.check_spots.length : 0;
      if (remaining > 0) {
        toast(`第 ${q.number} 题已采纳 ${spotNumbers.length} 处 MinerU 符号，还剩 ${remaining} 处待核对`, "success");
      } else {
        toast(`第 ${q.number} 题已采纳 MinerU 符号；核对无误后可按 Enter 通过`, "success");
      }
      if (keepViewer && viewerOpen) {
        $("viewerSource")?.focus({ preventScroll: true });
      } else {
        setCurrent(q.id, { focus: true });
      }
    } catch (error) {
      buttons.forEach((node) => { node.disabled = false; });
      toast(error.message, "error");
    }
  }

  function stateChip(q) {
    if (q.body_mode === "source_image" && q.ocr_pending) return el("span", "chip yellow", "原图保留 · 正在识读");
    if (q.body_mode === "source_image" && !isApproved(q)) return el("span", "chip yellow", "原图题 · 待核对");
    if (figureJobPending(q)) return el("span", "chip yellow", "配图处理中…");
    if (figureJobFailed(q)) {
      const chip = el("span", "chip red", "配图失败");
      chip.title = figureJob(q)?.error || "后台配图处理失败";
      return chip;
    }
    const review = figureReview(q);
    if (review?.status === "blocked_missing") return el("span", "chip yellow", "可能漏图 · 待处理");
    if (review?.status === "conflict") return el("span", "chip yellow", "配图冲突 · 待确认");
    if (approvalNeedsReview(q) && !typeBlocksApproval(q)) return el("span", "chip yellow", "内容已变 · 需重新审核");
    if (isAiApproved(q)) {
      const chip = el("span", "chip ai-approved", `${agentLabel(q)} 已通过 · 待你核对`);
      chip.title = "AI 助手对照原卷后打的勾，可以入库，题库里会标着“AI 审核”。你核对无误就点题号左边的方框确认。";
      return chip;
    }
    if (isApproved(q)) return el("span", "chip approved", "已标记通过");
    if (q.text_source === "single" && ["green", "yellow"].includes(q.state)) {
      return el("span", "chip waiting", "待核对");
    }
    if (q.state === "green") {
      return el("span", "chip green", q.text_source === "human" ? "已修改 · 待核对" : "待核对");
    }
    if (q.state === "yellow") return el("span", "chip yellow", "需核对原卷");
    if (q.state === "red") return el("span", "chip red", "识读失败");
    return el("span", "chip waiting", q.state === "reading" ? "AI 读题中…" : "等待识读");
  }

  const reviewDiffCache = new WeakMap();

  function reviewDiff(q) {
    if (!q || typeof q !== "object") return QBReviewDiff.analyze(q, R);
    if (!reviewDiffCache.has(q)) reviewDiffCache.set(q, QBReviewDiff.analyze(q, R));
    return reviewDiffCache.get(q);
  }

  function diffMarks(q) {
    // 当前稿有实际字符时标黄；只存在于另一读法的文字由独立提示完整展示。
    return reviewDiff(q).marks;
  }

  function shortDifferenceText(value, limit = 180) {
    const compact = String(value || "").replace(/\s+/g, " ").trim();
    return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
  }

  function disagreementPanel(q) {
    const difference = reviewDiff(q);
    if (!difference.observedOnly.length) return null;
    const panel = el("details", "reading-difference");
    const fields = [...new Set(difference.observedOnly.map((item) => item.fieldName))];
    panel.append(el("summary", "reading-difference-title", `其他读法还有不同内容 · ${fields.join("、")}（展开查看）`));
    const list = el("ul", "reading-difference-list");
    difference.observedOnly.forEach((item) => {
      const row = el("li");
      const text = el("span", "reading-difference-text");
      let before = item.before || "";
      let after = item.after || "";
      let extra = shortDifferenceText(item.text);
      // Inside a formula: typeset the extra part instead of showing “$ … $” source.
      if (((before.match(/\$/g) || []).length % 2) === 1) {
        extra = `$${extra}$`;
        before = before.replace(/\$\s*$/, "");
        after = after.replace(/^\s*\$/, "");
      }
      if (before) text.append(el("span", "reading-difference-context", `…${before}`));
      const mark = el("mark", "reading-difference-extra");
      R.renderTypeset(mark, extra);
      text.append(mark);
      if (after) text.append(el("span", "reading-difference-context", `${after}…`));
      row.append(el("span", "reading-difference-source", `${item.readerName} · ${item.fieldName}`), text);
      list.append(row);
    });
    const show = button("查看识读记录", "small", () => toggleReadsNear(panel, q));
    panel.append(list, show);
    return panel;
  }

  const similarityDetailCache = new Map();
  let similarityDialogToken = 0;

  function similarityFormatDate(raw) {
    if (!raw) return "";
    const text = String(raw);
    const matched = text.match(/^(\d{4}-\d{2}-\d{2})/);
    if (matched) return matched[1];
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return "";
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, "0");
    const d = String(parsed.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function similarityExtractNumbers(text) {
    return String(text || "").match(/(?<![A-Za-z_])\d+(?:\.\d+)?(?![A-Za-z_])/g) || [];
  }

  function similarityComputeDiff(leftContent, rightContent) {
    const leftMarks = {};
    const rightMarks = {};
    let hasSubstantive = false;

    const compareField = (fieldKey, leftVal, rightVal) => {
      const l = String(leftVal || "").trim();
      const r = String(rightVal || "").trim();
      if (!l && !r) return;
      const cmp = R.compareTexts(l, r);
      if (cmp.level === "content") {
        hasSubstantive = true;
        if (cmp.current.length) leftMarks[fieldKey] = cmp.current;
        if (cmp.observed.length) rightMarks[fieldKey] = cmp.observed;
      }
    };

    compareField("stem", leftContent?.stem, rightContent?.stem);
    const leftOpts = leftContent?.options || {};
    const rightOpts = rightContent?.options || {};
    OPTION_KEYS.forEach((key) => {
      compareField(key, leftOpts[key], rightOpts[key]);
    });

    const leftTextAll = [
      String(leftContent?.stem || ""),
      ...OPTION_KEYS.map((k) => String(leftOpts[k] || "")),
    ].join(" ");
    const rightTextAll = [
      String(rightContent?.stem || ""),
      ...OPTION_KEYS.map((k) => String(rightOpts[k] || "")),
    ].join(" ");
    const leftNums = similarityExtractNumbers(leftTextAll);
    const rightNums = similarityExtractNumbers(rightTextAll);

    // 计算两侧出现频次不同的数字，用于直观展示变式题关键数值变化
    const countMap = (list) => {
      const map = new Map();
      list.forEach((num) => map.set(num, (map.get(num) || 0) + 1));
      return map;
    };
    const lMap = countMap(leftNums);
    const rMap = countMap(rightNums);
    const onlyLeft = [];
    const onlyRight = [];
    lMap.forEach((cnt, num) => {
      const diff = cnt - (rMap.get(num) || 0);
      for (let i = 0; i < diff; i += 1) onlyLeft.push(num);
    });
    rMap.forEach((cnt, num) => {
      const diff = cnt - (lMap.get(num) || 0);
      for (let i = 0; i < diff; i += 1) onlyRight.push(num);
    });

    let summary = "两题题干与数值一致";
    if (onlyLeft.length || onlyRight.length) {
      const leftLabel = onlyLeft.length ? onlyLeft.slice(0, 6).join("、") : "无";
      const rightLabel = onlyRight.length ? onlyRight.slice(0, 6).join("、") : "无";
      summary = `关键数值差异：当前待审 ${leftLabel} ↔ 题库原题 ${rightLabel}`;
    } else if (hasSubstantive) {
      summary = "题干表述有局部差异（已标黄），请对照原卷确认是否为变式或识读误差";
    }

    return { leftMarks, rightMarks, hasSubstantive, summary };
  }

  function similarityMatchLocator(match) {
    const parts = [`《${match?.source_filename || "题库原题"}》`];
    if (match?.page) parts.push(`第 ${match.page} 页`);
    if (match?.number) parts.push(`第 ${match.number} 题`);
    else if (match?.short_id) parts.push(match.short_id);
    return parts.join(" · ");
  }

  function similarityValidRegions(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(
      (item) =>
        item &&
        typeof item === "object" &&
        Number.isInteger(item.page_idx) &&
        item.page_idx >= 0 &&
        Array.isArray(item.bbox) &&
        item.bbox.length === 4 &&
        item.bbox.every((val) => Number.isFinite(Number(val)))
    ).map((item) => ({
      page_idx: item.page_idx,
      bbox: item.bbox.map(Number),
      type: item.type || "text",
      slot: item.slot || "",
    }));
  }

  function similarityBuildSources(match, detail) {
    const pub = detail?.publication || null;
    const pubId = String(pub?.id || match?.publication_id || "");
    const sources = [];
    const primaryRegions = similarityValidRegions(pub?.content?.sources);
    const primaryFigures = similarityValidRegions(pub?.content?.figures);
    const qImgs = Array.isArray(pub?.content?.question_images) ? pub.content.question_images : [];
    const firstQImgUrl = qImgs[0]?.url || (qImgs[0]?.file && pubId ? `/api/library/${encodeURIComponent(pubId)}/question-images/${encodeURIComponent(qImgs[0].file)}` : "");
    const primaryPageIdx = Number.isInteger(match?.page_idx) && match.page_idx >= 0
      ? match.page_idx
      : (primaryRegions.length ? Math.min(...primaryRegions.map((r) => r.page_idx)) : 0);
    sources.push({
      label: "原题出处",
      paperId: String(pub?.document_id || match?.document_id || ""),
      draftId: pub?.draft_id ?? match?.draft_id ?? null,
      sourceFilename: String(pub?.source_filename || match?.source_filename || "题库原题"),
      number: pub?.number ?? match?.number ?? null,
      pageIdx: primaryPageIdx,
      regions: primaryRegions,
      figures: primaryFigures,
      fallbackCropUrl: firstQImgUrl || (pubId ? `/api/library/${encodeURIComponent(pubId)}/crop` : ""),
    });
    const evidences = Array.isArray(pub?.evidence_sources) ? pub.evidence_sources : [];
    evidences.forEach((ev, idx) => {
      if (!ev || typeof ev !== "object") return;
      const evRegions = similarityValidRegions(ev.regions);
      const evFigures = similarityValidRegions(ev.figures);
      const evPageIdx = Number.isInteger(ev.page_idx) && ev.page_idx >= 0
        ? ev.page_idx
        : (evRegions.length ? Math.min(...evRegions.map((r) => r.page_idx)) : 0);
      sources.push({
        label: `归档证据 ${idx + 1}`,
        paperId: String(ev.paper_id || ""),
        draftId: ev.question_id ?? null,
        sourceFilename: String(ev.source_filename || `证据 ${idx + 1}`),
        number: ev.number ?? null,
        pageIdx: evPageIdx,
        regions: evRegions,
        figures: evFigures,
        fallbackCropUrl: String(ev.crop_url || ""),
      });
    });
    return sources;
  }

  const simSourceState = {
    token: 0,
    bound: false,
    pubId: "",
    match: null,
    detail: null,
    sources: [],
    activeSourceIdx: 0,
    mode: "question",
    pageIdx: 0,
    questionPageIdx: 0,
    pageList: [],
    zoom: 1,
    showingFallbackCrop: false,
    compareQuestion: null,
    comparing: false,
  };

  function simSourceRenderComparePane() {
    const toggleBtn = $("similaritySourceCompareToggle");
    const pane = $("similaritySourceComparePane");
    const q = simSourceState.compareQuestion;
    const hasCompare = Boolean(q && Array.isArray(q.regions) && q.regions.length);
    if (toggleBtn) {
      toggleBtn.hidden = !hasCompare;
      toggleBtn.setAttribute("aria-pressed", String(Boolean(hasCompare && simSourceState.comparing)));
    }
    if (!pane) return;
    pane.replaceChildren();
    if (!hasCompare || !simSourceState.comparing) {
      pane.hidden = true;
      return;
    }
    pane.hidden = false;
    pane.append(el("div", "similarity-source-compare-title", `当前待审第 ${q.number} 题 · 原卷裁片`));
    pane.append(cropView(q.regions, { figures: q.figures || [], capToNatural: true, questionId: q.id }));
  }

  function pendingSimilarityQuestions() {
    return state.questions.filter(
      (item) => !isDone(item) && Array.isArray(item?.similarity_matches) && item.similarity_matches.length > 0
    );
  }

  function syncSimilarityBatchToggle() {
    const btn = $("similarityBatchToggle");
    if (!btn) return;
    const list = pendingSimilarityQuestions();
    if (list.length >= 2) {
      btn.hidden = false;
      btn.textContent = `相似题汇总 (${list.length})`;
    } else {
      btn.hidden = true;
    }
  }

  function simSourceCurrentSource() {
    return simSourceState.sources[simSourceState.activeSourceIdx] || null;
  }

  function simSourceSetStatus(text) {
    const statusEl = $("similaritySourceStatus");
    if (!statusEl) return;
    if (text) {
      statusEl.textContent = text;
      statusEl.hidden = false;
    } else {
      statusEl.textContent = "";
      statusEl.hidden = true;
    }
  }

  function simSourceSyncControls() {
    const modeQ = $("similaritySourceModeQuestion");
    const modeP = $("similaritySourceModePage");
    const prevBtn = $("similaritySourcePrevPage");
    const nextBtn = $("similaritySourceNextPage");
    const pageInput = $("similaritySourcePageInput");
    const pageTotal = $("similaritySourcePageTotal");
    const backBtn = $("similaritySourceBackToQuestion");
    const zoomLevel = $("similaritySourceZoomLevel");
    const zoomOut = $("similaritySourceZoomOut");
    const zoomIn = $("similaritySourceZoomIn");
    const zoomFit = $("similaritySourceZoomFit");
    const src = simSourceCurrentSource();
    const hasPaper = Boolean(src?.paperId);
    const hasRegionsOnPage = Boolean(src?.regions?.some((r) => r.page_idx === simSourceState.pageIdx));
    const list = simSourceState.pageList;
    const pos = list.indexOf(simSourceState.pageIdx);

    if (modeQ) {
      modeQ.setAttribute("aria-pressed", String(simSourceState.mode === "question"));
      modeQ.disabled = !hasPaper || !hasRegionsOnPage;
    }
    if (modeP) {
      modeP.setAttribute("aria-pressed", String(simSourceState.mode === "page"));
      modeP.disabled = !hasPaper;
    }
    if (pageInput) {
      pageInput.value = String(simSourceState.pageIdx + 1);
      pageInput.disabled = !hasPaper || !list.length;
    }
    if (pageTotal) {
      pageTotal.textContent = list.length ? `/ 共 ${list.length} 页` : "/ 共 ? 页";
    }
    if (prevBtn) prevBtn.disabled = !hasPaper || !list.length || pos <= 0;
    if (nextBtn) nextBtn.disabled = !hasPaper || !list.length || pos < 0 || pos >= list.length - 1;
    if (backBtn) backBtn.hidden = !hasPaper || simSourceState.pageIdx === simSourceState.questionPageIdx;
    if (zoomLevel) zoomLevel.textContent = `${Math.round(simSourceState.zoom * 100)}%`;
    if (zoomOut) zoomOut.disabled = simSourceState.zoom <= 0.5;
    if (zoomIn) zoomIn.disabled = simSourceState.zoom >= 3.0;
    if (zoomFit) zoomFit.disabled = false;
  }

  function simSourceApplyZoom() {
    const canvas = $("similaritySourceCanvas");
    if (canvas) canvas.style.width = `${Math.round(simSourceState.zoom * 100)}%`;
    simSourceSyncControls();
  }

  function simSourceRenderTabs() {
    const tabsEl = $("similaritySourceTabs");
    if (!tabsEl) return;
    tabsEl.replaceChildren();
    if (simSourceState.sources.length <= 1) {
      tabsEl.hidden = true;
      return;
    }
    tabsEl.hidden = false;
    simSourceState.sources.forEach((src, idx) => {
      const active = idx === simSourceState.activeSourceIdx;
      const btn = el("button", `similarity-source-tab${active ? " is-active" : ""}`, `${src.label} · ${src.sourceFilename}`);
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (idx === simSourceState.activeSourceIdx) return;
        simSourceState.activeSourceIdx = idx;
        simSourceState.pageIdx = src.pageIdx;
        simSourceState.questionPageIdx = src.pageIdx;
        simSourceState.mode = src.regions.length ? "question" : "page";
        simSourceState.pageList = [];
        simSourceState.zoom = 1;
        simSourceState.showingFallbackCrop = false;
        simSourceRenderTabs();
        void simSourceLoadPageList();
        simSourceRender();
      });
      tabsEl.append(btn);
    });
  }

  async function simSourceLoadPageList() {
    const token = simSourceState.token;
    const src = simSourceCurrentSource();
    if (!src?.paperId) {
      simSourceState.pageList = [];
      simSourceSyncControls();
      return;
    }
    const targetPaperId = src.paperId;
    try {
      const data = await api(`/api/documents/${encodeURIComponent(targetPaperId)}/pages`);
      if (token !== simSourceState.token || simSourceCurrentSource()?.paperId !== targetPaperId) return;
      simSourceState.pageList = Array.isArray(data?.pages) ? data.pages.filter((p) => Number.isInteger(p) && p >= 0) : [];
    } catch {
      if (token !== simSourceState.token) return;
      simSourceState.pageList = [];
    }
    simSourceSyncControls();
  }

  function simSourceRenderFallbackCrop(canvas, src, message) {
    canvas.replaceChildren();
    if (!src?.fallbackCropUrl) {
      canvas.append(el("div", "similarity-source-empty", message || "原卷扫描页暂不可用，请检查本机原卷文件是否仍在。"));
      simSourceSetStatus("");
      simSourceSyncControls();
      return;
    }
    simSourceState.showingFallbackCrop = true;
    const frame = el("figure", "similarity-source-page");
    const surface = el("div", "similarity-source-surface");
    const img = el("img");
    img.alt = "题库原题归档裁片";
    img.draggable = false;
    img.src = src.fallbackCropUrl;
    img.addEventListener("error", () => {
      if (!surface.isConnected) return;
      canvas.replaceChildren(el("div", "similarity-source-empty", "原卷扫描页与归档裁片均暂不可用，请检查本机文件或打开原卷录题页。"));
      simSourceSetStatus("");
    }, { once: true });
    surface.append(img);
    frame.append(surface, el("figcaption", "similarity-source-caption", `${src.sourceFilename} · 归档裁片`));
    canvas.append(frame);
    simSourceSetStatus(message || "原卷扫描页暂不可用，已自动切换为归档高清裁片。");
    simSourceApplyZoom();
  }

  function simSourceRender() {
    const canvas = $("similaritySourceCanvas");
    const viewport = $("similaritySourceViewport");
    const titleEl = $("similaritySourceTitle");
    const metaEl = $("similaritySourceMeta");
    const reviewLink = $("similaritySourceOpenReview");
    const eagleLink = $("similaritySourceOpenEagle");
    if (!canvas) return;

    const src = simSourceCurrentSource();
    const pub = simSourceState.detail?.publication || null;
    const shortId = pub?.short_id || simSourceState.match?.short_id || "";
    if (titleEl) titleEl.textContent = `题库原题 ${shortId} · 查看原卷`.trim();

    if (metaEl) {
      const parts = [];
      if (src?.sourceFilename) parts.push(`《${src.sourceFilename}》`);
      if (src) parts.push(`第 ${simSourceState.pageIdx + 1} 页`);
      if (src?.number) parts.push(`第 ${src.number} 题`);
      const origin = String(pub?.origin || simSourceState.match?.origin || "").trim();
      if (origin) parts.push(`题源：${origin}`);
      metaEl.textContent = parts.join(" · ");
    }

    if (reviewLink) {
      if (src?.paperId) {
        reviewLink.href = `/?document=${encodeURIComponent(src.paperId)}${src.draftId ? `&draft=${encodeURIComponent(src.draftId)}` : ""}`;
        reviewLink.hidden = false;
      } else {
        reviewLink.hidden = true;
      }
    }
    if (eagleLink) {
      if (simSourceState.pubId) {
        eagleLink.href = `/eagle?q=${encodeURIComponent(simSourceState.pubId)}`;
        eagleLink.hidden = false;
      } else {
        eagleLink.hidden = true;
      }
    }

    canvas.replaceChildren();
    simSourceSetStatus("");
    if (!src || !src.paperId) {
      simSourceRenderFallbackCrop(canvas, src, "该题未关联可定位的原卷文件，已切换为归档裁片。");
      return;
    }

    const page = simSourceState.pageIdx;
    const onPageRegions = src.regions.filter((r) => r.page_idx === page);
    const onPageFigures = src.figures.filter((f) => f.page_idx === page);
    const cropped = simSourceState.mode === "question" && onPageRegions.length > 0;
    const bounds = cropped ? [
      Math.max(0, Math.min(...onPageRegions.map((r) => r.bbox[0])) - 8),
      Math.max(0, Math.min(...onPageRegions.map((r) => r.bbox[1])) - 8),
      Math.min(1000, Math.max(...onPageRegions.map((r) => r.bbox[2])) + 8),
      Math.min(1000, Math.max(...onPageRegions.map((r) => r.bbox[3])) + 8),
    ] : [0, 0, 1000, 1000];
    const [x0, y0, x1, y1] = bounds;
    const rw = Math.max(1, x1 - x0);
    const rh = Math.max(1, y1 - y0);

    const frame = el("figure", "similarity-source-page");
    const surface = el("div", `similarity-source-surface${cropped ? " is-cropped" : ""}`);
    const image = el("img");
    image.alt = `${src.sourceFilename} 第 ${page + 1} 页${cropped ? "本题范围" : ""}`;
    image.draggable = false;
    if (cropped) {
      image.style.width = `${100000 / rw}%`;
      image.style.left = `${(-100 * x0) / rw}%`;
      image.style.top = `${(-100 * y0) / rh}%`;
    }
    image.src = `/api/documents/${encodeURIComponent(src.paperId)}/pages/${page}/preview`;

    const appendBox = (bbox, kindClass) => {
      const node = el("div", `sim-source-box ${kindClass}`);
      node.style.left = `${((bbox[0] - x0) * 100) / rw}%`;
      node.style.top = `${((bbox[1] - y0) * 100) / rh}%`;
      node.style.width = `${((bbox[2] - bbox[0]) * 100) / rw}%`;
      node.style.height = `${((bbox[3] - bbox[1]) * 100) / rh}%`;
      surface.append(node);
    };

    surface.append(image);
    onPageRegions.forEach((region) => appendBox(region.bbox, "is-text"));
    onPageFigures.forEach((figure) => appendBox(figure.bbox, "is-figure"));

    image.addEventListener("load", () => {
      if (!surface.isConnected) return;
      if (cropped && image.naturalWidth > 0 && image.naturalHeight > 0) {
        surface.style.aspectRatio = `${rw * image.naturalWidth} / ${rh * image.naturalHeight}`;
      }
      simSourceApplyZoom();
      if (!cropped) {
        const firstBox = surface.querySelector(".sim-source-box");
        firstBox?.scrollIntoView?.({ block: "center" });
      }
    }, { once: true });

    image.addEventListener("error", () => {
      if (!surface.isConnected) return;
      if (page === src.pageIdx && src.fallbackCropUrl && !simSourceState.showingFallbackCrop) {
        simSourceRenderFallbackCrop(canvas, src, "原卷扫描页暂不可用，已切换为归档高清裁片。");
      } else {
        surface.classList.remove("is-cropped");
        surface.style.aspectRatio = "auto";
        surface.replaceChildren(el("div", "similarity-source-empty", "这页原卷暂时打不开，请检查本机原卷文件是否还在。"));
      }
    }, { once: true });

    frame.append(surface, el("figcaption", "similarity-source-caption", `${src.sourceFilename} · 第 ${page + 1} 页${cropped ? " · 本题范围" : " · 整页位置"}`));
    canvas.append(frame);
    if (viewport) viewport.scrollTo({ top: 0, left: 0 });
    simSourceApplyZoom();
  }

  function bindSimilaritySourceDialogOnce() {
    if (simSourceState.bound) return;
    const dlg = $("similaritySourceDialog");
    if (!dlg) return;
    simSourceState.bound = true;

    $("similaritySourceModeQuestion")?.addEventListener("click", () => {
      simSourceState.mode = "question";
      simSourceState.zoom = 1;
      simSourceRender();
    });
    $("similaritySourceModePage")?.addEventListener("click", () => {
      simSourceState.mode = "page";
      simSourceState.zoom = 1;
      simSourceRender();
    });
    const jumpPage = (targetIdx) => {
      if (!Number.isInteger(targetIdx) || targetIdx < 0) return;
      const list = simSourceState.pageList;
      if (list.length && !list.includes(targetIdx)) return;
      simSourceState.pageIdx = targetIdx;
      simSourceState.showingFallbackCrop = false;
      const src = simSourceCurrentSource();
      if (!src?.regions?.some((r) => r.page_idx === targetIdx)) simSourceState.mode = "page";
      simSourceRender();
    };
    $("similaritySourcePrevPage")?.addEventListener("click", () => {
      const list = simSourceState.pageList;
      const idx = list.indexOf(simSourceState.pageIdx);
      if (idx > 0) jumpPage(list[idx - 1]);
    });
    $("similaritySourceNextPage")?.addEventListener("click", () => {
      const list = simSourceState.pageList;
      const idx = list.indexOf(simSourceState.pageIdx);
      if (idx >= 0 && idx < list.length - 1) jumpPage(list[idx + 1]);
    });
    $("similaritySourcePageInput")?.addEventListener("change", (event) => {
      const raw = Number.parseInt(String(event.target.value || ""), 10);
      if (!Number.isInteger(raw) || raw < 1) {
        simSourceSyncControls();
        return;
      }
      const list = simSourceState.pageList;
      const candidate = raw - 1;
      if (list.length) {
        const clamped = list.includes(candidate)
          ? candidate
          : list[Math.max(0, Math.min(list.length - 1, candidate))];
        jumpPage(clamped);
      } else {
        jumpPage(candidate);
      }
    });
    $("similaritySourceBackToQuestion")?.addEventListener("click", () => {
      const src = simSourceCurrentSource();
      if (!src) return;
      simSourceState.pageIdx = simSourceState.questionPageIdx;
      simSourceState.mode = src.regions.length ? "question" : "page";
      simSourceState.showingFallbackCrop = false;
      simSourceRender();
    });
    const setZoom = (next) => {
      simSourceState.zoom = Math.max(0.5, Math.min(3.0, Math.round(next * 100) / 100));
      simSourceApplyZoom();
    };
    $("similaritySourceZoomOut")?.addEventListener("click", () => setZoom(simSourceState.zoom - 0.25));
    $("similaritySourceZoomIn")?.addEventListener("click", () => setZoom(simSourceState.zoom + 0.25));
    $("similaritySourceZoomFit")?.addEventListener("click", () => setZoom(1));
    $("similaritySourceCompareToggle")?.addEventListener("click", () => {
      if (!simSourceState.compareQuestion) return;
      simSourceState.comparing = !simSourceState.comparing;
      simSourceRenderComparePane();
    });

    const viewport = $("similaritySourceViewport");
    if (viewport) {
      viewport.addEventListener("wheel", (event) => {
        if (!(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        setZoom(simSourceState.zoom + (event.deltaY < 0 ? 0.2 : -0.2));
      }, { passive: false });
      bindCanvasPan(viewport, (event) => event.button === 0, dlg);
    }
    dlg.addEventListener("close", () => {
      simSourceState.token += 1;
      simSourceState.comparing = false;
      simSourceRenderComparePane();
    });
  }

  async function openSimilaritySourceDialog(match, preloadedDetail = null, currentQuestion = null) {
    const dlg = $("similaritySourceDialog");
    if (!dlg || !match) return;
    bindSimilaritySourceDialogOnce();

    const token = ++simSourceState.token;
    const pubId = String(match.publication_id || "");
    simSourceState.pubId = pubId;
    simSourceState.match = match;
    simSourceState.detail = preloadedDetail || (pubId ? similarityDetailCache.get(pubId) || null : null);
    simSourceState.sources = similarityBuildSources(match, simSourceState.detail);
    simSourceState.activeSourceIdx = 0;
    const first = simSourceCurrentSource();
    simSourceState.pageIdx = first ? first.pageIdx : 0;
    simSourceState.questionPageIdx = simSourceState.pageIdx;
    simSourceState.mode = first?.regions?.length ? "question" : "page";
    simSourceState.pageList = [];
    simSourceState.zoom = 1;
    simSourceState.showingFallbackCrop = false;
    simSourceState.compareQuestion = currentQuestion || null;
    simSourceState.comparing = false;

    simSourceRenderComparePane();
    simSourceRenderTabs();
    simSourceRender();
    if (!dlg.open) dlg.showModal();
    void simSourceLoadPageList();

    if (!simSourceState.detail && pubId) {
      try {
        const detail = await api(`/api/library/${encodeURIComponent(pubId)}`);
        if (token !== simSourceState.token || !dlg.open) return;
        similarityDetailCache.set(pubId, detail);
        simSourceState.detail = detail;
        simSourceState.sources = similarityBuildSources(match, detail);
        const refreshed = simSourceCurrentSource();
        if (refreshed) {
          simSourceState.pageIdx = refreshed.pageIdx;
          simSourceState.questionPageIdx = refreshed.pageIdx;
          simSourceState.mode = refreshed.regions.length ? "question" : "page";
        }
        simSourceRenderTabs();
        simSourceRender();
        void simSourceLoadPageList();
      } catch {
        if (token !== simSourceState.token || !dlg.open) return;
        simSourceSetStatus("未能读取完整原题详情，已先展示可用来源信息。");
      }
    }
  }

  function similarityBanner(q) {
    const matches = Array.isArray(q?.similarity_matches) ? q.similarity_matches : [];
    if (!matches.length) return null;
    const match = matches[0];
    const isVariant = match.kind === "variant";
    const banner = el("div", `similarity-banner${isVariant ? " is-variant" : ""}`);
    const text = el("div", "similarity-banner-text");
    const locText = similarityMatchLocator(match);
    const countSuffix = matches.length > 1 ? `（共 ${matches.length} 处相似）` : "";
    const msg = isVariant
      ? `🔗 库内发现同源变式题：${locText}（相似度 ${Math.round((match.score || 0) * 100)}%）${countSuffix}`
      : `💡 库内已有高度相似原题：${locText}${countSuffix}`;
    text.append(el("span", "", msg));
    const boundMatch = q.bind_variant_pub_id
      ? matches.find((item) => item.publication_id === q.bind_variant_pub_id)
      : null;
    if (boundMatch) {
      text.append(el("span", "similarity-variant-tag", `✓ 通过入库后自动绑为变式（${boundMatch.short_id || "原题"}）`));
    }
    const actions = el("div", "similarity-banner-actions");
    if (match.has_source_paper || match.document_id || match.publication_id) {
      const viewSourceBtn = button("查看原卷", "small quiet", (event) => {
        event.stopPropagation();
        void openSimilaritySourceDialog(match, null, q);
      });
      actions.append(viewSourceBtn);
    }
    const compareBtn = button(isVariant ? "对比 / 绑为变式" : "点开对比处理", "small", (event) => {
      event.stopPropagation();
      openSimilarityDialog(q, match);
    });
    actions.append(compareBtn);
    banner.append(text, actions);
    return banner;
  }

  let similarityDialogKeyState = null;

  function bindSimilarityDialogShortcutsOnce() {
    const dlg = $("similarityDialog");
    if (!dlg || dlg.dataset.simShortcutsBound === "1") return;
    dlg.dataset.simShortcutsBound = "1";
    dlg.addEventListener("keydown", (event) => {
      if (!dlg.open || $("similaritySourceDialog")?.open) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)) return;
      const ctx = similarityDialogKeyState;
      if (!ctx) return;
      const key = String(event.key || "").toLowerCase();
      if (key === "arrowleft" && ctx.hasMultiple) {
        event.preventDefault();
        ctx.stepCandidate(-1);
      } else if (key === "arrowright" && ctx.hasMultiple) {
        event.preventDefault();
        ctx.stepCandidate(1);
      } else if (key === "s") {
        event.preventDefault();
        ctx.openSource();
      } else if (key === "v") {
        const btn = $("similarityBindVariantBtn");
        if (btn && !btn.hidden && !btn.disabled) {
          event.preventDefault();
          btn.click();
        }
      } else if (key === "m") {
        const btn = $("similarityMergeBtn");
        if (btn && !btn.hidden && !btn.disabled) {
          event.preventDefault();
          btn.click();
        }
      } else if (key === "k") {
        const btn = $("similarityKeepBtn");
        if (btn && !btn.hidden && !btn.disabled) {
          event.preventDefault();
          btn.click();
        }
      }
    });
    dlg.addEventListener("close", () => {
      similarityDialogKeyState = null;
    });
  }

  function openSimilarityDialog(q, match) {
    const dlg = $("similarityDialog");
    const body = $("similarityDialogBody");
    const sub = $("similarityDialogSub");
    const optionsBar = $("similarityDialogOptions");
    const approveVariantBtn = $("similarityApproveVariantBtn");
    const mergeBtn = $("similarityMergeBtn");
    const bindBtn = $("similarityBindVariantBtn");
    const keepBtn = $("similarityKeepBtn");
    const skipBtn = $("similaritySkipBtn");
    const actionsBar = dlg?.querySelector(".similarity-dialog-actions") || null;
    if (!dlg || !body) return;

    const allMatches = Array.isArray(q?.similarity_matches) && q.similarity_matches.length
      ? q.similarity_matches
      : (match ? [match] : []);
    if (!allMatches.length) return;

    bindSimilarityDialogShortcutsOnce();
    // 每次重新打开弹窗清空本次缓存，避免展示陈旧的文件夹或归档证据状态
    similarityDetailCache.clear();
    let activeIndex = Math.max(0, allMatches.findIndex((item) => item.publication_id === match?.publication_id));

    const setBusy = (busy) => {
      [approveVariantBtn, mergeBtn, bindBtn, keepBtn, skipBtn].forEach((btn) => { if (btn) btn.disabled = busy; });
    };

    const renderActiveCandidate = () => {
      const activeMatch = allMatches[activeIndex] || allMatches[0];
      const pubId = String(activeMatch.publication_id || "");
      const isVariant = activeMatch.kind === "variant";
      const renderToken = ++similarityDialogToken;
      const canApproveNow = isVariant && !q.approved && canApprove(q);
      let copyTagsChecked = false;
      let copyTagsCheckbox = null;

      $("similarityDialogTitle").textContent = isVariant ? "发现同源变式题 · 核对处理" : "发现高度相似原题 · 核对处理";
      if (sub) {
        sub.textContent = isVariant
          ? "两题题干结构高度相似且数值/局部条件不同。建议按独立题入库并互绑为「变式题组」，之后组卷可一键换变式。"
          : "若本题来自学生错题卷/批注卷，建议点「合并证据」：题库列表保持 1 题不重复，同时把本卷手写截图归档进原题核验证据栏。";
      }

      // 动态切换底部推荐主按钮顺序与强调样式
      if (mergeBtn) {
        mergeBtn.hidden = Boolean(q.publication);
        mergeBtn.className = isVariant ? "button" : "button primary";
        mergeBtn.textContent = isVariant
          ? "合并为同一题（不重复入库，原卷截图归档为新来源）"
          : "合并证据（不重复入库，原卷截图归档至核验证据）";
      }
      if (bindBtn) {
        bindBtn.className = isVariant ? "button primary" : "button";
        bindBtn.textContent = canApproveNow ? "仅标记为变式（稍后通过）" : "存为独立题并绑为变式组";
      }
      if (approveVariantBtn) {
        approveVariantBtn.hidden = !canApproveNow;
        approveVariantBtn.className = "button primary";
      }
      if (actionsBar && mergeBtn && bindBtn) {
        if (isVariant) {
          actionsBar.insertBefore(bindBtn, mergeBtn);
          if (approveVariantBtn && !approveVariantBtn.hidden) {
            actionsBar.insertBefore(approveVariantBtn, bindBtn);
          }
        } else {
          actionsBar.insertBefore(mergeBtn, bindBtn);
        }
      }

      const renderOptionsBar = (detail) => {
        if (!optionsBar) return;
        const pubTags = Array.isArray(detail?.publication?.tags) ? detail.publication.tags : [];
        const matchTags = Array.isArray(activeMatch.tags) ? activeMatch.tags : [];
        const sourceTagCount = pubTags.length || matchTags.length;
        optionsBar.replaceChildren();
        optionsBar.hidden = false;
        if (isVariant && sourceTagCount > 0) {
          const hasExistingTags = Array.isArray(q.intake_tags) && q.intake_tags.length > 0;
          if (!copyTagsCheckbox) {
            copyTagsChecked = !hasExistingTags;
          }
          const label = el("label", "similarity-copy-tags-label");
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.checked = copyTagsChecked;
          checkbox.addEventListener("change", () => {
            copyTagsChecked = checkbox.checked;
          });
          copyTagsCheckbox = checkbox;
          label.append(checkbox, el("span", "", `同时继承原题知识点标签（${sourceTagCount} 个）`));
          optionsBar.append(label);
        }
        optionsBar.append(el("span", "similarity-shortcut-hint", "快捷键：S 看原卷 · V 绑变式 · M 合并 · K 独立 · ←/→ 切候选"));
      };

      const leftContentData = content(q);
      const cachedDetail = pubId ? similarityDetailCache.get(pubId) || null : null;

      body.replaceChildren();

      if (allMatches.length > 1) {
        const bar = el("div", "similarity-candidate-bar");
        bar.append(el("span", "hint", `共发现 ${allMatches.length} 条相似原题：`));
        allMatches.forEach((cand, idx) => {
          const kindLabel = cand.kind === "variant" ? "变式" : "重复";
          const pct = `${Math.round((cand.score || 0) * 100)}%`;
          const pageText = cand.page ? ` · P${cand.page}` : "";
          const pill = el(
            "button",
            `similarity-candidate-pill${idx === activeIndex ? " is-active" : ""}`,
            `${cand.short_id || `候选${idx + 1}`} · ${kindLabel} ${pct}${pageText}`
          );
          pill.type = "button";
          pill.addEventListener("click", () => {
            if (idx === activeIndex) return;
            activeIndex = idx;
            renderActiveCandidate();
          });
          bar.append(pill);
        });
        body.append(bar);
      }

      const diffResult = similarityComputeDiff(leftContentData, {
        stem: cachedDetail?.publication?.content?.stem ?? activeMatch.stem ?? "",
        options: cachedDetail?.publication?.content?.options ?? activeMatch.options ?? {},
      });
      const diffStrip = el("div", `similarity-diff-strip ${isVariant ? "is-variant" : "is-duplicate"}`, diffResult.summary);
      body.append(diffStrip);

      const grid = el("div", "similarity-compare-grid");

      const leftPane = el("section", "similarity-pane");
      const leftHead = el("div", "similarity-pane-head");
      const leftTitleGroup = el("div", "similarity-pane-title-group");
      leftTitleGroup.append(
        el("span", "", `当前待审第 ${q.number} 题`),
        el("span", "hint", q.body_mode === "source_image" ? "原图" : "文字")
      );
      leftHead.append(leftTitleGroup);
      if (!q.approved && !state.editing.has(q.id)) {
        const editBtn = button("编辑本题", "small quiet", () => {
          dlg.close();
          const fresh = expandCompactCardSynchronously(q);
          state.autoExpanded.delete(q.id);
          if (fresh) {
            fresh.scrollIntoView({ block: "start" });
            openEditor(fresh, q);
          }
        });
        leftHead.append(editBtn);
      }
      leftPane.append(leftHead);
      if (Array.isArray(q.regions) && q.regions.length) {
        leftPane.append(cropView(q.regions, { figures: q.figures || [], capToNatural: true, questionId: q.id }));
      }
      const leftRendered = el("div", "rendered");
      R.renderQuestion(leftRendered, leftContentData, {
        showNumber: false,
        showAnswer: "collapsed",
        marks: diffResult.leftMarks,
      });
      leftPane.append(leftRendered);

      const rightPane = el("section", "similarity-pane");
      const rightHead = el("div", "similarity-pane-head");
      const rightTitleGroup = el("div", "similarity-pane-title-group");
      rightTitleGroup.append(
        el("span", "", `题库原题 ${activeMatch.short_id || ""}`),
        el("span", "hint", activeMatch.has_answer ? "已有答案/解析" : "暂无解析")
      );
      const rightActions = el("div", "similarity-pane-actions");
      const viewSourceBtn = button("查看原卷", "small", () => {
        void openSimilaritySourceDialog(activeMatch, similarityDetailCache.get(pubId) || null, q);
      });
      rightActions.append(viewSourceBtn);
      if (pubId) {
        const eagleLink = el("a", "button small quiet", "去题库定位");
        eagleLink.href = `/eagle?q=${encodeURIComponent(pubId)}`;
        eagleLink.target = "_blank";
        eagleLink.rel = "noopener noreferrer";
        rightActions.append(eagleLink);
      }
      rightHead.append(rightTitleGroup, rightActions);
      rightPane.append(rightHead);

      const originCard = el("div", "similarity-origin-card");
      const cropWrap = el("div", "similarity-crop-preview");
      const rightRendered = el("div", "rendered");
      const tagsWrap = el("div", "similarity-pane-tags");
      rightPane.append(originCard, cropWrap, rightRendered, tagsWrap);

      const fillOriginCard = (detail) => {
        originCard.replaceChildren();
        const pub = detail?.publication || null;
        const sourceFilename = pub?.source_filename || activeMatch.source_filename || "未命名";
        const pageNum = pub?.page ?? activeMatch.page ?? null;
        const qNum = pub?.number ?? activeMatch.number ?? null;
        const mainParts = [`来源：《${sourceFilename}》`];
        if (pageNum) mainParts.push(`第 ${pageNum} 页`);
        if (qNum) mainParts.push(`第 ${qNum} 题`);
        originCard.append(el("div", "similarity-origin-line", mainParts.join(" · ")));

        const cleanSection = (raw) => window.QBQuestionLocator?.sectionLabel
          ? window.QBQuestionLocator.sectionLabel(raw)
          : String(raw || "").trim();
        const sectionText = cleanSection(activeMatch.section) || cleanSection(pub?.content?.section);
        const groupTitle = String(activeMatch.source_group_title || pub?.content?.source_group?.title || "").trim();
        const originText = String(pub?.origin || activeMatch.origin || "").trim();
        const secondaryParts = [];
        if (sectionText) secondaryParts.push(`章节：${sectionText}`);
        if (groupTitle && groupTitle !== sectionText) secondaryParts.push(`题组：${groupTitle}`);
        if (originText) secondaryParts.push(`题源：${originText}`);
        if (secondaryParts.length) {
          originCard.append(el("div", "similarity-origin-line is-secondary", secondaryParts.join(" · ")));
        }

        const badges = el("div", "similarity-origin-badges");
        const folderPaths = Array.isArray(detail?.folder_paths) ? detail.folder_paths : [];
        folderPaths.forEach((fp) => {
          badges.append(el("span", "similarity-origin-badge is-folder", `文件夹：${fp}`));
        });
        if (pub?.published_at) {
          const dateText = similarityFormatDate(pub.published_at);
          if (dateText) badges.append(el("span", "similarity-origin-badge", `入库：${dateText}`));
        }
        const evCount = Array.isArray(pub?.evidence_sources) ? pub.evidence_sources.length : 0;
        if (evCount > 0) {
          badges.append(el("span", "similarity-origin-badge is-accent", `核验证据：${1 + evCount} 源`));
        }
        const peerCount = Array.isArray(pub?.variant_peers) ? pub.variant_peers.length : 0;
        if (peerCount > 0) {
          badges.append(el("span", "similarity-origin-badge", `变式组：${1 + peerCount} 题`));
        }
        const wbCount = Number(pub?.whiteboard_count || 0);
        if (wbCount > 0) {
          badges.append(el("span", "similarity-origin-badge", `白板思考：${wbCount} 份`));
        }
        if (badges.childNodes.length) originCard.append(badges);
      };

      // 裁片图只创建一次请求，异步详情返回时仅更新回退地址，避免重复拉取 /crop 和闪烁
      let cropImg = null;
      let cropFallbackUrl = "";
      let cropFellBack = false;
      let cropFailed = false;
      const fillCropPreview = (detail) => {
        if (!pubId) {
          cropWrap.replaceChildren();
          cropWrap.hidden = true;
          return;
        }
        const pub = detail?.publication || null;
        const qImgs = Array.isArray(pub?.content?.question_images) ? pub.content.question_images : [];
        const nextFallback = qImgs[0]?.url
          || (qImgs[0]?.file ? `/api/library/${encodeURIComponent(pubId)}/question-images/${encodeURIComponent(qImgs[0].file)}` : "");
        if (nextFallback) cropFallbackUrl = nextFallback;

        if (cropImg) {
          if (cropFailed && !cropFellBack && cropFallbackUrl) {
            cropFellBack = true;
            cropFailed = false;
            cropWrap.hidden = false;
            cropImg.src = cropFallbackUrl;
          }
          return;
        }

        cropWrap.replaceChildren();
        const img = el("img");
        img.alt = "题库原题原卷裁片预览";
        img.loading = "lazy";
        img.src = `/api/library/${encodeURIComponent(pubId)}/crop`;
        img.addEventListener("error", () => {
          if (!cropFellBack && cropFallbackUrl) {
            cropFellBack = true;
            img.src = cropFallbackUrl;
            return;
          }
          cropFailed = true;
          cropWrap.hidden = true;
        });
        cropImg = img;
        cropWrap.hidden = false;
        cropWrap.title = "点击查看高清原卷";
        cropWrap.onclick = () => {
          void openSimilaritySourceDialog(activeMatch, similarityDetailCache.get(pubId) || null, q);
        };
        cropWrap.append(img, el("div", "similarity-crop-caption", "原卷裁片（点击查看高清原卷）"));
      };

      const fillRightRendered = (detail) => {
        rightRendered.replaceChildren();
        const pub = detail?.publication || null;
        const pContent = pub?.content || {};
        const sol = pub?.solution || null;
        const solAnswer = String(sol?.answer || "").trim();
        const solAnalysis = String(sol?.analysis || "").trim();
        const rawAnswer = String(pContent.answer ?? activeMatch.answer ?? "").trim();
        const rawAnalysis = String(pContent.analysis || "").trim();
        const shownAnswer = solAnswer || rawAnswer;
        const shownAnalysis = solAnalysis || rawAnalysis;
        const solFigs = Array.isArray(sol?.figures) ? sol.figures : [];
        const hasRenderableAnswer = Boolean(shownAnswer || shownAnalysis || solFigs.length);
        const resolveLibraryFigureUrl = (fig) => {
          if (fig?.url) return fig.url;
          if (fig?.file && pubId) return `/api/library/${encodeURIComponent(pubId)}/figures/${encodeURIComponent(fig.file)}`;
          return "";
        };
        const resolveSolutionUrl = (fig) => {
          if (fig?.url) return fig.url;
          if (fig?.id && pubId) return `/api/library/${encodeURIComponent(pubId)}/solution-images/${encodeURIComponent(fig.id)}`;
          return resolveLibraryFigureUrl(fig);
        };
        const updatedDiff = similarityComputeDiff(leftContentData, {
          stem: pContent.stem ?? activeMatch.stem ?? "",
          options: pContent.options ?? activeMatch.options ?? {},
        });
        R.renderQuestion(rightRendered, {
          number: pub?.number ?? activeMatch.number ?? 1,
          question_type: pub?.question_type || activeMatch.question_type || "unknown",
          stem: pContent.stem ?? activeMatch.stem ?? "",
          options: pContent.options ?? activeMatch.options ?? {},
          answer: shownAnswer,
          analysis: shownAnalysis,
          figures: Array.isArray(pContent.figures) ? pContent.figures : [],
          body_mode: pContent.body_mode || "text",
          question_images: Array.isArray(pContent.question_images) ? pContent.question_images : [],
        }, {
          showNumber: false,
          showAnswer: hasRenderableAnswer ? "collapsed" : "none",
          marks: updatedDiff.rightMarks,
          resolveUrl: resolveLibraryFigureUrl,
          solutionFigures: solFigs,
          resolveSolutionUrl,
        });

        tagsWrap.replaceChildren();
        const tagsList = Array.isArray(pub?.tags) && pub.tags.length ? pub.tags : (Array.isArray(activeMatch.tags) ? activeMatch.tags : []);
        tagsWrap.hidden = tagsList.length === 0;
        tagsList.forEach((tag) => tagsWrap.append(el("span", "", tag)));
      };

      fillOriginCard(cachedDetail);
      fillCropPreview(cachedDetail);
      fillRightRendered(cachedDetail);
      renderOptionsBar(cachedDetail);

      grid.append(leftPane, rightPane);
      body.append(grid);

      similarityDialogKeyState = {
        hasMultiple: allMatches.length > 1,
        stepCandidate: (delta) => {
          if (allMatches.length <= 1) return;
          activeIndex = (activeIndex + delta + allMatches.length) % allMatches.length;
          renderActiveCandidate();
        },
        openSource: () => {
          void openSimilaritySourceDialog(activeMatch, similarityDetailCache.get(pubId) || null, q);
        },
      };

      const bindVariantPreference = async ({ approveNow = false } = {}) => {
        setBusy(true);
        try {
          const res = await api(`/api/questions/${q.id}/similarity-preference`, {
            method: "POST",
            body: {
              target_publication_id: activeMatch.publication_id,
              mode: "bind_variant",
              copy_tags: Boolean(isVariant && copyTagsChecked),
            },
          });
          q.bind_variant_pub_id = activeMatch.publication_id;
          if (Array.isArray(res?.intake_tags)) q.intake_tags = res.intake_tags;
          state.rendered.delete(q.id);
          dlg.close();
          if (approveNow) {
            await approveQuestion(q, true);
            if (res?.copied_tag_count > 0) {
              toast(`已继承 ${res.copied_tag_count} 个知识点标签并与 ${activeMatch.short_id || "原题"} 互绑为变式`, "success");
            }
            return;
          }
          renderCards();
          syncSimilarityBatchToggle();
          const tagHint = res?.copied_tag_count > 0 ? `，已继承 ${res.copied_tag_count} 个知识点标签` : "";
          toast(`已标记：本题核对入库后自动与 ${activeMatch.short_id || "原题"} 互绑为变式题组${tagHint}`, "success");
        } catch (error) {
          toast(error.message || "设置失败", "error");
        } finally {
          setBusy(false);
        }
      };

      if (approveVariantBtn) {
        approveVariantBtn.onclick = () => { void bindVariantPreference({ approveNow: true }); };
      }

      if (mergeBtn) {
        mergeBtn.onclick = async () => {
          if (isVariant) {
            const confirmed = await confirmDialog({
              title: "确认将同源变式题合并进原题？",
              text: "检测到两题数值或条件存在差异。合并后会移除当前待审题卡，仅保留本卷截图作为原题核验证据（可在回收站撤销）。若两题确为不同变式，建议选「存为独立题并绑为变式组」。",
              ok: "确认合并",
              cancel: "取消",
              focusCancel: true,
            });
            if (!confirmed) return;
          }
          const paperId = state.paperId;
          setBusy(true);
          try {
            const data = await api(`/api/questions/${q.id}/merge-duplicate`, {
              method: "POST",
              body: { target_publication_id: activeMatch.publication_id },
            });
            dlg.close();
            if (state.paperId === paperId) {
              state.questions = state.questions.filter((item) => item.id !== q.id);
              state.rendered.delete(q.id);
              state.expanded.delete(q.id);
              state.editing.delete(q.id);
              if (state.current === q.id) {
                state.current = state.questions.find(visible)?.id ?? state.questions[0]?.id ?? null;
              }
              if (data.paper) updatePaperFromResponse(data.paper);
              renderPaper();
            }
            toast(`已将本题手写原图归档至 ${data.target_short_id || activeMatch.short_id || "原题"} 核验证据（不重复入库）`, "success", data.undo_batch_id ? {
              label: "撤销",
              onClick: () => restoreDeletedBatch(paperId, data.undo_batch_id),
            } : null);
          } catch (error) {
            toast(error.message || "合并证据失败", "error");
          } finally {
            setBusy(false);
          }
        };
      }

      if (bindBtn) {
        bindBtn.onclick = () => { void bindVariantPreference({ approveNow: false }); };
      }

      if (keepBtn) {
        keepBtn.onclick = async () => {
          setBusy(true);
          try {
            await api(`/api/questions/${q.id}/similarity-preference`, {
              method: "POST",
              body: { target_publication_id: activeMatch.publication_id, mode: "keep_independent" },
            });
            q.similarity_matches = (q.similarity_matches || []).filter((item) => item.publication_id !== activeMatch.publication_id);
            if (q.bind_variant_pub_id === activeMatch.publication_id) q.bind_variant_pub_id = null;
            state.rendered.delete(q.id);
            dlg.close();
            renderCards();
            syncSimilarityBatchToggle();
            toast("已忽略本条提醒，将保留为独立题", "info");
          } catch (error) {
            toast(error.message || "操作失败", "error");
          } finally {
            setBusy(false);
          }
        };
      }

      if (skipBtn) {
        skipBtn.onclick = async () => {
          dlg.close();
          await deleteQuestion(q);
        };
      }

      if (pubId && !cachedDetail) {
        api(`/api/library/${encodeURIComponent(pubId)}`).then((detail) => {
          similarityDetailCache.set(pubId, detail);
          if (renderToken !== similarityDialogToken || !dlg.open) return;
          fillOriginCard(detail);
          fillCropPreview(detail);
          fillRightRendered(detail);
          renderOptionsBar(detail);
        }).catch(() => {
          /* 完整详情拉取失败时保留已展示的基础匹配信息 */
        });
      }
    };

    setBusy(false);
    renderActiveCandidate();
    if (!dlg.open) dlg.showModal();
  }

  function openSimilarityBatchDialog() {
    const dlg = $("similarityBatchDialog");
    const body = $("similarityBatchBody");
    const infoEl = $("similarityBatchSelectedInfo");
    const mergeAllBtn = $("similarityBatchMergeBtn");
    const bindAllBtn = $("similarityBatchBindBtn");
    if (!dlg || !body) return;

    const pending = pendingSimilarityQuestions();
    if (!pending.length) {
      toast("本卷当前没有待核对的相似题", "info");
      return;
    }

    const dupItems = [];
    const varItems = [];
    pending.forEach((q) => {
      const m = q.similarity_matches[0];
      if (!m) return;
      if (m.kind === "variant") varItems.push({ q, match: m });
      else dupItems.push({ q, match: m });
    });

    const selectedIds = new Set();
    // 默认仅勾选完全一致的重复题，变式题需人工确认后勾选
    dupItems.forEach(({ q, match }) => {
      const cmp = similarityComputeDiff(content(q), { stem: match.stem || "", options: match.options || {} });
      if (!cmp.hasSubstantive && !q.publication) selectedIds.add(q.id);
    });

    const syncBatchControls = () => {
      const dupSelected = dupItems.filter(({ q }) => selectedIds.has(q.id) && !q.publication);
      const anySelected = [...dupItems, ...varItems].filter(({ q }) => selectedIds.has(q.id));
      if (infoEl) infoEl.textContent = `已选 ${anySelected.length} 题（其中可合并重复题 ${dupSelected.length} 题）`;
      if (mergeAllBtn) mergeAllBtn.disabled = !dupSelected.length;
      if (bindAllBtn) bindAllBtn.disabled = !anySelected.length;
    };

    const renderGroup = (title, items, kind) => {
      if (!items.length) return null;
      const section = el("section", "similarity-batch-section");
      const head = el("div", "similarity-batch-section-head");
      head.append(el("span", "", `${title}（${items.length}）`));
      const selectToggle = button("全选/取消", "small quiet", () => {
        const allChecked = items.every(({ q }) => selectedIds.has(q.id));
        items.forEach(({ q }) => {
          if (allChecked) selectedIds.delete(q.id);
          else selectedIds.add(q.id);
        });
        section.querySelectorAll('input[type="checkbox"]').forEach((box) => {
          box.checked = !allChecked;
        });
        syncBatchControls();
      });
      head.append(selectToggle);
      section.append(head);

      items.forEach(({ q, match }) => {
        const row = el("div", `similarity-batch-row${kind === "duplicate" ? " is-duplicate" : ""}`);
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selectedIds.has(q.id);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selectedIds.add(q.id);
          else selectedIds.delete(q.id);
          syncBatchControls();
        });

        const main = el("div", "similarity-batch-row-main");
        const titleLine = el("div", "similarity-batch-row-title", `待审第 ${q.number} 题 ↔ 题库 ${match.short_id || ""}（${similarityMatchLocator(match)}）`);
        const stemSnippet = shortDifferenceText(q.stem || "", 72);
        const subLine = el("div", "similarity-batch-row-sub", stemSnippet || "（无文字题干）");
        const diff = similarityComputeDiff(content(q), { stem: match.stem || "", options: match.options || {} });
        const diffLine = el("div", `similarity-batch-row-diff${diff.hasSubstantive ? "" : " is-same"}`, diff.summary);
        main.append(titleLine, subLine, diffLine);
        if (q.bind_variant_pub_id === match.publication_id) {
          main.append(el("span", "similarity-variant-tag", "✓ 已标记自动绑为变式"));
        }

        const actions = el("div", "similarity-batch-row-actions");
        actions.append(button("查看原卷", "small quiet", () => {
          void openSimilaritySourceDialog(match, null, q);
        }));
        actions.append(button("详细对比", "small", () => {
          dlg.close();
          openSimilarityDialog(q, match);
        }));

        row.append(checkbox, main, actions);
        section.append(row);
      });
      return section;
    };

    body.replaceChildren();
    const dupSec = renderGroup("高度相似原题（建议合并证据）", dupItems, "duplicate");
    const varSec = renderGroup("同源变式题（建议互绑变式）", varItems, "variant");
    if (dupSec) body.append(dupSec);
    if (varSec) body.append(varSec);
    syncBatchControls();

    const setBusy = (busy) => {
      if (mergeAllBtn) mergeAllBtn.disabled = busy;
      if (bindAllBtn) bindAllBtn.disabled = busy;
    };

    if (mergeAllBtn) {
      mergeAllBtn.onclick = async () => {
        const targets = dupItems.filter(({ q }) => selectedIds.has(q.id) && !q.publication);
        if (!targets.length) return;
        const confirmed = await confirmDialog({
          title: `确认批量合并 ${targets.length} 道重复题？`,
          text: "合并后这些待审题卡将移入回收站（可撤销），各自的原卷截图会归档进对应题库原题的核验证据。",
          ok: "确认合并",
          cancel: "取消",
          focusCancel: true,
        });
        if (!confirmed) return;
        const paperId = state.paperId;
        setBusy(true);
        let successCount = 0;
        let failCount = 0;
        let latestPaper = null;
        for (const { q, match } of targets) {
          try {
            const data = await api(`/api/questions/${q.id}/merge-duplicate`, {
              method: "POST",
              body: { target_publication_id: match.publication_id },
            });
            if (state.paperId === paperId) {
              state.questions = state.questions.filter((item) => item.id !== q.id);
              state.rendered.delete(q.id);
              state.expanded.delete(q.id);
              state.editing.delete(q.id);
              if (data.paper) latestPaper = data.paper;
            }
            successCount += 1;
          } catch {
            failCount += 1;
          }
        }
        if (state.paperId === paperId) {
          if (latestPaper) updatePaperFromResponse(latestPaper);
          if (!state.questions.some((item) => item.id === state.current)) {
            state.current = state.questions.find(visible)?.id ?? state.questions[0]?.id ?? null;
          }
          renderPaper();
        }
        dlg.close();
        toast(
          failCount ? `已合并 ${successCount} 题，${failCount} 题失败` : `已批量合并 ${successCount} 道重复题至对应原题证据`,
          failCount ? "error" : "success"
        );
      };
    }

    if (bindAllBtn) {
      bindAllBtn.onclick = async () => {
        const targets = [...dupItems, ...varItems].filter(({ q }) => selectedIds.has(q.id));
        if (!targets.length) return;
        setBusy(true);
        let successCount = 0;
        let failCount = 0;
        for (const { q, match } of targets) {
          try {
            const res = await api(`/api/questions/${q.id}/similarity-preference`, {
              method: "POST",
              body: {
                target_publication_id: match.publication_id,
                mode: "bind_variant",
                copy_tags: true,
              },
            });
            q.bind_variant_pub_id = match.publication_id;
            if (Array.isArray(res?.intake_tags)) q.intake_tags = res.intake_tags;
            state.rendered.delete(q.id);
            successCount += 1;
          } catch {
            failCount += 1;
          }
        }
        renderCards();
        syncSimilarityBatchToggle();
        dlg.close();
        toast(
          failCount ? `已标记 ${successCount} 题为变式，${failCount} 题失败` : `已批量标记 ${successCount} 题入库后互绑为变式（并同步继承原题标签）`,
          failCount ? "error" : "success"
        );
      };
    }

    if (!dlg.open) dlg.showModal();
  }

  $("similarityBatchToggle")?.addEventListener("click", () => {
    openSimilarityBatchDialog();
  });

  function expectedOptionCount(q) {
    if (q.edited || q.approved || !CHOICE.has(q.question_type)) return undefined;
    const counts = new Set(Object.values(q.reads || {}).map((reading) => reading?.option_count)
      .filter((count) => Number.isInteger(count) && count >= 1 && count <= OPTION_KEYS.length));
    return counts.size === 1 ? counts.values().next().value : undefined;
  }

  function content(q) {
    const recordedOptionCount = q.edited || q.approved
      ? OPTION_KEYS.findLastIndex((key) => String(q.options?.[key] ?? "").trim()
        || (q.figures || []).some((figure) => figure.slot === key)) + 1
      : 0;
    return {
      number: q.number,
      question_type: q.question_type,
      stem: q.stem,
      options: CHOICE.has(q.question_type) || Object.keys(q.options || {}).length ? q.options : {},
      expected_option_count: recordedOptionCount || expectedOptionCount(q),
      answer: q.answer,
      analysis: q.analysis,
      figures: q.figures,
      body_mode: q.body_mode,
      question_images: q.question_images,
      solution_figures: q.solution_figures || []
    };
  }

  // 已通过的卡：展开和收起是同一个按钮，固定在卡片右上角，两种状态下位置不变。
  function expandToggle(q, collapsed) {
    const toggle = button(collapsed ? "展开" : "收起", "small quiet card-toggle", (event) => {
      event.stopPropagation();
      setExpanded(q.id, collapsed);
      setCurrent(q.id);
      renderCards();
    });
    toggle.title = `${collapsed ? "展开" : "收起"}（O；Shift+O 全部）`;
    const chevron = icon("chevron");
    chevron.style.cssText = `width:14px;height:14px;${collapsed ? "" : "transform:rotate(180deg)"}`;
    toggle.append(chevron);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    return toggle;
  }

  // 1.26.47：「AI 识读这题」按钮和它旁边那行常驻说明。
  //
  // 灰掉的按钮要把「为什么灰、下一步去哪」写出来 —— 按钮禁用时浏览器不发鼠标
  // 事件，悬停气泡根本不弹，只写 title 等于什么都没说。所以这里写三处：
  // 按钮本身（label）、悬停说明（title）、按钮旁边那行常驻可见的小字（brief）。
  //
  // 判据来自后端（cut_reading_guard）：已审核、已入库（含撤回和被替代）、
  // 已有人工或助手改过的文字 —— 这三种后端都会直接拒绝，页面就该事前说清。
  function cutReadingAction(q) {
    const guard = QBCutReading.cutReadingGuard(q);
    const wording = guard.blocked ? QBControlWording.cutReadingGuardText(guard.reason) : null;
    const label = wording ? wording.label
      : q.ocr_pending ? "AI 识读中……"
      : QBCutReading.hasCurrentReading(q) ? "重新 AI 识读"
      : "AI 识读这题";
    const read = button(label, "primary", () => rereadQuestion(q),
      wording ? wording.title : "直接读取这道题已保存的全部片段，无需重新框选；识读文字会显示在原图旁供你审核");
    // A missing key is certain before the click, so the button says so instead
    // of accepting the request and reporting the same sentence twice.
    const notReady = readerUnavailable();
    read.disabled = Boolean(guard.blocked
      || q.ocr_pending || questionReadingRequests.has(q.id) || cutReadingRequests.has(state.paperId) || cutReadingStops.has(state.paperId)
      || q.approved || q.publication || !q.regions.length || state.paper.demo || state.paper.status !== "ready") || Boolean(notReady);
    if (wording) read.title = wording.title;
    else if (notReady) read.title = `“${notReady.label || "看图读题服务"}”还没有 API Key，请先在“设置 → API 配置”里填好；原图和已切好的题目都保留着。`;
    else if (state.paper.status !== "ready") read.title = "请先继续手工整理或重试恢复这份资料，再开始 AI 识读。";
    const hint = wording ? el("span", "hint cut-reading-guard", wording.brief) : null;
    return { read, hint };
  }

  function renderCard(q) {
    const approved = isApproved(q);
    // AI 通过的题还等人核对，不收起。
    const approvedCompact = approved && !isAiApproved(q) && !state.expanded.has(q.id);
    const displayState = isAiApproved(q) ? "ai" : approved ? "approved has-toggle"
      : (figureBlocksApproval(q) || approvalNeedsReview(q)) ? "yellow" : q.state;
    const card = el("article", `card state-${displayState}${approvedCompact ? " compact" : ""}`);
    card.dataset.id = q.id;
    card.id = `q-${q.id}`;
    card.tabIndex = -1;
    card.setAttribute("aria-label", questionLabel(q));
    card.addEventListener("pointerdown", () => { if (state.current !== q.id) setCurrent(q.id); });
    // 1.13.5：只用键盘时这张卡也是暗的。专注模式把非当前题压到 34% 不透明度，
    // 焦点圈跟着一起只剩 34% —— Tab 走过别的卡的「改字」「配图」「标记通过」时，
    // 屏幕上几乎看不出焦点在哪（实测 Tab 60 次有 27 次落在这类地方）。
    // 鼠标点一下本来就会把这张卡点亮，键盘也该一样。
    // hold 是必须的：Tab 会把控件滚进视口，随即触发滚动跟随，而跟随认的是
    // 「视口最上面那张卡」，不是「焦点所在那张卡」——不按住的话，这张卡刚点亮
    // 就又被压暗，等于没改。
    card.addEventListener("focusin", () => { if (state.current !== q.id) setCurrent(q.id, { hold: true }); });

    if (approvedCompact) {
      const row = el("div", "compact-row");
      row.append(approvalTick(q), el("span", "qnum", questionLabel(q)), stateChip(q));
      const preview = el("span", "compact-text");
      R.renderTypeset(preview, q.body_mode === "source_image" ? `原图题 · ${q.question_images?.length || 0} 段` : firstLine(q.stem));
      row.append(preview);
      row.append(publicationChip(q));
      row.append(expandToggle(q, true));
      card.append(row);
      card.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.target.closest("button")) return;
        setExpanded(q.id, true);
        renderCards();
      });
      return card;
    }

    const source = el("div", "card-source");
    const sticky = el("div", "source-sticky");
    // 1.10.1：每张卡都是左图右文（以前宽的截图会改成上图下文，版式和打勾位置跟着变）。
    const locateSource = (event) => {
      if (event.key === " ") return openViewer(q);
      const page = Number(event.target.closest(".crop-seg")?.dataset.sourcePage);
      openPageDialog("view", q, { page: Number.isInteger(page) ? page : q.regions[0].page_idx });
    };
    sticky.append(cropView(q.regions, { figures: q.figures, spots: q.check_spots, fallbackImages: q.body_mode === "source_image" ? q.question_images || [] : [], onZoom: locateSource, capToNatural: true, questionId: q.id, noSource: (q.flags || []).some((f) => String(f).startsWith("本题无原卷位置")) }));
    // 说明文字也能点：写着“点击放大对照”，点它就该打开放大对照。
    const sourceNote = el("button", "source-note");
    sourceNote.type = "button";
    sourceNote.title = "放大对照（Space）";
    sourceNote.append(icon("zoom"), document.createTextNode(q.regions_changed ? "原卷截图（范围已人工调整）· 点击放大对照"
      : q.start_source === "inferred" ? "题号由本地规则补出，请对照原卷核对 · 点击放大对照"
        : q.start_source === "located" ? "原卷截图（题号由 AI 在原卷上定位）· 点击放大对照" : "原卷截图 · 点击放大对照"));
    sourceNote.addEventListener("click", () => openViewer(q));
    if (q.regions.length) {
      const locate = el("button", "source-note source-locate", "回到原卷");
      locate.type = "button";
      locate.title = "定位到本题在原卷上的位置";
      locate.addEventListener("click", locateSource);
      sticky.append(locate, sourceNote);
    }
    source.append(sticky);

    const body = el("div", "card-body");
    // 打勾方框、题号、题型、状态是整张卡最上面的一条，和收起的一行对齐，不随截图走。
    const head = el("header", "card-head");
    head.append(approvalTick(q));
    if (hasMultipleQuestionGroups() && q.group?.title) head.append(el("span", "group-label", q.group.title));
    head.append(el("span", "qnum", questionLabel(q)), typePicker(q), stateChip(q));
    const intakeSlot = intakeMetaSlot(q);
    if (intakeSlot) head.append(intakeSlot);
    head.append(el("span", "head-spacer"), publicationChip(q));
    if (approved && !isAiApproved(q)) head.append(expandToggle(q, false));

    if (q.state === "waiting" || q.state === "reading") {
      const placeholder = el("div", "reading-placeholder");
      placeholder.append(el("p", "", q.state === "reading" ? "AI 正在读这道题……" : "排队等待 AI 识读……"),
        el("div", "skeleton w80"), el("div", "skeleton w60"), el("div", "skeleton w40"));
      body.append(placeholder);
      const recovery = sourceImageRecoveryPanel(q);
      if (recovery) body.append(recovery);
      card.append(head, source, body);
      return card;
    }

    const figurePanel = q.body_mode === "source_image" ? null : figureReviewPanel(q);
    if (figurePanel) body.append(figurePanel);
    const jobPanel = q.body_mode === "source_image" ? null : figureJobNotice(q);
    if (jobPanel) body.append(jobPanel);
    const inkPanel = q.body_mode === "source_image" ? null : inkAuditPanel(q);
    if (inkPanel) body.append(inkPanel);
    const typeStrip = typeDecisionStrip(q);
    if (typeStrip) body.append(typeStrip);
    const flags = flagsNode(q);
    if (flags) body.append(flags);
    const disagreement = disagreementPanel(q);
    if (disagreement) body.append(disagreement);
    const simBanner = !approved ? similarityBanner(q) : null;
    if (simBanner) body.append(simBanner);

    if (q.origin) {
      const origin = el("p", "card-origin");
      origin.append(el("span", "card-origin-label", "题源"), document.createTextNode(q.origin));
      origin.title = "题干前印的出处，单独存放；组卷打印时默认不印。在「更多」里可以修改";
      body.append(origin);
    }
    const regionPanel = regionReadPanel(card, q);
    if (regionPanel) body.append(regionPanel);
    const rendered = el("div", "rendered");
    if (q.body_mode === "source_image" && q.regions?.length) {
      rendered.hidden = true;
      if (!q.ocr_suggestion || !Object.keys(q.ocr_suggestion).length) {
        rendered.hidden = false;
        rendered.append(el("p", "hint", q.ocr_pending ? "AI 正在读取左侧原图……" : "原图题已保留在左侧，可直接审核，也可识读为文字。"));
      }
    } else if (q.stem || q.body_mode === "source_image") {
      const renderCardBody = (targetQ) => {
        R.renderQuestion(rendered, content(targetQ), {
          showNumber: false,
          marks: reviewMarks(targetQ),
          showAnswer: "collapsed",
          answerSummary: (targetQ.answer || targetQ.analysis) ? "原卷答案与解析（已识别）" : "答案与解析",
          figureAction: (figure) => tableAction(targetQ, figure)
        });
      };
      renderCardBody(q);
      if (q.body_mode !== "source_image" && (q.figures || []).length && window.QBFigureWysiwyg?.attach) {
        let liveQ = q;
        let figSaveSeq = 0;
        const ctrl = window.QBFigureWysiwyg.attach(rendered, {
          getFigures: () => liveQ.figures || [],
          getStem: () => liveQ.stem || "",
          disabled: () => state.editing.has(liveQ.id),
          onChange: async (nextFigures, meta) => {
            const seq = ++figSaveSeq;
            const prevQ = liveQ;
            liveQ = { ...liveQ, figures: nextFigures };
            renderCardBody(liveQ);
            ctrl.refresh();
            try {
              const res = await api(`/api/questions/${liveQ.id}/figure-display`, {
                method: "POST",
                body: { figures: meta.patches, by: "human" }
              });
              if (seq !== figSaveSeq) return;
              const updated = res?.question ? normalizeRegionRead(res.question) : liveQ;
              liveQ = updated;
              const idx = state.questions.findIndex((item) => item.id === updated.id);
              if (idx >= 0) state.questions[idx] = updated;
              state.rendered.set(updated.id, questionSignature(updated));
              renderCardBody(updated);
              ctrl.refresh();
              const label = meta.type === "resize" ? "已保存配图大小"
                : meta.type === "reset" ? "已还原配图默认样式"
                : "已保存配图位置与排布";
              toast(label, "success");
            } catch (error) {
              if (seq !== figSaveSeq) return;
              liveQ = prevQ;
              renderCardBody(prevQ);
              ctrl.refresh();
              toast(error.message || "保存配图设置失败", "error");
            }
          }
        });
        card._figWysiwyg = ctrl;
      }
    }
    else rendered.append(el("p", "hint", "还没有题面"));
    body.append(rendered);
    if (q.body_mode === "source_image" && q.ocr_suggestion && Object.keys(q.ocr_suggestion).length) body.append(readingSuggestionPanel(q));

    // 通过和撤销通过都在题号左边的方框里（也可以按 Enter / U），这里不再放
    // 一个同样作用的按钮。配图没处理好时，这里放一个去处理的按钮。
    const actions = el("div", "card-actions");
    const hasOtherApprovalBlock = !approved && (figureBlocksApproval(q) || typeBlocksApproval(q));
    const recoveryAction = sourceImageRecoveryButton(q, { quiet: hasOtherApprovalBlock });
    if (recoveryAction) actions.append(recoveryAction);
    if (!approved && figureBlocksApproval(q)) {
      const blockedLabel = figureReview(q)?.status === "conflict" ? "处理配图冲突" : "处理漏图提醒";
      const fixFigures = button(blockedLabel, "primary", () => focusFigureReview(q), "", { iconName: "image", key: "Enter" });
      fixFigures.title = "在黄色区域选择保留、调整或移除配图";
      actions.append(fixFigures);
    } else if (!approved && typeBlocksApproval(q)) {
      const pick = button("选题型", "primary", () => focusTypePicker(q), "", { key: "Enter" });
      pick.title = "题型没读出来：在题号旁边选单选、多选、填空、判断或解答";
      actions.append(pick);
    }
    actions.append(
      button("编辑", "", () => openEditor(card, q), "修改题干、选项、题型，也可以补答案和解析（E）"),
      button("调整范围", q.regions.length ? "" : "primary", () => openPageDialog("regions", q), rangeAdjustHint()),
      ...(q.body_mode === "source_image" ? [] : [button("配图", "", () => openPageDialog("figures", q), "增删配图，或调整配图的裁剪框（F）", { iconName: "image" })])
    );
    if (q.body_mode === "source_image") {
      const cut = cutReadingAction(q);
      actions.append(cut.read);
      if (cut.hint) actions.append(cut.hint);
    }
    // 1.25.43：入库以后要能一键去题库里找到这道题。题库那边有路回到核对页，
    // 核对页原来没有路过去 —— 老师只能自己在几百道题里翻。
    if (q.publication?.id) {
      actions.append(button("在题库中看", "", () => {
        window.location.href = `/eagle?q=${encodeURIComponent(q.publication.id)}`;
      }, "到题库工作台里找到这道题，看它的标签、版本化答案解析和入库记录"));
    }
    const more = el("details", "more");
    const summary = el("summary", "", "更多");
    summary.append(icon("chevron"));
    more.append(summary);
    const menu = el("div", "more-menu");
    // 1.26.33：「查看识读记录」和「框选识读（纠错）」都撤了。识读记录现在只在
    // 「其他读法还有不同内容」那块里展开（那里才是它有用的时候）；框选识读改成
    // 快捷键 C —— 在任何要改字的地方按一下，框一块读出来直接进剪贴板。
    menu.append(button("修改题目来源", "quiet small", () => { more.open = false; openOriginEditor(q); },
      "填这道题是从哪套卷子上借来的；题干开头那串出处会一并搬走"));
    if (q.body_mode !== "source_image") {
      // 照片题在动作行里有一个醒目的「重新 AI 识读」按钮并写清了后果，而 PDF 题
      // （题库里的大头）走的是这一行。以前这里一点说明都没有，用户既不知道它会
      // 替换掉现有文字，也分不清它和整卷识读的范围差别。
      menu.append(button("让 AI 重读这题", "quiet small", () => { more.open = false; rereadQuestion(q); },
        "重读这道题的全部片段并替换现有文字（改过的地方会先问你）；只想读一小块，按 C 在原卷上框一块，读到的字直接进剪贴板"));
    }
    menu.append(button("删除这张卡", "quiet small danger", () => { more.open = false; deleteQuestion(q); }));
    // 1.26.39：「更多」这两个字看不出里面有什么。悬停说明按菜单里实际有的项生成，
    // 不写菜单里没有的东西（承诺了界面上没有的入口，比不说更糟）。
    summary.title = QBControlWording.menuSummaryTitle(Array.from(menu.querySelectorAll("button, a")).map((entry) => entry.textContent.trim()));
    more.append(menu);
    // 点外面收起在这个文件末尾已经统一处理了（details.more[open]），这里只补一条：
    // 原生 details 各开各的，开一个就把别的收起来。
    more.addEventListener("toggle", () => {
      if (!more.open) return;
      for (const node of document.querySelectorAll("details.more[open]")) if (node !== more) node.open = false;
    });
    actions.append(more);
    body.append(actions);
    card.append(head, source, body);
    return card;
  }

  function readingSuggestionPanel(q) {
    const suggestion = q.ocr_suggestion;
    const panel = el("section", "reading-suggestion");
    panel.append(el("strong", "", "AI 识读结果"));
    if (suggestion.revision !== q.content_revision) {
      panel.append(el("p", "hint", "题目范围或内容已经变化，这份建议已过期。请重新识读。"));
      return panel;
    }
    if (suggestion.error || !String(suggestion.stem || "").trim()) {
      panel.append(el("p", "hint", suggestion.error || "没有读到完整题干，请保留原图并核对范围。"));
      if (suggestion.error_kind === "reader_not_configured") panel.append(readerConfigEntry(suggestion));
      return panel;
    }
    const preview = el("div", "reading-suggestion-body");
    R.renderQuestion(preview, { ...suggestion, body_mode: "text", figures: (suggestion.figures || []).filter((figure) => figure.url) }, { showNumber: false, showAnswer: "none" });
    panel.append(preview, el("p", "hint", "请对照原图核对文字与配图。读错可以编辑或重新识读。"));
    return panel;
  }

  // MinerU read this crop as a table: one click turns it into a text table in
  // the stem, where the reviewer can check it cell by cell.
  function tableAction(q, figure) {
    if (!figure.table) return null;
    const index = (q.figures || []).indexOf(figure);
    if (index < 0) return null;
    return button("转成文字表格", "small", async (event) => {
      event.stopPropagation();
      const node = event.currentTarget;
      node.disabled = true;
      try {
        const data = await api(`/api/questions/${q.id}/figure-table`, { method: "POST", body: { figure: index } });
        applyQuestion(data);
        toast(`第 ${q.number} 题的表格已写进题干；请对照原卷逐格核对，位置不对可以在“编辑”里挪`, "success");
        setCurrent(q.id, { focus: true });
      } catch (error) {
        toast(error.message, "error");
        node.disabled = false;
      }
    }, "用 MinerU 识别出的表格文字替换这张截图，排成题目里的表格");
  }

  // 题卡收起时只显示第一行；截断时不把 $…$ 公式截成半截。
  function firstLine(text) {
    const lines = String(text || "").split("\n");
    const line = lines.find((item) => item.trim() && !item.trim().startsWith("|") && !/^\s*<table/i.test(item)) ?? lines[0];
    if (line.length <= 120) return line;
    let cut = 120;
    while (cut < line.length && (line.slice(0, cut).match(/\$/g) || []).length % 2) cut += 1;
    return line.slice(0, cut) + "…";
  }

  function publicationChip(q) {
    if (!q.publication) return el("span");
    if (q.publication.up_to_date) return el("span", "chip published", `已入库 v${q.publication.version}`);
    return el("span", "chip stale", "有改动未入库");
  }

  function readsNode(q) {
    const box = el("div", "reads");
    box.dataset.questionId = String(q.id);
    const labels = { a: "首次识读", b: "后续识读", c: "其他历史记录" };
    Object.entries(q.reads).forEach(([key, reading]) => {
      if (!reading || (!reading.stem && !reading.error && !reading.witness)) return;
      const item = el("div", "read");
      const chosen = reading.chosen === "a" ? "识读记录 1" : "识读记录 2";
      const witnessNote = key === "c" ? `原卷文字用来辅助查看${chosen}`
        : "原卷文字作为辅助对照";
      const objections = Array.isArray(reading.objections) ? reading.objections : [];
      const recheckMode = reading.mode === "same_model" ? "（同模型）"
        : reading.mode === "cross_model" ? "（换模型）" : "";
      const labelName = reading.recheck ? `放大复核${recheckMode}` : labels[key];
      let label = `${labelName}${reading.engine ? ` · ${reading.engine}` : ""}`;
      if (objections.length) {
        label = reading.unverified
          ? `原卷文字对照（${objections.length} 处差异待核对）`
          : `识读记录对照（${objections.length} 处差异）`;
      } else if (reading.witness) label = `旁证 · MinerU 自己识别的文字（${witnessNote}）`;
      if (Number.isInteger(reading.option_count) && reading.option_count > 0) label += ` · AI 判断原图有 ${reading.option_count} 个选项`;
      item.append(el("p", "read-label", label));
      if (objections.length) {
        const verdicts = { reading: "核对记录：与识读相同", mineru: "核对记录：与原卷文字相同", null: "核对记录：不确定" };
        const answers = Array.isArray(reading.answers) ? reading.answers : [];
        const list = el("ul", "read-spots");
        objections.forEach((spot, index) => {
          const verdict = index < answers.length ? ` · ${verdicts[answers[index]] || verdicts.null}` : "";
          list.append(el("li", "", `…${spot.before}【${spot.reading}】${spot.after}…  MinerU：【${spot.mineru}】${verdict}`));
        });
        item.append(list);
      }
      if (reading.error) item.append(el("p", "read-error", reading.error));
      if (reading.witness && !reading.stem) {
        if (!reading.error || !objections.length) {
          const literal = el("div", "read-text");
          R.renderLiteral(literal, reading.witness);
          item.append(literal);
        }
      } else if (reading.stem) {
        const text = [reading.stem, ...OPTION_KEYS.filter((k) => (reading.options || {})[k]).map((k) => `${k}. ${reading.options[k]}`)].join("\n");
        const literal = el("div", "read-text");
        R.renderLiteral(literal, text);
        item.append(literal);
      }
      box.append(item);
    });
    const recheck = q.doubt_recheck && typeof q.doubt_recheck === "object" ? q.doubt_recheck : null;
    const recheckStatus = String(recheck?.status || "");
    if (recheckStatus === "queued" || recheckStatus === "running") {
      box.append(el("p", "hint", recheckStatus === "running"
        ? "正在从原卷放大复核这张卡，完成后会显示对比结果。"
        : "已排队从原卷放大复核这张卡，完成后会显示对比结果。"));
    } else if (recheckStatus === "failed" || recheckStatus === "cancelled") {
      box.append(el("p", "hint", `放大复核没有完成${recheck.error ? `：${recheck.error}` : "，请对照原卷确认"}。`));
    }
    if (!box.children.length) box.append(el("p", "hint", "没有识读记录"));
    return box;
  }

  function toggleReadsNear(anchor, q) {
    const container = anchor.parentElement;
    const existing = container?.querySelector(`.reads[data-question-id="${q.id}"]`);
    if (existing) { existing.remove(); return; }
    anchor.after(readsNode(q));
  }

  // ---------------------------------------------------------------- 题卡动作

  // 题目来源（题源）：教辅印在题前的那一段出处。识读时认得出来的已经自动搬到
  // 「题源」里；认不出来的、或者老师自己知道出处的，在这里补。
  // 题干开头那串括号一并搬走 —— 它说的是题从哪里来，不是题目本身。
  function openOriginEditor(q) {
    const dialog = $("originDialog");
    if (!dialog) return;
    $("originInput").value = q.origin || "";
    dialog.dataset.questionId = q.id;
    const save = $("originDialogSave");
    if (!save.dataset.bound) {
      // 第一次打开时绑一次就够了 —— 每次打开都多挂一个监听器的话，
      // 点一下保存就会发两次请求。
      save.dataset.bound = "1";
      save.addEventListener("click", () => saveOrigin());
    }
    dialog.showModal();
    $("originInput").focus();
  }

  async function saveOrigin() {
    const dialog = $("originDialog");
    const id = Number(dialog.dataset.questionId);
    const before = questionById(id);
    if (!before) { dialog.close(); return; }
    const save = $("originDialogSave");
    save.disabled = true;
    try {
      const data = await api(`/api/questions/${id}/origin`, { method: "POST", body: { origin: $("originInput").value } });
      dialog.close();
      applyQuestion(data);
      const after = data.question || {};
      toast(after.stem && after.stem !== before.stem ? "题目来源已保存，题干开头的出处已搬走" : "题目来源已保存", "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      save.disabled = false;
    }
  }

  function applyQuestion(data) {
    if (data.question) {
      data = { ...data, question: normalizeRegionRead(data.question) };
      const index = state.questions.findIndex((q) => q.id === data.question.id);
      if (index >= 0) state.questions[index] = data.question; else state.questions.push(data.question);
      state.questions.sort(questionCompare);
    }
    if (data.paper) {
      state.paper = data.paper;
      const index = state.papers.findIndex((paper) => paper.id === data.paper.id);
      if (index >= 0) { state.papers[index] = data.paper; renderPaperList(); }
    }
    autoCopyClipboardReads(state.questions);
    renderPaper();
  }

  // 1.12.6：撤销全部走 revokeQuestion（它同时处理题库里的那版），
  // 所以这里只负责"打勾通过"。
  async function approveQuestion(q, approved = true, { advance = true } = {}) {
    const confirming = approved && isAiApproved(q);
    try {
      const data = await api(`/api/questions/${q.id}/approve`, { method: "POST", body: { approved } });
      setExpanded(q.id, false);
      applyQuestion(data);
      const fresh = questionById(q.id) || q;
      if (approved) {
        const c = counts();
        const left = c.todo;
        teach({ type: "approve", number: q.number });
        if (!left) {
          toast(confirming ? `已确认第 ${q.number} 题（原来是 ${agentLabel(q)} 通过）`
            : "本卷已全部通过并入库",
            "success", { label: "撤销", onClick: () => revokeQuestion(fresh, { advance: false }) });
          if (advance) focusNext(q);
          return true;
        }
        toast(confirming ? `已确认第 ${q.number} 题（原来是 ${agentLabel(q)} 通过）`
          : `第 ${q.number} 题已通过并入库`,
          "", { label: "撤销", onClick: () => revokeQuestion(fresh, { advance: false }) });
        if (advance) focusNext(q);
      }
      return true;
    } catch (error) { toast(error.message, "error"); return false; }
  }

  const manualRecoveryRequests = new Set();

  function sourceImageRecoveryAvailable(q) {
    return Boolean(q && q.id && !q.approved && !(q.publication && q.publication.up_to_date)
      && Array.isArray(q.regions) && q.regions.length
      && ["waiting", "reading", "red"].includes(q.state));
  }

  function sourceImageRecoveryButton(q, { quiet = false } = {}) {
    if (!sourceImageRecoveryAvailable(q)) return null;
    const pending = manualRecoveryRequests.has(q.id);
    const label = pending
      ? "正在转原图…"
      : (q.state === "red" ? "转原图核对" : "停止识读并转原图");
    const action = button(label, quiet ? "quiet small" : "primary", () => { void recoverQuestionToManual(q); },
      "停止当前识读等待，保留原卷裁片和已有文字；题卡改为原图题，核对后即可勾选入库");
    action.disabled = pending;
    return action;
  }

  function sourceImageRecoveryPanel(q) {
    if (!["waiting", "reading", "red"].includes(q.state) || q.approved) return null;
    const actions = el("div", "card-actions");
    if (q.regions?.length) {
      const recovery = sourceImageRecoveryButton(q);
      if (recovery) actions.append(recovery);
    } else {
      actions.append(button("调整切题范围", "primary", () => openPageDialog("regions", q),
        "这道题缺少有效原卷范围；重新框选后可以按原图入库"));
    }
    return actions.children.length ? actions : null;
  }

  async function recoverQuestionToManual(q) {
    if (!q?.id || manualRecoveryRequests.has(q.id)) return false;
    if (q.edited && String(q.stem || "").trim()) {
      const allowed = await confirmDialog({
        title: "转为原图核对？",
        text: "题卡将以原卷裁片作为题面，并停止当前识读任务。已经保存或人工修改的文字不会删除，之后仍可重新识读或编辑。",
        ok: "转原图核对",
        cancel: "再想想"
      });
      if (!allowed) return false;
    }
    manualRecoveryRequests.add(q.id);
    try {
      const data = await api(`/api/questions/${q.id}/manual`, {
        method: "POST",
        body: { body_mode: "source_image" }
      });
      setExpanded(q.id, true);
      applyQuestion(data);
      toast(`第 ${q.number} 题已转为原图核对；确认裁片、题型和配图后勾选通过`, "success");
      return true;
    } catch (error) {
      toast(error.message || "转为原图题失败，请检查原卷范围后重试", "error");
      return false;
    } finally {
      manualRecoveryRequests.delete(q.id);
    }
  }

  // 1.12.6：取消勾 = 撤销通过 + 把题库里那版撤下来，两步都要有结果。
  // 只清 approved 是不够的：题库记录会原封不动，用户会以为删掉了其实没有。
  // 撤回后题卡和原卷都保留，改字后可以重新入库（撤回端点只返回 publication，
  // 不含试卷，所以要重拉整卷让侧栏和筛选数字跟上）。
  async function revokeQuestion(q, { advance = true } = {}) {
    const live = q.publication || null;
    const wasApproved = isApproved(q);
    let withdrawn = false;
    try {
      if (wasApproved) {
        const data = await api(`/api/questions/${q.id}/approve`, { method: "POST", body: { approved: false } });
        applyQuestion(data);
        setExpanded(q.id, false);
      }
    } catch (error) { toast(`没能撤销第 ${q.number} 题的通过：${error.message}`, "error"); return false; }
    if (live?.id) {
      try {
        // 必须带一个空 JSON 体：撤回端点要 Content-Type 才认这次请求，
        // 光发一个没有 body 的 POST 会被挡成「请求格式不正确」，题库那一版
        // 留在原地 —— 界面看起来像撤了，其实没撤。
        await api(`/api/library/${live.id}/withdraw`, { method: "POST", body: {} });
        withdrawn = true;
      } catch (error) {
        toast(`已撤销第 ${q.number} 题的通过，但没能从题库撤回：${error.message}。`
          + "题库里那一版还在，可在正式题库里撤回。", "error");
        await refreshPaper();
        return false;
      }
    }
    const fresh = questionById(q.id) || q;
    toast(withdrawn ? `已撤销第 ${q.number} 题的通过并从题库撤回；题卡和原卷都保留`
      : `已撤销第 ${q.number} 题的通过`, "", advance
      ? { label: "恢复通过", onClick: () => approveQuestion(fresh, true, { advance: false }) } : null);
    if (withdrawn) await refreshPaper();
    setCurrent(q.id);
    return true;
  }

  function focusNext(q) {
    const next = nextToReview(q);
    if (next) setCurrent(next.id, { scroll: true, focus: true });
    else setCurrent(q.id);
  }

  // 1.12.5：试卷操作里的批量审核。只把符合条件的题入库，
  // 过不了的按原因归类说明"——不静默跳过，也不谎称全做完。
  function showApproveResult({ approved, problems, skipped }) {
    const list = $("approveResultList");
    const render = window.QBApproveResult?.render;
    if (!render) {
      // 结果面板的模块没加载出来，就说没加载出来，不装作一切正常。
      list.replaceChildren(el("p", "approve-result-skip", "结果面板没加载出来，请刷新页面再试一次。"));
    } else {
      render(list, { approved, problems, skipped });
    }
    if (!$("approveResultDialog").open) $("approveResultDialog").showModal();
  }

  function eligibleCutImageCards(questions = state.questions) {
    return (questions || []).filter((q) => (
      q && q.body_mode === "source_image" && q.regions?.length
      && !q.ocr_pending && ["green", "yellow"].includes(q.state)
      && !(q.publication && q.publication.up_to_date)
    ));
  }

  function buildTypeSelectElement(initialValue) {
    const select = el("select");
    Object.entries(TYPE_NAMES).forEach(([code, name]) => {
      const option = el("option", "", code === "unknown" ? "暂定（题型未定）" : name);
      option.value = code;
      select.append(option);
    });
    select.value = TYPE_NAMES[initialValue] ? initialValue : "unknown";
    return select;
  }

  /**
   * 原图批量入库前引导固定未定题型，避免导出按题型分组时落入「其他」或丢失留白。
   * @param {Array<Object>} candidates 待入库原图题卡
   * @param {Array<Object>} undecided 当前 question_type 为 unknown 的题卡
   * @returns {Promise<"proceed"|"cancel">}
   */
  function resolveCutImageTypesBeforePublish(candidates, undecided) {
    return new Promise((resolve) => {
      const dialog = el("dialog", "modal cut-type-dialog");
      const head = el("div", "dialog-head");
      const title = el("h2", "", `入库前确认未定题型（共 ${undecided.length} 题未定）`);
      const closeBtn = button("✕", "small quiet", () => dialog.close("cancel"));
      closeBtn.setAttribute("aria-label", "关闭");
      head.append(title, closeBtn);

      const desc = el(
        "p",
        "cut-type-desc",
        `本次共准备入库 ${candidates.length} 道原图题卡，其中 ${undecided.length} 题为“题型未定”。组卷导出按题型分组时，未定题型会排到卷末“其他”且解答题不会自动留白；建议在此一键或逐题定型：`
      );

      const bulkBar = el("div", "cut-type-bulk");
      const bulkLabel = el("span", "cut-type-bulk-label", "未定题一键全设：");
      const bulkPills = el("div", "cut-type-bulk-pills");
      const rows = new Map();
      const rowSyncs = [];
      questionTypeMetaList().forEach((meta) => {
        const pill = el("button", "cut-type-bulk-btn");
        pill.type = "button";
        pill.dataset.qtype = meta.code;
        pill.title = `把下面所有未定题一次设为${meta.label}`;
        const svg = questionTypeIcon(meta.code);
        if (svg) pill.append(svg);
        pill.append(el("span", "", meta.label));
        pill.addEventListener("click", () => {
          for (const select of rows.values()) select.value = meta.code;
          rowSyncs.forEach((fn) => fn());
        });
        bulkPills.append(pill);
      });
      bulkBar.append(bulkLabel, bulkPills);

      const list = el("div", "cut-type-list");
      undecided.forEach((card) => {
        const item = el("div", "cut-type-row");
        const meta = el("div", "cut-type-meta");
        meta.append(el("strong", "", questionLabel(card)));
        if (card.section) meta.append(el("span", "cut-type-section", card.section));
        const imgUrl = card.question_images?.[0]?.url;
        if (imgUrl) {
          const thumb = el("img", "cut-type-thumb");
          thumb.src = imgUrl;
          thumb.alt = `${questionLabel(card)} 裁片预览`;
          thumb.loading = "lazy";
          meta.append(thumb);
        }
        const select = buildTypeSelectElement(card.question_type);
        select.setAttribute("aria-label", `${questionLabel(card)} 题型`);
        rows.set(card.id, select);
        if (typeof window.QBEditorHelpers?.buildTypeSegmentControl === "function") {
          const seg = window.QBEditorHelpers.buildTypeSegmentControl(select, {
            createEl: el,
            compact: true,
            showIcons: false,
            allowUnknown: true,
            alwaysShowUnknown: true,
            unknownLabel: "暂定",
            ariaLabel: `${questionLabel(card)} 题型`,
          });
          rowSyncs.push(seg.sync);
          item.append(meta, seg.element, select);
        } else {
          item.append(meta, select);
        }
        list.append(item);
      });

      const foot = el("div", "confirm-actions");
      const cancelBtn = button("取消", "", () => dialog.close("cancel"));
      const skipBtn = button("暂不固定，仍按未定入库", "", () => dialog.close("skip"));
      const saveBtn = button("保存已选题型并入库", "primary", async () => {
        saveBtn.disabled = true;
        skipBtn.disabled = true;
        try {
          for (const card of undecided) {
            const picked = rows.get(card.id)?.value || "unknown";
            if (picked !== (card.question_type || "unknown")) {
              const res = await api(`/api/questions/${card.id}/type`, {
                method: "POST",
                body: { question_type: picked },
              });
              card.question_type = res?.question?.question_type || picked;
            }
          }
          dialog.close("save");
        } catch (err) {
          toast(`保存题型失败：${err.message}`, "error");
          saveBtn.disabled = false;
          skipBtn.disabled = false;
        }
      });
      foot.append(cancelBtn, skipBtn, saveBtn);

      dialog.append(head, desc, bulkBar, list, foot);
      document.body.append(dialog);
      dialog.addEventListener("close", () => {
        const result = dialog.returnValue;
        dialog.remove();
        resolve(result === "save" || result === "skip" ? "proceed" : "cancel");
      }, { once: true });
      dialog.showModal();
      saveBtn.focus();
    });
  }

  async function publishCutImages() {
    const paperId = state.paperId;
    if (!paperId || state.approveAllBusy) return;
    const candidates = eligibleCutImageCards();
    if (!candidates.length) { toast("这一卷没有待入库的原图题卡", "error"); return; }
    const undecided = candidates.filter((card) => !card.question_type || card.question_type === "unknown");
    if (undecided.length) {
      const action = await resolveCutImageTypesBeforePublish(candidates, undecided);
      if (action !== "proceed") return;
    } else if (!(await confirmDialog({
      title: "将已切好的原图题卡直接入库？",
      text: `将 ${candidates.length} 道原图题卡直接标记通过并存入正式题库。入库后仍可随时在题库里补选题型、打标签或按需 AI 转文字。`,
      ok: "原图批量入库"
    }))) return;
    $("paperMenu").open = false;
    state.approveAllBusy = true;
    syncTrashControls();
    try {
      const data = await api(`/api/papers/${paperId}/publish-cut-images`, { method: "POST", body: { by: "human" } });
      if (state.paperId === paperId) {
        updatePaperFromResponse(data.paper);
        await refreshPaper();
      } else {
        await loadPapers();
      }
      const published = Number(data.published) || 0;
      if ((data.problems && data.problems.length) || (data.skipped && data.skipped.length)) {
        showApproveResult({
          approved: published,
          problems: data.problems || [],
          skipped: data.skipped || []
        });
      }
      toast(`已将 ${published} 道原图题卡入库`, "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      state.approveAllBusy = false;
      syncTrashControls();
    }
  }

  async function approveAllGreen() {
    const paperId = state.paperId;
    if (!paperId || state.approveAllBusy) return;
    const waiting = state.questions.filter((question) => !isDone(question)).length;
    if (!waiting) { toast("这一卷没有待通过的题", "error"); return; }
    if (!(await confirmDialog({
      title: "批量审核这份试卷？",
      text: `把这一卷里能通过的题一次入库，还有 ${waiting} 题待核对。过不了的题不会被硬标通过，会在结果里按原因归类说明。`,
      ok: "通过能通过的题"
    }))) return;
    $("paperMenu").open = false;
    state.approveAllBusy = true;
    syncTrashControls();
    try {
      const data = await api(`/api/papers/${paperId}/approve-green`, { method: "POST", body: { by: "human" } });
      if (state.paperId === paperId) {
        updatePaperFromResponse(data.paper);
        await refreshPaper();
      } else {
        await loadPapers();
      }
      showApproveResult({
        approved: Number(data.approved) || 0,
        problems: data.problems || [],
        skipped: data.skipped || []
      });
      toast(`已入库 ${Number(data.approved) || 0} 道`, "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      state.approveAllBusy = false;
      syncTrashControls();
    }
  }

  async function approveTextDirect() {
    const paperId = state.paperId;
    if (!paperId || state.approveAllBusy) return;
    const url = `/api/papers/${paperId}/approve-text-direct`;
    const tag = { by: "ai", agent: "题有据网页" };
    $("paperMenu").open = false;
    state.approveAllBusy = true;
    syncTrashControls();
    try {
      const preview = await api(url, { method: "POST", body: { ...tag, dry_run: true } });
      const eligible = preview.eligible || [];
      if (!eligible.length) {
        toast(`没有符合条件的纯文字直切题（其余 ${preview.skipped?.length || 0} 道已跳过，结果见下方说明）`, "error");
        showApproveResult({ approved: 0, problems: [], skipped: preview.skipped || [] });
        return;
      }
      const numbers = eligible.slice(0, 20).map((item) => `第 ${item.number} 题`).join("、");
      const more = eligible.length > 20 ? ` 等 ${eligible.length} 道` : "";
      if (!(await confirmDialog({
        title: "批量通过纯文字直切题？",
        text: `${numbers}${more} 符合条件（助手直切、无图、无候选图、无其他疑点）。确认后会记为 AI 通过并入库，不会记成人工通过；其余题目不会处理。`,
        ok: "批量通过并入库"
      }))) return;
      const data = await api(url, { method: "POST", body: { ...tag, dry_run: false } });
      if (state.paperId === paperId) {
        updatePaperFromResponse(data.paper);
        await refreshPaper();
      } else {
        await loadPapers();
      }
      showApproveResult({
        approved: Number(data.approved) || 0,
        problems: data.problems || [],
        skipped: data.skipped || []
      });
      toast(`已通过并入库 ${Number(data.approved) || 0} 道（AI 通过）`, "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      state.approveAllBusy = false;
      syncTrashControls();
    }
  }

  async function rereadQuestion(q) {
    if (state.paper?.demo || q.ocr_pending || questionReadingRequests.has(q.id) || cutReadingRequests.has(state.paperId) || cutReadingStops.has(state.paperId)) return;
    if (q.body_mode === "source_image" && (QBCutReading.cutReadingGuard(q).blocked || q.approved || q.publication || !q.regions.length || state.paper?.status !== "ready")) return;
    if (q.body_mode !== "source_image" && q.edited && !(await confirmDialog({ title: "让 AI 重读这道题？", text: "这道题的文字改过。重读会用 AI 的新读法替换你改的文字。", ok: "重读", danger: true }))) return;
    const paperId = state.paperId;
    questionReadingRequests.add(q.id);
    renderReadingControls();
    try {
      const data = await QBRegionWait.boundedRequest((signal) => api(`/api/questions/${q.id}/reread`, {
        method: "POST", body: { revision: q.content_revision }, signal
      }), { timeoutMs: 30000 });
      if (state.paperId !== paperId || questionById(q.id)?.content_revision !== q.content_revision) return;
      cutReadingErrors.delete(paperId);
      cutReadingStopErrors.delete(paperId);
      applyQuestion(data);
      void refreshPaper();
      toast(q.body_mode === "source_image" ? `第 ${q.number} 题开始识读，原图保留；文字显示后请核对并审核` : `第 ${q.number} 题已交给 AI 重读`);
    } catch (error) {
      if (state.paperId === paperId) toast(error.name === "TimeoutError" ? "识读提交结果尚未确认，稍后查看题卡；原图与保存范围保留。" : error.message, "error");
    } finally {
      questionReadingRequests.delete(q.id);
      if (state.paperId === paperId) renderReadingControls();
    }
  }

  function updatePaperFromResponse(paper) {
    if (!paper) return;
    state.paper = paper;
    const index = state.papers.findIndex((item) => item.id === paper.id);
    if (index >= 0) state.papers[index] = paper;
    renderPaperList();
  }

  async function softDeleteQuestions(questionIds, { singleQuestion = null } = {}) {
    const ids = [...new Set(questionIds.map(Number))].filter((id) => questionById(id));
    if (!ids.length || state.deleteBusy) return false;
    const blocked = ids.map(questionById).map((q) => ({ q, reason: questionDeleteBlockReason(q) })).find((item) => item.reason);
    if (blocked) { toast(`第 ${blocked.q.number} 题：${blocked.reason}`, "error"); return false; }
    const count = ids.length;
    const title = `把第 ${singleQuestion.number} 题移到回收站？`;
    const ok = await confirmDialog({
      title,
      text: "题卡会从当前审题列表移走，但不会立即永久清除；可以在提示条撤销，也可以稍后从题卡回收站按这一批恢复。",
      ok: "移到回收站",
      danger: true
    });
    if (!ok) return false;

    const paperId = state.paperId;
    state.deleteBusy = true;
    try {
      const data = await api(`/api/papers/${paperId}/questions/delete`, { method: "POST", body: { question_ids: ids } });
      if (state.paperId === paperId) {
        const removed = new Set(ids);
        state.questions = state.questions.filter((question) => !removed.has(question.id));
        ids.forEach((id) => { state.rendered.delete(id); state.expanded.delete(id); state.editing.delete(id); });
        if (state.current !== null && removed.has(state.current)) {
          state.current = state.questions.find(visible)?.id ?? state.questions[0]?.id ?? null;
        }
        updatePaperFromResponse(data.paper);
        renderPaper();
      } else {
        await loadPapers();
      }
      const deleted = Number(data.deleted) || count;
      const batchId = data.undo_batch?.id;
      toast(`${deleted} 道题已移到回收站`, "success", batchId && !dialog.layoutWorkspace ? {
        label: "撤销",
        onClick: () => restoreDeletedBatch(paperId, batchId)
      } : null);
      return data;
    } catch (error) {
      toast(error.message, "error");
      return false;
    } finally {
      state.deleteBusy = false;
    }
  }

  async function deleteQuestion(q) {
    return await softDeleteQuestions([q.id], { singleQuestion: q });
  }

  function mergeRestoredQuestions(questions) {
    const byId = new Map(state.questions.map((question) => [question.id, question]));
    (questions || []).forEach((question) => byId.set(question.id, question));
    state.questions = [...byId.values()].sort(questionCompare);
  }

  async function restoreDeletedBatch(paperId, batchId) {
    if (state.trashBusy) return false;
    state.trashBusy = true;
    renderTrashBusy();
    try {
      const data = await api(`/api/papers/${paperId}/question-trash/${batchId}/restore`, { method: "POST", body: {} });
      if (state.paperId === paperId) {
        mergeRestoredQuestions(data.questions);
        updatePaperFromResponse(data.paper);
        renderPaper();
      } else {
        await loadPapers();
      }
      const restored = Number(data.restored) || data.questions?.length || 0;
      toast(data.already_restored ? "这批题卡之前已经恢复" : `已恢复 ${restored} 道题`, "success");
      if ($("trashDialog").open && state.paperId === paperId) await loadQuestionTrash();
      if (dialog.layoutWorkspace && dialog.paperId === paperId && !dialog.saving) originalLayout.refresh();
      return true;
    } catch (error) {
      toast(error.message, "error");
      return false;
    } finally {
      state.trashBusy = false;
      renderTrashBusy();
    }
  }

  function syncTrashControls() {
    const count = Math.max(0, Number(state.paper?.trash_count) || 0);
    const label = count ? `题卡回收站（${count}）` : "题卡回收站";
    const ready = state.paper?.status === "ready";
    if ($("questionTrashLabel")) $("questionTrashLabel").textContent = label;
    if ($("settingsTrashLabel")) $("settingsTrashLabel").textContent = label;
    if ($("approveAllGreen")) {
      // 只有真有能通过的题时才露出来：已经全部入库的卷不该再摆一个空按钮。
      const waiting = state.questions.filter((question) => !isDone(question)).length;
      $("approveAllGreen").hidden = !state.paper;
      $("approveAllGreen").disabled = !ready || !waiting || state.approveAllBusy;
      $("approveAllGreen").title = ready
        ? (waiting ? `把这一卷里能通过的题一次入库（还有 ${waiting} 题待核对）；过不了的会按原因归类说明` : "这一卷没有待通过的题")
        : "任务处理完成后才能标记通过";
    }
    if ($("approveTextDirect")) {
      const candidates = state.questions.filter(
        (question) => !isDone(question) && question.start_source === "assistant" && question.body_mode === "text"
      ).length;
      $("approveTextDirect").hidden = !state.paper || !candidates;
      $("approveTextDirect").disabled = !ready || !candidates || state.approveAllBusy;
      $("approveTextDirect").textContent = candidates
        ? `批量通过纯文字直切题（AI，${candidates} 道待筛）…`
        : "批量通过纯文字直切题（AI）…";
      $("approveTextDirect").title = ready
        ? (candidates ? "先预览助手直切的纯文字题里哪些符合条件，确认后记为 AI 通过并入库；配图题和有疑点的题不会处理" : "这一卷没有助手直切的纯文字题")
        : "任务处理完成后才能批量通过";
    }
    if ($("publishCutImages")) {
      const cutWaiting = eligibleCutImageCards().length;
      $("publishCutImages").hidden = !state.paper || !cutWaiting;
      $("publishCutImages").disabled = !ready || !cutWaiting || state.approveAllBusy;
      $("publishCutImages").textContent = cutWaiting ? `原图批量入库（${cutWaiting} 题）…` : "原图批量入库…";
      $("publishCutImages").title = ready
        ? (cutWaiting ? `将 ${cutWaiting} 道已切好的原图题卡直接存入正式题库` : "这一卷没有待入库的原图题卡")
        : "任务处理完成后才能入库";
    }
    if ($("questionTrash")) {
      $("questionTrash").hidden = !state.paper;
      $("questionTrash").disabled = !ready;
      $("questionTrash").title = ready ? (count ? `恢复 ${count} 道最近删除的题卡` : "当前回收站为空") : "任务处理完成后才能使用题卡回收站";
    }
    if ($("settingsTrash")) {
      $("settingsTrash").disabled = !ready;
      $("settingsTrash").title = ready ? (count ? `有 ${count} 道已删除题卡可以按批次恢复` : "查看最近删除；当前回收站为空") : "任务处理完成后才能使用题卡回收站";
    }
  }

  function trashTime(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return "删除时间未知";
    return new Intl.DateTimeFormat("zh-CN", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"
    }).format(date);
  }

  function renderTrashBusy() {
    $("trashDialog")?.querySelectorAll(".trash-restore").forEach((node) => {
      const restored = node.dataset.restored === "true";
      node.disabled = state.trashBusy || restored;
      if (!restored) node.textContent = state.trashBusy ? "正在恢复…" : "恢复这一批";
    });
  }

  function renderTrashBatches(batches, paperId) {
    const list = $("trashList");
    list.replaceChildren();
    if (!batches.length) {
      const empty = el("div", "trash-empty");
      empty.append(icon("trash"), el("strong", "", "回收站是空的"), el("span", "", "移除的题卡会按删除批次出现在这里。"));
      list.append(empty);
      return;
    }
    batches.forEach((batch) => {
      const restored = Boolean(batch.restored_at);
      const item = el("section", `trash-batch${restored ? " restored" : ""}`);
      const head = el("div", "trash-batch-head");
      const title = el("span", "trash-batch-title");
      title.append(el("strong", "", `${batch.count || batch.questions?.length || 0} 道题`), el("small", "", `${trashTime(batch.created_at)}${restored ? ` · 已于 ${trashTime(batch.restored_at)}恢复` : ""}`));
      const restore = button(restored ? "已恢复" : "恢复这一批", "small trash-restore", () => restoreDeletedBatch(paperId, batch.id));
      restore.dataset.restored = String(restored);
      restore.disabled = restored || state.trashBusy || ACTIVE_STATUS.has(state.paper?.status);
      restore.title = ACTIVE_STATUS.has(state.paper?.status) && !restored ? "任务仍在处理中，完成后才能恢复题卡" : "把这一批题卡恢复到原题组和题号位置";
      head.append(title, restore);
      const questions = el("ul", "trash-questions");
      (batch.questions || []).forEach((question) => {
        const prefix = window.QBQuestionLocator?.locate(question) || `第 ${question.number} 题`;
        const stem = String(question.stem || "").replace(/\s+/g, " ").trim();
        questions.append(el("li", "", `${prefix}${stem ? ` — ${stem.slice(0, 90)}${stem.length > 90 ? "…" : ""}` : ""}`));
      });
      item.append(head, questions);
      list.append(item);
    });
    renderTrashBusy();
  }

  async function loadQuestionTrash() {
    const paperId = state.paperId;
    if (!paperId) return;
    $("trashList").replaceChildren(el("p", "trash-loading", "正在读取最近删除…"));
    try {
      const data = await api(`/api/papers/${paperId}/question-trash`);
      if (state.paperId !== paperId || !$("trashDialog").open) return;
      renderTrashBatches(data.batches || [], paperId);
    } catch (error) {
      $("trashList").replaceChildren(el("p", "trash-loading error", error.message));
    }
  }

  function openQuestionTrash() {
    if (!state.paperId) return;
    $("paperMenu").open = false;
    if ($("settingsDialog").open) $("settingsDialog").close();
    $("trashTitle").textContent = `${paperDisplayName(state.paper)} · 题卡回收站`;
    $("trashDialog").showModal();
    loadQuestionTrash();
  }

  // 停止本机处理后，原卷和已有成果仍可继续整理。
  async function stopPaper() {
    if (!QBProgress.canStopPaper(state.paper)) return;
    const ok = await confirmDialog({
      title: "停止处理这份任务？",
      text: "停止后保留原卷和已有题卡，可以从原卷继续整理。已经发给云服务的请求可能仍在完成，本机不会再采用这轮迟到的结果。",
      ok: "停止处理"
    });
    if (!ok) return;
    try {
      const data = await api(`/api/papers/${state.paperId}/stop`, { method: "POST", body: {} });
      await refreshPaper();
      await loadPapers();
      toast(data.message || "已停止本机处理，原卷和已有题卡已保留。", "success");
    } catch (error) { toast(error.message, "error"); }
  }

  // 重新解析（1.10.7）：一份试卷在 MinerU 那里等太久时，重新上传给 MinerU。
  async function reparsePaper() {
    if (!state.paper || state.paper.status !== "parsing") return;
    const queueing = state.paper.processing?.mineru?.state === "pending";
    const ok = await confirmDialog({
      title: "重新交给 MinerU 解析？",
      text: queueing
        ? "MinerU 说这份文件还在它那边排队。现在重新上传，会从队尾重新排起，一般不会更快。确定要重新交吗？"
        : "题有据不再等这一次的结果，把文件重新上传给 MinerU。MinerU 很忙的时候，重新上传后也可能要排一会儿队。",
      ok: "重新交给 MinerU"
    });
    if (!ok) return;
    try {
      const data = await api(`/api/papers/${state.paperId}/reparse`, { method: "POST", body: {} });
      toast(data.message || "已重新交给 MinerU", "success");
      refreshPaper();
    } catch (error) { toast(error.message, "error"); }
  }

  async function retryPaper(materialType = null) {
    if (!materialType && state.paper?.parse_mode === "mineru" && !(await confirmDialog({
      title: "重试自动处理？",
      text: "会再次把原卷交给已配置的云服务，并按现有读题设置继续处理，可能使用服务额度。原卷和已有题卡保留；也可以选择“继续整理”，从原卷补题。",
      ok: "重试自动处理",
      cancel: "暂不重试",
      focusCancel: true
    }))) return;
    if (materialType === "book" && !(await confirmDialog({
      title: "按教材模式重试？",
      text: "程序会在本机每 100 页稳定分片，再分别交给 MinerU。原 PDF 不会被改动。",
      ok: "按教材重试",
    }))) return;
    try {
      const data = await api(`/api/papers/${state.paperId}/retry`, {
        method: "POST",
        body: materialType ? { material_type: materialType } : {},
      });
      refreshPaper();
      loadPapers();
      toast(data.message || "已重试处理");
    } catch (error) { toast(error.message, "error"); }
  }

  // 名字还是照片、截图的文件名（微信图片_2026…、IMG_1234）：题库里按它找不到这份卷子。
  function looksLikeFileName(name) {
    const text = String(name || "").trim();
    return /^(微信图片|mmexport|wx_camera|IMG[_-]|DSC|DCIM|PXL_|Screenshot|屏幕截图|截图|Image[_ -]?\d|photo[_-]?\d|CamScanner|扫描全能王|未命名)/i.test(text)
      || /^\d{8,}/.test(text);
  }

  function openRenameDialog() {
    if (!state.paper) return;
    const input = $("renameInput");
    input.value = paperDisplayName(state.paper);
    input.setCustomValidity("");
    $("renameOriginal").textContent = `原始文件：${state.paper.filename || "未记录"}`;
    $("renameDialog").showModal();
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }

  $("renameInput").addEventListener("input", () => $("renameInput").setCustomValidity(""));
  $("renameForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.paper) return;
    const input = $("renameInput");
    const name = input.value.trim();
    if (!name) {
      input.setCustomValidity("请输入任务名称");
      input.reportValidity();
      return;
    }
    const paperId = state.paper.id;
    const previous = state.paper;
    const save = $("renameSave");
    save.disabled = true;
    try {
      const data = await api(`/api/papers/${paperId}`, { method: "PATCH", body: { name } });
      const updated = data.paper || { ...previous, name };
      const index = state.papers.findIndex((paper) => paper.id === paperId);
      if (index >= 0) state.papers[index] = updated;
      if (state.paperId === paperId) {
        state.paper = updated;
        renderPaper();
      }
      renderPaperList();
      if ($("renameDialog").open) $("renameDialog").close();
      toast("任务名称已修改，题目来源已同步更新", "success");
    } catch (error) {
      toast(error.message, "error");
      input.focus();
    } finally {
      save.disabled = false;
    }
  });

  async function deletePaper() {
    const paper = state.paper;
    if (!paper || !["ready", "failed", "needs_grouping"].includes(paper.status)) return;
    if ((paper.counts?.published || 0) > 0) {
      toast(`这项任务还有 ${paper.counts.published} 道题在正式题库里；先在正式题库撤回这几道，才能删除任务`, "error", {
        label: "一键移入回收站",
        onClick: () => { void moveCurrentPaperToTrash(); }
      });
      return;
    }
    if (!(await discardEdits())) return;
    const displayName = paperDisplayName(paper);
    const ok = await confirmDialog({
      title: `删除任务“${displayName}”？`,
      text: "会永久删除这项任务、上传的原文件和全部草稿题卡，且无法撤销。"
        + "题库里还留着的、已经撤回的那些题的题面快照不受影响，仍然查得到。",
      ok: "删除任务",
      danger: true
    });
    if (!ok) return;
    const paperId = paper.id;
    const oldIndex = state.papers.findIndex((item) => item.id === paperId);
    try {
      const result = await enqueuePaperMutation(paperId, () => api(`/api/papers/${paperId}`, { method: "DELETE" }));
      const message = result.warning || `已删除任务“${displayName}”`;
      const kind = result.warning ? "error" : "";
      state.papers = state.papers.filter((item) => item.id !== paperId);
      if (state.paperId !== paperId) {
        renderPaperList();
        toast(message, kind);
        return;
      }
      const next = state.papers[Math.min(Math.max(oldIndex, 0), state.papers.length - 1)];
      await clearPaperSelection();
      if (next) await selectPaper(next.id);
      toast(message, kind);
    } catch (error) { toast(error.message, "error"); }
  }

  async function moveCurrentPaperToTrash() {
    const paper = state.paper;
    if (!paper) return;
    if (ACTIVE_STATUS.has(paper.status)) {
      toast("任务正在处理中，请先停止或等待完成后再移入回收站", "error");
      return;
    }
    if (!(await discardEdits())) return;
    const displayName = paperDisplayName(paper);
    const published = Number(paper.counts?.published || 0);
    const ok = await confirmDialog({
      title: `将“${displayName}”移入回收站？`,
      text: published > 0
        ? `会将这份试卷归档收起，并同步从正式题库撤回已入库的 ${published} 道题。操作可随时在题库回收站一键恢复，原卷与笔记不丢失。`
        : "会将这份试卷归档收起；原文件和草稿题卡保留，可随时恢复。",
      ok: "移入回收站",
      danger: true
    });
    if (!ok) return;
    const paperId = paper.id;
    const oldIndex = state.papers.findIndex((item) => item.id === paperId);
    try {
      await enqueuePaperMutation(paperId, async () => {
        await api(`/api/papers/${paperId}/archive`, { method: "POST", body: {} });
        if (published > 0) {
          try {
            await api("/api/library/withdraw-batch", { method: "POST", body: { document_id: paperId } });
          } catch (withdrawError) {
            try { await api(`/api/papers/${paperId}/restore`, { method: "POST", body: {} }); } catch { /* 尽力回滚 */ }
            throw withdrawError;
          }
        }
      });
      state.papers = state.papers.filter((item) => item.id !== paperId);
      const next = state.papers[Math.min(Math.max(oldIndex, 0), state.papers.length - 1)];
      await clearPaperSelection();
      if (next) await selectPaper(next.id);
      toast(
        published > 0
          ? `已将“${displayName}”及 ${published} 道已入库题目移入回收站`
          : `已将“${displayName}”移入回收站`,
        "success",
        { label: "去题库回收站", onClick: () => leaveFor("/eagle") }
      );
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function archivePaper() {
    const paper = state.paper;
    if (!paper) return;
    if (paper.archived) { openArchivedPapers(); return; }
    if (ACTIVE_STATUS.has(paper.status)) {
      toast("任务正在处理中，完成后再归档", "error");
      return;
    }
    if (!(await discardEdits())) return;
    const displayName = paperDisplayName(paper);
    const ok = await confirmDialog({
      title: `归档任务“${displayName}”？`,
      text: "归档只从左侧「待录入」列表收起，不改题库。原文件、题卡和已入库的题都还在；以后可从「已归档的试卷」查看或恢复。",
      ok: "归档任务"
    });
    if (!ok) return;
    const paperId = paper.id;
    const oldIndex = state.papers.findIndex((item) => item.id === paperId);
    try {
      await api(`/api/papers/${paperId}/archive`, { method: "POST", body: {} });
      state.papers = state.papers.filter((item) => item.id !== paperId);
      const next = state.papers[Math.min(Math.max(oldIndex, 0), state.papers.length - 1)];
      await clearPaperSelection();
      if (next) await selectPaper(next.id);
      toast(`已归档任务“${displayName}”；可从“已归档的试卷”找回`, "success",
        { label: "撤销归档", onClick: () => restoreArchivedPaper(paperId) });
      void captureEntrySyncBaseline();
    } catch (error) { toast(error.message, "error"); }
  }

  async function batchArchivePapers(rawIds) {
    closePaperBatchMenu();
    const idSet = new Set((Array.isArray(rawIds) ? rawIds : []).filter(Boolean));
    const selected = entryPaperList().filter((p) => idSet.has(p.id));
    if (!selected.length) return 0;
    const eligible = selected.filter((p) => !ACTIVE_STATUS.has(p.status) && !p.background_processing);
    const skippedActive = selected.length - eligible.length;
    if (!eligible.length) {
      toast("所选试卷正在后台处理中，请完成后再归档", "error");
      return 0;
    }
    if (eligible.some((p) => p.id === state.paperId) && !(await discardEdits())) return 0;
    const ok = await confirmDialog({
      title: `归档所选 ${eligible.length} 份试卷？`,
      text: "仅从左侧「待录入」列表收起，不删除题库内容，可随时在「已归档的试卷」恢复。"
        + (skippedActive > 0 ? `（另有 ${skippedActive} 份正在后台处理中，将自动跳过）` : ""),
      ok: "全部归档"
    });
    if (!ok) return 0;

    const currentOldIndex = state.paperId ? state.papers.findIndex((item) => item.id === state.paperId) : -1;
    const succeededIds = [];
    let failedCount = 0;
    for (const paper of eligible) {
      try {
        await enqueuePaperMutation(paper.id, () => api(`/api/papers/${paper.id}/archive`, { method: "POST", body: {} }));
        succeededIds.push(paper.id);
      } catch {
        failedCount += 1;
      }
    }
    if (!succeededIds.length) {
      toast("归档失败，请稍后重试", "error");
      return 0;
    }
    const succeededSet = new Set(succeededIds);
    state.papers = state.papers.filter((item) => !succeededSet.has(item.id));
    succeededIds.forEach((id) => state.multiPaperIds.delete(id));
    if (state.paperId && succeededSet.has(state.paperId)) {
      const next = state.papers[Math.min(Math.max(currentOldIndex, 0), state.papers.length - 1)];
      await clearPaperSelection();
      if (next) await selectPaper(next.id);
    } else {
      renderPaperList();
    }
    void captureEntrySyncBaseline();
    const skippedMsg = skippedActive > 0 ? `（已跳过 ${skippedActive} 份处理中）` : "";
    const failedMsg = failedCount > 0 ? `，${failedCount} 份失败` : "";
    toast(`已归档 ${succeededIds.length} 份试卷${skippedMsg}${failedMsg}`, failedCount > 0 ? "info" : "success", {
      label: "撤销归档",
      onClick: async () => {
        for (const pid of succeededIds) {
          try { await api(`/api/papers/${pid}/restore`, { method: "POST", body: {} }); } catch { /* 尽力恢复 */ }
        }
        await loadPapers();
        void captureEntrySyncBaseline();
      }
    });
    return succeededIds.length;
  }

  async function batchMovePapersToTrash(rawIds) {
    closePaperBatchMenu();
    const idSet = new Set((Array.isArray(rawIds) ? rawIds : []).filter(Boolean));
    const selected = entryPaperList().filter((p) => idSet.has(p.id));
    if (!selected.length) return 0;
    const eligible = selected.filter((p) => !ACTIVE_STATUS.has(p.status) && !p.background_processing);
    const skippedActive = selected.length - eligible.length;
    if (!eligible.length) {
      toast("所选试卷正在后台处理中，请先停止或等待完成后再移入回收站", "error");
      return 0;
    }
    if (eligible.some((p) => p.id === state.paperId) && !(await discardEdits())) return 0;
    const totalPublished = eligible.reduce((sum, p) => sum + Number(p.counts?.published || 0), 0);
    const ok = await confirmDialog({
      title: `将所选 ${eligible.length} 份试卷移入回收站？`,
      text: (totalPublished > 0
        ? `会将这 ${eligible.length} 份试卷归档收起，并同步从正式题库撤回已入库的 ${totalPublished} 道题。操作可随时在题库回收站恢复，原卷与笔记不丢失。`
        : `会将这 ${eligible.length} 份试卷归档收起；原文件和草稿题卡保留，可随时恢复。`)
        + (skippedActive > 0 ? `（另有 ${skippedActive} 份正在后台处理中，将自动跳过）` : ""),
      ok: "移入回收站",
      danger: true
    });
    if (!ok) return 0;

    const currentOldIndex = state.paperId ? state.papers.findIndex((item) => item.id === state.paperId) : -1;
    const succeededIds = [];
    let withdrawnCount = 0;
    let failedCount = 0;
    for (const paper of eligible) {
      const published = Number(paper.counts?.published || 0);
      try {
        await enqueuePaperMutation(paper.id, async () => {
          await api(`/api/papers/${paper.id}/archive`, { method: "POST", body: {} });
          if (published > 0) {
            try {
              await api("/api/library/withdraw-batch", { method: "POST", body: { document_id: paper.id } });
            } catch (withdrawError) {
              try { await api(`/api/papers/${paper.id}/restore`, { method: "POST", body: {} }); } catch { /* 尽力回滚 */ }
              throw withdrawError;
            }
          }
        });
        succeededIds.push(paper.id);
        withdrawnCount += published;
      } catch {
        failedCount += 1;
      }
    }
    if (!succeededIds.length) {
      toast("移入回收站失败，请稍后重试", "error");
      return 0;
    }
    const succeededSet = new Set(succeededIds);
    state.papers = state.papers.filter((item) => !succeededSet.has(item.id));
    succeededIds.forEach((id) => state.multiPaperIds.delete(id));
    if (state.paperId && succeededSet.has(state.paperId)) {
      const next = state.papers[Math.min(Math.max(currentOldIndex, 0), state.papers.length - 1)];
      await clearPaperSelection();
      if (next) await selectPaper(next.id);
    } else {
      renderPaperList();
    }
    void captureEntrySyncBaseline();
    const skippedMsg = skippedActive > 0 ? `（已跳过 ${skippedActive} 份处理中）` : "";
    const failedMsg = failedCount > 0 ? `，${failedCount} 份失败` : "";
    toast(
      withdrawnCount > 0
        ? `已将 ${succeededIds.length} 份试卷及 ${withdrawnCount} 道已入库题目移入回收站${skippedMsg}${failedMsg}`
        : `已将 ${succeededIds.length} 份试卷移入回收站${skippedMsg}${failedMsg}`,
      failedCount > 0 ? "info" : "success",
      { label: "去题库回收站", onClick: () => leaveFor("/eagle") }
    );
    return succeededIds.length;
  }

  async function restoreArchivedPaper(paperId) {
    if (state.restoringPaperId) return;
    if (state.paperId !== paperId && !(await discardEdits())) return;
    state.restoringPaperId = paperId;
    const restoreButtons = [...$("archivedPapersList").querySelectorAll("button"), $("restoreCurrentPaper")];
    restoreButtons.forEach((node) => { node.disabled = true; });
    try {
      const data = await api(`/api/papers/${paperId}/restore`, { method: "POST", body: {} });
      state.archivedPapers = state.archivedPapers.filter((paper) => paper.id !== paperId);
      const index = state.papers.findIndex((paper) => paper.id === paperId);
      if (index >= 0) state.papers[index] = data.paper;
      else state.papers.unshift(data.paper);
      renderArchivedPapers();
      renderPaperList();
      if ($("archivedPapersDialog").open) $("archivedPapersDialog").close();
      await selectPaper(paperId);
      toast(`已恢复“${paperDisplayName(data.paper)}”，回到这份试卷`, "success");
    } catch (error) { toast(`恢复未完成：${error.message}`, "error"); }
    finally {
      state.restoringPaperId = null;
      restoreButtons.forEach((node) => { node.disabled = false; });
    }
  }

  // ---------------------------------------------------------------- 设置
  // 「这个服务到底填没填密钥」有两个来源：/api/status 说的是**现在生效的**
  // （后台读环境变量），密钥窗口读的是**新密钥库**。这台电脑上两者可以不一致
  // —— 旧的 Windows 环境变量里还留着一把能用的 Token，新库是空的。那时候
  // 「已填写」和「共保存 0 个」都是真的，凑在一起就成了两个答案。
  // 判定只有这一处，设置页和密钥窗口都用它；只说明「生效的是哪一份」，
  // 不动后台判定、不迁移、不碰环境变量。
  // API 配置与密钥管理统一由 /static/api-settings.js 接管；此处仅保留宿主挂载与离开守卫桥接。
  function apiSettingsOptions(mode = "inline") {
    return {
      mode,
      confirm: confirmDialog,
      toast,
      onStatusChange: () => { void loadStatus(); },
    };
  }

  async function openCredentialSettings({ section = "" } = {}) {
    if (window.location.pathname === "/settings") {
      if (section === "answering" || ["#ai", "#api"].includes(window.location.hash)) {
        scrollToCredentialAnswers();
      }
      return;
    }
    if (!window.APISettings?.open) return;
    await window.APISettings.open({ ...apiSettingsOptions("modal"), section });
  }

  async function showCredentialInline() {
    const host = $("settingsCredentialHost");
    if (!host || !window.APISettings?.mount) return;
    await window.APISettings.mount(host, {
      ...apiSettingsOptions("inline"),
      preserveDraftIfDirty: true,
    });
    scrollToSettingsHash();
  }

  async function prepareSettingsLeave() {
    if (!window.APISettings?.prepareLeave) return true;
    return window.APISettings.prepareLeave();
  }

  function renderSettingsTask() {
    const paper = state.paper;
    syncTrashControls();
    if (!paper) return;
    const statusEl = $("settingsTaskStatus");
    const active = ACTIVE_STATUS.has(paper.status);
    const statusLine = active || paper.status === "failed" || paper.status === "needs_grouping"
      ? (paper.status_label || paperSummary(paper))
      : "";
    if (statusEl) {
      statusEl.textContent = statusLine;
      statusEl.hidden = !statusLine;
    }
    const hasTrash = (Number(paper.trash_count) || 0) > 0;
    $("settingsRename").disabled = active;
    $("settingsRename").title = active ? "处理完成后才能修改名称" : "";
    $("settingsReparse").hidden = !(paper.status === "parsing" && !paper.processing?.chunks && !paper.processing?.parsed_ahead);
    // 1.10.8: a paper still queued or waiting on MinerU can be stopped, then deleted.
    const stoppable = QBProgress.canStopPaper(paper);
    $("settingsStop").hidden = !stoppable;
    const switchingManual = manualSwitches.has(paper.id);
    const continuingAi = aiCutContinuations.has(paper.id), changingCutMode = switchingManual || continuingAi;
    $("settingsManualFallback").hidden = !switchingManual && !QBProgress.canSwitchMinerUToManual(paper);
    $("settingsManualFallback").disabled = changingCutMode;
    $("settingsManualFallback").textContent = switchingManual ? "正在停止并准备原卷…" : "停止 MinerU，打开切题与校正";
    $("settingsStop").disabled = changingCutMode;
    $("settingsReparse").disabled = changingCutMode;
    $("viewOriginalPaper").disabled = !paper.pages?.length || changingCutMode;
    $("viewOriginalPaper").title = changingCutMode ? "正在准备原卷…"
      : paper.pages?.length ? "打开原卷，查看题框、补题或调整范围"
        : "原卷页面尚未生成，处理完成后即可查看";
    $("pageManualCut").disabled = changingCutMode;
    // 1.12.6: the manual switch lives only in 试卷操作. A prominent button beside
    // the status invited clicks, but the action abandons AI cutting and restarts
    // by hand, so the menu is the honest place for it.
    const cloudCutting = QBProgress.canSwitchMinerUToManual(paper), canContinue = QBProgress.canContinueAiCut(paper);
    $("paperContinueAi").hidden = !continuingAi && !canContinue;
    $("paperContinueAi").disabled = changingCutMode || (!cloudCutting && (paperReadSubmissionPending(paper.id)
      || state.questions.some(q => q.ocr_pending || q.reread_requested)));
    $("paperContinueAi").textContent = continuingAi ? "正在继续 AI 切题…"
      : paper.can_resume_split_mineru ? "继续补切原图" : "继续 AI 切题";
    $("paperContinueAi").title = cloudCutting ? "保留当前任务，继续等待，不重新提交"
      : "优先使用本机已有解析；需要重新提交原稿时会先说明";
    $("settingsManualFallback").title = switchingManual
      ? "正在停止本机等待并准备原卷，已有成果保留。"
      : "停止等待 MinerU，直接从原卷框题；原卷和已保存的题目都会保留，随时可以再切回 AI。";
    const groups = suggestedSplitGroups(paper);
    $("settingsConfirmStructure").hidden = paper.status !== "needs_grouping";
    $("settingsSplit").hidden = !(paper.structure_conflict && groups.length > 1);
    $("settingsSplit").textContent = groups.length > 1 ? `按建议拆成 ${groups.length} 份` : "拆分任务";
    const processDivider = $("paperMenuProcessDivider");
    if (processDivider) {
      processDivider.hidden = Boolean(
        $("settingsReparse").hidden
        && $("paperContinueAi").hidden
        && $("settingsManualFallback").hidden
        && $("settingsStop").hidden
        && $("settingsConfirmStructure").hidden
        && $("settingsSplit").hidden
      );
    }

    const notes = [...(paper.notes || [])];
    const parseReason = paper.processing_plan?.fallback_reason;
    if (parseReason && !notes.includes(parseReason)) notes.push(parseReason);
    const structureMessage = paper.structure_message
      || (typeof paper.structure_conflict === "object" && paper.structure_conflict.message);
    if (structureMessage && !notes.includes(structureMessage)) notes.unshift(structureMessage);
    if (paper.error && !notes.includes(paper.error)) notes.unshift(paper.error);
    $("settingsTaskNotes").replaceChildren(...(notes.length ? notes : ["暂无处理记录。"])
      .map((note) => el("li", "", note)));
    $("paperNotesCount").textContent = String(notes.length);

    const published = paper.counts?.published || 0;
    $("settingsArchive").hidden = Boolean(paper.archived);
    $("settingsArchive").disabled = active;
    $("settingsArchive").title = hasTrash
      ? "回收站题卡会跟着这份卷一起归档" : "";
    if ($("settingsTrashPaper")) {
      $("settingsTrashPaper").hidden = Boolean(paper.archived);
      $("settingsTrashPaper").disabled = active;
    }
    const isSplitTask = Boolean(paper.structure?.split_from || paper.structure?.split_children?.length);
    $("settingsDelete").hidden = published > 0 || isSplitTask
      || !["ready", "failed", "needs_grouping"].includes(paper.status);
    $("settingsDangerHint").textContent = published > 0
      ? `已有 ${published} 道题在正式题库里。先在正式题库撤回这几道，就能删除这项任务；撤回后题面快照仍留在题库。`
      : isSplitTask ? "这是拆分资料的原稿或子任务；为保留双向追溯，只能归档。"
      : active && stoppable ? "任务正在处理中：先点上面的“停止处理”，停下来以后就能删除。"
      : active ? "任务正在处理中，完成或失败后才能永久删除。"
        : "归档只从任务列表隐藏；永久删除会一并删除原文件和草稿，无法撤销。";
  }

  function closeSettingsThen(action) {
    if ($("settingsDialog").open) $("settingsDialog").close();
    if ($("paperMenu").open) $("paperMenu").open = false;
    requestAnimationFrame(action);
  }

  const SETTINGS_HASHES = { settingsGeneral: "services", settingsDisplay: "display", settingsTransfer: "transfer", settingsLan: "lan", settingsPlugins: "plugins", settingsReview: "help", settingsFeedback: "feedback", settingsAbout: "about" };
  function settingsTabFromHash() {
    const hash = window.location.hash.slice(1);
    if (Object.hasOwn(SETTINGS_HASHES, hash)) return hash;
    return Object.keys(SETTINGS_HASHES).find((id) => SETTINGS_HASHES[id] === hash) || "settingsGeneral";
  }

  // 1.26.16：每个区开头一句引导 —— 这一区管什么、要不要管。
  const SETTINGS_AREA_LEADS = {
    settingsGeneral: "配置整卷自动切题、看图读题和生成答案所用的服务。",
    settingsDisplay: "只改这台电脑上的显示和导出，不改题库里的题。",
    settingsTransfer: "换电脑、备份，或者把两台电脑的题库并到一起，都在这里。备份不联网，也不上传。",
    settingsLan: "让同一 Wi-Fi 下的手机、平板用浏览器看题库、搜题、组卷和导出；默认关闭，只在这台电脑上能开。",
    settingsPlugins: "按需开启或免费安装官方扩展模块；未启用的插件不占用界面空间。",
    settingsReview: "先挑一种切题方式，别的随时能换。",
    settingsFeedback: "在设置里统一反馈：写下问题、附上截图，再发给作者或导出。",
    settingsAbout: "题有据在这一台电脑上运行，数据不出这台电脑。"
  };

  function showSettingsTab(id, { updateHash = true } = {}) {
    if (!Object.hasOwn(SETTINGS_HASHES, id)) id = "settingsGeneral";
    if (id !== "settingsGeneral") window.APISettings?.hideSecrets?.();
    document.querySelectorAll("[data-settings-tab]").forEach((tab) => {
      const active = tab.dataset.settingsTab === id;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll("#settingsDialog .settings-page").forEach((page) => { page.hidden = page.id !== id; });
    const lead = $("settingsPageLead");
    if (lead) lead.textContent = SETTINGS_AREA_LEADS[id] || SETTINGS_AREA_LEADS.settingsGeneral;
    if (id === "settingsDisplay") {
      void window.ExportSettings?.refresh?.();
      const onenoteMount = $("onenoteDiscoveryDisplayMount");
      if (onenoteMount && window.TugPlugins?.loadActive) {
        void window.TugPlugins.loadActive().then(() => {
          window.TugPlugins.renderDiscoveryPrompt({
            pluginId: "tiyouju-onenote",
            container: onenoteMount,
            inline: true,
          });
        });
      }
    }
    if (id === "settingsTransfer") void window.LibraryTransfer?.refresh?.();
    if (id === "settingsLan") void window.LanAccessSettings?.mount?.($("lanAccessSettingsMount"));
    if (id === "settingsPlugins") window.TugPlugins?.mount?.($("pluginsSettingsMount"));
    if (id === "settingsReview") void window.AssistantConnect?.mount?.($("settingsAiConnectMount"));
    if (id === "settingsFeedback") window.TugFeedback?.mount?.($("feedbackSettingsMount"));
    const scroller = document.querySelector("#settingsDialog .settings-scroll");
    if (scroller) scroller.scrollTop = 0;
    if (window.location.pathname === "/settings" && updateHash) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${SETTINGS_HASHES[id]}`);
    }
  }
  const SETTINGS_API_ANCHORS = {
    ai: { id: "credentialAnswerPanel", openDetailsKey: "" },
    api: { id: "credentialAnswerPanel", openDetailsKey: "" },
    apiMineruTitle: { id: "apiMineruTitle", openDetailsKey: "" },
    apiSettingsReadingPanel: { id: "apiSettingsReadingPanel", openDetailsKey: "" },
    credentialAnswerPanel: { id: "credentialAnswerPanel", openDetailsKey: "" },
    apiIntakeTitle: { id: "apiIntakeTitle", openDetailsKey: "" },
    apiSettingsCredentialPanel: { id: "apiSettingsCredentialPanel", openDetailsKey: "more-credentials" },
    apiCompanionMemoryPanel: { id: "apiCompanionMemoryPanel", openDetailsKey: "" },
    apiCompanionStickerPanel: { id: "apiCompanionStickerPanel", openDetailsKey: "" },
  };
  function syncSettingsRoute() {
    showSettingsTab(settingsTabFromHash(), { updateHash: false });
    // Existing answer-setting links keep opening the answer section of the one
    // API window, without bringing back a second settings page or entry point.
    // 1.26.9：配置已经直接摆在设置页上了，旧链接与慢脑/密钥锚点都在挂好后滚到对应段。
    scrollToSettingsHash();
  }
  function scrollToSettingsHash(attempt = 0) {
    const key = String(window.location.hash || "").replace(/^#/, "").trim();
    const target = SETTINGS_API_ANCHORS[key];
    if (!target) return;
    if (window.APISettings?.scrollToTarget) {
      if (window.APISettings.scrollToTarget(target.id, { openDetailsKey: target.openDetailsKey })) return;
    }
    const node = $(target.id);
    if (!node) {
      if (attempt < 10 && typeof setTimeout === "function") {
        setTimeout(() => { scrollToSettingsHash(attempt + 1); }, 120);
      }
      return;
    }
    const laid = typeof node.getClientRects === "function" ? node.getClientRects().length : 1;
    if (!laid) {
      if (attempt < 10 && typeof setTimeout === "function") {
        setTimeout(() => { scrollToSettingsHash(attempt + 1); }, 120);
      }
      return;
    }
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "start" });
  }
  function scrollToCredentialAnswers() {
    if (window.APISettings?.scrollToTarget?.("credentialAnswerPanel")) return;
    const answers = $("credentialAnswerPanel");
    if (!answers) return;
    // 1.26.9：块还没挂上来时，等它挂好再滚（第一次打开页面时就是这个顺序）。
    const laid = typeof answers.getClientRects === "function" ? answers.getClientRects().length : 1;
    if (!laid) {
      if (typeof setTimeout === "function") setTimeout(() => { scrollToCredentialAnswers(); }, 120);
      return;
    }
    if (typeof answers.scrollIntoView === "function") answers.scrollIntoView({ block: "start" });
  }
  window.addEventListener("hashchange", () => {
    if (window.location.pathname === "/settings") syncSettingsRoute();
  });

  document.querySelectorAll("[data-settings-tab]").forEach((tab, index, tabs) => {
    tab.addEventListener("click", () => showSettingsTab(tab.dataset.settingsTab));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const next = tabs[(index + step + tabs.length) % tabs.length];
      showSettingsTab(next.dataset.settingsTab);
      next.focus();
    });
  });

  // 1.12.9：这里原来有一行「导入时先在本机切题……」，整个函数连同它一起删了。
  // 上面四家服务的状态列表已经把「谁配了、谁没配」说清楚了，那行只是把内部
  // 流程复述一遍（「先在本机切、切不出的再上云」），对要动手的人没有新增信息。
  // 欢迎窗口里那条同类提示留着 —— 那里是第一次打开，没有这张列表可替代。

  // 设置 → 题面与显示（存在数据目录的 features.json，网页和后台共用）。
  async function loadFeatureSwitches() {
    const box = $("featureSwitches");
    try {
      const data = await api("/api/settings/features");
      renderFeatureSwitches(data);
    } catch (error) {
      box.replaceChildren(el("p", "settings-footnote", `没读到功能开关：${error.message}`));
    }
  }

  function renderFeatureSwitches(data) {
    const box = $("featureSwitches");
    box.replaceChildren();
    const advancedBox = $("featureAdvancedSwitches");
    advancedBox.replaceChildren();
    (data.features || []).filter((item) => !["knowledge_tags", "ai_answer", "double_read", "auto_backup"].includes(item.key)).forEach((item) => {
      const label = el("label", "settings-switch");
      const text = el("span");
      const labels = { origin_split: "提取题源", chinese_quotes: "统一中文引号", subquestions: "显示小问数", native_ink_snap: "切点按墨迹校正" };
      const descriptions = { origin_split: "将题干开头的出处移到题源字段。", chinese_quotes: "统一中文句子的引号，保留公式。", subquestions: "在题库标注题目包含的小问数量。", native_ink_snap: "本地 PDF 切题后，把压到字的切线挪到空白处；不改题面。默认开启。" };
      text.append(el("strong", "", labels[item.key] || item.label));
      if (descriptions[item.key]) text.append(el("small", "", descriptions[item.key]));
      const input = el("input");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.checked = Boolean(item.enabled);
      input.addEventListener("change", async () => {
        input.disabled = true;
        try {
          const saved = await api("/api/settings/features", { method: "POST", body: { features: { [item.key]: input.checked } } });
          renderFeatureSwitches(saved);
          toast(saved.message || "已保存", "success");
        } catch (error) {
          input.checked = !input.checked;
          toast(error.message, "error");
        } finally {
          input.disabled = false;
        }
      });
      label.append(text, input);
      (["origin_split", "chinese_quotes", "native_ink_snap"].includes(item.key) ? advancedBox : box).append(label);
    });
    // 知识点目录原来挂在「显示与导出」页底下的「题面整理」里，和题面整理毫无关系。
    // 1.13.4 搬去「标签与答案」面板——打标签只能从目录里选，目录就该在开关旁边。
  }

  function openSettings() {
    if (typeof hideLens === "function") hideLens();
    if (window.location.pathname !== "/settings") { void leaveFor("/settings"); return; }
    void loadFeatureSwitches();
    $("settingsLens").checked = state.lens;
    $("settingsAutoExpand").checked = state.autoExpand;
    syncSettingsRoute();
    void loadStatus();
    // API 配置直接在设置页平铺挂载，与全局状态同步。
    void showCredentialInline();
    requestAnimationFrame(() => { if (!anyDialogOpen()) $("settingsTitle").focus({ preventScroll: true }); });
  }

  let settingsOverlayOpen = false;
  function openSettingsOverlay({ tab = "settingsGeneral", focusAiConnect = false } = {}) {
    const home = $("settingsHome");
    if (!home) return;
    if (typeof hideLens === "function") hideLens();
    settingsOverlayOpen = true;
    home.classList.add("is-modal-overlay");
    home.hidden = false;
    if ($("settingsOverlayClose")) $("settingsOverlayClose").hidden = false;
    document.body.classList.add("settings-overlay-open");
    void loadFeatureSwitches();
    $("settingsLens").checked = state.lens;
    $("settingsAutoExpand").checked = state.autoExpand;
    const targetTab = focusAiConnect ? "settingsReview" : tab;
    showSettingsTab(targetTab, { updateHash: false });
    void loadStatus();
    void showCredentialInline();
    if (focusAiConnect) {
      const aiDetails = $("settingsAiConnect");
      if (aiDetails) {
        aiDetails.open = true;
        void window.AssistantConnect?.mount?.($("settingsAiConnectMount"));
        requestAnimationFrame(() => {
          if (typeof aiDetails.scrollIntoView === "function") aiDetails.scrollIntoView({ block: "nearest" });
        });
      }
    }
    requestAnimationFrame(() => {
      if (!nativeDialogOpen()) $("settingsTitle")?.focus({ preventScroll: true });
    });
  }
  window.openSettingsOverlay = openSettingsOverlay;

  async function closeSettingsOverlay() {
    if (!settingsOverlayOpen) return true;
    const allowed = await prepareSettingsLeave();
    if (!allowed) return false;
    window.APISettings?.hideSecrets?.();
    const home = $("settingsHome");
    if (home) {
      home.hidden = true;
      home.classList.remove("is-modal-overlay");
    }
    if ($("settingsOverlayClose")) $("settingsOverlayClose").hidden = true;
    document.body.classList.remove("settings-overlay-open");
    settingsOverlayOpen = false;
    return true;
  }

  $("settingsButton").addEventListener("click", (event) => {
    event.preventDefault();
    if (window.location.pathname === "/settings") {
      openSettings();
    } else {
      openSettingsOverlay();
    }
  });
  $("cutOpenApiSettings")?.addEventListener("click", () => {
    if (window.location.pathname === "/settings") openSettings();
    else openSettingsOverlay({ tab: "settingsGeneral" });
  });
  $("settingsOverlayClose")?.addEventListener("click", () => { void closeSettingsOverlay(); });
  document.addEventListener("keydown", (event) => {
    if (settingsOverlayOpen && event.key === "Escape" && !nativeDialogOpen()) {
      event.preventDefault();
      void closeSettingsOverlay();
    }
  });
  $("emptyConnectAi")?.addEventListener("click", () => {
    openSettingsOverlay({ tab: "settingsReview", focusAiConnect: true });
  });
  document.addEventListener("api-config-saved", () => { void loadFeatureSwitches(); void loadStatus(); });
  document.addEventListener("library-ai-settings-saved", () => { void loadFeatureSwitches(); });
  $("settingsLens").addEventListener("change", (event) => setLens(event.target.checked));
  function bindOfficialUpdate() {
    const toggle = $("settingsAutoUpdate");
    const line = $("updateStatusLine");
    const install = $("updateInstallButton");
    const floatCard = $("updateFloatCard");
    const floatTitle = $("updateFloatTitle");
    const floatSub = $("updateFloatSub");
    const floatList = $("updateFloatHighlights");
    const floatStatus = $("updateFloatStatus");
    const floatInstall = $("updateFloatInstall");
    const floatLater = $("updateFloatLater");
    const floatClose = $("updateFloatClose");
    const floatAbout = $("updateFloatAbout");
    if (!toggle || !line || !install) return;

    let currentLatest = "";
    const dismissKey = (ver) => `tiyouju-update-dismissed:${String(ver || "").trim()}`;
    const isDismissed = (ver) => {
      if (!ver) return false;
      try {
        return sessionStorage.getItem(dismissKey(ver)) === "1";
      } catch {
        return false;
      }
    };
    const markDismissed = (ver) => {
      if (!ver) return;
      try {
        sessionStorage.setItem(dismissKey(ver), "1");
      } catch {}
    };
    const formatBytes = (bytes) => {
      const n = Number(bytes) || 0;
      if (n <= 0) return "0 MB";
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
      return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    };
    const formatSpeed = (bps) => {
      const n = Number(bps) || 0;
      if (n <= 0) return "测速中…";
      if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
      return `${(n / 1024).toFixed(0)} KB/s`;
    };
    const formatEta = (sec) => {
      const s = Number(sec);
      if (!Number.isFinite(s) || s <= 0) return "";
      if (s < 60) return ` · 约剩 ${Math.ceil(s)} 秒`;
      return ` · 约剩 ${Math.floor(s / 60)} 分 ${Math.ceil(s % 60)} 秒`;
    };
    const renderProgressBox = (prefix, progress) => {
      const box = $(`${prefix}Progress`);
      if (!box) return;
      const fill = $(`${prefix}ProgressFill`);
      if (!progress || ["idle", "failed", "cancelled"].includes(progress.status)) {
        box.hidden = true;
        if (fill) fill.classList.remove("is-indeterminate");
        return;
      }
      box.hidden = false;
      const status = String(progress.status || "");
      const total = Number(progress.bytes_total) || 0;
      const done = Number(progress.bytes_downloaded) || 0;
      const pct = Number(progress.percent) || 0;
      const indeterminate = status === "preparing" || (status === "downloading" && total <= 0);
      const stage = $(`${prefix}ProgressStage`);
      const pctEl = $(`${prefix}ProgressPct`);
      const bytesEl = $(`${prefix}ProgressBytes`);
      const speedEl = $(`${prefix}ProgressSpeed`);
      if (stage) stage.textContent = progress.stage_label || "正在从官网下载更新…";
      if (pctEl) pctEl.textContent = indeterminate ? "准备中" : `${pct.toFixed(total > 0 && pct < 100 ? 1 : 0)}%`;
      if (fill) {
        fill.classList.toggle("is-indeterminate", indeterminate);
        fill.style.width = indeterminate ? "38%" : `${Math.max(0, Math.min(100, pct))}%`;
      }
      if (bytesEl) {
        bytesEl.textContent = total > 0
          ? `${formatBytes(done)} / ${formatBytes(total)}`
          : (done > 0 ? `已下载 ${formatBytes(done)}` : "正在连接 tiyouju.com…");
      }
      if (speedEl) {
        if (status === "ready") speedEl.textContent = "安装包已校验";
        else if (status === "cancelling") speedEl.textContent = "正在停止下载…";
        else if (status === "verifying") speedEl.textContent = "正在校验 SHA-256…";
        else if (status === "backing_up") speedEl.textContent = "正在备份题库…";
        else if (status === "launching" || status === "succeeded") speedEl.textContent = "即将启动安装程序";
        else speedEl.textContent = `${formatSpeed(progress.speed_bps)}${formatEta(progress.eta_seconds)}`;
      }
    };
    const setFloatStatus = (text, isError = false) => {
      if (!floatStatus) return;
      floatStatus.textContent = text || "";
      floatStatus.hidden = !text;
      floatStatus.classList.toggle("is-error", Boolean(isError));
    };
    const showFloatPopup = (data) => {
      if (!floatCard || !data || !data.update_available || isDismissed(data.latest)) return;
      currentLatest = String(data.latest || "").trim();
      if (floatTitle) floatTitle.textContent = `v${currentLatest}`;
      if (floatSub) floatSub.textContent = `当前版本 v${data.current} → 官网最新版 v${currentLatest}`;
      if (floatList) {
        floatList.textContent = "";
        const items = Array.isArray(data.highlights) && data.highlights.length
          ? data.highlights.slice(0, 3)
          : [];
        items.forEach((item) => {
          const li = document.createElement("li");
          li.textContent = String(item);
          floatList.appendChild(li);
        });
        floatList.hidden = items.length === 0;
      }
      controller.updateLatest(data);
      floatCard.hidden = false;
    };
    const hideFloatPopup = () => {
      if (currentLatest) markDismissed(currentLatest);
      if (floatCard) floatCard.hidden = true;
    };
    const controller = window.QBUpdate.create({
      request: async (path, options = {}) => {
        const data = await api(path, { ...options, headers: { "X-QB-Request": "1" } });
        if (path.startsWith("/api/update/check")) {
          toggle.checked = data.auto_check !== false;
          if (data.update_available) showFloatPopup(data);
        }
        return data;
      },
      installBlock: () => {
        if (editGuard.hasPendingWork() || window.APISettings?.hasUnsavedChanges?.() || window.APISettings?.isMutating?.()) {
          return "安装包已校验。请先保存或完成手头的编辑，再点「安装更新」。";
        }
        return "";
      },
      onChange: (state) => {
        window.QBUpdate.renderPlan($("updateAboutPlan"), state);
        window.QBUpdate.renderPlan($("updateFloatPlan"), state);
        window.QBUpdate.renderHandoff(state);
        renderProgressBox("updateAbout", state.progress);
        renderProgressBox("updateFloat", state.progress);
        for (const btn of [install, floatInstall]) {
          if (!btn) continue;
          btn.disabled = state.disabled; btn.textContent = state.label;
          if (btn === install) btn.hidden = false; else btn.hidden = !state.visible;
        }
        for (const id of ["updateCancelButton", "updateFloatCancel"]) {
          const btn = $(id);
          if (!btn) continue;
          btn.hidden = !state.cancelVisible; btn.disabled = state.cancelDisabled;
          btn.textContent = state.progress.status === "cancelling" ? "正在取消…" : "取消下载";
        }
        line.textContent = state.message;
        const floatProgress = $("updateFloatProgress");
        const duplicateStage = !state.error && floatProgress && !floatProgress.hidden
          && state.progress?.stage_label && state.message === state.progress.stage_label;
        setFloatStatus(duplicateStage ? "" : state.message, state.error);
      }
    });
    const runInstall = () => controller.action();
    for (const id of ["updateCancelButton", "updateFloatCancel"]) {
      $(id)?.addEventListener("click", () => { void controller.cancel(); });
    }

    if (floatLater) floatLater.addEventListener("click", hideFloatPopup);
    if (floatClose) floatClose.addEventListener("click", hideFloatPopup);
    if (floatInstall) floatInstall.addEventListener("click", () => { void runInstall(); });
    if (floatAbout) {
      floatAbout.addEventListener("click", () => {
        if (floatCard) floatCard.hidden = true;
        if (window.location.pathname === "/settings") {
          showSettingsTab("settingsAbout");
          openSettings();
        } else {
          openSettingsOverlay({ tab: "settingsAbout" });
        }
      });
    }

    const check = async (auto) => {
      await controller.check(auto);
    };
    toggle.addEventListener("change", async () => {
      try {
        const data = await api("/api/update/settings", { method: "POST", body: { auto_check: toggle.checked } });
        toggle.checked = data.auto_check !== false;
      } catch (error) {
        line.textContent = error.message || "没能保存这个开关。";
      }
    });
    install.addEventListener("click", () => { void runInstall(); });
    $("settingsAiConnect")?.addEventListener("toggle", (event) => {
      if (event.currentTarget.open) {
        void window.AssistantConnect?.mount?.($("settingsAiConnectMount"));
      }
    });
    void check(true);
    void controller.refresh().catch(() => {});
  }

  $("settingsAutoExpand").addEventListener("change", (event) => {
    state.autoExpand = event.target.checked;
    writePref("qb-auto-expand", state.autoExpand ? "1" : "0");
  });
  bindOfficialUpdate();
  $("settingsRename").addEventListener("click", () => closeSettingsThen(openRenameDialog));
  $("settingsReparse").addEventListener("click", () => closeSettingsThen(reparsePaper));
  $("settingsStop").addEventListener("click", () => closeSettingsThen(stopPaper));
  $("settingsManualFallback").addEventListener("click", () => {
    const paperId = state.paperId;
    closeSettingsThen(() => {
      if (state.paperId === paperId) void switchToManual(null, { stopMinerU: true });
    });
  });
  if (typeof window !== "undefined") window.QBIntakeAgent?.mount({
    api, loadPapers, selectPaper, current: () => state.paperId, toast,
    focusCheck(item) {
      const matches = state.questions.filter((q) => item.question_id != null ? q.id === item.question_id : q.number === item.number);
      if (matches.length === 1) focusCutReview(matches[0].id);
      else toast("题卡已变动或有重复题号，请在原卷中核对。", "info");
    },
  });
  $("paperContinueAi").addEventListener("click", () => {
    $("paperMenu").open = false;
    void continueAiCut();
  });
  $("renameNudge").addEventListener("click", openRenameDialog);
  $("settingsConfirmStructure").addEventListener("click", () => closeSettingsThen(confirmStructure));
  $("settingsSplit").addEventListener("click", () => closeSettingsThen(openSplitDialog));
  $("settingsArchive").addEventListener("click", () => closeSettingsThen(archivePaper));
  $("settingsTrashPaper")?.addEventListener("click", () => closeSettingsThen(moveCurrentPaperToTrash));
  $("settingsDelete").addEventListener("click", () => closeSettingsThen(deletePaper));
  $("questionTrash").addEventListener("click", openQuestionTrash);
  $("approveAllGreen").addEventListener("click", approveAllGreen);
  $("approveTextDirect")?.addEventListener("click", approveTextDirect);
  $("publishCutImages")?.addEventListener("click", publishCutImages);

  function renderPublishButton(c = counts(), structureBlocked = state.paper?.status === "needs_grouping") {
    const button = $("publishButton");
    button.hidden = true;
    const running = state.publishing && state.publishing.paperId === state.paperId ? state.publishing : null;
    button.classList.toggle("is-busy", Boolean(running));
    button.setAttribute("aria-busy", String(Boolean(running)));
    if (running) {
      button.disabled = true;
      button.textContent = `正在入库 ${running.done} / ${running.total} 题…`;
      return;
    }
    button.disabled = !c.unpublished || structureBlocked;
    button.textContent = c.unpublished ? `入库（${c.unpublished} 题）` : "入库";
  }

  // 一次送 20 题：一本书几百题时，按钮上能看到入库到了哪里（1.10.5）。
  const PUBLISH_BATCH = 20;

  async function publish() {
    if (state.publishing) return;
    if (state.paper?.demo) {
      await confirmDialog({
        title: "示例试卷不会入库",
        text: "示例试卷只用来练习，不会进入正式题库。你自己的试卷逐题核对后打勾，通过即自动入库，可以搜索、组卷。",
        ok: "知道了"
      });
      teach({ type: "publish" });
      return;
    }
    const paperId = state.paperId;
    const ids = state.questions.filter((q) => isApproved(q) && !(q.publication && q.publication.up_to_date)).map((q) => q.id);
    const batches = [];
    for (let start = 0; start < ids.length; start += PUBLISH_BATCH) batches.push(ids.slice(start, start + PUBLISH_BATCH));
    if (!batches.length) batches.push(null);  // nothing new on screen: let the server check every approved card
    const data = { created: 0, unchanged: 0, problems: [] };
    state.publishing = { paperId, done: 0, total: ids.length };
    renderPublishButton();
    if (ids.length > PUBLISH_BATCH) toast(`正在入库 ${ids.length} 题，按钮上显示进度`);
    try {
      for (const batch of batches) {
        const result = await api(`/api/papers/${paperId}/publish`, { method: "POST", body: batch ? { question_ids: batch } : {} });
        data.created += result.created;
        data.unchanged += result.unchanged;
        data.problems.push(...result.problems);
        state.publishing.done += batch ? batch.length : 0;
        if (state.paperId === paperId) renderPublishButton();
      }
    } catch (error) {
      state.publishing = null;
      toast(data.created ? `已入库 ${data.created} 题，其余没完成：${error.message}` : error.message, "error");
      if (state.paperId === paperId) { renderPublishButton(); refreshPaper(); }
      loadPapers();
      return;
    }
    state.publishing.done = state.publishing.total;
    if (state.paperId === paperId) renderPublishButton();
    state.publishing = null;
    const parts = [];
    if (data.created) parts.push(`新入库 ${data.created} 题`);
    if (data.unchanged) parts.push(`${data.unchanged} 题内容没变`);
    if (data.problems.length) parts.push(`${data.problems.length} 题没入库：${data.problems.join("；")}`);
    toast(parts.join("，") || "没有需要入库的题", data.problems.length ? "error" : "success",
      data.created && !data.problems.length ? { label: "去题库看看", onClick: () => leaveFor("/eagle") } : null);
    // The button keeps its last count until the refreshed counts redraw it.
    if (state.paperId === paperId) refreshPaper();
    loadPapers();
  }

  $("publishButton").addEventListener("click", publish);

  // ---------------------------------------------------------------- 改字

  // 1.12.5：改字面板以前崩在构建过程中，异常被吞掉，只留下"点了没反应"
  // 而且 state.editing 里的 id 再也清不掉，那张卡本次会话再也开不了改字。
  // 这里不吞异常：崩了就当场说明，并把卡片恢复成没在改的样子。
  function openEditor(card, q, options) {
    try {
      openEditorPanel(card, q, options);
    } catch (error) {
      state.editing.delete(q.id);
      editGuard.release(q.id);
      card.querySelector(".editor")?.remove();
      // 1.12.7：顶栏和预览是整张卡的直接子元素，崩了也要一起收干净，
      // 否则左边试卷列表会一直消失、退不出全屏。
      card.querySelector(".editor-bar")?.remove();
      card.querySelector(".editor-preview-box")?.remove();
      document.body.classList.remove("qb-editing");
      card.classList.remove("editing");
      for (const [selector, hidden] of [[".rendered", false], [".card-actions", false], [".card-origin", false], [".card-toggle", false]]) {
        const node = card.querySelector(selector);
        if (node) node.hidden = hidden;
      }
      toast(`编辑面板没能打开：${error && error.message ? error.message : error}`, "error");
    }
  }

  function openEditorPanel(card, q, { prefill = null, regionInsert = null } = {}) {
    // 1.26.34：老师正在编辑这道题，助手别来动它。
    if (typeof hideLens === "function") hideLens();
    reportTeacherActivity(q.id, "editing");
    if (card.querySelector(".editor")) {
      if (prefill || regionInsert) toast("先保存或取消正在编辑的内容，再填入框选识读的结果", "error");
      card.querySelector(".stem-input")?.focus();
      return;
    }
    const H = window.QBEditorHelpers;
    state.editing.add(q.id);
    setCurrent(q.id);
    const editor = el("form", "editor");
    const typeSelect = el("select");
    Object.entries(TYPE_NAMES).forEach(([value, label]) => {
      const option = el("option", "", label);
      option.value = value;
      option.selected = value === q.question_type;
      typeSelect.append(option);
    });
    const stem = el("textarea", "stem-input");
    stem.value = q.stem;
    stem.rows = 2;
    stem.spellcheck = false;
    const fitStem = () => H.fitAutoHeight(stem, { minRows: 2, maxHeightPx: Math.round(window.innerHeight * 0.4) });
    const stemRow = el("label", "field");
    stemRow.append(el("span", "", "题干（公式用 $…$ 包住的 LaTeX）"), stem);
    if (regionInsert) {
      const insert = el("div", "region-read-insert");
      insert.append(el("p", "hint", "在题干里选中要改的文字，或点一下放置光标，再点“填入识读文字”。保存后生效。"));
      const value = el("div", "region-read-text");
      R.renderTypeset(value, regionInsert);
      insert.append(value, button("填入识读文字", "small primary", () => {
        const start = stem.selectionStart, end = stem.selectionEnd;
        stem.value = stem.value.slice(0, start) + regionInsert + stem.value.slice(end);
        stem.focus(); stem.setSelectionRange(start, start + regionInsert.length);
        stem.dispatchEvent(new Event("input", { bubbles: true }));
      }));
      stemRow.append(insert);
    }

    const stemToolbar = H.buildStemToolbar({
      stemInput: stem,
      typeSelect,
      onToast: toast,
      createEl: el
    });
    const tableTools = stemToolbar.element;

    let draftFigureUploading = false;
    let draftFigures = (q.figures || []).map((fig) => ({ ...fig }));
    async function uploadDraftFigureFiles(files, slot = "stem") {
      if (!files.length || draftFigureUploading) return;
      const targetSlot = slot === "stem" || OPTION_KEYS.includes(slot) ? slot : "stem";
      draftFigureUploading = true;
      try {
        for (const file of files) {
          if (!/image\/(png|jpeg|webp)/.test(file.type)) throw new Error("请选择 PNG、JPEG 或 WebP 图片");
          if (file.size > 12 * 1024 * 1024) throw new Error("题目配图较大，请压缩到 12 MB 以内再上传");
          const form = new FormData();
          form.append("image", file, file.name || "题目配图.png");
          form.append("slot", targetSlot);
          const result = await api(`/api/questions/${q.id}/figures/upload`, { method: "POST", form });
          const updated = result?.question;
          if (updated) {
            const prevDraft = draftFigures;
            q.figures = updated.figures || [];
            draftFigures = q.figures.map((fig, idx) => (prevDraft[idx] ? {
              ...fig,
              ...(prevDraft[idx].width_mm !== undefined ? { width_mm: prevDraft[idx].width_mm } : {}),
              ...(prevDraft[idx].layout ? { layout: prevDraft[idx].layout } : {}),
              ...(prevDraft[idx].align ? { align: prevDraft[idx].align } : {}),
              ...(prevDraft[idx].anchor ? { anchor: prevDraft[idx].anchor } : {}),
              ...(prevDraft[idx].anchor || (prevDraft[idx].slot === "stem" && prevDraft[idx].anchor_host === "analysis")
                ? { anchor_host: prevDraft[idx].anchor_host === "analysis" ? "analysis" : "stem" } : {}),
              ...(prevDraft[idx].row_group ? { row_group: prevDraft[idx].row_group } : {}),
            } : { ...fig }));
            q.figure_review = updated.figure_review;
            q.flags = updated.flags;
            q.state = updated.state;
            q.approved = updated.approved;
            q.content_revision = updated.content_revision;
            const idx = state.questions.findIndex((item) => item.id === q.id);
            if (idx >= 0) state.questions[idx] = { ...state.questions[idx], ...updated };
          }
          if (OPTION_KEYS.includes(targetSlot)) optionEditor.ensureKeyVisible(targetSlot);
          optionEditor.updateFigures(draftFigures);
          update();
          toast(targetSlot === "stem" ? "已添加为题干配图" : `已添加为选项 ${targetSlot} 配图`, "success");
        }
      } catch (error) {
        toast(error.message || "上传题目配图失败", "error");
      } finally {
        draftFigureUploading = false;
      }
    }

    const draftFigUploadLabel = el("label", "button quiet small", "上传题图");
    draftFigUploadLabel.title = "上传图片作为本题配图；在题干或选项框内按 Ctrl+V 也可直接粘贴截图";
    const draftFigUploadInput = el("input");
    draftFigUploadInput.type = "file";
    draftFigUploadInput.accept = "image/png,image/jpeg,image/webp";
    draftFigUploadInput.multiple = true;
    draftFigUploadInput.hidden = true;
    draftFigUploadInput.addEventListener("change", async () => {
      await uploadDraftFigureFiles(Array.from(draftFigUploadInput.files || []), "stem");
      draftFigUploadInput.value = "";
    });
    draftFigUploadLabel.append(draftFigUploadInput);
    tableTools.append(draftFigUploadLabel);

    const optionEditor = H.buildDynamicOptionEditor({
      optionKeys: OPTION_KEYS,
      initialOptions: q.options || {},
      initialFigures: q.figures || [],
      expectedCount: expectedOptionCount(q),
      createEl: el,
      shortcutRoot: editor,
      onToast: toast,
      onAdd: (_key, input) => { cursorSync?.attachInput(input); update(); },
      onRemove: () => { update(); },
      onChange: () => { update(); }
    });
    const optionBox = optionEditor.container;
    const optionInputs = optionEditor.inputs;

    const extra = el("details", "extra editor-answer-section");
    extra.open = true;
    extra.append(el("summary", "", "答案与解析（可选；入库后可在题库工作台单独编辑解析配图与版本）"));
    const answerHead = el("div", "editor-answer-head");
    answerHead.append(el("span", "editor-answer-subtitle", "支持 $...$ 公式；填空题多个空按顺序写在一个输入框内即可"));

    const answer = el("textarea", "editor-answer-input");
    answer.rows = 2;
    answer.value = q.answer || "";
    answer.spellcheck = false;
    const answerWrap = el("div", "editor-answer-field-wrap");
    answerWrap.append(answer);
    const answerRow = el("label", "field");
    answerRow.append(el("span", "", "答案"), answerWrap);

    const analysis = el("textarea", "editor-analysis-input");
    analysis.rows = 4;
    analysis.value = q.analysis || "";
    analysis.spellcheck = false;
    const analysisWrap = el("div", "editor-answer-field-wrap");
    analysisWrap.append(analysis);
    const analysisRow = el("label", "field");
    analysisRow.append(el("span", "", "解析"), analysisWrap);

    const fitAnswerBoxes = () => {
      H.fitAutoHeight(answer, { minRows: 2, maxHeightPx: 180 });
      H.fitAutoHeight(analysis, { minRows: 4, maxHeightPx: 320 });
    };

    answer.addEventListener("input", () => {
      answerWrap.classList.remove("is-ai-suggested");
      fitAnswerBoxes();
    });
    analysis.addEventListener("input", () => {
      analysisWrap.classList.remove("is-ai-suggested");
      fitAnswerBoxes();
    });

    const collectText = () => ({
      stem: stem.value,
      options: Object.fromEntries(OPTION_KEYS.map((k) => [k, optionInputs[k].value]).filter(([, v]) => v.trim())),
      question_type: typeSelect.value,
      answer: answer.value,
      analysis: analysis.value
    });
    const collectFigurePatches = () => (
      draftFigures.length && window.QBFigureWysiwyg?.buildDisplayPatches
        ? window.QBFigureWysiwyg.buildDisplayPatches(draftFigures)
        : []
    );
    const collect = () => ({
      ...collectText(),
      ...(draftFigures.length ? { figure_display: collectFigurePatches() } : {})
    });

    const aiWidget = H.createAiRecommendWidget({
      QB: R,
      createEl: el,
      onToast: toast,
      checkApiReady: async () => {
        try {
          const data = await api("/api/settings/library-ai");
          return {
            ready: data?.api_ready === true,
            configured: data?.configured === true,
            message: data?.api_ready === true ? "" : data?.unverified_reason || data?.message || ""
          };
        } catch {
          return null;
        }
      },
      testApi: () => api("/api/settings/library-ai/test", { method: "POST", body: { confirm: true } }),
      getEndpoint: () => `/api/questions/${q.id}/recommend-answer`,
      getPayload: () => {
        const draft = collect();
        return {
          stem: draft.stem,
          options: draft.options,
          question_type: draft.question_type,
          body_mode: q.body_mode || "text"
        };
      },
      hasExistingContent: () => Boolean(answer.value.trim() || analysis.value.trim()),
      applyResult: (result) => {
        if (result.answer !== undefined) answer.value = result.answer || "";
        if (result.analysis !== undefined) analysis.value = result.analysis || "";
        fitAnswerBoxes();
        update();
      },
      markAiDraft: (flag) => {
        answerWrap.classList.toggle("is-ai-suggested", Boolean(flag) && Boolean(answer.value.trim()));
        analysisWrap.classList.toggle("is-ai-suggested", Boolean(flag) && Boolean(analysis.value.trim()));
        syncDirtyBadge();
      },
      onOpenSettings: async (url) => {
        if (await discardEdits([q.id])) window.location.assign(url);
      }
    });
    answerHead.append(aiWidget.button);
    extra.append(answerHead, aiWidget.status, aiWidget.previewBox, answerRow, analysisRow);

    const previewBox = el("div", "editor-preview-box");
    const preview = el("div", "editor-preview");
    const positionHint = window.QBShortcutHelp?.hintDismissed?.("editor-position")
      ? el("p", "editor-position-hint", "") : el("p", "editor-position-hint", "点击输入框可定位文字；点击预览里的配图可像 Word 一样拖角缩放与调整环绕位置。");
    positionHint.hidden = !positionHint.textContent;
    previewBox.append(el("p", "preview-label", "预览 · 随输入实时更新（点图可拖角缩放/换位）"), positionHint, preview);
    const editorFigWysiwyg = window.QBFigureWysiwyg?.attach
      ? window.QBFigureWysiwyg.attach(preview, {
        getFigures: () => draftFigures,
        getStem: () => stem.value,
        onChange: (nextFigures) => {
          draftFigures = nextFigures;
          update();
        }
      })
      : null;

    const editableSiblings = () => [...document.querySelectorAll(".card:not(.compact)")]
      .map((node) => state.questions.find((item) => String(item.id) === node.dataset.id)).filter(Boolean);
    const siblings = editableSiblings();
    const here = siblings.findIndex((item) => item.id === q.id);
    const jump = async (delta) => {
      const list = editableSiblings();
      const from = list.findIndex((item) => item.id === q.id);
      const other = list[from + delta];
      if (!other) return;
      if (state.editing.has(other.id)) { toast("那道题正在编辑，先保存或取消", "error"); return; }
      if (!(await discardEdits([q.id]))) return;
      const target = document.querySelector(`.card[data-id="${other.id}"]`);
      if (!target) { toast("那道题刚刚变了，请再点一次", "error"); return; }
      openEditor(target, other);
    };

    const initialTextSnapshot = JSON.stringify(collectText());
    const initialSnapshot = JSON.stringify(collect());
    const folded = state.questions.length - siblings.length;
    const barObj = H.buildEditorBar({
      createEl: el,
      backLabel: "← 返回",
      backTitle: "回到审核列表；有未保存的改动会先确认（Esc）",
      onBack: () => discardEdits([q.id]),
      countText: `第 ${q.number} 题 / 共 ${state.questions.length} 题`,
      foldedCount: folded,
      onPrev: () => jump(-1),
      onNext: () => jump(1),
      prevDisabled: here <= 0,
      nextDisabled: here < 0 || here >= siblings.length - 1,
      typeSelect,
      saveLabel: "保存",
      saveTitle: "Ctrl+Enter / Ctrl+S 保存 · Esc 返回",
      onSave: () => editor.requestSubmit()
    });
    const { bar, saveButton, setBadge } = barObj;
    const syncDirtyBadge = () => {
      const changed = JSON.stringify(collect()) !== initialSnapshot;
      setBadge(changed ? "● 未保存修改" : "", changed ? "dirty" : "neutral");
    };

    editor.append(stemRow, tableTools, optionBox, extra);

    editGuard.track(q.id, collect, () => close(), () => stem.focus({ preventScroll: true }));
    const buildInputsMap = () => new Map([
      [stem, "stem"],
      [answer, "answer"],
      [analysis, "analysis"],
      ...OPTION_KEYS.map((key) => [optionInputs[key], key])
    ]);
    const fieldName = (field) => ({ stem: "题干", answer: "答案", analysis: "解析" }[field] || `${field} 选项`);
    const cursorSync = H.bindPreviewCursorSync({
      R,
      preview,
      positionHint,
      fieldLabel: fieldName,
      getInputsMap: buildInputsMap,
      initialInput: stem
    });

    let frame = 0;
    const update = (event) => {
      const map = buildInputsMap();
      if (event?.target && map.has(event.target)) cursorSync.setActiveInput(event.target);
      optionEditor.syncVisibility(typeSelect.value, draftFigures);
      stemToolbar.syncTypeState();
      syncDirtyBadge();
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const data = collect();
        const scroll = { top: preview.scrollTop, left: preview.scrollLeft };
        R.renderQuestion(
          preview,
          { ...content(q), ...data, figures: draftFigures, body_mode: "text", options: optionBox.hidden ? {} : data.options },
          { showNumber: false, showAnswer: "open", trackSource: true }
        );
        preview.scrollTop = scroll.top;
        preview.scrollLeft = scroll.left;
        editorFigWysiwyg?.refresh();
        cursorSync.showPosition();
      });
    };

    const handleResize = () => {
      fitStem();
      fitAnswerBoxes();
      cursorSync.updatePosition();
    };
    editor.addEventListener("input", update);
    editor.addEventListener("change", update);
    stem.addEventListener("input", fitStem);
    window.addEventListener("resize", handleResize);
    editor.addEventListener("paste", (event) => {
      let files = Array.from(event.clipboardData?.items || [])
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter(Boolean);
      if (!files.length) {
        files = Array.from(event.clipboardData?.files || [])
          .filter((file) => String(file?.type || "").startsWith("image/"));
      }
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      const active = document.activeElement;
      if (active === answer || active === analysis) {
        toast("答案与解析配图请先保存并通过入库，在题库编辑页中直接粘贴或上传", "info");
        return;
      }
      const optKey = OPTION_KEYS.find((k) => optionInputs[k] === active);
      void uploadDraftFigureFiles(files, optKey || "stem");
    });
    editor.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return;
      if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        discardEdits([q.id]);
      } else if (
        ((event.key === "Enter" || event.key.toLowerCase() === "s") && (event.ctrlKey || event.metaKey) && !event.shiftKey)
      ) {
        event.preventDefault();
        if (!event.repeat) editor.requestSubmit();
      } else if (event.key.toLowerCase() === "c" && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && !QBUpload.isEditingTarget(event.target)) {
        event.preventDefault();
        openClipboardRead(q);
      }
    });
    editor.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (editGuard.hasSaving([q.id])) return;
      saveButton.disabled = true;
      editGuard.setSaving(q.id, true);
      try {
        const textData = collectText();
        const textChanged = JSON.stringify(textData) !== initialTextSnapshot;
        const figurePatches = collectFigurePatches();
        if (!textChanged && figurePatches.length) {
          const result = await api(`/api/questions/${q.id}/figure-display`, {
            method: "POST",
            body: { figures: figurePatches, by: "human" }
          });
          close(false);
          applyQuestion(result);
          toast("已保存配图大小与位置（未改动题面文字，原审批状态保留）", "success");
          setCurrent(q.id, { focus: true });
          return;
        }
        const data = { ...textData, ...(figurePatches.length ? { figure_display: figurePatches } : {}) };
        if (optionBox.hidden) data.options = {};
        const result = await api(`/api/questions/${q.id}/text`, { method: "POST", body: { ...data, approve: false } });
        close(false);
        applyQuestion(result);
        if (deferredFigureRefresh && state.editing.size === 0) {
          deferredFigureRefresh = false;
          void refreshPaper();
        }
        toast(q.approved ? "已保存并撤销旧审批；请核对原卷后重新标记通过" : "已保存；请核对原卷后标记通过", "success");
        teach({ type: "text", number: q.number, stem: result.question?.stem || "" });
        setCurrent(q.id, { focus: true });
      } catch (error) {
        toast(error.message, "error");
        saveButton.disabled = false;
        editGuard.setSaving(q.id, false);
      }
    });
    function close(rerender = true) {
      aiWidget.abort();
      editorFigWysiwyg?.destroy();
      cursorSync.teardown();
      editGuard.release(q.id);
      state.editing.delete(q.id);
      card.classList.remove("editing");
      editor.dispatchEvent(new Event("qb:editor-teardown"));
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", handleResize);
      previewBox.remove();
      bar.remove();
      editor.remove();
      document.body.classList.remove("qb-editing");
      card.querySelector(".rendered").hidden = false;
      card.querySelector(".card-actions").hidden = false;
      if (toggle) toggle.hidden = false;
      if (rerender) { state.rendered.delete(q.id); renderCards(); document.querySelector(`.card[data-id="${q.id}"]`)?.focus({ preventScroll: true }); }
      if (deferredFigureRefresh && state.editing.size === 0) {
        deferredFigureRefresh = false;
        void refreshPaper();
      }
    }
    const toggle = card.querySelector(".card-toggle");
    if (toggle) toggle.hidden = true;
    card.querySelector(".rendered").hidden = true;
    card.querySelector(".card-actions").hidden = true;
    const originLine = card.querySelector(".card-origin");
    if (originLine) originLine.hidden = true;
    card.querySelector(".reads")?.remove();
    card.append(bar, previewBox);
    card.querySelector(".card-body").append(editor);
    card.classList.add("editing");
    document.body.classList.add("qb-editing");
    let prefilled = null;
    let prefillSelection = null;
    if (prefill) {
      if (OPTION_KEYS.includes(prefill.field)) optionEditor.ensureKeyVisible(prefill.field);
      const target = Array.from(buildInputsMap()).find(([, field]) => field === prefill.field)?.[0];
      const replacement = target && QBEdits.reviewedPrefill(target.value, prefill);
      if (replacement) {
        prefilled = target;
        target.value = replacement.value;
        prefillSelection = [replacement.start, replacement.end];
        prefilled.classList.add("prefilled");
        target.title = "框选识读读出来的字，请对照原卷后保存";
        if (target === answer || target === analysis) extra.open = true;
      } else toast("原题文字或替换范围已经变化，未填入识读结果；请重新核对", "error");
    }
    fitStem();
    fitAnswerBoxes();
    update();
    (prefilled || stem).focus({ preventScroll: true });
    if (prefillSelection) prefilled.setSelectionRange(...prefillSelection);
  }

  // ---------------------------------------------------------------- 框选识读（1.10.2）
  // 1.26.33：这一路现在只做一件事 —— 在原卷上框一块，读出来，抄到剪贴板。
  // 快捷键 C：审核页、放大对照页按 C 都到这里；题库页按 C 会带着这道题跳过来。
  function openClipboardRead(q) {
    if (!q) { toast("先选中一道题，才能在原卷上框选识别", "error"); return; }
    openPageDialog("read", q);
  }

  const regionSubmissions = new Map();
  const regionWaits = new Map();
  const regionLocalFailures = new Map();
  const cancelledRegionTokens = new Set();
  const cancelledRegionIds = new Set();
  function regionWaitKey(questionId, read) { return `${questionId}:${read?.id ?? read?.client_request_id ?? "pending"}`; }

  function hasRegionReadSubmission(questionId) { return regionSubmissions.has(questionId); }

  function cancelServerRegion(questionId, read = {}, clientRequestId = null) {
    const body = {};
    if (read.id != null) body.read_id = read.id;
    if (clientRequestId || read.client_request_id) body.client_request_id = clientRequestId || read.client_request_id;
    return QBRegionWait.boundedRequest((signal) => api(`/api/questions/${questionId}/region-read`, {
      method: "DELETE", body, signal
    }), { timeoutMs: 10000 });
  }

  function cancelRegionReadSubmission(questionId) {
    const submission = regionSubmissions.get(questionId);
    if (!submission) return false;
    cancelledRegionTokens.add(submission.token);
    submission.controller.abort();
    regionSubmissions.delete(questionId);
    cancelServerRegion(questionId, {}, submission.token).catch((error) => {
      toast(`本机已结束等待，后台取消尚未确认：${error.message} 迟到结果不会填入原题。`, "error");
    });
    return true;
  }

  function expireRegionWait(questionId, key) {
    const wait = regionWaits.get(key);
    if (!wait || wait.error) return;
    wait.error = wait.read.status === "queued"
      ? "读题后台没有及时开始，本次等待已结束。请检查软件是否仍在运行，或手动编辑；原题没有改变。"
      : "读题服务超过等待时限，本次识读已结束。可稍后重试或手动编辑；原题没有改变。";
    clearTimeout(wait.timer);
    regionLocalFailures.set(questionId, { key, read: wait.read, error: wait.error });
    const current = questionById(questionId);
    if (current && regionWaitKey(questionId, current.region_read) === key) {
      state.questions = state.questions.map((question) => question.id === questionId ? normalizeRegionRead(question) : question);
      state.rendered.delete(questionId);
      renderCards();
    }
    cancelServerRegion(questionId, wait.read).catch((error) => {
      toast(`已结束本机等待，后台取消尚未确认：${error.message}`, "error");
    });
  }

  function normalizeRegionRead(question) {
    const read = question.region_read;
    if (!read) {
      const failed = regionLocalFailures.get(question.id);
      return failed ? { ...question, region_read: { ...failed.read, status: "failed", text: "", error: failed.error } } : question;
    }
    const key = regionWaitKey(question.id, read);
    if (cancelledRegionIds.has(key) || cancelledRegionTokens.has(read.client_request_id)) {
      return { ...question, region_read: null };
    }
    if (regionLocalFailures.get(question.id)?.key !== key) regionLocalFailures.delete(question.id);
    let wait = regionWaits.get(key);
    if (!wait) {
      wait = { observedAt: Date.now(), read, timer: null, error: "" };
      regionWaits.set(key, wait);
    }
    if ((read.revision != null && !QBRegionWait.sameVersion(question, read.revision)) || read.recommendation?.status === "stale") {
      wait.error = "题目已修改，这次识读属于旧版本，请重新框选。原题没有改变。";
      regionLocalFailures.set(question.id, { key, read, error: wait.error });
    }
    if (wait.error) {
      clearTimeout(wait.timer);
      return { ...question, region_read: { ...read, status: "failed", text: "", error: wait.error } };
    }
    if (["queued", "running"].includes(read.status)) {
      wait.read = read;
      if (!wait.timer) wait.timer = setTimeout(() => expireRegionWait(question.id, key),
        Math.max(0, QBRegionWait.deadline(read, wait.observedAt) - Date.now()));
    } else {
      clearTimeout(wait.timer); wait.timer = null;
    }
    return question;
  }

  async function queueRegionRead(q, box, target) {
    cancelRegionReadSubmission(q.id);
    const submission = { controller: new AbortController(), token: crypto.randomUUID(),
      paperId: state.paperId, revision: q.content_revision || 0 };
    regionSubmissions.set(q.id, submission);
    try {
      const data = await QBRegionWait.boundedRequest((signal) => api(`/api/questions/${q.id}/region-read`, {
        method: "POST", body: { page_idx: box.page_idx, bbox: box.bbox, target,
          revision: submission.revision, client_request_id: submission.token }, signal
      }), { signal: submission.controller.signal });
      if (regionSubmissions.get(q.id) !== submission || cancelledRegionTokens.has(submission.token)) throw QBRegionWait.abortError();
      if (state.paperId !== submission.paperId || !QBRegionWait.sameVersion(questionById(q.id), submission.revision)) {
        cancelledRegionTokens.add(submission.token);
        cancelServerRegion(q.id, data.question?.region_read || {}, submission.token).catch(() => {});
        throw new Error("题目已经变化，本次识读未采用。请重新打开原卷框选。");
      }
      if (!data.question?.region_read) throw new Error("本次识读没有开始，请重新框选；原题没有改变。");
      data.question = normalizeRegionRead(data.question);
      applyQuestion(data);
      return data;
    } catch (error) {
      if (error.name === "TimeoutError" || error.name === "AbortError") {
        if (!cancelledRegionTokens.has(submission.token)) {
          cancelledRegionTokens.add(submission.token);
          cancelServerRegion(q.id, {}, submission.token).catch((cancelError) => {
            toast(`本机已结束等待，后台取消尚未确认：${cancelError.message}`, "error");
          });
        }
      }
      throw error;
    } finally {
      if (regionSubmissions.get(q.id) === submission) regionSubmissions.delete(q.id);
    }
  }

  function regionReadPending(q) {
    return Boolean(q.region_read && ["queued", "running"].includes(q.region_read.status));
  }

  async function dismissRegionRead(q) {
    const read = q.region_read;
    const submission = regionSubmissions.get(q.id);
    if (submission && (!read || submission.token === read.client_request_id)) cancelRegionReadSubmission(q.id);
    if (read) {
      const key = regionWaitKey(q.id, read);
      cancelledRegionIds.add(key);
      if (read.client_request_id) cancelledRegionTokens.add(read.client_request_id);
      clearTimeout(regionWaits.get(key)?.timer);
    }
    regionLocalFailures.delete(q.id);
    const latest = questionById(q.id) || q;
    if (!latest.region_read || !read || regionWaitKey(q.id, latest.region_read) === regionWaitKey(q.id, read)) {
      applyQuestion({ question: { ...latest, region_read: null } });
    }
    try {
      const data = await cancelServerRegion(q.id, read || {});
      const current = questionById(q.id);
      if (data.question && current && QBRegionWait.sameVersion(current, data.question.content_revision)) applyQuestion(data);
    } catch (error) { toast(`已结束本机等待，后台取消尚未确认：${error.message} 迟到结果不会填入原题。`, "error"); }
  }

  function fillRegionRead(card, q, target = null) {
    const read = q.region_read;
    if (!read?.text) return;
    if (!target && read.target === "auto") {
      const prefill = QBRegionAssist.recommendedPrefill(q, read);
      if (!prefill) { toast("位置建议已经失效，请重新识读或手动选择位置", "error"); return; }
      openEditor(card, q, { prefill });
      return;
    }
    target = target || read.target;
    if (OPTION_KEYS.includes(target)) {
      openEditor(card, q, { prefill: { field: target, value: read.text } });
      return;
    }
    openEditor(card, q, { regionInsert: read.text });
  }

  // 1.26.33：读完就抄进剪贴板；抄不进去（窗口没焦点、浏览器不给）时给一个按钮，
  // 让老师自己按一下 —— 按钮在鼠标点击里，浏览器一定肯给。
  // 抄的动作挂在数据上（每次识读的结果一出现就抄），不挂在画卡片上：
  // 老师正在改字时卡片不会重画，挂在画卡片上就抄不成了。
  const clipboardCopies = new Map();
  function clipboardCopyKey(questionId, read) { return `${questionId}:${read?.id ?? read?.client_request_id ?? "pending"}`; }

  function autoCopyClipboardReads(questions) {
    for (const q of questions || []) {
      const read = q?.region_read;
      if (!read || read.target !== "clipboard" || read.status !== "done" || !read.text) continue;
      const key = clipboardCopyKey(q.id, read);
      if (clipboardCopies.has(key)) continue;
      clipboardCopies.set(key, { pending: true });
      void QBClipboard.copyText(read.text).then((result) => {
        clipboardCopies.set(key, result);
        state.rendered.delete(q.id);
        renderCards();
      });
    }
  }

  function clipboardCopyBlock(q, read) {
    const block = el("div", "region-clipboard");
    const note = el("p", "hint", "");
    const copy = button("复制到剪贴板", "small primary", async () => {
      const result = await QBClipboard.copyText(read.text);
      clipboardCopies.set(clipboardCopyKey(q.id, read), result);
      note.textContent = clipboardCopyNote(result);
      copy.textContent = result.ok ? "再复制一次" : "复制到剪贴板";
    });
    block.append(note, copy);
    const done = clipboardCopies.get(clipboardCopyKey(q.id, read));
    note.textContent = clipboardCopyNote(done);
    if (done?.ok) copy.textContent = "再复制一次";
    return block;
  }

  function clipboardCopyNote(result) {
    if (!result) return "读完会直接复制到剪贴板。";
    if (result.pending) return "正在复制到剪贴板…";
    if (result.ok) return "已复制到剪贴板，可以直接粘贴（Ctrl+V）。";
    return result.error || "没有复制成功，请点「复制到剪贴板」自己复制。";
  }

  function regionReadPanel(card, q) {
    const read = q.region_read;
    if (!read) return null;
    const panel = el("section", `region-read ${read.status}`);
    const head = el("div", "region-read-head");
    head.append(el("strong", "", read.target === "clipboard"
      ? "框选识读 · 复制到剪贴板"
      : `框选识读 · ${read.target_name || read.target}`));
    panel.append(head);
    if (regionReadPending(q)) {
      panel.append(el("p", "hint", read.status === "queued"
        ? "已提交，等待读题后台开始。原题没有改变。"
        : "AI 正在读框里的字，原题没有改变。"));
      panel.append(el("p", "hint", `本次最多等待 ${Number(read.timeout_seconds) || QBRegionWait.JOB_TIMEOUT_MS / 1000} 秒，超时会结束等待；可随时取消识读。`));
    } else if (read.status === "failed") {
      panel.append(el("p", "region-read-error", read.error || "没读出来"));
    } else {
      const text = el("div", "region-read-text");
      R.renderTypeset(text, read.text);
      panel.append(text);
      if (read.engine) panel.append(el("p", "hint", read.target === "clipboard"
        ? `${read.engine} 读了框里的这一块；请对照原卷确认后再用`
        : `${read.engine} 读了框里的这一块；请对照原卷确认后再填入`));
    }
    const actions = el("div", "region-read-actions");
    if (read.status === "done" && read.text) {
      if (read.target === "clipboard") {
        panel.append(clipboardCopyBlock(q, read));
      } else if (read.target === "auto") {
        const r = read.recommendation || {};
        const prefill = QBRegionAssist.recommendedPrefill(q, read);
        const suggestion = el("div", "region-recommendation");
        if (prefill) {
          suggestion.append(el("strong", "", `建议替换：${prefill.field === "stem" ? "题干中的这一段" : `选项 ${prefill.field}`}`),
            el("p", "hint", r.why || "请对照原卷与下面的替换内容，确认位置后填入编辑。"));
          const comparison = el("div", "region-location-comparison");
          [["替换前", r.before || "（原选项为空）", "region-location-before"],
            ["替换后", r.after, "region-location-after"]].forEach(([label, value, className]) => {
            const part = el("div", className);
            part.append(el("p", "hint", label));
            const body = el("div");
            R.renderTypeset(body, value);
            part.append(body);
            comparison.append(part);
          });
          suggestion.append(comparison);
          const position = el("details", "region-location-context");
          position.append(el("summary", "", "查看完整替换位置"));
          const location = el("div", "paper");
          R.renderQuestion(location, content(q), { showNumber: false, showAnswer: "none",
            marks: { [prefill.field]: [{ start: prefill.start, end: prefill.end, kind: "region-location", exact: true }] } });
          position.append(location);
          suggestion.append(position);
          actions.append(button("确认位置并填入编辑", "small primary", () => fillRegionRead(card, q)));
        } else {
          suggestion.append(el("strong", "", r.status === "stale" ? "题目已改过，这次位置建议已失效" : "没有确定的替换位置"),
            el("p", "hint", r.why || "识读文字已保留。可以重新框选，或手动选择它属于哪一部分。"));
        }
        const manual = el("div", "region-manual-target");
        manual.append(el("strong", "", "这段文字放在哪里？"));
        const destinations = el("div", "region-read-actions");
        destinations.append(button("放到题干", "small", () => fillRegionRead(card, q, "stem")));
        OPTION_KEYS.filter(key => ["A", "B", "C", "D"].includes(key) || q.options?.[key] || q.region_read?.target === key).forEach(key => {
          destinations.append(button(`填到选项 ${key}`, "small", () => fillRegionRead(card, q, key)));
        });
        manual.append(destinations, el("p", "hint", "选项会替换整个选项；题干可在编辑中选择替换的一段。填入后保存即可。"));
        suggestion.append(manual);
        panel.append(suggestion);
      } else {
        const label = read.target === "stem" ? "放到题干" : `填到${read.target_name || read.target}`;
        actions.append(button(label, "small primary", () => fillRegionRead(card, q)));
      }
    }
    if (read.status === "failed") actions.append(button("手动编辑", "small", () => openEditor(card, q)));
    actions.append(button("重新框", "small", () => openPageDialog("read", q)),
      button(regionReadPending(q) ? "取消识读" : "关闭", "small quiet", () => dismissRegionRead(q)));
    panel.append(actions);
    return panel;
  }

  // ---------------------------------------------------------------- 原卷页面上拖框（调整范围 / 配图 / 补一题）

  const dialog = {
    mode: null, question: null, boxes: [], page: 0, drag: null, sketch: null,
    tool: "draw",
    history: [], future: [],
    zoom: 1, zoomMode: "width", zoomFrame: 0, spacePan: false, imageReady: false,
    slotTarget: null, slotAnchor: null, pendingFigure: null, ignoredCandidates: new Set(),
    saving: false, closing: false, active: false, reopenIntent: null,
    paperId: null, lastPage: null, session: 0, layoutFocus: null, layoutCenterMargins: false, layoutReturnContext: null
  };
  const originalLayout = window.QBOriginalLayout?.createController({
    sourceFrames: window.QBIntakeSplitCanvas?.sourceFrames,
    dialog, state, $, el, button, api, toast, cropView, renderStage, renderPageTabs, goToDialogPage,
    pointFrom, placeBox, setCropSaving, trackCropDraft, confirmDialog, TYPE_NAMES, questionCompare, rereadQuestion, isApproved,
    deleteQuestion, questionDeleteBlockReason, restoreDeletedBatch,
    returnReview: (questionId) => returnFromOriginalLayout(questionId, false),
    reviewQuestion: (questionId) => returnFromOriginalLayout(questionId, true),
    closeWorkspace: () => closePageDialog(),
    onCutSaved: (number) => { if (state.paper?.demo) teach({ type: "cut", number }); },
    ensureSourcesReady: (ids) => discardEdits(ids.filter((id) => state.editing.has(id))),
    applyCanonical(data) {
      if (data.paper) updatePaperFromResponse(data.paper);
      if (Array.isArray(data.questions)) {
        state.questions = data.questions.map(normalizeRegionRead);
        state.rendered.clear();
        const ids = new Set(state.questions.map((q) => q.id));
        for (const id of state.editing.keys()) if (!ids.has(id)) state.editing.delete(id);
        if (state.current !== null && !ids.has(state.current)) state.current = state.questions[0]?.id ?? null;
      }
      renderPaper();
    },
    async reloadCanonical() {
      const id = state.paperId;
      const data = await api(`/api/papers/${id}`);
      if (state.paperId !== id) throw new Error("已切换试卷");
      originalLayoutHostApply(data);
    }
  });
  function originalLayoutHostApply(data) {
    if (data.paper) updatePaperFromResponse(data.paper);
    if (Array.isArray(data.questions)) { state.questions = data.questions.map(normalizeRegionRead); state.rendered.clear(); }
    renderPaper();
  }
  async function returnFromOriginalLayout(questionId = null, explicitTarget = false) {
    const paperId = state.paperId;
    const context = dialog.layoutReturnContext;
    if ($("pageDialog").open) closePageDialog();
    if (state.paperId !== paperId) return false;
    if (state.paper?.demo && !explicitTarget) teach({ type: "cutComplete" });
    if (explicitTarget && questionById(questionId)) {
      focusCutReview(questionId);
      return true;
    }
    if (context && (context.current != null || context.viewport?.questionId != null)) {
      restoreReviewState(context);
      return true;
    }
    const fallback = questionById(questionId) || questionById(state.current);
    if (fallback || state.questions.length) focusCutReview(fallback?.id ?? null);
    else $("cutReadingStage").scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }
  let pageOpenIntent = 0;
  const CROP_EDIT_KEY = "original-crop";
  const CROP_GUIDANCE_PREF = "qb-crop-guidance";
  let cropGuidanceEnabled = readPref(CROP_GUIDANCE_PREF, "1") !== "0";
  let cropGuidanceText = "";

  function cropSnapshot() {
    if (dialog.layoutWorkspace) return originalLayout.snapshot();
    return { ...QBManualCrop.cropDraftSnapshot(dialog.boxes, dialog.mode === "new" ? $("numberInput").value : "",
      dialog.mode === "new" ? $("groupSelect").value : "", dialog.ignoredCandidates),
      question_type: dialog.mode === "new" ? $("cropTypeSelect").value : "" };
  }

  function trackCropDraft() {
    dialog.cropBaseline = JSON.stringify(cropSnapshot());
    if (!dialog.layoutWorkspace) freezeCropDraftClassification();
    editGuard.release(CROP_EDIT_KEY);
    if (dialog.mode === "view" && !dialog.layoutWorkspace) return;
    editGuard.track(CROP_EDIT_KEY, cropSnapshot, () => {
      editGuard.release(CROP_EDIT_KEY);
      closePageDialog({ preserveIntent: dialog.reopenIntent === pageOpenIntent });
    }, () => $("pageStage").focus({ preventScroll: true }));
  }

  function syncCropDraftClassification() {
    if (!state.paper) return;
    const current = counts();
    renderFilters(current);
    renderMeter(current);
  }

  function clearCropDraftAttention({ deferRender = false } = {}) {
    const id = dialog.question?.id;
    const frozen = state.cropDraftAttention.get(id);
    if (id == null || !frozen || !state.cropDraftAttention.delete(id)) return false;
    const q = questionById(id) || dialog.question;
    const approved = isApproved(q);
    const changed = frozen.dirty || frozen.wasDirty
      || frozen.todo !== needsCheck(q) || frozen.green !== needsGeneralReview(q)
      || frozen.approved !== approved || frozen.ai !== isAiApproved(q)
      || frozen.waiting !== (q.state === "waiting" || q.state === "reading")
      || frozen.red !== (!approved && q.state === "red")
      || frozen.unpublished !== (approved && !(q.publication && q.publication.up_to_date));
    // An untouched editor with unchanged backend classification needs no card
    // invalidation, full-list scan or count recomputation when it closes.
    if (!deferRender || changed) state.rendered.delete(id);
    if (!deferRender) syncCropDraftClassification();
    return !deferRender || Boolean(changed);
  }

  function freezeCropDraftClassification() {
    const id = dialog.question?.id;
    if (id == null || !["figures", "regions"].includes(dialog.mode) || !$("pageDialog").open
      || dialog.paperId !== state.paperId || state.cropDraftAttention.has(id)) return;
    const q = questionById(id) || dialog.question;
    const approved = isApproved(q);
    // Freeze the entering classification for this editor session. Local
    // drafts must neither move a card nor disagree with its filter count.
    state.cropDraftAttention.set(id, {
      dirty: false, wasDirty: false, todo: needsCheck(q), green: needsGeneralReview(q), approved,
      ai: isAiApproved(q), waiting: q.state === "waiting" || q.state === "reading",
      red: !approved && q.state === "red",
      unpublished: approved && !(q.publication && q.publication.up_to_date)
    });
  }

  function updateCropDraftAttention() {
    const id = dialog.question?.id;
    if (id == null || !["figures", "regions"].includes(dialog.mode) || !$("pageDialog").open
      || dialog.paperId !== state.paperId || !dialog.cropBaseline) return;
    const needsAttention = Boolean(dialog.sketch || dialog.pendingFigure
      || JSON.stringify(cropSnapshot()) !== dialog.cropBaseline);
    freezeCropDraftClassification();
    const frozen = state.cropDraftAttention.get(id);
    if (!frozen || frozen.dirty === needsAttention) return;
    frozen.dirty = needsAttention;
    if (needsAttention) frozen.wasDirty = true;
  }

  function releasePageDialog() {
    if (!dialog.active || $("pageDialog").open) return;
    if (dialog.layoutWorkspace) originalLayout.close();
    dialog.layoutReturnContext = null;
    dialog.active = false;
    dialog.session += 1;
    dialog.lastPage = dialog.page;
    cancelFigureSketch();
    const clearedAttention = clearCropDraftAttention({ deferRender: true });
    editGuard.release(CROP_EDIT_KEY);
    if (dialog.zoomFrame) cancelAnimationFrame(dialog.zoomFrame);
    dialog.zoomFrame = 0;
    clearPagePanKey();
    if (dialog.drag) dialog.drag();
    closeFigureSlotMenu({ cancelPending: true, rerender: false });
    dialog.imageReady = false;
    if (dialog.saving) setCropSaving(false);
    // Detach the large page and stitched previews immediately. Hidden
    // dialogs otherwise keep downloading/decoding them after the user exits.
    ["pageStage", "pageCropPreviewBody", "regionPieces"].forEach((id) => {
      const host = $(id);
      host.querySelectorAll("img").forEach((image) => image.removeAttribute("src"));
      host.replaceChildren();
    });
    showCropGuide("");
    if (clearedAttention) {
      const paperId = state.paperId, session = dialog.session;
      // A timer queued directly from the close event can run before paint.
      // Let the closed dialog paint first, then rebuild only if this exact
      // editor session still owns the cleanup. A reopened editor is untouched.
      requestAnimationFrame(() => setTimeout(() => {
        if (state.paperId !== paperId || dialog.session !== session || dialog.active) return;
        syncCropDraftClassification();
        renderCards();
      }, 0));
    }
  }

  function closePageDialog({ preserveIntent = false } = {}) {
    if (!preserveIntent) cancelPendingPageOpening();
    if ($("pageDialog").open) $("pageDialog").close();
    releasePageDialog();
  }

  async function requestPageDialogClose({ reopenIntent = null } = {}) {
    if (dialog.layoutWorkspace && originalLayout.hasUnknownSave()) {
      toast("保存结果尚未核实，请先重试查询，避免丢失本次调整", "error"); return false;
    }
    cancelFigureSketch();
    if (dialog.saving) {
      if (dialog.question && hasRegionReadSubmission(dialog.question.id)) {
        cancelRegionReadSubmission(dialog.question.id);
        setCropSaving(false);
        showCropResult("识读已取消，框选仍保留。");
      } else { toast("正在保存，请等保存完成", "error"); return false; }
    }
    if (reopenIntent === null) cancelPendingPageOpening();
    if (dialog.layoutWorkspace) {
      if (dialog.closing) return false;
      dialog.closing = true;
      try {
        const leave = await originalLayout.requestClose();
        if (leave) closePageDialog({ preserveIntent: reopenIntent === pageOpenIntent });
        return leave;
      } finally { dialog.closing = false; }
    }
    if (dialog.closing) return false;
    // No changes means no asynchronous leave flow or card rebuilding before
    // closing. Opening and immediately returning must respond at once.
    if (!dialog.cropBaseline || (!dialog.pendingFigure && JSON.stringify(cropSnapshot()) === dialog.cropBaseline)) {
      closePageDialog({ preserveIntent: reopenIntent === pageOpenIntent });
      return true;
    }
    dialog.closing = true;
    dialog.reopenIntent = reopenIntent;
    try {
      const leave = await editGuard.discard(() => confirmDialog({ title: "框选还没保存",
        text: "这些范围、片段顺序或配图归属还没保存。你可以继续调整，也可以丢弃本次改动。",
        ok: "丢弃改动", cancel: "继续调整", danger: true, focusCancel: true }), [CROP_EDIT_KEY]);
      if (leave) closePageDialog({ preserveIntent: reopenIntent === pageOpenIntent });
      return leave;
    } finally { dialog.closing = false; dialog.reopenIntent = null; }
  }

  function showCropResult(text, error = false) {
    const node = $("pageCropResult");
    node.textContent = text;
    node.hidden = !text;
    node.classList.toggle("error", error);
  }

  function showCropGuide(text) {
    cropGuidanceText = text;
    $("pageCropGuideText").textContent = text;
    $("pageCropGuide").hidden = !cropGuidanceEnabled || !text;
    $("pageGuidanceToggle").checked = cropGuidanceEnabled;
  }

  function setCropGuidanceEnabled(enabled) {
    cropGuidanceEnabled = Boolean(enabled);
    writePref(CROP_GUIDANCE_PREF, cropGuidanceEnabled ? "1" : "0");
    showCropGuide(cropGuidanceText);
  }
  $("pageGuidanceToggle").addEventListener("change", (event) => setCropGuidanceEnabled(event.target.checked));
  window.addEventListener("storage", (event) => {
    if (event.key !== CROP_GUIDANCE_PREF) return;
    cropGuidanceEnabled = event.newValue !== "0";
    showCropGuide(cropGuidanceText);
  });

  function configureCropActions() {
    if (dialog.layoutWorkspace) { originalLayout.configure(); return; }
    $("pageDialogSaveNext").hidden = dialog.mode !== "new";
    $("pageDialogComplete").hidden = dialog.mode !== "new";
    $("pageDialogSave").hidden = ["view", "new"].includes(dialog.mode) || dialog.practiceRead;
    $("pageDialogSave").classList.toggle("primary", dialog.mode !== "new");
    $("pageDialogSave").textContent = dialog.mode === "read" ? "识读并复制到剪贴板" : "保存";
    $("pageDialogSave").title = dialog.mode === "read"
      ? "把框里看到的字读出来，抄到剪贴板（Ctrl+Enter）"
      : "保存当前改动（Ctrl+Enter）";
    $("pageDialogSaveNext").replaceChildren(document.createTextNode("保存并框下一题"), el("span", "kbd-hint", "Shift+Enter"));
    $("pageDialogSaveNext").title = "保存后立即开始框下一题（Shift+Enter；仅画布中生效）";
    $("pageDialogComplete").replaceChildren(document.createTextNode("返回审核"), el("span", "kbd-hint", "Ctrl+Enter"));
    $("pageDialogClose").textContent = dialog.mode === "view" ? "关闭" : dialog.mode === "new" ? "返回" : "取消";
    $("pageDialogComplete").title = "返回审核（Ctrl+Enter）；保存与 AI 识读分开进行";
    $("numberField").hidden = dialog.mode !== "new";
    $("cropTypeField").hidden = dialog.mode !== "new";
    $("groupField").hidden = dialog.mode !== "new" || (state.paper.question_groups || []).length < 2;
    if (window.QBShortcutHelp) {
      let host = $("pageShortcutReference");
      const old = $("pageDialog").querySelector(".page-shortcuts");
      const toggle = $("pageGuidanceToggle").closest("label");
      if (!host && old) { host = el("div", "page-shortcut-reference"); host.id = "pageShortcutReference"; old.replaceWith(host); }
      if (host) {
        const details = window.QBShortcutHelp.mountHint(host, "crop", { mode: dialog.mode, practiceRead: dialog.practiceRead });
        details?.querySelector(".shortcut-hint-panel")?.append(toggle);
        const expandLabel = details?.querySelector(".shortcut-expand-label");
        if (expandLabel && !details.classList.contains("shortcut-hint-off")) {
          expandLabel.textContent = "快捷键";
        }
      }
    }
  }

  $("pageDialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    if (document.activeElement === $("pageFigureCaptionInput")) {
      cancelFigureCaptionEdit();
      return;
    }
    const quickMenu = $("pageFigureQuickFill");
    if (quickMenu?.open) { quickMenu.open = false; focusCropDialog({ preferSelection: true }); return; }
    const shortcutDetails = $("pageShortcutReference")?.querySelector("details[open]");
    if (shortcutDetails) { shortcutDetails.open = false; focusCropDialog({ preferSelection: true }); return; }
    if (dialog.sketch) { cancelFigureSketch(); return; }
    requestPageDialogClose();
  });

  function openPageDialog(mode, q = null, { page: requestedPage = null, initialNumber = null, questionType = null, autoAdd = false, focusRegionIndex = null } = {}) {
    if (mode === "new") mode = "view";
    if (!state.paper?.pages?.length) { toast("原卷页面尚未生成", "error"); return; }
    if (dialog.saving || dialog.closing) { toast("请先完成当前操作", "error"); return; }
    if (["view", "regions"].includes(mode) && !dialog.active) {
      saveReviewState();
      dialog.layoutReturnContext = readReviewState(state.paperId);
    }
    if (manualSwitchRequests.size) cancelPendingPageOpening();
    const intent = ++pageOpenIntent, paperId = state.paperId;
    if ($("pageDialog").open) {
      requestPageDialogClose({ reopenIntent: intent }).then((closed) => {
        if (closed && pageOpenIntent === intent && state.paperId === paperId && !$("pageDialog").open) {
          openPageDialog(mode, q, { page: requestedPage, initialNumber, questionType, autoAdd, focusRegionIndex });
        }
      });
      return;
    }
    if (mode === "figures" && q?.body_mode === "source_image") mode = "regions";
    const previousPage = dialog.paperId === state.paperId ? dialog.lastPage : null;
    dialog.session += 1;
    dialog.active = true;
    dialog.paperId = state.paperId;
    dialog.layoutWorkspace = false;
    dialog.mode = mode;
    dialog.cropFilter = state.filter;
    dialog.cropBaseline = null;
    dialog.tool = mode === "view" ? "pan" : "draw";
    dialog.history = [];
    dialog.future = [];
    dialog.lastNudge = null;
    captionEditSession = null;
    dialog.zoom = 1;
    dialog.zoomMode = mode === "view" ? "fit" : "width";
    dialog.spacePan = false;
    $("pageStage").classList.toggle("read-only", mode === "view");
    $("pageStage").classList.toggle("pan-ready", dialog.tool === "pan");
    $("pageToolControls").hidden = mode === "view";
    $("pageHistoryControls").hidden = !["new", "regions", "figures"].includes(mode);
    $("pageManualCut").hidden = mode !== "view" || !["ready", "failed"].includes(state.paper.status);
    $("pageToolPan").setAttribute("aria-pressed", String(dialog.tool === "pan"));
    $("pageToolDraw").setAttribute("aria-pressed", String(dialog.tool === "draw"));
    $("pageToolDraw").textContent = mode === "figures" ? "两点框选" : "框选";
    dialog.question = q;
    closeFigureSlotMenu({ cancelPending: true, rerender: false });
    if (mode === "regions") dialog.boxes = q.regions.map((r) => ({ page_idx: r.page_idx, bbox: [...r.bbox] }));
    else if (mode === "figures") dialog.boxes = q.figures.flatMap((f) => {
      const exactCandidate = (q.figure_candidates || []).find(
        (candidate) => figureCandidateKey(candidate) === figureCandidateKey(f)
      );
      const first = {
        page_idx: f.page_idx, bbox: [...f.bbox], slot: f.slot,
        ...(f.label_offset ? { label_offset: { ...f.label_offset } } : {}),
        ...(hasFigureCandidateKey(q, f.candidate_key)
          ? { candidate_key: f.candidate_key }
          : exactCandidate ? { candidate_key: figureCandidateKey(exactCandidate) } : {}),
        ...(typeof f.caption === "string" && f.caption.trim() ? { caption: f.caption.trim() } : {}),
        ...(typeof f.layout === "string" && f.layout ? { layout: f.layout } : {}),
        ...(typeof f.width_mm === "number" && Number.isFinite(f.width_mm) ? { width_mm: f.width_mm } : {}),
        ...(typeof f.align === "string" && f.align ? { align: f.align } : {}),
        ...(typeof f.anchor === "string" && f.anchor.trim() ? { anchor: f.anchor.trim() } : {}),
        ...(((f.slot === "stem" && f.anchor_host === "analysis") || (typeof f.anchor === "string" && f.anchor.trim()))
          ? { anchor_host: f.anchor_host === "analysis" ? "analysis" : "stem" } : {}),
        ...(typeof f.row_group === "string" && f.row_group.trim() ? { row_group: f.row_group.trim() } : {})
      };
      // A stitched figure opens as its pieces; the lower ones stay joined.
      const joined = (Array.isArray(f.parts) ? f.parts : []).map((part) => ({
        page_idx: part.page_idx, bbox: [...part.bbox], slot: f.slot, join: true,
        ...(hasFigureCandidateKey(q, part.candidate_key) ? { candidate_key: part.candidate_key } : {})
      }));
      return [first, ...joined];
    });
    else if (mode === "read") dialog.boxes = q.region_read && Array.isArray(q.region_read.bbox)
      ? [{ page_idx: q.region_read.page_idx, bbox: [...q.region_read.bbox] }] : [];
    else dialog.boxes = [];
    const firstPage = mode === "read" && dialog.boxes.length ? dialog.boxes[0].page_idx
      : q && q.regions.length ? q.regions[0].page_idx : state.paper.pages[0].page_idx;
    dialog.page = Number.isInteger(requestedPage)
      && state.paper.pages.some((page) => page.page_idx === requestedPage) ? requestedPage
      : mode === "new" && Number.isInteger(previousPage) && state.paper.pages.some((page) => page.page_idx === previousPage) ? previousPage : firstPage;
    if (q && ["view", "regions"].includes(mode)) {
      const index = Number.isInteger(focusRegionIndex) ? focusRegionIndex
        : q.regions.findIndex((region) => region.page_idx === dialog.page);
      focusRegionIndex = index >= 0 ? index : 0;
      dialog.layoutFocus = { questionId: q.id, index: focusRegionIndex };
      dialog.layoutCenterMargins = false;
    } else {
      dialog.layoutFocus = null;
      dialog.layoutCenterMargins = false;
    }
    dialog.scrolled = false;
    dialog.selected = null;
    $("pageStage").scrollTo({ top: 0, left: 0 });
    dialog.ignoredCandidates = new Set(Array.isArray(q?.figure_review?.ignored_candidates)
      ? q.figure_review.ignored_candidates.filter((key) => hasFigureCandidateKey(q, key)) : []);
    $("pageDialogTitle").textContent = mode === "regions" ? `第 ${q.number} 题 · 调整题目范围`
      : mode === "figures" ? `第 ${q.number} 题的配图` : mode === "read" ? `第 ${q.number} 题 · 框选识读`
        : mode === "view" ? "切题与校正" : "手工切题";
    renderPageFallbackNotice(state.paper, mode);
    $("pageDialogHint").textContent = mode === "regions"
      ? "拖边角改大小、拖框内部移动；可跨页添加片段、调整顺序。这里只调整题目范围，保存后关闭窗口。"
      : mode === "figures"
        ? "点蓝色候选图，或单击一个角、移动鼠标、再单击另一个角固定新框；无需按住鼠标。双击下一张图的左上角可复制附近框的尺寸，适合四个同样大小的选项图。再选归属（S 题干 · A–E 选项 · X 无关 · J 接在上一张图下面，用于被分页切开的表格或图）。Esc 取消未完成的新框；已有框仍可拖动和缩放。点标签改归属，拖标签只挪标签；保存后需重新审核。"
        : mode === "read"
          ? "在原卷上框住要读的一块，AI 会把框里看到的字都读出来（印刷的和手写的都认），读完自动复制到剪贴板。框要盖住整行字，别只框一个字。"
          : mode === "view" ? "在原卷上查看题框、补题、调整范围或修改题号。完成切题后，你可以主动选择 AI 识读或直接原图审核。"
            : "框出完整题目，包括选项和配图；跨栏或跨页可添加多段。保存只保留原图，不会自动识读。";
    // The offline practice can demonstrate drawing and the real target picker,
    // but must not dispatch recognition or invent an AI recommendation.
    if (state.paper.demo && mode === "new") $("pageDialogHint").textContent = "离线练习：十字光标下点两角框出完整题目，再点保存；需要继续时可选择保存并框下一题。保存的原图可直接核对；本次不调用 AI。";
    dialog.practiceRead = mode === "read" && Boolean(state.paper.demo);
    $("pageDialogSave").disabled = dialog.practiceRead;
    $("pageDialogSave").title = dialog.practiceRead ? "示例只练画框；真实识读需要可用的读题服务" : "";
    if (dialog.practiceRead) $("pageDialogHint").textContent = "离线示例：可练画框，不会调用 AI 或生成识读结果。真实题目里框一块，AI 会读出框里的字并复制到剪贴板。";
    $("pageDialogClose").textContent = mode === "view" ? "关闭" : "取消";
    updatePageCanvasHint();
    $("numberField").hidden = mode !== "new";
    configureCropActions();
    const groups = state.paper.question_groups || [];
    $("groupField").hidden = mode !== "new" || groups.length < 2;
    if (mode === "new") {
      const cropTypeSel = $("cropTypeSelect");
      cropTypeSel.replaceChildren(...Object.entries(TYPE_NAMES).map(([value, label]) => {
        const option = el("option", "", label); option.value = value; return option;
      }));
      cropTypeSel.value = "unknown";
      if (!cropTypeSel._qbSeg && typeof window.QBEditorHelpers?.buildTypeSegmentControl === "function") {
        cropTypeSel._qbSeg = window.QBEditorHelpers.buildTypeSegmentControl(cropTypeSel, {
          createEl: el,
          compact: true,
          showIcons: false,
          allowUnknown: true,
          alwaysShowUnknown: true,
          unknownLabel: "未定",
          ariaLabel: "新题题型",
        });
        cropTypeSel.parentElement?.insertBefore(cropTypeSel._qbSeg.element, cropTypeSel);
      }
      cropTypeSel._qbSeg?.sync();
      $("groupSelect").replaceChildren(
        el("option", "", "自动（按所框页面判断）"),
        ...groups.map((group) => {
          const option = el("option", "", group.title || `第 ${group.sequence + 1} 组`);
          option.value = String(group.id);
          return option;
        })
      );
      $("groupSelect").value = "";
      if (groups.length > 1) {
        $("pageDialogHint").textContent += " 如果同一页里有多个题组，请在题号旁明确选择它属于哪一组。";
      }
    }
    $("numberInput").value = mode === "new" ? (QBManualCrop.nextCropNumber(state.questions) ?? "") : "";
    $("pageCropHelp").open = false;
    dialog.previewWide = window.innerWidth >= 900;
    $("pageCropPreviewDetails").open = dialog.previewWide;
    showCropResult("");
    showCropGuide("");
    $("allPagesPicker").open = false;
    $("pageSearchInput").value = "";
    if (typeof hideLens === "function") hideLens(); else lens.classList.remove("on");
    if (window.QBOriginalLayout && ["view", "regions"].includes(mode)) {
      if (mode === "view") newUploadReadContinuations.delete(state.paperId);
      originalLayout.open(mode, q, { page: dialog.page, initialNumber, questionType, autoAdd, focusRegionIndex });
    }
    renderPageTabs();
    renderStage();
    if (typeof syncPageModeTabs === "function") syncPageModeTabs();
    $("pageDialog").showModal();
    trackCropDraft();
    requestPageZoom();
    if (mode !== "new") $("pageStage").focus({ preventScroll: true });
  }

  $("groupSelect").addEventListener("change", () => {
    if (dialog.mode !== "new" || dialog.saving) return;
    $("numberInput").value = QBManualCrop.nextCropNumber(state.questions, 1, $("groupSelect").value || null) ?? "";
  });

  function syncPageModeTabs() {
    const switcher = $("pageModeSwitch");
    if (!switcher) return;
    const canSwitch = Boolean(dialog.question) && ["regions", "figures", "read"].includes(dialog.mode);
    switcher.hidden = !canSwitch;
    if (!canSwitch) return;
    const figsBtn = $("pageModeFigures");
    if (figsBtn) figsBtn.hidden = dialog.question?.body_mode === "source_image";
    switcher.querySelectorAll("[data-page-mode]").forEach((btn) => {
      const active = btn.dataset.pageMode === dialog.mode;
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("is-active", active);
    });
  }

  $("pageModeSwitch")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-page-mode]");
    if (!btn) return;
    const targetMode = btn.dataset.pageMode;
    if (!targetMode || targetMode === dialog.mode || !dialog.question || dialog.saving || dialog.closing) return;
    const q = questionById(dialog.question.id) || dialog.question;
    openPageDialog(targetMode, q, { page: dialog.page });
  });

  function applyPageZoom() {
    const stage = $("pageStage");
    const surface = stage.querySelector(".stage-surface");
    if (!surface || !$("pageDialog").open) return;
    const style = getComputedStyle(stage);
    const width = Math.min(1340, stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const height = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (!(width > 0) || !(height > 0)) return;
    const page = pageInfo(dialog.page);
    const imgEl = surface.querySelector("img");
    const pageW = imgEl?.naturalWidth > 0 ? imgEl.naturalWidth : page.width;
    const pageH = imgEl?.naturalHeight > 0 ? imgEl.naturalHeight : page.height;
    if (dialog.zoomMode === "fit") {
      dialog.zoom = Math.max(CANVAS_ZOOM_MIN, Math.min(1, height / (width * pageH / pageW)));
    } else if (dialog.zoomMode === "width") dialog.zoom = 1;
    surface.style.maxWidth = "none";
    surface.style.width = `${width * dialog.zoom}px`;
    $("pageZoomLevel").textContent = `${Math.round(dialog.zoom * 100)}%`;
    $("pageZoomFit").setAttribute("aria-pressed", String(dialog.zoomMode === "fit"));
    $("pageZoomWidth").setAttribute("aria-pressed", String(dialog.zoomMode === "width"));
    $("pageZoomFit").disabled = $("pageZoomWidth").disabled = !dialog.imageReady;
    $("pageZoomOut").disabled = !dialog.imageReady || dialog.zoom <= CANVAS_ZOOM_MIN;
    $("pageZoomIn").disabled = !dialog.imageReady || dialog.zoom >= CANVAS_ZOOM_MAX;
  }

  function requestPageZoom(mode = null) {
    if (mode && dialog.drag) return false;
    if (dialog.zoomFrame) cancelAnimationFrame(dialog.zoomFrame);
    const session = dialog.session;
    dialog.zoomFrame = requestAnimationFrame(() => {
      if (dialog.session !== session || !$("pageDialog").open) return;
      dialog.zoomFrame = requestAnimationFrame(() => {
        if (dialog.session !== session || !$("pageDialog").open) return;
        dialog.zoomFrame = 0;
        if (mode && dialog.drag) return;
        const surface = $("pageStage").querySelector(".stage-surface");
        // 适页 / 适宽是让整页回到右栏里。居中用的大边距如果留着，
        // 页会缩在右下角的空白里，切换模式后再点缩放尤其明显。
        if (mode) clearLayoutCenterMargins(surface);
        if (mode) dialog.zoomMode = mode;
        applyPageZoom();
        if (mode) $("pageStage").scrollTo({ top: 0, left: 0 });
        else if (surface && dialog.layoutFocus) centerLayoutFocus(surface);
      });
    });
    return true;
  }

  function zoomPageBy(factor, pointer = null) {
    if (dialog.saving || dialog.drag || !dialog.imageReady) return;
    if (dialog.zoomFrame) cancelAnimationFrame(dialog.zoomFrame);
    dialog.zoomFrame = 0;
    dialog.zoomMode = "manual";
    dialog.zoom = Math.max(CANVAS_ZOOM_MIN, Math.min(CANVAS_ZOOM_MAX, Math.round(dialog.zoom * factor * 1000) / 1000));
    anchorCanvasZoom($("pageStage"), $("pageStage").querySelector(".stage-surface"), applyPageZoom, pointer);
  }

  $("viewOriginalPaper").addEventListener("click", () => {
    $("paperMenu").open = false;
    closeSettingsThen(openManualCut);
  });
  $("pageZoomFit").addEventListener("click", () => { if (requestPageZoom("fit")) $("pageStage").focus({ preventScroll: true }); });
  $("pageZoomWidth").addEventListener("click", () => { if (requestPageZoom("width")) $("pageStage").focus({ preventScroll: true }); });
  $("pageZoomIn").addEventListener("click", () => { zoomPageBy(1.25); $("pageStage").focus({ preventScroll: true }); });
  $("pageZoomOut").addEventListener("click", () => { zoomPageBy(0.8); $("pageStage").focus({ preventScroll: true }); });
  $("pageStage").addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    if (event.deltaY) zoomPageBy(event.deltaY < 0 ? 1.1 : 0.9, event);
  }, { passive: false });
  $("pageImageRetry").addEventListener("click", () => {
    stopPageCanvasPan();
    if (dialog.drag) dialog.drag();
    renderStage();
  });
  const stopPageCanvasPan = bindCanvasPan($("pageStage"), (event) => !dialog.drag && dialog.imageReady
    && (event.button === 2 || event.button === 1 || (event.button === 0 && ((!dialog.layoutWorkspace && dialog.mode === "view") || dialog.tool === "pan" || dialog.spacePan))), $("pageDialog"));
  const clearPagePanKey = () => {
    dialog.spacePan = false;
    $("pageStage").classList.toggle("pan-ready", dialog.tool === "pan");
  };
  function updatePageCanvasHint() {
    if (dialog.layoutWorkspace) { originalLayout.configure(); return; }
    const hint = $("pageCanvasHint");
    if (dialog.mode === "figures") {
      hint.textContent = "";
      hint.hidden = true;
      return;
    }
    hint.textContent = dialog.mode === "view"
      ? "Ctrl+滚轮缩放 · 按住鼠标左键拖动画布"
      : dialog.tool === "pan" ? "左键拖动画布 · Ctrl+滚轮缩放"
        : dialog.mode === "new"
          ? "十字光标下点两角画框 · S 保存 · Shift+Enter 保存并框下一题 · Ctrl+Enter 返回审核 · 空格+拖动平移"
          : dialog.mode === "regions" ? "单击两角画框 · Ctrl+Enter 保存 · 空格+拖动平移"
            : "左键画框 · 空格+左键或中键拖画布 · Ctrl+滚轮缩放";
    hint.hidden = !hint.textContent;
  }
  function selectPageTool(tool) {
    if (dialog.saving) return;
    cancelFigureSketch();
    if (dialog.drag) dialog.drag();
    stopPageCanvasPan();
    dialog.tool = tool;
    clearPagePanKey();
    $("pageToolPan").setAttribute("aria-pressed", String(tool === "pan"));
    $("pageToolDraw").setAttribute("aria-pressed", String(tool === "draw"));
    updatePageCanvasHint();
    $("pageStage").focus({ preventScroll: true });
  }
  $("pageToolPan").addEventListener("click", () => selectPageTool("pan"));
  $("pageToolDraw").addEventListener("click", () => selectPageTool("draw"));
  $("pageManualCut").addEventListener("click", () => {
    if (dialog.layoutWorkspace) { void originalLayout.begin("add", null, { continuous: true, page: dialog.page }); return; }
    if (manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId)) return;
    const page = dialog.page;
    if (state.paper?.status === "ready") {
      openPageDialog("view", null, { page });
    } else switchToManual(page);
  });
  const copyDialogBoxes = () => ({
    boxes: dialog.boxes.map((box) => ({
      ...box,
      bbox: [...box.bbox],
      ...(box.label_offset ? { label_offset: { ...box.label_offset } } : {})
    })),
    ignored: [...(dialog.ignoredCandidates || [])],
    selected: dialog.selected
  });
  function syncDialogHistoryButtons() {
    if (dialog.layoutWorkspace) return;
    $("pageUndo").disabled = !dialog.history.length;
    $("pageRedo").disabled = !dialog.future.length;
    // 1.26.37：撤销/重做灰的时候说清为什么灰、能怎么办。
    $("pageUndo").title = window.QBOriginalLayout.historyHint("undo", dialog.history.length > 0, false, false);
    $("pageRedo").title = window.QBOriginalLayout.historyHint("redo", dialog.future.length > 0, false, false);
  }
  function rememberDialogBoxes(before, { coalesceKey = null } = {}) {
    if (!["new", "regions", "figures"].includes(dialog.mode)) return;
    const now = Date.now();
    if (coalesceKey && dialog.lastNudge?.key === coalesceKey && now - dialog.lastNudge.at < 450 && dialog.history.length) {
      dialog.lastNudge.at = now;
      return;
    }
    dialog.history.push(before || copyDialogBoxes());
    if (dialog.history.length > 50) dialog.history.shift();
    dialog.future = [];
    dialog.lastNudge = coalesceKey ? { key: coalesceKey, at: now } : null;
    syncDialogHistoryButtons();
    if (typeof window !== "undefined" && window.Undo && typeof window.Undo.notify === "function") {
      window.Undo.notify("crop-dialog");
    }
  }
  if (typeof window !== "undefined" && window.Undo && typeof window.Undo.scope === "function") {
    window.Undo.scope("crop-dialog").registerAdapter({
      priority: 65,
      isActive: () => Boolean(
        $("pageDialog")?.open
        && !dialog.layoutWorkspace
        && !dialog.saving
        && ["new", "regions", "figures"].includes(dialog.mode),
      ),
      canUndo: () => Boolean(
        $("pageDialog")?.open
        && !dialog.layoutWorkspace
        && !dialog.saving
        && (dialog.sketch || dialog.drag || (dialog.history && dialog.history.length > 0)),
      ),
      canRedo: () => Boolean(
        $("pageDialog")?.open
        && !dialog.layoutWorkspace
        && !dialog.saving
        && dialog.future
        && dialog.future.length > 0,
      ),
      peekUndoLabel: () => (dialog.mode === "figures" ? "配图框选" : "原卷切题框选"),
      peekRedoLabel: () => (dialog.mode === "figures" ? "配图框选" : "原卷切题框选"),
      undo: () => { restoreDialogBoxes(false); return true; },
      redo: () => { restoreDialogBoxes(true); return true; },
    });
  }
  function restoreDialogBoxes(redo) {
    if (dialog.layoutWorkspace) { originalLayout.restore(redo); return; }
    if (dialog.saving) return;
    if (dialog.sketch) { cancelFigureSketch(); return; }
    if (dialog.drag) dialog.drag();
    const from = redo ? dialog.future : dialog.history;
    const to = redo ? dialog.history : dialog.future;
    if (!from.length) return;
    captionEditSession = null;
    dialog.lastNudge = null;
    to.push(copyDialogBoxes());
    const snap = from.pop();
    if (Array.isArray(snap)) {
      dialog.boxes = snap;
      dialog.selected = null;
    } else {
      dialog.boxes = snap.boxes || [];
      if (Array.isArray(snap.ignored)) dialog.ignoredCandidates = new Set(snap.ignored);
      dialog.selected = Number.isInteger(snap.selected) && dialog.boxes[snap.selected] ? snap.selected : null;
    }
    renderPageTabs();
    renderStage();
    syncDialogHistoryButtons();
    focusCropDialog({ preferSelection: true });
  }
  $("pageUndo").addEventListener("click", () => restoreDialogBoxes(false));
  $("pageRedo").addEventListener("click", () => restoreDialogBoxes(true));
  document.addEventListener("keyup", (event) => { if (event.key === " ") clearPagePanKey(); });
  window.addEventListener("blur", clearPagePanKey);

  function removeBox(index) {
    if (dialog.layoutWorkspace) { originalLayout.remove(index); return; }
    if (dialog.saving) return;
    if (index === null || index === undefined || !dialog.boxes[index]) return;
    closeFigureSlotMenu({ cancelPending: false, rerender: false });
    rememberDialogBoxes();
    dialog.boxes.splice(index, 1);
    dialog.selected = null;
    renderPageTabs();
    renderStage();
  }

  function renderRegionPieces() {
    if (dialog.layoutWorkspace) { originalLayout.renderParts(); return; }
    const panel = $("regionPieces");
    panel.hidden = !["new", "regions"].includes(dialog.mode);
    panel.replaceChildren();
    $("pageUndo").disabled = !dialog.history.length;
    $("pageRedo").disabled = !dialog.future.length;
    // 1.26.37：撤销/重做灰的时候说清为什么灰、能怎么办。
    $("pageUndo").title = window.QBOriginalLayout.historyHint("undo", dialog.history.length > 0, false, false);
    $("pageRedo").title = window.QBOriginalLayout.historyHint("redo", dialog.future.length > 0, false, false);
    const preview = $("pageCropPreview");
    preview.hidden = panel.hidden;
    $("pageCropPreviewBody").replaceChildren();
    if (panel.hidden) return;
    panel.append(el("strong", "", `题目片段 · ${dialog.boxes.length} 段`));
    if (!dialog.boxes.length) {
      panel.append(el("span", "hint", "点两次框出题目；同一道题可跨页补充。"));
      $("pageCropPreviewBody").append(el("p", "hint", "画框后在这里看完整题目。图片也包含在题目范围内。"));
      return;
    }
    $("pageCropPreviewBody").append(cropView(dialog.boxes));
    $("pageCropPreviewBody").querySelectorAll("img").forEach((image) => { image.loading = "eager"; });
    const list = el("ol", "region-piece-list");
    dialog.boxes.forEach((box, index) => {
      const row = el("li", dialog.selected === index ? "selected" : "");
      const locate = button(`${index + 1} · 第 ${box.page_idx + 1} 页`, "small quiet", () => {
        dialog.selected = index;
        goToDialogPage(box.page_idx);
        requestAnimationFrame(() => {
          const frame = $("pageStage").querySelector(`[data-box-index="${index}"]`);
          frame?.scrollIntoView({ block: "center" });
          frame?.focus({ preventScroll: true });
        });
      }, `定位第 ${index + 1} 段`);
      const thumbnail = cropView([box]);
      thumbnail.classList.add("region-piece-thumbnail");
      locate.prepend(thumbnail);
      locate.classList.add("region-piece-locate");
      const move = (offset) => {
        if (dialog.drag) dialog.drag();
        const to = index + offset;
        if (to < 0 || to >= dialog.boxes.length) return;
        rememberDialogBoxes();
        [dialog.boxes[index], dialog.boxes[to]] = [dialog.boxes[to], dialog.boxes[index]];
        dialog.selected = to;
        renderPageTabs();
        renderStage();
      };
      const up = button("前移", "small quiet", () => move(-1), `第 ${index + 1} 段前移`);
      const down = button("后移", "small quiet", () => move(1), `第 ${index + 1} 段后移`);
      up.disabled = index === 0;
      down.disabled = index === dialog.boxes.length - 1;
      // 1.26.37：灰的时候也要说清为什么灰、去哪儿能改 —— 跟调整范围面板那边共用同一套话术。
      // 话术从模块本体取，不从 originalLayout 控制器取：控制器是可选链建的，
      // 万一没建起来，这里不能跟着崩。
      up.title = window.QBOriginalLayout.partOrderHint(-1, index, dialog.boxes.length);
      down.title = window.QBOriginalLayout.partOrderHint(1, index, dialog.boxes.length);
      const remove = button("移除", "small quiet", () => removeBox(index), `移除第 ${index + 1} 段`);
      remove.title = window.QBOriginalLayout.partRemoveHint(dialog.boxes.length);
      row.append(locate, up, down, remove);
      list.append(row);
    });
    panel.append(list);
  }


  function dialogPageIndex() {
    return (state.paper?.pages || []).findIndex((page) => page.page_idx === dialog.page);
  }

  function goToDialogPage(pageIdx, { focusTab = false, closePicker = false } = {}) {
    if (dialog.saving) return;
    if (!(state.paper?.pages || []).some((page) => page.page_idx === pageIdx)) return;
    closeFigureSlotMenu({ cancelPending: true, rerender: false });
    stopPageCanvasPan();
    if (dialog.drag) dialog.drag();
    dialog.page = pageIdx;
    dialog.lastPage = pageIdx;
    dialog.scrolled = false;
    $("pageStage").scrollTo({ top: 0, left: 0 });
    if (closePicker) $("allPagesPicker").open = false;
    renderPageTabs();
    renderStage();
    if (focusTab) requestAnimationFrame(() => $("pageTabs").querySelector('[aria-selected="true"]')?.focus());
  }

  function relatedDialogPages() {
    const q = dialog.question;
    const related = new Set([dialog.page]);
    (dialog.boxes || []).forEach((box) => related.add(box.page_idx));
    (q?.regions || []).forEach((region) => related.add(region.page_idx));
    if (dialog.mode === "figures") (q?.figure_candidates || []).forEach((candidate) => related.add(candidate.page_idx));
    return (state.paper?.pages || []).filter((page) => related.has(page.page_idx));
  }

  function dialogPageButton(page, { searchResult = false } = {}) {
    const active = page.page_idx === dialog.page;
    const boxCount = dialog.boxes.filter((box) => box.page_idx === page.page_idx).length;
    const candidateCount = dialog.mode === "figures"
      ? (dialog.question?.figure_candidates || []).filter((candidate) => candidate.page_idx === page.page_idx).length : 0;
    const suffix = boxCount ? ` · ${boxCount}框` : candidateCount ? ` · ${candidateCount}候选` : "";
    const tab = el("button", `page-tab${active ? " active" : ""}`, `第 ${page.page_idx + 1} 页${suffix}`);
    tab.type = "button";
    tab.setAttribute("role", searchResult ? "option" : "tab");
    tab.setAttribute(searchResult ? "aria-selected" : "aria-selected", String(active));
    tab.tabIndex = searchResult || active ? 0 : -1;
    tab.addEventListener("click", () => goToDialogPage(page.page_idx, { closePicker: searchResult }));
    return tab;
  }

  function renderPageSearchResults() {
    const query = String($("pageSearchInput").value || "").trim();
    const pages = state.paper?.pages || [];
    const matches = query
      ? pages.filter((page) => String(page.page_idx + 1).includes(query))
      : pages;
    $("pageSearchResults").replaceChildren(...matches.map((page) => dialogPageButton(page, { searchResult: true })));
  }

  function renderPageTabs() {
    const pages = state.paper?.pages || [];
    const index = dialogPageIndex();
    $("pagePrevious").disabled = index <= 0;
    $("pageNext").disabled = index < 0 || index >= pages.length - 1;
    $("pageNumberInput").min = pages.length ? String(Math.min(...pages.map((page) => page.page_idx + 1))) : "1";
    $("pageNumberInput").max = pages.length ? String(Math.max(...pages.map((page) => page.page_idx + 1))) : "1";
    $("pageNumberInput").value = String(dialog.page + 1);
    $("pageNumberTotal").textContent = `/ ${pages.length}`;

    const tabs = $("pageTabs");
    const related = relatedDialogPages();
    tabs.replaceChildren(el("span", "page-tabs-label", dialog.mode === "figures" ? "本题/候选页" : "本题相关页"),
      ...related.map((page) => dialogPageButton(page)));
    if ($("allPagesPicker").open) renderPageSearchResults();
  }

  function commitPageNumber() {
    const number = Number.parseInt($("pageNumberInput").value, 10);
    const pages = state.paper?.pages || [];
    if (!Number.isFinite(number) || !pages.length) { $("pageNumberInput").value = String(dialog.page + 1); return; }
    const exact = pages.find((page) => page.page_idx + 1 === number);
    // Enter already changed the page. The input's later blur/change must not
    // rebuild the canvas in the middle of the user's first pointer gesture.
    if (exact && exact.page_idx !== dialog.page) goToDialogPage(exact.page_idx);
    else if (exact) $("pageNumberInput").value = String(dialog.page + 1);
    else {
      const closest = [...pages].sort((left, right) => Math.abs(left.page_idx + 1 - number) - Math.abs(right.page_idx + 1 - number))[0];
      goToDialogPage(closest.page_idx);
    }
  }

  $("pagePrevious").addEventListener("click", () => {
    const index = dialogPageIndex();
    if (index > 0) goToDialogPage(state.paper.pages[index - 1].page_idx);
  });
  $("pageNext").addEventListener("click", () => {
    const index = dialogPageIndex();
    if (index >= 0 && index < state.paper.pages.length - 1) goToDialogPage(state.paper.pages[index + 1].page_idx);
  });
  $("pageNumberInput").addEventListener("change", commitPageNumber);
  $("pageNumberInput").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commitPageNumber();
    $("pageNumberInput").select();
  });
  $("pageSearchInput").addEventListener("input", renderPageSearchResults);
  $("allPagesPicker").addEventListener("toggle", () => {
    if (!$("allPagesPicker").open) return;
    renderPageSearchResults();
    requestAnimationFrame(() => $("pageSearchInput").focus({ preventScroll: true }));
  });

  function pct(value) { return `${value / 10}%`; }

  function placeBox(node, bbox) {
    node.style.left = pct(bbox[0]);
    node.style.top = pct(bbox[1]);
    node.style.width = pct(bbox[2] - bbox[0]);
    node.style.height = pct(bbox[3] - bbox[1]);
  }

  function figureCandidateKey(figure) {
    // 1.25.97：这里的算法必须和后端 core/figure_policy.py 的 candidate_key 一模一样：
    // 四舍五入到一位小数、夹到 0–1000，再按"一位小数、去掉末尾多余的 0"写出来。
    // 以前后端用的是 Python 的 round(v, 1)（银行家舍入），90.55 得 90.5；网页用
    // Math.round(v * 10) / 10，90.55 得 90.6。同一张候选图两边算出两个身份，网页把
    // 其中一个发给后端，后端说不相识，于是整份配图一起存不进去，老师看到的提示是
    // "重试"，而重试永远不会成功。后端已改成和网页同一套规则。
    const values = (figure.bbox || []).map((value) => {
      const rounded = Math.round(Number(value) * 10) / 10;
      const clamped = Math.min(1000, Math.max(0, rounded));
      return Number.isFinite(clamped) ? String(clamped) : "0";
    });
    return `${figure.page_idx}:${values.join(",")}`;
  }

  function hasFigureCandidateKey(question, key) {
    return typeof key === "string"
      && (question?.figure_candidates || []).some((candidate) => figureCandidateKey(candidate) === key);
  }

  function isKnownFigureCandidate(figure) {
    const key = figureCandidateKey(figure);
    return hasFigureCandidateKey(dialog.question, key);
  }

  function menuIsOpen() {
    const menu = $("figureSlotMenu");
    try { if (menu.matches(":popover-open")) return true; } catch { /* old Edge fallback */ }
    return !menu.hidden;
  }

  function closeFigureSlotMenu({ cancelPending = true, rerender = false, restoreFocus = true } = {}) {
    showCropGuide("");
    const menu = $("figureSlotMenu");
    const hadPending = Boolean(dialog.pendingFigure);
    const menuHadFocus = menu.contains(document.activeElement);
    if (cancelPending) dialog.pendingFigure = null;
    dialog.slotTarget = null;
    dialog.slotAnchor = null;
    try { if (menu.matches(":popover-open")) menu.hidePopover(); } catch { /* old Edge fallback */ }
    menu.hidden = true;
    updateCropDraftAttention();
    menu.style.left = "";
    menu.style.top = "";
    if (rerender && hadPending && $("pageDialog").open) renderStage();
    // Hiding the popover takes the focus away with it, and the browser then
    // leaves it on <body> -- outside the modal dialog. The cutting shortcuts
    // only listen inside #pageDialog, so a stranded focus makes Ctrl+Enter
    // look broken until the user clicks some blank space first.
    if (restoreFocus && menuHadFocus && $("pageDialog").open) focusCropDialog();
  }

  // Keep the focus on a stable node inside the cutting dialog. The selected box
  // is preferred because it is what the user just acted on and it already owns
  // the arrow-key nudging; the canvas is the fallback when nothing is selected.
  function focusCropDialog({ preferSelection = false } = {}) {
    const stage = $("pageStage");
    if (!stage || !$("pageDialog").open) return;
    if (preferSelection && dialog.selected !== null && dialog.selected !== undefined) {
      const box = stage.querySelector(`[data-box-index="${dialog.selected}"]`);
      if (box) { box.focus({ preventScroll: true }); return; }
    }
    stage.focus({ preventScroll: true });
  }

  function positionFigureSlotMenu(anchor) {
    const menu = $("figureSlotMenu");
    const rect = typeof anchor?.getBoundingClientRect === "function" ? anchor.getBoundingClientRect() : anchor;
    if (!rect) return;
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
    const menuRect = menu.getBoundingClientRect();
    const gap = 8;
    const left = Math.max(gap, Math.min(rect.left, viewportWidth - menuRect.width - gap));
    const below = rect.bottom + gap;
    const above = rect.top - menuRect.height - gap;
    const opensUp = below + menuRect.height > viewportHeight - gap && above >= gap;
    const top = opensUp ? above : Math.max(gap, Math.min(below, viewportHeight - menuRect.height - gap));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.classList.toggle("opens-up", opensUp);
  }

  function openFigureSlotMenu(anchor, target) {
    closeFigureSlotMenu({ cancelPending: true, rerender: false });
    dialog.slotTarget = target;
    dialog.slotAnchor = anchor;
    dialog.pendingFigure = target.kind === "new" ? target : null;
    const menu = $("figureSlotMenu");
    const existing = target.kind === "existing" ? dialog.boxes[target.index] : null;
    const current = existing ? (existing.join && joinHost(existing) ? "join" : (existing.slot === "stem" && existing.anchor_host === "analysis" ? "analysis" : existing.slot)) : null;
    menu.querySelectorAll("[data-figure-slot]").forEach((item) => {
      item.setAttribute("aria-checked", String(item.dataset.figureSlot === current));
    });
    menu.hidden = false;
    updateCropDraftAttention();
    try { if (typeof menu.showPopover === "function") menu.showPopover(); } catch { /* old Edge fallback */ }
    positionFigureSlotMenu(anchor);
    requestAnimationFrame(() => menu.querySelector(`[data-figure-slot="${current || "stem"}"]`)?.focus({ preventScroll: true }));
  }

  function joinHost(box, boxes = dialog.boxes) { return QBFigureJoin.joinHost(box, boxes); }
  const figuresFromBoxes = QBFigureJoin.figuresFromBoxes;

  function chooseFigureSlot(slot) {
    const target = dialog.slotTarget;
    if (!target) return;
    if (slot === "join") {
      const probe = target.kind === "existing" ? dialog.boxes[target.index] : { ...target.box };
      const host = probe && joinHost(probe, target.kind === "existing" ? dialog.boxes : [...dialog.boxes, probe]);
      if (!host) {
        toast("前面还没有配图可以接：先把上半截设为题干或选项的配图，再把下半截“接在上一张图下面”", "error");
        return;
      }
    }
    if (target.kind === "existing") {
      const box = dialog.boxes[target.index];
      closeFigureSlotMenu({ cancelPending: false, rerender: false, restoreFocus: false });
      if (!box) return;
      rememberDialogBoxes();
      if (slot === "join") {
        box.join = true;
        box.slot = joinHost(box).slot;
        dialog.selected = target.index;
        toast("保存后这两块会拼成一张图");
      } else if (slot === "irrelevant") {
        const candidateKey = box.candidate_key
          || (isKnownFigureCandidate(box) ? figureCandidateKey(box) : null);
        if (candidateKey) dialog.ignoredCandidates.add(candidateKey);
        dialog.boxes.splice(target.index, 1);
        dialog.selected = null;
        renderPageTabs();
        toast("这张图已标记为无关，保存后不会再次作为候选图出现");
      } else if (slot === "analysis") {
        box.slot = "stem";
        box.anchor_host = "analysis";
        delete box.join;
        dialog.selected = target.index;
        toast("已标记为解析配图：仅跟随解析展示，不出现在题干中");
      } else {
        const keepStemHost = slot === "stem" && (box.anchor_host === "analysis" || box.anchor_host === "stem");
        box.slot = slot;
        if (keepStemHost) box.anchor_host = "stem";
        else delete box.anchor_host;
        delete box.join;
        dialog.selected = target.index;
      }
    } else {
      const pending = target.box;
      closeFigureSlotMenu({ cancelPending: false, rerender: false, restoreFocus: false });
      dialog.pendingFigure = null;
      rememberDialogBoxes();
      if (slot === "irrelevant") {
        if (target.candidateKey) dialog.ignoredCandidates.add(target.candidateKey);
        toast("这张候选图已标记为无关，本次不会加入题卡");
      } else if (slot === "join") {
        const box = { ...pending, bbox: [...pending.bbox], join: true,
          ...(target.candidateKey ? { candidate_key: target.candidateKey } : {}) };
        box.slot = joinHost(box, [...dialog.boxes, box]).slot;
        dialog.boxes.push(box);
        dialog.selected = dialog.boxes.length - 1;
        renderPageTabs();
        toast("保存后这两块会拼成一张图");
      } else if (slot === "analysis") {
        dialog.boxes.push({
          ...pending, bbox: [...pending.bbox], slot: "stem", anchor_host: "analysis",
          ...(target.candidateKey ? { candidate_key: target.candidateKey } : {})
        });
        dialog.selected = dialog.boxes.length - 1;
        renderPageTabs();
        toast("已标记为解析配图：仅跟随解析展示，不出现在题干中");
      } else {
        dialog.boxes.push({
          ...pending, bbox: [...pending.bbox], slot,
          ...(target.candidateKey ? { candidate_key: target.candidateKey } : {})
        });
        dialog.selected = dialog.boxes.length - 1;
        renderPageTabs();
      }
    }
    renderStage();
    // renderStage rebuilds every box, so the focus has to be re-anchored after
    // it; otherwise the shortcut that should save this very change is lost.
    focusCropDialog({ preferSelection: true });
  }

  let captionEditSession = null;
  let suppressCaptionTriggerChar = null;

  function figureCaptionHost(index = dialog.selected) {
    if (dialog.mode !== "figures" || dialog.layoutWorkspace) return null;
    const selected = Number.isInteger(index) ? dialog.boxes[index] : null;
    if (!selected) return null;
    return selected.join ? (joinHost(selected) || selected) : selected;
  }

  function syncBoxCaptionBadge(index) {
    if (dialog.mode !== "figures") return;
    const stage = $("pageStage");
    if (!stage) return;
    const targetBox = Number.isInteger(index) ? dialog.boxes[index] : null;
    if (!targetBox) return;
    const host = targetBox.join ? (joinHost(targetBox) || targetBox) : targetBox;
    const hostIndex = dialog.boxes.indexOf(host);
    if (hostIndex < 0) return;
    const badge = stage.querySelector(`.edit-box.figure[data-box-index="${hostIndex}"] .box-caption-badge`);
    if (!badge) return;
    const text = typeof host.caption === "string" ? host.caption.trim() : "";
    badge.textContent = text;
    badge.hidden = !text;
  }

  function syncFigureCaptionBar() {
    const bar = $("pageFigureCaptionBar");
    const contextBadge = $("pageFigureContext");
    const input = $("pageFigureCaptionInput");
    const anchorSelect = $("pageFigureAnchorSelect");
    const rowToggle = $("pageFigureRowToggle");
    const quickFill = $("pageFigureQuickFill");
    if (!bar || !input) return;
    const show = dialog.mode === "figures" && !dialog.layoutWorkspace;
    bar.hidden = !show;
    if (!show) {
      input.value = "";
      input.disabled = true;
      if (anchorSelect) { anchorSelect.value = ""; anchorSelect.disabled = true; }
      if (rowToggle) { rowToggle.checked = false; rowToggle.disabled = true; }
      if (quickFill) quickFill.hidden = true;
      return;
    }
    syncDialogHistoryButtons();
    const pageOrder = QBManualCrop.orderedFigureIndices(dialog.boxes, dialog.page);
    const host = figureCaptionHost();
    if (contextBadge) {
      if (host && Number.isInteger(dialog.selected)) {
        const pos = pageOrder.indexOf(dialog.selected);
        const slotLabel = dialog.boxes[dialog.selected]?.join ? "接上图" : (SLOT_NAMES[host.slot] || host.slot);
        contextBadge.textContent = pos >= 0
          ? `${pos + 1}/${pageOrder.length} · ${slotLabel}`
          : `${slotLabel}`;
        contextBadge.classList.remove("is-idle");
      } else if (pageOrder.length) {
        contextBadge.textContent = `${pageOrder.length} 框`;
        contextBadge.classList.add("is-idle");
      } else {
        contextBadge.textContent = "未框选";
        contextBadge.classList.add("is-idle");
      }
    }
    if (quickFill) {
      const pageStemHosts = pageOrder.filter((idx) => {
        const b = dialog.boxes[idx];
        return b && !b.join && b.slot === "stem";
      });
      quickFill.hidden = pageStemHosts.length < 2;
      if (quickFill.hidden) quickFill.open = false;
    }
    input.disabled = !host;
    const nextValue = host && typeof host.caption === "string" ? host.caption : "";
    if (document.activeElement !== input && input.value !== nextValue) input.value = nextValue;
    const isStemHost = Boolean(host && host.slot === "stem");
    if (anchorSelect) {
      const stemText = String(dialog.question?.stem || "");
      const choices = typeof window.QBRender?.stemParagraphAnchors === "function" ? window.QBRender.stemParagraphAnchors(stemText) : [];
      const curAnchor = isStemHost && typeof host.anchor === "string" ? host.anchor.trim() : "";
      anchorSelect.replaceChildren();
      const tailOpt = document.createElement("option");
      tailOpt.value = "";
      tailOpt.textContent = "题干末尾";
      anchorSelect.append(tailOpt);
      let found = !curAnchor;
      choices.forEach((choice) => {
        const opt = document.createElement("option");
        opt.value = choice.anchor;
        opt.textContent = `第 ${choice.index + 1} 段后：${choice.preview}`;
        if (choice.anchor === curAnchor) found = true;
        anchorSelect.append(opt);
      });
      if (curAnchor && !found) {
        const custom = document.createElement("option");
        custom.value = curAnchor;
        custom.textContent = `当前位置：${curAnchor.length > 18 ? `…${curAnchor.slice(-18)}` : curAnchor}`;
        anchorSelect.append(custom);
      }
      anchorSelect.value = curAnchor;
      anchorSelect.disabled = !isStemHost;
    }
    if (rowToggle) {
      const stemHosts = dialog.boxes.filter((b) => !(b.join && joinHost(b)) && b.slot === "stem");
      const curAnchor = isStemHost && typeof host.anchor === "string" ? host.anchor.trim() : "";
      const peers = isStemHost
        ? stemHosts.filter((b) => (typeof b.anchor === "string" ? b.anchor.trim() : "") === curAnchor)
        : [];
      const curGroup = isStemHost && typeof host.row_group === "string" ? host.row_group.trim() : "";
      const grouped = Boolean(curGroup) && peers.some((b) => b !== host && (typeof b.row_group === "string" ? b.row_group.trim() : "") === curGroup);
      rowToggle.checked = grouped;
      rowToggle.disabled = !isStemHost || peers.length < 2 || host.layout === "left" || host.layout === "right";
      rowToggle.title = !isStemHost || peers.length < 2
        ? "同一位置至少有 2 张题干图才可设同行横排"
        : "将同一位置的题干图横向排成一行并底对齐";
    }
  }

  function startCaptionSession(index = dialog.selected) {
    const host = figureCaptionHost(index);
    if (!host) { captionEditSession = null; return null; }
    captionEditSession = {
      boxIndex: index,
      host,
      beforeCaption: typeof host.caption === "string" ? host.caption : "",
      beforeSnapshot: copyDialogBoxes()
    };
    return captionEditSession;
  }

  function commitFigureCaptionEdit() {
    if (!captionEditSession) return;
    const session = captionEditSession;
    captionEditSession = null;
    const afterCaption = typeof session.host.caption === "string" ? session.host.caption : "";
    if (afterCaption !== session.beforeCaption) {
      rememberDialogBoxes(session.beforeSnapshot);
    }
  }

  function cancelFigureCaptionEdit() {
    const input = $("pageFigureCaptionInput");
    if (captionEditSession) {
      const { host, boxIndex, beforeCaption } = captionEditSession;
      captionEditSession = null;
      host.caption = beforeCaption;
      if (input) input.value = beforeCaption;
      syncBoxCaptionBadge(boxIndex);
      updateCropDraftAttention();
    }
    input?.blur();
    focusCropDialog({ preferSelection: true });
  }

  function focusSelectedFigureOnStage(index, { focusNode = false } = {}) {
    const surface = $("pageStage")?.querySelector(".stage-surface");
    if (!surface || !Number.isInteger(index) || !dialog.boxes[index]) return null;
    selectFigureBox(surface, index);
    const node = surface.querySelector(`.edit-box.figure[data-box-index="${index}"]`);
    node?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (focusNode) node?.focus({ preventScroll: true });
    return node;
  }

  function enterFigureCaptionEdit({ index = null, triggerKey = "" } = {}) {
    if (dialog.mode !== "figures" || dialog.layoutWorkspace) return;
    const pageOrder = QBManualCrop.orderedFigureIndices(dialog.boxes, dialog.page);
    if (!pageOrder.length) {
      toast("当前页还没有配图框，请先在原卷上两点框选");
      return;
    }
    const targetIdx = Number.isInteger(index) && pageOrder.includes(index)
      ? index
      : (Number.isInteger(dialog.selected) && pageOrder.includes(dialog.selected) ? dialog.selected : pageOrder[0]);
    focusSelectedFigureOnStage(targetIdx, { focusNode: false });
    const input = $("pageFigureCaptionInput");
    if (!input || input.disabled) return;
    const host = figureCaptionHost(targetIdx);
    input.value = host && typeof host.caption === "string" ? host.caption : "";
    startCaptionSession(targetIdx);
    suppressCaptionTriggerChar = triggerKey && triggerKey.length === 1
      ? { char: triggerKey, until: Date.now() + 180 }
      : null;
    input.focus({ preventScroll: true });
    input.select();
  }

  $("pageFigureCaptionInput")?.addEventListener("beforeinput", (event) => {
    if (suppressCaptionTriggerChar && event.data === suppressCaptionTriggerChar.char
      && Date.now() <= suppressCaptionTriggerChar.until) {
      suppressCaptionTriggerChar = null;
      event.preventDefault();
      return;
    }
    suppressCaptionTriggerChar = null;
  });

  $("pageFigureCaptionInput")?.addEventListener("focus", () => {
    if (!captionEditSession) startCaptionSession(dialog.selected);
  });

  $("pageFigureCaptionInput")?.addEventListener("blur", () => {
    commitFigureCaptionEdit();
  });

  $("pageFigureCaptionInput")?.addEventListener("input", (event) => {
    const host = captionEditSession?.host || figureCaptionHost();
    if (!host) return;
    host.caption = event.target.value;
    syncBoxCaptionBadge(captionEditSession?.boxIndex ?? dialog.selected);
    updateCropDraftAttention();
  });

  $("pageFigureCaptionInput")?.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      commitFigureCaptionEdit();
      event.target.blur();
      focusCropDialog({ preferSelection: true });
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelFigureCaptionEdit();
      return;
    }
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const pageOrder = QBManualCrop.orderedFigureIndices(dialog.boxes, dialog.page);
      if (pageOrder.length < 2) return;
      event.preventDefault();
      event.stopPropagation();
      commitFigureCaptionEdit();
      const curPos = pageOrder.indexOf(dialog.selected);
      const step = event.shiftKey ? -1 : 1;
      const nextPos = curPos >= 0 ? (curPos + step + pageOrder.length) % pageOrder.length : 0;
      enterFigureCaptionEdit({ index: pageOrder[nextPos] });
    }
  });

  $("pageFigureAnchorSelect")?.addEventListener("change", (event) => {
    const host = figureCaptionHost();
    if (!host || host.slot !== "stem") return;
    const nextAnchor = String(event.target.value || "").trim();
    const prevAnchor = typeof host.anchor === "string" ? host.anchor.trim() : "";
    const prevGroup = typeof host.row_group === "string" ? host.row_group.trim() : "";
    if (nextAnchor === prevAnchor) return;
    rememberDialogBoxes();
    const stemHosts = dialog.boxes.filter((b) => !(b.join && joinHost(b)) && b.slot === "stem");
    // 同行组整组联动：若该图与同位置其他图已成同行组，切换位置时整组一起移动，不拆散原同行组。
    const groupMembers = prevGroup
      ? stemHosts.filter(
        (b) => (typeof b.anchor === "string" ? b.anchor.trim() : "") === prevAnchor
          && (typeof b.row_group === "string" ? b.row_group.trim() : "") === prevGroup
      )
      : [host];
    const moving = groupMembers.length >= 2 ? groupMembers : [host];
    const movingSet = new Set(moving);
    const peersAtDest = stemHosts.filter((b) => !movingSet.has(b) && (typeof b.anchor === "string" ? b.anchor.trim() : "") === nextAnchor);
    const destGroup = peersAtDest.find((b) => typeof b.row_group === "string" && b.row_group.trim())?.row_group?.trim() || "";
    moving.forEach((b) => {
      b.anchor = nextAnchor;
      if (nextAnchor) b.anchor_host = "stem";
      else delete b.anchor_host;
      if (destGroup) b.row_group = destGroup;
      else if (moving.length < 2 && prevGroup) b.row_group = "";
    });
    if (moving.length > 1) {
      toast(`已将同行组 ${moving.length} 张图一起移至新位置（Ctrl+Z 可撤销）`);
    }
    syncFigureCaptionBar();
    updateCropDraftAttention();
  });

  $("pageFigureRowToggle")?.addEventListener("change", (event) => {
    const host = figureCaptionHost();
    if (!host || host.slot !== "stem") return;
    rememberDialogBoxes();
    const stemHosts = dialog.boxes.filter((b) => !(b.join && joinHost(b)) && b.slot === "stem");
    const curAnchor = typeof host.anchor === "string" ? host.anchor.trim() : "";
    const peers = stemHosts.filter((b) => (typeof b.anchor === "string" ? b.anchor.trim() : "") === curAnchor);
    if (event.target.checked) {
      const used = new Set(stemHosts.map((b) => (typeof b.row_group === "string" ? b.row_group.trim() : "")).filter(Boolean));
      let tag = peers.find((b) => typeof b.row_group === "string" && b.row_group.trim())?.row_group?.trim() || "";
      if (!tag) {
        let n = 1;
        while (used.has(`r${n}`)) n += 1;
        tag = `r${n}`;
      }
      peers.forEach((b) => {
        if (b.layout !== "left" && b.layout !== "right") b.row_group = tag;
      });
    } else {
      const oldTag = typeof host.row_group === "string" ? host.row_group.trim() : "";
      host.row_group = "";
      if (oldTag) {
        const remain = peers.filter((b) => b !== host && (typeof b.row_group === "string" ? b.row_group.trim() : "") === oldTag);
        if (remain.length < 2) remain.forEach((b) => { b.row_group = ""; });
      }
    }
    syncFigureCaptionBar();
    updateCropDraftAttention();
  });

  $("pageFigureQuickFill")?.addEventListener("click", (event) => {
    const btn = event.target.closest?.("button[data-quick-fill]");
    if (!btn || dialog.mode !== "figures" || dialog.layoutWorkspace) return;
    const preset = btn.dataset.quickFill;
    const pageOrder = QBManualCrop.orderedFigureIndices(dialog.boxes, dialog.page);
    const stemIndices = pageOrder.filter((idx) => {
      const b = dialog.boxes[idx];
      return b && !b.join && b.slot === "stem";
    });
    if (stemIndices.length < 2) return;
    const emptyIndices = stemIndices.filter((idx) => !(dialog.boxes[idx].caption || "").trim());
    const targets = emptyIndices.length ? emptyIndices : stemIndices;
    const labels = QBManualCrop.quickFillLabels(preset, targets.length);
    rememberDialogBoxes();
    targets.forEach((idx, i) => {
      dialog.boxes[idx].caption = labels[i];
      syncBoxCaptionBadge(idx);
    });
    syncFigureCaptionBar();
    updateCropDraftAttention();
    const quickMenu = $("pageFigureQuickFill");
    if (quickMenu) quickMenu.open = false;
    toast(`已按从左到右填入 ${labels.slice(0, 4).join("、")}${labels.length > 4 ? "…" : ""}（Ctrl+Z 可撤销）`);
  });

  document.addEventListener("pointerdown", (event) => {
    const quickMenu = $("pageFigureQuickFill");
    if (quickMenu?.open && !quickMenu.contains(event.target)) quickMenu.open = false;
    const shortcutDetails = $("pageShortcutReference")?.querySelector("details[open]");
    if (shortcutDetails && !shortcutDetails.contains(event.target)) shortcutDetails.open = false;
  });

  function selectFigureBox(surface, index) {
    dialog.selected = index;
    surface.querySelectorAll(".edit-box.figure").forEach((item) => {
      const selected = Number(item.dataset.boxIndex) === index;
      item.classList.toggle("selected", selected);
      const label = item.querySelector(".box-label");
      if (label) label.textContent = selected ? label.dataset.fullLabel : label.dataset.shortLabel;
    });
    if (surface.isConnected) autoPlaceFigureLabels(surface);
    syncFigureCaptionBar();
  }

  function labelsOverlap(a, b) {
    return a.left < b.right + 4 && a.right + 4 > b.left && a.top < b.bottom + 4 && a.bottom + 4 > b.top;
  }

  function clampFigureLabel(tab, offset, surfaceRect) {
    let [x, y] = offset;
    tab.style.transform = `translate(${x}px, ${y}px)`;
    const rect = tab.getBoundingClientRect();
    if (rect.left < surfaceRect.left) x += surfaceRect.left - rect.left;
    if (rect.right > surfaceRect.right) x -= rect.right - surfaceRect.right;
    if (rect.top < surfaceRect.top) y += surfaceRect.top - rect.top;
    if (rect.bottom > surfaceRect.bottom) y -= rect.bottom - surfaceRect.bottom;
    const clamped = [Math.round(x), Math.round(y)];
    tab.style.transform = `translate(${clamped[0]}px, ${clamped[1]}px)`;
    return clamped;
  }

  function autoPlaceFigureLabels(surface) {
    const occupied = [];
    const tabs = [...surface.querySelectorAll(".edit-box.figure .box-tab")];
    const manualTabs = tabs.filter((tab) => tab.dataset.manualLabel === "true");
    const automaticTabs = tabs.filter((tab) => tab.dataset.manualLabel !== "true");
    const surfaceRect = surface.getBoundingClientRect();
    manualTabs.forEach((tab) => {
      const box = dialog.boxes[Number(tab.closest(".edit-box")?.dataset.boxIndex)];
      if (!box) return;
      const [x, y] = clampFigureLabel(
        tab, [Number(box.label_offset?.x) || 0, Number(box.label_offset?.y) || 0], surfaceRect
      );
      box.label_offset = { x, y };
      occupied.push(tab.getBoundingClientRect());
    });
    automaticTabs.forEach((tab) => {
      const box = dialog.boxes[Number(tab.closest(".edit-box")?.dataset.boxIndex)];
      if (!box) return;
      const candidates = [[0, 0], [0, -28], [0, 28], [0, -56], [0, 56], [48, 0], [-48, 0]];
      let chosen = candidates[0];
      for (const offset of candidates) {
        const positioned = clampFigureLabel(tab, offset, surfaceRect);
        chosen = positioned;
        if (!occupied.some((other) => labelsOverlap(tab.getBoundingClientRect(), other))) { chosen = offset; break; }
      }
      chosen = clampFigureLabel(tab, chosen, surfaceRect);
      tab.dataset.autoX = String(chosen[0]);
      tab.dataset.autoY = String(chosen[1]);
      occupied.push(tab.getBoundingClientRect());
    });
    if (menuIsOpen() && dialog.slotAnchor?.isConnected) positionFigureSlotMenu(dialog.slotAnchor);
  }

  function startLabelDrag(event, surface, index, tab, box) {
    if (event.button !== 0) return;
    event.stopPropagation();
    selectFigureBox(surface, index);
    const start = { x: event.clientX, y: event.clientY };
    const origin = box.label_offset || {
      x: Number(tab.dataset.autoX || 0), y: Number(tab.dataset.autoY || 0)
    };
    const savedOffset = box.label_offset ? { ...box.label_offset } : null;
    let moved = false;
    const move = (moveEvent) => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      box.label_offset = { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) };
      updateCropDraftAttention();
      tab.dataset.manualLabel = "true";
      tab.style.transform = `translate(${box.label_offset.x}px, ${box.label_offset.y}px)`;
    };
    const up = () => {
      finish();
      if (moved) {
        box.suppressLabelClick = true;
        autoPlaceFigureLabels(surface);
      }
    };
    const cancel = () => {
      finish();
      if (savedOffset) box.label_offset = savedOffset;
      else delete box.label_offset;
      updateCropDraftAttention();
      if (surface.isConnected) autoPlaceFigureLabels(surface);
    };
    const finish = () => {
      dialog.drag = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
    };
    dialog.drag = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  }

  $("figureSlotMenu").querySelectorAll("[data-figure-slot]").forEach((item) => {
    item.addEventListener("click", () => chooseFigureSlot(item.dataset.figureSlot));
  });
  $("figureSlotMenu").querySelector("[data-figure-slot-cancel]").addEventListener("click", () => {
    closeFigureSlotMenu({ cancelPending: true, rerender: true });
  });
  const SLOT_KEYS = { s: "stem", a: "A", b: "B", c: "C", d: "D", e: "E", f: "F", g: "G", h: "H", p: "analysis", x: "irrelevant", j: "join" };
  $("figureSlotMenu").addEventListener("keydown", (event) => {
    if (dialog.saving || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeFigureSlotMenu({ cancelPending: true, rerender: true });
      return;
    }
    const slot = !event.ctrlKey && !event.metaKey && !event.altKey && SLOT_KEYS[event.key.toLowerCase()];
    if (!slot) return;
    event.preventDefault();
    event.stopPropagation();
    chooseFigureSlot(slot);
  });
  $("figureSlotMenu").addEventListener("toggle", (event) => {
    if (event.newState !== "closed" || !dialog.slotTarget) return;
    dialog.slotTarget = null;
    dialog.pendingFigure = null;
    $("figureSlotMenu").hidden = true;
    if ($("pageDialog").open) renderStage();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menuIsOpen() || $("figureSlotMenu").contains(event.target)) return;
    if (event.target.closest?.(".box-label, .candidate, #pageDialogSave")) return;
    closeFigureSlotMenu({ cancelPending: true, rerender: true });
  });
  window.addEventListener("resize", () => {
    const surface = $("pageStage").querySelector(".stage-surface");
    if ($("pageDialog").open) {
      const wide = window.innerWidth >= 900;
      if (wide !== dialog.previewWide) { $("pageCropPreviewDetails").open = wide; dialog.previewWide = wide; }
      anchorCanvasZoom($("pageStage"), surface, applyPageZoom);
    }
    if ($("pageDialog").open && dialog.mode === "figures" && surface) autoPlaceFigureLabels(surface);
    else if (menuIsOpen() && dialog.slotAnchor?.isConnected) positionFigureSlotMenu(dialog.slotAnchor);
  });
  $("pageStage").addEventListener("scroll", () => {
    if (menuIsOpen() && dialog.slotAnchor?.isConnected) positionFigureSlotMenu(dialog.slotAnchor);
  }, { passive: true });
  $("pageDialog").addEventListener("close", () => {
    // Native close events can arrive after an intentional close/reopen.
    // Never tear down a new editor in response to the previous event.
    if ($("pageDialog").open || !dialog.active) return;
    cancelPendingPageOpening();
    releasePageDialog();
  });

  function renderStage() {
    cancelFigureSketch();
    updateCropDraftAttention();
    renderRegionPieces();
    if (typeof syncFigureCaptionBar === "function") syncFigureCaptionBar();
    const stage = $("pageStage");
    const scroll = { left: stage.scrollLeft, top: stage.scrollTop };
    stage.replaceChildren();
    dialog.imageReady = false;
    ["pageZoomFit", "pageZoomWidth", "pageZoomOut", "pageZoomIn"].forEach((id) => { $(id).disabled = true; });
    $("pageImageState").hidden = false;
    $("pageImageState").classList.remove("page-image-error");
    $("pageImageState").textContent = "正在加载原卷…";
    $("pageImageRetry").hidden = true;
    const page = pageInfo(dialog.page);
    const surface = el("div", "stage-surface");
    const session = dialog.session, paperId = dialog.paperId;
    const currentImage = () => surface.isConnected && $("pageDialog").open
      && dialog.session === session && dialog.paperId === paperId && state.paperId === paperId;
    surface.style.aspectRatio = `${page.width} / ${page.height}`;
    const image = el("img");
    image.src = previewUrl(state.paperId, dialog.page);
    image.alt = `原卷第 ${dialog.page + 1} 页`;
    image.draggable = false;
    image.addEventListener("load", () => {
      if (!currentImage()) return;
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        surface.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`;
      }
      dialog.imageReady = true;
      $("pageImageState").hidden = true;
      applyPageZoom();
      if (dialog.layoutWorkspace && $("pageDialog").open) centerLayoutFocus(surface);
    }, { once: true });
    image.addEventListener("error", () => {
      if (!currentImage()) return;
      dialog.imageReady = false;
      $("pageImageState").hidden = false;
      $("pageImageState").textContent = "原卷图片没能加载，请重试。";
      $("pageImageState").classList.add("page-image-error");
      $("pageImageRetry").hidden = false;
      applyPageZoom();
    }, { once: true });
    surface.append(image);
    if (dialog.layoutWorkspace) {
      originalLayout.renderSurface(surface);
      if (dialog.layoutCenterMargins) applyLayoutCenterMargins(surface);
      stage.append(surface);
      applyPageZoom();
      stage.scrollTo(scroll);
      return;
    }
    const q = dialog.question;

    // 参照：其他题的范围（淡灰），配图模式下还有本题范围和候选图。
    state.questions.forEach((other) => {
      const own = q && other.id === q.id;
      if (dialog.mode === "regions" && own) return;
      if ((dialog.mode === "figures" || dialog.mode === "read") && !own) return;
      other.regions.filter((r) => r.page_idx === dialog.page).forEach((region) => {
        const ghost = el("span", own ? "ghost own" : "ghost");
        placeBox(ghost, region.bbox);
        if (!own) ghost.append(el("span", "ghost-label", `第 ${other.number} 题`));
        surface.append(ghost);
      });
    });
    if (dialog.mode === "figures") {
      (q.figure_candidates || []).filter((c) => c.page_idx === dialog.page).forEach((candidate) => {
        const candidateKey = figureCandidateKey(candidate);
        if (dialog.ignoredCandidates.has(candidateKey)) return;
        const used = dialog.boxes.some((box) => box.candidate_key === candidateKey
          || (box.page_idx === candidate.page_idx
            && box.bbox.every((v, i) => Math.abs(v - candidate.bbox[i]) < 0.5)));
        if (used) return;
        const option = el("button", "candidate");
        option.type = "button";
        option.title = "候选图：点一下加为配图";
        option.append(el("span", "candidate-label", "＋ 加为配图"));
        placeBox(option, candidate.bbox);
        option.addEventListener("click", (event) => {
          event.stopPropagation();
          if (event.detail === 2) return; // The following dblclick copies a same-size frame.
          if (menuIsOpen()) {
            closeFigureSlotMenu({ cancelPending: true, rerender: true });
            return;
          }
          openFigureSlotMenu(option, {
            kind: "new", candidateKey,
            box: { page_idx: candidate.page_idx, bbox: [...candidate.bbox] }
          });
        });
        surface.append(option);
      });
    }

    dialog.boxes.forEach((box, index) => {
      if (box.page_idx !== dialog.page) return;
      const node = el("div", `edit-box ${dialog.mode === "figures" ? "figure" : "region"}`);
      node.dataset.boxIndex = String(index);
      placeBox(node, box.bbox);
      node.tabIndex = 0;
      node.setAttribute("role", "group");
      const joined = dialog.mode === "figures" && box.join && joinHost(box);
      if (joined) node.classList.add("joined");
      const isAnalysis = dialog.mode === "figures" && !joined && box.slot === "stem" && box.anchor_host === "analysis";
      node.setAttribute("aria-label", `${dialog.mode === "figures" ? (joined ? "接在上一张图下面的一块" : isAnalysis ? "解析配图" : (SLOT_NAMES[box.slot] || box.slot) + "配图")
        : dialog.mode === "read" ? "要识读的这一块" : `第 ${index + 1} 段范围`}；方向键移动，Delete 删除`);
      const shortLabel = joined ? "接" : isAnalysis ? "解" : box.slot === "stem" ? "题" : box.slot;
      const fullLabel = joined ? `接在上一张图下面（${SLOT_NAMES[joined.slot] || joined.slot}）` : isAnalysis ? "解析" : SLOT_NAMES[box.slot] || box.slot;
      const label = el("button", "box-label", dialog.mode === "figures"
        ? (dialog.selected === index ? fullLabel : shortLabel) : dialog.mode === "read" ? "识读这一块" : `第 ${index + 1} 段`);
      label.type = "button";
      if (dialog.mode === "figures") {
        label.dataset.shortLabel = shortLabel;
        label.dataset.fullLabel = fullLabel;
        label.title = `${fullLabel}的配图。点击选择明确归属；拖动只移动标签，不改变裁剪范围`;
        label.addEventListener("pointerdown", (event) => startLabelDrag(event, surface, index, tab, box));
        label.addEventListener("click", (event) => {
          event.stopPropagation();
          if (box.suppressLabelClick) { delete box.suppressLabelClick; return; }
          if (dialog.pendingFigure) {
            closeFigureSlotMenu({ cancelPending: true, rerender: true });
            return;
          }
          openFigureSlotMenu(label, { kind: "existing", index });
        });
      }
      const remove = el("button", "box-remove", "×");
      remove.type = "button";
      remove.title = "删除这个框（也可以先点选框，再按 Delete 键）";
      // 按下就删：不等 click，避免手指/触控板轻微移动导致 click 丢失。
      remove.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeBox(index);
      });
      remove.addEventListener("click", (event) => event.stopPropagation());
      remove.addEventListener("keydown", (event) => {
        if (!['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        removeBox(index);
      });
      if (dialog.selected === index) node.classList.add("selected");
      const tab = el("div", "box-tab");
      tab.append(label, remove);
      if (dialog.mode === "figures" && box.label_offset) {
        tab.dataset.manualLabel = "true";
        tab.style.transform = `translate(${Number(box.label_offset.x) || 0}px, ${Number(box.label_offset.y) || 0}px)`;
      }
      node.append(tab);
      if (dialog.mode === "figures" && !joined) {
        const capText = typeof box.caption === "string" ? box.caption.trim() : "";
        const capBadge = el("span", "box-caption-badge", capText);
        capBadge.hidden = !capText;
        node.append(capBadge);
      }
      ["nw", "ne", "sw", "se", "n", "s", "w", "e"].forEach((handle) => {
        const grip = el("span", `grip grip-${handle}`);
        grip.dataset.handle = handle;
        node.append(grip);
      });
      node.addEventListener("pointerdown", (event) => {
        if (dialog.mode === "figures") selectFigureBox(surface, index);
        else dialog.selected = index;
        startDrag(event, surface, index, event.target.dataset.handle || "move");
      });
      node.addEventListener("focus", () => {
        if (dialog.mode === "figures") selectFigureBox(surface, index);
        else {
          dialog.selected = index;
          surface.querySelectorAll(".edit-box.selected").forEach((item) => item.classList.remove("selected"));
          node.classList.add("selected");
        }
      });
      node.addEventListener("keydown", (event) => {
        if (dialog.mode === "figures") return;
        if (dialog.saving || dialog.closing || event.defaultPrevented || event.isComposing || event.keyCode === 229
          || event.ctrlKey || event.metaKey || event.altKey || menuIsOpen()
          || document.querySelector('dialog[open]:not(#pageDialog)')
          || QBUpload.isEditingTarget(event.target) || event.target.closest?.("button, a, summary")) return;
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 20 : 5;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        rememberDialogBoxes(null, { coalesceKey: `move:${index}` });
        box.bbox = QBManualCrop.moveCropBox(box.bbox, dx, dy);
        updateCropDraftAttention();
        placeBox(node, box.bbox);
        renderRegionPieces();
      });
      surface.append(node);
    });
    if (dialog.mode === "figures") requestAnimationFrame(() => {
      if (surface.isConnected) autoPlaceFigureLabels(surface);
    });
    // While a new figure is being outlined, the second click belongs to it,
    // including manual question ranges and clicks over existing controls.
    let suppressSketchClick = false;
    surface.addEventListener("pointerdown", (event) => {
      if (!dialog.sketch) return;
      if (event.button !== 0 || dialog.spacePan || dialog.tool !== "draw") {
        cancelFigureSketch();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      suppressSketchClick = true;
      dialog.sketch.complete(event);
    }, { capture: true });
    surface.addEventListener("click", (event) => {
      if (!suppressSketchClick) return;
      suppressSketchClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true });
    surface.addEventListener("dblclick", (event) => {
      if (dialog.mode !== "figures" || event.target.closest?.(".grip, .box-label, .box-remove")) return;
      event.preventDefault();
      event.stopPropagation();
      duplicateFigureAt(event, surface);
    }, { capture: true });
    surface.addEventListener("pointerdown", (event) => {
      if (event.target !== surface && event.target !== image && !event.target.classList.contains("ghost")) return;
      if (menuIsOpen()) {
        closeFigureSlotMenu({ cancelPending: true, rerender: true });
        return;
      }
      if (["figures", "new", "regions"].includes(dialog.mode)) startFigureSketch(event, surface);
      else startDrag(event, surface, null, "create");
    });
    stage.append(surface);
    applyPageZoom();
    stage.scrollTo(scroll);
    if (!dialog.scrolled) {
      dialog.scrolled = true;
      image.addEventListener("load", () => {
        surface.querySelector(".edit-box, .ghost.own")?.scrollIntoView({ block: "center" });
      }, { once: true });
    }
  }

  function clearLayoutCenterMargins(surface) {
    dialog.layoutCenterMargins = false;
    const node = surface || $("pageStage").querySelector(".stage-surface");
    if (node) node.style.margin = "";
  }

  function applyLayoutCenterMargins(surface) {
    const stage = $("pageStage");
    if (!(stage.clientWidth > 40) || !(stage.clientHeight > 40)) return false;
    const vertical = Math.max(24, Math.round(stage.clientHeight * 0.46));
    const horizontal = Math.max(24, Math.round(stage.clientWidth * 0.46));
    surface.style.margin = `${vertical}px ${horizontal}px`;
    return true;
  }

  function centerLayoutFocus(surface) {
    const focus = dialog.layoutFocus;
    if (!focus || !dialog.layoutWorkspace || !$("pageDialog").open || !surface?.isConnected) return;
    const stage = $("pageStage");
    if (!(stage.clientWidth > 40) || !(stage.clientHeight > 40)) return;
    const target = [...surface.querySelectorAll("[data-layout-source-question-id]")].find((node) =>
      Number(node.dataset.layoutSourceQuestionId) === Number(focus.questionId)
      && Number(node.dataset.layoutCoveragePiece) === Number(focus.index));
    // 当前页没有这段题框时，不能先铺上半屏空白。否则滚动停在原点，
    // 整页原卷会缩在右栏右下角。
    if (!target) {
      clearLayoutCenterMargins(surface);
      dialog.layoutFocus = null;
      return;
    }
    // 从审核卡回原卷时保留整页上下文。只有编辑片段才需要额外的居中留白。
    if (dialog.mode === "view" && dialog.zoomMode === "fit") {
      clearLayoutCenterMargins(surface);
    } else {
      if (!applyLayoutCenterMargins(surface)) return;
      dialog.layoutCenterMargins = true;
    }
    requestAnimationFrame(() => {
      if (!surface.isConnected || !dialog.layoutWorkspace) return;
      const frame = target.getBoundingClientRect(), bounds = stage.getBoundingClientRect();
      if (frame.width < 1 || frame.height < 1) {
        clearLayoutCenterMargins(surface);
        dialog.layoutFocus = null;
        return;
      }
      stage.scrollTo({
        left: Math.max(0, stage.scrollLeft + frame.left + frame.width / 2 - (bounds.left + stage.clientWidth / 2)),
        top: Math.max(0, stage.scrollTop + frame.top + frame.height / 2 - (bounds.top + stage.clientHeight / 2)),
        behavior: "instant"
      });
      dialog.layoutFocus = null;
    });
  }

  function pointFrom(event, surface) {
    const rect = surface.getBoundingClientRect();
    return [
      Math.min(1000, Math.max(0, ((event.clientX - rect.left) / rect.width) * 1000)),
      Math.min(1000, Math.max(0, ((event.clientY - rect.top) / rect.height) * 1000))
    ];
  }

  function cancelFigureSketch() {
    if (dialog.sketch) dialog.sketch.cancel();
  }

  function duplicateFigureAt(event, surface) {
    if (dialog.saving || event.button !== 0 || dialog.mode !== "figures" || dialog.tool !== "draw"
      || dialog.spacePan || !dialog.imageReady) return;
    const corner = pointFrom(event, surface);
    const local = dialog.boxes.filter((box) => box.page_idx === dialog.page);
    const nearest = local.reduce((best, box) => {
      const distance = (box.bbox[0] + box.bbox[2] - 2 * corner[0]) ** 2
        + (box.bbox[1] + box.bbox[3] - 2 * corner[1]) ** 2;
      return !best || distance < best.distance ? { box, distance } : best;
    }, null)?.box || dialog.boxes[dialog.selected] || dialog.boxes[dialog.boxes.length - 1];
    cancelFigureSketch();
    // A double click also emits two ordinary clicks. Discard only their
    // temporary assignment, never an existing figure or its chosen slot.
    const pendingPreview = dialog.pendingFigure && dialog.slotAnchor;
    closeFigureSlotMenu({ cancelPending: true, rerender: false });
    if (pendingPreview?.classList.contains("pending-assignment")) pendingPreview.remove();
    if (!nearest) {
      showCropResult("请先框一张配图并选择归属，再双击下一张图的左上角复制同样大小的框。", true);
      return;
    }
    const width = Math.round((nearest.bbox[2] - nearest.bbox[0]) * 10) / 10;
    const height = Math.round((nearest.bbox[3] - nearest.bbox[1]) * 10) / 10;
    if (![width, height].every((size) => Number.isFinite(size) && size > 0 && size <= 1000)) {
      showCropResult("这个框的尺寸不能完整放进当前页，请先调整原框，再复制。", true);
      return;
    }
    const x = Math.round(corner[0] * 10) / 10;
    const y = Math.round(corner[1] * 10) / 10;
    if (x + width > 1000 || y + height > 1000) {
      showCropResult("同样大小的框在这里放不下，请把左上角移离右边或下边，再双击。", true);
      return;
    }
    const bbox = [x, y, x + width, y + height].map((value) => Math.round(value * 10) / 10);
    const preview = el("div", "edit-box figure pending-assignment");
    placeBox(preview, bbox);
    surface.append(preview);
    openFigureSlotMenu(preview, { kind: "new", box: { page_idx: dialog.page, bbox } });
    showCropGuide("已复制附近框的尺寸，请选择这张图属于题干或哪个选项。");
  }

  function startFigureSketch(event, surface) {
    if (dialog.saving || dialog.sketch || dialog.drag || event.button !== 0 || !["figures", "new", "regions"].includes(dialog.mode)
      || dialog.tool !== "draw" || dialog.spacePan || !dialog.imageReady) return;
    if (["new", "regions"].includes(dialog.mode) && dialog.boxes.length >= 12) {
      toast("一道题最多保留 12 段范围，请合并相邻片段后再添加", "error");
      return;
    }
    event.preventDefault();
    $("pageStage").focus({ preventScroll: true });
    const start = pointFrom(event, surface);
    const page = dialog.page;
    const session = dialog.session;
    const mode = dialog.mode;
    const preview = el("div", `edit-box ${mode === "figures" ? "figure" : "region"} drawing`);
    preview.setAttribute("aria-hidden", "true");
    // Show a small outline immediately; it becomes the actual rectangle as
    // the released mouse moves. Only a valid second click creates a figure.
    placeBox(preview, [Math.max(0, start[0] - 6), Math.max(0, start[1] - 6),
      Math.min(1000, start[0] + 6), Math.min(1000, start[1] + 6)]);
    surface.append(preview);
    showCropResult("");
    showCropGuide(`移动鼠标到另一个角，再点一下固定${mode === "figures" ? "配图" : "题目"}范围；Esc 取消新框。`);
    const bboxAt = (next) => {
      const [x, y] = pointFrom(next, surface);
      return [Math.min(x, start[0]), Math.min(y, start[1]), Math.max(x, start[0]), Math.max(y, start[1])]
        .map((value) => Math.round(value * 10) / 10);
    };
    const stillCurrent = () => surface.isConnected && $("pageDialog").open
      && dialog.mode === mode && dialog.page === page && dialog.session === session;
    const move = (next) => {
      if (!stillCurrent()) { cancel(); return; }
      if (next.pointerId !== event.pointerId) return;
      placeBox(preview, bboxAt(next));
    };
    const finish = () => {
      if (dialog.sketch === sketch) dialog.sketch = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      showCropGuide("");
    };
    const cancel = () => {
      finish();
      showCropResult("");
      preview.remove();
      updateCropDraftAttention();
    };
    const complete = (next) => {
      if (!stillCurrent()) { cancel(); return; }
      if (next.pointerType && event.pointerType && next.pointerType !== event.pointerType) return;
      const bbox = bboxAt(next);
      placeBox(preview, bbox);
      if (bbox[2] - bbox[0] <= 8 || bbox[3] - bbox[1] <= 8) {
        showCropResult("范围太小，请移动鼠标后再点一下；Esc 取消新框。", true);
        return;
      }
      finish();
      showCropResult("");
      if (mode === "figures") {
        preview.classList.remove("drawing");
        preview.classList.add("pending-assignment");
        openFigureSlotMenu(preview, { kind: "new", box: { page_idx: page, bbox } });
      } else {
        rememberDialogBoxes(copyDialogBoxes());
        dialog.boxes.push({ page_idx: page, bbox });
        dialog.selected = dialog.boxes.length - 1;
        preview.remove();
        renderPageTabs();
        renderStage();
        $("pageStage").querySelector(`[data-box-index="${dialog.selected}"]`)?.focus({ preventScroll: true });
      }
    };
    const sketch = { cancel, complete };
    dialog.sketch = sketch;
    updateCropDraftAttention();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  }

  function startDrag(event, surface, index, handle) {
    if (dialog.saving || event.button !== 0 || dialog.mode === "view" || dialog.tool === "pan" || dialog.spacePan || !dialog.imageReady) return;
    if (handle === "create" && ["new", "regions"].includes(dialog.mode) && dialog.boxes.length >= 12) {
      toast("一道题最多保留 12 段范围，请合并相邻片段后再添加", "error");
      return;
    }
    (index === null ? $("pageStage") : surface.querySelector(`[data-box-index="${index}"]`))?.focus({ preventScroll: true });
    event.preventDefault();
    const start = pointFrom(event, surface);
    const target = index === null ? null : event.currentTarget;
    const box = index === null ? null : dialog.boxes[index];
    const original = box ? [...box.bbox] : null;
    const before = copyDialogBoxes();
    let preview = null;
    if (handle === "create") {
      preview = el("div", `edit-box ${dialog.mode === "figures" ? "figure" : "region"} drawing`);
      surface.append(preview);
    }
    const move = (moveEvent) => {
      const [x, y] = pointFrom(moveEvent, surface);
      const dx = x - start[0];
      const dy = y - start[1];
      if (handle === "create") {
        placeBox(preview, [Math.min(x, start[0]), Math.min(y, start[1]), Math.max(x, start[0]), Math.max(y, start[1])]);
        return;
      }
      let [x0, y0, x1, y1] = original;
      if (handle === "move") {
        const w = x1 - x0;
        const h = y1 - y0;
        x0 = Math.min(1000 - w, Math.max(0, x0 + dx)); y0 = Math.min(1000 - h, Math.max(0, y0 + dy));
        x1 = x0 + w; y1 = y0 + h;
      } else {
        if (handle.includes("w")) x0 = Math.min(x1 - 5, original[0] + dx);
        if (handle.includes("e")) x1 = Math.max(x0 + 5, original[2] + dx);
        if (handle.includes("n")) y0 = Math.min(y1 - 5, original[1] + dy);
        if (handle.includes("s")) y1 = Math.max(y0 + 5, original[3] + dy);
      }
      box.bbox = [x0, y0, x1, y1].map((v) => Math.round(Math.min(1000, Math.max(0, v)) * 10) / 10);
      updateCropDraftAttention();
      placeBox(target, box.bbox);
    };
    const up = (upEvent) => {
      finish();
      if (handle === "create") {
        const [x, y] = pointFrom(upEvent, surface);
        const bbox = [Math.min(x, start[0]), Math.min(y, start[1]), Math.max(x, start[0]), Math.max(y, start[1])].map((v) => Math.round(v * 10) / 10);
        if (bbox[2] - bbox[0] > 8 && bbox[3] - bbox[1] > 8) {
          if (dialog.mode === "figures") {
            preview.classList.remove("drawing");
            preview.classList.add("pending-assignment");
            openFigureSlotMenu(preview, { kind: "new", box: { page_idx: dialog.page, bbox } });
            return;
          }
          if (dialog.mode === "read") dialog.boxes = [];
          rememberDialogBoxes(before);
          dialog.boxes.push({ page_idx: dialog.page, bbox });
          dialog.selected = dialog.boxes.length - 1;
          renderPageTabs();
        }
        preview.remove();
      } else if (box && JSON.stringify(box.bbox) !== JSON.stringify(original)) {
        rememberDialogBoxes(before);
      } else if (dialog.mode === "figures") {
        // Keep an unmoved frame connected so the browser can deliver the
        // following click/double-click without starting another gesture.
        return;
      }
      renderStage();
      $("pageStage").querySelector(`[data-box-index="${dialog.selected}"]`)?.focus({ preventScroll: true });
    };
    const cancel = () => {
      finish();
      if (box) { box.bbox = original; if (target.isConnected) placeBox(target, original); }
      preview?.remove();
      updateCropDraftAttention();
    };
    const finish = () => {
      dialog.drag = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
    };
    dialog.drag = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  }

  function readingOrder(boxes) {
    return dialog.mode === "figures" ? QBFigureJoin.readingOrder(boxes)
      : boxes.map((box) => ({ page_idx: box.page_idx, bbox: [...box.bbox] }));
  }

  function setCropSaving(saving) {
    dialog.saving = saving;
    editGuard.setSaving(CROP_EDIT_KEY, saving);
    $("pageDialog").classList.toggle("saving", saving);
    if (saving) {
      dialog.disabledControls = [...$("pageDialog").querySelectorAll("button, input, select")].map((node) => [node, node.disabled]);
      dialog.disabledControls.forEach(([node]) => { node.disabled = true; });
      $("pageDialogSaveNext").textContent = "正在保存…";
    } else {
      (dialog.disabledControls || []).forEach(([node, disabled]) => { if (node.isConnected) node.disabled = disabled; });
      dialog.disabledControls = [];
      configureCropActions();
      applyPageZoom();
      renderRegionPieces();
    }
  }

  async function savePageCrop({ next = false, complete = false } = {}) {
    if (dialog.layoutWorkspace) { void originalLayout.preview({ next, complete }); return; }
    if (dialog.saving || !$("pageDialog").open) return;
    if (dialog.mode === "view" || dialog.practiceRead) return;
    if (state.paper?.demo && dialog.mode === "read") {
      showCropResult("示例只练习框选，不会调用识读服务。"); return;
    }
    if (state.paperId !== dialog.paperId) { showCropResult("当前试卷已变化，请重新打开原卷", true); return; }
    if (dialog.sketch) {
      showCropResult("请先再点一下固定新框，或按 Esc 取消这个新框，再保存。", true);
      return;
    }
    if (dialog.drag) dialog.drag();
    const q = dialog.question;
    const session = dialog.session;
    let saved = false;
    if (dialog.mode === "regions" && !dialog.boxes.length) {
      showCropResult("请先框出题目范围", true); return;
    }
    setCropSaving(true);
    showCropResult(dialog.mode === "read" ? "正在提交选中片段…" : "正在保存…");
    try {
      if (dialog.mode === "regions") {
        if (!dialog.boxes.length) { toast("至少要有一个框", "error"); return; }
        const manual = true;
        const regions = readingOrder(dialog.boxes);
        const data = JSON.stringify(regions) === JSON.stringify(q.regions) ? { question: q }
          : await api(`/api/questions/${q.id}/regions`, { method: "POST", body: { regions, processing_mode: "manual",
            revision: q.content_revision, fingerprint: q.layout_fingerprint, layout_revision: state.paper.layout_revision,
            client_request_id: crypto.randomUUID() } });
        dialog.cropBaseline = JSON.stringify(cropSnapshot());
        clearCropDraftAttention();
        applyQuestion(data);
        saved = true;
        toast(manual ? `第 ${q.number} 题范围已保存，请核对原图；未调用 AI` : `第 ${q.number} 题范围已更新，请重新核对`);
        refreshPaper();
      } else if (dialog.mode === "figures") {
        if (dialog.pendingFigure || dialog.slotTarget?.kind === "new") {
          toast("请先选择新配图属于题干、某个选项或无关；也可以点取消撤销新框", "error");
          $("figureSlotMenu").querySelector("[data-figure-slot]")?.focus({ preventScroll: true });
          return;
        }
        const figures = figuresFromBoxes(dialog.boxes);
        if (!figures.length) {
          const confirmed = await confirmDialog({
            title: `移除第 ${q.number} 题的全部配图并确认无图？`,
            text: "只有对照原卷后确认本题确实没有正式配图，才继续。保存后仍需再次标记通过；原来的入库版本不会被覆盖。",
            ok: "移除并确认无图"
          });
          if (!confirmed) return;
        }
        const data = await api(`/api/questions/${q.id}/figures`, {
          method: "POST",
          body: { figures, ignored_candidates: [...dialog.ignoredCandidates] }
        });
        dialog.cropBaseline = JSON.stringify(cropSnapshot());
        clearCropDraftAttention();
        applyQuestion(data);
        toast(q.approved ? `第 ${q.number} 题配图已保存，旧审批已撤销，请重新审核` : `第 ${q.number} 题配图已保存，请审核题卡`);
        teach({ type: "figures", number: q.number, figures: (data.question?.figures || []).length });
      } else if (dialog.mode === "read") {
        const box = dialog.boxes[dialog.boxes.length - 1];
        if (!box) { toast("请先在原卷上框出要识读的那一块", "error"); return; }
        // 1.26.33：这一路只有一种用法 —— 读出来抄到剪贴板。
        const target = "clipboard";
        const pending = queueRegionRead(q, box, target);
        $("pageDialogClose").disabled = false;
        $("pageDialogClose").textContent = "取消识读";
        await pending;
        if (dialog.session !== session) return;
        toast(`AI 正在读框里的字，读完直接复制到剪贴板`);
        refreshPaper();
      } else { showCropResult("请使用“切题与校正”窗口补题，题目范围已保留。", true); return; }
      closeFigureSlotMenu({ cancelPending: true, rerender: false });
      editGuard.release(CROP_EDIT_KEY);
      $("pageDialog").close();
    } catch (error) {
      if (dialog.session !== session || !$("pageDialog").open) return;
      if (saved) trackCropDraft();
      if (error.name === "AbortError") showCropResult("识读已取消，框选仍保留。");
      else {
        // 1.25.97：「请重试」是死路 —— 同样的内容再存一次，结果还是一样。改成
        // 说清是哪一步卡住了、接下来该点哪里。
        const hint = /无关候选图/.test(error.message)
          ? "有一张被标成「与本题无关」的图，后端对不上它的身份。请关掉这个窗口，重新打开「配图」再保存一次（那一步会重新核对候选图）。"
          : "请重试。";
        showCropResult(dialog.mode === "read" ? `识读未开始：${error.message}。框选仍保留，可以重试或手动编辑。`
          : `未保存：${error.message}。框选仍保留。${hint}`, true);
        toast(error.message, "error");
      }
    } finally { if (dialog.session === session && dialog.saving) setCropSaving(false); }
  }

  $("pageDialogSave").addEventListener("click", () => savePageCrop());
  $("pageDialogSaveNext").addEventListener("click", () => savePageCrop({ next: true }));
  $("pageDialogComplete").addEventListener("click", () => savePageCrop({ complete: true }));
  $("pageDialog").addEventListener("keydown", (event) => {
    if (dialog.layoutWorkspace && originalLayout.keydown(event)) return;
    const shortcutContext = {
      open: $("pageDialog").open, mode: dialog.mode, practiceRead: dialog.practiceRead,
      saving: dialog.saving, closing: dialog.closing,
      otherDialog: Boolean(document.querySelector('dialog[open]:not(#pageDialog)')), menuOpen: menuIsOpen(),
      editing: QBUpload.isEditingTarget(event.target), onControl: Boolean(event.target.closest?.("button, a, summary")),
      canvasFocused: Boolean(event.target.closest?.("#pageStage"))
    };
    // In the unified editor a save shortcut only acts from the canvas (or the
    // explicit renumber input). Suppress the browser's Save Page command when
    // another editor control has focus instead of running any crop action.
    if (dialog.layoutWorkspace && shortcutContext.open && !shortcutContext.otherDialog
      && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
      && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault(); event.stopPropagation?.(); return;
    }
    const action = QBManualCrop.cropShortcutAction(event, shortcutContext);
    if (!action) {
      // Ctrl+S is an app operation in the cutting window. A blocked save
      // (typing or an unfinished operation) must not open the
      // browser's Save Page dialog instead. Composition remains untouched.
      if (shortcutContext.open && shortcutContext.mode === "new" && !shortcutContext.otherDialog
        && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
        && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault(); event.stopPropagation?.();
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation?.();
    if (action === "next") void savePageCrop({ next: true });
    else if (action === "complete") void savePageCrop({ complete: true });
    else if (action === "save") void savePageCrop();
    else if (action === "undo" || action === "redo") {
      if (typeof window === "undefined" || !window.Undo) restoreDialogBoxes(action === "redo");
    }
    else if (action === "previous-page" || action === "next-page") {
      const index = dialogPageIndex() + (action === "next-page" ? 1 : -1);
      if (state.paper.pages?.[index]) goToDialogPage(state.paper.pages[index].page_idx);
    } else if (action === "pan") {
      cancelFigureSketch();
      dialog.spacePan = true;
      $("pageStage").classList.add("pan-ready");
    } else if (action === "zoom-in") zoomPageBy(1.25);
    else if (action === "zoom-out") zoomPageBy(0.8);
    else if (action === "fit" || action === "width") requestPageZoom(action);
    else if (action === "delete" && !dialog.sketch && dialog.selected !== null && dialog.selected !== undefined) removeBox(dialog.selected);
    else if (action === "edit-caption") enterFigureCaptionEdit({ triggerKey: event.key });
    else if (action === "open-slot-menu") {
      if (dialog.sketch) return;
      const pageOrder = QBManualCrop.orderedFigureIndices(dialog.boxes, dialog.page);
      if (!pageOrder.length) return;
      const idx = Number.isInteger(dialog.selected) && pageOrder.includes(dialog.selected) ? dialog.selected : pageOrder[0];
      const boxNode = focusSelectedFigureOnStage(idx, { focusNode: false });
      const anchor = boxNode?.querySelector(".box-label") || boxNode;
      if (anchor) openFigureSlotMenu(anchor, { kind: "existing", index: idx });
    } else if (action.startsWith("select-")) {
      if (dialog.sketch) return;
      const dirMap = { "select-left": "ArrowLeft", "select-right": "ArrowRight", "select-up": "ArrowUp", "select-down": "ArrowDown" };
      const nextIdx = QBManualCrop.pickSpatialNeighborBox(dialog.boxes, dialog.selected, dirMap[action], dialog.page);
      if (nextIdx !== null) focusSelectedFigureOnStage(nextIdx, { focusNode: true });
    } else if (action.startsWith("move-") || action.startsWith("resize-")) {
      if (dialog.sketch) return;
      const pageOrder = QBManualCrop.orderedFigureIndices(dialog.boxes, dialog.page);
      if (!pageOrder.length) return;
      const idx = Number.isInteger(dialog.selected) && pageOrder.includes(dialog.selected) ? dialog.selected : pageOrder[0];
      const box = dialog.boxes[idx];
      const surface = $("pageStage")?.querySelector(".stage-surface");
      const boxNode = surface?.querySelector(`[data-box-index="${idx}"]`);
      if (!box || !boxNode) return;
      if (dialog.selected !== idx) {
        if (dialog.mode === "figures") selectFigureBox(surface, idx);
        else dialog.selected = idx;
      }
      if (action.startsWith("move-")) {
        const step = 8;
        const dx = action === "move-left" ? -step : action === "move-right" ? step : 0;
        const dy = action === "move-up" ? -step : action === "move-down" ? step : 0;
        rememberDialogBoxes(null, { coalesceKey: `move:${idx}` });
        box.bbox = QBManualCrop.moveCropBox(box.bbox, dx, dy);
      } else {
        const step = 6;
        const dLeft = action === "resize-left-dec" ? -step : action === "resize-left-inc" ? step : 0;
        const dRight = action === "resize-right-dec" ? -step : action === "resize-right-inc" ? step : 0;
        const dTop = action === "resize-top-dec" ? -step : action === "resize-top-inc" ? step : 0;
        const dBottom = action === "resize-bottom-dec" ? -step : action === "resize-bottom-inc" ? step : 0;
        rememberDialogBoxes(null, { coalesceKey: `resize:${idx}` });
        box.bbox = QBManualCrop.resizeCropBox(box.bbox, dLeft, dTop, dRight, dBottom);
      }
      placeBox(boxNode, box.bbox);
      if (dialog.mode === "figures" && surface.isConnected) autoPlaceFigureLabels(surface);
      renderRegionPieces();
      updateCropDraftAttention();
    }
  }, true);

  const manualSwitches = new Set();
  const manualSwitchRequests = new Map();

  function renderManualEntryState() {
    renderSettingsTask();
    renderCutReadingStage();
    const emptyEntry = $("emptyManualCut");
    if (emptyEntry) {
      emptyEntry.disabled = manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId);
      emptyEntry.textContent = manualSwitches.has(state.paperId) ? "正在准备原卷…" : "切题与校正";
    }
    const switchEntry = $("emptySwitchManual");
    if (switchEntry) {
      const paper = state.paper || {};
      const intake = paper.intake || null;
      const waiting = ["queued", "parsing", "segmenting", "reading"].includes(paper.status) ||
        Boolean(intake && ["queued", "running"].includes(intake.state));
      switchEntry.disabled = manualSwitches.has(state.paperId) || aiCutContinuations.has(state.paperId);
      switchEntry.textContent = manualSwitches.has(state.paperId)
        ? "正在准备原卷…"
        : waiting ? "跳过等待，改为手工切题" : "准备原卷并手工切题";
    }
  }

  function cancelPendingPageOpening() {
    pageOpenIntent += 1;
    const changed = manualSwitchRequests.size > 0;
    manualSwitchRequests.forEach((request, id) => {
      request.controller.abort();
      manualSwitches.delete(id);
    });
    manualSwitchRequests.clear();
    if (changed) renderManualEntryState();
  }

  const aiCutContinuations = new Set();
  const singleImageReads = new Set();

  // 一张完整照片、当前是手工卷、还没有任何题卡：可以整图交给看图模型识读。
  // 与后端 single_image_read 的准入条件保持一致；是否需要明确授权由确认框和后端各自把关。
  function singlePageImageManual(paper) {
    if (!paper || paper.kind !== "image" || !Array.isArray(paper.pages) || paper.pages.length !== 1) return false;
    const plan = paper.processing_plan || {};
    return paper.parse_mode === "manual" && !plan.cut_only && !plan.scan_only && !paper.demo
      && ["ready", "failed"].includes(paper.status);
  }

  async function singleImageAiRead() {
    const paper = state.paper, id = state.paperId;
    if (!id || paper?.id !== id || singleImageReads.has(id) || manualSwitches.has(id) || aiCutContinuations.has(id)
      || !singlePageImageManual(paper) || (state.questions || []).length) return false;
    if (paperReadSubmissionPending(id)) {
      toast("已有题目正在识读，请先等待或停止本次识读，再整图识读这张照片。", "error");
      return false;
    }
    const revision = Number(paper.processing_plan?.revision) || 0;
    singleImageReads.add(id); renderManualEntryState();
    try {
      const confirmed = await confirmDialog({
        title: "整图 AI 识读这张照片？",
        text: "这会把整张照片发给已配置的看图读题模型，可能使用你的模型额度；不是本机离线识别。\n\n读完先出待核对题卡，不会自动入库。识读没完成时会退回手工切题并保留原图，已保存的内容不会被覆盖。",
        ok: "开始整图识读", cancel: "先不识别", focusCancel: true
      });
      if (!confirmed || state.paperId !== id) return false;
      if ((Number(state.paper?.processing_plan?.revision) || 0) !== revision) {
        throw new Error("原卷处理状态已经变化，请先查看最新状态再试。");
      }
      newUploadReadContinuations.delete(id);
      const data = await QBRegionWait.boundedRequest(signal => api(`/api/papers/${id}/single-image-read`, {
        method: "POST", signal, body: { revision, allow_cloud: true, expected_mode: "manual" }
      }), { timeoutMs: 30000 });
      if (state.paperId !== id) return false;
      if (data.paper?.id !== id || data.paper.parse_mode !== "vision_direct"
        || !["reading", "ready"].includes(data.paper.status)) {
        throw new Error("整图 AI 识读的结果尚未确认，请查看最新处理状态；原图和已有内容保留。");
      }
      updatePaperFromResponse(data.paper); renderPaper();
      toast(data.message || "已开始整图 AI 识读：读完先出待核对题卡，不会自动入库。", "success");
      void refreshPaper(); void loadPapers();
      return true;
    } catch (error) {
      if (state.paperId !== id) return false;
      toast(error.name === "TimeoutError" ? "提交结果尚未确认，原图和已有内容保留。请查看最新处理状态后再试。"
        : `未能整图 AI 识读：${error.message}`, "error");
      void refreshPaper(); return false;
    } finally { singleImageReads.delete(id); renderManualEntryState(); }
  }

  async function continueAiCut() {
    const paper = state.paper, id = state.paperId;
    if (!id || paper?.id !== id || manualSwitches.has(id) || aiCutContinuations.has(id)
      || !QBProgress.canContinueAiCut(paper)) return false;
    if (QBProgress.canSwitchMinerUToManual(paper)) {
      // This is a choice to keep waiting, not a new cloud task or retry.
      toast(`已保留当前 AI 切题任务：${QBProgress.processingPresentation(paper).headline}。不会重新提交原稿。`);
      return true;
    }
    if (paperReadSubmissionPending(id) || state.questions.some(q => q.ocr_pending || q.reread_requested)) {
      toast("已有题目正在识读，请先等待或停止本次识读，再继续 AI 切题；已保存内容保留。", "error");
      return false;
    }
    const revision = Number(paper.processing_plan?.revision) || 0;
    const splitResume = paper.can_resume_split_mineru === true;
    aiCutContinuations.add(id); renderManualEntryState();
    try {
      const confirmed = await confirmDialog({
        title: splitResume ? "继续补切原图？" : "继续 AI 切题？",
        text: splitResume
          ? "保留已有题卡和人工修订，继续补单题原图与差分。优先使用本机解析或接回原 MinerU 批次。没有可续的结果时，会重新提交原卷给 MinerU，可能使用额度。"
          : "原卷、已保存的题目、手工范围和修改，以及已通过或入库的版本都会保留，只补充尚未切出的题目。\n\n有可用 MinerU 解析时，会优先在本机继续；否则将重新提交已上传的整份原稿给已配置的 MinerU，可能使用服务额度。已停止的远端旧任务不会被当作可续用的任务。",
        ok: splitResume ? "继续补切原图" : "继续 AI 切题", cancel: "继续手工切题", focusCancel: true
      });
      if (!confirmed || state.paperId !== id) return false;
      if ((Number(state.paper?.processing_plan?.revision) || 0) !== revision) {
        throw new Error("原卷处理状态已经变化，请先查看最新状态再继续。");
      }
      newUploadReadContinuations.delete(id);
      const data = await QBRegionWait.boundedRequest(signal => api(`/api/papers/${id}/continue-ai-cut`, {
        method: "POST", signal, body: { revision, allow_cloud: true }
      }), { timeoutMs: 30000 });
      if (state.paperId !== id) return false;
      if (data.paper?.id !== id || data.paper.parse_mode !== (splitResume ? "vision_direct" : "mineru")
        || !["queued", "parsing", "segmenting", "reading", "ready", "needs_grouping"].includes(data.paper.status)) {
        throw new Error("继续 AI 切题的结果尚未确认，请查看最新处理状态；已有成果保留。");
      }
      updatePaperFromResponse(data.paper); renderPaper();
      toast(data.message || (data.action === "local_segmentation" ? "已使用本机解析继续切题，已有题目保留。" : "已继续 AI 切题，原卷和已有题目保留。"), "success");
      void refreshPaper(); void loadPapers();
      return true;
    } catch (error) {
      if (state.paperId !== id) return false;
      toast(error.name === "TimeoutError" ? "提交结果尚未确认，原卷和已有题目保留。请查看最新处理状态后再试。"
        : `未能继续 AI 切题：${error.message}`, "error");
      void refreshPaper(); return false;
    } finally { aiCutContinuations.delete(id); renderManualEntryState(); }
  }

  async function switchToManual(page = null, { stopMinerU = false } = {}) {
    const id = state.paperId;
    if (!id || manualSwitches.has(id) || aiCutContinuations.has(id)
      || (stopMinerU && !QBProgress.canSwitchMinerUToManual(state.paper))) return false;
    const request = { intent: ++pageOpenIntent, controller: new AbortController() };
    manualSwitchRequests.set(id, request);
    const current = () => state.paperId === id && pageOpenIntent === request.intent
      && manualSwitchRequests.get(id) === request && !request.controller.signal.aborted;
    manualSwitches.add(id);
    // Switching to manual is only the cutting step. A pending local-upload
    // continuation must not queue OCR while the original pages are prepared.
    newUploadReadContinuations.delete(id);
    renderManualEntryState();
    // 1.12.6: the switch now happens from 试卷操作, so reopen that menu to show
    // the in-progress state instead of a button that vanished from the page.
    $("paperMenu").open = true;
    try {
      // The API switches the whole paper. `page` only positions the canvas;
      // sending it as a page-restriction would imply unsupported cloud scope.
      const data = await QBRegionWait.boundedRequest((signal) => api(`/api/papers/${id}/processing`, {
        method: "POST", signal, body: { mode: "manual" }
      }), { timeoutMs: 30000, signal: request.controller.signal });
      if (!current()) return false;
      if (data.paper?.id !== id || data.paper.status !== "ready" || data.paper.parse_mode !== "manual"
        || !data.paper.pages?.length || (stopMinerU && data.manual_ready !== true)) {
        throw new Error("手工切题的原页尚未准备好，原卷和已有题卡保留，请稍后查看任务状态。");
      }
      updatePaperFromResponse(data.paper);
      const refreshed = await refreshPaper();
      if (!current()) return false;
      if (!refreshed || state.paper?.status !== "ready" || state.paper.parse_mode !== "manual" || !state.paper.pages?.length) {
        throw new Error("已请求转为手工切题，但界面尚未确认最新原页和题卡，请稍后重试。");
      }
      if ($("pageDialog").open) closePageDialog({ preserveIntent: true });
      toast(data.message || "已转为手工切题，原卷、已有题目和修改已保留；先框题，尚未开始 AI 识读。", "success");
      openPageDialog("view", null, { page });
      return true;
    } catch (error) {
      if (!current() || error.name === "AbortError") return false;
      const message = error.name === "TimeoutError"
        ? "切换结果尚未确认，原卷和已有题卡保留；请稍后查看任务状态或重试。"
        : `未能进入手工切题：${error.message}`;
      toast(message, "error");
      void refreshPaper();
      return false;
    } finally {
      // An aborted older request must not clear a newer entry's busy state.
      if (manualSwitchRequests.get(id) === request) {
        manualSwitchRequests.delete(id);
        manualSwitches.delete(id);
        renderManualEntryState();
      }
    }
  }

  const resegmentPreview = { paperId: null, report: null, loading: false, applying: false, blocked: false, acknowledged: false };

  function setResegmentClosingDisabled(disabled) {
    $("resegmentPreviewDialog").querySelectorAll("[data-close]").forEach((button) => { button.disabled = disabled; });
  }

  // 1.26.38：所有让这颗按钮变灰的地方，都顺手把「为什么灰」写上去。
  // 写两处：按钮的悬停说明，和按钮旁边那行常驻可见的小字 —— 按钮禁用时
  // 浏览器不发鼠标事件，悬停气泡根本不弹，只写 title 等于什么都没说。
  function syncResegmentApply() {
    const report = resegmentPreview.report;
    const status = {
      loading: resegmentPreview.loading,
      applying: resegmentPreview.applying,
      blocked: resegmentPreview.blocked,
      report,
      readOnly: report ? QBResegment.normalizeReport(report).readOnly : false,
      acknowledged: resegmentPreview.acknowledged,
    };
    $("resegmentApply").title = QBResegmentWording.applyHint(status);
    const visible = $("resegmentApplyHint");
    if (visible) { visible.textContent = QBResegmentWording.applyHintBrief(status); visible.hidden = !visible.textContent; }
  }

  function resetResegmentPreview(paperId) {
    resegmentPreview.paperId = paperId;
    resegmentPreview.report = null;
    resegmentPreview.loading = true;
    resegmentPreview.applying = false;
    $("resegmentPreviewState").className = "resegment-preview-state loading";
    $("resegmentPreviewState").textContent = "正在按最新规则生成只读预演……";
    $("resegmentPreviewSummary").replaceChildren();
    $("resegmentPreviewDetails").replaceChildren();
    $("resegmentAcknowledgeRow").hidden = true;
    $("resegmentAcknowledge").checked = false;
    $("resegmentAcknowledge").disabled = false;
    resegmentPreview.blocked = false;
    resegmentPreview.acknowledged = false;
    $("resegmentApply").disabled = true;
    $("resegmentApply").textContent = "确认并应用重新切题";
    syncResegmentApply();
    $("resegmentPreviewResult").textContent = "";
    $("resegmentPreviewResult").className = "settings-save-result";
    setResegmentClosingDisabled(false);
  }

  function resegmentSummaryCard(category) {
    const card = el("div", `resegment-summary-card ${category.tone}`);
    card.append(el("strong", "", String(category.count)), el("span", "", category.label), el("small", "", category.detail));
    return card;
  }

  function resegmentItemRow(item) {
    const row = el("li");
    row.append(el("strong", "", QBResegment.itemTitle(item)));
    if (item?.reason) row.append(el("span", "", String(item.reason)));
    return row;
  }

  function renderResegmentPreview(report) {
    const normalized = QBResegment.normalizeReport(report);
    resegmentPreview.report = report;
    resegmentPreview.loading = false;
    const stateNode = $("resegmentPreviewState");
    stateNode.className = "resegment-preview-state";
    stateNode.textContent = normalized.readOnly
      ? `预演完成：未修改任何题卡${normalized.modelCalls === 0 ? "，未调用识读模型" : ""}。异常超长是风险标记，可能与新增或范围变化重复。`
      : "服务端没有确认这是一份只读预演，已禁止应用。";
    $("resegmentPreviewSummary").replaceChildren(...normalized.categories.map(resegmentSummaryCard));

    const detailNodes = normalized.categories.filter((category) => category.count > 0).map((category) => {
      const section = el("details", `resegment-category ${category.tone}`);
      if (["suspected_excluded", "protected_unmatched", "too_long"].includes(category.key)) section.open = true;
      const summary = el("summary");
      summary.append(document.createTextNode(category.label), el("span", "resegment-category-count", String(category.count)));
      const list = el("ul", "resegment-item-list");
      category.items.slice(0, 40).forEach((item) => list.append(resegmentItemRow(item)));
      if (category.items.length > 40) {
        const rest = el("li");
        rest.append(el("span", "", `另有 ${category.items.length - 40} 项未在此展开；摘要数量已包含它们。`));
        list.append(rest);
      }
      section.append(summary, list);
      return section;
    });
    if (normalized.notes.length) {
      const notes = el("div", "resegment-notes");
      notes.append(el("strong", "", "程序说明："), document.createTextNode(normalized.notes.slice(0, 8).join("；")));
      if (normalized.notes.length > 8) notes.append(document.createTextNode(`；另有 ${normalized.notes.length - 8} 条`));
      detailNodes.push(notes);
    }
    $("resegmentPreviewDetails").replaceChildren(...detailNodes);
    $("resegmentAcknowledgeRow").hidden = !normalized.readOnly;
    $("resegmentAcknowledge").checked = false;
    resegmentPreview.acknowledged = false;
    $("resegmentApply").disabled = true;
    syncResegmentApply();
  }

  function showResegmentBlocked(error) {
    resegmentPreview.loading = false;
    resegmentPreview.report = null;
    const stateNode = $("resegmentPreviewState");
    stateNode.className = "resegment-preview-state blocked";
    stateNode.textContent = `现在不能重新切题：${error.message || error}`;
    $("resegmentPreviewSummary").replaceChildren();
    $("resegmentPreviewDetails").replaceChildren();
    $("resegmentAcknowledgeRow").hidden = true;
    resegmentPreview.blocked = true;
    resegmentPreview.acknowledged = false;
    $("resegmentApply").disabled = true;
    syncResegmentApply();
  }

  async function resegmentPaper() {
    $("paperMenu").open = false;
    const paperId = state.paperId;
    if (!paperId) return;
    resetResegmentPreview(paperId);
    const dialog = $("resegmentPreviewDialog");
    if (!dialog.open) dialog.showModal();
    try {
      const data = await api(`/api/papers/${paperId}/resegment/preview`, { method: "POST", body: {} });
      if (resegmentPreview.paperId !== paperId || !dialog.open) return;
      renderResegmentPreview(data.report);
    } catch (error) {
      if (resegmentPreview.paperId === paperId && dialog.open) showResegmentBlocked(error);
    }
  }

  $("resegment").addEventListener("click", resegmentPaper);
  $("resegmentAcknowledge").addEventListener("change", () => {
    resegmentPreview.acknowledged = Boolean($("resegmentAcknowledge").checked);
    $("resegmentApply").disabled = !resegmentPreview.report || !$("resegmentAcknowledge").checked || resegmentPreview.applying;
    syncResegmentApply();
  });
  $("resegmentApply").addEventListener("click", async () => {
    if (!resegmentPreview.report || !$("resegmentAcknowledge").checked || resegmentPreview.applying) return;
    const paperId = resegmentPreview.paperId;
    resegmentPreview.applying = true;
    setResegmentClosingDisabled(true);
    $("resegmentApply").disabled = true;
    $("resegmentApply").textContent = "正在应用……";
    syncResegmentApply();
    $("resegmentAcknowledge").disabled = true;
    $("resegmentPreviewResult").textContent = "正在请求服务端再次检查并启动重新切题……";
    $("resegmentPreviewResult").className = "settings-save-result";
    try {
      await api(`/api/papers/${paperId}/resegment`, { method: "POST", body: {} });
      $("resegmentPreviewDialog").close();
      if (state.paperId === paperId) state.rendered.clear();
      toast("已按预演结果开始重新切题");
      refreshPaper();
      loadPapers();
    } catch (error) {
      resegmentPreview.applying = false;
      setResegmentClosingDisabled(false);
      $("resegmentAcknowledge").disabled = false;
      $("resegmentApply").disabled = !$("resegmentAcknowledge").checked;
      $("resegmentApply").textContent = "确认并应用重新切题";
      syncResegmentApply();
      $("resegmentPreviewResult").textContent = `未能应用：${error.message}`;
      $("resegmentPreviewResult").className = "settings-save-result error";
    }
  });
  $("resegmentPreviewDialog").addEventListener("cancel", (event) => {
    if (resegmentPreview.applying) event.preventDefault();
  });
  $("resegmentPreviewDialog").addEventListener("click", (event) => {
    if (resegmentPreview.applying && event.target === $("resegmentPreviewDialog")) event.stopImmediatePropagation();
  });

  // ---------------------------------------------------------------- 上传与 M3 导入

  // 照片（一张或几张）先弹出确认框，合成一份试卷；PDF、Word 一份一份直接上传。
  const MAX_PHOTOS = 30;
  const photoUpload = { files: [], urls: [], turns: [], policy: Object.freeze({ parseMode: "auto", allowCloud: false }), materialType: "exam" };
  const pasteUpload = { batch: null, resolve: null };

  // 1.25.36：不再让人先选「试卷」还是「书」。交给后端按页数判断：
  // 40 页以上按书/讲义处理（不自动切题），其余按试卷自动切。
  function selectedMaterialType() {
    return "auto";
  }

  function automaticParseReady() {
    // upload_enabled includes local import and must never grant cloud access.
    return Boolean(state.status?.automatic_parse_ready);
  }

  // 1.12.7：云端**切题**只认 MinerU；看图读题服务是切完之后「AI 识读这题」那一步
  // 才需要的。以前两件事绑在一起，害得一台明明有 MinerU 的电脑导入照片后必然失败。
  function cloudCutReady() {
    const configured = state.status?.configured || state.status?.engines?.configured || {};
    return Boolean(state.status?.mineru || configured.mineru);
  }

  function visionReadReady() {
    const readiness = state.status?.reader_readiness;
    return Boolean(readiness && readiness.ready);
  }

  // The backend answers this the same way the reading worker will, so a card can
  // say “no key for the service you chose” before the request instead of after.
  function readerUnavailable() {
    const readiness = state.status?.reader_readiness;
    return readiness && readiness.ready === false ? readiness : null;
  }

  // 后台给的是同一件事的另一种说法（views.py _reader_unavailable_sentence），
  // 但那边不知道这块面板上还有什么可做，所以本地这句把「直接原图审核 / 继续手工切题」
  // 一起写出来。键入一个按钮都不该点进一次注定失败的请求。
  function readerUnavailableSentence(notReady) {
    const service = notReady?.label || "看图读题服务";
    return `还没有可用的看图读题模型：所选的“${service}”还没有 API Key，本机也没有其他已配置的服务。也可以直接原图审核，或继续手工切题。`;
  }

  function renderUploadAvailability() {
    $("fileInput").disabled = false;
    $("dropZone").classList.remove("disabled");
    $("dropZone").setAttribute("aria-disabled", "false");
    if ($("uploadCutOnlyWrap")) $("uploadCutOnlyWrap").hidden = !cloudCutReady();
    // 云服务已经配好时不再挂这行常驻提示：它一直在说一件你早就知道的事，
    // 真到了会把资料发出去的那一步，弹窗里本来就会写清发送范围。
    const note = $("uploadNote");
    if (!note) return;
    // 上传区不再常驻解释文案；只在确有状态变化时临时写入。
    note.hidden = true;
    note.textContent = "";
  }

  // 「设置 → API 配置」以前整页只有一句说明和一个「配置 API」按钮：走进来的人
  // 问的是「这台电脑现在能不能上传、缺哪家的密钥」，页面一个字都不答，只能自己
  // 点进那个窗口去猜。直接把答案写在页首 —— 就地回答，别让人点进去才发现。
  // 1.25.29：这一行原来三句话各说一遍「没配服务」，还都跟着一句「不影响上传」。
  // 现在先说现在能干什么，再说两个服务各自的状态；缺哪一样才解释哪一样。
  function serviceReadiness(status = state.status) {
    if (!status) return { tone: "plain", text: "正在查看这台电脑的配置…" };
    const reading = status.reader_readiness;
    if (!status.upload_enabled) return { tone: "missing", text: "现在还不能上传资料。" };
    const sentences = [];
    if (status.automatic_parse_ready) {
      sentences.push("现在可以直接上传，程序先在本机切题。");
      sentences.push(status.mineru ? "自动切题用 MinerU。" : "自动切题还没配 MinerU。");
    } else {
      sentences.push("现在可以上传，但自动切题还没配 MinerU，上传后需要手工切题。");
    }
    sentences.push(reading && reading.ready
      ? `识读和生成答案用 ${reading.label || status.reader || "已配置的服务"}。`
      : `识读和生成答案还没配服务${reading && reading.label ? `（选的是「${reading.label}」，还没有密钥）` : ""}，不影响上传和手工切题。`);
    return { tone: status.mineru && reading && reading.ready ? "ready" : "missing", text: sentences.join("") };
  }

  function renderServiceReadiness() {
    const node = $("settingsServiceReadiness");
    if (!node) return;
    const { tone, text } = serviceReadiness();
    node.textContent = text;
    node.className = `settings-readiness ${tone}`;
    renderApiStepTrack();
  }

  // 1.26.15：三步各一颗点，打开这一页就知道配到哪一步了。
  function renderApiStepTrack() {
    const status = state.status;
    if (!status) return;
    const reading = status.reader_readiness;
    const readerReady = Boolean(reading && reading.ready);
    const mineruReady = Boolean(status.mineru);
    const steps = [
      ["mineru", mineruReady, mineruReady ? "已配置" : "还没配"],
      ["reader", readerReady, readerReady ? (reading.label || status.reader || "已配置") : "还没配"]
    ];
    for (const [key, ready, label] of steps) {
      const item = $(`apiStepTrack-${key}`);
      if (!item) continue;
      item.className = ready ? "done" : "todo";
      const state = item.querySelector(".api-step-state");
      if (state) state.textContent = label;
    }
  }

  async function sendUpload(form, label) {
    toast(`正在上传 ${label}…`);
    let data = await api("/api/papers", { method: "POST", form });
    // 1.12.6: 归档不等于可以重录。以前归档过的原件再传一次会静悄悄新建一份任务，
    // 题库里于是出现两份同名来源。现在命中归档的那份先问清楚。
    if (data.duplicate && data.archived) {
      const again = await confirmDialog({
        title: "这份资料之前录过",
        text: `《${data.paper?.display_name || label}》已经录过一次，题目已经进库，现在那份任务归档着。\n再录一遍会让题库里出现两份同名来源。\n\n恢复原来那份继续用，还是确实要重新录一遍？`,
        ok: "仍然重新录入",
        cancel: "恢复原来那份",
        focusCancel: true
      });
      if (!again) {
        await restoreArchivedPaper(data.paper.id);
        return data.paper;
      }
      form.append("force", "1");
      data = await api("/api/papers", { method: "POST", form });
      toast("已新建一份，名字后面加了序号，题库里能和原来那份分开", "success");
    } else if (data.duplicate) toast("这份试卷之前上传过，已为你打开");
    else if (data.paper?.id) newUploadReadContinuations.add(data.paper.id);
    return data.paper;
  }

  const AGENT_FILE_RE = /\.(pdf|jpe?g|png|webp)$/i;
  const AGENT_MIME_RE = /^(application\/pdf|image\/(jpeg|png|webp))$/i;

  function intakeAgentReady() {
    return Boolean(window.QBIntakeAgent && typeof window.QBIntakeAgent.open === "function"
      && typeof window.QBIntakeAgent.openFiles === "function");
  }

  function canUseIntakeAgent(files) {
    const list = Array.from(files || []);
    if (!intakeAgentReady() || list.length !== 1) return false;
    const file = list[0];
    return AGENT_FILE_RE.test(String(file.name || "")) || AGENT_MIME_RE.test(String(file.type || ""));
  }

  function openIntakeAgent(files) {
    if (!canUseIntakeAgent(files)) return false;
    void window.QBIntakeAgent.openFiles(files);
    return true;
  }

  async function handleFiles(fileList, { direct = false } = {}) {
    const routed = QBUpload.routeFiles(fileList);
    if (!routed.files.length) return;
    if (!routed.accepted.length) {
      toast("只支持 PDF、DOCX、JPG、PNG 和 WEBP 文件", "error");
      return;
    }
    const materialType = selectedMaterialType();
    if (routed.unsupported.length) {
      toast(`已跳过 ${routed.unsupported.length} 个不支持的文件`, "error");
    }
    const pictures = routed.pictures;
    const others = routed.documents;
    const singleImageWithVision = pictures.length === 1 && !others.length && visionReadReady();
    let acknowledged = false;
    try { acknowledged = Boolean(sessionStorage.getItem("qb-cloud-upload-ack")); } catch { /* 无存储时每次都提示 */ }
    const policy = await QBUpload.resolveUploadPolicy({ cloudReady: cloudCutReady() || singleImageWithVision, acknowledged }, () => confirmDialog({
      title: "本机无法切题时，允许云处理吗？",
      text: "资料会先保存在本机并尝试切题。若本机无法切题，允许后才会把原稿发送给已配置的 MinerU，并按现有读题设置使用看图服务或 AI 助手，可能使用服务额度。系统不会预先擦除姓名、手写或批改痕迹。\n\n不允许也能导入，然后从原卷选取题目。此选择适用于本次上传；允许后本窗口后续上传不再重复提示。",
      ok: "允许使用已配置服务",
      cancel: "仅保留在本机",
      focusCancel: true
    }));
    if (policy.allowCloud && !acknowledged) {
      try { sessionStorage.setItem("qb-cloud-upload-ack", "1"); } catch { /* 无存储时每次都提示 */ }
    }
    const cutOnly = Boolean($("uploadCutOnly")?.checked);
    const uploadPolicy = cutOnly && policy.allowCloud ? Object.freeze({ ...policy, cutOnly: true }) : policy;
    let last = null;
    for (const file of others) {
      const form = new FormData();
      form.append("file", file);
      form.append("material_type", materialType);
      QBUpload.appendUploadPolicy(form, uploadPolicy);
      try { last = await sendUpload(form, file.name); } catch (error) { toast(`${file.name}：${error.message}`, "error"); }
    }
    if (last) { await loadPapers(); selectPaper(last.id); }
    if (pictures.length > MAX_PHOTOS) {
      toast(`一份试卷最多 ${MAX_PHOTOS} 张照片，这次选了 ${pictures.length} 张`, "error");
    } else if (pictures.length && direct && pictures.length === 1 && !others.length) {
      // 一张截图没有页序要调，也没有多张要合成：直接上传，不再让人多点一次“上传”。
      try {
        const paper = await uploadPhotoFiles(pictures, { policy: uploadPolicy, materialType: "exam", enhance: false });
        await loadPapers();
        selectPaper(paper.id);
      } catch (error) {
        toast(error.message, "error");
      }
    } else if (pictures.length) {
      openPhotoDialog(pictures, { policy: uploadPolicy, materialType: "exam" });
    }
  }

  function fileSizeLabel(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "大小未知";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(0.1, bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function openPasteDialog(batch) {
    pasteUpload.batch = batch;
    const counts = new Map();
    batch.items.filter((item) => item.supported).forEach((item) => {
      counts.set(item.label, (counts.get(item.label) || 0) + 1);
    });
    const kinds = [...counts].map(([label, count]) => `${label} ${count}`).join("、");
    const skipped = batch.unsupported.length ? `；${batch.unsupported.length} 个不支持的文件不会上传` : "";
    $("pasteTitle").textContent = `粘贴 ${batch.items.length} 个文件`;
    $("pasteSummary").textContent = `可上传 ${batch.accepted.length} 个${kinds ? `（${kinds}）` : ""}${skipped}`;
    $("pasteNote").textContent = "请核对文件和顺序；PDF、Word 会分别建立任务，照片会保持下列顺序进入照片确认。试卷和整本书由程序自动判断。";
    $("pasteUpload").textContent = `继续上传（${batch.accepted.length}）`;
    $("pasteUpload").disabled = !batch.accepted.length;
    $("pasteList").replaceChildren(...batch.items.map((item) => {
      const row = el("li", `paste-item${item.supported ? "" : " unsupported"}`);
      const details = el("span", "paste-file");
      details.append(el("span", "paste-name", item.file.name || "未命名文件"), el("span", "paste-size", fileSizeLabel(item.file.size)));
      row.append(details, el("span", "paste-kind", item.label));
      return row;
    }));
    $("pasteDialog").showModal();
    return new Promise((resolve) => { pasteUpload.resolve = resolve; });
  }

  $("pasteUpload").addEventListener("click", () => {
    const resolve = pasteUpload.resolve;
    pasteUpload.resolve = null;
    $("pasteDialog").close();
    resolve?.(true);
  });

  $("pasteDialog").addEventListener("close", () => {
    const resolve = pasteUpload.resolve;
    pasteUpload.resolve = null;
    pasteUpload.batch = null;
    $("pasteList").replaceChildren();
    resolve?.(false);
  });

  function movePendingPhoto(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= photoUpload.files.length) return;
    const files = [...photoUpload.files];
    const urls = [...photoUpload.urls];
    const turns = [...photoUpload.turns];
    [files[index], files[target]] = [files[target], files[index]];
    [urls[index], urls[target]] = [urls[target], urls[index]];
    [turns[index], turns[target]] = [turns[target], turns[index]];
    photoUpload.files = files;
    photoUpload.urls = urls;
    photoUpload.turns = turns;
    renderPhotoDialogList();
  }

  function rotatePendingPhoto(index) {
    if (index < 0 || index >= photoUpload.files.length) return;
    const current = Number(photoUpload.turns[index]) || 0;
    photoUpload.turns[index] = (current + 1) % 4;
    renderPhotoDialogList();
  }

  function removePendingPhoto(index) {
    if (index < 0 || index >= photoUpload.files.length) return;
    const [removedUrl] = photoUpload.urls.splice(index, 1);
    if (removedUrl) URL.revokeObjectURL(removedUrl);
    photoUpload.files.splice(index, 1);
    photoUpload.turns.splice(index, 1);
    if (!photoUpload.files.length) {
      $("photoDialog").close();
      return;
    }
    if ($("photoCloudOption")) {
      const canCloud = cloudCutReady() || (photoUpload.files.length === 1 && visionReadReady());
      $("photoCloudOption").hidden = !canCloud;
      if (!canCloud && $("photoAllowCloud")) {
        $("photoAllowCloud").checked = false;
        photoUpload.policy = { ...photoUpload.policy, allowCloud: false, cutOnly: false };
      }
    }
    if ($("photoCutOnlyOption")) {
      $("photoCutOnlyOption").hidden = !cloudCutReady() || !photoUpload.policy?.allowCloud;
    }
    renderPhotoDialogList();
  }

  function syncPhotoStagingBar() {
    const summaryEl = $("photoStagingSummary");
    if (!summaryEl) return;
    const staging = window.QBIntakeStaging;
    if (staging?.buildStagingSummary) {
      const info = staging.buildStagingSummary({
        files: photoUpload.files,
        materialType: photoUpload.materialType,
        enhance: Boolean($("photoEnhance")?.checked),
        cloudReady: cloudCutReady(),
        allowCloud: Boolean(photoUpload.policy?.allowCloud),
      });
      summaryEl.textContent = `${info.countText} · ${info.detailText}`;
    } else {
      summaryEl.textContent = `共 ${photoUpload.files.length} 张照片`;
    }
  }

  function renderPhotoDialogList() {
    const files = photoUpload.files;
    const count = files.length;
    $("photoTitle").textContent = count > 1 ? `上传 ${count} 张照片` : "上传 1 张照片";
    $("photoUpload").textContent = count > 1 ? `上传（${count} 张合成一份试卷）` : "上传";
    $("photoUpload").disabled = !count;
    syncPhotoStagingBar();
    const last = count - 1;
    $("photoList").replaceChildren(...files.map((file, index) => {
      const turns = Number(photoUpload.turns[index]) || 0;
      const item = el("li", "photo-item");
      const thumbWrap = el("div", "photo-thumb-wrap");
      const image = el("img");
      image.src = photoUpload.urls[index];
      image.alt = file.name;
      if (turns) image.style.transform = `rotate(${turns * 90}deg)`;
      thumbWrap.append(image);
      const head = el("div", "order-head");
      const sizeText = window.QBIntakeStaging?.formatFileSize?.(file.size) || "";
      const meta = [sizeText, turns ? `旋转 ${turns * 90}°` : ""].filter(Boolean).join(" · ");
      head.append(el("strong", "", `第 ${index + 1} 页`), el("span", "photo-name", meta ? `${file.name} (${meta})` : file.name));
      const tools = el("div", "order-tools");
      if (count > 1) {
        const up = button("← 前移", "small", () => movePendingPhoto(index, -1), "在合成试卷中排到前一页");
        up.disabled = index === 0;
        const down = button("后移 →", "small", () => movePendingPhoto(index, 1), "在合成试卷中排到后一页");
        down.disabled = index === last;
        tools.append(up, down);
      }
      tools.append(button("↻ 旋转", "small quiet", () => rotatePendingPhoto(index), "顺时针旋转 90°，上传时自动转正"));
      const remove = button("移除", "small quiet", () => removePendingPhoto(index), "从本次上传列表中去掉这张照片");
      tools.append(remove);
      item.append(thumbWrap, head, tools);
      return item;
    }));
  }

  function openPhotoDialog(files, { policy = Object.freeze({ parseMode: "auto", allowCloud: false }), materialType = selectedMaterialType() } = {}) {
    photoUpload.urls.forEach((url) => URL.revokeObjectURL(url));
    photoUpload.files = [...files];
    photoUpload.turns = photoUpload.files.map(() => 0);
    photoUpload.policy = policy;
    photoUpload.materialType = materialType;
    photoUpload.urls = photoUpload.files.map((file) => URL.createObjectURL(file));
    // 单张图片（无论截图、手机图还是复制文件）以及多张剪贴板截图默认保留原图色彩，
    // 不套用针对多页纸质试卷拍照的去阴影/灰度滤镜；多张相机照片保持默认开启。
    const allClipboardScreenshots = photoUpload.files.length > 0
      && photoUpload.files.every((file) => /^剪贴板截图-/i.test(String(file?.name || "")));
    const skipDefaultEnhance = photoUpload.files.length === 1 || allClipboardScreenshots;
    if ($("photoEnhance")) $("photoEnhance").checked = !skipDefaultEnhance;
    if ($("photoCloudOption")) {
      const canCloud = cloudCutReady() || (photoUpload.files.length === 1 && visionReadReady());
      $("photoCloudOption").hidden = !canCloud;
      if ($("photoAllowCloud")) $("photoAllowCloud").checked = Boolean(photoUpload.policy.allowCloud);
    }
    if ($("photoCutOnlyOption")) {
      const canCloud = cloudCutReady();
      $("photoCutOnlyOption").hidden = !canCloud || !photoUpload.policy.allowCloud;
      if ($("photoCutOnly")) $("photoCutOnly").checked = Boolean(photoUpload.policy.cutOnly);
    }
    $("photoHint").textContent = `这些照片按下列顺序合成一份试卷，可直接前移、后移、旋转或移除误选照片。${photoUpload.policy.allowCloud ? "本次已允许使用已配置的云服务；无法自动切出的题可以从原卷补齐。" : "本次仅在本机保存，可从原卷选取题目；不会自动调用 AI。"}`;
    renderPhotoDialogList();
    if (!$("photoDialog").open) $("photoDialog").showModal();
  }

  $("photoEnhance")?.addEventListener("change", () => syncPhotoStagingBar());
  $("photoAllowCloud")?.addEventListener("change", () => {
    const allowCloud = Boolean($("photoAllowCloud").checked);
    photoUpload.policy = {
      ...photoUpload.policy,
      allowCloud,
      cutOnly: allowCloud ? Boolean($("photoCutOnly")?.checked) : false,
    };
    if ($("photoCutOnlyOption")) $("photoCutOnlyOption").hidden = !cloudCutReady() || !allowCloud;
    syncPhotoStagingBar();
  });
  $("photoCutOnly")?.addEventListener("change", () => {
    photoUpload.policy = {
      ...photoUpload.policy,
      cutOnly: Boolean($("photoCutOnly").checked),
    };
    syncPhotoStagingBar();
  });

  async function uploadPhotoFiles(files, { policy, materialType, turns = [], enhance = true, scanOnly = false } = {}) {
    const prepared = await Promise.all(files.map((file, idx) => {
      const rotation = Number(turns[idx]) || 0;
      if (!rotation || !window.QBIntakeStaging?.rotateImageFile) return file;
      return window.QBIntakeStaging.rotateImageFile(file, rotation);
    }));
    const form = new FormData();
    prepared.forEach((file) => form.append("file", file));
    form.append("enhance", enhance ? "1" : "0");
    form.append("material_type", materialType);
    if (scanOnly) {
      form.append("scan_only", "1");
      form.append("parse_mode", cloudCutReady() ? "mineru" : "native");
      form.append("allow_cloud", "1");
    } else {
      QBUpload.appendUploadPolicy(form, policy);
    }
    return sendUpload(form, prepared.length > 1 ? `${prepared.length} 张照片` : prepared[0].name);
  }

  $("photoUpload").addEventListener("click", async () => {
    const files = [...photoUpload.files];
    if (!files.length) return;
    const turns = [...photoUpload.turns];
    const policy = { ...photoUpload.policy };
    const materialType = photoUpload.materialType;
    const enhance = Boolean($("photoEnhance")?.checked);
    $("photoUpload").disabled = true;
    try {
      const useFast =
        intakeAgentReady() &&
        Boolean(policy.allowCloud) &&
        !policy.cutOnly &&
        typeof window.QBIntakeAgent.canAutoFast === "function" &&
        typeof window.QBIntakeAgent.openAndStart === "function" &&
        (await window.QBIntakeAgent.canAutoFast());
      const paper = await uploadPhotoFiles(files, {
        policy,
        materialType,
        turns,
        enhance,
        scanOnly: useFast,
      });
      $("photoDialog").close();
      await loadPapers();
      selectPaper(paper.id);
      if (useFast) void window.QBIntakeAgent.openAndStart(paper.id);
    } catch (error) {
      toast(error.message, "error");
      $("photoUpload").disabled = false;
    }
  });
  $("photoDialog").addEventListener("close", () => {
    photoUpload.urls.forEach((url) => URL.revokeObjectURL(url));
    photoUpload.files = [];
    photoUpload.urls = [];
    photoUpload.turns = [];
    $("photoList").replaceChildren();
  });

  $("fileInput").addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (openIntakeAgent(files)) return;
    handleFiles(files);
  });
  $("classicFileInput")?.addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    handleFiles(files);
  });
  $("uploadClassic")?.addEventListener("click", () => {
    if ($("fileInput").disabled) {
      toast(state.status?.ready_reason || "当前暂不能上传资料", "error");
      return;
    }
    $("classicFileInput")?.click();
  });
  const zone = $("dropZone");
  zone.addEventListener("click", (event) => {
    if ($("fileInput").disabled) {
      event.preventDefault();
      toast(state.status?.ready_reason || "当前暂不能上传资料", "error");
    }
  });
  ["dragenter", "dragover"].forEach((name) => zone.addEventListener(name, (event) => { event.preventDefault(); zone.classList.add("over"); }));
  ["dragleave", "drop"].forEach((name) => zone.addEventListener(name, () => zone.classList.remove("over")));
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files || []);
    if (!openIntakeAgent(files)) handleFiles(files);
  });
  // Files dropped anywhere in the window are uploaded, not only on the small
  // box in the sidebar; an overlay says so while they are dragged over.
  let windowDrags = 0;
  const carriesFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  const showDropOverlay = (show) => {
    $("dropOverlay").hidden = !show;
    if (show) $("dropOverlayType").textContent = "试卷和整本书由程序自动判断";
  };
  window.addEventListener("dragenter", (event) => {
    if (!carriesFiles(event) || anyDialogOpen()) return;
    windowDrags += 1;
    showDropOverlay(true);
  });
  window.addEventListener("dragleave", (event) => {
    if (!carriesFiles(event)) return;
    windowDrags = Math.max(0, windowDrags - 1);
    if (!windowDrags) showDropOverlay(false);
  });
  window.addEventListener("dragover", (event) => {
    if (!event.target.closest?.("#dropZone")) event.preventDefault();
  });
  window.addEventListener("drop", (event) => {
    windowDrags = 0;
    showDropOverlay(false);
    if (event.target.closest?.("#dropZone")) return;
    event.preventDefault();
    if (!carriesFiles(event) || anyDialogOpen()) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (!openIntakeAgent(files)) handleFiles(files);
  });

  let clipboardPasteReading = false;

  async function pasteClipboardScreenshot() {
    if (clipboardPasteReading) return;
    if ($("fileInput").disabled) {
      toast(state.status?.ready_reason || "当前暂不可上传资料", "error");
      return;
    }
    if (anyDialogOpen()) {
      toast("请先关闭当前窗口，再粘贴截图", "error");
      return;
    }
    if (!window.QBClipboardImage || typeof window.QBClipboardImage.read !== "function") {
      toast("这个窗口不能直接读剪贴板；请在页面空白处按 Ctrl+V 粘贴截图", "error");
      return;
    }
    clipboardPasteReading = true;
    try {
      const result = await window.QBClipboardImage.read();
      if (!result.files.length) {
        toast(result.reason === "empty"
          ? "剪贴板里没有截图。先用截图工具复制一张，或按 Ctrl+V。"
          : "这个窗口读不到剪贴板；请在页面空白处按 Ctrl+V 粘贴截图。", "error");
        return;
      }
      await handleFiles(result.files, { direct: result.files.length === 1 });
    } catch (error) {
      toast(error?.message || "读取剪贴板失败，请按 Ctrl+V 粘贴截图", "error");
    } finally {
      clipboardPasteReading = false;
    }
  }

  document.addEventListener("paste", async (event) => {
    if (!QBUpload.shouldInterceptPaste(event.target, event.clipboardData)) return;
    if ($("pasteDialog").open) {
      event.preventDefault();
      toast("请先确认或取消当前这批文件", "error");
      return;
    }
    if (anyDialogOpen()) return;
    event.preventDefault();
    const batch = QBUpload.buildClipboardBatch(QBUpload.extractClipboardFiles(event.clipboardData));
    if (!batch.accepted.length) {
      toast("剪贴板中的文件不支持；请选择 PDF、DOCX、JPG、PNG 或 WEBP", "error");
      return;
    }
    const picturesOnly = batch.accepted.every((file) => QBUpload.classifyFile(file).category === "photo");
    if (picturesOnly) {
      // 截图没有页序和文件类型要确认：一张直接上传，多张只在照片窗口里排顺序。
      await handleFiles(batch.accepted, { direct: batch.accepted.length === 1 });
      return;
    }
    await QBUpload.runConfirmedPaste(batch.accepted, () => openPasteDialog(batch), (files) => handleFiles(files));
  });

  // ---------------------------------------------------------------- 照片卷：调整页序

  const pageOrder = { order: [] };
  const splitPlan = { paperId: null, groups: [] };

  function suggestedSplitGroups(paper) {
    if (!paper) return [];
    const conflict = typeof paper.structure_conflict === "object" ? paper.structure_conflict : {};
    const raw = paper.suggested_groups || conflict.suggested_groups || conflict.groups || [];
    if (!Array.isArray(raw)) return [];
    const groups = raw.map((group) => Array.isArray(group) ? group : group?.pages)
      .filter(Array.isArray)
      .map((group) => [...new Set(group.filter((page) => Number.isInteger(page) && page >= 0))])
      .filter((group) => group.length);
    const flattened = groups.flat();
    const expected = Array.from({ length: (paper.pages || []).length }, (_value, index) => index);
    return flattened.length === expected.length
      && [...flattened].sort((a, b) => a - b).every((page, index) => page === expected[index])
      ? groups : [];
  }

  async function confirmStructure() {
    const paper = state.paper;
    if (!paper || paper.status !== "needs_grouping") return;
    const ok = await confirmDialog({
      title: "确认这些页面属于同一份资料？",
      text: "程序会继续处理，并把重新开始的题号放进独立题组；同号题不会互相覆盖。若页面其实来自不同试卷，请改用“拆分任务”。",
      ok: "确认并继续"
    });
    if (!ok) return;
    try {
      const data = await api(`/api/papers/${paper.id}/confirm-structure`, { method: "POST", body: {} });
      toast(data.message || "已确认，正在继续处理。", "success");
      await selectPaper(paper.id);
    } catch (error) { toast(error.message, "error"); }
  }

  function openSplitDialog() {
    const paper = state.paper;
    const groups = suggestedSplitGroups(paper);
    if (!paper || groups.length < 2) {
      toast("暂时没有可靠的拆分建议，请先调整页序", "error");
      return;
    }
    splitPlan.paperId = paper.id;
    splitPlan.groups = groups.map((group) => [...group]);
    const names = paper.photos?.names || [];
    $("splitTitle").textContent = `把“${paperDisplayName(paper)}”拆成 ${groups.length} 份`;
    $("splitConfirm").textContent = `确认拆成 ${groups.length} 份`;
    $("splitConfirm").disabled = false;
    $("splitGroups").replaceChildren(...groups.map((group, groupIndex) => {
      const section = el("section", "split-group");
      section.append(el("h4", "", `第 ${groupIndex + 1} 份 · ${group.length} 页`));
      const pages = el("div", "split-pages");
      group.forEach((page) => {
        const item = el("div", "split-page");
        const image = el("img");
        image.src = previewUrl(paper.id, page);
        image.alt = `原资料第 ${page + 1} 页`;
        image.loading = "lazy";
        item.append(image, el("span", "", names[page] || `原第 ${page + 1} 页`));
        pages.append(item);
      });
      section.append(pages);
      return section;
    }));
    $("splitDialog").showModal();
  }

  $("splitConfirm").addEventListener("click", async () => {
    if (!splitPlan.paperId || splitPlan.groups.length < 2) return;
    if (!(await discardEdits())) return;
    const save = $("splitConfirm");
    const groupCount = splitPlan.groups.length;
    save.disabled = true;
    try {
      const data = await api(`/api/papers/${splitPlan.paperId}/split`, {
        method: "POST", body: { groups: splitPlan.groups }
      });
      if ($("splitDialog").open) $("splitDialog").close();
      const targetId = data.papers?.[0]?.id || data.paper?.id || null;
      await clearPaperSelection();
      await loadPapers();
      const target = targetId && state.papers.find((paper) => paper.id === targetId);
      if (target) await selectPaper(target.id);
      else if (state.papers.length) await selectPaper(state.papers[0].id);
      toast(data.message || `已拆成 ${groupCount} 份任务；原任务已保留或归档`, "success");
    } catch (error) {
      toast(error.message, "error");
      save.disabled = false;
    }
  });

  $("splitDialog").addEventListener("close", () => {
    splitPlan.paperId = null;
    splitPlan.groups = [];
    $("splitGroups").replaceChildren();
  });

  function openOrderDialog() {
    if (!state.paper?.photos) return;
    if ((Number(state.paper.trash_count) || 0) > 0) {
      toast("回收站里还有题卡；请先恢复这些题卡，再调整页序", "error");
      return;
    }
    $("paperMenu").open = false;
    pageOrder.order = state.paper.pages.map((page) => page.page_idx);
    renderOrderList();
    $("orderDialog").showModal();
  }

  function spanLabel(span) {
    return span[0] === span[1] ? `第 ${span[0]} 题` : `第 ${span[0]}–${span[1]} 题`;
  }

  // 按卷面题号检查新页序：印着前面题号的页排到了后面，切题就会漏题。
  function orderProblem(order) {
    const ranges = state.paper.photos.ranges;
    if (!ranges) return "";
    const spans = order.map((page) => ranges[page]).filter(Boolean);
    for (let i = 1; i < spans.length; i += 1) {
      if (spans[i][0] <= spans[i - 1][1]) {
        return `印着${spanLabel(spans[i])}的那页，排在了印着${spanLabel(spans[i - 1])}的那页后面。`;
      }
    }
    return "";
  }

  function renderOrderList() {
    const names = state.paper.photos.names || [];
    const ranges = state.paper.photos.ranges;
    const last = pageOrder.order.length - 1;
    $("orderList").replaceChildren(...pageOrder.order.map((page, position) => {
      const item = el("li", "order-item");
      const image = el("img");
      image.src = previewUrl(state.paperId, page);
      image.alt = `原第 ${page + 1} 页`;
      const head = el("div", "order-head");
      head.append(el("strong", "", `第 ${position + 1} 页`), el("span", "order-name", names[page] || ""));
      if (page !== position) head.append(el("span", "order-moved", `原第 ${page + 1} 页`));
      if (ranges) {
        const span = ranges[page];
        head.append(el("span", `order-range${span ? "" : " none"}`, span ? `卷面：${spanLabel(span)}` : "卷面：没找到题号"));
      }
      const tools = el("div", "order-tools");
      const earlier = button("← 往前", "small", () => movePage(position, -1));
      earlier.disabled = position === 0;
      const later = button("往后 →", "small", () => movePage(position, 1));
      later.disabled = position === last;
      tools.append(earlier, later);
      item.append(image, head, tools);
      return item;
    }));
  }

  function movePage(position, step) {
    const order = pageOrder.order;
    [order[position], order[position + step]] = [order[position + step], order[position]];
    renderOrderList();
  }

  $("pageOrder").addEventListener("click", openOrderDialog);
  $("orderSave").addEventListener("click", async () => {
    const problem = orderProblem(pageOrder.order);
    if (problem) {
      $("orderDialog").close();
      const ok = await confirmDialog({
        title: "这个页序和卷面题号对不上",
        text: `按卷面上印的题号，这个页序不对：${problem}\n\n按这个页序切题，会有题目切不出来。确定还是这样保存吗？`,
        ok: "仍然保存", danger: true
      });
      if (!ok) { $("orderDialog").showModal(); return; }
    }
    try {
      const data = await api(`/api/papers/${state.paperId}/page-order`, { method: "POST", body: { order: pageOrder.order } });
      if ($("orderDialog").open) $("orderDialog").close();
      state.rendered.clear();
      toast(data.paper?.status === "needs_grouping"
        ? "页序已保存，但题号仍有重合；请继续核对并拆分任务"
        : data.changed ? "页序已保存，正在按新页序重新切题" : "页序没变，已确认");
      refreshPaper();
      loadPapers();
    } catch (error) { toast(error.message, "error"); }
  });

  $("m3Button").addEventListener("click", async () => {
    const list = $("m3List");
    list.replaceChildren(el("li", "hint", "正在读取 M3 的试卷…"));
    $("m3Dialog").showModal();
    try {
      const data = await api("/api/m3/papers");
      list.replaceChildren();
      if (!data.papers.length) list.append(el("li", "hint", "M3 里没有找到已解析的试卷。"));
      data.papers.forEach((item) => {
        const row = el("li", "m3-item");
        row.append(el("span", "", item.filename));
        const action = button(item.imported ? "已导入，打开" : "导入", item.imported ? "small" : "primary small", async () => {
          action.disabled = true;
          try {
            const result = await api("/api/m3/papers", { method: "POST", body: { id: item.id } });
            $("m3Dialog").close();
            await loadPapers();
            selectPaper(result.paper.id);
          } catch (error) { toast(error.message, "error"); action.disabled = false; }
        });
        row.append(action);
        list.append(row);
      });
    } catch (error) { list.replaceChildren(el("li", "hint", error.message)); }
  });

  // ---------------------------------------------------------------- 页面杂项

  // 右下角"回到顶部"：往下翻过一段才出现，点一下平滑回到最上方。
  const toTop = $("toTop");
  const toolbar = $("toolbar");
  // 左侧原卷画布吸顶时要让开上面这条 sticky 工具条：它换行后高度会变（36 → 90 多），
  // 写死会让画布要么被盖住、要么空一大截。把实测高度交给 CSS 的 --entry-toolbar-h。
  let lastToolbarHeight = -1;
  const syncToolbarHeight = () => {
    const height = toolbar.offsetHeight;
    // 还没选试卷时工具条是隐藏的（高 0），别把 0 写进去，让 CSS 的兜底值先顶着。
    if (height <= 0 || height === lastToolbarHeight) return;
    lastToolbarHeight = height;
    document.body.style.setProperty("--entry-toolbar-h", `${height}px`);
  };
  const syncScroll = () => {
    toTop.hidden = window.scrollY < 400;
    const top = document.querySelector(".topbar")?.offsetHeight || 0;
    toolbar.classList.toggle("stuck", toolbar.getBoundingClientRect().top <= top + 1 && window.scrollY > 0);
    syncToolbarHeight();
  };
  window.addEventListener("scroll", syncScroll, { passive: true });
  window.addEventListener("resize", syncToolbarHeight, { passive: true });
  let toolbarSizeObserver = null;
  if (typeof ResizeObserver === "function") {
    // 留一个引用：观察者被回收后就不再回调，工具条换行变高时变量就停在旧值上。
    toolbarSizeObserver = new ResizeObserver(syncToolbarHeight);
    toolbarSizeObserver.observe(toolbar);
  }
  toTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  syncScroll();

  $("keysButton").addEventListener("click", () => closeSettingsThen(() => openShortcutHelp()));

  // 下拉菜单：点外面或按 Esc 收起。
  document.addEventListener("click", (event) => {
    document.querySelectorAll("details.menu[open], details.more[open]").forEach((menu) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    document.querySelectorAll("details.menu[open], details.more[open]").forEach((menu) => { menu.open = false; });
  });

  function requestDialogClose(modal) {
    if (!modal?.open) return;
    if (modal.id === "pageDialog") requestPageDialogClose();
    else if (modal.id === "credentialDialog") {
      if (!window.APISettings?.close) modal.close();
    } else modal.close();
  }

  document.querySelectorAll("dialog [data-close]").forEach((node) => node.addEventListener("click", () => {
    requestDialogClose(node.closest("dialog"));
  }));
  // Finishing a range can rebuild its canvas during pointerdown. Chromium
  // may then retarget the final click to the dialog itself. Only a pointer
  // press and click that both happen outside the dialog are a backdrop close.
  const backdropPresses = new WeakMap();
  document.querySelectorAll("dialog").forEach((node) => {
    node.addEventListener("pointerdown", (event) => {
      const rect = node.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      backdropPresses.set(node, event.button === 0 && event.target === node && outside);
    }, { capture: true });
    node.addEventListener("pointercancel", () => backdropPresses.delete(node));
    node.addEventListener("close", () => backdropPresses.delete(node));
    node.addEventListener("click", (event) => {
      const startedOutside = backdropPresses.get(node);
      backdropPresses.delete(node);
      const rect = node.getBoundingClientRect();
      const endedOutside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      if (event.target === node && startedOutside && endedOutside) requestDialogClose(node);
    });
  });

  setLens(state.lens);
  setFocus(state.focus);

  // ---------------------------------------------------------------- 启动

  // ---------------------------------------------------------------- 新手引导

  // 第一次打开时先说清楚三步：上传、核对、入库；再可以带着看一遍界面。
  // 看过就记在这台电脑的浏览器里；设置 → 帮助里可以重新看。
  function renderWelcomeSetup() {
    const s = state.status;
    const node = $("welcomeSetup");
    if (!s) {
      node.className = "settings-ready missing";
      node.textContent = "连不上本机服务：请关掉题有据再重新打开。";
      return;
    }
    node.className = `settings-ready ${automaticParseReady() ? "ready" : "missing"}`;
    node.textContent = automaticParseReady() ? "可以直接导入，程序先在本机切题。云处理已配置，使用前会说明发送范围；实际可用性以处理结果为准。"
      : "现在就能导入资料、从原卷选题，不需要密钥。以后需要云处理或主动识读时，再到设置 → API 配置里填写密钥。";
  }

  function openWelcome() {
    closeSettingsThen(() => {
      renderWelcomeSetup();
      $("welcomeDialog").showModal();
      requestAnimationFrame(() => $("welcomeSkip").focus());
    });
  }

  function finishWelcome() {
    writePref("qb-welcome-seen", "1");
    if ($("welcomeDialog").open) $("welcomeDialog").close();
  }

  $("welcomeSkip").addEventListener("click", finishWelcome);
  $("welcomeDialog").addEventListener("cancel", () => writePref("qb-welcome-seen", "1"));
  $("welcomeTour").addEventListener("click", () => { finishWelcome(); openAutomaticGuide(); });
  $("settingsWelcome").addEventListener("click", async () => {
    if (window.location.pathname === "/settings") { await leaveFor("/?tour=1"); return; }
    closeSettingsThen(startTour);
  });

  // 界面导览：把要讲的地方圈亮，旁边一张小卡片说明；找不到的地方（例如还没有题卡）就跳过。
  const TOUR_STEPS = [
    { target: () => $("dropZone"), title: "上传资料",
      text: "PDF、Word 或照片拖进窗口即可。资料先保存在本机，未切出的题可以从原卷手工选取。" },
    { target: () => $("paperList"), title: "继续已有试卷",
      text: "每份试卷的进度写在列表里，点一下继续；原卷会一直保留。" },
    { target: () => firstTourCard()?.querySelector(".card-tick"), title: "核对后通过，自动入库",
      text: "先对照原卷核对题面，错字用“编辑”修正。确认完整正确后打勾，通过即入库。" },
    { target: () => document.querySelector('.topnav a[href="/eagle"]'), title: "找题和组卷", drawer: true,
      text: "题库工作台可以搜索、贴标签和选题组卷；选好题后先看预览，再导出。" },
    { target: () => $("settingsButton"), title: "遇到问题时看帮助", drawer: true,
      text: "设置 → 帮助有新手练习、补图和跨页说明、常见问题与快捷键。" }
  ];

  const tour = { steps: [], index: 0, target: null };

  function firstTourCard() {
    const cards = cardNodes();
    return cards.find((card) => !card.classList.contains("compact")) || null;
  }

  function tourVisible(node) {
    if (!node || !node.isConnected) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== "hidden";
  }

  function tourMode(pointing) {
    tour.pointing = pointing;
    $("tour").classList.toggle("pointing", pointing);
    $("tourPrev").hidden = pointing;
    $("tourSkip").hidden = pointing;
  }

  let teachingTarget = null;

  // 练习说明留在指导栏，只给目标加轮廓，避免另一个说明浮层遮住原卷。
  function pointAt(node, title, text) {
    if (!tourVisible(node)) return false;
    if (teaching.active) {
      endTour();
      teachingTarget = node;
      node.classList.add("teaching-target");
      renderTeach(text);
      const rect = node.getBoundingClientRect();
      if (rect.top < 90 || rect.bottom > window.innerHeight - 20) node.scrollIntoView({ block: "center" });
      return true;
    }
    tourMode(true);
    tour.steps = [];
    tour.target = node;
    $("tour").hidden = false;
    $("tourStep").textContent = "在这里";
    $("tourTitle").textContent = title;
    $("tourText").textContent = text;
    $("tourNext").textContent = "知道了";
    const rect = node.getBoundingClientRect();
    if (rect.top < 90 || rect.bottom > window.innerHeight - 20) node.scrollIntoView({ block: "center" });
    requestAnimationFrame(placeTour);
    return true;
  }

  document.addEventListener("pointerdown", (event) => {
    if (tour.pointing && !$("tour").hidden && !$("tourCard").contains(event.target)) endTour();
  }, true);

  function startTour() {
    tourMode(false);
    if (document.documentElement.classList.contains("review-fullscreen")) setReviewFullscreen(false);
    // 导航在抽屉里，关着的时候聚光灯只能照到一片空白 —— 先拉开再筛步骤。
    const drawer = window.QBSiteDrawer;
    tour.drawer = null;
    if (drawer && TOUR_STEPS.some((step) => step.drawer)) drawer.open();
    tour.steps = TOUR_STEPS.filter((step) => tourVisible(step.target()));
    if (!tour.steps.length) { drawer?.close?.(); return; }
    tour.index = 0;
    $("tour").hidden = false;
    document.documentElement.classList.add("touring");
    showTourStep();
  }

  function endTour() {
    clearTimeout(tour.pending);
    if (tour.drawer) window.QBSiteDrawer?.close?.();
    tour.drawer = null;
    teachingTarget?.classList.remove("teaching-target");
    teachingTarget = null;
    $("tour").hidden = true;
    document.documentElement.classList.remove("touring");
    tour.target = null;
    tourMode(false);
  }

  function showTourStep() {
    const step = tour.steps[tour.index];
    // 每一步只在自己需要的时候把抽屉拉开，走过去就合上。
    if (step.drawer !== tour.drawer) {
      if (step.drawer) window.QBSiteDrawer?.open?.();
      else if (tour.drawer) window.QBSiteDrawer?.close?.();
      tour.drawer = step.drawer || null;
    }
    const target = step.target();
    if (!tourVisible(target)) {
      // The page changed under the tour (a card was re-rendered): move on.
      if (tour.index < tour.steps.length - 1) { tour.index += 1; showTourStep(); } else endTour();
      return;
    }
    tour.target = target;
    $("tourStep").textContent = `${tour.index + 1} / ${tour.steps.length}`;
    $("tourTitle").textContent = step.title;
    $("tourText").textContent = step.text;
    $("tourPrev").disabled = tour.index === 0;
    $("tourNext").textContent = tour.index === tour.steps.length - 1 ? "开始使用" : "下一步";
    const rect = target.getBoundingClientRect();
    if (rect.top < 60 || rect.bottom > window.innerHeight - 20) target.scrollIntoView({ block: "center" });
    requestAnimationFrame(placeTour);
    requestAnimationFrame(() => $("tourNext").focus({ preventScroll: true }));
  }

  function placeTour() {
    const tourNode = $("tour");
    if (!tourNode || tourNode.hidden || !tour.target) return;
    const pad = 6;
    const rect = tour.target.getBoundingClientRect();
    const spot = $("tourSpot");
    const top = Math.max(4, rect.top - pad);
    const left = Math.max(4, rect.left - pad);
    const bottom = Math.min(window.innerHeight - 4, rect.bottom + pad);
    const right = Math.min(window.innerWidth - 4, rect.right + pad);
    Object.assign(spot.style, { top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${Math.max(0, bottom - top)}px` });
    const card = $("tourCard");
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const gap = 12;
    let y = bottom + gap;
    if (y + height > window.innerHeight - 8) y = top - gap - height;
    if (y < 8) y = Math.min(window.innerHeight - height - 8, Math.max(8, top + 12));
    let x = left;
    // A tall target leaves no room above or below: sit beside it.
    if (bottom - top > window.innerHeight * 0.6) {
      x = right + gap + width < window.innerWidth - 8 ? right + gap : Math.max(8, left - gap - width);
      y = Math.min(window.innerHeight - height - 8, Math.max(8, top + 12));
    }
    x = Math.min(window.innerWidth - width - 8, Math.max(8, x));
    card.style.left = `${Math.round(x)}px`;
    card.style.top = `${Math.round(y)}px`;
  }

  function moveTour(step) {
    const next = tour.index + step;
    if (next < 0) return;
    if (next >= tour.steps.length) { endTour(); return; }
    tour.index = next;
    showTourStep();
  }

  $("tourNext").addEventListener("click", () => { if (tour.pointing) endTour(); else moveTour(1); });
  $("tourPrev").addEventListener("click", () => moveTour(-1));
  $("tourSkip").addEventListener("click", endTour);
  window.addEventListener("resize", () => requestAnimationFrame(placeTour));
  window.addEventListener("scroll", () => requestAnimationFrame(placeTour), { passive: true });
  // 全局软件窗口全屏快捷键 (F11)
  document.addEventListener("keydown", (event) => {
    if (event.key === "F11" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      if (window.pywebview?.api?.toggle_fullscreen) {
        event.preventDefault();
        void window.pywebview.api.toggle_fullscreen();
      }
    }
  });
  // 左侧试卷列表多选的 Esc 取消与 Delete 移入回收站
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (QBUpload.isEditingTarget(target) || target?.closest?.(".editor") || anyDialogOpen()) return;
    const batchMenu = $("paperBatchMenu");
    if (event.key === "Escape") {
      if (batchMenu && !batchMenu.hidden) {
        event.preventDefault();
        closePaperBatchMenu();
        return;
      }
      if (state.multiPaperIds.size > 0) {
        event.preventDefault();
        clearPaperMultiSelection();
      }
      return;
    }
    if (event.key === "Delete") {
      const inSidebar = Boolean(target?.closest?.("#paperList, #paperBatchBar, .sidebar"));
      if (state.multiPaperIds.size >= 2 || (state.multiPaperIds.size >= 1 && inSidebar)) {
        event.preventDefault();
        void batchMovePapersToTrash([...state.multiPaperIds]);
      }
    }
  });
  document.addEventListener("pointerdown", (event) => {
    const batchMenu = $("paperBatchMenu");
    if (!batchMenu || batchMenu.hidden) return;
    if (batchMenu.contains(event.target)) return;
    closePaperBatchMenu();
  }, true);
  $("paperBatchArchive")?.addEventListener("click", () => { void batchArchivePapers([...state.multiPaperIds]); });
  $("paperBatchTrash")?.addEventListener("click", () => { void batchMovePapersToTrash([...state.multiPaperIds]); });
  $("paperBatchClear")?.addEventListener("click", () => { clearPaperMultiSelection(); });
  $("paperBatchMenuArchive")?.addEventListener("click", () => { void batchArchivePapers(state.batchPaperTargets); });
  $("paperBatchMenuTrash")?.addEventListener("click", () => { void batchMovePapersToTrash(state.batchPaperTargets); });
  $("paperBatchMenuClear")?.addEventListener("click", () => { clearPaperMultiSelection(); });
  // While the tour is open its keys come first and the review shortcuts wait.
  document.addEventListener("keydown", (event) => {
    const tourNode = $("tour");
    if (!tourNode || tourNode.hidden) return;
    // Modal controls own their shortcuts, including save combinations. The
    // optional screen tour must not consume keys before the cutting dialog.
    if (anyDialogOpen()) return;
    if (tour.pointing) {
      // Pointing never blocks the page; Esc drops the highlight unless a window is open.
      if (event.key === "Escape" && !anyDialogOpen()) { endTour(); event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === "Escape") endTour();
    else if (event.key === "ArrowRight" || (event.key === "Enter" && event.target === document.body)) moveTour(1);
    else if (event.key === "ArrowLeft") moveTour(-1);
    else if (event.key === "Tab") return;
    else if (!(event.key === "Enter" || event.key === " ")) { /* swallow review shortcuts */ }
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  // ---------------------------------------------------------------- 新手教学

  // 在示例试卷上一步步做一遍：右下角的小卡片说这一步要做什么，做对了自动进入下一步。
  // 进度记在这台电脑的浏览器里；换到别的试卷时先暂停，回到示例试卷接着做。
  const TEACH_KEY = "qb-teach";
  const teaching = { paper: null, index: 0, active: false, timer: null, pending: null, completed: null,
    session: 0, moving: false, migrated: false, course: "basic", practiceUrl: null };

  function cancelTeachingAdvance() {
    clearTimeout(teaching.timer);
    teaching.timer = null;
    teaching.pending = null;
  }

  function saveTeaching() {
    const lesson = QBTeach.LESSONS[teaching.index];
    const key = lesson?.section === "basic" ? TEACH_KEY : `${TEACH_KEY}-task`;
    writePref(key, lesson && teaching.paper ? JSON.stringify({
      paper: teaching.paper, version: QBTeach.VERSION, lesson: lesson.key,
      completed: teaching.completed === lesson.key, active: teaching.active, course: lesson.section, practiceUrl: teaching.practiceUrl
    }) : "");
    renderLearningEntry();
  }

  function loadTeaching() {
    try {
      const saved = JSON.parse(readPref(TEACH_KEY, "") || "null");
      const restored = QBTeach.restore(saved);
      if (restored) { Object.assign(teaching, restored); saveTeaching(); }
    } catch { /* 没有进度就不显示 */ }
  }

  function readTeachingProgress() {
    try { return QBTeach.restore(JSON.parse(readPref(TEACH_KEY, "") || "null")); }
    catch { return null; }
  }

  function renderLearningEntry() {
    const saved = readTeachingProgress();
    const entry = $("settingsLearn");
    entry.textContent = saved && !saved.migrated && saved.course === "basic" ? saved.completed === "finish" ? "回看已完成的手工练习" : "继续手工练习" : "开始手工练习";
  }

  async function startTeaching({ reset = false, review = false, task = "basic" } = {}) {
    if (!["basic", "figure"].includes(task)) task = "basic";
    if (window.location.pathname === "/settings") {
      await leaveFor(`/?learn=${reset ? "restart" : task}`);
      return;
    }
    if (!(await discardEdits())) return;
    if (!(await closeSettingsOverlay())) return;
    closeSettingsThen(() => {});
    if ($("welcomeDialog").open) finishWelcome();
    const previous = !reset && task === "basic" ? readTeachingProgress() : null;
    try {
      let data = await api("/api/demo", { method: "POST", body: { reset, course: "basics" } });
      if (data.restart_required) {
        const confirmed = await confirmDialog({ title: "重新开始新版示例练习？",
          text: "旧版示例需要重置才能练实际切题。这里只重置示例；你的正式题库、组卷和 API 设置保持原样。",
          ok: "重置示例并开始", focusCancel: true });
        if (!confirmed) return;
        data = await api("/api/demo", { method: "POST", body: { reset: true, course: "basics" } });
      }
      await loadPapers();
      await selectPaper(data.paper.id);
      if (state.paperId !== data.paper.id) return;
      cancelTeachingAdvance();
      endTour();
      const continuing = previous && !previous.migrated && previous.course === "basic" && previous.paper === data.paper.id;
      const index = task === "basic" ? continuing ? previous.index : 0 : QBTeach.indexOf(task);
      Object.assign(teaching, { paper: data.paper.id, index, course: task,
        practiceUrl: `/practice/${data.paper.id}`, active: true, session: teaching.session + 1,
        migrated: Boolean(previous?.migrated), completed: continuing ? previous.completed : null });
      // Saved crops and text stay intact when resuming. Reopening a pause after
      // its action succeeded resumes at the next action rather than duplicating it.
      if (!continuing && task === "basic" && lessonNumber(1)) teaching.index = QBTeach.indexOf("cutComplete");
      $("teachDetails").hidden = false;
      $("teachFold").setAttribute("aria-expanded", "true");
      $("teachFold").setAttribute("aria-label", "收起教学说明");
      $("teachFold").title = "收起教学说明";
      $("teachFold").textContent = "−";
      saveTeaching();
      renderTeach();
    } catch (error) { toast(error.message, "error"); }
  }

  function exitTeaching() {
    cancelTeachingAdvance();
    teaching.session += 1;
    teaching.active = false;
    saveTeaching();
    endTour();
    $("teachPanel").hidden = true;
  }

  function lessonNumber(number) {
    return state.questions.find((q) => q.number === number) || null;
  }

  function cardFor(number) {
    const q = lessonNumber(number);
    return q ? document.querySelector(`.card[data-id="${q.id}"]`) : null;
  }

  function renderTeach(hint = "") {
    const panel = $("teachPanel");
    panel.hidden = !teaching.active;
    liftGuides();
    if (!teaching.active) return;
    const progress = QBTeach.progress(teaching.index);
    const lesson = progress.lesson;
    teaching.index = QBTeach.indexOf(lesson.key);
    const onDemo = state.paperId === teaching.paper;
    $("teachSection").textContent = progress.label;
    $("teachProgress").textContent = lesson.final ? "" : `${progress.current} / ${progress.total}`;
    $("teachBar").style.width = `${Math.round((progress.current / progress.total) * 100)}%`;
    $("teachDone").hidden = teaching.completed !== lesson.key;
    if (!onDemo) {
      cancelTeachingAdvance();
      $("teachTitle").textContent = "教学暂停了";
      $("teachText").textContent = "新手教学在示例试卷里进行。回到示例试卷就能接着做。";
      $("teachHint").hidden = true;
      $("teachShow").hidden = true;
      $("teachSkip").hidden = true;
      $("teachNext").hidden = false;
      $("teachNext").textContent = "回到示例试卷";
      return;
    }
    $("teachTitle").textContent = lesson.title;
    $("teachText").textContent = lesson.text;
    const notice = hint || (teaching.migrated ? "教学已升级，已按原来的学习内容接续；要从头练，可在“设置 → 帮助”重新开始。" : "");
    $("teachHint").textContent = notice;
    $("teachHint").hidden = !notice;
    $("teachShow").hidden = Boolean(lesson.final);
    $("teachShow").textContent = lesson.key === "cut" ? "开始框题"
      : ["library", "basket", "export"].includes(lesson.key) ? "去练习题库" : "指给我看";
    $("teachSkip").hidden = true;
    $("teachSkip").textContent = lesson.checkpoint ? "先结束练习" : "跳过这一步";
    $("teachNext").hidden = !lesson.manual && teaching.completed !== lesson.key;
    $("teachNext").textContent = lesson.final ? "完成" : "继续下一步";
    if (teaching.pending === lesson.key) {
      $("teachShow").hidden = true;
      $("teachSkip").hidden = true;
    }
  }

  async function closeTeachingSurface() {
    if ($("confirmDialog").open) return false;
    const key = QBTeach.LESSONS[teaching.index]?.key;
    if (key === "fix" && !(await discardEdits())) return false;
    if (key === "cut") return true;
    if (["cutComplete", "figure"].includes(key) && $("pageDialog").open) return false;
    if (key === "viewer" && $("viewerDialog").open) $("viewerDialog").close();
    if (["original", "region"].includes(key) && $("pageDialog").open) $("pageDialog").close();
    if (key === "recovery" && $("settingsDialog").open) $("settingsDialog").close();
    return true;
  }

  async function advanceTeaching() {
    if (!teaching.active || teaching.moving) return;
    const session = teaching.session;
    teaching.moving = true;
    try {
      const closed = await closeTeachingSurface();
      if (!teaching.active || teaching.session !== session) return;
      if (!closed) {
        cancelTeachingAdvance();
        saveTeaching();
        renderTeach(teaching.completed ? "这一步已完成。先处理未保存的改动或关闭确认窗口，再点“继续下一步”。" : "先处理未保存的改动或关闭确认窗口，教学停在这里。");
        return;
      }
      cancelTeachingAdvance();
      endTour();
      teaching.migrated = false;
      teaching.completed = null;
      const next = QBTeach.nextIndex(teaching.index);
      if (next === null) { exitTeaching(); toast("这项练习已完成。其他操作可以在帮助中按需查看。", "success"); return; }
      teaching.index = next;
      $("teachDetails").hidden = false;
      $("teachFold").setAttribute("aria-expanded", "true");
      $("teachFold").setAttribute("aria-label", "收起教学说明");
      $("teachFold").title = "收起教学说明";
      $("teachFold").textContent = "−";
      saveTeaching();
      renderTeach();
    } finally { teaching.moving = false; }
  }

  // Called by the review actions: approve, save text, save figures, filter, viewer, publish.
  function teach(event) {
    if (!teaching.active || state.paperId !== teaching.paper) return;
    const lesson = QBTeach.LESSONS[teaching.index];
    if (!lesson || lesson.manual || teaching.completed === lesson.key) return;
    if (QBTeach.lessonDone(lesson.key, event)) {
      endTour();
      $("teachDone").hidden = false;
      $("teachShow").hidden = true;
      $("teachSkip").hidden = true;
      const session = teaching.session;
      const paper = teaching.paper;
      teaching.pending = lesson.key;
      teaching.completed = lesson.key;
      saveTeaching();
      renderTeach();
      const complete = () => {
        teaching.timer = null;
        if (!teaching.active || teaching.session !== session || teaching.paper !== paper
          || state.paperId !== paper || QBTeach.LESSONS[teaching.index]?.key !== lesson.key
          || teaching.pending !== lesson.key) return;
        if ($("confirmDialog").open) $("confirmDialog").addEventListener("close", complete, { once: true });
        else advanceTeaching();
      };
      teaching.timer = setTimeout(complete, lesson.key === "cut" ? 0 : 1100);
      return;
    }
    const hint = QBTeach.lessonHint(lesson.key, event);
    if (hint) renderTeach(hint);
  }

  // “指给我看”：先把要用的那张卡找出来（必要时切回“全部”），再圈亮要点的地方。
  async function showLesson() {
    const lesson = QBTeach.LESSONS[teaching.index];
    if (!lesson) return;
    if (teaching.moving || anyDialogOpen()) return;
    const focusCard = (number) => {
      const q = lessonNumber(number);
      if (!q) return;
      if (!visible(q) && !state.editing.size) setFilter("all");
      if (isApproved(q) && !state.expanded.has(q.id)) { state.expanded.add(q.id); renderCards(); }
      goTo(q);
    };
    endTour();
    const later = (find, title, text) => {
      tour.pending = setTimeout(() => {
        const node = find();
        if (!pointAt(node, title, text)) toast("没找到这个地方；可以先点“全部”，再往下找找", "error");
      }, 650);
    };
    switch (lesson.key) {
      case "cut": {
        if (!$("pageDialog").open) openPageDialog("view", null, { page: 0, initialNumber: 1, questionType: "single_choice", autoAdd: true });
        // Only the example's type is suggested; the user's range is drawn and
        // saved through the same controls as a real paper.
        trackCropDraft();
        later(() => $("pageStage"), "框完整的第 1 题", "十字光标下先点左上角，再点右下角固定范围。框出现后可直接调整，核对左侧裁片后点“保存”。");
        break;
      }
      case "cutComplete":
        if (!$("pageDialog").open) openPageDialog("view");
        later(() => $("pageDialogComplete"), "点这里返回审核", "保存好的原图题会留在题卡中；返回审核不会调用 AI。");
        break;
      case "tick":
      case "tick9": {
        const number = lesson.key === "tick" ? 1 : 9;
        focusCard(number);
        later(() => cardFor(number)?.querySelector(".card-tick"), "核对后点这个方框", "通过后进入独立的练习题库。");
        break;
      }
      case "fix": {
        focusCard(9);
        const card = cardFor(9);
        if (card && lessonNumber(9)) openEditor(card, lessonNumber(9));
        later(() => cardFor(9)?.querySelector(".stem-input"), "把 3 改成 5", "原卷是“向右移动 5 个单位”。改好后保存。");
        break;
      }
      case "figure":
        focusCard(2);
        later(() => cardFor(2)?.querySelector(".figure-review .button.primary") || cardFor(2),
          "点“补选配图”", "选蓝色候选图，归属选“题干”，再保存。");
        break;
      case "library":
      case "basket":
      case "export":
        saveTeaching();
        await leaveFor(teaching.practiceUrl || `/practice/${teaching.paper}`);
        break;
      default: break;
    }
  }

  // Guide mounts reserve actual layout space. Dialogs need their own mount
  // because the browser top layer makes the review sidebar inert.
  const openDialogs = [];
  function liftGuides() {
    const tourNode = $("tour"), teachPanel = $("teachPanel");
    if (!tourNode || !teachPanel) return;
    for (let index = openDialogs.length - 1; index >= 0; index -= 1) {
      if (!openDialogs[index].open) openDialogs.splice(index, 1);
    }
    document.querySelectorAll("dialog[open]").forEach((node) => { if (!openDialogs.includes(node)) openDialogs.push(node); });
    const host = openDialogs[openDialogs.length - 1] || document.body;
    if (tourNode.parentNode !== host) host.append(tourNode);
    let mount;
    if (host === $("pageDialog")) mount = $("pageTeachMount");
    else if (host === $("viewerDialog")) mount = $("viewerTeachMount");
    else if (host !== document.body) {
      mount = host.querySelector(":scope > .teaching-dock");
      if (!mount) {
        mount = document.createElement("div");
        mount.className = "teaching-dock";
        const head = host.querySelector(":scope > .dialog-head, :scope > header");
        if (head) head.after(mount); else host.prepend(mount);
      }
    } else {
      const fallback = document.documentElement.classList.contains("review-fullscreen") || window.matchMedia("(max-width: 760px)").matches;
      mount = $(fallback ? "reviewTeachFallback" : "reviewTeachMount");
    }
    if (teachPanel.parentNode !== mount) mount.append(teachPanel);
    if (!tourNode.hidden) requestAnimationFrame(placeTour);
  }
  new MutationObserver(liftGuides).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  new MutationObserver(liftGuides).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", liftGuides);

  function openAutomaticGuide() {
    $("automaticGuideDialog").showModal();
  }
  $("settingsAutomaticGuide").addEventListener("click", openAutomaticGuide);
  $("emptyAutomaticGuide").addEventListener("click", openAutomaticGuide);
  $("emptyUploadButton")?.addEventListener("click", () => {
    if ($("fileInput").disabled) {
      toast(state.status?.ready_reason || "当前暂不可上传资料", "error");
      return;
    }
    $("fileInput").click();
  });
  $("emptyPasteButton")?.addEventListener("click", pasteClipboardScreenshot);
  $("sidePasteButton")?.addEventListener("click", pasteClipboardScreenshot);
  $("automaticGuideImport").addEventListener("click", async () => {
    $("automaticGuideDialog").close();
    if (window.location.pathname === "/settings") { await leaveFor("/#dropZone"); return; }
    if (!(await discardEdits())) return;
    $("dropZone").scrollIntoView({ block: "center", behavior: "smooth" });
    $("dropZone").focus({ preventScroll: true });
    if (!$("fileInput").disabled) $("fileInput").click();
  });

  $("teachShow").addEventListener("click", showLesson);
  $("teachSkip").addEventListener("click", () => {
    if (QBTeach.LESSONS[teaching.index]?.checkpoint) exitTeaching(); else advanceTeaching();
  });
  $("teachClose").addEventListener("click", exitTeaching);
  $("teachFold").addEventListener("click", () => {
    const collapsed = !$("teachDetails").hidden;
    $("teachDetails").hidden = collapsed;
    $("teachFold").setAttribute("aria-expanded", String(!collapsed));
    $("teachFold").setAttribute("aria-label", collapsed ? "展开教学说明" : "收起教学说明");
    $("teachFold").title = collapsed ? "展开教学说明" : "收起教学说明";
    $("teachFold").textContent = collapsed ? "+" : "−";
  });
  $("teachNext").addEventListener("click", async () => {
    if (state.paperId !== teaching.paper) {
      if (state.papers.some((paper) => paper.id === teaching.paper)) { await selectPaper(teaching.paper); renderTeach(); }
      else exitTeaching();
      return;
    }
    const lesson = QBTeach.LESSONS[teaching.index];
    if (lesson?.final) {
      if (!(await closeTeachingSurface())) return;
      teaching.completed = "finish";
      exitTeaching();
      toast("练习完成。现在可以上传自己的试卷；帮助中的短说明随时可看。", "success");
      return;
    }
    advanceTeaching();
  });
  $("welcomeLearn").addEventListener("click", () => startTeaching());
  $("settingsLearn").addEventListener("click", () => startTeaching());
  $("settingsRestartLearn").addEventListener("click", async () => {
    const confirmed = await confirmDialog({ title: "重新开始示例练习？", text: "只重置示例题目与练习进度，你的正式题库和组卷保持原样。", ok: "重新开始", focusCancel: true });
    if (confirmed) await startTeaching({ reset: true });
  });
  document.querySelectorAll("[data-teach-task]").forEach((button) => button.addEventListener("click", () => startTeaching({ task: button.dataset.teachTask })));
  renderLearningEntry();
  $("emptyLearn").addEventListener("click", () => startTeaching());

  async function start() {
    if (window.location.pathname === "/settings") {
      await loadStatus();
      document.title = "题有据 · 共用设置";
      document.querySelector(".layout").hidden = true;
      $("settingsHome").hidden = false;
      document.querySelectorAll(".topnav a").forEach((link) => {
        const active = new URL(link.href, window.location.href).pathname === "/settings";
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
      });
      try {
        if (window.NavReturn) {
          window.NavReturn.capture();
          const backHref = window.NavReturn.href({ fallback: "/eagle" });
          $("settingsReturn").href = backHref;
          $("settingsReturn").textContent = backHref === "/"
            ? "返回录入题目"
            : backHref.startsWith("/whiteboard")
              ? "返回白板"
              : window.NavReturn.label(backHref);
          window.NavReturn.bindBackLinks($("settingsHome"));
        } else {
          const params = new URLSearchParams(window.location.search);
          const rawReturn = String(params.get("from") || params.get("return") || "").trim();
          let targetBack = null;
          if (rawReturn.startsWith("/") && !rawReturn.startsWith("//")) {
            const parsed = new URL(rawReturn, window.location.origin);
            if (parsed.origin === window.location.origin) targetBack = parsed;
          }
          if (!targetBack && document.referrer) {
            const previous = new URL(document.referrer);
            if (previous.origin === window.location.origin) targetBack = previous;
          }
          if (targetBack && ["/", "/library", "/eagle", "/eagle/", "/whiteboard", "/whiteboard/"].includes(targetBack.pathname)) {
            const backPath = targetBack.pathname.startsWith("/eagle")
              ? "/eagle"
              : targetBack.pathname.startsWith("/whiteboard")
                ? "/whiteboard"
                : targetBack.pathname;
            $("settingsReturn").href = backPath + targetBack.search;
            $("settingsReturn").textContent = backPath === "/"
              ? "返回录入题目"
              : backPath === "/whiteboard"
                ? "返回白板"
                : "返回题库";
          }
        }
      } catch (_) { /* A direct bookmark defaults to the library. */ }
      openSettings();
      if (window.ExportSettings?.mount) await window.ExportSettings.mount($("exportSettingsMount"));
      if (window.LibraryTransfer?.mount) await window.LibraryTransfer.mount($("transferSettingsMount"));
      return;
    }
    // 首屏并行：状态探测与试卷列表、目标卷详情、原卷预览同时进行，不串行阻塞。
    const statusPromise = loadStatus();
    const bootPrefetch = window.__qbBootPrefetch;
    const bootTargetId = bootPrefetch?.targetId || null;
    if (bootTargetId) {
      $("emptyState").hidden = true;
      $("paperView").hidden = false;
      showCardsSkeleton();
      const earlyDetail = bootPrefetch.requests?.[`/api/papers/${bootTargetId}`]?.promise;
      if (earlyDetail) {
        void earlyDetail.then((data) => {
          if (!data?.paper || state.paperId) return;
          applyBootPaperImmediately(bootTargetId, data, Boolean(bootPrefetch.fromUrl));
        }).catch(() => {});
      }
    }
    clearInterval(entrySyncTimer);
    entrySyncTimer = setInterval(() => { void checkEntryPapersSync(); }, ENTRY_SYNC_POLL_MS);
    await loadPapers();
    const params = new URLSearchParams(window.location.search);
    void captureEntrySyncBaseline();
    const wanted = params.get("paper") || params.get("document");
    let wantedAvailable = Boolean(wanted && state.papers.some((paper) => paper.id === wanted));
    // An archived paper stays reachable from its source link and after a refresh.
    if (!wantedAvailable && wanted && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted)) {
      try {
        const data = await api(`/api/papers/${wanted}`);
        wantedAvailable = Boolean(data.paper);
        if (data.paper && !data.paper.archived) state.papers.push(data.paper);
      } catch (error) { toast(error.message, "error"); }
    }
    if (wantedAvailable) {
      await selectPaper(wanted);
      const draft = Number(params.get("draft"));
      if (draft && questionById(draft)) {
        if (isApproved(questionById(draft))) { state.expanded.add(draft); renderCards(); }
        setCurrent(draft, { focus: true });
        document.querySelector(`[data-id="${draft}"]`)?.scrollIntoView({ block: "start" });
        // 从题库里"题型待核对"点过来：直接去选题型。
        if (params.get("fix") === "type" && typeBlocksApproval(questionById(draft))) {
          requestAnimationFrame(() => focusTypePicker(questionById(draft)));
        }
        // 1.26.33：从题库按 C 过来 —— 直接打开框选识读，读完抄到剪贴板。
        if (params.get("read") === "clipboard") {
          requestAnimationFrame(() => openClipboardRead(questionById(draft)));
        }
      }
    } else {
      // URL 没带卷号时先问上一段审核现场：从题库点回「录入终审」该回到原处，
      // 而不是默认筛选 + 第一张卡。URL 优先，分享链接和书签不受影响。
      // 现场里那份卷可能已经归档，因此不在 state.papers 里 —— 不能拿
      // state.papers 当准入条件，否则归档卷的现场会被静悄悄丢掉。
      const saved = readReviewState();
      let opened = false;
      if (saved?.paperId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saved.paperId)) {
        try {
          if (!state.papers.some((paper) => paper.id === saved.paperId)) {
            const data = await api(`/api/papers/${saved.paperId}`);
            if (!data.paper) throw new Error("这份试卷已经不在了");
            if (!data.paper.archived) state.papers.push(data.paper);
          }
          await selectPaper(saved.paperId);
          opened = true;
        } catch (error) {
          // 旧卷已被彻底删除时顺手清理失效现场，避免反复触发 404；库内仍有其他试卷时提示回退。
          clearStaleReviewPaper(saved.paperId);
          if (state.papers.length) toast(error.message || "上一段的试卷已打不开，已回到第一份", "error");
        }
      }
      if (!opened && state.papers.length) await selectPaper(state.papers[0].id);
    }
    clearCardsSkeleton();
    clearBootGuard();
    if (!state.paperId) {
      $("paperView").hidden = true;
      $("emptyState").hidden = false;
    }
    earlyBootApplied = null;
    window.__qbBootPrefetch = null;
    void statusPromise;
    loadTeaching();
    if (teaching.active && !state.papers.some((paper) => paper.id === teaching.paper)) exitTeaching();
    renderTeach();
    if (["all", "new", "basic", "restart", "figure"].includes(params.get("learn"))) {
      try {
        await startTeaching({ reset: ["all", "restart"].includes(params.get("learn")), task: params.get("learn") === "figure" ? params.get("learn") : "basic" });
      } finally {
        // Opening or restarting a course is a one-time navigation action.
        // SelectPaper may have updated paper; keep that URL and its other
        // parameters even if the user cancels the legacy reset confirmation.
        const resumedUrl = new URL(window.location.href);
        resumedUrl.searchParams.delete("learn");
        window.history.replaceState(null, "", resumedUrl);
      }
      return;
    }
    if (params.get("tour") === "1") { startTour(); return; }
    if (window.location.hash === "#intake-agent") {
      history.replaceState(null, "", location.pathname + location.search);
      $("intakeOpen")?.click();
      return;
    }
    if (window.location.hash === "#dropZone") {
      $("dropZone").focus({ preventScroll: true });
      $("dropZone").scrollIntoView({ block: "nearest" });
      return;
    }
    if (readPref("qb-welcome-seen", "") !== "1") openWelcome();
  }

  // 界面桥：只上报当前录入/审核状态，不做任何操作。
  window.QBUi?.registerPage({
    kind: window.location.pathname === "/settings" ? "settings" : "entry",
    actionables: [".card", ".paper-item", "[data-question-id]"],
    describe: () => {
      const current = state.questions.find((item) => String(item.id) === String(state.current)) || null;
      return {
        paper: state.paper?.name || state.paper?.display_name || state.paper?.filename || "",
        paper_id: state.paperId || "",
        questions: state.questions.length,
        current: current ? `第 ${current.number} 题` : "",
        filter: state.filter,
        dirty: editGuard.hasPendingWork(),
        view: window.location.pathname === "/settings" ? "settings" : "review",
      };
    },
  });

  start();
})();
}
