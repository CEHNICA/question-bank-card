import { Hono } from "hono";
import { hashPassword, loadSessionUser, verifyPassword, verifyTurnstile } from "./auth.ts";
import type { AppBindings, Env } from "./env.ts";
import { normalizeEmail, recoveryEnabled, sendRecoveryMail } from "./mail.ts";
import { type AppContext, bytesToBase64Url, clientIp, fail, nowIso, randomBytes, readJson, sha256Hex } from "./util.ts";

export const recoveryRoutes = new Hono<AppBindings>();
const HOUR = 60 * 60 * 1000;
const LINK_LIFETIME = HOUR / 2;
type Purpose = "bind" | "reset";
type Account = { id: number; password_hash: string };

function requireRecovery(env: Env) {
  if (!recoveryEnabled(env)) fail(503, "邮箱服务暂未开通。");
}

async function browserUser(c: AppContext) {
  const user = await loadSessionUser(c);
  if (!user || user.banned_at) fail(401, "请先登录社区网页版。");
  return user;
}

type Limit = [key: string, windowMs: number, count: number];

// 检查与记账在同一条 SQL 中完成，并发请求不能超过发送额度。
async function takeQuota(env: Env, limits: Limit[]) {
  const now = Date.now();
  const values = limits.flatMap(([key, windowMs, count]) => [key, now - windowMs, count]);
  const result = await env.DB.prepare(
    `WITH limits(key, since, cap) AS (VALUES ${limits.map(() => "(?, ?, ?)").join(", ")})
     INSERT INTO rate_events (key, at)
     SELECT key, ? FROM limits
      WHERE NOT EXISTS (
        SELECT 1 FROM limits l
         WHERE (SELECT COUNT(*) FROM rate_events r WHERE r.key = l.key AND r.at > l.since) >= l.cap
      )`,
  ).bind(...values, now).run();
  return Boolean(result.meta.changes);
}

async function checkSendQuota(env: Env, userId: number, purpose: Purpose, email: string) {
  const address = email.toLowerCase();
  const [local, domain] = address.split("@");
  const mailbox = ["gmail.com", "googlemail.com"].includes(domain)
    ? local.split("+")[0].replace(/\./g, "") + "@gmail.com"
    : address;
  return takeQuota(env, [
    [`recovery:mail:${purpose}:${userId}`, 60_000, 1],
    ["recovery:mail:global", 24 * HOUR, 120],
    [`recovery:mail:${await sha256Hex(mailbox)}`, HOUR, 3],
  ]);
}

async function sendLink(env: Env, account: Account, purpose: Purpose, email: string): Promise<boolean> {
  if (!(await checkSendQuota(env, account.id, purpose, email))) return false;
  const token = bytesToBase64Url(randomBytes(32));
  const tokenHash = await sha256Hex(token);
  const stored = await env.DB.prepare(
    `INSERT INTO recovery_links (user_id, purpose, email, token_hash, expires_at)
     SELECT id, ?, ?, ?, ? FROM users WHERE id = ? AND password_hash = ? AND banned_at IS NULL
       AND (? = 'bind' OR EXISTS (SELECT 1 FROM recovery_emails WHERE user_id = users.id AND email = ?))
     ON CONFLICT(user_id, purpose) DO UPDATE SET
       email = excluded.email, token_hash = excluded.token_hash, expires_at = excluded.expires_at`,
  ).bind(purpose, email, tokenHash, Date.now() + LINK_LIFETIME, account.id, account.password_hash, purpose, email).run();
  if (!stored.meta.changes) return false;
  const route = purpose === "bind" ? "verify-email" : "reset-password";
  const link = new URL(`/#/${route}?token=${token}`, env.RECOVERY_ORIGIN).href;
  const action = purpose === "bind" ? "确认绑定邮箱" : "重置密码";
  await sendRecoveryMail(env, email, `题有据社区 · ${action}`,
    `你好，请打开以下链接${action}：\r\n\r\n${link}\r\n\r\n此链接 30 分钟内有效，只能使用一次。若非你本人申请，请忽略此邮件。`);
  return true;
}

async function readTokenHash(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    fail(400, "链接无效或已过期，请重新申请。");
  }
  return sha256Hex(value);
}

recoveryRoutes.get("/me/recovery-email", async (c) => {
  const user = await browserUser(c);
  const email = await c.env.DB.prepare("SELECT email FROM recovery_emails WHERE user_id = ?")
    .bind(user.id).first<string>("email");
  return c.json({ email });
});

