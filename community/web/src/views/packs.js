import { unzipSync } from "fflate";
import { api, apiCached, invalidateApiCache, prefetchApi, state } from "../api.js";
import { escapeHtml, megabytes, priceLabel, renderMarkdown, renderMathText, timeAgo, typeName, yuan } from "../render.js";
import {
  avatar,
  busy,
  flashButtonLabel,
  formatResponseMinutes,
  needLogin,
  openImageZoomModal,
  queryParams,
  setView,
  shareUrlForPack,
  toast,
} from "../ui.js";
import { bindRedeemForm, statusChip } from "./account.js";
import { bindSingleQuestionImages, singleQuestionHtml } from "../single-question.js";
import { openSharePosterModal } from "../poster.js";

const COVER_PATTERN = /^community-cover\.(png|jpe?g|webp)$/;
const STAGES = ["小学", "初中", "高中", "大学", "其他"];

function uint8ToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

async function inspectCommunityZip(file) {
  const seen = new Set();
  const bytes = new Uint8Array(await file.arrayBuffer());
  let files;
  try {
    files = unzipSync(bytes, {
      filter(entry) {
        seen.add(entry.name);
        if (entry.name === "题有据备份.json" || entry.name === "community-preview.json") {
          return entry.originalSize < 4 * 1024 * 1024;
        }
        return COVER_PATTERN.test(entry.name) && entry.originalSize <= 1024 * 1024;
      },
    });
  } catch {
    throw new Error("这个文件打不开，不是完整的 zip 题包。");
  }
  if (!seen.has("题库.sqlite3") || !files["题有据备份.json"]) {
    throw new Error("这不是题有据导出的题包：缺少清单或题库。");
  }
  const decoder = new TextDecoder();
  let manifest;
  let preview;
  try {
    manifest = JSON.parse(decoder.decode(files["题有据备份.json"]));
  } catch {
    throw new Error("题包清单读不出来。");
  }
  if (manifest.format !== 1) throw new Error("题包格式版本不认识，请升级题有据后重新导出。");
  if (!manifest.community || !files["community-preview.json"]) {
    throw new Error("请用题有据桌面版的「导出为社区题包」重新导出，普通备份包不能直接发到社区。");
  }
  try {
    preview = JSON.parse(decoder.decode(files["community-preview.json"]));
  } catch {
    throw new Error("题包预览读不出来，请重新导出。");
  }
  let coverBase64 = "";
  for (const [name, data] of Object.entries(files)) {
    if (COVER_PATTERN.test(name)) {
      coverBase64 = uint8ToBase64(data);
      break;
    }
  }
  return { manifest, preview, coverBase64 };
}

function triggerDesktopImport(packId, packTitle, hintEl) {
  return async () => {
    const result = await api(`/api/packs/${packId}/download`, { method: "POST", body: {} });
    const dlUrl = new URL(result.url, location.origin).href;
    const uri =
      "tiyouju://import-pack?" +
      new URLSearchParams({
        url: dlUrl,
        title: packTitle || "",
        pack_id: packId || "",
      }).toString();
    if (hintEl) {
      hintEl.classList.remove("hidden");
      hintEl.textContent = "已发送至题有据桌面端，请在软件窗口内确认合并入库；若未安装或未响应，可点击下方「仅下载题包文件」。";
    }
    location.href = uri;
  };
}

function openMobileGetPackSheet({ pack }) {
  let dialog = document.getElementById("mobileGetPackDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "mobileGetPackDialog";
    dialog.className = "tyj-dialog";
    dialog.setAttribute("aria-label", "获取或下载题包");
    document.body.append(dialog);
  }
  const url = shareUrlForPack(pack.id);
  dialog.innerHTML = `
    <div class="mobile-sheet-handle" aria-hidden="true"></div>
    <header class="flex items-center justify-between border-b border-slate-100 px-4 py-3">
      <div>
        <h3 class="text-base font-semibold text-[#142638]">获取这份题包</h3>
        <p class="mt-0.5 text-xs text-slate-400">${pack.question_count} 道题 · ${megabytes(pack.size)} · 只增不减可撤销</p>
      </div>
      <button type="button" class="btn btn-sm" data-close-get>关闭</button>
    </header>
    <div class="space-y-3 px-4 py-4">
      <div class="rounded-xl border border-[#0e786f]/20 bg-[#ecf7f5]/70 p-3.5">
        <div class="text-sm font-semibold text-[#0a625b]">推荐：发到电脑一键导入题有据</div>
        <p class="mt-1 text-xs leading-5 text-[#2d5a55]">题有据目前为 Windows 桌面软件。复制短链发到微信「文件传输助手」，在电脑上打开即可一键导入题库。</p>
        <button type="button" class="btn btn-primary mt-3 w-full" id="mobileSheetCopyPcBtn">复制短链发到电脑</button>
      </div>
      <button type="button" class="btn w-full justify-between px-4" id="mobileSheetDownloadBtn">
        <span>直接下载题包文件 (.zip)</span>
        <span class="text-xs text-slate-400 tabular-nums">${megabytes(pack.size)}</span>
      </button>
      <button type="button" class="w-full py-1.5 text-center text-xs text-slate-400 hover:text-[#0e786f]" id="mobileSheetDesktopBtn">
        当前是 Windows 平板？尝试直接唤起题有据桌面端
      </button>
    </div>`;
  dialog.querySelector("[data-close-get]")?.addEventListener("click", () => dialog.close());
  dialog.onclick = (ev) => { if (ev.target === dialog) dialog.close(); };
  dialog.querySelector("#mobileSheetCopyPcBtn")?.addEventListener("click", (ev) =>
    busy(ev.currentTarget, async () => {
      await navigator.clipboard.writeText(url);
      flashButtonLabel(ev.currentTarget, "已复制短链 ✓");
      toast("已复制短链，发到电脑打开即可一键导入。", "success");
    }),
  );
  dialog.querySelector("#mobileSheetDownloadBtn")?.addEventListener("click", (ev) =>
    busy(ev.currentTarget, async () => {
      const result = await api(`/api/packs/${pack.id}/download`, { method: "POST", body: {} });
      dialog.close();
      location.href = result.url;
    }),
  );
  dialog.querySelector("#mobileSheetDesktopBtn")?.addEventListener("click", (ev) =>
    busy(ev.currentTarget, async () => {
      await triggerDesktopImport(pack.id, pack.title, null)();
      dialog.close();
    }),
  );
  dialog.showModal();
}

function qualityBadgesHtml(pack, cp) {
  const badges = [];
  if (pack.originality === "original") {
    badges.push('<span class="chip chip-teal font-medium">原创</span>');
  }
  if (cp?.stats?.answered > 0 && Number(pack.question_count) > 0) {
    const pct = Math.min(100, Math.round((cp.stats.answered / Number(pack.question_count)) * 100));
    badges.push(`<span class="chip">解析 ${pct}%</span>`);
  }
  if (cp?.stats?.with_figures > 0) {
    badges.push(`<span class="chip">配图 ${cp.stats.with_figures}</span>`);
  }
  if (cp?.has_onenote_notes || pack.has_onenote_notes) {
    const n = cp?.onenote_count;
    badges.push(`<span class="chip chip-plum">✎ OneNote${n && !pack.is_single ? ` ${n}题` : "思路"}</span>`);
  }
  return badges.join("");
}

function syncBookmarkButtons(packId, bookmarked, count) {
  document.querySelectorAll(`[data-card-bookmark="${CSS.escape(packId)}"]`).forEach((btn) => {
    btn.classList.toggle("is-saved", bookmarked);
    btn.classList.remove("is-pop");
    void btn.offsetWidth;
    btn.classList.add("is-pop");
    btn.setAttribute("aria-pressed", String(bookmarked));
    btn.title = bookmarked ? "取消收藏" : "收藏";
    btn.innerHTML = `${bookmarked ? "★" : "☆"}<span>${count}</span>`;
  });
}

function backToBrowseLabel() {
  const hash = state.lastBrowseHash || "#/";
  if (hash.includes("kind=single")) return "返回好题板书";
  if (hash.includes("kind=pack")) return "返回精选专题";
  if (hash.includes("?")) return "返回筛选结果";
  return "返回发现";
}

/** 活版题样卡片：真实展示首题公式排版或封面图，附带客观含金量指标、就地收藏与悬浮快看。 */
export function packCard(pack) {
  const cp = pack.card_preview || {};
  const isSingle = Boolean(pack.is_single || Number(pack.question_count) === 1);
  const eyebrowParts = [
    pack.stage || "数学",
    isSingle ? "精选单题" : `${pack.question_count} 题`,
    cp.sample_type ? typeName(cp.sample_type) : "",
  ].filter(Boolean);

  let coverStage;
  if (pack.has_cover) {
    coverStage = `<img src="/api/packs/${pack.id}/cover" alt="" loading="lazy" class="h-full w-full object-cover object-top">`;
  } else if (cp.sample_stem) {
    coverStage = `<div class="pack-specimen-paper">
      <div class="pack-specimen-eyebrow"><span>${escapeHtml(eyebrowParts.join(" · "))}</span></div>
      <div class="pack-specimen-stem">${renderMathText(cp.sample_stem)}</div>
    </div>`;
  } else if (cp.has_onenote_thumb) {
    coverStage = `<img src="/api/packs/${pack.id}/onenote-thumb" alt="作者板书预览" loading="lazy" class="h-full w-full object-cover object-top">`;
  } else {
    coverStage = `<div class="pack-specimen-paper justify-between">
      <div class="pack-specimen-eyebrow"><span>${escapeHtml(eyebrowParts.join(" · "))}</span></div>
      <div class="editorial-title line-clamp-2 text-[15px] font-semibold text-[#142638]">${escapeHtml(pack.title)}</div>
      <div class="text-[11px] text-slate-400">原图题面 · 点击查看或导入题有据</div>
    </div>`;
  }

  const tags = String(pack.tags_text || "")
    .split(",")
    .filter(Boolean)
    .slice(0, 3)
    .map((tag) => `<span class="chip">${escapeHtml(tag)}</span>`)
    .join("");
  const trustedMark = pack.author_trusted
    ? '<span class="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#ecf7f5] text-[10px] font-bold text-[#0e786f]" title="可信作者">✓</span>'
    : "";
  const saved = Boolean(pack.bookmarked);

  return `<article class="pack-card group" data-pack-id="${pack.id}">
    <div class="pack-cover-stage">
      <a href="#/pack/${pack.id}" class="block h-full w-full" aria-label="打开 ${escapeHtml(pack.title)}">${coverStage}</a>
      <span class="pack-price-badge ${pack.price_cents > 0 ? "is-paid" : "is-free"}">${priceLabel(pack.price_cents)}</span>
      <button type="button" class="pack-quicklook-trigger" data-quicklook="${pack.id}">快看</button>
      ${cp.has_onenote_notes || pack.has_onenote_notes ? '<span class="pack-onenote-peek">✎ 板书</span>' : ""}
    </div>
    <div class="flex flex-1 flex-col gap-2 p-3.5">
      <a href="#/pack/${pack.id}" class="block">
        <h3 class="line-clamp-2 text-[14.5px] font-semibold leading-snug text-[#142638] transition-colors group-hover:text-[#0e786f]">${escapeHtml(pack.title)}</h3>
      </a>
      <div class="flex flex-wrap gap-1">${qualityBadgesHtml(pack, cp)}${tags}</div>
      <div class="mt-auto flex items-center justify-between gap-2 border-t border-slate-100/90 pt-2 text-xs text-slate-400">
        <a href="#/u/${encodeURIComponent(pack.author_username)}" class="flex min-w-0 items-center truncate text-slate-500 hover:text-[#0e786f]">${escapeHtml(pack.author_name || pack.author_username)}${trustedMark}</a>
        <div class="flex shrink-0 items-center gap-1.5 tabular-nums">
          <span>${pack.question_count} 题 · ${pack.downloads} 下载</span>
          <button type="button" class="pack-bookmark-btn ${saved ? "is-saved" : ""}" data-card-bookmark="${pack.id}" aria-pressed="${saved}" title="${saved ? "取消收藏" : "收藏"}">${saved ? "★" : "☆"}<span>${pack.bookmark_count || 0}</span></button>
        </div>
      </div>
    </div>
  </article>`;
}

