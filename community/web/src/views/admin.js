import { api, state } from "../api.js";
import { escapeHtml, megabytes, priceLabel, timeAgo } from "../render.js";
import { busy, queryParams, setView, toast } from "../ui.js";
import { statusChip } from "./account.js";

const TABS = [
  ["pending", "待审题包"],
  ["approved", "已上架"],
  ["rejected", "已驳回"],
  ["taken_down", "已下架"],
  ["withdrawn", "已撤回"],
  ["reports", "举报"],
  ["feedback", "用户反馈"],
  ["users", "用户"],
];

export async function adminView() {
  if (state.user?.role !== "admin") {
    setView('<div class="card mx-auto max-w-md p-8 text-center text-slate-600">只有管理员能打开这一页。</div>');
    return;
  }
  const tab = queryParams().get("tab") || "pending";
  const nav = TABS.map(
    ([key, label]) => `<a href="#/admin?tab=${key}" class="nav-link ${tab === key ? "is-active" : ""}">${label}</a>`,
  ).join("");
  const [storage, body] = await Promise.all([
    api("/api/admin/storage").catch(() => null),
    tab === "reports"
      ? reportsHtml()
      : tab === "feedback"
        ? feedbackHtml()
        : tab === "users"
          ? usersHtml()
          : packsHtml(tab),
  ]);
  const storageBar = storage
    ? `<div class="card mt-3 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-slate-600">
        <span>R2 免费存储占用：<strong>${megabytes(storage.used_bytes)}</strong> / ${megabytes(storage.max_total_bytes)}
          （在存 ${storage.active_packs} 份）</span>
        ${storage.recoverable_packs ? `<span class="text-amber-700">有 ${storage.recoverable_packs} 份未售出的已驳回/撤回/下架题包可清理（可释放 ${megabytes(storage.recoverable_bytes)}）</span>` : ""}
      </div>`
    : "";
  setView(`<h1 class="editorial-title text-xl font-bold text-[#142638]">管理后台</h1>
    ${storageBar}
    <nav class="h-scroll-rail mt-3 text-sm sm:flex-wrap">${nav}</nav>
    <div class="mt-4">${body}</div>`);
  bindActions();
}

async function packsHtml(status) {
  const { packs } = await api(`/api/admin/packs?status=${status}`);
  if (!packs.length) return '<div class="card p-8 text-center text-sm text-slate-400">没有题包。</div>';
  return `<div class="space-y-3">${packs
    .map(
      (p) => `<div class="card flex flex-wrap items-center gap-3 p-4">
      <div class="min-w-0 flex-1">
        <a href="#/pack/${p.id}" class="font-medium text-slate-900 hover:text-emerald-700">${escapeHtml(p.title)}</a>
        <div class="mt-1 flex flex-wrap gap-2 text-xs text-slate-400">${statusChip(p.status)}
          <span>${escapeHtml(p.author_name)}（@${escapeHtml(p.author_username)}）</span>
          <span>${escapeHtml(p.stage)} ${escapeHtml(p.subject)} ${p.year || ""}</span>
          <span>${p.question_count} 题 · ${megabytes(p.size)} · ${priceLabel(p.price_cents)}</span>
          ${p.originality === "original" ? `<span class="chip bg-emerald-50 text-emerald-700">声明原创${p.price_cents > 0 ? "，付费：抽查预览题是否为教辅 / 真题原题" : ""}</span>` : ""}
          ${p.include_originals ? '<span class="chip bg-sky-50 text-sky-700">含原卷，注意核实版权</span>' : ""}
          <span>${timeAgo(p.created_at)}提交</span></div>
        ${p.review_note ? `<div class="mt-1 text-xs text-slate-500">意见：${escapeHtml(p.review_note)}</div>` : ""}
      </div>
      <div class="flex flex-wrap gap-2">
        ${status === "pending" ? `<button class="btn btn-primary" data-review="${p.id}" data-action="approve">通过</button>
          <button class="btn btn-danger" data-review="${p.id}" data-action="reject">驳回</button>` : ""}
        ${status === "approved" ? `<button class="btn btn-danger" data-review="${p.id}" data-action="takedown">下架</button>` : ""}
        ${status === "taken_down" && !p.r2_purged_at ? `<button class="btn" data-review="${p.id}" data-action="restore">恢复上架</button>` : ""}
        ${(status === "rejected" || status === "taken_down" || status === "withdrawn") && !p.r2_purged_at ? `<button class="btn btn-danger" data-purge="${p.id}" data-buyers="${p.buyers || 0}">清理存储</button>` : ""}
        ${p.r2_purged_at ? '<span class="chip">存储已清理</span>' : ""}
      </div></div>`,
    )
    .join("")}</div>`;
}

