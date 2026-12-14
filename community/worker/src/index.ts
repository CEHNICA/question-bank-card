import { Hono } from "hono";
import type { AppBindings, Env } from "./env.ts";
import { HttpError } from "./util.ts";
import { authRoutes, loadBearerUser, loadSessionUser } from "./auth.ts";
import { packRoutes, renderPackSharePage, runPackMaintenance } from "./packs.ts";
import { postRoutes } from "./posts.ts";
import { redeemRoutes } from "./redeem.ts";
import { salesRoutes } from "./sales.ts";
import { adminRoutes } from "./admin.ts";
import { recoveryRoutes } from "./recovery.ts";
import { pluginRoutes } from "./plugins.ts";
import { feedbackRoutes } from "./feedback.ts";
import { recoveryEnabled } from "./mail.ts";

const COMMUNITY_CSS_LINK_RE = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\/assets\/[^"]+\.css)"[^>]*>/i;

async function serveCommunityIndex(request: Request, env: Env): Promise<Response> {
  if (!env.ASSETS) return new Response("Not Found", { status: 404 });
  const indexRes = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url), { method: "GET" }) as never);
  const ct = (indexRes.headers.get("Content-Type") || "").toLowerCase();
  if (!indexRes.ok || !ct.includes("text/html")) return indexRes;

  let html = await indexRes.text();
  const headers = new Headers(indexRes.headers);
  headers.delete("Content-Encoding");
  headers.delete("ETag");
  headers.delete("Content-Length");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=60");

  const cssMatch = COMMUNITY_CSS_LINK_RE.exec(html);
  if (cssMatch?.[1]) {
    try {
      const cssRes = await env.ASSETS.fetch(new Request(new URL(cssMatch[1], request.url), { method: "GET" }) as never);
      const cssCt = (cssRes.headers.get("Content-Type") || "").toLowerCase();
      if (cssRes.ok && cssCt.includes("text/css")) {
        const cssText = (await cssRes.text()).replace(/<\/(style)/gi, "<\\/$1");
        html = html.replace(COMMUNITY_CSS_LINK_RE, () => `<style data-inlined="${cssMatch[1]}">\n${cssText}\n</style>`);
        headers.set("X-TYJ-Inline", "css");
      }
    } catch {
      // 内联失败时保留原外链，不影响正常打开
    }
  }

  return new Response(html, { status: indexRes.status, headers });
}

export function createApp() {
  const app = new Hono<AppBindings>();

  app.onError((error, c) => {
    if (error instanceof HttpError) {
      return c.json({ error: error.message }, error.status as 400);
    }
    console.error(error);
    return c.json({ error: "服务器出错了，请稍后再试。" }, 500);
  });

  // 写操作只接受同源请求：带自定义头会触发跨域预检，而我们不放行任何跨域来源。
  app.use("/api/*", async (c, next) => {
    const method = c.req.method;
    const bearerUser = await loadBearerUser(c);
    if (method !== "GET" && method !== "HEAD") {
      if (c.req.header("X-TYJ") !== "1") {
        return c.json({ error: "请求来源不对。" }, 403);
      }
      const origin = c.req.header("Origin");
      if (origin && origin !== new URL(c.req.url).origin) {
        return c.json({ error: "请求来源不对。" }, 403);
      }
    }
    c.set("user", bearerUser ?? (await loadSessionUser(c)));
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/api/config", (c) =>
    c.json({
      site_name: c.env.SITE_NAME || "题有据社区",
      turnstile_site_key: c.env.TURNSTILE_SITE_KEY || "",
      recovery_email_enabled: recoveryEnabled(c.env),
      max_pack_mb: Number(c.env.MAX_PACK_MB || 50),
      admin_max_pack_mb: Number(c.env.ADMIN_MAX_PACK_MB || 95),
      user_storage_quota_mb: Number(c.env.USER_STORAGE_QUOTA_MB || 500),
      invite_only: String(c.env.INVITE_ONLY || "").trim().toLowerCase() === "true",
      storage_mode: c.env.PACK_STORAGE_MODE || "r2",
    }),
  );

  app.route("/api", authRoutes);
  app.route("/api", recoveryRoutes);
  app.route("/api", packRoutes);
  app.route("/api", postRoutes);
  app.route("/api", redeemRoutes);
  app.route("/api", salesRoutes);
  app.route("/api", pluginRoutes);
  app.route("/api", feedbackRoutes);
  app.route("/api/admin", adminRoutes);

  app.all("/api/*", (c) => c.json({ error: "没有这个接口。" }, 404));
  app.get("/p/:id", (c) => renderPackSharePage(c, c.req.param("id")));
  app.get("/", (c) => serveCommunityIndex(c.req.raw, c.env));
  app.get("/index.html", (c) => serveCommunityIndex(c.req.raw, c.env));
  app.all("*", (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw as never) : c.notFound()) as never);

  return app;
}

export async function runMaintenance(env: Env, nowMs = Date.now()) {
  const packResult = await runPackMaintenance(env, nowMs);
  const rateCutoff = nowMs - 24 * 3600 * 1000;
  const [expiredSessions, expiredRates] = await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowMs),
    env.DB.prepare("DELETE FROM rate_events WHERE at < ?").bind(rateCutoff),
    env.DB.prepare("DELETE FROM recovery_links WHERE expires_at <= ?").bind(nowMs),
  ]);
  return {
    ...packResult,
    cleaned_sessions: Number(expiredSessions.meta?.changes ?? 0),
    cleaned_rate_events: Number(expiredRates.meta?.changes ?? 0),
  };
}

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runMaintenance(env));
  },
};