/** 好题板书流（kind=single）专属宽版阅读卡：让数学题干和 OneNote 思路本身成为卡片主角。 */
export function singleFeedCard(pack) {
  const cp = pack.card_preview || {};
  const optionsHtml = Array.isArray(cp.sample_options) && cp.sample_options.length
    ? `<ol class="single-feed-options">${cp.sample_options
        .map((o) => `<li class="flex gap-1.5 min-w-0"><span class="font-semibold text-[#0e786f]">${escapeHtml(o.key)}.</span><span class="min-w-0">${renderMathText(o.text)}</span></li>`)
        .join("")}</ol>`
    : "";
  const tags = String(pack.tags_text || "")
    .split(",")
    .filter(Boolean)
    .slice(0, 4)
    .map((tag) => `<a href="#/?kind=single&tag=${encodeURIComponent(tag)}" class="chip hover:bg-[#ecf7f5] hover:text-[#0e786f]">${escapeHtml(tag)}</a>`)
    .join("");
  const trustedMark = pack.author_trusted
    ? '<span class="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#ecf7f5] text-[10px] font-bold text-[#0e786f]" title="可信作者">✓</span>'
    : "";
  const saved = Boolean(pack.bookmarked);

  return `<article class="single-feed-card" data-pack-id="${pack.id}">
    <header class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5 sm:px-5 sm:py-3">
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="font-semibold text-[#0e786f]">精选单题</span>
        ${pack.stage ? `<span class="chip">${escapeHtml(pack.stage)}</span>` : ""}
        ${cp.sample_type ? `<span class="chip">${escapeHtml(typeName(cp.sample_type))}</span>` : ""}
        ${pack.originality === "original" ? '<span class="chip chip-teal">原创</span>' : ""}
        <span class="chip ${pack.price_cents > 0 ? "chip-amber font-medium" : ""}">${priceLabel(pack.price_cents)}</span>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <button type="button" class="btn btn-sm" data-quicklook="${pack.id}">快看</button>
        <a href="#/pack/${pack.id}" class="btn btn-soft btn-sm hidden sm:inline-flex">看全文</a>
      </div>
    </header>
    <a href="#/pack/${pack.id}" class="single-feed-paper block">
      <h3 class="editorial-title mb-2 text-base font-semibold text-[#142638] hover:text-[#0e786f]">${escapeHtml(pack.title)}</h3>
      <div class="single-feed-stem">${cp.sample_stem ? renderMathText(cp.sample_stem) : '<span class="text-sm text-slate-400">原图题面，点开查看高清大图与思路。</span>'}</div>
      ${optionsHtml}
    </a>
    ${
      cp.has_onenote_notes || pack.has_onenote_notes
        ? `<a href="#/pack/${pack.id}" class="single-feed-onenote-strip hover:bg-[#efe9f9] transition-colors">
            ${cp.has_onenote_thumb ? `<img src="/api/packs/${pack.id}/onenote-thumb" data-onenote-fallback alt="OneNote 思路缩略图" loading="lazy">` : '<span class="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-[#d9cfe7] bg-white text-lg text-[#6e50a3]">✎</span>'}
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold text-[#51406c]">随题附带作者 OneNote 手写讲题思路</div>
              <div class="mt-0.5 text-[11px] text-[#7a6c8e]">${pack.price_cents > 0 ? "付费原创单题 · 获取后解锁完整高清步骤" : "点开直接按原顺序阅读全部手写步骤"}</div>
            </div>
            <span class="shrink-0 text-xs font-medium text-[#6e50a3]">阅读 →</span>
          </a>`
        : ""
    }
    <footer class="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-4 py-2.5 text-xs text-slate-400 sm:px-5">
      <div class="flex flex-wrap items-center gap-1.5">
        <a href="#/u/${encodeURIComponent(pack.author_username)}" class="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-[#0e786f]">${escapeHtml(pack.author_name || pack.author_username)}${trustedMark}</a>
        <span>· ${timeAgo(pack.created_at)}</span>
        ${tags}
      </div>
      <div class="flex items-center gap-2 tabular-nums">
        <span>${pack.downloads} 导入</span>
        ${pack.comment_count ? `<span>💬 ${pack.comment_count}</span>` : ""}
        <button type="button" class="pack-bookmark-btn ${saved ? "is-saved" : ""}" data-card-bookmark="${pack.id}" aria-pressed="${saved}" title="${saved ? "取消收藏" : "收藏"}">${saved ? "★" : "☆"}<span>${pack.bookmark_count || 0}</span></button>
      </div>
    </footer>
  </article>`;
}

let qlQueue = [];
let qlCurrentId = "";
let qlKeyHandler = null;

/** 列表页就地快看弹窗：支持 ←/→ 连续翻看、B 收藏、Enter 进全文、自动预取下一份。 */
export async function openPackQuickLook(packId, queueIds = null) {
  if (Array.isArray(queueIds) && queueIds.length) qlQueue = queueIds;
  qlCurrentId = packId;

  let dialog = document.getElementById("packQuickLookDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "packQuickLookDialog";
    dialog.className = "tyj-dialog";
    dialog.setAttribute("aria-label", "题包快速预览");
    document.body.append(dialog);
  }
  const idx = qlQueue.indexOf(packId);
  const prevId = idx > 0 ? qlQueue[idx - 1] : "";
  const nextId = idx >= 0 && idx < qlQueue.length - 1 ? qlQueue[idx + 1] : "";
  if (nextId) prefetchApi(`/api/packs/${nextId}`);
  if (prevId) prefetchApi(`/api/packs/${prevId}`);

  if (!dialog.open) {
    dialog.innerHTML = `<div class="space-y-3 p-6"><div class="tyj-skeleton h-6 w-2/3 rounded"></div><div class="tyj-skeleton h-28 w-full rounded-xl"></div></div>`;
    dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };
    dialog.showModal();
  }

  if (qlKeyHandler) document.removeEventListener("keydown", qlKeyHandler);
  qlKeyHandler = (event) => {
    if (!dialog.open) return;
    if (document.getElementById("communityImageZoomDialog")?.open) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (event.key === "ArrowLeft" && prevId) {
      event.preventDefault();
      openPackQuickLook(prevId);
    } else if (event.key === "ArrowRight" && nextId) {
      event.preventDefault();
      openPackQuickLook(nextId);
    } else if ((event.key === "b" || event.key === "B") && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      dialog.querySelector("#qlBookmarkBtn")?.click();
    } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && document.activeElement?.tagName !== "BUTTON") {
      event.preventDefault();
      dialog.close();
      location.hash = `#/pack/${qlCurrentId}`;
    }
  };
  document.addEventListener("keydown", qlKeyHandler);
  dialog.onclose = () => {
    if (qlKeyHandler) {
      document.removeEventListener("keydown", qlKeyHandler);
      qlKeyHandler = null;
    }
  };

  try {
    const data = await apiCached(`/api/packs/${packId}`);
    if (qlCurrentId !== packId || !dialog.open) return;
    const { pack, preview, viewer, author } = data;
    const paid = pack.price_cents > 0;
    const isSingle = pack.question_count === 1 && preview?.samples?.length === 1;
    const stats = preview?.stats;
    const statItems = [
      `${pack.question_count} 道题`,
      stats?.answered ? `含解析 ${Math.min(100, Math.round((stats.answered / Math.max(1, pack.question_count)) * 100))}%` : "",
      stats?.with_figures ? `配图 ${stats.with_figures} 题` : "",
      preview?.has_onenote_notes ? `OneNote 思路${preview.onenote_count ? ` ${preview.onenote_count} 题` : ""}` : "",
      megabytes(pack.size),
    ].filter(Boolean);

    const samplesHtml = (preview?.samples || [])
      .map((s, sIdx) => sampleHtml(s, sIdx))
      .join("") || '<p class="py-4 text-sm text-slate-400">暂无文字预览，请打开详情页或导入后查看。</p>';

    const noteImgSrc = preview?.onenote_preview || preview?.single_question?.onenote_pages?.[0] || "";
    const noteBlock = preview?.has_onenote_notes
      ? preview.single_question?.notes_locked
        ? '<div class="mt-4 rounded-xl border border-dashed border-[#d9cfe7] bg-[#f6f3fb] p-3 text-xs text-[#6e50a3]">✎ 作者随题附带 OneNote 手写思路，购买开通后解锁完整步骤。</div>'
        : noteImgSrc
          ? `<div class="mt-4 rounded-xl border border-[#e4dcf0] bg-[#f6f3fb]/80 p-3">
              <div class="mb-2 flex items-center justify-between text-xs font-medium text-[#51406c]">
                <span>✎ 作者 OneNote 思路试看</span>
                <span class="text-[#7a6c8e]">点击放大</span>
              </div>
              <button type="button" class="block w-full cursor-zoom-in text-left" id="qlNoteZoomBtn">
                <img src="${noteImgSrc}" alt="OneNote 思路" class="max-h-60 rounded-lg border border-[#e4dcf0] bg-white">
              </button>
            </div>`
          : ""
      : "";

    const navControls =
      qlQueue.length > 1 && idx >= 0
        ? `<div class="flex items-center gap-1">
            <button type="button" class="btn btn-sm" id="qlPrevBtn" ${prevId ? "" : "disabled"} title="上一份 (←)">←</button>
            <span class="px-1 text-xs text-slate-400 tabular-nums">${idx + 1} / ${qlQueue.length}</span>
            <button type="button" class="btn btn-sm" id="qlNextBtn" ${nextId ? "" : "disabled"} title="下一份 (→)">→</button>
          </div>`
        : "";

    dialog.innerHTML = `
      <div class="mobile-sheet-handle" aria-hidden="true"></div>
      <header class="flex items-start justify-between gap-2.5 border-b border-slate-100 px-4 py-3 sm:px-5 sm:py-4">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            ${pack.stage ? `<span class="chip">${escapeHtml(pack.stage)}</span>` : ""}
            <span class="chip ${paid ? "chip-amber font-semibold" : "chip-teal font-semibold"}">${priceLabel(pack.price_cents)}</span>
            ${pack.originality === "original" ? '<span class="chip chip-teal">原创</span>' : ""}
            <span class="truncate text-slate-400">${escapeHtml(author?.display_name || pack.author_name)}</span>
          </div>
          <h3 class="editorial-title mt-1.5 text-base font-semibold leading-snug text-[#142638] sm:text-lg">${escapeHtml(pack.title)}</h3>
          <div class="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500">${statItems.map((t) => `<span>${escapeHtml(t)}</span>`).join('<span class="text-slate-300">·</span>')}</div>
        </div>
        <div class="flex shrink-0 items-center gap-1.5">
          <div class="hidden sm:flex">${navControls}</div>
          <button type="button" class="btn btn-sm" data-ql-close aria-label="关闭">✕</button>
        </div>
      </header>
      <div id="qlScrollBody" class="max-h-[56dvh] overflow-y-auto px-4 py-3 sm:max-h-[58dvh] sm:px-5">
        ${samplesHtml}
        ${noteBlock}
      </div>
      <footer class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-[#fafcfd] px-4 py-2.5 sm:px-5 sm:py-3">
        <div class="flex items-center gap-1.5 sm:gap-2">
          ${qlQueue.length > 1 && idx >= 0 ? `<div class="flex items-center gap-1 sm:hidden">
            <button type="button" class="btn btn-sm" id="qlPrevBtnMobile" ${prevId ? "" : "disabled"} aria-label="上一份">←</button>
            <button type="button" class="btn btn-sm" id="qlNextBtnMobile" ${nextId ? "" : "disabled"} aria-label="下一份">→</button>
          </div>` : ""}
          <button type="button" class="btn btn-sm ${viewer.bookmarked ? "btn-soft" : ""}" id="qlBookmarkBtn">${viewer.bookmarked ? "★ 已收藏" : "☆ 收藏"} (${pack.bookmark_count || 0})</button>
          <a href="#/pack/${pack.id}" class="btn btn-sm hidden sm:inline-flex" id="qlOpenDetail">查看完整页${isSingle ? "与板书" : ""} →</a>
          <span class="hidden items-center gap-1 text-[11px] text-slate-400 md:inline-flex">
            ${qlQueue.length > 1 ? '<kbd class="ql-kbd">←</kbd><kbd class="ql-kbd">→</kbd> 切换 · ' : ""}<kbd class="ql-kbd">B</kbd> 收藏 · <kbd class="ql-kbd">Enter</kbd> 全文
          </span>
        </div>
        <div class="flex items-center gap-1.5">
          <a href="#/pack/${pack.id}" class="btn btn-primary btn-sm sm:hidden" id="qlOpenDetailMobile">看全文${isSingle ? "与板书" : ""} →</a>
          ${
            viewer.can_download
              ? '<button type="button" class="btn btn-primary btn-sm hidden sm:inline-flex" id="qlImportBtn">⚡ 下载并导入题有据</button>'
              : `<a href="#/pack/${pack.id}" class="btn btn-primary btn-sm hidden sm:inline-flex" id="qlActionLink">${paid ? "去购买解锁" : "登录后导入"}</a>`
          }
        </div>
      </footer>`;

    dialog.querySelector("[data-ql-close]").addEventListener("click", () => dialog.close());
    dialog.querySelector("#qlPrevBtn")?.addEventListener("click", () => prevId && openPackQuickLook(prevId));
    dialog.querySelector("#qlNextBtn")?.addEventListener("click", () => nextId && openPackQuickLook(nextId));
    dialog.querySelector("#qlPrevBtnMobile")?.addEventListener("click", () => prevId && openPackQuickLook(prevId));
    dialog.querySelector("#qlNextBtnMobile")?.addEventListener("click", () => nextId && openPackQuickLook(nextId));
    dialog.querySelector("#qlOpenDetail")?.addEventListener("click", () => dialog.close());
    dialog.querySelector("#qlOpenDetailMobile")?.addEventListener("click", () => dialog.close());
    dialog.querySelector("#qlActionLink")?.addEventListener("click", () => dialog.close());

    // 移动端左右滑动切换上一份 / 下一份
    const qlBody = dialog.querySelector("#qlScrollBody");
    if (qlBody && (prevId || nextId)) {
      let sx = 0;
      let sy = 0;
      qlBody.addEventListener("touchstart", (ev) => {
        if (ev.touches.length !== 1) return;
        sx = ev.touches[0].clientX;
        sy = ev.touches[0].clientY;
      }, { passive: true });
      qlBody.addEventListener("touchend", (ev) => {
        if (!ev.changedTouches.length) return;
        const dx = ev.changedTouches[0].clientX - sx;
        const dy = ev.changedTouches[0].clientY - sy;
        if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        if (dx < 0 && nextId) openPackQuickLook(nextId);
        else if (dx > 0 && prevId) openPackQuickLook(prevId);
      }, { passive: true });
    }
    dialog.querySelector("#qlNoteZoomBtn")?.addEventListener("click", () => openImageZoomModal(noteImgSrc, "作者 OneNote 思路试看"));
    dialog.querySelector("#qlImportBtn")?.addEventListener("click", (ev) =>
      busy(ev.currentTarget, triggerDesktopImport(pack.id, pack.title, null)),
    );
    dialog.querySelector("#qlBookmarkBtn")?.addEventListener("click", (ev) => {
      if (!state.user) {
        dialog.close();
        location.hash = `#/login?next=${encodeURIComponent(`#/pack/${pack.id}`)}`;
        return;
      }
      const btn = ev.currentTarget;
      busy(btn, async () => {
        const res = await api(`/api/packs/${pack.id}/bookmark`, { method: "POST", body: {} });
        btn.classList.toggle("btn-soft", res.bookmarked);
        btn.textContent = `${res.bookmarked ? "★ 已收藏" : "☆ 收藏"} (${res.bookmark_count})`;
        syncBookmarkButtons(pack.id, res.bookmarked, res.bookmark_count);
        toast(res.bookmarked ? "已加入收藏。" : "已取消收藏。", "success");
      });
    });
  } catch (error) {
    dialog.innerHTML = `<div class="p-8 text-center">
      <p class="text-sm text-rose-600">${escapeHtml(error.message || "预览加载失败。")}</p>
      <button type="button" class="btn btn-sm mt-4" data-ql-close>关闭</button>
    </div>`;
    dialog.querySelector("[data-ql-close]")?.addEventListener("click", () => dialog.close());
  }
}

