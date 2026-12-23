/* 两个工作台共用更新进度。下载与安装彻底分开：下载完成只停在「安装更新」，必须由用户再次确认。 */
(function (root) {
  "use strict";

  function create({ request, onChange, installBlock = () => "", confirmInstall = apiPromptConfirm }) {
    let latest = null;
    let progress = { status: "idle", active: false };
    let checking = false;
    let pending = false;
    let launching = false;
    let message = "可以手动检查新版本。";
    let error = false;
    let pollTask = null;

    const emit = () => {
      const status = progress.status;
      const busy = pending || progress.active || status === "succeeded";
      const ready = Boolean(progress.can_install);
      const available = Boolean(latest?.update_available);
      const labels = {
        preparing: "正在准备…", downloading: "正在下载…", verifying: "正在校验…",
        cancelling: "正在取消…", backing_up: "正在备份…", launching: "正在启动安装…", succeeded: "安装已启动",
      };
      let action = "none";
      let label = "检查更新";
      if (busy) {
        action = "busy";
        label = pending ? "正在确认…" : (labels[status] || "正在处理…");
      } else if (ready && available) {
        action = "install";
        label = "安装更新";
      } else if (available) {
        action = "download";
        label = "下载更新";
      } else if (checking) {
        action = "busy";
        label = "正在检查…";
      }
      onChange({
        latest, progress, checking, message, error, action, label,
        // 弹窗只在有新版本/有任务/有结果时可出现；设置页的单一主按钮始终使用 label/action。
        visible: available || busy || ready || status === "cancelled" || status === "failed",
        disabled: busy || checking || (action === "none" && status === "succeeded"),
        cancelVisible: Boolean(progress.active && !progress.installing) || (pending && !ready && !launching),
        cancelDisabled: pending || status === "cancelling",
        checkDisabled: busy || checking,
        handoff: !error && status !== "succeeded" && (launching || (progress.active && progress.installing)),
      });
    };

    const sync = (snapshot) => {
      progress = snapshot || { status: "idle", active: false };
      if (progress.status !== "idle") {
        message = progress.error || progress.stage_label || "正在更新…";
        error = progress.status === "failed";
      }
      emit();
    };

    const report = (err) => {
      message = err.message || "暂时无法连接更新服务，请稍后重试。";
      error = true;
      emit();
    };

    const submit = async (path, options, installing) => {
      pending = true;
      launching = installing;
      error = false;
      emit();
      try {
        const snapshot = await request(path, options);
        sync(snapshot);
        return snapshot;
      } catch (err) {
        // 请求可能已送达，先恢复真实状态，避免重复启动。
        try { sync(await request("/api/update/progress")); }
        catch (_) { progress = { ...progress, status: "preparing", active: true, installing }; }
        report(err);
        return null;
      } finally {
        pending = launching = false;
        emit();
      }
    };

    const install = async () => {
      if (pending || checking || progress.active || progress.status === "succeeded") return;
      if (!progress.can_install) {
        message = "请先下载更新，校验通过后再安装。";
        error = false;
        emit();
        return;
      }
      const reason = root.document?.hidden ? "更新已校验。回到题有据后可继续安装。" : installBlock();
      if (reason) {
        message = reason;
        error = false;
        emit();
        return;
      }
      const downloadId = progress.download_id;
      let clients = { count: 0, names: [] };
      try {
        const info = await request("/api/update/assistant-clients");
        if (info && typeof info.count === "number") clients = info;
      } catch (_) {}
      const accepted = await confirmInstall(progress.version || latest?.latest || "", clients);
      if (!accepted) {
        message = "已取消安装，更新仍保留在本机，随时可以再点「安装更新」。";
        error = false;
        emit();
        return;
      }
      const options = { method: "POST", body: { confirmed: true, ...(downloadId ? { download_id: downloadId } : {}) } };
      const result = await submit("/api/update/install/confirm", options, true);
      if (result?.already_running && result.can_install) {
        // 下载线程可能刚公布校验结果，还没释放后台锁。
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (!pending && progress.can_install && progress.download_id === downloadId && !installBlock() && !root.document?.hidden) {
          await submit("/api/update/install/confirm", options, true);
        }
      }
    };

    const poll = () => {
      if (pollTask) return pollTask;
      pollTask = (async () => {
        try {
          do {
            await new Promise((resolve) => setTimeout(resolve, 500));
            sync(await request("/api/update/progress"));
          } while (progress.active);
        } catch (err) {
          // 读取失败不代表后台下载已停止。保留禁用状态和取消入口。
          report(new Error("进度暂时无法读取，请重新打开此页重试。" + (err.message || "")));
        } finally { pollTask = null; }
        return progress;
      })();
      return pollTask;
    };

    const refresh = async () => {
      sync(await request("/api/update/progress"));
      if (progress.active) void poll();
      return progress;
    };

    const updateLatest = (data) => {
      if (data.error) { latest = null; report(new Error(data.error)); return; }
      latest = data;
      if (!progress.active && !progress.can_install && progress.status !== "succeeded") {
        message = data.skipped ? "已关闭自动检查，可以手动检查更新。"
          : data.update_available ? "发现新版本 " + data.latest + "（当前 " + data.current + "）。下载完成后由你决定何时安装。"
            : data.latest ? "当前版本 " + data.current + " 已是最新。" : "可以手动检查新版本。";
        error = false;
      }
      emit();
    };

    const check = async (auto = false) => {
      if (checking || pending || progress.active || progress.status === "succeeded") return;
      checking = true;
      message = "正在检查新版本…";
      error = false;
      emit();
      try { updateLatest(await request("/api/update/check" + (auto ? "?auto=1" : ""), { method: "POST" })); }
      catch (err) { latest = null; report(err); }
      finally { checking = false; emit(); }
    };

    const download = async () => {
      if (pending || checking || progress.active || progress.status === "succeeded" || progress.can_install) return;
      if (!latest?.update_available) return;
      const snapshot = await submit("/api/update/download/start", { method: "POST" }, false);
      if (snapshot?.active) void poll();
    };

    // 设置页唯一的主按钮：检查 → 下载 → 安装，同一位置按状态推进。
    const action = async () => {
      if (progress.can_install) await install();
      else if (latest?.update_available) await download();
      else await check(false);
    };

    const cancel = async () => {
      if (pending || progress.installing || !progress.active || progress.status === "cancelling") return;
      pending = true;
      emit();
      try { sync(await request("/api/update/download/cancel", { method: "POST" })); void poll(); }
      catch (err) { report(err); }
      finally { pending = false; emit(); }
    };

    const start = action;
    return { check, start, action, download, install, cancel, refresh, updateLatest, sync };
  }

  function apiPromptConfirm(version, clients) {
    const doc = root.document;
    if (!doc?.body) return Promise.resolve(false);
    return new Promise((resolve) => {
      let dialog = doc.getElementById("qbUpdateConfirm");
      if (!dialog) {
        dialog = doc.createElement("dialog");
        dialog.id = "qbUpdateConfirm";
        dialog.className = "qb-update-confirm";
        dialog.setAttribute("aria-labelledby", "qbUpdateConfirmTitle");
        dialog.innerHTML =
          '<h2 id="qbUpdateConfirmTitle"></h2>' +
          '<p class="qb-update-confirm-lead">安装前会先备份题库，随后关闭题有据并重新打开。安装大约需要 2–3 分钟，期间请不要手动打开题有据。</p>' +
          '<div class="qb-update-confirm-warn" hidden><strong></strong><p></p></div>' +
          '<label class="qb-update-confirm-ack" hidden><input type="checkbox"> <span>我确认这些 AI 助手任务可以中断</span></label>' +
          '<div class="qb-update-confirm-actions">' +
          '<button type="button" class="button" data-action="cancel">暂不安装</button>' +
          '<button type="button" class="button primary" data-action="ok" disabled>确认安装并重启</button>' +
          "</div>";
        doc.body.append(dialog);
        dialog.addEventListener("cancel", (event) => { event.preventDefault(); dialog.close("cancel"); });
        dialog.addEventListener("click", (event) => {
          const target = event.target.closest?.("[data-action]");
          if (target) dialog.close(target.dataset.action === "ok" ? "confirm" : "cancel");
          else if (event.target === dialog) dialog.close("cancel");
        });
        dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"));
      }
      const count = Number(clients?.count) || 0;
      const names = Array.isArray(clients?.names) ? clients.names : [];
      dialog.querySelector("h2").textContent = version ? "安装题有据 " + version + "？" : "安装题有据更新？";
      const warn = dialog.querySelector(".qb-update-confirm-warn");
      warn.hidden = count <= 0;
      if (count > 0) {
        warn.querySelector("strong").textContent = "检测到 " + count + " 个 AI 助手进程正在使用题有据";
        warn.querySelector("p").textContent = (names.length ? names.join("、") + " " : "") +
          "可能正在读取、导出或写入题库。继续安装会关闭这些进程并中断它们当前的任务；请先确认它们没有正在处理的重要工作。";
      }
      const ack = dialog.querySelector(".qb-update-confirm-ack");
      const box = ack.querySelector("input");
      const ok = dialog.querySelector('[data-action="ok"]');
      box.checked = false;
      ack.hidden = count <= 0;
      ok.disabled = count > 0;
      box.onchange = () => { ok.disabled = count > 0 && !box.checked; };
      dialog.returnValue = "";
      dialog.showModal();
    });
  }

  const planMarkup = '<ol><li>下载校验</li><li>由你确认安装</li><li>备份题库并重启</li></ol>';

  function paintPlan(plan, status, installing) {
    if (!plan) return;
    if (!plan.firstElementChild) plan.innerHTML = planMarkup;
    const step = status === "succeeded" ? 3 : status === "launching" ? 2 : status === "backing_up" ? 2
      : installing || status === "ready" ? 1 : 0;
    const running = !["idle", "ready", "failed", "cancelled"].includes(status);
    Array.from(plan.querySelectorAll("li")).forEach((item, index) => {
      item.classList.toggle("is-done", index < step || (status === "ready" && index === 0));
      if (running && index === step) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    });
  }

  function renderPlan(plan, state) {
    if (!plan) return;
    plan.hidden = !state.visible;
    if (state.visible) paintPlan(plan, state.progress.status, state.progress.installing);
  }

  function renderHandoff(state) {
    let dialog = root.document.getElementById("qbUpdateHandoff");
    if (!state.handoff) {
      if (dialog?.open) dialog.close();
      return;
    }
    if (!dialog) {
      dialog = root.document.createElement("dialog");
      dialog.id = "qbUpdateHandoff";
      dialog.className = "qb-update-handoff";
      dialog.setAttribute("aria-labelledby", "qbUpdateHandoffTitle");
      dialog.innerHTML = '<h2 id="qbUpdateHandoffTitle"></h2><p role="status"></p><div class="qb-update-plan"></div>';
      dialog.addEventListener("cancel", (event) => event.preventDefault());
      dialog.addEventListener("keydown", (event) => event.stopPropagation());
      root.document.body.append(dialog);
    }
    const version = state.progress.version;
    dialog.querySelector("h2").textContent = version ? "正在更新至 " + version : "正在准备安装";
    dialog.querySelector("p").textContent = state.progress.installing
      ? state.progress.stage_label : "正在准备备份题库。";
    paintPlan(dialog.querySelector(".qb-update-plan"), state.progress.status, true);
    if (!dialog.open) dialog.showModal();
  }

  const api = { create, renderPlan, renderHandoff, promptConfirm: apiPromptConfirm };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.QBUpdate = api;
})(typeof window !== "undefined" ? window : globalThis);