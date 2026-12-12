import { api, apiCached, mountTurnstile, state } from "../api.js";
import { escapeHtml, priceLabel, timeAgo } from "../render.js";
import { avatar, busy, formatResponseMinutes, needLogin, queryParams, setView, toast } from "../ui.js";
import { bindQuickLookTriggers, packCard, singleFeedCard } from "./packs.js";

const STATUS_NAMES = {
  pending: "待审核",
  approved: "已上架",
  rejected: "未通过",
  taken_down: "已下架",
  withdrawn: "已撤回",
};

export function statusChip(status) {
  const tone =
    status === "approved"
      ? "bg-emerald-50 text-emerald-700"
      : status === "pending"
        ? "bg-amber-50 text-amber-700"
        : "bg-slate-100 text-slate-500";
  return `<span class="chip ${tone}">${STATUS_NAMES[status] || status}</span>`;
}

function nextHash() {
  const next = queryParams().get("next") || "#/";
  return next.startsWith("#/") && !next.startsWith("#/login") && !next.startsWith("#/register") ? next : "#/";
}

async function authForm({ title, submitLabel, register }) {
  setView(`
    <div class="card mx-auto mt-6 max-w-sm p-6">
      <h1 class="text-lg font-semibold text-slate-900">${title}</h1>
      <form id="authForm" class="mt-5 space-y-4" onsubmit="return false">
        <div><label class="label" for="username">用户名</label>
          <input class="input" id="username" name="username" autocomplete="username" required maxlength="20"></div>
        ${register ? `<div><label class="label" for="displayName">显示名（可选）</label>
          <input class="input" id="displayName" name="display_name" maxlength="30" placeholder="如：某某中学 王老师"></div>` : ""}
        <div><label class="label" for="password">密码</label>
          <input class="input" id="password" name="password" type="password" minlength="8" required
            autocomplete="${register ? "new-password" : "current-password"}"></div>
        ${register ? `<label class="flex items-start gap-2 text-xs text-slate-500">
          <input type="checkbox" name="agree_terms" class="mt-0.5" required>
          <span>我已阅读并同意<a href="#/rules" target="_blank" class="text-emerald-700 underline">社区规则与版权说明</a>，只上传自己有权分发的内容。</span></label>` : ""}
        <div id="turnstileBox" class="min-h-[65px]"></div>
        <button class="btn btn-primary w-full" type="submit">${submitLabel}</button>
      </form>
      ${state.config.recovery_email_enabled && !register
        ? '<p class="mt-3 text-center text-sm"><a href="#/forgot-password" class="text-emerald-700">忘记密码？</a></p>'
        : ""}
      <p class="mt-4 text-center text-xs text-slate-500">
        ${register ? '已经有账号？<a href="#/login" class="text-emerald-700">登录</a>' : '还没有账号？<a href="#/register" class="text-emerald-700">注册</a>'}
      </p>
    </div>`);
  const form = document.getElementById("authForm");
  const box = document.getElementById("turnstileBox");
  let captcha = null;
  let captchaError = "";

  // 提交处理必须先挂上。人机验证脚本是第三方资源，慢或者被墙时它会一直挂着；
  // 要是等它就绪再绑监听，这期间点「登录」会走浏览器原生提交 —— 密码会被拼进
  // URL 查询串（进历史、进访问日志、进 Referer），页面还会刷新把输入清掉。
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!captcha) {
      toast(captchaError || "人机验证还没加载好，等一下再点。", "error");
      return;
    }
    const data = Object.fromEntries(new FormData(form));
    const payload = { ...data, agree_terms: Boolean(data.agree_terms), turnstile_token: captcha.token() };
    busy(form.querySelector("button[type=submit]"), async () => {
      try {
        const result = await api(register ? "/api/register" : "/api/login", { method: "POST", body: payload });
        state.user = result.user;
        window.dispatchEvent(new Event("tyj:session"));
        toast(register
          ? (state.config.recovery_email_enabled ? "注册成功。可在「账号设置」绑定找回密码邮箱。" : "注册成功，欢迎加入。")
          : "登录成功。", "success");
        location.hash = nextHash();
      } finally {
        captcha.reset();
      }
    });
  });

  box.textContent = "人机验证加载中…";
  captcha = await mountTurnstile(box).catch((error) => {
    captchaError = error.message;
    box.textContent = error.message;
    return null;
  });
}

