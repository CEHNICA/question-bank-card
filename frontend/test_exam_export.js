"use strict";
const assert = require("node:assert/strict");
global.QBRender = require("./qb-render.js");
global.katex = require("./vendor/katex/katex.min.js");
const Export = require("./exam-export.js");

function checkCoverage(field) {
  let cursor = 0;
  for (const block of field.blocks) {
    assert.equal(block.start, cursor);
    if (block.type === "text") {
      let previous = block.start;
      for (const segment of block.segments) { assert.equal(segment.start, previous); previous = segment.end; }
      assert.equal(previous, block.end);
    } else for (const row of block.rows) for (const cell of row) {
      checkCoverage({ source: cell.source, blocks: cell.source ? [{ type: "text", start: 0, end: cell.source.length, segments: cell.segments }] : [] });
    }
    cursor = block.end;
  }
  assert.equal(cursor, field.source.length);
}
for (const source of ["", "  ", "求 $\\frac{1}{x^2}+\\sqrt{x+1}$ 的值。", "🧮已知 x>0，求 x^2+1。", "$▱ABCD$", "\\(▱ABCD\\)", "$$\\text{▱}ABCD$$", "填空 ____ ，选择（　）。", "证明 $a\\parallel b$，$a\\nparallel c$。", "| 概率 | $P(A)$ |\n|---|---|\n| $x$ | $\\frac12$ |", "<table><tr><th rowspan='2'>频数</th><td>$x^2$</td></tr><tr><td>3 &amp; 4</td></tr></table>"]) {
  checkCoverage(Export.serializeField(source));
}
const field = Export.serializeField("求 $\\frac{a+b}{3}\\geq\\sqrt[3]{abc}$。\n(1) 当 x>0 时，求 y=2x+1/x^3 最小值。");
assert(field.blocks[0].segments.some((segment) => segment.mathml?.includes("<mfrac>")));
assert(field.blocks[0].segments.some((segment) => segment.mathml?.includes("<mroot>")));
assert(field.blocks[0].segments.filter((segment) => segment.type === "math").every((segment) => segment.mathml.includes('encoding="application/x-tex"')));
const parallel = Export.serializeField("$a\\parallel b$");
assert(parallel.blocks[0].segments[0].mathml.includes("∥"), "Word uses the standard native parallel symbol rather than negative-space slash macros");
assert.throws(() => Export.serializeField("$\\unsupportedcommand{x}$"), /Undefined control sequence/);
const merged = Export.serializeField("<table><tr><th rowspan='2'>频数</th><td>$x^2$</td></tr><tr><td>3 &amp; 4</td></tr></table>").blocks[0];
assert.equal(merged.type, "table"); assert.equal(merged.rows[0][0].rowspan, 2); assert.equal(merged.rows[1][0].source, "3 & 4");
const item = { id: "publication-1", number: 19, origin: "期中", content: { stem: "$x^2$", options: { A: "$\\frac12$" }, answer: "AC", analysis: "原卷解析" }, ai_answer: { answer: "B", analysis: "AI解答" } };
const all = Export.serializeFields([item], { document: "combined", ai_answers: true, origin: true });
assert.equal(all[item.id].answer.blocks[0].segments[0].type, "text", "choice answers stay upright text");
assert.equal(all[item.id].analysis.source, "原卷解析", "an AI answer cannot replace an original answer");
assert.equal(all[item.id].origin.source, "期中");
const questions = Export.serializeFields([item], { document: "questions" });
assert(!questions[item.id].answer && !questions[item.id].analysis);
const answers = Export.serializeFields([item], { document: "answers" });
assert(!answers[item.id].stem && !answers[item.id].origin);
const split = Export.serializeFields([item], { document: "questions" }, "split");
assert(split[item.id].answer && split[item.id].stem);
const withoutOriginal = { ...item, content: { stem: "题干", answer: "", analysis: "" } };
assert.equal(Export.selectedAnswer(withoutOriginal, { ai_answers: false }), null);
assert.equal(Export.selectedAnswer(withoutOriginal, { ai_answers: true }).ai, true);
assert.throws(() => Export.serializeFields([item, item], { document: "questions" }), /编号.*重复/);
assert.equal(Export.fileName("attachment; filename*=UTF-8''%E6%95%B0%E5%AD%A6.docx", "fallback.docx"), "数学.docx");
assert.equal(Export.fileName('attachment; filename="CON.docx"', "fallback.docx"), "试卷-CON.docx");
assert.equal(Export.fileName('attachment; filename="../bad:paper.docx"', "fallback.docx"), ".._bad_paper.docx");
console.log("Word export source coverage, editable formulas, tables, answer separation and safe filenames: OK");

