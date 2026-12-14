import { Hono } from "hono";
import type { AppBindings } from "./env.ts";
import {
  activeStorageSummary,
  loadPack,
  maxTotalR2Bytes,
  packBuyerCount,
  purgePackStorage,
  runColdArchival,
} from "./packs.ts";
import { probeWebDav } from "./storage.ts";
import { fail, intParam, nowIso, readJson, requireAdmin, text } from "./util.ts";

export const adminRoutes = new Hono<AppBindings>();

adminRoutes.use("*", async (c, next) => {
  requireAdmin(c);
  await next();
});

adminRoutes.get("/storage", async (c) => {
  const summary = await activeStorageSummary(c.env);
  const usedBytes = summary.r2_used_bytes;
  const maxBytes = maxTotalR2Bytes(c.env);
  const counts = await c.env.DB.prepare(
    `SELECT
       SUM(CASE WHEN r2_purged_at IS NULL THEN 1 ELSE 0 END) AS active_packs,
       SUM(CASE WHEN status = 'uploading' THEN 1 ELSE 0 END) AS uploading_packs,
       SUM(CASE WHEN r2_purged_at IS NULL AND status IN ('rejected', 'withdrawn', 'taken_down')
                 AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.pack_id = packs.id)
                THEN 1 ELSE 0 END) AS recoverable_packs,
       COALESCE(SUM(CASE WHEN r2_purged_at IS NULL AND status IN ('rejected', 'withdrawn', 'taken_down')
                          AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.pack_id = packs.id)
                         THEN size ELSE 0 END), 0) AS recoverable_bytes
     FROM packs`,
  ).first<Record<string, number | null>>();
  return c.json({
    storage_mode: summary.storage_mode,
    used_bytes: usedBytes,
    r2_used_bytes: usedBytes,
    webdav_used_bytes: summary.webdav_used_bytes,
    r2_hot_target_bytes: summary.r2_hot_target_bytes,
    hot_packs: summary.hot_packs,
    cold_only_packs: summary.cold_only_packs,
    archive_errors: summary.archive_errors,
    max_total_bytes: maxBytes,
    active_packs: Number(counts?.active_packs ?? 0),
    uploading_packs: Number(counts?.uploading_packs ?? 0),
    recoverable_packs: Number(counts?.recoverable_packs ?? 0),
    recoverable_bytes: Number(counts?.recoverable_bytes ?? 0),
  });
});

adminRoutes.post("/storage/sync", async (c) => {
  const body: Record<string, unknown> = await readJson(c).catch(() => ({}));
  const probe = await probeWebDav(c.env);
  const probeOnly = Boolean(body.probe_only);
  const archival =
    probeOnly || !probe.ok
      ? { attempted: 0, archived: 0, failed: 0, errors: [] }
      : await runColdArchival(c.env, {
          forceAll: Boolean(body.force),
          limit: intParam(body.limit, 3, 1, 10),
        });
  const storage = await activeStorageSummary(c.env);
  return c.json({ ok: probe.ok && archival.failed === 0, probe, archival, storage }, probe.ok ? 200 : 502);
});

adminRoutes.get("/packs", async (c) => {
  const status = text(c.req.query("status"), 20) || "pending";
  const rows = await c.env.DB.prepare(
    `SELECT p.id, p.title, p.status, p.stage, p.subject, p.year, p.price_cents, p.originality, p.question_count,
            p.paper_count,
            p.include_originals, p.size, p.r2_purged_at, p.created_at, p.review_note, u.username AS author_username,
            u.display_name AS author_name,
            (SELECT COUNT(*) FROM entitlements e WHERE e.pack_id = p.id) AS buyers
       FROM packs p JOIN users u ON u.id = p.author_id
      WHERE p.status = ? ORDER BY p.created_at ASC LIMIT 200`,
  )
    .bind(status)
    .all();
  return c.json({ packs: rows.results ?? [] });
});

adminRoutes.post("/packs/:id/purge", async (c) => {
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack) fail(404, "没有这份题包。");
  if (pack.r2_purged_at) return c.json({ ok: true, purged: false });
  if (pack.status === "pending" || pack.status === "approved") {
    fail(400, "请先驳回或下架后再清理存储文件。");
  }
  const buyers = await packBuyerCount(c.env, pack.id);
  const body: Record<string, unknown> = await readJson(c).catch(() => ({}));
  if (buyers > 0 && !(pack.status === "taken_down" && body.force === true)) {
    fail(409, "已有买家拥有这份题包，不能直接删除文件。");
  }
  await purgePackStorage(c.env, pack);
  return c.json({ ok: true, purged: true });
});

