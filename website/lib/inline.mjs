// 官网首页关键样式与脚本内联工具：
// 走代理/梯子或弱网时，外链 styles.css / app.js 容易在二次子请求中因 HTTP/3 UDP 丢包、
// Cloudflare 节点风控或代理脚本改写而失败，导致整页样式丢失/错位。
// Worker 吐出首页时把同源 styles.css 与 app.js 直接内联进单次 HTML 响应，
// 仓库里 index.html 仍保持外链以兼容本地 file:// 调试与回归检查。

const STYLESHEET_LINK_RE = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="\/?styles\.css(?:\?[^"]*)?"[^>]*\/?>/i;
const APP_SCRIPT_RE = /<script\b[^>]*\bsrc="\/?app\.js(?:\?[^"]*)?"[^>]*>\s*<\/script>/i;

function escapeClosingTag(content, tagName) {
  const re = new RegExp(`</(${tagName})`, "gi");
  return String(content).replace(re, "<\\/$1");
}

/**
 * 把同源 styles.css / app.js 内联进首页 HTML。
 * 某项内容为空或标签未匹配时保留原外链标签，不做破坏性替换。
 *
 * @param {string} html 原始首页 HTML
 * @param {{ css?: string, js?: string }} assets
 * @returns {{ html: string, inlined: string[] }}
 */
export function inlineHomepageAssets(html, { css = "", js = "" } = {}) {
  if (typeof html !== "string" || !html) return { html, inlined: [] };

  let out = html;
  const inlined = [];

  if (typeof css === "string" && css.trim() && STYLESHEET_LINK_RE.test(out)) {
    const safeCss = escapeClosingTag(css, "style");
    out = out.replace(STYLESHEET_LINK_RE, () => `<style data-inlined="styles.css">\n${safeCss}\n</style>`);
    inlined.push("css");
  }

  if (typeof js === "string" && js.trim() && APP_SCRIPT_RE.test(out)) {
    const safeJs = escapeClosingTag(js, "script");
    out = out.replace(APP_SCRIPT_RE, () => `<script data-inlined="app.js">\n${safeJs}\n</script>`);
    inlined.push("js");
  }

  return { html: out, inlined };
}
