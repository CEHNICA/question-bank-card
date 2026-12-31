/* 录题双栏分屏工作台与顶部三步进度条模块。
 *
 * 负责：
 *   1. 计算并渲染 3 步流程导航（① 导卷切题 → ② 逐题核对 → ③ 完成归档）
 *   2. 在桌面端右侧题卡流旁常驻展示左侧高清原卷画布（#intakeSplitPane）
 *   3. 维护「题卡 ↔ 原卷题框」双向定位联动：点卡自动翻页并高亮原卷框，点框滚动聚焦右侧题卡，双击直接进入局部调框
 */
(function (root, factory) {
  const value = factory();
  if (typeof module === "object" && module.exports) module.exports = value;
  else root.QBIntakeSplitCanvas = value;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ACTIVE_STATUSES = new Set(["queued", "parsing", "segmenting", "preparing", "converting"]);

  // 原卷页还没出来时，左栏占位卡片上的说法。
  // 几条硬规矩：
  //   1. 文案里提到的按钮必须真的画出来 —— 以前固定写「可点击下方按钮」，
  //      按钮却只在 queued/parsing/failed 才渲染，segmenting/reading 时就成了空话；
  //   2. 失败时把原因带出来，不让人对着一句「正在生成中」等一个永远不会来的页面；
  //   3. 说清楚「不用重复上传」，省得老师以为卡住了又重传一份。
  const STAGE_LABELS = {
    queued: "排队中",
    parsing: "MinerU 解析中",
    segmenting: "本机切题中",
    reading: "AI 读题中",
    preparing: "正在准备原卷",
    converting: "正在转换原卷",
    needs_grouping: "等待确认资料结构",
  };

  function emptyCanvasPresentation(paper, options = {}) {
    const canPrepare = Boolean(options.canPrepareManually);
    const action = canPrepare ? "立即本机准备原卷并切题" : null;
    if (!paper) {
      return {
        title: "请选择或上传一份资料",
        detail: "左侧栏支持上传 PDF、Word 与多张试卷照片。",
        action: null,
      };
    }
    const status = String(paper.status || "");
    const label = String(paper.status_label || "").trim() || STAGE_LABELS[status] || "";
    if (status === "failed") {
      const reason = String(paper.error || "").trim().replace(/[。.]+$/, "");
      return {
        title: "原卷还没准备好",
        detail: (reason ? `上次处理没有完成：${reason}。` : "上次处理没有完成。")
          + (action
            ? "可以点下方按钮改为本机准备原卷并手工切题，原文件不会丢。"
            : "请重新上传，或在「试卷操作」里重试。"),
        action,
      };
    }
    const lead = label ? `当前阶段：${label}。` : "";
    return {
      title: "原卷页面正在生成中",
      detail: `${lead}整理好后会自动显示在这里，不用重复上传。${action ? "若想跳过等待直接框选，可点击下方按钮。" : ""}`,
      action,
    };
  }

  /**
   * 校验并换算归一化坐标（0..1000）为百分比样式数值
   * @param {number[]} bbox [x0, y0, x1, y1]
   * @returns {{ left: number, top: number, width: number, height: number } | null}
   */
  function boxRectPercent(bbox) {
    if (!Array.isArray(bbox) || bbox.length !== 4) return null;
    const nums = bbox.map((v) => Number(v));
    if (nums.some((v) => !Number.isFinite(v))) return null;
    const x0 = Math.max(0, Math.min(1000, nums[0]));
    const y0 = Math.max(0, Math.min(1000, nums[1]));
    const x1 = Math.max(0, Math.min(1000, nums[2]));
    const y1 = Math.max(0, Math.min(1000, nums[3]));
    if (x1 <= x0 || y1 <= y0) return null;
    return {
      left: x0 / 10,
      top: y0 / 10,
      width: (x1 - x0) / 10,
      height: (y1 - y0) / 10,
    };
  }

  /**
   * 判定题目在原卷上的展示色调
   * @param {object} question 题目对象
   * @param {number|string|null} currentId 当前聚焦题目 ID
   * @returns {"active" | "approved" | "attention" | "pending"}
   */
  function questionBoxTone(question, currentId) {
    if (!question) return "pending";
    if (currentId != null && String(question.id) === String(currentId)) return "active";
    if (question.approved) return "approved";
    if (question.state === "reading_failed" || question.state === "needs_attention") return "attention";
    return "pending";
  }

  // 审核与定位按原卷页取整题外框。保留首段索引，调整范围时仍编辑原始片段。
  function sourceFrames(regions) {
    const pages = new Map();
    regions.forEach((region, index) => {
      if (!Number.isInteger(region?.page_idx) || !boxRectPercent(region.bbox)) return;
      const page = region.page_idx;
      if (!pages.has(page)) pages.set(page, { page_idx: page, bbox: [...region.bbox], indices: [] });
      const frame = pages.get(page);
      frame.indices.push(index);
      const [x, y, right, bottom] = region.bbox;
      const b = frame.bbox;
      frame.bbox = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], right), Math.max(b[3], bottom)];
    });
    for (const frame of pages.values()) {
      if (frame.indices.length < 2) continue;
      const [x, y, right, bottom] = frame.bbox;
      frame.bbox = [Math.max(0, x - 5), Math.max(0, y - 4), Math.min(1000, right + 5), Math.min(1000, bottom + 4)];
    }
    return [...pages.values()];
  }

  /**
   * 提取指定原卷页上的所有题目边框叠加数据
   * @param {object[]} questions 题目列表
   * @param {number} pageIdx 页码（0 基）
   * @param {number|string|null} currentId 当前聚焦题目 ID
   * @returns {Array<object>}
   */
  function pageBoxesForPage(questions, pageIdx, currentId = null) {
    if (!Array.isArray(questions) || !Number.isInteger(pageIdx)) return [];
    const items = [];
    for (const q of questions) {
      const regions = Array.isArray(q?.regions) ? q.regions : [];
      sourceFrames(regions).forEach((region) => {
        if (region?.page_idx !== pageIdx) return;
        const rect = boxRectPercent(region.bbox);
        if (!rect) return;
        items.push({
          questionId: q.id,
          number: q.number,
          regionIndex: region.indices[0],
          tone: questionBoxTone(q, currentId),
          approved: Boolean(q.approved),
          label: `第 ${q.number ?? "?"} 题`,
          rect,
        });
      });
    }
    return items;
  }

  /**
   * 获取题目的首个合法原卷页码
   * @param {object|null} question 题目对象
   * @param {Array<object>} pages 原卷页数组
   * @returns {number|null}
   */
  function findFirstPageForQuestion(question, pages = []) {
    const validPages = new Set((Array.isArray(pages) ? pages : []).map((p) => p?.page_idx).filter(Number.isInteger));
    const regions = Array.isArray(question?.regions) ? question.regions : [];
    for (const region of regions) {
      if (Number.isInteger(region?.page_idx) && (!validPages.size || validPages.has(region.page_idx))) {
        return region.page_idx;
      }
    }
    return pages?.[0]?.page_idx ?? null;
  }

  /**
   * 计算三步流程进度条状态
   * @param {object|null} paper 试卷对象
   * @param {object} counts 统计计数（all, approved, needAttention, ...）
   * @returns {{ activeStep: number, steps: Array<{ step: number, key: string, label: string, hint: string, status: "done"|"active"|"pending" }> }}
   */
  function computeStepperState(paper, counts = {}) {
    const total = Number(counts.all) || 0;
    const approved = Number(counts.approved) || 0;
    const isProcessing = Boolean(paper && ACTIVE_STATUSES.has(paper.status));
    const cutDone = Boolean(paper && !isProcessing && paper.status !== "needs_grouping" && total > 0);
    const reviewDone = Boolean(cutDone && approved >= total);

    let activeStep = 1;
    if (reviewDone) activeStep = 3;
    else if (cutDone) activeStep = 2;

    const steps = [
      {
        step: 1,
        key: "cut",
        label: "① 导卷切题",
        hint: paper?.pages?.length ? `共 ${paper.pages.length} 页` : "上传或整理原卷",
        status: cutDone ? "done" : "active",
      },
      {
        step: 2,
        key: "review",
        label: "② 逐题核对",
        hint: total ? `已通过 ${approved}/${total}` : "等待生成题卡",
        status: reviewDone ? "done" : cutDone ? "active" : "pending",
      },
      {
        step: 3,
        key: "archive",
        label: "③ 完成归档",
        hint: paper?.archived ? "已归档" : reviewDone ? "可归档或去题库" : "全部通过后完成",
        status: paper?.archived ? "done" : reviewDone ? "active" : "pending",
      },
    ];
    return { activeStep, steps };
  }

  /**
   * 创建左侧常驻原卷分屏画布控制器
   * @param {object} host 宿主回调集合
   * @returns {object} 控制器接口
   */
  function createController(host) {
    const {
      $,
      el,
      getPaper,
      getQuestions,
      getCurrentId,
      onSelectQuestion,
      onEditRegions,
      onOpenCutDialog,
      onSwitchToManual,
    } = host;

    let open = true;
    let showBoxes = true;
    let pageIdx = 0;
    let zoom = 1;
    let paperId = null;
    let fullscreenRequested = false;
    let renderedSheetKey = "";
    let renderedSheet = null;
    let renderedOverlaySig = "";
    const preloadedPageUrls = new Set();
    let stageResizeObserver = null;

    function preloadAdjacentPages(paper, pages, pos) {
      if (typeof Image !== "function" || !paper || !Array.isArray(pages) || pages.length <= 1) return;
      const ver = paper.pages_version ? `?v=${encodeURIComponent(paper.pages_version)}` : "";
      for (const delta of [1, -1]) {
        const nextPos = pos + delta;
        if (nextPos < 0 || nextPos >= pages.length) continue;
        const idx = pages[nextPos]?.page_idx;
        if (!Number.isInteger(idx)) continue;
        const url = `/api/papers/${paper.id}/pages/${idx}/preview${ver}`;
        if (preloadedPageUrls.has(url)) continue;
        if (preloadedPageUrls.size > 48) preloadedPageUrls.clear();
        preloadedPageUrls.add(url);
        const pre = new Image();
        pre.decoding = "async";
        pre.src = url;
      }
    }

    function isOpen() {
      return open;
    }

    // 原卷页还没出来时，什么时候该给「本机准备原卷并切题」这个出口：
    // 排队、解析、切题、读题、失败，以及没有原页的异常情况；归档卷要先恢复，不给。
    // 以前只在 queued/parsing/failed 画按钮，切到 segmenting/reading 时占位文案还在
    // 说「可点击下方按钮」，按钮却没了 —— 网友截图里「切不了题」就是这么来的。
    function canPrepareManually(paper) {
      if (!paper || paper.archived || paper.demo || typeof onSwitchToManual !== "function") return false;
      return ["queued", "parsing", "segmenting", "reading", "preparing", "converting", "failed", "ready", "needs_grouping"].includes(paper.status || "");
    }

    const SPLIT_RATIO_KEY = "qb-intake-split-ratio";
    const SPLIT_RATIO_DEFAULT = 46;
    const SPLIT_RATIO_MIN = 30;
    const SPLIT_RATIO_MAX = 66;
    // 原卷常驻画布的缩放档位。旧上限 2.4（240%）顶到头时小字还是糊的，
    // 放大是读题刚需，给到 6 倍（600%）：按 46% 分屏算，显示宽约等于 A4 扫描图的原生像素，
    // 再往上就只是插值放大了。
    const SPLIT_ZOOM_MIN = 0.6;
    const SPLIT_ZOOM_MAX = 6;
    const SPLIT_ZOOM_STEP = 0.15;
    // 滚轮缩放跟着“滚多快”走：标准一格（deltaY≈100）约放大 15%，和按钮一格同一个手感；
    // 快速连滚时 deltaY 会成倍变大，一次就跨得多，滚回 100% 也是对称的。
    const SPLIT_ZOOM_WHEEL_SPAN = 480;
    const SPLIT_ZOOM_WHEEL_FLOOR = 0.05;

    function clampZoom(value) {
      const n = Math.round(value * 100) / 100;
      return Math.min(SPLIT_ZOOM_MAX, Math.max(SPLIT_ZOOM_MIN, n));
    }

    // 把一次滚轮的位移换算成倍率的乘数（>1 放大，<1 缩小）。
    // 指数关系保证“倍率变化比例”与滚动速度成正比：慢滚细调，快滚一下到 600%。
    function wheelZoomScale(deltaY, deltaMode) {
      let dy = Number(deltaY) || 0;
      if (!dy) return 1;
      if (deltaMode === 1) dy *= 16;
      else if (deltaMode === 2) dy *= 400;
      const raw = Math.pow(2, -dy / SPLIT_ZOOM_WHEEL_SPAN) - 1;
      const sign = raw > 0 ? 1 : -1;
      const magnitude = Math.min(Math.max(Math.abs(raw), SPLIT_ZOOM_WHEEL_FLOOR), 1);
      return 1 + sign * magnitude;
    }
    let suppressNextBoxClick = false;

    function clampSplitRatio(val) {
      const n = Number(val);
      if (!Number.isFinite(n)) return SPLIT_RATIO_DEFAULT;
      return Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, Math.round(n * 10) / 10));
    }

    function applySplitRatio(pct, { persist = false } = {}) {
      const workspace = $("paperWorkspace");
      const ratio = clampSplitRatio(pct);
      if (workspace?.style?.setProperty) {
        workspace.style.setProperty("--intake-split-ratio", `${ratio}%`);
      }
      if (persist) {
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            window.localStorage.setItem(SPLIT_RATIO_KEY, String(ratio));
          }
        } catch { /* ignore storage errors */ }
      }
      return ratio;
    }

    function readStoredSplitRatio() {
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          const raw = window.localStorage.getItem(SPLIT_RATIO_KEY);
          if (raw != null && raw !== "") return clampSplitRatio(raw);
        }
      } catch { /* ignore storage errors */ }
      return SPLIT_RATIO_DEFAULT;
    }

    function setOpen(nextOpen, { render = true } = {}) {
      open = Boolean(nextOpen);
      if (!open && isFullscreen()) setFullscreen(false);
      const workspace = $("paperWorkspace");
      const pane = $("intakeSplitPane");
      const resizer = $("splitPaneResizer");
      const toggle = $("splitCanvasToggle");
      if (workspace) workspace.classList.toggle("split-open", open);
      if (pane) pane.hidden = !open;
      if (resizer) resizer.hidden = !open;
      if (toggle) {
        toggle.setAttribute("aria-pressed", String(open));
        const label = toggle.querySelector(".tool-label");
        if (label) label.textContent = open ? "收起原卷" : "对照原卷";
      }
      if (render && open) {
        renderCanvas();
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            const sheetImg = $("splitCanvasStage")?.querySelector?.(".split-canvas-image");
            if (sheetImg && typeof sheetImg.decode === "function") {
              void sheetImg.decode().catch(() => {});
            }
          });
        }
      }
    }

    function isFullscreen() {
      const pane = $("intakeSplitPane");
      return Boolean(pane?.classList?.contains?.("split-canvas-fullscreen"));
    }

    function updateFullscreenButton(on) {
      const btn = $("splitFullscreen");
      if (!btn) return;
      btn.setAttribute("aria-pressed", String(on));
      btn.setAttribute("aria-label", on ? "退出原卷全屏" : "全屏查看原卷");
      btn.title = on ? "退出全屏（Esc）" : "全屏查看原卷细节（Esc 退出）";
      const label = $("splitFullscreenLabel");
      if (label) label.textContent = on ? "退出全屏" : "全屏";
    }

    function setFullscreen(on) {
      const pane = $("intakeSplitPane");
      if (!pane) return;
      fullscreenRequested = Boolean(on);
      pane.classList.toggle("split-canvas-fullscreen", Boolean(on));
      if (typeof document !== "undefined" && document.body?.classList) {
        document.body.classList.toggle("split-canvas-fullscreen-open", Boolean(on));
      }
      updateFullscreenButton(Boolean(on));
      if (on) {
        renderCanvas();
        if (
          typeof pane.requestFullscreen === "function"
          && (typeof document === "undefined" || document.fullscreenElement !== pane)
        ) {
          const request = pane.requestFullscreen({ navigationUI: "hide" });
          if (request && typeof request.catch === "function") request.catch(() => {});
        }
      } else if (
        typeof document !== "undefined"
        && document.fullscreenElement === pane
        && typeof document.exitFullscreen === "function"
      ) {
        const exit = document.exitFullscreen();
        if (exit && typeof exit.catch === "function") exit.catch(() => {});
      }
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => renderCanvas());
    }

    function syncFullscreenFromDocument() {
      const pane = $("intakeSplitPane");
      if (!pane) return;
      if (document.fullscreenElement === pane) {
        fullscreenRequested = true;
        pane.classList.add("split-canvas-fullscreen");
        if (document.body?.classList) document.body.classList.add("split-canvas-fullscreen-open");
        updateFullscreenButton(true);
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => renderCanvas());
        return;
      }
      if (!document.fullscreenElement && fullscreenRequested) {
        fullscreenRequested = false;
        pane.classList.remove("split-canvas-fullscreen");
        if (document.body?.classList) document.body.classList.remove("split-canvas-fullscreen-open");
        updateFullscreenButton(false);
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => renderCanvas());
      }
    }

    function setPage(nextPage, { syncRender = true } = {}) {
      const paper = getPaper();
      const pages = Array.isArray(paper?.pages) ? paper.pages : [];
      if (!pages.length) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, Number(nextPage) || 0));
      pageIdx = pages[clamped]?.page_idx ?? clamped;
      if (syncRender && open) renderCanvas();
    }

    function focusQuestionOnCanvas(question) {
      const paper = getPaper();
      const targetPage = findFirstPageForQuestion(question, paper?.pages || []);
      if (targetPage !== null && targetPage !== pageIdx) {
        pageIdx = targetPage;
      }
      if (open) {
        renderCanvas({ scrollActiveIntoView: true });
      }
    }

    function syncPaper(paper) {
      if (!paper) {
        paperId = null;
        pageIdx = 0;
        renderCanvas();
        return;
      }
      if (paper.id !== paperId) {
        paperId = paper.id;
        zoom = 1;
        const currentQ = (getQuestions() || []).find((q) => q.id === getCurrentId());
        const preferred = findFirstPageForQuestion(currentQ, paper.pages || []);
        pageIdx = preferred !== null ? preferred : (paper.pages?.[0]?.page_idx ?? 0);
      } else if (Array.isArray(paper.pages) && paper.pages.length && !paper.pages.some((p) => p.page_idx === pageIdx)) {
        pageIdx = paper.pages[0].page_idx;
      }
      if (open) renderCanvas();
    }

    // 按可视宽 × 倍率给出确定的像素宽度（百分比在上游渲染链里会被首帧吞掉，zoom 会把百分比折算回去）
    function syncSheetWidth(stage, sheet) {
      if (!stage || !sheet) return;
      if (sheet.style.zoom) sheet.style.zoom = "";
      const cs = typeof getComputedStyle === "function" ? getComputedStyle(stage) : null;
      const stagePadX = cs ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) : 0;
      const innerWidth = (stage.clientWidth || 0) - stagePadX;
      if (innerWidth <= 160) return;
      const nextWidth = `${Math.max(120, Math.round(innerWidth * clampZoom(zoom)))}px`;
      if (sheet.style.width !== nextWidth) sheet.style.width = nextWidth;
    }

    // 改倍率只动纸宽和标签，不整页重渲染：重建会让画面闪一下，看着像抽搐。
    // 宽度过渡先摘掉并强制一次布局，滚动区当场按新纸宽结算，随后定位才不会被夹回 0。
    function applyZoom(nextZoom) {
      const z = clampZoom(nextZoom);
      if (z === zoom) return false;
      zoom = z;
      const label = $("splitZoomLabel");
      if (label) label.textContent = `${Math.round(zoom * 100)}%`;
      const stage = $("splitCanvasStage");
      const sheet = stage ? stage.querySelector(".split-canvas-sheet") : null;
      if (!stage || !sheet) {
        renderCanvas();
        return true;
      }
      sheet.style.transitionProperty = "none";
      syncSheetWidth(stage, sheet);
      void stage.scrollWidth;
      sheet.style.transitionProperty = "";
      return true;
    }

    function renderCanvas({ scrollActiveIntoView = false } = {}) {
      const pane = $("intakeSplitPane");
      if (!pane || pane.hidden) return;
      const paper = getPaper();
      const pages = Array.isArray(paper?.pages) ? paper.pages : [];
      const stage = $("splitCanvasStage");
      const indicator = $("splitPageIndicator");
      const prevBtn = $("splitPagePrev");
      const nextBtn = $("splitPageNext");
      const zoomLabel = $("splitZoomLabel");
      const cutBtn = $("splitOpenCutDialog");
      const boxBtn = $("splitBoxesToggle");

      if (boxBtn) {
        boxBtn.setAttribute("aria-pressed", String(showBoxes));
        boxBtn.textContent = showBoxes ? "隐藏题框" : "显示题框";
      }
      if (zoomLabel) zoomLabel.textContent = `${Math.round(zoom * 100)}%`;

      if (!paper || !pages.length) {
        renderedSheetKey = "";
        renderedSheet = null;
        const canPrepare = canPrepareManually(paper);
        if (indicator) indicator.textContent = "等待原卷";
        if (prevBtn) prevBtn.disabled = true;
        if (nextBtn) nextBtn.disabled = true;
        if (cutBtn) {
          // 还没有原页时「切题与校正」没有东西可框：置灰并把原因写进提示。
          // 想跳过等待，走占位卡片下方的「立即本机准备原卷并切题」。
          cutBtn.disabled = true;
          cutBtn.title = !paper
            ? "先选择或上传一份资料"
            : paper.archived
              ? "这份资料已归档，请先恢复后再切题"
              : paper.demo
                ? "示例资料不支持切题"
                : canPrepare
                  ? "原卷页面还没准备好；可点下方「立即本机准备原卷并切题」"
                  : "原卷页面还没准备好，请稍候";
        }
        if (stage) {
          const placeholder = el("div", "split-canvas-empty");
          const view = emptyCanvasPresentation(paper, {
            canPrepareManually: canPrepare,
          });
          placeholder.append(el("p", "split-canvas-empty-title", view.title), el("p", "hint", view.detail));
          if (view.action) {
            const cta = el("button", "button small primary", view.action);
            cta.type = "button";
            cta.addEventListener("click", () => {
              // 防连点：一次只发一个「本机准备原卷」请求，按钮立刻变成等待态。
              if (cta.disabled) return;
              cta.disabled = true;
              cta.textContent = "正在准备原卷…";
              const restore = () => {
                cta.disabled = false;
                cta.textContent = view.action;
              };
              Promise.resolve(onSwitchToManual()).catch(restore);
            });
            placeholder.append(cta);
          }
          stage.replaceChildren(placeholder);
        }
        return;
      }

      const pos = Math.max(0, pages.findIndex((p) => p.page_idx === pageIdx));
      const activePage = pages[pos] || pages[0];
      pageIdx = activePage.page_idx;

      if (indicator) {
        indicator.textContent = `第 ${pos + 1} / ${pages.length} 页`;
        indicator.classList?.toggle?.("is-jumpable", pages.length > 1);
        indicator.title = pages.length > 1 ? "点击输入页码快速跳转" : "";
      }
      if (prevBtn) prevBtn.disabled = pos <= 0;
      if (nextBtn) nextBtn.disabled = pos >= pages.length - 1;
      if (cutBtn) {
        cutBtn.disabled = false;
        // 后台录题时仍可手工切题，但先讲明两条路会同时生成题卡。
        const intakeRunning = ["queued", "running"].includes(paper.intake?.state);
        cutBtn.title = intakeRunning
          ? "录题助手正在后台录题：现在手工切题，完成后会追加生成题卡并提示核对是否重复；建议等它完成或先在录题助手里暂停"
          : "";
      }

      if (!stage) return;

      const sheetKey = `${paper.id}:${pageIdx}:${paper.pages_version || ""}`;
      const reusingSheet = Boolean(renderedSheet && renderedSheetKey === sheetKey && renderedSheet.parentElement === stage);
      try {
        if (typeof window !== "undefined" && window.sessionStorage && paper.id) {
          const rawHints = window.sessionStorage.getItem("qb-boot-page-hints");
          const hints = rawHints ? JSON.parse(rawHints) : {};
          if (hints && typeof hints === "object") {
            hints[paper.id] = { pageIdx, pagesVersion: paper.pages_version || "" };
            const keys = Object.keys(hints);
            if (keys.length > 40) delete hints[keys[0]];
            window.sessionStorage.setItem("qb-boot-page-hints", JSON.stringify(hints));
          }
        }
      } catch { /* ignore storage errors */ }
      let sheet = renderedSheet;
      if (!reusingSheet) {
        sheet = el("div", "split-canvas-sheet");
        const img = el("img", "split-canvas-image");
        img.alt = `${paper.name || "原卷"} 第 ${pos + 1} 页`;
        const ver = paper.pages_version ? `?v=${encodeURIComponent(paper.pages_version)}` : "";
        img.loading = "eager";
        img.decoding = "sync";
        try { img.fetchPriority = "high"; } catch { /* optional hint */ }
        img.src = `/api/papers/${paper.id}/pages/${pageIdx}/preview${ver}`;
        img.draggable = false;
        if (typeof img.addEventListener === "function" && (!img.complete || !img.naturalWidth)) {
          sheet.classList.add("is-loading");
          const clearSheetLoading = () => sheet.classList.remove("is-loading");
          img.addEventListener("load", clearSheetLoading, { once: true });
          img.addEventListener("error", clearSheetLoading, { once: true });
        }
        sheet.append(img);
        renderedSheet = sheet;
        renderedSheetKey = sheetKey;
        renderedOverlaySig = "";
      }
      // 缩放不用百分比宽度、也不用 zoom：百分比宽度会被首次布局吞掉，zoom 又会
      // 把百分比折算回去（设 190% 时视觉仍然只是一整页宽 —— 就是老师说的“点了放大没变化”）。
      // 改成挂载后用确定的像素宽度，见下方 replaceChildren 之后那段。
      stage.classList?.toggle?.("is-pannable", zoom > 1.02);

      let activeBoxNode = null;
      if (showBoxes) {
        const currentId = getCurrentId();
        const boxes = pageBoxesForPage(getQuestions() || [], pageIdx, currentId);
        const overlaySig = boxes
          .map((b) => `${b.questionId}:${b.regionIndex}:${b.approved ? 1 : 0}:${b.label}:${b.rect.left},${b.rect.top},${b.rect.width},${b.rect.height}`)
          .join("|");
        const existingOverlay = reusingSheet ? sheet.querySelector(".split-canvas-overlay") : null;
        if (existingOverlay && renderedOverlaySig === overlaySig && existingOverlay.children.length === boxes.length) {
          // 同页切题或缩放时原地切换高亮态，零 DOM 销毁与事件重绑
          for (let i = 0; i < boxes.length; i += 1) {
            const box = boxes[i];
            const btn = existingOverlay.children[i];
            const nextCls = `split-box tone-${box.tone}`;
            if (btn.className !== nextCls) btn.className = nextCls;
            if (box.tone === "active") activeBoxNode = btn;
          }
        } else {
          if (existingOverlay) existingOverlay.remove();
          const overlay = el("div", "split-canvas-overlay");
          for (const box of boxes) {
            const btn = el("button", `split-box tone-${box.tone}`);
            btn.type = "button";
            btn.dataset.splitBoxQid = String(box.questionId);
            btn.style.left = `${box.rect.left}%`;
            btn.style.top = `${box.rect.top}%`;
            btn.style.width = `${box.rect.width}%`;
            btn.style.height = `${box.rect.height}%`;
            btn.title = `${box.label}（单击定位右卡，双击调整原卷范围）`;

            const tag = el("span", "split-box-tag", box.label);
            btn.append(tag);

            btn.addEventListener("click", (event) => {
              event.stopPropagation();
              if (suppressNextBoxClick) {
                suppressNextBoxClick = false;
                return;
              }
              if (typeof onSelectQuestion === "function") onSelectQuestion(box.questionId);
            });
            btn.addEventListener("dblclick", (event) => {
              event.stopPropagation();
              if (isFullscreen()) setFullscreen(false);
              if (typeof onEditRegions === "function") onEditRegions(box.questionId, pageIdx, box.regionIndex);
            });
            if (box.tone === "active") activeBoxNode = btn;
            overlay.append(btn);
          }
          sheet.append(overlay);
          renderedOverlaySig = overlaySig;
        }
      } else {
        sheet.querySelector(".split-canvas-overlay")?.remove();
        renderedOverlaySig = "";
      }

      if (!reusingSheet) {
        stage.replaceChildren(sheet);
        preloadAdjacentPages(paper, pages, pos);
      }
      // 挂载之后再按像素给宽度：100% 时铺满可视宽，放大就是可视宽乘以倍率，
      // 像素值是确定的，滚动区会跟着内容一起长，翻到 600% 也不会被压缩回一页宽。
      syncSheetWidth(stage, sheet);
      if (scrollActiveIntoView && activeBoxNode && typeof activeBoxNode.scrollIntoView === "function") {
        requestAnimationFrame(() => {
          activeBoxNode.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
        });
      }
    }

    function bindEvents() {
      $("splitCanvasToggle")?.addEventListener("click", () => setOpen(!open));
      $("splitCanvasClose")?.addEventListener("click", () => setOpen(false));
      $("splitPagePrev")?.addEventListener("click", () => {
        const paper = getPaper();
        const pages = paper?.pages || [];
        const pos = pages.findIndex((p) => p.page_idx === pageIdx);
        if (pos > 0) setPage(pos - 1);
      });
      $("splitPageNext")?.addEventListener("click", () => {
        const paper = getPaper();
        const pages = paper?.pages || [];
        const pos = pages.findIndex((p) => p.page_idx === pageIdx);
        if (pos >= 0 && pos < pages.length - 1) setPage(pos + 1);
      });
      const indicatorEl = $("splitPageIndicator");
      if (indicatorEl && typeof indicatorEl.addEventListener === "function") {
        indicatorEl.addEventListener("click", () => {
          const paper = getPaper();
          const pages = Array.isArray(paper?.pages) ? paper.pages : [];
          if (pages.length <= 1 || indicatorEl.querySelector?.("input")) return;
          const curPos = Math.max(0, pages.findIndex((p) => p.page_idx === pageIdx));
          const input = el("input", "split-page-jump-input");
          input.type = "number";
          input.min = "1";
          input.max = String(pages.length);
          input.value = String(curPos + 1);
          input.setAttribute("aria-label", `跳转到第几页（共 ${pages.length} 页）`);
          let committed = false;
          const finish = (apply) => {
            if (committed) return;
            committed = true;
            const raw = Number.parseInt(input.value, 10);
            if (apply && Number.isFinite(raw)) {
              setPage(Math.max(0, Math.min(pages.length - 1, raw - 1)));
            } else {
              renderCanvas();
            }
          };
          input.addEventListener("keydown", (ev) => {
            ev.stopPropagation();
            if (ev.key === "Enter") {
              ev.preventDefault();
              finish(true);
            } else if (ev.key === "Escape") {
              ev.preventDefault();
              finish(false);
            }
          });
          input.addEventListener("blur", () => finish(true));
          indicatorEl.replaceChildren(input);
          input.focus();
          input.select();
        });
      }
      $("splitZoomOut")?.addEventListener("click", () => {
        applyZoom(zoom - SPLIT_ZOOM_STEP);
      });
      $("splitZoomIn")?.addEventListener("click", () => {
        applyZoom(zoom + SPLIT_ZOOM_STEP);
      });
      $("splitZoomFit")?.addEventListener("click", () => {
        applyZoom(1);
      });
      $("splitBoxesToggle")?.addEventListener("click", () => {
        showBoxes = !showBoxes;
        renderCanvas();
      });
      $("splitOpenCutDialog")?.addEventListener("click", () => {
        if (isFullscreen()) setFullscreen(false);
        if (typeof onOpenCutDialog === "function") onOpenCutDialog(pageIdx);
      });
      $("splitFullscreen")?.addEventListener("click", () => setFullscreen(!isFullscreen()));
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("fullscreenchange", syncFullscreenFromDocument);
        document.addEventListener(
          "keydown",
          (ev) => {
            if (ev.key !== "Escape" || document.fullscreenElement) return;
            const tag = ev.target?.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || ev.target?.isContentEditable) return;
            if (!isFullscreen()) return;
            ev.preventDefault();
            ev.stopPropagation();
            setFullscreen(false);
          },
          true
        );
      }

      const stepPage = (delta) => {
        const paper = getPaper();
        const pages = paper?.pages || [];
        const pos = pages.findIndex((p) => p.page_idx === pageIdx);
        const target = pos + delta;
        if (pos >= 0 && target >= 0 && target < pages.length) setPage(target);
      };

      const stage = $("splitCanvasStage");
      if (stage && typeof stage.addEventListener === "function") {
        // Ctrl + 滚轮：以鼠标光标为锚点平滑缩放原卷
        stage.addEventListener(
          "wheel",
          (ev) => {
            if (!ev.ctrlKey || ev.altKey || ev.metaKey) return;
            ev.preventDefault();
            const prevZoom = zoom;
            // 不再固定 0.12 匀速走：滚得快就一次跨得多，慢滚才细调
            const nextZoom = clampZoom(prevZoom * wheelZoomScale(ev.deltaY, ev.deltaMode));
            if (nextZoom === prevZoom) return;
            // 锚点就是鼠标底下的那一小块纸：缩放之后让它回到原来的屏幕位置。
            // 位置是按“新纸宽 + 居中留白”算出来的，不当场读渲染后的矩形 ——
            // 纸面带 0.01ms 的过渡，同一帧读回来还是旧尺寸，会把中心算歪。
            const stageRect = stage.getBoundingClientRect();
            const stageCs = typeof getComputedStyle === "function" ? getComputedStyle(stage) : null;
            const padL = stageCs ? parseFloat(stageCs.paddingLeft) || 0 : 0;
            const padT = stageCs ? parseFloat(stageCs.paddingTop) || 0 : 0;
            const padR = stageCs ? parseFloat(stageCs.paddingRight) || 0 : 0;
            const innerWidth = (stage.clientWidth || 0) - padL - padR;
            const sheetBefore = stage.querySelector(".split-canvas-sheet");
            const before = sheetBefore ? sheetBefore.getBoundingClientRect() : null;
            const anchorU = before && before.width ? (ev.clientX - before.left) / before.width : null;
            const anchorV = before && before.height ? (ev.clientY - before.top) / before.height : null;
            const heightRatio = before && before.width ? before.height / before.width : 0;
            // 只换纸宽，不重渲染整页（重渲染会闪一下，看着像抽搐）
            applyZoom(nextZoom);
            if (anchorU != null && anchorV != null && innerWidth > 160) {
              const nextWidth = Math.max(120, Math.round(innerWidth * clampZoom(nextZoom)));
              const nextHeight = heightRatio ? nextWidth * heightRatio : 0;
              const sheetLeft = padL + Math.max(0, (innerWidth - nextWidth) / 2);
              // 纸面居中时左侧留白会吃掉一段位移，这里直接按新布局反解滚动位置
              const targetLeft = sheetLeft + anchorU * nextWidth - (ev.clientX - stageRect.left);
              const targetTop = nextHeight ? padT + anchorV * nextHeight - (ev.clientY - stageRect.top) : stage.scrollTop;
              stage.scrollLeft = targetLeft;
              if (nextHeight) stage.scrollTop = targetTop;
            }
          },
          { passive: false }
        );

        // 放大后左键拖动平移原卷画布（超过 5px 视为平移，不误触题框单击）
        let panState = null;
        const onPanMove = (ev) => {
          if (!panState) return;
          const dx = ev.clientX - panState.startX;
          const dy = ev.clientY - panState.startY;
          if (!panState.moved && Math.hypot(dx, dy) > 5) {
            panState.moved = true;
            stage.classList.add("is-panning");
          }
          if (panState.moved) {
            stage.scrollLeft = panState.scrollLeft - dx;
            stage.scrollTop = panState.scrollTop - dy;
          }
        };
        const onPanEnd = () => {
          if (!panState) return;
          if (panState.moved) {
            suppressNextBoxClick = true;
            setTimeout(() => { suppressNextBoxClick = false; }, 120);
          }
          panState = null;
          stage.classList.remove("is-panning");
          window.removeEventListener("pointermove", onPanMove);
          window.removeEventListener("pointerup", onPanEnd);
          window.removeEventListener("pointercancel", onPanEnd);
        };
        stage.addEventListener("pointerdown", (ev) => {
          if (zoom <= 1.02 || (ev.button != null && ev.button !== 0)) return;
          panState = {
            startX: ev.clientX,
            startY: ev.clientY,
            scrollLeft: stage.scrollLeft,
            scrollTop: stage.scrollTop,
            moved: false,
          };
          window.addEventListener("pointermove", onPanMove);
          window.addEventListener("pointerup", onPanEnd);
          window.addEventListener("pointercancel", onPanEnd);
        });

        // 画布聚焦时支持键盘翻页与缩放
        stage.addEventListener("keydown", (ev) => {
          if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
          if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
            ev.preventDefault();
            stepPage(-1);
          } else if (ev.key === "ArrowRight" || ev.key === "PageDown") {
            ev.preventDefault();
            stepPage(1);
          } else if (ev.key === "+" || ev.key === "=") {
            ev.preventDefault();
            applyZoom(zoom + SPLIT_ZOOM_STEP);
          } else if (ev.key === "-" || ev.key === "_") {
            ev.preventDefault();
            applyZoom(zoom - SPLIT_ZOOM_STEP);
          } else if (ev.key === "0") {
            ev.preventDefault();
            applyZoom(1);
          }
        });
      }

      // 左右分屏拖拽调宽（双击复位 46%）
      applySplitRatio(readStoredSplitRatio(), { persist: false });
      const resizer = $("splitPaneResizer");
      const workspace = $("paperWorkspace");
      if (resizer && workspace && typeof resizer.addEventListener === "function") {
        let dragging = false;
        let currentRatio = readStoredSplitRatio();
        const onDragMove = (ev) => {
          if (!dragging) return;
          const rect = workspace.getBoundingClientRect();
          if (!rect.width) return;
          currentRatio = applySplitRatio(((ev.clientX - rect.left) / rect.width) * 100, { persist: false });
        };
        const onDragEnd = () => {
          if (!dragging) return;
          dragging = false;
          workspace.classList.remove("is-resizing-split");
          resizer.classList.remove("is-dragging");
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          applySplitRatio(currentRatio, { persist: true });
          window.removeEventListener("pointermove", onDragMove);
          window.removeEventListener("pointerup", onDragEnd);
          window.removeEventListener("pointercancel", onDragEnd);
        };
        resizer.addEventListener("pointerdown", (ev) => {
          if (ev.button != null && ev.button !== 0) return;
          ev.preventDefault();
          dragging = true;
          workspace.classList.add("is-resizing-split");
          resizer.classList.add("is-dragging");
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
          try { resizer.setPointerCapture(ev.pointerId); } catch { /* optional */ }
          window.addEventListener("pointermove", onDragMove);
          window.addEventListener("pointerup", onDragEnd);
          window.addEventListener("pointercancel", onDragEnd);
        });
        resizer.addEventListener("dblclick", (ev) => {
          ev.preventDefault();
          currentRatio = applySplitRatio(SPLIT_RATIO_DEFAULT, { persist: true });
        });
        resizer.addEventListener("keydown", (ev) => {
          if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
          if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
          ev.preventDefault();
          const delta = (ev.key === "ArrowRight" ? 1 : -1) * (ev.shiftKey ? 4 : 2);
          currentRatio = applySplitRatio(currentRatio + delta, { persist: true });
        });
      }
      // 分栏拖拽、窗口缩放、两侧栏收放都会改变画布可视宽，宽度要跟着重算
      const stageEl = $("splitCanvasStage");
      if (stageEl && typeof ResizeObserver === "function" && !stageResizeObserver) {
        stageResizeObserver = new ResizeObserver(() => {
          const sheetNow = stageEl.querySelector(".split-canvas-sheet");
          if (sheetNow) syncSheetWidth(stageEl, sheetNow);
        });
        stageResizeObserver.observe(stageEl);
      }
    }

    return {
      isOpen,
      setOpen,
      setPage,
      syncPaper,
      renderCanvas,
      focusQuestionOnCanvas,
      bindEvents,
      getPageIdx: () => pageIdx,
    };
  }

  return {
    ACTIVE_STATUSES,
    STAGE_LABELS,
    emptyCanvasPresentation,
    boxRectPercent,
    questionBoxTone,
    sourceFrames,
    pageBoxesForPage,
    findFirstPageForQuestion,
    computeStepperState,
    createController,
  };
});