export function bindQuickLookTriggers(root = document) {
  const queue = [...root.querySelectorAll("[data-pack-id]")].map((el) => el.dataset.packId).filter(Boolean);
  // 卡片悬停 / 按下即预取详情，点卡片或「快看」零延迟打开
  root.querySelectorAll("[data-pack-id]").forEach((card) => {
    const id = card.dataset.packId;
    if (!id) return;
    const warm = () => prefetchApi(`/api/packs/${id}`);
    card.addEventListener("pointerenter", warm, { passive: true });
    card.addEventListener("pointerdown", warm, { passive: true });
  });
  root.querySelectorAll("[data-quicklook]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPackQuickLook(btn.dataset.quicklook, queue);
    });
  });
  root.querySelectorAll("[data-card-bookmark]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = btn.dataset.cardBookmark;
      if (!state.user) {
        location.hash = `#/login?next=${encodeURIComponent(location.hash || "#/")}`;
        return;
      }
      busy(btn, async () => {
        const res = await api(`/api/packs/${id}/bookmark`, { method: "POST", body: {} });
        syncBookmarkButtons(id, res.bookmarked, res.bookmark_count);
        toast(res.bookmarked ? "已加入收藏。" : "已取消收藏。", "success");
      });
    });
  });
  root.querySelectorAll("img[data-onenote-fallback]").forEach((img) => {
    img.addEventListener("error", () => {
      const badge = document.createElement("span");
      badge.className = "grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-[#d9cfe7] bg-white text-lg text-[#6e50a3]";
      badge.textContent = "✎";
      img.replaceWith(badge);
    });
  });
}

export async function browseView() {
  const params = queryParams();
  const filters = {
    q: params.get("q") || "",
    stage: params.get("stage") || "",
    year: params.get("year") || "",
    price: params.get("price") || "",
    tag: params.get("tag") || "",
    kind: params.get("kind") || "",
    onenote: params.get("onenote") || "",
    original: params.get("original") || "",
    following: params.get("following") || "",
    bookmarked: params.get("bookmarked") || "",
    sort: params.get("sort") || "new",
    page: params.get("page") || "1",
  };
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
  const data = await apiCached(`/api/packs?${query}`);

  const stageCounts = {};
  const yearCounts = {};
  for (const row of data.facets || []) {
    if (row.stage) stageCounts[row.stage] = (stageCounts[row.stage] || 0) + row.n;
    if (row.year) yearCounts[row.year] = (yearCounts[row.year] || 0) + row.n;
  }
  const kc = data.kind_counts || { all: 0, pack: 0, single: 0, onenote: 0, original: 0 };
  const hotTags = data.hot_tags || [];
  const link = (changes) => {
    const next = new URLSearchParams(query);
    next.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const text = next.toString();
    return `#/${text ? `?${text}` : ""}`;
  };
  const filterItem = (label, count, changes, active) =>
    `<a href="${link(changes)}" class="filter-item ${active ? "is-active" : ""}"><span>${escapeHtml(label)}</span>${
      count !== undefined ? `<span class="text-xs text-slate-400 tabular-nums">${count}</span>` : ""
    }</a>`;
  const pillItem = (label, changes, active) =>
    `<a href="${link(changes)}" class="pill-filter ${active ? "is-active" : ""}">${escapeHtml(label)}</a>`;
  const years = Object.keys(yearCounts).sort((a, b) => b - a);
  const isSingleFeed = filters.kind === "single";

  const activeFilterPills = [];
  if (filters.q) activeFilterPills.push({ label: `关键词：${filters.q}`, clear: { q: "" } });
  if (filters.stage) activeFilterPills.push({ label: `学段：${filters.stage}`, clear: { stage: "" } });
  if (filters.price === "free") activeFilterPills.push({ label: "价格：免费", clear: { price: "" } });
  if (filters.price === "paid") activeFilterPills.push({ label: "价格：付费", clear: { price: "" } });
  if (filters.year) activeFilterPills.push({ label: `${filters.year} 年`, clear: { year: "" } });
  if (filters.tag) activeFilterPills.push({ label: `# ${filters.tag}`, clear: { tag: "" } });
  if (filters.onenote === "1") activeFilterPills.push({ label: "含 OneNote 思路", clear: { onenote: "" } });
  if (filters.original === "1") activeFilterPills.push({ label: "作者原创", clear: { original: "" } });
  if (filters.following === "1") activeFilterPills.push({ label: "我关注的老师", clear: { following: "" } });
  if (filters.bookmarked === "1") activeFilterPills.push({ label: "我的收藏", clear: { bookmarked: "" } });

  const headingTitle =
    filters.kind === "single"
      ? "好题与 OneNote 板书"
      : filters.kind === "pack"
        ? "精选专题题包"
        : "发现数学教研资产";
  const headingSub =
    filters.kind === "single"
      ? "一道好题配几页真实手写思考步骤，打开即读，一键导入题库留用。"
      : "干净公式、精裁配图、解析与手写思路，一键导入题有据即可组 A4/A3 卷。";

  let emptyMessage = "还没有符合条件的资源。";
  if (filters.following === "1") {
    emptyMessage = state.user ? "你关注的老师还没有发布公开内容，去「发现」逛逛个人教研室吧。" : "登录后可查看你关注的老师动态。";
  } else if (filters.bookmarked === "1") {
    emptyMessage = state.user ? "你还没有收藏题包或好题，点卡片右下角 ☆ 或「快看」即可收藏。" : "登录后可查看我的收藏。";
  }

  const mobileFilterCount =
    (filters.stage ? 1 : 0) +
    (filters.price ? 1 : 0) +
    (filters.year ? 1 : 0) +
    (filters.tag ? 1 : 0) +
    (filters.onenote === "1" ? 1 : 0) +
    (filters.original === "1" ? 1 : 0) +
    (filters.following === "1" ? 1 : 0) +
    (filters.bookmarked === "1" ? 1 : 0) +
    (filters.sort && filters.sort !== "new" ? 1 : 0);

  setView(`
    <!-- 移动端精简发现条：一屏直达真实题目，所有复杂筛选收入底部抽屉 -->
    <section class="mb-3.5 space-y-2.5 md:hidden">
      <div class="flex items-center gap-2">
        <form id="mobileSearchForm" class="relative min-w-0 flex-1">
          <svg class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input class="input rounded-xl pl-9 pr-8" id="mobileBrowseSearchInput" name="q" type="search" enterkeyhint="search" value="${escapeHtml(filters.q)}" placeholder="搜知识点、专题、题干…">
          ${filters.q ? '<button type="button" id="clearMobileBrowseSearch" class="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-base leading-none text-slate-400 active:bg-slate-100" aria-label="清空搜索">×</button>' : ""}
        </form>
        <button type="button" id="openMobileFilterBtn" class="mobile-filter-btn ${mobileFilterCount ? "has-active" : ""}" aria-label="打开筛选与排序">
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="20" y1="6" y2="6"/><line x1="7" x2="17" y1="12" y2="12"/><line x1="10" x2="14" y1="18" y2="18"/></svg>
          <span>筛选</span>
          ${mobileFilterCount ? `<span class="mobile-filter-count">${mobileFilterCount}</span>` : ""}
        </button>
      </div>

      <div class="h-scroll-rail" aria-label="快捷筛选">
        ${pillItem("最新", { sort: "" }, filters.sort === "new")}
        ${pillItem("最多下载", { sort: "popular" }, filters.sort === "popular")}
        ${pillItem("✎ 含板书", { onenote: filters.onenote === "1" ? "" : "1" }, filters.onenote === "1")}
        ${pillItem("✦ 原创", { original: filters.original === "1" ? "" : "1" }, filters.original === "1")}
        ${pillItem("免费", { price: filters.price === "free" ? "" : "free" }, filters.price === "free")}
        ${STAGES.slice(0, 3).map((s) => pillItem(s, { stage: filters.stage === s ? "" : s }, filters.stage === s)).join("")}
        ${state.user ? pillItem("★ 收藏", { bookmarked: filters.bookmarked === "1" ? "" : "1", following: "" }, filters.bookmarked === "1") : ""}
        ${state.user ? pillItem("关注", { following: filters.following === "1" ? "" : "1", bookmarked: "" }, filters.following === "1") : ""}
        ${hotTags.slice(0, 6).map((t) => pillItem(`# ${t.name}`, { tag: filters.tag === t.name ? "" : t.name }, filters.tag === t.name)).join("")}
      </div>

      ${
        activeFilterPills.length
          ? `<div class="h-scroll-rail text-xs">
              ${activeFilterPills
                .map((p) => `<a href="${link(p.clear)}" class="chip chip-teal shrink-0 py-1">${escapeHtml(p.label)} ✕</a>`)
                .join("")}
              <a href="${filters.kind ? `#/?kind=${encodeURIComponent(filters.kind)}` : "#/"}" class="shrink-0 px-1.5 py-1 text-xs font-medium text-slate-500 underline">重置</a>
            </div>`
          : ""
      }
    </section>

    <!-- 桌面端教研室案头发现区 -->
    <section class="discovery-band mb-6 hidden p-5 md:block">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div class="min-w-0">
          <h1 class="editorial-title text-2xl font-bold text-[#142638]">${headingTitle}</h1>
          <p class="mt-1 text-sm text-slate-500">${headingSub}</p>
        </div>
        <form id="searchForm" class="flex w-auto items-center gap-2">
          <div class="relative w-72">
            <input class="input pr-12" id="browseSearchInput" name="q" value="${escapeHtml(filters.q)}" placeholder="搜知识点、专题、题干关键词…">
            ${
              filters.q
                ? '<button type="button" id="clearBrowseSearch" class="absolute right-2.5 top-1/2 -translate-y-1/2 rounded px-1 text-sm text-slate-400 hover:text-slate-700" aria-label="清空搜索">×</button>'
                : '<kbd class="ql-kbd pointer-events-none absolute right-2.5 top-1/2 inline-flex -translate-y-1/2" aria-hidden="true">/</kbd>'
            }
          </div>
          <button class="btn btn-primary shrink-0" type="submit">搜索</button>
        </form>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3.5">
        <div class="kind-segment" role="tablist" aria-label="内容形态">
          <a href="${link({ kind: "" })}" class="kind-segment-item ${!filters.kind ? "is-active" : ""}">全部 <span class="kind-segment-count">${kc.all}</span></a>
          <a href="${link({ kind: "pack" })}" class="kind-segment-item ${filters.kind === "pack" ? "is-active" : ""}">精选专题 <span class="kind-segment-count">${kc.pack}</span></a>
          <a href="${link({ kind: "single" })}" class="kind-segment-item ${filters.kind === "single" ? "is-active" : ""}">好题板书 <span class="kind-segment-count">${kc.single}</span></a>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          ${pillItem(`✎ 含 OneNote${kc.onenote ? ` (${kc.onenote})` : ""}`, { onenote: filters.onenote === "1" ? "" : "1" }, filters.onenote === "1")}
          ${pillItem(`✦ 原创${kc.original ? ` (${kc.original})` : ""}`, { original: filters.original === "1" ? "" : "1" }, filters.original === "1")}
          ${state.user ? pillItem("我关注的老师", { following: filters.following === "1" ? "" : "1", bookmarked: "" }, filters.following === "1") : ""}
          ${state.user ? pillItem("★ 我的收藏", { bookmarked: filters.bookmarked === "1" ? "" : "1", following: "" }, filters.bookmarked === "1") : ""}
        </div>

        <div class="ml-auto flex shrink-0 items-center gap-1 text-xs">
          <a href="${link({ sort: "" })}" class="nav-link min-h-[30px] px-2 py-1 text-xs ${filters.sort === "new" ? "is-active" : ""}">最新</a>
          <a href="${link({ sort: "popular" })}" class="nav-link min-h-[30px] px-2 py-1 text-xs ${filters.sort === "popular" ? "is-active" : ""}">最多下载</a>
          <a href="${link({ sort: "bookmarked" })}" class="nav-link min-h-[30px] px-2 py-1 text-xs ${filters.sort === "bookmarked" ? "is-active" : ""}">最多收藏</a>
        </div>
      </div>

      ${
        hotTags.length || filters.tag
          ? `<div class="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
              <span class="shrink-0 text-slate-400">热门考点：</span>
              ${filters.tag && !hotTags.some((t) => t.name === filters.tag) ? `<a href="${link({ tag: "" })}" class="pill-filter is-active"># ${escapeHtml(filters.tag)} ✕</a>` : ""}
              ${hotTags
                .map((t) =>
                  pillItem(
                    `# ${t.name}`,
                    { tag: filters.tag === t.name ? "" : t.name },
                    filters.tag === t.name,
                  ),
                )
                .join("")}
            </div>`
          : ""
      }

      ${
        activeFilterPills.length
          ? `<div class="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 text-xs">
              <span class="text-slate-400">已选条件：</span>
              ${activeFilterPills
                .map((p) => `<a href="${link(p.clear)}" class="chip chip-teal hover:bg-[#d8efeb]">${escapeHtml(p.label)} ✕</a>`)
                .join("")}
              <a href="${filters.kind ? `#/?kind=${encodeURIComponent(filters.kind)}` : "#/"}" class="ml-1 text-xs font-medium text-slate-500 hover:text-[#0e786f] underline">重置筛选</a>
            </div>`
          : ""
      }
    </section>

    <div class="grid gap-6 md:grid-cols-[192px_1fr]">
      <aside class="hidden space-y-5 text-sm md:block">
        <div class="space-y-0.5">
          <div class="label px-2.5">学段</div>
          ${filterItem("全部学段", undefined, { stage: "" }, !filters.stage)}
          ${STAGES.map((s) => filterItem(s, stageCounts[s] || 0, { stage: s }, filters.stage === s)).join("")}
        </div>
        <div class="space-y-0.5">
          <div class="label px-2.5">价格</div>
          ${filterItem("全部价格", undefined, { price: "" }, !filters.price)}
          ${filterItem("免费共享", undefined, { price: "free" }, filters.price === "free")}
          ${filterItem("原创付费", undefined, { price: "paid" }, filters.price === "paid")}
        </div>
        ${
          years.length
            ? `<div class="space-y-0.5">
                <div class="label px-2.5">年份</div>
                ${filterItem("全部年份", undefined, { year: "" }, !filters.year)}
                ${years.map((y) => filterItem(`${y} 年`, yearCounts[y], { year: y }, filters.year === y)).join("")}
              </div>`
            : ""
        }
        <div class="card p-3.5 text-xs leading-5 text-slate-500">
          <div class="font-semibold text-[#142638]">分享你的好题与专题</div>
          <p class="mt-1">桌面端右键单题或文件夹即可一键发布，原创专题支持零抽成定价。</p>
          <a href="#/upload" class="btn btn-soft btn-sm mt-2.5 w-full">发布资源</a>
        </div>
      </aside>

      <section class="min-w-0">
        ${
          data.packs.length
            ? isSingleFeed
              ? `<div class="grid grid-cols-1 gap-3.5 sm:gap-4 lg:grid-cols-2">${data.packs.map(singleFeedCard).join("")}</div>`
              : `<div class="grid grid-cols-1 gap-3.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">${data.packs.map(packCard).join("")}</div>`
            : `<div class="card p-8 text-center text-sm text-slate-500 sm:p-10">
                <p>${escapeHtml(emptyMessage)}</p>
                <div class="mt-4 flex flex-wrap justify-center gap-2">
                  ${activeFilterPills.length ? '<a href="#/" class="btn">查看全部资源</a>' : ""}
                  ${state.user ? '<a href="#/upload" class="btn btn-primary">发布第一份</a>' : '<a href="#/login" class="btn btn-primary">登录并参与分享</a>'}
                </div>
              </div>`
        }
        <div class="mt-6 flex justify-center gap-2">
          ${data.page > 1 ? `<a class="btn flex-1 sm:flex-none" href="${link({ page: String(data.page - 1) })}">上一页</a>` : ""}
          ${data.has_more ? `<a class="btn flex-1 sm:flex-none" href="${link({ page: String(data.page + 1) })}">下一页</a>` : ""}
        </div>
      </section>
    </div>`);

  document.getElementById("searchForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    location.hash = link({ q: new FormData(event.target).get("q").trim() });
  });
  document.getElementById("mobileSearchForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    location.hash = link({ q: new FormData(event.target).get("q").trim() });
  });
  const searchInput = document.getElementById("browseSearchInput");
  searchInput?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (searchInput.value.trim()) {
      searchInput.value = "";
      if (filters.q) location.hash = link({ q: "" });
    } else {
      searchInput.blur();
    }
  });
  document.getElementById("clearBrowseSearch")?.addEventListener("click", () => {
    location.hash = link({ q: "" });
  });
  document.getElementById("clearMobileBrowseSearch")?.addEventListener("click", () => {
    location.hash = link({ q: "" });
  });
  document.getElementById("openMobileFilterBtn")?.addEventListener("click", () => {
    openMobileFilterSheet({ filters, stageCounts, yearCounts, years, hotTags, kc, link });
  });
  bindQuickLookTriggers();
}

