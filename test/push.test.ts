import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PushService, isKnownPushEndpoint, payloadFromNotification, type Sender } from "../src/server/push.ts";

const SUBJECT = "https://example-host.tail0000.ts.net";
const keys = { p256dh: "p", auth: "a" };

async function file() {
  return join(await mkdtemp(join(tmpdir(), "sc-push-")), "push.json");
}

test("送り先は既知のプッシュサービスの https だけ", () => {
  for (const ok of [
    "https://web.push.apple.com/abc",
    "https://api.push.apple.com/abc",
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ]) {
    assert.ok(isKnownPushEndpoint(ok), ok);
  }
  for (const bad of [
    "http://web.push.apple.com/abc",
    "https://push.apple.com.evil.example/abc",
    "https://evilpush.apple.com.example/abc",
    "https://127.0.0.1/abc",
    "https://web.push.apple.com:8443/abc",
    "https://localhost/abc",
    "not a url",
  ]) {
    assert.equal(isKnownPushEndpoint(bad), false, bad);
  }
});

test("VAPID の鍵は初回に作って保存し、次からは同じものを使う。ファイルは本人だけが読み書きできる", async () => {
  const f = await file();
  const a = await PushService.open(f, SUBJECT);
  const b = await PushService.open(f, SUBJECT);
  assert.equal(a.publicKey, b.publicKey);
  assert.ok(a.publicKey.length > 40);
  assert.equal((await stat(f)).mode & 0o777, 0o600);
});

test("知らないプッシュサービスは購読できない", async () => {
  const p = await PushService.open(await file(), SUBJECT);
  await assert.rejects(p.subscribe({ endpoint: "https://evil.example/x", keys }, new Date()));
  assert.equal(p.subscriptionCount(), 0);
});

test("全端末に送り、解除済み（404・410）は購読から消し、ほかの失敗は残して報告する", async () => {
  const sent: { endpoint: string; payload: string; subject: string }[] = [];
  const sender: Sender = async (sub, payload, vapid) => {
    sent.push({ endpoint: sub.endpoint, payload, subject: vapid.subject });
    if (sub.endpoint.endsWith("/gone")) return { statusCode: 410 };
    if (sub.endpoint.endsWith("/busy")) return { statusCode: 503 };
    if (sub.endpoint.endsWith("/boom")) throw new Error("network");
    return { statusCode: 201 };
  };
  const f = await file();
  const p = await PushService.open(f, SUBJECT, sender);
  for (const tail of ["ok", "gone", "busy", "boom"]) {
    await p.subscribe({ endpoint: `https://web.push.apple.com/${tail}`, keys }, new Date());
  }
  // 同じ端末を2回購読しても1件
  await p.subscribe({ endpoint: "https://web.push.apple.com/ok", keys }, new Date());
  assert.equal(p.subscriptionCount(), 4);

  const summary = await p.sendAll(payloadFromNotification({ id: "n1", title: "t", body: "b" }));
  assert.equal(summary.sent, 1);
  assert.equal(summary.removed, 1);
  assert.deepEqual(summary.failed.map((x) => x.reason).sort(), ["HTTP 503", "network"]);
  assert.equal(p.subscriptionCount(), 3);
  assert.deepEqual(JSON.parse(sent[0]!.payload), { title: "t", body: "b", tag: "n1", url: "/#notifications" });
  assert.equal(sent[0]!.subject, SUBJECT);

  // 消したことは保存されている
  assert.equal((await PushService.open(f, SUBJECT, sender)).subscriptionCount(), 3);
});

test("購読の解除", async () => {
  const p = await PushService.open(await file(), SUBJECT, async () => ({ statusCode: 201 }));
  await p.subscribe({ endpoint: "https://web.push.apple.com/x", keys }, new Date());
  await p.unsubscribe("https://web.push.apple.com/x");
  assert.equal(p.subscriptionCount(), 0);
});
