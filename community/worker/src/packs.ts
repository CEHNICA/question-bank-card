import { Hono } from "hono";
import { unzipSync } from "fflate";
import type { AppBindings, Env, SessionUser } from "./env.ts";
import {
  type AppContext,
  HttpError,
  base64UrlToBytes,
  bytesToBase64Url,
  fail,
  hit,
  hmacSign,
  intParam,
  nowIso,
  rateLimited,
  readJson,
  requireUser,
  text,
  timingSafeEqual,
} from "./util.ts";
import { assertCanSell, authorFulfillmentStats, authorPayment, parsePriceYuan } from "./sales.ts";
import {
  WEBDAV_PREFIX,
  archiveR2ObjectToWebDav,
  deleteStoredObjects,
  getPackStream,
  hasWebDavCredentials,
  isHybridMode,
  isWebDavKey,
  isWebDavMode,
  packStorageKey,
  putPackObject,
  storageMode,
} from "./storage.ts";

export const MANIFEST_NAME = "题有据备份.json";
export const DATABASE_NAME = "题库.sqlite3";
export const PREVIEW_NAME = "community-preview.json";
const COVER_PATTERN = /^community-cover\.(png|jpe?g|webp)$/;
const COVER_MAX_BYTES = 1024 * 1024;
const ONENOTE_PREVIEW_MAX_CHARS = 180_000;
const DOWNLOAD_TTL_MS = 5 * 60 * 1000;
const REPLACE_TTL_MS = 30 * 60 * 1000;
const DIRECT_MULTIPART_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_R2_MB = 8500;
const DEFAULT_R2_HOT_TARGET_MB = 5500;
const DEFAULT_COLD_ARCHIVE_AGE_DAYS = 7;
const DEFAULT_ARCHIVE_BATCH_SIZE = 3;
const DEFAULT_USER_STORAGE_QUOTA_MB = 500;
const DEFAULT_ADMIN_MAX_PACK_MB = 95;
const DEFAULT_DAILY_UPLOADS_PER_USER = 5;
const DEFAULT_MAX_PENDING_PER_USER = 5;
export const STAGES = ["小学", "初中", "高中", "大学", "其他"];

type PackRow = {
  id: string;
  author_id: number;
  title: string;
  status: string;
  price_cents: number;
  originality: string;
  include_originals: number;
  r2_key: string;
  cold_key: string | null;
  cover_key: string | null;
  r2_purged_at: string | null;
  r2_cached: number;
  last_downloaded_at: string | null;
  archived_at: string | null;
  archive_error: string;
  size: number;
};

export type PreviewStats = {
  answered: number;
  with_figures: number;
  tagged: number;
};

export type CleanPreview = {
  counts: { papers: number; questions: number; tags: number };
  question_types: Record<string, number>;
  tags: { name: string; questions: number }[];
  samples: { number: unknown; question_type: string; stem: string; options: { key: string; text: string }[]; figures: number }[];
  papers: { title: string; questions: number }[];
  include_originals: boolean;
  stats?: PreviewStats;
  has_onenote_notes?: boolean;
  onenote_count?: number;
  onenote_preview?: string;
  single_question?: {
    question_images: string[];
    figures: string[];
    onenote_pages: string[];
    images_omitted: number;
    notes_locked?: boolean;
  };
};

export type CardPreview = {
  sample_stem: string;
  sample_type: string;
  sample_number: string;
  sample_options: { key: string; text: string }[];
  sample_figures: number;
  has_onenote_notes: boolean;
  onenote_count: number;
  has_onenote_thumb: boolean;
  tag_count: number;
  stats: PreviewStats | null;
};

type ParsedPack = {
  preview: CleanPreview;
  cover: { bytes: Uint8Array; contentType: string; ext: string } | null;
};

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/** 只留展示需要的字段，并限长 —— 预览来自用户电脑，不信任里面的任何多余内容。 */
export function cleanPreview(raw: unknown): CleanPreview {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const counts = (source.counts && typeof source.counts === "object" ? source.counts : {}) as Record<string, unknown>;
  const types: Record<string, number> = {};
  const rawTypes = source.question_types;
  if (rawTypes && typeof rawTypes === "object") {
    for (const [key, value] of Object.entries(rawTypes).slice(0, 20)) types[String(key).slice(0, 40)] = num(value);
  }
  const tags = (Array.isArray(source.tags) ? source.tags : []).slice(0, 30).map((tag) => {
    const item = (tag && typeof tag === "object" ? tag : {}) as Record<string, unknown>;
    return { name: text(item.name, 60), questions: num(item.questions) };
  });
  const samples = (Array.isArray(source.samples) ? source.samples : []).slice(0, 3).map((sample) => {
    const item = (sample && typeof sample === "object" ? sample : {}) as Record<string, unknown>;
    const options = (Array.isArray(item.options) ? item.options : []).slice(0, 8).map((option) => {
      const row = (option && typeof option === "object" ? option : {}) as Record<string, unknown>;
      return { key: text(row.key, 4), text: text(row.text, 1000) };
    });
    const number = typeof item.number === "number" || typeof item.number === "string" ? item.number : "";
    return {
      number,
      question_type: text(item.question_type, 40),
      stem: text(item.stem, 4000),
      options,
      figures: num(item.figures),
    };
  });
  const papers = (Array.isArray(source.papers) ? source.papers : []).slice(0, 20).map((paper) => {
    const item = (paper && typeof paper === "object" ? paper : {}) as Record<string, unknown>;
    return { title: text(item.title, 120), questions: num(item.questions) };
  });
  const cleaned: CleanPreview = {
    counts: { papers: num(counts.papers), questions: num(counts.questions), tags: num(counts.tags) },
    question_types: types,
    tags,
    samples,
    papers,
    include_originals: Boolean(source.include_originals),
  };
  if (source.stats && typeof source.stats === "object") {
    const rawStats = source.stats as Record<string, unknown>;
    const cap = Math.max(cleaned.counts.questions, 0);
    cleaned.stats = {
      answered: Math.min(cap, num(rawStats.answered)),
      with_figures: Math.min(cap, num(rawStats.with_figures)),
      tagged: Math.min(cap, num(rawStats.tagged)),
    };
  }
  if (Boolean(source.has_onenote_notes)) {
    cleaned.has_onenote_notes = true;
    const noteCount = num(source.onenote_count);
    if (noteCount > 0) cleaned.onenote_count = noteCount;
    const rawOneNotePreview = typeof source.onenote_preview === "string" ? source.onenote_preview.trim() : "";
    if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(rawOneNotePreview) && rawOneNotePreview.length <= ONENOTE_PREVIEW_MAX_CHARS) {
      cleaned.onenote_preview = rawOneNotePreview;
    }
  }
  if (cleaned.counts.questions === 1 && cleaned.samples.length === 1 && source.single_question && typeof source.single_question === "object") {
    const single = source.single_question as Record<string, unknown>;
    let remaining = 1_200_000;
    const images = (value: unknown, limit: number): string[] => {
      const accepted: string[] = [];
      for (const item of (Array.isArray(value) ? value : []).slice(0, limit)) {
        if (typeof item !== "string" || item.length > 360_000 || item.length > remaining) continue;
        if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(item)) continue;
        accepted.push(item);
        remaining -= item.length;
      }
      return accepted;
    };
    cleaned.single_question = {
      question_images: images(single.question_images, 12),
      figures: images(single.figures, 12),
      onenote_pages: cleaned.has_onenote_notes ? images(single.onenote_pages, 12) : [],
      images_omitted: num(single.images_omitted),
    };
  }
  return cleaned;
}

/** 付费单题的完整手写解答仍随购买权限提供，公开预览不泄露全部笔记。 */
export function previewForViewer(preview: CleanPreview | null, showNotes: boolean): CleanPreview | null {
  if (!preview?.single_question || showNotes) return preview;
  return { ...preview, single_question: { ...preview.single_question, onenote_pages: [], notes_locked: Boolean(preview.has_onenote_notes) } };
}

/** 截断题干摘要时尽量避开 LaTeX 公式内部，避免卡片封面露出半截 `$f(x)=`。 */
export function trimMathExcerpt(raw: string, maxLen = 220): string {
  const source = String(raw ?? "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (source.length <= maxLen) return source;
  const mathRe = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\n]+?\$/g;
  const spans: [number, number][] = [];
  for (const match of source.matchAll(mathRe)) {
    spans.push([match.index!, match.index! + match[0].length]);
  }
  let cut = maxLen;
  for (const [start, end] of spans) {
    if (start < cut && cut < end) {
      cut = end <= maxLen + 48 ? end : start;
      break;
    }
  }
  const head = source.slice(0, Math.max(24, cut)).trimEnd();
  return head.length < source.length ? `${head}…` : head;
}

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

export function pickPublicOneNoteDataUri(
  preview: CleanPreview | null,
  options: { priceCents: number; questionCount: number; allowPaidNotes?: boolean },
): string | null {
  if (!preview?.has_onenote_notes) return null;
  const isPaidSingle = options.priceCents > 0 && options.questionCount === 1;
  if (isPaidSingle && !options.allowPaidNotes) return null;
  if (typeof preview.onenote_preview === "string" && SAFE_DATA_IMAGE.test(preview.onenote_preview)) {
    return preview.onenote_preview;
  }
  const firstPage = preview.single_question?.onenote_pages?.[0];
  if (typeof firstPage === "string" && SAFE_DATA_IMAGE.test(firstPage)) {
    return firstPage;
  }
  return null;
}

/** 从 preview_json 提炼卡片轻量摘要（绝不含答案，付费单题不泄露笔记缩略图）。 */
export function extractCardPreview(
  rawPreviewJson: unknown,
  options: { priceCents: number; questionCount: number },
): CardPreview {
  let preview: CleanPreview | null = null;
  if (typeof rawPreviewJson === "string" && rawPreviewJson) {
    try {
      preview = JSON.parse(rawPreviewJson) as CleanPreview;
    } catch {
      preview = null;
    }
  }
  const first = preview?.samples?.[0];
  const isSingle = options.questionCount === 1;
  const optionsPreview = isSingle && Array.isArray(first?.options)
    ? first.options.slice(0, 4).map((o) => ({ key: String(o.key || ""), text: trimMathExcerpt(String(o.text || ""), 80) }))
    : [];
  const hasThumb = Boolean(pickPublicOneNoteDataUri(preview, options));
  return {
    sample_stem: trimMathExcerpt(String(first?.stem || ""), isSingle ? 320 : 210),
    sample_type: String(first?.question_type || ""),
    sample_number: first?.number !== undefined && first?.number !== null ? String(first.number) : "",
    sample_options: optionsPreview,
    sample_figures: Number(first?.figures || 0),
    has_onenote_notes: Boolean(preview?.has_onenote_notes),
    onenote_count: Number(preview?.onenote_count || (preview?.has_onenote_notes ? 1 : 0)),
    has_onenote_thumb: hasThumb,
    tag_count: Number(preview?.counts?.tags || preview?.tags?.length || 0),
    stats: preview?.stats ?? null,
  };
}

