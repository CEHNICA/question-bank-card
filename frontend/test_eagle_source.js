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

function read(name) {
  return fs.readFileSync(path.join(EAGLE_DIR, name), "utf8");
}

function eagleSource(file) {
  // 有些测试支持 --html= / 环境变量指向"修复前的旧文件"，那种情况按原样读。
  if (file) return fs.readFileSync(file, "utf8");
  const html = read("index.html");
  let css = "";
  let js = "";
  try {
    css = read("workbench.css");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    js = read("workbench.js");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let source = html;
  if (css) {
    source = source.replace(
      '<link rel="stylesheet" href="/eagle/workbench.css">',
      () => `<style>\n${css}</style>`,
    );
  }
  if (js) {
    source = source.replace(
      '<script src="/eagle/workbench.js"></script>',
      () => `<script>\n${js}</script>`,
    );
  }
  return source;
}

module.exports = { eagleSource };