function openMobileFilterSheet({ filters, stageCounts, yearCounts, years, hotTags, kc, link }) {
  let dialog = document.getElementById("mobileFilterDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "mobileFilterDialog";
    dialog.className = "tyj-dialog";
    dialog.setAttribute("aria-label", "筛选与排序");
    document.body.append(dialog);
  }
  const draft = { ...filters };
  const chip = (group, val, label, active) =>
    `<button type="button" class="filter-sheet-chip ${active ? "is-active" : ""}" data-fg="${group}" data-fv="${escapeHtml(val)}">${escapeHtml(label)}</button>`;

  const renderSheet = () => {
    dialog.innerHTML = `
      <div class="mobile-sheet-handle" aria-hidden="true"></div>
      <header class="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <h3 class="text-base font-semibold text-[#142638]">筛选与排序</h3>
        <button type="button" class="btn btn-sm" data-close-filter>关闭</button>
      </header>
      <div class="max-h-[64dvh] space-y-5 overflow-y-auto px-4 py-4">
        <div>
          <div class="filter-sheet-group-title">排序方式</div>
          <div class="filter-sheet-grid">
            ${chip("sort", "new", "最新发布", draft.sort === "new" || !draft.sort)}
            ${chip("sort", "popular", "最多下载", draft.sort === "popular")}
            ${chip("sort", "bookmarked", "最多收藏", draft.sort === "bookmarked")}
          </div>
        </div>
        <div>
          <div class="filter-sheet-group-title">学段</div>
          <div class="filter-sheet-grid">
            ${chip("stage", "", "全部学段", !draft.stage)}
            ${STAGES.map((s) => chip("stage", s, `${s}${stageCounts[s] ? ` (${stageCounts[s]})` : ""}`, draft.stage === s)).join("")}
          </div>
        </div>
        <div>
          <div class="filter-sheet-group-title">价格</div>
          <div class="filter-sheet-grid">
            ${chip("price", "", "全部价格", !draft.price)}
            ${chip("price", "free", "免费共享", draft.price === "free")}
            ${chip("price", "paid", "原创付费", draft.price === "paid")}
          </div>
        </div>
        <div>
          <div class="filter-sheet-group-title">内容特色</div>
          <div class="filter-sheet-grid">
            ${chip("onenote", draft.onenote === "1" ? "" : "1", `✎ 含 OneNote${kc.onenote ? ` (${kc.onenote})` : ""}`, draft.onenote === "1")}
            ${chip("original", draft.original === "1" ? "" : "1", `✦ 作者原创${kc.original ? ` (${kc.original})` : ""}`, draft.original === "1")}
            ${state.user ? chip("following", draft.following === "1" ? "" : "1", "我关注的老师", draft.following === "1") : ""}
            ${state.user ? chip("bookmarked", draft.bookmarked === "1" ? "" : "1", "★ 我的收藏", draft.bookmarked === "1") : ""}
          </div>
        </div>
        ${
          years.length
            ? `<div>
                <div class="filter-sheet-group-title">年份</div>
                <div class="filter-sheet-grid">
                  ${chip("year", "", "全部年份", !draft.year)}
                  ${years.map((y) => chip("year", y, `${y} 年 (${yearCounts[y]})`, draft.year === y)).join("")}
                </div>
              </div>`
            : ""
        }
        ${
          hotTags.length
            ? `<div>
                <div class="filter-sheet-group-title">热门考点</div>
                <div class="filter-sheet-grid">
                  ${hotTags.map((t) => chip("tag", draft.tag === t.name ? "" : t.name, `# ${t.name}`, draft.tag === t.name)).join("")}
                </div>
              </div>`
            : ""
        }
      </div>
      <footer class="flex items-center gap-2.5 border-t border-slate-100 bg-white px-4 py-3">
        <button type="button" class="btn flex-1" id="resetMobileFilterBtn">重置条件</button>
        <button type="button" class="btn btn-primary flex-[2]" id="applyMobileFilterBtn">查看结果</button>
      </footer>`;

    dialog.querySelector("[data-close-filter]")?.addEventListener("click", () => dialog.close());
    dialog.querySelectorAll("[data-fg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const g = btn.dataset.fg;
        const v = btn.dataset.fv;
        draft[g] = v;
        if (g === "following" && v === "1") draft.bookmarked = "";
        if (g === "bookmarked" && v === "1") draft.following = "";
        renderSheet();
      });
    });
    dialog.querySelector("#resetMobileFilterBtn")?.addEventListener("click", () => {
      dialog.close();
      location.hash = filters.kind ? `#/?kind=${encodeURIComponent(filters.kind)}` : "#/";
    });
    dialog.querySelector("#applyMobileFilterBtn")?.addEventListener("click", () => {
      dialog.close();
      location.hash = link({
        sort: draft.sort === "new" ? "" : draft.sort,
        stage: draft.stage,
        price: draft.price,
        year: draft.year,
        tag: draft.tag,
        onenote: draft.onenote,
        original: draft.original,
        following: draft.following,
        bookmarked: draft.bookmarked,
      });
    });
  };

  renderSheet();
  dialog.onclick = (ev) => { if (ev.target === dialog) dialog.close(); };
  dialog.showModal();
}

function sampleHtml(sample, index) {
  const options = sample.options.length
    ? `<ol class="mt-2 grid gap-1 sm:grid-cols-2">${sample.options
        .map((o) => `<li class="flex gap-1.5"><span class="font-medium text-[#0e786f]">${escapeHtml(o.key)}.</span><span>${renderMathText(o.text)}</span></li>`)
        .join("")}</ol>`
    : "";
  return `<div class="border-t border-slate-100 py-4 first:border-t-0">
    <div class="mb-1 flex items-center gap-2 text-xs text-slate-400">
      <span>第 ${escapeHtml(sample.number || index + 1)} 题</span><span class="chip">${escapeHtml(typeName(sample.question_type))}</span>
      ${sample.figures ? `<span>含 ${sample.figures} 张配图（导入后可见）</span>` : ""}</div>
    <div class="text-[15px] leading-7 text-[#142638]">${renderMathText(sample.stem) || '<span class="text-slate-400">（原图题，导入后查看）</span>'}</div>
    ${options}</div>`;
}

