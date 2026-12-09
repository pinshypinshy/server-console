import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { notificationFixtures, putInInbox } from "./helpers/fixtures.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteProcessed, drainInbox, ensureDirs, listProcessed, watchInbox, type InboxDirs, type InboxEvent } from "../src/server/inbox.ts";

async function setup(): Promise<InboxDirs> {
  const root = await mkdtemp(join(tmpdir(), "server-console-test-"));
  const dirs = { inboxDir: join(root, "inbox"), processedDir: join(root, "processed"), rejectedDir: join(root, "rejected") };
  await ensureDirs(dirs);
  return dirs;
}

test("正しい通知は processed/ へ、誤った通知は rejected/ へ移し、.json 以外は触らない", async () => {
  const dirs = await setup();
  await putInInbox(dirs.inboxDir, await notificationFixtures());
  await writeFile(join(dirs.inboxDir, "broken.json"), "{");
  await writeFile(
    join(dirs.inboxDir, "wrong-name.json"),
    JSON.stringify({
      schemaVersion: 1, id: "11111111-1111-4111-8111-111111111111", source: "agent-cron",
      kind: "job_failed", severity: "error", title: "t", body: "", createdAt: "2026-01-15T10:00:00+09:00",
    }),
  );
  await writeFile(join(dirs.inboxDir, ".tmp-abc"), "書きかけ");

  const events = await drainInbox(dirs);
  assert.equal(events.filter((e) => e.kind === "accepted").length, 8);
  assert.deepEqual(events.filter((e) => e.kind === "rejected").map((e) => e.file).sort(), ["broken.json", "wrong-name.json"]);
  assert.deepEqual(await readdir(dirs.inboxDir), [".tmp-abc"]);
  assert.equal((await readdir(dirs.processedDir)).length, 8);

  // 2回目は何も起きない（同じ通知を二度送らない）
  assert.deepEqual(await drainInbox(dirs), []);
});

test("履歴は新しい順で、件数を絞れる", async () => {
  const dirs = await setup();
  await putInInbox(dirs.inboxDir, await notificationFixtures());
  await drainInbox(dirs);
  const items = await listProcessed(dirs, 3);
  assert.equal(items.length, 3);
  const times = items.map((n) => Date.parse(n.createdAt));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
});

test("監視中に置かれた通知を拾う", async () => {
  const dirs = await setup();
  const got: InboxEvent[] = [];
  const done = new Promise<void>((resolve) => {
    const w = watchInbox(
      dirs,
      (events) => {
        got.push(...events);
        if (got.length >= 1) {
          w.close();
          resolve();
        }
      },
      (e) => assert.fail(String(e)),
      200,
    );
  });
  await putInInbox(dirs.inboxDir, ["fixtures/agent-cron/notifications/job_succeeded.json"]);
  await done;
  assert.equal(got[0]?.kind, "accepted");
});

test("処理済みの通知を id で消せ、ないものは数えず、uuid でない id は受け付けない", async () => {
  const dirs = await setup();
  await putInInbox(dirs.inboxDir, await notificationFixtures());
  await drainInbox(dirs);
  const [a, b] = await listProcessed(dirs, 2);
  const missing = "22222222-2222-4222-8222-222222222222";
  assert.equal(await deleteProcessed(dirs, [a!.id, b!.id, missing]), 2);
  assert.equal((await listProcessed(dirs, 100)).length, 6);
  await assert.rejects(deleteProcessed(dirs, ["../inbox/x"]));
});
