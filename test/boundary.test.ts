import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { notificationSchema, parseBoundaryJson, siteStateSchema, statusFileSchema } from "../src/shared/boundary.ts";
import { STATUS_FIXTURE, notificationFixtures } from "./helpers/fixtures.ts";

const statusFixture = await readFile(STATUS_FIXTURE, "utf8");

test("書く側のサンプルの status.json は検証に通る", () => {
  assert.ok(parseBoundaryJson(statusFixture, statusFileSchema).ok);
});

// サンプルにない状態もあるので、状態の値はサンプルを書き換えて全部確かめる
for (const state of siteStateSchema.options) {
  test(`状態 ${state} は受け付ける`, () => {
    assert.ok(parseBoundaryJson(mutateStatus((j) => (j.sites[0].state = state)), statusFileSchema).ok);
  });
}

test("サンプルの通知はすべて検証に通り、ファイル名は種類と同じ", async () => {
  const files = await notificationFixtures();
  assert.equal(files.length, 8);
  for (const f of files) {
    const r = parseBoundaryJson(await readFile(f, "utf8"), notificationSchema);
    assert.ok(r.ok, f);
    assert.equal(f.split("/").at(-1), `${r.value.kind}.json`);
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
  const j = JSON.parse(await readFile("fixtures/session-manager/notifications/login_failed.json", "utf8"));
  j.kind = "job_failed"; // session-manager は job_failed を送らない
  const r = parseBoundaryJson(JSON.stringify(j), notificationSchema);
  assert.equal(!r.ok && r.error.kind, "invalid_shape");
});