/** 认出这是题有据桌面版「导出社区题包」打出来的 zip，并取出预览和封面。 */
export function parsePackZip(bytes: Uint8Array): ParsedPack {
  const seen = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        seen.add(file.name);
        if (file.name === MANIFEST_NAME || file.name === PREVIEW_NAME) return file.originalSize < 4 * 1024 * 1024;
        return COVER_PATTERN.test(file.name) && file.originalSize <= COVER_MAX_BYTES;
      },
    });
  } catch {
    fail(400, "这个文件打不开，不是完整的 zip 题包。");
  }
  if (!seen.has(DATABASE_NAME) || !files[MANIFEST_NAME]) {
    fail(400, "这不是题有据导出的题包：缺少清单或题库。");
  }
  const decoder = new TextDecoder();
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(decoder.decode(files[MANIFEST_NAME]));
  } catch {
    fail(400, "题包清单读不出来。");
  }
  if (manifest.format !== 1) fail(400, "题包格式版本不认识，请升级题有据后重新导出。");
  if (!manifest.community || !files[PREVIEW_NAME]) {
    fail(400, "请用题有据桌面版的「导出为社区题包」重新导出，普通备份包不能直接发到社区。");
  }
  let rawPreview: unknown;
  try {
    rawPreview = JSON.parse(decoder.decode(files[PREVIEW_NAME]));
  } catch {
    fail(400, "题包预览读不出来，请重新导出。");
  }
  const preview = cleanPreview(rawPreview);
  const community = manifest.community as Record<string, unknown>;
  preview.include_originals = Boolean(community.include_originals);
  let cover: ParsedPack["cover"] = null;
  for (const [name, data] of Object.entries(files)) {
    const match = COVER_PATTERN.exec(name);
    if (match) {
      const ext = match[1] === "jpeg" ? "jpg" : match[1];
      const contentType = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
      cover = { bytes: data, contentType, ext };
      break;
    }
  }
  return { preview, cover };
}

export function maxPackBytes(env: Env): number {
  return Number(env.MAX_PACK_MB || 50) * 1024 * 1024;
}

export function adminMaxPackMb(env: Env): number {
  const mb = Number(env.ADMIN_MAX_PACK_MB ?? DEFAULT_ADMIN_MAX_PACK_MB);
  return Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_ADMIN_MAX_PACK_MB;
}

export function maxPackBytesForUser(env: Env, user: Pick<SessionUser, "role">): number {
  if (user.role === "admin") {
    return Math.max(maxPackBytes(env), adminMaxPackMb(env) * 1024 * 1024);
  }
  return maxPackBytes(env);
}

export function maxTotalR2Bytes(env: Env): number {
  const mb = Number(env.MAX_TOTAL_R2_MB || DEFAULT_MAX_TOTAL_R2_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_TOTAL_R2_MB) * 1024 * 1024;
}

export function maxUserQuotaBytes(env: Env): number {
  const mb = Number(env.USER_STORAGE_QUOTA_MB || DEFAULT_USER_STORAGE_QUOTA_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_USER_STORAGE_QUOTA_MB) * 1024 * 1024;
}

function maxDailyUploads(env: Env): number {
  const n = Number(env.MAX_DAILY_UPLOADS_PER_USER || DEFAULT_DAILY_UPLOADS_PER_USER);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_UPLOADS_PER_USER;
}

function r2HotTargetBytes(env: Env): number {
  const mb = Number(env.R2_HOT_TARGET_MB || DEFAULT_R2_HOT_TARGET_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_R2_HOT_TARGET_MB) * 1024 * 1024;
}

function coldArchiveAgeDays(env: Env): number {
  const days = Number(env.COLD_ARCHIVE_AGE_DAYS ?? DEFAULT_COLD_ARCHIVE_AGE_DAYS);
  return Number.isFinite(days) && days >= 0 ? days : DEFAULT_COLD_ARCHIVE_AGE_DAYS;
}

function archiveBatchSize(env: Env): number {
  const n = Number(env.ARCHIVE_BATCH_SIZE || DEFAULT_ARCHIVE_BATCH_SIZE);
  return Number.isFinite(n) && n >= 1 ? Math.min(20, Math.floor(n)) : DEFAULT_ARCHIVE_BATCH_SIZE;
}

function maxPendingPerUser(env: Env): number {
  const n = Number(env.MAX_PENDING_PER_USER || DEFAULT_MAX_PENDING_PER_USER);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_PENDING_PER_USER;
}

