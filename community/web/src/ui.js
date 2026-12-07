import { escapeHtml } from "./render.js";

export const app = () => document.getElementById("app");

let progressTimer = null;
let skeletonCallback = null;

export function registerPendingSkeletonCancel(fn) {
  skeletonCallback = fn;
}

export function topProgressStart() {
  const bar = document.getElementById("tyjTopProgress");
  if (!bar) return;
  clearTimeout(progressTimer);
  progressTimer = setTimeout(() => {
    bar.classList.remove("is-done");
    bar.classList.add("is-active");
  }, 110);
}

export function topProgressDone() {
  clearTimeout(progressTimer);
  const bar = document.getElementById("tyjTopProgress");
  if (!bar) return;
  if (bar.classList.contains("is-active")) {
    bar.classList.remove("is-active");
    bar.classList.add("is-done");
    setTimeout(() => bar.classList.remove("is-done"), 260);
  }
}

export function toast(message, kind = "info") {
  const box = document.getElementById("toast");
  if (!box) return;
  const node = document.createElement("div");
  node.className = "tyj-toast";
  node.dataset.kind = kind;
  node.setAttribute("role", kind === "error" ? "alert" : "status");
  const dot = document.createElement("span");
  dot.className = "tyj-toast-dot";
  dot.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.textContent = message;
  node.append(dot, text);
  box.append(node);
  setTimeout(() => node.remove(), kind === "error" ? 6000 : 3200);
}

export function setView(html, { preserveScroll = false } = {}) {
  if (skeletonCallback) {
    skeletonCallback();
    skeletonCallback = null;
  }
  topProgressDone();
  app().innerHTML = html;
  if (!preserveScroll) window.scrollTo({ top: 0 });
}

export function loading(text = "正在加载…") {
  app().innerHTML = `<div class="py-24 text-center text-sm text-slate-400">${escapeHtml(text)}</div>`;
}

export function showSkeleton(kind = "browse") {
  const target = app();
  if (!target) return;
  if (kind === "detail") {
    target.innerHTML = `
      <div class="grid gap-6 lg:grid-cols-[1fr_328px]" aria-busy="true" aria-label="正在加载详情">
        <div class="space-y-5">
          <div class="card p-6 space-y-3">
            <div class="tyj-skeleton h-4 w-44 rounded-full"></div>
            <div class="tyj-skeleton h-7 w-3/4 rounded-lg"></div>
            <div class="tyj-skeleton h-16 w-full rounded-xl"></div>
          </div>
          <div class="card p-6 space-y-4">
            <div class="tyj-skeleton h-5 w-28 rounded"></div>
            <div class="tyj-skeleton h-24 w-full rounded-xl"></div>
            <div class="tyj-skeleton h-24 w-full rounded-xl"></div>
          </div>
        </div>
        <div class="card h-64 p-5 space-y-3">
          <div class="tyj-skeleton h-7 w-24 rounded"></div>
          <div class="tyj-skeleton h-20 w-full rounded-xl"></div>
          <div class="tyj-skeleton h-10 w-full rounded-lg"></div>
        </div>
      </div>`;
    return;
  }
  const cards = Array.from({ length: 6 })
    .map(
      () => `<div class="card overflow-hidden">
        <div class="tyj-skeleton aspect-[16/10] w-full"></div>
        <div class="space-y-2.5 p-3.5">
          <div class="tyj-skeleton h-4 w-5/6 rounded"></div>
          <div class="tyj-skeleton h-3.5 w-2/3 rounded"></div>
          <div class="tyj-skeleton h-3 w-1/2 rounded"></div>
        </div>
      </div>`,
    )
    .join("");
  target.innerHTML = `
    <div class="space-y-6" aria-busy="true" aria-label="正在加载列表">
      <div class="card p-5 space-y-3">
        <div class="tyj-skeleton h-6 w-48 rounded-lg"></div>
        <div class="tyj-skeleton h-9 w-full max-w-xl rounded-lg"></div>
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">${cards}</div>
    </div>`;
}

export function errorView(error) {
  setView(`<div class="card mx-auto max-w-md p-8 text-center">
    <p class="text-slate-700">${escapeHtml(error?.message || "页面加载失败。")}</p>
    <a href="#/" class="btn mt-4">回到首页</a></div>`);
}

export function needLogin(message = "这一步需要先登录。") {
  setView(`<div class="card mx-auto max-w-md p-8 text-center">
    <p class="text-slate-700">${escapeHtml(message)}</p>
    <div class="mt-4 flex justify-center gap-2">
      <a href="#/login?next=${encodeURIComponent(location.hash)}" class="btn btn-primary">登录</a>
      <a href="#/register?next=${encodeURIComponent(location.hash)}" class="btn">注册</a>
    </div></div>`);
}

/** 按钮执行期间禁用，出错弹提示。 */
export async function busy(button, task) {
  if (button) button.disabled = true;
  try {
    return await task();
  } catch (error) {
    toast(error.message, "error");
    return undefined;
  } finally {
    if (button) button.disabled = false;
  }
}

/** 按钮操作完成后的瞬时勾选反馈（例如「复制分享短链」→「已复制 ✓」）。 */
export function flashButtonLabel(button, tempText, duration = 1600) {
  if (!button) return;
  if (!button.dataset.origLabel) button.dataset.origLabel = button.textContent;
  button.textContent = tempText;
  button.classList.add("is-flashed");
  clearTimeout(Number(button.dataset.flashTimer || 0));
  const timer = setTimeout(() => {
    button.textContent = button.dataset.origLabel || "";
    button.classList.remove("is-flashed");
  }, duration);
  button.dataset.flashTimer = String(timer);
}

/** 通用图片放大看图灯箱（用于题包 OneNote 试看图与封面图）。 */
export function openImageZoomModal(src, title = "查看大图") {
  let dialog = document.getElementById("communityImageZoomDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "communityImageZoomDialog";
    dialog.className = "single-share-image-dialog";
    dialog.innerHTML = `
      <div class="single-share-image-tools">
        <span id="communityZoomTitle"></span>
        <button type="button" class="btn btn-sm" data-close-zoom>关闭 (Esc)</button>
      </div>
      <div class="single-share-image-scroll"><img alt="" id="communityZoomImg"></div>`;
    dialog.querySelector("[data-close-zoom]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) dialog.close();
    });
    document.body.append(dialog);
  }
  dialog.querySelector("#communityZoomTitle").textContent = title;
  const img = dialog.querySelector("#communityZoomImg");
  img.src = src;
  img.alt = title;
  dialog.showModal();
}

export function queryParams() {
  const hash = location.hash.replace(/^#/, "");
  const index = hash.indexOf("?");
  return new URLSearchParams(index >= 0 ? hash.slice(index + 1) : "");
}

export function avatar(name, sizeClass = "h-7 w-7 text-xs") {
  const letter = escapeHtml(String(name || "?").slice(0, 1));
  return `<span class="grid ${sizeClass} shrink-0 place-items-center rounded-full bg-[#ecf7f5] font-semibold text-[#0e786f] ring-1 ring-[#0e786f]/15">${letter}</span>`;
}

/** 生成微信/QQ 友好的 OG 短链地址（/p/:id）。 */
export function shareUrlForPack(packId) {
  return `${location.origin}/p/${encodeURIComponent(packId)}`;
}

export function formatResponseMinutes(minutes) {
  if (!minutes || minutes <= 0) return "";
  if (minutes < 60) return `约 ${minutes} 分钟`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `约 ${hours} 小时`;
}
