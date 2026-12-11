import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { DisplayUnavailableError, Screenshotter } from "../src/server/screenshot.ts";

const noWait = async () => {};

async function quietly<T>(f: () => Promise<T>): Promise<T> {
  const orig = console.error;
  console.error = () => {};
  try {
    return await f();
  } finally {
    console.error = orig;
  }
}

test("撮った画像を返し、続けての撮影は間をあけるまで断る", async () => {
  let now = 0;
  let calls = 0;
  const s = new Screenshotter(noWait, async (out) => {
    calls += 1;
    await writeFile(out, Buffer.from([1, 2, 3]));
  }, { minIntervalMs: 2000, now: () => now });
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

test("撮る前にディスプレイを点ける", async () => {
  const order: string[] = [];
  const s = new Screenshotter(
    async () => {
      order.push("wake");
    },
    async (out) => {
      order.push("capture");
      await writeFile(out, Buffer.from([1]));
    },
  );
  assert.ok((await s.take()).ok);
  assert.deepEqual(order, ["wake", "capture"]);
});

test("ディスプレイがまだ点いていなければ、撮れるまで繰り返す", async () => {
  let calls = 0;
  const waits: number[] = [];
  const s = new Screenshotter(noWait, async (out) => {
    calls += 1;
    if (calls < 3) throw new DisplayUnavailableError("could not create image from display 1");
    await writeFile(out, Buffer.from([1]));
  }, { attempts: 5, retryDelayMs: 700, sleep: async (ms) => void waits.push(ms) });
  assert.ok((await s.take()).ok);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [700, 700]);
});

test("決めた回数だけ試しても点かなければ、ディスプレイの問題として返す", async () => {
  let calls = 0;
  const s = new Screenshotter(noWait, async () => {
    calls += 1;
    throw new DisplayUnavailableError("could not create image from display 1");
  }, { attempts: 3, sleep: noWait });
  const r = await quietly(() => s.take());
  assert.equal(calls, 3);
  assert.equal(!r.ok && r.status, 503);
  assert.equal(!r.ok && r.message.includes("ディスプレイ"), true);
});

test("ディスプレイ以外の失敗は繰り返さず、許可の問題とも言わない", async () => {
  let calls = 0;
  const s = new Screenshotter(noWait, async () => {
    calls += 1;
    throw new Error("/var/folders/xx/secret-path failed");
  }, { sleep: noWait });
  const r = await quietly(() => s.take());
  assert.equal(calls, 1);
  assert.equal(!r.ok && r.status, 500);
  assert.equal(!r.ok && r.message.includes("/var/folders"), false);
  assert.equal(!r.ok && r.message.includes("許可"), false);
});

test("ディスプレイを点けられなければ、撮らずに失敗を返す", async () => {
  let calls = 0;
  const s = new Screenshotter(async () => {
    throw new Error("caffeinate failed");
  }, async () => {
    calls += 1;
  });
  const r = await quietly(() => s.take());
  assert.equal(calls, 0);
  assert.equal(!r.ok && r.status, 500);
});
