"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const helpers = require("./qb-editor-helpers.js");

const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");

test("adoptableCheckSpots 过滤出安全且可定位的 MinerU 符号分歧", () => {
  const stem = "$x^{2}+y^{2}+z^{2}$";
  const q = {
    body_mode: "text",
    state: "yellow",
    stem,
    options: { A: "10" },
    check_spots: [
      { n: 1, field: "stem", start: 4, end: 5, text: "2", reading: "2", mineru: "3" },
      { n: 2, field: "stem", start: 10, end: 11, text: "2", reading: "2", mineru: "3" },
      { n: 3, field: "stem", start: 16, end: 17, text: "2", reading: "2", mineru: "3" },
      // 不安全或不可定位的点位必须被跳过
      { n: 4, field: "stem", start: 4, end: 5, text: "9", reading: "9", mineru: "3" },
      { n: 5, field: "A", start: 0, end: 1, text: "1", reading: "1", mineru: "$x$" },
      { n: 6, field: "A", start: 0, end: 1, text: "1", reading: "1", mineru: "a{b}" },
      { n: 7, field: "A", start: 0, end: 1, text: "1", reading: "1", mineru: "1\n2" },
    ],
  };

  const valid = helpers.adoptableCheckSpots(q);
  assert.deepEqual(
    valid.map((item) => item.n),
    [1, 2, 3],
  );
  assert.equal(helpers.formatAdoptSpotSummary(valid), "全部改为「3」（3 处）");
  assert.equal(
    helpers.formatAdoptSpotSummary([{ mineru: "3" }, { mineru: "5" }]),
    "全部改为 MinerU（2 处）",
  );
  assert.equal(helpers.formatAdoptSpotSummary([{ mineru: "3" }]), "改为「3」");

  // 源图模式或区间重叠时不得提供一键替换按钮
  assert.deepEqual(helpers.adoptableCheckSpots({ ...q, body_mode: "source_image" }), []);
  assert.deepEqual(
    helpers.adoptableCheckSpots({
      ...q,
      check_spots: [
        { n: 1, field: "stem", start: 4, end: 6, text: "2}", reading: "2}", mineru: "34" },
        { n: 2, field: "stem", start: 5, end: 7, text: "}+", reading: "}+", mineru: "56" },
      ],
    }),
    [],
  );
});

test("app.js 正确接入 /adopt-spots 并保留既有 SPOT_FLAG 契约", () => {
  assert.match(appJs, /const SPOT_FLAG = \/\^\(\(\?:AI 识读与 MinerU 原始文字有差异\|两次识读一致\|第三次识读裁决后\)/);
  assert.match(appJs, /el\("span", "flag-spot-number", spotNumber\(index \+ 1\)\)/);
  assert.match(appJs, /\/api\/questions\/\$\{q\.id\}\/adopt-spots/);
  assert.match(appJs, /revision:\s*q\.content_revision/);
  assert.match(appJs, /adoptableCheckSpots/);
  assert.match(appJs, /formatAdoptSpotSummary/);
  assert.match(css, /\.flags \.flag-spot-actions\s*\{/);
  assert.match(css, /\.flag-spot-btn\.is-primary\s*\{/);
});
