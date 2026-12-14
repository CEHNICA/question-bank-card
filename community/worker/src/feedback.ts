import { Hono } from "hono";
import type { AppBindings, Env } from "./env.ts";
import { normalizeEmail, recoveryEnabled, sendRecoveryMail } from "./mail.ts";
import { clientIp, fail, hit, nowIso, randomBytes, rateLimited, readJson, sha256Hex, text } from "./util.ts";

export const feedbackRoutes = new Hono<AppBindings>();

const ALLOWED_CATEGORIES = new Set(["bug", "suggestion", "question", "other"]);
const CATEGORY_LABELS: Record<string, string> = {
  bug: "界面或功能问题",
  suggestion: "功能建议",
  question: "使用疑问",
  other: "其他反馈",
};

const MAX_IMAGES = 6;
const MAX_SINGLE_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_FEEDBACK_R2_MB = 500;
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

export type StoredFeedbackImage = {
  key: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  caption: string;
  page_path: string;
  scene: string;
  created_at: string;
};

function decodeBase64Bytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (clean.length > Math.ceil((MAX_SINGLE_IMAGE_BYTES * 4) / 3) + 16) {
    fail(413, "单张反馈截图不能超过 2 MB。");
  }
  let binary: string;
  try {
    binary = atob(clean);
  } catch {
    fail(400, "反馈截图编码格式不正确。");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function sniffImageMime(bytes: Uint8Array): { mime: string; ext: string } | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

function generateFeedbackId(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const rand = [...randomBytes(3)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `FB-${ymd}-${rand}`;
}

function maxFeedbackR2Bytes(env: Env): number {
  const mb = Number(env.MAX_FEEDBACK_R2_MB || DEFAULT_MAX_FEEDBACK_R2_MB);
  const safeMb = Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_FEEDBACK_R2_MB;
  return safeMb * 1024 * 1024;
}

function resolveAuthorEmail(env: Env): string | null {
  return normalizeEmail(env.FEEDBACK_NOTIFY_EMAIL) || normalizeEmail(env.RECOVERY_GMAIL);
}

async function notifyAuthor(
  env: Env,
  params: {
    id: string;
    category: string;
    message: string;
    contact: string;
    appVersion: string;
    platform: string;
    pages: string[];
    images: StoredFeedbackImage[];
  },
): Promise<boolean> {
  const to = resolveAuthorEmail(env);
  if (!to) return false;
  if (!env.RECOVERY_SEND && !recoveryEnabled(env)) return false;

  const catLabel = CATEGORY_LABELS[params.category] || "用户反馈";
  const origin = (env.RECOVERY_ORIGIN || "https://community.tiyouju.com").replace(/\/+$/, "");
  const lines = [
    `收到一条新的题有据桌面端反馈（${params.id}）：`,
    "",
    `类型：${catLabel}`,
    `版本：${params.appVersion || "未上报"}`,
    `系统：${params.platform || "未上报"}`,
    `联系方式：${params.contact || "未填写"}`,
    `涉及界面：${params.pages.length ? params.pages.join("、") : "未标注"}`,
    `附带截图：${params.images.length} 张`,
    "",
    "—— 反馈正文 ——",
    params.message,
  ];
  if (params.images.some((img) => img.caption)) {
    lines.push("", "—— 截图备注 ——");
    params.images.forEach((img, idx) => {
      if (img.caption) lines.push(`图 ${idx + 1}（${img.scene || img.page_path || "界面"}）：${img.caption}`);
    });
  }
  lines.push("", `前往管理员后台查看原图并处理：${origin}/#/admin?tab=feedback`);

  try {
    await sendRecoveryMail(env, to, `【题有据反馈】${catLabel} · ${params.id}`, lines.join("\n"));
    return true;
  } catch (err) {
    console.error("feedback author notification failed", err);
    return false;
  }
}

feedbackRoutes.post("/feedback", async (c) => {
  const ipHash = await sha256Hex(`fb:${clientIp(c)}`);
  if (await rateLimited(c.env, `feedback:ip:1h:${ipHash}`, 8, 3600 * 1000)) {
    fail(429, "你最近发送反馈太频繁了，请一小时后再试。");
  }
  if (await rateLimited(c.env, `feedback:ip:24h:${ipHash}`, 20, 24 * 3600 * 1000)) {
    fail(429, "今天已发送过多反馈，请明天再试。");
  }
  if (await rateLimited(c.env, "feedback:global:24h", 200, 24 * 3600 * 1000)) {
    fail(429, "今日反馈接收已达上限，请稍后再试或导出反馈包发给作者。");
  }

  const body = await readJson(c);
  const rawCategory = text(body.category, 20).toLowerCase() || "bug";
  const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : "bug";
  const message = text(body.message, 4000);
  if (!message) fail(400, "请先填写反馈说明文字。");

  const contact = text(body.contact, 120);
  const appVersion = text(body.app_version, 40);
  const platform = text(body.platform, 80);
  const pages = Array.isArray(body.pages)
    ? body.pages
        .map((p) => text(p, 80))
        .filter(Boolean)
        .slice(0, 12)
    : [];

  const rawImages = Array.isArray(body.images) ? body.images : [];
  if (rawImages.length > MAX_IMAGES) {
    fail(400, `单次反馈最多附带 ${MAX_IMAGES} 张截图。`);
  }

  const decodedImages: Array<{
    bytes: Uint8Array;
    mime: string;
    ext: string;
    width: number;
    height: number;
    caption: string;
    page_path: string;
    scene: string;
    created_at: string;
  }> = [];
  let totalImageBytes = 0;

  for (const item of rawImages) {
    if (!item || typeof item !== "object") fail(400, "反馈截图格式不正确。");
    const rec = item as Record<string, unknown>;
    const dataUrl = typeof rec.data_url === "string" ? rec.data_url.trim() : "";
    const match = DATA_URL_RE.exec(dataUrl);
    if (!match) fail(400, "反馈截图仅支持 PNG、JPEG 或 WebP 格式。");
    const bytes = decodeBase64Bytes(match[2]);
    if (!bytes.length || bytes.length > MAX_SINGLE_IMAGE_BYTES) {
      fail(413, "单张反馈截图不能超过 2 MB。");
    }
    const detected = sniffImageMime(bytes);
    if (!detected) fail(400, "无法识别反馈截图文件内容。");
    totalImageBytes += bytes.length;
    if (totalImageBytes > MAX_TOTAL_IMAGE_BYTES) {
      fail(413, "本次反馈截图总大小不能超过 8 MB。");
    }
    decodedImages.push({
      bytes,
      mime: detected.mime,
      ext: detected.ext,
      width: Math.max(0, Math.min(10000, Number(rec.width || 0) || 0)),
      height: Math.max(0, Math.min(10000, Number(rec.height || 0) || 0)),
      caption: text(rec.caption, 300),
      page_path: text(rec.page_path, 160),
      scene: text(rec.scene, 60),
      created_at: text(rec.created_at, 40),
    });
  }

  if (totalImageBytes > 0) {
    const quotaRow = await c.env.DB.prepare(
      "SELECT COALESCE(SUM(total_image_bytes), 0) AS used FROM feedback_submissions WHERE images_purged_at IS NULL",
    ).first<{ used: number }>();
    const currentUsed = Number(quotaRow?.used ?? 0);
    if (currentUsed + totalImageBytes > maxFeedbackR2Bytes(c.env)) {
      fail(507, "反馈截图暂存空间已满，请先导出反馈包发给作者，并提醒作者清理后台截图。");
    }
  }

  const id = generateFeedbackId();
  const storedImages: StoredFeedbackImage[] = [];
  const uploadedKeys: string[] = [];

  try {
    for (let i = 0; i < decodedImages.length; i += 1) {
      const img = decodedImages[i];
      const key = `feedback/${id}/${String(i + 1).padStart(2, "0")}.${img.ext}`;
      await c.env.PACKS.put(key, img.bytes, { httpMetadata: { contentType: img.mime } });
      uploadedKeys.push(key);
      storedImages.push({
        key,
        mime: img.mime,
        size: img.bytes.byteLength,
        width: img.width,
        height: img.height,
        caption: img.caption,
        page_path: img.page_path,
        scene: img.scene,
        created_at: img.created_at,
      });
    }

    const now = nowIso();
    await c.env.DB.prepare(
      `INSERT INTO feedback_submissions
        (id, category, message, contact, app_version, platform, pages_json, images_json, total_image_bytes, ip_hash, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`,
    )
      .bind(
        id,
        category,
        message,
        contact,
        appVersion,
        platform,
        JSON.stringify(pages),
        JSON.stringify(storedImages),
        totalImageBytes,
        ipHash.slice(0, 16),
        now,
        now,
      )
      .run();
  } catch (error) {
    if (uploadedKeys.length) {
      await c.env.PACKS.delete(uploadedKeys).catch(() => undefined);
    }
    throw error;
  }

  await Promise.all([
    hit(c.env, `feedback:ip:1h:${ipHash}`),
    hit(c.env, `feedback:ip:24h:${ipHash}`),
    hit(c.env, "feedback:global:24h"),
  ]);

  const notified = await notifyAuthor(c.env, {
    id,
    category,
    message,
    contact,
    appVersion,
    platform,
    pages,
    images: storedImages,
  });

  return c.json(
    {
      ok: true,
      id,
      image_count: storedImages.length,
      notified,
    },
    201,
  );
});
