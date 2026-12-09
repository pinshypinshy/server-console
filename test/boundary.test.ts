import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { notificationSchema, parseBoundaryJson, statusFileSchema } from "../src/shared/boundary.ts";

const statusFixture = await readFile("fixtures/status/status.json", "utf8");

test("サンプルの status.json は検証に通り、6つの状態がそろっている", () => {
  const r = parseBoundaryJson(statusFixture, statusFileSchema);
  assert.ok(r.ok);
  assert.deepEqual(
    new Set(r.value.sites.map((s) => s.state)),
    new Set(["logged_in", "logged_out", "logging_in", "failed", "needs_human", "unknown"]),
  );
});

test("サンプルの通知はすべて検証に通る", async () => {
  const names = await readdir("fixtures/inbox");
  assert.equal(names.length, 8);
  for (const name of names) {
    const r = parseBoundaryJson(await readFile(`fixtures/inbox/${name}`, "utf8"), notificationSchema);
    assert.ok(r.ok, name);
  }
});

function mutateStatus(f: (j: any) => void): string {
  const j = JSON.parse(statusFixture);
  f(j);
  return JSON.stringify(j);
}

test("知らない schemaVersion は unsupported_version になる", () => {
  const r = parseBoundaryJson(mutateStatus((j) => (j.schemaVersion = 2)), statusFileSchema);
  assert.equal(!r.ok && r.error.kind, "unsupported_version");
});

test("schemaVersion がないと unsupported_version になる", () => {
  const r = parseBoundaryJson(mutateStatus((j) => delete j.schemaVersion), statusFileSchema);
  assert.equal(!r.ok && r.error.kind, "unsupported_version");
});

test("壊れたJSONは invalid_json になる", () => {
  const r = parseBoundaryJson("{", statusFileSchema);
  assert.equal(!r.ok && r.error.kind, "invalid_json");
});

const shapeCases: [string, (j: any) => void][] = [
  ["知らないキー（綴りの誤りを見逃さない）", (j) => (j.sites[0].display_name = "x")],
  ["サイトIDに大文字", (j) => (j.sites[0].id = "Example")],
  ["サイトIDに記号", (j) => (j.sites[0].id = "a.b")],
  ["知らない状態", (j) => (j.sites[0].state = "ok")],
  ["時差のない時刻", (j) => (j.sites[0].lastCheckedAt = "2026-01-15T09:12:30")],
  ["同じIDが2つ", (j) => (j.sites[1].id = j.sites[0].id)],
];
for (const [name, f] of shapeCases) {
  test(`形の誤り：${name}`, () => {
    const r = parseBoundaryJson(mutateStatus(f), statusFileSchema);
    assert.equal(!r.ok && r.error.kind, "invalid_shape");
  });
}

test("送り元に合わない種類の通知は弾く", async () => {
  const j = JSON.parse(await readFile("fixtures/inbox/0b6f3c1e-0d55-4b8e-9a5c-1f0a2b3c4d01.json", "utf8"));
  j.kind = "job_failed"; // session-manager は job_failed を送らない
  const r = parseBoundaryJson(JSON.stringify(j), notificationSchema);
  assert.equal(!r.ok && r.error.kind, "invalid_shape");
});