function packCommentsListHtml(comments, pack, viewer) {
  return (
    (comments || [])
      .map((c) => {
        const canDelete = Boolean(
          state.user && (state.user.role === "admin" || state.user.id === c.author_id || viewer.can_manage),
        );
        const isErrata = c.kind === "errata";
        return `<li class="rounded-xl border border-slate-100 p-3.5 ${isErrata ? "errata-card" : "bg-white"}">
          <div class="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            ${avatar(c.author_name || c.author_username, "h-6 w-6 text-[11px]")}
            <a href="#/u/${encodeURIComponent(c.author_username)}" class="font-medium text-slate-700 hover:text-[#0e786f]">${escapeHtml(c.author_name || c.author_username)}</a>
            ${c.author_id === pack.author_id ? '<span class="chip chip-teal">作者</span>' : ""}
            ${isErrata ? '<span class="chip chip-amber font-medium">勘误反馈</span>' : ""}
            <span>${timeAgo(c.created_at)}</span>
            ${canDelete ? `<button type="button" class="ml-auto text-slate-400 hover:text-rose-600" data-del-pack-comment="${c.id}">删除</button>` : ""}
          </div>
          <div class="prose-lite mt-2 text-sm">${renderMarkdown(c.body)}</div>
        </li>`;
      })
      .join("") || '<li class="py-3 text-sm text-slate-400">还没有留言，来留下第一条反馈吧。</li>'
  );
}

function packCommentsHtml(comments, pack, viewer) {
  return `<section class="card p-4 sm:p-6" id="packCommentsSection">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-semibold text-[#142638]">留言与勘误 <span id="packCommentsCount" class="text-xs font-normal text-slate-400">${comments.length}</span></h2>
      <span class="text-xs text-slate-400">发现题目笔误可标记为「勘误反馈」提醒作者修订</span>
    </div>
    ${
      state.user && pack.status === "approved"
        ? `<form id="packCommentForm" class="mt-3 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div class="flex flex-wrap items-center gap-2">
                <label class="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1 has-[:checked]:border-[#0e786f] has-[:checked]:bg-[#ecf7f5] has-[:checked]:text-[#0e786f]">
                  <input type="radio" name="kind" value="comment" class="sr-only" checked>💬 交流致谢
                </label>
                <label class="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1 has-[:checked]:border-amber-500 has-[:checked]:bg-amber-50 has-[:checked]:text-amber-800">
                  <input type="radio" name="kind" value="errata" class="sr-only">🔧 勘误反馈
                </label>
              </div>
              <button type="button" class="text-xs text-[#0e786f] hover:underline" id="toggleCommentPreview">预览公式</button>
            </div>
            <textarea class="input" id="packCommentInput" name="body" rows="3" maxlength="2000" required placeholder="写下使用反馈、一题多解思路，或指出某题笔误（支持 $公式$，Ctrl+Enter 快速发表）…"></textarea>
            <div id="packCommentPreview" class="prose-lite hidden rounded-xl border border-dashed border-slate-200 bg-[#fafcfd] p-3 text-sm"></div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] text-slate-400"><span id="packCommentCharCount">0</span> / 2000 · <kbd class="ql-kbd">Ctrl</kbd>+<kbd class="ql-kbd">Enter</kbd> 发表</span>
              <button class="btn btn-primary btn-sm" type="submit">发表留言</button>
            </div>
          </form>`
        : pack.status === "approved"
          ? `<p class="mt-3 text-sm text-slate-500"><a class="text-[#0e786f] font-medium hover:underline" href="#/login?next=${encodeURIComponent(location.hash)}">登录</a>后可发表留言或反馈勘误。</p>`
          : ""
    }
    <ul id="packCommentsList" class="mt-4 space-y-2.5">${packCommentsListHtml(comments, pack, viewer)}</ul>
  </section>`;
}

