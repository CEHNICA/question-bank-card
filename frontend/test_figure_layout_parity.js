// The Word export reproduces the print preview's figure layout in Python
// (library_export.py: _figure_paper_size / _figure_row_lines). The preview
// does NOT get that geometry from CSS — exam-layout.js writes every picture's
// width inline once the image has decoded — so read the script that actually
// decides it, read the exporter, and fail when the two drift apart.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
const library = fs.readFileSync(path.join(root, "frontend/library.css"), "utf8");
const examLayout = fs.readFileSync(path.join(root, "frontend/exam-layout.js"), "utf8");
const exporter = fs.readFileSync(path.join(root, "backend/core/library_export.py"), "utf8");

// --- how the row wraps --------------------------------------------------------
const figuresRow = styles.match(/\.qb-figures\s*\{([^}]*)\}/);
assert.ok(figuresRow, ".qb-figures is the container that wraps stem figures");
const row = figuresRow[1];
assert.match(row, /display:\s*flex/, "figures wrap by flex, not by an explicit grid");
assert.match(row, /flex-wrap:\s*wrap/, "figures wrap onto new rows");
assert.match(row, /justify-content:\s*flex-end/, ".qb-figures 默认靠右，Word 默认 figure_align=right 必须对上");

const gap = row.match(/gap:\s*(\d+(?:\.\d+)?)px/);
assert.ok(gap, ".qb-figures declares its own gap");
const gapPx = Number(gap[1]);

// --- how large a picture is ----------------------------------------------------
// exam-layout.js, inside paginate():
//     const imageScale = Math.min(chosenWidth > 0 ? ... : 96 / 150,
//                                  BODY_WIDTH / image.naturalWidth,
//                                  210 * MM / image.naturalHeight);
//     image.style.width = `${image.naturalWidth * imageScale}px`;
const mmConstant = examLayout.match(/const MM\s*=\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
assert.ok(mmConstant, "exam-layout.js defines how many CSS pixels make a millimetre");
const mmPerPixel = Number(mmConstant[2]) / Number(mmConstant[1]);

const bodyWidth = examLayout.match(/BODY_WIDTH\s*=\s*(\d+(?:\.\d+)?)\s*\*\s*MM/);
assert.ok(bodyWidth, "exam-layout.js names the printed text width");
const textWidthMm = Number(bodyWidth[1]);

const sizingMatch = examLayout.match(/const chosenWidth = Number\(image\.dataset\.figureWidth\)[\s\S]*?const imageScale = [\s\S]*?;/);
assert.ok(sizingMatch, "exam-layout.js is what sizes a picture, not the stylesheet");
const scaleLine = sizingMatch[0];

const naturalDpi = (scaleLine.match(/96\s*\/\s*(\d+(?:\.\d+)?)/) || [])[1];
assert.ok(Number(naturalDpi) > 0, "the preview states the natural figure size as one ratio");
assert.match(scaleLine, /DEFAULT_FIGURE_MAX_WIDTH_PX\s*\/\s*image\.naturalWidth/,
  "未指定毫米数的配图在预览里也要受题库卡片宽度上限约束");
const layoutMaxW = examLayout.match(/DEFAULT_FIGURE_MAX_WIDTH_PX\s*=\s*(\d+)/);
assert.ok(layoutMaxW, "exam-layout.js names the card width bound");

const pageHeightMm = (scaleLine.match(/,\s*(\d+(?:\.\d+)?)\s*\*\s*MM\s*\/\s*image\.naturalHeight/) || [])[1];
assert.ok(Number(pageHeightMm) > 0, "the preview caps a figure's height at one A4 page");

// All three terms of that Math.min have to be the ones the exporter mirrors; a
// new cap added here must be mirrored there rather than quietly ignored.
assert.match(scaleLine, /BODY_WIDTH\s*\/\s*image\.naturalWidth/,
  "a figure is capped at the text area");
assert.match(scaleLine, /Math\.min\(\s*chosenWidth/,
  "answer-diagram widths come from the record, which Word reads separately");


// The stylesheet caps on screen, but library.css overrides them inside the print
// flow. Reading those caps is what made the download bigger than the preview, so
// pin the override down: if it is ever removed, this test must be revisited, not
// silently kept working.
const screenFigure = styles.match(/\.qb-figure\s+img\s*\{([^}]*)\}/);
assert.ok(screenFigure, ".qb-figure img is capped on screen");
assert.match(screenFigure[1], /max-width:\s*min\(100%,\s*320px\)/,
  "the on-screen width cap is still there");
const printedFigure = library.match(/\.print-flow\s+\.qb-figure\s+img[^{]*\{([^}]*)\}/);
assert.ok(printedFigure, "print narrows .qb-figure img to the text area");
assert.match(printedFigure[1], /max-width:\s*100%/);
assert.match(printedFigure[1], /max-height:\s*none/,
  "the 320px/220px screen caps must stay overridden in the print flow");

// .print-flow is the printed text area; it has to agree with BODY_WIDTH, or the
// row would wrap in a different place on paper than on screen.
const printFlow = library.match(/\.print-flow\s*\{([^}]*)\}/);
assert.ok(printFlow, ".print-flow is the printed text area");
const cssWidthMm = Number((printFlow[1].match(/width:\s*(\d+(?:\.\d+)?)mm/) || [])[1]);
assert.ok(cssWidthMm > 0, ".print-flow has an explicit width in mm");
assert.equal(cssWidthMm, textWidthMm,
  `.print-flow is ${cssWidthMm}mm wide but exam-layout.js paginates at ${textWidthMm}mm`);