export async function activeR2Bytes(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(size), 0) AS total FROM packs WHERE r2_purged_at IS NULL AND r2_cached = 1 AND r2_key NOT LIKE ?",
  )
    .bind(`${WEBDAV_PREFIX}%`)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function activeWebDavBytes(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(size), 0) AS total FROM packs WHERE r2_purged_at IS NULL AND (cold_key LIKE ? OR r2_key LIKE ?)",
  )
    .bind(`${WEBDAV_PREFIX}%`, `${WEBDAV_PREFIX}%`)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function activeUserBytes(env: Env, userId: number): Promise<number> {
  const row = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM packs WHERE author_id = ? AND r2_purged_at IS NULL")
    .bind(userId)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function activeStorageSummary(env: Env) {
  const [r2Bytes, webdavBytes, counts] = await Promise.all([
    activeR2Bytes(env),
    activeWebDavBytes(env),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN r2_purged_at IS NULL AND r2_cached = 1 THEN 1 ELSE 0 END) AS hot_packs,
         SUM(CASE WHEN r2_purged_at IS NULL AND cold_key IS NOT NULL AND r2_cached = 0 THEN 1 ELSE 0 END) AS cold_only_packs,
         SUM(CASE WHEN r2_purged_at IS NULL AND archive_error != '' THEN 1 ELSE 0 END) AS archive_errors
       FROM packs`,
    ).first<Record<string, number | null>>(),
  ]);
  const mode = storageMode(env);
  return {
    storage_mode: mode,
    used_bytes: mode === "webdav" ? webdavBytes : r2Bytes,
    r2_used_bytes: r2Bytes,
    webdav_used_bytes: webdavBytes,
    r2_hot_target_bytes: r2HotTargetBytes(env),
    hot_packs: Number(counts?.hot_packs ?? 0),
    cold_only_packs: Number(counts?.cold_only_packs ?? 0),
    archive_errors: Number(counts?.archive_errors ?? 0),
  };
}

export async function packBuyerCount(env: Env, packId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM entitlements WHERE pack_id = ?")
    .bind(packId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function purgePackStorage(
  env: Env,
  pack: Pick<PackRow, "id" | "r2_key" | "cold_key" | "cover_key" | "r2_purged_at">,
  options: { nextStatus?: string; note?: string } = {},
): Promise<void> {
  await deleteStoredObjects(env, [pack.r2_key, pack.cold_key, pack.cover_key]);
  const now = nowIso();
  if (options.nextStatus) {
    await env.DB.prepare(
      "UPDATE packs SET status = ?, review_note = COALESCE(?, review_note), cover_key = NULL, cold_key = NULL, r2_cached = 0, archive_error = '', r2_purged_at = ?, size = 0, updated_at = ? WHERE id = ?",
    )
      .bind(options.nextStatus, options.note ?? null, now, now, pack.id)
      .run();
  } else {
    await env.DB.prepare(
      "UPDATE packs SET cover_key = NULL, cold_key = NULL, r2_cached = 0, archive_error = '', r2_purged_at = ?, size = 0, updated_at = ? WHERE id = ?",
    )
      .bind(now, now, pack.id)
      .run();
  }
}

export async function runColdArchival(
  env: Env,
  options: { nowMs?: number; forceAll?: boolean; limit?: number } = {},
): Promise<{ attempted: number; archived: number; failed: number; errors: string[] }> {
  if (!isHybridMode(env) || !hasWebDavCredentials(env)) {
    return { attempted: 0, archived: 0, failed: 0, errors: [] };
  }
  const nowMs = options.nowMs ?? Date.now();
  const forceAll = Boolean(options.forceAll);
  const limit = Math.max(1, Math.min(20, options.limit ?? archiveBatchSize(env)));
  let hotBytes = await activeR2Bytes(env);
  const targetBytes = r2HotTargetBytes(env);
  const cutoffIso = new Date(nowMs - coldArchiveAgeDays(env) * 86400 * 1000).toISOString();

  const rows = await env.DB.prepare(
    `SELECT id, r2_key, size, last_downloaded_at, created_at
       FROM packs
      WHERE status = 'approved' AND r2_cached = 1 AND r2_purged_at IS NULL AND r2_key NOT LIKE ?
      ORDER BY COALESCE(last_downloaded_at, created_at) ASC, downloads ASC
      LIMIT ?`,
  )
    .bind(`${WEBDAV_PREFIX}%`, limit * 3)
    .all<{ id: string; r2_key: string; size: number; last_downloaded_at: string | null; created_at: string }>();

  let attempted = 0;
  let archived = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const row of rows.results ?? []) {
    if (attempted >= limit) break;
    const lastTouch = row.last_downloaded_at || row.created_at;
    const stale = lastTouch < cutoffIso;
    const overTarget = hotBytes > targetBytes;
    if (!forceAll && !stale && !overTarget) continue;

    attempted += 1;
    try {
      const { coldKey } = await archiveR2ObjectToWebDav(env, row.id, row.r2_key, Number(row.size || 0));
      const now = nowIso();
      await env.DB.prepare(
        "UPDATE packs SET cold_key = ?, archived_at = ?, archive_error = '', r2_cached = 0, updated_at = ? WHERE id = ?",
      )
        .bind(coldKey, now, now, row.id)
        .run();
      await deleteStoredObjects(env, [row.r2_key]).catch(() => null);
      hotBytes = Math.max(0, hotBytes - Number(row.size || 0));
      archived += 1;
    } catch (error) {
      failed += 1;
      const msg = (error instanceof Error ? error.message : "归档失败").slice(0, 200);
      errors.push(`${row.id}: ${msg}`);
      await env.DB.prepare("UPDATE packs SET archive_error = ?, updated_at = ? WHERE id = ?")
        .bind(msg, nowIso(), row.id)
        .run()
        .catch(() => null);
      if (error instanceof HttpError && (error.status === 401 || error.status === 403 || error.status === 503)) {
        break;
      }
    }
  }
  return { attempted, archived, failed, errors };
}

export async function runPackMaintenance(env: Env, nowMs = Date.now()): Promise<{
  abandoned_uploading: number;
  purged_rejected: number;
  cold_archived: number;
  cold_archive_failed: number;
}> {
  const uploadingCutoff = new Date(nowMs - 2 * 3600 * 1000).toISOString();
  const abandoned = await env.DB.prepare(
    "SELECT id, r2_key, cold_key, cover_key FROM packs WHERE status = 'uploading' AND created_at < ? LIMIT 100",
  )
    .bind(uploadingCutoff)
    .all<{ id: string; r2_key: string; cold_key: string | null; cover_key: string | null }>();
  let abandonedCount = 0;
  for (const row of abandoned.results ?? []) {
    await deleteStoredObjects(env, [row.r2_key, row.cold_key, row.cover_key]).catch(() => null);
    await env.DB.prepare("DELETE FROM packs WHERE id = ? AND status = 'uploading'").bind(row.id).run();
    abandonedCount += 1;
  }

  const rejectedCutoff = new Date(nowMs - 7 * 86400 * 1000).toISOString();
  const staleRejected = await env.DB.prepare(
    `SELECT p.id, p.r2_key, p.cold_key, p.cover_key, p.r2_purged_at
       FROM packs p
      WHERE p.status = 'rejected' AND p.r2_purged_at IS NULL AND p.updated_at < ?
        AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.pack_id = p.id)
      LIMIT 100`,
  )
    .bind(rejectedCutoff)
    .all<Pick<PackRow, "id" | "r2_key" | "cold_key" | "cover_key" | "r2_purged_at">>();
  let purgedCount = 0;
  for (const row of staleRejected.results ?? []) {
    await purgePackStorage(env, row);
    purgedCount += 1;
  }

  const archival = await runColdArchival(env, { nowMs });
  return {
    abandoned_uploading: abandonedCount,
    purged_rejected: purgedCount,
    cold_archived: archival.archived,
    cold_archive_failed: archival.failed,
  };
}

function uploadRateKey(userId: number): string {
  return `pack-upload:${userId}`;
}

async function assertUploadAllowed(
  env: Env,
  user: SessionUser,
  incomingBytes: number,
  options: { replacingPackBytes?: number; skipPendingCount?: boolean } = {},
): Promise<void> {
  const isAdmin = user.role === "admin";
  const netDeltaBytes = Math.max(0, incomingBytes - Math.max(0, options.replacingPackBytes ?? 0));
  if (!isAdmin) {
    if (await rateLimited(env, uploadRateKey(user.id), maxDailyUploads(env), 24 * 3600 * 1000)) {
      fail(429, `普通用户每天最多上传 ${maxDailyUploads(env)} 个题包，明天再试。`);
    }
    if (!options.skipPendingCount) {
      const pendingRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM packs WHERE author_id = ? AND status = 'pending'")
        .bind(user.id)
        .first<{ n: number }>();
      const pendingLimit = maxPendingPerUser(env);
      if (Number(pendingRow?.n ?? 0) >= pendingLimit) {
        fail(429, `你有 ${pendingLimit} 个待审题包正在排队审核，等管理员处理后再继续上传。`);
      }
    }
    const userUsed = await activeUserBytes(env, user.id);
    const userQuota = maxUserQuotaBytes(env);
    if (userUsed + netDeltaBytes > userQuota) {
      const quotaMb = Math.round(userQuota / 1024 / 1024);
      const quotaText = quotaMb >= 1024 ? `${(quotaMb / 1024).toFixed(1)} GB` : `${quotaMb} MB`;
      fail(413, `你的个人云端累计空间已达上限（${quotaText}），请先在「我的上传」清理未售旧题包释放空间。`);
    }
  }
  if (!isWebDavMode(env)) {
    const used = await activeR2Bytes(env);
    const limit = maxTotalR2Bytes(env);
    if (used + netDeltaBytes > limit) {
      fail(507, "社区 R2 热层空间已接近上限，请稍后再试或联系管理员清理无效文件。");
    }
  } else if (env.MAX_TOTAL_WEBDAV_MB) {
    const webdavMb = Number(env.MAX_TOTAL_WEBDAV_MB);
    if (Number.isFinite(webdavMb) && webdavMb > 0) {
      const used = await activeWebDavBytes(env);
      if (used + netDeltaBytes > webdavMb * 1024 * 1024) {
        fail(507, "社区网盘总空间已接近上限，请联系管理员清理或扩容。");
      }
    }
  }
}

type PackMetaInput = {
  title: unknown;
  stage: unknown;
  subject: unknown;
  year: unknown;
  tags: unknown;
  price_yuan: unknown;
  originality: unknown;
  description: unknown;
  rights_confirmed: unknown;
  originals_confirmed: unknown;
};

type ParsedPackMeta = {
  title: string;
  stage: string;
  subject: string;
  year: number | null;
  tags: string[];
  price: number;
  originality: "original" | "compiled";
  description: string;
  originalsConfirmed: boolean;
};

function validatePackMetaInput(input: PackMetaInput): ParsedPackMeta {
  const confirmed = input.rights_confirmed === "1" || input.rights_confirmed === true;
  if (!confirmed) fail(400, "请先确认你有权分发这份题包。");
  const title = text(input.title, 80);
  if (title.length < 2) fail(400, "请填一个标题。");
  const stage = text(input.stage, 10);
  if (stage && !STAGES.includes(stage)) fail(400, "学段只能选小学、初中、高中、大学或其他。");
  const subject = text(input.subject, 20) || "数学";
  const year = intParam(input.year, 0, 0, 3000) || null;
  const tags = text(input.tags, 300)
    .split(/[,，、\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 12);
  const price = parsePriceYuan(input.price_yuan);
  const originality = input.originality === "original" ? "original" : "compiled";
  const description = text(input.description, 5000);
  const originalsConfirmed = input.originals_confirmed === "1" || input.originals_confirmed === true;
  return { title, stage, subject, year, tags, price, originality, description, originalsConfirmed };
}

function validateManifestAndPreview(
  rawManifest: unknown,
  rawPreview: unknown,
  originalsConfirmed: boolean,
): CleanPreview {
  const manifest = (rawManifest && typeof rawManifest === "object" ? rawManifest : null) as Record<
    string,
    unknown
  > | null;
  if (!manifest) fail(400, "题包清单读不出来。");
  if (manifest.format !== 1) fail(400, "题包格式版本不认识，请升级题有据后重新导出。");
  if (!manifest.community || !rawPreview || typeof rawPreview !== "object") {
    fail(400, "请用题有据桌面版的「导出为社区题包」重新导出，普通备份包不能直接发到社区。");
  }
  const preview = cleanPreview(rawPreview);
  const community = manifest.community as Record<string, unknown>;
  preview.include_originals = Boolean(community.include_originals);
  if (preview.include_originals && !originalsConfirmed) {
    fail(400, "这份题包带了原卷文件，请再确认原卷版权归你或已获授权。");
  }
  return preview;
}

function sniffCoverBytes(bytes: Uint8Array): { ext: string; contentType: string } | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { ext: "png", contentType: "image/png" };
  }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (bytes.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return { ext: "webp", contentType: "image/webp" };
  }
  return null;
}

function decodeCoverBase64(raw: unknown): ParsedPack["cover"] {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const cleaned = raw.trim().replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    fail(400, "封面图片格式不正确。");
  }
  if (binary.length > COVER_MAX_BYTES) fail(413, "封面图片不能超过 1 MB。");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const sniffed = sniffCoverBytes(bytes);
  if (!sniffed) fail(400, "封面图片只支持 PNG、JPG 或 WebP。");
  return { bytes, contentType: sniffed.contentType, ext: sniffed.ext };
}

export async function loadPack(env: Env, id: string): Promise<PackRow | null> {
  return (
    (await env.DB.prepare(
      `SELECT id, author_id, title, status, price_cents, originality, include_originals,
              r2_key, cold_key, cover_key, r2_purged_at, r2_cached, last_downloaded_at, archived_at, archive_error, size
         FROM packs WHERE id = ?`,
    )
      .bind(id)
      .first<PackRow>()) ?? null
  );
}

export function canManage(user: SessionUser | null, pack: PackRow): boolean {
  return Boolean(user && !user.banned_at && (user.role === "admin" || user.id === pack.author_id));
}

export async function hasEntitlement(env: Env, userId: number, packId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM entitlements WHERE user_id = ? AND pack_id = ?")
    .bind(userId, packId)
    .first();
  return Boolean(row);
}

async function downloadSecret(env: Env): Promise<string> {
  if (!env.DOWNLOAD_SECRET || env.DOWNLOAD_SECRET.length < 16) {
    fail(503, "网站还没配置下载签名密钥，暂时不能下载。");
  }
  return env.DOWNLOAD_SECRET;
}

export async function signDownload(env: Env, packId: string, userId: number, now = Date.now()): Promise<string> {
  const payload = bytesToBase64Url(new TextEncoder().encode(`${packId}.${userId}.${now + DOWNLOAD_TTL_MS}`));
  return `${payload}.${await hmacSign(await downloadSecret(env), payload)}`;
}

export async function verifyDownload(env: Env, token: string): Promise<{ packId: string; userId: number }> {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) fail(403, "下载链接无效。");
  const expected = await hmacSign(await downloadSecret(env), payload);
  if (!timingSafeEqual(signature, expected)) fail(403, "下载链接无效。");
  const [packId, rawUser, rawExp] = new TextDecoder().decode(base64UrlToBytes(payload)).split(".");
  if (!packId || Number(rawExp) < Date.now()) fail(403, "下载链接过期了，请回到题包页面重新点下载。");
  return { packId, userId: Number(rawUser) };
}

type ReplaceTokenPayload = {
  packId: string;
  userId: number;
  size: number;
  newR2Key: string;
  stageMetaKey: string;
  newCoverKey: string | null;
  exp: number;
};

async function signReplaceToken(env: Env, data: Omit<ReplaceTokenPayload, "exp">, now = Date.now()): Promise<string> {
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ ...data, exp: now + REPLACE_TTL_MS })));
  return `${payload}.${await hmacSign(await downloadSecret(env), `replace:${payload}`)}`;
}

async function verifyReplaceToken(env: Env, token: string): Promise<ReplaceTokenPayload> {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) fail(403, "替换上传凭证无效，请重新发起替换。");
  const expected = await hmacSign(await downloadSecret(env), `replace:${payload}`);
  if (!timingSafeEqual(signature, expected)) fail(403, "替换上传凭证无效，请重新发起替换。");
  let parsed: ReplaceTokenPayload;
  try {
    parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload))) as ReplaceTokenPayload;
  } catch {
    fail(403, "替换上传凭证已损坏，请重新发起替换。");
  }
  if (!parsed?.packId || !parsed.newR2Key || !parsed.stageMetaKey || Number(parsed.exp) < Date.now()) {
    fail(403, "替换上传凭证已过期，请重新发起替换。");
  }
  return parsed;
}

function assertCanReplacePack(user: SessionUser, pack: PackRow | null): asserts pack is PackRow {
  if (!pack || !canManage(user, pack)) fail(404, "没有这份题包。");
  if (pack.status === "uploading") fail(409, "这份题包还在首次上传中，请直接完成上传。");
  if (pack.status === "taken_down" && user.role !== "admin") {
    fail(403, "这份题包已被管理员下架，不能直接替换内容。");
  }
}

async function commitPackContentReplacement(
  env: Env,
  params: {
    user: SessionUser;
    pack: PackRow;
    preview: CleanPreview;
    newR2Key: string;
    newCoverKey: string | null;
    size: number;
  },
): Promise<"approved" | "pending"> {
  const { user, pack, preview, newR2Key, newCoverKey, size } = params;
  const autoApprove = user.role === "admin" || (Boolean(user.trusted_author) && !preview.include_originals);
  const nextStatus: "approved" | "pending" = autoApprove ? "approved" : "pending";
  const now = nowIso();
  const reviewNote =
    user.role === "admin" ? "管理员原地更新内容" : autoApprove ? "可信作者免审更新" : "";
  const reviewedAt = autoApprove ? now : null;
  const finalCoverKey = newCoverKey ?? pack.cover_key;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE packs
          SET r2_key = ?, cold_key = NULL, r2_cached = 1, r2_purged_at = NULL,
              archived_at = NULL, archive_error = '', cover_key = ?, size = ?,
              question_count = ?, paper_count = ?, include_originals = ?,
              status = ?, review_note = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?`,
    ).bind(
      newR2Key,
      finalCoverKey,
      size,
      preview.counts.questions,
      preview.counts.papers,
      preview.include_originals ? 1 : 0,
      nextStatus,
      reviewNote,
      reviewedAt,
      now,
      pack.id,
    ),
    env.DB.prepare(
      "INSERT INTO pack_previews (pack_id, preview_json) VALUES (?, ?) ON CONFLICT(pack_id) DO UPDATE SET preview_json = excluded.preview_json",
    ).bind(pack.id, JSON.stringify(preview)),
  ]);

  const toDelete: (string | null | undefined)[] = [];
  if (pack.r2_key && pack.r2_key !== newR2Key) toDelete.push(pack.r2_key);
  if (pack.cold_key && pack.cold_key !== newR2Key) toDelete.push(pack.cold_key);
  if (newCoverKey && pack.cover_key && pack.cover_key !== newCoverKey) toDelete.push(pack.cover_key);
  if (toDelete.length) await deleteStoredObjects(env, toDelete).catch(() => null);
  return nextStatus;
}

