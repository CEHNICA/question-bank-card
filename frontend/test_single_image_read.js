"use strict";

// 拍照卷（单张完整图片的手工卷）在电脑端「整图 AI 识读」入口的接线检查。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const urls = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");
const backend = fs.readFileSync(path.join(__dirname, "..", "backend", "core", "single_image_read.py"), "utf8");

// 路由与接口
assert.match(urls, /path\("api\/papers\/<uuid:paper_id>\/single-image-read", views\.paper_single_image_read\)/, "整图识读接口已注册");
assert.match(backend, /payload\.get\("allow_cloud"\) is not True/, "后端要求明确的本次云端授权");
assert.match(backend, /Question\.all_objects\.filter\(paper=paper\)\.exists\(\)/, "已有题卡（含回收站）一律不覆盖");
assert.match(backend, /mode="vision_direct"/, "整图识读复用 vision_direct 单图流程");
assert.match(backend, /"single_image_read"|source": "single_image"/, "缺题组时才建一个 single_image 题组");

// 前端入口
assert.match(app, /function singlePageImageManual\(paper\) \{/, "整图识读入口有独立准入函数");
assert.match(app, /paper\.kind === "image" && Array\.isArray\(paper\.pages\) && paper\.pages\.length === 1/, "只对单张完整图片给出入口");
assert.match(app, /paper\.parse_mode === "manual"/, "只对当前手工卷给出入口");
assert.match(app, /整图 AI 识读这张照片/, "按钮文案写清是整图 AI 识读");
assert.match(app, /\/api\/papers\/\$\{id\}\/single-image-read/, "前端调用新接口");
assert.match(app, /body: \{ revision, allow_cloud: true, expected_mode: "manual" \}/, "提交时带版本号、云端授权和当前模式");
assert.match(app, /会把整张照片发给已配置的看图读题模型/, "确认框写清照片会发给云端模型");
assert.match(app, /"reading", "ready"\]\.includes\(data\.paper\.status\)/, "只认后端确认的 vision_direct 结果");
assert.match(app, /updatePaperFromResponse\(data\.paper\); renderPaper\(\);\s*\n\s*toast\(data\.message \|\| "已开始整图 AI 识读/, "成功后刷新当前卷并提示不自动入库");
assert.match(html, /id="cutReadingActions"/, "入口渲染在切题阶段操作区");

// 只有单张照片且无题卡时才把手工切题降为次要按钮，其余仍是主按钮
assert.match(app, /"开始切题与校正", singlePhoto \? "" : "primary", openManualCut/, "单张照片卷主操作是整图识读，手工切题降级");
console.log("single image read UI checks passed");