import "katex/dist/katex.min.css";
import "./style.css";
window.__TYJ_BOOTED__ = true;
import { api, loadSession, prefetchApi, state } from "./api.js";
import { escapeHtml } from "./render.js";
import { errorView, registerPendingSkeletonCancel, showSkeleton, toast, topProgressDone, topProgressStart } from "./ui.js";
import { browseView, packDetailView, uploadView } from "./views/packs.js";
import { newPostView, postDetailView, postsView } from "./views/posts.js";
import { desktopAuthView, loginView, meView, registerView, userView } from "./views/account.js";
import { forgotPasswordView, resetPasswordView, verifyEmailView } from "./views/recovery.js";
import { accountSettingsView } from "./views/settings.js";
import { adminView } from "./views/admin.js";
import { rulesView } from "./views/rules.js";

const routes = [
  [/^\/$/, browseView, "discover", "browse"],
  [/^\/pack\/([\w-]+)$/, packDetailView, "discover", "detail"],
  [/^\/upload$/, uploadView, "upload", "detail"],
  [/^\/posts$/, postsView, "posts", "browse"],
  [/^\/posts\/new$/, newPostView, "posts", "detail"],
  [/^\/post\/(\d+)$/, postDetailView, "posts", "detail"],
  [/^\/login$/, loginView, "", ""],
  [/^\/register$/, registerView, "", ""],
  [/^\/forgot-password$/, forgotPasswordView, "", ""],
  [/^\/reset-password$/, resetPasswordView, "", ""],
  [/^\/verify-email$/, verifyEmailView, "", ""],
  [/^\/desktop-auth$/, desktopAuthView, "", ""],
  [/^\/me$/, meView, "", "detail"],
  [/^\/settings$/, accountSettingsView, "", "detail"],
  [/^\/u\/([^/]+)$/, userView, "", "browse"],
  [/^\/admin$/, adminView, "", "detail"],
  [/^\/rules$/, rulesView, "", ""],
];

const scrollMemory = new Map();
let activeHash = location.hash || "#/";
let routeSeq = 0;

export function renderUserBox() {
  const box = document.getElementById("userBox");
  const user = state.user;
  const mobileMeTab = document.getElementById("mobileTabMe");
  const mobileMeBadge = document.getElementById("mobileTabMeBadge");
  const mobileMeLabel = document.getElementById("mobileTabMeLabel");

  if (!user) {
    box.innerHTML = `<a href="#/login" class="btn btn-sm md:min-h-[36px] md:px-3 md:text-sm">登录</a><a href="#/register" class="btn btn-primary btn-sm md:min-h-[36px] md:px-3 md:text-sm">注册</a>`;
    if (mobileMeTab) mobileMeTab.href = "#/login";
    if (mobileMeLabel) mobileMeLabel.textContent = "登录";
    if (mobileMeBadge) mobileMeBadge.classList.add("hidden");
    return;
  }
  const name = user.display_name || user.username;
  if (mobileMeTab) mobileMeTab.href = "#/me";
  if (mobileMeLabel) mobileMeLabel.textContent = "我的";
  if (mobileMeBadge) {
    mobileMeBadge.classList.toggle("hidden", !user.pending_sales);
    mobileMeBadge.textContent = user.pending_sales > 9 ? "9+" : String(user.pending_sales || "");
  }
  box.innerHTML = `
    ${user.role === "admin" ? '<a href="#/admin" class="nav-link hidden md:inline-flex">管理</a>' : ""}
    <a href="#/upload" class="btn btn-soft btn-sm md:hidden" aria-label="发布资源">+ 发布</a>
    <details id="accountMenu" class="relative">
      <summary class="account-menu-toggle flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm text-[#142638] hover:border-[#0e786f]/40 md:min-h-[38px] md:gap-2 md:px-2.5">
        <span class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#ecf7f5] text-xs font-semibold text-[#0e786f]" aria-hidden="true">${escapeHtml(name.slice(0, 1))}</span>
        <span class="hidden max-w-20 truncate sm:inline md:max-w-36">${escapeHtml(name)}</span>
        ${user.pending_sales ? `<span class="chip chip-amber px-1.5" aria-label="${user.pending_sales} 条待核对付款通知">${user.pending_sales}</span>` : ""}
      </summary>
      <div class="absolute right-0 z-40 mt-2 w-44 rounded-xl border border-slate-200/90 bg-white p-1.5 shadow-lg">
        ${user.role === "admin" ? '<a href="#/admin" class="nav-link w-full md:hidden">管理后台</a>' : ""}
        <a href="#/u/${encodeURIComponent(user.username)}" class="nav-link w-full">我的教研室</a>
        <a href="#/me" class="nav-link w-full">题包与收藏</a>
        <a href="#/settings" class="nav-link w-full">账号设置</a>
        <button type="button" class="nav-link w-full text-left" id="logoutBtn">退出登录</button>
      </div>
    </details>`;
  const menu = box.querySelector("details");
  menu.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => { menu.open = false; }));
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !menu.open) return;
    menu.open = false;
    menu.querySelector("summary").focus();
  });
  document.getElementById("logoutBtn").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST", body: {} }).catch(() => null);
    state.user = null;
    renderUserBox();
    toast("已退出登录。");
    location.hash = "#/";
  });
}