export function loginView() {
  return authForm({ title: "登录题有据社区", submitLabel: "登录", register: false });
}

export function registerView() {
  return authForm({ title: "注册账号", submitLabel: "注册", register: true });
}

const REQUEST_STATUS = {
  pending: '<span class="chip bg-amber-50 text-amber-700">待核对</span>',
  granted: '<span class="chip bg-emerald-50 text-emerald-700">已开通</span>',
  declined: '<span class="chip bg-rose-50 text-rose-600">未确认</span>',
  cancelled: '<span class="chip">已撤回</span>',
};

function incomingHtml(incoming) {
  if (!incoming.length) return '<p class="mt-3 text-sm text-slate-400">还没有买家通知你付款。</p>';
  return `<ul class="mt-2 text-sm">${incoming
    .map(
      (r) => `<li class="border-t border-slate-100 py-3">
        <div class="flex flex-wrap items-center gap-2">${REQUEST_STATUS[r.status]}
          <a href="#/u/${encodeURIComponent(r.buyer_username)}" class="font-medium">${escapeHtml(r.buyer_name || r.buyer_username)}</a>
          <span class="text-xs text-slate-400">@${escapeHtml(r.buyer_username)} · ${timeAgo(r.created_at)}</span>
          <span class="ml-auto font-medium text-amber-600">${priceLabel(r.price_cents)}</span></div>
        <div class="mt-1 text-slate-500">《<a href="#/pack/${r.pack_id}" class="hover:text-emerald-700">${escapeHtml(r.pack_title)}</a>》 · 付款信息：${escapeHtml(r.buyer_note)}</div>
        ${r.status === "declined" ? `<div class="mt-1 text-xs text-rose-600">你的回复：${escapeHtml(r.decline_reason)}</div>` : ""}
        ${
          r.status === "pending"
            ? `<div class="mt-2 flex gap-2">
          <button class="btn btn-primary" data-grant="${r.id}">已收到，开通</button>
          <button class="btn" data-decline="${r.id}">没收到</button></div>`
            : ""
        }</li>`,
    )
    .join("")}</ul>`;
}

function outgoingHtml(outgoing) {
  if (!outgoing.length) return "";
  return `<section class="card p-5">
    <h2 class="font-semibold">我的付款通知</h2>
    <ul class="mt-2 text-sm">${outgoing
      .map(
        (r) => `<li class="flex flex-wrap items-center gap-2 border-t border-slate-100 py-2">${REQUEST_STATUS[r.status]}
          <a href="#/pack/${r.pack_id}" class="hover:text-emerald-700">${escapeHtml(r.pack_title)}</a>
          <span class="text-xs text-slate-400">${escapeHtml(r.author_name || r.author_username)} · ${priceLabel(r.price_cents)} · ${timeAgo(r.created_at)}</span>
          ${r.status === "declined" ? `<span class="w-full text-xs text-rose-600">作者回复：${escapeHtml(r.decline_reason)}</span>` : ""}</li>`,
      )
      .join("")}</ul></section>`;
}

