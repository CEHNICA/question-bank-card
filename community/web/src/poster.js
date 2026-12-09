import { escapeHtml, priceLabel, typeName } from "./render.js";
import { shareUrlForPack, toast } from "./ui.js";

/** 把常见 LaTeX 数学记号转成适合海报图片展示的清透 Unicode 数学排版文本。 */
export function latexToReadableMath(raw) {
  let s = String(raw ?? "").replace(/\r\n/g, "\n").trim();
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, "$1").replace(/\\\[([\s\S]+?)\\\]/g, "$1");
  s = s.replace(/\\\(([\s\S]+?)\\\)/g, "$1").replace(/\$([^$\n]+?)\$/g, "$1");
  s = s.replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_, num, den) => {
    const simpleNum = /^[A-Za-z0-9^²³]+$/.test(num.trim());
    const simpleDen = /^[A-Za-z0-9^²³]+$/.test(den.trim());
    return `${simpleNum ? num.trim() : `(${num.trim()})`}/${simpleDen ? den.trim() : `(${den.trim()})`}`;
  });
  s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, "√($1)");
  const map = [
    [/\\leq|\\le\b/g, "≤"],
    [/\\geq|\\ge\b/g, "≥"],
    [/\\neq|\\ne\b/g, "≠"],
    [/\\approx/g, "≈"],
    [/\\times/g, "×"],
    [/\\cdot/g, "·"],
    [/\\pm/g, "±"],
    [/\\infty/g, "∞"],
    [/\\alpha/g, "α"],
    [/\\beta/g, "β"],
    [/\\gamma/g, "γ"],
    [/\\delta/g, "δ"],
    [/\\theta/g, "θ"],
    [/\\lambda/g, "λ"],
    [/\\mu/g, "μ"],
    [/\\pi\b/g, "π"],
    [/\\omega/g, "ω"],
    [/\\Delta/g, "Δ"],
    [/\\Sigma|\\sum/g, "∑"],
    [/\\int/g, "∫"],
    [/\\in\b/g, "∈"],
    [/\\subset/g, "⊂"],
    [/\\cup/g, "∪"],
    [/\\cap/g, "∩"],
    [/\\forall/g, "∀"],
    [/\\exists/g, "∃"],
    [/\\rightarrow|\\to\b/g, "→"],
    [/\\Rightarrow/g, "⇒"],
    [/\\Leftrightarrow/g, "⇔"],
    [/\\angle/g, "∠"],
    [/\\triangle/g, "△"],
    [/\\perp/g, "⊥"],
    [/\\parallel/g, "∥"],
    [/\\circ/g, "°"],
    [/\\left|\\right|\\displaystyle|\\text\s*\{([^}]*)\}/g, (_, t) => t || ""],
    [/\^2\b/g, "²"],
    [/\^3\b/g, "³"],
    [/[{}]/g, ""],
    [/\\[a-zA-Z]+/g, ""],
  ];
  for (const [pattern, rep] of map) {
    s = s.replace(pattern, rep);
  }
  return s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

const NO_LINE_START = /^[，。、；：！？,.;:!?)）\]】》」』]/;