export async function packDetailView(id, { preserveScroll = false } = {}) {
  const data = await apiCached(`/api/packs/${id}`);
  const { pack, preview, viewer, author } = data;
  const paid = pack.price_cents > 0;
  const single = pack.question_count === 1 && preview?.samples?.length === 1;
  const types = preview
    ? Object.entries(preview.question_types)
        .map(([key, n]) => `<span class="chip">${escapeHtml(typeName(key))} ${n}</span>`)
        .join("")
    : "";
  const tags = String(pack.tags_text || "")
    .split(",")
    .filter(Boolean)
    .map((tag) => `<a href="#/?tag=${encodeURIComponent(tag)}" class="chip hover:bg-[#ecf7f5] hover:text-[#0e786f]"># ${escapeHtml(tag)}</a>`)
    .join("");
  const specialtyTags = String(author?.specialty_tags || "")
    .split(",")
    .filter(Boolean)
    .map((t) => `<span class="chip">${escapeHtml(t)}</span>`)
    .join("");

  let action;
  if (pack.r2_purged_at) {
    action = `<div class="rounded-lg bg-slate-100 p-3 text-sm text-slate-600">这份题包文件已被清理释放空间。</div>`;
  } else if (pack.status !== "approved") {
    action = `<div class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">${statusChip(pack.status)}
      <span class="ml-1">${pack.status === "pending" ? "管理员审核通过后才会公开。" : escapeHtml(pack.review_note || "")}</span></div>`;
  } else if (viewer.can_download) {
    action = `<button class="btn btn-primary w-full py-2.5" id="desktopImportBtn">⚡ 下载并导入到题有据</button>
      <div class="mt-2 flex items-center justify-between text-xs text-slate-500">
        <button type="button" class="text-[#0e786f] hover:underline" id="downloadBtn">仅下载题包文件 (.zip)</button>
        <span>只增不减 · 可撤销</span>
      </div>
      <p id="desktopImportHint" class="mt-2 hidden rounded-lg bg-[#ecf7f5] p-2.5 text-xs text-[#0a625b]"></p>`;
  } else if (!state.user) {
    action = `<a class="btn btn-primary w-full py-2.5" href="#/login?next=${encodeURIComponent(location.hash)}">登录后${paid ? "购买" : "下载"}</a>`;
  } else {
    action = purchaseHtml(pack, data.payment, data.my_request);
  }

  const stats = preview?.stats;
  const qualityBar =
    preview && !single
      ? `<div class="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-100 bg-[#fafcfd] p-3 text-xs sm:grid-cols-4">
          <div><div class="text-slate-400">题目数</div><div class="mt-0.5 text-sm font-semibold text-[#142638] tabular-nums">${pack.question_count} 题</div></div>
          <div><div class="text-slate-400">解析覆盖</div><div class="mt-0.5 text-sm font-semibold text-[#142638] tabular-nums">${stats ? `${Math.min(100, Math.round((stats.answered / Math.max(1, pack.question_count)) * 100))}%（${stats.answered} 题）` : "见包内"}</div></div>
          <div><div class="text-slate-400">配图题目</div><div class="mt-0.5 text-sm font-semibold text-[#142638] tabular-nums">${stats ? `${stats.with_figures} 题` : "见预览"}</div></div>
          <div><div class="text-slate-400">OneNote 思路</div><div class="mt-0.5 text-sm font-semibold ${preview.has_onenote_notes ? "text-[#6e50a3]" : "text-slate-500"} tabular-nums">${preview.has_onenote_notes ? `${preview.onenote_count || 1} 题` : "无"}</div></div>
        </div>`
      : "";

  const trustLine =
    paid && author && author.granted_count > 0
      ? `<div class="mt-3 rounded-lg bg-[#ecf7f5] px-3 py-2 text-xs text-[#0a625b]">
          已核对开通 <strong>${author.granted_count}</strong> 次${author.avg_grant_minutes ? ` · 近 90 天平均 <strong>${formatResponseMinutes(author.avg_grant_minutes)}</strong> 开通` : ""}
        </div>`
      : "";

  const isOwnPack = Boolean(state.user && state.user.username === pack.author_username);

  setView(
    `
    <div class="mb-4 flex items-center justify-between gap-2 text-xs text-slate-500">
      <a href="${escapeHtml(state.lastBrowseHash || "#/")}" class="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white hover:text-[#0e786f]">← ${escapeHtml(backToBrowseLabel())}</a>
      <span class="hidden text-slate-400 sm:inline">短链：${escapeHtml(shareUrlForPack(pack.id))}</span>
    </div>
    <div class="grid gap-6 lg:grid-cols-[1fr_328px]">
      <div class="min-w-0 space-y-5">
        <section class="card p-4 sm:p-6">
          <div class="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
            ${pack.stage ? `<span class="chip">${escapeHtml(pack.stage)}</span>` : ""}
            ${pack.subject ? `<span class="chip">${escapeHtml(pack.subject)}</span>` : ""}
            ${pack.year ? `<span class="chip">${pack.year} 年</span>` : ""}
            ${pack.originality === "original" ? '<span class="chip chip-teal font-medium">作者声明原创</span>' : '<span class="chip">整理汇编</span>'}
            ${pack.include_originals ? '<span class="chip bg-sky-50 text-sky-700">含原卷</span>' : '<span class="chip">不含原卷</span>'}
            ${preview?.has_onenote_notes ? `<span class="chip chip-plum">✎ 含作者 OneNote 思路${preview.onenote_count ? `（${preview.onenote_count} 题）` : ""}</span>` : ""}
          </div>
          <h1 class="editorial-title mt-2.5 text-xl font-bold text-[#142638] sm:text-2xl ${single ? "single-share-title" : ""}">${escapeHtml(pack.title)}</h1>
          <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2 text-sm text-slate-500">
              ${avatar(pack.author_name)}
              <a href="#/u/${encodeURIComponent(pack.author_username)}" class="font-medium text-[#142638] hover:text-[#0e786f]">${escapeHtml(pack.author_name)}</a>
              ${author?.trusted_author ? '<span class="chip chip-teal">✓ 可信作者</span>' : ""}
              <span class="text-xs text-slate-400">· ${timeAgo(pack.created_at)}</span>
            </div>
            ${
              pack.status === "approved"
                ? `<div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" class="btn btn-sm ${viewer.bookmarked ? "btn-soft" : ""}" id="packBookmarkBtn">${viewer.bookmarked ? "★ 已收藏" : "☆ 收藏"} <span id="packBookmarkCount">${pack.bookmark_count || 0}</span></button>
                    <button type="button" class="btn btn-sm" id="packCopyShareBtn">复制分享短链</button>
                    <button type="button" class="btn btn-sm" id="packPosterBtn">生成分享图</button>
                  </div>`
                : ""
            }
          </div>
          ${qualityBar}
          ${pack.description ? `<div class="prose-lite mt-4">${renderMarkdown(pack.description)}</div>` : ""}
          ${tags ? `<div class="mt-4 flex flex-wrap gap-1.5">${tags}</div>` : ""}
        </section>
        ${
          single
            ? singleQuestionHtml(preview)
            : preview
              ? `<section class="card p-4 sm:p-6">
                  <div class="flex flex-wrap items-baseline justify-between gap-2"><h2 class="font-semibold text-[#142638]">题目预览</h2>
                    <span class="text-xs text-slate-400">只展示前 ${preview.samples.length} 道题的题干，预览不含答案与解析</span></div>
                  <div class="mt-3 flex flex-wrap gap-1.5">${types}</div>
                  <div class="mt-2">${preview.samples.map(sampleHtml).join("") || '<p class="py-4 text-sm text-slate-400">没有可预览的题目。</p>'}</div>
                  ${
                    preview.onenote_preview
                      ? `<div class="mt-4 rounded-xl border border-[#e4dcf0] bg-[#f6f3fb]/70 p-3.5">
                          <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-[#51406c]">
                            <span>✎ 作者 OneNote 思考与做题步骤试看</span>
                            <span class="text-[#7a6c8e]">点击放大 · 导入题有据看全部高清步骤</span>
                          </div>
                          <button type="button" class="block w-full cursor-zoom-in text-left" id="packOneNoteZoomBtn">
                            <img src="${preview.onenote_preview}" alt="作者 OneNote 思路试看" class="max-h-72 rounded-lg border border-[#e4dcf0] bg-white">
                          </button>
                        </div>`
                      : ""
                  }
                </section>`
              : ""
        }
        ${packCommentsHtml(data.comments || [], pack, viewer)}
        <section class="card p-4 sm:p-6">
          <div class="flex flex-wrap items-center justify-between gap-2"><h2 class="font-semibold text-[#142638]">相关教学心得</h2>
            ${state.user && pack.status === "approved" ? `<a class="btn btn-sm" href="#/posts/new?pack=${pack.id}">写心得</a>` : ""}</div>
          <ul class="mt-2 text-sm">${
            data.posts
              .map(
                (p) => `<li class="flex flex-wrap justify-between gap-2 border-t border-slate-100 py-2.5">
                  <a href="#/post/${p.id}" class="hover:text-[#0e786f]">${escapeHtml(p.title)}</a>
                  <span class="text-xs text-slate-400">${escapeHtml(p.author_name)} · ${p.like_count} 赞</span></li>`,
              )
              .join("") || '<li class="py-2 text-slate-400">还没有人写心得。</li>'
          }</ul>
        </section>
      </div>

      <aside class="min-w-0 space-y-5">
        <section class="card p-4 sm:p-5" id="packActionCard">
          ${pack.has_cover && !single ? `<button type="button" id="packCoverZoomBtn" class="mb-4 block w-full cursor-zoom-in"><img src="/api/packs/${pack.id}/cover" alt="" class="w-full rounded-xl border border-slate-100"></button>` : ""}
          <div class="text-2xl font-bold ${paid ? "text-[#b4690e]" : "text-[#0e786f]"}">${priceLabel(pack.price_cents)}</div>
          <dl class="mt-3 grid grid-cols-2 gap-y-1.5 text-sm text-slate-500">
            <dt>题目</dt><dd class="text-right font-medium text-[#142638] tabular-nums">${pack.question_count} 道</dd>
            <dt>资料</dt><dd class="text-right font-medium text-[#142638] tabular-nums">${pack.paper_count} 份</dd>
            <dt>大小</dt><dd class="text-right font-medium text-[#142638] tabular-nums">${megabytes(pack.size)}</dd>
            <dt>导入 / 下载</dt><dd class="text-right font-medium text-[#142638] tabular-nums">${pack.downloads} 次</dd>
          </dl>
          ${trustLine}
          <div class="mt-4">${action}</div>
          ${viewer.owned && paid && !viewer.can_manage ? '<p class="mt-2 text-xs text-[#0e786f]">你已拥有这份题包，可随时下载导入。</p>' : ""}
        </section>

        ${
          author
            ? `<section class="card p-4 sm:p-5">
                <div class="flex items-center gap-3">
                  ${avatar(author.display_name, "h-10 w-10 text-sm")}
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <a href="#/u/${encodeURIComponent(author.username)}" class="truncate font-semibold text-[#142638] hover:text-[#0e786f]">${escapeHtml(author.display_name)}</a>
                      ${author.trusted_author ? '<span class="chip chip-teal">✓</span>' : ""}
                    </div>
                    <div class="text-xs text-slate-400"><span id="authorFollowerCount">${author.follower_count || 0}</span> 位老师关注</div>
                  </div>
                </div>
                ${author.bio ? `<p class="mt-3 text-xs leading-5 text-slate-500">${escapeHtml(author.bio)}</p>` : ""}
                ${specialtyTags ? `<div class="mt-2.5 flex flex-wrap gap-1">${specialtyTags}</div>` : ""}
                <div class="mt-3.5 flex gap-2">
                  ${!isOwnPack ? `<button type="button" class="btn btn-sm flex-1 ${viewer.following_author ? "btn-soft" : "btn-primary"}" id="followAuthorBtn">${viewer.following_author ? "已关注" : "+ 关注老师"}</button>` : ""}
                  <a href="#/u/${encodeURIComponent(author.username)}" class="btn btn-sm flex-1">进入教研室 →</a>
                </div>
              </section>`
            : ""
        }

        ${viewer.can_manage ? manageHtml(pack) : ""}
        ${state.user && !viewer.can_manage ? `<button class="btn btn-danger w-full" id="reportBtn">举报这份题包</button>` : ""}
      </aside>
    </div>
    ${
      pack.status === "approved" && !pack.r2_purged_at
        ? `<div class="mobile-detail-dock lg:hidden" id="mobileDetailDock" role="region" aria-label="快捷操作栏">
            <button type="button" class="mobile-dock-icon-btn ${viewer.bookmarked ? "is-saved" : ""}" id="mobileDockBookmarkBtn" aria-pressed="${Boolean(viewer.bookmarked)}">
              <span class="text-base leading-none">${viewer.bookmarked ? "★" : "☆"}</span>
              <span id="mobileDockBookmarkLabel">${viewer.bookmarked ? "已收藏" : "收藏"}</span>
            </button>
            <button type="button" class="mobile-dock-icon-btn" id="mobileDockShareBtn">
              <svg class="h-[18px] w-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/></svg>
              <span>分享</span>
            </button>
            <div class="mx-0.5 flex flex-col items-end justify-center pr-1 text-right">
              <span class="text-sm font-bold leading-tight ${paid ? "text-[#b4690e]" : "text-[#0e786f]"}">${priceLabel(pack.price_cents)}</span>
              <span class="text-[10.5px] leading-tight text-slate-400 tabular-nums">${pack.question_count} 题</span>
            </div>
            ${
              viewer.can_download
                ? '<button type="button" class="btn btn-primary flex-1 font-semibold" id="mobileDockPrimaryBtn">获取 / 下载题包</button>'
                : !state.user
                  ? `<a class="btn btn-primary flex-1 font-semibold" href="#/login?next=${encodeURIComponent(location.hash)}">登录后${paid ? "购买" : "下载"}</a>`
                  : '<button type="button" class="btn btn-primary flex-1 font-semibold" id="mobileDockBuyBtn">去购买解锁</button>'
            }
          </div>`
        : ""
    }`,
    { preserveScroll },
  );

  document.getElementById("mobileDockBuyBtn")?.addEventListener("click", () => {
    document.getElementById("packActionCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  document.getElementById("mobileDockShareBtn")?.addEventListener("click", () => openSharePosterModal({ pack, preview, author }));
  document.getElementById("mobileDockPrimaryBtn")?.addEventListener("click", () => {
    openMobileGetPackSheet({ pack });
  });
  document.getElementById("packOneNoteZoomBtn")?.addEventListener("click", () => {
    if (preview?.onenote_preview) openImageZoomModal(preview.onenote_preview, "作者 OneNote 思路试看");
  });
  document.getElementById("packCoverZoomBtn")?.addEventListener("click", () => {
    openImageZoomModal(`/api/packs/${pack.id}/cover`, `${pack.title} · 封面`);
  });
  document.getElementById("desktopImportBtn")?.addEventListener("click", (event) =>
    busy(event.currentTarget, triggerDesktopImport(pack.id, pack.title, document.getElementById("desktopImportHint"))),
  );
  if (single) bindSingleQuestionImages();

  const copyShare = (btn) => async () => {
    await navigator.clipboard.writeText(shareUrlForPack(pack.id));
    flashButtonLabel(btn, "已复制短链 ✓");
    toast("已复制分享短链（发微信/QQ 会带题目卡片预览）。", "success");
  };
  document.getElementById("packCopyShareBtn")?.addEventListener("click", (ev) => busy(ev.currentTarget, copyShare(ev.currentTarget)));
  document.getElementById("singleQuestionCopyLink")?.addEventListener("click", (ev) => busy(ev.currentTarget, copyShare(ev.currentTarget)));

  const openPoster = () => openSharePosterModal({ pack, preview, author });
  document.getElementById("packPosterBtn")?.addEventListener("click", openPoster);
  document.getElementById("singleQuestionPosterBtn")?.addEventListener("click", openPoster);

  const toggleDetailBookmark = (btn) => {
    if (!state.user) {
      location.hash = `#/login?next=${encodeURIComponent(location.hash)}`;
      return;
    }
    busy(btn, async () => {
      const res = await api(`/api/packs/${pack.id}/bookmark`, { method: "POST", body: {} });
      const topBtn = document.getElementById("packBookmarkBtn");
      if (topBtn) {
        topBtn.classList.toggle("btn-soft", res.bookmarked);
        topBtn.innerHTML = `${res.bookmarked ? "★ 已收藏" : "☆ 收藏"} <span id="packBookmarkCount">${res.bookmark_count}</span>`;
      }
      const dockBtn = document.getElementById("mobileDockBookmarkBtn");
      if (dockBtn) {
        dockBtn.classList.toggle("is-saved", res.bookmarked);
        dockBtn.setAttribute("aria-pressed", String(res.bookmarked));
        dockBtn.innerHTML = `<span class="text-base leading-none">${res.bookmarked ? "★" : "☆"}</span><span id="mobileDockBookmarkLabel">${res.bookmarked ? "已收藏" : "收藏"}</span>`;
      }
      toast(res.bookmarked ? "已收藏到「题包与收藏」。" : "已取消收藏。", "success");
    });
  };
  document.getElementById("packBookmarkBtn")?.addEventListener("click", (ev) => toggleDetailBookmark(ev.currentTarget));
  document.getElementById("mobileDockBookmarkBtn")?.addEventListener("click", (ev) => toggleDetailBookmark(ev.currentTarget));

  document.getElementById("followAuthorBtn")?.addEventListener("click", (ev) => {
    if (!state.user) {
      location.hash = `#/login?next=${encodeURIComponent(location.hash)}`;
      return;
    }
    const btn = ev.currentTarget;
    busy(btn, async () => {
      const res = await api(`/api/users/${encodeURIComponent(author.username)}/follow`, { method: "POST", body: {} });
      btn.classList.toggle("btn-soft", res.following);
      btn.classList.toggle("btn-primary", !res.following);
      btn.textContent = res.following ? "已关注" : "+ 关注老师";
      const fc = document.getElementById("authorFollowerCount");
      if (fc) fc.textContent = String(res.follower_count);
      toast(res.following ? `已关注 ${author.display_name}。` : "已取消关注。", "success");
    });
  });

  // 就地刷新留言列表（不整页重绘、不跳回页面顶部）
  const refreshCommentsInPlace = async () => {
    invalidateApiCache(`/api/packs/${id}`);
    const latest = await api(`/api/packs/${id}`);
    const listEl = document.getElementById("packCommentsList");
    const countEl = document.getElementById("packCommentsCount");
    if (listEl) listEl.innerHTML = packCommentsListHtml(latest.comments || [], latest.pack, latest.viewer);
    if (countEl) countEl.textContent = String((latest.comments || []).length);
    bindCommentDeletes();
  };

  const bindCommentDeletes = () => {
    document.querySelectorAll("[data-del-pack-comment]").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (!window.confirm("删除这条留言？")) return;
        busy(btn, async () => {
          await api(`/api/pack-comments/${btn.dataset.delPackComment}`, { method: "DELETE" });
          toast("已删除。");
          await refreshCommentsInPlace();
        });
      }),
    );
  };
  bindCommentDeletes();

  const commentForm = document.getElementById("packCommentForm");
  const commentInput = document.getElementById("packCommentInput");
  const commentPreview = document.getElementById("packCommentPreview");
  const charCount = document.getElementById("packCommentCharCount");
  const togglePreviewBtn = document.getElementById("toggleCommentPreview");
  if (commentInput) {
    const syncPreview = () => {
      if (charCount) charCount.textContent = String(commentInput.value.length);
      if (commentPreview && !commentPreview.classList.contains("hidden")) {
        commentPreview.innerHTML = renderMarkdown(commentInput.value) || '<span class="text-slate-400">输入文字或 $公式$ 即可实时预览…</span>';
      }
    };
    commentInput.addEventListener("input", syncPreview);
    commentInput.addEventListener("keydown", (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
        ev.preventDefault();
        commentForm?.requestSubmit();
      }
    });
    togglePreviewBtn?.addEventListener("click", () => {
      const hidden = commentPreview.classList.toggle("hidden");
      togglePreviewBtn.textContent = hidden ? "预览公式" : "收起预览";
      if (!hidden) syncPreview();
    });
  }
  commentForm?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    busy(commentForm.querySelector("button[type=submit]"), async () => {
      const fd = new FormData(commentForm);
      await api(`/api/packs/${pack.id}/comments`, {
        method: "POST",
        body: { kind: fd.get("kind"), body: fd.get("body") },
      });
      commentForm.reset();
      if (charCount) charCount.textContent = "0";
      if (commentPreview) commentPreview.classList.add("hidden");
      if (togglePreviewBtn) togglePreviewBtn.textContent = "预览公式";
      toast("留言已发布。", "success");
      await refreshCommentsInPlace();
    });
  });

  document.getElementById("downloadBtn")?.addEventListener("click", (event) =>
    busy(event.currentTarget, async () => {
      const result = await api(`/api/packs/${pack.id}/download`, { method: "POST", body: {} });
      location.href = result.url;
    }),
  );
  const redeem = document.getElementById("redeemForm");
  if (redeem) bindRedeemForm(redeem, () => packDetailView(id, { preserveScroll: true }));
  bindPurchase(pack, data.my_request, () => packDetailView(id, { preserveScroll: true }));
  document.getElementById("reportBtn")?.addEventListener("click", (event) => reportPrompt(event.currentTarget, `/api/packs/${pack.id}/report`));
  if (viewer.can_manage) bindManage(pack, id);
}