function paymentHtml(payment) {
  return `<section class="card p-5" id="payment">
    <h2 class="font-semibold">收款方式</h2>
    <p class="mt-1 text-xs leading-5 text-slate-500">卖原创题包用。只有登录用户在你的付费题包页能看到。平台不经手钱，收款与退款由你和买家自行处理，收款合规由你自己负责。</p>
    <form id="paymentForm" class="mt-3 space-y-2">
      <textarea class="input" name="note" rows="3" maxlength="300" placeholder="如：微信 / 支付宝扫下方收款码，备注你的社区用户名；有问题加微信 xxx。">${escapeHtml(payment.note)}</textarea>
      <button class="btn" type="submit">保存收款说明</button>
    </form>
    <div class="mt-4">
      <div class="label">收款码（可选，PNG / JPG / WebP，512 KB 以内）</div>
      ${payment.has_qr ? `<img src="/api/users/${encodeURIComponent(state.user.username)}/pay-qr?t=${Date.now()}" alt="我的收款码" class="mt-1 max-h-40 rounded border border-slate-100">` : ""}
      <div class="mt-2 flex items-center gap-2">
        <label class="btn cursor-pointer">${payment.has_qr ? "更换" : "上传"}收款码<input type="file" id="qrInput" accept="image/png,image/jpeg,image/webp" class="hidden"></label>
        ${payment.has_qr ? '<button type="button" class="btn btn-danger" id="qrDelete">删除</button>' : ""}
      </div>
    </div>
  </section>`;
}