const REVIEW_ACTIONS: Record<string, string> = {
  approve: "approved",
  reject: "rejected",
  takedown: "taken_down",
  restore: "approved",
};

adminRoutes.post("/packs/:id/review", async (c) => {
  const admin = requireAdmin(c);
  const body = await readJson(c);
  const action = String(body.action ?? "");
  const status = REVIEW_ACTIONS[action];
  if (!status) fail(400, "审核动作只能是通过、驳回、下架或恢复。");
  const note = text(body.note, 500);
  if ((action === "reject" || action === "takedown") && note.length < 2) fail(400, "驳回或下架请写一句理由，作者能看到。");
  const result = await c.env.DB.prepare(
    "UPDATE packs SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?",
  )
    .bind(status, note, admin.id, nowIso(), nowIso(), c.req.param("id"))
    .run();
  if (!Number(result.meta?.changes ?? 0)) fail(404, "没有这份题包。");
  return c.json({ ok: true, status });
});

adminRoutes.get("/reports", async (c) => {
  const status = text(c.req.query("status"), 20) || "open";
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.target_type, r.target_id, r.reason, r.status, r.resolution_note, r.created_at,
            u.username AS reporter_username,
            CASE r.target_type
              WHEN 'pack' THEN (SELECT title FROM packs WHERE id = r.target_id)
              WHEN 'post' THEN (SELECT title FROM posts WHERE id = CAST(r.target_id AS INTEGER))
              ELSE (SELECT substr(body, 1, 80) FROM comments WHERE id = CAST(r.target_id AS INTEGER))
            END AS target_title
       FROM reports r JOIN users u ON u.id = r.reporter_id
      WHERE r.status = ? ORDER BY r.created_at ASC LIMIT 200`,
  )
    .bind(status)
    .all();
  return c.json({ reports: rows.results ?? [] });
});

adminRoutes.post("/reports/:id/resolve", async (c) => {
  const admin = requireAdmin(c);
  const id = intParam(c.req.param("id"), 0, 0, Number.MAX_SAFE_INTEGER);
  const body = await readJson(c);
  const action = String(body.action ?? "");
  if (action !== "dismiss" && action !== "takedown") fail(400, "处理方式只能是驳回举报或下架内容。");
  const note = text(body.note, 500);
  const report = await c.env.DB.prepare("SELECT id, target_type, target_id, status FROM reports WHERE id = ?")
    .bind(id)
    .first<{ id: number; target_type: string; target_id: string; status: string }>();
  if (!report) fail(404, "没有这条举报。");
  const now = nowIso();
  const statements = [];
  if (action === "takedown") {
    if (report.target_type === "pack") {
      statements.push(
        c.env.DB.prepare(
          "UPDATE packs SET status = 'taken_down', review_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?",
        ).bind(note || "因举报下架", admin.id, now, now, report.target_id),
      );
    } else if (report.target_type === "post") {
      statements.push(c.env.DB.prepare("UPDATE posts SET status = 'hidden' WHERE id = ?").bind(Number(report.target_id)));
    } else {
      statements.push(c.env.DB.prepare("UPDATE comments SET status = 'hidden' WHERE id = ?").bind(Number(report.target_id)));
    }
  }
  // 同一目标的其他未处理举报一起结掉，免得管理员重复处理。
  statements.push(
    c.env.DB.prepare(
      `UPDATE reports SET status = ?, resolution_note = ?, resolved_by = ?, resolved_at = ?
        WHERE status = 'open' AND target_type = ? AND target_id = ?`,
    ).bind(action === "takedown" ? "resolved" : "dismissed", note, admin.id, now, report.target_type, report.target_id),
  );
  await c.env.DB.batch(statements);
  return c.json({ ok: true });
});

adminRoutes.get("/users", async (c) => {
  const q = text(c.req.query("q"), 40);
  const rows = await c.env.DB.prepare(
    `SELECT id, username, display_name, role, trusted_author, banned_at, created_at,
            pay_note != '' OR pay_qr_key IS NOT NULL AS has_payment,
            (SELECT COUNT(*) FROM packs p WHERE p.author_id = users.id AND p.status = 'approved') AS approved_packs
       FROM users
      WHERE (? = '' OR username LIKE ?) ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(q, `%${q}%`)
    .all();
  return c.json({ users: rows.results ?? [] });
});

