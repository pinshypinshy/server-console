import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { revalidateStatic } from "../src/server/static-cache.ts";

test("静的なファイルには no-cache を付け、すでに指定のある応答は変えない", async () => {
  const app = new Hono()
    .get("/api/image", (c) => c.body("x", 200, { "cache-control": "no-store" }))
    .use("/*", revalidateStatic)
    .get("/main.js", (c) => c.body("console.log(1)", 200, { "last-modified": new Date(0).toUTCString() }));
  assert.equal((await app.request("/main.js")).headers.get("cache-control"), "no-cache");
  assert.equal((await app.request("/api/image")).headers.get("cache-control"), "no-store");
});
