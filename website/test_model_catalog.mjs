// 官网模型目录接口：GET/HEAD/304/异常兜底与静态 JSON 合法性。
//
// 跑法（仓库根目录）：
//     node --test website/test_*.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { serveModelCatalog, MODEL_CATALOG_PATH } from "./lib/model-catalog.mjs";

const catalogFixture = readFileSync(
  fileURLToPath(new URL("./public/model-catalog.json", import.meta.url)),
  "utf8",
);

function fakeEnv(body, { status = 200 } = {}) {
  const seen = [];
  return {
    seen,
    ASSETS: {
      async fetch(request) {
        seen.push(new URL(request.url).pathname);
        return new Response(body, {
          status,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      },
    },
  };
}

test("静态 model-catalog.json 符合 schema 且包含当前默认模型", () => {
  const parsed = JSON.parse(catalogFixture);
  assert.equal(parsed.schema_version, 1);
  assert.ok(parsed.updated_at);
  assert.equal(parsed.providers.modelscope.reading_default_model, "Qwen/Qwen4-35B-A3B");
  assert.equal(parsed.providers.minimax.answer_default_model, "MiniMax-M4");
  assert.ok(parsed.providers.modelscope.retired_models["Qwen/Qwen3.5-35B-A3B"]);
});

test("GET /api/model-catalog 返回 JSON、缓存头与 ETag", async () => {
  const env = fakeEnv(catalogFixture);
  const response = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog", { method: "GET" }),
    env,
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /application\/json/);
  assert.match(response.headers.get("Cache-Control"), /max-age=300/);
  assert.equal(response.headers.get("X-TiYouJu-Cache"), "model-catalog");
  const etag = response.headers.get("ETag");
  assert.ok(etag && etag.startsWith('W/"'));
  assert.deepEqual(env.seen, [MODEL_CATALOG_PATH]);
  const body = await response.json();
  assert.equal(body.providers.minimax.reading_default_model, "MiniMax-M3");
});

test("If-None-Match 命中时返回 304 且不带响应体", async () => {
  const env = fakeEnv(catalogFixture);
  const first = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog"),
    env,
  );
  const etag = first.headers.get("ETag");
  const second = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog", { headers: { "If-None-Match": etag } }),
    env,
  );
  assert.equal(second.status, 304);
  assert.equal(second.body, null);
  assert.equal(second.headers.get("ETag"), etag);
});

test("HEAD 只返回头部", async () => {
  const env = fakeEnv(catalogFixture);
  const response = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog", { method: "HEAD" }),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.body, null);
  assert.ok(Number(response.headers.get("Content-Length")) > 0);
});

test("非 GET/HEAD 返回 405", async () => {
  const env = fakeEnv(catalogFixture);
  const response = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog", { method: "POST" }),
    env,
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET, HEAD");
});

test("静态资源缺失或内容损坏时返回 503 而不是缓存坏数据", async () => {
  const missing = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog"),
    fakeEnv("", { status: 404 }),
  );
  assert.equal(missing.status, 503);

  const corrupt = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog"),
    fakeEnv("{not json"),
  );
  assert.equal(corrupt.status, 503);

  const wrongSchema = await serveModelCatalog(
    new Request("https://tiyouju.com/api/model-catalog"),
    fakeEnv(JSON.stringify({ schema_version: 2, providers: {} })),
  );
  assert.equal(wrongSchema.status, 503);
});