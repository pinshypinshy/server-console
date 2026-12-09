import { test } from "node:test";
import assert from "node:assert/strict";
import { testClient } from "hono/testing";
import type { MiddlewareHandler } from "hono";
import { createApp, type AppDeps } from "../src/server/app.ts";
import { readStatus } from "../src/server/status.ts";

const allow: MiddlewareHandler = async (_c, next) => next();
const deny: MiddlewareHandler = async (c) => c.json({ error: "unauthorized" }, 401);

function deps(over: Partial<AppDeps> = {}): AppDeps {
  return {
    authenticate: allow,
    readStatus: () => readStatus("fixtures/status/status.json"),
    kickstart: async (ids, known) => ids.map((siteId) => (known.has(siteId) ? { siteId, ok: true } : { siteId, ok: false, message: "x" })),
    listNotifications: async () => [],
    ...over,
  };
}

test("認証を通らなければ API は使えない", async () => {
  const c = testClient(createApp(deps({ authenticate: deny })));
  assert.equal((await c.api.sites.$get()).status, 401);
  assert.equal((await c.api.login.$post({ json: { siteIds: ["example-sso"] } })).status, 401);
});

test("サイトの一覧は status.json から作る", async () => {
  const res = await testClient(createApp(deps())).api.sites.$get();
  const body = await res.json();
  assert.ok(body.ok);
  assert.equal(body.sites.length, 6);
});

test("status.json がなければ、その旨を返す", async () => {
  const res = await testClient(createApp(deps({ readStatus: () => readStatus("fixtures/none.json") }))).api.sites.$get();
  const body = await res.json();
  assert.equal(!body.ok && body.error.kind, "missing");
});

test("ログインの依頼は status.json にあるサイトだけを起動に回す", async () => {
  const res = await testClient(createApp(deps())).api.login.$post({ json: { siteIds: ["example-sso", "nope"] } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok("results" in body);
  assert.deepEqual(body.results.map((r) => r.ok), [true, false]);
});

test("ログインの依頼の形が違えば 400", async () => {
  const app = createApp(deps());
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ siteIds: [] }),
  });
  assert.equal(res.status, 400);
});
