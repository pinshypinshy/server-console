import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { Screenshotter } from "../src/server/screenshot.ts";

test("撮った画像を返し、続けての撮影は間をあけるまで断る", async () => {
  let now = 0;
  let calls = 0;
  const s = new Screenshotter(async (out) => {
    calls += 1;
    await writeFile(out, Buffer.from([1, 2, 3]));
  }, 2000, () => now);
  const a = await s.take();
  assert.ok(a.ok);
  assert.deepEqual([...a.image], [1, 2, 3]);
  now = 1000;
  const b = await s.take();
  assert.equal(!b.ok && b.status, 429);
  now = 2500;
  assert.ok((await s.take()).ok);
  assert.equal(calls, 2);
});

test("撮れなかったときは、理由の詳細を画面に返さない", async () => {
  const s = new Screenshotter(async () => {
    throw new Error("/var/folders/xx/secret-path failed");
  }, 0);
  const orig = console.error;
  console.error = () => {};
  try {
    const r = await s.take();
    assert.equal(!r.ok && r.status, 500);
    assert.equal(!r.ok && r.message.includes("/var/folders"), false);
  } finally {
    console.error = orig;
  }
});
