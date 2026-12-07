import { api, state } from "../api.js";
import { escapeHtml, timeAgo } from "../render.js";
import { busy, needLogin, setView, toast } from "../ui.js";
import { bindRecoveryEmailForm, recoveryEmailCard } from "./recovery.js";

const noDevices = "暂无已授权设备。";

function deviceRow(device) {
  return `<li class="flex items-center justify-between gap-3 border-t border-slate-100 py-3">
    <div class="min-w-0">
      <div class="break-words text-sm font-medium text-slate-800">${escapeHtml(device.label)}</div>
      <div class="text-xs text-slate-500">
        ${timeAgo(device.created_at)}授权${device.last_used_at ? ` · 最近使用 ${timeAgo(device.last_used_at)}` : ""}
      </div>
    </div>
    <button type="button" class="btn btn-danger shrink-0" data-revoke-token="${device.id}">撤销授权</button>
  </li>`;
}

export async function accountSettingsView() {
  const user = state.user;
  if (!user) return needLogin("登录后可以管理你的账号。");
  const hash = location.hash;
  const [profile, devices, recovery] = await Promise.all([
    api(`/api/users/${encodeURIComponent(user.username)}`).catch(() => null),
    api("/api/desktop-tokens").catch(() => null),
    state.config.recovery_email_enabled ? api("/api/me/recovery-email").catch(() => null) : null,
  ]);
  if (hash !== location.hash || state.user?.id !== user.id) return;
  const tokens = devices?.tokens || [];
  setView(`
    <div class="mx-auto max-w-4xl">
      <header class="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px]">账号设置</h1>
          <p class="mt-1 break-words text-sm text-slate-500">用户名 <strong class="font-medium text-slate-700">${escapeHtml(user.username)}</strong></p>
        </div>
        <a class="text-sm font-medium text-emerald-700 hover:underline" href="#/me">返回我的题包</a>
      </header>
      <div class="space-y-4">
        ${recovery ? recoveryEmailCard(recovery.email) : state.config.recovery_email_enabled
          ? '<p class="card p-5 text-sm text-slate-600">暂时无法读取邮箱绑定状态，请刷新后重试。</p>'
          : ""}
        <div class="grid gap-4 sm:grid-cols-2">
          <section class="card p-5" aria-labelledby="settingsPasswordTitle">
            <h2 id="settingsPasswordTitle" class="font-semibold text-slate-900">修改密码</h2>
            <form id="passwordForm" class="mt-4 space-y-3" onsubmit="return false">
              <div><label class="label" for="settingsOldPassword">原密码</label>
                <input id="settingsOldPassword" class="input" name="current_password" type="password"
                  autocomplete="current-password" maxlength="128" required></div>
              <div><label class="label" for="settingsNewPassword">新密码（至少 8 位）</label>
                <input id="settingsNewPassword" class="input" name="new_password" type="password"
                  autocomplete="new-password" minlength="8" maxlength="128" required></div>
              <button class="btn" type="submit">更新密码</button>
            </form>
          </section>
          <section class="card p-5" aria-labelledby="settingsProfileTitle">
            <h2 id="settingsProfileTitle" class="font-semibold text-[#142638]">个人教研室资料</h2>
            ${profile?.user ? `<form id="profileForm" class="mt-4 space-y-3" onsubmit="return false">
              <div><label class="label" for="settingsDisplayName">显示名</label>
                <input id="settingsDisplayName" class="input" name="display_name" maxlength="30"
                  value="${escapeHtml(user.display_name)}"></div>
              <div><label class="label" for="settingsSpecialty">擅长学段 / 专题标签（逗号分隔，最多 6 个）</label>
                <input id="settingsSpecialty" class="input" name="specialty_tags" maxlength="120"
                  placeholder="如：高中导数, 圆锥曲线, 一题多解"
                  value="${escapeHtml(profile.user.specialty_tags || "")}"></div>
              <div><label class="label" for="settingsBio">教研室简介</label>
                <textarea id="settingsBio" class="input" name="bio" rows="3" maxlength="300">${escapeHtml(profile.user.bio || "")}</textarea></div>
              <button class="btn btn-primary" type="submit">保存资料</button>
            </form>` : '<p class="mt-3 text-sm text-slate-600">个人资料暂时无法读取，请刷新后重试。</p>'}
          </section>
        </div>
        <section class="card p-5" aria-labelledby="settingsDevicesTitle">
          <h2 id="settingsDevicesTitle" class="font-semibold text-slate-900">已授权的桌面端</h2>
          <p class="mt-1 text-sm text-slate-600">这些设备可以从题有据桌面版直接上传题包。</p>
          <ul class="mt-3" id="desktopTokensList">${tokens.map(deviceRow).join("")}</ul>
          <p id="settingsDevicesEmpty" class="text-sm text-slate-500" ${tokens.length ? "hidden" : ""} role="status">
            ${devices ? noDevices : "暂时无法读取设备授权，请刷新后重试。"}
          </p>
        </section>
      </div>
    </div>`);
  bindRecoveryEmailForm();
  const profileForm = document.getElementById("profileForm");
  profileForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(profileForm.querySelector("button"), async () => {
      const body = Object.fromEntries(new FormData(profileForm));
      await api("/api/me/profile", { method: "POST", body });
      if (state.user?.id === user.id) {
        state.user.display_name = body.display_name.trim() || user.username;
        window.dispatchEvent(new Event("tyj:session"));
      }
      toast("资料已保存。", "success");
    });
  });
  const passwordForm = document.getElementById("passwordForm");
  passwordForm.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(passwordForm.querySelector("button"), async () => {
      await api("/api/me/password", { method: "POST", body: Object.fromEntries(new FormData(passwordForm)) });
      passwordForm.reset();
      toast("密码已修改，其他浏览器需要重新登录。", "success");
    });
  });
  const list = document.getElementById("desktopTokensList");
  const empty = document.getElementById("settingsDevicesEmpty");
  list.querySelectorAll("[data-revoke-token]").forEach((button) => {
    button.addEventListener("click", () => {
      busy(button, async () => {
        await api(`/api/desktop-tokens/${button.dataset.revokeToken}`, { method: "DELETE", body: {} });
        button.closest("li").remove();
        empty.hidden = list.childElementCount > 0;
        toast("已撤销该设备的授权。", "success");
      });
    });
  });
}
