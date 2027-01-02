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

  // 嵌在组卷工作台右侧的 iframe 里：父页头部已经有状态徽章，内部状态条收起来。
  const EMBEDDED = window.parent !== window;
  if (EMBEDDED && document.documentElement) document.documentElement.classList.add("embedded");

  // 工作台右栏被拖窄 / 拉宽（改窗口大小、分屏）时，纸面跟着重新缩放，别卡在旧比例。
  let scaleRaf = 0;
  let wysiwygControllers = [];
  function destroyWysiwygControllers() {
    wysiwygControllers.forEach(entry => {
      try { entry.ctrl.destroy(); } catch { /* 清理失败时忽略 */ }
    });
    wysiwygControllers = [];
  }
  function rescalePaper() {
    cancelAnimationFrame(scaleRaf);
    scaleRaf = requestAnimationFrame(() => {
      const paper = document.getElementById("previewPaper");
      if (paper && paper.dataset.pageCount && window.ExamLayout && typeof window.ExamLayout.scale === "function") {
        window.ExamLayout.scale(paper);
        wysiwygControllers.forEach(entry => {
          try { entry.ctrl.refresh(); } catch { /* 刷新失败时忽略 */ }
        });
      }
    });
  }
  window.addEventListener("resize", rescalePaper);

  // 「调整」面板开着时滚走了，就把面板收起来（免得一张浮层追在视口外飘着）。
  window.addEventListener("scroll", () => {
    document.querySelectorAll(".print-question-tools[open]").forEach(tools => {
      const rect = tools.getBoundingClientRect();
      const viewportH = window.innerHeight || document.documentElement.clientHeight;
      if (rect.bottom < 0 || rect.top > viewportH) tools.open = false;
    });
  }, { passive: true });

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
    // 预览中直接点选的题干配图，跨重排版保留选中框与布局面板状态。
    activeFigure: null,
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

  // 留白以毫米为单位，每一道题都能调（解答题也可以调到 0，不再强制保底）。
  function spaceControl(item, number, options) {
    const Layout = window.ExamLayout || {};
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
      const value = Math.max(0, Math.min(max, requested));
      delete state.notes[item.id];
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

  // 逐题调整：选项排版 / 解答留白 / 另起一页 / 配图排布。
  // 改动只落在这一次组卷，不动题库原题 —— 和旧版预览里的「调整」一个口径。
  function questionTools(item, number, options) {
    const tools = node("details", "print-question-tools no-print");
    const toggle = node("summary", "");
    toggle.setAttribute("aria-label", `第 ${number} 题排版操作`);
    const tuneIcon = node("span", "pq-tune-icon");
    tuneIcon.setAttribute("aria-hidden", "true");
    tuneIcon.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 4.5h6.2M11.6 4.5H14M2 11.5h2.4M7.8 11.5H14"/><circle cx="10" cy="4.5" r="1.7"/><circle cx="6.1" cy="11.5" r="1.7"/></svg>';
    toggle.append(tuneIcon, node("span", "", "调整"));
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
        if (next && Object.keys(next).length) {
          state.overrides.figure_overrides[item.id] = next;
        } else {
          delete state.overrides.figure_overrides[item.id];
          if (state.options && state.options.figure_overrides) delete state.options.figure_overrides[item.id];
        }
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
        const readable = typeof QB?.readableStemPreview === "function" ? QB.readableStemPreview(curAnchorVal) : curAnchorVal;
        const shown = readable || curAnchorVal;
        const custom = node("option", "", `当前段位：${shown.length > 16 ? `…${shown.slice(-16)}` : shown}`);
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
        const itemOvW = curSetting.items && (curSetting.items[figIdx] || curSetting.items[String(figIdx)])?.width_mm;
        const overrideW = itemOvW != null ? Number(itemOvW)
          : (curSetting.width && curSetting.width[String(figIdx)] != null ? Number(curSetting.width[String(figIdx)]) : null);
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
            if (setting.items && setting.items[String(figIdx)]) {
              const itemsCopy = Object.assign({}, setting.items);
              const entry = Object.assign({}, itemsCopy[String(figIdx)]);
              delete entry.width_mm;
              if (Object.keys(entry).length) itemsCopy[String(figIdx)] = entry;
              else delete itemsCopy[String(figIdx)];
              if (Object.keys(itemsCopy).length) setting.items = itemsCopy;
              else delete setting.items;
            }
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

    const basics = node("div", "pq-section");
    const layoutRow = node("div", "pq-row");
    layoutRow.append(node("span", "pq-label", "选项"), layout);
    layoutRow.hidden = Boolean(layout.hidden);
    const pageRow = node("div", "pq-row");
    pageRow.append(node("span", "pq-label", "分页"), pageBreak);
    basics.append(layoutRow, space, pageRow);
    actions.append(basics);
    if (figurePanel) actions.append(figurePanel);
    tools.append(actions);
    // 改完重排版，面板别自己合上。
    if (state.openTools.has(item.id)) tools.open = true;
    tools.addEventListener("toggle", () => {
      if (tools.open) {
        state.openTools.add(item.id);
        // 同一时间只留一块「调整」面板开着，不然几张浮层叠在一起根本看不清。
        document.querySelectorAll(".print-question-tools[open]").forEach(other => {
          if (other !== tools) other.open = false;
        });
        placeTools(tools);
      } else {
        state.openTools.delete(item.id);
      }
    });
    return tools;
  }

  // 面板放不下时翻到按钮上方（classic library.css 里 .print-question-tools.opens-up 已经这么写）；
  // 上下都放不全就限高、面板自己滚 —— 绝不让它顶出视口被切掉半截。
  function placeTools(tools) {
    tools.classList.remove("opens-up");
    const panel = tools.querySelector(".print-question-actions");
    if (panel) { panel.style.maxHeight = ""; panel.style.overflowY = ""; }
    requestAnimationFrame(() => {
      if (!tools.open) return;
      const actions = tools.querySelector(".print-question-actions");
      if (!actions) return;
      const viewportH = window.innerHeight || document.documentElement.clientHeight;
      const sum = tools.getBoundingClientRect();
      const gap = 8, margin = 10;
      const below = viewportH - sum.bottom - gap - margin;
      const above = sum.top - gap - margin;
      const height = actions.offsetHeight;
      if (height <= below || below >= above) {
        if (height > below) {
          actions.style.maxHeight = `${Math.max(140, Math.floor(below))}px`;
          actions.style.overflowY = "auto";
        }
        return;
      }
      tools.classList.add("opens-up");
      if (height > above) {
        actions.style.maxHeight = `${Math.max(140, Math.floor(above))}px`;
        actions.style.overflowY = "auto";
      }
    });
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

  /**
   * 构造给 QBFigureWysiwyg 读取的当前生效配图数组（合并本卷 figure_overrides 的环绕、对齐、段位、同行组与单图宽）。
   * @param {object} item 试题对象
   * @param {object} curSetting 当前题目的 figure_overrides 覆写项
   * @param {Map<number, number>} figIndexToExamIndex 原图数组索引 -> 题干顺序索引映射
   * @returns {Array<object>}
   */
  function buildEffectiveFiguresForWysiwyg(item, curSetting, figIndexToExamIndex) {
    const rawFigures = Array.isArray(item && item.content && item.content.figures) ? item.content.figures : [];
    const setting = curSetting && typeof curSetting === "object" ? curSetting : {};
    const layoutApplied = typeof QB?.applyFigureLayoutOverrides === "function"
      ? QB.applyFigureLayoutOverrides(rawFigures, setting)
      : rawFigures.map(f => (f && typeof f === "object" ? Object.assign({}, f) : f));
    let stemOrd = 0;
    return layoutApplied.map((fig, figIndex) => {
      if (!fig || typeof fig !== "object" || fig.slot !== "stem") return fig;
      const curOrd = stemOrd;
      stemOrd += 1;
      const examIdx = figIndexToExamIndex && figIndexToExamIndex.has(figIndex)
        ? figIndexToExamIndex.get(figIndex)
        : curOrd;
      const merged = Object.assign({}, fig);
      const itemOv = setting.items && (setting.items[curOrd] || setting.items[String(curOrd)]);
      const hasItemAlign = itemOv && typeof itemOv.align === "string";
      if (!hasItemAlign && setting.align && merged.layout !== "left" && merged.layout !== "right") {
        merged.align = setting.align;
      }
      if (!(itemOv && itemOv.width_mm != null) && setting.width && setting.width[String(examIdx)] != null) {
        const w = Number(setting.width[String(examIdx)]);
        if (Number.isFinite(w) && w >= 5 && w <= 178) merged.width_mm = w;
      }
      return merged;
    });
  }

  /**
   * 将 QBFigureWysiwyg 的一次所见即所得交互变更（拖角缩放 / 快捷条 / 布局面板 / 拖放换位 / 同行合并 / 还原）
   * 映射为组卷专用的 figure_overrides 字段：
   * - 单图题写入顶层键（与「调整」面板 100% 同步）；
   * - 多图题按稳定题干图序号写入 items[stemOrd]，保证拖动/缩放其中一张图绝不误伤其他图，且预览、PDF、Word 三端完全一致。
   * @param {object} curSetting 当前题目的 figure_overrides 覆写项
   * @param {Array<object>} nextFigures WYSIWYG 算出的新配图列表
   * @param {object} meta WYSIWYG 回调元信息
   * @param {Map<number, number>} figIndexToExamIndex 原图数组索引 -> 题干顺序索引映射
   * @returns {object}
   */
  function applyWysiwygChangeToFigureOverride(curSetting, nextFigures, meta, figIndexToExamIndex) {
    const setting = Object.assign({}, curSetting || {});
    if (curSetting && curSetting.width) setting.width = Object.assign({}, curSetting.width);
    if (curSetting && curSetting.items) {
      setting.items = {};
      Object.entries(curSetting.items).forEach(([k, v]) => {
        if (v && typeof v === "object") setting.items[String(k)] = Object.assign({}, v);
      });
    }
    if (!meta || typeof meta !== "object") return setting;

    const figsList = Array.isArray(nextFigures) ? nextFigures : [];
    const stemIndices = [];
    figsList.forEach((f, idx) => {
      if (f && f.slot === "stem") stemIndices.push(idx);
    });
    const stemCount = stemIndices.length;
    const resolveStemOrd = (figIndex) => {
      const pos = stemIndices.indexOf(figIndex);
      if (pos >= 0) return pos;
      let ord = 0;
      for (let i = 0; i < figIndex && i < figsList.length; i += 1) {
        if (figsList[i] && figsList[i].slot === "stem") ord += 1;
      }
      return ord;
    };
    const resolveExamIndex = (figIndex) => {
      if (figIndexToExamIndex && figIndexToExamIndex.has(figIndex)) {
        return figIndexToExamIndex.get(figIndex);
      }
      return resolveStemOrd(figIndex);
    };
    const ensureItemMap = () => {
      if (!setting.items) setting.items = {};
      return setting.items;
    };
    const cleanEmptyItems = () => {
      if (!setting.items) return;
      Object.keys(setting.items).forEach((k) => {
        if (!setting.items[k] || !Object.keys(setting.items[k]).length) delete setting.items[k];
      });
      if (!Object.keys(setting.items).length) delete setting.items;
    };
    // 多图题首次改单图属性时，把原先整题顶层键迁移给其它题干图再清除顶层键，防止兄弟图跟着跳位。
    const splitTopKeyToSiblings = (key, targetOrd) => {
      if (!Object.prototype.hasOwnProperty.call(setting, key)) return;
      const inherited = setting[key];
      const map = ensureItemMap();
      for (let ord = 0; ord < stemCount; ord += 1) {
        if (ord === targetOrd) continue;
        const entry = Object.assign({}, map[String(ord)] || {});
        if (!Object.prototype.hasOwnProperty.call(entry, key)) {
          entry[key] = inherited;
          map[String(ord)] = entry;
        }
      }
      delete setting[key];
    };

    if (meta.type === "resize") {
      const examIdx = resolveExamIndex(meta.figIndex);
      const stemOrd = resolveStemOrd(meta.figIndex);
      const hasVal = meta.width_mm !== null && meta.width_mm !== undefined && meta.width_mm !== "";
      const clamped = hasVal ? Math.round(Math.max(5, Math.min(178, Number(meta.width_mm))) * 10) / 10 : null;
      if (stemCount >= 2) {
        const map = ensureItemMap();
        const entry = Object.assign({}, map[String(stemOrd)] || {});
        if (clamped !== null && Number.isFinite(clamped)) entry.width_mm = clamped;
        else delete entry.width_mm;
        map[String(stemOrd)] = entry;
        cleanEmptyItems();
        if (setting.width) {
          delete setting.width[String(examIdx)];
          if (!Object.keys(setting.width).length) delete setting.width;
        }
      } else {
        const widths = Object.assign({}, setting.width || {});
        if (clamped !== null && Number.isFinite(clamped)) widths[String(examIdx)] = clamped;
        else delete widths[String(examIdx)];
        if (Object.keys(widths).length) setting.width = widths;
        else delete setting.width;
      }
      return setting;
    }

    if (meta.type === "same_row_merge") {
      const enabled = meta.enabled !== false;
      setting.same_row = enabled;
      if (enabled) {
        if (typeof meta.anchor === "string") setting.anchor = meta.anchor.trim();
        if (setting.layout === "left" || setting.layout === "right") setting.layout = "block";
        if (setting.items) {
          Object.keys(setting.items).forEach((k) => {
            const entry = Object.assign({}, setting.items[k]);
            delete entry.anchor;
            if (entry.layout === "left" || entry.layout === "right") entry.layout = "block";
            setting.items[k] = entry;
          });
          cleanEmptyItems();
        }
      }
      return setting;
    }

    if (meta.type === "layout") {
      const preset = meta.preset || "";
      if (stemCount >= 2) {
        const stemOrd = resolveStemOrd(meta.figIndex);
        splitTopKeyToSiblings("layout", stemOrd);
        splitTopKeyToSiblings("align", stemOrd);
        if (typeof meta.anchor === "string") splitTopKeyToSiblings("anchor", stemOrd);
        const map = ensureItemMap();
        const entry = Object.assign({}, map[String(stemOrd)] || {});
        if (preset === "wrap-left") {
          entry.layout = "left";
          delete entry.align;
          if (setting.same_row === true) delete setting.same_row;
        } else if (preset === "wrap-right") {
          entry.layout = "right";
          delete entry.align;
          if (setting.same_row === true) delete setting.same_row;
        } else if (preset === "block-left" || preset === "block-center" || preset === "block-right") {
          entry.layout = "block";
          entry.align = preset.slice(6);
        } else if (preset === "auto") {
          entry.layout = "auto";
          entry.align = "";
        }
        if (typeof meta.anchor === "string") entry.anchor = meta.anchor.trim();
        map[String(stemOrd)] = entry;
        cleanEmptyItems();
      } else {
        if (preset === "wrap-left") {
          setting.layout = "left";
          delete setting.align;
          delete setting.same_row;
        } else if (preset === "wrap-right") {
          setting.layout = "right";
          delete setting.align;
          delete setting.same_row;
        } else if (preset === "block-left" || preset === "block-center" || preset === "block-right") {
          setting.layout = "block";
          setting.align = preset.slice(6);
        } else if (preset === "auto") {
          delete setting.layout;
          delete setting.align;
        }
        if (typeof meta.anchor === "string") {
          setting.anchor = meta.anchor.trim();
        }
      }
      return setting;
    }

    if (meta.type === "anchor") {
      const nextAnchor = String(meta.anchor || "").trim();
      if (stemCount >= 2) {
        const stemOrd = resolveStemOrd(meta.figIndex);
        splitTopKeyToSiblings("anchor", stemOrd);
        if (meta.clearFloat) splitTopKeyToSiblings("layout", stemOrd);
        const map = ensureItemMap();
        const entry = Object.assign({}, map[String(stemOrd)] || {});
        entry.anchor = nextAnchor;
        if (meta.clearFloat && (entry.layout === "left" || entry.layout === "right"
          || figsList[meta.figIndex]?.layout === "block")) {
          entry.layout = "block";
        }
        map[String(stemOrd)] = entry;
        cleanEmptyItems();
      } else {
        setting.anchor = nextAnchor;
        if (meta.clearFloat && (setting.layout === "left" || setting.layout === "right"
          || figsList[meta.figIndex]?.layout === "block")) {
          setting.layout = "block";
        }
      }
      return setting;
    }

    if (meta.type === "row_group") {
      setting.same_row = Boolean(meta.enabled);
      if (setting.same_row) {
        if (setting.layout === "left" || setting.layout === "right") setting.layout = "block";
        if (setting.items) {
          Object.keys(setting.items).forEach((k) => {
            const entry = Object.assign({}, setting.items[k]);
            if (entry.layout === "left" || entry.layout === "right") entry.layout = "block";
            setting.items[k] = entry;
          });
          cleanEmptyItems();
        }
      }
      return setting;
    }

    if (meta.type === "reset") {
      const examIdx = resolveExamIndex(meta.figIndex);
      const stemOrd = resolveStemOrd(meta.figIndex);
      if (setting.width) {
        const widths = Object.assign({}, setting.width);
        delete widths[String(examIdx)];
        if (Object.keys(widths).length) setting.width = widths;
        else delete setting.width;
      }
      if (setting.items) {
        delete setting.items[String(stemOrd)];
        cleanEmptyItems();
      }
      if (stemCount <= 1) {
        delete setting.layout;
        delete setting.align;
        delete setting.anchor;
        delete setting.same_row;
      }
      return setting;
    }

    return setting;
  }

  function attachWysiwygOnPaper(paper, toolMap, spec) {
    destroyWysiwygControllers();
    const Wysiwyg = window.QBFigureWysiwyg;
    if (!Wysiwyg || typeof Wysiwyg.attach !== "function" || !paper) return;

    const fragmentsByQuestion = new Map();
    const examIndexByQuestion = new Map();
    paper.querySelectorAll(".print-question").forEach(questionEl => {
      const id = questionEl.dataset.questionId;
      if (!id) return;
      if (!fragmentsByQuestion.has(id)) fragmentsByQuestion.set(id, []);
      fragmentsByQuestion.get(id).push(questionEl);
      if (!examIndexByQuestion.has(id)) examIndexByQuestion.set(id, new Map());
      const idxMap = examIndexByQuestion.get(id);
      questionEl.querySelectorAll('.qb-figure[data-fig-index][data-fig-slot="stem"]').forEach(figEl => {
        const fi = Number(figEl.dataset.figIndex);
        const ei = Number(figEl.dataset.examFigIndex);
        if (Number.isInteger(fi) && Number.isInteger(ei)) idxMap.set(fi, ei);
      });
    });

    paper.querySelectorAll(".print-question").forEach(questionEl => {
      const id = questionEl.dataset.questionId;
      const entry = toolMap.get(id);
      if (!entry || (entry.item.content && entry.item.content.body_mode === "source_image")) return;
      if (!questionEl.querySelector('.qb-figure[data-fig-index][data-fig-slot="stem"]')) return;
      const idxMap = examIndexByQuestion.get(id) || new Map();
      const ctrl = Wysiwyg.attach(questionEl, {
        stemOnly: true,
        quickBar: true,
        lockPaperWidth: false,
        paperWidthMm: spec.colWidthMm || 178,
        hoverPillText: "按住拖动移位 · 点选调大小",
        getScale: () => Number.parseFloat(paper.style.getPropertyValue("--exam-scale")) || 1,
        getQuestionContainers: () => fragmentsByQuestion.get(id) || [questionEl],
        getStem: () => String((entry.item.content && entry.item.content.stem) || ""),
        getFigures: () => buildEffectiveFiguresForWysiwyg(
          entry.item,
          (currentOptions().figure_overrides || {})[id] || {},
          idxMap
        ),
        onSelectChange: ({ figIndex, openMenu }) => {
          if (figIndex !== null) {
            document.querySelectorAll(".print-question-tools[open]").forEach(tools => { tools.open = false; });
            state.activeFigure = { questionId: id, figIndex, openMenu: Boolean(openMenu) };
          } else if (state.activeFigure && state.activeFigure.questionId === id) {
            state.activeFigure = null;
          }
        },
        onChange: (nextFigures, meta) => {
          const cur = (currentOptions().figure_overrides || {})[id] || {};
          const nextSetting = applyWysiwygChangeToFigureOverride(cur, nextFigures, meta, idxMap);
          if (nextSetting && Object.keys(nextSetting).length) {
            state.overrides.figure_overrides[id] = nextSetting;
          } else {
            delete state.overrides.figure_overrides[id];
            if (state.options && state.options.figure_overrides) delete state.options.figure_overrides[id];
          }
          pushOverrides();
          render();
        }
      });
      wysiwygControllers.push({ questionId: id, container: questionEl, ctrl });
    });
  }

  function restoreActiveFigureSelection() {
    const af = state.activeFigure;
    if (!af || !af.questionId || !Number.isInteger(af.figIndex)) return;
    const match = wysiwygControllers.find(entry =>
      entry.questionId === af.questionId
      && entry.container.querySelector(`.qb-figure[data-fig-index="${af.figIndex}"][data-fig-slot="stem"]`)
    );
    if (!match) {
      state.activeFigure = null;
      return;
    }
    const frame = match.container.querySelector(`.qb-figure[data-fig-index="${af.figIndex}"][data-fig-slot="stem"]`);
    if (frame && typeof frame.getBoundingClientRect === "function") {
      const rect = frame.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight;
      if (rect.bottom < 0 || rect.top > vh) {
        frame.scrollIntoView({ block: "center", behavior: "auto" });
      }
    }
    match.ctrl.select(af.figIndex, { openMenu: Boolean(af.openMenu) });
  }

  window.__EaglePrintPreviewHelpers = {
    buildEffectiveFiguresForWysiwyg,
    applyWysiwygChangeToFigureOverride
  };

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

  // 重排版别把用户读到的位置弄丢：记下视口顶端压着的那道题（含续页那一块）和它离视口顶的位移，
  // 新排版换上去之后再把同一道题放回原处。以前 render() 开头就把 #previewPaper 清空，
  // iframe 的滚动位置掉回 0——改一个留白数字就被甩回卷首。
  function captureScrollAnchor(paper) {
    const scroller = document.scrollingElement || document.documentElement;
    const top = scroller ? scroller.scrollTop : 0;
    const anchor = { id: "", continuation: false, offset: 0, top };
    if (!paper) return anchor;
    let best = null;
    let bestTop = -Infinity;
    paper.querySelectorAll(".print-question, .print-answer-row").forEach(el => {
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) return;
      if (rect.top <= 2 && rect.top > bestTop && rect.bottom > 2) {
        best = el;
        bestTop = rect.top;
      }
    });
    if (!best) return anchor;
    anchor.id = best.dataset.questionId || "";
    anchor.continuation = best.dataset.continuation === "1";
    anchor.offset = 2 - bestTop;
    return anchor;
  }

  function restoreScrollAnchor(paper, anchor) {
    const scroller = document.scrollingElement || document.documentElement;
    if (!scroller) return;
    if (anchor && anchor.id) {
      const safe = window.CSS && typeof window.CSS.escape === "function"
        ? window.CSS.escape(anchor.id)
        : String(anchor.id).replace(/["\\]/g, "\\$&");
      const matches = Array.from(paper.querySelectorAll(
        `.print-question[data-question-id="${safe}"], .print-answer-row[data-question-id="${safe}"]`
      ));
      const target = (anchor.continuation ? matches.find(el => el.dataset.continuation === "1") : matches.find(el => el.dataset.continuation !== "1"))
        || matches[0];
      if (target) {
        const nextTop = target.getBoundingClientRect().top + scroller.scrollTop - anchor.offset;
        scroller.scrollTop = Math.max(0, nextTop);
        return;
      }
    }
    if (anchor && typeof anchor.top === "number" && anchor.top > 0) scroller.scrollTop = anchor.top;
  }

  async function render() {
    const token = ++state.token;
    const paper = document.getElementById("previewPaper");
    if (!paper) return;
    const options = currentOptions();
    const items = state.items || [];
    const anchor = captureScrollAnchor(paper);

    report(items.length ? "正在排版…" : "试题篮是空的。", items.length ? "" : "warn");
    const spec = window.ExamLayout?.pageSpec ? window.ExamLayout.pageSpec(options) : { paperSpec: "a4", colWidthMm: 178 };
    paper.dataset.paperSpec = spec.paperSpec;
    paper.dataset.colWidthMm = String(spec.colWidthMm);
    paper.style.setProperty("--exam-font-size", `${options.font_size || 12}pt`);
    paper.dataset.answerSpace = options.answer_space || "none";
    paper.dataset.document = options.document || "questions";

    // 先把新的一版整个搭在分离的 stage 里：旧纸张一直留在屏幕上，等新排版量完再一次性换上去。
    // 中间不闪白，滚动位置也不会因为 DOM 被清空而跳回顶部。
    const stage = node("div", "print-paper");
    stage.append(node("h2", "print-title", state.title || "练习"));
    if (options.student_info !== false && options.document !== "answers") {
      const infoText = window.ExamExport?.studentHeaderText
        ? window.ExamExport.studentHeaderText(items, options)
        : "姓名 ____________　班级 ____________　得分 ________";
      stage.append(node("p", "print-info", infoText));
    }
    if (!items.length) {
      destroyWysiwygControllers();
      state.activeFigure = null;
      paper.replaceChildren();
      delete paper.dataset.pageCount;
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
        if (heading) stage.append(node("h3", "print-section", heading));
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
          QB.renderQuestion(block, printContent, {
            number: displayLabel,
            showAnswer: "none",
            floatStemFigures: "explicit",
            columnWidthMm: spec.colWidthMm || 178
          });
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
          stage.append(block);
          toolMap.set(item.id, { item, number: displayLabel });
          if (options.document === "combined" && options.answer_layout === "inline" && showAnswers && answerContent(item)) {
            stage.append(answerRow(displayLabel, item, true, displayDepth));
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
      stage.append(key);
    }
    if (options.document === "answers" && !available) {
      stage.append(node("p", "helper", "这些题没有答案或解析，请改选题目卷。"));
    }
    stage.append(node("p", "print-footer", `共 ${number} 题`));
    stage.querySelectorAll("img").forEach(image => { image.loading = "eager"; });

    // 分页：源 → 测量 → 一页页的 .exam-page。
    const flow = node("div", "print-flow exam-source");
    flow.style.setProperty("--exam-font-size", `${options.font_size || 12}pt`);
    flow.dataset.answerSpace = options.answer_space || "none";
    flow.dataset.document = options.document || "questions";
    flow.append(...Array.from(stage.childNodes));
    stage.append(flow);

    // 量高时把新的一版临时挂进一个看不见的容器（解码图片 / 公式字体都要在文档里才稳），
    // 量完就撤掉；屏幕上的旧纸张一直没动过。
    const holder = node("div", "exam-stage-holder");
    holder.setAttribute("aria-hidden", "true");
    holder.style.cssText = "position:fixed;left:0;top:0;width:178mm;height:1px;overflow:hidden;opacity:0;pointer-events:none;";
    document.body.append(holder);
    holder.append(stage);

    try {
      await waitForAssets(stage);
      if (token !== state.token) return;
      if (!window.ExamLayout || typeof window.ExamLayout.paginate !== "function") {
        throw new Error("分页组件未载入，请刷新页面后重试");
      }
      const host = node("div", "print-paper");
      const result = await window.ExamLayout.paginate(flow, Object.assign({ host }, options));
      if (token !== state.token) return;
      destroyWysiwygControllers();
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
        const tools = questionTools(entry.item, entry.number, options);
        question.append(tools);
        if (tools.open) placeTools(tools);
      });
      attachWysiwygOnPaper(paper, toolMap, spec);
      restoreScrollAnchor(paper, anchor);
      restoreActiveFigureSelection();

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
      delete paper.dataset.pageCount;
      report(message, "error");
      post({ type: CHANNEL_RESULT, page_count: 0, warnings: [], error: message });
    } finally {
      holder.remove();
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