// --- the exporter must use exactly those numbers ------------------------------
const gapConstant = exporter.match(/PREVIEW_FIGURE_GAP_PX\s*=\s*(\d+(?:\.\d+)?)/);
assert.ok(gapConstant, "library_export.py names the preview gap it assumes");
assert.equal(Number(gapConstant[1]), gapPx,
  `Word wraps with a ${gapConstant[1]}px gap but .qb-figures uses ${gapPx}px`);

const dpiConstant = exporter.match(/PREVIEW_FIGURE_DPI\s*=\s*(\d+(?:\.\d+)?)/);
assert.ok(dpiConstant, "library_export.py names the figure dpi it assumes");
assert.equal(Number(dpiConstant[1]), naturalDpi,
  `Word places figures at ${dpiConstant[1]} dpi but the preview uses ${naturalDpi} dpi`);

const widthConstant = exporter.match(/PREVIEW_TEXT_WIDTH_MM\s*=\s*(\d+(?:\.\d+)?)/);
assert.ok(widthConstant, "library_export.py names the text area it wraps to");
assert.equal(Number(widthConstant[1]), textWidthMm,
  `Word wraps at ${widthConstant[1]}mm but the preview paginates at ${textWidthMm}mm`);

const pageConstant = exporter.match(/PREVIEW_PAGE_HEIGHT_MM\s*=\s*(\d+(?:\.\d+)?)/);
assert.ok(pageConstant, "library_export.py names the height a figure is capped at");
assert.equal(Number(pageConstant[1]), pageHeightMm,
  `Word caps figures at ${pageConstant[1]}mm but the preview caps at ${pageHeightMm}mm`);

const dxf = exporter.match(/text_width_mm=(\d+(?:\.\d+)?)/g) || [];
assert.ok(dxf.includes(`text_width_mm=${textWidthMm}`),
  `the exporter must measure against the ${textWidthMm}mm text area`);

const pxPerInch = exporter.match(/PREVIEW_PX_PER_INCH\s*=\s*(\d+)/);
assert.ok(pxPerInch, "one CSS pixel is 1/96 inch");
assert.equal(Number(pxPerInch[1]), 96, "CSS px to inch is fixed by the browser");
assert.equal(mmPerPixel * 96, 25.4, "96 CSS px must be 25.4 mm");

// The exporter must not have grown a second opinion about figure size.
// 2026-12-23：清稿后的高清图（1024px+）按 150dpi 会铺满 178mm 整栏、独占半页；
// 现在预览 / Word / PDF 统一用题库卡片上限（300×210px）给「未指定毫米数」的配图封顶。
const exportMaxW = exporter.match(/PREVIEW_FIGURE_MAX_WIDTH_PX\s*=\s*(\d+)/);
assert.ok(exportMaxW, "library_export.py names the card width bound");
assert.equal(Number(exportMaxW[1]), Number(layoutMaxW[1]), "Word/PDF 与预览的默认配图宽度上限必须一致");
assert.match(exporter, /DEFAULT_FIGURE_MAX_WIDTH_MM\s*=\s*PREVIEW_FIGURE_MAX_WIDTH_PX\s*\*\s*25\.4\s*\/\s*96/,
  "宽度上限换算成毫米的口径必须和 CSS 像素一致");