function purchaseHtml(pack, payment, myRequest) {
  const author = `<a href="#/u/${encodeURIComponent(pack.author_username)}" class="text-[#0e786f]">${escapeHtml(pack.author_name)}</a>`;
  const hasPayment = payment && (payment.note || payment.has_qr);
  const howToPay = hasPayment
    ? `<div class="mt-3 rounded-xl border border-slate-200 p-3">
        <div class="text-xs text-slate-400">作者 ${author} 的收款方式</div>
        ${payment.note ? `<p class="mt-1 whitespace-pre-wrap text-sm text-slate-700">${escapeHtml(payment.note)}</p>` : ""}
        ${payment.has_qr ? `<img src="/api/users/${encodeURIComponent(pack.author_username)}/pay-qr" alt="作者收款码" class="mx-auto mt-2 max-h-56 rounded border border-slate-100">` : ""}
      </div>`
    : `<p class="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">作者暂时没有填写收款方式，请到 ${author} 的主页联系。</p>`;
  let status = "";
  if (myRequest?.status === "pending") {
    status = `<div class="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
        已通知作者（${timeAgo(myRequest.created_at)}）：${escapeHtml(myRequest.buyer_note)}<br>
        等作者核对到账后就能下载。
        <button type="button" class="ml-1 text-xs text-amber-700 underline" id="cancelRequestBtn">撤回通知</button></div>`;
  } else if (myRequest?.status === "declined") {
    status = `<div class="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">作者没有确认上次付款：${escapeHtml(myRequest.decline_reason)}</div>`;
  }
  const notifyForm =
    myRequest?.status === "pending" || !hasPayment
      ? ""
      : `<form id="purchaseForm" class="mt-3 space-y-2">
        <input class="input" name="note" maxlength="100" required placeholder="付款信息，如：微信转账，昵称小王，14:05">
        <button class="btn btn-primary w-full" type="submit">我已付款，通知作者</button></form>`;
  return `<div class="text-sm text-slate-600">
      <p class="font-medium text-[#142638]">怎么购买</p>
      <ol class="mt-1 list-decimal space-y-1 pl-5">
        <li>按作者的收款方式付 <strong class="text-[#b4690e]">${priceLabel(pack.price_cents)}</strong>，付款备注写你的用户名 <code>${escapeHtml(state.user.username)}</code>。</li>
        <li>点「我已付款，通知作者」，作者核对到账后给你开通下载。</li>
      </ol>
      ${howToPay}${status}${notifyForm}
      <details class="mt-3"><summary class="cursor-pointer text-xs text-slate-500">作者给了兑换码？在这里兑换</summary>
        <form id="redeemForm" class="mt-2 flex gap-2">
          <input class="input font-mono uppercase" name="code" placeholder="ABCD-EFGH-JKLM-NPQR" maxlength="24" required>
          <button class="btn shrink-0" type="submit">兑换</button></form></details>
      <p class="mt-3 text-xs leading-5 text-slate-400">平台不经手任何款项。付款前请核对收款人是否就是作者；交易与退款由你和作者自行协商，付款后长时间不开通可以举报这份题包。</p>
    </div>`;
}

function bindPurchase(pack, myRequest, onDone) {
  const form = document.getElementById("purchaseForm");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(form.querySelector("button"), async () => {
      const result = await api(`/api/packs/${pack.id}/purchase`, { method: "POST", body: { note: new FormData(form).get("note") } });
      toast(result.already_owned ? "你已经拥有这份题包。" : "已通知作者，核对到账后会给你开通。", "success");
      onDone();
    });
  });
  document.getElementById("cancelRequestBtn")?.addEventListener("click", (event) => {
    if (!window.confirm("撤回后作者不会再看到这条付款通知。确定撤回？")) return;
    busy(event.currentTarget, async () => {
      await api(`/api/purchase-requests/${myRequest.id}/cancel`, { method: "POST", body: {} });
      toast("已撤回。");
      onDone();
    });
  });
}

const REPORT_PRESETS = [
  "涉嫌盗版教辅 / 未授权原卷",
  "含未公开考试题或学生隐私",
  "题目内容严重错误或损坏",
  "虚假收款或付款后长期不开通",
];

