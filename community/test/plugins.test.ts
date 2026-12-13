import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, makeEnv, stubTurnstile } from "./helpers.ts";

let restore: () => void;
before(() => {
  restore = stubTurnstile();
});
after(() => restore());

test("plugin catalog returns free companion entitlement and signed R2 download works", async () => {
  const env = makeEnv({
    COMPANION_PLUGIN_VERSION: "3.5.0",
    COMPANION_PLUGIN_R2_KEY: "plugins/tiyouju-companion-3.5.0.tugplugin",
    COMPANION_PLUGIN_SHA256: "abc123",
  });
  await env.PACKS.put("plugins/tiyouju-companion-3.5.0.tugplugin", new TextEncoder().encode("PK-stub-zip"));

  const client = new Client(env);
  const { status, data } = await client.json("GET", "/api/plugins/catalog");
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.plugins.length, 1);
  const comp = data.plugins[0];
  assert.equal(comp.id, "tiyouju-companion");
  assert.equal(comp.entitlement.granted, true);
  assert.equal(comp.entitlement.requires_code, false);
  assert.ok(String(comp.download_url).includes("/api/plugins/download/tiyouju-companion?"));

  const dlPath = new URL(comp.download_url).pathname + new URL(comp.download_url).search;
  const dlRes = await client.request("GET", dlPath);
  assert.equal(dlRes.status, 200);
  assert.equal(await dlRes.text(), "PK-stub-zip");

  const tampered = await client.request("GET", "/api/plugins/download/tiyouju-companion?exp=9999999999&sig=bad");
  assert.equal(tampered.status, 403);
});

test("INVITE_ONLY hot switch gates registration when enabled", async () => {
  const env = makeEnv({
    INVITE_ONLY: "true",
    INVITE_CODES: "TUG-ALPHA-01, TUG-BETA-02",
  });
  const client = new Client(env);
  const cfg = await client.json("GET", "/api/config");
  assert.equal(cfg.data.invite_only, true);

  const rejected = await client.json("POST", "/api/register", {
    username: "新老师甲",
    password: "password-123",
    agree_terms: true,
    turnstile_token: "ok",
  });
  assert.equal(rejected.status, 403);

  const accepted = await client.json("POST", "/api/register", {
    username: "新老师甲",
    password: "password-123",
    agree_terms: true,
    invite_code: "tug-alpha-01",
    turnstile_token: "ok",
  });
  assert.equal(accepted.status, 201);
});