// --- what the teacher sets in the preview ---------------------------------------
// A forced line break is drawn in the preview by a full-width spacer. Its height has
// to be the row gap .qb-figures already uses, because Word separates two lines with
// one 3.70mm paragraph — the same 14px. If the spacer took a different number, the
// gap between two lines of diagrams would be 28px on screen and 14px on paper.
const spacerGap = examLayout.match(/const FIGURE_GAP_PX\s*=\s*(\d+(?:\.\d+)?)/);
assert.ok(spacerGap, "exam-layout.js names the gap a teacher-forced line break is drawn at");
assert.equal(Number(spacerGap[1]), gapPx,
  `the line-break spacer is ${spacerGap[1]}px tall but .qb-figures wraps at ${gapPx}px`);
assert.match(examLayout, /row\.style\.rowGap\s*=\s*"0"/,
  "a forced break must hand the row gap over to the spacer instead of adding to it");

// A width typed into the preview replaces the 150 dpi term, it does not scale it —
// so "60" means 60mm on paper in both places. The teacher must not have to think
// about which one they are editing.
assert.match(examLayout, /const chosenWidth = Number\(image\.dataset\.figureWidth\) \|\| Number\(image\.dataset\.solutionWidth\)/,
  "a teacher-set figure width takes precedence, then an answer-diagram width, then the 150 dpi default");
assert.match(exporter, /def _figure_paper_size\([^)]*forced_mm=None[^)]*\)/,
  "the exporter has to accept a teacher-set width at all");
assert.match(exporter, /if forced_mm:\s*\n\s*paper = min\(float\(forced_mm\), float\(text_width_mm\), page_height_mm \* width \/ height\)/,
  "the teacher-set width replaces the default term in the exporter too, rather than scaling it");
assert.match(exporter, /natural_w = width \* 25\.4 \/ PREVIEW_FIGURE_DPI/,
  "未指定宽度时 Word/PDF 仍以 150dpi 自然宽为基准");
assert.match(exporter, /natural_w = min\(natural_w, DEFAULT_FIGURE_MAX_WIDTH_MM\)/,
  "未指定宽度时 Word/PDF 还要同时受题库卡片 300px 宽度上限约束");
