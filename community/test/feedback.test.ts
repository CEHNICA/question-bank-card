import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, makeEnv, promoteAdmin, stubTurnstile } from "./helpers.ts";

let restore: () => void;
before(() => {
  restore = stubTurnstile();
});
after(() => restore());

// Valid minimal 1x1 PNG (67 bytes)
const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("desktop feedback submits without login, stores images in R2, emails author, and is private to admin", async () => {
  const sentEmails: Array<{ to: string; subject: string; body: string }> = [];
  const env = makeEnv({
    RECOVERY_ORIGIN: "https://community.tiyouju.com",
    RECOVERY_GMAIL: "author@example.com",
    RECOVERY_SEND: async (to: string, subject: string, body: string) => {
      sentEmails.push({ to, subject, body });
    },
  } as Record<string, unknown>);

  const anon = new Client(env);
  const submit = await anon.json("POST", "/api/feedback", {
    category: "bug",
    message: "在题库工作台筛选公式后，底部状态条没有刷新计数。",
    contact: "wx:math_teacher",
    app_version: "3.5.0",
    platform: "Windows 11",
    pages: ["题库工作台", "录入与核对"],
    images: [
      {
        data_url: TINY_PNG_DATA_URL,
        width: 1280,
        height: 800,
        caption: "这里左下角还是旧数字",
        page_path: "/eagle",
        scene: "题库工作台",
      },
    ],
  });

  assert.equal(submit.status, 201);
  assert.equal(submit.data.ok, true);
  assert.match(String(submit.data.id), /^FB-\d{8}-[A-F0-9]{6}$/);
  assert.equal(submit.data.image_count, 1);
  assert.equal(submit.data.notified, true);

  // Author received email alert
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, "author@example.com");
  assert.match(sentEmails[0].subject, /题有据反馈/);
  assert.match(sentEmails[0].body, /筛选公式后/);
  assert.match(sentEmails[0].body, /#\/admin\?tab=feedback/);

  // Unauthenticated and normal users CANNOT view admin feedback or screenshots
  const anonList = await anon.json("GET", "/api/admin/feedback");
  assert.equal(anonList.status, 401);

  const normalUser = new Client(env);
  await normalUser.register("normal_teacher");
  const normalList = await normalUser.json("GET", "/api/admin/feedback");
  assert.equal(normalList.status, 403);
  const normalImg = await normalUser.request("GET", `/api/admin/feedback/${submit.data.id}/images/0`);
  assert.equal(normalImg.status, 403);

  // Admin can list, inspect screenshot, update status/note, and purge R2 screenshots
  const admin = new Client(env);
  await admin.register("site_admin");
  promoteAdmin(env, "site_admin");

  const list = await admin.json("GET", "/api/admin/feedback?status=new");
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.counts.new, 1);
  const fb = list.data.items[0];
  assert.equal(fb.id, submit.data.id);
  assert.equal(fb.images.length, 1);
  assert.equal(fb.images[0].caption, "这里左下角还是旧数字");

  const imgRes = await admin.request("GET", fb.images[0].url);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("Content-Type"), "image/png");

  const resolved = await admin.json("POST", `/api/admin/feedback/${fb.id}/status`, {
    status: "resolved",
    admin_note: "已在下个版本修复计数同步",
  });
  assert.equal(resolved.status, 200);

  const purged = await admin.json("POST", `/api/admin/feedback/${fb.id}/purge-images`, {});
  assert.equal(purged.status, 200);
  assert.equal(purged.data.purged, true);
  assert.equal(purged.data.deleted_count, 1);

  const afterPurgeImg = await admin.request("GET", fb.images[0].url);
  assert.equal(afterPurgeImg.status, 404);
});

test("desktop feedback rejects empty messages and oversized image counts", async () => {
  const env = makeEnv();
  const client = new Client(env);

  const empty = await client.json("POST", "/api/feedback", { message: "   " });
  assert.equal(empty.status, 400);

  const tooMany = await client.json("POST", "/api/feedback", {
    message: "超过 6 张图",
    images: Array.from({ length: 7 }, () => ({ data_url: TINY_PNG_DATA_URL })),
  });
  assert.equal(tooMany.status, 400);
});
