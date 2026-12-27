// 官网静态版本号兜底的单元测试：注入函数必须只改版本号、不碰正文。
//
// 跑法（仓库根目录）：
//     node --test website/test_version_inject.mjs

import test from "node:test";
import assert from "node:assert/strict";

import { createHash } from "node:crypto";
import { injectVersion, extractVersion } from "./lib/version.mjs";
import { inlineHomepageAssets } from "./lib/inline.mjs";
import {
  md5Hex,
  buildPan123DirectUrl,
  getPan123Config,
  isVersionedPan123Asset,
  shouldPreferPan123,
} from "./lib/pan123.mjs";

const BADGE = '<span class="version-badge" id="versionBadge">v2.3.12</span>';
const META = [
  '<p class="release-meta" id="releaseMeta">',
  " 当前最新：<strong>v2.3.12</strong> · 点击即可直接下载安装包，自动同步 GitHub 最新正式版 ",
  "</p>",
].join("\n");
const OTHER_STRONG = "<strong>更多信息 → 仍要运行</strong>";

const PAGE = `<!doctype html><html><body>${BADGE}${META}${OTHER_STRONG}</body></html>`;

test("徽章与 hero 文案都换成真实最新版", () => {
  const out = injectVersion(PAGE, "v2.3.16");
  assert.ok(out.includes('<span class="version-badge" id="versionBadge">v2.3.16</span>'));
  assert.ok(out.includes("<strong>v2.3.16</strong>"));
  assert.ok(!out.includes("v2.3.12"));
});

test("没有 v 前缀的版本号也会补上", () => {
  const out = injectVersion(PAGE, "2.3.16");
  assert.ok(out.includes(">v2.3.16<"));
  assert.ok(!out.includes("v2.3.12"));
});

test("页面上其它 strong 不受牵连", () => {
  const out = injectVersion(PAGE, "v2.3.16");
  assert.ok(out.includes(OTHER_STRONG));
});

test("版本号取不到时原样返回", () => {
  assert.equal(injectVersion(PAGE, ""), PAGE);
  assert.equal(injectVersion(PAGE, null), PAGE);
  assert.equal(injectVersion(PAGE, undefined), PAGE);
});

test("页面结构不匹配时不乱改", () => {
  const odd = "<html><body><p id=\"releaseMeta\">没有 strong 的段落</p></body></html>";
  assert.equal(injectVersion(odd, "v2.3.16"), odd);
});

test("占位内容不是版本号形状时不动它", () => {
  const odd = '<span class="version-badge" id="versionBadge">vNEXT</span>';
  assert.equal(injectVersion(odd, "v2.3.16"), odd);
});

test("能读回注入后的版本号", () => {
  const out = injectVersion(PAGE, "v2.3.16");
  assert.equal(extractVersion(out), "v2.3.16");
  assert.equal(extractVersion(PAGE), "v2.3.12");
  assert.equal(extractVersion("<html></html>"), "");
});

test("内联 styles.css 与 app.js 后不再依赖外部子请求，且转义闭合标签", () => {
  const src = [
    '<!doctype html><html><head><link rel="stylesheet" href="styles.css?v=9" /></head>',
    `<body>${BADGE}${META}<script src="app.js?v=7"></script></body></html>`,
  ].join("");
  const { html, inlined } = inlineHomepageAssets(src, {
    css: "body{color:#000}/*</style>*/",
    js: 'const s="</script>";console.log(s);',
  });
  assert.deepEqual(inlined, ["css", "js"]);
  assert.ok(html.includes('<style data-inlined="styles.css">'));
  assert.ok(html.includes('<script data-inlined="app.js">'));
  assert.ok(!html.includes('href="styles.css?v=9"'));
  assert.ok(!html.includes('src="app.js?v=7"'));
  assert.ok(html.includes("<\\/style>"));
  assert.ok(html.includes("<\\/script>"));
  // 内联后版本注入依然正常工作
  const withVer = injectVersion(html, "v3.3.2");
  assert.equal(extractVersion(withVer), "v3.3.2");
});

test("内联内容缺失时安全保留原始外链标签", () => {
  const src = '<head><link rel="stylesheet" href="styles.css?v=9" /></head><script src="app.js?v=7"></script>';
  const { html, inlined } = inlineHomepageAssets(src, { css: "", js: "" });
  assert.deepEqual(inlined, []);
  assert.equal(html, src);
});

