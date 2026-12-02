/* 两个工作台共用更新进度。每次同意只用于本次下载。 */
(function (root) {
  "use strict";
  const consentKey = "qb-update-consent";

  function create({ request, onChange, installBlock = () => "" }) {
    let latest = null;
    let progress = { status: "idle", active: false };
    let checking = false;
    let pending = false;
    let launching = false;
    let message = "可以手动检查新版本。";
    let error = false;
    let pollTask = null;
    let consent = null;
    const readConsent = () => {
      try {
        if (root.sessionStorage) return JSON.parse(root.sessionStorage.getItem(consentKey) || "null");
      } catch (_) {}
      return consent;
    };

    const setConsent = (value) => {
      consent = value;
      try {
        if (value) root.sessionStorage?.setItem(consentKey, JSON.stringify(value));
        else root.sessionStorage?.removeItem(consentKey);
      } catch (_) {}
    };

    const emit = () => {
      const status = progress.status;
      const busy = pending || progress.active || status === "succeeded";
      const ready = Boolean(progress.can_install);
      const available = Boolean(latest?.update_available);
      const labels = {
        preparing: "正在准备…", downloading: "正在下载…", verifying: "正在校验…",
        cancelling: "正在取消…", backing_up: "正在备份…", launching: "正在启动安装…", succeeded: "安装已启动",
      };
      onChange({
        latest, progress, checking, message, error,
        visible: available || busy || ready || status === "cancelled" || status === "failed",
        disabled: busy || checking || (!ready && !available),
        label: pending ? "正在提交…" : (labels[status] || (ready ? "继续安装" : "下载并安装")),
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
      if (readConsent()?.id === progress.download_id && ["failed", "cancelled", "succeeded"].includes(progress.status)) {
        setConsent(null);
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
      const reason = root.document?.hidden ? "更新已校验。回到题有据后可继续安装。" : installBlock();
      if (reason) {
        message = reason;
        error = false;
        emit();
        return;
      }
      const downloadId = progress.download_id;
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

    const continueDownload = async () => {
      if (pending || progress.status !== "ready" || !progress.can_install) return;
      const intent = readConsent();
      if (!intent || intent.id !== progress.download_id) return;
      setConsent(null);
      if (intent.version !== progress.version) {
        message = "官网版本已变化。请核对已下载的版本，再决定是否继续安装。";
        emit();
        return;
      }
      await install();
    };

    const poll = () => {
      if (pollTask) return pollTask;
      pollTask = (async () => {
        try {
          do {
            await new Promise((resolve) => setTimeout(resolve, 500));
            sync(await request("/api/update/progress"));
            await continueDownload();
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
      await continueDownload();
      if (progress.active) void poll();
      return progress;
    };

    const updateLatest = (data) => {
      if (data.error) { latest = null; report(new Error(data.error)); return; }
      latest = data;
      if (!progress.active && !progress.can_install && progress.status !== "succeeded") {
        message = data.skipped ? "已关闭自动检查，可以手动检查更新。"
          : data.update_available ? "发现新版本 " + data.latest + "（当前 " + data.current + "）。"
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

    const start = async () => {
      if (pending || checking || progress.active || progress.status === "succeeded") return;
      setConsent(null);
      if (progress.can_install) {
        await install();
      } else if (latest?.update_available) {
        const version = latest.latest;
        const snapshot = await submit("/api/update/download/start", { method: "POST" }, false);
        if (snapshot?.download_id && snapshot.started && (snapshot.active || snapshot.can_install)) {
          setConsent({ id: snapshot.download_id, version });
          await continueDownload();
        }
      }
      if (progress.active) void poll();
    };

    const cancel = async () => {
      if (pending || progress.installing || !progress.active || progress.status === "cancelling") return;
      setConsent(null);
      pending = true;
      emit();
      try { sync(await request("/api/update/download/cancel", { method: "POST" })); void poll(); }
      catch (err) { report(err); }
      finally { pending = false; emit(); }
    };

    return { check, start, cancel, refresh, updateLatest, sync };
  }

  const planMarkup = '<ol><li>下载校验</li><li>备份题库</li><li>安装并重开</li></ol>';

  function paintPlan(plan, status, installing) {
    if (!plan) return;
    if (!plan.firstElementChild) plan.innerHTML = planMarkup;
    const step = status === "succeeded" ? 3 : status === "launching" ? 2 : installing || status === "ready" ? 1 : 0;
    const running = !["idle", "ready", "failed", "cancelled"].includes(status);
    Array.from(plan.querySelectorAll("li")).forEach((item, index) => {
      item.classList.toggle("is-done", index < step);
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

  const api = { create, renderPlan, renderHandoff };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.QBUpdate = api;
})(typeof window !== "undefined" ? window : globalThis);
