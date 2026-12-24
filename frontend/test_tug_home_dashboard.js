"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

function homeSection() {
  const html = read("eagle/index.html");
  const start = html.indexOf('<section id="tugHomePanel"');
  const end = html.indexOf("</section>", start);
  assert.ok(start >= 0 && end > start, "home panel section should exist");
  return html.slice(start, end);
}

test("home dashboard groups search above cards and keeps a single import entry", () => {
  const section = homeSection();
  const greetAt = section.indexOf('id="tugHomeGreeting"');
  const searchAt = section.indexOf('id="tugHomeSearchInput"');
  const gridAt = section.indexOf('class="tug-home-grid"');
  const chipsAt = section.indexOf('class="tug-home-chips"');
  const footAt = section.indexOf('<footer class="tug-home-foot">');

  assert.ok(greetAt >= 0, "greeting should exist");
  assert.ok(searchAt > greetAt, "search bar should sit below the greeting");
  assert.ok(gridAt > searchAt, "search bar should sit above the four entry cards");
  assert.ok(chipsAt > gridAt, "quick chips should follow the cards");
  assert.ok(footAt > chipsAt, "footer should close the page");

  assert.doesNotMatch(section, /tug-home-cta/, "duplicate bottom import CTA should be removed");
  assert.doesNotMatch(section, />\+?\s*导入试卷\s*</, "import action should only live on the import card");
  assert.doesNotMatch(section, /点击左侧任意文件夹/, "footer hint should not mention a missing sidebar");
});

test("home dashboard tucks secondary tools into a disclosure menu", () => {
  const section = homeSection();
  const moreAt = section.indexOf('id="tugHomeMore"');
  assert.ok(moreAt > 0, "more tools disclosure should exist");
  const moreBlock = section.slice(moreAt, section.indexOf("</details>", moreAt));

  assert.match(moreBlock, /data-tug-node="smart:onenote"/);
  assert.match(moreBlock, /id="tugHomeChipDedup"/);
  assert.match(moreBlock, /id="tugHomeChipPrefs"/);
  assert.match(moreBlock, /data-plugin-slot="tiyouju-knowledge-graph"/);
  assert.match(moreBlock, /data-plugin-slot="tiyouju-reader"/);

  const beforeMore = section.slice(0, moreAt);
  assert.match(beforeMore, /data-tug-node="smart:recent"/);
  assert.match(beforeMore, /data-tug-node="smart:need_tags"/);
});

test("home dashboard copy and state sync stay consistent with the new cards", () => {
  const js = read("tug-home.js");
  assert.match(js, /if \(hour < 9\) return "早上好";/);
  assert.match(js, /greetEl\.textContent = `\$\{getGreeting\(\)\}，今天想从哪套卷开始？`;/);
  assert.match(js, /libMeta\.textContent = "打开题库 →";/);
  assert.match(js, /cardBasket\.setAttribute\("data-accent", "gold"\)/);
  assert.match(js, /cardBasket\.removeAttribute\("data-accent"\)/);
  assert.match(js, /`已选 \$\{formatNumber\(basket\)\} 题 · 去组卷 →`/);
  assert.match(js, /`\$\{formatNumber\(tags\)\} 个标签 · 去管理 →`/);
  assert.match(js, /moreList\.addEventListener\("click", \(\) => \{\s*more\.open = false;/);
});

test("home dashboard layout uses top-down flow and popover for more tools", () => {
  const css = read("tug-theme.css");
  assert.match(css, /\.tug-home-center \{[^}]*margin-top: clamp\(18px, 4vh, 40px\);[^}]*\}/);
  assert.doesNotMatch(css, /\.tug-home-center \{[^}]*margin: auto 0;[^}]*\}/);
  assert.match(css, /\.tug-home-foot \{[^}]*margin-top: 18px;[^}]*\}/);
  assert.match(css, /\.tug-home-more-list \{[^}]*position: absolute;[^}]*\}/);
  assert.match(css, /\.tug-home-more\[open\] \.tug-home-more-toggle/);
  assert.doesNotMatch(css, /\.tug-home-cta\b/);
  assert.doesNotMatch(css, /\.tug-home-bottom-wrap\b/);
});