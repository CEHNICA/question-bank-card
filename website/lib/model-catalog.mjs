// 官网模型目录接口：读取同源静态 model-catalog.json，带 ETag / 304 / 边缘缓存。
// 数据文件可直接在仓库里编辑；部署 Worker 后客户端无需发版即可看到新模型与下架记录。

export const MODEL_CATALOG_PATH = "/model-catalog.json";
export const MODEL_CATALOG_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=3600";

async function weakEtag(body) {
  const digest = await crypto.subtle.digest("SHA-256", body);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `W/"${hex}"`;
}

export async function serveModelCatalog(request, env) {
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "只支持 GET" }), {
      status: 405,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Allow: "GET, HEAD",
        "Cache-Control": "no-store",
      },
    });
  }

  let asset;
  try {
    const assetRequest = new Request(new URL(MODEL_CATALOG_PATH, request.url), { method: "GET" });
    asset = await env.ASSETS.fetch(assetRequest);
  } catch {
    return new Response(JSON.stringify({ error: "模型目录暂时不可用" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  if (!asset || !asset.ok) {
    return new Response(JSON.stringify({ error: "模型目录暂时不可用" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const body = new Uint8Array(await asset.arrayBuffer());
  if (!body.byteLength || body.byteLength > 256 * 1024) {
    return new Response(JSON.stringify({ error: "模型目录内容异常" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.schema_version !== 1) {
      throw new Error("invalid schema");
    }
  } catch {
    return new Response(JSON.stringify({ error: "模型目录内容异常" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const etag = await weakEtag(body);
  const headers = new Headers();
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", MODEL_CATALOG_CACHE_CONTROL);
  headers.set("ETag", etag);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-TiYouJu-Cache", "model-catalog");

  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch && ifNoneMatch.split(",").some((token) => token.trim() === etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (method === "HEAD") {
    headers.set("Content-Length", String(body.byteLength));
    return new Response(null, { status: 200, headers });
  }
  headers.set("Content-Length", String(body.byteLength));
  return new Response(body, { status: 200, headers });
}