function wrapCanvasText(ctx, text, maxWidth, maxLines) {
  const lines = [];
  for (const para of String(text || "").split("\n")) {
    let line = "";
    for (const ch of para) {
      const candidate = line + ch;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        if (NO_LINE_START.test(ch) && line.length > 1) {
          lines.push(line.slice(0, -1));
          line = line.slice(-1) + ch;
        } else {
          lines.push(line);
          line = ch;
        }
        if (lines.length >= maxLines) break;
      } else {
        line = candidate;
      }
    }
    if (lines.length >= maxLines) break;
    if (line) lines.push(line);
    if (lines.length >= maxLines) break;
  }
  if (lines.length === maxLines && String(text || "").replace(/\n/g, "").length > lines.join("").length) {
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -1)}…`;
  }
  return lines;
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** 渲染一张高分辨率（2×）的教研分享海报 PNG DataURL，适合发微信教研群/朋友圈/小红书。 */
export async function generateSharePosterDataUrl({ pack, preview, author }) {
  const W = 880;
  const PAD = 48;
  const INNER = W - PAD * 2;
  const isSingle = Number(pack.question_count || 0) === 1;
  const sample = preview?.samples?.[0];
  const stemReadable = latexToReadableMath(sample?.stem || pack.description || "");
  const optionsReadable = isSingle && Array.isArray(sample?.options)
    ? sample.options.slice(0, 4).map((o) => `${o.key}. ${latexToReadableMath(o.text)}`)
    : [];

  let teaserImg = null;
  if (preview?.has_onenote_notes && !(pack.price_cents > 0 && isSingle)) {
    const uri = preview.onenote_preview || preview.single_question?.onenote_pages?.[0];
    if (uri) teaserImg = await loadImage(uri);
  }
  if (!teaserImg && pack.has_cover) {
    teaserImg = await loadImage(`/api/packs/${encodeURIComponent(pack.id)}/cover`);
  }

  // 先用临时 canvas 测量动态高度，避免内容截断或下方大块留白
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  const sans = '"PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif';
  const serif = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif';

  mctx.font = `700 34px ${serif}`;
  const titleLines = wrapCanvasText(mctx, pack.title || "精选数学题包", INNER, 2);

  mctx.font = `400 22px ${sans}`;
  const stemLines = wrapCanvasText(mctx, stemReadable || "点击链接打开题有据查看完整题面与解析", INNER - 48, isSingle ? 7 : 5);

  const imgBoxH = teaserImg ? Math.min(280, Math.max(160, Math.round((teaserImg.height / Math.max(1, teaserImg.width)) * (INNER - 48)))) : 0;
  const optBlockH = optionsReadable.length ? Math.ceil(optionsReadable.length / 2) * 32 + 16 : 0;
  const specimenH = 64 + stemLines.length * 36 + optBlockH + (imgBoxH ? imgBoxH + 44 : 0) + 28;
  const H = 132 + titleLines.length * 46 + 96 + specimenH + 140;

  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  // 背景纸面
  ctx.fillStyle = "#F6F8F9";
  ctx.fillRect(0, 0, W, H);

  // 顶部松石青色印记条
  ctx.fillStyle = "#0E786F";
  ctx.fillRect(0, 0, W, 8);

  // 顶部眉标与价格胶囊
  ctx.font = `600 16px ${sans}`;
  ctx.fillStyle = "#0E786F";
  const kicker = isSingle ? "题有据社区 · 精选单题与思路" : "题有据社区 · 结构化数学专题";
  ctx.fillText(kicker, PAD, 56);

  const priceText = `${pack.originality === "original" ? "原创 · " : ""}${priceLabel(pack.price_cents)}`;
  ctx.font = `600 15px ${sans}`;
  const priceW = ctx.measureText(priceText).width + 28;
  roundRectPath(ctx, W - PAD - priceW, 33, priceW, 32, 16);
  ctx.fillStyle = pack.price_cents > 0 ? "#B4690E" : "#ECF7F5";
  ctx.fill();
  ctx.fillStyle = pack.price_cents > 0 ? "#FFFFFF" : "#0E786F";
  ctx.fillText(priceText, W - PAD - priceW + 14, 54);

  // 标题
  let y = 104;
  ctx.font = `700 34px ${serif}`;
  ctx.fillStyle = "#142638";
  for (const line of titleLines) {
    ctx.fillText(line, PAD, y);
    y += 46;
  }

  // 作者与客观含金量指标
  y += 4;
  const badges = [
    author?.display_name || pack.author_name || pack.author_username || "数学老师",
    pack.stage || "",
    isSingle ? typeName(sample?.question_type) : `${pack.question_count} 道题`,
    preview?.stats?.answered && pack.question_count
      ? `含解析 ${Math.round((preview.stats.answered / pack.question_count) * 100)}%`
      : "",
    preview?.has_onenote_notes ? `含 OneNote 思路${preview.onenote_count ? ` ${preview.onenote_count} 题` : ""}` : "",
  ].filter(Boolean);
  ctx.font = `500 17px ${sans}`;
  ctx.fillStyle = "#526478";
  ctx.fillText(badges.join("  ·  "), PAD, y);
  y += 30;

  // 标签条
  const tags = String(pack.tags_text || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 5);
  if (tags.length) {
    let tx = PAD;
    ctx.font = `500 14px ${sans}`;
    for (const tag of tags) {
      const label = `# ${tag}`;
      const tw = ctx.measureText(label).width + 20;
      if (tx + tw > W - PAD) break;
      roundRectPath(ctx, tx, y - 14, tw, 28, 14);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.strokeStyle = "rgba(20, 38, 56, 0.12)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#475569";
      ctx.fillText(label, tx + 10, y + 5);
      tx += tw + 8;
    }
  }
  y += 34;

  // 核心瓷面题样纸卡
  roundRectPath(ctx, PAD, y, INNER, specimenH, 18);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "rgba(20, 38, 56, 0.10)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 轻微点阵底纹
  ctx.fillStyle = "rgba(14, 120, 111, 0.11)";
  for (let gx = PAD + 20; gx < PAD + INNER - 12; gx += 22) {
    for (let gy = y + 20; gy < y + specimenH - 12; gy += 22) {
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }
  }

  let sy = y + 42;
  ctx.font = `600 14px ${sans}`;
  ctx.fillStyle = "#0E786F";
  ctx.fillText(isSingle ? "题面预览" : "首题样张预览", PAD + 24, sy);
  sy += 34;

  ctx.font = `400 22px ${sans}`;
  ctx.fillStyle = "#1E293B";
  for (const line of stemLines) {
    ctx.fillText(line, PAD + 24, sy);
    sy += 36;
  }

  if (optionsReadable.length) {
    sy += 6;
    ctx.font = `400 18px ${sans}`;
    ctx.fillStyle = "#334155";
    const colW = (INNER - 64) / 2;
    optionsReadable.forEach((opt, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const textShort = wrapCanvasText(ctx, opt, colW - 8, 1)[0] || opt;
      ctx.fillText(textShort, PAD + 24 + col * (colW + 16), sy + row * 32);
    });
    sy += Math.ceil(optionsReadable.length / 2) * 32 + 12;
  }

  if (teaserImg && imgBoxH > 0) {
    sy += 12;
    const drawW = INNER - 48;
    ctx.save();
    roundRectPath(ctx, PAD + 24, sy, drawW, imgBoxH, 10);
    ctx.clip();
    const scaleFit = Math.min(drawW / teaserImg.width, imgBoxH / teaserImg.height);
    const dw = teaserImg.width * scaleFit;
    const dh = teaserImg.height * scaleFit;
    ctx.fillStyle = "#F8FAFC";
    ctx.fillRect(PAD + 24, sy, drawW, imgBoxH);
    ctx.drawImage(teaserImg, PAD + 24 + (drawW - dw) / 2, sy + (imgBoxH - dh) / 2, dw, dh);
    ctx.restore();
    roundRectPath(ctx, PAD + 24, sy, drawW, imgBoxH, 10);
    ctx.strokeStyle = preview?.has_onenote_notes ? "#E4DCF0" : "rgba(20, 38, 56, 0.1)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = `500 13px ${sans}`;
    ctx.fillStyle = preview?.has_onenote_notes ? "#6E50A3" : "#64748B";
    ctx.fillText(
      preview?.has_onenote_notes ? "✎ 随题附带作者手写 OneNote 讲题思路，导入题有据看高清全页" : "题包示例配图",
      PAD + 24,
      sy + imgBoxH + 24,
    );
  }

  // 底部引导栏
  const fy = y + specimenH + 34;
  roundRectPath(ctx, PAD, fy, INNER, 78, 14);
  ctx.fillStyle = "#142638";
  ctx.fill();

  ctx.font = `600 17px ${sans}`;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillText("打开链接即可在题有据桌面端一键导入、直接组 A4/A3 卷", PAD + 22, fy + 33);
  ctx.font = `400 14px ${sans}`;
  ctx.fillStyle = "#9FE2D8";
  ctx.fillText(shareUrlForPack(pack.id), PAD + 22, fy + 58);

  return canvas.toDataURL("image/png");
}

