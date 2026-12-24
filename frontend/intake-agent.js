/* Explicit per-paper intake. All model output is treated as text. */
window.QBIntakeAgent = {
  mount({ api, loadPapers, selectPaper, current, toast }) {
    const el = (key) => document.getElementById("intake" + key);
    const dialog = el("Dialog");
    if (!dialog) return;
    const radio = (mode) => dialog.querySelector('[value="' + mode + '"]');
    const show = (key, yes) => {
      el(key).hidden = !yes;
    };
    const text = (key, value) => {
      if (el(key).textContent !== value) el(key).textContent = value;
    };
    const fail = (err) => {
      text("Error", err.message);
      show("Error", true);
    };
    const url = (id) => "/api/papers/" + encodeURIComponent(id) + "/intake-agent";
    const active = (job) => ["queued", "running"].includes(job?.state);
    const preparing = (data) => ["queued", "parsing", "segmenting", "reading"].includes(data?.status);
    // The paper selected in the review workspace may differ from the last upload.
    const recentKey = "qb-intake-recent";
    let recent;
    function remember(value) {
      recent = value;
      try {
        if (value) sessionStorage.setItem(recentKey, value);
        else sessionStorage.removeItem(recentKey);
      } catch {
        /* In-memory fallback */
      }
    }
    try {
      recent = sessionStorage.getItem(recentKey);
    } catch {
      /* In-memory fallback */
    }
    let id,
      info,
      config,
      timer,
      maxPages = 40,
      epoch = 0,
      busy = false,
      engines = [],
      modelChoices = {};
    const mode = () => (radio("fast").checked ? "fast" : radio("ai").checked ? "ai" : "local");
    const suspended = () => ["paused", "failed"].includes(info?.job?.state);
    const budget = el("Budget");
    const modelInput = el("Model");
    const engineSelect = el("Engine");
    const baseUrlRow = el("BaseUrlRow");
    const baseUrlInput = el("BaseUrl");
    // 中转站地址归一化：去尾部斜杠与误粘贴的 /chat/completions，只填域名时补 /v1。
    function normalizeRelayBaseUrl(raw) {
      let value = String(raw || "").trim();
      if (!value) return "";
      value = value
        .replace(/\/+$/, "")
        .replace(/\/chat\/completions$/i, "")
        .replace(/\/+$/, "");
      const match = /^https?:\/\/[^/]+(\/.*)?$/i.exec(value);
      if (match && (!match[1] || match[1] === "/")) value += "/v1";
      return value;
    }
    function syncBaseUrlRow(provider) {
      if (!baseUrlRow || !baseUrlInput) return;
      const custom = provider === "custom";
      baseUrlRow.hidden = !custom;
      if (!custom) baseUrlInput.value = "";
    }
    function setBusy(value) {
      busy = value;
      for (const key of ["Pause", "Stop", "Start", "Review", "SaveModel", "BaseUrl"]) {
        const node = el(key);
        if (node) node.disabled = busy;
      }
    }

    function engineEntry(provider) {
      return engines.find((engine) => engine.provider === provider);
    }

    function fillModels(provider) {
      const list = el("Models");
      list.replaceChildren(
        ...(modelChoices[provider] || []).map((name) => {
          const option = document.createElement("option");
          option.value = name;
          return option;
        }),
      );
    }

    function syncModelStatus(needsVision = false) {
      const status = el("ModelStatus");
      if (!config) {
        text("ModelHint", "");
        text("ModelStatus", "");
        return;
      }
      // pricing() / fillEngines() 再调时不一定带参数，这里从 info 兜底判断“原卷没有文字层”。
      const visionMissing = needsVision || Boolean(info && info.has_text === false && !config.vision);
      // 「图文 / 文字」必须一直挂在提示里：以前这一行会被 pricing() 再次调用时覆盖成只有
      // 「已测试」，老师看着 deepseek 这类文字模型，不知道它根本不看图。
      text(
        "ModelHint",
        config.provider + " · " + config.model + (config.vision ? " · 图文" : " · 文字") +
          (config.ready ? " · 已测试" : " · 未测试") + (visionMissing ? " · 请切换到图文模型" : ""),
      );
      text(
        "FastInfo",
        config.vision
          ? "每页只调用一次，直出结构化题卡；疑点自动标黄并局部放大重读"
          : "当前模型不能看图，无法使用整页直出；请换用图文模型或使用本机提取",
      );
      status.dataset.state = config.key_configured ? (config.ready ? (config.vision ? "ok" : "") : "") : "error";
      if (!config.key_configured) text("ModelStatus", "这个引擎还没有可用的 Key，请先在「API 配置」里填写。");
      else if (config.provider === "custom" && !config.base_url) text("ModelStatus", "请填写中转站接口地址（Base URL），再点「保存并测试」。");
      else if (!config.ready) text("ModelStatus", "模型已填写，尚未测试。点「保存并测试」。");
      else if (visionMissing) text("ModelStatus", "原卷有页面缺少文字层，而当前模型不能看图：请在「API 配置」里换用支持看图的模型。");
      else {
        // 文字模型提前说清后果：有文字层的页直接用 MinerU 版面块建卡，不调用看图模型。
        const capability = globalThis.QBIntakeFeedback?.modelCapabilityNote?.(config) || "";
        text("ModelStatus", "已测试 · " + (config.resolved_model || config.model) + (capability ? "。" + capability + "。" : ""));
      }
    }

    function fillEngines() {
      if (!config) return;
      const current = config.provider;
      const options = engines.filter((engine) => engine.available || engine.provider === current);
      engineSelect.replaceChildren(
        ...options.map((engine) => {
          const option = document.createElement("option");
          option.value = engine.provider;
          option.textContent = engine.label + (engine.available ? "" : "（缺少 Key）");
          return option;
        }),
      );
      if (!options.some((engine) => engine.provider === current)) {
        const option = document.createElement("option");
        option.value = current;
        option.textContent = current;
        engineSelect.append(option);
      }
      engineSelect.value = current;
      fillModels(current);
      modelInput.value = config.model;
      syncBaseUrlRow(current);
      if (baseUrlInput && current === "custom") baseUrlInput.value = config.base_url || "";
      syncModelStatus();
    }

    function suggestedLimit() {
      const perPage = info.kind === "image" ? 20 : 4;
      return Math.min(200, perPage * Math.max(1, info.pages));
    }

    function pricing() {
      const cloud = mode() !== "local";
      const fastMode = mode() === "fast";
      const resume = suspended() && info.job.mode === mode();
      const calls = resume && cloud ? info.job.calls : 0;
      const limitReached = calls >= 200;
      show("Cost", cloud);
      show("EngineFields", cloud && Boolean(config));
      show("Settings", !config?.key_configured);
      text("Start", (cloud ? "允许发送并" : "") + (resume ? "继续录题" : "开始录题"));
      el("Start").disabled = busy || limitReached || radio(mode()).disabled;
      budget.min = Math.min(200, calls + 1);
      budget.disabled = !cloud || limitReached || busy;
      text(
        "BudgetInfo",
        limitReached
          ? "本次已用满 200 次。可停止任务后分卷处理。"
          : calls
            ? "上限包括已用的 " + calls + " 次，继续录题需至少 " + (calls + 1) + " 次。最多 200 次。"
            : "按实际调用次数计，最多 200 次。达到上限后可调整并继续。",
      );
      const engine = config ? config.provider + " / " + config.model : "上方模型";
      text(
        "Privacy",
        (config?.vision ? "原页、局部图片和版面文字" : "版面文字和坐标") +
          "会发送至 " + engine + "，可能计费。原卷中的个人信息会一同发送。" +
          (config?.vision ? (fastMode ? "整页直出，疑点题会局部放大重读。" : "密集页面可分区识读、放大复核。") : ""),
      );
      syncModelStatus();
    }

    function renderProgress(data) {
      const job = data.job;
      const scanning = preparing(data);
      const visible = scanning || active(job) || suspended();
      show("Progress", visible);
      if (!visible) return;
      const completed = job?.progress || 0;
      const parts = job?.report?.parts || 0;
      const total = job?.report?.total_parts || 0;
      const partitioned = !scanning && total > 0 && completed < data.pages;
      text(
        "Stage",
        scanning
          ? "准备原卷"
          : { queued: "等待录题", running: "录题中", failed: "未完成", paused: "已暂停" }[job?.state],
      );
      text(
        "ProgressLabel",
        scanning
          ? "正在解析版面"
          : partitioned
            ? "第 " + (completed + 1) + " 页 · 已核查 " + parts + " / " + total + " 区"
            : "已核查 " + completed + " / " + data.pages + " 页",
      );
      const value = completed + (partitioned ? Math.min(1, parts / total) : 0);
      const bar = el("Bar");
      bar.max = Math.max(1, data.pages);
      if (scanning || (active(job) && !value)) bar.removeAttribute("value");
      else bar.value = value;
    }

    function renderFindings(job, initial) {
      const notes = job?.state !== "stopped" ? job?.report?.notes || [] : [];
      const details = el("Findings");
      show("Findings", notes.length);
      if (!notes.length) return;
      text("NotesTitle", "请对照原卷核查 " + notes.length + " 条提示");
      if (initial || job.state === "done") details.open = true;
      const list = el("Notes");
      if (list.children.length === notes.length && notes.every((n, i) => list.children[i].textContent === n)) return;
      list.replaceChildren(
        ...notes.map((note) => {
          const li = document.createElement("li");
          li.textContent = note;
          return li;
        }),
      );
    }

    function render(data, initial = false) {
      const previous = info?.job;
      info = data;
      const job = data.job;
      const running = active(job);
      const scanning = preparing(data);
      const oversized = data.pages > maxPages;
      const setup = !data.archived && !data.count && ["ready", "queued", "parsing", "segmenting"].includes(data.status) && !running && !oversized;
      if (active(previous) && job?.state === "done") void loadPapers();
      show("Pick", false);
      show("Paper", true);
      text("Name", data.name);
      text(
        "Meta",
        data.pages +
          " 页 · " +
          (job?.model || (job ? "本机提取" : data.has_text ? "已提取版面文字" : "未检测到文字层")) +
          (job?.mode === "ai" || job?.mode === "fast" ? " · 已调用 " + job.calls + " / " + job.budget + " 次" : ""),
      );
      renderProgress(data);
      let status = job?.message || "";
      if (data.archived) status = "这份资料已归档，请先恢复。";
      else if (scanning) status = "MinerU 正在扫描版面（可直接开始录题，图框稍后会自动对齐刷新）。";
      else if (data.status !== "ready") status = "原卷尚未就绪，请在试卷页查看处理状态。";
      else if (data.count && !running && job?.state !== "done") status = "已有题卡，助手不会覆盖。";
      else if (oversized && !data.count) status = "请将原卷分成每份 " + maxPages + " 页以内的文件再录题。";
      else if (job?.state === "done" && data.count)
        status =
          "上次生成 " +
          job.report.count +
          " 张题卡 · " +
          job.report.figures +
          " 张配图 · " +
          job.report.cross +
          " 道跨页题";
      else if (job?.state === "done") status = "当前没有题卡，可重新录题。";
      // 任务在跑却很久没有新进展：把「在等什么」直接写在状态行上，不让不动的进度条冒充卡死。
      const stallText = running ? (globalThis.QBIntakeFeedback?.stallNote?.(job, Date.now()) || "") : "";
      if (stallText) status = (status ? status + " " : "") + stallText;
      text("Status", status);
      show("Status", status);
      renderFindings(job, initial);
      show("Setup", setup);
      show("Start", setup);
      show("Pause", running);
      show("Stop", running || suspended());
      show("Review", !data.archived && !running && !scanning && (!setup || suspended()));
      text("Review", data.count ? "对照原卷核查" : "查看原卷");
      el("Review").classList.toggle("primary", !setup);
      text(
        "Hint",
        running
          ? "关闭后继续运行，可从「录题助手」查看进度。" + (job.mode === "ai" || job.mode === "fast" ? "已发出的请求仍可能计费。" : "") +
            "暂停会在当前页完成后生效。"
          : suspended() && (Number(job?.progress) || 0) > 0
            ? `已保留前 ${job.progress} / ${data.pages} 页的进度：继续同一方式录题会从第 ${Math.min(data.pages, job.progress + 1)} 页接着跑，已完成的页不会重复调用；换方式或「停止并丢弃草稿」会清空进度。`
            : data.count
              ? "逐题检查题框、公式、选项和配图，核对后再通过入库。"
              : "助手只生成待核对题卡。",
      );
      show("Diag", Boolean(data));
      if (setup) {
        radio("local").disabled = !data.has_text;
        text(
          "LocalInfo",
          data.has_text ? "按文字层切题、拆选项和检查题号，不调用模型。" : "原卷缺少文字层，请用图文模型或先扫描版面。",
        );
        const needsVision = !config.vision && !data.has_text;
        radio("ai").disabled = !config.ready || needsVision;
        radio("fast").disabled = !config.ready || !config.vision;
        // 模型提示（图文/文字、是否已测试、是否需要换图文模型）统一由 syncModelStatus 维护，
        // 以前这里写一遍、pricing() 里又覆盖一遍，「文字/图文」的信息会被冲掉。
        syncModelStatus(needsVision);
        if (initial || previous?.run !== job?.run || active(previous) || budget.value === "") {
          const preferred = !radio("fast").disabled ? "fast" : !radio("ai").disabled || !data.has_text ? "ai" : "local";
          radio(suspended() ? job.mode : preferred).checked = true;
          budget.value = suspended() && (job.mode === "ai" || job.mode === "fast") ? job.budget : suggestedLimit();
        }
        pricing();
      }
      clearTimeout(timer);
      if (running || scanning) timer = setTimeout(() => refresh(), 1500);
    }

    async function refresh(initial = false) {
      const turn = epoch;
      try {
        const data = await api(url(id));
        if (epoch !== turn || !dialog.open || busy) return;
        show("Error", false);
        render(data, initial);
      } catch (err) {
        if (epoch === turn && dialog.open) {
          fail(err);
          if (err.status === 404) {
            if (recent === id) remember(null);
          } else timer = setTimeout(() => refresh(initial), 4000);
        }
      }
    }

    async function open(paperId) {
      const turn = ++epoch;
      id = paperId;
      info = null;
      setBusy(false);
      clearTimeout(timer);
      for (const key of ["Pick", "Paper", "Error", "Setup", "Pause", "Stop", "Start", "Review", "EngineFields", "Diag"])
        show(key, false);
      el("Mineru").checked = true;
      budget.value = "";
      el("Findings").open = false;
      el("File").value = "";
      el("File").disabled = false;
      text("ModelStatus", "");
      text("Hint", "正在读取配置…");
      if (!dialog.open) dialog.showModal();
      try {
        const [result, engineConfig] = await Promise.all([api("/api/intake-agent"), api("/api/intake-agent/config")]);
        if (turn !== epoch) return;
        config = result.config;
        engines = engineConfig.engines || [];
        modelChoices = engineConfig.models || {};
        maxPages = result.max_pages || 40;
        fillEngines();
        text("Limit", "每次选择一份资料，最多 " + maxPages + " 页。");
        text("Hint", "只生成待核对题卡，不会自动通过或入库。");
        if (id) await refresh(true);
        else {
          show("Pick", true);
          show("Existing", Boolean(current()));
          show("Recent", Boolean(recent && recent !== current()));
          text("Recent", watching.has(recent) ? "查看录题进度" : "最近任务");
        }
      } catch (err) {
        if (turn === epoch) fail(err);
      }
    }

    async function upload(file) {
      if (!file) return;
      const turn = ++epoch;
      const form = new FormData();
      form.append("file", file);
      form.append("scan_only", "1");
      form.append("parse_mode", el("Mineru").checked ? "mineru" : "native");
      show("Pick", false);
      show("Error", false);
      text("Hint", "正在准备原卷…");
      try {
        const result = await api("/api/papers", { method: "POST", form });
        remember(result.paper.id);
        await loadPapers();
        if (turn !== epoch) return;
        id = result.paper.id;
        if (result.duplicate) toast("已打开原有资料，未重复上传");
        await refresh(true);
      } catch (err) {
        if (turn !== epoch) return;
        el("File").value = "";
        show("Pick", true);
        text("Hint", "请检查文件后重试。");
        fail(err);
      }
    }

    el("File").onchange = async () => {
      const file = el("File").files[0];
      if (!file) return;
      await upload(file);
    };

    async function act(action) {
      if (busy || !id) return;
      if (action === "stop") {
        const done = Number(info?.job?.progress) || 0;
        const wasted = done ? `已核查的 ${done} 页草稿会一并丢弃，` : "未生成题卡的草稿会一并丢弃，";
        if (!window.confirm(`停止本次录题？${wasted}原卷保留。`)) return;
      }
      const body = { action, run: info.job?.run || null };
      if (action === "start") {
        if (suspended() && info.job.mode === mode()) body.action = "resume";
        if (suspended() && body.action === "start" && !window.confirm("切换录题方式将丢弃旧草稿，重新开始？")) return;
        body.mode = mode();
        if (body.mode !== "local") {
          if (!budget.reportValidity()) return;
          Object.assign(body, { allow_cloud: true, token: config.token, budget: budget.valueAsNumber });
        }
      }
      setBusy(true);
      const target = id;
      const turn = ++epoch;
      clearTimeout(timer);
      show("Error", false);
      try {
        const result = await api(url(target), { method: "POST", body });
        remember(target);
        if (turn !== epoch) {
          if (active(result.job)) watch(target);
          return;
        }
        setBusy(false);
        render(result);
      } catch (err) {
        if (turn !== epoch) return;
        setBusy(false);
        await refresh();
        if (turn === epoch) fail(err);
      }
    }
    // Keep the new paper accessible even when the user closes the dialog mid-job.
    const watching = new Set();
    async function watch(target) {
      if (watching.has(target)) return;
      watching.add(target);
      try {
        while (true) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          if (dialog.open && id === target) return;
          const data = await api(url(target));
          if (dialog.open && id === target) return;
          if (!active(data.job)) {
            await loadPapers();
            // If the teacher is already looking at this paper, load the fresh
            // cards right away instead of making them reopen it manually.
            if (current() === target) await selectPaper(target);
            if (dialog.open && id === target) return;
            toast(
              data.name + " · " + (data.job?.message || "请查看录题助手"),
              data.job?.state === "failed" ? "error" : "success",
              { label: data.job?.state === "done" ? "查看报告" : "查看任务", onClick: () => open(target) },
            );
            return;
          }
        }
      } catch {
        /* The paper menu can always reopen the stored report. */
      } finally {
        watching.delete(target);
      }
    }
    dialog.onclose = () => {
      if (id && active(info?.job)) watch(id);
      epoch++;
      clearTimeout(timer);
    };
    el("Close").onclick = () => dialog.close();
    el("Open").onclick = () => open(null);
    el("Current").onclick = () => {
      document.getElementById("paperMenu").open = false;
      open(current());
    };
    el("Existing").onclick = () => open(current());
    el("Recent").onclick = () => open(recent);
    engineSelect.onchange = () => {
      const entry = engineEntry(engineSelect.value);
      fillModels(engineSelect.value);
      modelInput.value = entry?.default_model || "";
      syncBaseUrlRow(engineSelect.value);
      if (config) {
        config = {
          ...config,
          provider: engineSelect.value,
          model: modelInput.value,
          base_url: engineSelect.value === "custom" ? baseUrlInput.value.trim() : "",
          verified: false,
          ready: false,
        };
      }
      const status = el("ModelStatus");
      status.dataset.state = entry?.available ? "" : "error";
      text(
        "ModelStatus",
        entry?.available
          ? engineSelect.value === "custom"
            ? "请填写中转站接口地址和模型名，再点「保存并测试」。"
            : "模型已切换，尚未测试。点「保存并测试」。"
          : "这个引擎还没有可用的 Key，请先去「API 配置」填写。"
      );
      syncModelStatus();
      pricing();
    };
    if (baseUrlInput) {
      baseUrlInput.onblur = () => {
        const normalized = normalizeRelayBaseUrl(baseUrlInput.value);
        if (normalized !== baseUrlInput.value) baseUrlInput.value = normalized;
      };
    }
    el("SaveModel").onclick = async () => {
      if (busy) return;
      setBusy(true);
      const status = el("ModelStatus");
      status.dataset.state = "";
      text("ModelStatus", "正在测试连接…");
      let baseUrl = "";
      if (engineSelect.value === "custom" && baseUrlInput) {
        baseUrlInput.value = normalizeRelayBaseUrl(baseUrlInput.value);
        baseUrl = baseUrlInput.value.trim();
      }
      try {
        const result = await api("/api/intake-agent/config", {
          method: "POST",
          body: { action: "test", provider: engineSelect.value, model: modelInput.value.trim(), base_url: baseUrl },
        });
        config = result.config;
        engines = result.engines || engines;
        modelChoices = result.models || modelChoices;
        fillEngines();
        if (info) radio("ai").disabled = !config.ready || (!config.vision && !info.has_text);
        pricing();
        toast("录题模型已测试通过", "success");
      } catch (err) {
        try {
          const latest = await api("/api/intake-agent");
          config = latest.config;
          pricing();
        } catch {
          /* keep the visible error */
        }
        status.dataset.state = "error";
        text("ModelStatus", err.message);
      } finally {
        setBusy(false);
      }
    };
    el("Start").onclick = () => act("start");
    el("Stop").onclick = () => act("stop");
    el("Pause").onclick = () => act("pause");
    el("Pause").title = "暂停会在当前页请求完成后生效；已发出的请求仍可能计费。";
    radio("ai").onchange = radio("local").onchange = radio("fast").onchange = pricing;

    // 「复制诊断信息」：把当前任务现场（状态、第几页、调用次数、模型、最后错误）抄进剪贴板，
    // 网友反馈时直接粘贴，不用再靠截图猜停在哪一步。内容只取白名单字段，不含 Key。
    async function copyForFeedback(value) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          await navigator.clipboard.writeText(value);
          return true;
        }
      } catch {
        /* 落到下面那条老路 */
      }
      try {
        // textarea 必须放进 dialog：showModal 之后弹窗外的元素是 inert 的，选不中文字。
        const area = document.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        dialog.append(area);
        area.select();
        const copied = document.execCommand("copy");
        area.remove();
        return Boolean(copied);
      } catch {
        return false;
      }
    }
    el("Diag").onclick = async () => {
      if (!info) return;
      const payload = globalThis.QBIntakeFeedback?.diagnosticText?.({
        name: info.name,
        paperId: id,
        pages: info.pages,
        count: info.count,
        status: info.status,
        job: info.job,
        config,
        now: Date.now(),
      });
      if (!payload) return;
      if (await copyForFeedback(payload)) toast("诊断信息已复制，可直接粘贴发给作者（不含 Key 和原卷内容）", "success");
      else toast("这个窗口不让程序自动复制，请手动截图反馈", "error");
    };
    el("Review").onclick = async () => {
      const target = id;
      dialog.close();
      await loadPapers();
      await selectPaper(target);
    };

    // 侧栏「上传资料」现在是统一入口：有文件就直接进录题助手，没有文件就
    // 打开选择面板。普通上传仍可通过「普通上传」链接走老流程（Word、多张照片）。
    window.QBIntakeAgent.open = open;
    window.QBIntakeAgent.openFiles = async (files) => {
      const file = files && files[0];
      if (!file) return open(null);
      await open(null);
      await upload(file);
    };
  },
};