recoveryRoutes.post("/me/recovery-email", async (c) => {
  requireRecovery(c.env);
  const user = await browserUser(c);
  const body = await readJson(c);
  const email = normalizeEmail(body.email);
  const password = body.current_password;
  if (!email) fail(400, "请输入有效的邮箱地址。");
  if (typeof password !== "string" || password.length > 128) fail(400, "请输入当前密码。");
  if (!(await takeQuota(c.env, [[`recovery:bind:${user.id}`, HOUR, 8]]))) {
    fail(429, "操作太频繁了，请稍后再试。");
  }
  const account = await c.env.DB.prepare("SELECT id, password_hash FROM users WHERE id = ?")
    .bind(user.id).first<Account>();
  if (!account || !(await verifyPassword(password, account.password_hash))) fail(400, "当前密码不对。");
  const sent = await sendLink(c.env, account, "bind", email).catch(() => {
    console.warn("Could not send recovery email");
    fail(503, "验证邮件发送失败，请稍后再试。");
  });
  if (!sent) fail(429, "操作太频繁了，请稍后再试。");
  return c.json({ ok: true });
});

recoveryRoutes.post("/verify-email", async (c) => {
  const tokenHash = await readTokenHash((await readJson(c)).token);
  const now = Date.now();
  const validLink = `SELECT r.user_id, r.email FROM recovery_links r JOIN users u ON u.id = r.user_id
    WHERE r.token_hash = ? AND r.purpose = 'bind' AND r.expires_at > ? AND u.banned_at IS NULL`;
  const [verified] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO recovery_emails (user_id, email) ${validLink}
       ON CONFLICT(user_id) DO UPDATE SET email = excluded.email`,
    ).bind(tokenHash, now),
    c.env.DB.prepare(
      `DELETE FROM recovery_links WHERE purpose = 'reset' AND user_id IN (SELECT user_id FROM (${validLink}))`,
    ).bind(tokenHash, now),
    c.env.DB.prepare("DELETE FROM recovery_links WHERE token_hash = ? AND purpose = 'bind'").bind(tokenHash),
  ]);
  if (!verified.meta.changes) fail(400, "链接无效或已过期，请重新申请绑定。");
  return c.json({ ok: true });
});

recoveryRoutes.post("/forgot-password", async (c) => {
  requireRecovery(c.env);
  const body = await readJson(c);
  const email = normalizeEmail(body.email);
  const username = typeof body.username === "string" ? body.username.trim() : "";
  if (!email || !username || username.length > 20) fail(400, "请输入用户名和已绑定的邮箱。");
  const ip = clientIp(c);
  if (!(await takeQuota(c.env, [[`recovery:request:${ip}`, HOUR, 20]]))) fail(429, "请求太频繁了，请稍后再试。");
  await verifyTurnstile(c.env, body.turnstile_token, ip);

  // 无论有没有匹配账号，先返回相同结果。后台按已验证邮箱投递。
  const deliver = (async () => {
    const account = await c.env.DB.prepare(
      `SELECT u.id, u.password_hash, e.email FROM users u JOIN recovery_emails e ON e.user_id = u.id
        WHERE u.username = ? AND u.banned_at IS NULL AND lower(e.email) = ?`,
    ).bind(username, email.toLowerCase()).first<Account & { email: string }>();
    if (account) await sendLink(c.env, account, "reset", account.email);
  })().catch(() => console.warn("Could not process password recovery email"));
  let execution: AppContext["executionCtx"] | undefined;
  try {
    execution = c.executionCtx;
  } catch {
    // 本机的 HTTP 单元测试没有 Worker 上下文。
  }
  if (execution) execution.waitUntil(deliver);
  else await deliver;
  return c.json({ ok: true });
});

recoveryRoutes.post("/reset-password", async (c) => {
  const body = await readJson(c);
  const tokenHash = await readTokenHash(body.token);
  const next = body.new_password;
  if (typeof next !== "string" || next.length < 8 || next.length > 128) fail(400, "新密码须为 8～128 位。");
  const account = await c.env.DB.prepare(
    "SELECT user_id FROM recovery_links WHERE token_hash = ? AND purpose = 'reset' AND expires_at > ?",
  ).bind(tokenHash, Date.now()).first<{ user_id: number }>();
  if (!account) fail(400, "链接无效或已过期，请重新申请。");
  const newHash = await hashPassword(next);
  // UPDATE 上的触发器在同次事务中消费链接。只有赢得更新的请求可以撤销会话。
  const [updated] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE users SET password_hash = ? WHERE id = ? AND banned_at IS NULL AND EXISTS (
        SELECT 1 FROM recovery_links r JOIN recovery_emails e ON e.user_id = r.user_id AND e.email = r.email
        WHERE r.user_id = users.id AND r.purpose = 'reset' AND r.token_hash = ? AND r.expires_at > ?
      )`,
    ).bind(newHash, account.user_id, tokenHash, Date.now()),
    c.env.DB.prepare(
      "DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE id = ? AND password_hash = ?)",
    ).bind(account.user_id, newHash),
    c.env.DB.prepare(
      `UPDATE desktop_tokens SET revoked_at = ? WHERE revoked_at IS NULL
        AND user_id = (SELECT id FROM users WHERE id = ? AND password_hash = ?)`,
    ).bind(nowIso(), account.user_id, newHash),
  ]);
  if (!updated.meta.changes) fail(400, "链接无效或已过期，请重新申请。");
  return c.json({ ok: true });
});
