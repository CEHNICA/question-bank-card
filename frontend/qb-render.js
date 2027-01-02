/*
 * 题库公共排版与比对模块（审核页和正式题库页共用）。
 *
 * 三条原则：
 * 1. 只改变显示，不改变任何存储的文字。排版视图由原文推导，随时可切回逐字原文。
 * 2. 同一题面用同一套规则：已标记的 $…$ 与未标记的数学片段一起排版，避免半边排版半边原文。
 * 3. 比对分三级：仅空白/公式标记/全半角（排版差异）、符号写法不同（如 // 与 ∥）、实质差异。
 *    只有实质差异按字标色；任何等级都不等于已核对原卷。
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QBRender = api;
})(typeof window !== "undefined" ? window : globalThis, (root) => {
  "use strict";

  const OPTION_KEYS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  // 默认至少展示 A–D（符合常规四选题习惯）；若题目包含或配图绑定了 E–H，则顺延展到最高出现项。
  function shownOptionKeys(options, figures = [], expectedCount) {
    let last = Number.isInteger(expectedCount) && expectedCount >= 1
      ? Math.min(expectedCount, OPTION_KEYS.length) - 1
      : -1;
    for (let index = OPTION_KEYS.length - 1; index > last; index -= 1) {
      const key = OPTION_KEYS[index];
      if (String(options?.[key] ?? "").trim() || figures.some((figure) => figure.slot === key)) {
        last = index;
        break;
      }
    }
    if (last < 0) last = Math.min(4, OPTION_KEYS.length) - 1;
    return OPTION_KEYS.slice(0, last + 1);
  }
  const EXPLICIT_MATH = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g;
  const BLANK = /(?:\\_){2,}|_{3,}|（[ \u3000]*）|\([ \u3000]+\)/g;
  const CJK = /[⺀-⿿　-〿぀-ヿ㐀-䶿一-鿿豈-﫿＀-￯]/;

  // ---------------------------------------------------------------- 字符规范化

  function halfWidth(character) {
    const code = character.codePointAt(0);
    if ((code >= 0xff10 && code <= 0xff19) || (code >= 0xff21 && code <= 0xff3a) || (code >= 0xff41 && code <= 0xff5a)) {
      return String.fromCodePoint(code - 0xfee0);
    }
    return character;
  }

  // 纯排版：全角/半角、中英文标点与 Unicode 减号等。
  const FORMAT_CHARS = {
    "（": "(", "）": ")", "﹙": "(", "﹚": ")", "［": "[", "］": "]", "｛": "{", "｝": "}",
    "，": ",", "．": ".", "。": ".", "：": ":", "；": ";", "？": "?", "！": "!", "｜": "|",
    "−": "-", "－": "-", "＝": "=", "＋": "+", "＜": "<", "＞": ">", "％": "%", "／": "/",
    "²": "^2", "³": "^3", "¹": "^1", "₀": "_0", "₁": "_1", "₂": "_2", "₃": "_3", "₄": "_4",
    "ℝ": "ℝ", "ℕ": "ℕ", "ℤ": "ℤ", "ℚ": "ℚ", "ℂ": "ℂ", "≌": "≅", " ": " "
  };

  // 同一数学含义的不同写法。只用于“符号写法不同”这一级。
  const SYMBOL_VARIANTS = {
    "//": "∥", "⩽": "≤", "≦": "≤", "⩾": "≥", "≧": "≥", "丄": "⊥",
    "′": "'", "’": "'", "‘": "'", "″": "''", "⋅": "·", "•": "·", "∙": "·", "…": "⋯",
    "∽": "∼", "～": "∼", "〜": "∼"
  };

  // LaTeX 命令 → 显示字符（比对用）。
  const COMMAND_SYMBOLS = {
    angle: "∠", parallel: "∥", perp: "⊥", bot: "⊥", triangle: "△", bigtriangleup: "△", times: "×", div: "÷",
    cdot: "·", pm: "±", mp: "∓", le: "≤", leq: "≤", ge: "≥", geq: "≥", leqslant: "⩽", geqslant: "⩾",
    leqq: "≦", geqq: "≧", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", cong: "≅", sim: "∼", backsim: "∽",
    pi: "π", infty: "∞", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", subsetneqq: "⊊", supset: "⊃",
    supseteq: "⊇", cup: "∪", cap: "∩", emptyset: "∅", varnothing: "∅", forall: "∀", exists: "∃",
    neg: "¬", because: "∵", therefore: "∴", circ: "°", degree: "°", prime: "'", cdots: "⋯", ldots: "⋯",
    dots: "⋯", mid: "|", vert: "|", lvert: "|", rvert: "|", complement: "∁", rightarrow: "→", to: "→",
    Rightarrow: "⇒", Leftrightarrow: "⇔", leftrightarrow: "↔", square: "□", Box: "□", lbrace: "{", rbrace: "}",
    alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", theta: "θ", lambda: "λ",
    mu: "μ", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", varphi: "φ", omega: "ω", Delta: "Δ", Omega: "Ω",
    sin: "sin", cos: "cos", tan: "tan", cot: "cot", log: "log", ln: "ln", lg: "lg", max: "max", min: "min"
  };
  const SKIPPED_COMMANDS = new Set([
    "left", "right", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "quad", "qquad",
    "displaystyle", "textstyle", "text", "mathrm", "mathit", "rm", "it", "operatorname",
    "underline", "limits", "nolimits", "mathord", "mathop"
  ]);
  const BOLD_COMMANDS = new Set(["boldsymbol", "mathbf", "bm", "bf"]);
  const DOUBLE_STRUCK = { R: "ℝ", N: "ℕ", Z: "ℤ", Q: "ℚ", C: "ℂ" };

  function isGeometryParallel(source, index) {
    return source.startsWith("//", index) &&
      /[A-Za-z]{1,2}\s*$/.test(source.slice(Math.max(0, index - 6), index)) &&
      /^\s*[A-Za-z]{1,2}(?![a-z])/.test(source.slice(index + 2, index + 8));
  }

  /*
   * 把一段文字切成可比较的单位。每个单位带两把钥匙：
   *   fmt —— 忽略空白、$、\( \)、括号/标点全半角、LaTeX 命令与等价字符后的写法；
   *   sym —— 在 fmt 基础上再把同义符号写法统一（// 与 ∥、≦ 与 ≤ ……）。
   */
  function comparisonUnits(value) {
    const source = String(value ?? "");
    const units = [];
    const mathRanges = Array.from(source.matchAll(EXPLICIT_MATH), (m) => [m.index, m.index + m[0].length]);
    const inMath = (index) => mathRanges.some(([start, end]) => index > start && index < end);
    const push = (fmt, start, end) => {
      const sym = SYMBOL_VARIANTS[fmt] || fmt;
      units.push({ fmt, sym, start, end });
    };
    for (let index = 0; index < source.length;) {
      const rest = source.slice(index);
      if (rest.startsWith("\\(") || rest.startsWith("\\)") || rest.startsWith("\\[") || rest.startsWith("\\]")) {
        index += 2; continue;
      }
      const escaped = /^\\([{}|%_&#$ ,;:!])/.exec(rest);
      if (escaped) {
        if ("{}|%_&#".includes(escaped[1])) push(escaped[1] === "_" ? "_" : escaped[1], index, index + 2);
        index += 2; continue;
      }
      const command = /^\\([A-Za-z]+)\s*/.exec(rest);
      if (command) {
        const name = command[1];
        const end = index + command[0].length;
        if (name === "mathbb" || name === "Bbb") {
          const letter = /^\{?\s*([A-Z])\s*\}?/.exec(source.slice(end));
          if (letter) {
            push(DOUBLE_STRUCK[letter[1]] || letter[1], index, end + letter[0].length);
            index = end + letter[0].length; continue;
          }
        }
        if (name === "sqrt") { push("√", index, end); index = end; continue; }
        if (BOLD_COMMANDS.has(name)) { push("𝐁", index, end); index = end; continue; }
        if (SKIPPED_COMMANDS.has(name)) { index = end; continue; }
        const symbol = COMMAND_SYMBOLS[name];
        if (symbol) {
          if (symbol.length > 1 && /^[a-z]+$/.test(symbol)) {
            for (const letter of symbol) push(letter, index, end);
          } else push(symbol, index, end);
        } else push(`\\${name}`, index, end);
        index = end; continue;
      }
      if (source.startsWith("//", index) && isGeometryParallel(source, index)) {
        push("//", index, index + 2); index += 2; continue;
      }
      if (rest.startsWith("^") && /^\^\s*\{?\s*\\circ/.test(rest)) { index += 1; continue; }
      const character = String.fromCodePoint(source.codePointAt(index));
      const end = index + character.length;
      if (/[\s​⁠$]/u.test(character)) { index = end; continue; }
      if ((character === "{" || character === "}") && inMath(index)) { index = end; continue; }
      const mapped = FORMAT_CHARS[character] ?? halfWidth(character);
      if (mapped.length === 2 && /^[\^_]/.test(mapped)) {
        push(mapped[0], index, end); push(mapped[1], index, end);
      } else if (mapped.trim()) push(mapped, index, end);
      index = end;
    }
    return units;
  }

  function stripQuestionNumber(value, number) {
    const source = String(value ?? "");
    if (!Number.isInteger(Number(number))) return { text: source, offset: 0 };
    const match = new RegExp(`^\\s*${Number(number)}\\s*[.．、,，]\\s*`).exec(source);
    return match ? { text: source.slice(match[0].length), offset: match[0].length } : { text: source, offset: 0 };
  }

  function lcsPairs(left, right, key) {
    // 返回匹配对 [i, j]；超长时只做首尾对齐，避免卡住页面。
    const pairs = [];
    let prefix = 0;
    while (prefix < left.length && prefix < right.length && left[prefix][key] === right[prefix][key]) {
      pairs.push([prefix, prefix]); prefix += 1;
    }
    let leftEnd = left.length;
    let rightEnd = right.length;
    const tail = [];
    while (leftEnd > prefix && rightEnd > prefix && left[leftEnd - 1][key] === right[rightEnd - 1][key]) {
      leftEnd -= 1; rightEnd -= 1; tail.unshift([leftEnd, rightEnd]);
    }
    const n = leftEnd - prefix;
    const m = rightEnd - prefix;
    if (n && m && n * m <= 250000) {
      const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          table[i][j] = left[prefix + i][key] === right[prefix + j][key]
            ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (left[prefix + i][key] === right[prefix + j][key]) { pairs.push([prefix + i, prefix + j]); i += 1; j += 1; }
        else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
        else j += 1;
      }
    }
    return pairs.concat(tail);
  }

  function rangesOf(units, flags, offset = 0) {
    return units.reduce((result, unit, index) => {
      if (!flags[index]) return result;
      const previous = result[result.length - 1];
      const start = unit.start + offset;
      const end = unit.end + offset;
      if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
      else result.push({ start, end });
      return result;
    }, []);
  }

  /*
   * 比较当前稿与 AI 重读。返回：
   *   level: same | format | symbol | content
   *   current/observed: 实质差异的字符区间（只在 content 级有）
   *   symbolCurrent/symbolObserved: 写法不同的区间（虚线提示，不标色）
   *   symbolPairs: ["// → ∥", …]
   *   ignoredNumber: AI 文字开头的题号前缀已忽略
   */
  function compareTexts(current, observed, { number = null } = {}) {
    const left = String(current ?? "");
    const rightRaw = String(observed ?? "");
    const stripped = number !== null ? stripQuestionNumber(rightRaw, number) : { text: rightRaw, offset: 0 };
    const leftHasNumber = number !== null && stripQuestionNumber(left, number).offset > 0;
    const right = leftHasNumber ? rightRaw : stripped.text;
    const offset = leftHasNumber ? 0 : stripped.offset;
    const result = {
      level: "same", current: [], observed: [], symbolCurrent: [], symbolObserved: [], symbolPairs: [],
      ignoredNumber: !leftHasNumber && stripped.offset > 0
    };
    if (left === rightRaw) return result;
    const a = comparisonUnits(left);
    const b = comparisonUnits(right);
    const fmtEqual = a.length === b.length && a.every((unit, index) => unit.fmt === b[index].fmt);
    if (fmtEqual) { result.level = "format"; return result; }
    const pairs = lcsPairs(a, b, "sym");
    const changedA = a.map(() => true);
    const changedB = b.map(() => true);
    const symbolA = a.map(() => false);
    const symbolB = b.map(() => false);
    const seen = new Set();
    pairs.forEach(([i, j]) => {
      changedA[i] = false; changedB[j] = false;
      if (a[i].fmt !== b[j].fmt) {
        symbolA[i] = true; symbolB[j] = true;
        const label = `${left.slice(a[i].start, a[i].end)} → ${right.slice(b[j].start, b[j].end)}`;
        if (!seen.has(label)) { seen.add(label); result.symbolPairs.push(label); }
      }
    });
    const substantive = changedA.some(Boolean) || changedB.some(Boolean);
    result.level = substantive ? "content" : "symbol";
    result.symbolCurrent = rangesOf(a, symbolA);
    result.symbolObserved = rangesOf(b, symbolB, offset);
    if (substantive) {
      result.current = rangesOf(a, changedA);
      result.observed = rangesOf(b, changedB, offset);
    }
    return result;
  }

  /*
   * 逐处对照需要成对的位置，而 compareTexts.current/observed 只是各自的标色范围。
   * 一侧独有的文字用另一侧的零长度位置表示，便于明确说出“未读出/多读出”。
   */
  function comparisonHunks(current, observed, { number = null } = {}) {
    const left = String(current ?? "");
    const rightRaw = String(observed ?? "");
    const stripped = number !== null ? stripQuestionNumber(rightRaw, number) : { text: rightRaw, offset: 0 };
    const leftHasNumber = number !== null && stripQuestionNumber(left, number).offset > 0;
    const right = leftHasNumber ? rightRaw : stripped.text;
    const offset = leftHasNumber ? 0 : stripped.offset;
    const a = comparisonUnits(left);
    const b = comparisonUnits(right);
    const matched = [[-1, -1], ...lcsPairs(a, b, "sym"), [a.length, b.length]];
    const raw = [];
    const span = (units, start, end, length, shift = 0) => {
      if (start < end) return { start: units[start].start + shift, end: units[end - 1].end + shift };
      const point = (start < units.length ? units[start].start : length) + shift;
      return { start: point, end: point };
    };
    for (let index = 1; index < matched.length; index += 1) {
      const [previousA, previousB] = matched[index - 1];
      const [nextA, nextB] = matched[index];
      const startA = previousA + 1;
      const startB = previousB + 1;
      if (startA === nextA && startB === nextB) continue;
      raw.push({
        current: span(a, startA, nextA, left.length),
        observed: span(b, startB, nextB, right.length, offset)
      });
    }
    const boundary = /[\r\n。！？；;，,]|[（(]\s*\d+\s*[）)]/u;
    const hunks = [];
    for (const item of raw) {
      const previous = hunks[hunks.length - 1];
      if (previous) {
        const currentGap = left.slice(previous.current.end, item.current.start);
        const observedGap = rightRaw.slice(previous.observed.end, item.observed.start);
        if (currentGap.length <= 12 && observedGap.length <= 12 &&
          !boundary.test(currentGap) && !boundary.test(observedGap) &&
          comparisonUnits(currentGap).length <= 3 && comparisonUnits(observedGap).length <= 3) {
          previous.current.end = item.current.end;
          previous.observed.end = item.observed.end;
          continue;
        }
      }
      hunks.push(item);
    }
    return hunks;
  }

  const LEVEL_TEXT = {
    same: "两份文字完全一致",
    format: "仅空白、公式标记或全半角不同",
    symbol: "符号写法不同，含义相同",
    content: "有实质差异"
  };

  // ---------------------------------------------------------------- 排版（显示层）

  const RUN_SYMBOLS = "=+-<>|^_'!%:/·×÷±∓≤≥≦≧⩽⩾≠≈≡≅≌∼∽∠∥⊥丄△▱□°′″√π∞∈∉⊂⊆⊊⊃⊇∪∩∅∀∃∵∴→⇒⇔↔⋯…ℝℕℤℚℂ²³¹₀₁₂₃₄αβγδεθλμρστφωΔΩ＝＋－−＜＞";
  const OPERATOR_SET = new Set(Array.from("=+-<>|^_·×÷±∓≤≥≦≧⩽⩾≠≈≡≅≌∼∽∠∥⊥丄△▱□°′″√π∞∈∉⊂⊆⊊⊃⊇∪∩∅∀∃∵∴→⇒⇔↔²³ℝℕℤℚℂ＝＋－−＜＞/:'%!"));
  const TO_LATEX = {
    "＝": "=", "＋": "+", "－": "-", "−": "-", "＜": "<", "＞": ">", "×": "\\times ", "÷": "\\div ",
    "·": "\\cdot ", "⋅": "\\cdot ", "±": "\\pm ", "∓": "\\mp ", "≤": "\\le ", "≥": "\\ge ", "≦": "\\leqq ",
    "≧": "\\geqq ", "⩽": "\\leqslant ", "⩾": "\\geqslant ", "≠": "\\ne ", "≈": "\\approx ", "≡": "\\equiv ",
    "≅": "\\cong ", "≌": "\\cong ", "∼": "\\sim ", "∽": "\\backsim ", "∠": "\\angle ", "∥": "\\parallel ",
    "⊥": "\\perp ", "丄": "\\perp ", "△": "\\triangle ", "▱": "▱", "□": "\\square ", "°": "^{\\circ}",
    "′": "'", "″": "''", "π": "\\pi ", "∞": "\\infty ", "∈": "\\in ", "∉": "\\notin ", "⊂": "\\subset ",
    "⊆": "\\subseteq ", "⊊": "\\subsetneqq ", "⊃": "\\supset ", "⊇": "\\supseteq ", "∪": "\\cup ",
    "∩": "\\cap ", "∅": "\\varnothing ", "∀": "\\forall ", "∃": "\\exists ", "∵": "\\because ",
    "∴": "\\therefore ", "→": "\\to ", "⇒": "\\Rightarrow ", "⇔": "\\Leftrightarrow ", "↔": "\\leftrightarrow ",
    "⋯": "\\cdots ", "…": "\\cdots ", "%": "\\%", "ℝ": "\\mathbb{R}", "ℕ": "\\mathbb{N}", "ℤ": "\\mathbb{Z}",
    "ℚ": "\\mathbb{Q}", "ℂ": "\\mathbb{C}", "²": "^{2}", "³": "^{3}", "¹": "^{1}", "₀": "_{0}", "₁": "_{1}",
    "₂": "_{2}", "₃": "_{3}", "₄": "_{4}", "α": "\\alpha ", "β": "\\beta ", "γ": "\\gamma ", "δ": "\\delta ",
    "ε": "\\varepsilon ", "θ": "\\theta ", "λ": "\\lambda ", "μ": "\\mu ", "ρ": "\\rho ", "σ": "\\sigma ",
    "τ": "\\tau ", "φ": "\\varphi ", "ω": "\\omega ", "Δ": "\\Delta ", "Ω": "\\Omega ", "（": "(", "）": ")",
    "，": ",\\,", "：": ":", "｜": "|", "{": "\\{", "}": "\\}"
  };
  // Some saved AI answers escape a Chinese round bracket (\（ / \）).
  // These aren't TeX commands. Display the existing bracket, just as for an
  // unescaped fullwidth bracket; do not invent or balance any missing one.
  const ESCAPED_FULLWIDTH_ROUND_BRACKET = /^\\([（）])/;
  const FUNCTIONS = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "log", "ln", "lg", "max", "min", "lim", "exp"]);
  const UNITS = /^(?:cm|mm|km|dm|m|kg|mg|g|ml|mL|L|s|h|min)$/;

  function isRunChar(character) {
    return /[A-Za-z0-9Ａ-Ｚａ-ｚ０-９()[\]{}]/.test(character) || RUN_SYMBOLS.includes(character);
  }

  // 「图 6-2」「表 2-1」这类编号：整段只有数字和连字符。当成公式会被排成
  // 6 − 2，减号两侧还空出一段，看着像一道减法。纸上印的是连字符，
  // 留在文字里才是原样。显式写成 $6-2$ 的公式不走这里，仍然照排。
  const NUMBERED_REFERENCE = /^\d+(?:[-−－]\d+)+$/;

  function qualifiesAsMath(segment) {
    const qualifies = segment && (/[A-Za-zＡ-Ｚａ-ｚα-ωΔΩ]/.test(segment) ||
      Array.from(segment).some((c) => OPERATOR_SET.has(c) && c !== "/" && c !== ":" && c !== "!" && c !== "%" && c !== "'"));
    const plainWord = /^[a-z]{3,}$/.test(segment) && !FUNCTIONS.has(segment);
    const subLabel = /^\(\d+\)$/.test(segment);
    return Boolean(qualifies && !plainWord && !subLabel && !NUMBERED_REFERENCE.test(segment));
  }

  // 英文句子里的单词（The、graph、temperature，以及 at、of、if 这些常用短词）。
  // sin、cm 这类函数名和单位、ABC 这类点名不算。
  const SHORT_WORDS = new Set(["at", "of", "if", "is", "in", "on", "to", "be", "by", "or", "as", "an", "it", "we",
    "so", "do", "no", "up", "am"]);
  function isProseWord(token) {
    const word = token.replace(/[.,;:?!]+$/, "");
    if (SHORT_WORDS.has(word.toLowerCase()) && /^[A-Za-z][a-z]?$/.test(word)) return true;
    return /^[A-Za-z][a-z]{2,}$/.test(word) && !FUNCTIONS.has(word.toLowerCase()) && !UNITS.test(word);
  }

  function proseWordCount(segment) {
    return segment.split(/\s+/).filter(isProseWord).length;
  }

  // 一句英文：只把里面的数学（18°C、x+1=3、AB）排成公式，单词照常显示，空格保留。
  function proseRuns(segment, offset) {
    const runs = [];
    const tokens = Array.from(segment.matchAll(/\S+/g));
    let group = null;
    const flush = () => {
      if (group && qualifiesAsMath(group.text)) runs.push(group);
      group = null;
    };
    tokens.forEach((match, position) => {
      const token = match[0];
      const next = tokens[position + 1]?.[0] || "";
      // 冠词 a / A 后面跟着名词时是英文（a number），不是字母变量（Let a be …）。
      const article = /^(?:a|A)$/.test(token) && /^[A-Za-z][a-z]{2,}/.test(next) && isProseWord(next)
        && !/^(?:and|are|was|has|had|the)$/i.test(next.replace(/[.,;:?!]+$/, ""));
      if (isProseWord(token) || article) { flush(); return; }
      const start = offset + match.index;
      const end = start + token.length;
      if (group) group = { start: group.start, end, text: segment.slice(group.start - offset, end - offset) };
      else group = { start, end, text: token };
    });
    flush();
    return runs;
  }

  // 在未标记的文字中找出数学片段。只识别，不改写存储。
  function detectRuns(text) {
    const runs = [];
    let index = 0;
    while (index < text.length) {
      const character = text[index];
      if (!isRunChar(character) || /[)\]}]/.test(character)) { index += 1; continue; }
      let end = index;
      let depth = 0;
      while (end < text.length) {
        const current = text[end];
        if (isRunChar(current)) {
          if (current === "(" || current === "[" || current === "{") depth += 1;
          if (current === ")" || current === "]" || current === "}") { if (depth === 0) break; depth -= 1; }
          end += 1; continue;
        }
        if (current === "." && /\d/.test(text[end - 1] || "") && /\d/.test(text[end + 1] || "")) { end += 1; continue; }
        if (current === "," && depth > 0) { end += 1; continue; }
        if (current === " ") {
          let next = end;
          while (text[next] === " ") next += 1;
          const following = text[next];
          if (next < text.length && isRunChar(following) && (!/[)\]}]/.test(following) || depth > 0)) {
            end = next; continue;
          }
        }
        break;
      }
      let segment = text.slice(index, end).replace(/\s+$/, "");
      // 去掉不成对的开括号前缀，例如“(x”。
      while (segment.startsWith("(") && (segment.match(/\(/g) || []).length > (segment.match(/\)/g) || []).length) {
        segment = segment.slice(1); index += 1;
      }
      const label = /^\(\d+\)\s+/.exec(segment);
      if (label && segment.length > label[0].length) { segment = segment.slice(label[0].length); index += label[0].length; }
      if (proseWordCount(segment) >= 1 && /\s/.test(segment)) runs.push(...proseRuns(segment, index));
      else if (qualifiesAsMath(segment)) runs.push({ start: index, end: index + segment.length, text: segment });
      index = Math.max(end, index + 1);
    }
    return runs;
  }

  function runToLatex(text) {
    let out = "";
    for (let index = 0; index < text.length;) {
      const rest = text.slice(index);
      if (rest.startsWith("//") && isGeometryParallel(text, index)) { out += "\\parallel "; index += 2; continue; }
      const sqrt = /^√\s*(\d+(?:\.\d+)?|[A-Za-z]|\([^()]*\))/.exec(rest);
      if (sqrt) { out += `\\sqrt{${runToLatex(sqrt[1])}}`; index += sqrt[0].length; continue; }
      const word = /^[A-Za-z]+/.exec(rest);
      if (word) {
        const value = word[0];
        const previous = text.slice(0, index).trimEnd();
        if (FUNCTIONS.has(value)) out += `\\${value === "lg" ? "lg" : value} `;
        else if (UNITS.test(value) && /\d$/.test(previous)) out += `\\,\\mathrm{${value}}`;
        else if (value === "Rt") out += "\\mathrm{Rt}";
        // 18°C、32°F：温度单位用正体。
        else if (/^[CF]$/.test(value) && /°\s*$/.test(previous)) out += `\\mathrm{${value}}`;
        else out += value;
        index += value.length; continue;
      }
      const character = String.fromCodePoint(text.codePointAt(index));
      const ascii = halfWidth(character);
      out += TO_LATEX[ascii] ?? (ascii === "\\" ? "\\backslash " : ascii);
      index += character.length;
    }
    return out;
  }

  // KaTeX 不原生支持 yhmath/mathabx 的 \wideparen、\overparen；改写为内置可拉伸
  // 弧线 \overgroup，并兼容 OCR/题库常见的无花括号写法（如 \wideparen AB）。
  const ARC_COMMANDS = new Set(["\\wideparen", "\\overparen"]);

  function consumeArcCommand(inner, index, command, transformArg) {
    const rest = inner.slice(index + command.length);
    if (!/^\s*\{/.test(rest)) {
      const bare = /^(\s*)((?:[A-Za-z0-9']|_\{[^{}]+\}|_[A-Za-z0-9])+)/.exec(rest);
      if (bare) {
        return {
          latex: `\\overgroup{${transformArg(bare[2])}}`,
          consumed: command.length + bare[0].length
        };
      }
      const wrapped = /^(\s*)(\\(?:mathrm|text|mathbf|mathit)\s*\{[^{}]*\})/.exec(rest);
      if (wrapped) {
        return {
          latex: `\\overgroup{${transformArg(wrapped[2])}}`,
          consumed: command.length + wrapped[0].length
        };
      }
    }
    return { latex: "\\overgroup", consumed: command.length };
  }

  function normalizeArcInLatex(inner) {
    if (!inner || !/\\(?:wide|over)paren\b/.test(inner)) return inner;
    let out = "";
    for (let index = 0; index < inner.length;) {
      const command = /^\\[A-Za-z]+|^\\./.exec(inner.slice(index));
      if (command) {
        if (ARC_COMMANDS.has(command[0])) {
          const rewritten = consumeArcCommand(inner, index, command[0], (arg) => arg);
          out += rewritten.latex;
          index += rewritten.consumed;
          continue;
        }
        out += command[0];
        index += command[0].length;
        continue;
      }
      out += inner[index];
      index += 1;
    }
    return out;
  }

  /**
   * 仅把文本中显式数学分隔符内的 \wideparen / \overparen 改写为 \overgroup{...}，
   * 供 auto-render 链路在 KaTeX 渲染前复用。
   */
  function normalizeArcInMathText(text) {
    const source = String(text ?? "");
    if (!source || !/\\(?:wide|over)paren\b/.test(source)) return source;
    return source.replace(EXPLICIT_MATH, (raw) => {
      const delimiter = raw.startsWith("$$") || raw.startsWith("\\[") || raw.startsWith("\\(") ? 2 : 1;
      const open = raw.slice(0, delimiter);
      const close = raw.slice(raw.length - delimiter);
      const inner = raw.slice(delimiter, raw.length - delimiter);
      return `${open}${normalizeArcInLatex(inner)}${close}`;
    });
  }

  // 已标记公式里偶尔混有 Unicode 符号（例如 AI 预览的 $∠BAD＝∠BCD$）；只在显示时换成 KaTeX 能排的写法。
  function explicitToLatex(inner) {
    let out = "";
    for (let index = 0; index < inner.length;) {
      if (inner.startsWith("//", index) && isGeometryParallel(inner, index)) { out += "\\parallel "; index += 2; continue; }
      const wideBracket = ESCAPED_FULLWIDTH_ROUND_BRACKET.exec(inner.slice(index));
      if (wideBracket) { out += TO_LATEX[wideBracket[1]]; index += wideBracket[0].length; continue; }
      const command = /^\\[A-Za-z]+|^\\./.exec(inner.slice(index));
      if (command) {
        if (ARC_COMMANDS.has(command[0])) {
          const rewritten = consumeArcCommand(inner, index, command[0], explicitToLatex);
          out += rewritten.latex;
          index += rewritten.consumed;
          continue;
        }
        out += command[0];
        index += command[0].length;
        continue;
      }
      const character = String.fromCodePoint(inner.codePointAt(index));
      const mapped = character === "{" || character === "}" ? character : TO_LATEX[character];
      out += mapped ?? halfWidth(character);
      index += character.length;
    }
    return out;
  }

  /* 把文字切成排版片段：text / math / blank / break。 */
  function typesetSegments(value) {
    const source = String(value ?? "");
    const segments = [];
    let cursor = 0;
    const pushParallelogramRun = (text, absoluteStart, { auto, display = false } = {}) => {
      let local = 0;
      // 显式公式中模型有时会写成 \text{▱} / \mathrm{▱} / \mathbf{▱}。把整个命令视作
      // 一个平行四边形符号，避免拆出残缺的大括号再交给 KaTeX。
      const marker = auto ? /▱/g : /\\(?:text|mathrm|mathbf)\s*\{\s*▱\s*\}|▱/g;
      // 展示公式拆成多个子片段时，子片段都按行内公式渲染，再由同一个
      // displayGroup 容器居中；否则每个子片段都会成为独立块而竖向散开。
      const displayGroup = display ? `display:${absoluteStart}:${text.length}` : "";
      const partDisplay = display && !displayGroup;
      for (const match of text.matchAll(marker)) {
        if (match.index > local) {
          const before = text.slice(local, match.index);
          segments.push({ type: "math", start: absoluteStart + local, end: absoluteStart + match.index,
            latex: auto ? runToLatex(before) : explicitToLatex(before), display: partDisplay, displayGroup, auto });
        }
        segments.push({ type: "parallelogram", start: absoluteStart + match.index,
          end: absoluteStart + match.index + match[0].length, display: partDisplay, displayGroup, auto });
        local = match.index + match[0].length;
      }
      if (local < text.length) {
        const after = text.slice(local);
        segments.push({ type: "math", start: absoluteStart + local, end: absoluteStart + text.length,
          latex: auto ? runToLatex(after) : explicitToLatex(after), display: partDisplay, displayGroup, auto });
      }
    };
    const pushPlain = (start, end) => {
      if (end <= start) return;
      const plain = source.slice(start, end);
      const pushPiece = (from, to) => {
        if (to <= from) return;
        const piece = plain.slice(from, to);
        let local = 0;
        for (const run of detectRuns(piece)) {
          if (run.start > local) segments.push({ type: "text", start: start + from + local, end: start + from + run.start });
          const absoluteStart = start + from + run.start;
          if (run.text.includes("▱")) pushParallelogramRun(run.text, absoluteStart, { auto: true });
          else segments.push({ type: "math", start: absoluteStart, end: start + from + run.end, latex: runToLatex(run.text), auto: true });
          local = run.end;
        }
        if (local < piece.length) segments.push({ type: "text", start: start + from + local, end: start + to });
      };
      let cursorInPlain = 0;
      for (const blank of plain.matchAll(BLANK)) {
        pushPiece(cursorInPlain, blank.index);
        const bracket = /^[（(]/.test(blank[0]);
        segments.push({ type: bracket ? "bracket" : "blank", start: start + blank.index, end: start + blank.index + blank[0].length });
        cursorInPlain = blank.index + blank[0].length;
      }
      pushPiece(cursorInPlain, plain.length);
    };
    for (const match of source.matchAll(EXPLICIT_MATH)) {
      pushPlain(cursor, match.index);
      const raw = match[0];
      const display = raw.startsWith("$$") || raw.startsWith("\\[");
      const inner = raw.startsWith("$$") ? raw.slice(2, -2) : raw.startsWith("$") ? raw.slice(1, -1) : raw.slice(2, -2);
      const delimiter = raw.startsWith("$$") || raw.startsWith("\\[") || raw.startsWith("\\(") ? 2 : 1;
      if (inner.includes("▱")) pushParallelogramRun(inner, match.index + delimiter, { auto: false, display });
      else segments.push({ type: "math", start: match.index, end: match.index + raw.length, latex: explicitToLatex(inner), display, auto: false });
      cursor = match.index + raw.length;
    }
    pushPlain(cursor, source.length);
    return segments;
  }

  // 国内教材与试卷把平行号印成斜的“//”；排版视图照此显示，比对仍按 ∥ 处理；
  // 不用 \mathrel{/\mkern-6mu/}：KaTeX 会把多节点 \mathrel 排成 <mo>...<mspace/>...</mo>，
  // HTML5 解析 innerHTML 时 <mo> 内的 <mspace/> 不自闭合，会把后面的 .katex-html 整段吞进
  // 隐藏的 1px .katex-mathml 里导致整条公式凭空消失。改用等宽的 \mkern5mu 包裹即可。
  // 圆弧 \wideparen / \overparen 兜底映射到内置可拉伸弧线 \overgroup。
  const KATEX_MACROS = {
    "\\parallel": "\\mkern5mu/\\mkern-6mu/\\mkern5mu",
    "\\nparallel": "\\mkern5mu/\\mkern-6mu/\\mkern-11mu\\backslash\\mkern5mu",
    "\\wideparen": "\\overgroup",
    "\\overparen": "\\overgroup"
  };

  const KATEX_HTML_CACHE_LIMIT = 3000;
  const katexHtmlCache = new Map();
  let katexCacheOwner = null;

  function katexReady() {
    return typeof root.katex?.render === "function" || typeof root.katex?.renderToString === "function";
  }

  const MATH_UNICODE_IN_TEX = {
    "∥": "\\parallel",
    "⊥": "\\perp",
    "∠": "\\angle",
    "≤": "\\leq",
    "≥": "\\geq",
    "≠": "\\neq",
    "≈": "\\approx",
    "≡": "\\equiv",
    "≌": "\\cong",
    "∽": "\\sim",
    "△": "\\triangle",
    "∵": "\\because",
    "∴": "\\therefore",
  };

  function normalizeUnicodeInsideTex(latex) {
    const src = String(latex ?? "");
    if (!/[∥⊥∠≤≥≠≈≡≌∽△∵∴]/.test(src)) return src;
    return src.replace(/[∥⊥∠≤≥≠≈≡≌∽△∵∴]/g, (ch, offset) => {
      const cmd = MATH_UNICODE_IN_TEX[ch];
      const next = src[offset + ch.length] || "";
      return /^[A-Za-z]$/.test(next) ? `${cmd} ` : cmd;
    });
  }

  function renderLatex(node, latex, display) {
    if (!katexReady()) return false;
    const isDisplay = Boolean(display);
    const normalizedLatex = normalizeUnicodeInsideTex(latex);
    if (typeof root.katex?.renderToString === "function") {
      if (katexCacheOwner !== root.katex) {
        katexHtmlCache.clear();
        katexCacheOwner = root.katex;
      }
      const cacheKey = `${isDisplay ? "D:" : "I:"}${normalizedLatex}`;
      const cached = katexHtmlCache.get(cacheKey);
      if (cached !== undefined) {
        katexHtmlCache.delete(cacheKey);
        katexHtmlCache.set(cacheKey, cached);
        node.innerHTML = cached;
        return true;
      }
      try {
        const html = root.katex.renderToString(normalizedLatex, {
          displayMode: isDisplay, throwOnError: true, strict: "ignore", trust: false, maxSize: 10, maxExpand: 1000,
          macros: KATEX_MACROS
        });
        katexHtmlCache.set(cacheKey, html);
        if (katexHtmlCache.size > KATEX_HTML_CACHE_LIMIT) {
          const oldest = katexHtmlCache.keys().next().value;
          katexHtmlCache.delete(oldest);
        }
        node.innerHTML = html;
        return true;
      } catch {
        return false;
      }
    }
    try {
      root.katex.render(normalizedLatex, node, {
        displayMode: isDisplay, throwOnError: true, strict: "ignore", trust: false, maxSize: 10, maxExpand: 1000,
        macros: KATEX_MACROS
      });
      return true;
    } catch {
      return false;
    }
  }

  // 中文排版里，汉字与公式之间的空格由间距处理；用户显式输入的单换行按单换行保留，
  // 与 Eagle 题库列表、Word 导出保持一致（不再吞掉单回车，逼用户连按两次换行留出大空隙）。
  // before/after 是相邻片段的首尾字符（公式记作 x），让段首段尾的空白也能按上下文判断。
  function tidyText(text, before = "", after = "") {
    let value = `${before}${text}${after}`;
    value = value.replace(/\r\n?/g, "\n");
    value = value.replace(/[ \t\u00a0]+/g, " ");
    value = value.replace(/ ?\n ?/g, "\n");
    // A blank line before a sub-question “(1)” / “（2）” is just its own line:
    // the paper prints the parts one under another, not a paragraph apart.
    value = value.replace(/\n{2,}(?=[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩])/g, "\n");
    value = value.replace(/ (?=[\u3000-\u303f\uff00-\uffef\u4e00-\u9fff])|(?<=[\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]) /g, "");
    value = value.slice(before.length, value.length - after.length);
    if (before === "x") value = value.replace(/^ /, "");
    if (after === "x") value = value.replace(/ $/, "");
    return value;
  }

  function appendMarked(parent, text, start, marks, markClass) {
    // marks: [{start,end,kind}] 绝对位置；把 text（起点 start）切片包进 <mark>。
    let cursor = 0;
    const relevant = marks.filter((mark) => mark.end > start && mark.start < start + text.length)
      .sort((x, y) => x.start - y.start);
    for (const mark of relevant) {
      const from = Math.max(0, mark.start - start);
      const to = Math.min(text.length, mark.end - start);
      if (from > cursor) parent.append(document.createTextNode(text.slice(cursor, from)));
      if (to > Math.max(from, cursor)) {
        const element = document.createElement("mark");
        element.className = `${markClass} ${mark.kind || ""}`.trim();
        element.textContent = text.slice(Math.max(from, cursor), to);
        parent.append(element);
      }
      cursor = Math.max(cursor, to);
    }
    if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
  }

  /*
   * tidyText 只动空白（合并空格、去掉汉字旁的空格和软换行），字符本身不变。
   * 把 raw 上的标记（绝对位置，raw 起点 start）按非空白字符对到 text 上；
   * 对不上，或某个标记只盖住空白时返回 null，由调用方整段标出。
   */
  function tidiedMarks(raw, text, start, marks) {
    const at = [];
    let j = 0;
    for (let i = 0; i < raw.length; i += 1) {
      if (/\s/.test(raw[i])) continue;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (j >= text.length || text[j] !== raw[i]) return null;
      at[i] = j;
      j += 1;
    }
    const mapped = [];
    for (const mark of marks) {
      let first = -1;
      let last = -1;
      for (let i = Math.max(0, mark.start - start); i < Math.min(raw.length, mark.end - start); i += 1) {
        if (at[i] === undefined) continue;
        if (first < 0) first = at[i];
        last = at[i];
      }
      if (first < 0) return null;
      mapped.push({ ...mark, start: first, end: last + 1 });
    }
    return mapped;
  }

  // ---------------------------------------------------------------- 表格
  // 格子里只有文字和数字的表格是题目文字：Markdown 管道表（| a | b |，第一行后
  // 可有 |---| 表头分隔行），有合并单元格时用只含 tr/td/th 与 rowspan/colspan 的 HTML。

  const TABLE_SEPARATOR = /^\s*:?-{3,}:?\s*$/;
  const HTML_TABLE = /<table\b[^>]*>[\s\S]*?<\/table\s*>/gi;

  function isTableLine(line) {
    const text = line.trim();
    return text.startsWith("|") && (text.match(/\|/g) || []).length >= 2;
  }

  // 一行拆成格子，并记下每格在原文里的位置；$…$ 里的 |（如 |x|）和 \| 不算分隔。
  function tableRowCells(line, lineStart) {
    const cells = [];
    let index = 0;
    const leading = line.length - line.trimStart().length;
    index = leading;
    if (line[index] === "|") index += 1;
    let end = line.trimEnd().length;
    if (end > index && line[end - 1] === "|" && line[end - 2] !== "\\") end -= 1;
    let cellStart = index;
    let inMath = false;
    const push = (from, to) => {
      let a = from;
      let b = to;
      while (a < b && /\s/.test(line[a])) a += 1;
      while (b > a && /\s/.test(line[b - 1])) b -= 1;
      cells.push({ start: lineStart + a, end: lineStart + b, text: line.slice(a, b) });
    };
    for (; index < end; index += 1) {
      const character = line[index];
      if (character === "\\" && line[index + 1] === "|" && !inMath) { index += 1; continue; }
      if (character === "$") inMath = !inMath;
      if (character === "|" && !inMath) { push(cellStart, index); cellStart = index + 1; }
    }
    push(cellStart, end);
    return cells;
  }

  function decodeEntities(value) {
    return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, code) => {
      const lower = code.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      if (lower === "nbsp") return " ";
      const number = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
      return Number.isFinite(number) && number > 0 && number < 0x110000 ? String.fromCodePoint(number) : all;
    });
  }

  function htmlTableRows(raw, offset) {
    const rows = [];
    for (const row of raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
      const rowInner = offset + row.index + row[0].indexOf(">") + 1;
      const cells = [];
      for (const cell of row[1].matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
        const start = rowInner + cell.index + cell[0].indexOf(">") + 1;
        const span = (name) => {
          const match = new RegExp(`\\b${name}\\s*=\\s*["']?(\\d{1,2})`, "i").exec(cell[2]);
          return match ? Math.max(1, Math.min(20, Number(match[1]))) : 1;
        };
        const text = decodeEntities(cell[3].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, ""))
          .replace(/\s+/g, " ").trim();
        cells.push({ start, end: start + cell[3].length, text, rowspan: span("rowspan"), colspan: span("colspan"),
          header: cell[1].toLowerCase() === "th", decoded: true });
      }
      if (cells.length) rows.push(cells.slice(0, 20));
      if (rows.length >= 60) break;
    }
    return rows;
  }

  // 文本里的全部表格：{start, end, rows: [[{start, end, text, …}]], header}
  function findTables(source) {
    const found = [];
    for (const match of source.matchAll(HTML_TABLE)) {
      const rows = htmlTableRows(match[0], match.index);
      if (rows.length) found.push({ start: match.index, end: match.index + match[0].length, rows, header: false });
    }
    const lines = source.split("\n");
    let offset = 0;
    const starts = lines.map((line) => { const start = offset; offset += line.length + 1; return start; });
    for (let index = 0; index < lines.length;) {
      if (!isTableLine(lines[index]) || found.some((table) => table.start <= starts[index] && starts[index] < table.end)) {
        index += 1;
        continue;
      }
      const rowLines = [index];
      const nextNonempty = (from) => {
        while (from < lines.length && !lines[from].trim()) from += 1;
        return from;
      };
      const isSeparator = (cells) => cells.some((cell) => cell.text) && cells.every((cell) => !cell.text || TABLE_SEPARATOR.test(cell.text));
      const columns = tableRowCells(lines[index], starts[index]).length;
      const separatorLine = nextNonempty(index + 1);
      // 识读稿可能在每一行间插入空段落。只对有明确 Markdown 表头且列数
      // 一致的表跨过空行，不把普通绝对值公式或两张独立表拼成一张。
      const spaced = separatorLine < lines.length && isTableLine(lines[separatorLine]) && (() => {
        const cells = tableRowCells(lines[separatorLine], starts[separatorLine]);
        return cells.length === columns && isSeparator(cells);
      })();
      let last = index;
      while (last + 1 < lines.length) {
        let next = last + 1;
        if (!lines[next].trim()) {
          if (!spaced) break;
          next = nextNonempty(next);
          if (next >= lines.length || !isTableLine(lines[next])) break;
          if (tableRowCells(lines[next], starts[next]).length !== columns) break;
          const after = nextNonempty(next + 1);
          if (next !== separatorLine && after < lines.length && isTableLine(lines[after]) &&
              isSeparator(tableRowCells(lines[after], starts[after]))) break;
        }
        if (!isTableLine(lines[next])) break;
        rowLines.push(next);
        last = next;
      }
      if (last > index) {
        let rows = rowLines.map((line) => tableRowCells(lines[line], starts[line]));
        const header = rows.length > 1 && isSeparator(rows[1]);
        if (header) rows = [rows[0], ...rows.slice(2)];
        found.push({ start: starts[index], end: starts[last] + lines[last].length, rows, header });
      }
      index = last + 1;
    }
    return found.sort((a, b) => a.start - b.start);
  }

  // Mapping exists only in the edit preview. It never changes the source text.
  const previewSourceRanges = new WeakMap();

  const SUB_QUESTION_PATTERN = /[（(]\s*(\d{1,2})\s*[）)]/g;
  const SUB_QUESTION_SEPARATOR = /[\s　；;，,、。.：:]/;
  const trimForward = (source, from, to) => {
    let index = from;
    while (index < to && SUB_QUESTION_SEPARATOR.test(source[index])) index += 1;
    return index;
  };
  const trimBack = (source, from, to) => {
    let index = to;
    while (index > from && SUB_QUESTION_SEPARATOR.test(source[index - 1])) index -= 1;
    return index;
  };

  /**
   * Split a run of text that already carries explicit "(1) ... (2) ..." markers
   * into display blocks. This is a display concern only: the original string,
   * its paragraph numbering and every image anchor stay exactly as they were.
   *
   * A marker is only accepted when it lies wholly inside ordinary text. A "(1)"
   * inside `$...$`, a coordinate such as "(1,2)", a matrix row or a bracket
   * segment is therefore never treated as a sub-question, and the numbering
   * must run 1, 2, 3 ... so a stray "(2)" can never start a block either.
   * Returns [] when the text should stay a single block.
   */
  function subQuestionParts(value) {
    const source = String(value ?? "");
    if (!source.trim() || source.length > 20000) return [];
    const segments = typesetSegments(source);
    const plain = new Array(source.length).fill(false);
    for (const segment of segments) {
      if (segment.type !== "text") continue;
      for (let index = segment.start; index < segment.end; index += 1) plain[index] = true;
    }
    const candidates = [];
    SUB_QUESTION_PATTERN.lastIndex = 0;
    let match;
    while ((match = SUB_QUESTION_PATTERN.exec(source)) !== null) {
      const start = match.index, end = start + match[0].length;
      if (!plain.slice(start, end).every(Boolean)) continue;
      candidates.push({ start, end, label: match[0].trim(), number: Number(match[1]) });
    }
    const kept = [];
    for (const candidate of candidates) {
      if (!kept.length) {
        if (candidate.number === 1) kept.push(candidate);
        continue;
      }
      if (candidate.number === kept[kept.length - 1].number + 1) { kept.push(candidate); continue; }
      if (candidate.number === 1) { kept.length = 0; kept.push(candidate); continue; }
      break;
    }
    if (kept.length < 2) return [];
    // Only `offset` is a position: it is where `body` starts in the source, so
    // a caller tracking selection offsets can add the paragraph's own base.
    return kept.map((marker, index) => {
      const lead = index === 0 ? source.slice(0, marker.start) : "";
      const to = index === kept.length - 1 ? source.length : trimBack(source, marker.end, kept[index + 1].start);
      const bodyStart = trimForward(source, marker.end, Math.max(marker.end, to));
      return { label: marker.label, lead, offset: bodyStart, body: source.slice(bodyStart, Math.max(bodyStart, to)) };
    });
  }

  function previewTextOffsets(raw, shown) {
    const offsets = [];
    let cursor = 0;
    for (let index = 0; index < raw.length; index += 1) {
      offsets[index] = cursor;
      if (/\s/.test(raw[index])) {
        if (cursor < shown.length && /\s/.test(shown[cursor])) cursor += 1;
      } else {
        while (cursor < shown.length && /\s/.test(shown[cursor])) cursor += 1;
        offsets[index] = cursor;
        if (shown[cursor] === raw[index]) cursor += 1;
      }
    }
    offsets[raw.length] = shown.length;
    return offsets;
  }

  function previewSource(node, start, end, kind, offsets = null, formula = null) {
    node.dataset.qbSource = kind;
    previewSourceRanges.set(node, { start, end, kind, offsets, formula });
    return node;
  }

  // 宽表在卷子上没法横向拖动（卡片预览能拖，纸上不能），所以列多的表
  // 额外挂一个类：打印流里让它的格子能换行、列宽收在版心里。
  // 少了这一步，一张 13 列以上的表会把整份卷子撑到纸外 —— Chrome 只能
  // 把整卷缩到 87% 印出来（实测），全卷的字都变小，表格本身还冲出纸面。
  const DENSE_TABLE_COLUMNS = 13;

  function renderTable(doc, table, marks, { trackSource = false } = {}, baseOffset = 0) {
    const wrap = doc.createElement("span");
    wrap.className = "qb-table-wrap";
    if (trackSource) previewSource(wrap, baseOffset + table.start, baseOffset + table.end, "table");
    const element = doc.createElement("table");
    const width = Math.max(...table.rows.map((row) => row.reduce((sum, cell) => sum + (cell.colspan || 1), 0)));
    element.className = width >= DENSE_TABLE_COLUMNS ? "qb-table qb-table-dense" : "qb-table";
    table.rows.forEach((row, rowIndex) => {
      const tr = doc.createElement("tr");
      // 首行整行都是表头格时，给这行打个标记：表格跨页时后一页要把这行再印一遍，
      // 不然读者根本看不出那一列是什么（exam-layout.js 靠这个 class 找表头行）。
      // 只认「整行都是表头格」的行 —— 半表头半数据的行重复出来是错的。
      if (rowIndex === 0 && row.length && row.every((cell) => cell.header || table.header)) {
        tr.classList.add("qb-table-head-row");
      }
      let used = 0;
      row.forEach((cell) => {
        const td = doc.createElement(cell.header || (table.header && rowIndex === 0) ? "th" : "td");
        if (cell.rowspan > 1) td.rowSpan = cell.rowspan;
        if (cell.colspan > 1) td.colSpan = cell.colspan;
        used += cell.colspan || 1;
        const hits = marks.filter((mark) => mark.end > cell.start && mark.start < cell.end);
        if (cell.decoded) {
          renderTypesetText(td, cell.text, { empty: "" });
          if (trackSource) previewSource(td, baseOffset + cell.start, baseOffset + cell.end, "table-cell");
          if (hits.length) td.classList.add("qb-cell-marked");
        } else {
          const text = cell.text.replace(/\\\|/g, "|");
          const shifted = text === cell.text ? hits.map((mark) => ({ ...mark, start: mark.start - cell.start, end: mark.end - cell.start })) : [];
          renderTypesetText(td, text, { marks: shifted, empty: "", trackSource: trackSource && text === cell.text, sourceOffset: baseOffset + cell.start });
          if (trackSource && text !== cell.text) previewSource(td, baseOffset + cell.start, baseOffset + cell.end, "table-cell");
          if (hits.length && !shifted.length) td.classList.add("qb-cell-marked");
        }
        td.classList.remove("qb-typeset", "is-empty");
        tr.append(td);
      });
      // 少写了格子的行补成完整的一行，表格线才对得齐。
      if (!table.rows.some((other) => other.some((cell) => (cell.rowspan || 1) > 1))) {
        for (; used < width; used += 1) tr.append(doc.createElement(table.header && rowIndex === 0 ? "th" : "td"));
      }
      element.append(tr);
    });
    wrap.append(element);
    return wrap;
  }

  /*
   * 排版视图。题目文字里的表格排成真正的表格，其余文字照常排版。
   */
  function renderTypeset(node, value, options = {}) {
    const source = String(value ?? "");
    const tables = source.includes("|") || /<table/i.test(source) ? findTables(source) : [];
    if (!tables.length) return renderTypesetText(node, source, options);
    const doc = node.ownerDocument || document;
    const marks = options.marks || [];
    node.replaceChildren();
    node.classList.add("qb-typeset", "has-table");
    node.classList.remove("is-empty");
    const text = (from, to) => {
      let start = from;
      let end = to;
      while (start < end && source[start] === "\n") start += 1;
      while (end > start && source[end - 1] === "\n") end -= 1;
      if (!source.slice(start, end).trim()) return;
      const run = doc.createElement("span");
      run.className = "qb-text-run";
      // `start` is relative to this value; the caller's base offset has to be
      // added or a paragraph rendered apart from the whole field would stamp
      // its tracked positions at the wrong place in the source.
      renderTypesetText(run, source.slice(start, end), {
        empty: "",
        trackSource: options.trackSource,
        sourceOffset: (options.sourceOffset || 0) + start,
        marks: marks.filter((mark) => mark.end > start && mark.start < end)
          .map((mark) => ({ ...mark, start: mark.start - start, end: mark.end - start })),
        inlineFormulas: options.inlineFormulas || null,
        resolveFormulaUrl: options.resolveFormulaUrl || null
      });
      node.append(run);
    };
    let cursor = 0;
    tables.forEach((table) => {
      text(cursor, table.start);
      node.append(renderTable(doc, table, marks, options, options.sourceOffset || 0));
      cursor = table.end;
    });
    text(cursor, source.length);
    return node;
  }

  const SPOT_OPEN = "\uE000";
  const SPOT_CLOSE = "\uE001";

  function _bracesBalanced(text) {
    let depth = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === "\\" && i + 1 < text.length) { i += 1; continue; }
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") {
        depth -= 1;
        if (depth < 0) return false;
      }
    }
    return depth === 0;
  }

  /*
   * A formula with the characters of one mark coloured (a disputed exponent in
   * “x^{3}” or a selected sub-expression in “f = \mu N = 2”). Only for a whole
   * $…$ / $$…$$ / \(…\) / \[…\] formula, never splitting a command or an
   * unbalanced brace group; null otherwise, and the caller falls back to boxing
   * the whole formula.
   */
  function colourLatex(source, segment, mark, colour = "#c2410c", { allowExpression = false } = {}) {
    if (segment.auto) return null;
    const raw = source.slice(segment.start, segment.end);
    const delimiter = raw.startsWith("$$") || raw.startsWith("\\[") || raw.startsWith("\\(") ? 2 : raw.startsWith("$") ? 1 : 0;
    if (!delimiter) return null;
    const inner = raw.slice(delimiter, raw.length - delimiter);
    const from = mark.start - segment.start - delimiter;
    const to = mark.end - segment.start - delimiter;
    if (from < 0 || to > inner.length || from >= to) return null;
    const piece = inner.slice(from, to);
    if (!piece.trim() || piece.includes("$")) return null;
    if (!allowExpression) {
      if (/[{}\\$]/.test(piece)) return null;
    } else {
      if (!_bracesBalanced(piece)) return null;
      // Reject dangling backslash at end of selection (e.g. selected "\" of "\mu").
      if (/(?:^|[^\\])(?:\\\\)*\\$/.test(piece)) return null;
    }
    // Not inside a command name (“\\frac”, “\\infty”), while allowing a letter right after “\\” line break.
    const before = inner.slice(0, from);
    if (/(?:^|[^\\])(?:\\\\)*\\[A-Za-z]*$/.test(before) && /^[A-Za-z]/.test(piece)) return null;
    // Do not wrap multi-char selection right after bare ^ or _ (e.g. selecting "12" in "$x^12$" would alter math to $x^{12}$).
    if (/[_^]\s*$/.test(before) && piece.length > 1) return null;
    // Do not cut across a command name at the right boundary (e.g. selected "\fr" of "\frac").
    const after = inner.slice(to);
    if (/(?:^|[^\\])(?:\\\\)*\\[A-Za-z]+$/.test(piece) && /^[A-Za-z]/.test(after)) return null;
    const latex = explicitToLatex(`${before}${SPOT_OPEN}${piece}${SPOT_CLOSE}${after}`);
    return latex.replace(SPOT_OPEN, `{\\textcolor{${colour}}{`).replace(SPOT_CLOSE, "}}");
  }

  const INLINE_FORMULA_TOKEN = /【公式(\d+)】/g;

  /*
   * Word 旧版公式对象（Equation 3.0/MathType）没能转成 LaTeX 时，题干/解析里留着
   * 【公式N】占位，原图随 figure 带着 formula_seq 和 Word 标的显示尺寸（pt）。
   * 这里把占位换回行内公式图：宽 = pt × 96/72 CSS 像素，和 Word 里看到的一样大，
   * 不再当块级配图一张张堆在题后。
   */
  function inlineFormulaMapFrom(figures, resolveUrl) {
    const map = new Map();
    (Array.isArray(figures) ? figures : []).forEach((fig) => {
      if (!fig || typeof fig !== "object") return;
      const seq = Number(fig.formula_seq);
      if (!Number.isInteger(seq) || seq <= 0 || map.has(seq)) return;
      if (!(fig.url || resolveUrl)) return;
      map.set(seq, fig);
    });
    return map;
  }

  function inlineFormulaSeqsIn(texts, map) {
    const used = new Set();
    if (!map || !map.size) return used;
    (Array.isArray(texts) ? texts : [texts]).forEach((text) => {
      for (const match of String(text ?? "").matchAll(INLINE_FORMULA_TOKEN)) {
        const seq = Number(match[1]);
        if (map.has(seq)) used.add(seq);
      }
    });
    return used;
  }

  function inlineFormulaElement(doc, seq, fig, resolveUrl) {
    const img = doc.createElement("img");
    img.className = "qb-inline-formula";
    img.src = resolveUrl ? resolveUrl(fig) : fig.url;
    img.alt = `公式${seq}`;
    img.title = `公式${seq}（旧版公式对象原图，已按 Word 显示尺寸还原）`;
    img.loading = "eager";
    img.draggable = false;
    if (img.dataset) img.dataset.formulaSeq = String(seq);
    const wpt = Number(fig.display_w_pt);
    const hpt = Number(fig.display_h_pt);
    if (Number.isFinite(wpt) && wpt > 0) {
      img.style.width = `${(wpt * 96 / 72).toFixed(2)}px`;
      img.style.height = "auto";
    } else if (Number.isFinite(hpt) && hpt > 0) {
      img.style.height = `${(hpt * 96 / 72).toFixed(2)}px`;
      img.style.width = "auto";
    }
    return img;
  }

  // Returns true when at least one 【公式N】 was replaced with its inline image.
  function appendInlineFormulaText(node, doc, text, inlineFormulas, resolveUrl) {
    if (!inlineFormulas || !inlineFormulas.size || !text.includes("【公式")) return false;
    let cursor = 0;
    let appended = false;
    for (const match of text.matchAll(INLINE_FORMULA_TOKEN)) {
      const seq = Number(match[1]);
      const fig = inlineFormulas.get(seq);
      if (!fig) continue;
      if (match.index > cursor) node.append(doc.createTextNode(text.slice(cursor, match.index)));
      node.append(inlineFormulaElement(doc, seq, fig, resolveUrl));
      cursor = match.index + match[0].length;
      appended = true;
    }
    if (!appended) return false;
    if (cursor < text.length) node.append(doc.createTextNode(text.slice(cursor)));
    return true;
  }

  /*
   * 排版一段文字。marks 中与公式重叠的，会把整段公式包进同色框（公式无法逐字标色）。
   */
  function renderTypesetText(node, value, { marks = [], empty = "（空）", trackSource = false, sourceOffset = 0, inlineFormulas = null, resolveFormulaUrl = null } = {}) {
    const source = String(value ?? "");
    node.replaceChildren();
    node.classList.add("qb-typeset");
    if (!source.trim()) {
      node.append(document.createTextNode(empty)); node.classList.add("is-empty");
      if (trackSource) previewSource(node, sourceOffset, sourceOffset + source.length, "text", new Array(source.length + 1).fill(0));
      return node;
    }
    const segments = typesetSegments(source);
    let displayGroup = "";
    let displayGroupNode = null;
    segments.forEach((segment, index) => {
      let target = node;
      if (segment.displayGroup) {
        if (displayGroup !== segment.displayGroup) {
          displayGroup = segment.displayGroup;
          displayGroupNode = document.createElement("span");
          displayGroupNode.className = "qb-math-display-group";
          node.append(displayGroupNode);
        }
        target = displayGroupNode;
      } else {
        displayGroup = "";
        displayGroupNode = null;
      }
      const overlapping = marks.filter((mark) => mark.end > segment.start && mark.start < segment.end);
      if (segment.type === "parallelogram") {
        // KaTeX 把 U+25B1 当成无字形字符；映射到 \\square 又会把平行四边形
        // 错画成正方形。这个语义符号由浏览器的 Unicode 符号字体直接绘制，
        // 相邻字母仍交给 KaTeX 排版，且真正的 □ / \\square 保持原样。
        const symbol = document.createElement("span");
        symbol.className = `qb-parallelogram-symbol${segment.display ? " is-display" : ""}`;
        symbol.textContent = "▱";
        symbol.title = "平行四边形符号";
        if (trackSource) previewSource(symbol, sourceOffset + segment.start, sourceOffset + segment.end, "math");
        if (overlapping.length) {
          const mark = document.createElement("mark");
          mark.className = `qb-mark ${overlapping[0].kind || ""}`.trim();
          mark.append(symbol);
          target.append(mark);
        } else target.append(symbol);
        return;
      }
      if (segment.type === "math") {
        const span = document.createElement("span");
        span.className = `qb-math${segment.auto ? " is-auto" : ""}${segment.display ? " is-display" : ""}`;
        // 行内公式不能从中间断开。KaTeX 会把一段公式拆成多个 .katex-base
        // （"AE=3DE" → "AE=" + "3DE"），.katex-base 自己 nowrap，可两个 base
        // 之间留着断行机会 —— 公式于是被排成两行，"AE=" 挂在行尾、"3DE" 掉到
        // 下一行行首。整段锁成 nowrap 就不会断。
        // 打印流另有 .print-paper/.print-flow 规则对 .katex-html 显式写
        // white-space:normal，会盖掉这里的继承值 —— 纸上仍按原来的方式换行。
        if (!segment.display && span.style) span.style.whiteSpace = "nowrap";
        const raw = source.slice(segment.start, segment.end);
        span.dataset.raw = raw;
        if (trackSource) previewSource(span, sourceOffset + segment.start, sourceOffset + segment.end, "math", null,
          { raw, latex: segment.latex, display: segment.display, auto: segment.auto });
        const exact = overlapping.find((mark) => mark.exact);
        const coloured = exact ? colourLatex(source, segment, exact) : null;
        if (coloured && renderLatex(span, coloured, segment.display)) {
          // The disputed character itself is coloured inside the formula.
        } else if (!renderLatex(span, segment.latex, segment.display)) {
          span.className = "qb-math-fallback";
          span.textContent = raw.replace(/^\$+|\$+$/g, "");
        }
        if (overlapping.length) {
          const mark = document.createElement("mark");
          mark.className = `qb-mark qb-mark-math ${overlapping[0].kind || ""}`.trim();
          mark.append(span);
          target.append(mark);
        } else target.append(span);
        return;
      }
      if (segment.type === "bracket") {
        const bracket = document.createElement("span");
        bracket.className = "qb-bracket";
        bracket.textContent = "（\u3000\u3000）";
        if (trackSource) previewSource(bracket, sourceOffset + segment.start, sourceOffset + segment.end, "blank");
        if (overlapping.length) {
          const mark = document.createElement("mark");
          mark.className = `qb-mark ${overlapping[0].kind || ""}`.trim();
          mark.append(bracket);
          node.append(mark);
        } else node.append(bracket);
        return;
      }
      if (segment.type === "blank") {
        const blank = document.createElement("span");
        blank.className = "qb-blank";
        blank.setAttribute("aria-label", "填空");
        if (trackSource) previewSource(blank, sourceOffset + segment.start, sourceOffset + segment.end, "blank");
        node.append(blank);
        return;
      }
      const prevSeg = segments[index - 1];
      const nextSeg = segments[index + 1];
      const neighbour = (other, last) => {
        if (!other) return "";
        if (other.type !== "text") return "x";
        const value = source.slice(other.start, other.end).replace(/\s+/g, "");
        return last ? value.slice(-1) : value.slice(0, 1);
      };
      const raw = source.slice(segment.start, segment.end);
      let text = tidyText(raw, neighbour(prevSeg, true), neighbour(nextSeg, false));
      // 独立成行的行间公式（display: block）自带换行边界；紧贴其前后的单个源换行
      // 不再额外留出空行，避免「已知：\n$$...$$\n求最值」在 pre-wrap 下多出大空隙。
      const prevIsDisplayBlock = Boolean(prevSeg && (prevSeg.display || prevSeg.displayGroup));
      const nextIsDisplayBlock = Boolean(nextSeg && (nextSeg.display || nextSeg.displayGroup));
      if (prevIsDisplayBlock && text.startsWith("\n")) text = text.slice(1);
      if (nextIsDisplayBlock && text.endsWith("\n")) text = text.slice(0, -1);
      if (trackSource) {
        const run = document.createElement("span");
        run.className = "qb-source-text";
        run.textContent = text;
        previewSource(run, sourceOffset + segment.start, sourceOffset + segment.end, "text", previewTextOffsets(raw, text));
        node.append(run);
        return;
      }
      if (!overlapping.length && inlineFormulas && inlineFormulas.size
        && appendInlineFormulaText(node, document, text, inlineFormulas, resolveFormulaUrl)) {
        return;
      }
      if (!overlapping.length) node.append(document.createTextNode(text));
      else if (text === raw) appendMarked(node, raw, segment.start, overlapping, "qb-mark");
      else {
        // Spaces and soft line breaks were tidied: mark the same characters in the tidied text.
        const mapped = tidiedMarks(raw, text, segment.start, overlapping);
        if (mapped) appendMarked(node, text, 0, mapped, "qb-mark");
        else {
          const mark = document.createElement("mark");
          mark.className = `qb-mark ${overlapping[0].kind || ""}`.trim();
          mark.textContent = text;
          node.append(mark);
        }
      }
    });
    // 公式后紧跟的中文标点不应单独折到下一行行首。
    node.querySelectorAll(".qb-math, .qb-mark-math").forEach((math) => {
      if (trackSource) return;
      const next = math.nextSibling;
      if (!next || next.nodeType !== 3) return;
      const punctuation = /^[，。、；：？！）》」』】,.;:?!)]+/.exec(next.nodeValue);
      if (!punctuation) return;
      const holder = document.createElement("span");
      holder.className = "qb-nobr";
      math.replaceWith(holder);
      holder.append(math, document.createTextNode(punctuation[0]));
      next.nodeValue = next.nodeValue.slice(punctuation[0].length);
    });
    return node;
  }

  /* 逐字原文视图：保留每个字符；$ 与 LaTeX 命令淡色显示；marks 精确到字。 */
  function renderLiteral(node, value, { marks = [], empty = "（空）" } = {}) {
    const source = String(value ?? "");
    node.replaceChildren();
    node.classList.add("qb-literal");
    if (!source) { node.append(document.createTextNode(empty)); node.classList.add("is-empty"); return node; }
    const quiet = [];
    for (const match of source.matchAll(/\$|\\[A-Za-z]+|\\[()[\]{}]/g)) quiet.push({ start: match.index, end: match.index + match[0].length, kind: "qb-syntax" });
    const all = [...marks, ...quiet.filter((item) => !marks.some((mark) => mark.start < item.end && item.start < mark.end))];
    appendMarked(node, source, 0, all, "qb-mark");
    node.querySelectorAll("mark.qb-syntax").forEach((element) => { element.className = "qb-syntax"; });
    return node;
  }

  // A display-only caret/selection. Formula source offsets are not visual glyph
  // offsets: highlight the formula as a whole instead of inventing a position.
  function previewSelection(container, selection) {
    container.querySelectorAll(".qb-preview-position, .qb-preview-empty-field").forEach((node) => node.remove());
    container.querySelectorAll(".qb-preview-active-formula, .qb-preview-active-region").forEach((node) => {
      node.classList.remove("qb-preview-active-formula", "qb-preview-active-region");
      if (node.classList.contains("qb-preview-active-symbol")) {
        const formula = previewSourceRanges.get(node)?.formula;
        if (formula) renderLatex(node, formula.latex, formula.display);
        node.classList.remove("qb-preview-active-symbol");
      }
    });
    if (!selection || !Number.isInteger(selection.start) || !Number.isInteger(selection.end)) return null;
    const { field } = selection;
    const start = Math.max(0, selection.start);
    const end = Math.max(start, selection.end);
    const collapsed = start === end;
    const doc = container.ownerDocument || document;
    const scopes = Array.from(container.querySelectorAll("[data-qb-field]")).filter((node) => node.dataset.qbField === field);
    // 1.25.38：预览里没有这一栏（多半是空着）时，不再在末尾补一行
    // 「答案：（当前为空）」——它排在解析后面，看起来像多出来的一道空答案。
    // 没有可对应的地方就不画光标。
    if (!scopes.length) return null;
    const nodes = scopes
      .flatMap((scope) => [scope, ...scope.querySelectorAll("[data-qb-source]")])
      .map((node) => ({ node, map: previewSourceRanges.get(node) })).filter((item) => item.map);
    const touches = (map) => collapsed ? start >= map.start && start <= map.end : end > map.start && start < map.end;
    const hits = nodes.filter(({ map }) => touches(map));
    const rootRect = container.getBoundingClientRect();
    // 兼容工作台界面缩放（document.documentElement.style.zoom != 1）：
    // getBoundingClientRect 返回缩放后的视口像素，而 marker.style.left/top/width/height
    // 会再次乘以当前元素的累积 zoom，必须除以有效缩放因子避免选区线性偏移。
    let effectiveZoom = 1;
    try {
      const view = doc.defaultView || (typeof window !== "undefined" ? window : null);
      if (view && typeof view.getComputedStyle === "function") {
        let cur = container;
        while (cur && cur.nodeType === 1) {
          const z = parseFloat(view.getComputedStyle(cur).zoom);
          if (Number.isFinite(z) && z > 0 && z !== 1) effectiveZoom *= z;
          cur = cur.parentElement;
        }
      }
    } catch (_) { /* ignore */ }
    const overlay = (rect, caret) => {
      const marker = doc.createElement("span");
      marker.className = `qb-preview-position ${caret ? "qb-preview-caret" : "qb-preview-selection"}`;
      marker.setAttribute("aria-hidden", "true");
      marker.style.left = `${(rect.left - rootRect.left) / effectiveZoom + container.scrollLeft - container.clientLeft}px`;
      marker.style.top = `${(rect.top - rootRect.top) / effectiveZoom + container.scrollTop - container.clientTop}px`;
      marker.style.width = `${caret ? 0 : rect.width / effectiveZoom}px`;
      marker.style.height = `${(rect.height || 20 * effectiveZoom) / effectiveZoom}px`;
      container.append(marker);
    };
    const textRange = ({ node, map }, from, to) => {
      const text = Array.from(node.childNodes).find((child) => child.nodeType === 3);
      if (!text) return;
      const range = doc.createRange();
      const offset = (point) => Math.min(text.length, map.offsets?.[Math.max(0, Math.min(map.end - map.start, point - map.start))] ?? 0);
      range.setStart(text, offset(from));
      range.setEnd(text, offset(to));
      const rects = Array.from(range.getClientRects());
      if (rects.length) rects.forEach((rect) => overlay(rect, collapsed));
      else {
        const rect = node.getBoundingClientRect();
        overlay({ left: rect.left, top: rect.top, width: 0, height: rect.height }, true);
      }
    };
    let kind = "text";
    let exact = false;
    let automatic = false;
    const highlight = ({ node, map }) => {
      node.classList.add(map.kind === "math" ? "qb-preview-active-formula" : "qb-preview-active-region");
      if (map.kind !== "math" || !map.formula) return;
      const formula = map.formula;
      automatic = automatic || Boolean(formula.auto);
      let from = Math.max(0, start - map.start);
      let to = Math.min(formula.raw.length, end - map.start);
      if (collapsed) {
        // At the end of a digit/variable, point to that nearby symbol; never
        // insert a cursor into a LaTeX command or alter the field's value.
        if (/[A-Za-z0-9]/.test(formula.raw[from] || "")) to = from + 1;
        else if (from > 0 && /[A-Za-z0-9]/.test(formula.raw[from - 1])) { from -= 1; to = from + 1; }
      }
      const piece = formula.raw.slice(from, to);
      const coloured = piece.trim() && !piece.includes("$")
        ? colourLatex(
            formula.raw,
            { start: 0, end: formula.raw.length, auto: formula.auto },
            { start: from, end: to },
            "#1f6b5f",
            { allowExpression: !collapsed }
          )
        : null;
      if (coloured && renderLatex(node, coloured, formula.display)) {
        node.classList.add("qb-preview-active-symbol"); exact = true;
      }
    };
    if (collapsed) {
      // Prefer a real text position at a formula boundary. Within a formula,
      // the entire formula is the smallest honest correspondence.
      let chosen = hits.find(({ map }) => map.kind === "text" && start > map.start && start < map.end)
        || hits.find(({ map }) => map.kind === "text")
        || hits.find(({ map }) => map.kind !== "table") || hits[0];
      if (!chosen && nodes.length) {
        chosen = [...nodes].filter(({ map }) => map.kind === "text")
          .sort((a, b) => Math.min(Math.abs(start - a.map.start), Math.abs(start - a.map.end))
            - Math.min(Math.abs(start - b.map.start), Math.abs(start - b.map.end)))[0];
      }
      if (chosen) {
        kind = chosen.map.kind;
        if (kind === "text") textRange(chosen, start, start);
        else highlight(chosen);
      }
    } else {
      hits.filter(({ map }) => map.kind !== "table").forEach((hit) => {
        if (hit.map.kind === "text") textRange(hit, Math.max(start, hit.map.start), Math.min(end, hit.map.end));
        else {
          highlight(hit);
          if (hit.map.kind === "math") kind = "math";
          else if (kind === "text") kind = hit.map.kind;
        }
      });
      if (hits.length && hits.every(({ map }) => map.kind === "table")) {
        hits[0].node.classList.add("qb-preview-active-region"); kind = "table";
      }
    }
    return { kind: kind === "table-cell" ? "table" : kind, field, start, end, collapsed, exact, automatic };
  }

  // ---------------------------------------------------------------- 题面

  function displayWidth(value) {
    const wideCommands = /^\\(?:dfrac|frac|overline|overrightarrow|sqrt|tfrac|underline|underrightarrow)$/;
    const functionCommands = /^\\(?:arccos|arcsin|arctan|cos|cot|csc|exp|lim|ln|log|max|min|sec|sin|tan)$/;
    const text = String(value ?? "")
      .replace(/\$|\\(?:left|right|,|;|quad)/g, "")
      // 公式命令不能都按一个字符算：\ln 实际有 2 个字母宽，\frac/\sqrt 更宽。
      // 低估会把四个公式选项硬塞进四列，渲染后 >0 被挤到第二行。
      .replace(/\\[A-Za-z]+/g, (command) => {
        if (wideCommands.test(command)) return "xxx";
        if (functionCommands.test(command)) return "xx";
        return "x";
      })
      .replace(/[{}^_]/g, "");
    let width = 0;
    for (const character of text) width += CJK.test(character) ? 2 : character.trim() ? 1 : 0.5;
    return width;
  }

  // 仿照纸质试卷：选项短就一行排完（3–5 项排一行，6–8 项按 3/4 列排两行），中等两列，长则一行一个。
  // preferredLayout 可显式指定：auto | single_row | four | two | vertical
  function optionColumns(options, figures = [], expectedCount, preferredLayout = "auto") {
    if (typeof figures === "string") {
      preferredLayout = figures;
      figures = [];
    }
    const figList = Array.isArray(figures) ? figures : [];
    const keys = shownOptionKeys(options, figList, expectedCount);
    if (keys.length <= 1 || preferredLayout === "vertical") return 1;
    if (preferredLayout === "two") return Math.min(2, keys.length);
    if (preferredLayout === "four") return keys.length <= 4 ? keys.length : Math.min(4, keys.length);
    if (preferredLayout === "single_row") return Math.min(5, keys.length);
    const values = keys.map((key) => options?.[key] ?? "");
    const optionFigures = figList.filter((figure) => OPTION_KEYS.includes(figure.slot));
    if (optionFigures.length >= 3) return keys.length >= 6 ? Math.min(4, Math.ceil(keys.length / 2)) : keys.length;
    const widest = Math.max(0, ...values.map(displayWidth));
    if (widest <= 10) {
      if (keys.length === 6) return 3;
      if (keys.length >= 7) return 4;
      return keys.length;
    }
    if (widest <= 26) return 2;
    return 1;
  }

  /*
   * 选项列数还要看实际可用宽度：卡片右栏比试卷窄，按纸面规则排两列时
   * “∠ABD=∠CBD” 这类选项会被硬折行。渲染后按容器宽度逐级降为 2 列或 1 列。
   */
  function fitOptions(root) {
    const lists = root?.querySelectorAll ? [...root.querySelectorAll(".qb-options[data-widest]")] : [];
    if (!lists.length) return;
    // Measure every list first, then set the classes: measuring after each change
    // made the browser lay out the whole page again for every list (slow on a 600-card book).
    //
    // 1.26.36：屏幕上的卡片以外，浏览器根本没排版（content-visibility:auto）。
    // 硬量它们的宽度，浏览器就得把几百张卡全排一遍 —— 每排一张，后面所有卡片的
    // 位置都跟着变，整页反复重排。762 道题那本实测量一次要 5.8 秒，页面直接卡死。
    // 所以只量浏览器已经排好版的那些；没排版的先按同一栏里量到的宽度算，
    // 等它滚到眼前再精确量一次（app.js 里的观察员会叫我们回来）。
    const widths = lists.map((list) => {
      if (typeof list.checkVisibility === "function" && !list.checkVisibility({ contentVisibilityAuto: true })) return 0;
      return list.clientWidth || 0;
    });
    const measured = widths.filter((width) => width > 0);
    // 同一栏里的选项一样宽：量到几个就用其中最窄的兜底，窄一点顶多多折一行，不会串栏。
    const fallback = measured.length ? Math.min(...measured) : 0;
    let fontSize = 0;
    for (const list of lists) {
      if (!widths[lists.indexOf(list)]) continue;
      fontSize = parseFloat(getComputedStyle(list).fontSize) || fontSize;
      if (fontSize) break;
    }
    if (!fontSize) fontSize = parseFloat(getComputedStyle(root || document.body).fontSize) || 16;
    lists.forEach((list, index) => {
      const width = widths[index] || fallback;
      if (!width) return;
      const preferred = Number(list.dataset.cols || 1);
      const widest = Number(list.dataset.widest || 0);
      const need = (cols) => cols * (widest * fontSize * 0.5 + fontSize * 2.4) + (cols - 1) * fontSize;
      const order = preferred === 5 ? [5, 3, 2, 1] : preferred === 3 ? [3, 2, 1] : [5, 4, 2, 1];
      const fitted = order.find((cols) => cols <= preferred && (cols === 1 || need(cols) <= width)) || 1;
      const set = ["cols-1", "cols-2", "cols-3", "cols-4", "cols-5"].filter((name) => list.classList.contains(name));
      if (set.length === 1 && set[0] === `cols-${fitted}`) return;  // already so: no style change
      list.classList.remove("cols-1", "cols-2", "cols-3", "cols-4", "cols-5");
      list.classList.add(`cols-${fitted}`);
    });
  }

  /*
   * 1.26.36：几百道题的书（一本 762 道题）以前是一口气把卡片全画出来：
   * 造卡 2.4 秒，浏览器再把整页重排 5.8 秒，主线程被占住八秒多 ——
   * 老师看到的是「点了试卷没反应」。现在分批画，每画完一批就把主线程还给浏览器，
   * 让它先把画面画出来、也能响应点击。
   *
   * 三件事，缺一件就白改：
   * 1. 一批不能太大。太大等于没分。
   * 2. 每批之间必须让出主线程（定时器）。光把活拆开、还在同一个任务里跑完，
   *    浏览器照样没机会画 —— 那还是一次性卡住。
   * 3. 每一批开始前都要问一句「这一轮还是最新的吗」。搜索、筛选、换卷都会重画，
   *    上一轮没画完的批次必须自己停下，不然两轮卡片会打架。
   */
  const CARD_BATCH_SIZE = 24;
  const batchRuns = new Map();

  function renderInBatches(items, renderOne, options = {}) {
    const {
      batchSize = CARD_BATCH_SIZE,
      firstBatchSize = batchSize,
      onFirstBatch,
      onDone,
      schedule,
      channel = "default",
    } = options;
    const list = items || [];
    const wait = schedule || ((fn) => setTimeout(fn, 0));
    const run = (batchRuns.get(channel) || 0) + 1;
    batchRuns.set(channel, run);
    let index = 0;
    let isFirst = true;
    const step = () => {
      // 同一路（channel）上已经开始了新一轮 → 这一轮就此收手。
      if (batchRuns.get(channel) !== run) return;
      const limit = isFirst ? Math.max(1, Number(firstBatchSize) || batchSize) : batchSize;
      const end = Math.min(index + limit, list.length);
      for (; index < end; index += 1) renderOne(list[index], index);
      if (isFirst) {
        isFirst = false;
        if (onFirstBatch && index > 0 && index < list.length) onFirstBatch();
      }
      if (index < list.length) {
        // 把主线程还给浏览器：它要把这一批画出来，也要回应老师点的东西。
        wait(step);
        return;
      }
      if (onDone) onDone();
    };
    step();
  }

  const ANCHOR_TRIM_PUNCT = /[。．.：:；;，,！？!?\s]+$/;
  const ANCHOR_FOLLOW_PUNCT = /^[。．.：:；;！？!?）)】」』"']/;
  const ANCHOR_WS = /[ \t\u3000]/g;

  function protectedStemSpans(source) {
    const spans = Array.from(source.matchAll(EXPLICIT_MATH), (m) => [m.index, m.index + m[0].length]);
    if (source.includes("|") || /<table/i.test(source)) {
      for (const table of findTables(source)) spans.push([table.start, table.end]);
    }
    return spans;
  }

  function insideProtectedSpan(pos, spans) {
    return spans.some(([start, end]) => start < pos && pos < end);
  }

  function matchStemAnchorEnd(source, anchor, spans) {
    const needle = String(anchor ?? "").trim();
    if (!needle || !source) return null;
    let end = null;
    const first = source.indexOf(needle);
    if (first >= 0) {
      if (source.indexOf(needle, first + 1) >= 0) return null;
      end = first + needle.length;
    } else {
      const normNeedle = needle.replace(ANCHOR_TRIM_PUNCT, "").replace(ANCHOR_WS, "");
      if (normNeedle.length < 4) return null;
      const normChars = [];
      const rawIndices = [];
      for (let i = 0; i < source.length; i += 1) {
        const ch = source[i];
        if (ch === " " || ch === "\t" || ch === "\u3000") continue;
        normChars.push(ch);
        rawIndices.push(i);
      }
      const normSource = normChars.join("");
      const hit = normSource.indexOf(normNeedle);
      if (hit < 0 || normSource.indexOf(normNeedle, hit + 1) >= 0) return null;
      end = rawIndices[hit + normNeedle.length - 1] + 1;
      while (end < source.length && ANCHOR_FOLLOW_PUNCT.test(source.slice(end))) {
        if (insideProtectedSpan(end, spans)) break;
        end += 1;
      }
    }
    if (end === null || end <= 0 || end > source.length) return null;
    if (insideProtectedSpan(end, spans)) return null;
    return end;
  }

  function resolveStemFigureAnchors(stem, stemFigures) {
    const source = String(stem ?? "");
    const figures = Array.isArray(stemFigures) ? stemFigures : [];
    if (!source || !figures.length) return [{ start: 0, end: source.length, figures }];
    const spans = protectedStemSpans(source);
    const byCut = new Map();
    const nextStarts = new Map();
    const trailing = [];
    for (const figure of figures) {
      const anchor = figure && typeof figure.anchor === "string" ? figure.anchor.trim() : "";
      const host = figure && figure.anchor_host === "analysis" ? "analysis" : "stem";
      if (!anchor || host === "analysis") { trailing.push(figure); continue; }
      const cut = matchStemAnchorEnd(source, anchor, spans);
      if (cut === null) { trailing.push(figure); continue; }
      let cursor = cut;
      while (cursor < source.length && (source[cursor] === " " || source[cursor] === "\t")) cursor += 1;
      while (cursor < source.length && (source[cursor] === "\r" || source[cursor] === "\n")) {
        cursor += 1;
        while (cursor < source.length && (source[cursor] === " " || source[cursor] === "\t")) cursor += 1;
      }
      if (!source.slice(cursor).trim()) { trailing.push(figure); continue; }
      if (!byCut.has(cut)) byCut.set(cut, []);
      byCut.get(cut).push(figure);
      nextStarts.set(cut, cursor);
    }
    if (!byCut.size) return [{ start: 0, end: source.length, figures }];
    const cuts = [...byCut.keys()].sort((a, b) => a - b);
    const chunks = [];
    let cursor = 0;
    for (const cut of cuts) {
      if (cut < cursor) { trailing.push(...byCut.get(cut)); continue; }
      chunks.push({ start: cursor, end: cut, figures: byCut.get(cut) });
      cursor = nextStarts.get(cut);
    }
    chunks.push({ start: cursor, end: source.length, figures: trailing });
    return chunks;
  }

  /*
   * 「第 N 段后」下拉框里给老师看的段落摘要。题干里有 LaTeX 和 Markdown 表格，直接截原文会出现
   * `x \le 100$ | $m$ |` 这样的源码，老师看不懂；这里转成接近纸面的文字：
   * 常见符号换成 ≤ ≥ π 等，去掉 $ 与花括号，整张表格只显示「〔表格 N 行〕」。
   * 只影响显示，定位用的 anchor 仍是原文片段。
   */
  const READABLE_LATEX_SYMBOLS = {
    le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", times: "×", cdot: "·", div: "÷", pm: "±",
    pi: "π", alpha: "α", beta: "β", gamma: "γ", theta: "θ", lambda: "λ", omega: "ω", infty: "∞",
    in: "∈", cup: "∪", cap: "∩", to: "→", angle: "∠", perp: "⊥", parallel: "∥", triangle: "△", circ: "°",
    ldots: "…", cdots: "…", dots: "…"
  };

  function readableStemPreview(raw) {
    const text = String(raw ?? "").trim();
    if (/^\|/.test(text) && /\|$/.test(text)) {
      const rows = text.split(/\r?\n/).map((line) => line.trim())
        .filter((line) => /^\|/.test(line) && !/^\|[\s:|-]+\|?$/.test(line)).length;
      return rows ? `〔表格 ${rows} 行〕` : "〔表格〕";
    }
    return text
      .replace(/\s+/g, " ")
      .replace(/\\(?:left|right)(?![a-zA-Z])/g, "")
      .replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)")
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, "√($1)")
      .replace(/\\(?:text|mathrm|mathbf)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\\([a-zA-Z]+)/g, (_, name) => (Object.hasOwn(READABLE_LATEX_SYMBOLS, name) ? READABLE_LATEX_SYMBOLS[name] : name))
      .replace(/\\[()[\]]/g, "")
      .replace(/\\[,;:! ]/g, " ")
      .replace(/[${}]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* 列出题干中可供插图的段落边界（供「配图」和「修改题目」的位置下拉框使用）。 */
  function stemParagraphAnchors(stem) {
    const source = String(stem ?? "");
    if (!source.trim()) return [];
    const spans = protectedStemSpans(source);
    const blocks = [];
    let start = 0;
    for (let i = 0; i <= source.length; i += 1) {
      const atEnd = i === source.length;
      const isBreak = !atEnd && source[i] === "\n" && !insideProtectedSpan(i, spans);
      if (!atEnd && !isBreak) continue;
      let end = i;
      if (end > start && source[end - 1] === "\r") end -= 1;
      if (source.slice(start, end).trim()) blocks.push({ start, end });
      start = i + 1;
    }
    if (blocks.length < 2) return [];
    const options = [];
    // 最后一段后面就是「题干末尾」，不再重复列出。
    for (let index = 0; index < blocks.length - 1; index += 1) {
      const { start: bStart, end: bEnd } = blocks[index];
      const text = source.slice(bStart, bEnd).trimEnd();
      if (!text.trim()) continue;
      const actualEnd = bStart + text.length;
      let chosen = "";
      for (const width of [18, 28, 44, 80, text.length]) {
        const piece = text.slice(Math.max(0, text.length - width)).trim();
        if (piece.length < 2 || piece.length > 120) continue;
        if (matchStemAnchorEnd(source, piece, spans) === actualEnd) {
          chosen = piece;
          break;
        }
      }
      if (!chosen) continue;
      const clean = readableStemPreview(text) || text.replace(/\s+/g, " ").trim();
      const preview = clean.length > 18 ? `…${clean.slice(-18)}` : clean;
      options.push({ index, anchor: chosen, preview, cut: actualEnd });
    }
    return options;
  }

  const FIGURE_LAYOUTS = new Set(["auto", "block", "left", "right"]);
  const FIGURE_ALIGNS = new Set(["left", "center", "right"]);

  function normalizedFigureWidthMm(figure) {
    const raw = figure && figure.width_mm;
    if (raw === null || raw === undefined || raw === "") return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 5 || n > 178) return null;
    return Math.round(n * 10) / 10;
  }

  function normalizedFigureAlign(figure) {
    const raw = figure && typeof figure.align === "string" ? figure.align.trim() : "";
    return FIGURE_ALIGNS.has(raw) ? raw : "";
  }

  function applyFigureLayoutOverrides(figures, override) {
    if (!Array.isArray(figures) || !override || typeof override !== "object") return figures;
    const hasAnchor = typeof override.anchor === "string";
    const hasSameRow = typeof override.same_row === "boolean";
    const hasLayout = typeof override.layout === "string" && FIGURE_LAYOUTS.has(override.layout);
    const rawItems = override.items && typeof override.items === "object" ? override.items : null;
    const hasItems = Boolean(rawItems && Object.keys(rawItems).length);
    const rawWidths = override.width && typeof override.width === "object" ? override.width : null;
    const hasWidths = Boolean(rawWidths && Object.keys(rawWidths).length);
    if (!hasAnchor && !hasSameRow && !hasLayout && !hasItems && !hasWidths) return figures;
    const stemCount = figures.filter((fig) => fig && fig.slot === "stem").length;
    const anchorVal = hasAnchor ? override.anchor.trim() : "";
    // NOTE: 「同行一行」要求多张图真的挨在一起。题干按段落锚点分块渲染时，挂在不同段落后的图
    // 即使 row_group 相同也会被拆进不同块、排成上下两行。所以老师没有显式指定插入位置时，
    // 统一跟随第一张题干图的位置（它没有锚点就都放题干末尾）。
    let groupAnchor = "";
    if (hasSameRow && override.same_row && stemCount >= 2 && !hasAnchor) {
      const first = figures.find((fig) => fig && fig.slot === "stem");
      const firstAnchor = first && typeof first.anchor === "string" ? first.anchor.trim() : "";
      groupAnchor = first && first.anchor_host !== "analysis" ? firstAnchor : "";
    }
    const unifyAnchor = hasSameRow && override.same_row && stemCount >= 2 && !hasAnchor;
    const stemEntries = [];
    let stemOrd = 0;
    const out = figures.map((fig) => {
      if (!fig || fig.slot !== "stem") return fig;
      const next = { ...fig };
      if (hasAnchor) {
        if (anchorVal) {
          next.anchor = anchorVal;
          next.anchor_host = "stem";
        } else {
          delete next.anchor;
          delete next.anchor_host;
        }
      }
      if (hasLayout) {
        next.layout = override.layout;
        if (override.layout === "left" || override.layout === "right") {
          delete next.row_group;
          delete next.align;
        }
      }
      if (hasSameRow) {
        if (override.same_row && stemCount >= 2) {
          next.row_group = "paper_r1";
          if (next.layout === "left" || next.layout === "right") next.layout = "block";
          if (unifyAnchor) {
            if (groupAnchor) {
              next.anchor = groupAnchor;
              next.anchor_host = "stem";
            } else {
              delete next.anchor;
              delete next.anchor_host;
            }
          }
        } else {
          delete next.row_group;
        }
      }
      // NOTE: 逐图覆写（按题干图稳定序号 0, 1, 2...）与 backend/core/library.py 严格同口径。
      const itemOv = rawItems ? (rawItems[stemOrd] ?? rawItems[String(stemOrd)]) : null;
      if (itemOv && typeof itemOv === "object") {
        if (typeof itemOv.anchor === "string") {
          const itemAnchor = itemOv.anchor.trim();
          if (itemAnchor) {
            next.anchor = itemAnchor;
            next.anchor_host = "stem";
          } else {
            delete next.anchor;
            delete next.anchor_host;
          }
        }
        if (typeof itemOv.layout === "string" && FIGURE_LAYOUTS.has(itemOv.layout)) {
          next.layout = itemOv.layout;
          if (itemOv.layout === "left" || itemOv.layout === "right") {
            delete next.row_group;
            delete next.align;
          }
        }
        if (typeof itemOv.align === "string") {
          const itemAlign = itemOv.align.trim();
          if (FIGURE_ALIGNS.has(itemAlign) && next.layout !== "left" && next.layout !== "right") {
            next.align = itemAlign;
          } else if (itemAlign === "") {
            delete next.align;
          }
        }
        if (itemOv.width_mm !== undefined && itemOv.width_mm !== null && itemOv.width_mm !== "") {
          const mm = normalizedFigureWidthMm({ width_mm: itemOv.width_mm });
          if (mm !== null) next.width_mm = mm;
        }
      }
      stemEntries.push(next);
      stemOrd += 1;
      return next;
    });
    if (hasWidths && stemEntries.length) {
      const floats = stemEntries.filter((f) => (f.layout === "left" || f.layout === "right") && !(typeof f.row_group === "string" && f.row_group.trim()));
      const floatSet = new Set(floats);
      const ordered = [...floats, ...stemEntries.filter((f) => !floatSet.has(f))];
      ordered.forEach((figEntry, idx) => {
        const val = rawWidths[idx] ?? rawWidths[String(idx)];
        if (val !== undefined && val !== null && val !== "") {
          const mm = normalizedFigureWidthMm({ width_mm: val });
          if (mm !== null) figEntry.width_mm = mm;
        }
      });
    }
    return out;
  }

  function figureBboxMetrics(figure) {
    const bbox = figure && Array.isArray(figure.bbox) && figure.bbox.length === 4 ? figure.bbox : null;
    if (!bbox) return null;
    const w = Number(bbox[2]) - Number(bbox[0]);
    const h = Number(bbox[3]) - Number(bbox[1]);
    return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h, ratio: w / h } : null;
  }

  function computeStemRowFit(figures, { colWidthMm = 178, gapPx = 14, naturalWidthsPx = null } = {}) {
    if (!Array.isArray(figures) || figures.length < 2) return true;
    // 任一张显式声明「整行独占」(block) 时强制竖排，绝不因缩图意外回流成一行。
    if (figures.some((fig) => fig && fig.layout === "block")) return false;
    const paperWidthMm = Math.max(40, Number(colWidthMm) || 178);
    const gapMm = (Number(gapPx) || 14) * 25.4 / 96;
    const defaultCapMm = 320 * 25.4 / 96;
    let totalMm = 0;
    figures.forEach((fig, idx) => {
      const customMm = normalizedFigureWidthMm(fig);
      let effMm = defaultCapMm;
      if (customMm !== null) {
        effMm = Math.min(paperWidthMm, customMm);
      } else {
        const natW = Array.isArray(naturalWidthsPx) ? Number(naturalWidthsPx[idx]) : 0;
        if (Number.isFinite(natW) && natW > 0) {
          effMm = Math.min(natW, 320) * 25.4 / 96;
        }
      }
      totalMm += effMm;
    });
    totalMm += gapMm * Math.max(0, figures.length - 1);
    return totalMm <= paperWidthMm * 0.96;
  }

  function updateRowGroupGeometry(groupEl) {
    if (!groupEl || !groupEl.children) return;
    const frames = Array.from(groupEl.children).filter((child) => child.classList?.contains("qb-figure"));
    if (frames.length < 2) return;
    const MM = 96 / 25.4;
    // inferred 与显式 row_group 共用同一套权重规则：用户显式 width_mm 优先，其次按 150dpi 纸面宽换算。
    const weights = frames.map((frame) => {
      const mm = Number(frame.dataset?.widthMm);
      if (Number.isFinite(mm) && mm > 0) return mm;
      const img = frame.querySelector?.("img");
      if (img && img.naturalWidth > 0) return Math.min((img.naturalWidth * 25.4) / 150, 178);
      const w = Number(frame.dataset?.figWeight);
      return Number.isFinite(w) && w > 0 ? w : 1;
    });
    if (groupEl.style) {
      groupEl.style.gridTemplateColumns = weights.map((w) => `minmax(0, ${w.toFixed(2)}fr)`).join(" ");
    }
    const gap = 12;
    const hasCustomMm = frames.some((frame) => {
      const mm = Number(frame.dataset?.widthMm);
      return Number.isFinite(mm) && mm > 0;
    });
    if (hasCustomMm) {
      const rowPx = frames.reduce((sum, frame, idx) => {
        const mm = Number(frame.dataset?.widthMm);
        if (Number.isFinite(mm) && mm > 0) return sum + mm * MM;
        return sum + weights[idx] * MM;
      }, 0) + Math.max(0, frames.length - 1) * gap;
      if (groupEl.style && Number.isFinite(rowPx) && rowPx > 0) {
        groupEl.style.setProperty("--row-max-w", `${Math.round(rowPx)}px`);
      }
      return;
    }
    const imgs = frames.map((frame) => frame.querySelector?.("img"));
    if (imgs.every((img) => img && img.naturalWidth > 0 && img.naturalHeight > 0)) {
      const maxH = Math.max(...imgs.map((img) => img.naturalHeight));
      const capH = 220;
      const scale = Math.min(1, capH / maxH);
      const naturalRowPx = imgs.reduce((sum, img) => sum + img.naturalWidth * scale, 0) + Math.max(0, imgs.length - 1) * gap;
      if (groupEl.style && Number.isFinite(naturalRowPx) && naturalRowPx > 0) {
        groupEl.style.setProperty("--row-max-w", `${Math.round(naturalRowPx)}px`);
      }
    }
  }

  function figureElement(figure, resolveUrl, action, ordinal, onImageLoad, figIndex) {
    const frame = document.createElement("figure");
    frame.className = "qb-figure";
    if (Number.isInteger(figIndex) && frame.dataset) frame.dataset.figIndex = String(figIndex);
    if (frame.dataset) {
      frame.dataset.figSlot = String(figure.slot || "stem");
      if (typeof figure.layout === "string" && FIGURE_LAYOUTS.has(figure.layout)) {
        frame.dataset.figLayout = figure.layout;
      }
    }
    const customWidthMm = normalizedFigureWidthMm(figure);
    if (customWidthMm !== null) {
      frame.classList.add("has-custom-width");
      if (frame.dataset) frame.dataset.widthMm = String(customWidthMm);
      if (frame.style?.setProperty) frame.style.setProperty("--fig-width-mm", `${customWidthMm}mm`);
    }
    const customAlign = figure.slot === "stem" ? normalizedFigureAlign(figure) : "";
    if (customAlign && frame.dataset) frame.dataset.figAlign = customAlign;
    const metrics = figureBboxMetrics(figure);
    if (metrics) {
      if (frame.dataset) frame.dataset.figWeight = String(Math.round(metrics.w * 10) / 10);
      if (metrics.ratio >= 2.2) frame.setAttribute("data-wide-figure", "1");
    }
    if (figure && typeof figure.row_group === "string" && figure.row_group.trim()) {
      frame.setAttribute("data-row-group", figure.row_group.trim());
    }
    // 这个函数不在 renderQuestion / answerRows 里，那两处的 make 是局部变量，
    // 这里够不着 —— 自己建，别拿一个取不到的名字。文档也从 frame 上拿，
    // 跟 renderQuestion 用 container.ownerDocument 是一个道理。
    const note = () => {
      const text = frame.ownerDocument.createElement("p");
      text.className = "qb-image-error";
      // 1.26.18：说清是哪一张。一道题缺了两张配图时，原来会连着出现两句一模一样
      // 的话，看着像同一句话重复了两遍。
      const which = figure.slot === "stem"
        ? (ordinal > 1 ? `第 ${ordinal} 张题干配图` : "题干配图")
        : `选项 ${figure.slot} 的配图`;
      text.textContent = `这道题的${which}没在原卷目录里。题面和答案不受影响；`
        + "点「查看出处」可以回到原卷核对，或重新切一次这道题的图。";
      return text;
    };
    // 后端已经核对过文件在不在：标了 missing 就不再发那个必然 404 的请求。
    if (figure.missing) {
      frame.classList.add("qb-figure-missing");
      frame.append(note());
      return frame;
    }
    const image = document.createElement("img");
    image.loading = "lazy";
    image.alt = figure.slot === "stem" ? "题干配图" : `选项 ${figure.slot} 配图`;
    image.src = resolveUrl ? resolveUrl(figure) : figure.url;
    if (customWidthMm !== null && image.dataset) {
      image.dataset.figureWidth = String(customWidthMm);
    }
    image.addEventListener("load", () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0 && image.naturalWidth / image.naturalHeight >= 2.2) {
        frame.setAttribute("data-wide-figure", "1");
      }
      if (typeof onImageLoad === "function") onImageLoad();
    }, { once: true });
    // 文件在列表里存在、真正取的时候又没了（比如刚被清理掉）：同样照实说，
    // 别只留一张裂图 —— 看上去像题目本身坏了，其实题面和答案都还在。
    image.addEventListener("error", () => {
      if (frame.querySelector(".qb-image-error")) return;
      image.remove();
      frame.prepend(note());
    }, { once: true });
    frame.append(image);
    const captionText = typeof figure.caption === "string" ? figure.caption.trim() : "";
    if (captionText) {
      const caption = frame.ownerDocument.createElement("figcaption");
      caption.className = "qb-figure-caption";
      caption.textContent = captionText;
      frame.append(caption);
    }
    // The review page can offer an action under a figure (turn a table crop into text).
    const extra = typeof action === "function" ? action(figure) : null;
    if (extra) {
      const caption = document.createElement("figcaption");
      caption.className = "qb-figure-action";
      caption.append(extra);
      frame.append(caption);
    }
    return frame;
  }

  function stemFigureBox(figure) {
    const raw = figure && Array.isArray(figure.bbox) && figure.bbox.length === 4 ? figure.bbox : null;
    if (!raw) return null;
    const box = raw.map(Number);
    if (!box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1]) return null;
    return {
      x0: box[0], y0: box[1], x1: box[2], y1: box[3],
      page: Number.isInteger(figure.page_idx) ? figure.page_idx : 0,
    };
  }

  function sameFigureRow(a, b) {
    const overlap = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    const shorter = Math.max(1, Math.min(a.y1 - a.y0, b.y1 - b.y0));
    if (overlap / shorter >= 0.4) return true;
    return Math.abs((a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2) <= 0.35 * shorter;
  }

  /*
   * Older cards can have several stem figures without `row_group` metadata.
   * Their source bboxes still say where they sat on the page; use those rows
   * so a 2x2 original stays 2x2 instead of wrapping 3+1 in the card.
   *
   * Only complete rows (two or more figures) are returned.  A lone row would
   * otherwise be stretched by the row-group width.  When the card has no
   * usable boxes, four captioned subfigures fall back to the conventional 2x2.
   */
  function inferFigureRows(figures) {
    if (!Array.isArray(figures) || figures.length < 2) return null;
    if (figures.some((figure) => figure && typeof figure.row_group === "string" && figure.row_group.trim())) {
      return null;
    }
    const entries = figures.map((figure) => {
      const box = stemFigureBox(figure);
      return box ? { figure, box } : null;
    });
    if (entries.every(Boolean)) {
      const byPage = new Map();
      entries.forEach((entry) => {
        if (!byPage.has(entry.box.page)) byPage.set(entry.box.page, []);
        byPage.get(entry.box.page).push(entry);
      });
      const rows = [];
      [...byPage.keys()].sort((a, b) => a - b).forEach((page) => {
        const ordered = [...byPage.get(page)].sort(
          (a, b) => (a.box.y0 + a.box.y1) - (b.box.y0 + b.box.y1) || a.box.x0 - b.box.x0
        );
        const pageRows = [];
        ordered.forEach((entry) => {
          const row = pageRows.find((candidate) => candidate.some((other) => sameFigureRow(entry.box, other.box)));
          if (row) row.push(entry);
          else pageRows.push([entry]);
        });
        pageRows.forEach((row) => {
          row.sort((a, b) => a.box.x0 - b.box.x0);
          rows.push(row.map((entry) => entry.figure));
        });
      });
      if (rows.length && rows.every((row) => row.length >= 2)) return rows;
    }
    const captioned = figures.length === 4
      && figures.every((figure) => typeof figure.caption === "string" && figure.caption.trim());
    if (captioned) return [figures.slice(0, 2), figures.slice(2)];
    return null;
  }

  function appendStemFigureRow(doc, parent, figures, opts, startOrdinal, indexOfFigure) {
    if (!figures.length) return startOrdinal;
    const row = doc.createElement("div");
    row.className = "qb-figures";
    const rowAlign = figures.map(normalizedFigureAlign).find(Boolean) || "";
    if (rowAlign) row.setAttribute("data-fig-align", rowAlign);
    const getIdx = typeof indexOfFigure === "function" ? indexOfFigure : () => undefined;
    let ordinal = startOrdinal;
    const inferredRows = inferFigureRows(figures);
    if (inferredRows) {
      inferredRows.forEach((slice, rowIndex) => {
        const groupEl = doc.createElement("div");
        const hasCaptions = slice.some((fig) => typeof fig.caption === "string" && fig.caption.trim());
        groupEl.className = hasCaptions ? "qb-figure-row-group has-captions" : "qb-figure-row-group";
        if (groupEl.dataset) groupEl.dataset.inferred = "1";
        groupEl.setAttribute("data-row-group", `inferred-${rowIndex + 1}`);
        groupEl.setAttribute("data-count", String(slice.length));
        groupEl.setAttribute("data-inferred", "1");
        row.classList.add("has-row-group");
        const onLoad = () => updateRowGroupGeometry(groupEl);
        slice.forEach((figure) => {
          groupEl.append(figureElement(figure, opts.resolveUrl, opts.figureAction, ordinal, onLoad, getIdx(figure)));
          ordinal += 1;
        });
        updateRowGroupGeometry(groupEl);
        row.append(groupEl);
      });
      parent.append(row);
      return ordinal;
    }
    let index = 0;
    let hasRowGroup = false;
    const looseFigures = [];
    const looseFrames = [];
    const syncLooseRowFit = () => {
      if (hasRowGroup || looseFigures.length < 2) return;
      const natWidths = looseFrames.map((fr) => {
        const img = fr?.querySelector?.("img");
        return img && img.naturalWidth > 0 ? img.naturalWidth : 0;
      });
      const fits = computeStemRowFit(looseFigures, {
        colWidthMm: Number(opts?.colWidthMm) || 178,
        gapPx: 14,
        naturalWidthsPx: natWidths,
      });
      if (row.dataset) row.dataset.rowFit = fits ? "1" : "0";
      row.setAttribute?.("data-row-fit", fits ? "1" : "0");
    };
    while (index < figures.length) {
      const tag = figures[index] && typeof figures[index].row_group === "string" ? figures[index].row_group.trim() : "";
      let end = index + 1;
      if (tag) {
        while (end < figures.length && typeof figures[end]?.row_group === "string" && figures[end].row_group.trim() === tag) {
          end += 1;
        }
      }
      if (tag && end - index >= 2) {
        const slice = figures.slice(index, end);
        const groupEl = doc.createElement("div");
        const hasCaptions = slice.some((fig) => typeof fig.caption === "string" && fig.caption.trim());
        groupEl.className = hasCaptions ? "qb-figure-row-group has-captions" : "qb-figure-row-group";
        groupEl.setAttribute("data-row-group", tag);
        groupEl.setAttribute("data-count", String(slice.length));
        row.classList.add("has-row-group");
        hasRowGroup = true;
        const onLoad = () => updateRowGroupGeometry(groupEl);
        slice.forEach((figure) => {
          groupEl.append(figureElement(figure, opts.resolveUrl, opts.figureAction, ordinal, onLoad, getIdx(figure)));
          ordinal += 1;
        });
        updateRowGroupGeometry(groupEl);
        row.append(groupEl);
        index = end;
      } else {
        const fig = figures[index];
        const frame = figureElement(fig, opts.resolveUrl, opts.figureAction, ordinal, syncLooseRowFit, getIdx(fig));
        looseFigures.push(fig);
        looseFrames.push(frame);
        row.append(frame);
        ordinal += 1;
        index += 1;
      }
    }
    syncLooseRowFit();
    parent.append(row);
    return ordinal;
  }

  /*
   * 编辑预览 / 题库展示 / 打印预览 / Word 导出共用的唯一配图尺寸与环绕纯函数。
   * 环绕降级阈值始终按目标纸面栏宽（columnWidthMm，默认 A4 178mm）计算，
   * 避免编辑面板宽度与题库卡片栏宽不同导致同一道题两侧排法分叉。
   */
  function computeFigureLayout({
    naturalW = 0,
    naturalH = 0,
    widthMm = null,
    columnWidthMm = 178,
    layout = "auto",
    hasAnchor = false,
    hasRowGroup = false,
    stemLength = 0,
    mode = "display",
  } = {}) {
    const MM = 96 / 25.4;
    const colMm = Math.max(40, Number(columnWidthMm) || 178);
    const bodyMm = 178;
    const maxPageH = 210;
    // 未指定毫米数的配图：150dpi 自然尺寸之外，再受题库卡片显示宽度
    // 上限（max-width 300px）约束，避免高清清稿图铺满整栏；只限宽不限高。
    const cardMaxW = 300;
    const chosenMm = widthMm != null && Number.isFinite(Number(widthMm)) && Number(widthMm) >= 5
      ? Math.min(178, Math.max(5, Math.round(Number(widthMm) * 10) / 10))
      : null;

    let displayWidthMm = chosenMm;
    let displayHeightMm = null;
    if (naturalW > 0 && naturalH > 0) {
      const natScale = chosenMm !== null
        ? (chosenMm * MM) / naturalW
        : Math.min(96 / 150, cardMaxW / naturalW);
      const clampedScale = Math.min(
        natScale,
        (bodyMm * MM) / naturalW,
        (colMm * MM) / naturalW,
        (maxPageH * MM) / naturalH
      );
      displayWidthMm = Math.round(((naturalW * clampedScale) / MM) * 100) / 100;
      displayHeightMm = Math.round(((naturalH * clampedScale) / MM) * 100) / 100;
    } else if (chosenMm !== null) {
      displayWidthMm = Math.min(chosenMm, colMm);
    }

    const maxWrapWidthMm = Math.min(colMm * 0.58, Math.max(0, colMm - 40));
    const maxWrapHeightMm = 140;
    const wantsLeft = layout === "left" || layout === "float-left";
    const wantsRight = layout === "right" || layout === "float";
    const wantsAutoFloat = layout === "auto" && mode !== "print" && !hasAnchor && stemLength >= 120;

    let wrapMode = "block";
    if (!hasRowGroup && (wantsLeft || wantsRight || wantsAutoFloat)) {
      const tooWide = displayWidthMm !== null && displayWidthMm > maxWrapWidthMm + 0.15;
      const tooTall = displayHeightMm !== null && displayHeightMm > maxWrapHeightMm + 0.15;
      const tooShort = mode === "print" && stemLength < 10;
      if (!tooWide && !tooTall && !tooShort && maxWrapWidthMm >= 20) {
        wrapMode = wantsLeft ? "left" : "right";
      }
    }

    return {
      widthMm: displayWidthMm,
      heightMm: displayHeightMm,
      displayWidthPx: displayWidthMm !== null ? Math.round(displayWidthMm * MM * 100) / 100 : null,
      displayHeightPx: displayHeightMm !== null ? Math.round(displayHeightMm * MM * 100) / 100 : null,
      wrapMode,
      maxWrapWidthMm: Math.round(maxWrapWidthMm * 100) / 100,
    };
  }

  const TYPE_NAMES = {
    single_choice: "单选题", multiple_choice: "多选题", fill_blank: "填空题", true_false: "判断题", free_response: "解答题",
    short_answer: "解答题", unknown: "题型待核对"
  };

  /*
   * 渲染完整题面。content: {number, question_type, stem, options, answer, analysis, figures}
   * opts: {showNumber, number, resolveUrl, showAnswer: "none"|"collapsed"|"open", literal}
   */
  function renderQuestion(container, content, opts = {}) {
    const doc = container.ownerDocument || document;
    const make = (tag, className, text) => {
      const element = doc.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const view = opts.literal ? renderLiteral : renderTypeset;
    // 解析配图：调用方显式给了就用它；没给时退回题目数据自带的（审核页 API 的 solution_figures）。
    const solutionFigures = Array.isArray(opts.solutionFigures)
      ? opts.solutionFigures
      : (Array.isArray(content.solution_figures) ? content.solution_figures : []);
    container.replaceChildren();
    container.classList.add("qb-question");
    const sourceImage = content.body_mode === "source_image";
    container.classList.toggle("qb-source-image", sourceImage);
    if (sourceImage) {
      if (opts.showNumber !== false) {
        const heading = make("div", "qb-stem");
        const label = opts.number ?? content.number;
        // 教材「做一做」「随堂练习」里的题纸面上没有印刷题号，后端给 null。
        // 印一个「?.」和印「第 0 题」一样是纸面上不存在的话，宁可不印。
        if (label !== null && label !== undefined && label !== "") {
          const text = opts.numberSuffix !== undefined
            ? `${label}${opts.numberSuffix}`
            : (String(label).includes(".") ? String(label) : `${label}.`);
          heading.append(make("span", "qb-number", text));
        }
        container.append(heading);
      }
      const pieces = Array.isArray(content.question_images) ? content.question_images : [];
      const row = make("div", "qb-question-images");
      // The server's order is the saved, possibly cross-page reading order.
      // Do not sort by page or repeat figures/options already in these crops.
      pieces.forEach((piece, index) => {
        const frame = make("figure", "qb-question-image");
        const image = make("img");
        image.loading = opts.imageLoading || "lazy";
        image.alt = `原图题第 ${index + 1} 段${Number.isInteger(piece.page_idx) ? ` · 原卷第 ${piece.page_idx + 1} 页` : ""}`;
        image.src = opts.resolveQuestionImageUrl ? opts.resolveQuestionImageUrl(piece, index) : piece.url;
        if (piece.width > 0 && piece.height > 0) {
          image.width = piece.width;
          image.height = piece.height;
        }
        image.addEventListener("error", () => {
          if (!frame.querySelector(".qb-image-error")) frame.append(make("p", "qb-image-error", "原图未能加载，请重新打开原卷核对。"));
        });
        frame.append(image);
        row.append(frame);
      });
      if (!pieces.length) row.append(make("p", "qb-image-error", "原图范围尚未生成，请调整范围后保存。"));
      container.append(row);
      const answerMode = opts.showAnswer || "collapsed";
      if (answerMode !== "none" && (String(content.answer ?? "").trim() || String(content.analysis ?? "").trim() || solutionFigures.length || opts.showEmptyAnswer)) {
        const answer = make("details", "qb-answer");
        if (answerMode === "open") answer.open = true;
        answer.append(make("summary", "", opts.answerSummary || "答案与解析"), ...answerRows(doc, content, {
          literal: opts.literal,
          trackSource: opts.trackSource,
          solutionFigures,
          resolveSolutionUrl: opts.resolveSolutionUrl
        }));
        container.append(answer);
      }
      return container;
    }
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const figureIndexMap = new Map();
    figures.forEach((fig, idx) => { if (fig && typeof fig === "object") figureIndexMap.set(fig, idx); });
    const indexOfFigure = (fig) => (figureIndexMap.has(fig) ? figureIndexMap.get(fig) : undefined);
    // 行内公式图：题干/选项里出现对应的【公式N】时，占位换回原图，这张图就不再当
    // 块级配图在题后重复出现；占位被删掉的图仍按普通配图显示，不会凭空消失。
    const inlineFormulas = opts.literal ? new Map() : inlineFormulaMapFrom(figures, opts.resolveUrl);
    const inlineFormulaFigures = new Set(
      [...inlineFormulaSeqsIn([content.stem, ...Object.values(content.options || {})], inlineFormulas)]
        .map((seq) => inlineFormulas.get(seq))
    );
    const blockFigures = figures.filter((figure) => !inlineFormulaFigures.has(figure));
    const stemFigures = blockFigures.filter((figure) => figure.slot === "stem");
    const floatMode = opts.floatStemFigures;
    // 题干配图的右上/左上环绕：图放在题号之后、题干正文之前，正文自己绕过去。
    // floatStemFigures === false：纸面全部整行（向后兼容旧调用）；
    // floatStemFigures === "explicit"：纸面仅对显式设为 left/right 的单图启用环绕（auto 仍整行，不改老卷）。
    const stemTextLength = String(content.stem || "").trim().length;
    const isEligibleFloat = (figure) => {
      if (floatMode === false) return false;
      const hasRowGroup = typeof figure.row_group === "string" && figure.row_group.trim();
      if (hasRowGroup) return false;
      if (figure.layout === "right" || figure.layout === "left") {
        const colMm = Number(opts.columnWidthMm) > 0 ? Number(opts.columnWidthMm) : 178;
        const computed = computeFigureLayout({
          widthMm: normalizedFigureWidthMm(figure),
          columnWidthMm: colMm,
          layout: figure.layout,
          hasAnchor: false,
          hasRowGroup: false,
          stemLength: stemTextLength,
          mode: floatMode === "explicit" ? "print" : "display",
        });
        return computed.wrapMode === "left" || computed.wrapMode === "right";
      }
      if (floatMode === "explicit") return false;
      // 自动：题干够长（至少三四行）且图未锚定段间/未入同行组时，才浮到右上。
      const hasAnchor = typeof figure.anchor === "string" && figure.anchor.trim() && figure.anchor_host !== "analysis";
      return figure.layout === "auto" && !hasAnchor && stemTextLength >= 120;
    };
    const stemFloats = stemFigures.filter(isEligibleFloat);
    const topFloats = [];
    const anchoredFloats = [];
    stemFloats.forEach((figure) => {
      const hasAnchor = typeof figure.anchor === "string" && figure.anchor.trim() && figure.anchor_host !== "analysis";
      if (hasAnchor && !opts.literal) anchoredFloats.push(figure);
      else topFloats.push(figure);
    });
    const stemRest = stemFigures.filter((figure) => !stemFloats.includes(figure));
    const rawStem = String(content.stem ?? "");
    const marks = opts.marks || {};
    const stemMarks = marks.stem || [];
    const anchorPool = [...stemRest, ...anchoredFloats];
    const rawChunks = opts.literal
      ? [{ start: 0, end: rawStem.length, figures: stemRest }]
      : resolveStemFigureAnchors(rawStem, anchorPool);
    // 将带锚点的环绕图挂载到紧随其后的段落块首部，让下一段文字绕图；若已在末尾无后续段，则挂回当前段。
    const floatSet = new Set(anchoredFloats);
    const chunkFloats = rawChunks.map(() => []);
    topFloats.forEach((fig) => chunkFloats[0].push(fig));
    const chunks = rawChunks.map((chunk, idx) => {
      const blockFigs = [];
      (chunk.figures || []).forEach((fig) => {
        if (floatSet.has(fig)) {
          const targetIdx = idx + 1 < rawChunks.length && rawStem.slice(rawChunks[idx + 1].start, rawChunks[idx + 1].end).trim()
            ? idx + 1
            : idx;
          chunkFloats[targetIdx].push(fig);
        } else {
          blockFigs.push(fig);
        }
      });
      return { ...chunk, figures: blockFigs };
    });
    // NOTE: 纸面显式环绕模式（预览 / PDF）与 Word 导出统一按「每段最多 1 张环绕图」收敛，
    // 同段多余的环绕图自动退回该段下方整行，避免多图挤在同一侧导致三端排法分叉。
    if (floatMode === "explicit") {
      chunkFloats.forEach((floats, chunkIdx) => {
        if (floats.length > 1) {
          const extra = floats.splice(1);
          chunks[chunkIdx].figures = [...extra, ...(chunks[chunkIdx].figures || [])];
        }
      });
    }
    let figureOrdinal = 1;
    chunks.forEach((chunk, chunkIndex) => {
      const isFirst = chunkIndex === 0;
      const stem = make("div", isFirst ? "qb-stem" : "qb-stem qb-stem-cont");
      const localFloats = chunkFloats[chunkIndex] || [];
      if (isFirst) {
        const stemNumber = opts.number ?? content.number;
        if (opts.showNumber !== false && stemNumber !== null && stemNumber !== undefined && stemNumber !== "") {
          const numText = opts.numberSuffix !== undefined
            ? `${stemNumber}${opts.numberSuffix}`
            : (String(stemNumber).includes(".") ? String(stemNumber) : `${stemNumber}.`);
          stem.append(make("span", "qb-number", numText));
        }
      }
      if (localFloats.length) {
        if (floatMode === "explicit") stem.classList.add("has-print-float");
        localFloats.forEach((figure) => {
          const element = figureElement(figure, opts.resolveUrl, opts.figureAction, figureOrdinal, null, indexOfFigure(figure));
          figureOrdinal += 1;
          const floatClass = figure.layout === "left" ? "is-float-left" : figure.layout === "right" ? "is-float-right" : `is-float-${figure.layout}`;
          element.classList.add(floatClass);
          if (floatMode === "explicit") element.classList.add("is-print-float");
          if (element.dataset) element.dataset.layout = figure.layout;
          stem.append(element);
        });
      }
      const stemBody = make("span", "qb-stem-body");
      if (opts.trackSource && stemBody.dataset) stemBody.dataset.qbField = "stem";
      const chunkText = rawStem.slice(chunk.start, chunk.end);
      const chunkMarks = stemMarks
        .filter((mark) => mark.end > chunk.start && mark.start < chunk.end)
        .map((mark) => ({
          ...mark,
          start: Math.max(0, mark.start - chunk.start),
          end: Math.min(chunk.end - chunk.start, mark.end - chunk.start),
        }));
      view(stemBody, chunkText, {
        empty: isFirst ? "（题干为空）" : "",
        marks: chunkMarks,
        trackSource: opts.trackSource,
        sourceOffset: chunk.start,
        inlineFormulas,
        resolveFormulaUrl: opts.resolveUrl,
      });
      stem.append(stemBody);
      container.append(stem);
      if (chunk.figures && chunk.figures.length) {
        figureOrdinal = appendStemFigureRow(doc, container, chunk.figures, opts, figureOrdinal, indexOfFigure);
      }
    });
    const options = content.options && typeof content.options === "object" ? content.options : {};
    const reported = content.expected_option_count;
    const expectedCount = ["single_choice", "multiple_choice"].includes(content.question_type)
      && Number.isInteger(reported) && reported >= 1 && reported <= OPTION_KEYS.length ? reported : undefined;
    const hasOptions = OPTION_KEYS.some((key) => String(options[key] ?? "").trim() || figures.some((figure) => figure.slot === key));
    if (hasOptions || expectedCount) {
      const keys = shownOptionKeys(options, figures, expectedCount);
      const columns = optionColumns(options, figures, expectedCount, opts.optionLayout || "auto");
      const list = make("ol", `qb-options cols-${columns}`);
      if (!figures.some((figure) => OPTION_KEYS.includes(figure.slot))) {
        list.dataset.cols = String(columns);
        list.dataset.widest = String(Math.max(0, ...keys.map((key) => displayWidth(options[key] ?? ""))));
      }
      keys.forEach((key, index) => {
        const item = make("li", "qb-option");
        item.append(make("span", "qb-option-label", `${key}.`));
        const body = make("span", "qb-option-body");
        if (opts.trackSource) body.dataset.qbField = key;
        const slotFigures = blockFigures.filter((figure) => figure.slot === key);
        const empty = slotFigures.length ? "" : index < expectedCount ? "（未识读）" : "（空）";
        view(body, options[key], {
          empty,
          marks: marks[key] || [],
          trackSource: opts.trackSource,
          inlineFormulas,
          resolveFormulaUrl: opts.resolveUrl,
        });
        item.append(body);
        slotFigures.forEach((figure) => item.append(figureElement(figure, opts.resolveUrl, opts.figureAction, undefined, null, indexOfFigure(figure))));
        list.append(item);
      });
      container.append(list);
    }
    const mode = opts.showAnswer || "collapsed";
    if (mode !== "none" && (String(content.answer ?? "").trim() || String(content.analysis ?? "").trim() || solutionFigures.length || opts.showEmptyAnswer)) {
      const box = make("details", "qb-answer");
      if (mode === "open") box.open = true;
      box.append(make("summary", "", opts.answerSummary || "答案与解析"), ...answerRows(doc, content, {
        literal: opts.literal,
        trackSource: opts.trackSource,
        solutionFigures,
        resolveSolutionUrl: opts.resolveSolutionUrl
      }));
      container.append(box);
    }
    return container;
  }

  function splitAnalysisParagraphs(source) {
    const text = String(source ?? "");
    const parts = [];
    const pattern = /\n\s*\n/g;
    let cursor = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const chunk = text.slice(cursor, match.index);
      if (chunk.trim()) parts.push({ text: chunk, offset: cursor });
      cursor = match.index + match[0].length;
    }
    const tail = text.slice(cursor);
    if (tail.trim()) parts.push({ text: tail, offset: cursor });
    return parts;
  }

  /* “答案”“解析”两行（题卡、题库的“看答案”共用）。empty：没有时写什么。 */
  function answerRows(doc, content, { literal = false, empty = "原卷未提供", trackSource = false, solutionFigures = [], resolveSolutionUrl } = {}) {
    const make = (tag, className, text) => {
      const element = doc.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const view = literal ? renderLiteral : renderTypeset;
    const allFigs = Array.isArray(solutionFigures) ? solutionFigures.filter((item) => item && (item.url || resolveSolutionUrl)) : [];
    // 解析里的【公式N】同样按行内原图还原；还原过的图不再作为块级解析配图重复列在末尾。
    const inlineFormulas = literal ? new Map() : inlineFormulaMapFrom(allFigs, resolveSolutionUrl);
    const inlineUsed = new Set(
      [...inlineFormulaSeqsIn([content.answer, content.analysis], inlineFormulas)].map((seq) => inlineFormulas.get(seq))
    );
    const blockFigs = allFigs.filter((item) => !inlineUsed.has(item));
    const answerFigs = blockFigs.filter((fig) => fig.position === "answer");
    const figs = blockFigs.filter((fig) => fig.position !== "answer");
    const buildSolFig = (fig, altText = "答案解析配图") => {
      const box = make("figure", "solution-figure qb-solution-figure");
      const image = doc.createElement("img");
      image.src = resolveSolutionUrl ? resolveSolutionUrl(fig) : fig.url;
      image.alt = altText;
      image.loading = "eager";
      const width = Math.max(5, Math.min(178, Number(fig.display_width) || 40));
      image.style.width = `${width}mm`;
      image.style.maxWidth = "100%";
      image.style.height = "auto";
      box.append(image);
      return box;
    };
    const answer = make("div", "qb-answer-row");
    answer.append(make("strong", "", "答案"));
    // 选择题答案“B”“ACDF”是选项标号，按正体显示，不当作数学变量排成斜体；无答案配图时保持直挂子节点以兼容现有选择器契约。
    if (!literal && !answerFigs.length && /^\s*[A-H]{1,8}\s*$/.test(String(content.answer ?? ""))) {
      const choiceSpan = make("span", "qb-choice-answer", String(content.answer).trim());
      if (trackSource) {
        choiceSpan.dataset.qbField = "answer";
        previewSource(choiceSpan, 0, String(content.answer).length, "text", previewTextOffsets(String(content.answer), choiceSpan.textContent));
      }
      answer.append(choiceSpan);
    } else {
      const answerBody = make("div", "qb-answer-body");
      if (trackSource) answerBody.dataset.qbField = "answer";
      if (!literal && /^\s*[A-H]{1,8}\s*$/.test(String(content.answer ?? ""))) {
        const choiceSpan = make("span", "qb-choice-answer", String(content.answer).trim());
        if (trackSource) previewSource(choiceSpan, 0, String(content.answer).length, "text", previewTextOffsets(String(content.answer), choiceSpan.textContent));
        answerBody.append(choiceSpan);
      } else if (String(content.answer ?? "").trim() || !answerFigs.length || literal) {
        const textSpan = make("span");
        view(textSpan, content.answer, {
          empty,
          trackSource,
          inlineFormulas,
          resolveFormulaUrl: resolveSolutionUrl,
        });
        answerBody.append(textSpan);
      }
      if (answerFigs.length && !literal) {
        answerFigs.forEach((fig) => answerBody.append(buildSolFig(fig, "答案配图")));
      }
      answer.append(answerBody);
    }
    const analysis = make("div", "qb-answer-row");
    analysis.append(make("strong", "", "解析"));
    const analysisBody = make("div", "qb-analysis");
    if (trackSource) analysisBody.dataset.qbField = "analysis";
    if (figs.length && !literal) {
      const addFig = (fig) => {
        analysisBody.append(buildSolFig(fig, "答案解析配图"));
      };
      figs.filter((fig) => fig.position === "before").forEach(addFig);
      const parts = splitAnalysisParagraphs(content.analysis);
      if (!parts.length) {
        if (!figs.some((fig) => fig.position === "before")) {
          // 仅有配图时也要让光标定位保留一个可写域
          const emptySpan = make("span", "qb-empty", "");
          analysisBody.append(emptySpan);
        }
      } else {
        parts.forEach((part, index) => {
          const para = make("div", "solution-paragraph");
          view(para, part.text, {
            trackSource,
            sourceOffset: part.offset,
            inlineFormulas,
            resolveFormulaUrl: resolveSolutionUrl,
          });
          analysisBody.append(para);
          figs.filter((fig) => fig.position === "paragraph" && fig.paragraph === index).forEach(addFig);
        });
      }
      figs.filter((fig) => fig.position === "after" || (fig.position === "paragraph" && fig.paragraph >= parts.length)).forEach(addFig);
    } else {
      view(analysisBody, content.analysis, {
        empty,
        trackSource,
        inlineFormulas,
        resolveFormulaUrl: resolveSolutionUrl,
      });
    }
    analysis.append(analysisBody);
    return [answer, analysis];
  }

  // 在给定边界内寻找最大的可用缩放。measure(scale) 可以测量由多段截图、
  // 跨页连接条和标注层共同组成的真实 DOM，因此不假设内容会严格等比缩放。
  function fitScale(measure, availableWidth, availableHeight, opts = {}) {
    const minimum = Math.max(0.01, Number(opts.min ?? 0.04));
    const maximum = Math.max(minimum, Number(opts.max ?? 1));
    const steps = Math.max(1, Number(opts.steps ?? 10));
    if (typeof measure !== "function" || !(availableWidth > 0) || !(availableHeight > 0)) return maximum;
    const fits = (scale) => {
      const size = measure(scale) || {};
      return Number(size.width) <= availableWidth + 0.5 && Number(size.height) <= availableHeight + 0.5;
    };
    if (fits(maximum)) return maximum;
    if (!fits(minimum)) return minimum;
    let low = minimum;
    let high = maximum;
    for (let index = 0; index < steps; index += 1) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    return low;
  }

  return {
    OPTION_KEYS, shownOptionKeys, LEVEL_TEXT, TYPE_NAMES, KATEX_MACROS,
    comparisonUnits, compareTexts, comparisonHunks, stripQuestionNumber,
    detectRuns, runToLatex, explicitToLatex, normalizeArcInMathText, typesetSegments, colourLatex,
    computeStemRowFit,
    renderTypeset, renderLiteral, renderQuestion, answerRows, previewSelection, previewTextOffsets, optionColumns, displayWidth, fitScale, fitOptions, findTables, tidyText,
    tidiedMarks, subQuestionParts, renderInBatches, CARD_BATCH_SIZE,
    resolveStemFigureAnchors, stemParagraphAnchors, readableStemPreview, updateRowGroupGeometry, applyFigureLayoutOverrides, inferFigureRows,
    computeFigureLayout
  };
});