export async function meView() {
  if (!state.user) return needLogin("登录后才能看「题包与收藏」。");
  const [data, payment, requests, bookmarksRes, followingRes] = await Promise.all([
    api("/api/me/packs"),
    api("/api/me/payment"),
    api("/api/me/purchase-requests"),
    api("/api/me/bookmarks").catch(() => ({ bookmarks: [] })),
    api("/api/me/following").catch(() => ({ following: [] })),
  ]);
  const bookmarks = bookmarksRes.bookmarks || [];
  const following = followingRes.following || [];
  const pendingCount = requests.incoming.filter((r) => r.status === "pending").length;
  if (state.user.pending_sales !== pendingCount) {
    state.user.pending_sales = pendingCount;
    window.dispatchEvent(new Event("tyj:session"));
  }
  const totalBuyers = data.packs.reduce((sum, p) => sum + Number(p.buyers || 0), 0);
  const totalCents = data.packs.reduce((sum, p) => sum + Number(p.estimated_cents || 0), 0);
  const packs = data.packs
    .map(
      (pack) => `<tr class="border-t border-slate-100">
        <td class="py-2 pr-3"><a href="#/pack/${pack.id}" class="text-[#142638] hover:text-[#0e786f]">${escapeHtml(pack.title)}</a>
          ${pack.review_note ? `<div class="text-xs text-slate-400">审核意见：${escapeHtml(pack.review_note)}</div>` : ""}</td>
        <td class="py-2 pr-3">${statusChip(pack.status)}</td>
        <td class="py-2 pr-3 text-slate-500">${priceLabel(pack.price_cents)}</td>
        <td class="py-2 pr-3 text-slate-500">${pack.question_count} 题 · ${pack.downloads} 次下载</td>
        <td class="py-2 text-right text-slate-500">${
          pack.price_cents > 0
            ? `${pack.buyers} 人购买 · 约 ${priceLabel(pack.estimated_cents)}${
                pack.pending_requests ? ` <span class="chip chip-amber">${pack.pending_requests} 条待核对</span>` : ""
              }`
            : "—"
        }</td></tr>`,
    )
    .join("");
  const packCards = data.packs
    .map(
      (pack) => `<div class="border-t border-slate-100 py-3 text-sm">
        <div class="flex items-start justify-between gap-2">
          <a href="#/pack/${pack.id}" class="font-medium text-[#142638] hover:text-[#0e786f]">${escapeHtml(pack.title)}</a>
          ${statusChip(pack.status)}
        </div>
        <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
          <span>${priceLabel(pack.price_cents)}</span>
          <span>${pack.question_count} 题 · ${pack.downloads} 次下载</span>
          ${
            pack.price_cents > 0
              ? `<span>${pack.buyers} 人购买 · 约 ${priceLabel(pack.estimated_cents)}${
                  pack.pending_requests ? ` <span class="chip chip-amber">${pack.pending_requests} 条待核对</span>` : ""
                }</span>`
              : ""
          }
        </div>
        ${pack.review_note ? `<div class="mt-1 text-xs text-slate-400">审核意见：${escapeHtml(pack.review_note)}</div>` : ""}
      </div>`,
    )
    .join("");
  const owned = data.owned
    .map(
      (pack) => `<li class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2">
        <a href="#/pack/${pack.id}" class="hover:text-[#0e786f]">${escapeHtml(pack.title)}</a>
        <span class="text-xs text-slate-400">${escapeHtml(pack.author_name)} · ${timeAgo(pack.redeemed_at)}${pack.source === "redeem" ? "兑换" : "开通"}</span></li>`,
    )
    .join("");
  const bookmarkRows = bookmarks
    .map(
      (pack) => `<li class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2">
        <a href="#/pack/${pack.id}" class="font-medium text-[#142638] hover:text-[#0e786f]">${escapeHtml(pack.title)}</a>
        <span class="text-xs text-slate-400">${escapeHtml(pack.author_name || pack.author_username)} · ${pack.question_count} 题 · ${priceLabel(pack.price_cents)}</span></li>`,
    )
    .join("");
  const followingRows = following
    .map(
      (u) => `<li class="flex items-center justify-between gap-2.5 border-t border-slate-100 py-2.5">
        <a href="#/u/${encodeURIComponent(u.username)}" class="flex min-w-0 items-center gap-2.5 hover:text-[#0e786f]">
          ${avatar(u.display_name || u.username, "h-8 w-8 text-xs")}
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-[#142638]">${escapeHtml(u.display_name || u.username)}${u.trusted_author ? ' <span class="chip chip-teal">✓</span>' : ""}</div>
            <div class="truncate text-xs text-slate-400">${u.pack_count} 份公开资源${u.latest_pack_at ? ` · 最近上新 ${timeAgo(u.latest_pack_at)}` : ""}</div>
          </div>
        </a>
        <a href="#/u/${encodeURIComponent(u.username)}" class="btn btn-sm shrink-0">逛教研室</a>
      </li>`,
    )
    .join("");
  setView(`
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3 sm:mb-5">
      <div>
        <h1 class="editorial-title text-xl font-bold text-[#142638] sm:text-2xl">题包与收藏</h1>
        <p class="mt-0.5 text-xs text-slate-500">管理我发布的题包、核对付款通知、查看收藏和关注的老师</p>
      </div>
      <div class="flex w-full gap-2 sm:w-auto">
        <a class="btn btn-soft flex-1 sm:flex-none" href="#/u/${encodeURIComponent(state.user.username)}">我的教研室</a>
        <a class="btn flex-1 sm:flex-none" href="#/settings">账号设置</a>
      </div>
    </div>
    <div class="h-scroll-rail mb-4 md:hidden" aria-label="快捷跳转">
      <button type="button" class="pill-filter" data-scroll-to="me-packs">已发布 (${data.packs.length})</button>
      <button type="button" class="pill-filter ${pendingCount ? "is-active" : ""}" data-scroll-to="sales">付款通知${pendingCount ? ` (${pendingCount})` : ""}</button>
      <button type="button" class="pill-filter" data-scroll-to="me-bookmarks">★ 收藏 (${bookmarks.length})</button>
      <button type="button" class="pill-filter" data-scroll-to="me-following">关注 (${following.length})</button>
      <button type="button" class="pill-filter" data-scroll-to="me-owned">已购 (${data.owned.length})</button>
      <button type="button" class="pill-filter" data-scroll-to="payment">收款与兑换</button>
    </div>
    <div class="grid gap-5 md:grid-cols-[1fr_320px]">
      <div class="min-w-0 space-y-5">
        <section class="card p-4 sm:p-5" id="me-packs">
          <div class="flex flex-wrap items-center justify-between gap-2"><h2 class="font-semibold text-[#142638]">我发布的资源</h2>
            <a href="#/upload" class="btn btn-primary btn-sm">发布题包</a></div>
          ${
            packs
              ? `<div class="mt-3 sm:hidden">${packCards}</div>
                 <div class="mt-3 hidden overflow-x-auto sm:block"><table class="w-full text-sm"><tbody>${packs}</tbody></table></div>`
              : '<p class="mt-3 text-sm text-slate-400">还没有发布过题包或好题。</p>'
          }
          ${totalBuyers ? `<p class="mt-3 text-xs text-slate-400">合计 ${totalBuyers} 人购买，按开通时标价估算约 ${priceLabel(totalCents)}。兑换码可能是团购价，实际收入以你自己的收款记录为准。</p>` : ""}
        </section>
        <section class="card p-4 sm:p-5" id="sales">
          <h2 class="font-semibold text-[#142638]">付款通知 ${pendingCount ? `<span class="chip chip-amber">${pendingCount} 条待核对</span>` : ""}</h2>
          <p class="mt-1 text-xs text-slate-500">买家付款后点了「我已付款」。先在你的微信 / 支付宝里核对到账，再点开通；没收到就点「没收到」并写原因。绑定邮箱后会自动收到新付款邮件提醒。</p>
          ${incomingHtml(requests.incoming)}
        </section>
        <section class="card p-4 sm:p-5" id="me-bookmarks">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-[#142638]">★ 我的收藏 <span class="text-xs font-normal text-slate-400">${bookmarks.length}</span></h2>
            ${bookmarks.length ? '<a href="#/?bookmarked=1" class="text-xs text-[#0e786f] hover:underline">在发现页浏览 →</a>' : ""}
          </div>
          ${bookmarkRows ? `<ul class="mt-2 text-sm">${bookmarkRows}</ul>` : '<p class="mt-3 text-sm text-slate-400">还没有收藏题包或好题。</p>'}
        </section>
        <section class="card p-4 sm:p-5" id="me-following">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-[#142638]">我关注的老师 <span class="text-xs font-normal text-slate-400">${following.length}</span></h2>
            ${following.length ? '<a href="#/?following=1" class="text-xs text-[#0e786f] hover:underline">看 TA 们的动态 →</a>' : ""}
          </div>
          ${followingRows ? `<ul class="mt-2 text-sm">${followingRows}</ul>` : '<p class="mt-3 text-sm text-slate-400">还没有关注其他老师，在任意教研室主页点「+ 关注老师」即可订阅上新。</p>'}
        </section>
        <section class="card p-4 sm:p-5" id="me-owned">
          <h2 class="font-semibold text-[#142638]">我购买的题包</h2>
          ${owned ? `<ul class="mt-2 text-sm">${owned}</ul>` : '<p class="mt-3 text-sm text-slate-400">还没有购买过付费题包。</p>'}
        </section>
        ${outgoingHtml(requests.outgoing)}
      </div>
      <aside class="min-w-0 space-y-5">
        ${paymentHtml(payment)}
        <section class="card p-5">
          <h2 class="font-semibold text-[#142638]">输入兑换码</h2>
          <p class="mt-1 text-xs text-slate-500">向作者购买后拿到的 16 位兑换码。</p>
          <form id="redeemForm" class="mt-3 flex gap-2">
            <input class="input font-mono uppercase" name="code" placeholder="ABCD-EFGH-JKLM-NPQR" maxlength="24" required>
            <button class="btn btn-primary shrink-0" type="submit">兑换</button>
          </form>
        </section>
      </aside>
    </div>`);
  document.querySelectorAll("[data-scroll-to]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.scrollTo)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
  bindRedeemForm(document.getElementById("redeemForm"));
  bindSales();
  bindPayment();
}

export async function desktopAuthView() {
  if (!state.user) {
    return needLogin("请先登录社区账号，再授权题有据桌面端一键上传题包。");
  }
  const params = queryParams();
  const label = (params.get("label") || "题有据桌面端").slice(0, 40);
  setView(`
    <div class="card mx-auto mt-6 max-w-md p-6">
      <h1 class="text-lg font-semibold text-slate-900">授权题有据桌面端上传</h1>
      <p class="mt-2 text-sm leading-6 text-slate-600">
        当前已登录账号：<strong class="text-slate-900">${escapeHtml(state.user.display_name || state.user.username)}</strong>
        <span class="text-xs text-slate-400">(@${escapeHtml(state.user.username)})</span>
      </p>
      <p class="mt-2 text-xs leading-5 text-slate-500">
        授权后，题有据桌面端将只获取上传题包所需的专用令牌（本机加密存储），可在「我的 → 已授权的桌面端」随时吊销。
      </p>
      <div class="mt-5 flex flex-wrap gap-2">
        <button id="grantDesktopBtn" type="button" class="btn btn-primary flex-1">确认授权并回到题有据</button>
        <a href="#/" class="btn">取消</a>
      </div>
      <div id="desktopAuthFallback" class="mt-4 hidden rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900">
        <p class="font-medium">正在唤起题有据桌面端…</p>
        <p class="mt-1">如果浏览器没有自动弹出打开提示，请点击：<a id="desktopAuthUriLink" href="#" class="font-semibold underline">立即回到题有据</a></p>
      </div>
    </div>`);
  document.getElementById("grantDesktopBtn").addEventListener("click", (event) =>
    busy(event.currentTarget, async () => {
      const result = await api("/api/desktop-tokens", { method: "POST", body: { label } });
      const u = result.user || state.user;
      const uri =
        "tiyouju://community-auth?" +
        new URLSearchParams({
          token: result.token,
          username: u.username || "",
          display_name: u.display_name || u.username || "",
          role: u.role || "user",
          site: location.origin + "/",
        }).toString();
      const box = document.getElementById("desktopAuthFallback");
      const link = document.getElementById("desktopAuthUriLink");
      if (link) link.href = uri;
      if (box) box.classList.remove("hidden");
      toast("授权成功，正在返回题有据桌面端…", "success");
      location.href = uri;
    }),
  );
}

function bindSales() {
  document.querySelectorAll("[data-grant]").forEach((button) =>
    button.addEventListener("click", () => {
      if (!window.confirm("确认已经在你的收款记录里看到这笔钱了？开通后买家立刻可以下载。")) return;
      busy(button, async () => {
        await api(`/api/purchase-requests/${button.dataset.grant}/grant`, { method: "POST", body: {} });
        toast("已开通。", "success");
        meView();
      });
    }),
  );
  document.querySelectorAll("[data-decline]").forEach((button) =>
    button.addEventListener("click", () => {
      const reason = window.prompt("写一句原因，买家能看到（如：没有查到这笔转账，请核对后重新通知）：");
      if (!reason) return;
      busy(button, async () => {
        await api(`/api/purchase-requests/${button.dataset.decline}/decline`, { method: "POST", body: { reason } });
        toast("已回复买家。");
        meView();
      });
    }),
  );
}

function bindPayment() {
  const form = document.getElementById("paymentForm");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(form.querySelector("button"), async () => {
      await api("/api/me/payment", { method: "POST", body: { note: new FormData(form).get("note") } });
      toast("收款说明已保存。", "success");
    });
  });
  document.getElementById("qrInput").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      toast("收款码图片不能超过 512 KB。", "error");
      return;
    }
    const body = new FormData();
    body.append("file", file);
    try {
      await api("/api/me/payment/qr", { method: "POST", form: body });
      toast("收款码已上传。", "success");
      meView();
    } catch (error) {
      toast(error.message, "error");
    }
  });
  document.getElementById("qrDelete")?.addEventListener("click", (event) => {
    if (!window.confirm("删除收款码？")) return;
    busy(event.currentTarget, async () => {
      await api("/api/me/payment/qr", { method: "DELETE" });
      toast("已删除。");
      meView();
    });
  });
}