/** 瓷面举报弹窗：替代浏览器原生 prompt，支持一键点选常见理由 + 补充说明。 */
export async function reportPrompt(button, path) {
  let dialog = document.getElementById("tyjReportDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "tyjReportDialog";
    dialog.className = "tyj-dialog";
    dialog.style.maxWidth = "480px";
    dialog.setAttribute("aria-label", "举报内容");
    document.body.append(dialog);
  }
  dialog.innerHTML = `
    <div class="mobile-sheet-handle" aria-hidden="true"></div>
    <header class="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
      <h3 class="font-semibold text-[#142638]">举报这条内容</h3>
      <button type="button" class="btn btn-sm" data-close-report>取消</button>
    </header>
    <form id="tyjReportForm" class="space-y-3.5 p-5">
      <div>
        <div class="label">常见理由（可点击填入）</div>
        <div class="mt-1.5 flex flex-wrap gap-1.5">
          ${REPORT_PRESETS.map((r) => `<button type="button" class="reason-chip" data-preset="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join("")}
        </div>
      </div>
      <div>
        <label class="label" for="tyjReportReason">详细说明（至少 4 个字）</label>
        <textarea id="tyjReportReason" class="input" name="reason" rows="3" minlength="4" maxlength="1000" required placeholder="请写清楚具体原因或侵权来源，管理员会尽快核实处理…"></textarea>
      </div>
      <div class="flex justify-end gap-2 pt-1">
        <button type="button" class="btn btn-sm" data-close-report>取消</button>
        <button type="submit" class="btn btn-danger btn-sm">提交举报</button>
      </div>
    </form>`;
  dialog.querySelectorAll("[data-close-report]").forEach((el) => el.addEventListener("click", () => dialog.close()));
  dialog.onclick = (ev) => { if (ev.target === dialog) dialog.close(); };
  const textarea = dialog.querySelector("#tyjReportReason");
  dialog.querySelectorAll("[data-preset]").forEach((chip) => {
    chip.addEventListener("click", () => {
      dialog.querySelectorAll("[data-preset]").forEach((c) => c.classList.remove("is-selected"));
      chip.classList.add("is-selected");
      const text = chip.dataset.preset || "";
      textarea.value = textarea.value.includes(text) ? textarea.value : textarea.value ? `${text}：${textarea.value}` : `${text}：`;
      textarea.focus();
    });
  });
  textarea.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      dialog.querySelector("#tyjReportForm").requestSubmit();
    }
  });
  dialog.querySelector("#tyjReportForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const reason = textarea.value.trim();
    if (reason.length < 4) {
      toast("请写清楚举报理由（至少 4 个字）。", "error");
      return;
    }
    busy(ev.currentTarget.querySelector("button[type=submit]"), async () => {
      await api(path, { method: "POST", body: { reason } });
      dialog.close();
      toast("已提交举报，感谢维护社区秩序。", "success");
    });
  });
  dialog.showModal();
  textarea.focus();
}

function manageHtml(pack) {
  const isAuthor = state.user && pack.author_id === state.user.id;
  const sellable = pack.originality === "original" && !pack.include_originals;
  return `<section class="card p-5">
    <h2 class="font-semibold text-[#142638]">管理这份题包</h2>
    <form id="editPackForm" class="mt-3 space-y-3">
      <div><label class="label">标题</label><input class="input" name="title" maxlength="80" value="${escapeHtml(pack.title)}"></div>
      <div><label class="label">价格（元，0 为免费）</label>
        <input class="input" name="price_yuan" inputmode="decimal" value="${yuan(pack.price_cents)}" ${sellable ? "" : "disabled"}>
        <p class="mt-1 text-xs text-slate-400">${
          sellable
            ? '付费需在「<a href="#/me" class="text-[#0e786f]">题包与收藏 → 收款方式</a>」填好收款说明或收款码。'
            : "这份题包声明为整理汇编或带了原卷，只能免费分享。"
        }</p></div>
      <div><label class="label">介绍（支持 Markdown 与 $公式$）</label><textarea class="input" name="description" rows="4">${escapeHtml(pack.description || "")}</textarea></div>
      <button class="btn" type="submit">保存修改</button>
    </form>
    ${
      isAuthor && pack.price_cents > 0
        ? `<div class="mt-5 border-t border-slate-100 pt-4">
      <h3 class="text-sm font-semibold">兑换码（团购、线下发放用）</h3>
      <p class="mt-1 text-xs text-slate-500">买家点「我已付款」的，到「<a href="#/me" class="text-[#0e786f]">题包与收藏 → 付款通知</a>」一键开通即可，不用发码。兑换码适合一次卖给一个班或线下发放；码只在生成时显示一次，请立刻保存。</p>
      <form id="codesForm" class="mt-2 flex flex-wrap gap-2 sm:flex-nowrap">
        <input class="input w-20 shrink-0" type="number" name="count" min="1" max="200" value="10">
        <input class="input min-w-0 flex-1" name="note" maxlength="60" placeholder="备注（如：某班团购）">
        <button class="btn btn-primary shrink-0" type="submit">生成</button></form>
      <div id="newCodes"></div>
      <div id="codeList" class="mt-3 text-xs text-slate-500">正在读取兑换码…</div></div>`
        : ""
    }
    ${isAuthor && pack.status !== "withdrawn" && pack.status !== "taken_down" ? '<button class="btn btn-danger mt-4 w-full" id="withdrawBtn">撤回题包</button>' : ""}
    ${isAuthor && !pack.r2_purged_at && Number(pack.buyers || 0) === 0 && pack.status !== "taken_down" ? '<button class="btn mt-2 w-full" id="purgeOwnBtn">彻底删除并释放存储</button>' : ""}
  </section>`;
}

function bindManage(pack, id) {
  const edit = document.getElementById("editPackForm");
  edit.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(edit.querySelector("button"), async () => {
      await api(`/api/packs/${pack.id}`, { method: "PATCH", body: Object.fromEntries(new FormData(edit)) });
      toast("已保存。", "success");
      packDetailView(id, { preserveScroll: true });
    });
  });
  document.getElementById("withdrawBtn")?.addEventListener("click", (event) => {
    if (!window.confirm("撤回后题包不再公开，已兑换的买家仍可下载。确定撤回？")) return;
    busy(event.currentTarget, async () => {
      await api(`/api/packs/${pack.id}/withdraw`, { method: "POST", body: {} });
      toast("已撤回。");
      packDetailView(id, { preserveScroll: true });
    });
  });
  document.getElementById("purgeOwnBtn")?.addEventListener("click", (event) => {
    if (!window.confirm("目前还没有人兑换或购买这份题包。彻底删除后文件会从服务器清除、释放免费存储配额且不可恢复，确定？")) return;
    busy(event.currentTarget, async () => {
      await api(`/api/packs/${pack.id}`, { method: "DELETE", body: {} });
      toast("已清除文件并释放空间。", "success");
      packDetailView(id, { preserveScroll: true });
    });
  });
  const codes = document.getElementById("codesForm");
  if (!codes) return;
  const loadCodes = async () => {
    const data = await api(`/api/packs/${pack.id}/codes`);
    const { summary } = data;
    const batches = [...new Set(data.codes.map((c) => c.batch_id))];
    document.getElementById("codeList").innerHTML = `
      <p>共 ${summary.total} 个：已用 ${summary.used}，可用 ${summary.available}，作废 ${summary.revoked}</p>
      <ul class="mt-2 max-h-56 space-y-1 overflow-y-auto">${data.codes
        .map(
          (c) => `<li class="flex justify-between gap-2"><span class="font-mono">****-${escapeHtml(c.hint)}</span>
          <span>${c.revoked_at ? "已作废" : c.used_at ? `${escapeHtml(c.used_by_name || c.used_by_username)} 已兑换` : "未使用"}${
            c.note ? ` · ${escapeHtml(c.note)}` : ""
          }</span></li>`,
        )
        .join("")}</ul>
      ${batches.length ? `<div class="mt-2 flex flex-wrap gap-1">${batches
        .map((b) => `<button type="button" class="btn btn-danger px-2 py-0.5 text-xs" data-revoke="${escapeHtml(b)}">作废批次 ${escapeHtml(b)} 的未用码</button>`)
        .join("")}</div>` : ""}`;
    document.querySelectorAll("[data-revoke]").forEach((button) =>
      button.addEventListener("click", () => {
        if (!window.confirm("作废后这些码不能再兑换（已兑换的不受影响）。确定？")) return;
        busy(button, async () => {
          const result = await api(`/api/packs/${pack.id}/codes/revoke`, { method: "POST", body: { batch_id: button.dataset.revoke } });
          toast(`已作废 ${result.revoked} 个。`);
          loadCodes();
        });
      }),
    );
  };
  loadCodes().catch((error) => {
    document.getElementById("codeList").textContent = error.message;
  });
  codes.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(codes.querySelector("button"), async () => {
      const form = new FormData(codes);
      const result = await api(`/api/packs/${pack.id}/codes`, {
        method: "POST",
        body: { count: Number(form.get("count")), note: form.get("note") },
      });
      const text = result.codes.join("\n");
      document.getElementById("newCodes").innerHTML = `<div class="mt-3 rounded-lg bg-amber-50 p-3">
        <p class="text-xs font-medium text-amber-800">${escapeHtml(result.notice)}</p>
        <textarea class="input mt-2 font-mono text-xs" rows="6" readonly>${escapeHtml(text)}</textarea>
        <button type="button" class="btn mt-2" id="copyCodes">复制全部</button></div>`;
      document.getElementById("copyCodes").addEventListener("click", async (ev) => {
        await navigator.clipboard.writeText(text).catch(() => null);
        flashButtonLabel(ev.currentTarget, "已复制 ✓");
        toast("已复制。", "success");
      });
      loadCodes();
    });
  });
}

export async function uploadView() {
  if (!state.user) return needLogin("登录后才能发布题包。");
  const isAdmin = state.user.role === "admin";
  const isTrusted = Boolean(state.user.trusted_author);
  const maxMb = isAdmin
    ? Math.max(Number(state.config.admin_max_pack_mb || 95), Number(state.config.max_pack_mb || 50))
    : (state.config.max_pack_mb || 50);
  const payment = await api("/api/me/payment").catch(() => ({ note: "", has_qr: false }));
  const hasPayment = Boolean(payment.note || payment.has_qr);
  const defaultHint = isTrusted
    ? "你是可信作者：不含原卷的题包将免审直接上架（含原卷仍需审核）。"
    : "新题包先审后发，审核通过后公开。";
  setView(`
    <div class="mx-auto max-w-2xl">
      <h1 class="editorial-title text-2xl font-bold text-[#142638]">发布好题或专题题包</h1>
      <div class="card mt-4 p-4 text-sm text-slate-600 sm:p-5">
        <p class="font-semibold text-[#142638]">先在题有据桌面版导出（或直接用桌面端一键上传）</p>
        <ol class="mt-2 list-decimal space-y-1 pl-5">
          <li>在左侧文件夹树右键专题文件夹，或在单题上点分享 →「导出为社区题包…」。</li>
          <li>默认不带原卷 PDF / Word，只含题目、配图、解析、标签与可选 OneNote 思路。</li>
          <li>把导出的 <code>题有据社区题包-*.zip</code> 拖进下方区域，系统会自动解析并预填标题与知识点标签（单包上限 ${maxMb} MB）。</li>
        </ol>
      </div>
      <form id="uploadForm" class="card mt-4 space-y-4 p-4 sm:p-5">
        <div>
          <label class="label">题包文件</label>
          <div id="uploadDropzone" class="upload-dropzone" role="button" tabindex="0" aria-label="拖拽或点击选择社区题包 zip 文件">
            <input class="sr-only" id="uploadFileInput" type="file" name="file" accept=".zip,application/zip" required>
            <div class="text-sm font-semibold text-[#142638]" id="dropzoneTitle">拖入社区题包 .zip，或点击选择文件</div>
            <div class="text-xs text-slate-400" id="dropzoneSub">仅支持题有据导出的社区题包（≤ ${maxMb} MB），本机实时核验后再上传</div>
          </div>
          <div id="uploadInspectBox" class="mt-2.5 hidden rounded-xl border border-slate-200/80 bg-[#fafcfd] p-3.5 text-xs"></div>
        </div>
        <div><label class="label">标题</label><input class="input" name="title" maxlength="80" required placeholder="如：高三导数隐零点变式 18 题（含解析与 OneNote 板书）"></div>
        <div class="grid gap-4 sm:grid-cols-3">
          <div><label class="label">学段</label><select class="input" name="stage">
            ${STAGES.map((s) => `<option ${s === "高中" ? "selected" : ""}>${s}</option>`).join("")}</select></div>
          <div><label class="label">学科</label><input class="input" name="subject" value="数学" maxlength="20"></div>
          <div><label class="label">年份</label><input class="input" type="number" name="year" min="1990" max="2100" value="${new Date().getFullYear()}"></div>
        </div>
        <div><label class="label">标签（逗号分隔，留空则用题包里的知识点）</label><input class="input" name="tags" maxlength="300" placeholder="导数, 隐零点, 人教A版"></div>
        <fieldset><legend class="label">题目来源</legend>
          <label class="mt-1 flex items-start gap-2 text-sm text-slate-600"><input type="radio" name="originality" value="compiled" class="mt-1" checked>
            <span>整理、汇编（教辅、真题、讲义整理）<span class="text-xs text-slate-400">— 只能免费分享</span></span></label>
          <label class="mt-1 flex items-start gap-2 text-sm text-slate-600"><input type="radio" name="originality" value="original" class="mt-1">
            <span>全部是我本人原创的题目 <span class="text-xs text-slate-400">— 可以设价出售</span></span></label></fieldset>
        <div><label class="label">价格（元，0 为免费）</label>
          <input class="input" name="price_yuan" inputmode="decimal" value="0" disabled>
          <p class="mt-1 text-xs text-slate-400" id="priceHint">选「本人原创」后才能设价。</p></div>
        <div><label class="label">介绍（支持 Markdown 与 $公式$）</label><textarea class="input" name="description" rows="5" maxlength="5000"></textarea></div>
        <label class="flex items-start gap-2 text-sm text-slate-600"><input type="checkbox" name="rights_confirmed" value="1" class="mt-1" required>
          <span>我确认对这份题包有分发权利（自己编写、整理，或已获得授权），不含盗版教辅、未公开考试题等侵权内容。</span></label>
        <label id="originalsConfirmLabel" class="flex items-start gap-2 rounded-lg p-1 text-sm text-slate-600"><input type="checkbox" name="originals_confirmed" value="1" class="mt-1">
          <span>如果题包里附带了原卷文件：我确认原卷版权归我或已获授权。（不带原卷可不勾）</span></label>
        <div class="flex flex-wrap items-center gap-3"><button class="btn btn-primary" type="submit">${isTrusted ? "立即发布" : "提交审核"}</button>
          <span class="text-xs text-slate-400" id="uploadProgress">${defaultHint}</span></div>
      </form>
    </div>`);

  const form = document.getElementById("uploadForm");
  const priceHint = document.getElementById("priceHint");
  const progress = document.getElementById("uploadProgress");
  const dropzone = document.getElementById("uploadDropzone");
  const fileInput = document.getElementById("uploadFileInput");
  const dropzoneTitle = document.getElementById("dropzoneTitle");
  const dropzoneSub = document.getElementById("dropzoneSub");
  const inspectBox = document.getElementById("uploadInspectBox");
  const originalsLabel = document.getElementById("originalsConfirmLabel");
  let selectedFile = null;
  let cachedInspect = null;

  async function handleFileChosen(file) {
    if (!file) return;
    selectedFile = file;
    cachedInspect = null;
    dropzone.classList.remove("is-ready");
    dropzoneTitle.textContent = `正在本机核验：${file.name}…`;
    dropzoneSub.textContent = megabytes(file.size);
    inspectBox.classList.add("hidden");
    originalsLabel.classList.remove("bg-amber-50", "text-amber-900", "px-2.5", "py-2");

    if (file.size > maxMb * 1024 * 1024) {
      dropzoneTitle.textContent = file.name;
      dropzoneSub.textContent = `文件过大（${megabytes(file.size)}），超过 ${maxMb} MB 上限`;
      toast(`题包太大了，单个不能超过 ${maxMb} MB。`, "error");
      return;
    }
    try {
      const inspected = await inspectCommunityZip(file);
      cachedInspect = inspected;
      const pv = inspected.preview;
      const qCount = pv.counts?.questions || 0;
      const hasOrig = Boolean(inspected.manifest?.community?.include_originals);
      dropzone.classList.add("is-ready");
      dropzoneTitle.textContent = `✓ 已就绪：${file.name}`;
      dropzoneSub.textContent = `${megabytes(file.size)} · ${qCount} 道题 · 点击或拖入可更换文件`;

      // 若标题和标签还是空的，自动从题包元数据里预填
      if (!form.title.value.trim()) {
        const autoTitle =
          pv.folders?.[0] ||
          pv.papers?.[0]?.title ||
          file.name.replace(/^题有据社区题包-/, "").replace(/\.zip$/i, "");
        if (autoTitle) form.title.value = autoTitle.slice(0, 80);
      }
      if (!form.tags.value.trim() && Array.isArray(pv.tags) && pv.tags.length) {
        form.tags.value = pv.tags.slice(0, 5).map((t) => t.name).filter(Boolean).join(", ");
      }
      if (hasOrig) {
        originalsLabel.classList.add("bg-amber-50", "text-amber-900", "px-2.5", "py-2");
      }

      const firstStem = pv.samples?.[0]?.stem || "";
      inspectBox.innerHTML = `
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="chip chip-teal font-medium">✓ 结构有效</span>
          <span class="chip">${qCount} 道题</span>
          ${pv.stats?.answered ? `<span class="chip">解析 ${Math.min(100, Math.round((pv.stats.answered / Math.max(1, qCount)) * 100))}%</span>` : ""}
          ${pv.has_onenote_notes ? `<span class="chip chip-plum">✎ 含 OneNote 思路${pv.onenote_count ? ` ${pv.onenote_count} 题` : ""}</span>` : ""}
          ${hasOrig ? '<span class="chip chip-amber font-medium">含原卷文件 · 请勾选下方原卷授权确认</span>' : '<span class="chip">不含原卷</span>'}
        </div>
        ${firstStem ? `<div class="mt-2 line-clamp-2 border-t border-slate-100 pt-2 text-[12.5px] leading-6 text-slate-600">首题预览：${renderMathText(firstStem.slice(0, 160))}</div>` : ""}`;
      inspectBox.classList.remove("hidden");
    } catch (err) {
      selectedFile = null;
      dropzoneTitle.textContent = "文件核验未通过，请重新选择";
      dropzoneSub.textContent = err.message;
      toast(err.message, "error");
    }
  }

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener("change", () => handleFileChosen(fileInput.files[0]));
  dropzone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropzone.classList.add("is-dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
  dropzone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropzone.classList.remove("is-dragover");
    const dropped = ev.dataTransfer?.files?.[0];
    if (dropped) {
      try {
        const dt = new DataTransfer();
        dt.items.add(dropped);
        fileInput.files = dt.files;
      } catch {
        // 某些受限环境不支持给 input.files 赋值，由 selectedFile 兜底
      }
      handleFileChosen(dropped);
    }
  });

  form.querySelectorAll("input[name=originality]").forEach((radio) =>
    radio.addEventListener("change", () => {
      const original = form.originality.value === "original";
      form.price_yuan.disabled = !original;
      if (!original) form.price_yuan.value = "0";
      priceHint.innerHTML = !original
        ? "选「本人原创」后才能设价。"
        : hasPayment
          ? "买家按你的收款方式付款后点「我已付款」，你核对到账再开通。平台不经手任何款项，最低 1 元。"
          : '要收费，先到「<a href="#/me" class="text-[#0e786f]">题包与收藏 → 收款方式</a>」填收款说明或上传收款码；不收费填 0。';
    }),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const file = selectedFile || fileInput.files[0];
    if (!file) {
      toast("请选择或拖入一个题包 zip 文件。", "error");
      return;
    }
    if (file.size > maxMb * 1024 * 1024) {
      toast(`题包太大了，单个不能超过 ${maxMb} MB。`, "error");
      return;
    }
    busy(form.querySelector("button[type=submit]"), async () => {
      try {
        if (progress) progress.textContent = "正在本机校验题包结构与封面…";
        const inspected = cachedInspect || (await inspectCommunityZip(file));
        const fd = new FormData(form);
        if (progress) progress.textContent = "正在登记元数据与免费存储配额…";
        const init = await api("/api/packs/init", {
          method: "POST",
          body: {
            title: fd.get("title"),
            stage: fd.get("stage"),
            subject: fd.get("subject"),
            year: fd.get("year"),
            tags: fd.get("tags"),
            price_yuan: fd.get("price_yuan"),
            originality: fd.get("originality"),
            description: fd.get("description"),
            rights_confirmed: fd.get("rights_confirmed") === "1",
            originals_confirmed: fd.get("originals_confirmed") === "1",
            file_size: file.size,
            manifest: inspected.manifest,
            preview: inspected.preview,
            cover_base64: inspected.coverBase64 || undefined,
          },
        });
        if (progress) progress.textContent = `正在流式上传题包（${megabytes(file.size)}）…`;
        const done = await api(init.upload_url, {
          method: "PUT",
          rawBody: file,
          headers: { "Content-Type": "application/zip" },
        });
        toast(done?.status === "approved" ? "已通过可信作者通道直接上架！" : "已提交，等待管理员审核。", "success");
        location.hash = `#/pack/${init.id}`;
      } catch (error) {
        if (progress) progress.textContent = defaultHint;
        throw error;
      }
    });
  });
}
