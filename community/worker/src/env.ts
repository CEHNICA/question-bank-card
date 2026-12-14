import type { D1Database, Fetcher, R2Bucket } from "@cloudflare/workers-types";

export type PackStorageKey = string;

export type Env = {
  DB: D1Database;
  PACKS: R2Bucket;
  ASSETS?: Fetcher;
  SITE_NAME?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  DOWNLOAD_SECRET?: string;
  RECOVERY_ORIGIN?: string;
  RECOVERY_GMAIL?: string;
  RECOVERY_GMAIL_APP_PASSWORD?: string;
  RECOVERY_SEND?: (to: string, subject: string, body: string) => Promise<void>;
  FEEDBACK_NOTIFY_EMAIL?: string;
  MAX_FEEDBACK_R2_MB?: string;
  MAX_PACK_MB?: string;
  ADMIN_MAX_PACK_MB?: string;
  MAX_TOTAL_R2_MB?: string;
  MAX_TOTAL_WEBDAV_MB?: string;
  R2_HOT_TARGET_MB?: string;
  COLD_ARCHIVE_AGE_DAYS?: string;
  ARCHIVE_BATCH_SIZE?: string;
  MAX_PENDING_PER_USER?: string;
  USER_STORAGE_QUOTA_MB?: string;
  MAX_DAILY_UPLOADS_PER_USER?: string;
  INVITE_ONLY?: string;
  INVITE_CODES?: string;
  COMPANION_PLUGIN_VERSION?: string;
  COMPANION_PLUGIN_R2_KEY?: string;
  COMPANION_PLUGIN_SHA256?: string;
  PACK_STORAGE_MODE?: string;
  WEBDAV_BASE_URL?: string;
  WEBDAV_DIR?: string;
  WEBDAV_USERNAME?: string;
  WEBDAV_PASSWORD?: string;
  WEBDAV_FETCH?: typeof fetch;
};

export type SessionUser = {
  id: number;
  username: string;
  display_name: string;
  role: "user" | "admin";
  banned_at: string | null;
  trusted_author?: number;
};

export type AppBindings = {
  Bindings: Env;
  Variables: { user: SessionUser | null };
};