test("纯 JS MD5 与 Node crypto 一致，覆盖空串、ASCII、中文与多分组输入", () => {
  const samples = [
    "",
    "a",
    "abc",
    "message digest",
    "abcdefghijklmnopqrstuvwxyz",
    "题有据-TiYouJu-直链鉴权测试-" + "x".repeat(200),
    "/13/files/1.txt-1689220731-123-13-289ds32418bxdba",
  ];
  for (const text of samples) {
    const expected = createHash("md5").update(text, "utf8").digest("hex");
    assert.equal(md5Hex(text), expected);
  }
});

test("123 云盘直链 auth_key 签名命中官方方式 A 向量", () => {
  const res = buildPan123DirectUrl({
    origin: "http://vip.123pan.cn",
    uid: "13",
    dir: "files",
    fileName: "1.txt",
    authKey: "289ds32418bxdba",
    expireAt: 1689220731,
    rand: "123",
  });
  assert.equal(res.signed, true);
  assert.equal(res.path, "/13/files/1.txt");
  assert.equal(
    res.url,
    "http://vip.123pan.cn/13/files/1.txt?auth_key=1689220731-123-13-3bdacc0e031fd67fe829152f37c8fbad",
  );
});

test("123 云盘直链支持无鉴权模式与 versioned 目录布局", () => {
  const flat = buildPan123DirectUrl({
    origin: "vip.123pan.cn/",
    uid: "18000001",
    dir: "/tiyouju-releases/",
    fileName: "TiYouJu-Setup-3.3.2.exe",
    version: "v3.3.2",
  });
  assert.equal(flat.signed, false);
  assert.equal(flat.url, "https://vip.123pan.cn/18000001/tiyouju-releases/TiYouJu-Setup-3.3.2.exe");

  const ver = buildPan123DirectUrl({
    origin: "https://vip.123pan.cn",
    uid: "18000001",
    dir: "tiyouju-releases",
    fileName: "TiYouJu-Setup-3.3.2.exe",
    version: "3.3.2",
    layout: "versioned",
  });
  assert.equal(ver.url, "https://vip.123pan.cn/18000001/tiyouju-releases/v3.3.2/TiYouJu-Setup-3.3.2.exe");
});

test("123 云盘配置开关与分流策略：CN 自动优先，?source=cn/r2 可手动覆盖", () => {
  assert.equal(getPan123Config({ PAN123_ENABLED: "0", PAN123_UID: "123" }), null);
  assert.equal(getPan123Config({ PAN123_ENABLED: "1", PAN123_UID: "" }), null);

  const cfg = getPan123Config({
    PAN123_ENABLED: "1",
    PAN123_UID: "18000001",
    PAN123_DIR: "tiyouju-releases",
    PAN123_AUTH_KEY: "demo-secret",
  });
  assert.ok(cfg);
  assert.equal(shouldPreferPan123(cfg, { country: "CN" }), true);
  assert.equal(shouldPreferPan123(cfg, { country: "CN", userAgent: "Mozilla/5.0" }), true);
  assert.equal(shouldPreferPan123(cfg, { country: "CN", userAgent: "tiyouju-update" }), false);
  assert.equal(
    shouldPreferPan123({ ...cfg, defaultAll: true }, { country: "US", userAgent: "tiyouju-update/3.3" }),
    false,
  );
  assert.equal(shouldPreferPan123(cfg, { country: "CN", source: "cn", userAgent: "tiyouju-update" }), true);
  assert.equal(shouldPreferPan123(cfg, { country: "US" }), false);
  assert.equal(shouldPreferPan123(cfg, { country: "US", source: "cn" }), true);
  assert.equal(shouldPreferPan123(cfg, { country: "CN", source: "r2" }), false);

  const defaultAllCfg = getPan123Config({
    PAN123_ENABLED: "1",
    PAN123_UID: "18000001",
    PAN123_DEFAULT_ALL: "1",
  });
  assert.equal(shouldPreferPan123(defaultAllCfg, { country: "US", userAgent: "Mozilla/5.0" }), true);
  assert.equal(shouldPreferPan123(defaultAllCfg, { country: "US", source: "r2", userAgent: "Mozilla/5.0" }), false);
  assert.equal(shouldPreferPan123(defaultAllCfg, { country: "CN", userAgent: "tiyouju-update" }), false);
  assert.equal(shouldPreferPan123(defaultAllCfg, { country: "US", source: "cn", userAgent: "tiyouju-update" }), true);

  assert.equal(isVersionedPan123Asset("TiYouJu-Setup-3.10.2.exe"), true);
  assert.equal(isVersionedPan123Asset("QuestionBankCard-3.10.2-portable.zip"), true);
  assert.equal(isVersionedPan123Asset("tiyouju-skill.zip"), false);
  assert.equal(isVersionedPan123Asset("SHA256SUMS.txt"), false);
});