async function reportsHtml() {
  const { reports } = await api("/api/admin/reports");
  if (!reports.length) return '<div class="card p-8 text-center text-sm text-slate-400">没有待处理的举报。</div>';
  const targetLink = (r) =>
    r.target_type === "pack" ? `#/pack/${r.target_id}` : r.target_type === "post" ? `#/post/${r.target_id}` : null;
  const typeName = { pack: "题包", post: "心得", comment: "评论" };
  return `<div class="space-y-3">${reports
    .map((r) => {
      const href = targetLink(r);
      return `<div class="card p-4">
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <span class="chip">${typeName[r.target_type]}</span>
          ${href ? `<a href="${href}" class="font-medium hover:text-emerald-700">${escapeHtml(r.target_title || r.target_id)}</a>` : `<span>${escapeHtml(r.target_title || r.target_id)}</span>`}
          <span class="text-xs text-slate-400">@${escapeHtml(r.reporter_username)} · ${timeAgo(r.created_at)}</span></div>
        <p class="mt-2 text-sm text-slate-600">${escapeHtml(r.reason)}</p>
        <div class="mt-3 flex gap-2">
          <button class="btn btn-danger" data-resolve="${r.id}" data-action="takedown">下架该内容</button>
          <button class="btn" data-resolve="${r.id}" data-action="dismiss">驳回举报</button></div></div>`;
    })
    .join("")}</div>`;
}

