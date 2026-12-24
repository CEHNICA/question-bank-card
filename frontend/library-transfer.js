/* 设置 → 数据备份与迁移：把整库打包带走，或把另一台电脑的题库并进来。
 *
 * 每一句都写给人看：做了什么、动了几样、接下来点哪里。
 * 合并是"只增不减"的：备份里有的加进来，本机有的留着；两边都有答案时两份
 * 解析都留着（题有据的解析本来就是一串版本）。
 */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let host = null, busy = false, chosen = "", pending = null;
  let exportMode = "all", catalogData = null, catalogLoading = false, catalogError = "";
  let selectedPapers = new Set(), selectedFolders = new Set();
  let restoreData = null, restoreLoading = false, restoreError = "";
  let restoreLabelDraft = "", pendingRestore = null, pendingDeleteId = "";
  let upgradeBackupData = null, upgradeBackupLoading = false, upgradeBackupError = "";

  function el(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  async function json(url, options = {}) {
    const response = await fetch(url, { cache: "no-store", ...options });
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    if (!response.ok) throw new Error(body?.error || "这次操作没完成，请重试。");
    return body || {};
  }

  function post(url, payload) {
    return json(url, { method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
      body: JSON.stringify(payload) });
  }

  function postFile(url, file) {
    const form = new FormData();
    form.append("file", file);
    return json(url, { method: "POST", headers: { "X-QB-Request": "1" }, body: form });
  }

  function megabytes(size) {
    if (!Number.isFinite(size)) return "";
    return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
  }

  function moment(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("zh-CN", { hour12: false });
  }

  // 1.26.16：机器时间写成人话 —— "3 天前 · 10 月 23 日 05:28"。
  // 只看得出是哪一天的记录不够，合并记录往往是几天前的事，"几天前"才管用。
  function when(iso, now = new Date()) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    // 按"日历天"算差，不按固定 24 小时。
    // 固定 24 小时会把"昨天 23:00 存的、今天 08:00 看的"算成 0 天，
    // 于是"今天"和"昨天"永远分不开 —— 老师以为今早刚合的，其实是昨晚的事。
    const dayStart = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    const days = Math.round((dayStart(now) - dayStart(date)) / 86400000);
    const stamp = `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    if (days < 0) return `时间对不上（比现在还晚）· ${stamp}`;
    if (days === 0) return `今天 ${stamp}`;
    if (days === 1) return `昨天 ${stamp}`;
    // 跨年时年份必须带上：不然去年 12 月的记录和今年 12 月的长得一模一样，
    // 分不清是去年的旧账还是刚导进来的。多少天前照说，年份另加。
    const year = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()} 年`;
    if (days < 30) return `${days} 天前 · ${year}${stamp}`;
    return `${year}${stamp}`;
  }

  // ---- 本机轻量还原点 -----------------------------------------------

  function applyRestorePayload(body) {
    if (!body || typeof body !== "object") return;
    restoreData = {
      items: Array.isArray(body.items) ? body.items : [],
      max_count: Number(body.max_count) || 3,
      manual_count: Number(body.manual_count) || 0,
      total_size: Number(body.total_size) || 0,
      current_db_size: Number(body.current_db_size) || 0,
    };
  }

  async function loadRestorePoints() {
    if (restoreLoading) return;
    restoreLoading = true;
    restoreError = "";
    renderRestorePoints();
    try {
      const body = await json("/api/backup/restore-points");
      applyRestorePayload(body);
    } catch (error) {
      restoreError = error.message || "本机还原点暂时读不出来。";
    } finally {
      restoreLoading = false;
      renderRestorePoints();
    }
  }

  function renderRestorePoints() {
    const box = $("transferRestorePoints");
    if (!box) return;
    box.replaceChildren();

    const createRow = el("div", "transfer-rp-create");
    const input = el("input", "transfer-rp-input");
    input.type = "text";
    input.maxLength = 40;
    input.placeholder = "备注（可选，如：高三一轮整理前）";
    input.value = restoreLabelDraft;
    input.disabled = busy;
    input.setAttribute("aria-label", "还原点备注");
    input.addEventListener("input", () => {
      restoreLabelDraft = input.value || "";
    });

    const createBtn = el("button", "button button-primary button-small", "创建还原点");
    createBtn.type = "button";
    createBtn.disabled = busy;
    createBtn.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      renderRestorePoints();
      status("restore", "正在创建轻量数据库还原点…", false);
      try {
        const body = await post("/api/backup/restore-points", { label: (restoreLabelDraft || "").trim() });
        restoreLabelDraft = "";
        pendingRestore = null;
        pendingDeleteId = "";
        applyRestorePayload(body);
        renderRestorePreview();
        const pt = body.point || {};
        const cnt = pt.counts || {};
        const prunedNote = body.pruned ? `，已自动清理 ${body.pruned} 个超出上限的旧点` : "";
        status(
          "restore",
          `已创建还原点「${pt.label || "手动还原点"}」：${cnt.papers || 0} 套卷子、${cnt.questions || 0} 道题，${megabytes(pt.size)}${prunedNote}。`,
          false,
        );
      } catch (error) {
        status("restore", error.message, true);
      } finally {
        busy = false;
        renderRestorePoints();
      }
    });
    createRow.append(input, createBtn);
    box.append(createRow);

    const currentMax = restoreData?.max_count || 3;
    const capRow = el("div", "transfer-rp-cap-row");
    capRow.append(el("span", "settings-footnote", "手动还原点上限："));
    [1, 2, 3].forEach((limit) => {
      const btn = el("button", `button button-small transfer-scope-btn${currentMax === limit ? " is-active" : ""}`, `最多 ${limit} 份`);
      btn.type = "button";
      btn.disabled = busy;
      btn.setAttribute("aria-pressed", String(currentMax === limit));
      btn.addEventListener("click", async () => {
        if (busy || currentMax === limit) return;
        busy = true;
        renderRestorePoints();
        status("restore", `正在调整保留上限为最多 ${limit} 份…`, false);
        try {
          const body = await post("/api/backup/restore-points/config", { max_count: limit });
          applyRestorePayload(body);
          pendingDeleteId = "";
          if (pendingRestore && !restoreData.items.some((item) => item.id === pendingRestore.point?.id)) {
            pendingRestore = null;
            renderRestorePreview();
          }
          const prunedNote = body.pruned ? `，已清理 ${body.pruned} 个超出上限的旧点` : "";
          status("restore", `已设为最多保留 ${limit} 份手动还原点${prunedNote}。`, false);
        } catch (error) {
          status("restore", error.message, true);
        } finally {
          busy = false;
          renderRestorePoints();
        }
      });
      capRow.append(btn);
    });
    box.append(capRow);

    if (restoreLoading && !restoreData) {
      box.append(el("p", "settings-footnote", "正在读取本机还原点…"));
      return;
    }
    if (restoreError && !restoreData) {
      const retry = el("button", "button button-small button-quiet", "重新读取");
      retry.type = "button";
      retry.disabled = busy;
      retry.addEventListener("click", () => { void loadRestorePoints(); });
      const errRow = el("div", "transfer-picker-bar");
      errRow.append(el("span", "transfer-status is-error", restoreError), retry);
      box.append(errRow);
      return;
    }

    const items = restoreData?.items || [];
    const totalSize = restoreData?.total_size || 0;
    const dbSize = restoreData?.current_db_size || 0;
    const dbHint = dbSize > 0 ? `（当前数据库约 ${megabytes(dbSize)}）` : "";
    if (!items.length) {
      box.append(el("p", "settings-footnote", `还没有还原点${dbHint}。需要时再手动创建，不会在后台自动写入。`));
      renderRestorePreview();
      return;
    }

    const manualCount = restoreData?.manual_count ?? items.filter((item) => item.kind !== "pre_restore").length;
    const preCount = items.filter((item) => item.kind === "pre_restore").length;
    const preNote = preCount ? `，另含 ${preCount} 份恢复前自动留档` : "";
    box.append(
      el(
        "p",
        "settings-footnote",
        `已保留 ${manualCount} / ${currentMax} 个手动还原点${preNote}，共占 ${megabytes(totalSize)}${dbHint}。超出上限时自动清理最旧的。`,
      ),
    );

    const list = el("div", "transfer-rp-list");
    items.forEach((item) => {
      const row = el("div", "transfer-rp-item");
      const info = el("div", "transfer-rp-info");
      const titleLine = el("div", "transfer-rp-title");
      titleLine.append(el("strong", "", item.label || "手动还原点"));
      if (item.kind === "pre_restore") {
        titleLine.append(el("span", "transfer-rp-badge", "自动留档"));
      }
      const cnt = item.counts || {};
      const metaBits = [
        when(item.created_at) || moment(item.created_at),
        `${cnt.papers || 0} 套卷 · ${cnt.questions || 0} 题 · ${cnt.tags || 0} 标签`,
        megabytes(item.size),
      ].filter(Boolean);
      info.append(titleLine, el("div", "transfer-rp-meta", metaBits.join(" · ")));

      const actions = el("div", "transfer-rp-actions");
      if (pendingDeleteId === item.id) {
        const confirmDel = el("button", "button button-small transfer-btn-danger", "删除此还原点");
        confirmDel.type = "button";
        confirmDel.disabled = busy;
        confirmDel.addEventListener("click", async () => {
          if (busy) return;
          busy = true;
          renderRestorePoints();
          try {
            const body = await post("/api/backup/restore-points/delete", { id: item.id });
            pendingDeleteId = "";
            if (pendingRestore?.point?.id === item.id) {
              pendingRestore = null;
              renderRestorePreview();
            }
            applyRestorePayload(body);
            status("restore", `已删除还原点「${item.label || item.id}」，释放 ${megabytes(body.freed_bytes || 0)}。`, false);
          } catch (error) {
            status("restore", error.message, true);
          } finally {
            busy = false;
            renderRestorePoints();
          }
        });
        const cancelDel = el("button", "button button-quiet button-small", "取消");
        cancelDel.type = "button";
        cancelDel.disabled = busy;
        cancelDel.addEventListener("click", () => {
          pendingDeleteId = "";
          renderRestorePoints();
        });
        actions.append(confirmDel, cancelDel);
      } else {
        const inspectBtn = el("button", "button button-small", "恢复到此点");
        inspectBtn.type = "button";
        inspectBtn.disabled = busy;
        inspectBtn.addEventListener("click", async () => {
          if (busy) return;
          busy = true;
          pendingDeleteId = "";
          renderRestorePoints();
          status("restore", "正在核对还原点完整性与差异…", false);
          try {
            const body = await post("/api/backup/restore-points/inspect", { id: item.id });
            pendingRestore = body;
            renderRestorePreview();
            status("restore", "", false);
          } catch (error) {
            pendingRestore = null;
            renderRestorePreview();
            status("restore", error.message, true);
          } finally {
            busy = false;
            renderRestorePoints();
          }
        });
        const delBtn = el("button", "button button-quiet button-small", "删除");
        delBtn.type = "button";
        delBtn.disabled = busy;
        delBtn.addEventListener("click", () => {
          pendingDeleteId = item.id;
          renderRestorePoints();
        });
        actions.append(inspectBtn, delBtn);
      }

      row.append(info, actions);
      list.append(row);
    });
    box.append(list);
    renderRestorePreview();
  }

  function renderRestorePreview() {
    const box = $("transferRestorePreview");
    if (!box) return;
    box.replaceChildren();
    if (!pendingRestore || !pendingRestore.point) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const pt = pendingRestore.point;
    const cur = pendingRestore.current_counts || {};
    const target = pt.counts || {};
    const compatible = pendingRestore.schema_compatible !== false;

    const card = el("div", "transfer-preview");
    card.append(el("h4", "", "恢复前请核对"));
    const facts = el("ul", "transfer-facts");
    facts.append(
      el(
        "li",
        "",
        `目标还原点：「${pt.label || "手动还原点"}」（${moment(pt.created_at) || when(pt.created_at)}，${megabytes(pt.size)}${pt.app_version ? `，题有据 ${pt.app_version}` : ""}）`,
      ),
    );
    facts.append(
      el(
        "li",
        "",
        `当前题库：${cur.papers || 0} 套卷子、${cur.questions || 0} 道题（已入库 ${cur.publications || 0} 道）、${cur.tags || 0} 个标签`,
      ),
    );
    facts.append(
      el(
        "li",
        "",
        `恢复后变为：${target.papers || 0} 套卷子、${target.questions || 0} 道题（已入库 ${target.publications || 0} 道）、${target.tags || 0} 个标签`,
      ),
    );
    card.append(facts);

    if (!compatible) {
      card.append(
        el(
          "p",
          "transfer-status is-error",
          pendingRestore.incompatible_reason || "这个还原点与当前软件版本不兼容，不能直接回退。",
        ),
      );
    } else {
      card.append(
        el(
          "p",
          "transfer-summary",
          "恢复前会自动为当前题库留 1 份「恢复前自动留档」，若后悔可随时退回。本机原卷文件不会被删除。",
        ),
      );
    }

    const actions = el("div", "transfer-actions");
    if (compatible) {
      const go = el("button", "button button-primary button-small", "恢复这个还原点");
      go.type = "button";
      go.disabled = busy;
      go.addEventListener("click", async () => {
        if (busy || !pendingRestore?.point) return;
        const targetPoint = pendingRestore.point;
        busy = true;
        renderRestorePoints();
        status("restore", "正在保留当前保险档并恢复题库，请不要关掉题有据…", false);
        try {
          const body = await post("/api/backup/restore-points/restore", { id: targetPoint.id });
          pendingRestore = null;
          pendingDeleteId = "";
          applyRestorePayload(body);
          renderRestorePreview();
          const after = body.counts || {};
          status(
            "restore",
            `已恢复到「${targetPoint.label || "手动还原点"}」（当前 ${after.papers || 0} 套卷子、${after.questions || 0} 道题），恢复前状态已自动留档。刷新页面后将显示恢复后的题库。`,
            false,
          );
          if (typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
            window.dispatchEvent(new CustomEvent("tiyouju:library-restored", { detail: body }));
          }
          void loadRecords();
        } catch (error) {
          status("restore", error.message, true);
        } finally {
          busy = false;
          renderRestorePoints();
        }
      });
      actions.append(go);
    }
    const cancel = el("button", "button button-quiet button-small", "先不恢复");
    cancel.type = "button";
    cancel.disabled = busy;
    cancel.addEventListener("click", () => {
      pendingRestore = null;
      renderRestorePreview();
      status("restore", "没有动本机题库。", false);
    });
    actions.append(cancel);
    card.append(actions);
    box.append(card);
  }

  // ---- 更新与迁移自动备份 -------------------------------------------

  function applyUpgradeBackupPayload(body) {
    if (!body || typeof body !== "object") return;
    upgradeBackupData = {
      items: Array.isArray(body.items) ? body.items : [],
      max_keep: Number(body.max_keep) || 2,
      total_size: Number(body.total_size) || 0,
      current_db_size: Number(body.current_db_size) || 0,
    };
  }

  async function loadUpgradeBackups() {
    if (upgradeBackupLoading) return;
    upgradeBackupLoading = true;
    upgradeBackupError = "";
    renderUpgradeBackups();
    try {
      const body = await json("/api/backup/upgrade-backups");
      applyUpgradeBackupPayload(body);
    } catch (error) {
      upgradeBackupError = error.message || "更新与迁移备份暂时读不出来。";
    } finally {
      upgradeBackupLoading = false;
      renderUpgradeBackups();
    }
  }

  function renderUpgradeBackups() {
    const box = $("transferUpgradeBackups");
    if (!box) return;
    box.replaceChildren();
    if (upgradeBackupLoading && !upgradeBackupData) {
      box.append(el("p", "settings-footnote", "正在读取更新与迁移备份…"));
      return;
    }
    if (upgradeBackupError && !upgradeBackupData) {
      const retry = el("button", "button button-small button-quiet", "重新读取");
      retry.type = "button";
      retry.disabled = busy;
      retry.addEventListener("click", () => { void loadUpgradeBackups(); });
      const errRow = el("div", "transfer-picker-bar");
      errRow.append(el("span", "transfer-status is-error", upgradeBackupError), retry);
      box.append(errRow);
      return;
    }
    const items = upgradeBackupData?.items || [];
    const maxKeep = upgradeBackupData?.max_keep || 2;
    const totalSize = upgradeBackupData?.total_size || 0;
    const dbSize = upgradeBackupData?.current_db_size || 0;
    const dbHint = dbSize > 0 ? `（当前数据库约 ${megabytes(dbSize)}）` : "";
    if (!items.length) {
      box.append(
        el(
          "p",
          "settings-footnote",
          `还没有更新或迁移备份。更新、或升级数据库结构前会自动留一份数据库快照${dbHint}。`,
        ),
      );
      return;
    }
    box.append(
      el(
        "p",
        "settings-footnote",
        `已保留 ${items.length} / ${maxKeep} 份更新与迁移备份，共占 ${megabytes(totalSize)}${dbHint}。超出上限时自动清理最旧的。`,
      ),
    );
    const list = el("div", "transfer-rp-list");
    items.forEach((item) => {
      const row = el("div", "transfer-rp-item");
      const info = el("div", "transfer-rp-info");
      const titleLine = el("div", "transfer-rp-title");
      titleLine.append(el("strong", "", item.kind === "update" ? "更新前自动备份" : "迁移前自动备份"));
      const metaBits = [when(item.created_at) || moment(item.created_at), megabytes(item.size)].filter(Boolean);
      info.append(titleLine, el("div", "transfer-rp-meta", metaBits.join(" · ")));
      row.append(info);
      list.append(row);
    });
    box.append(list);
    if (items.length > 1) {
      const cleanRow = el("div", "transfer-picker-bar");
      const cleanBtn = el("button", "button button-small", "清理旧备份（保留最新 1 份）");
      cleanBtn.type = "button";
      cleanBtn.disabled = busy;
      cleanBtn.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        renderUpgradeBackups();
        try {
          const body = await post("/api/backup/upgrade-backups/clean", {});
          applyUpgradeBackupPayload(body);
          const cleaned = Number(body.cleaned) || 0;
          status(
            "auto",
            cleaned > 0
              ? `已清理 ${cleaned} 份旧备份，释放 ${megabytes(body.freed_bytes || 0)}。`
              : "没有需要清理的旧备份。",
            false,
          );
        } catch (error) {
          status("auto", error.message, true);
        } finally {
          busy = false;
          renderUpgradeBackups();
        }
      });
      cleanRow.append(cleanBtn);
      box.append(cleanRow);
    }
  }

  // ---- 导出 --------------------------------------------------------

  async function loadCatalog(force = false) {
    if (catalogLoading) return;
    if (catalogData && !force) return;
    catalogLoading = true;
    catalogError = "";
    renderExport();
    try {
      const body = await json("/api/backup/papers");
      catalogData = {
        papers: Array.isArray(body.papers) ? body.papers : [],
        folders: Array.isArray(body.folders) ? body.folders : [],
      };
      const validPapers = new Set(catalogData.papers.map((item) => String(item.id)));
      selectedPapers = new Set([...selectedPapers].filter((id) => validPapers.has(id)));
      const validFolders = new Set(catalogData.folders.map((item) => String(item.id)));
      selectedFolders = new Set([...selectedFolders].filter((id) => validFolders.has(id)));
    } catch (error) {
      catalogError = error.message || "暂时读不出可导出的资料列表。";
    } finally {
      catalogLoading = false;
      renderExport();
    }
  }

  function renderPickerList(box, items, selectedSet, isFolder) {
    if (catalogLoading) {
      box.append(el("p", "settings-footnote", isFolder ? "正在读取目录文件夹…" : "正在读取可导出的卷子和书…"));
      return;
    }
    if (catalogError) {
      const retry = el("button", "button button-small button-quiet", "重新读取");
      retry.type = "button";
      retry.disabled = busy;
      retry.addEventListener("click", () => { void loadCatalog(true); });
      const errRow = el("div", "transfer-picker-bar");
      errRow.append(el("span", "transfer-status is-error", catalogError), retry);
      box.append(errRow);
      return;
    }
    if (!items.length) {
      box.append(el("p", "settings-footnote", isFolder
        ? "还没有已入库且贴了正式标签的目录文件夹。先给题目贴标签并入库。"
        : "还没有可导出的卷子或书。"));
      return;
    }
    const bar = el("div", "transfer-picker-bar");
    const summary = el("span", "settings-footnote", `已选 ${selectedSet.size} / ${items.length}`);
    const selectAll = el("button", "button button-small button-quiet", "全选");
    selectAll.type = "button";
    selectAll.disabled = busy;
    selectAll.addEventListener("click", () => {
      items.forEach((item) => selectedSet.add(String(item.id)));
      renderExport();
    });
    const clearAll = el("button", "button button-small button-quiet", "清空");
    clearAll.type = "button";
    clearAll.disabled = busy || selectedSet.size === 0;
    clearAll.addEventListener("click", () => {
      selectedSet.clear();
      renderExport();
    });
    const refresh = el("button", "button button-small button-quiet", "刷新列表");
    refresh.type = "button";
    refresh.disabled = busy;
    refresh.addEventListener("click", () => { void loadCatalog(true); });
    bar.append(summary, selectAll, clearAll, refresh);
    box.append(bar);

    const list = el("div", "transfer-paper-list");
    items.forEach((item) => {
      const id = String(item.id);
      const option = el("label", "transfer-paper-option");
      const checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.checked = selectedSet.has(id);
      checkbox.disabled = busy;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedSet.add(id);
        else selectedSet.delete(id);
        renderExport();
      });
      const titleText = isFolder ? (item.path_label || item.name) : (item.title || item.filename);
      const nameSpan = el("span", "transfer-paper-name", titleText);
      const metaText = isFolder
        ? `${item.questions || 0} 道题`
        : (item.publications ? `${item.questions || 0} 道题 · 已入库 ${item.publications} 道` : `${item.questions || 0} 道题`);
      const metaSpan = el("span", "transfer-paper-meta", metaText);
      option.append(checkbox, nameSpan, metaSpan);
      list.append(option);
    });
    box.append(list);
  }

  function renderExport() {
    const box = $("transferExport");
    if (!box) return;
    box.replaceChildren();

    const scopeBar = el("div", "transfer-scope-bar");
    [
      ["all", "全部题库"],
      ["papers", "只选几套卷子或书"],
      ["folders", "只选目录文件夹"],
    ].forEach(([mode, label]) => {
      const btn = el("button", `button button-small transfer-scope-btn${exportMode === mode ? " is-active" : ""}`, label);
      btn.type = "button";
      btn.disabled = busy;
      btn.setAttribute("aria-pressed", String(exportMode === mode));
      btn.addEventListener("click", () => {
        if (exportMode === mode || busy) return;
        exportMode = mode;
        status("export", "", false);
        renderExport();
        if (mode !== "all" && !catalogData && !catalogLoading) {
          void loadCatalog();
        }
      });
      scopeBar.append(btn);
    });
    box.append(scopeBar);

    if (exportMode === "papers") {
      box.append(el("p", "settings-footnote", "只打包选中的卷子或书（含原卷、配图、解析与用到的标签），不带走其他资料和回收站废题，适合传给网友。"));
      if (!catalogData && !catalogLoading && !catalogError) void loadCatalog();
      renderPickerList(box, catalogData?.papers || [], selectedPapers, false);
    } else if (exportMode === "folders") {
      box.append(el("p", "settings-footnote", "按教材目录或自定义标签文件夹打包，只带走该文件夹（含下级子文件夹）里的已入库题目、解析和原卷出处。"));
      if (!catalogData && !catalogLoading && !catalogError) void loadCatalog();
      renderPickerList(box, catalogData?.folders || [], selectedFolders, true);
    }

    const row = el("div", "transfer-actions");
    const pick = el("button", "button button-small", chosen ? "换个文件夹" : "选择文件夹");
    pick.type = "button";
    pick.disabled = busy;
    pick.addEventListener("click", async () => {
      if (busy) return;
      try {
        const body = await post("/api/backup/choose-directory", {});
        if (body.cancelled) return;
        chosen = body.directory || "";
        renderExport();
      } catch (error) { status("export", error.message, true); }
    });
    const run = el("button", "button button-primary button-small", "导出备份");
    run.type = "button";
    run.disabled = busy;
    run.addEventListener("click", async () => {
      if (busy) return;
      if (!chosen) { status("export", "先选一个文件夹，备份会放在那里。", true); return; }
      if (exportMode === "papers" && selectedPapers.size === 0) {
        status("export", "先勾选至少一套要导出的卷子或书。", true);
        return;
      }
      if (exportMode === "folders" && selectedFolders.size === 0) {
        status("export", "先勾选至少一个要导出的目录文件夹。", true);
        return;
      }
      busy = true; renderExport();
      status("export", "正在打包，可能要等一会儿…");
      try {
        const payload = { directory: chosen };
        if (exportMode === "papers") payload.paper_ids = Array.from(selectedPapers);
        else if (exportMode === "folders") payload.tag_ids = Array.from(selectedFolders);
        const body = await post("/api/backup/export", payload);
        if (exportMode === "folders" && Array.isArray(body.folder_names) && body.folder_names.length) {
          const lead = body.folder_names.length === 1
            ? `「${body.folder_names[0]}」`
            : `「${body.folder_names[0]}」等 ${body.folder_names.length} 个文件夹`;
          status("export", `已导出文件夹 ${lead}：${body.papers} 套卷子、${body.questions} 道题，${megabytes(body.size)}（含原卷照片）。文件在 ${body.file}`, false);
        } else if (exportMode === "papers" && Array.isArray(body.paper_names) && body.paper_names.length) {
          const lead = body.paper_names.length === 1
            ? `《${body.paper_names[0]}》`
            : `《${body.paper_names[0]}》等 ${body.papers} 套资料`;
          status("export", `已导出 ${lead}：${body.papers} 套卷子、${body.questions} 道题，${megabytes(body.size)}（含原卷照片）。文件在 ${body.file}`, false);
        } else {
          status("export", `已导出：${body.papers} 套卷子、${body.questions} 道题，${megabytes(body.size)}（含原卷照片）。文件在 ${body.file}`, false);
        }
      } catch (error) { status("export", error.message, true); }
      finally { busy = false; renderExport(); }
    });
    row.append(pick, run);
    box.append(row);
    if (chosen) box.append(el("p", "settings-footnote", `放在：${chosen}`));
  }

  // ---- 合并 --------------------------------------------------------

  function renderMerge() {
    const box = $("transferMerge");
    if (!box) return;
    box.replaceChildren();
    const row = el("div", "transfer-actions");
    const label = el("label", "button button-small", "选择备份包");
    const input = el("input");
    input.type = "file"; input.accept = ".zip,application/zip"; input.hidden = true;
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file || busy) return;
      busy = true; renderMerge();
      status("merge", "正在读这个备份包…");
      try {
        const body = await postFile("/api/backup/inspect", file);
        pending = { file, body };
        renderPreview();
      } catch (error) { status("merge", error.message, true); pending = null; }
      finally { busy = false; renderMerge(); }
    });
    label.append(input);
    row.append(label);
    const hint = el("p", "settings-footnote", "选一个题有据导出的备份包（.zip）。先看会发生什么，确认后才真的合并。");
    box.append(row, hint);
    if (pending) renderPreview();
  }

  function renderPreview() {
    const box = $("transferPreview");
    if (!box) return;
    box.replaceChildren();
    if (!pending) { box.hidden = true; return; }
    box.hidden = false;
    const body = pending.body, report = body.report || {};
    const card = el("div", "transfer-preview");
    card.append(el("h4", "", "这份备份里有什么"));
    const list = el("ul", "transfer-facts");
    list.append(el("li", "", `${body.papers} 套卷子、${body.questions} 道题、${body.tags} 个标签`));
    if (Array.isArray(body.folder_items) && body.folder_items.length) {
      const folderText = body.folder_items.slice(0, 5).map((item) => `「${item.name}」`).join("、")
        + (body.folder_items.length > 5 ? ` 等 ${body.folder_items.length} 个文件夹` : "");
      list.append(el("li", "", `包含文件夹：${folderText}`));
    }
    if (Array.isArray(body.paper_items) && body.paper_items.length) {
      const paperText = body.paper_items.slice(0, 5)
        .map((item) => `《${item.title || item.filename}》（${item.questions || 0} 道题）`)
        .join("、")
        + (body.paper_items.length > 5 ? ` 等 ${body.paper_items.length} 套` : "");
      list.append(el("li", "", `包含：${paperText}`));
    }
    if (body.created_at) list.append(el("li", "", `导出于 ${moment(body.created_at)}${body.machine ? "，" + body.machine : ""}`));
    if (body.app_version) list.append(el("li", "", `题有据 ${body.app_version} 导出的`));
    card.append(list);
    const changes = [];
    if (report["新增卷子"]) changes.push(`新增 ${report["新增卷子"]} 套卷子`);
    if (report["新增题目"]) changes.push(`新增 ${report["新增题目"]} 道题`);
    if (report["补上答案"]) changes.push(`给本机 ${report["补上答案"]} 道题补上答案或解析`);
    if (report["两边都有保留本机"]) changes.push(`${report["两边都有保留本机"]} 道题两边都有，保留本机的`);
    if (report["两版解析都留着"]) changes.push(`${report["两版解析都留着"]} 道题两边都有解析，两个版本都留着`);
    if (report["题号一样内容不同"]) changes.push(`${report["题号一样内容不同"]} 道题题号一样但内容不同，两道都留着`);
    if (report["新增标签"]) changes.push(`新增 ${report["新增标签"]} 个标签`);
    if (report["多贴的标签"]) changes.push(`${report["多贴的标签"]} 道题多贴了标签`);
    card.append(el("p", "transfer-summary", changes.length ? "合并后会：" + changes.join("；") + "。本机原有的题一道不删。" : "这份备份里的东西本机都有了，合并了也不会变。"));
    const notes = report["说明"];
    if (Array.isArray(notes) && notes.length) {
      const list = el("ul", "transfer-facts");
      notes.slice(0, 8).forEach((note) => list.append(el("li", "", note)));
      card.append(list);
    }
    const actions = el("div", "transfer-actions");
    const go = el("button", "button button-primary button-small", "合并进来");
    go.type = "button";
    go.disabled = busy;
    go.addEventListener("click", async () => {
      if (busy || !pending) return;
      busy = true; renderMerge();
      status("merge", "正在合并，请不要关掉题有据…");
      try {
        const body = await postFile("/api/backup/import", pending.file);
        pending = null;
        renderPreview();
        status("merge", mergeReport(body.report), false);
        void loadRecords();
      } catch (error) { status("merge", error.message, true); }
      finally { busy = false; renderMerge(); }
    });
    const cancel = el("button", "button button-quiet button-small", "先不合");
    cancel.type = "button";
    cancel.addEventListener("click", () => { pending = null; renderPreview(); status("merge", "没有动本机题库。", false); });
    actions.append(go, cancel);
    card.append(actions);
    box.append(card);
  }

  function mergeReport(report = {}) {
    const parts = [];
    if (report["新增卷子"]) parts.push(`新增 ${report["新增卷子"]} 套卷子`);
    if (report["新增题目"]) parts.push(`新增 ${report["新增题目"]} 道题`);
    if (report["补上答案"]) parts.push(`给本机 ${report["补上答案"]} 道题补上了答案或解析`);
    if (report["两边都有保留本机"]) parts.push(`${report["两边都有保留本机"]} 道题两边都有，保留了本机的版本`);
    if (report["两版解析都留着"]) parts.push(`${report["两版解析都留着"]} 道题两边都有解析，两个版本都留着`);
    if (report["题号一样内容不同"]) parts.push(`${report["题号一样内容不同"]} 道题题号一样但内容不同，两道都留着了`);
    if (report["新增标签"]) parts.push(`新增 ${report["新增标签"]} 个标签`);
    if (report["多贴的标签"]) parts.push(`${report["多贴的标签"]} 道题多贴了标签`);
    const notes = Array.isArray(report["说明"]) ? report["说明"] : [];
    const head = parts.length ? "合并完成：" + parts.join("；") + "。" : "合并完成：没有需要补的东西，本机题库保持原样。";
    return notes.length ? `${head} ${notes.slice(0, 3).join("；")}` : `${head} 本机原有的题一道没删。`;
  }

  // ---- 导入记录 ----------------------------------------------------

  async function loadRecords() {
    const box = $("transferRecords");
    if (!box) return;
    try {
      const body = await json("/api/backup/records");
      const records = body.records || [];
      box.replaceChildren();
      if (!records.length) {
        box.append(el("p", "settings-footnote", "还没有合并过备份。"));
        return;
      }
      const list = el("ul", "transfer-records");
      records.slice(0, 8).forEach((record) => {
        const item = el("li");
        const bits = [];
        if (record.papers) bits.push(`${record.papers} 套卷子`);
        if (record.questions) bits.push(`${record.questions} 道题`);
        if (record.solutions) bits.push(`${record.solutions} 份解析`);
        if (record.filled) bits.push(`给 ${record.filled} 道题补上答案`);
        if (record.tags) bits.push(`${record.tags} 个标签`);
        const folderNames = Array.isArray(record.folder_names) ? record.folder_names.filter(Boolean) : [];
        const paperNames = Array.isArray(record.paper_names) ? record.paper_names.filter(Boolean) : [];
        const scopeLabel = folderNames.length
          ? folderNames.slice(0, 2).map((n) => `「${n}」`).join("、") + (folderNames.length > 2 ? `等 ${folderNames.length} 个文件夹 ` : " ")
          : (paperNames.length
            ? paperNames.slice(0, 2).map((n) => `《${n}》`).join("、") + (paperNames.length > 2 ? `等 ${paperNames.length} 套 ` : " ")
            : "");
        item.append(el("span", "", `${when(record.created_at)}　并进来 ${scopeLabel}${bits.join("、") || "一些题目"}`));
        list.append(item);
      });
      box.append(list);
      const undo = el("button", "button button-small", "撤销最近一次合并");
      undo.type = "button";
      undo.disabled = busy;
      undo.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        try {
          const body = await post("/api/backup/records", {});
          const removed = body.removed || {};
          const parts = [];
          if (removed.papers) parts.push(`${removed.papers} 套卷子`);
          if (removed.questions) parts.push(`${removed.questions} 道题`);
          if (removed.solutions) parts.push(`${removed.solutions} 份解析`);
          if (removed.filled) parts.push(`把 ${removed.filled} 道题补上的答案还原了`);
          if (removed.tags) parts.push(`${removed.tags} 个标签`);
          status("records", parts.length ? `已撤销：删掉 ${parts.join("、")}。` : "已撤销：这次合并没有留下改动。", false);
          await loadRecords();
        } catch (error) { status("records", error.message, true); }
        finally { busy = false; }
      });
      box.append(undo);
    } catch (error) {
      box.replaceChildren(el("p", "settings-footnote", "导入记录暂时读不出来。"));
    }
  }

  function status(slot, message, isError) {
    const node = $(`transferStatus${slot}`);
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("is-error", Boolean(isError));
  }

  async function mount(target) {
    host = target || host;
    if (!host) return;
    catalogData = null;
    catalogLoading = false;
    catalogError = "";
    restoreData = null;
    restoreLoading = false;
    restoreError = "";
    pendingRestore = null;
    pendingDeleteId = "";
    upgradeBackupData = null;
    upgradeBackupLoading = false;
    upgradeBackupError = "";
    host.replaceChildren();
    // 1.26.16：这一区的引导改由页头统一给（每个区一句），这里不再重复一遍。
    const restoreBox = el("section", "settings-section");
    restoreBox.append(
      el("h3", "", "本机还原点"),
      el(
        "p",
        "settings-footnote",
        "像系统还原点一样，在大改目录、批量操作前手动留一个轻量数据库快照（不复制原卷大图，通常仅几 MB）。防误改，不替代导出到 U 盘的完整备份。",
      ),
    );
    const restoreInner = el("div");
    restoreInner.id = "transferRestorePoints";
    const restorePreview = el("div");
    restorePreview.id = "transferRestorePreview";
    restorePreview.hidden = true;
    const restoreStatus = el("p", "transfer-status");
    restoreStatus.id = "transferStatusrestore";
    restoreBox.append(restoreInner, restorePreview, restoreStatus);

    const upgradeBox = el("section", "settings-section");
    upgradeBox.append(
      el("h3", "", "更新与迁移备份"),
      el(
        "p",
        "settings-footnote",
        "题有据在更新安装前、或升级数据库结构前，会自动留一份题库数据库快照（只含题库数据库，不含原卷图片）。两类备份共用上限，默认最多保留 2 份，超出自动清理最旧的。",
      ),
    );
    const upgradeInner = el("div");
    upgradeInner.id = "transferUpgradeBackups";
    const upgradeStatus = el("p", "transfer-status");
    upgradeStatus.id = "transferStatusauto";
    upgradeBox.append(upgradeInner, upgradeStatus);

    const exportBox = el("section", "settings-section");
    exportBox.append(el("h3", "", "导出备份"), el("p", "settings-footnote", "把整库（含原卷照片）打成一个包，放到你自己选的文件夹里。"));
    const exportInner = el("div");
    exportInner.id = "transferExport";
    const exportStatus = el("p", "transfer-status");
    exportStatus.id = "transferStatusexport";
    exportBox.append(exportInner, exportStatus);

    const mergeBox = el("section", "settings-section");
    mergeBox.append(el("h3", "", "从备份合并"), el("p", "settings-footnote",
      "把另一台电脑（或以前导出的）备份包并进来。备份里有的加进来，本机有的留着；本机原有的题一道不删。"));
    const mergeInner = el("div");
    mergeInner.id = "transferMerge";
    const preview = el("div");
    preview.id = "transferPreview";
    preview.hidden = true;
    const mergeStatus = el("p", "transfer-status");
    mergeStatus.id = "transferStatusmerge";
    mergeBox.append(mergeInner, preview, mergeStatus);

    const recordsBox = el("section", "settings-section");
    recordsBox.append(el("h3", "", "导入记录"), el("p", "settings-footnote", "每次合并都记着，合并错了可以撤销最近一次。"));
    const records = el("div");
    records.id = "transferRecords";
    const recordsStatus = el("p", "transfer-status");
    recordsStatus.id = "transferStatusrecords";
    recordsBox.append(records, recordsStatus);

    host.append(restoreBox, upgradeBox, exportBox, mergeBox, recordsBox);
    renderRestorePoints();
    renderUpgradeBackups();
    renderExport(); renderMerge();
    void loadRestorePoints();
    void loadUpgradeBackups();
    void loadRecords();
  }

  window.LibraryTransfer = {
    mount,
    refresh() {
      void loadRestorePoints();
      void loadUpgradeBackups();
      void loadRecords();
    },
  };
})();
