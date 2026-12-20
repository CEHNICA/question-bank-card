"use strict";
/*
 * 题有据 · Eagle 题库工作台 —— 试题篮「A4 预览」页
 *
 * 这个页面被 iframe 加载，专门做一件事：把试题篮里的题按正式排版引擎
 * （qb-render.js 渲染题面 / exam-layout.js 分页 / exam-export.js 分组）
 * 铺成一张张 A4 纸。
 *
 * 为什么单独一个页面而不是直接塞进 Eagle 主界面：
 *   library.css 是旧版正式题库的排版样式，里面带 body 级全局样式，直接
 *   <link> 进 Eagle 页面会把主界面整片污染。放进 iframe 里，两者各是一份
 *   文档，互不干扰 —— 这也是旧版预览的做法。
 *
 * 口径必须和导出完全一致：
 *   预览用 exam-layout.js 排版，导出（PDF）用后端同一套规则，Word 用
 *   exam-export.js 的分组口径。分组顺序只有 ExamExport.paperGroups 一份
 *   定义 —— 两边各写一份的话，屏幕上看到的「第 N 题」和纸上的对不上。
 */
(function () {
  const QB = window.QBRender;
  const Solutions = window.LibrarySolutions;
  const CHANNEL_READY = "qbc:eagle-print-preview-ready";
  const CHANNEL_PAYLOAD = "qbc:eagle-print-preview";
  const CHANNEL_RESULT = "qbc:eagle-print-preview-result";
  const CHANNEL_OVERRIDES = "qbc:eagle-print-preview-overrides";
  // 预留：父页打开单题答案编辑 —— "qbc:eagle-print-preview-open-solution"

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  const state = {
    items: [],
    options: {},
    guidingEdges: [],
    title: "练习",
    token: 0,
    // 预览里逐题调整的结果。父页面是权威持有者，这里先改先看，再回传。
    overrides: { option_overrides: {}, answer_space_overrides: {}, figure_overrides: {}, question_breaks: [] },
    // 展开着的「调整」面板：重排版后要还开着，不然改一个数面板就自己合上了。
    openTools: new Set(),
    // 被系统夹过的提示（解答题留白下限），跨重排版保留。
    notes: {}
  };

  function post(message) {
    try { window.parent.postMessage(message, "*"); } catch (error) { /* 脱离父页面时忽略 */ }
  }

  function report(text, tone) {
    const bar = document.getElementById("previewStatus");
    if (!bar) return;
    bar.textContent = text;
    bar.dataset.tone = tone || "";
  }

  function normalizeOverrides(options) {
    const overrides = options || {};
    return {
      option_overrides: Object.assign({}, overrides.option_overrides || {}),
      answer_space_overrides: Object.assign({}, overrides.answer_space_overrides || {}),
      figure_overrides: Object.assign({}, overrides.figure_overrides || {}),
      question_breaks: Array.isArray(overrides.question_breaks) ? overrides.question_breaks.slice() : []
    };
  }

  // 预览用的最终选项 = 父页面给的全局设置 + 预览里逐题调整过的。
  function currentOptions() {
    const base = state.options || {};
    const mine = state.overrides;
    return Object.assign({}, base, {
      option_overrides: Object.assign({}, base.option_overrides || {}, mine.option_overrides),
      answer_space_overrides: Object.assign({}, base.answer_space_overrides || {}, mine.answer_space_overrides),
      figure_overrides: Object.assign({}, base.figure_overrides || {}, mine.figure_overrides),
      question_breaks: Array.from(new Set([...(base.question_breaks || []), ...mine.question_breaks]))
    });
  }

  function answerContent(item) {
    if (!Solutions || typeof Solutions.selected !== "function") return null;
    return Solutions.selected(item, { ai_answers: Boolean((state.options || {}).ai_answers) });
  }

  function formatQuestionNumberLabel(number) {
    const text = String(number);
    return text.includes(".") ? text : `${text}.`;
  }

  function answerRow(number, item, inline, displayDepth = 0) {
    const row = node("div", "print-answer-row" + (inline ? " print-answer-inline" : ""));
    row.dataset.questionId = item.id;
    if (displayDepth > 0) row.dataset.handoutDepth = String(displayDepth);
    row.append(node("strong", "", inline ? "" : formatQuestionNumberLabel(number)));
    const body = node("div");
    const selected = answerContent(item);
    Solutions.render(body, selected && selected.content, { node, QB, empty: "（原卷未提供答案解析）", allowFloats: false, paperPanel: true, fontSize: Number(state.options?.font_size) || 12 });
    if (selected && selected.ai) body.prepend(node("span", "print-ai-note", "（AI 参考，未核对）"));
    row.append(body);
    return row;
  }

  // 留白以毫米为单位。每一道题都能调（不再只有解答题）；解答题有硬下限。
  function spaceControl(item, number, options) {
    const Layout = window.ExamLayout || {};
    const isFree = item.question_type === "free_response";
    const floor = isFree ? (Layout.FREE_RESPONSE_MIN || 8) : 0;
    const max = Layout.SPACE_MAX || 200;
    const disabled = options.document === "answers"
      || (options.document === "combined" && options.answer_layout === "inline");

    const wrap = node("div", "print-space-wrap");
    const row = node("div", "print-space-row");
    const label = node("label", "", "留白");
    label.setAttribute("for", `print-space-${item.id}`);
    const input = node("input", "print-space-input");
    input.type = "number";
    input.id = `print-space-${item.id}`;
    input.min = "0";
    input.max = String(max);
    input.step = "1";
    input.setAttribute("aria-label", `第 ${number} 题留白毫米数`);
    const unit = node("span", "print-space-unit", "毫米");
    row.append(label, input, unit);

    const presets = node("div", "print-space-presets");
    presets.setAttribute("role", "group");
    presets.setAttribute("aria-label", `第 ${number} 题留白快捷档位`);
    const hint = node("p", "print-space-hint", "");

    function effective() {
      return typeof Layout.answerSpace === "function"
        ? Layout.answerSpace(item.question_type, item.id, options)
        : 0;
    }
    function isFollowing() {
      return !Object.prototype.hasOwnProperty.call(state.overrides.answer_space_overrides, item.id);
    }
    function apply(mm) {
      if (disabled) return;
      const requested = Math.round(Number(mm));
      if (!Number.isFinite(requested)) return;
      let value = Math.max(0, Math.min(max, requested));
      if (isFree && value < floor) {
        value = floor;
        state.notes[item.id] = `解答题至少留 ${floor} 毫米，已自动补足。`;
      } else {
        delete state.notes[item.id];
      }
      state.overrides.answer_space_overrides[item.id] = value;
      pushOverrides();
      render();
    }
    function follow() {
      if (disabled) return;
      delete state.overrides.answer_space_overrides[item.id];
      delete state.notes[item.id];
      pushOverrides();
      render();
    }

    const followButton = node("button", "", "跟随");
    followButton.type = "button";
    followButton.title = "跟随全卷的留白设置";
    followButton.setAttribute("aria-label", `第 ${number} 题留白跟随全卷`);
    followButton.addEventListener("click", follow);
    presets.append(followButton);
    const presetButtons = [];
    [[0, "无"], [12, "12"], [30, "30"], [60, "60"]].forEach(([value, text]) => {
      const button = node("button", "", text);
      button.type = "button";
      button.dataset.mm = String(value);
      button.setAttribute("aria-label", `第 ${number} 题留白 ${value} 毫米`);
      button.addEventListener("click", () => apply(value));
      presetButtons.push(button);
      presets.append(button);
    });
    input.addEventListener("change", () => apply(input.value));

    const value = effective();
    input.value = String(value);
    input.disabled = disabled;
    followButton.disabled = disabled;
    followButton.setAttribute("aria-pressed", String(isFollowing()));
    presetButtons.forEach(button => {
      button.disabled = disabled;
      button.setAttribute("aria-pressed", String(!isFollowing() && Number(button.dataset.mm) === value));
    });
    if (disabled) {
      hint.textContent = "这份卷子不留答题空间。";
      hint.dataset.tone = "";
    } else if (state.notes[item.id]) {
      hint.textContent = state.notes[item.id];
      hint.dataset.tone = "warn";
    } else if (isFollowing()) {
      hint.textContent = `跟随全卷：当前 ${value} 毫米。`;
      hint.dataset.tone = "";
    } else {
      hint.textContent = `本题单独设定 ${value} 毫米。`;
      hint.dataset.tone = "";
    }

    wrap.append(row, presets, hint);
    return wrap;
  }

  // 逐题调整：选项排版 / 解答留白 / 另起一页。
  // 改动只落在这一次组卷，不动题库原题 —— 和旧版预览里的「调整」一个口径。
  function questionTools(item, number, options) {
    const tools = node("details", "print-question-tools no-print");
    const toggle = node("summary", "", "调整");
    toggle.setAttribute("aria-label", `第 ${number} 题排版操作`);
    tools.append(toggle);

    const actions = node("div", "print-question-actions");
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", `第 ${number} 题排版调整`);

    const layout = node("select", "print-single-layout");
    layout.setAttribute("aria-label", `第 ${number} 题选项排版`);
    [["", "跟随全卷"], ["auto", "自动排版"], ["single_row", "单行横排"], ["four", "一行四个"], ["two", "两行两个"], ["vertical", "单列竖排"], ["tab", "制表位对齐（兼容 EE）"]]
      .forEach(([value, label]) => { const choice = node("option", "", label); choice.value = value; layout.append(choice); });
    layout.value = options.option_overrides[item.id] || "";
    const figures = Array.isArray(item.content && item.content.figures) ? item.content.figures : [];
    const hasOptions = Object.keys((item.content && item.content.options) || {}).length > 0;
    const hasSlotFigures = figures.some(figure => /^[A-H]$/.test(figure.slot));
    layout.hidden = (item.content && item.content.body_mode) === "source_image" || (!hasOptions && !hasSlotFigures);
    layout.addEventListener("change", () => {
      if (layout.value) state.overrides.option_overrides[item.id] = layout.value;
      else delete state.overrides.option_overrides[item.id];
      pushOverrides();
      render();
    });

    const space = spaceControl(item, number, options);

    const pageBreak = node("button", "print-full", state.overrides.question_breaks.includes(item.id) ? "取消另起页" : "另起一页");
    pageBreak.type = "button";
    pageBreak.setAttribute("aria-label", `第 ${number} 题另起一页`);
    pageBreak.setAttribute("aria-pressed", String(state.overrides.question_breaks.includes(item.id)));
    pageBreak.addEventListener("click", () => {
      state.overrides.question_breaks = state.overrides.question_breaks.includes(item.id)
        ? state.overrides.question_breaks.filter(id => id !== item.id)
        : state.overrides.question_breaks.concat([item.id]);
      pushOverrides();
      render();
    });

    const stemFigures = (item.content && item.content.body_mode) === "source_image"
      ? []
      : figures.filter(figure => figure && figure.slot === "stem");
    let figurePanel = null;
    if (stemFigures.length) {
      figurePanel = node("div", "print-figure-quick");
      const curSetting = Object.assign({}, (options.figure_overrides && options.figure_overrides[item.id]) || {});
      const updateFig = (mutate) => {
        const next = mutate(Object.assign({}, state.overrides.figure_overrides[item.id] || {}));
        if (next && Object.keys(next).length) state.overrides.figure_overrides[item.id] = next;
        else delete state.overrides.figure_overrides[item.id];
        pushOverrides();
        render();
      };
      const head = node("div", "print-figure-quick-head");
      head.append(node("span", "print-figure-quick-title", "配图排布（仅本卷）"));
      if (Object.keys(curSetting).length) {
        const resetBtn = node("button", "print-figure-quick-reset", "恢复原样");
        resetBtn.type = "button";
        resetBtn.addEventListener("click", () => updateFig(() => ({})));
        head.append(resetBtn);
      }
      figurePanel.append(head);

      const anchorSel = node("select");
      anchorSel.setAttribute("aria-label", `第 ${number} 题插图位置`);
      const distinctAnchors = new Set(
        stemFigures
          .filter(f => typeof f.anchor === "string" && f.anchor.trim() && f.anchor_host !== "analysis")
          .map(f => f.anchor.trim())
      );
      const choices = typeof QB?.stemParagraphAnchors === "function"
        ? QB.stemParagraphAnchors(String((item.content && item.content.stem) || ""))
        : [];
      const hasAnchor = typeof curSetting.anchor === "string";
      const curAnchorVal = hasAnchor ? curSetting.anchor : "__inherit__";
      const inheritLabel = distinctAnchors.size > 1
        ? "位置：跟随原题（多处段间）"
        : distinctAnchors.size === 1
          ? "位置：跟随原题（段间）"
          : "位置：跟随原题（末尾）";
      [
        ["__inherit__", inheritLabel],
        ["", "位置：统一放题干末尾"],
        ...choices.map(c => [c.anchor, `第 ${c.index + 1} 段后：${c.preview}`])
      ].forEach(([val, text]) => {
        const opt = node("option", "", text);
        opt.value = val;
        anchorSel.append(opt);
      });
      if (hasAnchor && curAnchorVal && !choices.some(c => c.anchor === curAnchorVal)) {
        const custom = node("option", "", `当前段位：${curAnchorVal.slice(-16)}`);
        custom.value = curAnchorVal;
        anchorSel.append(custom);
      }
      anchorSel.value = curAnchorVal;
      anchorSel.addEventListener("change", () => {
        const val = anchorSel.value;
        updateFig(setting => {
          if (val === "__inherit__") { delete setting.anchor; return setting; }
          setting.anchor = val;
          return setting;
        });
      });
      figurePanel.append(anchorSel);

      if (stemFigures.length >= 2) {
        const seg = node("div", "print-figure-seg");
        seg.setAttribute("role", "group");
        seg.setAttribute("aria-label", `第 ${number} 题多图排布`);
        const activeMode = curSetting.same_row === true ? "row" : curSetting.same_row === false ? "wrap" : "inherit";
        const origGrouped = stemFigures.some(f => typeof f.row_group === "string" && f.row_group.trim());
        [
          ["inherit", "默认"],
          ["row", "同行一行"],
          ["wrap", "自然折行"]
        ].forEach(([mode, text]) => {
          const btn = node("button", "", text);
          btn.type = "button";
          if (mode === "inherit") btn.title = origGrouped ? "沿用原题库（当前已设为同行横排）" : "沿用原题库默认排布";
          btn.setAttribute("aria-pressed", String(mode === activeMode));
          btn.addEventListener("click", () => {
            updateFig(setting => {
              if (mode === "inherit") delete setting.same_row;
              else setting.same_row = mode === "row";
              return setting;
            });
          });
          seg.append(btn);
        });
        figurePanel.append(seg);
      }

      const alignSel = node("select");
      alignSel.setAttribute("aria-label", `第 ${number} 题配图对齐`);
      [["", "对齐：跟随全卷"], ["right", "对齐：靠右"], ["center", "对齐：居中"], ["left", "对齐：靠左"]].forEach(([val, text]) => {
        const opt = node("option", "", text);
        opt.value = val;
        alignSel.append(opt);
      });
      alignSel.value = curSetting.align || "";
      alignSel.addEventListener("change", () => {
        const val = alignSel.value;
        updateFig(setting => {
          if (val) setting.align = val;
          else delete setting.align;
          return setting;
        });
      });
      figurePanel.append(alignSel);

      const layoutSel = node("select");
      layoutSel.setAttribute("aria-label", `第 ${number} 题配图环绕`);
      [
        ["", "环绕：跟随原题"],
        ["block", "环绕：整行排布"],
        ["left", "环绕：左上环绕"],
        ["right", "环绕：右上环绕"]
      ].forEach(([val, text]) => {
        const opt = node("option", "", text);
        opt.value = val;
        layoutSel.append(opt);
      });
      layoutSel.value = curSetting.layout || "";
      layoutSel.addEventListener("change", () => {
        const val = layoutSel.value;
        updateFig(setting => {
          if (val) {
            setting.layout = val;
            if (val === "left" || val === "right") delete setting.same_row;
          } else {
            delete setting.layout;
          }
          return setting;
        });
      });
      figurePanel.append(layoutSel);

      const widthList = node("div", "print-figure-widths");
      stemFigures.forEach((fig, figIdx) => {
        const row = node("div", "print-figure-width-row");
        const cap = typeof fig.caption === "string" ? fig.caption.trim() : "";
        const nameEl = node("span", "print-figure-width-name", cap ? `图${figIdx + 1}·${cap.slice(0, 6)}` : `图 ${figIdx + 1}`);
        const overrideW = curSetting.width && curSetting.width[String(figIdx)] != null ? Number(curSetting.width[String(figIdx)]) : null;
        const savedW = fig.width_mm != null && Number.isFinite(Number(fig.width_mm)) ? Number(fig.width_mm) : null;
        const shownW = overrideW ?? savedW ?? 60;

        const slider = node("input", "print-figure-width-slider");
        slider.type = "range";
        slider.min = "5";
        slider.max = "178";
        slider.step = "1";
        slider.value = String(Math.round(Math.max(5, Math.min(178, shownW))));
        slider.setAttribute("aria-label", `第 ${number} 题第 ${figIdx + 1} 张图宽度`);

        const mmInput = node("input", "print-figure-width-mm");
        mmInput.type = "number";
        mmInput.min = "5";
        mmInput.max = "178";
        mmInput.step = "0.5";
        mmInput.placeholder = savedW != null ? String(savedW) : "自动";
        mmInput.value = overrideW != null ? String(overrideW) : "";
        mmInput.setAttribute("aria-label", `第 ${number} 题第 ${figIdx + 1} 张图宽度（毫米）`);

        const commitWidth = (val) => {
          updateFig(setting => {
            const widths = Object.assign({}, setting.width || {});
            if (val === null) delete widths[String(figIdx)];
            else widths[String(figIdx)] = Math.round(Math.max(5, Math.min(178, val)) * 10) / 10;
            if (Object.keys(widths).length) setting.width = widths;
            else delete setting.width;
            return setting;
          });
        };
        slider.addEventListener("input", () => { mmInput.value = slider.value; });
        slider.addEventListener("change", () => commitWidth(Number(slider.value)));
        mmInput.addEventListener("change", () => {
          const raw = mmInput.value.trim();
          if (!raw) commitWidth(null);
          else if (Number.isFinite(Number(raw))) commitWidth(Number(raw));
        });

        const unit = node("span", "print-figure-width-unit", "mm");
        row.append(nameEl, slider, mmInput, unit);
        if (overrideW != null) {
          const resetOne = node("button", "print-figure-quick-reset", "还原");
          resetOne.type = "button";
          resetOne.addEventListener("click", () => commitWidth(null));
          row.append(resetOne);
        }
        widthList.append(row);
      });
      figurePanel.append(widthList);
    }

    actions.append(layout, space, pageBreak);
    if (figurePanel) actions.append(figurePanel);
    tools.append(actions);
    // 改完重排版，面板别自己合上。
    if (state.openTools.has(item.id)) tools.open = true;
    tools.addEventListener("toggle", () => {
      if (tools.open) state.openTools.add(item.id);
      else state.openTools.delete(item.id);
    });
    return tools;
  }

  function pushOverrides() {
    post({
      type: CHANNEL_OVERRIDES,
      option_overrides: state.overrides.option_overrides,
      answer_space_overrides: state.overrides.answer_space_overrides,
      figure_overrides: state.overrides.figure_overrides,
      question_breaks: state.overrides.question_breaks
    });
  }

  // 排版前先等字体和配图。配图没载完就量高度，量出来的是半张纸。
  async function waitForAssets(paper) {
    let timer;
    try {
      const ready = Promise.all([
        document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(),
        ...Array.from(paper.querySelectorAll("img")).map(async image => {
          image.loading = "eager";
          if (typeof image.decode === "function") await image.decode();
          else if (!image.complete) await new Promise((resolve, reject) => {
            image.addEventListener("load", resolve, { once: true });
            image.addEventListener("error", () => reject(new Error("试卷配图未能载入，请重试")), { once: true });
          });
          if (!image.naturalWidth) throw new Error("试卷配图未能载入，请重试");
        })
      ]);
      await Promise.race([
        ready,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("字体或配图仍未载入，请稍后重试")), 15000); })
      ]);
    } catch (error) {
      throw new Error(error && error.message && error.message.includes("字体") ? error.message : "试卷配图未能载入，请重试");
    } finally {
      clearTimeout(timer);
    }
  }

  async function render() {
    const token = ++state.token;
    const paper = document.getElementById("previewPaper");
    if (!paper) return;
    const options = currentOptions();
    const items = state.items || [];

    report(items.length ? "正在排版…" : "试题篮是空的。", items.length ? "" : "warn");
    paper.replaceChildren();
    const spec = window.ExamLayout?.pageSpec ? window.ExamLayout.pageSpec(options) : { paperSpec: "a4", colWidthMm: 178 };
    paper.dataset.paperSpec = spec.paperSpec;
    paper.dataset.colWidthMm = String(spec.colWidthMm);
    paper.style.setProperty("--exam-font-size", `${options.font_size || 12}pt`);
    paper.dataset.answerSpace = options.answer_space || "none";
    paper.dataset.document = options.document || "questions";

    paper.append(node("h2", "print-title", state.title || "练习"));
    if (options.student_info !== false && options.document !== "answers") {
      const infoText = window.ExamExport?.studentHeaderText
        ? window.ExamExport.studentHeaderText(items, options)
        : "姓名 ____________　班级 ____________　得分 ________";
      paper.append(node("p", "print-info", infoText));
    }
    if (!items.length) {
      post({ type: CHANNEL_RESULT, page_count: 0, warnings: [], error: "" });
      return;
    }

    const available = items.filter(item => answerContent(item)).length;
    const showAnswers = options.answers !== false && available > 0;

    // 分组顺序只有一份定义（导出那边也用同一份）。
    const handoutMode = options.group_mode === "handout_tree";
    const handoutEntries = handoutMode && window.ExamExport && typeof window.ExamExport.handoutEntries === "function"
      ? window.ExamExport.handoutEntries(items, { guiding_edges: state.guidingEdges })
      : [];
    const handoutById = new Map(handoutEntries.map(entry => [entry.id, entry]));
    const grouped = handoutMode
      ? (handoutEntries.length ? [[null, handoutEntries.map(entry => entry.item)]] : [[null, items]])
      : (window.ExamExport && typeof window.ExamExport.paperGroups === "function"
        ? window.ExamExport.paperGroups(items, options)
        : items.map(value => ["全部", [value]]));

    let number = 0;
    const answers = [];
    const toolMap = new Map();
    grouped.forEach(([name, group], index) => {
      if (options.document !== "answers" && name) {
        const heading = window.ExamExport && typeof window.ExamExport.sectionHeading === "function"
          ? window.ExamExport.sectionHeading(group, index, name, options)
          : name;
        if (heading) paper.append(node("h3", "print-section", heading));
      }
      group.forEach(item => {
        number += 1;
        const hEntry = handoutMode ? handoutById.get(item.id) : null;
        const displayLabel = hEntry && hEntry.label ? hEntry.label : number;
        const displayDepth = hEntry && hEntry.display_depth ? Number(hEntry.display_depth) : 0;
        const hNote = hEntry && hEntry.note ? String(hEntry.note).trim() : "";
        if (options.document !== "answers") {
          const block = node("div", "print-question");
          const figOverride = options.figure_overrides && options.figure_overrides[item.id];
          const printContent = figOverride && typeof QB.applyFigureLayoutOverrides === "function" && (!item.content || item.content.body_mode !== "source_image")
            ? Object.assign({}, item.content, { figures: QB.applyFigureLayoutOverrides((item.content && item.content.figures) || [], figOverride) })
            : item.content;
          QB.renderQuestion(block, printContent, { number: displayLabel, showAnswer: "none", floatStemFigures: "explicit" });
          if (displayDepth > 0) block.dataset.handoutDepth = String(displayDepth);
          if (displayDepth > 0 && hNote) block.prepend(node("div", "print-handout-note", hNote));
          const scorePrefix = window.ExamExport?.questionScorePrefix
            ? window.ExamExport.questionScorePrefix(item, group, options)
            : "";
          const origin = item.origin || (item.content && item.content.origin);
          if (scorePrefix || (options.origin && origin)) {
            const stem = block.querySelector(".qb-stem-body") || block.querySelector(".qb-stem");
            if (stem) {
              if (options.origin && origin) stem.prepend(node("span", "print-origin", `（${origin}）`));
              if (scorePrefix) stem.prepend(node("span", "print-score", scorePrefix));
            }
          }
          block.dataset.questionId = item.id;
          block.dataset.questionType = item.question_type;
          const space = window.ExamLayout.answerSpace(item.question_type, item.id, options);
          if (space > 0) {
            const blank = node("div", "print-answer-space");
            blank.dataset.answerSpace = String(space);
            blank.style.height = `${space}mm`;
            block.append(blank);
          }
          paper.append(block);
          toolMap.set(item.id, { item, number: displayLabel });
          if (options.document === "combined" && options.answer_layout === "inline" && showAnswers && answerContent(item)) {
            paper.append(answerRow(displayLabel, item, true, displayDepth));
          }
        }
        answers.push([displayLabel, item, displayDepth]);
      });
    });

    if (options.document !== "questions" && showAnswers
      && !(options.document === "combined" && options.answer_layout === "inline")) {
      const key = node("section", "print-answers");
      if (options.document === "answers") key.classList.add("print-answers-only");
      key.append(node("h3", "print-section", "参考答案与解析"));
      answers.forEach(([index, item, displayDepth]) => key.append(answerRow(index, item, false, displayDepth)));
      paper.append(key);
    }
    if (options.document === "answers" && !available) {
      paper.append(node("p", "helper", "这些题没有答案或解析，请改选题目卷。"));
    }
    paper.append(node("p", "print-footer", `共 ${number} 题`));
    paper.querySelectorAll("img").forEach(image => { image.loading = "eager"; });

    // 分页：源 → 测量 → 一页页的 .exam-page。
    const flow = node("div", "print-flow exam-source");
    flow.style.setProperty("--exam-font-size", `${options.font_size || 12}pt`);
    flow.dataset.answerSpace = options.answer_space || "none";
    flow.dataset.document = options.document || "questions";
    flow.append(...Array.from(paper.childNodes));
    paper.append(flow);

    try {
      await waitForAssets(paper);
      if (token !== state.token) return;
      if (!window.ExamLayout || typeof window.ExamLayout.paginate !== "function") {
        throw new Error("分页组件未载入，请刷新页面后重试");
      }
      const host = node("div", "print-paper");
      const result = await window.ExamLayout.paginate(flow, Object.assign({ host }, options));
      if (token !== state.token) return;
      paper.replaceChildren(...result.pages);
      paper.dataset.pageCount = String(result.page_count);
      window.ExamLayout.scale(paper);

      // 分页时「调整」面板被剥掉了（它是 no-print，不参与量高），
      // 排完版再挂回每一道题上。
      const seen = new Set();
      paper.querySelectorAll(".print-question").forEach(question => {
        const id = question.dataset.questionId;
        if (seen.has(id)) return;
        seen.add(id);
        const entry = toolMap.get(id);
        if (!entry) return;
        question.append(questionTools(entry.item, entry.number, options));
      });

      const warnings = Array.isArray(result.warnings) ? result.warnings : [];
      const specLabel = spec.paperSpec === "a3_2col" ? "A3 横向双栏" : "A4";
      const totalLabel = options.scoring_enabled && window.ExamExport?.totalExamScore
        ? ` · 满分 ${window.ExamExport.formatScore(window.ExamExport.totalExamScore(items, options))} 分`
        : "";
      const summary = `${specLabel}${spec.sealLine ? " · 镜像密封线" : ""} · 共 ${result.page_count} 页 · ${items.length} 题${totalLabel}`;
      report(warnings.length ? `${summary} · ${warnings.join(" ")}` : summary, warnings.length ? "warn" : "ok");
      post({ type: CHANNEL_RESULT, page_count: result.page_count, warnings, error: "" });
    } catch (error) {
      if (token !== state.token) return;
      const message = (error && error.message) || "排版失败，请重试";
      report(message, "error");
      post({ type: CHANNEL_RESULT, page_count: 0, warnings: [], error: message });
    }
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type !== CHANNEL_PAYLOAD) return;
    state.items = Array.isArray(data.items) ? data.items : [];
    state.options = data.options || {};
    state.guidingEdges = Array.isArray(data.guidingEdges) ? data.guidingEdges : [];
    state.title = data.title || "练习";
    // 父页面是权威：它带来的逐题调整覆盖本地的旧值。
    state.overrides = normalizeOverrides(state.options);
    render();
  });

  window.addEventListener("load", () => {
    post({ type: CHANNEL_READY });
  });
})();
