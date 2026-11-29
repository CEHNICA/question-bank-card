import { api, loadSession, mountTurnstile, state } from "../api.js";
import { escapeHtml } from "../render.js";
import { busy, queryParams, setView, toast } from "../ui.js";

export function recoveryEmailCard(email) {
  return `
    <section class="card p-5">
      <h2 class="font-semibold">找回密码邮箱</h2>
      <p class="mt-1 break-words text-sm text-slate-600">${
        email ? `已验证 ${escapeHtml(email)}` : "验证邮箱后，可以用它重置社区密码。"
      }</p>
      <form id="recoveryEmailForm" class="mt-3 space-y-3" onsubmit="return false">
        <div><label class="label" for="recoveryEmail">${email ? "新邮箱" : "邮箱地址"}</label>
          <input id="recoveryEmail" class="input" type="email" name="email" autocomplete="email" maxlength="254" required></div>
        <div><label class="label" for="recoveryCurrentPassword">当前密码</label>
          <input id="recoveryCurrentPassword" class="input" type="password" name="current_password"
            autocomplete="current-password" maxlength="128" required></div>
        <button class="btn" type="submit">发送验证邮件</button>
        <p id="recoveryEmailStatus" class="text-sm text-slate-600" role="status"></p>
      </form>
    </section>`;
}

export function bindRecoveryEmailForm() {
  const form = document.getElementById("recoveryEmailForm");
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    const status = document.getElementById("recoveryEmailStatus");
    status.textContent = "";
    busy(form.querySelector("button"), async () => {
      await api("/api/me/recovery-email", { method: "POST", body });
      form.elements.current_password.value = "";
      status.textContent = "验证邮件已发送。请打开邮件链接并确认绑定。";
    });
  });
}

function showCard(title, contents, backHref = "#/login", backLabel = "返回登录") {
  setView(`<div class="card mx-auto mt-6 max-w-sm p-6">
    <h1 class="text-lg font-semibold text-slate-900">${title}</h1>
    ${contents}
    <a href="${backHref}" class="mt-4 inline-block text-sm text-emerald-700">${backLabel}</a>
  </div>`);
}

export async function forgotPasswordView() {
  if (!state.config.recovery_email_enabled) {
    showCard("找回密码", '<p class="mt-3 text-sm text-slate-600">邮箱服务暂未开通。</p>');
    return;
  }
  showCard("找回密码", `
    <p class="mt-2 text-sm text-slate-600">输入用户名和已验证的邮箱，我们会把重置链接发到邮箱。</p>
    <form id="forgotForm" class="mt-4 space-y-3" onsubmit="return false">
      <div><label class="label" for="forgotUsername">用户名</label>
        <input id="forgotUsername" class="input" name="username" autocomplete="username" maxlength="20" required></div>
      <div><label class="label" for="forgotEmail">邮箱地址</label>
        <input id="forgotEmail" class="input" type="email" name="email" autocomplete="email" maxlength="254" required></div>
      <div id="forgotTurnstile" class="min-h-[65px]">人机验证加载中…</div>
      <button class="btn btn-primary w-full" type="submit">发送重置邮件</button>
      <p id="forgotStatus" class="text-sm text-slate-600" role="status"></p>
    </form>`);
  const form = document.getElementById("forgotForm");
  const box = document.getElementById("forgotTurnstile");
  const status = document.getElementById("forgotStatus");
  let captcha;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!captcha?.token()) return toast("请先完成人机验证。", "error");
    const body = { ...Object.fromEntries(new FormData(form)), turnstile_token: captcha.token() };
    status.textContent = "";
    busy(form.querySelector("button"), async () => {
      try {
        await api("/api/forgot-password", { method: "POST", body });
        status.textContent = "如果用户名和已验证邮箱匹配，你会收到重置邮件。请检查收件箱和垃圾邮件。";
      } finally {
        captcha.reset();
      }
    });
  });
  captcha = await mountTurnstile(box).catch((error) => {
    box.textContent = error.message;
  });
}

export function verifyEmailView() {
  const token = queryParams().get("token");
  showCard("确认绑定邮箱", `
    <p class="mt-3 text-sm text-slate-600">确认后，这个邮箱可用来找回你的题有据社区密码。</p>
    <button id="verifyEmail" class="btn btn-primary mt-4" type="button">确认绑定</button>
    <p id="verifyEmailStatus" class="mt-3 text-sm text-slate-600" role="status"></p>`,
    state.user ? "#/me" : "#/login", state.user ? "返回我的账号" : "返回登录");
  const button = document.getElementById("verifyEmail");
  button.addEventListener("click", async () => {
    const ok = await busy(button, async () => {
      await api("/api/verify-email", { method: "POST", body: { token } });
      document.getElementById("verifyEmailStatus")?.replaceChildren("邮箱已绑定。你可以用它找回密码。");
      history.replaceState(null, "", "#/verify-email");
      return true;
    });
    if (ok) button.remove();
  });
}

export function resetPasswordView() {
  const token = queryParams().get("token");
  showCard("设置新密码", `
    <form id="resetForm" class="mt-4 space-y-3" onsubmit="return false">
      <div><label class="label" for="resetPassword">新密码</label>
        <input id="resetPassword" class="input" type="password" name="new_password" autocomplete="new-password"
          minlength="8" maxlength="128" required></div>
      <div><label class="label" for="resetConfirm">再输入一次新密码</label>
        <input id="resetConfirm" class="input" type="password" name="confirm" autocomplete="new-password"
          minlength="8" maxlength="128" required></div>
      <button class="btn btn-primary w-full" type="submit">重置密码</button>
    </form>
    <a href="#/forgot-password" class="mt-4 mr-4 inline-block text-sm text-emerald-700">重新申请链接</a>`);
  const form = document.getElementById("resetForm");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const { new_password, confirm } = Object.fromEntries(new FormData(form));
    if (new_password !== confirm) return toast("两次输入的密码不一致。", "error");
    busy(form.querySelector("button"), async () => {
      await api("/api/reset-password", { method: "POST", body: { token, new_password } });
      form.reset();
      await loadSession();
      window.dispatchEvent(new Event("tyj:session"));
      toast("密码已重置，请用新密码登录。", "success");
      history.replaceState(null, "", "#/reset-password");
      location.replace("#/login");
    });
  });
}