adminRoutes.post("/users/:id/trust", async (c) => {
  const id = intParam(c.req.param("id"), 0, 0, Number.MAX_SAFE_INTEGER);
  const body = await readJson(c);
  const trusted = Boolean(body.trusted);
  const res = await c.env.DB.prepare("UPDATE users SET trusted_author = ? WHERE id = ? AND banned_at IS NULL")
    .bind(trusted ? 1 : 0, id)
    .run();
  if (!Number(res.meta?.changes ?? 0)) fail(404, "没有这个用户或账号已停用。");
  return c.json({ ok: true, trusted });
});

adminRoutes.post("/users/:id/ban", async (c) => {
  const admin = requireAdmin(c);
  const id = intParam(c.req.param("id"), 0, 0, Number.MAX_SAFE_INTEGER);
  if (id === admin.id) fail(400, "不能停用自己。");
  const body = await readJson(c);
  const banned = Boolean(body.banned);
  const statements = [
    c.env.DB.prepare("UPDATE users SET banned_at = ? WHERE id = ? AND role != 'admin'").bind(banned ? nowIso() : null, id),
  ];
  if (banned) statements.push(c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id));
  const [result] = await c.env.DB.batch(statements);
  if (!Number(result.meta?.changes ?? 0)) fail(404, "没有这个用户，或者对方是管理员。");
  return c.json({ ok: true, banned });
});

// 收款码被举报（冒用、引流）时清掉；付费题包随之没法付款，需要另外下架。
adminRoutes.post("/users/:id/clear-payment", async (c) => {
  const id = intParam(c.req.param("id"), 0, 0, Number.MAX_SAFE_INTEGER);
  const row = await c.env.DB.prepare("SELECT pay_qr_key FROM users WHERE id = ?")
    .bind(id)
    .first<{ pay_qr_key: string | null }>();
  if (!row) fail(404, "没有这个用户。");
  await c.env.DB.prepare("UPDATE users SET pay_note = '', pay_qr_key = NULL WHERE id = ?").bind(id).run();
  if (row.pay_qr_key) await c.env.PACKS.delete(row.pay_qr_key);
  return c.json({ ok: true });
});

// ================= 桌面端用户反馈箱管理 =================

const FEEDBACK_STATUSES = new Set(["new", "read", "resolved", "archived"]);

type FeedbackRow = {
  id: string;
  category: string;
  message: string;
  contact: string;
  app_version: string;
  platform: string;
  pages_json: string;
  images_json: string;
  total_image_bytes: number;
  status: string;
  admin_note: string;
  images_purged_at: string | null;
  created_at: string;
  updated_at: string;
};

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

