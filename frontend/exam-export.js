/* Export the published text through the same parser as the question preview.
 * No model calls, rewritten question text, remote images or renderer services.
 */
((root, factory) => {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ExamExport = api;
})(typeof window === "undefined" ? globalThis : window, (root) => {
  "use strict";
  const MAX_REQUEST = 2 * 1024 * 1024;
  const EXPLICIT = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g;
  let downloading = false;

  function parser() {
    if (!root.QBRender?.typesetSegments || !root.QBRender?.findTables) throw new Error("题目排版尚未准备好，请稍后再导出。");
    return root.QBRender;
  }

  function segments(source, offset = 0) {
    const parts = parser().typesetSegments(source).map((part) => ({ ...part }));
    // The preview's special ▱ run excludes delimiters. Its \(...\) source
    // offsets use one character for the opening token; export needs both.
    for (const match of source.matchAll(EXPLICIT)) {
      if (!match[0].startsWith("\\(") || !match[0].includes("▱")) continue;
      for (const part of parts) {
        if (part.auto === false && part.start >= match.index + 1 && part.end <= match.index + match[0].length - 1) {
          part.start++; part.end++;
        }
      }
    }
    const result = [];
    let cursor = 0;
    const gap = (to) => {
      if (to <= cursor) return;
      const raw = source.slice(cursor, to);
      result.push({ type: /^(?:\${1,2}|\\[()[\]])$/.test(raw) ? "delimiter" : "text", start: offset + cursor, end: offset + to });
      cursor = to;
    };
    for (const part of parts) {
      if (part.start < cursor || part.end <= part.start || part.end > source.length) throw new Error("题目排版范围有出入，请重新打开预览后再试。");
      gap(part.start);
      const entry = { type: part.type, start: offset + part.start, end: offset + part.end };
      if (part.type === "math") {
        if (!root.katex?.renderToString) throw new Error("公式排版尚未准备好，请稍后再导出。");
        // Native Word uses the standard mathematical ∥/∦ symbols. The
        // preview's negative-space slash macros are presentation-only.
        const markup = root.katex.renderToString(part.latex, {
          output: "mathml", displayMode: Boolean(part.display), throwOnError: true,
          strict: "ignore", trust: false, maxSize: 10, maxExpand: 1000
        });
        const mathml = markup.match(/<math\b[\s\S]*?<\/math>/)?.[0];
        if (!mathml) throw new Error("公式未能完成排版，请检查预览后重试。");
        Object.assign(entry, { latex: part.latex, mathml, display: Boolean(part.display) });
        if (part.displayGroup) entry.displayGroup = part.displayGroup;
      } else if (!["text", "blank", "bracket", "parallelogram"].includes(part.type)) {
        throw new Error("这段题目暂不支持导出排版，请检查预览。");
      }
      result.push(entry);
      cursor = part.end;
    }
    gap(source.length);
    return result;
  }

  function serializeField(value) {
    const source = String(value ?? ""), blocks = [];
    if (!source) return { source, blocks };
    const tables = parser().findTables(source);
    let cursor = 0;
    const text = (end) => {
      if (end > cursor) blocks.push({ type: "text", start: cursor, end, segments: segments(source.slice(cursor, end), cursor) });
      cursor = end;
    };
    for (const table of tables) {
      if (table.start < cursor || table.end <= table.start || table.end > source.length) throw new Error("表格范围有出入，请重新打开预览后再试。");
      text(table.start);
      blocks.push({ type: "table", start: table.start, end: table.end, rows: table.rows.map((row, index) => row.map((cell) => {
        const decoded = cell.decoded ? cell.text : cell.text.replace(/\\\|/g, "|");
        return { source: decoded, header: Boolean(cell.header || (table.header && index === 0)),
          colspan: cell.colspan || 1, rowspan: cell.rowspan || 1, segments: segments(decoded) };
      })) });
      cursor = table.end;
    }
    text(source.length);
    return { source, blocks };
  }

  function selectedAnswer(item, options) {
    if (item.solution_revision !== "origin" && item.solution && (String(item.solution.answer ?? "").trim() || String(item.solution.analysis ?? "").trim() || item.solution.figures?.length)) return { content: item.solution, ai: false, edited: true };
    const original = item.content || {};
    if (String(original.answer ?? "").trim()) return { content: original, ai: false };
    const ai = options.ai_answers ? item.ai_answer : null;
    if (ai && (String(ai.answer ?? "").trim() || String(ai.analysis ?? "").trim())) return { content: ai, ai: true };
    return String(original.analysis ?? "").trim() ? { content: original, ai: false } : null;
  }

  function serializeItem(item, options, format, index) {
    const content = item.content || {}, fields = {};
    // 报错要能让人**直接在这一卷上找到那道题**。「原卷第 12 题」不够：老师手里
    // 是一份组好的卷子，不知道第 12 题是哪道、也不知道是哪份原卷翻到的。
    const where = `本卷第 ${index + 1} 题` + (item.source_filename || item.origin
      ? `（${item.source_filename || item.origin}，原卷第 ${item.number ?? "?"} 题）` : "");
    const add = (name, value, literal = false) => {
      try {
        const source = String(value ?? "");
        fields[name] = literal && source ? { source, blocks: [{ type: "text", start: 0, end: source.length,
          segments: [{ type: "text", start: 0, end: source.length }] }] } : serializeField(source);
      } catch (error) {
        const label = name === "stem" ? "题干" : name === "analysis" ? "解析" : name === "answer" ? "答案" : name.startsWith("options.") ? `选项 ${name.slice(-1)}` : "题源";
        throw new Error(`${where}的${label}未能导出${format === "pdf" ? " PDF" : " Word"}：${error.message}`);
      }
    };
    if (options.document !== "answers" || format === "split") {
      add("stem", content.stem);
      for (const key of parser().OPTION_KEYS) add(`options.${key}`, content.options?.[key]);
      if (options.origin) add("origin", item.origin || content.origin);
    }
    if (options.document !== "questions" || format === "split") {
      const selected = selectedAnswer(item, options)?.content || {};
      const answer = String(selected.answer ?? "");
      add("answer", answer, /^\s*[A-H]{1,8}\s*$/.test(answer));
      add("analysis", selected.analysis);
    }
    return fields;
  }

  function serializeFields(items, options, format = "docx") {
    const result = {};
    items.forEach((item, index) => {
      if (!item || typeof item.id !== "string" || !item.id || Object.hasOwn(result, item.id)) throw new Error("选题编号不完整或重复，请重新打开组卷预览。");
      result[item.id] = serializeItem(item, options, format, index);
    });
    return result;
  }

  // ── 预览实测：选项栏数与配图宽度 ─────────────────────────────────
  // 老师核对的是屏幕，拿到手的是文件。这两样必须照预览那份来：
  //   · 选项排成几栏 —— 后端自己估一遍迟早对不上（实测同一批题里两题栏数不同：
  //     屏幕上两栏，Word 里四栏）。
  //   · 每张图在纸面上多宽 —— 选项里的图在屏幕上被选项栏宽收口过，Word 不知道
  //     这件事，照 150dpi 自然尺寸排，纸上就比屏幕大了一圈（实测 30.69 毫米 → 55.71 毫米）。
  //
  // 经典题库页自己量好了再传进来（library.js 的 measuredOptionColumns /
  // measuredFigureWidths）；题库工作台的预览跑在 iframe 里，父页面从没量过，
  // 那份卷子只能让后端猜 —— 于是「预览看到的」和「导出的」对不上。
  //
  // 这里补上「没人量就自己量」：调用方没给实测值，就从眼前这份预览里量。
  // 同一份预览、同一个排版引擎，量出来的就是老师刚才核对过的那张纸。

  // 找到已经排好版的那张纸。本文档里的（经典题库页），或者同源 iframe 里的
  // （题库工作台的 A4 预览）。没有排过版的空纸不算数。
  // 这一步只准「找到」或「没找到」，不许抛：找不到预览只是量不到实测值，
  // 不能把整条导出带崩（无头环境里 document 上甚至没有 querySelector）。
  function previewPaper() {
    const doc = root.document;
    if (!doc) return null;
    if (typeof doc.querySelector === "function") {
      const own = doc.querySelector(".print-paper[data-page-count]");
      if (own && typeof own.querySelector === "function" && own.querySelector(".print-question")) return own;
    }
    if (typeof doc.querySelectorAll !== "function") return null;
    const frames = doc.querySelectorAll("iframe");
    for (const frame of frames) {
      let frameDoc = null;
      try { frameDoc = frame.contentDocument; } catch (error) { continue; }
      if (!frameDoc || typeof frameDoc.querySelector !== "function") continue;
      const paper = frameDoc.querySelector(".print-paper[data-page-count]");
      if (paper && typeof paper.querySelector === "function" && paper.querySelector(".print-question")) return paper;
    }
    return null;
  }

  // 预览把每道题最后排成几栏写在了选项表上（exam-layout 的 fitOptions 量的是
  // A4 正文宽，跟 Word 的 178 毫米正文宽一样宽）。跨页续片（.exam-fragment）
  // 只带着半道题，它的栏数不算数。
  function measureOptionColumns(paper) {
    const columns = {};
    for (const block of paper.querySelectorAll(".print-question")) {
      const id = block.dataset.questionId;
      if (!id || columns[id] !== undefined) continue;
      if (block.classList.contains("exam-fragment")) continue;
      const value = Number(block.querySelector(".qb-options")?.dataset.examColumns);
      if (Number.isInteger(value) && value >= 1 && value <= 5) columns[id] = value;
    }
    return columns;
  }

  // 预览里哪几道题是**整道**排在同一页上的（没被跨页切成「续」片）。
  // 预览的分页器把跨页的题切成 .exam-fragment 片；没有这个标记的题目块，
  // 就是老师看到的一整道题。Word 排版是静态的，不知道预览怎么分的页 ——
  // 把名单交给它，它就把这些题的题干 / 配图 / 选项链成同页（放不下整道挪到
  // 下一页），不会再出现题干留在上一页页底、选项图甩到下一页的「半道题」。
  function measureWholeQuestions(paper) {
    const blocks = Array.from(paper.querySelectorAll(".print-question"));
    const split = new Set(blocks
      .filter(block => block.classList.contains("exam-fragment"))
      .map(block => block.dataset.questionId)
      .filter(Boolean));
    const whole = [];
    const seen = new Set();
    for (const block of blocks) {
      const id = block.dataset.questionId;
      if (!id || split.has(id) || seen.has(id)) continue;
      seen.add(id);
      whole.push(id);
    }
    return whole;
  }

  // 预览某页是从上一道题的后半截（「19.（续）」）开始时，记下这一页从哪个小问
  // 开头（例如「（2）」）。Word 在长题里是连续段落流，比预览多挤一个小问就会
  // 把（3）甩到下一页；记下小问标记，导出时在这个小问段落前硬分页。
  function measureFragmentStarts(paper) {
    const pages = Array.from(paper.querySelectorAll(".exam-page"));
    if (pages.some(page => page.classList.contains("is-a3-2col"))) return {};
    const starts = {};
    for (let index = 1; index < pages.length; index++) {
      const body = pages[index].querySelector(".exam-page-body");
      const child = body?.firstElementChild;
      if (!child || !child.matches(".print-question.exam-fragment")) continue;
      const id = child.dataset.questionId;
      if (!id) continue;
      const text = (child.innerText || "").slice(0, 120);
      const match = text.match(/（\s*\d+\s*）/) || text.match(/\(\s*\d+\s*\)/);
      if (!match) continue;
      const marker = match[0].replace(/\s+/g, "");
      (starts[id] = starts[id] || []).push(marker);
    }
    return starts;
  }

  // 预览里每一页是从哪道题（或哪个大题标题 + 第一道题）开始的。
  // Word 的字体度量和浏览器不完全一样，同一份卷子会自己多挤 / 少挤几毫米，分页
  // 于是比预览早一题或晚一题（实测：预览 4 页、Word 3 页，第 9 题在 Word 里
  // 挤回了第 1 页）。把预览的页首记下来，Word 在这些题前硬分页 —— 老师核对的是
  // 屏幕上的那一份，纸上必须从同一道题开始新一页。
  // 页首是上一道题的「答题区（续）」片时不记：那是同一道题的后半截，Word 靠
  // measured_answer_splits 自己续页，不在这里硬插分页。
  function measurePageStarts(paper) {
    const pages = Array.from(paper.querySelectorAll(".exam-page"));
    if (pages.some(page => page.classList.contains("is-a3-2col"))) return [];
    const starts = [];
    for (let index = 1; index < pages.length; index++) {
      const body = pages[index].querySelector(".exam-page-body");
      if (!body) continue;
      let child = body.firstElementChild;
      while (child && child.matches(".print-section")) child = child.nextElementSibling;
      if (!child || !child.matches(".print-question") || child.classList.contains("exam-fragment")) continue;
      const id = child.dataset.questionId;
      if (id) starts.push(id);
    }
    return starts;
  }

  // 预览里每张图在纸面上实际有多宽（毫米）。预览页是 CSS transform 缩放过的，
  // 量到的矩形是缩放后的尺寸，要除掉缩放系数才是纸面宽度。
  function measureFigureWidths(paper) {
    const raw = Number(paper.style.getPropertyValue("--exam-scale"));
    const scale = Number.isFinite(raw) && raw > 0 ? raw : 1;
    const widths = {};
    for (const block of paper.querySelectorAll(".print-question")) {
      const id = block.dataset.questionId;
      if (!id || widths[id]) continue;
      if (block.classList.contains("exam-fragment")) continue;
      const entry = {};
      const measure = (slot, images) => {
        const values = Array.from(images).map(image => {
          const width = image.getBoundingClientRect().width / scale;
          return width > 0 ? Math.round((width * 25.4 / 96) * 100) / 100 : 0;
        }).filter(value => value > 0);
        if (values.length) entry[slot] = values;
      };
      // 题干配图在 .qb-figures 这一行里；选项配图挂在各自的选项上。
      measure("stem", block.querySelectorAll(".qb-figures .qb-figure img"));
      for (const option of block.querySelectorAll(".qb-option")) {
        const letter = (option.querySelector(".qb-option-label")?.textContent || "").replace(/[.．、\s]/g, "");
        if (!letter) continue;
        measure(letter, option.querySelectorAll(".qb-figure img"));
      }
      if (Object.keys(entry).length) widths[id] = entry;
    }
    return widths;
  }

  // 预览里每张表在纸面上离版心左缘多远（毫米）。表格在预览里的横向位置不是定值：
  // 题干里的表在「题号右边那一列」里居中，而那一列有多宽取决于题干正文有多长
  // （正文比表窄 → 表贴左；正文比表宽 → 表在正文里居中）。Word 排版是静态的，
  // 自己判断不了，只能照这里量好的位置摆。
  function measureTableOffsets(paper) {
    const offsets = {};
    // 正文栏（.print-flow / .exam-page-body）可能是 A4 (178/168mm) 或 A3 双栏 (184/180mm)。
    const columnWidthMm = Number(paper?.dataset?.colWidthMm) || 178;
    const measure = (table) => {
      const column = table.closest(".exam-page-body, .print-flow");
      if (!column) return null;
      const columnRect = column.getBoundingClientRect();
      const rect = table.getBoundingClientRect();
      if (!columnRect.width) return null;
      // 用比例算：整张卷子是缩放过的，除掉缩放系数才是纸面上的位置。
      const value = (rect.left - columnRect.left) / columnRect.width * columnWidthMm;
      return value >= 0 ? Math.round(value * 100) / 100 : null;
    };
    const collect = (id, key, tables) => {
      const values = [...tables].map(measure).filter(value => value !== null);
      if (!values.length) return;
      const entry = offsets[id] || (offsets[id] = {});
      entry[key] = values;
    };
    for (const block of paper.querySelectorAll(".print-question")) {
      const id = block.dataset.questionId;
      if (!id) continue;
      // 跨页续片只是半道题，量它等于量半张表，不算数。
      if (block.classList.contains("exam-fragment")) continue;
      collect(id, "stem", block.querySelectorAll(".qb-stem .qb-table"));
    }
    for (const row of paper.querySelectorAll(".print-answer-row")) {
      const id = row.dataset.questionId;
      if (!id) continue;
      collect(id, "answer", row.querySelectorAll(".solution-result .qb-table"));
      collect(id, "analysis", row.querySelectorAll(".qb-analysis .qb-table"));
    }
    return offsets;
  }

  // 预览里每道题的答题留白在纸上被切成了几段、每段是不是落在续页上。
  // 预览的留白是**可切**的（exam-layout.js 的 writingSpace）：页底放不下的那几毫米
  // 挪到下一页，续页顶部还打一行「第 N 题答题区（续）」。Word 排版是静态的，
  // 自己不知道该在哪儿切、也不知道该打这行标题，只能照这里量好的来。
  function measureAnswerSpaceSplits(paper) {
    const splits = {};
    for (const body of paper.querySelectorAll(".exam-page-body")) {
      for (const block of body.children) {
        const id = block.dataset.questionId;
        if (!id) continue;
        const pieces = [];
        for (const blank of block.querySelectorAll(".print-answer-space")) {
          // getComputedStyle 给的是布局尺寸（不受预览的缩放影响）。
          const height = parseFloat(getComputedStyle(blank).height);
          if (!(height > 0)) continue;
          pieces.push({
            mm: Math.round(height * 25.4 / 96 * 100) / 100,
            continuation: block.dataset.continuation === "1"
          });
        }
        if (!pieces.length) continue;
        (splits[id] = splits[id] || []).push(...pieces);
      }
    }
    return splits;
  }

  // 没人给实测值，就从眼前这份预览里量一份。
  // 调用方给了就一个字都不改（经典题库页量得比这里细：它量的是自己那张纸）。
  function fillMeasured(options, paper) {
    if (!paper) return options;
    if (!Object.hasOwn(options, "option_columns")) options.option_columns = measureOptionColumns(paper);
    if (!Object.hasOwn(options, "measured_figure_widths")) options.measured_figure_widths = measureFigureWidths(paper);
    if (!Object.hasOwn(options, "measured_table_offsets")) options.measured_table_offsets = measureTableOffsets(paper);
    if (!Object.hasOwn(options, "measured_answer_splits")) options.measured_answer_splits = measureAnswerSpaceSplits(paper);
    if (!Object.hasOwn(options, "measured_whole_questions")) options.measured_whole_questions = measureWholeQuestions(paper);
    if (!Object.hasOwn(options, "measured_page_starts") && typeof measurePageStarts === "function") {
      options.measured_page_starts = measurePageStarts(paper);
    }
    if (!Object.hasOwn(options, "measured_fragment_starts") && typeof measureFragmentStarts === "function") {
      options.measured_fragment_starts = measureFragmentStarts(paper);
    }
    return options;
  }

  function fileName(header, fallback) {
    let name = fallback;
    const encoded = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const quoted = header?.match(/filename="([^"]+)"/i)?.[1];
    if (encoded) { try { name = decodeURIComponent(encoded.replace(/^"|"$/g, "")); } catch { /* Use the known fallback. */ } }
    else if (quoted) name = quoted;
    // 文件名里不能有的字符：控制字符（\u0000-\u001f）也要去掉，这里就是故意要它们。
    // eslint-disable-next-line no-control-regex
    name = String(name).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/[. ]+$/g, "").slice(0, 180);
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name = `试卷-${name}`;
    return name || "试卷.docx";
  }

  // 卷面按题型分组重排，这是**唯一**一份分组顺序：预览照它排、导出照它编号。
  // 两边各写一份的话，迟早会对不上 —— 而对不上的后果是导出报错里那个「第 N 题」
  // 指向卷面上的另一道题，老师按着找会找错。
  const PAPER_GROUPS = [["single_choice", "选择题"], ["multiple_choice", "多选题"],
    ["fill_blank", "填空题"], ["true_false", "判断题"], ["free_response", "解答题"]];
  const HANDOUT_INDENT_STEP_MM = 8.0;
  const HANDOUT_MAX_DEPTH = 3;

  function handoutEntries(items, options = {}) {
    const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === "object" && item.id);
    const orderedIds = [];
    const byId = new Map();
    for (const item of list) {
      const id = String(item.id);
      if (byId.has(id)) continue;
      byId.set(id, item);
      orderedIds.push(id);
    }
    if (!orderedIds.length) return [];
    const rank = new Map(orderedIds.map((id, index) => [id, index]));
    const rawEdges = Array.isArray(options?.guiding_edges) ? options.guiding_edges : [];
    const childrenByParent = new Map();
    const incoming = new Set();
    const seenPairs = new Set();
    for (const edge of rawEdges) {
      if (!edge || typeof edge !== "object") continue;
      if ((edge.relation_type || "guiding") !== "guiding") continue;
      const parentId = String(edge.parent_id || "");
      const childId = String(edge.child_id || "");
      if (!parentId || !childId || parentId === childId) continue;
      if (!byId.has(parentId) || !byId.has(childId)) continue;
      const pairKey = `${parentId}\0${childId}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
      childrenByParent.get(parentId).push({
        child_id: childId,
        sort_order: Number(edge.sort_order) || 0,
        note: String(edge.note || "").trim(),
      });
      incoming.add(childId);
    }
    for (const children of childrenByParent.values()) {
      children.sort((a, b) => (a.sort_order - b.sort_order)
        || ((rank.get(a.child_id) ?? 0) - (rank.get(b.child_id) ?? 0))
        || (a.child_id < b.child_id ? -1 : a.child_id > b.child_id ? 1 : 0));
    }
    const roots = orderedIds.filter((id) => !incoming.has(id));
    const result = [];
    const emitted = new Set();
    let rootCounter = 0;

    const walkChildren = (parentId, parentLabel, depth) => {
      let childOrdinal = 0;
      for (const edge of (childrenByParent.get(parentId) || [])) {
        const childId = edge.child_id;
        if (emitted.has(childId)) continue;
        childOrdinal += 1;
        const label = `${parentLabel}.${childOrdinal}`;
        const displayDepth = Math.min(depth, HANDOUT_MAX_DEPTH);
        emitted.add(childId);
        result.push({
          id: childId,
          item: byId.get(childId),
          depth,
          display_depth: displayDepth,
          label,
          indent_mm: displayDepth * HANDOUT_INDENT_STEP_MM,
          parent_id: parentId,
          note: edge.note,
        });
        walkChildren(childId, label, depth + 1);
      }
    };

    for (const rootId of roots) {
      if (emitted.has(rootId)) continue;
      rootCounter += 1;
      const label = String(rootCounter);
      emitted.add(rootId);
      result.push({
        id: rootId,
        item: byId.get(rootId),
        depth: 0,
        display_depth: 0,
        label,
        indent_mm: 0,
        parent_id: null,
        note: "",
      });
      walkChildren(rootId, label, 1);
    }
    for (const qid of orderedIds) {
      if (emitted.has(qid)) continue;
      rootCounter += 1;
      const label = String(rootCounter);
      emitted.add(qid);
      result.push({
        id: qid,
        item: byId.get(qid),
        depth: 0,
        display_depth: 0,
        label,
        indent_mm: 0,
        parent_id: null,
        note: "",
      });
      walkChildren(qid, label, 1);
    }
    return result;
  }

  function paperGroups(items, options = {}) {
    const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === "object");
    if (options && options.group_mode === "basket_order") {
      return list.length ? [[null, list]] : [];
    }
    if (options && options.group_mode === "handout_tree") {
      const entries = handoutEntries(list, options);
      return entries.length ? [[null, entries.map((entry) => entry.item)]] : [];
    }
    const known = new Set(PAPER_GROUPS.map(([key]) => key));
    const groups = [];
    for (const [key, name] of PAPER_GROUPS) {
      const group = list.filter((item) => item.question_type === key);
      if (group.length) groups.push([name, group]);
    }
    const others = list.filter((item) => !known.has(item.question_type));
    if (others.length) groups.push(["其他", others]);
    return groups;
  }

  function paperOrder(items, options = {}) {
    return paperGroups(items, options).flatMap(([, group]) => group.map((item) => item.id));
  }

  // 1.26.25：组卷上每个大题前面那一行，屏幕预览和导出的文件必须是同一句话。
  // 以前屏幕印「二、填空题」、导出印原卷那一整行（「二、填空题：本题共 4 小题，
  // 每小题 5 分，共 20 分」）—— 老师核对的是屏幕，拿到手的是文件，两边对不上
  // （2026-10-24 老师报的问题）。现在两边都印题型名。
  //
  // 原卷那一行带着原卷的题数、分值和题号范围（「第 17 题~第 21 题为必考题」）。
  // 组卷的卷子题数是老师自己挑的、题号从 1 重排，那一行对不上就不该印。
  //
  // 教材那种短章节名（「习题 3.1」「练习」）照旧印：它说的是这些题出自哪一节，
  // 对新卷子依然成立。长章节名按卡面上那条规矩算噪音，不印 ——
  // 判定和后端 library.section_label 是同一条（frontend/testdata/section_labels.json
  // 锁着两边），导出那边用同一个判定（backend/core/library_export.py 的 _section_heading）。
  // 1.26.43：这条规矩的东家是定位模块（frontend/question-locator.js）。
  // 卡面、组卷标题、结果面板、回收站都要说同一句话，所以只写一份，
  // 谁都不许再抄一遍。
  const PAPER_SECTION_NAMES = ["一", "二", "三", "四", "五", "六"];

  function shortSectionLabel(section) {
    const locator = root.QBQuestionLocator
      || (typeof require === "function" ? require("./question-locator.js") : null);
    if (!locator || typeof locator.sectionLabel !== "function") {
      throw new Error("章节名判定没加载出来，请刷新页面重试。");
    }
    return locator.sectionLabel(section);
  }

  const DEFAULT_TYPE_SCORES = Object.freeze({
    single_choice: 5,
    multiple_choice: 6,
    fill_blank: 5,
    true_false: 3,
    free_response: 12,
    other: 5
  });

  function cleanScore(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0.5 || value > 200) return null;
    const rounded = Math.round(value * 2) / 2;
    return rounded >= 0.5 ? rounded : null;
  }

  function formatScore(value) {
    if (Math.abs(value - Math.round(value)) < 1e-6) return String(Math.round(value));
    return Number(value).toFixed(1).replace(/\.0+$/, "");
  }

  function questionScore(item, options = {}) {
    const id = String(item?.id || "");
    const qType = String(item?.question_type || item?.type || "other");
    const qScores = options?.question_scores || {};
    if (Object.hasOwn(qScores, id)) {
      const cleaned = cleanScore(Number(qScores[id]));
      if (cleaned !== null) return cleaned;
    }
    const tScores = options?.type_scores || {};
    if (Object.hasOwn(tScores, qType)) {
      const cleaned = cleanScore(Number(tScores[qType]));
      if (cleaned !== null) return cleaned;
    }
    if (!Object.hasOwn(DEFAULT_TYPE_SCORES, qType) && Object.hasOwn(tScores, "other")) {
      const cleaned = cleanScore(Number(tScores.other));
      if (cleaned !== null) return cleaned;
    }
    return Object.hasOwn(DEFAULT_TYPE_SCORES, qType) ? DEFAULT_TYPE_SCORES[qType] : DEFAULT_TYPE_SCORES.other;
  }

  function totalExamScore(items, options = {}) {
    return (items || []).reduce((sum, item) => sum + questionScore(item, options), 0);
  }

  function studentHeaderText(items, options = {}) {
    if (!options?.scoring_enabled) return "姓名 ____________　班级 ____________　得分 ________";
    const total = totalExamScore(items, options);
    const dur = Number.isInteger(options.exam_duration_minutes) && options.exam_duration_minutes > 0 ? options.exam_duration_minutes : 0;
    const parts = ["班级 ____________", "姓名 ____________", "考号 ____________"];
    if (dur > 0) parts.push(`考试时间：${dur} 分钟`);
    parts.push(`满分：${formatScore(total)} 分`);
    return parts.join("　");
  }

  function sectionHeading(group, index, name, options = {}) {
    if (!name) return "";
    const sections = new Set((group || [])
      .map((item) => String(item && item.content && item.content.section || "").trim())
      .filter(Boolean));
    let base = "";
    if (sections.size === 1) {
      const label = shortSectionLabel([...sections][0]);
      if (label) base = label;
    }
    if (!base) base = `${PAPER_SECTION_NAMES[index] || index + 1}、${name}`;
    if (!options?.scoring_enabled || !Array.isArray(group) || !group.length) return base;
    const scores = group.map(item => questionScore(item, options));
    const subtotal = scores.reduce((a, b) => a + b, 0);
    const uniform = new Set(scores).size === 1;
    return uniform
      ? `${base}（共 ${group.length} 小题，每小题 ${formatScore(scores[0])} 分，共 ${formatScore(subtotal)} 分）`
      : `${base}（共 ${group.length} 小题，共 ${formatScore(subtotal)} 分）`;
  }

  function questionScorePrefix(item, group, options = {}) {
    if (!options?.scoring_enabled) return "";
    const score = questionScore(item, options);
    const qType = String(item?.question_type || item?.type || "other");
    if (options.group_mode === "basket_order" || options.group_mode === "handout_tree" || qType === "free_response") return `（${formatScore(score)} 分）`;
    const distinct = new Set((group || []).map(g => questionScore(g, options)));
    return distinct.size > 1 ? `（${formatScore(score)} 分）` : "";
  }

  async function download(items, { title, print_options, solutions, format = "docx", preview_page_count, preview_device_pixel_ratio } = {}) {
    if (downloading) throw new Error("正在导出，请稍候。");
    if (!Array.isArray(items) || !items.length) throw new Error("请先选题，再导出试卷。");
    if (!["docx", "split", "pdf"].includes(format)) throw new Error("请选择 PDF、Word 或分卷 Word。");
    const options = JSON.parse(JSON.stringify(print_options || {}));
    const guidingEdges = Array.isArray(options.guiding_edges) ? options.guiding_edges : [];
    delete options.guiding_edges;
    if (!["questions", "answers", "combined"].includes(options.document)) options.document = options.answers === false ? "questions" : "combined";
    if ((options.document === "answers" || format === "split") && !items.some((item) => selectedAnswer(item, options))) throw new Error("所选题目没有可附的答案或解析，请先导出题目卷。");
    downloading = true;
    try {
      // 先验编号，再排顺序 —— 排顺序要读 item.question_type，坏数据不能走到那一步。
      const seenIds = new Set();
      for (const item of items) {
        if (!item || typeof item.id !== "string" || !item.id || seenIds.has(item.id)) throw new Error("选题编号不完整或重复，请重新打开组卷预览。");
        seenIds.add(item.id);
      }
      // 按卷面顺序发，不是按试题篮顺序。后端报的「第 N 题」是 ids 里的位置，
      // 篮里的顺序跟卷面（按题型重排）不是一回事时，老师按那个号去卷子上找会找错。
      // 排出来的文件本身不受影响：后端还会按题型再分一次组，组内顺序不变。
      const rank = new Map(paperOrder(items, { ...options, guiding_edges: guidingEdges }).map((id, index) => [id, index]));
      const ordered = [...items].sort((a, b) => (rank.get(a.id) ?? items.length) - (rank.get(b.id) ?? items.length));
      const rendered_fields = {};
      for (let index = 0; index < ordered.length; index++) {
        rendered_fields[ordered[index].id] = serializeItem(ordered[index], options, format, index);
        if (index % 8 === 0) await new Promise((resolve) => root.setTimeout(resolve, 0));
      }
      const selectedIds = new Set(items.map(item => item.id));
      // 没人给实测值，就从眼前这份预览里量一份。
      const paper = previewPaper();
      if (paper) {
        fillMeasured(options, paper);
      }
      // Carry the same paper-only choices to both PDF and Word. Removed
      // publications cannot revive an old option or writing-space override.
      if (options.option_overrides) options.option_overrides = Object.fromEntries(Object.entries(options.option_overrides)
        .filter(([id, value]) => selectedIds.has(id) && ["auto", "four", "two", "vertical", "tab"].includes(value)));
      // 预览量到的栏数只对这次选中的题有效，别把别的题的栏数带过去。
      if (options.option_columns) options.option_columns = Object.fromEntries(Object.entries(options.option_columns)
        .filter(([id, value]) => selectedIds.has(id) && Number.isInteger(value) && value >= 1 && value <= 5));
      // 预览量到的图宽同理：只留这次选中的题，宽度也要是看得懂的数字。
      if (options.measured_figure_widths) {
        const kept = {};
        for (const [id, slots] of Object.entries(options.measured_figure_widths)) {
          if (!selectedIds.has(id) || !slots || typeof slots !== "object") continue;
          const perSlot = {};
          for (const [slot, values] of Object.entries(slots)) {
            if (!Array.isArray(values) || !values.length) continue;
            const widths = values.map(value => Number(value)).filter(value => Number.isFinite(value) && value > 0);
            if (widths.length) perSlot[slot] = widths;
          }
          if (Object.keys(perSlot).length) kept[id] = perSlot;
        }
        options.measured_figure_widths = kept;
      }
      // 预览量到的表格位置同理：只留这次选中的题，位置也要是看得懂的数字。
      if (options.measured_table_offsets) {
        const kept = {};
        for (const [id, slots] of Object.entries(options.measured_table_offsets)) {
          if (!selectedIds.has(id) || !slots || typeof slots !== "object") continue;
          const perSlot = {};
          for (const [slot, values] of Object.entries(slots)) {
            if (!["stem", "answer", "analysis"].includes(slot) || !Array.isArray(values) || !values.length) continue;
            const offsets = values.map(value => Number(value)).filter(value => Number.isFinite(value) && value >= 0 && value <= 178);
            if (offsets.length) perSlot[slot] = offsets;
          }
          if (Object.keys(perSlot).length) kept[id] = perSlot;
        }
        options.measured_table_offsets = kept;
      }
      // 预览量到的留白分段同理：只留这次选中的题，每段的高度也要是看得懂的数字。
      if (options.measured_answer_splits) {
        const kept = {};
        for (const [id, pieces] of Object.entries(options.measured_answer_splits)) {
          if (!selectedIds.has(id) || !Array.isArray(pieces) || !pieces.length) continue;
          const clean = pieces.map(piece => {
            if (!piece || typeof piece !== "object") return null;
            const value = Number(piece.mm);
            if (!Number.isFinite(value) || value <= 0 || value > 200) return null;
            return { mm: value, continuation: piece.continuation === true };
          }).filter(Boolean);
          if (clean.length) kept[id] = clean;
        }
        options.measured_answer_splits = kept;
      }
      // 预览量到的「整题同页」名单同理：只留这次选中的题，编号去重。
      if (options.measured_whole_questions !== undefined) {
        const values = Array.isArray(options.measured_whole_questions) ? options.measured_whole_questions : [];
        options.measured_whole_questions = Array.from(new Set(
          values.filter(id => typeof id === "string" && selectedIds.has(id))
        ));
      }
      if (options.measured_page_starts !== undefined) {
        const values = Array.isArray(options.measured_page_starts) ? options.measured_page_starts : [];
        options.measured_page_starts = Array.from(new Set(
          values.filter(id => typeof id === "string" && selectedIds.has(id))
        ));
      }
      if (options.measured_fragment_starts !== undefined) {
        const source = options.measured_fragment_starts;
        const kept = {};
        if (source && typeof source === "object" && !Array.isArray(source)) {
          for (const [id, markers] of Object.entries(source)) {
            if (!selectedIds.has(id) || !Array.isArray(markers)) continue;
            const clean = markers.filter(marker => typeof marker === "string" && marker.trim() && marker.length <= 20).slice(0, 50);
            if (clean.length) kept[id] = clean;
          }
        }
        options.measured_fragment_starts = kept;
      }
      if (options.answer_space_overrides) options.answer_space_overrides = Object.fromEntries(Object.entries(options.answer_space_overrides)
        .filter(([id, value]) => selectedIds.has(id)
          && (["none", "small", "medium", "large", "auto"].includes(value)
            || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 200))));
      if (options.question_scores) options.question_scores = Object.fromEntries(Object.entries(options.question_scores)
        .filter(([id, value]) => selectedIds.has(id) && cleanScore(Number(value)) !== null)
        .map(([id, value]) => [id, cleanScore(Number(value))]));
      const fixedSolutions = Object.fromEntries(Object.entries(solutions || {}).filter(([id, revision]) => selectedIds.has(id) && typeof revision === "string" && revision));
      // The PDF the teacher checked on screen is the PDF they get. Send the page
      // count the preview settled on so the server can refuse a file that would
      // not match it, instead of silently handing over a different paper.
      const previewScale = Number(preview_device_pixel_ratio);
      const body = JSON.stringify({ ids: ordered.map((item) => item.id), title: String(title ?? "").trim() || "练习", print_options: options, rendered_fields, solutions: fixedSolutions, format,
        ...(format === "pdf" && Number.isInteger(preview_page_count) && preview_page_count > 0 ? {
          preview_page_count,
          ...(Number.isFinite(previewScale) && previewScale >= 0.5 && previewScale <= 4 ? { preview_device_pixel_ratio: previewScale } : {})
        } : {}) });
      if (new TextEncoder().encode(body).byteLength > MAX_REQUEST) throw new Error("本次选题内容较多，请减少题目后分批导出。");
      const headers = { "Content-Type": "application/json", "X-QB-Request": "1" };
      // A machine preference is deliberately separate from this paper/draft.
      // Browser-only servers and an unavailable settings endpoint still return
      // the normal attachment; no client path is sent to the export builder.
      try {
        const preferences = await root.fetch("/api/export-preferences", { headers: { "X-QB-Request": "1" }, cache: "no-store" });
        const value = preferences.ok ? await preferences.json() : null;
        if (value?.desktop_capable === true && typeof value.directory === "string" && value.directory) headers["X-QB-Export-Delivery"] = "configured";
      } catch { /* An ordinary download remains available. */ }
      const response = await root.fetch(format === "pdf" ? "/api/library/export-pdf" : "/api/library/export-docx", { method: "POST", headers, body });
      if (!response.ok) {
        let detail; try { detail = await response.json(); } catch { /* Keep the local error. */ }
        // 走到这里说明后台没给出原因（正常情况下它总会说清楚哪一步不行）。
        // 不能再让用户「稍后重试」——要是原因其实是永久性的，重试一万次也没用。
        throw new Error(detail?.error || `${format === "pdf" ? "PDF" : "Word"} 没能导出，后台没给出原因。请再试一次；一直这样就把出问题的题目和时间告诉开发者。`);
      }
      const mime = response.headers.get("Content-Type")?.split(";", 1)[0].trim();
      if (mime === "application/json") {
        const receipt = await response.json();
        if (receipt?.saved !== true || receipt.question_count !== items.length
            || Number(response.headers.get("X-Question-Count")) !== items.length
            || typeof receipt.filename !== "string" || !receipt.filename
            || typeof receipt.path !== "string" || typeof receipt.directory !== "string"
            || typeof receipt.file_token !== "string" || !/^[A-Za-z0-9_-]{20,80}$/.test(receipt.file_token)) throw new Error("导出保存记录不完整，请在导出目录中确认文件。");
        return receipt;
      }
      const expected = format === "pdf" ? "application/pdf" : format === "split" ? "application/zip" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      if (mime !== expected || Number(response.headers.get("X-Question-Count")) !== items.length) throw new Error("导出文件或题目数量有出入，未下载不完整的试卷。");
      const blob = await response.blob();
      const signature = new Uint8Array(await blob.slice(0, format === "pdf" ? 5 : 4).arrayBuffer());
      if (signature.join(",") !== (format === "pdf" ? "37,80,68,70,45" : "80,75,3,4")) throw new Error("导出文件不完整，请重试。");
      const filename = fileName(response.headers.get("Content-Disposition"), `${title || "练习"}.${format === "pdf" ? "pdf" : format === "split" ? "zip" : "docx"}`);
      const url = root.URL.createObjectURL(blob), link = root.document.createElement("a");
      link.href = url; link.download = filename; link.hidden = true;
      root.document.body.append(link);
      try { link.click(); } finally { link.remove(); root.setTimeout(() => root.URL.revokeObjectURL(url), 60000); }
      let warning = [response.headers.get("X-QB-Layout-Warning"), response.headers.get("X-QB-Export-Warning")].filter(Boolean).join(" ");
      try { warning = decodeURIComponent(warning); } catch { warning = "导出设置有调整，请检查下载的完整试卷。"; }
      return { filename, question_count: items.length, ...(warning ? { warning } : {}) };
    } finally { downloading = false; }
  }

  return Object.freeze({ serializeField, serializeFields, selectedAnswer, fileName, paperGroups, paperOrder,
    HANDOUT_INDENT_STEP_MM, HANDOUT_MAX_DEPTH, handoutEntries,
    shortSectionLabel, sectionHeading, DEFAULT_TYPE_SCORES, formatScore, questionScore, totalExamScore,
    studentHeaderText, questionScorePrefix, download, previewPaper, fillMeasured, measureOptionColumns, measureWholeQuestions, measureFigureWidths });
});