/** 打开分享海报预览与下载弹窗。 */
export async function openSharePosterModal({ pack, preview, author }) {
  let dialog = document.getElementById("sharePosterDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "sharePosterDialog";
    dialog.className = "tyj-dialog";
    dialog.setAttribute("aria-label", "教研分享卡片图");
    document.body.append(dialog);
  }
  const shareUrl = shareUrlForPack(pack.id);
  dialog.innerHTML = `
    <div class="mobile-sheet-handle" aria-hidden="true"></div>
    <div class="flex items-center justify-between border-b border-slate-100 px-4 py-3 sm:px-5 sm:py-3.5">
      <div>
        <h3 class="font-semibold text-[#142638]">教研分享图</h3>
        <p class="text-xs text-slate-400">适合发微信教研群、朋友圈或小红书，附带短链</p>
      </div>
      <button type="button" class="btn btn-sm" data-close-poster>关闭</button>
    </div>
    <div class="max-h-[68dvh] overflow-y-auto bg-[#f6f8f9] p-4 sm:p-5">
      <div id="posterStage" class="flex min-h-[220px] items-center justify-center text-sm text-slate-400">正在排版生成高清卡片图…</div>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-5 py-3.5">
      <button type="button" class="btn" id="posterCopyUrlBtn">复制分享短链</button>
      <a class="btn btn-primary" id="posterDownloadLink" download="${escapeHtml(`${(pack.title || "题有据分享").slice(0, 32)}.png`)}" href="#">保存分享图 (.png)</a>
    </div>`;
  dialog.querySelector("[data-close-poster]").addEventListener("click", () => dialog.close());
  dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };
  dialog.querySelector("#posterCopyUrlBtn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(shareUrl).catch(() => null);
    toast("已复制微信友好的分享短链。", "success");
  });
  dialog.showModal();
  try {
    const dataUrl = await generateSharePosterDataUrl({ pack, preview, author });
    const stage = dialog.querySelector("#posterStage");
    stage.innerHTML = `<img src="${dataUrl}" alt="分享海报预览" class="mx-auto max-w-full rounded-xl border border-slate-200/80 shadow-md">`;
    dialog.querySelector("#posterDownloadLink").href = dataUrl;
  } catch (err) {
    dialog.querySelector("#posterStage").textContent = err?.message || "生成失败，请直接复制分享短链。";
  }
}
