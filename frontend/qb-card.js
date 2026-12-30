/* 题有据单源题卡构建器（#96 / #97）：题库卡片、画板题卡与打印预览共用同一份 DOM 结构、槽位分流、列数与物理 mm 尺寸换算。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QBCard = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function (root) {
  "use strict";

  const OPTION_KEYS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  const OPTION_KEY_SET = new Set(OPTION_KEYS);
  const MM_TO_PX = 96 / 25.4;
  const DEFAULT_FONT_SIZE = "12pt";
  const FIGURE_WIDTH_MIN_MM = 5;
  const FIGURE_WIDTH_MAX_MM = 178;
  const DEFAULT_STEM_FIG_MM = 74;
  const DEFAULT_OPTION_FIG_MM = 38;
  const DEFAULT_SOURCE_IMAGE_MM = 148;
  const XHTML_NS = "http://www.w3.org/1999/xhtml";

  let cachedCssPromise = null;

  function mmToPx(mm) {
    const value = Number(mm);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return value * MM_TO_PX;
  }

  function pxToMm(px) {
    const value = Number(px);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round((value / MM_TO_PX) * 10) / 10;
  }

  function clampWidthMm(mm) {
    const value = Number(mm);
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round(Math.max(FIGURE_WIDTH_MIN_MM, Math.min(FIGURE_WIDTH_MAX_MM, value)) * 10) / 10;
  }

  function normalizeSlot(raw) {
    const text = String(raw || "").trim();
    if (!text) return "stem";
    const upper = text.toUpperCase();
    if (OPTION_KEY_SET.has(upper)) return upper;
    const lower = text.toLowerCase();
    if (lower === "answer" || lower === "analysis") return "answer";
    return "stem";
  }

  function figureWidthMmFromRecord(fig) {
    if (!fig || typeof fig !== "object") return null;
    const raw = fig.width_mm ?? fig.figure_width_mm;
    if (raw === null || raw === undefined || raw === "") return null;
    return clampWidthMm(raw);
  }

  function extractMedia(question) {
    if (!question || typeof question !== "object") return [];
    const content = question.content && typeof question.content === "object" ? question.content : question;
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const sourceImages = Array.isArray(content.question_images) ? content.question_images : [];
    const qid = question.id || content.id || "";
    const out = [];
    const seen = new Set();

    const pushItem = (entry) => {
      const url = String(entry.url || "").trim();
      if (!url) return;
      const dedupeKey = `${entry.slot}|${url}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      out.push({ ...entry, url });
    };

    figures.forEach((fig, idx) => {
      if (fig && typeof fig === "object") {
        if (String(fig.position || "").toLowerCase() === "answer" || fig.missing) return;
      }
      const slot = normalizeSlot(fig && typeof fig === "object" ? fig.slot : "stem");
      if (slot === "answer") return;
      const fileName = typeof fig === "object" && fig ? (fig.file || fig.name || `figure-${idx + 1}.png`) : "";
      const url = typeof fig === "string"
        ? fig
        : ((fig && fig.url) || (qid && fileName ? `/api/library/${qid}/figures/${encodeURIComponent(fileName)}` : ""));
      const figId = (fig && typeof fig === "object" && (fig.id || fig.candidate_key || fig.file || fig.name))
        ? String(fig.id || fig.candidate_key || fig.file || fig.name)
        : `fig-${slot}-${idx}`;
      const label = slot === "stem" ? `配图 ${idx + 1}` : `选项 ${slot} 配图`;
      pushItem({
        url,
        slot,
        figId,
        figIndex: idx,
        label,
        widthMm: figureWidthMmFromRecord(fig),
        caption: fig && typeof fig === "object" && typeof fig.caption === "string" ? fig.caption.trim() : "",
        number: fig && typeof fig === "object" && typeof fig.number === "string" ? fig.number.trim() : "",
        layout: fig && typeof fig === "object" && typeof fig.layout === "string" ? fig.layout.trim() : "",
        isOriginalCrop: false,
      });
    });

    const isSourceImageMode = String(content.body_mode || "").toLowerCase() === "source_image";
    sourceImages.forEach((img, idx) => {
      if (typeof img === "object" && img && !img.url && !isSourceImageMode) return;
      const fileName = typeof img === "object" && img ? (img.file || img.name || `question-${idx + 1}.png`) : "";
      const url = typeof img === "string"
        ? img
        : ((img && img.url) || (qid && fileName ? `/api/library/${qid}/question-images/${encodeURIComponent(fileName)}` : ""));
      pushItem({
        url,
        slot: "stem",
        figId: `src-${idx}`,
        figIndex: -1 - idx,
        label: `原图 ${idx + 1}`,
        widthMm: null,
        caption: "",
        number: "",
        layout: "block",
        isOriginalCrop: true,
      });
    });

    return out;
  }

  function requestedColumns(layout, count) {
    if (root && root.ExamLayout && typeof root.ExamLayout.requestedColumns === "function") {
      return root.ExamLayout.requestedColumns(layout, count);
    }
    if (layout === "vertical") return 1;
    if (layout === "single_row") return Math.max(1, Math.min(count || 1, 5));
    if (layout === "four") return count <= 4 ? Math.max(1, count) : 2;
    if (layout === "two") return Math.min(2, Math.max(1, count || 1));
    return 0;
  }

  function resolveOptionColumns(options, figures, {
    optionLayout = "auto",
    expectedCount,
    containerWidthPx = 672,
  } = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const figs = Array.isArray(figures) ? figures : [];
    const keys = root && root.QBRender && typeof root.QBRender.shownOptionKeys === "function"
      ? root.QBRender.shownOptionKeys(opts, figs, expectedCount)
      : OPTION_KEYS.filter((k) => String(opts[k] ?? "").trim() || figs.some((f) => normalizeSlot(f?.slot) === k));
    const count = keys.length;
    if (count <= 1) return 1;

    let columns = requestedColumns(optionLayout, count);
    if (!columns) {
      if (root && root.QBRender && typeof root.QBRender.optionColumns === "function") {
        columns = root.QBRender.optionColumns(opts, figs, expectedCount, optionLayout);
      } else {
        const hasOptionFigs = figs.some((f) => OPTION_KEY_SET.has(normalizeSlot(f?.slot)));
        columns = hasOptionFigs ? Math.min(2, count) : (count >= 4 ? 4 : Math.min(2, count));
      }
    }
    if (count > 4 && columns === 4 && optionLayout !== "single_row") {
      columns = 2;
    }
    // 响应式容器宽度降级（与 library.css:1546/1550 及 styles.css 窄屏规则一致）
    const widthPx = Number(containerWidthPx) || 672;
    if (widthPx < 280) {
      columns = 1;
    } else if (widthPx < 460 && columns > 2) {
      columns = 2;
    }
    return Math.max(1, Math.min(columns, count));
  }

  function resolveFigureCssSize(mediaItem, {
    defaultWidthPx = 0,
    maxWidthPx = 672,
    maxHeightPx = 0,
    clampExplicitToBox = false,
    figureWidthsMm = null,
    isOption = false,
    isImageOnly = false,
  } = {}) {
    const overrideMm = figureWidthsMm && mediaItem.figId && figureWidthsMm[mediaItem.figId] != null
      ? clampWidthMm(figureWidthsMm[mediaItem.figId])
      : null;
    const explicitMm = overrideMm ?? (mediaItem.widthMm != null ? clampWidthMm(mediaItem.widthMm) : null);
    let targetW;
    if (explicitMm !== null) {
      targetW = mmToPx(explicitMm);
    } else if (defaultWidthPx > 0) {
      targetW = defaultWidthPx;
    } else if (isImageOnly || mediaItem.isOriginalCrop) {
      targetW = mmToPx(DEFAULT_SOURCE_IMAGE_MM);
    } else if (isOption) {
      targetW = mmToPx(DEFAULT_OPTION_FIG_MM);
    } else {
      targetW = mmToPx(DEFAULT_STEM_FIG_MM);
    }
    targetW = Math.max(mmToPx(FIGURE_WIDTH_MIN_MM), Math.min(maxWidthPx, targetW));
    const nw = Number(mediaItem.naturalWidth) || 0;
    const nh = Number(mediaItem.naturalHeight) || 0;
    const mh = maxHeightPx > 0 ? maxHeightPx : (isOption ? Math.round(targetW * 1.1) : Math.round(targetW * 1.25));
    let w = targetW;
    let h = nw > 0 && nh > 0 ? (w * nh) / nw : Math.round(targetW * 0.68);
    if (h > mh && mh > 0 && (explicitMm === null || clampExplicitToBox)) {
      h = mh;
      if (nw > 0 && nh > 0) w = (h * nw) / nh;
    }
    if (w > maxWidthPx && maxWidthPx > 0) {
      w = maxWidthPx;
      if (nw > 0 && nh > 0) h = (w * nh) / nw;
    }
    return {
      widthPx: Math.max(24, Math.round(w)),
      heightPx: Math.max(24, Math.round(h)),
      widthMm: (explicitMm !== null && !clampExplicitToBox) ? explicitMm : pxToMm(w),
      hasExplicitMm: explicitMm !== null && !clampExplicitToBox,
    };
  }

  function defaultRenderMath(container, text) {
    const raw = String(text ?? "");
    if (root && root.QBRender && typeof root.QBRender.renderTypeset === "function") {
      root.QBRender.renderTypeset(container, raw);
      return;
    }
    container.textContent = raw;
  }

  function buildDom(question, opts = {}) {
    const doc = opts.document || (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("QBCard.buildDom requires a DOM document");

    const xhtml = opts.xhtml === true;
    const make = (tag, className = "") => {
      const el = xhtml && typeof doc.createElementNS === "function"
        ? doc.createElementNS(XHTML_NS, tag)
        : doc.createElement(tag);
      if (className) el.className = className;
      return el;
    };

    const content = question && question.content && typeof question.content === "object"
      ? question.content
      : (question || {});
    const rawStem = String(content.stem || "").trim();
    const optionsMap = content.options && typeof content.options === "object" ? content.options : {};
    const allMedia = Array.isArray(opts.media) ? opts.media : extractMedia(question);
    const stemMedia = allMedia.filter((m) => normalizeSlot(m.slot) === "stem");
    const optionMediaByKey = {};
    allMedia.forEach((m) => {
      const slot = normalizeSlot(m.slot);
      if (OPTION_KEY_SET.has(slot)) {
        if (!optionMediaByKey[slot]) optionMediaByKey[slot] = [];
        optionMediaByKey[slot].push(m);
      }
    });

    const optKeys = OPTION_KEYS.filter(
      (k) => String(optionsMap[k] ?? "").trim() || (optionMediaByKey[k] && optionMediaByKey[k].length > 0),
    );
    const isSourceImageMode = String(content.body_mode || "").toLowerCase() === "source_image"
      || (!rawStem && optKeys.length === 0 && allMedia.length > 0);
    const isImageOnly = !rawStem && optKeys.length === 0 && allMedia.length > 0;
    const independentFigures = Boolean(opts.independentFigures) && !isSourceImageMode && !isImageOnly;

    const widthPx = Math.max(240, Math.round(Number(opts.widthPx) || mmToPx(178)));
    const showHeader = opts.showHeader !== false;
    const showBadges = opts.showBadges !== false;
    const renderMath = typeof opts.renderMath === "function" ? opts.renderMath : defaultRenderMath;
    const layoutMode = isImageOnly
      ? "column"
      : (opts.layoutMode === "row" && stemMedia.length > 0 ? "row" : "column");
    const figureWidthsMm = opts.figureWidthsMm || null;

    const host = doc.createElement("div");
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${widthPx}px;pointer-events:none;z-index:-1;`;

    const card = make("div", "qb-card qb-question");
    if (xhtml) card.setAttribute("xmlns", XHTML_NS);
    card.style.width = `${widthPx}px`;
    if (opts.fontSize) {
      card.style.setProperty("--qb-fs", typeof opts.fontSize === "number" ? `${opts.fontSize}px` : String(opts.fontSize));
    }
    if (question && question.id) card.dataset.questionId = String(question.id);

    if (showHeader) {
      const sourceText = String(question?.source_filename || question?.origin || content.origin || "").trim();
      // 白板题卡已在左上角标题栏显示题号；showBadges=false 时只保留右侧来源，避免题号与题型重复。
      if (showBadges || sourceText) {
        const head = make("div", "qb-card-head");
        const headLeft = make("div", "qb-card-head-left");
        if (showBadges) {
          const numText = question?.number ? `第 ${question.number} 题` : (question?.display_name || "题目");
          const rawType = String(question?.question_type || content.question_type || "").toLowerCase();
          const typeLabel = String(question?.question_type_label || "").trim();
          const showType = Boolean(typeLabel) && rawType !== "other" && rawType !== "unknown" && typeLabel.toLowerCase() !== "other";
          const numBadge = make("span", "qb-card-badge");
          numBadge.textContent = numText;
          headLeft.appendChild(numBadge);
          if (showType) {
            const typeBadge = make("span", "qb-card-type-badge");
            typeBadge.textContent = typeLabel;
            headLeft.appendChild(typeBadge);
          } else if (isImageOnly) {
            const imgBadge = make("span", "qb-card-type-badge");
            imgBadge.textContent = "原卷裁片";
            headLeft.appendChild(imgBadge);
          }
        }
        head.appendChild(headLeft);
        if (sourceText) {
          const srcEl = make("span", "qb-card-source");
          srcEl.textContent = sourceText;
          head.appendChild(srcEl);
        }
        card.appendChild(head);
      }
    }

    const body = make("div", layoutMode === "row" ? "qb-card-body is-row" : "qb-card-body");
    const mainCol = make("div", "qb-card-main");
    let computedCols = 0;

    const buildFigureNode = (mediaItem, globalIdx, { isOption = false, maxW = widthPx - 44, maxH = 0, defaultW = 0 } = {}) => {
      const dims = resolveFigureCssSize(mediaItem, {
        defaultWidthPx: defaultW,
        maxWidthPx: maxW,
        maxHeightPx: maxH,
        clampExplicitToBox: Boolean(opts.clampExplicitToBox),
        figureWidthsMm,
        isOption,
        isImageOnly,
      });

      if (independentFigures) {
        const anchor = make("div", "qb-fig-anchor");
        anchor.dataset.wbFigAnchor = mediaItem.slot;
        anchor.dataset.wbFigId = mediaItem.figId;
        anchor.dataset.wbFigureIdx = String(globalIdx);
        anchor.dataset.wbFigSlot = mediaItem.slot;
        anchor.dataset.widthMm = String(dims.widthMm);
        anchor.style.width = `${dims.widthPx}px`;
        anchor.style.height = `${dims.heightPx}px`;
        return anchor;
      }

      const fig = make("figure", dims.hasExplicitMm ? "qb-figure has-custom-width" : "qb-figure");
      fig.dataset.figSlot = mediaItem.slot;
      fig.dataset.wbFigId = mediaItem.figId;
      fig.dataset.wbFigureIdx = String(globalIdx);
      if (dims.hasExplicitMm) {
        fig.dataset.widthMm = String(dims.widthMm);
        fig.style.setProperty("--fig-width-mm", `${dims.widthMm}mm`);
      }

      const src = mediaItem.dataUrl || mediaItem.url || "";
      if (src) {
        const img = make("img");
        img.dataset.wbFigureIdx = String(globalIdx);
        img.dataset.wbFigId = mediaItem.figId;
        img.dataset.wbFigSlot = mediaItem.slot;
        if (dims.hasExplicitMm) img.dataset.figureWidth = String(dims.widthMm);
        img.setAttribute("src", src);
        img.setAttribute("alt", mediaItem.label || (isOption ? `选项 ${mediaItem.slot} 配图` : "题干配图"));
        img.style.width = `${dims.widthPx}px`;
        if (mediaItem.naturalWidth > 0 && mediaItem.naturalHeight > 0) {
          img.style.height = `${dims.heightPx}px`;
        }
        fig.appendChild(img);
      } else {
        const ph = make("div");
        ph.dataset.wbFigureIdx = String(globalIdx);
        ph.style.width = `${dims.widthPx}px`;
        ph.style.height = `${dims.heightPx}px`;
        fig.appendChild(ph);
      }

      if (mediaItem.caption) {
        const cap = make("figcaption", "qb-figure-caption");
        cap.textContent = mediaItem.caption;
        fig.appendChild(cap);
      }
      return fig;
    };

    const indexByMedia = new Map(allMedia.map((m, idx) => [m, idx]));

    if (!isImageOnly) {
      const stemWrap = make("div", "qb-stem");
      stemWrap.dataset.wbRegion = "stem";
      const stemBody = make("div", "qb-stem-body");
      renderMath(stemBody, rawStem || "（暂无文字题干）");
      stemWrap.appendChild(stemBody);
      mainCol.appendChild(stemWrap);

      if (optKeys.length > 0) {
        const innerTextW = layoutMode === "row"
          ? Math.max(220, widthPx - 48 - (Number(opts.figureWidth) || mmToPx(DEFAULT_STEM_FIG_MM)))
          : Math.max(220, widthPx - 32);
        computedCols = resolveOptionColumns(optionsMap, allMedia, {
          optionLayout: opts.optionLayout || "auto",
          expectedCount: content.expected_option_count,
          containerWidthPx: innerTextW,
        });
        const optList = make("ol", `qb-options cols-${computedCols}`);
        optList.dataset.cols = String(computedCols);
        const optColMaxW = Math.max(72, Math.floor((innerTextW - (computedCols - 1) * 20) / computedCols) - 24);
        optKeys.forEach((key) => {
          const li = make("li", "qb-option");
          li.dataset.wbOptionKey = key;
          li.dataset.wbOptionText = String(optionsMap[key] || "").trim().slice(0, 60);
          const labelEl = make("span", "qb-option-label");
          labelEl.textContent = `${key}.`;
          const bodyEl = make("span", "qb-option-body");
          renderMath(bodyEl, String(optionsMap[key] ?? ""));
          li.appendChild(labelEl);
          li.appendChild(bodyEl);

          const slotFigs = optionMediaByKey[key] || [];
          slotFigs.forEach((m) => {
            const gIdx = indexByMedia.get(m) ?? 0;
            li.appendChild(buildFigureNode(m, gIdx, { isOption: true, maxW: optColMaxW }));
          });
          optList.appendChild(li);
        });
        mainCol.appendChild(optList);
      }
      body.appendChild(mainCol);
    }

    if (stemMedia.length > 0) {
      const useTwoCol = layoutMode === "column" && stemMedia.length >= 2 && !isImageOnly;
      const figClass = layoutMode === "row"
        ? "qb-figures is-side-col"
        : (useTwoCol ? "qb-figures is-two-col" : "qb-figures");
      const figCol = make("div", figClass);
      const explicitDefaultW = Number(opts.figureWidth) > 0 ? Number(opts.figureWidth) : 0;
      if (layoutMode === "row" && explicitDefaultW > 0) {
        figCol.style.width = `${Math.round(explicitDefaultW + 12)}px`;
      }
      const itemMaxW = layoutMode === "row" && explicitDefaultW > 0
        ? explicitDefaultW
        : (useTwoCol
          ? Math.max(120, Math.floor((widthPx - 44 - 16) / 2))
          : Math.max(120, widthPx - 44));
      const itemMaxH = !isImageOnly && Number(opts.maxFigureHeightPx) > 0 ? Number(opts.maxFigureHeightPx) : 0;
      stemMedia.forEach((m) => {
        const gIdx = indexByMedia.get(m) ?? 0;
        figCol.appendChild(buildFigureNode(m, gIdx, {
          isOption: false,
          maxW: itemMaxW,
          maxH: itemMaxH,
          defaultW: explicitDefaultW,
        }));
      });
      body.appendChild(figCol);
    }

    card.appendChild(body);
    host.appendChild(card);

    return {
      host,
      card,
      media: allMedia,
      stemMedia,
      optionMediaByKey,
      optionColumns: computedCols,
      independentFigures,
      isSourceImageMode,
    };
  }

  async function getCardCssText() {
    if (cachedCssPromise) return cachedCssPromise;
    cachedCssPromise = (async () => {
      if (typeof fetch === "function") {
        try {
          const resp = await fetch("/qb-card.css");
          if (resp && resp.ok) {
            const txt = await resp.text();
            if (txt && txt.includes(".qb-card")) return txt;
          }
        } catch (_) {
          /* fallback below */
        }
      }
      return FALLBACK_CARD_CSS;
    })();
    return cachedCssPromise;
  }

  const FALLBACK_CARD_CSS = [
    ":root{--qb-fs:12pt;--qb-line-height:1.65;}",
    ".qb-card{box-sizing:border-box;background:#fff;border:1px solid #d5e0db;border-left:4px solid #157a5e;border-radius:12px;overflow:hidden;color:#161b22;font-family:\"HarmonyOS Sans SC\",\"Noto Sans SC\",\"Microsoft YaHei UI\",\"PingFang SC\",sans-serif;font-size:var(--qb-fs,12pt);line-height:var(--qb-line-height,1.65);}",
    ".qb-card-head{display:flex;align-items:center;justify-content:space-between;gap:.625em;padding:.5em 1em;background:#f7faf8;border-bottom:1px solid #e6ede9;}",
    ".qb-card-head-left{display:flex;align-items:center;gap:.375em;min-width:0;}",
    ".qb-card-badge{display:inline-flex;align-items:center;padding:.125em .5em;border-radius:999px;background:#ebf5f0;color:#0e5c47;font-size:.75em;font-weight:700;white-space:nowrap;}",
    ".qb-card-type-badge{display:inline-flex;align-items:center;padding:.125em .45em;border-radius:999px;background:#eef2f1;color:#475569;font-size:.72em;font-weight:500;white-space:nowrap;}",
    ".qb-card-source{font-size:.72em;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:15em;}",
    ".qb-card-body{display:flex;flex-direction:column;align-items:stretch;gap:.75em;padding:.85em 1em .95em;}",
    ".qb-card-body.is-row{flex-direction:row;align-items:flex-start;gap:1em;}",
    ".qb-card-main{flex:1 1 0%;min-width:0;}",
    ".qb-card .qb-stem{font-size:var(--qb-fs,12pt);line-height:var(--qb-line-height,1.65);color:#161b22;word-break:break-word;}",
    ".qb-card .qb-stem-body{white-space:pre-wrap;min-width:0;overflow-wrap:anywhere;}",
    ".qb-card .qb-stem-body p{margin:0 0 .375em 0;}.qb-card .qb-stem-body p:last-child{margin-bottom:0;}",
    ".qb-card .qb-options{list-style:none;margin:.55em 0 0;padding:0;display:grid;column-gap:1.25em;row-gap:.35em;font-size:var(--qb-fs,12pt);line-height:var(--qb-line-height,1.65);color:#161b22;}",
    ".qb-card .qb-options.cols-5{grid-template-columns:repeat(5,minmax(0,1fr));}",
    ".qb-card .qb-options.cols-4{grid-template-columns:repeat(4,minmax(0,1fr));}",
    ".qb-card .qb-options.cols-3{grid-template-columns:repeat(3,minmax(0,1fr));}",
    ".qb-card .qb-options.cols-2{grid-template-columns:repeat(2,minmax(0,1fr));}",
    ".qb-card .qb-options.cols-1{grid-template-columns:1fr;}",
    ".qb-card .qb-option{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:.32em;row-gap:.3em;align-items:baseline;min-width:0;}",
    ".qb-card .qb-option-label{flex:none;font-weight:700;color:#0e5c47;}",
    ".qb-card .qb-option-body{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;}",
    ".qb-card .qb-option-body p{margin:0;}",
    ".qb-card .qb-option .qb-figure,.qb-card .qb-option .qb-fig-anchor{grid-column:2;justify-self:start;}",
    ".qb-card .qb-figures{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:flex-start;gap:14px;margin:.6em 0 .2em;}",
    ".qb-card .qb-figures.is-side-col{flex-direction:column;flex-wrap:nowrap;justify-content:flex-start;flex-shrink:0;margin:0;gap:8px;}",
    ".qb-card .qb-figures.is-two-col{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;width:100%;margin:0;}",
    ".qb-card .qb-figure{margin:0;padding:4px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;max-width:100%;box-sizing:border-box;}",
    ".qb-card .qb-figure.has-custom-width{flex:0 0 auto;max-width:100%;}",
    ".qb-card .qb-figure img{display:block;max-width:100%;height:auto;object-fit:contain;}",
    ".qb-card .qb-figure.has-custom-width img{width:var(--fig-width-mm);max-width:100%;max-height:none;height:auto;}",
    ".qb-card .qb-figure-caption{margin:4px 0 0;font-size:.82em;line-height:1.35;color:#64748b;text-align:center;}",
    ".qb-card .qb-fig-anchor{box-sizing:border-box;border:1px dashed rgba(21,122,94,.28);border-radius:8px;background:rgba(235,245,240,.22);max-width:100%;flex:0 0 auto;}",
    ".qb-card .qb-bracket{display:inline-block;min-width:2.8em;text-align:center;white-space:nowrap;}",
    ".qb-card .qb-blank{display:inline-block;min-width:3.4em;border-bottom:1.2px solid currentColor;height:1.05em;vertical-align:-.15em;margin:0 .14em;}",
    ".qb-card .qb-parallelogram-symbol{display:inline-block;margin:0 .08em;font-family:\"Segoe UI Symbol\",\"Noto Sans Symbols 2\",sans-serif;font-size:1.05em;line-height:1;}",
    ".qb-card .qb-table-wrap{margin:.5em 0;overflow-x:auto;}",
    ".qb-card .qb-table{border-collapse:collapse;margin:0 auto;white-space:normal;line-height:1.55;font-size:.88em;}",
    ".qb-card .qb-table th,.qb-card .qb-table td{border:1px solid #475569;padding:.25em .55em;text-align:center;vertical-align:middle;}",
    ".qb-card .qb-table th{font-weight:700;background:#f8fafc;}",
  ].join("\n");

  return {
    OPTION_KEYS,
    MM_TO_PX,
    DEFAULT_FONT_SIZE,
    FIGURE_WIDTH_MIN_MM,
    FIGURE_WIDTH_MAX_MM,
    mmToPx,
    pxToMm,
    clampWidthMm,
    normalizeSlot,
    extractMedia,
    requestedColumns,
    resolveOptionColumns,
    resolveFigureCssSize,
    buildDom,
    getCardCssText,
    FALLBACK_CARD_CSS,
  };
});