assert.match(exporter, /paper = min\(\s*natural_w,\s*float\(text_width_mm\),\s*page_height_mm \* width \/ height/,
  "未指定宽度时仍受正文宽 178mm 与一页高 210mm 上限约束");

// Left and right rows must not keep the centred row's outer gap: flex leaves an open
// end on whichever side the row is pushed to, and a gap there would sit the row
// 1.85mm off the margin the teacher aimed at.
for (const [align, code] of [["left", /if align == "left":/], ["right", /elif align == "right":/]]) {
  assert.match(exporter, code, `a ${align}-aligned row drops the gap on its open end`);
}
assert.match(exporter, /"left": WD_TABLE_ALIGNMENT\.LEFT, "right": WD_TABLE_ALIGNMENT\.RIGHT/,
  "the table follows the row position the teacher chose, not always centred");

// --- option columns -----------------------------------------------------------
// styles.css still carries "@container qpaper (max-width: 680px) { .qb-options.cols-4
// -> two columns }", and the exporter used to model it verbatim. That rule can never
// take effect in a browser: exam-layout.js fitOptions writes an inline
// grid-template-columns on every option list, and an inline style outranks a
// container query. Measured 2026-11-04 on a real 23-question paper: the teacher picks
// four-across, the PDF prints four-across in 4 pages, Word printed 2x2 in 5 pages —
// and it blamed "选项较宽" on options as short as "10i".
//
// So parity here is NOT "Word copies the same px threshold". It is "Word does not
// apply a reduction the renderer cannot apply". The width decision stays in
// _option_columns, which measures the real content.
assert.doesNotMatch(exporter, /PREVIEW_OPTION_FOUR_COLUMN_MAX_PX|def _preview_option_columns\(/,
  "Word must not model a CSS rule that fitOptions shadows with an inline style");
assert.doesNotMatch(exporter, /_preview_option_columns\(/,
  "no column decision may route through the removed reduction");

// --- the wrapping itself, checked against the preview's own formula ------------
// Same arithmetic as _figure_paper_size + _figure_row_lines, written here
// independently so a change on one side shows up as a failure. It returns the
// line lengths, not a single count, because that is what the export now uses:
// the preview centres every line on its own, so Word writes one table per line.
function paperMm(pxWidth) {
  return Math.min(pxWidth * 25.4 / naturalDpi, textWidthMm);
}
function wrap(pxWidths) {
  const gapMm = gapPx * mmPerPixel;
  const widths = pxWidths.filter((value) => value > 0).map(paperMm);
  if (!widths.length) return [1];
  const lines = [];
  let used = widths[0], count = 1;
  for (const width of widths.slice(1)) {
    if (used + gapMm + width <= textWidthMm + 0.01) { used += gapMm + width; count += 1; }
    else { lines.push(count); used = width; count = 1; }
  }
  lines.push(count);
  return lines;
}

const four = [240, 240, 240, 240];
assert.deepEqual(wrap(four), [4], "four 240px diagrams fill one row at 150 dpi");
assert.deepEqual(wrap([120, 120, 120, 120]), [4], "four 120px diagrams fill one row");
assert.deepEqual(wrap([400, 400, 400, 400]), [2, 2], "four 400px diagrams go two per row");
assert.deepEqual(wrap([300, 300, 300, 300, 300]), [3, 2], "five 300px diagrams go three then two");
assert.deepEqual(wrap([240]), [1], "one diagram is a single line");
assert.deepEqual(wrap([600, 600]), [1, 1], "two 600px strips each take a whole row");
// The reported case, 初三「特殊的平行四边形」第 23 题.
assert.deepEqual(wrap([279, 231, 210]), [3], "the three scanned diagrams stay on one row");
// The wrapping case that was still off centre: a set that breaks 2+1. The lone
// second line has to be its own centred table, not the first column of a wider
// one, or that picture sits hard against the left of the page. These are the
// real picture widths of 必修第一册第 4 题, which wraps exactly that way.
assert.deepEqual(wrap([415, 419, 419]), [2, 1],
  "必修第一册第 4 题 wraps 2+1, so the second line holds one diagram on its own");
assert.deepEqual(wrap([340, 347, 336, 326]), [2, 2],
  "必修第一册第 1 题 wraps 2+2, and both lines are the same length");
// The row must come out exactly as wide as the browser draws it, not as wide as
// the text area: 178.56 + 147.84 + 134.4 px plus two 14px gaps = 488.8 px.
const rowMm = [279, 231, 210].reduce((sum, value) => sum + paperMm(value), 0)
  + 2 * gapPx * mmPerPixel;
assert.ok(Math.abs(rowMm - 488.8 * mmPerPixel) < 0.2,
  `the measured preview row is 129.3mm, this computes ${rowMm.toFixed(1)}mm`);

// #89 Part 1: shared pure computeFigureLayout keeps Edit Preview, Library Display,
// and Print/Word wrap eligibility strictly aligned (including 40mm / 100mm / 140mm).
const QB = require("./qb-render.js");
assert.equal(typeof QB.computeFigureLayout, "function", "QBRender must export computeFigureLayout");
for (const mode of ["edit", "display", "print"]) {
  const narrowRight = QB.computeFigureLayout({
    widthMm: 40, columnWidthMm: 178, layout: "right", stemLength: 50, mode,
  });
  assert.equal(narrowRight.wrapMode, "right", `${mode}: 40mm right figure must wrap right`);
  assert.equal(narrowRight.widthMm, 40);

  const midLeft = QB.computeFigureLayout({
    widthMm: 100, columnWidthMm: 178, layout: "left", stemLength: 50, mode,
  });
  assert.equal(midLeft.wrapMode, "left", `${mode}: 100mm (56.2%) left figure must wrap left`);

  const wideRight = QB.computeFigureLayout({
    widthMm: 140, columnWidthMm: 178, layout: "right", stemLength: 50, mode,
  });
  assert.equal(wideRight.wrapMode, "block", `${mode}: 140mm (78.6% > 60%) figure must degrade to block`);

  const longAuto = QB.computeFigureLayout({
    widthMm: 70, columnWidthMm: 178, layout: "auto", stemLength: 140, mode,
  });
  assert.equal(
    longAuto.wrapMode,
    mode === "print" ? "block" : "right",
    `${mode}: auto figure with long stem and 70mm width wraps as expected`
  );
}

// #103: custom-width figures must never flex-shrink, while keeping max-width: 100% cap and print-context parity.
const customWidthRule = styles.match(/\.qb-figure\.has-custom-width\s*\{([^}]*)\}/);
assert.ok(customWidthRule, ".qb-figure.has-custom-width rule must exist");
assert.match(customWidthRule[1], /flex:\s*0\s+0\s+auto/, "width_mm is FIXED and must not be squished by flex-shrink");
assert.match(customWidthRule[1], /max-width:\s*100%/, "max-width: 100% guard prevents oversized width_mm from overflowing paper");
assert.match(
  styles,
  /\.print-flow\s+\.qb-figures\[data-row-fit\][\s\S]{0,160}flex-direction:\s*row;\s*flex-wrap:\s*wrap/,
  "print context explicitly keeps flex-direction: row and flex-wrap: wrap so exam output does not drift"
);

// #103: computeStemRowFit computes wrap from fixed paper width (A4 168/178mm & A3 180/184mm) regardless of screen pane width.
assert.equal(typeof QB.computeStemRowFit, "function", "QBRender must export computeStemRowFit");
assert.equal(
  QB.computeStemRowFit([{ slot: "stem" }, { slot: "stem" }], { colWidthMm: 178 }),
  false,
  "two default 320px (~84.7mm) figures exceed 178mm*0.96 -> stacked (data-row-fit=0)"
);
assert.equal(
  QB.computeStemRowFit([{ slot: "stem", width_mm: 60 }, { slot: "stem", width_mm: 60 }], { colWidthMm: 178 }),
  true,
  "two 60mm figures fit cleanly side-by-side at A4 178mm"
);
assert.equal(
  QB.computeStemRowFit([{ slot: "stem", width_mm: 60, layout: "block" }, { slot: "stem", width_mm: 60 }], { colWidthMm: 178 }),
  false,
  "explicit layout=block keeps stacked even after shrinking width_mm to 60mm"
);
assert.equal(
  QB.computeStemRowFit([{ slot: "stem", width_mm: 80 }, { slot: "stem", width_mm: 80 }], { colWidthMm: 168 }),
  false,
  "A4 narrow 168mm stacks two 80mm figures (163.7 > 161.3)"
);
assert.equal(
  QB.computeStemRowFit([{ slot: "stem", width_mm: 80 }, { slot: "stem", width_mm: 80 }], { colWidthMm: 184 }),
  true,
  "A3 wide 184mm fits two 80mm figures side-by-side"
);

// #103: updateRowGroupGeometry prioritizes width_mm and uses one unified rule for inferred and explicit row_group.
const makeRowGroup = (inferred) => {
  const mkFrame = (mm, natW) => ({
    classList: { contains: (c) => c === "qb-figure" },
    dataset: mm != null ? { widthMm: String(mm) } : {},
    querySelector: (sel) => (sel === "img" ? { naturalWidth: natW, naturalHeight: 200 } : null),
  });
  const props = new Map();
  return {
    dataset: inferred ? { inferred: "1" } : {},
    children: [mkFrame(60, 800), mkFrame(120, 400)],
    style: {
      gridTemplateColumns: "",
      setProperty(k, v) { props.set(k, v); },
      getProperty(k) { return props.get(k); },
    },
  };
};
const explicitGroup = makeRowGroup(false);
const inferredGroup = makeRowGroup(true);
QB.updateRowGroupGeometry(explicitGroup);
QB.updateRowGroupGeometry(inferredGroup);
assert.equal(
  explicitGroup.style.gridTemplateColumns,
  "minmax(0, 60.00fr) minmax(0, 120.00fr)",
  "explicit row_group weights by width_mm (60:120), NOT naturalWidth (800:400)"
);
assert.equal(
  inferredGroup.style.gridTemplateColumns,
  explicitGroup.style.gridTemplateColumns,
  "inferred row_group and explicit row_group produce identical column ratios for identical inputs"
);

// #90: CLI/MCP layout_check (backend/core/figure_layout_api.py) must stay strictly aligned
// with exam-layout.js wrap-downgrade thresholds and CLI-written width_mm export path.
const figureLayoutApi = fs.readFileSync(path.join(root, "backend/core/figure_layout_api.py"), "utf8");
const qbRenderSrc = fs.readFileSync(path.join(root, "frontend/qb-render.js"), "utf8");
const apiRatio = figureLayoutApi.match(/WRAP_MAX_WIDTH_RATIO\s*=\s*(\d+(?:\.\d+)?)/);
const apiRemText = figureLayoutApi.match(/WRAP_MIN_REMAINING_TEXT_MM\s*=\s*(\d+(?:\.\d+)?)/);
const apiMaxH = figureLayoutApi.match(/WRAP_MAX_HEIGHT_MM\s*=\s*(\d+(?:\.\d+)?)/);
const apiDpi = figureLayoutApi.match(/PREVIEW_FIGURE_DPI\s*=\s*(\d+(?:\.\d+)?)/);
const apiPageCap = figureLayoutApi.match(/PAGE_HEIGHT_CAP_MM\s*=\s*(\d+(?:\.\d+)?)/);
assert.ok(apiRatio && apiRemText && apiMaxH && apiDpi && apiPageCap, "figure_layout_api.py declares parity constants");

const jsWrapLine = examLayout.match(/const maxWrapWidthPx = Math\.min\(colWidthPx \* (\d+(?:\.\d+)?),\s*Math\.max\(0,\s*colWidthPx - (\d+(?:\.\d+)?) \* MM\)\)/);
const jsWrapHeight = examLayout.match(/const maxWrapHeightPx = (\d+(?:\.\d+)?) \* MM/);
assert.ok(jsWrapLine && jsWrapHeight, "exam-layout.js declares wrap-downgrade thresholds");
assert.equal(Number(apiRatio[1]), Number(jsWrapLine[1]), "layout_check wrap width ratio matches exam-layout.js (0.58)");
assert.equal(Number(apiRemText[1]), Number(jsWrapLine[2]), "layout_check min remaining text width matches exam-layout.js (40mm)");
assert.equal(Number(apiMaxH[1]), Number(jsWrapHeight[1]), "layout_check max wrap height matches exam-layout.js (140mm)");
assert.equal(Number(apiDpi[1]), Number(naturalDpi), "layout_check DPI matches exam-layout.js & Word export (150)");
assert.equal(Number(apiPageCap[1]), Number(pageHeightMm), "layout_check page height cap matches exam-layout.js & Word export (210mm)");

// CLI-written width_mm flows cleanly into both browser print preview (dataset.figureWidth)
// and Word export (library._optional_figure_width_mm -> _figure_paper_size(forced_mm=...)).
assert.match(qbRenderSrc, /image\.dataset\.figureWidth\s*=\s*String\(customWidthMm\)/,
  "CLI-written figure.width_mm propagates to preview img.dataset.figureWidth");
assert.match(exporter, /library\._optional_figure_width_mm\(figure\)/,
  "CLI-written figure.width_mm propagates to Word export item metadata");
const cliWidthMm = 62;
const previewWrittenMm = Math.min(Math.max(5, Math.min(cliWidthMm, 178)), textWidthMm);
const wordWrittenMm = Math.min(cliWidthMm, textWidthMm);
assert.ok(Math.abs(previewWrittenMm - wordWrittenMm) <= 1.0,
  `CLI 62mm figure matches between preview (${previewWrittenMm}mm) and Word (${wordWrittenMm}mm) within ±1mm`);

console.log(`figure layout parity: ${naturalDpi} dpi figures, ${gapPx}px gap, `
  + `${textWidthMm}mm text area; four 240px diagrams -> ${wrap(four).join('+')} per row, `
  + `the three scanned diagrams -> ${wrap([279, 231, 210]).join('+')} per row `
  + `(${rowMm.toFixed(1)}mm, the same row the preview draws), `
  + `必修第一册第 4 题 -> ${wrap([415, 419, 419]).join('+')}, each line centred on its own`);
