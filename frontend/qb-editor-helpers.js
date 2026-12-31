/*
 * 录题界面与正式题库共用的全屏三区「编辑」工作台辅助内核。
 * 提供精简三分栏顶栏、题干工具条（填空横线 + 表格）、动态 A–H 选项面板、
 * 实时预览光标同步与「AI 推荐答案」交互组件。
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QBEditorHelpers = api;
})(typeof window === "undefined" ? globalThis : window, () => {
  "use strict";

  const OPTION_KEYS = ["A", "B", "C", "D", "E", "F", "G", "H"];

  const QUESTION_TYPE_META = Object.freeze([
    Object.freeze({ code: "single_choice", label: "单选题", short: "单选", key: "1", hint: "仅一项符合题意" }),
    Object.freeze({ code: "multiple_choice", label: "多选题", short: "多选", key: "2", hint: "多项或不定项选择" }),
    Object.freeze({ code: "fill_blank", label: "填空题", short: "填空", key: "3", hint: "含横线或括号空位" }),
    Object.freeze({ code: "true_false", label: "判断题", short: "判断", key: "4", hint: "判断正误 / 对错" }),
    Object.freeze({ code: "free_response", label: "解答题", short: "解答", key: "5", hint: "书写过程 · 自动留白" })
  ]);

  const QUESTION_TYPE_UNKNOWN = Object.freeze({
    code: "unknown",
    label: "题型未定",
    short: "未定",
    key: "",
    hint: "请对照原卷选定题型"
  });

  const QUESTION_TYPE_BY_CODE = Object.freeze(
    QUESTION_TYPE_META.reduce(
      (acc, item) => {
        acc[item.code] = item;
        return acc;
      },
      { unknown: QUESTION_TYPE_UNKNOWN }
    )
  );

  const LABEL_TO_TYPE = Object.freeze({
    单选题: "single_choice",
    多选题: "multiple_choice",
    填空题: "fill_blank",
    判断题: "true_false",
    解答题: "free_response",
    计算题: "free_response",
    证明题: "free_response",
    应用题: "free_response",
    简答题: "free_response",
    作图题: "free_response",
    综合题: "free_response"
  });

  const FILL_NO_SLOT_RE = /^题型标成填空题，但题干里没有可填的空格/;
  const SECTION_CONFLICT_RE = /^卷面的大题标题写着这一段是([^，]+)，卡上却是([^；]+)；请在题卡上选一下题型$/;
  const TYPE_MULTIPLE_CUE_RE = /多选|多项选择|不定项|有多项符合|多个选项/;
  const TYPE_TF_CUE_RE = /判断(?:正误|对错|下列)|正确(?:的)?[画打填]?[√对]|错误(?:的)?[画打填]?[×错]|是否(?:正确|成立)[？?]?$/;
  const TYPE_BLANK_SLOT_RE =
    /_{2,}|\\_+|＿+|[（(]\s*[）)]|　{2,}|\\underline|\\qquad|□|【\s*】|填空|填写|填入|填表|填在|填出|填上|横线上|答案处|括号内|\|[ \t]*\|/;
  const TYPE_SUBQUESTION_LINE_RE = /(?:^|\n)[ \t　]*[（(]\s*(\d{1,2})\s*[)）]/g;
  const TYPE_SOLVE_CUE_RE = /求证|证明|计算|化简|解方程|解不等式|解下列|作图|画出|说明理由|求(?:出|得|下列|[\s\S]{0,24}(?:的值|最大值|最小值|范围|取值范围|长|面积|体积|概率|通项|方程|解析式|周长|角|距离|坐标|解集))/;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const TYPE_ICON_SHAPES = Object.freeze({
    single_choice: [
      ["circle", { cx: "8", cy: "8", r: "5.6" }],
      ["circle", { cx: "8", cy: "8", r: "2.3", fill: "currentColor", stroke: "none" }]
    ],
    multiple_choice: [
      ["rect", { x: "2.4", y: "2.4", width: "11.2", height: "11.2", rx: "2.6" }],
      ["path", { d: "M5.1 8.1l1.95 2 3.85-4.1" }]
    ],
    fill_blank: [
      ["path", { d: "M2.3 10.2V12h11.4v-1.8" }],
      ["path", { d: "M8 4v4.6" }]
    ],
    true_false: [
      ["path", { d: "M2.4 5.5l1.45 1.55 2.75-2.9" }],
      ["path", { d: "M10.1 3.3L5.9 12.7" }],
      ["path", { d: "M9.6 9.5l3.1 3.1M12.7 9.5l-3.1 3.1" }]
    ],
    free_response: [
      ["path", { d: "M2.6 4.2h10.8M2.6 8h10.8M2.6 11.8h6.8" }]
    ],
    unknown: [
      ["circle", { cx: "8", cy: "8", r: "5.6", "stroke-dasharray": "2.4 2.1" }],
      ["path", { d: "M6.55 6.35a1.55 1.55 0 1 1 2.4 1.3c-.58.36-.95.75-.95 1.35" }],
      ["circle", { cx: "8", cy: "11.45", r: "0.8", fill: "currentColor", stroke: "none" }]
    ]
  });

  function getQuestionTypeMeta(code) {
    return QUESTION_TYPE_BY_CODE[String(code || "unknown")] || QUESTION_TYPE_UNKNOWN;
  }

  function createTypeIcon(code, doc) {
    const owner = doc || (typeof document !== "undefined" ? document : null);
    if (!owner || typeof owner.createElementNS !== "function") return null;
    const svg = owner.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.55");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "qb-qtype-icon");
    const shapes = TYPE_ICON_SHAPES[String(code || "unknown")] || TYPE_ICON_SHAPES.unknown;
    for (const [tag, attrs] of shapes) {
      const node = owner.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.appendChild(node);
    }
    return svg;
  }

  function parseTypeFlag(flag) {
    const text = String(flag || "");
    if (!text) return null;
    if (FILL_NO_SLOT_RE.test(text)) {
      return { kind: "fill_no_slot", text };
    }
    const match = SECTION_CONFLICT_RE.exec(text);
    if (match) {
      const expectedLabel = match[1].trim();
      const currentLabel = match[2].trim();
      const expectedType = LABEL_TO_TYPE[expectedLabel] || "";
      const currentType = LABEL_TO_TYPE[currentLabel] || "";
      if (expectedType) {
        return { kind: "section_conflict", expectedType, expectedLabel, currentType, currentLabel, text };
      }
    }
    return null;
  }

  function hasSequentialSubquestions(stem) {
    let expected = 1;
    let count = 0;
    TYPE_SUBQUESTION_LINE_RE.lastIndex = 0;
    let hit;
    while ((hit = TYPE_SUBQUESTION_LINE_RE.exec(String(stem || ""))) !== null) {
      if (Number(hit[1]) === expected) {
        count = expected;
        expected += 1;
      }
    }
    return count >= 2;
  }

  function hasChoiceEvidence(q) {
    const opts = q?.options && typeof q.options === "object" ? q.options : {};
    if (OPTION_KEYS.some((k) => String(opts[k] || "").trim().length > 0)) return true;
    const figs = Array.isArray(q?.figures) ? q.figures : [];
    return figs.some((f) => f && !f.removed && OPTION_KEYS.includes(String(f.slot || "").toUpperCase()));
  }

  function sectionWordToType(section) {
    const text = String(section || "");
    if (!text) return "";
    if (/多选|多项选择|不定项|有多项符合/.test(text)) return "multiple_choice";
    if (/单选|单项选择|只有一[项个]/.test(text)) return "single_choice";
    if (/填空/.test(text)) return "fill_blank";
    if (/判断/.test(text)) return "true_false";
    if (/解答|计算|证明|应用|简答|作图/.test(text)) return "free_response";
    return "";
  }

  /**
   * 依据题卡旗标、选项、题干与大题标题，给出题型纠偏/初选建议（纯函数，不改数据）。
   * @param {object} q 题卡对象
   * @returns {{ type: string, label: string, reason: string, kind: string, flagText?: string } | null}
   */
  function suggestQuestionType(q) {
    if (!q || typeof q !== "object") return null;
    const current = String(q.question_type || "unknown");
    const stem = String(q.stem || "");
    const section = String(q.section || "");
    const flags = Array.isArray(q.flags) ? q.flags : [];
    let fillNoSlotFlag = null;
    for (const rawFlag of flags) {
      const parsed = parseTypeFlag(rawFlag);
      if (!parsed) continue;
      if (parsed.kind === "section_conflict" && parsed.expectedType !== current) {
        return {
          type: parsed.expectedType,
          label: getQuestionTypeMeta(parsed.expectedType).label,
          reason: `卷面大题标题写着「${parsed.expectedLabel}」`,
          kind: "section_conflict",
          flagText: parsed.text
        };
      }
      if (parsed.kind === "fill_no_slot") fillNoSlotFlag = parsed;
    }

    const withOptions = hasChoiceEvidence(q);
    const isMulti = TYPE_MULTIPLE_CUE_RE.test(stem) || TYPE_MULTIPLE_CUE_RE.test(section);
    if (fillNoSlotFlag && current === "fill_blank") {
      if (withOptions) {
        const picked = isMulti ? "multiple_choice" : "single_choice";
        return {
          type: picked,
          label: getQuestionTypeMeta(picked).label,
          reason: isMulti ? "检测到选项与多选提示" : "检测到 A–D 选项",
          kind: "fill_no_slot",
          flagText: fillNoSlotFlag.text
        };
      }
      if (TYPE_TF_CUE_RE.test(stem) && !hasSequentialSubquestions(stem)) {
        return {
          type: "true_false",
          label: "判断题",
          reason: "题干要求判断正误",
          kind: "fill_no_slot",
          flagText: fillNoSlotFlag.text
        };
      }
      return {
        type: "free_response",
        label: "解答题",
        reason: "题干无填空位",
        kind: "fill_no_slot",
        flagText: fillNoSlotFlag.text
      };
    }

    if (current === "unknown") {
      if (withOptions) {
        const picked = isMulti ? "multiple_choice" : "single_choice";
        return {
          type: picked,
          label: getQuestionTypeMeta(picked).label,
          reason: isMulti ? "检测到选项与多选提示" : "检测到选项内容",
          kind: "undecided"
        };
      }
      if (TYPE_BLANK_SLOT_RE.test(stem)) {
        const picked = TYPE_TF_CUE_RE.test(stem) && !hasSequentialSubquestions(stem) ? "true_false" : "fill_blank";
        return {
          type: picked,
          label: getQuestionTypeMeta(picked).label,
          reason: picked === "true_false" ? "题干含判断正误提示" : "题干含可填空格",
          kind: "undecided"
        };
      }
      if (hasSequentialSubquestions(stem) || TYPE_SOLVE_CUE_RE.test(stem)) {
        return {
          type: "free_response",
          label: "解答题",
          reason: hasSequentialSubquestions(stem) ? "含连续小问，需书写过程" : "题干直接要求求解/证明",
          kind: "undecided"
        };
      }
      const fromSec = sectionWordToType(section);
      if (fromSec) {
        return {
          type: fromSec,
          label: getQuestionTypeMeta(fromSec).label,
          reason: "参考大题标题",
          kind: "undecided"
        };
      }
    }

    return null;
  }

  /**
   * 把原生题型 <select> 包装成一键切换的分段胶囊条，并保持 <select>.value 与 change 事件完全同步。
   */
  function buildTypeSegmentControl(typeSelect, opts = {}) {
    const createEl = opts.createEl || makeEl;
    const compact = opts.compact !== false;
    const showKeys = Boolean(opts.showKeys);
    const allowUnknown = Boolean(opts.allowUnknown);
    const unknownLabel = opts.unknownLabel || "未定";
    const group = createEl(
      "div",
      `qb-type-seg${compact ? " is-compact" : ""}${opts.className ? ` ${opts.className}` : ""}`
    );
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", opts.ariaLabel || typeSelect?.getAttribute?.("aria-label") || "选择题型");

    const ownerDoc = group.ownerDocument || (typeof document !== "undefined" ? document : null);
    const buttons = new Map();

    const readOptions = () => {
      const list = typeSelect?.options || typeSelect?.children || [];
      return Array.from(list);
    };

    const pick = (code, { fromUser = true } = {}) => {
      if (!typeSelect || typeSelect.disabled) return;
      const changed = typeSelect.value !== code;
      typeSelect.value = code;
      sync();
      if (fromUser && changed) {
        if (typeof Event === "function" && typeof typeSelect.dispatchEvent === "function") {
          typeSelect.dispatchEvent(new Event("change", { bubbles: true }));
        }
        opts.onPick?.(code);
      }
    };

    const addPill = (meta, labelText, isUnknown = false) => {
      const btn = createEl("button", `qb-type-seg-btn${isUnknown ? " is-unknown" : ""}`);
      btn.type = "button";
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");
      btn.dataset.qtype = meta.code;
      btn.title = showKeys && meta.key ? `${meta.label}（快捷键 ${meta.key}）· ${meta.hint}` : `${meta.label} · ${meta.hint}`;
      if (!isUnknown && opts.showIcons !== false) {
        const iconNode = createTypeIcon(meta.code, ownerDoc);
        if (iconNode) btn.append(iconNode);
      }
      btn.append(createEl("span", "qb-type-seg-label", labelText));
      if (showKeys && meta.key) btn.append(createEl("kbd", "qb-type-seg-key", meta.key));
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        pick(meta.code, { fromUser: true });
      });
      btn.addEventListener("keydown", (event) => {
        const visibleButtons = Array.from(buttons.values()).filter((node) => !node.hidden && !node.disabled);
        const idx = visibleButtons.indexOf(btn);
        if (idx < 0 || !visibleButtons.length) return;
        let nextIdx = -1;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIdx = (idx + 1) % visibleButtons.length;
        else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIdx = (idx - 1 + visibleButtons.length) % visibleButtons.length;
        else if (event.key === "Home") nextIdx = 0;
        else if (event.key === "End") nextIdx = visibleButtons.length - 1;
        if (nextIdx >= 0) {
          event.preventDefault();
          const target = visibleButtons[nextIdx];
          target.focus();
          pick(target.dataset.qtype, { fromUser: true });
        }
      });
      buttons.set(meta.code, btn);
      group.append(btn);
    };

    if (allowUnknown) {
      addPill(QUESTION_TYPE_UNKNOWN, unknownLabel, true);
    }
    for (const meta of QUESTION_TYPE_META) {
      addPill(meta, opts.fullLabel ? meta.label : meta.short, false);
    }

    const alwaysShowUnknown = Boolean(opts.alwaysShowUnknown);
    const sync = () => {
      const current = String(typeSelect?.value || "unknown");
      const disabled = Boolean(typeSelect?.disabled);
      const unknownOpt = readOptions().find((opt) => opt.value === "unknown");
      const showUnknownBtn =
        allowUnknown &&
        Boolean(unknownOpt) &&
        !unknownOpt.hidden &&
        (alwaysShowUnknown || current === "unknown");
      group.classList.toggle("is-disabled", disabled);
      group.classList.toggle("is-undecided", current === "unknown");
      let activeFound = false;
      for (const [code, btn] of buttons.entries()) {
        if (code === "unknown") btn.hidden = !showUnknownBtn;
        const selected = code === current && !btn.hidden;
        if (selected) activeFound = true;
        btn.classList.toggle("is-active", selected);
        btn.setAttribute("aria-checked", String(selected));
        btn.disabled = disabled;
        btn.tabIndex = selected ? 0 : -1;
      }
      if (!activeFound) {
        const first = Array.from(buttons.values()).find((node) => !node.hidden && !node.disabled);
        if (first) first.tabIndex = 0;
      }
    };

    if (typeSelect) {
      typeSelect.classList?.add?.("qb-type-native-hidden");
      typeSelect.hidden = true;
      typeSelect.tabIndex = -1;
      typeSelect.setAttribute?.("aria-hidden", "true");
      typeSelect.addEventListener?.("change", sync);
    }
    sync();

    return {
      element: group,
      buttons,
      sync,
      focus: () => {
        const target = Array.from(buttons.values()).find((b) => !b.hidden && b.tabIndex === 0)
          || Array.from(buttons.values()).find((b) => !b.hidden);
        target?.focus?.();
      }
    };
  }

  const makeEl = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };

  /**
   * 题干纯文本表格插入与扩行扩列纯函数
   */
  const QBTableText = (() => {
    const isRow = (line) => line.trim().startsWith("|") && (line.match(/\|/g) || []).length >= 2;

    function insert(value, cursor) {
      const text = String(value ?? "");
      const at = Math.max(0, Math.min(text.length, Number(cursor) || 0));
      const before = text.slice(0, at);
      const after = text.slice(at);
      const lead = before && !before.endsWith("\n") ? "\n" : "";
      const tail = after && !after.startsWith("\n") ? "\n" : "";
      const table = "|  |  |  |\n|---|---|---|\n|  |  |  |\n|  |  |  |";
      return { value: `${before}${lead}${table}${tail}${after}`, cursor: before.length + lead.length + 2 };
    }

    function around(value, cursor) {
      const lines = String(value ?? "").split("\n");
      let offset = 0;
      let line = 0;
      for (; line < lines.length; line += 1) {
        if (cursor <= offset + lines[line].length) break;
        offset += lines[line].length + 1;
      }
      let index = Math.min(line, lines.length - 1);
      if (!isRow(lines[index] || "") && index > 0 && isRow(lines[index - 1])) index -= 1;
      if (!isRow(lines[index] || "")) return null;
      let first = index;
      let last = index;
      while (first > 0 && isRow(lines[first - 1])) first -= 1;
      while (last + 1 < lines.length && isRow(lines[last + 1])) last += 1;
      if (last === first) return null;
      return { lines, first, last };
    }

    function grow(value, cursor, what) {
      const table = around(value, cursor);
      if (!table) return null;
      const { lines, first, last } = table;
      const cells = (line) => {
        const text = line.trim().replace(/^\|/, "").replace(/\|$/, "");
        return text.split("|").length;
      };
      const width = Math.max(...lines.slice(first, last + 1).map(cells));
      let focus;
      if (what === "row") {
        lines.splice(last + 1, 0, `|${"  |".repeat(width)}`);
        focus = last + 1;
      } else {
        for (let index = first; index <= last; index += 1) {
          const separator = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[index]);
          lines[index] = `${lines[index].replace(/\s*$/, "").replace(/\|?$/, "|")}${separator ? "---|" : "  |"}`;
        }
        focus = first;
      }
      const next = lines.join("\n");
      const cursorAt = lines.slice(0, focus).reduce((sum, line) => sum + line.length + 1, 0) + 2;
      return { value: next, cursor: Math.min(cursorAt, next.length) };
    }

    return { insert, grow };
  })();

  /**
   * 在题干当前光标或选区位置插入标准填空横线
   * @param {string} value 原题干字符串
   * @param {number} start 选区起点
   * @param {number} end 选区终点
   * @returns {{ value: string, cursor: number }} 新题干与新光标位置
   */
  function insertStemBlank(value, start = 0, end = start) {
    const text = String(value ?? "");
    const from = Math.max(0, Math.min(text.length, Number(start) || 0));
    const to = Math.max(from, Math.min(text.length, Number(end ?? from) || from));
    const blank = "______";
    return { value: text.slice(0, from) + blank + text.slice(to), cursor: from + blank.length };
  }

  /**
   * 根据内容自适应调整多行输入框高度，避免频繁出现嵌套小滚动条
   * @param {HTMLTextAreaElement} textarea 文本框元素
   * @param {object} [opts] 最小行数与最大像素高度限制
   */
  function fitAutoHeight(textarea, opts = {}) {
    if (!textarea) return;
    const minRows = opts.minRows || 2;
    const maxHeightPx = opts.maxHeightPx || Math.round((typeof window !== "undefined" ? window.innerHeight : 900) * 0.4);
    textarea.rows = minRows;
    textarea.style.height = "auto";
    const measured = Number(textarea.scrollHeight) || 0;
    if (measured > 0) textarea.style.height = `${Math.min(measured + 2, maxHeightPx)}px`;
  }

  /**
   * 构造统一精简三分栏顶栏（左返回+状态徽标，中分段切题器，右题型+保存）
   * @param {object} opts 顶栏初始化参数与回调
   */
  function buildEditorBar(opts = {}) {
    const createEl = opts.createEl || makeEl;
    const bar = createEl("div", "editor-bar");

    const left = createEl("div", "editor-bar-left");
    const backButton = createEl("button", "button quiet editor-bar-back", opts.backLabel || "← 返回");
    backButton.type = "button";
    backButton.title = opts.backTitle || "Esc 返回；有未保存改动会先确认";
    if (typeof opts.onBack === "function") backButton.addEventListener("click", opts.onBack);

    const badgeEl = createEl("span", "editor-bar-badge");
    badgeEl.hidden = true;
    const setBadge = (text = "", tone = "neutral") => {
      const value = String(text || "").trim();
      badgeEl.textContent = value;
      badgeEl.hidden = !value;
      badgeEl.className = value ? `editor-bar-badge is-${tone || "neutral"}` : "editor-bar-badge";
    };
    if (opts.badgeText) setBadge(opts.badgeText, opts.badgeTone);
    left.append(backButton, badgeEl);

    const center = createEl("div", "editor-bar-center");
    const stepper = createEl("div", "editor-bar-stepper");
    const prevButton = createEl("button", "button small editor-bar-nav", "‹ 上一题");
    prevButton.type = "button";
    const place = createEl("div", "editor-bar-place");
    const countEl = createEl("span", "editor-bar-count", opts.countText || "");
    place.append(countEl);

    let foldedEl = null;
    const setFolded = (foldedCount = 0) => {
      const n = Number(foldedCount) || 0;
      if (!n) {
        if (foldedEl) {
          foldedEl.remove();
          foldedEl = null;
        }
        return;
      }
      if (!foldedEl) {
        foldedEl = createEl("span", "editor-bar-folded-pill");
        place.append(foldedEl);
      }
      foldedEl.textContent = `已折叠 ${n}`;
      foldedEl.title = `另有 ${n} 题已通过且折叠收起，连续切题会跳过它们`;
    };
    setFolded(opts.foldedCount || 0);

    const nextButton = createEl("button", "button small editor-bar-nav", "下一题 ›");
    nextButton.type = "button";
    if (typeof opts.onPrev === "function") prevButton.addEventListener("click", opts.onPrev);
    if (typeof opts.onNext === "function") nextButton.addEventListener("click", opts.onNext);
    prevButton.disabled = Boolean(opts.prevDisabled);
    nextButton.disabled = Boolean(opts.nextDisabled);
    stepper.append(prevButton, place, nextButton);
    center.append(stepper);

    const right = createEl("div", "editor-bar-right");
    const typeSelect = opts.typeSelect || createEl("select");
    const typeField = createEl("div", "editor-bar-type");
    const typeLabel = createEl("span", "editor-bar-type-label", "题型");
    const typeSegment = buildTypeSegmentControl(typeSelect, {
      createEl,
      compact: true,
      allowUnknown: true,
      unknownLabel: "未定",
      ariaLabel: "题型",
      showIcons: false
    });
    typeField.append(typeLabel, typeSegment.element, typeSelect);

    const saveButton = createEl("button", "button primary editor-bar-save", opts.saveLabel || "保存");
    saveButton.type = "button";
    saveButton.title = opts.saveTitle || "Ctrl+Enter / Ctrl+S 保存 · Esc 返回";
    if (typeof opts.onSave === "function") saveButton.addEventListener("click", opts.onSave);

    right.append(typeField, saveButton);
    bar.append(left, center, right);

    return {
      bar,
      left,
      center,
      right,
      backButton,
      badgeEl,
      setBadge,
      prevButton,
      nextButton,
      countEl,
      place,
      setFolded,
      typeField,
      typeSelect,
      typeSegment,
      syncType: typeSegment.sync,
      saveButton
    };
  }

  /**
   * 构造题干快捷工具栏：支持「插入填空线（____）」与纯文本表格插入/加行/加列
   * @param {object} opts 关联输入框、题型选择与提示回调
   */
  function buildStemToolbar({ stemInput, typeSelect, onToast, afterChange, createEl = makeEl }) {
    const bar = createEl("div", "table-tools stem-tools");

    const applyEdit = (fn) => {
      if (!stemInput || stemInput.disabled) return;
      const start = stemInput.selectionStart ?? stemInput.value.length;
      const end = stemInput.selectionEnd ?? start;
      const next = fn(stemInput.value, start, end);
      if (!next) return;
      stemInput.value = next.value;
      stemInput.focus();
      if (typeof stemInput.setSelectionRange === "function") {
        stemInput.setSelectionRange(next.cursor, next.cursor);
      }
      stemInput.dispatchEvent(new Event("input", { bubbles: true }));
      afterChange?.();
    };

    const blankBtn = createEl("button", "button small stem-blank-tool", "插入填空线 ____");
    blankBtn.type = "button";
    blankBtn.title = "在题干光标处插入标准填空下划线 ______";
    blankBtn.addEventListener("click", () => applyEdit((val, s, e) => insertStemBlank(val, s, e)));

    const insertTableBtn = createEl("button", "button small", "插入表格");
    insertTableBtn.type = "button";
    insertTableBtn.addEventListener("click", () => applyEdit((val, s) => QBTableText.insert(val, s)));

    const addRowBtn = createEl("button", "button small", "表格加一行");
    addRowBtn.type = "button";
    addRowBtn.addEventListener("click", () => applyEdit((val, s) => {
      const next = QBTableText.grow(val, s, "row");
      if (!next) onToast?.("先把光标放在要加行的表格里", "error");
      return next;
    }));

    const addColBtn = createEl("button", "button small", "表格加一列");
    addColBtn.type = "button";
    addColBtn.addEventListener("click", () => applyEdit((val, s) => {
      const next = QBTableText.grow(val, s, "col");
      if (!next) onToast?.("先把光标放在要加列的表格里", "error");
      return next;
    }));

    const hint = createEl("small", "hint", "填空线可直接点“插入填空线”；表格每行以 | 分隔，第二行 |---| 为表头");

    const syncTypeState = () => {
      const isBlank = typeSelect?.value === "fill_blank";
      blankBtn.classList.toggle("is-recommended", isBlank);
    };
    typeSelect?.addEventListener("change", syncTypeState);
    syncTypeState();

    const setDisabled = (disabled) => {
      [blankBtn, insertTableBtn, addRowBtn, addColBtn].forEach((btn) => { btn.disabled = Boolean(disabled); });
    };

    bar.append(blankBtn, insertTableBtn, addRowBtn, addColBtn, hint);
    return { element: bar, blankButton: blankBtn, syncTypeState, setDisabled };
  }

  /**
   * 构造支持按需扩容到 A–H 的选择题动态选项编辑器
   * @param {object} opts 选项上限、初始值、配图占槽信息及回调
   */
  function buildDynamicOptionEditor(opts = {}) {
    const createEl = opts.createEl || makeEl;
    const keys = Array.isArray(opts.optionKeys) && opts.optionKeys.length ? opts.optionKeys : OPTION_KEYS;
    const initialOptions = opts.initialOptions && typeof opts.initialOptions === "object" ? opts.initialOptions : {};
    const initialFigures = Array.isArray(opts.initialFigures) ? opts.initialFigures : [];
    const expectedCount = Number.isInteger(opts.expectedCount) && opts.expectedCount >= 1 && opts.expectedCount <= keys.length
      ? opts.expectedCount : undefined;
    const minKeepCount = Math.min(2, keys.length);

    const computeVisibleCount = (optsObj, figsList) => {
      let highest = -1;
      for (let index = keys.length - 1; index >= 0; index -= 1) {
        const key = keys[index];
        const hasText = String(optsObj?.[key] ?? "").trim().length > 0;
        const hasFigure = (Array.isArray(figsList) ? figsList : []).some((figure) => !figure?.removed && figure?.slot === key);
        if (hasText || hasFigure) {
          highest = index;
          break;
        }
      }
      if (expectedCount !== undefined) {
        return Math.max(expectedCount, highest + 1);
      }
      if (highest >= 0) {
        return Math.max(minKeepCount, highest + 1);
      }
      return Math.min(4, keys.length);
    };

    // 已有选项按实际最高选项起排（如三选题只展 A–C，不硬挂空 D）；全新空白选择题默认展 A–D。
    let visibleCount = computeVisibleCount(initialOptions, initialFigures);

    const container = createEl("div", "option-inputs");
    container.tabIndex = -1;
    const list = createEl("div", "option-rows");
    const addRow = createEl("div", "option-add-row");
    const addButton = createEl("button", "button small option-add-btn", "+ 添加选项");
    addButton.type = "button";
    const addHint = createEl("small", "hint", expectedCount
      ? `AI 判断原图有 ${expectedCount} 个选项，请按原卷核对`
      : "可按需增删选项（C–H 均可点 × 移除）");
    addRow.append(addButton, addHint);
    container.append(list, addRow);

    const inputs = {};
    const rows = {};
    let lockedFigures = initialFigures;
    let isDisabled = Boolean(opts.disabled);
    const MAX_HISTORY = 50;
    const undoStack = [];
    const redoStack = [];
    let lastStructuralSnap = null;

    const isSlotLockedByFigure = (key) => lockedFigures.some((fig) => !fig?.removed && fig?.slot === key);

    const minVisibleFloor = () => {
      let floor = minKeepCount;
      for (let i = keys.length - 1; i >= minKeepCount; i -= 1) {
        if (isSlotLockedByFigure(keys[i])) {
          floor = Math.max(floor, i + 1);
          break;
        }
      }
      return floor;
    };

    const takeSnapshot = () => ({
      values: Object.fromEntries(keys.map((k) => [k, String(inputs[k]?.value ?? "")])),
      visibleCount
    });

    const snapshotsEqual = (a, b) => {
      if (!a || !b || a.visibleCount !== b.visibleCount) return false;
      return keys.every((k) => String(a.values?.[k] ?? "") === String(b.values?.[k] ?? ""));
    };

    const pushUndoSnapshot = (before, after) => {
      if (snapshotsEqual(before, after)) return;
      undoStack.push(before);
      if (undoStack.length > MAX_HISTORY) undoStack.shift();
      redoStack.length = 0;
      lastStructuralSnap = after;
    };

    const syncAddButton = () => {
      if (visibleCount >= keys.length) {
        addRow.hidden = true;
        return;
      }
      addRow.hidden = false;
      const nextKey = keys[visibleCount];
      addButton.textContent = `+ 添加选项（${nextKey}）`;
      addButton.disabled = isDisabled;
    };

    const syncRows = () => {
      keys.forEach((key, index) => {
        const row = rows[key];
        if (!row) return;
        const shown = index < visibleCount;
        row.hidden = !shown;
        const removeBtn = row.querySelector?.(".option-remove-btn");
        if (removeBtn) {
          removeBtn.hidden = index < minKeepCount || isSlotLockedByFigure(key) || isDisabled;
        }
      });
      syncAddButton();
    };

    const emitChange = () => {
      if (typeof Event === "function" && typeof container.dispatchEvent === "function") {
        container.dispatchEvent(new Event("input", { bubbles: true }));
      }
      opts.onChange?.();
    };

    const applySnapshot = (snap) => {
      if (!snap) return;
      keys.forEach((key) => {
        if (inputs[key]) inputs[key].value = String(snap.values?.[key] ?? "");
      });
      const floor = minVisibleFloor();
      const targetVisible = Number.isFinite(Number(snap.visibleCount)) ? Number(snap.visibleCount) : floor;
      visibleCount = Math.max(floor, Math.min(keys.length, targetVisible));
      syncRows();
      lastStructuralSnap = takeSnapshot();
      emitChange();
    };

    const undoOptions = () => {
      if (isDisabled || !undoStack.length) return false;
      const current = takeSnapshot();
      const prev = undoStack.pop();
      redoStack.push(current);
      applySnapshot(prev);
      opts.onToast?.("已恢复选项", "info");
      return true;
    };

    const redoOptions = () => {
      if (isDisabled || !redoStack.length) return false;
      const current = takeSnapshot();
      const next = redoStack.pop();
      undoStack.push(current);
      applySnapshot(next);
      opts.onToast?.("已重做选项修改", "info");
      return true;
    };

    const isExternalEditable = (target) => {
      if (!target || target === container) return false;
      if (typeof container.contains === "function" && container.contains(target)) return false;
      const tag = String(target.tagName || "").toUpperCase();
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target.isContentEditable);
    };

    const findInputKey = (target) => {
      for (const k of keys) {
        if (inputs[k] === target) return k;
      }
      return "";
    };

    const handleKeydown = (event) => {
      if (!event || isDisabled || event.isComposing || event.keyCode === 229) return false;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
      const k = String(event.key || "").toLowerCase();
      const isUndo = k === "z" && !event.shiftKey;
      const isRedo = (k === "z" && event.shiftKey) || (k === "y" && !event.shiftKey);
      if (!isUndo && !isRedo) return false;
      if (isUndo ? !undoStack.length : !redoStack.length) return false;

      const target = event.target;
      // 焦点在题干/答案/解析等外部输入框时绝不拦截，交给浏览器原生撤销，避免作用域串台。
      if (isExternalEditable(target)) return false;

      // 焦点在某个选项输入框内，且用户刚在该输入框里输入了尚未入栈的新文本，则先让浏览器原生撤销文字。
      const focusedKey = findInputKey(target);
      if (focusedKey && lastStructuralSnap) {
        const currentVal = String(inputs[focusedKey]?.value ?? "");
        const baseVal = String(lastStructuralSnap.values?.[focusedKey] ?? "");
        if (currentVal !== baseVal) return false;
      }

      event.preventDefault?.();
      event.stopPropagation?.();
      return isUndo ? undoOptions() : redoOptions();
    };

    keys.forEach((key, index) => {
      const row = createEl("label", "field inline option-row");
      if (index >= 4) row.classList.add("optional");
      const input = createEl(opts.multiline ? "textarea" : "input");
      if (opts.multiline) {
        input.rows = 1;
      }
      input.value = String(initialOptions[key] ?? "");
      input.spellcheck = false;
      if (opts.maxLength) input.maxLength = opts.maxLength;
      if (index >= minKeepCount) input.placeholder = `填写 ${key} 选项内容（不需要时留空或点 × 移除）`;
      if (index < expectedCount && !initialFigures.some((figure) => !figure?.removed && figure?.slot === key)) {
        input.placeholder = "未识读，请对照原卷补充";
      }
      inputs[key] = input;
      rows[key] = row;

      row.append(createEl("span", "option-key-label", key), input);
      if (index >= minKeepCount) {
        const removeBtn = createEl("button", "button quiet small option-remove-btn", "×");
        removeBtn.type = "button";
        removeBtn.title = `清空并删除选项 ${key}`;
        removeBtn.setAttribute("aria-label", `删除选项 ${key}`);
        removeBtn.addEventListener("click", (event) => {
          event.preventDefault();
          if (isDisabled || isSlotLockedByFigure(key)) return;
          const before = takeSnapshot();
          input.value = "";
          while (visibleCount > minKeepCount) {
            const lastKey = keys[visibleCount - 1];
            if (String(inputs[lastKey].value || "").trim() || isSlotLockedByFigure(lastKey)) break;
            visibleCount -= 1;
          }
          syncRows();
          const after = takeSnapshot();
          pushUndoSnapshot(before, after);
          if (typeof container.focus === "function") {
            container.focus({ preventScroll: true });
          }
          if (typeof Event === "function" && typeof input.dispatchEvent === "function") {
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
          opts.onRemove?.(key);
          if (!snapshotsEqual(before, after)) {
            opts.onToast?.(`已删除选项 ${key} · Ctrl+Z 可恢复`, "info");
          }
        });
        row.append(removeBtn);
      }
      list.append(row);
    });

    addButton.addEventListener("click", () => {
      if (isDisabled || visibleCount >= keys.length) return;
      const before = takeSnapshot();
      const nextKey = keys[visibleCount];
      visibleCount += 1;
      syncRows();
      pushUndoSnapshot(before, takeSnapshot());
      const target = inputs[nextKey];
      target?.focus();
      opts.onAdd?.(nextKey, target);
    });

    const ensureKeyVisible = (key) => {
      const idx = keys.indexOf(key);
      if (idx >= visibleCount) {
        visibleCount = idx + 1;
        syncRows();
      }
    };

    const setDisabled = (disabled) => {
      isDisabled = Boolean(disabled);
      keys.forEach((key) => { inputs[key].disabled = isDisabled; });
      syncRows();
    };

    const updateFigures = (figures) => {
      lockedFigures = Array.isArray(figures) ? figures : [];
      for (let i = keys.length - 1; i >= minKeepCount; i -= 1) {
        if (isSlotLockedByFigure(keys[i]) && visibleCount < i + 1) {
          visibleCount = i + 1;
        }
      }
      syncRows();
    };

    const collectValues = () => Object.fromEntries(
      keys
        .map((key) => [key, String(inputs[key]?.value ?? "")])
        .filter(([, value]) => value.trim().length > 0)
    );

    const hasAnyValue = () => keys.some((key) => String(inputs[key]?.value ?? "").trim().length > 0);

    const syncVisibility = (questionType, figures = lockedFigures) => {
      const activeFigs = Array.isArray(figures) ? figures : [];
      const isChoice = questionType === "single_choice" || questionType === "multiple_choice";
      const hasOptFig = activeFigs.some((fig) => !fig?.removed && keys.includes(fig?.slot));
      container.hidden = !isChoice && !hasAnyValue() && !hasOptFig;
      if (!container.hidden) updateFigures(activeFigs);
    };

    const setValues = (nextOptions = {}, nextFigures = []) => {
      const optsMap = nextOptions && typeof nextOptions === "object" ? nextOptions : {};
      lockedFigures = Array.isArray(nextFigures) ? nextFigures : [];
      keys.forEach((key) => {
        if (inputs[key]) inputs[key].value = String(optsMap[key] ?? "");
      });
      visibleCount = computeVisibleCount(optsMap, lockedFigures);
      undoStack.length = 0;
      redoStack.length = 0;
      lastStructuralSnap = null;
      syncRows();
    };

    syncRows();
    if (typeof opts.onInput === "function") {
      container.addEventListener("input", opts.onInput);
    }
    container.addEventListener("keydown", handleKeydown);
    if (opts.shortcutRoot && opts.shortcutRoot !== container && typeof opts.shortcutRoot.addEventListener === "function") {
      opts.shortcutRoot.addEventListener("keydown", handleKeydown);
    }

    return {
      container,
      inputs,
      rows,
      addButton,
      ensureKeyVisible,
      setDisabled,
      setValues,
      updateFigures,
      collectValues,
      hasAnyValue,
      syncVisibility,
      undoOptions,
      redoOptions,
      canUndoOptions: () => undoStack.length > 0,
      canRedoOptions: () => redoStack.length > 0,
      handleKeydown,
      getVisibleKeys: () => keys.slice(0, visibleCount)
    };
  }

  /**
   * 绑定输入框与右侧实时预览区光标/选区联动高亮
   * @param {object} opts 预览节点、提示条与输入源获取器
   */
  function bindPreviewCursorSync({ R, preview, positionHint, fieldLabel, getInputsMap, initialInput }) {
    let composing = false;
    let frame = 0;
    let activeInput = initialInput || null;
    const bound = new WeakSet();

    const showPosition = () => {
      const inputsMap = typeof getInputsMap === "function" ? getInputsMap() : getInputsMap;
      const input = activeInput;
      if (!input || !inputsMap?.has?.(input)) return;
      const field = inputsMap.get(input);
      const shown = R.previewSelection(preview, {
        field,
        start: input.selectionStart ?? 0,
        end: input.selectionEnd ?? 0
      });
      const detail = composing ? "正在输入，预览会跟随输入内容更新。"
        : shown?.kind === "math" ? (shown.automatic
          ? "蓝框对应正在修改的数字或数学内容；实际输入位置请看输入框光标。"
          : shown.exact
          ? "绿色符号对应光标附近或所选范围，蓝框是这条公式；实际插入位置请看输入框光标。"
          : "蓝框是正在修改的公式；公式内的位置请看输入框光标。$…$ 和反斜杠是公式写法。")
        : shown?.kind === "table" ? "正在修改表格；分隔线和 | 用来排表格，输入框保留原写法。"
        : shown?.kind === "blank" ? "正在修改这处填空；输入框保留原来的括号或下划线。"
        : shown?.collapsed ? "绿线是当前输入位置。选中文字时，预览会标出对应范围。"
        : "浅绿色是当前选中的文字；替换后预览会更新。";
      if (positionHint) positionHint.textContent = `${fieldLabel(field)} · ${detail}`;
      preview.dataset.activeField = field;

      const symbol = Array.from(preview.querySelectorAll(".qb-preview-active-symbol [style]"))
        .find((node) => node.style.color === "rgb(31, 107, 95)" || node.style.color === "#1f6b5f");
      const target = symbol || preview.querySelector(
        ".qb-preview-caret, .qb-preview-selection, .qb-preview-active-formula, .qb-preview-active-region"
      );
      if (target) {
        const bounds = preview.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        if (preview.scrollHeight > preview.clientHeight) {
          if (rect.top < bounds.top + 10) preview.scrollTop -= bounds.top + 10 - rect.top;
          else if (rect.bottom > bounds.bottom - 10 && rect.height < preview.clientHeight - 20) {
            preview.scrollTop += rect.bottom - bounds.bottom + 10;
          }
        }
        if (preview.scrollWidth > preview.clientWidth) {
          if (rect.left < bounds.left + 10) preview.scrollLeft -= bounds.left + 10 - rect.left;
          else if (rect.right > bounds.right - 10 && rect.width < preview.clientWidth - 20) {
            preview.scrollLeft += rect.right - bounds.right + 10;
          }
        }
      }
    };

    const scheduleUpdate = (event) => {
      const inputsMap = typeof getInputsMap === "function" ? getInputsMap() : getInputsMap;
      if (event?.target && inputsMap?.has?.(event.target)) activeInput = event.target;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        showPosition();
      });
    };

    const attachInput = (input) => {
      if (!input || bound.has(input)) return;
      bound.add(input);
      ["focus", "click", "select", "keyup"].forEach((name) => input.addEventListener(name, scheduleUpdate));
      input.addEventListener("compositionstart", (event) => { composing = true; scheduleUpdate(event); });
      input.addEventListener("compositionend", (event) => { composing = false; scheduleUpdate(event); });
    };

    const initialMap = typeof getInputsMap === "function" ? getInputsMap() : getInputsMap;
    initialMap?.forEach((_, input) => attachInput(input));

    const selectionChanged = () => {
      const inputsMap = typeof getInputsMap === "function" ? getInputsMap() : getInputsMap;
      if (inputsMap?.has?.(document.activeElement)) scheduleUpdate({ target: document.activeElement });
    };
    document.addEventListener("selectionchange", selectionChanged);

    return {
      attachInput,
      setActiveInput: (input) => { activeInput = input; },
      showPosition,
      updatePosition: scheduleUpdate,
      teardown: () => {
        cancelAnimationFrame(frame);
        document.removeEventListener("selectionchange", selectionChanged);
      }
    };
  }

  /**
   * 构造「✨ AI 推荐答案」交互组件，支持空框直填标为初稿，非空时预览确认再覆盖
   * @param {object} opts 接口地址、草稿采集器与结果应用回调
   */
  function createAiRecommendWidget(opts = {}) {
    const createEl = opts.createEl || makeEl;
    const button = createEl("button", "button small ai-recommend-btn", "✨ AI 推荐答案");
    button.type = "button";
    button.title = "仅本次按当前题面与配图调用已配置的答题模型，不自动保存、不更改全局开关";

    const status = createEl("div", "ai-recommend-status");
    status.hidden = true;

    const previewBox = createEl("div", "ai-recommend-preview");
    previewBox.hidden = true;

    let controller = null;
    let busy = false;
    let pendingDraft = null;
    let apiReady = typeof opts.apiReady === "boolean" ? opts.apiReady : null;
    let apiConfigured = typeof opts.apiConfigured === "boolean" ? opts.apiConfigured : null;
    let apiMessage = "";
    let noticeKind = "";
    let checkingApi = false;

    const IDLE_LABEL = "✨ AI 推荐答案";
    const CONFIG_LABEL = "去配置答题 API";
    const TEST_LABEL = "测试并生成答案";

    const openSettings = () => {
      const url = "/settings#ai";
      if (typeof opts.onOpenSettings === "function") opts.onOpenSettings(url);
      else if (typeof window !== "undefined") window.location.assign(url);
    };

    const clearFeedback = () => {
      status.replaceChildren();
      status.hidden = true;
      status.className = "ai-recommend-status";
      previewBox.replaceChildren();
      previewBox.hidden = true;
      pendingDraft = null;
      noticeKind = "";
    };

    const showNotice = (message, { settingsUrl = "/settings#ai", isError = true, kind = "error" } = {}) => {
      noticeKind = kind;
      status.replaceChildren();
      status.hidden = false;
      status.className = isError ? "ai-recommend-status is-error" : "ai-recommend-status";
      status.append(createEl("span", "", message));
      if (settingsUrl) {
        const link = createEl("a", "button quiet small", "去设置 → API 配置");
        link.href = settingsUrl;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          openSettings();
        });
        status.append(link);
      }
    };

    const renderIdle = () => {
      if (busy) return;
      button.disabled = false;
      button.classList.remove("is-config", "is-test");
      if (apiReady === null && apiConfigured === null) {
        button.textContent = IDLE_LABEL;
        button.title = "仅本次按当前题面与配图调用已配置的答题模型，不自动保存、不更改全局开关";
        return;
      }
      if (apiReady === true) {
        button.textContent = IDLE_LABEL;
        button.title = "仅本次按当前题面与配图调用已配置的答题模型，不自动保存、不更改全局开关";
        if (noticeKind === "config" || noticeKind === "test") clearFeedback();
        return;
      }
      if (apiConfigured === false || (apiConfigured === null && apiReady === false)) {
        button.textContent = CONFIG_LABEL;
        button.title = "尚未配置答题 API；点击进入设置 → API 配置";
        button.classList.add("is-config");
        if (!["error", "timeout", "success", "testing"].includes(noticeKind)) {
          showNotice("尚未配置并测试答题 API。配置并测试通过后，才能生成参考答案。", { kind: "config" });
        }
        return;
      }
      button.textContent = TEST_LABEL;
      button.title = "答题 API 已保存，但还没有测试通过；点击会先发一道合成题测试，可能消耗少量额度";
      button.classList.add("is-test");
      if (!["error", "timeout", "success", "testing"].includes(noticeKind)) {
        showNotice(
          apiMessage
            || "答题 API 已保存，但还没有测试通过。点“测试并生成答案”会先测试连接，通过后自动生成答案。",
          { kind: "test" }
        );
      }
    };

    const setApiState = (state = {}) => {
      if (state.ready === true || state.ready === false) apiReady = state.ready;
      if (state.configured === true || state.configured === false) apiConfigured = state.configured;
      if (typeof state.message === "string") apiMessage = state.message;
      if (!busy) renderIdle();
    };

    const setApiReady = (ready) => {
      if (ready !== true && ready !== false) return;
      setApiState({ ready, ...(ready ? { configured: true } : {}) });
    };

    const refreshApiReady = async () => {
      if (typeof opts.checkApiReady !== "function") {
        return { ready: apiReady, configured: apiConfigured, message: apiMessage };
      }
      if (checkingApi) return { ready: apiReady, configured: apiConfigured, message: apiMessage };
      checkingApi = true;
      try {
        const result = await opts.checkApiReady();
        if (typeof result === "boolean") {
          setApiState({ ready: result, ...(result ? { configured: true } : {}) });
        } else if (result && typeof result === "object") {
          setApiState(result);
        }
      } catch {
        // Keep the button usable; the request itself will report a real failure.
      } finally {
        checkingApi = false;
      }
      if (!busy) renderIdle();
      return { ready: apiReady, configured: apiConfigured, message: apiMessage };
    };

    const showOverwritePreview = (result) => {
      pendingDraft = result;
      previewBox.replaceChildren();
      previewBox.hidden = false;
      const head = createEl("div", "ai-recommend-preview-head");
      head.append(createEl("strong", "", `✨ AI 推荐结果${result.engine ? `（${result.engine}）` : ""}`));
      const actions = createEl("div", "ai-recommend-preview-actions");
      const applyBtn = createEl("button", "button primary small", "填入并覆盖");
      applyBtn.type = "button";
      applyBtn.addEventListener("click", () => {
        if (!pendingDraft) return;
        opts.applyResult?.(pendingDraft, { overwrite: true });
        opts.markAiDraft?.(true);
        clearFeedback();
        showNotice("已填入 AI 推荐答案，请核对后保存。", { isError: false, settingsUrl: null, kind: "success" });
        opts.onToast?.("已填入 AI 推荐答案（请核对后保存）", "success");
      });
      const dismissBtn = createEl("button", "button quiet small", "忽略");
      dismissBtn.type = "button";
      dismissBtn.addEventListener("click", clearFeedback);
      actions.append(applyBtn, dismissBtn);
      head.append(actions);

      const body = createEl("div", "ai-recommend-preview-body");
      if (opts.QB?.renderTypeset) {
        const ansLine = createEl("div", "ai-recommend-preview-row");
        ansLine.append(createEl("strong", "", "答案："));
        const ansContent = createEl("span");
        opts.QB.renderTypeset(ansContent, result.answer || "");
        ansLine.append(ansContent);
        const anaLine = createEl("div", "ai-recommend-preview-row");
        anaLine.append(createEl("strong", "", "解析："));
        const anaContent = createEl("div");
        opts.QB.renderTypeset(anaContent, result.analysis || "");
        anaLine.append(anaContent);
        body.append(ansLine, anaLine);
      } else {
        body.append(
          createEl("p", "", `答案：${result.answer || "（空）"}`),
          createEl("p", "", `解析：${result.analysis || "（空）"}`)
        );
      }
      previewBox.append(head, body);
    };

    const run = async () => {
      if (busy) return;
      const endpoint = typeof opts.getEndpoint === "function" ? opts.getEndpoint() : opts.endpoint;
      if (!endpoint) return;
      clearFeedback();
      busy = true;
      button.disabled = true;
      button.textContent = "AI 正在推导…";
      controller?.abort();
      controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 90000);
      try {
        const payload = opts.getPayload ? opts.getPayload() : {};
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          if (response.status === 409 && data.code === "api_not_configured") {
            apiReady = false;
            apiConfigured = false;
            showNotice(data.error || "尚未配置答题 API，请先前往配置。", { kind: "config" });
            opts.onToast?.("尚未配置答题 API，请到设置 → API 配置配置并测试。", "error");
            return;
          }
          throw new Error(data.error || `推荐失败（HTTP ${response.status}）`);
        }
        if (opts.hasExistingContent?.()) {
          showOverwritePreview(data);
          showNotice("已生成 AI 推荐答案，请确认后填入。", { isError: false, settingsUrl: null, kind: "success" });
        } else {
          opts.applyResult?.(data, { overwrite: false });
          opts.markAiDraft?.(true);
          showNotice("已生成 AI 推荐答案，请核对后保存。", { isError: false, settingsUrl: null, kind: "success" });
          opts.onToast?.("已生成 AI 推荐答案，请核对后保存", "success");
        }
      } catch (error) {
        if (error?.name === "AbortError") {
          if (timedOut) {
            showNotice("AI 推荐超时（90 秒）。请检查网络或答题 API 配置后重试。", { kind: "timeout" });
            opts.onToast?.("AI 推荐超时，请检查网络或 API 配置后重试", "error");
          }
          return;
        }
        const message = error?.message || "AI 推荐答案失败，请重试";
        showNotice(message, { kind: "error" });
        opts.onToast?.(`AI 推荐答案失败：${message}`, "error");
      } finally {
        clearTimeout(timeout);
        busy = false;
        renderIdle();
      }
    };

    const testAndRun = async () => {
      if (busy) return;
      if (typeof opts.testApi !== "function") {
        openSettings();
        return;
      }
      clearFeedback();
      busy = true;
      button.disabled = true;
      button.textContent = "正在测试答题 API…";
      showNotice("正在测试答题 API（会发一道合成题，可能消耗少量额度）…", {
        isError: false,
        settingsUrl: null,
        kind: "testing"
      });
      let passed = false;
      try {
        const result = await opts.testApi();
        passed = result?.api_ready === true || result?.ready === true;
        if (!passed) throw new Error(result?.message || result?.error || "答题 API 测试没有通过");
        apiReady = true;
        apiConfigured = true;
        apiMessage = "";
      } catch (error) {
        apiReady = false;
        apiConfigured = true;
        const message = error?.message || "答题 API 测试没有通过";
        showNotice(`${message}。请检查密钥、模型和网络后重试，或去设置里测试。`, { kind: "error" });
        opts.onToast?.(`答题 API 测试失败：${message}`, "error");
      } finally {
        busy = false;
        button.disabled = false;
      }
      if (passed) await run();
      else renderIdle();
    };

    button.addEventListener("click", async () => {
      if (busy) return;
      if (apiReady === true) {
        void run();
        return;
      }
      if (apiConfigured === false) {
        openSettings();
        return;
      }
      if (apiConfigured === true) {
        void testAndRun();
        return;
      }
      const state = await refreshApiReady();
      if (state.ready === true) {
        void run();
        return;
      }
      if (state.configured === false) {
        openSettings();
        return;
      }
      if (state.configured === true) {
        void testAndRun();
        return;
      }
      openSettings();
    });

    if (apiReady === false || apiConfigured === false) renderIdle();
    else void refreshApiReady();

    const onSettingsSaved = () => {
      if (!button.isConnected) {
        document.removeEventListener("library-ai-settings-saved", onSettingsSaved);
        document.removeEventListener("api-config-saved", onSettingsSaved);
        return;
      }
      void refreshApiReady();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("library-ai-settings-saved", onSettingsSaved);
      document.addEventListener("api-config-saved", onSettingsSaved);
    }

    return {
      button,
      status,
      previewBox,
      clearFeedback,
      setApiReady,
      refreshApiReady,
      abort: () => controller?.abort()
    };
  }

  const SAFE_ADOPT_SPOT_FORBIDDEN_RE = /[\r\n${}\\]/;

  /**
   * 筛选题卡上可由人工一键采纳 MinerU 建议的局部短符号分歧（纯函数，不改数据）。
   * @param {object} q 题卡对象
   * @returns {Array<{ n: number, field: string, start: number, end: number, reading: string, mineru: string }>}
   */
  function adoptableCheckSpots(q) {
    if (!q || typeof q !== "object") return [];
    if (q.body_mode === "source_image") return [];
    if (q.state !== "green" && q.state !== "yellow") return [];
    const rawSpots = Array.isArray(q.check_spots) ? q.check_spots : [];
    const options = q.options && typeof q.options === "object" ? q.options : {};
    const candidates = [];
    const seenNumbers = new Set();
    for (const spot of rawSpots) {
      if (!spot || typeof spot !== "object") continue;
      const n = spot.n;
      if (!Number.isInteger(n) || n < 1 || seenNumbers.has(n)) continue;
      const field = typeof spot.field === "string" ? spot.field : "";
      if (!field) continue;
      const start = spot.start;
      const end = spot.end;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) continue;
      const sourceText = field === "stem" ? String(q.stem || "") : String(options[field] || "");
      const slice = sourceText.slice(start, end);
      const expected = spot.text !== undefined && spot.text !== null ? String(spot.text) : String(spot.reading || "");
      if (!expected || slice !== expected) continue;
      const mineru = String(spot.mineru || "");
      if (!mineru || mineru.length > 12 || mineru === slice || SAFE_ADOPT_SPOT_FORBIDDEN_RE.test(mineru)) continue;
      seenNumbers.add(n);
      candidates.push({ n, field, start, end, reading: slice, mineru });
    }
    // 同字段若出现区间重叠，剔除重叠项，避免一键批量替换破坏公式结构
    const byField = new Map();
    for (const item of candidates) {
      if (!byField.has(item.field)) byField.set(item.field, []);
      byField.get(item.field).push(item);
    }
    const overlapNumbers = new Set();
    for (const group of byField.values()) {
      group.sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 1; i < group.length; i += 1) {
        if (group[i].start < group[i - 1].end) {
          overlapNumbers.add(group[i - 1].n);
          overlapNumbers.add(group[i].n);
        }
      }
    }
    return candidates.filter((item) => !overlapNumbers.has(item.n));
  }

  /**
   * 为多个可采纳符号分歧生成批量操作按钮文案。
   * @param {Array<{ mineru: string }>} spots 可采纳分歧列表
   * @returns {string}
   */
  function formatAdoptSpotSummary(spots) {
    const list = Array.isArray(spots) ? spots : [];
    if (!list.length) return "";
    if (list.length === 1) return `改为「${list[0].mineru}」`;
    const uniqueTargets = new Set(list.map((item) => String(item.mineru || "")));
    if (uniqueTargets.size === 1) {
      return `全部改为「${list[0].mineru}」（${list.length} 处）`;
    }
    return `全部改为 MinerU（${list.length} 处）`;
  }

  return Object.freeze({
    OPTION_KEYS,
    QUESTION_TYPE_META,
    QUESTION_TYPE_UNKNOWN,
    getQuestionTypeMeta,
    createTypeIcon,
    parseTypeFlag,
    adoptableCheckSpots,
    formatAdoptSpotSummary,
    suggestQuestionType,
    buildTypeSegmentControl,
    QBTableText,
    insertStemBlank,
    fitAutoHeight,
    buildEditorBar,
    buildStemToolbar,
    buildDynamicOptionEditor,
    bindPreviewCursorSync,
    createAiRecommendWidget
  });
});
