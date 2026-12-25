/**
 * 把前端源码读回成“拆分之前那一整页”。测试只用这一个入口。
 *
 * Eagle 工作台原本是 frontend/eagle/index.html 一个两万六千行的文件（结构 + 样式 + 脚本）。
 * 现在分成三份：index.html（结构）、workbench.css（样式）、workbench.js（脚本）。
 * 断言还是按整页写：这里把样式和脚本按原来的位置塞回去，得到的文本跟拆分之前一致，
 * 所以测试不用关心某段代码到底躺在哪个文件里。
 */

const fs = require("node:fs");
const path = require("node:path");

const EAGLE_DIR = path.join(__dirname, "eagle");

// 页面里的标签 → 拆分后的文件，顺序跟 index.html 里一致。
const BUNDLES = [
  ["/eagle/workbench-render.js", "workbench-render.js"],
  ["/eagle/workbench-folder.js", "workbench-folder.js"],
  ["/eagle/workbench-utils.js", "workbench-utils.js"],
  ["/eagle/workbench-onenote.js", "workbench-onenote.js"],
  ["/eagle/workbench-quicklook.js", "workbench-quicklook.js"],
  ["/eagle/workbench-export.js", "workbench-export.js"],
  ["/eagle/workbench-recycle.js", "workbench-recycle.js"],
  ["/eagle/workbench-community.js", "workbench-community.js"],
  ["/eagle/workbench-ai.js", "workbench-ai.js"],
  ["/eagle/workbench-dedup.js", "workbench-dedup.js"],
  ["/eagle/workbench-context-menu.js", "workbench-context-menu.js"],
  ["/eagle/workbench-filters.js", "workbench-filters.js"],
  ["/eagle/workbench-batch.js", "workbench-batch.js"],
  ["/eagle/workbench-tagging.js", "workbench-tagging.js"],
  ["/eagle/workbench-folder-tree.js", "workbench-folder-tree.js"],
  ["/eagle/workbench-filter-ui.js", "workbench-filter-ui.js"],
  ["/eagle/workbench.js", "workbench.js"],
];

function read(name) {
  return fs.readFileSync(path.join(EAGLE_DIR, name), "utf8");
}

function readIfPresent(name) {
  try {
    return read(name);
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function eagleSource(file) {
  // 有些测试支持 --html= / 环境变量指向"修复前的旧文件"，那种情况按原样读。
  if (file) return fs.readFileSync(file, "utf8");
  let source = read("index.html");
  const css = readIfPresent("workbench.css");
  if (css) {
    source = source.replace(
      '<link rel="stylesheet" href="/eagle/workbench.css">',
      () => `<style>\n${css}</style>`,
    );
  }
  // 拼回**一个**内联脚本：不少断言是「取出页面里那段内联脚本再在 vm 里跑一遍」，
  // 分成几段就没法照原样用了。
  let combined = "";
  for (const [, name] of BUNDLES) {
    const body = readIfPresent(name);
    if (body) combined += `${body}\n`;
  }
  const firstTag = `<script src="${BUNDLES[0][0]}"></script>`;
  if (combined) {
    source = source.replace(firstTag, () => `<script>\n${combined}</script>`);
  }
  for (const [url] of BUNDLES.slice(1)) {
    source = source.replace(`<script src="${url}"></script>`, "");
  }
  return source;
}

/**
 * 取出一段顶层函数的字符区间：从 `function 名字(` 到配平的那个右花括号。
 *
 * 为什么需要它：不少测试写的是「从 function A 切到下一个 function」——那假设两个函数
 * 在同一个文件里挨着写。等把那个两万行的文件拆开，这个假设就不成立了，
 * 按花括号配平取才是稳的。
 */
function functionRange(source, name) {
  // 先找带 async 的写法：否则 `function name(` 会命中在 `async function name(` 中间，
  // 切出来的源码就丢了 `async` 关键字。
  let start = source.indexOf(`async function ${name}(`);
  if (start < 0) start = source.indexOf(`function ${name}(`);
  if (start < 0) return { start: -1, end: -1 };
  // 先跳过参数列表：`function f(a, { b = 1 } = {})` 的参数里也有花括号，
  // 直接找第一个 `{` 会把函数体切错（真的踩过：只切出半行）。
  const openParen = source.indexOf("(", start);
  if (openParen < 0) return { start, end: -1 };
  let depth = 0;
  let index = openParen;
  let quote = "";
  for (; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const braceStart = source.indexOf("{", index);
  if (braceStart < 0) return { start, end: -1 };
  depth = 0;
  quote = "";
  let previous = "";
  for (index = braceStart; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      previous = char;
      continue;
    }
    if (char === "/" && (previous === "" || "(,=:[!&|?{};".includes(previous))) {
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === "/") break;
        index += 1;
      }
      previous = "/";
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return { start, end: index + 1 };
    }
    if (!/\s/.test(char)) previous = char;
  }
  return { start, end: -1 };
}

/** 只取某个函数的源码（不含前后邻居）。 */
function functionSource(source, name) {
  const range = functionRange(source, name);
  if (range.start < 0 || range.end < 0) return "";
  return source.slice(range.start, range.end);
}

/**
 * 从源码里抽出一条 `对象.方法('事件', …)` 调用语句（到配平的右括号与分号为止）。
 *
 * 为什么需要它：测试要把某条事件监听语句单独喂给 vm 沙箱跑；不引 AST 解析器，
 * 按括号配平截取，并先校验第一个实参就是目标事件名，避免抽到同类别的监听。
 * 抽不到时返回空串。
 */
function extractCallStatement(source, callee, eventName) {
  const needle = `${callee}(`;
  let start = -1;
  // 同一个对象可能挂了多个事件监听：逐条找，直到首参匹配目标事件名。
  for (;;) {
    start = source.indexOf(needle, start + 1);
    if (start < 0) return "";
    const openParen = source.indexOf("(", start);
    if (openParen < 0) return "";

    // 校验第一个实参是目标事件名的字符串字面量。
    let i = openParen + 1;
    while (i < source.length && /\s/.test(source[i])) i += 1;
    const quote = source[i];
    if (quote !== '"' && quote !== "'" && quote !== "`") continue;
    let j = i + 1;
    let value = "";
    while (j < source.length && source[j] !== quote) {
      if (source[j] === "\\") j += 1;
      value += source[j];
      j += 1;
    }
    if (value !== eventName) continue;

    let depth = 0;
    let q = "";
    let index = openParen;
    for (; index < source.length; index += 1) {
      const char = source[index];
      if (q) {
        if (char === "\\") index += 1;
        else if (char === q) q = "";
        continue;
      }
      if (char === '"' || char === "'" || char === "`") {
        q = char;
        continue;
      }
      if (char === "/" && index + 1 < source.length && (source[index + 1] === "/" || source[index + 1] === "*")) {
        if (source[index + 1] === "/") {
          while (index < source.length && source[index] !== "\n") index += 1;
        } else {
          const close = source.indexOf("*/", index + 2);
          if (close < 0) return "";
          index = close + 1;
        }
        continue;
      }
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) continue;

    let end = index + 1;
    while (end < source.length && /\s/.test(source[end])) end += 1;
    if (source[end] === ";") end += 1;
    return source.slice(start, end);
  }
}

module.exports = { eagleSource, functionRange, functionSource, extractCallStatement };
