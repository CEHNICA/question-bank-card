/* Saved answer overlays are separate from the published question and its source. */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LibrarySolutions = api;
})(typeof window === "undefined" ? globalThis : window, () => {
  "use strict";
  const text = value => String(value ?? "");
  function hasContent(value) {
    return Boolean(text(value?.answer).trim() || text(value?.analysis).trim() || value?.figures?.length);
  }
  function selected(item, { ai_answers = false } = {}) {
    if (item.solution_revision !== "origin" && item.solution && hasContent(item.solution)) return { content: item.solution, ai: false, edited: true };
    const original = item.content || {};
    if (text(original.answer).trim()) return { content: { ...original, figures: [] }, ai: false };
    const ai = ai_answers ? item.ai_answer : null;
    if (hasContent(ai)) return { content: ai, ai: true };
    return text(original.analysis).trim() ? { content: { ...original, figures: [] }, ai: false } : null;
  }
  function completeness(item, options) {
    const value = selected(item, options)?.content;
    if (!hasContent(value)) return "missing";
    return text(value.analysis).trim() || value.figures?.length ? "ready" : "result_only";
  }
  function fixedSelections(values, ids) {
    const selected = new Set(ids || []);
    return Object.fromEntries(Object.entries(values || {}).filter(([id, revision]) => selected.has(id) && typeof revision === "string" && revision));
  }
  function draftSelections(values, ids) {
    const fixed = fixedSelections(values, ids);
    return Object.fromEntries((ids || []).map(id => [id, fixed[id] || "origin"]));
  }
  const FIGURE_LAYOUTS = ["auto", "block", "left", "right"];
  function figuresOf(value) {
    return (Array.isArray(value?.figures) ? value.figures : []).map(figure => {
      const display_width = Math.round(Math.max(5, Math.min(178, Number(figure.display_width) || 20)) * 100) / 100;
      const layout = FIGURE_LAYOUTS.includes(figure.layout) ? figure.layout : "auto";
      const sourceWidth = Number(figure.width);
      const sourceHeight = Number(figure.height);
      return { ...figure,
        display_width,
        display_height: sourceWidth > 0 && sourceHeight > 0 ? display_width * sourceHeight / sourceWidth : null,
        layout,
        position: ["answer", "before", "after", "paragraph"].includes(figure.position) ? figure.position : "after",
        paragraph: Math.max(0, Math.min(1000, Math.floor(Number(figure.paragraph) || 0))) };
    });
  }
  // auto：竖着的高图（且没有宽到铺满正文）放到右上角让文字绕过去；横图仍整行。
  // 老解析没有 width/height 时不猜，保持原来的整行。
  function resolvedLayout(figure) {
    if (FIGURE_LAYOUTS.includes(figure.layout) && figure.layout !== "auto") return figure.layout;
    if (figure.display_height >= 80 && figure.display_width <= 100) return "right";
    return "block";
  }
  // 纸面面板：图放在右上/左上，第一段文字排在另一边，其余段落回到整行。
  // 真正的 CSS float 在 Word 分页和 custom paginator 里都不稳，所以纸面用
  // 无边框两列表格模拟；屏幕仍用 .is-float-*。
  function panelWidth(figure, fontSize = 12) {
    // 字号越大，字越宽；图再占 75mm，左边就只剩十五六个字。按字号收图宽，
    // 保证 12/14/16 磅时文字列都还有约 17–21 个汉字。
    const maxWidth = fontSize >= 16 ? 67 : fontSize >= 14 ? 72 : 75;
    let width = Math.min(Number(figure.display_width) || 70, maxWidth);
    const pxWidth = Number(figure.width);
    const pxHeight = Number(figure.height);
    if (pxWidth > 0 && pxHeight > 0) {
      const height = width * pxHeight / pxWidth;
      if (height > 120) width = 120 * pxWidth / pxHeight;
    }
    return Math.max(35, Math.round(width * 10) / 10);
  }
  function paperPanelChoice(figures, parts, value, QB, fontSize = 12) {
    if (!parts.length) return null;
    const analysisLength = text(value.analysis).trim().length;
    for (const figure of figures) {
      if (resolvedLayout(figure) === "block") continue;
      if (figure.layout === "auto" && analysisLength < 100) continue;
      const index = figure.position === "before"
        ? 0
        : figure.position === "after"
          ? parts.length - 1
          : Math.max(0, Math.min(parts.length - 1, figure.paragraph));
      const width = panelWidth(figure, fontSize);
      const pxWidth = Number(figure.width);
      const pxHeight = Number(figure.height);
      const height = pxWidth > 0 && pxHeight > 0 ? width * pxHeight / pxWidth : (figure.display_height || 0);
      if (!(height > 0)) continue;
      // 图旁边能放多少字：按当前字号一行多少字 × 图高能放多少行。
      // 只问「第一段多长」会做出两种难看版式：短段落旁边一大片空白、
      // 长段落被挤成一条细缝。这里按比例挑 1–N 段，填到图高的 55% 左右。
      const textWidth = Math.max(40, 166.78 - width - 4);
      const lineMm = Math.max(4, fontSize * 1.7 * 25.4 / 72);
      const charMm = Math.max(2.6, fontSize * 0.3528);
      const capacity = Math.max(1, Math.floor(height / lineMm)) * Math.max(8, Math.floor(textWidth / charMm));
      let count = 0;
      let chars = 0;
      for (let cursor = index; cursor < parts.length; cursor += 1) {
        const part = parts[cursor];
        if (!part) break;
        if (/\$\$|\\\[/.test(part.text)) break;
        if (typeof QB?.findTables === "function" && QB.findTables(part.text).length) break;
        const length = part.text.trim().length;
        if (!length) continue;
        if (chars + length > capacity * 1.15) break;
        chars += length;
        count += 1;
        if (chars >= capacity * 0.55) break;
      }
      if (!count || chars < capacity * 0.45) continue;
      return { figure, index, count, width };
    }
    return null;
  }
  function editable(value = {}) { return { answer: text(value.answer), analysis: text(value.analysis), figures: figuresOf(value) }; }
  function payload(value) {
    return { answer: text(value.answer), analysis: text(value.analysis), figures: figuresOf(value).map(({ id, display_width, layout, position, paragraph }) => ({ id, display_width, layout, position, paragraph })) };
  }
  function signature(value) { return JSON.stringify(payload(value)); }
  function editorInitial(item, response = {}) {
    const manual = response.solution || (item.solution_revision === "origin" ? null : item.solution);
    if (manual) return { value: editable(manual), saved: signature(manual), ai_fields: [], ai_stale: false };
    const original = { ...editable(response.origin || item.content || {}), figures: [] };
    const value = editable(original), ai_fields = [];
    // The solution endpoint validates the publication/fingerprint binding.
    // An unvalidated catalogue ai_answer must never silently enter the fields.
    const ai = response.ai_answer_stale ? null : response.ai_answer;
    for (const field of ["answer", "analysis"]) if (!text(value[field]).trim() && text(ai?.[field]).trim()) { value[field] = text(ai[field]); ai_fields.push(field); }
    return { value, saved: signature(original), ai_fields, ai_stale: Boolean(response.ai_answer_stale), ai_error: text(response.ai_answer_error) };
  }
  function jobLabel(job = {}) {
    if (job.cancelled || job.terminal_reason === "cancelled" || job.status === "cancelled") return "已取消，勾选可重试";
    if (job.timed_out || job.terminal_reason === "timed_out" || job.status === "timed_out") return "处理超时，勾选可重试";
    if (job.status === "failed") return "处理失败，勾选可重试";
    if (["done", "completed", "succeeded", "success"].includes(job.status)) return job.result ? "初稿已到，保存后出卷" : "任务结束，暂无初稿";
    if (job.executor === "assistant") return "保留旧生成任务，未自动重新提交";
    return job.status === "running" ? "AI 正在解题" : "AI 任务排队中";
  }
  // Split the analysis on blank lines while keeping each paragraph's offset in
  // the whole field. A preview that tracks a selection needs those offsets to
  // be global: paragraph 2 and 3 must not restart at zero.
  function analysisParagraphs(value) {
    const source = text(value);
    const parts = [];
    const pattern = /\n\s*\n/g;
    let cursor = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const chunk = source.slice(cursor, match.index);
      if (chunk.trim()) parts.push({ text: chunk, offset: cursor });
      cursor = match.index + match[0].length;
    }
    const tail = source.slice(cursor);
    if (tail.trim()) parts.push({ text: tail, offset: cursor });
    return parts;
  }

  // `subQuestions` is a screen-only display layer. It is opt-in so the print
  // and PDF path, which shares this function, keeps its current pagination:
  // the stored string, the paragraph numbering and the image anchors are all
  // identical either way. `trackSource` is only for the editing preview; it
  // adds data attributes for the display caret and never reaches a payload.
  function render(container, value, { node, QB, label = true, empty = "尚未补充答案解析",
    subQuestions = false, trackSource = false, allowFloats = true, paperPanel = false, fontSize = 12 } = {}) {
    container.replaceChildren();
    if (!hasContent(value)) { container.append(node("p", "helper", empty)); return; }
    const allFigures = figuresOf(value);
    const answerFigures = allFigures.filter(figure => figure.position === "answer");
    const figures = allFigures.filter(figure => figure.position !== "answer");
    const makeFigure = (figure, layout) => {
      const box = node("figure", `solution-figure${layout === "left" || layout === "right" ? ` is-float-${layout}` : ""}`);
      box.dataset.layout = layout;
      if (Number.isFinite(figure.display_height)) box.dataset.height = String(Math.round(figure.display_height * 10) / 10);
      const image = node("img"); image.src = figure.url; image.alt = figure.position === "answer" ? "答案配图" : "答案解析配图";
      image.loading = "eager"; image.dataset.solutionWidth = String(figure.display_width);
      if (layout === "left" || layout === "right") {
        // 浮动图最多占正文的 46%，剩下的留给文字；老师填的毫米数在此以内照用。
        box.style.maxWidth = `min(${figure.display_width}mm, 46%)`;
        image.style.width = "100%";
      } else {
        image.style.width = `${figure.display_width}mm`;
      }
      image.style.maxWidth = "100%"; image.style.height = "auto";
      box.append(image);
      return box;
    };
    if (text(value.answer).trim() || answerFigures.length) {
      const answer = node("div", "solution-result");
      if (label) answer.append(node("strong", "solution-label", "答案："));
      if (text(value.answer).trim()) {
        const parts = subQuestions ? QB.subQuestionParts?.(value.answer) : null;
        if (parts && parts.length) {
          const list = node("div", "qb-subquestions");
          // 1.25.38：分成小问显示时，这一层也要带上 data-qb-field，并把每一问的
          // 源偏移交给 renderTypeset。原来只有「没有小问」那条分支带标记，于是
          // 答案里有 (1)(2) 时，编辑器根本找不到答案区，还多画一行「答案：（当前为空）」。
          if (trackSource) list.dataset.qbField = "answer";
          parts.forEach((part) => {
            const item = node("div", "qb-subquestion");
            if (part.lead) { const lead = node("span", "qb-subquestion-lead"); QB.renderTypeset(lead, part.lead, trackSource ? { trackSource: true, sourceOffset: 0 } : undefined); item.append(lead); }
            item.append(node("span", "qb-subquestion-label", part.label));
            const body = node("span", "qb-subquestion-body");
            QB.renderTypeset(body, part.body, trackSource ? { trackSource: true, sourceOffset: part.offset } : undefined);
            item.append(body);
            list.append(item);
          });
          answer.append(list);
        } else if (trackSource) {
          // One owner element for the whole field: previewSelection resolves the
          // scope with the first match, so per-paragraph ownership would break
          // everything after the first paragraph.
          const body = node("span");
          body.dataset.qbField = "answer";
          QB.renderTypeset(body, value.answer, { trackSource: true, sourceOffset: 0 });
          answer.append(body);
        } else {
          // 选择题的答案就是一串字母（"A" / "AB" / "ABFG"），不是公式。项目里早就有这条规矩：
          // exam-export.js 导出时对 /^\s*[A-H]{1,8}\s*$/ 的答案走 literal 分支
          // （"choice answers stay upright text"），Word 里的答案因此是正体。
          const source = text(value.answer).trim();
          if (/^[A-H]{1,8}$/.test(source)) answer.append(node("span", "", source));
          else { const body = node("span"); QB.renderTypeset(body, value.answer); answer.append(body); }
        }
      } else if (trackSource) {
        const body = node("span");
        body.dataset.qbField = "answer";
        answer.append(body);
      }
      answerFigures.forEach(figure => answer.append(makeFigure(figure, "block")));
      container.append(answer);
    }
    const parts = analysisParagraphs(value.analysis);
    // 纸面只选一张图做「左文右图」面板；其余图仍整行。屏幕不进入这个分支。
    const panel = paperPanel && !allowFloats ? paperPanelChoice(figures, parts, value, QB, fontSize) : null;
    // 浮动图不是「插在解析末尾」，而是插在它要陪衬的那一段前面。position 仍然
    // 决定陪哪一段：before=第一段，after=最后一段，paragraph=N=第 N 段。
    const floatAnchor = figure => {
      if (!parts.length) return -1;
      if (figure.position === "before") return 0;
      if (figure.position === "after") return parts.length - 1;
      return Math.max(0, Math.min(parts.length - 1, figure.paragraph));
    };
    // 自动排法只在解析够长时环绕：两三行解析旁边杵一张高图，图会比字还长，
    // 下面留一大块空白。老师明确选右上/左上时不受这条限制。
    const autoEligible = text(value.analysis).trim().length >= 100;
    const floatFigures = allowFloats
      ? figures.filter(figure => resolvedLayout(figure) !== "block" && parts.length && (figure.layout !== "auto" || autoEligible))
      : [];
    const blockFigures = figures.filter(figure => !floatFigures.includes(figure) && figure !== panel?.figure);
    // 整行图在「解析前」时仍在「解析：」标签上方；浮动图则从第一段旁边开始。
    blockFigures.filter(figure => figure.position === "before").forEach(figure => {
      container.append(makeFigure(figure, "block"));
    });
    if (parts.length && label) container.append(node("strong", "solution-label", "解析："));
    const analysisHost = trackSource ? node("div", "qb-analysis-field") : container;
    if (trackSource) {
      analysisHost.dataset.qbField = "analysis";
      if (parts.length) container.append(analysisHost);
    }
    const floatsAt = index => floatFigures.filter(figure => floatAnchor(figure) === index);
    const blocksAfter = index => blockFigures.filter(figure => figure.position === "paragraph" && figure.paragraph === index);
    const makePanel = (choice) => {
      const table = node("table", "solution-figure-panel");
      const tbody = node("tbody");
      const row = node("tr");
      const textCell = node("td", "solution-panel-text");
      const figureCell = node("td", "solution-panel-figure");
      parts.slice(choice.index, choice.index + choice.count).forEach(part => {
        const body = node("div", "qb-analysis solution-paragraph");
        QB.renderTypeset(body, part.text);
        textCell.append(body);
      });
      const figure = makeFigure(choice.figure, "block");
      figure.dataset.layout = "panel";
      figure.dataset.solutionWidth = String(choice.width);
      figure.style.maxWidth = `${choice.width}mm`;
      figure.style.margin = "0";
      const image = figure.children[0];
      if (image) { image.style.width = "100%"; image.style.maxWidth = "100%"; }
      figureCell.style.width = `${choice.width + 4}mm`;
      figureCell.append(figure);
      if (choice.figure.layout === "left") row.append(figureCell, textCell);
      else row.append(textCell, figureCell);
      tbody.append(row);
      table.append(tbody);
      return table;
    };
    const panelEnd = panel ? panel.index + panel.count : -1;
    parts.forEach((part, index) => {
      if (panel && panel.index === index) {
        analysisHost.append(makePanel(panel));
        for (let cursor = panel.index; cursor < panelEnd; cursor += 1) {
          blocksAfter(cursor).forEach(figure => analysisHost.append(makeFigure(figure, "block")));
        }
        return;
      }
      if (panel && index > panel.index && index < panelEnd) return;
      const body = node("div", "qb-analysis solution-paragraph");
      QB.renderTypeset(body, part.text, trackSource ? { trackSource: true, sourceOffset: part.offset } : undefined);
      // 图放进段落自己的块里，而不是当段落的兄弟：题目详情和题卡给
      // .qb-analysis 加了 overflow-x:auto，它会形成独立块，外面的浮动图
      // 不会让正文绕排，反而可能压住文字。
      floatsAt(index).forEach(figure => {
        const element = makeFigure(figure, resolvedLayout(figure));
        if (typeof body.prepend === "function") body.prepend(element);
        else body.children.unshift(element);
      });
      analysisHost.append(body);
      blocksAfter(index).forEach(figure => analysisHost.append(makeFigure(figure, "block")));
    });
    const tail = blockFigures.filter(figure => figure.position === "after" || (figure.position === "paragraph" && figure.paragraph >= parts.length));
    const tailHost = parts.length ? analysisHost : container;
    tail.forEach(figure => tailHost.append(makeFigure(figure, "block")));
    if (floatFigures.length) analysisHost.append(node("div", "solution-figure-clear"));
  }
  return Object.freeze({ hasContent, selected, completeness, fixedSelections, draftSelections, figuresOf, resolvedLayout, editable, payload, signature, editorInitial, jobLabel, render });
});