export const packRoutes = new Hono<AppBindings>();

packRoutes.get("/packs", async (c) => {
  const user = c.get("user");
  const q = text(c.req.query("q"), 60);
  const stage = text(c.req.query("stage"), 10);
  const subject = text(c.req.query("subject"), 20);
  const year = intParam(c.req.query("year"), 0, 0, 3000);
  const tag = text(c.req.query("tag"), 60);
  const price = c.req.query("price");
  const kind = c.req.query("kind"); // "single" | "pack" | ""
  const onenote = c.req.query("onenote") === "1";
  const original = c.req.query("original") === "1";
  const following = c.req.query("following") === "1";
  const bookmarked = c.req.query("bookmarked") === "1";
  const sortParam = c.req.query("sort") || "new";
  const sort =
    sortParam === "popular"
      ? "p.downloads DESC, p.created_at DESC"
      : sortParam === "bookmarked"
        ? "bookmark_count DESC, p.downloads DESC, p.created_at DESC"
        : "p.created_at DESC";
  const page = intParam(c.req.query("page"), 1, 1, 1000);
  const pageSize = 24;
  const where = ["p.status = 'approved'"];
  const params: unknown[] = [];
  if (q) {
    where.push("(p.title LIKE ? OR p.description LIKE ? OR p.tags_text LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (stage) {
    where.push("p.stage = ?");
    params.push(stage);
  }
  if (subject) {
    where.push("p.subject = ?");
    params.push(subject);
  }
  if (year) {
    where.push("p.year = ?");
    params.push(year);
  }
  if (tag) {
    where.push("(',' || p.tags_text || ',') LIKE ?");
    params.push(`%,${tag},%`);
  }
  if (price === "free") where.push("p.price_cents = 0");
  if (price === "paid") where.push("p.price_cents > 0");
  if (kind === "single") where.push("p.question_count = 1");
  if (kind === "pack") where.push("p.question_count != 1");
  if (onenote) where.push(`v.preview_json LIKE '%"has_onenote_notes":true%'`);
  if (original) where.push("p.originality = 'original'");
  if (following) {
    if (!user) {
      where.push("1 = 0");
    } else {
      where.push("EXISTS (SELECT 1 FROM user_follows f WHERE f.follower_id = ? AND f.author_id = p.author_id)");
      params.push(user.id);
    }
  }
  if (bookmarked) {
    if (!user) {
      where.push("1 = 0");
    } else {
      where.push("EXISTS (SELECT 1 FROM pack_bookmarks b WHERE b.user_id = ? AND b.pack_id = p.id)");
      params.push(user.id);
    }
  }
  const clause = where.join(" AND ");
  const viewerId = user?.id ?? 0;
  const rows = await c.env.DB.prepare(
    `SELECT p.id, p.title, p.stage, p.subject, p.year, p.tags_text, p.price_cents, p.originality, p.question_count,
            p.paper_count, p.downloads, p.created_at, p.cover_key IS NOT NULL AS has_cover,
            CASE WHEN v.preview_json LIKE '%"has_onenote_notes":true%' THEN 1 ELSE 0 END AS has_onenote_notes,
            v.preview_json,
            u.username AS author_username, u.display_name AS author_name, u.trusted_author AS author_trusted,
            (SELECT COUNT(*) FROM pack_bookmarks b WHERE b.pack_id = p.id) AS bookmark_count,
            (SELECT COUNT(*) FROM pack_comments cm WHERE cm.pack_id = p.id AND cm.status = 'visible') AS comment_count,
            CASE WHEN ? > 0 AND EXISTS (SELECT 1 FROM pack_bookmarks b2 WHERE b2.pack_id = p.id AND b2.user_id = ?) THEN 1 ELSE 0 END AS bookmarked
       FROM packs p
       JOIN users u ON u.id = p.author_id
       LEFT JOIN pack_previews v ON v.pack_id = p.id
      WHERE ${clause}
      ORDER BY ${sort} LIMIT ? OFFSET ?`,
  )
    .bind(viewerId, viewerId, ...params, pageSize + 1, (page - 1) * pageSize)
    .all<Record<string, unknown>>();
  const rawResults = rows.results ?? [];
  const packs = rawResults.slice(0, pageSize).map((row) => {
    const { preview_json: rawPreview, ...rest } = row;
    const cardPreview = extractCardPreview(rawPreview, {
      priceCents: Number(row.price_cents || 0),
      questionCount: Number(row.question_count || 0),
    });
    return {
      ...rest,
      author_trusted: Boolean(row.author_trusted),
      bookmarked: Boolean(row.bookmarked),
      bookmark_count: Number(row.bookmark_count || 0),
      comment_count: Number(row.comment_count || 0),
      is_single: Number(row.question_count || 0) === 1,
      card_preview: cardPreview,
    };
  });
  const [facets, kindRow, tagRows] = await Promise.all([
    c.env.DB.prepare(
      `SELECT stage, subject, year, COUNT(*) AS n FROM packs WHERE status = 'approved'
        GROUP BY stage, subject, year`,
    ).all(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS all_count,
              SUM(CASE WHEN p.question_count = 1 THEN 1 ELSE 0 END) AS single_count,
              SUM(CASE WHEN p.question_count != 1 THEN 1 ELSE 0 END) AS pack_count,
              SUM(CASE WHEN v.preview_json LIKE '%"has_onenote_notes":true%' THEN 1 ELSE 0 END) AS onenote_count,
              SUM(CASE WHEN p.originality = 'original' THEN 1 ELSE 0 END) AS original_count
         FROM packs p LEFT JOIN pack_previews v ON v.pack_id = p.id
        WHERE p.status = 'approved'`,
    ).first<Record<string, number | null>>(),
    c.env.DB.prepare("SELECT tags_text FROM packs WHERE status = 'approved' AND tags_text != '' ORDER BY downloads DESC, created_at DESC LIMIT 300")
      .all<{ tags_text: string }>(),
  ]);
  const tagCounts = new Map<string, number>();
  for (const row of tagRows.results ?? []) {
    for (const rawTag of String(row.tags_text || "").split(",")) {
      const cleanedTag = rawTag.trim();
      if (!cleanedTag) continue;
      tagCounts.set(cleanedTag, (tagCounts.get(cleanedTag) || 0) + 1);
    }
  }
  const hotTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));

  return c.json({
    packs,
    has_more: rawResults.length > pageSize,
    page,
    facets: facets.results ?? [],
    kind_counts: {
      all: Number(kindRow?.all_count ?? 0),
      single: Number(kindRow?.single_count ?? 0),
      pack: Number(kindRow?.pack_count ?? 0),
      onenote: Number(kindRow?.onenote_count ?? 0),
      original: Number(kindRow?.original_count ?? 0),
    },
    hot_tags: hotTags,
  });
});

async function insertPackRecord(
  env: Env,
  params: {
    id: string;
    userId: number;
    meta: ParsedPackMeta;
    preview: CleanPreview;
    r2Key: string;
    coverKey: string | null;
    size: number;
    status: "uploading" | "pending" | "approved";
    reviewNote?: string;
    reviewedAt?: string | null;
  },
) {
  const { id, userId, meta, preview, r2Key, coverKey, size, status, reviewNote = "", reviewedAt = null } = params;
  const tagNames = meta.tags.length ? meta.tags : preview.tags.slice(0, 8).map((tag) => tag.name);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO packs (id, author_id, title, description, stage, subject, year, tags_text, price_cents,
                          originality, status, review_note, reviewed_at, r2_key, cover_key, size, question_count,
                          paper_count, include_originals, rights_confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      userId,
      meta.title,
      meta.description,
      meta.stage,
      meta.subject,
      meta.year,
      tagNames.join(","),
      meta.price,
      meta.originality,
      status,
      reviewNote,
      reviewedAt,
      r2Key,
      coverKey,
      size,
      preview.counts.questions,
      preview.counts.papers,
      preview.include_originals ? 1 : 0,
      nowIso(),
    ),
    env.DB.prepare("INSERT INTO pack_previews (pack_id, preview_json) VALUES (?, ?)").bind(
      id,
      JSON.stringify(preview),
    ),
  ]);
}

packRoutes.post("/packs/init", async (c) => {
  const user = requireUser(c);
  const body = await readJson(c);
  const maxBytes = maxPackBytesForUser(c.env, user);
  const maxMbLabel = Math.round(maxBytes / 1024 / 1024);
  const fileSize = intParam(body.file_size, 0, 0, Number.MAX_SAFE_INTEGER);
  if (fileSize < 22) fail(400, "请选择有效的社区题包 zip 文件。");
  if (fileSize > maxBytes) fail(413, `题包太大了，单个不能超过 ${maxMbLabel} MB。`);

  const meta = validatePackMetaInput({
    title: body.title,
    stage: body.stage,
    subject: body.subject,
    year: body.year,
    tags: body.tags,
    price_yuan: body.price_yuan,
    originality: body.originality,
    description: body.description,
    rights_confirmed: body.rights_confirmed,
    originals_confirmed: body.originals_confirmed,
  });
  const preview = validateManifestAndPreview(body.manifest, body.preview, meta.originalsConfirmed);
  if (meta.price > 0) {
    await assertCanSell(c.env, {
      author_id: user.id,
      originality: meta.originality,
      include_originals: preview.include_originals,
    });
  }
  await assertUploadAllowed(c.env, user, fileSize);
  const cover = decodeCoverBase64(body.cover_base64);

  const id = crypto.randomUUID();
  const r2Key = packStorageKey(c.env, id);
  let coverKey: string | null = null;
  if (cover) {
    coverKey = `covers/${id}.${cover.ext}`;
    await c.env.PACKS.put(coverKey, cover.bytes, { httpMetadata: { contentType: cover.contentType } });
  }
  try {
    await insertPackRecord(c.env, {
      id,
      userId: user.id,
      meta,
      preview,
      r2Key,
      coverKey,
      size: fileSize,
      status: "uploading",
    });
  } catch (error) {
    if (coverKey) await c.env.PACKS.delete(coverKey).catch(() => null);
    throw error;
  }
  return c.json({ id, status: "uploading", upload_url: `/api/packs/${id}/bundle` }, 201);
});

packRoutes.post("/packs/:id/replace/init", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  assertCanReplacePack(user, pack);
  const body = await readJson(c);
  const maxBytes = maxPackBytesForUser(c.env, user);
  const maxMbLabel = Math.round(maxBytes / 1024 / 1024);
  const fileSize = intParam(body.file_size, 0, 0, Number.MAX_SAFE_INTEGER);
  if (fileSize < 22) fail(400, "请选择有效的社区题包 zip 文件。");
  if (fileSize > maxBytes) fail(413, `题包太大了，单个不能超过 ${maxMbLabel} MB。`);

  const originalsConfirmed = body.originals_confirmed === "1" || body.originals_confirmed === true;
  const preview = validateManifestAndPreview(body.manifest, body.preview, originalsConfirmed);
  if (pack.price_cents > 0 && preview.include_originals) {
    fail(400, "付费题包不能包含原卷文件；请导出不含原卷的社区题包或先将价格设为免费。");
  }
  await assertUploadAllowed(c.env, user, fileSize, {
    replacingPackBytes: pack.r2_purged_at ? 0 : pack.size,
    skipPendingCount: pack.status === "pending",
  });
  const cover = decodeCoverBase64(body.cover_base64);

  const nonce = crypto.randomUUID().slice(0, 12);
  const newR2Key = packStorageKey(c.env, `${pack.id}-${nonce}`);
  const stageMetaKey = `staging/${pack.id}/${nonce}.json`;
  let newCoverKey: string | null = null;
  if (cover) {
    newCoverKey = `covers/${pack.id}-${nonce}.${cover.ext}`;
    await c.env.PACKS.put(newCoverKey, cover.bytes, { httpMetadata: { contentType: cover.contentType } });
  }
  try {
    await c.env.PACKS.put(stageMetaKey, new TextEncoder().encode(JSON.stringify({ preview })), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (error) {
    if (newCoverKey) await c.env.PACKS.delete(newCoverKey).catch(() => null);
    throw error;
  }

  const token = await signReplaceToken(c.env, {
    packId: pack.id,
    userId: user.id,
    size: fileSize,
    newR2Key,
    stageMetaKey,
    newCoverKey,
  });
  return c.json({
    id: pack.id,
    upload_url: `/api/packs/${pack.id}/bundle?replace_token=${encodeURIComponent(token)}`,
    expires_in: REPLACE_TTL_MS / 1000,
  });
});

packRoutes.post("/packs/:id/replace", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  assertCanReplacePack(user, pack);
  const maxBytes = maxPackBytesForUser(c.env, user);
  const directLimit = Math.min(maxBytes, DIRECT_MULTIPART_MAX_BYTES);
  const declared = Number(c.req.header("Content-Length") || 0);
  if (declared > maxBytes + 64 * 1024) {
    fail(413, `题包太大了，单个不能超过 ${Math.round(maxBytes / 1024 / 1024)} MB。`);
  }
  if (declared > directLimit + 64 * 1024) {
    fail(413, "题包超过 20 MB，请使用分段流式替换接口（/replace/init + PUT /bundle）以免超出服务内存。");
  }
  const form = await c.req.parseBody();
  const file = form.file;
  if (!(file instanceof File)) fail(400, "请选择一个题包 zip 文件。");
  if (file.size > maxBytes) fail(413, `题包太大了，单个不能超过 ${Math.round(maxBytes / 1024 / 1024)} MB。`);
  if (file.size > directLimit) {
    fail(413, "题包超过 20 MB，请使用分段流式替换接口（/replace/init + PUT /bundle）以免超出服务内存。");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const parsed = parsePackZip(bytes);
  const originalsConfirmed = form.originals_confirmed === "1" || form.originals_confirmed === "true";
  if (parsed.preview.include_originals && !originalsConfirmed) {
    fail(400, "这份题包带了原卷文件，请再确认原卷版权归你或已获授权。");
  }
  if (pack.price_cents > 0 && parsed.preview.include_originals) {
    fail(400, "付费题包不能包含原卷文件；请导出不含原卷的社区题包或先将价格设为免费。");
  }
  await assertUploadAllowed(c.env, user, bytes.byteLength, {
    replacingPackBytes: pack.r2_purged_at ? 0 : pack.size,
    skipPendingCount: pack.status === "pending",
  });

  const nonce = crypto.randomUUID().slice(0, 12);
  const newR2Key = packStorageKey(c.env, `${pack.id}-${nonce}`);
  await putPackObject(c.env, newR2Key, bytes, bytes.byteLength, pack.author_id);
  let newCoverKey: string | null = null;
  if (parsed.cover) {
    newCoverKey = `covers/${pack.id}-${nonce}.${parsed.cover.ext}`;
    await c.env.PACKS.put(newCoverKey, parsed.cover.bytes, { httpMetadata: { contentType: parsed.cover.contentType } });
  }
  let nextStatus: "approved" | "pending";
  try {
    nextStatus = await commitPackContentReplacement(c.env, {
      user,
      pack,
      preview: parsed.preview,
      newR2Key,
      newCoverKey,
      size: bytes.byteLength,
    });
  } catch (error) {
    await deleteStoredObjects(c.env, [newR2Key, newCoverKey]).catch(() => null);
    throw error;
  }
  if (user.role !== "admin") await hit(c.env, uploadRateKey(user.id));
  return c.json({ id: pack.id, status: nextStatus, replaced: true });
});

packRoutes.put("/packs/:id/bundle", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  const replaceToken = c.req.query("replace_token");

  if (replaceToken) {
    assertCanReplacePack(user, pack);
    const meta = await verifyReplaceToken(c.env, replaceToken);
    if (meta.packId !== pack.id || meta.userId !== user.id) fail(403, "替换上传凭证与当前题包或账号不匹配。");
    const maxBytes = maxPackBytesForUser(c.env, user);
    const maxMbLabel = Math.round(maxBytes / 1024 / 1024);
    if (meta.size <= 0 || meta.size > maxBytes) fail(413, `题包太大了，单个不能超过 ${maxMbLabel} MB。`);
    const stageObj = await c.env.PACKS.get(meta.stageMetaKey);
    if (!stageObj) fail(409, "替换预检记录已失效或已使用，请重新发起替换。");
    const staged = JSON.parse(await new Response(stageObj.body as unknown as ReadableStream).text()) as {
      preview: CleanPreview;
    };

    const declaredHeader = c.req.header("Content-Length");
    if (declaredHeader !== undefined) {
      const declared = Number(declaredHeader);
      if (!Number.isFinite(declared) || declared !== meta.size) {
        fail(400, "上传的文件大小和初始化记录不一致，请重试。");
      }
    }
    const sourceBody = c.req.raw.body;
    if (!sourceBody) fail(400, "没有收到题包文件内容。");

    let total = 0;
    let checkedHeader = false;
    let firstByte: number | null = null;
    const verifier = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (!checkedHeader && chunk.byteLength > 0) {
          if (firstByte === null && chunk.byteLength === 1) {
            firstByte = chunk[0];
          } else {
            const b0 = firstByte !== null ? firstByte : chunk[0];
            const b1 = firstByte !== null ? chunk[0] : chunk[1];
            if (b0 !== 0x50 || b1 !== 0x4b) {
              throw new HttpError(400, "这个文件不是有效的 zip 题包。");
            }
            checkedHeader = true;
          }
        }
        total += chunk.byteLength;
        if (total > meta.size) {
          throw new HttpError(413, "实际上传的文件超过了登记大小。");
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (!checkedHeader || total !== meta.size) {
          throw new HttpError(400, "题包上传不完整，请重试。");
        }
      },
    });
    const verifiedStream = sourceBody.pipeThrough(verifier);
    const FixedStream = (globalThis as { FixedLengthStream?: new (len: number) => TransformStream<Uint8Array, Uint8Array> })
      .FixedLengthStream;
    const uploadStream =
      typeof FixedStream === "function" ? verifiedStream.pipeThrough(new FixedStream(meta.size)) : verifiedStream;

    try {
      await putPackObject(
        c.env,
        meta.newR2Key,
        uploadStream as unknown as ReadableStream<Uint8Array>,
        meta.size,
        pack.author_id,
      );
    } catch (error) {
      await deleteStoredObjects(c.env, [meta.newR2Key]).catch(() => null);
      if (error instanceof HttpError) throw error;
      fail(400, "题包流式写入失败，请重新上传。");
    }

    let nextStatus: "approved" | "pending";
    try {
      nextStatus = await commitPackContentReplacement(c.env, {
        user,
        pack,
        preview: staged.preview,
        newR2Key: meta.newR2Key,
        newCoverKey: meta.newCoverKey,
        size: meta.size,
      });
    } catch (error) {
      await deleteStoredObjects(c.env, [meta.newR2Key, meta.newCoverKey]).catch(() => null);
      throw error;
    } finally {
      await c.env.PACKS.delete(meta.stageMetaKey).catch(() => null);
    }
    if (user.role !== "admin") await hit(c.env, uploadRateKey(user.id));
    return c.json({ id: pack.id, status: nextStatus, replaced: true });
  }

  if (!pack || pack.author_id !== user.id) fail(404, "没有这份题包。");
  if (pack.status !== "uploading") fail(409, "这份题包已经完成上传，不能重复覆盖。");
  const maxBytes = maxPackBytesForUser(c.env, user);
  const maxMbLabel = Math.round(maxBytes / 1024 / 1024);
  if (pack.size <= 0 || pack.size > maxBytes) fail(413, `题包太大了，单个不能超过 ${maxMbLabel} MB。`);

  const declaredHeader = c.req.header("Content-Length");
  if (declaredHeader !== undefined) {
    const declared = Number(declaredHeader);
    if (!Number.isFinite(declared) || declared !== pack.size) {
      fail(400, "上传的文件大小和初始化记录不一致，请重试。");
    }
  }
  const sourceBody = c.req.raw.body;
  if (!sourceBody) fail(400, "没有收到题包文件内容。");

  let total = 0;
  let checkedHeader = false;
  let firstByte: number | null = null;
  const verifier = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (!checkedHeader && chunk.byteLength > 0) {
        if (firstByte === null && chunk.byteLength === 1) {
          firstByte = chunk[0];
        } else {
          const b0 = firstByte !== null ? firstByte : chunk[0];
          const b1 = firstByte !== null ? chunk[0] : chunk[1];
          if (b0 !== 0x50 || b1 !== 0x4b) {
            throw new HttpError(400, "这个文件不是有效的 zip 题包。");
          }
          checkedHeader = true;
        }
      }
      total += chunk.byteLength;
      if (total > pack.size) {
        throw new HttpError(413, "实际上传的文件超过了登记大小。");
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (!checkedHeader || total !== pack.size) {
        throw new HttpError(400, "题包上传不完整，请重试。");
      }
    },
  });

  const verifiedStream = sourceBody.pipeThrough(verifier);
  const FixedStream = (globalThis as { FixedLengthStream?: new (len: number) => TransformStream<Uint8Array, Uint8Array> })
    .FixedLengthStream;
  const uploadStream =
    typeof FixedStream === "function" ? verifiedStream.pipeThrough(new FixedStream(pack.size)) : verifiedStream;

  try {
    await putPackObject(c.env, pack.r2_key, uploadStream as unknown as ReadableStream<Uint8Array>, pack.size, user.id);
  } catch (error) {
    await deleteStoredObjects(c.env, [pack.r2_key]).catch(() => null);
    if (error instanceof HttpError) throw error;
    fail(400, "题包流式写入失败，请重新上传。");
  }

  const autoApprove = Boolean(user.trusted_author) && !pack.include_originals;
  const nextStatus = autoApprove ? "approved" : "pending";
  const now = nowIso();
  if (autoApprove) {
    await c.env.DB.prepare(
      "UPDATE packs SET status = 'approved', review_note = '可信作者免审直发', reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'uploading'",
    )
      .bind(now, now, pack.id)
      .run();
  } else {
    await c.env.DB.prepare("UPDATE packs SET status = 'pending', updated_at = ? WHERE id = ? AND status = 'uploading'")
      .bind(now, pack.id)
      .run();
  }
  if (user.role !== "admin") await hit(c.env, uploadRateKey(user.id));
  return c.json({ id: pack.id, status: nextStatus });
});

packRoutes.post("/packs", async (c) => {
  const user = requireUser(c);
  const maxBytes = maxPackBytes(c.env);
  const directLimit = Math.min(maxBytes, DIRECT_MULTIPART_MAX_BYTES);
  const declared = Number(c.req.header("Content-Length") || 0);
  if (declared > maxBytes + 64 * 1024) fail(413, `题包太大了，单个不能超过 ${c.env.MAX_PACK_MB || 50} MB。`);
  if (declared > directLimit + 64 * 1024) {
    fail(413, "题包超过 20 MB，请使用网页端分段流式上传以免超出服务内存。");
  }
  const form = await c.req.parseBody();
  const file = form.file;
  if (!(file instanceof File)) fail(400, "请选择一个题包 zip 文件。");
  if (file.size > maxBytes) fail(413, `题包太大了，单个不能超过 ${c.env.MAX_PACK_MB || 50} MB。`);
  if (file.size > directLimit) {
    fail(413, "题包超过 20 MB，请使用网页端分段流式上传以免超出服务内存。");
  }

  const meta = validatePackMetaInput({
    title: form.title,
    stage: form.stage,
    subject: form.subject,
    year: form.year,
    tags: form.tags,
    price_yuan: form.price_yuan,
    originality: form.originality,
    description: form.description,
    rights_confirmed: form.rights_confirmed,
    originals_confirmed: form.originals_confirmed,
  });

  const bytes = new Uint8Array(await file.arrayBuffer());
  const parsed = parsePackZip(bytes);
  if (parsed.preview.include_originals && !meta.originalsConfirmed) {
    fail(400, "这份题包带了原卷文件，请再确认原卷版权归你或已获授权。");
  }
  if (meta.price > 0) {
    await assertCanSell(c.env, {
      author_id: user.id,
      originality: meta.originality,
      include_originals: parsed.preview.include_originals,
    });
  }
  await assertUploadAllowed(c.env, user, bytes.byteLength);

  const id = crypto.randomUUID();
  const r2Key = packStorageKey(c.env, id);
  await putPackObject(c.env, r2Key, bytes, bytes.byteLength, user.id);
  let coverKey: string | null = null;
  if (parsed.cover) {
    coverKey = `covers/${id}.${parsed.cover.ext}`;
    await c.env.PACKS.put(coverKey, parsed.cover.bytes, { httpMetadata: { contentType: parsed.cover.contentType } });
  }
  const autoApprove = Boolean(user.trusted_author) && !parsed.preview.include_originals;
  const initialStatus = autoApprove ? "approved" : "pending";
  try {
    await insertPackRecord(c.env, {
      id,
      userId: user.id,
      meta,
      preview: parsed.preview,
      r2Key,
      coverKey,
      size: bytes.byteLength,
      status: initialStatus,
      reviewNote: autoApprove ? "可信作者免审直发" : "",
      reviewedAt: autoApprove ? nowIso() : null,
    });
  } catch (error) {
    await deleteStoredObjects(c.env, [r2Key, coverKey]).catch(() => null);
    throw error;
  }
  if (user.role !== "admin") await hit(c.env, uploadRateKey(user.id));
  return c.json({ id, status: initialStatus }, 201);
});

packRoutes.get("/packs/:id", async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare(
    `SELECT p.*, u.username AS author_username, u.display_name AS author_name,
            u.bio AS author_bio, u.specialty_tags AS author_specialty_tags, u.trusted_author AS author_trusted,
            v.preview_json
       FROM packs p JOIN users u ON u.id = p.author_id
       LEFT JOIN pack_previews v ON v.pack_id = p.id
      WHERE p.id = ?`,
  )
    .bind(c.req.param("id"))
    .first<Record<string, unknown> & PackRow>();
  if (!row) fail(404, "没有这份题包。");
  const manage = canManage(user, row);
  if (row.status !== "approved" && !manage) fail(404, "没有这份题包。");
  const owned = user ? manage || (await hasEntitlement(c.env, user.id, row.id)) : false;
  const buyers = manage ? await packBuyerCount(c.env, row.id) : undefined;
  const [posts, packComments, bookmarkRow, viewerBookmark, followerRow, viewerFollow, fulfillment] = await Promise.all([
    c.env.DB.prepare(
      `SELECT p.id, p.title, p.like_count, p.comment_count, p.created_at, u.username AS author_username,
              u.display_name AS author_name
         FROM posts p JOIN users u ON u.id = p.author_id
        WHERE p.pack_id = ? AND p.status = 'visible' ORDER BY p.created_at DESC LIMIT 20`,
    )
      .bind(row.id)
      .all(),
    c.env.DB.prepare(
      `SELECT cm.id, cm.kind, cm.body, cm.created_at, cm.author_id,
              u.username AS author_username, u.display_name AS author_name, u.trusted_author AS author_trusted
         FROM pack_comments cm JOIN users u ON u.id = cm.author_id
        WHERE cm.pack_id = ? AND cm.status = 'visible' ORDER BY cm.created_at DESC LIMIT 200`,
    )
      .bind(row.id)
      .all(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM pack_bookmarks WHERE pack_id = ?").bind(row.id).first<{ n: number }>(),
    user
      ? c.env.DB.prepare("SELECT 1 AS ok FROM pack_bookmarks WHERE user_id = ? AND pack_id = ?").bind(user.id, row.id).first()
      : Promise.resolve(null),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM user_follows WHERE author_id = ?").bind(row.author_id).first<{ n: number }>(),
    user && user.id !== row.author_id
      ? c.env.DB.prepare("SELECT 1 AS ok FROM user_follows WHERE follower_id = ? AND author_id = ?")
          .bind(user.id, row.author_id)
          .first()
      : Promise.resolve(null),
    authorFulfillmentStats(c.env, row.author_id),
  ]);
  const paid = row.price_cents > 0;
  let payment = null;
  let myRequest = null;
  if (user && paid && row.status === "approved" && !owned) {
    payment = await authorPayment(c.env, row.author_id);
    myRequest =
      (await c.env.DB.prepare(
        `SELECT id, status, buyer_note, decline_reason, created_at, decided_at FROM purchase_requests
          WHERE buyer_id = ? AND pack_id = ? AND status IN ('pending', 'declined')
          ORDER BY created_at DESC LIMIT 1`,
      )
        .bind(user.id, row.id)
        .first()) ?? null;
  }
  const {
    preview_json: previewJson,
    r2_key: _r2,
    cold_key: _cold,
    rights_confirmed_at: _rights,
    author_bio: authorBio,
    author_specialty_tags: authorSpecialtyTags,
    author_trusted: authorTrusted,
    ...rest
  } = row;
  return c.json({
    pack: {
      ...rest,
      cover_key: undefined,
      has_cover: Boolean(row.cover_key),
      r2_purged_at: row.r2_purged_at ?? null,
      buyers,
      bookmark_count: Number(bookmarkRow?.n ?? 0),
      review_note: manage ? row.review_note : undefined,
      reviewed_by: undefined,
    },
    author: {
      username: row.author_username,
      display_name: row.author_name || row.author_username,
      bio: String(authorBio || ""),
      specialty_tags: String(authorSpecialtyTags || ""),
      trusted_author: Boolean(authorTrusted),
      follower_count: Number(followerRow?.n ?? 0),
      granted_count: fulfillment.granted_count,
      avg_grant_minutes: fulfillment.avg_grant_minutes,
    },
    preview: previewForViewer(previewJson ? JSON.parse(String(previewJson)) : null, !paid || owned),
    viewer: {
      can_manage: manage,
      owned,
      can_download: !row.r2_purged_at && row.status === "approved" && (!paid || owned),
      bookmarked: Boolean(viewerBookmark),
      following_author: Boolean(viewerFollow),
    },
    payment,
    my_request: myRequest,
    posts: posts.results ?? [],
    comments: (packComments.results ?? []).map((cm) => ({
      ...cm,
      author_trusted: Boolean((cm as Record<string, unknown>).author_trusted),
    })),
  });
});

packRoutes.get("/packs/:id/onenote-thumb", async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare(
    `SELECT p.id, p.author_id, p.status, p.price_cents, p.question_count, v.preview_json
       FROM packs p LEFT JOIN pack_previews v ON v.pack_id = p.id
      WHERE p.id = ?`,
  )
    .bind(c.req.param("id"))
    .first<{
      id: string;
      author_id: number;
      status: string;
      price_cents: number;
      question_count: number;
      preview_json: string | null;
    }>();
  if (!row || !row.preview_json) fail(404, "没有板书预览。");
  const manage = Boolean(user && !user.banned_at && (user.role === "admin" || user.id === row.author_id));
  if (row.status !== "approved" && !manage) fail(404, "没有板书预览。");
  const owned = user ? manage || (await hasEntitlement(c.env, user.id, row.id)) : false;
  let parsed: CleanPreview | null = null;
  try {
    parsed = JSON.parse(row.preview_json) as CleanPreview;
  } catch {
    parsed = null;
  }
  const uri = pickPublicOneNoteDataUri(parsed, {
    priceCents: row.price_cents,
    questionCount: row.question_count,
    allowPaidNotes: owned,
  });
  if (!uri) fail(404, "没有板书预览。");
  const match = SAFE_DATA_IMAGE.exec(uri);
  if (!match) fail(404, "没有板书预览。");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const isPublic = row.status === "approved" && !(row.price_cents > 0 && row.question_count === 1);
  return new Response(bytes, {
    headers: {
      "Content-Type": `image/${match[1]}`,
      "Cache-Control": isPublic ? "public, max-age=3600" : "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

packRoutes.post("/packs/:id/bookmark", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack || pack.status !== "approved") fail(404, "没有这份题包。");
  const existing = await c.env.DB.prepare("SELECT 1 AS ok FROM pack_bookmarks WHERE user_id = ? AND pack_id = ?")
    .bind(user.id, pack.id)
    .first();
  if (existing) {
    await c.env.DB.prepare("DELETE FROM pack_bookmarks WHERE user_id = ? AND pack_id = ?")
      .bind(user.id, pack.id)
      .run();
  } else {
    await c.env.DB.prepare("INSERT OR IGNORE INTO pack_bookmarks (user_id, pack_id) VALUES (?, ?)")
      .bind(user.id, pack.id)
      .run();
  }
  const countRow = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM pack_bookmarks WHERE pack_id = ?")
    .bind(pack.id)
    .first<{ n: number }>();
  return c.json({ bookmarked: !existing, bookmark_count: Number(countRow?.n ?? 0) });
});

packRoutes.post("/packs/:id/comments", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack || pack.status !== "approved") fail(404, "没有这份题包。");
  const limiterKey = `pack-comment:${user.id}`;
  if (await rateLimited(c.env, limiterKey, 30, 3600 * 1000)) {
    fail(429, "留言发得太快了，休息一会儿再来。");
  }
  const body = await readJson(c);
  const content = text(body.body, 2000);
  if (content.length < 2) fail(400, "留言至少写 2 个字。");
  const kind = body.kind === "errata" ? "errata" : "comment";
  const row = await c.env.DB.prepare(
    "INSERT INTO pack_comments (pack_id, author_id, kind, body) VALUES (?, ?, ?, ?) RETURNING id, created_at",
  )
    .bind(pack.id, user.id, kind, content)
    .first<{ id: number; created_at: string }>();
  await hit(c.env, limiterKey);
  return c.json({ id: row!.id, kind, created_at: row!.created_at }, 201);
});

packRoutes.delete("/pack-comments/:id", async (c) => {
  const user = requireUser(c);
  const id = intParam(c.req.param("id"), 0, 0, Number.MAX_SAFE_INTEGER);
  const row = await c.env.DB.prepare(
    `SELECT cm.id, cm.author_id, p.author_id AS pack_author_id
       FROM pack_comments cm JOIN packs p ON p.id = cm.pack_id
      WHERE cm.id = ? AND cm.status = 'visible'`,
  )
    .bind(id)
    .first<{ id: number; author_id: number; pack_author_id: number }>();
  if (!row) fail(404, "没有这条留言。");
  if (user.role !== "admin" && user.id !== row.author_id && user.id !== row.pack_author_id) {
    fail(403, "只能删除自己发表的留言或自己题包下的留言。");
  }
  await c.env.DB.prepare("UPDATE pack_comments SET status = 'hidden' WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

packRoutes.get("/packs/:id/cover", async (c) => {
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack || !pack.cover_key || (pack.status !== "approved" && !canManage(c.get("user"), pack))) {
    fail(404, "没有封面。");
  }
  const object = await c.env.PACKS.get(pack.cover_key);
  if (!object) fail(404, "没有封面。");
  return new Response(object.body as unknown as ReadableStream, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType || "image/png",
      "Cache-Control": pack.status === "approved" ? "public, max-age=3600" : "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

packRoutes.post("/packs/:id/download", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack) fail(404, "没有这份题包。");
  const manage = canManage(user, pack);
  if (pack.status !== "approved" && !manage) fail(404, "没有这份题包。");
  if (pack.r2_purged_at) fail(410, "这份题包文件已被清理。");
  if (pack.price_cents > 0 && !manage && !(await hasEntitlement(c.env, user.id, pack.id))) {
    fail(402, "这是付费题包，请先向作者付款，等作者开通或用兑换码兑换后再下载。");
  }
  const token = await signDownload(c.env, pack.id, user.id);
  return c.json({ url: `/api/dl/${token}`, expires_in: DOWNLOAD_TTL_MS / 1000 });
});

packRoutes.get("/dl/:token", async (c) => {
  const { packId } = await verifyDownload(c.env, c.req.param("token"));
  const pack = await loadPack(c.env, packId);
  if (!pack || pack.status === "taken_down") fail(404, "这份题包已经下架了。");
  if (pack.r2_purged_at) fail(410, "这份题包文件已被清理。");

  let responseStream: ReadableStream<Uint8Array> | null = null;
  if (pack.r2_cached !== 0 && !isWebDavKey(pack.r2_key)) {
    const r2Obj = await c.env.PACKS.get(pack.r2_key);
    if (r2Obj?.body) {
      responseStream = r2Obj.body as unknown as ReadableStream<Uint8Array>;
    }
  }

  if (!responseStream) {
    const fallbackKey = pack.cold_key || (isWebDavKey(pack.r2_key) ? pack.r2_key : pack.r2_key);
    const coldStream = await getPackStream(c.env, fallbackKey);
    if (!coldStream) fail(404, "题包文件找不到了，请联系作者。");

    if (isHybridMode(c.env) && !isWebDavKey(pack.r2_key)) {
      const usedHot = await activeR2Bytes(c.env);
      if (usedHot + pack.size < maxTotalR2Bytes(c.env) * 0.9) {
        const [clientStream, rewarmStream] = coldStream.tee();
        responseStream = clientStream;
        const FixedStream = (
          globalThis as { FixedLengthStream?: new (len: number) => TransformStream<Uint8Array, Uint8Array> }
        ).FixedLengthStream;
        const r2RewarmBody =
          typeof FixedStream === "function" && pack.size > 0
            ? rewarmStream.pipeThrough(new FixedStream(pack.size))
            : rewarmStream;
        const rewarmTask = putPackObject(
          c.env,
          pack.r2_key,
          r2RewarmBody as unknown as ReadableStream<Uint8Array>,
          pack.size,
          pack.author_id,
        )
          .then(() =>
            c.env.DB.prepare("UPDATE packs SET r2_cached = 1, updated_at = ? WHERE id = ?")
              .bind(nowIso(), pack.id)
              .run(),
          )
          .catch(() => null);
        try {
          c.executionCtx.waitUntil(rewarmTask);
        } catch {
          await rewarmTask;
        }
      } else {
        responseStream = coldStream;
      }
    } else {
      responseStream = coldStream;
    }
  }

  const now = nowIso();
  await c.env.DB.prepare("UPDATE packs SET downloads = downloads + 1, last_downloaded_at = ? WHERE id = ?")
    .bind(now, pack.id)
    .run();
  const safeName = `${pack.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 60) || "题包"}.zip`;
  return new Response(responseStream as unknown as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="tiyouju-pack.zip"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
      "Cache-Control": "private, no-store",
      ...(pack.size > 0 ? { "Content-Length": String(pack.size) } : {}),
    },
  });
});

packRoutes.patch("/packs/:id", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack || !canManage(user, pack)) fail(404, "没有这份题包。");
  const body = await readJson(c);
  const title = text(body.title, 80);
  if (title.length < 2) fail(400, "请填一个标题。");
  const description = text(body.description, 5000);
  const price = parsePriceYuan(body.price_yuan, pack.price_cents);
  if (price > 0) await assertCanSell(c.env, pack);
  await c.env.DB.prepare(
    "UPDATE packs SET title = ?, description = ?, price_cents = ?, updated_at = ? WHERE id = ?",
  )
    .bind(title, description, price, nowIso(), pack.id)
    .run();
  return c.json({ ok: true });
});

packRoutes.post("/packs/:id/withdraw", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack || pack.author_id !== user.id) fail(404, "没有这份题包。");
  if (pack.status === "taken_down") fail(400, "已经被管理员下架了。");
  await c.env.DB.prepare("UPDATE packs SET status = 'withdrawn', updated_at = ? WHERE id = ?")
    .bind(nowIso(), pack.id)
    .run();
  return c.json({ ok: true });
});

packRoutes.delete("/packs/:id", async (c) => {
  const user = requireUser(c);
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack || !canManage(user, pack)) fail(404, "没有这份题包。");
  if (pack.status === "taken_down" && user.role !== "admin") {
    fail(403, "这份题包已被管理员下架，不能自行删除。");
  }
  const buyers = await packBuyerCount(c.env, pack.id);
  if (buyers > 0) {
    fail(409, "已有买家拥有这份题包，不能删除存储文件；如需停售请点「撤回题包」。");
  }
  await purgePackStorage(c.env, pack, { nextStatus: "withdrawn" });
  return c.json({ ok: true, purged: true });
});

packRoutes.get("/me/packs", async (c) => {
  const user = requireUser(c);
  const mine = await c.env.DB.prepare(
    `SELECT p.id, p.title, p.status, p.review_note, p.price_cents, p.originality, p.question_count, p.downloads,
            p.size, p.r2_purged_at, p.created_at,
            (SELECT COUNT(*) FROM entitlements e WHERE e.pack_id = p.id) AS buyers,
            (SELECT COALESCE(SUM(e.price_cents), 0) FROM entitlements e WHERE e.pack_id = p.id) AS estimated_cents,
            (SELECT COUNT(*) FROM purchase_requests r WHERE r.pack_id = p.id AND r.status = 'pending') AS pending_requests
       FROM packs p WHERE p.author_id = ? AND p.status != 'uploading' ORDER BY p.created_at DESC`,
  )
    .bind(user.id)
    .all();
  const owned = await c.env.DB.prepare(
    `SELECT p.id, p.title, p.status, p.price_cents, p.question_count, p.r2_purged_at, e.created_at AS redeemed_at, e.source,
            u.display_name AS author_name
       FROM entitlements e JOIN packs p ON p.id = e.pack_id JOIN users u ON u.id = p.author_id
      WHERE e.user_id = ? ORDER BY e.created_at DESC`,
  )
    .bind(user.id)
    .all();
  const usedBytes = await activeUserBytes(c.env, user.id);
  const quotaBytes = maxUserQuotaBytes(c.env);
  return c.json({
    packs: mine.results ?? [],
    owned: owned.results ?? [],
    storage: {
      used_bytes: usedBytes,
      quota_bytes: user.role === "admin" ? null : quotaBytes,
      is_unlimited: user.role === "admin",
    },
  });
});

export async function fileReport(c: AppContext, targetType: "pack" | "post" | "comment", targetId: string) {
  const user = requireUser(c);
  const body = await readJson(c);
  const reason = text(body.reason, 1000);
  if (reason.length < 4) fail(400, "请写清楚举报理由（至少 4 个字）。");
  const duplicate = await c.env.DB.prepare(
    "SELECT id FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status = 'open'",
  )
    .bind(user.id, targetType, targetId)
    .first();
  if (duplicate) return c.json({ ok: true, duplicate: true });
  await c.env.DB.prepare("INSERT INTO reports (reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?)")
    .bind(user.id, targetType, targetId, reason)
    .run();
  return c.json({ ok: true }, 201);
}

packRoutes.post("/packs/:id/report", async (c) => {
  const pack = await loadPack(c.env, c.req.param("id"));
  if (!pack) fail(404, "没有这份题包。");
  return fileReport(c, "pack", pack.id);
});

function escapeHtmlAttr(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 微信/QQ/搜索引擎友好的短链分享落地页（/p/:id），附带 OG 卡片元数据并无缝跳转到 SPA 详情页。 */
export async function renderPackSharePage(c: AppContext, packId: string): Promise<Response> {
  const siteName = c.env.SITE_NAME || "题有据社区";
  const origin = new URL(c.req.url).origin;
  const row = await c.env.DB.prepare(
    `SELECT p.id, p.title, p.description, p.stage, p.subject, p.year, p.price_cents, p.originality,
            p.question_count, p.cover_key IS NOT NULL AS has_cover, v.preview_json,
            u.username AS author_username, u.display_name AS author_name
       FROM packs p JOIN users u ON u.id = p.author_id
       LEFT JOIN pack_previews v ON v.pack_id = p.id
      WHERE p.id = ? AND p.status = 'approved'`,
  )
    .bind(packId)
    .first<Record<string, unknown>>();
  if (!row) {
    return new Response(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>内容不存在 · ${escapeHtmlAttr(siteName)}</title></head><body style="font-family:system-ui,sans-serif;max-width:560px;margin:64px auto;padding:0 20px;color:#334155"><h1>没有找到这份题包或好题</h1><p>它可能还在审核中，或已被作者撤回。</p><p><a href="/">回到${escapeHtmlAttr(siteName)}首页</a></p></body></html>`,
      { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
    );
  }
  const id = String(row.id);
  const title = String(row.title || "精选数学题包");
  const author = String(row.author_name || row.author_username || "");
  const qCount = Number(row.question_count || 0);
  const priceCents = Number(row.price_cents || 0);
  const card = extractCardPreview(row.preview_json, { priceCents, questionCount: qCount });
  const badges = [
    row.stage ? String(row.stage) : "",
    qCount === 1 ? "精选单题" : `${qCount} 道结构化数学题`,
    card.has_onenote_notes ? "含 OneNote 思路" : "",
    row.originality === "original" ? "原创" : "",
    priceCents > 0 ? `¥${priceCents % 100 === 0 ? priceCents / 100 : (priceCents / 100).toFixed(2)}` : "免费",
  ].filter(Boolean);
  const summaryBody = String(row.description || "").replace(/\s+/g, " ").trim() || card.sample_stem;
  const desc = `${badges.join(" · ")}${author ? ` · ${author} 分享` : ""}${summaryBody ? ` — ${summaryBody.slice(0, 120)}` : ""}`;
  const ogTitle = `${title} · ${siteName}`;
  const ogUrl = `${origin}/p/${encodeURIComponent(id)}`;
  const ogImage = row.has_cover
    ? `${origin}/api/packs/${encodeURIComponent(id)}/cover`
    : card.has_onenote_thumb
      ? `${origin}/api/packs/${encodeURIComponent(id)}/onenote-thumb`
      : `${origin}/app-icon.png?v=5`;
  const targetHash = `/#/pack/${encodeURIComponent(id)}`;
  const safeJsId = JSON.stringify(id).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlAttr(ogTitle)}</title>
  <meta name="description" content="${escapeHtmlAttr(desc)}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="${escapeHtmlAttr(siteName)}" />
  <meta property="og:title" content="${escapeHtmlAttr(title)}" />
  <meta property="og:description" content="${escapeHtmlAttr(desc)}" />
  <meta property="og:url" content="${escapeHtmlAttr(ogUrl)}" />
  <meta property="og:image" content="${escapeHtmlAttr(ogImage)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtmlAttr(title)}" />
  <meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />
  <meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}" />
  <noscript><meta http-equiv="refresh" content="0;url=${escapeHtmlAttr(targetHash)}" /></noscript>
  <script>location.replace("/#/pack/" + encodeURIComponent(${safeJsId}));</script>
</head>
<body style="margin:0;background:#f5f7f9;font-family:system-ui,-apple-system,sans-serif;color:#1e293b">
  <main style="max-width:600px;margin:48px auto;padding:24px;background:#fff;border-radius:16px;border:1px solid #e2e8f0">
    <p style="font-size:12px;color:#0e786f;font-weight:600;margin:0 0 8px">${escapeHtmlAttr(siteName)} · ${escapeHtmlAttr(badges.join(" · "))}</p>
    <h1 style="font-size:20px;margin:0 0 10px;line-height:1.45">${escapeHtmlAttr(title)}</h1>
    <p style="font-size:14px;color:#475569;line-height:1.7;margin:0 0 18px">${escapeHtmlAttr(desc)}</p>
    <a href="${escapeHtmlAttr(targetHash)}" style="display:inline-block;padding:10px 18px;border-radius:10px;background:#0e786f;color:#fff;text-decoration:none;font-size:14px;font-weight:500">正在打开详情页，如未跳转请点击这里</a>
  </main>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