(async () => {
  const realTimeout = global.setTimeout;
  const timers = [], links = [], requests = [], revoked = [];
  global.setTimeout = (callback, delay) => delay === 60000 ? timers.push(callback) : realTimeout(callback, delay);
  global.document = { body: { append: link => links.push(link) }, createElement: () => ({
    click() { this.clicked = true; }, remove() { this.removed = true; }
  }) };
  global.URL.createObjectURL = () => "blob:test-local-export";
  global.URL.revokeObjectURL = value => revoked.push(value);
  const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const response = (changes = {}, data = new Uint8Array([80, 75, 3, 4, 0])) => new Response(data, { headers: {
    "Content-Type": mime, "X-Question-Count": "1", "Content-Disposition": "attachment; filename*=UTF-8''%E6%95%B0%E5%AD%A6.docx", ...changes
  } });
  const attachmentOnly = fn => (url, request) => url === "/api/export-preferences"
    ? Promise.resolve(new Response(JSON.stringify({ directory: "", desktop_capable: false }), { headers: { "Content-Type": "application/json" } }))
    : fn(url, request);
  global.fetch = attachmentOnly(async (url, request) => { requests.push({ url, request }); return response(); });
  const result = await Export.download([item], { title: "数学", print_options: { document: "questions", answer_layout: "inline" }, solutions: { [item.id]: "origin", removed: "obsolete-revision" } });
  assert.deepEqual(result, { filename: "数学.docx", question_count: 1 });
  assert.equal(requests[0].url, "/api/library/export-docx");
  assert.equal(requests[0].request.headers["X-QB-Request"], "1");
  assert(!JSON.parse(requests[0].request.body).rendered_fields[item.id].answer);
  assert.deepEqual(JSON.parse(requests[0].request.body).solutions, { [item.id]: "origin" }, "The export retains explicit original choices and excludes removed questions");
  assert.equal(JSON.parse(requests[0].request.body).print_options.answer_layout, "inline");
  assert.equal(links.length, 1); assert(links[0].clicked && links[0].removed);
  timers.shift()(); assert.deepEqual(revoked, ["blob:test-local-export"]);

  // A server error, wrong count, format or incomplete archive never starts a download.
  for (const [reply, message] of [
    [new Response(JSON.stringify({ error: "第 19 题配图缺失" }), { status: 409, headers: { "Content-Type": "application/json" } }), /配图缺失/],
    [response({ "X-Question-Count": "0" }), /题目数量/],
    [response({ "Content-Type": "text/html" }), /导出文件/],
    [response({}, new Uint8Array([1, 2, 3, 4])), /不完整/]
  ]) {
    global.fetch = attachmentOnly(async () => reply);
    await assert.rejects(Export.download([item], { print_options: { document: "questions" } }), message);
    assert.equal(links.length, 1);
  }
  await assert.rejects(Export.download([null], { print_options: { document: "questions" } }), /编号不完整/);
  await assert.rejects(Export.download([withoutOriginal], { format: "split", print_options: { document: "questions" } }), /没有可附/);

  // A second click is blocked while the original immutable request is in flight.
  let resolveReply;
  global.fetch = attachmentOnly(() => new Promise(resolve => { resolveReply = resolve; }));
  const first = Export.download([item], { print_options: { document: "questions" } });
  while (!resolveReply) await new Promise(resolve => realTimeout(resolve, 1));
  await assert.rejects(Export.download([item], { print_options: { document: "questions" } }), /正在导出/);
  resolveReply(response()); await first;
  assert.equal(links.length, 2);
  global.fetch = attachmentOnly(async (url, request) => {
    requests.push({url,request});
    return response({"Content-Type":"application/pdf","Content-Disposition":"attachment; filename*=UTF-8''%E6%95%B0%E5%AD%A6.pdf"},new TextEncoder().encode("%PDF-1.7\nsynthetic\n%%EOF"));
  });
  const pdf = await Export.download([item], {title:"数学",format:"pdf",print_options:{document:"questions",pagination:"compact",option_layout:"vertical",option_overrides:{[item.id]:"vertical",removed:"two"},answer_space:"small",answer_space_overrides:{[item.id]:"large",removed:"medium",invalid:"custom"}}});
  assert.deepEqual(pdf,{filename:"数学.pdf",question_count:1});
  assert.equal(requests.at(-1).url,"/api/library/export-pdf");
  const pdfBody=JSON.parse(requests.at(-1).request.body);
  assert.equal(pdfBody.print_options.pagination,"compact");
  assert.equal(pdfBody.print_options.option_layout,"vertical");
  assert.deepEqual(pdfBody.print_options.option_overrides,{[item.id]:"vertical"});
  assert.equal(pdfBody.print_options.answer_space,"small");
  assert.deepEqual(pdfBody.print_options.answer_space_overrides,{[item.id]:"large"});
  assert.equal(Object.hasOwn(pdfBody,"html"),false);
  const previous=links.length;
  global.fetch=attachmentOnly(async()=>response({"Content-Type":"application/pdf"}));
  await assert.rejects(Export.download([item],{format:"pdf",print_options:{document:"questions"}}),/不完整/);
  assert.equal(links.length,previous);
  // Desktop receipts must be complete, and must not also download a second
  // copy; a folder failure instead downloads the very same validated bytes.
  const nativeReceipt={saved:true,filename:"数学 (2).pdf",path:"C:\\exports\\数学 (2).pdf",directory:"C:\\exports",question_count:1,file_token:"a".repeat(32)};
  let nativeHeader;
  const nativeFetch=(fn)=>async(url,request)=>url==="/api/export-preferences"
    ?new Response(JSON.stringify({directory:"C:\\exports",desktop_capable:true}),{headers:{"Content-Type":"application/json"}})
    :fn(url,request);
  global.fetch=nativeFetch(async(url,request)=>{
    nativeHeader=request.headers["X-QB-Export-Delivery"];
    return new Response(JSON.stringify(nativeReceipt),{headers:{"Content-Type":"application/json","X-Question-Count":"1"}});
  });
  assert.deepEqual(await Export.download([item],{format:"pdf",print_options:{document:"questions"}}),nativeReceipt);
  assert.equal(nativeHeader,"configured");assert.equal(links.length,previous);
  global.fetch=nativeFetch(async()=>new Response(JSON.stringify({...nativeReceipt,question_count:0}),{headers:{"Content-Type":"application/json","X-Question-Count":"1"}}));
  await assert.rejects(Export.download([item],{format:"pdf",print_options:{document:"questions"}}),/记录不完整/);
  assert.equal(links.length,previous);
  global.fetch=nativeFetch(async()=>response({"X-QB-Export-Warning":encodeURIComponent("文件夹不可写，已改用浏览器下载。") }));
  const fallback=await Export.download([item],{print_options:{document:"questions"}});
  assert.equal(fallback.warning,"文件夹不可写，已改用浏览器下载。");assert.equal(links.length,previous+1);
  global.fetch=async(url)=>{if(url==="/api/export-preferences")throw new Error("settings unavailable");return response();};
  await Export.download([item],{print_options:{document:"questions"}});assert.equal(links.length,previous+2);

  // 屏幕上核对过几页就报几页，后端才能发现「发下来的不是他看过的那份」。
  // Word 没有页数概念，把页数塞进 Word 的请求只会让后端拒掉一次本来没问题的导出。
  global.fetch=attachmentOnly(async(url,request)=>{
    requests.push({url,request});
    return String(url).includes("export-pdf")
      ?response({"Content-Type":"application/pdf","Content-Disposition":"attachment; filename*=UTF-8''%E6%95%B0%E5%AD%A6.pdf"},new TextEncoder().encode("%PDF-1.7\nsynthetic\n%%EOF"))
      :response();
  });
  const pages=links.length;
  await Export.download([item],{format:"pdf",preview_page_count:4,preview_device_pixel_ratio:1.5,print_options:{document:"questions"}});
  assert.equal(requests.at(-1).url,"/api/library/export-pdf");
  assert.equal(JSON.parse(requests.at(-1).request.body).preview_page_count,4);
  assert.equal(JSON.parse(requests.at(-1).request.body).preview_device_pixel_ratio,1.5,"PDF 排版得知道预览当时的缩放比例");
  assert.equal(links.length,pages+1);
  await Export.download([item],{format:"pdf",print_options:{document:"questions"}});
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_page_count"),false,"没有页数就是没有页数，不能猜一个");
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_device_pixel_ratio"),false,"没有缩放比例就不送");
  await Export.download([item],{format:"docx",preview_page_count:4,preview_device_pixel_ratio:1.5,print_options:{document:"questions"}});
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_page_count"),false,"Word 没有页数，不该带上它");
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_device_pixel_ratio"),false,"Word 也不用带预览缩放比例");
  for(const bad of[0,-1,2.5,"4"]){
    await Export.download([item],{format:"pdf",preview_page_count:bad,preview_device_pixel_ratio:1.5,print_options:{document:"questions"}});
    assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_page_count"),false,`页数 ${bad} 不该送出去`);
    assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_device_pixel_ratio"),false,"页数无效时缩放比例也不送");
  }
  for(const bad of[0.4,4.5,"abc",NaN]){
    await Export.download([item],{format:"pdf",preview_page_count:4,preview_device_pixel_ratio:bad,print_options:{document:"questions"}});
    assert.equal(JSON.parse(requests.at(-1).request.body).preview_page_count,4);
    assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).request.body),"preview_device_pixel_ratio"),false,`缩放比例 ${bad} 不该送出去`);
  }
  const multiOptItem = {
    id: "publication-ah",
    number: 20,
    question_type: "multiple_choice",
    origin: "期末",
    content: {
      stem: "已知多选题",
      options: { A: "1", B: "2", C: "3", D: "4", E: "5", F: "6", G: "7", H: "8" },
      answer: "ABFG",
      analysis: "综合推理",
    },
  };
  const multiSerialized = Export.serializeFields([multiOptItem], { document: "combined" });
  assert.equal(multiSerialized[multiOptItem.id].answer.blocks[0].segments[0].type, "text", "多选答案 ABFG 保持直立文本");
  assert.equal(multiSerialized[multiOptItem.id].answer.source, "ABFG");
  assert.equal(Export.serializeField("$x$").source, "$x$");
  assert.equal(multiOptItem.content.options.H, "8");
  console.log("Word download transport, failure containment and repeated-click protection: OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