async function route() {
  const prevHash = activeHash;
  const nextHash = location.hash || "#/";
  if (prevHash !== nextHash) {
    scrollMemory.set(prevHash, window.scrollY);
  }
  activeHash = nextHash;

  const menu = document.getElementById("accountMenu");
  if (menu) menu.open = false;
  const hash = nextHash.replace(/^#/, "") || "/";
  const [pathPart, queryPart = ""] = hash.split("?");
  const path = pathPart || "/";
  const sp = new URLSearchParams(queryPart);
  if (path === "/") state.lastBrowseHash = nextHash;

  const mySeq = ++routeSeq;
  for (const [pattern, view, nav, skeletonKind] of routes) {
    const match = pattern.exec(path);
    if (!match) continue;
    let activeNav = nav;
    if (path === "/") {
      const kind = sp.get("kind");
      activeNav = kind === "single" ? "singles" : kind === "pack" ? "packs" : "discover";
    } else if (
      path === "/me" ||
      path === "/settings" ||
      path === "/login" ||
      path === "/register" ||
      path === "/admin" ||
      (path.startsWith("/u/") && state.user && decodeURIComponent(match[1] || "") === state.user.username)
    ) {
      activeNav = "me";
    }
    document.body.classList.toggle("has-detail-dock", /^\/pack\/[\w-]+$/.test(path));
    document.querySelectorAll("[data-nav]").forEach((link) => {
      link.classList.toggle("is-active", link.dataset.nav === activeNav);
    });

    // 命中缓存/预取时 0 闪烁切换；仅当请求超过 120ms 才温和展示瓷面骨架屏。
    topProgressStart();
    let skTimer = null;
    if (skeletonKind) {
      skTimer = setTimeout(() => {
        if (mySeq === routeSeq) showSkeleton(skeletonKind);
      }, 130);
    }
    registerPendingSkeletonCancel(() => clearTimeout(skTimer));
    try {
      await view(...match.slice(1).map(decodeURIComponent));
      if (mySeq === routeSeq && (path === "/" || path === "/posts")) {
        const savedY = scrollMemory.get(nextHash);
        if (typeof savedY === "number" && savedY > 0 && prevHash !== nextHash) {
          requestAnimationFrame(() => window.scrollTo({ top: savedY, behavior: "instant" }));
        }
      }
    } catch (error) {
      if (mySeq === routeSeq) errorView(error);
    } finally {
      clearTimeout(skTimer);
      if (mySeq === routeSeq) topProgressDone();
    }
    return;
  }
  errorView(new Error("没有这个页面。"));
}

// 顶栏及移动底栏导航悬停/按下即预取，点开瞬间零延迟
document.querySelectorAll("#mainNav [data-prefetch], #mobileTabBar [data-prefetch]").forEach((link) => {
  const warm = () => prefetchApi(link.dataset.prefetch);
  link.addEventListener("pointerenter", warm, { passive: true });
  link.addEventListener("pointerdown", warm, { passive: true });
});

// 全局快捷键：按 `/` 快速聚焦搜索框（不在输入态或弹窗中时）
document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;
  if (document.querySelector("dialog[open]")) return;
  const searchInput = document.getElementById("browseSearchInput") || document.querySelector("#postSearch input[name=q]");
  if (!searchInput) return;
  event.preventDefault();
  searchInput.focus();
  searchInput.select();
});

// 悬浮返回顶部按钮
const backTopBtn = document.getElementById("tyjBackToTop");
if (backTopBtn) {
  let ticking = false;
  window.addEventListener(
    "scroll",
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        backTopBtn.classList.toggle("is-visible", window.scrollY > 420);
        ticking = false;
      });
    },
    { passive: true },
  );
  backTopBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
}

window.addEventListener("hashchange", route);
window.addEventListener("tyj:session", renderUserBox);
document.addEventListener("click", (event) => {
  const menu = document.getElementById("accountMenu");
  if (menu?.open && !menu.contains(event.target)) menu.open = false;
});

(async () => {
  await loadSession();
  document.getElementById("siteName").textContent = state.config.site_name || "题有据社区";
  document.title = state.config.site_name || "题有据社区";
  renderUserBox();
  await route();
})();