export function bindRedeemForm(form, onDone) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(form.querySelector("button"), async () => {
      const result = await api("/api/redeem", { method: "POST", body: { code: new FormData(form).get("code") } });
      form.reset();
      toast(result.already_owned ? `你已经拥有《${result.title}》，这个码没有被用掉。` : `兑换成功：《${result.title}》`, "success");
      if (onDone) onDone(result);
      else location.hash = `#/pack/${result.pack_id}`;
    });
  });
}

export async function userView(username) {
  const data = await apiCached(`/api/users/${encodeURIComponent(username)}`);
  const { user, stats = {}, viewer = {} } = data;
  const specialty = String(user.specialty_tags || "")
    .split(",")
    .filter(Boolean)
    .map((tag) => `<span class="chip chip-teal">${escapeHtml(tag)}</span>`)
    .join("");
  const multiPacks = (data.packs || []).filter((p) => !p.is_single);
  const singlePacks = (data.packs || []).filter((p) => p.is_single);
  const tab = queryParams().get("tab") || (multiPacks.length ? "packs" : singlePacks.length ? "singles" : "packs");
  const tabLink = (t) => `#/u/${encodeURIComponent(user.username)}?tab=${t}`;

  let contentHtml = "";
  if (tab === "singles") {
    contentHtml = singlePacks.length
      ? `<div class="grid grid-cols-1 gap-4 lg:grid-cols-2">${singlePacks.map(singleFeedCard).join("")}</div>`
      : '<div class="card p-10 text-center text-sm text-slate-400">还没有公开的好题板书。</div>';
  } else if (tab === "posts") {
    contentHtml = (data.posts || []).length
      ? `<div class="space-y-3">${data.posts
          .map(
            (p) => `<a href="#/post/${p.id}" class="card block p-4 transition hover:border-[#0e786f]/30 hover:shadow-sm">
              <div class="font-medium text-[#142638]">${escapeHtml(p.title)}</div>
              <div class="mt-1 text-xs text-slate-400">${p.like_count} 赞 · ${p.comment_count} 评论 · ${timeAgo(p.created_at)}</div>
            </a>`,
          )
          .join("")}</div>`
      : '<div class="card p-10 text-center text-sm text-slate-400">还没有发表教学心得。</div>';
  } else {
    contentHtml = multiPacks.length
      ? `<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">${multiPacks.map(packCard).join("")}</div>`
      : '<div class="card p-10 text-center text-sm text-slate-400">还没有公开的专题题包。</div>';
  }

  setView(`
    <div class="mb-3 text-xs text-slate-500">
      <a href="${escapeHtml(state.lastBrowseHash || "#/")}" class="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white hover:text-[#0e786f]">← 返回社区发现</a>
    </div>
    <section class="studio-banner p-5 sm:p-6">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex min-w-0 items-start gap-4">
          ${avatar(user.display_name || user.username, "h-14 w-14 text-xl")}
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="editorial-title text-xl font-bold text-[#142638] sm:text-2xl">${escapeHtml(user.display_name || user.username)}</h1>
              ${user.trusted_author ? '<span class="chip chip-teal font-medium">✓ 可信作者</span>' : ""}
              ${user.role === "admin" ? '<span class="chip">管理员</span>' : ""}
            </div>
            <p class="mt-0.5 text-xs text-slate-400">@${escapeHtml(user.username)} · ${timeAgo(user.created_at)}加入个人教研室</p>
            ${user.bio ? `<p class="mt-2.5 max-w-2xl text-sm leading-6 text-slate-600">${escapeHtml(user.bio)}</p>` : ""}
            ${specialty ? `<div class="mt-2.5 flex flex-wrap gap-1.5">${specialty}</div>` : ""}
          </div>
        </div>
        <div class="flex w-full shrink-0 items-center gap-2 sm:w-auto">
          ${
            viewer.is_self
              ? '<a href="#/settings" class="btn btn-sm flex-1 sm:flex-none">编辑教研室资料</a><a href="#/upload" class="btn btn-primary btn-sm flex-1 sm:flex-none">发布资源</a>'
              : `<button type="button" class="btn w-full sm:w-auto ${viewer.following ? "btn-soft" : "btn-primary"}" id="studioFollowBtn">${viewer.following ? "已关注" : "+ 关注老师"}</button>`
          }
        </div>
      </div>

      <dl class="mt-4 grid grid-cols-2 gap-3 border-t border-slate-200/70 pt-4 text-xs sm:mt-5 sm:grid-cols-5">
        <div><dt class="text-slate-400">精选专题</dt><dd class="mt-0.5 text-base font-bold text-[#142638] tabular-nums">${stats.pack_count || 0}</dd></div>
        <div><dt class="text-slate-400">好题板书</dt><dd class="mt-0.5 text-base font-bold text-[#142638] tabular-nums">${stats.single_count || 0}</dd></div>
        <div><dt class="text-slate-400">累计导入</dt><dd class="mt-0.5 text-base font-bold text-[#142638] tabular-nums">${stats.total_downloads || 0}</dd></div>
        <div><dt class="text-slate-400">关注老师</dt><dd class="mt-0.5 text-base font-bold text-[#142638] tabular-nums" id="studioFollowerCount">${stats.follower_count || 0}</dd></div>
        <div class="col-span-2 sm:col-span-1"><dt class="text-slate-400">开通口碑</dt><dd class="mt-0.5 text-sm font-semibold text-[#0e786f] tabular-nums">${
          stats.granted_count > 0
            ? `${stats.granted_count} 次${stats.avg_grant_minutes ? ` · ${formatResponseMinutes(stats.avg_grant_minutes)}` : ""}`
            : "免费共享为主"
        }</dd></div>
      </dl>
    </section>

    <div class="mt-5 flex flex-wrap items-center justify-between gap-3">
      <div class="kind-segment" role="tablist">
        <a href="${tabLink("packs")}" class="kind-segment-item ${tab === "packs" ? "is-active" : ""}">精选专题 <span class="kind-segment-count">${multiPacks.length}</span></a>
        <a href="${tabLink("singles")}" class="kind-segment-item ${tab === "singles" ? "is-active" : ""}">好题板书 <span class="kind-segment-count">${singlePacks.length}</span></a>
        <a href="${tabLink("posts")}" class="kind-segment-item ${tab === "posts" ? "is-active" : ""}">教学心得 <span class="kind-segment-count">${(data.posts || []).length}</span></a>
      </div>
    </div>

    <div class="mt-4">${contentHtml}</div>`);

  bindQuickLookTriggers();
  document.getElementById("studioFollowBtn")?.addEventListener("click", (ev) => {
    if (!state.user) {
      location.hash = `#/login?next=${encodeURIComponent(location.hash)}`;
      return;
    }
    const btn = ev.currentTarget;
    busy(btn, async () => {
      const res = await api(`/api/users/${encodeURIComponent(user.username)}/follow`, { method: "POST", body: {} });
      btn.classList.toggle("btn-soft", res.following);
      btn.classList.toggle("btn-primary", !res.following);
      btn.textContent = res.following ? "已关注" : "+ 关注老师";
      const fc = document.getElementById("studioFollowerCount");
      if (fc) fc.textContent = String(res.follower_count);
      toast(res.following ? `已关注 ${user.display_name || user.username}。` : "已取消关注。", "success");
    });
  });
}
