const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

test("原卷画布顶栏吸顶时让开上面那条 sticky 工具条", () => {
  const css = read("styles.css");
  const block = css.match(/@media \(min-width: 1120px\) \{\s*\.paper-workspace\.split-open \{[\s\S]{0,600}?\n\}/);
  assert.ok(block, "宽屏并排布局的样式块仍在");
  const pane = block[0].match(/\.intake-split-pane \{[\s\S]*?\n {2}\}/);
  assert.ok(pane, "画布吸顶规则仍在");
  assert.ok(
    /top: calc\(var\(--topbar-h, 52px\) \+ var\(--entry-toolbar-h/.test(pane[0]),
    "吸顶位置要加上工具条实测高度，否则顶栏会被工具条压住"
  );
  assert.ok(
    /max-height: calc\(100dvh - var\(--topbar-h, 52px\) - var\(--entry-toolbar-h/.test(pane[0]),
    "限高要同步扣掉工具条高度，不然画布底部会溢出视口"
  );
  assert.ok(/z-index: 5/.test(pane[0]), "画布要压在题卡之上、工具条之下");
});

test("工具条高度由 app.js 实测后写进 --entry-toolbar-h", () => {
  const js = read("app.js");
  const fn = js.match(/const syncToolbarHeight = \(\) => \{[\s\S]*?\n {2}\};/);
  assert.ok(fn, "应有 syncToolbarHeight");
  assert.ok(/toolbar\.offsetHeight/.test(fn[0]), "按实测高度算，不写死（工具条会换行变高）");
  assert.ok(/setProperty\("--entry-toolbar-h"/.test(fn[0]), "写进 CSS 变量");
  assert.ok(/height <= 0/.test(fn[0]), "工具条隐藏（高 0）时不要写 0，交给 CSS 兜底");
  assert.ok(
    /toolbarSizeObserver = new ResizeObserver\(syncToolbarHeight\)/.test(js),
    "观察者要留引用，否则被回收后工具条换行就不再更新"
  );
  assert.ok(
    /window\.addEventListener\("scroll", syncScroll/.test(js) && /syncToolbarHeight\(\)/.test(js),
    "滚动时也顺手校一次"
  );
});
