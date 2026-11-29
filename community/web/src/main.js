import "katex/dist/katex.min.css";
import "./style.css";
import { api, loadSession, state } from "./api.js";
import { escapeHtml } from "./render.js";
import { errorView, loading, toast } from "./ui.js";
import { browseView, packDetailView, uploadView } from "./views/packs.js";
import { newPostView, postDetailView, postsView } from "./views/posts.js";
import { desktopAuthView, loginView, meView, registerView, userView } from "./views/account.js";
import { forgotPasswordView, resetPasswordView, verifyEmailView } from "./views/recovery.js";
import { accountSettingsView } from "./views/settings.js";
import { adminView } from "./views/admin.js";
import { rulesView } from "./views/rules.js";

const routes = [
  [/^\/$/, browseView, "packs"],
  [/^\/pack\/([\w-]+)$/, packDetailView, "packs"],
  [/^\/upload$/, uploadView, "upload"],
  [/^\/posts$/, postsView, "posts"],
  [/^\/posts\/new$/, newPostView, "posts"],
  [/^\/post\/(\d+)$/, postDetailView, "posts"],
  [/^\/login$/, loginView, ""],
  [/^\/register$/, registerView, ""],
  [/^\/forgot-password$/, forgotPasswordView, ""],
  [/^\/reset-password$/, resetPasswordView, ""],
  [/^\/verify-email$/, verifyEmailView, ""],
  [/^\/desktop-auth$/, desktopAuthView, ""],
  [/^\/me$/, meView, ""],
  [/^\/settings$/, accountSettingsView, ""],
  [/^\/u\/([^/]+)$/, userView, ""],
  [/^\/admin$/, adminView, ""],
  [/^\/rules$/, rulesView, ""],
];

export function renderUserBox() {
  const box = document.getElementById("userBox");
  const user = state.user;
  if (!user) {
    box.innerHTML = `<a href="#/login" class="btn">登录</a><a href="#/register" class="btn btn-primary">注册</a>`;
    return;
  }
  const name = user.display_name || user.username;
  box.innerHTML = `
    ${user.role === "admin" ? '<a href="#/admin" class="nav-link">管理</a>' : ""}
    <details id="accountMenu" class="relative">
      <summary class="account-menu-toggle flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm text-slate-800 hover:border-emerald-300 sm:gap-2 sm:px-2.5">
        <span class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-800" aria-hidden="true">${escapeHtml(name.slice(0, 1))}</span>
        <span class="max-w-16 truncate sm:max-w-36">${escapeHtml(name)}</span>
        ${user.pending_sales ? `<span class="chip bg-amber-100 px-1.5 text-amber-900" aria-label="${user.pending_sales} 条待核对付款通知">${user.pending_sales}</span>` : ""}
      </summary>
      <div class="absolute right-0 z-40 mt-2 w-40 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
        <a href="#/settings" class="nav-link w-full font-medium text-slate-800">账号设置</a>
        <a href="#/me" class="nav-link w-full">我的题包</a>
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
  const menu = document.getElementById("accountMenu");
  if (menu) menu.open = false;
  const hash = location.hash.replace(/^#/, "") || "/";
  const path = hash.split("?")[0] || "/";
  for (const [pattern, view, nav] of routes) {
    const match = pattern.exec(path);
    if (!match) continue;
    document.querySelectorAll("[data-nav]").forEach((link) => {
      link.classList.toggle("is-active", link.dataset.nav === nav);
    });
    loading();
    try {
      await view(...match.slice(1).map(decodeURIComponent));
    } catch (error) {
      errorView(error);
    }
    return;
  }
  errorView(new Error("没有这个页面。"));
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