adminRoutes.get("/feedback", async (c) => {
  const status = text(c.req.query("status"), 20) || "new";
  const where = status === "all" ? "" : "WHERE status = ?";
  const stmt = c.env.DB.prepare(
    `SELECT id, category, message, contact, app_version, platform, pages_json, images_json,
            total_image_bytes, status, admin_note, images_purged_at, created_at, updated_at
       FROM feedback_submissions
       ${where}
      ORDER BY created_at DESC LIMIT 100`,
  );
  const rows = status === "all" ? await stmt.all<FeedbackRow>() : await stmt.bind(status).all<FeedbackRow>();
  const countRows = await c.env.DB.prepare(
    `SELECT status, COUNT(*) AS n, COALESCE(SUM(CASE WHEN images_purged_at IS NULL THEN total_image_bytes ELSE 0 END), 0) AS bytes
       FROM feedback_submissions
      GROUP BY status`,
  ).all<{ status: string; n: number; bytes: number }>();

  const counts: Record<string, number> = { new: 0, read: 0, resolved: 0, archived: 0, all: 0 };
  let totalImageBytes = 0;
  for (const row of countRows.results ?? []) {
    const n = Number(row.n ?? 0);
    if (row.status in counts) counts[row.status] = n;
    counts.all += n;
    totalImageBytes += Number(row.bytes ?? 0);
  }

  const items = (rows.results ?? []).map((row) => {
    const rawImages = parseJsonArray<Record<string, unknown>>(row.images_json);
    const images = rawImages.map((img, idx) => ({
      index: idx,
      url: row.images_purged_at ? null : `/api/admin/feedback/${encodeURIComponent(row.id)}/images/${idx}`,
      mime: String(img.mime || "image/png"),
      size: Number(img.size || 0),
      width: Number(img.width || 0),
      height: Number(img.height || 0),
      caption: String(img.caption || ""),
      page_path: String(img.page_path || ""),
      scene: String(img.scene || ""),
      created_at: String(img.created_at || ""),
    }));
    return {
      id: row.id,
      category: row.category,
      message: row.message,
      contact: row.contact,
      app_version: row.app_version,
      platform: row.platform,
      pages: parseJsonArray<string>(row.pages_json),
      images,
      total_image_bytes: Number(row.total_image_bytes || 0),
      status: row.status,
      admin_note: row.admin_note,
      images_purged_at: row.images_purged_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });

  return c.json({ items, counts, total_image_bytes: totalImageBytes });
});

adminRoutes.get("/feedback/:id/images/:idx", async (c) => {
  const id = text(c.req.param("id"), 60);
  const idx = intParam(c.req.param("idx"), -1, 0, 12);
  if (!id || idx < 0) fail(404, "找不到这张反馈截图。");
  const row = await c.env.DB.prepare("SELECT images_json, images_purged_at FROM feedback_submissions WHERE id = ?")
    .bind(id)
    .first<{ images_json: string; images_purged_at: string | null }>();
  if (!row || row.images_purged_at) fail(404, "截图已清理或不存在。");
  const images = parseJsonArray<Record<string, unknown>>(row.images_json);
  const target = images[idx];
  const key = typeof target?.key === "string" ? target.key : "";
  if (!key || !key.startsWith(`feedback/${id}/`)) fail(404, "找不到这张反馈截图。");
  const obj = await c.env.PACKS.get(key);
  if (!obj) fail(404, "截图文件已不存在。");
  return new Response(obj.body as never, {
    status: 200,
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || String(target.mime || "image/png"),
      "Cache-Control": "private, max-age=300",
    },
  });
});

adminRoutes.post("/feedback/:id/status", async (c) => {
  const id = text(c.req.param("id"), 60);
  const body = await readJson(c);
  const nextStatus = text(body.status, 20);
  if (!FEEDBACK_STATUSES.has(nextStatus)) {
    fail(400, "状态只能是 new、read、resolved 或 archived。");
  }
  const hasNote = "admin_note" in body;
  const note = hasNote ? text(body.admin_note, 500) : null;
  const now = nowIso();
  const res = hasNote
    ? await c.env.DB.prepare(
        "UPDATE feedback_submissions SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?",
      )
        .bind(nextStatus, note ?? "", now, id)
        .run()
    : await c.env.DB.prepare("UPDATE feedback_submissions SET status = ?, updated_at = ? WHERE id = ?")
        .bind(nextStatus, now, id)
        .run();
  if (!Number(res.meta?.changes ?? 0)) fail(404, "没有这条反馈记录。");
  return c.json({ ok: true, status: nextStatus });
});

adminRoutes.post("/feedback/:id/purge-images", async (c) => {
  const id = text(c.req.param("id"), 60);
  const row = await c.env.DB.prepare("SELECT images_json, images_purged_at FROM feedback_submissions WHERE id = ?")
    .bind(id)
    .first<{ images_json: string; images_purged_at: string | null }>();
  if (!row) fail(404, "没有这条反馈记录。");
  if (row.images_purged_at) return c.json({ ok: true, purged: false });
  const images = parseJsonArray<Record<string, unknown>>(row.images_json);
  const keys = images
    .map((img) => (typeof img.key === "string" ? img.key : ""))
    .filter((key) => key.startsWith(`feedback/${id}/`));
  if (keys.length) {
    await c.env.PACKS.delete(keys);
  }
  const now = nowIso();
  await c.env.DB.prepare(
    "UPDATE feedback_submissions SET images_purged_at = ?, total_image_bytes = 0, updated_at = ? WHERE id = ?",
  )
    .bind(now, now, id)
    .run();
  return c.json({ ok: true, purged: true, deleted_count: keys.length });
});
