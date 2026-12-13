import { Hono } from "hono";
import type { AppBindings, Env } from "./env.ts";
import { fail, hmacSign, timingSafeEqual } from "./util.ts";

export const pluginRoutes = new Hono<AppBindings>();

const DOWNLOAD_TTL_SECONDS = 600;

async function signPluginDownload(env: Env, pluginId: string, exp: number): Promise<string> {
  const secret = String(env.DOWNLOAD_SECRET || "dev-plugin-download-secret");
  return hmacSign(secret, `plugin-dl:${pluginId}:${exp}`);
}

pluginRoutes.get("/plugins/catalog", async (c) => {
  const r2Key = String(c.env.COMPANION_PLUGIN_R2_KEY || "").trim();
  const version = String(c.env.COMPANION_PLUGIN_VERSION || "").trim();
  const sha256 = String(c.env.COMPANION_PLUGIN_SHA256 || "").trim().toLowerCase();

  let downloadUrl = "";
  if (r2Key) {
    const exp = Math.floor(Date.now() / 1000) + DOWNLOAD_TTL_SECONDS;
    const sig = await signPluginDownload(c.env, "tiyouju-companion", exp);
    const origin = new URL(c.req.url).origin;
    downloadUrl = `${origin}/api/plugins/download/tiyouju-companion?exp=${exp}&sig=${sig}`;
  }

  return c.json({
    ok: true,
    plugins: [
      {
        id: "tiyouju-companion",
        name: "白板伴学助手",
        kind: "sidecar",
        pricing: "free_early_access",
        entitlement: {
          mode: "free_early_access",
          granted: true,
          requires_code: false,
        },
        version,
        sha256,
        download_url: downloadUrl,
      },
    ],
  });
});

pluginRoutes.get("/plugins/download/:id", async (c) => {
  const pluginId = String(c.req.param("id") || "").trim();
  if (pluginId !== "tiyouju-companion") fail(404, "未找到该插件安装包。");
  const r2Key = String(c.env.COMPANION_PLUGIN_R2_KEY || "").trim();
  if (!r2Key) fail(404, "云端暂未上架该插件安装包。");

  const exp = Number(c.req.query("exp") || 0);
  const sig = String(c.req.query("sig") || "").trim();
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(exp) || exp < nowSec) fail(403, "下载链接已过期，请重新点击安装。");
  const expected = await signPluginDownload(c.env, pluginId, exp);
  if (!sig || !timingSafeEqual(sig, expected)) fail(403, "下载签名无效。");

  const obj = await c.env.PACKS.get(r2Key);
  if (!obj) fail(404, "插件安装包文件不存在。");

  const headers = new Headers();
  headers.set("Content-Type", "application/zip");
  headers.set("Content-Disposition", `attachment; filename="${pluginId}.tugplugin"`);
  headers.set("Cache-Control", "no-store");
  if (obj.size != null) headers.set("Content-Length", String(obj.size));
  return new Response(obj.body, { status: 200, headers });
});