async function feedbackHtml() {
  const status = queryParams().get("status") || "new";
  const { items = [], counts = {}, total_image_bytes = 0 } = await api(
    `/api/admin/feedback?status=${encodeURIComponent(status)}`,
  );
  const catLabel = { bug: "问题反馈", suggestion: "功能建议", question: "使用疑问", other: "其他" };
  const statusLabel = { new: "未处理", read: "已读", resolved: "已解决", archived: "已归档" };
  const filters = [
    ["new", `未处理 (${counts.new || 0})`],
    ["read", `已读 (${counts.read || 0})`],
    ["resolved", `已解决 (${counts.resolved || 0})`],
    ["all", `全部 (${counts.all || 0})`],
  ]
    .map(
      ([k, label]) =>
        `<a href="#/admin?tab=feedback&status=${k}" class="nav-link ${status === k ? "is-active" : ""}">${label}</a>`,
    )
    .join("");
  const head = `<div class="mb-3 flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap gap-1.5 text-xs">${filters}</div>
    <span class="text-xs text-slate-500">反馈截图占用：${megabytes(total_image_bytes)}</span>
  </div>`;
  if (!items.length) {
    return `${head}<div class="card p-8 text-center text-sm text-slate-400">当前筛选下没有用户反馈。</div>`;
  }
  const cards = items
    .map((item) => {
      const thumbs = (item.images || [])
        .map((img, i) =>
          img.url
            ? `<figure class="overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                <a href="${img.url}" target="_blank" rel="noopener noreferrer" class="block">
                  <img src="${img.url}" alt="截图 ${i + 1}" class="h-36 w-full object-cover hover:opacity-90" loading="lazy">
                </a>
                <figcaption class="px-2 py-1.5 text-[11px] text-slate-600">
                  <div class="font-medium text-slate-700">图 ${i + 1} · ${escapeHtml(img.scene || img.page_path || "题有据界面")}</div>
                  ${img.caption ? `<div class="mt-0.5 text-slate-500">${escapeHtml(img.caption)}</div>` : ""}
                </figcaption>
              </figure>`
            : `<div class="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-400">图 ${i + 1} 已清理</div>`,
        )
        .join("");
      return `<div class="card p-4">
        <div class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <strong class="font-mono text-slate-800">${escapeHtml(item.id)}</strong>
          <span class="chip">${catLabel[item.category] || "反馈"}</span>
          <span class="chip ${item.status === "new" ? "bg-amber-50 text-amber-700" : item.status === "resolved" ? "bg-emerald-50 text-emerald-700" : ""}">${statusLabel[item.status] || item.status}</span>
          ${item.app_version ? `<span>版本 ${escapeHtml(item.app_version)}</span>` : ""}
          ${item.platform ? `<span>${escapeHtml(item.platform)}</span>` : ""}
          ${item.contact ? `<span class="text-emerald-700">联系：${escapeHtml(item.contact)}</span>` : ""}
          <span class="ml-auto">${timeAgo(item.created_at)}</span>
        </div>
        <div class="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">${escapeHtml(item.message)}</div>
        ${thumbs ? `<div class="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">${thumbs}</div>` : ""}
        ${item.admin_note ? `<div class="mt-2 rounded bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">处理备注：${escapeHtml(item.admin_note)}</div>` : ""}
        <div class="mt-3 flex flex-wrap gap-2">
          ${item.status !== "read" ? `<button class="btn btn-sm" data-fb-status="${escapeHtml(item.id)}" data-status="read">标记已读</button>` : ""}
          ${item.status !== "resolved" ? `<button class="btn btn-sm btn-primary" data-fb-status="${escapeHtml(item.id)}" data-status="resolved">标记已解决</button>` : ""}
          <button class="btn btn-sm" data-fb-note="${escapeHtml(item.id)}" data-current-status="${escapeHtml(item.status)}" data-current-note="${escapeHtml(item.admin_note || "")}">写备注</button>
          ${!item.images_purged_at && (item.images || []).length ? `<button class="btn btn-sm btn-danger" data-fb-purge="${escapeHtml(item.id)}">清理截图省空间</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
  return `${head}<div class="space-y-3">${cards}</div>`;
}

async function usersHtml() {
  const q = queryParams().get("q") || "";
  const { users } = await api(`/api/admin/users?q=${encodeURIComponent(q)}`);
  return `<form id="userSearch" class="mb-3"><input class="input max-w-xs" name="q" value="${escapeHtml(q)}" placeholder="搜索用户名"></form>
    <div class="card divide-y divide-slate-100">${users
      .map(
        (u) => `<div class="flex flex-wrap items-center gap-2 p-3 text-sm sm:gap-3">
        <a href="#/u/${encodeURIComponent(u.username)}" class="font-medium text-[#142638] hover:text-[#0e786f]">${escapeHtml(u.display_name || u.username)}</a>
        <span class="text-xs text-slate-400">@${escapeHtml(u.username)} · ${timeAgo(u.created_at)}注册 · ${u.approved_packs || 0} 份已上架</span>
        ${u.role === "admin" ? '<span class="chip">管理员</span>' : ""}
        ${u.trusted_author ? '<span class="chip chip-teal">✓ 可信作者</span>' : ""}
        ${u.banned_at ? '<span class="chip bg-rose-50 text-rose-600">已停用</span>' : ""}
        <div class="ml-auto flex flex-wrap gap-2">
        ${!u.banned_at ? `<button class="btn btn-sm ${u.trusted_author ? "btn-soft" : ""}" data-trust="${u.id}" data-trusted="${u.trusted_author ? "0" : "1"}">${u.trusted_author ? "取消可信" : "设为可信作者"}</button>` : ""}
        ${u.has_payment ? `<button class="btn btn-sm" data-clear-pay="${u.id}">清除收款信息</button>` : ""}
        ${u.role !== "admin" ? `<button class="btn btn-sm ${u.banned_at ? "" : "btn-danger"}" data-ban="${u.id}" data-banned="${u.banned_at ? "0" : "1"}">${u.banned_at ? "恢复" : "停用"}</button>` : ""}
        </div></div>`,
      )
      .join("")}</div>`;
}

function bindActions() {
  document.querySelectorAll("[data-review]").forEach((button) =>
    button.addEventListener("click", () => {
      const action = button.dataset.action;
      let note = "";
      if (action === "reject" || action === "takedown") {
        note = window.prompt(action === "reject" ? "驳回理由（作者能看到）：" : "下架理由（作者能看到）：") || "";
        if (!note) return;
      }
      busy(button, async () => {
        await api(`/api/admin/packs/${button.dataset.review}/review`, { method: "POST", body: { action, note } });
        toast("已处理。", "success");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-resolve]").forEach((button) =>
    button.addEventListener("click", () => {
      const note = window.prompt("处理说明（可选）：") ?? null;
      if (note === null) return;
      busy(button, async () => {
        await api(`/api/admin/reports/${button.dataset.resolve}/resolve`, {
          method: "POST",
          body: { action: button.dataset.action, note },
        });
        toast("已处理。", "success");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-trust]").forEach((button) =>
    button.addEventListener("click", () => {
      const trusted = button.dataset.trusted === "1";
      busy(button, async () => {
        await api(`/api/admin/users/${button.dataset.trust}/trust`, { method: "POST", body: { trusted } });
        toast(trusted ? "已设为可信作者（不含原卷题包免审直发）。" : "已取消可信作者。", "success");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-ban]").forEach((button) =>
    button.addEventListener("click", () => {
      const banned = button.dataset.banned === "1";
      if (banned && !window.confirm("停用后对方立刻被登出，不能再登录。确定？")) return;
      busy(button, async () => {
        await api(`/api/admin/users/${button.dataset.ban}/ban`, { method: "POST", body: { banned } });
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-clear-pay]").forEach((button) =>
    button.addEventListener("click", () => {
      if (!window.confirm("清除对方的收款说明和收款码？对方的付费题包将无法付款，需要的话请另外下架。")) return;
      busy(button, async () => {
        await api(`/api/admin/users/${button.dataset.clearPay}/clear-payment`, { method: "POST", body: {} });
        toast("已清除。");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-purge]").forEach((button) =>
    button.addEventListener("click", () => {
      const buyers = Number(button.dataset.buyers || 0);
      const msg = buyers > 0
        ? `已有 ${buyers} 位买家拥有该题包！强制清理存储文件后他们将无法再下载，仅用于严重违规。确定？`
        : "从 R2 删除该题包与封面文件以释放免费空间，确定？";
      if (!window.confirm(msg)) return;
      busy(button, async () => {
        await api(`/api/admin/packs/${button.dataset.purge}/purge`, {
          method: "POST",
          body: buyers > 0 ? { force: true } : {},
        });
        toast("已清理 R2 文件。", "success");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-fb-status]").forEach((button) =>
    button.addEventListener("click", () => {
      busy(button, async () => {
        await api(`/api/admin/feedback/${encodeURIComponent(button.dataset.fbStatus)}/status`, {
          method: "POST",
          body: { status: button.dataset.status },
        });
        toast("反馈状态已更新。", "success");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-fb-note]").forEach((button) =>
    button.addEventListener("click", () => {
      const note = window.prompt("填写处理备注（仅管理员可见）：", button.dataset.currentNote || "");
      if (note === null) return;
      busy(button, async () => {
        await api(`/api/admin/feedback/${encodeURIComponent(button.dataset.fbNote)}/status`, {
          method: "POST",
          body: { status: button.dataset.currentStatus || "read", admin_note: note },
        });
        toast("备注已保存。", "success");
        adminView();
      });
    }),
  );
  document.querySelectorAll("[data-fb-purge]").forEach((button) =>
    button.addEventListener("click", () => {
      if (!window.confirm("从 R2 删除这条反馈的截图以释放空间（保留文字记录），确定？")) return;
      busy(button, async () => {
        await api(`/api/admin/feedback/${encodeURIComponent(button.dataset.fbPurge)}/purge-images`, {
          method: "POST",
          body: {},
        });
        toast("反馈截图已清理。", "success");
        adminView();
      });
    }),
  );
  document.getElementById("userSearch")?.addEventListener("submit", (event) => {
    event.preventDefault();
    location.hash = `#/admin?tab=users&q=${encodeURIComponent(new FormData(event.target).get("q"))}`;
  });
}
