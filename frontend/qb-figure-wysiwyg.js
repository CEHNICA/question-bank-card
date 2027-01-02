/*
 * Word 级所见即所得题目配图交互引擎（QBFigureWysiwyg）
 *
 * 在任意 QBRender.renderQuestion(...) 渲染出的容器上调用：
 *   const ctrl = QBFigureWysiwyg.attach(container, {
 *     getFigures: () => [...],
 *     getStem: () => "...",
 *     onChange: (nextFigures, meta) => { ... },
 *     disabled: () => false,
 *   });
 *
 * 交互与 Microsoft Word 对齐：
 * 1. 点击任意题目配图即选中，四周显示 6 个缩放手柄（四角 + 左右中点），拖拽等比缩放并实时显示毫米宽（支持磁吸常用宽，按住 Alt 取消磁吸）；
 * 2. 右上角悬浮 Word 风格「布局选项」按钮，点开浮层可切换 6 种排布（整行左/中/右、左上/右上文字环绕、自动）、滑杆/毫米输入、快捷预设、题干段位、同行横排；
 * 3. 按住已选中的题干配图直接拖动，可在题干左/右边缘落点切为左上/右上环绕，或在段落之间落点切换插图段位；
 * 4. 快捷键：Esc 取消选中，[ / ] 或 - / = 微调 ±2mm，0 还原默认大小。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QBFigureWysiwyg = factory();
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const PX_PER_MM = 96 / 25.4;
  const MIN_MM = 5;
  const MAX_MM = 178;
  const SNAP_STOPS = [35, 45, 60, 70, 80, 100, 120, 150, 178];
  const SNAP_TOLERANCE_MM = 1.6;
  const DRAG_THRESHOLD_PX = 7;

  const LAYOUT_PRESETS = [
    { key: "block-left", label: "整行靠左", layout: "block", align: "left", title: "独占一行，图片靠左" },
    { key: "block-center", label: "整行居中", layout: "block", align: "center", title: "独占一行，图片居中" },
    { key: "block-right", label: "整行靠右", layout: "block", align: "right", title: "独占一行，图片靠右" },
    { key: "wrap-left", label: "左上环绕", layout: "left", align: "", title: "图片在左侧，题干文字在右侧环绕（屏幕与 Word/PDF 均支持）" },
    { key: "wrap-right", label: "右上环绕", layout: "right", align: "", title: "图片在右侧，题干文字在左侧环绕（屏幕与 Word/PDF 均支持）" },
    { key: "auto", label: "自动", layout: "auto", align: "", title: "按系统默认规则自动排布" },
  ];

  const SIZE_PRESETS = [
    { label: "小 30%", mm: 53 },
    { label: "中 50%", mm: 89 },
    { label: "大 70%", mm: 125 },
    { label: "满宽", mm: 178 },
    { label: "还原", mm: null },
  ];

  function formatSizeBadge(mm, snapped = false, note = "") {
    const pct = Math.max(1, Math.min(100, Math.round((mm / MAX_MM) * 100)));
    const suffix = note ? ` · ${note}` : (snapped ? " · 吸附" : "");
    return `${mm.toFixed(1)} mm · ${pct}%${suffix}`;
  }

  function clampMm(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.max(MIN_MM, Math.min(MAX_MM, n)) * 10) / 10;
  }

  function snapWidthMm(rawMm, { disableSnap = false, step = 0.5 } = {}) {
    const clamped = Math.max(MIN_MM, Math.min(MAX_MM, Number(rawMm) || MIN_MM));
    if (!disableSnap) {
      for (const stop of SNAP_STOPS) {
        if (Math.abs(clamped - stop) <= SNAP_TOLERANCE_MM) {
          return { mm: stop, snapped: true };
        }
      }
    }
    const stepped = Math.round(clamped / step) * step;
    return { mm: Math.round(Math.max(MIN_MM, Math.min(MAX_MM, stepped)) * 10) / 10, snapped: false };
  }

  function computePaperScale({ availableWidthPx, paperWidthMm = MAX_MM } = {}) {
    const avail = Number(availableWidthPx);
    const paperPx = Math.max(40, Number(paperWidthMm) || MAX_MM) * PX_PER_MM;
    if (!Number.isFinite(avail) || avail <= 0 || avail >= paperPx) return 1;
    return Math.max(0.35, Math.min(1, Math.round((avail / paperPx) * 1000) / 1000));
  }

  function computeResizeMm({ startWidthPx, dx, handle, containerMaxPx = MAX_MM * PX_PER_MM, disableSnap = false }) {
    const sign = (handle === "nw" || handle === "sw" || handle === "w") ? -1 : 1;
    const rawPx = Math.max(MIN_MM * PX_PER_MM, startWidthPx + sign * dx);
    const maxMm = Math.max(MIN_MM, Math.min(MAX_MM, (containerMaxPx || MAX_MM * PX_PER_MM) / PX_PER_MM));
    const rawMm = Math.min(maxMm, rawPx / PX_PER_MM);
    return snapWidthMm(rawMm, { disableSnap });
  }

  function presetKeyFor(figure) {
    const layout = figure?.layout || "auto";
    const align = figure?.align || "";
    if (layout === "left") return "wrap-left";
    if (layout === "right") return "wrap-right";
    if (layout === "block") {
      if (align === "left") return "block-left";
      if (align === "center") return "block-center";
      return "block-right";
    }
    if (align === "left") return "block-left";
    if (align === "center") return "block-center";
    if (align === "right") return "block-right";
    return "auto";
  }

  function cloneFigures(figures) {
    return (Array.isArray(figures) ? figures : []).map((f) => (f && typeof f === "object" ? { ...f } : f));
  }

  function applyLayoutPreset(figures, figIndex, presetKey) {
    const list = cloneFigures(figures);
    const target = list[figIndex];
    if (!target || target.slot !== "stem") return list;
    const preset = LAYOUT_PRESETS.find((item) => item.key === presetKey);
    if (!preset) return list;
    target.layout = preset.layout;
    if (preset.align) target.align = preset.align;
    else delete target.align;
    if (preset.layout === "left" || preset.layout === "right") {
      const oldGroup = typeof target.row_group === "string" ? target.row_group.trim() : "";
      delete target.row_group;
      if (oldGroup) cleanOrphanRowGroup(list, oldGroup);
    }
    return list;
  }

  function cleanOrphanRowGroup(list, tag) {
    if (!tag) return;
    const members = list.filter((f) => f && f.slot === "stem" && String(f.row_group || "").trim() === tag);
    if (members.length < 2) {
      members.forEach((f) => { delete f.row_group; });
    }
  }

  function applyAnchorChange(figures, figIndex, nextAnchor, { clearFloat = false } = {}) {
    const list = cloneFigures(figures);
    const target = list[figIndex];
    if (!target || target.slot !== "stem") return list;
    const cleanNext = String(nextAnchor || "").trim();
    const prevAnchor = String(target.anchor || "").trim();
    const prevGroup = String(target.row_group || "").trim();
    const stemFigs = list.filter((f) => f && f.slot === "stem");
    const moving = prevGroup
      ? stemFigs.filter((f) => String(f.anchor || "").trim() === prevAnchor && String(f.row_group || "").trim() === prevGroup)
      : [target];
    const group = moving.length >= 2 ? moving : [target];
    const movingSet = new Set(group);
    const peersAtDest = stemFigs.filter((f) => !movingSet.has(f) && String(f.anchor || "").trim() === cleanNext);
    const destGroup = peersAtDest.find((f) => String(f.row_group || "").trim())?.row_group?.trim() || "";
    group.forEach((f) => {
      if (cleanNext) {
        f.anchor = cleanNext;
        f.anchor_host = "stem";
      } else {
        delete f.anchor;
        delete f.anchor_host;
      }
      if (clearFloat && (f.layout === "left" || f.layout === "right")) {
        f.layout = "block";
      }
      if (destGroup && f.layout !== "left" && f.layout !== "right") f.row_group = destGroup;
      else if (group.length < 2 && prevGroup) delete f.row_group;
    });
    if (prevGroup && group.length < 2) cleanOrphanRowGroup(list, prevGroup);
    return list;
  }

  function applyLayoutAndAnchor(figures, figIndex, presetKey, nextAnchor) {
    const withLayout = applyLayoutPreset(figures, figIndex, presetKey);
    if (typeof nextAnchor !== "string") return withLayout;
    return applyAnchorChange(withLayout, figIndex, nextAnchor, { clearFloat: false });
  }

  /**
   * 找出题干中每张表格及其紧邻前一段锚点，供「表格左/右侧并排」拖放落点与一键按钮共用。
   * @param {string} stem 题干原文
   * @param {Array<{index: number, anchor: string, preview: string, cut: number}>} choices stemParagraphAnchors 返回列表
   * @param {Function|null} findTablesFn QBRender.findTables
   * @returns {Array<{tableIndex: number, start: number, end: number, beforeAnchor: string, selfAnchor: string, rowCount: number}>}
   */
  function findStemTableTargets(stem, choices, findTablesFn) {
    const source = String(stem ?? "");
    if (!source.trim() || typeof findTablesFn !== "function") return [];
    const tables = findTablesFn(source);
    if (!Array.isArray(tables) || !tables.length) return [];
    const list = Array.isArray(choices) ? choices : [];
    return tables.map((tbl, tableIndex) => {
      let prev = null;
      for (const c of list) {
        if (c && Number.isFinite(c.cut) && c.cut <= tbl.start) prev = c;
      }
      const self = list.find((c) => c && Number.isFinite(c.cut) && c.cut >= tbl.start && c.cut <= tbl.end + 2) || null;
      return {
        tableIndex,
        start: tbl.start,
        end: tbl.end,
        beforeAnchor: prev ? prev.anchor : "",
        selfAnchor: self ? self.anchor : "",
        rowCount: Array.isArray(tbl.rows) ? tbl.rows.length : 0,
      };
    });
  }

  function applyRowGroupToggle(figures, figIndex, enabled) {
    const list = cloneFigures(figures);
    const target = list[figIndex];
    if (!target || target.slot !== "stem") return list;
    const curAnchor = String(target.anchor || "").trim();
    const stemFigs = list.filter((f) => f && f.slot === "stem");
    const peers = stemFigs.filter((f) => String(f.anchor || "").trim() === curAnchor);
    if (enabled) {
      if (peers.length < 2) return list;
      const used = new Set(stemFigs.map((f) => String(f.row_group || "").trim()).filter(Boolean));
      let tag = peers.find((f) => String(f.row_group || "").trim())?.row_group?.trim() || "";
      if (!tag) {
        let n = 1;
        while (used.has(`r${n}`)) n += 1;
        tag = `r${n}`;
      }
      peers.forEach((f) => {
        if (f.layout !== "left" && f.layout !== "right") f.row_group = tag;
      });
    } else {
      const oldTag = String(target.row_group || "").trim();
      delete target.row_group;
      if (oldTag) cleanOrphanRowGroup(list, oldTag);
    }
    return list;
  }

  function applyWidthMm(figures, figIndex, widthMm) {
    const list = cloneFigures(figures);
    const target = list[figIndex];
    if (!target) return list;
    const clean = widthMm === null || widthMm === undefined || widthMm === "" ? null : clampMm(widthMm);
    if (clean !== null) target.width_mm = clean;
    else delete target.width_mm;
    return list;
  }

  function resetFigureDisplay(figures, figIndex) {
    const list = cloneFigures(figures);
    const target = list[figIndex];
    if (!target) return list;
    const oldGroup = String(target.row_group || "").trim();
    delete target.width_mm;
    delete target.align;
    delete target.anchor;
    delete target.anchor_host;
    delete target.row_group;
    target.layout = "auto";
    if (oldGroup) cleanOrphanRowGroup(list, oldGroup);
    return list;
  }

  function buildDisplayPatches(figures) {
    return (Array.isArray(figures) ? figures : []).map((f, index) => {
      const patch = { index };
      patch.width_mm = (f && f.width_mm !== undefined && f.width_mm !== null && f.width_mm !== "") ? Number(f.width_mm) : null;
      if (f && f.slot === "stem") {
        patch.layout = f.layout || "auto";
        patch.align = f.align || "";
        patch.anchor = f.anchor || "";
        if (patch.anchor) patch.anchor_host = f.anchor_host === "analysis" ? "analysis" : "stem";
        patch.row_group = f.row_group || "";
      }
      return patch;
    });
  }

  function computeDropTarget(point, zones) {
    if (!point || !Array.isArray(zones) || !zones.length) return null;
    // 先匹配同排合并与左/右环绕区域（命中矩形内直接返回）
    for (const zone of zones) {
      if ((zone.kind === "same_row" || zone.kind === "wrap") && zone.rect) {
        const r = zone.rect;
        if (point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom) {
          return zone;
        }
      }
    }
    // 再找最近的段落插入线（±42px 内）
    let best = null;
    let bestDist = 42;
    for (const zone of zones) {
      if (zone.kind !== "anchor" || !zone.rect) continue;
      const r = zone.rect;
      if (point.x < r.left - 36 || point.x > r.right + 36) continue;
      const dist = Math.abs(point.y - r.top);
      if (dist < bestDist) {
        bestDist = dist;
        best = zone;
      }
    }
    return best;
  }

  function presetSvg(key) {
    const line = (x1, y, x2) => `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>`;
    const box = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.6" fill="currentColor" opacity=".88"/>`;
    if (key === "block-left") {
      return `<svg viewBox="0 0 34 24" aria-hidden="true">${line(3, 4, 31)}${box(3, 7, 13, 10)}${line(3, 21, 31)}</svg>`;
    }
    if (key === "block-center") {
      return `<svg viewBox="0 0 34 24" aria-hidden="true">${line(3, 4, 31)}${box(10.5, 7, 13, 10)}${line(3, 21, 31)}</svg>`;
    }
    if (key === "block-right") {
      return `<svg viewBox="0 0 34 24" aria-hidden="true">${line(3, 4, 31)}${box(18, 7, 13, 10)}${line(3, 21, 31)}</svg>`;
    }
    if (key === "wrap-left") {
      return `<svg viewBox="0 0 34 24" aria-hidden="true">${box(3, 4, 12, 11)}${line(18, 5, 31)}${line(18, 9.5, 31)}${line(18, 14, 31)}${line(3, 20, 31)}</svg>`;
    }
    if (key === "wrap-right") {
      return `<svg viewBox="0 0 34 24" aria-hidden="true">${box(19, 4, 12, 11)}${line(3, 5, 16)}${line(3, 9.5, 16)}${line(3, 14, 16)}${line(3, 20, 31)}</svg>`;
    }
    return `<svg viewBox="0 0 34 24" aria-hidden="true">${line(3, 4.5, 19)}${line(3, 9, 17)}${box(21, 4, 10, 9)}${line(3, 15, 31)}${line(3, 20, 26)}</svg>`;
  }

  const WORD_TRIGGER_SVG = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M3 4.5h14M3 8h4.5M12.5 8H17M3 11.5h4.5M12.5 11.5H17M3 15.5h14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M7.6 12.2c0-2.4 1.1-4.4 2.4-4.4s2.4 2 2.4 4.4" stroke="#2563eb" stroke-width="1.8" stroke-linecap="round"/>
  </svg>`;

  function attach(container, options = {}) {
    if (!container || typeof container.addEventListener !== "function") {
      return { refresh() {}, select() {}, deselect() {}, destroy() {} };
    }
    const doc = container.ownerDocument || document;
    const win = doc.defaultView || window;
    const getFigures = typeof options.getFigures === "function" ? options.getFigures : () => [];
    const getStem = typeof options.getStem === "function" ? options.getStem : () => "";
    const isDisabled = typeof options.disabled === "function" ? options.disabled : () => false;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const getScale = typeof options.getScale === "function" ? options.getScale : null;
    const stemOnly = Boolean(options.stemOnly);
    const getQuestionContainers = typeof options.getQuestionContainers === "function"
      ? options.getQuestionContainers
      : () => [container];
    const onSelectChange = typeof options.onSelectChange === "function" ? options.onSelectChange : null;
    const hoverPillText = typeof options.hoverPillText === "string" && options.hoverPillText
      ? options.hoverPillText
      : "点击调大小/位置";
    const showQuickBar = Boolean(options.quickBar);

    let selectedIndex = null;
    let popoverOpen = false;
    let popoverEl = null;
    let quickBarEl = null;
    let quickBarMmEl = null;
    let activeResize = null;
    let activeDrag = null;
    let destroyed = false;
    let previewScale = 1;
    const paperWidthMm = Math.max(40, Number(options.paperWidthMm) || MAX_MM);
    const shouldLockPaperWidth = options.lockPaperWidth !== undefined
      ? Boolean(options.lockPaperWidth)
      : Boolean(container.classList?.contains("editor-preview"));

    container.classList.toggle("qb-fig-editable", !isDisabled());
    container.classList.toggle("qb-fig-stem-only", stemOnly);

    function effectiveScale() {
      if (getScale) {
        const s = Number(getScale());
        if (Number.isFinite(s) && s > 0.05) {
          previewScale = s;
          return s;
        }
      }
      return previewScale > 0 ? previewScale : 1;
    }

    function notifySelectChange() {
      if (!destroyed && onSelectChange) {
        onSelectChange({ figIndex: selectedIndex, openMenu: popoverOpen });
      }
    }

    function isEditableFrame(frame) {
      if (!frame || !container.contains(frame) || frame.classList.contains("qb-figure-missing")) return false;
      if (stemOnly) {
        if (frame.dataset?.figSlot && frame.dataset.figSlot !== "stem") return false;
        if (frame.closest?.(".qb-options, .qb-option, .qb-answer")) return false;
      }
      return true;
    }

    function applyLiveWidthToFrame(frame, mm) {
      if (!frame) return;
      frame.classList.add("has-custom-width");
      frame.style.setProperty("--fig-width-mm", `${mm}mm`);
      const img = frame.querySelector("img");
      if (img && (img.style.width || img.style.height)) {
        // NOTE: 组卷分页引擎（exam-layout.js）会在 <img> 上写入行内 px 宽高，优先级高于 CSS 变量；
        // 拖拽缩放和滑杆预览时同步更新行内像素宽高，保证 A4 预览中实时跟手缩放。
        const targetPx = mm * PX_PER_MM;
        const ratio = img.naturalWidth > 0 && img.naturalHeight > 0
          ? img.naturalHeight / img.naturalWidth
          : ((parseFloat(img.style.height) || 0) / Math.max(1, parseFloat(img.style.width) || 1));
        img.style.width = `${targetPx.toFixed(1)}px`;
        if (Number.isFinite(ratio) && ratio > 0) {
          img.style.height = `${Math.max(1, Math.round(targetPx * ratio))}px`;
        } else {
          img.style.height = "auto";
        }
      }
    }

    function syncPaperScale() {
      if (getScale) {
        return effectiveScale();
      }
      if (!shouldLockPaperWidth) {
        previewScale = 1;
        return 1;
      }
      const rect = container.getBoundingClientRect?.();
      const cs = typeof win.getComputedStyle === "function" ? win.getComputedStyle(container) : null;
      const padLeft = Number.parseFloat(cs?.paddingLeft || "0") || 0;
      const padRight = Number.parseFloat(cs?.paddingRight || "0") || 0;
      const avail = rect && rect.width > 0 ? Math.max(0, rect.width - padLeft - padRight) : 0;
      const scale = computePaperScale({ availableWidthPx: avail, paperWidthMm });
      previewScale = scale;
      if (scale < 0.999) {
        // 用固定纸宽 stage + transform: scale() 保持编辑预览与题库/出卷比例一致，绝不靠窄容器压扁配图。
        let stage = null;
        for (const child of Array.from(container.children || [])) {
          if (child.classList?.contains("qb-paper-stage")) {
            stage = child;
            break;
          }
        }
        if (!stage) {
          stage = doc.createElement("div");
          stage.className = "qb-paper-stage";
          while (container.firstChild) stage.append(container.firstChild);
          container.append(stage);
        }
        container.classList?.add("has-paper-scale");
        container.style?.setProperty("--qb-paper-width-mm", `${paperWidthMm}mm`);
        container.style?.setProperty("--qb-preview-scale", String(scale));
        const rawH = stage.scrollHeight || stage.offsetHeight || 0;
        if (rawH > 0) {
          stage.style.marginBottom = `${Math.round(rawH * (scale - 1))}px`;
        }
      } else {
        container.classList?.remove("has-paper-scale");
        container.style?.removeProperty("--qb-preview-scale");
      }
      return scale;
    }

    function portalHost() {
      return container.closest?.("dialog") || doc.body;
    }

    function figureNode(index) {
      if (!Number.isInteger(index)) return null;
      return container.querySelector(`.qb-figure[data-fig-index="${index}"]`);
    }

    function currentWidthMmOf(frame, fig) {
      if (fig && Number.isFinite(Number(fig.width_mm)) && Number(fig.width_mm) >= MIN_MM) {
        return Math.round(Number(fig.width_mm) * 10) / 10;
      }
      const img = frame?.querySelector("img");
      const rect = img?.getBoundingClientRect?.();
      const scale = effectiveScale();
      if (rect && rect.width > 0) return clampMm((rect.width / scale) / PX_PER_MM) || 60;
      if (img && img.naturalWidth > 0) return clampMm(img.naturalWidth * 25.4 / 150) || 60;
      return 60;
    }

    function clearChrome(frame) {
      if (!frame) return;
      frame.classList.remove("qb-fig-selected", "qb-fig-resizing", "qb-fig-dragging");
      frame.querySelectorAll(".qb-fig-handle, .qb-fig-layout-trigger, .qb-fig-size-badge, .qb-fig-row-pill").forEach((el) => el.remove());
    }

    function closePopover(silent = false) {
      const wasOpen = popoverOpen;
      popoverOpen = false;
      if (popoverEl) {
        popoverEl.remove();
        popoverEl = null;
      }
      const trigger = figureNode(selectedIndex)?.querySelector(".qb-fig-layout-trigger");
      if (trigger) trigger.setAttribute("aria-expanded", "false");
      if (!silent && wasOpen) notifySelectChange();
    }

    function closeQuickBar() {
      if (quickBarEl) {
        quickBarEl.remove();
        quickBarEl = null;
      }
      quickBarMmEl = null;
    }

    function positionQuickBar(frame) {
      if (!quickBarEl || !frame?.isConnected || typeof frame.getBoundingClientRect !== "function") return;
      const rect = frame.getBoundingClientRect();
      const vw = win.innerWidth || 1280;
      const vh = win.innerHeight || 800;
      const barW = quickBarEl.offsetWidth || 360;
      const barH = quickBarEl.offsetHeight || 34;
      let left = rect.left + (rect.width - barW) / 2;
      left = Math.max(10, Math.min(vw - barW - 10, left));
      let top = rect.top - barH - 10;
      if (top < 8) top = rect.bottom + 10;
      if (top + barH > vh - 8) top = Math.max(8, vh - barH - 8);
      quickBarEl.style.left = `${Math.round(left)}px`;
      quickBarEl.style.top = `${Math.round(top)}px`;
    }

    function renderQuickBar(frame, figIndex) {
      closeQuickBar();
      if (!showQuickBar || !frame || !portalHost()?.append) return;
      const figures = getFigures();
      const fig = figures[figIndex];
      if (!fig || fig.slot !== "stem") return;
      const bar = doc.createElement("div");
      bar.className = "qb-fig-quickbar no-print";
      bar.setAttribute("role", "toolbar");
      bar.setAttribute("aria-label", "配图快捷排版");
      bar.addEventListener("pointerdown", (e) => e.stopPropagation());
      bar.addEventListener("click", (e) => e.stopPropagation());

      const curMm = currentWidthMmOf(frame, fig);
      const mmPill = doc.createElement("span");
      mmPill.className = "qb-fig-qbar-mm";
      mmPill.textContent = `${Math.round(curMm)} mm`;
      mmPill.title = "当前纸面宽度（可拖四角或按 [ / ] 调整）";
      quickBarMmEl = mmPill;
      bar.append(mmPill);

      const addSep = () => {
        const sep = doc.createElement("span");
        sep.className = "qb-fig-qbar-sep";
        sep.setAttribute("aria-hidden", "true");
        bar.append(sep);
      };
      const addBtn = ({ label, title, active = false, accent = false, onClick }) => {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = `qb-fig-qbar-btn${active ? " is-active" : ""}${accent ? " is-accent" : ""}`;
        btn.textContent = label;
        btn.title = title || label;
        btn.setAttribute("aria-pressed", String(Boolean(active)));
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          onClick();
        });
        bar.append(btn);
        return btn;
      };

      const activeKey = presetKeyFor(fig);
      addSep();
      [
        { key: "block-left", label: "靠左", title: "独占一行并靠左" },
        { key: "block-center", label: "居中", title: "独占一行并居中" },
        { key: "block-right", label: "靠右", title: "独占一行并靠右" },
      ].forEach((p) => {
        addBtn({
          label: p.label,
          title: p.title,
          active: activeKey === p.key,
          onClick: () => {
            const next = applyLayoutPreset(getFigures(), figIndex, p.key);
            emitChange(next, { type: "layout", figIndex, preset: p.key });
          },
        });
      });

      addSep();
      [
        { key: "wrap-left", label: "左环绕", title: "配图在左侧，文字在右侧环绕（预览/PDF/Word一致）" },
        { key: "wrap-right", label: "右环绕", title: "配图在右侧，文字在左侧环绕（预览/PDF/Word一致）" },
      ].forEach((p) => {
        addBtn({
          label: p.label,
          title: p.title,
          active: activeKey === p.key,
          onClick: () => {
            const next = applyLayoutPreset(getFigures(), figIndex, p.key);
            emitChange(next, { type: "layout", figIndex, preset: p.key });
          },
        });
      });

      const choices = typeof win.QBRender?.stemParagraphAnchors === "function"
        ? win.QBRender.stemParagraphAnchors(getStem())
        : [];
      const tableTargets = findStemTableTargets(getStem(), choices, win.QBRender?.findTables);
      const curAnchor = String(fig.anchor || "").trim();
      if (tableTargets.length) {
        const target = tableTargets[0];
        addSep();
        addBtn({
          label: "表右并排",
          title: "放到表格右侧与表格同一行（预览/PDF/Word一致）",
          active: fig.layout === "right" && curAnchor === target.beforeAnchor,
          accent: true,
          onClick: () => {
            const next = applyLayoutAndAnchor(getFigures(), figIndex, "wrap-right", target.beforeAnchor);
            emitChange(next, { type: "layout", figIndex, preset: "wrap-right", anchor: target.beforeAnchor });
          },
        });
        addBtn({
          label: "表左并排",
          title: "放到表格左侧与表格同一行（预览/PDF/Word一致）",
          active: fig.layout === "left" && curAnchor === target.beforeAnchor,
          accent: true,
          onClick: () => {
            const next = applyLayoutAndAnchor(getFigures(), figIndex, "wrap-left", target.beforeAnchor);
            emitChange(next, { type: "layout", figIndex, preset: "wrap-left", anchor: target.beforeAnchor });
          },
        });
      }

      const stemFigs = figures.filter((f) => f && f.slot === "stem");
      if (stemFigs.length >= 2) {
        const curGroup = String(fig.row_group || "").trim();
        const grouped = Boolean(curGroup) && stemFigs.some((f) => f !== fig && String(f.row_group || "").trim() === curGroup);
        addSep();
        addBtn({
          label: grouped ? "⇄ 同行中" : "⇄ 合并同行",
          title: grouped ? "当前为多图同行并排（点击拆回自然排布）" : "将本题多张配图合并到同一行横排（预览/PDF/Word一致）",
          active: grouped,
          accent: true,
          onClick: () => {
            if (!grouped) {
              emitChange(getFigures(), { type: "same_row_merge", figIndex, anchor: curAnchor, enabled: true });
            } else {
              const next = applyRowGroupToggle(getFigures(), figIndex, false);
              emitChange(next, { type: "row_group", figIndex, enabled: false });
            }
          },
        });
      }

      addSep();
      addBtn({
        label: "更多…",
        title: "打开完整布局选项（段位、滑杆、预设）",
        active: popoverOpen,
        onClick: () => {
          if (popoverOpen) closePopover();
          else renderPopover(frame, figIndex);
        },
      });
      addBtn({
        label: "还原",
        title: "还原这张配图的默认大小与位置",
        onClick: () => {
          const next = resetFigureDisplay(getFigures(), figIndex);
          emitChange(next, { type: "reset", figIndex });
        },
      });

      quickBarEl = bar;
      portalHost().append(bar);
      positionQuickBar(frame);
    }

    function deselect(silent = false) {
      const hadSelection = selectedIndex !== null || popoverOpen;
      closePopover(true);
      closeQuickBar();
      if (selectedIndex !== null) {
        clearChrome(figureNode(selectedIndex));
        selectedIndex = null;
      }
      if (!silent && hadSelection) notifySelectChange();
    }

    function decorateHoverPills() {
      if (isDisabled()) return;
      container.querySelectorAll(".qb-figure[data-fig-index]").forEach((frame) => {
        if (!isEditableFrame(frame)) return;
        const img = frame.querySelector("img");
        if (img) img.draggable = false;
        if (!frame.querySelector(".qb-fig-hover-pill")) {
          const pill = doc.createElement("span");
          pill.className = "qb-fig-hover-pill no-print";
          pill.textContent = hoverPillText;
          frame.append(pill);
        }
      });
    }

    function positionPopover(anchorEl) {
      if (!popoverEl || !anchorEl?.isConnected) return;
      const rect = anchorEl.getBoundingClientRect();
      const vw = win.innerWidth || 1280;
      const vh = win.innerHeight || 800;
      const popW = popoverEl.offsetWidth || 292;
      const popH = popoverEl.offsetHeight || 340;
      let left = rect.right + 8;
      if (left + popW > vw - 10) left = Math.max(8, rect.left - popW - 8);
      if (left + popW > vw - 10) left = Math.max(8, vw - popW - 10);
      let top = rect.top;
      if (top + popH > vh - 10) top = Math.max(10, vh - popH - 10);
      popoverEl.style.left = `${Math.round(left)}px`;
      popoverEl.style.top = `${Math.round(top)}px`;
    }

    function emitChange(nextFigures, meta) {
      const patches = buildDisplayPatches(nextFigures);
      onChange(nextFigures, { ...meta, patches });
    }

    function renderPopover(frame, figIndex) {
      closePopover(true);
      const figures = getFigures();
      const fig = figures[figIndex];
      if (!fig) return;
      popoverOpen = true;
      const isStem = fig.slot === "stem";
      const pop = doc.createElement("div");
      pop.className = "qb-fig-popover no-print";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", "配图布局与大小选项");
      pop.addEventListener("pointerdown", (e) => e.stopPropagation());
      pop.addEventListener("click", (e) => e.stopPropagation());

      const head = doc.createElement("div");
      head.className = "qb-fig-popover-head";
      const stemOrdinal = isStem
        ? figures.slice(0, figIndex + 1).filter((f) => f && f.slot === "stem").length
        : 0;
      const title = doc.createElement("span");
      title.className = "qb-fig-popover-title";
      title.textContent = isStem ? `题干配图 ${stemOrdinal} · 布局选项` : `选项 ${fig.slot} 配图 · 大小`;
      const actions = doc.createElement("div");
      actions.className = "qb-fig-popover-actions";
      const resetAll = doc.createElement("button");
      resetAll.type = "button";
      resetAll.className = "qb-fig-popover-reset";
      resetAll.textContent = "还原默认";
      resetAll.addEventListener("click", () => {
        const next = resetFigureDisplay(getFigures(), figIndex);
        emitChange(next, { type: "reset", figIndex });
      });
      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "qb-fig-popover-close";
      closeBtn.setAttribute("aria-label", "关闭");
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", () => closePopover());
      actions.append(resetAll, closeBtn);
      head.append(title, actions);
      pop.append(head);

      // 1. 排布与位置（仅题干配图）
      if (isStem) {
        const sec = doc.createElement("div");
        sec.className = "qb-fig-section";
        const lbl = doc.createElement("div");
        lbl.className = "qb-fig-section-label";
        lbl.textContent = "环绕与对齐";
        const grid = doc.createElement("div");
        grid.className = "qb-fig-layout-grid";
        const activeKey = presetKeyFor(fig);
        LAYOUT_PRESETS.forEach((preset) => {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "qb-fig-layout-btn";
          btn.dataset.preset = preset.key;
          btn.title = preset.title;
          btn.setAttribute("aria-pressed", String(preset.key === activeKey));
          btn.innerHTML = `${presetSvg(preset.key)}<span>${preset.label}</span>`;
          btn.addEventListener("click", () => {
            const next = applyLayoutPreset(getFigures(), figIndex, preset.key);
            emitChange(next, { type: "layout", figIndex, preset: preset.key });
          });
          grid.append(btn);
        });
        sec.append(lbl, grid);
        pop.append(sec);
      }

      // 2. 大小（毫米）
      {
        const sec = doc.createElement("div");
        sec.className = "qb-fig-section";
        const curMm = currentWidthMmOf(frame, fig);
        const hasCustom = fig.width_mm !== undefined && fig.width_mm !== null && fig.width_mm !== "";
        const lbl = doc.createElement("div");
        lbl.className = "qb-fig-section-label";
        lbl.innerHTML = `<span>纸面宽度</span><span style="font-weight:400;color:#64748b">${hasCustom ? "自定义" : "自动尺寸"}</span>`;
        const row = doc.createElement("div");
        row.className = "qb-fig-size-row";
        const slider = doc.createElement("input");
        slider.type = "range";
        slider.min = String(MIN_MM);
        slider.max = String(MAX_MM);
        slider.step = "1";
        slider.value = String(Math.round(curMm));
        slider.setAttribute("aria-label", "配图纸面宽度滑杆");
        const numInput = doc.createElement("input");
        numInput.type = "number";
        numInput.min = String(MIN_MM);
        numInput.max = String(MAX_MM);
        numInput.step = "0.5";
        numInput.value = String(curMm);
        numInput.setAttribute("aria-label", "配图纸面宽度（毫米）");
        const unit = doc.createElement("span");
        unit.className = "qb-fig-size-unit";
        unit.textContent = "mm";

        const previewWidthLive = (mm) => {
          const liveFrame = figureNode(figIndex);
          if (!liveFrame) return;
          applyLiveWidthToFrame(liveFrame, mm);
        };
        slider.addEventListener("input", () => {
          const v = clampMm(slider.value);
          if (v === null) return;
          numInput.value = String(v);
          previewWidthLive(v);
        });
        slider.addEventListener("change", () => {
          const v = clampMm(slider.value);
          if (v === null) return;
          emitChange(applyWidthMm(getFigures(), figIndex, v), { type: "resize", figIndex, width_mm: v });
        });
        numInput.addEventListener("change", () => {
          const raw = numInput.value.trim();
          const v = raw === "" ? null : clampMm(raw);
          if (v !== null) slider.value = String(Math.round(v));
          emitChange(applyWidthMm(getFigures(), figIndex, v), { type: "resize", figIndex, width_mm: v });
        });
        row.append(slider, numInput, unit);

        const presets = doc.createElement("div");
        presets.className = "qb-fig-presets";
        SIZE_PRESETS.forEach((p) => {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "qb-fig-preset";
          if (p.mm !== null && hasCustom && Math.abs(Number(fig.width_mm) - p.mm) < 0.6) {
            btn.classList.add("is-active");
          }
          btn.textContent = p.label;
          btn.addEventListener("click", () => {
            emitChange(applyWidthMm(getFigures(), figIndex, p.mm), { type: "resize", figIndex, width_mm: p.mm });
          });
          presets.append(btn);
        });
        sec.append(lbl, row, presets);
        pop.append(sec);
      }

      // 3. 插图段位 + 同行横排（仅题干配图）
      if (isStem) {
        const sec = doc.createElement("div");
        sec.className = "qb-fig-section";
        const lbl = doc.createElement("div");
        lbl.className = "qb-fig-section-label";
        lbl.textContent = "插图段位与多图";
        const choices = typeof win.QBRender?.stemParagraphAnchors === "function"
          ? win.QBRender.stemParagraphAnchors(getStem())
          : [];
        const curAnchor = String(fig.anchor || "").trim();
        const select = doc.createElement("select");
        select.className = "qb-fig-anchor-select";
        select.setAttribute("aria-label", "插图段位");
        const tailOpt = doc.createElement("option");
        tailOpt.value = "";
        tailOpt.textContent = "题干末尾（或首段环绕）";
        select.append(tailOpt);
        let found = !curAnchor;
        choices.forEach((c) => {
          const opt = doc.createElement("option");
          opt.value = c.anchor;
          opt.textContent = `第 ${c.index + 1} 段后：${c.preview}`;
          if (c.anchor === curAnchor) found = true;
          select.append(opt);
        });
        if (curAnchor && !found) {
          const custom = doc.createElement("option");
          custom.value = curAnchor;
          const readable = typeof win.QBRender?.readableStemPreview === "function"
            ? win.QBRender.readableStemPreview(curAnchor)
            : curAnchor;
          const shown = readable || curAnchor;
          custom.textContent = `当前位置：${shown.length > 18 ? `…${shown.slice(-18)}` : shown}`;
          select.append(custom);
        }
        select.value = curAnchor;
        select.addEventListener("change", () => {
          const next = applyAnchorChange(getFigures(), figIndex, select.value);
          emitChange(next, { type: "anchor", figIndex, anchor: select.value });
        });
        sec.append(lbl, select);

        const tableTargets = findStemTableTargets(getStem(), choices, win.QBRender?.findTables);
        if (tableTargets.length) {
          const target = tableTargets[0];
          const tableQuick = doc.createElement("div");
          tableQuick.className = "qb-fig-table-quick";
          [
            { preset: "wrap-left", layout: "left", label: "表格左侧并排" },
            { preset: "wrap-right", layout: "right", label: "表格右侧并排" },
          ].forEach((opt) => {
            const btn = doc.createElement("button");
            btn.type = "button";
            btn.className = "qb-fig-preset qb-fig-table-btn";
            const active = fig.layout === opt.layout && curAnchor === target.beforeAnchor;
            if (active) btn.classList.add("is-active");
            btn.setAttribute("aria-pressed", String(active));
            btn.textContent = opt.label;
            btn.title = `将配图放到表格${opt.layout === "left" ? "左" : "右"}侧，与表格同一行排布`;
            btn.addEventListener("click", () => {
              const next = applyLayoutAndAnchor(getFigures(), figIndex, opt.preset, target.beforeAnchor);
              emitChange(next, { type: "layout", figIndex, preset: opt.preset, anchor: target.beforeAnchor });
            });
            tableQuick.append(btn);
          });
          sec.append(tableQuick);
        }

        const stemFigs = figures.filter((f) => f && f.slot === "stem");
        const peers = stemFigs.filter((f) => String(f.anchor || "").trim() === curAnchor);
        if (stemFigs.length >= 2) {
          const curGroup = String(fig.row_group || "").trim();
          const grouped = Boolean(curGroup) && peers.some((f) => f !== fig && String(f.row_group || "").trim() === curGroup);
          const lockedByFloat = fig.layout === "left" || fig.layout === "right";
          const rowLbl = doc.createElement("label");
          rowLbl.className = `qb-fig-row-toggle${lockedByFloat ? " is-disabled" : ""}`;
          if (lockedByFloat) rowLbl.title = "左右环绕时不支持同行横排，请先切为整行";
          const check = doc.createElement("input");
          check.type = "checkbox";
          check.checked = grouped;
          check.disabled = lockedByFloat;
          check.addEventListener("change", () => {
            if (check.checked && peers.length < 2) {
              emitChange(getFigures(), { type: "same_row_merge", figIndex, anchor: curAnchor, enabled: true });
            } else {
              const next = applyRowGroupToggle(getFigures(), figIndex, check.checked);
              emitChange(next, { type: "row_group", figIndex, enabled: check.checked });
            }
          });
          rowLbl.append(check, doc.createTextNode(peers.length >= 2 ? "同位置多图同行横排并底对齐" : "把本题多张配图合并到同行横排"));
          sec.append(rowLbl);
        }

        const tip = doc.createElement("p");
        tip.className = "qb-fig-tip";
        tip.textContent = tableTargets.length
          ? "拖拽四角可自由缩放；按住图片拖到表格旁、左/右边缘或段落间可直接换位。"
          : "拖拽四角可自由缩放；按住图片拖到左/右边缘或段落间可直接换位。";
        sec.append(tip);
        pop.append(sec);
      }

      popoverEl = pop;
      portalHost().append(pop);
      const trigger = frame.querySelector(".qb-fig-layout-trigger") || frame;
      trigger.setAttribute("aria-expanded", "true");
      positionPopover(trigger);
      notifySelectChange();
    }

    function mountChrome(frame, figIndex) {
      clearChrome(frame);
      frame.classList.add("qb-fig-selected");
      ["nw", "ne", "sw", "se", "w", "e"].forEach((dir) => {
        const handle = doc.createElement("span");
        handle.className = "qb-fig-handle no-print";
        handle.dataset.handle = dir;
        handle.setAttribute("role", "slider");
        handle.setAttribute("aria-label", "拖拽调整配图大小");
        handle.addEventListener("pointerdown", (event) => startResize(event, frame, figIndex, dir));
        frame.append(handle);
      });

      const trigger = doc.createElement("button");
      trigger.type = "button";
      trigger.className = "qb-fig-layout-trigger no-print";
      trigger.title = "布局选项（环绕、对齐、大小与段位）";
      trigger.setAttribute("aria-label", "布局选项");
      trigger.setAttribute("aria-expanded", String(popoverOpen));
      trigger.innerHTML = WORD_TRIGGER_SVG;
      const frameRect = frame.getBoundingClientRect?.();
      const vw = win.innerWidth || 1280;
      if (frameRect && frameRect.right + 44 > vw) trigger.classList.add("is-inside");
      trigger.addEventListener("pointerdown", (e) => e.stopPropagation());
      trigger.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (popoverOpen) closePopover();
        else renderPopover(frame, figIndex);
      });
      frame.append(trigger);

      // 显式「并排 / 上下」结构开关：同位置多张题干配图直接可见，尺寸归尺寸、结构归结构。
      const allFigs = getFigures();
      const fig = allFigs[figIndex];
      if (fig && fig.slot === "stem" && fig.layout !== "left" && fig.layout !== "right") {
        const curAnchor = String(fig.anchor || "").trim();
        const peers = allFigs.filter((f) => f && f.slot === "stem" && String(f.anchor || "").trim() === curAnchor);
        if (peers.length >= 2) {
          const curGroup = String(fig.row_group || "").trim();
          const grouped = Boolean(curGroup) && peers.some((f) => f !== fig && String(f.row_group || "").trim() === curGroup);
          const rowPill = doc.createElement("button");
          rowPill.type = "button";
          rowPill.className = "qb-fig-row-pill no-print";
          rowPill.dataset.rowToggle = "1";
          rowPill.setAttribute("aria-pressed", String(grouped));
          rowPill.title = grouped ? "当前：同行并排（点击改为上下排列）" : "当前：上下排列（点击合并为同行并排）";
          rowPill.textContent = grouped ? "⇄ 并排中" : "⇅ 上下排";
          rowPill.addEventListener("pointerdown", (e) => e.stopPropagation());
          rowPill.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const next = applyRowGroupToggle(getFigures(), figIndex, !grouped);
            emitChange(next, { type: "row_group", figIndex, enabled: !grouped });
          });
          frame.append(rowPill);
        }
      }
    }

    function select(figIndex, { openMenu = false } = {}) {
      if (isDisabled()) return;
      const frame = figureNode(figIndex);
      if (!isEditableFrame(frame)) {
        deselect();
        return;
      }
      if (selectedIndex !== null && selectedIndex !== figIndex) {
        clearChrome(figureNode(selectedIndex));
      }
      selectedIndex = figIndex;
      mountChrome(frame, figIndex);
      renderQuickBar(frame, figIndex);
      if (openMenu) renderPopover(frame, figIndex);
      else notifySelectChange();
    }

    function startResize(event, frame, figIndex, handle) {
      if (event.button !== 0 || isDisabled()) return;
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      const img = frame.querySelector("img");
      if (!img) return;
      const imgRect = img.getBoundingClientRect();
      const scale = effectiveScale();
      const startWidthPx = Math.max(MIN_MM * PX_PER_MM, (imgRect.width || 120) / scale);
      const containerMaxPx = paperWidthMm * PX_PER_MM;
      const isPrintFloat = frame.classList.contains("is-print-float");
      const maxWrapMm = Math.min(paperWidthMm * 0.58, Math.max(20, paperWidthMm - 40));
      const origHasCustomWidth = frame.classList.contains("has-custom-width");
      const origVarWidth = frame.style.getPropertyValue("--fig-width-mm");
      const origImgWidth = img.style.width;
      const origImgHeight = img.style.height;

      frame.classList.add("qb-fig-resizing");
      const handleEl = event.currentTarget;
      handleEl.classList.add("is-active");
      const badge = doc.createElement("span");
      badge.className = "qb-fig-size-badge no-print";
      const initMm = clampMm(startWidthPx / PX_PER_MM) || 60;
      badge.textContent = formatSizeBadge(initMm, false);
      frame.append(badge);

      activeResize = {
        figIndex,
        handle,
        startX: event.clientX,
        startWidthPx,
        containerMaxPx,
        scale,
        lastMm: initMm,
        moved: false,
      };
      try { handleEl.setPointerCapture(event.pointerId); } catch {}

      const onMove = (ev) => {
        if (!activeResize) return;
        const dx = (ev.clientX - activeResize.startX) / (activeResize.scale || 1);
        if (Math.abs(dx) > 1.5) activeResize.moved = true;
        const { mm, snapped } = computeResizeMm({
          startWidthPx: activeResize.startWidthPx,
          dx,
          handle: activeResize.handle,
          containerMaxPx: activeResize.containerMaxPx,
          disableSnap: ev.altKey,
        });
        activeResize.lastMm = mm;
        applyLiveWidthToFrame(frame, mm);
        if (quickBarMmEl) quickBarMmEl.textContent = `${mm.toFixed(1)} mm`;
        positionQuickBar(frame);
        const note = isPrintFloat && mm > maxWrapMm + 0.1 ? "超宽将转为整行" : "";
        badge.textContent = formatSizeBadge(mm, snapped, note);
        badge.classList.toggle("is-snapped", snapped && !note);
      };

      const finish = (ev, cancelled = false) => {
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onUp);
        win.removeEventListener("pointercancel", onCancel);
        try { handleEl.releasePointerCapture(ev.pointerId); } catch {}
        frame.classList.remove("qb-fig-resizing");
        handleEl.classList.remove("is-active");
        badge.remove();
        const state = activeResize;
        activeResize = null;
        if (!state || cancelled || !state.moved) {
          frame.classList.toggle("has-custom-width", origHasCustomWidth);
          if (origVarWidth) frame.style.setProperty("--fig-width-mm", origVarWidth);
          else frame.style.removeProperty("--fig-width-mm");
          img.style.width = origImgWidth;
          img.style.height = origImgHeight;
          return;
        }
        const next = applyWidthMm(getFigures(), state.figIndex, state.lastMm);
        emitChange(next, { type: "resize", figIndex: state.figIndex, width_mm: state.lastMm });
      };
      const onUp = (ev) => finish(ev, false);
      const onCancel = (ev) => finish(ev, true);
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onUp);
      win.addEventListener("pointercancel", onCancel);
    }

    function buildDropZones(draggedFigIndex) {
      const zones = [];
      const hosts = Array.from(new Set(getQuestionContainers().filter((el) => el && el.isConnected !== false)));
      const stems = [];
      hosts.forEach((host) => {
        host.querySelectorAll(".qb-stem").forEach((s) => stems.push(s));
      });
      if (!stems.length) return zones;

      // 多图题：拖动一张配图靠近另一张题干配图时，直接提供「与图 N 同行并排」落点。
      const allFigs = getFigures();
      const seenOther = new Set();
      let stemOrdCounter = 0;
      const figOrdinalByIndex = new Map();
      allFigs.forEach((f, i) => {
        if (f && f.slot === "stem") {
          stemOrdCounter += 1;
          figOrdinalByIndex.set(i, stemOrdCounter);
        }
      });
      if (stemOrdCounter >= 2) {
        hosts.forEach((host) => {
          host.querySelectorAll('.qb-figure[data-fig-index][data-fig-slot="stem"]').forEach((otherFrame) => {
            const otherIdx = Number(otherFrame.dataset.figIndex);
            if (!Number.isInteger(otherIdx) || otherIdx === draggedFigIndex || seenOther.has(otherIdx)) return;
            seenOther.add(otherIdx);
            const r = otherFrame.getBoundingClientRect();
            if (!r || r.width < 12 || r.height < 12) return;
            const otherFig = allFigs[otherIdx];
            const ord = figOrdinalByIndex.get(otherIdx) || 1;
            zones.push({
              kind: "same_row",
              targetFigIndex: otherIdx,
              targetAnchor: String(otherFig?.anchor || "").trim(),
              label: `与图 ${ord} 同行并排`,
              rect: { left: r.left - 8, top: r.top - 4, right: r.right + 8, bottom: r.bottom + 4 },
            });
          });
        });
      }

      const choices = typeof win.QBRender?.stemParagraphAnchors === "function"
        ? win.QBRender.stemParagraphAnchors(getStem())
        : [];
      const tableTargets = findStemTableTargets(getStem(), choices, win.QBRender?.findTables);

      // 收集题干中所有真实表格容器（跨页拆开的同一张表只取首片），在其左右生成「表格左侧/右侧并排」直达落点。
      const tableWraps = [];
      const seenTables = new Set();
      stems.forEach((stemEl) => {
        stemEl.querySelectorAll(".qb-table-wrap").forEach((wrapEl) => {
          const tblEl = wrapEl.querySelector("table");
          const examTableId = tblEl?.dataset?.examTable || "";
          if (examTableId && seenTables.has(examTableId)) return;
          if (examTableId) seenTables.add(examTableId);
          const r = wrapEl.getBoundingClientRect();
          if (r && r.width > 10 && r.height > 10) {
            tableWraps.push({ wrapEl, stemEl, rect: r });
          }
        });
      });

      let firstTableTop = Infinity;
      let hasTopTable = false;
      tableWraps.forEach((entry, idx) => {
        const target = tableTargets[idx];
        if (!target) return;
        const sRect = entry.stemEl.getBoundingClientRect();
        const tRect = entry.rect;
        const zoneH = Math.max(48, tRect.height);
        const top = tRect.top - Math.max(0, (zoneH - tRect.height) / 2);
        const bottom = top + zoneH;
        const zoneW = Math.max(82, Math.min(126, sRect.width * 0.32));
        if (target.beforeAnchor === "") hasTopTable = true;
        firstTableTop = Math.min(firstTableTop, top);
        const prefix = tableWraps.length > 1 ? `表 ${idx + 1} ` : "表格";
        zones.push({
          kind: "wrap",
          preset: "wrap-left",
          anchor: target.beforeAnchor,
          label: `${prefix}左侧并排`,
          rect: { left: sRect.left, top, right: sRect.left + zoneW, bottom },
        });
        zones.push({
          kind: "wrap",
          preset: "wrap-right",
          anchor: target.beforeAnchor,
          label: `${prefix}右侧并排`,
          rect: { left: sRect.right - zoneW, top, right: sRect.right, bottom },
        });
      });

      const firstRect = stems[0].getBoundingClientRect();
      const lastRect = stems[stems.length - 1].getBoundingClientRect();
      if (!hasTopTable) {
        const maxTopH = Number.isFinite(firstTableTop) ? Math.max(44, firstTableTop - firstRect.top - 8) : 130;
        const wrapH = Math.max(44, Math.min(maxTopH, Math.min(130, lastRect.bottom - firstRect.top)));
        const wrapW = Math.max(76, Math.min(120, firstRect.width * 0.28));
        if (!Number.isFinite(firstTableTop) || firstRect.top + 40 < firstTableTop) {
          zones.push({
            kind: "wrap",
            preset: "wrap-left",
            anchor: "",
            label: "左上环绕",
            rect: { left: firstRect.left, top: firstRect.top, right: firstRect.left + wrapW, bottom: firstRect.top + wrapH },
          });
          zones.push({
            kind: "wrap",
            preset: "wrap-right",
            anchor: "",
            label: "右上环绕",
            rect: { left: firstRect.right - wrapW, top: firstRect.top, right: firstRect.right, bottom: firstRect.top + wrapH },
          });
        }
      }

      // 收集题干内每个可视段落/表格块的位置，映射到锚点列表（兼容 qb-render 的 .qb-text-run / .qb-table-wrap 结构）
      const blockRects = [];
      stems.forEach((stemEl) => {
        const body = stemEl.querySelector(".qb-stem-body");
        if (!body) return;
        const directBlocks = Array.from(body.children).filter(
          (el) => /^(P|DIV|BLOCKQUOTE|TABLE|UL|OL)$/i.test(el.tagName)
            || el.classList?.contains("qb-table-wrap")
            || el.classList?.contains("qb-text-run")
        );
        if (directBlocks.length) {
          directBlocks.forEach((el) => {
            const r = el.getBoundingClientRect();
            if (!r || r.height <= 0) return;
            if (el.classList?.contains("qb-text-run")) {
              const lines = String(el.textContent || "").split(/\r?\n/).filter((l) => l.trim()).length;
              if (lines > 1) {
                for (let li = 0; li < lines; li += 1) {
                  const y0 = r.top + (li / lines) * r.height;
                  const y1 = r.top + ((li + 1) / lines) * r.height;
                  blockRects.push({ left: r.left, right: r.right, top: y0, bottom: y1 });
                }
                return;
              }
            }
            blockRects.push(r);
          });
        } else {
          const r = body.getBoundingClientRect();
          if (r && r.height > 0) blockRects.push(r);
        }
      });

      if (choices.length) {
        const totalSpan = Math.max(32, lastRect.bottom - firstRect.top);
        choices.forEach((choice, idx) => {
          const refRect = idx < blockRects.length ? blockRects[idx] : null;
          const y = refRect
            ? refRect.bottom
            : firstRect.top + ((idx + 1) / (choices.length + 1)) * totalSpan;
          const left = refRect ? Math.min(firstRect.left + 8, refRect.left) : firstRect.left + 8;
          const right = refRect ? Math.max(firstRect.right - 8, refRect.right) : firstRect.right - 8;
          const shortPreview = choice.preview
            ? (choice.preview.length > 10 ? `${choice.preview.slice(0, 10)}…` : choice.preview)
            : "";
          zones.push({
            kind: "anchor",
            anchor: choice.anchor,
            label: shortPreview ? `插在第 ${choice.index + 1} 段后（${shortPreview}）` : `插在第 ${choice.index + 1} 段后`,
            rect: { left, right, top: y, bottom: y + 4 },
          });
        });
      }
      zones.push({
        kind: "anchor",
        anchor: "",
        label: "放到题干末尾",
        rect: { left: lastRect.left + 8, right: lastRect.right - 8, top: lastRect.bottom + 4, bottom: lastRect.bottom + 8 },
      });
      return zones;
    }

    function startDragReposition(event, frame, figIndex) {
      const fig = getFigures()[figIndex];
      if (!fig || fig.slot !== "stem" || event.button !== 0 || isDisabled()) return;
      const startX = event.clientX;
      const startY = event.clientY;
      let started = false;
      let zones = [];
      let zoneNodes = [];
      let ghost = null;
      let ghostLabel = null;
      let hotZone = null;
      let scrollRaf = 0;
      let lastClientX = startX;
      let lastClientY = startY;

      const mountDropVisuals = () => {
        zoneNodes.forEach((n) => n.remove());
        zoneNodes = [];
        zones = buildDropZones(figIndex);
        const host = portalHost();
        zones.forEach((z) => {
          const el = doc.createElement("div");
          if (z.kind === "wrap" || z.kind === "same_row") {
            el.className = `qb-fig-drop-zone no-print${z.kind === "same_row" ? " is-merge" : ""}`;
            el.textContent = z.label;
            el.style.left = `${Math.round(z.rect.left)}px`;
            el.style.top = `${Math.round(z.rect.top)}px`;
            el.style.width = `${Math.round(z.rect.right - z.rect.left)}px`;
            el.style.height = `${Math.round(z.rect.bottom - z.rect.top)}px`;
          } else {
            el.className = "qb-fig-drop-line no-print";
            el.style.left = `${Math.round(z.rect.left)}px`;
            el.style.top = `${Math.round(z.rect.top)}px`;
            el.style.width = `${Math.round(Math.max(60, z.rect.right - z.rect.left))}px`;
            const tag = doc.createElement("span");
            tag.className = "qb-fig-drop-line-tag";
            tag.textContent = z.label;
            el.append(tag);
          }
          z._el = el;
          host.append(el);
          zoneNodes.push(el);
        });
      };

      const updateHotTarget = () => {
        hotZone = computeDropTarget({ x: lastClientX, y: lastClientY }, zones);
        zones.forEach((z) => z._el?.classList.toggle("is-hot", z === hotZone));
        if (ghostLabel) {
          ghostLabel.textContent = hotZone ? `松开即可：${hotZone.label}` : "拖到表格旁、环绕区或段落间松开";
          ghostLabel.classList.toggle("is-ready", Boolean(hotZone));
        }
      };

      const stepAutoScroll = () => {
        scrollRaf = 0;
        if (!started || !activeDrag) return;
        const vh = win.innerHeight || 800;
        const edge = 56;
        let delta = 0;
        if (lastClientY < edge) delta = -Math.max(6, Math.round((edge - lastClientY) * 0.35));
        else if (lastClientY > vh - edge) delta = Math.max(6, Math.round((lastClientY - (vh - edge)) * 0.35));
        if (delta !== 0 && typeof win.scrollBy === "function") {
          const prevY = win.scrollY || 0;
          win.scrollBy(0, delta);
          if ((win.scrollY || 0) !== prevY) {
            mountDropVisuals();
            updateHotTarget();
          }
          if (typeof win.requestAnimationFrame === "function") {
            scrollRaf = win.requestAnimationFrame(stepAutoScroll);
          }
        }
      };

      const teardownVisuals = () => {
        if (scrollRaf && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
        frame.classList.remove("qb-fig-dragging");
        if (quickBarEl) quickBarEl.hidden = false;
        zoneNodes.forEach((n) => n.remove());
        zoneNodes = [];
        if (ghost) { ghost.remove(); ghost = null; }
      };

      const onMove = (ev) => {
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (!started) {
          if (dist < DRAG_THRESHOLD_PX) return;
          started = true;
          activeDrag = { figIndex };
          closePopover();
          if (quickBarEl) quickBarEl.hidden = true;
          frame.classList.add("qb-fig-dragging");
          mountDropVisuals();
          const host = portalHost();
          ghost = doc.createElement("div");
          ghost.className = "qb-fig-drag-ghost no-print";
          const img = frame.querySelector("img");
          if (img?.src) {
            const thumb = doc.createElement("img");
            thumb.src = img.src;
            thumb.alt = "";
            ghost.append(thumb);
          }
          ghostLabel = doc.createElement("div");
          ghostLabel.className = "qb-fig-drag-ghost-label";
          ghostLabel.textContent = "拖到表格旁、环绕区或段落间松开";
          ghost.append(ghostLabel);
          host.append(ghost);
        }
        if (ghost) {
          ghost.style.left = `${Math.round(ev.clientX)}px`;
          ghost.style.top = `${Math.round(ev.clientY)}px`;
        }
        updateHotTarget();
        const vh = win.innerHeight || 800;
        if (!scrollRaf && (lastClientY < 56 || lastClientY > vh - 56) && typeof win.requestAnimationFrame === "function") {
          scrollRaf = win.requestAnimationFrame(stepAutoScroll);
        }
      };

      const finish = (cancelled) => {
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onUp);
        win.removeEventListener("pointercancel", onCancel);
        teardownVisuals();
        activeDrag = null;
        if (!started || cancelled || !hotZone) return;
        if (hotZone.kind === "same_row") {
          emitChange(getFigures(), {
            type: "same_row_merge",
            figIndex,
            targetFigIndex: hotZone.targetFigIndex,
            anchor: hotZone.targetAnchor,
            enabled: true,
          });
        } else if (hotZone.kind === "wrap") {
          const hasZoneAnchor = typeof hotZone.anchor === "string";
          const next = hasZoneAnchor
            ? applyLayoutAndAnchor(getFigures(), figIndex, hotZone.preset, hotZone.anchor)
            : applyLayoutPreset(getFigures(), figIndex, hotZone.preset);
          const meta = { type: "layout", figIndex, preset: hotZone.preset };
          if (hasZoneAnchor) meta.anchor = hotZone.anchor;
          emitChange(next, meta);
        } else if (hotZone.kind === "anchor") {
          const next = applyAnchorChange(getFigures(), figIndex, hotZone.anchor, { clearFloat: true });
          emitChange(next, { type: "anchor", figIndex, anchor: hotZone.anchor, clearFloat: true });
        }
      };
      const onUp = () => finish(false);
      const onCancel = () => finish(true);
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onUp);
      win.addEventListener("pointercancel", onCancel);
    }

    function onContainerDragStart(event) {
      const frame = event.target.closest?.(".qb-figure[data-fig-index]");
      if (frame && isEditableFrame(frame)) {
        event.preventDefault();
      }
    }

    function onContainerPointerDown(event) {
      if (isDisabled() || activeResize || activeDrag) return;
      if (event.target.closest?.(".qb-fig-handle, .qb-fig-layout-trigger, .qb-fig-action, .qb-fig-row-pill")) return;
      const frame = event.target.closest?.(".qb-figure[data-fig-index]");
      if (!isEditableFrame(frame)) return;
      const idx = Number(frame.dataset.figIndex);
      if (!Number.isInteger(idx)) return;
      // NOTE: 阻止浏览器原生的图片拖影和文本选区，确保用户按住未选中的图片一次拖动即可流畅换位。
      if (event.button === 0) event.preventDefault();
      event.stopPropagation();
      const wasSelected = selectedIndex === idx;
      if (!wasSelected) select(idx, { openMenu: false });
      startDragReposition(event, frame, idx);
    }

    function onContainerDblClick(event) {
      if (isDisabled() || activeResize || activeDrag) return;
      if (event.target.closest?.(".qb-fig-handle, .qb-fig-layout-trigger, .qb-fig-action, .qb-fig-row-pill")) return;
      const frame = event.target.closest?.(".qb-figure[data-fig-index]");
      if (!isEditableFrame(frame)) return;
      const idx = Number(frame.dataset.figIndex);
      if (!Number.isInteger(idx)) return;
      event.preventDefault();
      event.stopPropagation();
      select(idx, { openMenu: true });
    }

    function onDocPointerDown(event) {
      if (destroyed || selectedIndex === null) return;
      if (popoverEl && popoverEl.contains(event.target)) return;
      if (quickBarEl && quickBarEl.contains(event.target)) return;
      const frame = figureNode(selectedIndex);
      if (frame && frame.contains(event.target)) return;
      deselect();
    }

    function onDocKeyDown(event) {
      if (destroyed || selectedIndex === null || isDisabled()) return;
      const tag = event.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) {
        if (event.key === "Escape" && popoverEl?.contains(event.target)) {
          event.preventDefault();
          event.stopPropagation();
          closePopover();
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (popoverOpen) closePopover();
        else deselect();
        return;
      }
      const frame = figureNode(selectedIndex);
      const fig = getFigures()[selectedIndex];
      if (!frame || !fig) return;
      if (event.key === "[" || event.key === "-") {
        event.preventDefault();
        const nextMm = clampMm(currentWidthMmOf(frame, fig) - 2);
        emitChange(applyWidthMm(getFigures(), selectedIndex, nextMm), { type: "resize", figIndex: selectedIndex, width_mm: nextMm });
      } else if (event.key === "]" || event.key === "=" || event.key === "+") {
        event.preventDefault();
        const nextMm = clampMm(currentWidthMmOf(frame, fig) + 2);
        emitChange(applyWidthMm(getFigures(), selectedIndex, nextMm), { type: "resize", figIndex: selectedIndex, width_mm: nextMm });
      } else if (event.key === "0") {
        event.preventDefault();
        emitChange(applyWidthMm(getFigures(), selectedIndex, null), { type: "resize", figIndex: selectedIndex, width_mm: null });
      }
    }

    function onViewportChange() {
      syncPaperScale();
      const selFrame = figureNode(selectedIndex);
      if (quickBarEl && selFrame) positionQuickBar(selFrame);
      if (popoverOpen && popoverEl) {
        const trigger = selFrame?.querySelector(".qb-fig-layout-trigger") || selFrame;
        if (trigger) positionPopover(trigger);
      }
    }

    container.addEventListener("dragstart", onContainerDragStart);
    container.addEventListener("pointerdown", onContainerPointerDown);
    container.addEventListener("dblclick", onContainerDblClick);
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    doc.addEventListener("keydown", onDocKeyDown, true);
    win.addEventListener("resize", onViewportChange);
    win.addEventListener("scroll", onViewportChange, true);

    syncPaperScale();
    decorateHoverPills();

    return {
      refresh() {
        if (destroyed) return;
        const disabled = isDisabled();
        container.classList.toggle("qb-fig-editable", !disabled);
        syncPaperScale();
        if (disabled) {
          deselect();
          container.querySelectorAll(".qb-fig-hover-pill").forEach((el) => el.remove());
          return;
        }
        decorateHoverPills();
        if (selectedIndex !== null) {
          const frame = figureNode(selectedIndex);
          if (isEditableFrame(frame)) {
            mountChrome(frame, selectedIndex);
            renderQuickBar(frame, selectedIndex);
            if (popoverOpen) renderPopover(frame, selectedIndex);
          } else {
            deselect();
          }
        }
      },
      select,
      deselect,
      getSelectedIndex() { return selectedIndex; },
      destroy() {
        destroyed = true;
        deselect(true);
        container.classList.remove("qb-fig-editable", "qb-fig-stem-only");
        container.removeEventListener("dragstart", onContainerDragStart);
        container.removeEventListener("pointerdown", onContainerPointerDown);
        container.removeEventListener("dblclick", onContainerDblClick);
        doc.removeEventListener("pointerdown", onDocPointerDown, true);
        doc.removeEventListener("keydown", onDocKeyDown, true);
        win.removeEventListener("resize", onViewportChange);
        win.removeEventListener("scroll", onViewportChange, true);
      },
    };
  }

  return {
    PX_PER_MM,
    MIN_MM,
    MAX_MM,
    SNAP_STOPS,
    LAYOUT_PRESETS,
    clampMm,
    snapWidthMm,
    computePaperScale,
    computeResizeMm,
    presetKeyFor,
    applyLayoutPreset,
    applyAnchorChange,
    applyLayoutAndAnchor,
    findStemTableTargets,
    applyRowGroupToggle,
    applyWidthMm,
    resetFigureDisplay,
    buildDisplayPatches,
    computeDropTarget,
    attach,
  };
});
