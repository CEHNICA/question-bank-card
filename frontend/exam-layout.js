/* Fixed A4 composition shared by the preview and the local PDF renderer. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ExamLayout = api;
})(typeof window === "undefined" ? globalThis : window, function () {
  "use strict";
  const MM = 96 / 25.4;
  const PAGE_WIDTH = 210 * MM, BODY_WIDTH = 178 * MM, BODY_HEIGHT = 261 * MM;
  // 没写毫米数的整行配图：150dpi 自然尺寸之外还要受题库卡片显示宽度上限约束
  //（Eagle 工作台 .qb-figure img 的 max-width 300px）。清稿后的高清图（1024px+）
  // 只按 150dpi 会被拉到 178mm 整栏、独占半页；题库卡片里它只显示约 300px 宽（79.4mm）。
  // 只限宽不限高：竖长图仍由页高上限 210mm 兜底。显式毫米数不受此上限影响。
  const DEFAULT_FIGURE_MAX_WIDTH_PX = 300;
  // tab 是 Word 导出方式（制表位对齐，不建表格，兼容 EE）；预览按 auto 排，所以 requestedColumns 返回 0。
  const choices = new Set(["auto", "single_row", "four", "two", "vertical", "tab"]);
  // 留白统一用毫米数。旧草稿存的是 none/small/medium/large，这里继续认。
  const writingSpace = Object.freeze({ none: 0, small: 12, medium: 30, large: 60 });
  const SPACE_MAX = 200;
  // 解答题留白允许调到 0（不留白）——不再强制保底；「智能」档下解答题默认留 30 毫米。
  const FREE_RESPONSE_MIN = 0;
  // 「智能」档下解答题留多少。
  const AUTO_FREE_RESPONSE = 30;
  // 题卡里显式左右环绕的配图写死了 CSS 宽：clamp(140px, 38%, 320px)（styles.css）。
  // 纸面没写死毫米数的环绕图照着用同一个默认宽度，否则 150dpi 自然尺寸常常超过 58% 栏宽，
  // 一进「智能兜底」就被打回整行：题卡上图文左右并排，卷面上却变成一张占满整行的大图。
  function stemFloatWidthMm(colWidthMm) {
    return Math.min(Math.max(140 * 25.4 / 96, colWidthMm * 0.38), 320 * 25.4 / 96);
  }
  const positions = new Set(["left", "center", "right"]);
  const figureLayouts = new Set(["auto", "block", "left", "right"]);
  function pageSpec(options = {}) {
    const spec = options && options.paper_spec === "a3_2col" ? "a3_2col" : "a4";
    const seal = Boolean(options && options.seal_line);
    if (spec === "a3_2col") {
      return seal
        ? { paperSpec: "a3_2col", sealLine: true, pageWidthMm: 420, pageHeightMm: 297, colWidthMm: 180, bodyHeightMm: 261, columns: 2, colGapMm: 14, sealMarginMm: 30, outerMarginMm: 16 }
        : { paperSpec: "a3_2col", sealLine: false, pageWidthMm: 420, pageHeightMm: 297, colWidthMm: 184, bodyHeightMm: 261, columns: 2, colGapMm: 16, sealMarginMm: 18, outerMarginMm: 18 };
    }
    return seal
      ? { paperSpec: "a4", sealLine: true, pageWidthMm: 210, pageHeightMm: 297, colWidthMm: 168, bodyHeightMm: 261, columns: 1, colGapMm: 0, sealMarginMm: 28, outerMarginMm: 14 }
      : { paperSpec: "a4", sealLine: false, pageWidthMm: 210, pageHeightMm: 297, colWidthMm: 178, bodyHeightMm: 261, columns: 1, colGapMm: 0, sealMarginMm: 16, outerMarginMm: 16 };
  }
  function figureSettings(value) {
    // 老师在预览里对配图做的调整：width 是「第几张图 → 纸面上几毫米」，align 管整行
    // 靠左还是靠右，breaks 里是从下一行开始的那几张。存储层已经查过一遍，这里再收
    // 一次尾，是因为排版代码不只被草稿喂：导出 PDF 时 options 是从 JSON 直接送进
    // 来的同一个函数。
    const result = {};
    for (const [id, setting] of Object.entries(value || {})) {
      if (!setting || typeof setting !== "object") continue;
      const widths = {};
      for (const [key, millimetres] of Object.entries(setting.width || {})) {
        const index = Number(key), size = Number(millimetres);
        if (Number.isInteger(index) && index >= 0 && Number.isFinite(size) && size > 0) widths[index] = size;
      }
      const breaks = [...new Set((Array.isArray(setting.breaks) ? setting.breaks : [])
        .map(Number).filter(value => Number.isInteger(value) && value >= 0))].sort((a, b) => a - b);
      const entry = {};
      if (Object.keys(widths).length) entry.width = widths;
      // 单题显式选了位置就留下（含居中）；缺省跟随全卷 figure_align。
      if (positions.has(setting.align)) entry.align = setting.align;
      if (breaks.length) entry.breaks = breaks;
      if (typeof setting.anchor === "string") entry.anchor = setting.anchor.trim().slice(0, 120);
      if (typeof setting.same_row === "boolean") entry.same_row = setting.same_row;
      if (figureLayouts.has(setting.layout)) entry.layout = setting.layout;
      if (setting.items && typeof setting.items === "object") {
        const cleanItems = {};
        for (const [k, ov] of Object.entries(setting.items)) {
          const idx = Number(k);
          if (!Number.isInteger(idx) || idx < 0 || !ov || typeof ov !== "object") continue;
          const clean = {};
          const w = Number(ov.width_mm);
          if (ov.width_mm !== undefined && ov.width_mm !== null && ov.width_mm !== "" && Number.isFinite(w) && w >= 5 && w <= 178) {
            clean.width_mm = Math.round(w * 10) / 10;
          }
          if (typeof ov.align === "string" && (ov.align === "" || positions.has(ov.align))) clean.align = ov.align;
          if (typeof ov.anchor === "string") clean.anchor = ov.anchor.trim().slice(0, 120);
          if (figureLayouts.has(ov.layout)) clean.layout = ov.layout;
          if (Object.keys(clean).length) cleanItems[idx] = clean;
        }
        if (Object.keys(cleanItems).length) entry.items = cleanItems;
      }
      if (Object.keys(entry).length) result[id] = entry;
    }
    return result;
  }
  // 一个留白设置 → 毫米数。解析不出来返回 null（= 没设置）。
  // "auto" 不在这里解决：它要按题型算，见 answerSpace。
  function spaceMm(value) {
    if (typeof value === "number" && Number.isFinite(value)) return Math.min(SPACE_MAX, Math.max(0, value));
    if (typeof value === "string" && Object.hasOwn(writingSpace, value)) return writingSpace[value];
    return null;
  }
  // 归一化一个留白设置：auto 原样保留，其余收敛成数字，非法值丢成 null。
  function normalizeSpace(value) {
    if (value === "auto") return "auto";
    return spaceMm(value);
  }
  function normalize(options = {}) {
    const answerSpace = normalizeSpace(options.answer_space);
    return {
      pagination: options.pagination === "keep" ? "keep" : "compact",
      option_layout: choices.has(options.option_layout) ? options.option_layout : "auto",
      option_overrides: Object.fromEntries(Object.entries(options.option_overrides || {}).filter(([, value]) => choices.has(value))),
      answer_space: answerSpace === null ? "none" : answerSpace,
      answer_space_overrides: Object.fromEntries(Object.entries(options.answer_space_overrides || {})
        .map(([id, value]) => [id, normalizeSpace(value)])
        .filter(([, value]) => value !== null)),
      question_breaks: Array.isArray(options.question_breaks) ? [...new Set(options.question_breaks.filter(value => typeof value === "string"))] : [],
      figure_align: positions.has(options.figure_align) ? options.figure_align : "right",
      figure_overrides: figureSettings(options.figure_overrides)
    };
  }
  function keepWhole(height, pageHeight, mode) { return mode === "keep" && height <= pageHeight + .5; }
  function requestedColumns(layout, count) {
    if (layout === "vertical") return 1;
    if (layout === "single_row") return Math.max(1, Math.min(count || 1, 5));
    if (layout === "four") return count <= 4 ? Math.max(1, count) : 2;
    if (layout === "two") return Math.min(2, Math.max(1, count || 1));
    return 0;
  }
  // 某题最终留白多少毫米。返回数字，0 = 不留白。
  // 每道题都能有留白（不再只有解答题）；解答题也可以设成 0（FREE_RESPONSE_MIN 为 0，不再兜底）。
  function answerSpace(type, id, options = {}) {
    if (options.document === "answers"
      || (options.document === "combined" && options.answer_layout === "inline")) return 0;
    const normalized = normalize(options);
    const raw = Object.hasOwn(normalized.answer_space_overrides, id)
      ? normalized.answer_space_overrides[id]
      : normalized.answer_space;
    const mm = raw === "auto"
      ? (type === "free_response" ? AUTO_FREE_RESPONSE : 0)
      : (typeof raw === "number" ? raw : 0);
    return type === "free_response" && mm < FREE_RESPONSE_MIN ? FREE_RESPONSE_MIN : mm;
  }
  function answerSpaceMm(value, type) {
    if (value === "auto") return type === "free_response" ? AUTO_FREE_RESPONSE : 0;
    const mm = spaceMm(value);
    return mm === null ? 0 : mm;
  }
  function alignQuestionNumber(question) {
    const stem = question.querySelector(".qb-stem"), body = stem?.querySelector(".qb-stem-body");
    if (!stem || !body) return;
    const first = Array.from(body.childNodes).find(child => child.nodeType === 1 || (child.nodeType === 3 && child.textContent.trim()));
    // A real inline first line shares its baseline with the number. A table
    // or standalone display starts at the top instead of using its last row.
    stem.dataset.examFirstLine = first?.nodeType === 1 && first.matches(".qb-math.is-display, .qb-math-display-group, .qb-table-wrap, table, figure, img") ? "block" : "inline";
  }
  function element(doc, tag, className, text) {
    const node = doc.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function clean(node) {
    node.querySelectorAll(
      ".no-print, .print-formula-fallback, .print-overflow-hint, .qb-fig-handle, .qb-fig-layout-trigger, .qb-fig-hover-pill, .qb-fig-row-pill, .qb-fig-size-badge"
    ).forEach(child => child.remove());
    node.querySelectorAll("[id]").forEach(child => child.removeAttribute("id"));
    node.querySelectorAll("[data-print-overflow]").forEach(child => { delete child.dataset.printOverflow; child.removeAttribute("tabindex"); child.removeAttribute("aria-describedby"); });
    return node;
  }
  function outerHeight(node) {
    const css = node.ownerDocument.defaultView.getComputedStyle(node);
    return node.getBoundingClientRect().height + (parseFloat(css.marginTop) || 0) + (parseFloat(css.marginBottom) || 0);
  }
  function fitOptions(question, options, warnings) {
    const id = question.dataset.questionId;
    const layout = options.option_overrides[id] || options.option_layout;
    question.querySelectorAll(".qb-options").forEach(list => {
      const count = list.children.length;
      let columns = requestedColumns(layout, count);
      if (!columns) {
        columns = Number(list.dataset.cols)
          || (list.classList.contains("cols-5") ? 5
            : list.classList.contains("cols-4") ? 4
              : list.classList.contains("cols-3") ? 3
                : list.classList.contains("cols-2") ? 2 : 1);
      }
      if (count > 4 && columns === 4 && layout !== "single_row") columns = 2;
      const start = columns;
      const setColumns = value => {
        list.classList.remove("cols-1", "cols-2", "cols-3", "cols-4", "cols-5");
        list.classList.add(`cols-${value}`);
        list.style.gridTemplateColumns = `repeat(${value}, minmax(0, 1fr))`;
      };
      // 量「一条选项排成一行有多宽」时，正文和里面的公式都要按住不折行。
      // 只给 .qb-option-body 写 nowrap 不够：打印样式特意让公式可以在运算符处
      // 折行（.print-paper .katex-html { white-space: normal }），公式自己折成
      // 两行后 scrollWidth 正好等于 clientWidth，看着像「放得下」。
      // 实际出卷时 \ln(y-x+1)>0 就在 + 后面断开，>0 掉到第二行；
      // 四栏的栏数被原样带进 Word，纸面上和 C/D 对不齐。
      const overflows = () => {
        const held = [];
        const hold = (node) => {
          held.push([node, node.style.whiteSpace]);
          node.style.whiteSpace = "nowrap";
        };
        for (const body of list.querySelectorAll(".qb-option-body")) {
          hold(body);
          for (const math of body.querySelectorAll(".katex, .katex-html, .katex .base")) hold(math);
        }
        try {
          return Array.from(list.querySelectorAll(".qb-option-body, .qb-figure, .katex-html")).some(field => {
            if (field.scrollWidth > field.clientWidth + 2) return true;
            if (field.classList.contains("katex-html")) return Array.from(field.children).some(base => base.getBoundingClientRect().width > field.closest(".qb-option-body").clientWidth + 2);
            return false;
          });
        } finally {
          for (const [node, value] of held.reverse()) {
            if (value) node.style.whiteSpace = value;
            else if (typeof node.style.removeProperty === "function") node.style.removeProperty("white-space");
            else node.style.whiteSpace = "";
          }
        }
      };
      setColumns(columns);
      while (columns > 1 && overflows()) {
        columns = columns === 5 ? 3 : columns > 2 ? 2 : 1;
        setColumns(columns);
      }
      if (layout !== "auto" && (columns !== start || (layout === "four" && count > 4))) {
        const colLabel = columns === 3 ? "三列" : columns === 2 ? "两列" : "一列";
        warnings.push(`第 ${question.querySelector(".qb-number")?.textContent.replace(/\.$/, "") || "?"} 题选项较长，已改为${colLabel}，保留全部选项。`);
      }
      list.dataset.examColumns = String(columns);
    });
  }
  // Character boundaries permit prose to continue, while complete maths, figures,
  // option groups and table rows remain indivisible. DOM Range keeps their markup.
  function boundaries(node, pageHeight) {
    const content = node.matches(".print-answer-row") ? node.lastElementChild : node;
    const out = [{ node: content, offset: 0 }];
    const atomic = ".qb-math, .qb-math-display-group, .katex, figure, img, .print-answer-space, tr";
    function visit(child) {
      if (child.nodeType === 3) {
        let offset = 0;
        for (const char of child.textContent) { offset += char.length; out.push({ node: child, offset }); }
        return;
      }
      if (child.nodeType !== 1) return;
      // 图组不进这个名单：一整组图跟页面一样高的时候，整组当一块就永远放不下
      // （真实样本：九上第 227 题，六张图合起来 985px，页高 986px），二分找不到任何
      // 能放下的片段，整卷导出直接失败。组里每张图各自不许拆，组与组之间可以分页。
      // 选项反过来：一条选项列表被拆到两页比放不下更难读，所以仍按整块算。
      const whole = child.matches(atomic) || (child.matches(".qb-options, .qb-option, .qb-figure-row-group, .qb-stem.has-print-float") && outerHeight(child) <= pageHeight);
      if (whole) {
        const index = Array.prototype.indexOf.call(child.parentNode.childNodes, child);
        // 整块前面也要留一个可断点。一整块图表常常「自己放得下、跟着前面的文字就放不下」
        // （真实样本：九上第 227 题，六张图合起来 961px，加上一行文字就超过一页）。
        // 没有这个断点时二分找不到任何能放下的片段，整卷导出直接失败，
        // 而整块照旧不许拆——该分的是分页，不是这块图本身。
        const before = { node: child.parentNode, offset: index };
        const last = out[out.length - 1];
        if (!last || last.node !== before.node || last.offset !== before.offset) out.push(before);
        out.push({ node: child.parentNode, offset: index + 1 });
      } else Array.from(child.childNodes).forEach(visit);
    }
    Array.from(content.childNodes).forEach(visit);
    out.push({ node: content, offset: content.childNodes.length });
    return out;
  }
  // 报不出一句「哪道题」的话，老师就得自己一题题试。
  function describe(node) {
    if (node.matches?.(".print-question")) {
      const number = String(node.querySelector(".qb-number")?.textContent || node.dataset.questionId || "?").replace(/\.$/, "");
      return `第 ${number} 题`;
    }
    return node.matches?.(".print-answer-row") ? "答题区" : "分区标题";
  }
  function fragment(node, points, from, to, continued) {
    const range = node.ownerDocument.createRange();
    range.setStart(points[from].node, points[from].offset); range.setEnd(points[to].node, points[to].offset);
    const result = node.cloneNode(false);
    if (node.matches(".print-answer-row")) {
      // A range wholly inside the answer body may return several sibling
      // paragraphs. Rebuild the two grid cells instead of placing those
      // paragraphs directly in the row's narrow number column.
      const label = node.firstElementChild.cloneNode(true), body = node.lastElementChild.cloneNode(false);
      if (continued) label.textContent = label.textContent ? `${label.textContent}（续）` : "续";
      body.append(range.cloneContents()); result.append(label, body);
    } else {
      // cloneContents() returns only what the range covers: when both ends fall
      // inside the same .qb-stem-body — a question running onto the next page —
      // the shared ancestors are dropped and the fragment becomes bare text
      // nodes. Only .qb-stem-body carries white-space: pre-wrap, so every blank
      // line in the stem then collapses into a space on paper. Re-wrap the cloned
      // content in shallow copies of the ancestors between the range and here.
      const shared = range.commonAncestorContainer;
      const innermost = shared.nodeType === 3 ? shared.parentNode : shared;
      if (innermost && innermost !== node && node.contains(innermost)) {
        const chain = [];
        for (let up = innermost; up && up !== node; up = up.parentNode) chain.unshift(up);
        let host = result;
        for (const ancestor of chain) {
          const copy = ancestor.cloneNode(false);
          host.append(copy);
          host = copy;
        }
        host.append(range.cloneContents());
      } else result.append(range.cloneContents());
    }
    result.classList.add("exam-fragment");
    if (continued) {
      result.dataset.continuation = "1";
      const stem = result.querySelector(".qb-stem");
      if (stem && !stem.querySelector(".qb-number")) {
        const number = node.querySelector(".qb-number")?.textContent || "";
        stem.prepend(element(node.ownerDocument, "span", "qb-number exam-continued", `${number}（续）`));
      }
      if (!stem && node.matches(".print-question")) result.prepend(element(node.ownerDocument, "div", "exam-continuation-label", `第 ${parseInt(node.querySelector(".qb-number")?.textContent, 10) || "?"} 题（续）`));
      if (node.matches(".print-answer-row") && result.firstElementChild?.tagName !== "STRONG") result.prepend(element(node.ownerDocument, "strong", "exam-continued", `${node.querySelector("strong")?.textContent || ""}（续）`));
      // Repeat the table's header row when the next page starts inside its body.
      // 表头行是 qb-render.js 打的标记（整行都是表头格的那一行）。
      // 早先这里找的是 <thead>，可渲染出来的表格根本没有 thead —— 整段等于
      // 死代码：实测 40 行的表跨页后，第二页一个列名都没有，读者根本不知道
      // 那一列是什么。片段自带表头行时（切点刚好在表头之后）不要重复加。
      result.querySelectorAll("table").forEach(table => {
        if (table.querySelector("tr.qb-table-head-row")) return;
        const source = node.querySelector(`table[data-exam-table="${table.dataset.examTable}"] tr.qb-table-head-row`);
        if (source) table.insertBefore(source.cloneNode(true), table.firstElementChild);
      });
    }
    return result;
  }
  // Apply the same formula fit to the final A4 width in preview and PDF.
  // Screen-only preprocessing used to alter the preview clone while the PDF
  // retained the original size, changing line breaks and sometimes pagination.
  function fitFormulas(root) {
    let overflow = 0;
    root.querySelectorAll(".katex").forEach(math => {
      math.style.removeProperty("--print-math-size");
      delete math.dataset.examMathOverflow;
    });
    root.querySelectorAll(".qb-math").forEach(span => {
      const math = span.querySelector(".katex"), html = math?.querySelector(".katex-html");
      if (!html) return;
      const field = span.closest(".qb-stem-body, .qb-option-body, .qb-analysis, .print-answer-row > div") || span.parentElement;
      // 环绕图的题干里 .qb-stem-body 是行内 span（贴合浮动图片绕排），行内元素
      // 的 clientWidth 恒为 0，不能拿它当版心宽度 —— 之前会被算成“公式超宽”
      // 而拦住整个 PDF 导出（哪怕只是 \frac{2\pi}{3} 这样的小公式）。行内时
      // 退回包围盒宽度（等于文字绕排时最宽一行的可用宽度）。
      const rectWidth = typeof field.getBoundingClientRect === "function" ? field.getBoundingClientRect().width : 0;
      const available = (field.clientWidth || rectWidth) - 6;
      if (available <= 0) return;
      const widest = Math.max(0, ...Array.from(html.children, base => base.getBoundingClientRect().width));
      if (widest <= available + 1) return;
      const size = parseFloat((root.ownerDocument?.defaultView || globalThis).getComputedStyle(math).fontSize);
      const fitted = size * available / widest;
      if (Number.isFinite(fitted) && fitted >= 12) math.style.setProperty("--print-math-size", `${fitted}px`);
      else { math.dataset.examMathOverflow = "1"; overflow += 1; }
    });
    return overflow;
  }

  // .qb-figures 的行距就是它自己的 14px gap。Word 那边两行配图之间隔的是一个
  // 3.70mm 的小段落（同样是 14px），两边必须一样，所以这里插入的占位空隙也按 14px 算。
  const FIGURE_GAP_PX = 14;
  function applyFigureOverrides(work, options) {
    const normalized = normalize(options);
    const overrides = normalized.figure_overrides || {};
    const defaultAlign = normalized.figure_align || "right";
    work.querySelectorAll(".print-question").forEach(question => {
      const setting = overrides[question.dataset.questionId] || {};
      const floatedFigures = typeof question.querySelectorAll === "function"
        ? Array.from(question.querySelectorAll(".qb-stem > .qb-figure.is-print-float"))
        : [];
      const rows = typeof question.querySelectorAll === "function"
        ? Array.from(question.querySelectorAll(".qb-figures"))
        : (question.querySelector?.(".qb-figures") ? [question.querySelector(".qb-figures")] : []);
      if (!rows.length && !floatedFigures.length) return;
      const breakSet = new Set((setting.breaks || []).filter(index => index > 0));
      let globalIndex = 0;
      floatedFigures.forEach(figure => {
        const idx = globalIndex++;
        const millimetres = setting.width ? setting.width[idx] : 0;
        const image = figure.querySelector("img");
        if (image && millimetres) image.dataset.figureWidth = String(millimetres);
        if (figure.dataset) figure.dataset.examFigIndex = String(idx);
      });
      rows.forEach(row => {
        const persistedAlign = row.getAttribute?.("data-fig-align") || row.dataset?.figAlign || "";
        const align = positions.has(setting.align)
          ? setting.align
          : (positions.has(persistedAlign) ? persistedAlign : defaultAlign);
        const justify = align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center";
        // flex 要用 flex-start/flex-end；裸写 left/right 在部分引擎上不生效，预览会一直像居中。
        row.style.justifyContent = justify;
        const allFigures = typeof row.querySelectorAll === "function"
          ? Array.from(row.querySelectorAll(".qb-figure"))
          : Array.from(row.children || []).filter(child => child.classList?.contains("qb-figure"));
        const localStart = globalIndex;
        allFigures.forEach((figure, localIdx) => {
          const idx = localStart + localIdx;
          const millimetres = setting.width ? setting.width[idx] : 0;
          const image = figure.querySelector("img");
          if (image && millimetres) image.dataset.figureWidth = String(millimetres);
          if (figure.dataset) figure.dataset.examFigIndex = String(idx);
        });
        globalIndex += allFigures.length;
        const rowBreaks = allFigures
          .map((figure, localIdx) => ({ figure, localIdx, idx: localStart + localIdx }))
          .filter(item => item.localIdx > 0 && breakSet.has(item.idx));
        if (!rowBreaks.length) return;
        // flex 只会自然换行，「这张图必须另起一行」只能用占满整宽的空隙表达：它自己独占
        // 一行，后面的图自然落到下一行。行距得单独再给一份 —— 把 row-gap 归零、让这个
        // 空隙自己长到 14px，否则空隙自己占的那一行会再吃两道 14px，行与行之间变成
        // 28px，而 Word 那边只隔 3.70mm。预览和纸面就不一样了。
        row.style.rowGap = "0";
        const makeSpacer = () => {
          const spacer = element(row.ownerDocument, "div", "qb-figure-break");
          spacer.setAttribute("aria-hidden", "true");
          spacer.style.flex = "0 0 100%";
          spacer.style.alignSelf = "flex-start";
          spacer.style.height = `${FIGURE_GAP_PX}px`;
          return spacer;
        };
        // 若断点落在同行组内部，先把该同行组在断点处拆成两段，再插换行空隙。
        const groups = typeof row.querySelectorAll === "function" ? Array.from(row.querySelectorAll(".qb-figure-row-group")) : [];
        groups.forEach(group => {
          const members = Array.from(group.children).filter(child => child.classList.contains("qb-figure"));
          const cuts = [];
          members.forEach((fig, pos) => {
            const idx = Number(fig.dataset.examFigIndex);
            if (pos > 0 && breakSet.has(idx)) cuts.push(pos);
          });
          if (!cuts.length) return;
          const slices = [];
          let from = 0;
          cuts.forEach(cut => { slices.push(members.slice(from, cut)); from = cut; });
          slices.push(members.slice(from));
          const fragment = row.ownerDocument.createDocumentFragment();
          slices.forEach((slice, sliceIndex) => {
            if (sliceIndex > 0) fragment.append(makeSpacer());
            if (slice.length >= 2) {
              const sub = element(row.ownerDocument, "div",
                slice.some(fig => fig.querySelector(".qb-figure-caption"))
                  ? "qb-figure-row-group has-captions" : "qb-figure-row-group");
              if (group.dataset.rowGroup) sub.dataset.rowGroup = `${group.dataset.rowGroup}_${sliceIndex}`;
              sub.dataset.count = String(slice.length);
              slice.forEach(fig => sub.append(fig));
              fragment.append(sub);
            } else if (slice.length === 1) {
              fragment.append(slice[0]);
            }
          });
          group.replaceWith(fragment);
        });
        rowBreaks.forEach(({ figure }) => {
          if (!figure.parentElement || figure.parentElement === row) figure.before(makeSpacer());
          else if (figure.parentElement?.classList?.contains("qb-figure-row-group")
            && figure.parentElement.firstElementChild === figure
            && figure.parentElement.previousElementSibling
            && !figure.parentElement.previousElementSibling.classList.contains("qb-figure-break")) {
            figure.parentElement.before(makeSpacer());
          }
        });
      });
    });
  }

  async function paginate(source, supplied = {}) {
    if (!source?.ownerDocument || !supplied.host) throw new Error("缺少 A4 排版容器");
    const options = normalize(supplied), host = supplied.host, doc = source.ownerDocument;
    const spec = pageSpec(supplied);
    const colWidthPx = spec.colWidthMm * MM, bodyHeightPx = spec.bodyHeightMm * MM;
    const warnings = [], pages = [], bodies = [];
    const measure = element(doc, "div", "exam-layout-measure print-flow");
    measure.style.width = `${spec.colWidthMm}mm`;
    measure.style.setProperty("--exam-font-size", source.style.getPropertyValue("--exam-font-size") || "12pt");
    measure.dataset.answerSpace = source.dataset.answerSpace || "none";
    doc.body.append(measure);
    const work = clean(source.cloneNode(true)); work.removeAttribute("id"); work.classList.remove("exam-source"); work.classList.add("print-flow");
    work.style.width = `${spec.colWidthMm}mm`;
    measure.append(work);
    try {
      // Newly inserted maths can start its font requests only when the browser
      // lays it out. Reading fonts.ready before that first layout can resolve
      // the previous, already-ready promise and measure fallback glyphs. The
      // URL fonts in the preview and embedded PDF fonts must both finish first.
      work.getBoundingClientRect();
      await (doc.fonts?.ready || Promise.resolve());
      if (work.querySelector(".katex") && doc.fonts && typeof doc.fonts[Symbol.iterator] === "function"
        && Array.from(doc.fonts).some(face => face.status === "error" && /KaTeX_/.test(face.family))) {
        throw new Error("公式字体未能载入，请刷新组卷页面后重试。");
      }
      applyFigureOverrides(work, options);
      // 选项栏数先在配图定尺寸之前定下来：样式表里的容器查询在 178mm 正文宽下
      // 会先把 cols-4 折成两栏，真正的栏数是这里写进 inline style 的。不先定栏，
      // 选项配图量到的是「两栏时」的栏宽（约 283px），等会儿变四栏就只剩 116px，
      // 行内 height 却还按 283px 那档留着 —— 又是一段大空白。
      work.querySelectorAll(".print-question").forEach(question => {
        alignQuestionNumber(question);
        fitOptions(question, options, warnings);
      });
      const floatCapPx = stemFloatWidthMm(spec.colWidthMm) * MM;
      await Promise.all(Array.from(work.querySelectorAll("img"), async image => {
        image.loading = "eager";
        if (typeof image.decode === "function") {
          try { await image.decode(); } catch { throw new Error("试卷配图未能载入，请重试"); }
        }
        if (!image.naturalWidth) throw new Error("试卷配图未能载入，请重试");
        // Match Word's natural 150 dpi size, capped to the library card bounds
        // (300×210 px) and printable bounds. Explicit millimetres bypass the card cap.
        const chosenWidth = Number(image.dataset.figureWidth) || Number(image.dataset.solutionWidth);
        const sourceBodyImage = image.closest && image.closest(".qb-question-image");
        const defaultScale = sourceBodyImage
          ? 96 / 150
          : Math.min(96 / 150, DEFAULT_FIGURE_MAX_WIDTH_PX / image.naturalWidth);
        const imageScale = Math.min(chosenWidth > 0
          ? Math.max(5, Math.min(chosenWidth, 178)) * MM / image.naturalWidth
          : defaultScale,
          BODY_WIDTH / image.naturalWidth, 210 * MM / image.naturalHeight);
        const colScale = Math.min(imageScale, colWidthPx / image.naturalWidth);
        // 显式左右环绕的题干配图、又没写死毫米数时，默认按题卡的 clamp(140px, 38%, 320px) 收窄，
        // 它才真的浮得起来（不然大图超过栏宽 58% 会被下面的「智能兜底」打回整行）。
        const floatScale = image.closest && image.closest(".qb-stem > .qb-figure.is-print-float") && !(chosenWidth > 0)
          ? Math.min(colScale, floatCapPx / image.naturalWidth)
          : colScale;
        // 选项配图住在选项栏里，不是正文整栏：四栏选项里一格只有 30 毫米左右。
        // 以前一律按正文 178 毫米给图片定尺寸，CSS 的 max-width:100% 把宽度夹回栏宽，
        // 行内 height 却还是按整栏算的（四栏里 657px 高）—— object-fit:contain 把
        // 图片缩在中间，上下各留一大段空白，选项一题就撑掉大半页。量它自己那一格
        // 真正能用的宽度，宽高同比例缩，才不会留白，分页也才准。
        const optionFigure = image.closest(".qb-option") ? image.closest(".qb-figure") : null;
        const figureWidthPx = optionFigure && optionFigure.clientWidth > 0
          ? Math.min(colWidthPx, optionFigure.clientWidth)
          : colWidthPx;
        const fittedScale = Math.min(floatScale, figureWidthPx / image.naturalWidth);
        image.style.width = `${image.naturalWidth * fittedScale}px`;
        image.style.height = `${Math.max(1, Math.round(image.naturalHeight * fittedScale))}px`;
      }));
      // 纸面环绕智能兜底：若显式左右环绕图超过栏宽 58% 或剩余文字宽度不足 40mm（或图高于 140mm），
      // 自动退回整行，保证预览、PDF 与 Word 导出 1:1 一致且不会挤压成细长条。
      const maxWrapWidthPx = Math.min(colWidthPx * 0.58, Math.max(0, colWidthPx - 40 * MM));
      const maxWrapHeightPx = 140 * MM;
      work.querySelectorAll(".qb-stem > .qb-figure.is-print-float").forEach(fig => {
        const stem = fig.parentElement;
        const img = fig.querySelector("img");
        if (!stem || !img) return;
        const wPx = parseFloat(img.style.width) || 0;
        const hPx = parseFloat(img.style.height) || 0;
        if (wPx > maxWrapWidthPx + 0.5 || hPx > maxWrapHeightPx + 0.5 || maxWrapWidthPx < 20 * MM) {
          fig.classList.remove("is-print-float", "is-float-left", "is-float-right");
          // 退回整行的图按普通整行图的 150dpi 自然尺寸重新摆，别留着环绕档收窄过的宽度
          // （Word 那边退回整行也是自然尺寸，两边必须一致）。
          if (!(Number(img.dataset.figureWidth) > 0) && img.naturalWidth > 0) {
            const blockScale = Math.min(
              96 / 150,
              DEFAULT_FIGURE_MAX_WIDTH_PX / img.naturalWidth,
              BODY_WIDTH / img.naturalWidth,
              210 * MM / img.naturalHeight,
              colWidthPx / img.naturalWidth
            );
            img.style.width = `${img.naturalWidth * blockScale}px`;
            img.style.height = `${Math.max(1, Math.round(img.naturalHeight * blockScale))}px`;
          }
          const nextEl = stem.nextElementSibling;
          let row = nextEl?.classList?.contains("qb-figures") ? nextEl : null;
          if (!row) {
            row = element(doc, "div", "qb-figures");
            row.style.justifyContent = options.figure_align === "left" ? "flex-start"
              : options.figure_align === "center" ? "center" : "flex-end";
            stem.after(row);
          }
          row.prepend(fig);
          if (!stem.querySelector(":scope > .qb-figure.is-print-float")) {
            stem.classList.remove("has-print-float");
          }
        }
      });
      // 原卷同行多图组：整行统一按同一系数收进栏宽，与 Word _write_figure_line 公式一致。
      work.querySelectorAll(".qb-figure-row-group").forEach(group => {
        const members = Array.from(group.children).filter(child => child.classList.contains("qb-figure"));
        const images = members.map(fig => fig.querySelector("img")).filter(Boolean);
        if (images.length < 2) return;
        const widths = images.map(img => parseFloat(img.style.width) || 0);
        const heights = images.map(img => parseFloat(img.style.height) || 0);
        const sumW = widths.reduce((sum, v) => sum + v, 0);
        const gapsTotal = (images.length - 1) * FIGURE_GAP_PX;
        if (sumW <= 0 || sumW + gapsTotal <= colWidthPx + 0.5) return;
        const available = Math.max(1, colWidthPx - gapsTotal);
        const shrink = available / sumW;
        const minShrunkMm = Math.min(...widths) * shrink / MM;
        if (minShrunkMm >= 15) {
          images.forEach((img, idx) => {
            img.style.width = `${widths[idx] * shrink}px`;
            img.style.height = `${Math.max(1, Math.round(heights[idx] * shrink))}px`;
          });
        } else {
          // 极窄栏放不下同行（如 A3 双栏塞 4 图）：退回自然折行，避免图缩得看不清。
          const frag = doc.createDocumentFragment();
          members.forEach(fig => frag.append(fig));
          group.replaceWith(frag);
        }
      });
      work.querySelectorAll(".print-question").forEach(question => {
        alignQuestionNumber(question);
        fitOptions(question, options, warnings);
      });
      const formulaOverflow = fitFormulas(work);
      if (formulaOverflow) warnings.push(`${formulaOverflow} 处公式超出正文宽度，请调整字号或导出 Word 继续排版。`);
      work.querySelectorAll("table").forEach((table, index) => { table.dataset.examTable = String(index); });
      const probe = element(doc, "div", "exam-layout-probe");
      probe.style.width = `${spec.colWidthMm}mm`;
      measure.append(probe);
      let body, used = 0, sheetCols = [], colIndex = 0;
      function newSheet() {
        const page = element(doc, "article", "exam-page");
        if (spec.columns === 2) page.classList.add("is-a3-2col");
        page.dataset.pageWidthMm = String(spec.pageWidthMm);
        page.dataset.colWidthMm = String(spec.colWidthMm);
        page.style.setProperty("--exam-font-size", measure.style.getPropertyValue("--exam-font-size"));
        page.dataset.answerSpace = measure.dataset.answerSpace;
        if (spec.columns === 2) {
          const colsWrap = element(doc, "div", "exam-sheet-columns");
          const leftCol = element(doc, "div", "exam-page-body exam-col");
          const rightCol = element(doc, "div", "exam-page-body exam-col");
          colsWrap.append(leftCol, rightCol);
          page.append(colsWrap);
          sheetCols = [leftCol, rightCol];
          colIndex = 0;
          body = leftCol;
          bodies.push(leftCol, rightCol);
        } else {
          body = element(doc, "div", "exam-page-body");
          page.append(body);
          sheetCols = [body];
          colIndex = 0;
          bodies.push(body);
        }
        pages.push(page);
        used = 0;
      }
      function newPage() {
        if (spec.columns === 2 && colIndex === 0 && sheetCols[1]) {
          colIndex = 1;
          body = sheetCols[1];
          used = 0;
          return;
        }
        newSheet();
      }
      function height(node) { probe.replaceChildren(node); return outerHeight(node); }
      function add(node, h) { body.append(node); used += h; }
      function atomic(node) {
        const h = height(node);
        if (h > bodyHeightPx + 1) throw new Error(`${describe(node)}有图表或公式高于一页 A4，请调整字号或导出 Word 排版`);
        if (used && used + h > bodyHeightPx + .5) newPage();
        add(node, h);
      }
      newSheet();
      let pending = [], hasQuestion = false;
      // 拆题时留在下一页的「尾巴」至少得有三行高（约 84px），不然宁愿整道题换页 ——
      // 否则卷末会出现一张只印着「19.（续）(3)…」加答题区的孤零零的页。
      const ORPHAN_MIN = 84;
      function writingSpace(blank, question, hasMore = true) {
        const MIN_WRITABLE = 76;
        let remaining = height(blank.cloneNode(true));
        while (remaining > .01) {
          let owner = body.lastElementChild;
          const existing = owner?.matches(".print-question") && owner.dataset.questionId === question.dataset.questionId;
          if (!existing) {
            owner = question.cloneNode(false);
            owner.classList.add("exam-fragment"); owner.dataset.continuation = "1";
            const number = parseInt(question.querySelector(".qb-number")?.textContent, 10) || "?";
            owner.append(element(doc, "div", "exam-continuation-label", `第 ${number} 题答题区（续）`));
          }
          const previousHeight = height(owner.cloneNode(true));
          const available = bodyHeightPx - used - (existing ? 0 : previousHeight);
          // 这一截留白本页还放得下就直接放 —— 哪怕不足两行，也不为它单开一页。
          const allocated = remaining <= available + .5 ? remaining : Math.max(0, available);
          if (allocated < remaining - .5) {
            if (!hasMore) {
              // 卷末最后一块内容：不为这截留白另开一张只有「第 N 题答题区（续）」的空白页，
              // 本页能放下多少就垫多少，剩下不留（老师把留白调到 0 更是一点都不留）。
              if (allocated > 0 && existing) {
                const piece = blank.cloneNode(false);
                piece.style.height = `${allocated}px`;
                owner.append(piece);
                used += height(owner.cloneNode(true)) - previousHeight;
              }
              return;
            }
            if (allocated < MIN_WRITABLE) { newPage(); continue; }
          }
          if (allocated > 0) {
            const piece = blank.cloneNode(false);
            piece.style.height = `${allocated}px`;
            owner.append(piece);
            const nextHeight = height(owner.cloneNode(true));
            if (existing) used += nextHeight - previousHeight;
            else add(owner, nextHeight);
            remaining -= allocated;
          }
          if (remaining > .5) newPage();
          else break;
        }
      }
      function compose(node, forceBreak = false, hasMore = true) {
        const blank = node.matches(".print-question") && Array.from(node.children).find(child => child.matches(".print-answer-space"));
        if (blank && (options.pagination === "compact" || height(node.cloneNode(true)) > bodyHeightPx + .5)) {
          blank.remove();
          compose(node, forceBreak, hasMore);
          writingSpace(blank, node, hasMore);
          return;
        }
        const h = height(node.cloneNode(true));
        const pendingBatch = pending.slice();
        const pendingHeights = pendingBatch.map(heading => height(heading.cloneNode(true)));
        const pendingHeight = pendingHeights.reduce((sum, value) => sum + value, 0);
        const full = !node.matches(".print-answer-row") && keepWhole(h, bodyHeightPx - pendingHeight, options.pagination);
        const minimum = full ? h : Math.min(h, 62);
        if (used && (forceBreak || used + pendingHeight + minimum > bodyHeightPx + .5)) newPage();
        pending.forEach(heading => atomic(heading)); pending = [];
        // 大题标题先跟着「下一题的开头」排在页底试分页；如果下面发现这道题其实要整道
        // 挪到下一页（页底只够一小截尾巴、孤零零的），得把刚放下的标题一起带过去，
        // 不能把「二、多选题」这种标题单独留在上一页页脚。
        let pendingFlushed = pendingBatch.length > 0;
        const restorePendingHeadings = () => {
          if (!pendingFlushed) return;
          pendingFlushed = false;
          for (let i = pendingBatch.length - 1; i >= 0; i--) {
            const heading = pendingBatch[i];
            if (heading.parentNode === body) body.removeChild(heading);
            used -= pendingHeights[i];
          }
          pending = pendingBatch.concat(pending);
        };
        if (h <= bodyHeightPx - used + .5) { add(node, h); return; }
        probe.replaceChildren(node);
        const points = boundaries(node, bodyHeightPx);
        let start = 0, continued = false;
        while (start < points.length - 1) {
          // 上个分支把 pending 的大题标题放回队列后换了新页：新页落笔前必须先
          // 把标题写出来，否则整道题会先排在标题前面（「9. …」跑到「二、多选题」
          // 上方，甚至把标题拖到下一题前）。
          if (pending.length) {
            pending.forEach(heading => atomic(heading));
            pending = [];
          }
          // 换到新的一页后整道题放得下：原样放整题，不要走 slice/fragment()。
          // 切片会把完整的一道题也套上 .exam-fragment，导出端（exam-export.js /
          // library.js 的实测函数）会把它当成「跨页续片」跳过，于是这道题的
          // 实测栏数 / 图宽 / 表位全缺，Word 只能自己猜 —— 第 5 题（四个选项图）
          // 在「两行两个」下因此被猜成竖排，跟预览的两栏对不上。
          if (!continued && start === 0 && h <= bodyHeightPx - used + .5) { add(node, h); return; }
          let low = start + 1, high = points.length - 1, best = start, bestHeight = 0;
          while (low <= high) {
            const middle = Math.floor((low + high) / 2);
            const piece = fragment(node, points, start, middle, continued);
            const size = height(piece);
            if (size <= bodyHeightPx - used + .5) { best = middle; bestHeight = size; low = middle + 1; }
            else high = middle - 1;
          }
          if ((best === start || (!continued && bestHeight < 42)) && used) {
            if (!continued) restorePendingHeadings();
            newPage();
            continue;
          }
          if (best === start) throw new Error(`${describe(node)}有完整公式或图表无法放进 A4，请调整字号或导出 Word 排版`);
          // 别把一小截尾巴（不到三行、单独一小问）甩到下一页：整道题在新的一页放得下，就整道挪过去。
          if (!continued && best < points.length - 1 && used && h <= bodyHeightPx + .5
              && height(fragment(node, points, best, points.length - 1, true)) < ORPHAN_MIN) {
            restorePendingHeadings();
            newPage();
            continue;
          }
          const piece = fragment(node, points, start, best, continued);
          if (!piece.textContent.trim() && !piece.querySelector("img, .print-answer-space")) { start = best; continue; }
          add(piece, bestHeight); start = best; continued = true;
          if (start < points.length - 1) newPage();
        }
      }
      const countText = work.querySelector(".print-footer")?.textContent || "";
      const flowChildren = Array.from(work.children);
      // 这道题后面还有没有内容（题目 / 附加答案行 / 答案卷）：卷末那一段留白不能为了它
      // 单开一页（见 writingSpace 的 !hasMore 分支）。
      const flowHasMore = (index) => flowChildren.slice(index + 1).some(el =>
        el.matches(".print-question") || el.matches(".print-answer-row")
        || (el.matches(".print-answers") && el.querySelector(".print-answer-row")));
      flowChildren.forEach((node, childIndex) => {
        if (node.matches(".print-footer")) return;
        if (node.matches(".print-section")) { pending.push(node.cloneNode(true)); return; }
        if (node.matches(".print-answers")) {
          if (!node.matches(".print-answers-only") && used) newPage();
          Array.from(node.children).forEach(row => {
            if (row.matches(".print-section")) pending.push(row.cloneNode(true)); else compose(row.cloneNode(true));
          });
          return;
        }
        if (node.matches(".print-question")) { compose(node.cloneNode(true), hasQuestion && options.question_breaks.includes(node.dataset.questionId), flowHasMore(childIndex)); hasQuestion = true; }
        else if (node.matches(".print-answer-row")) compose(node.cloneNode(true));
        else atomic(node.cloneNode(true));
      });
      if (pending.length) warnings.push("分区标题后没有题目，已省略空分区。");
      while (pages.length > 1 && !Array.from(pages.at(-1).querySelectorAll(".exam-page-body")).some(col => col.children.length > 0)) {
        pages.pop();
      }
      pages.forEach((page, index) => {
        page.dataset.page = String(index + 1);
        page.setAttribute("aria-label", `第 ${index + 1} 页，共 ${pages.length} 页`);
        if (spec.sealLine && supplied.document !== "answers") {
          const isLeft = index % 2 === 0;
          page.classList.add(isLeft ? "has-seal-left" : "has-seal-right");
          const seal = element(doc, "aside", "exam-seal-band");
          seal.setAttribute("aria-hidden", "true");
          seal.append(
            element(doc, "div", "exam-seal-fields", "学校 __________　班级 __________　姓名 __________　考号 __________"),
            element(doc, "div", "exam-seal-cut", "密　　封　　线　　内　　不　　要　　答　　题")
          );
          page.prepend(seal);
        }
        page.append(element(doc, "footer", "exam-page-number", `第 ${index + 1} 页 / 共 ${pages.length} 页${countText ? ` · ${countText}` : ""}`));
      });
      host.replaceChildren(...pages);
      host.dataset.pageCount = String(pages.length);
      host.dataset.paperSpec = spec.paperSpec;
      host.dataset.colWidthMm = String(spec.colWidthMm);
      scale(host);
      return { page_count: pages.length, pages, warnings: [...new Set(warnings)], formula_overflow: formulaOverflow, paper_spec: spec.paperSpec };
    } finally { measure.remove(); }
  }
  function scale(host) {
    const firstPage = host.querySelector(".exam-page");
    const defaultPageW = (Number(firstPage?.dataset.pageWidthMm) || 210) * MM;
    const available = host.clientWidth || defaultPageW;
    const factor = Math.min(1, available / defaultPageW);
    host.style.setProperty("--exam-scale", String(factor));
    host.querySelectorAll(".exam-page").forEach(page => {
      const pageWidthPx = (Number(page.dataset.pageWidthMm) || 210) * MM;
      let frame = page.parentElement;
      if (!frame?.classList.contains("exam-page-frame")) {
        frame = element(page.ownerDocument, "div", "exam-page-frame");
        page.before(frame); frame.append(page);
      }
      frame.style.width = `${pageWidthPx * factor}px`;
      frame.style.height = `${297 * MM * factor}px`;
      page.style.zoom = "1";
      page.style.transform = `scale(${factor})`;
    });
    return factor;
  }
  return { paginate, scale, normalize, pageSpec, keepWhole, requestedColumns, answerSpace, answerSpaceMm, spaceMm, normalizeSpace, alignQuestionNumber, fitFormulas, applyFigureOverrides, figureSettings, stemFloatWidthMm, PAGE_WIDTH, BODY_WIDTH, BODY_HEIGHT, SPACE_MAX, FREE_RESPONSE_MIN, AUTO_FREE_RESPONSE };
});
