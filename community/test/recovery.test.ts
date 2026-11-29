import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Client, makeEnv, stubTurnstile } from "./helpers.ts";
import { sha256Hex } from "../worker/src/util.ts";

let restore: () => void;
before(() => { restore = stubTurnstile(); });
after(() => restore());

const email = "fictional.teacher@example.test";
const username = "test_teacher";
const login = { username, password: "password-123", turnstile_token: "ok" };
const bind = { email, current_password: login.password };
const forgot = { username, email, turnstile_token: "ok" };

function setup() {
  const messages: { to: string; subject: string; body: string }[] = [];
  const env = {
    ...makeEnv(),
    RECOVERY_ORIGIN: "https://community.example.test",
    RECOVERY_GMAIL: "fictional.sender@gmail.com",
    RECOVERY_SEND: async (to: string, subject: string, body: string) => {
      messages.push({ to, subject, body });
    },
  };
  function tokenFromLastEmail(path: string) {
    const message = messages.at(-1);
    assert.ok(message);
    const link = message.body.match(/https:\/\/[^\s]+/)?.[0];
    assert.ok(link);
    const url = new URL(link);
    assert.equal(url.origin, env.RECOVERY_ORIGIN);
    assert.ok(url.hash.startsWith(`#/${path}?token=`));
    return new URLSearchParams(url.hash.split("?")[1]).get("token");
  }
  return { env, owner: new Client(env), visitor: new Client(env), messages, tokenFromLastEmail };
}

test("old accounts survive migration and only verified email can reset a password", async () => {
  const { env, owner, visitor, messages, tokenFromLastEmail } = setup();
  env.DB.db.exec("DROP TRIGGER clear_recovery_links_on_password_change; DROP TABLE recovery_links; DROP TABLE recovery_emails;");
  assert.equal((await owner.register(username)).status, 201);
  const sql = readFileSync(new URL("../migrations/001-account-recovery.sql", import.meta.url), "utf8");
  env.DB.db.exec(sql);
  env.DB.db.exec(sql);
  assert.equal((await owner.json("GET", "/api/me/recovery-email")).data.email, null);
  assert.equal((await visitor.json("POST", "/api/me/recovery-email", bind)).status, 401);
  assert.equal((await owner.json("POST", "/api/me/recovery-email", { ...bind, current_password: "wrong-password" })).status, 400);
  assert.equal((await owner.json("POST", "/api/me/recovery-email", bind)).status, 200);
  assert.equal(messages[0].to, email);
  const bindToken = tokenFromLastEmail("verify-email");
  assert.equal((await visitor.json("POST", "/api/forgot-password", forgot)).status, 200);
  assert.equal(messages.length, 1);
  assert.equal((await visitor.json("POST", "/api/verify-email", { token: bindToken })).status, 200);
  assert.equal((await visitor.json("POST", "/api/verify-email", { token: bindToken })).status, 400);
  assert.equal((await owner.json("GET", "/api/me/recovery-email")).data.email, email);
  assert.equal(JSON.stringify((await visitor.json("GET", `/api/users/${username}`)).data).includes(email), false);

  const deviceToken = (await owner.json("POST", "/api/desktop-tokens", {})).data.token;
  const other = new Client(env);
  assert.equal((await other.register("unrelated_teacher")).status, 201);
  const unknown = await visitor.json("POST", "/api/forgot-password", { ...forgot, username: "unknown_teacher" });
  const wrong = await visitor.json("POST", "/api/forgot-password", { ...forgot, email: "wrong@example.test" });
  assert.equal((await visitor.json("POST", "/api/forgot-password", { ...forgot, turnstile_token: "bad" })).status, 400);
  assert.equal(messages.length, 1);
  const valid = await visitor.json("POST", "/api/forgot-password", { ...forgot, email: email.toUpperCase() });
  assert.deepEqual(valid, unknown);
  assert.deepEqual(valid, wrong);
  assert.equal(messages.length, 2);
  const resetToken = tokenFromLastEmail("reset-password");
  assert.ok(resetToken);
  assert.equal(env.DB.db.prepare("SELECT token_hash FROM recovery_links").get()?.token_hash, await sha256Hex(resetToken));
  const resetBody = { token: resetToken, new_password: "new-password-456" };
  const concurrent = await Promise.all([
    visitor.json("POST", "/api/reset-password", resetBody),
    new Client(env).json("POST", "/api/reset-password", resetBody),
  ]);
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 400]);
  assert.equal((await owner.json("GET", "/api/me")).data.user, null);
  assert.equal((await other.json("GET", "/api/me")).data.user.username, "unrelated_teacher");
  const bearer = await visitor.request("GET", "/api/me", undefined, { Authorization: `Bearer ${deviceToken}` });
  assert.equal((await bearer.json()).user, null);
  assert.equal((await visitor.json("POST", "/api/login", login)).status, 401);
  assert.equal((await visitor.json("POST", "/api/login", { ...login, password: resetBody.new_password })).status, 200);
});

test("recovery rejects expired links and a verified email change cancels previous reset links", async () => {
  const { env, owner, visitor, messages, tokenFromLastEmail } = setup();
  await owner.register(username);
  await owner.json("POST", "/api/me/recovery-email", bind);
  const bindToken = tokenFromLastEmail("verify-email");
  assert.equal((await visitor.json("POST", "/api/verify-email", { token: bindToken })).status, 200);
  await visitor.json("POST", "/api/forgot-password", forgot);
  const expired = tokenFromLastEmail("reset-password");
  env.DB.db.prepare("UPDATE recovery_links SET expires_at = 0 WHERE purpose = 'reset'").run();
  assert.equal((await visitor.json("POST", "/api/reset-password", { token: expired, new_password: "new-password-123" })).status, 400);
  // 将前一封的发送记录移到冷却窗口之外。
  env.DB.db.prepare("UPDATE rate_events SET at = ?").run(Date.now() - 61_000);
  await visitor.json("POST", "/api/forgot-password", forgot);
  const oldReset = tokenFromLastEmail("reset-password");
  assert.notEqual(oldReset, expired);
  await visitor.json("POST", "/api/forgot-password", forgot);
  assert.equal(messages.length, 3, "同一账号立即重试不会发第二封邮件");
  const newEmail = "different.teacher@example.test";
  await owner.json("POST", "/api/me/recovery-email", { ...bind, email: newEmail });
  assert.equal((await owner.json("GET", "/api/me/recovery-email")).data.email, email);
  const newBind = tokenFromLastEmail("verify-email");
  assert.equal((await visitor.json("POST", "/api/verify-email", { token: newBind })).status, 200);
  assert.equal((await owner.json("GET", "/api/me/recovery-email")).data.email, newEmail);
  assert.equal((await visitor.json("POST", "/api/reset-password", { token: oldReset, new_password: "new-password-123" })).status, 400);
});
