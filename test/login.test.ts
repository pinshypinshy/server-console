import { test } from "node:test";
import assert from "node:assert/strict";
import { kickstartSites, labelFor } from "../src/server/login.ts";

test("ラベルは session-manager のログイン用の接頭辞だけを作る", () => {
  assert.equal(labelFor("example-sso"), "com.yuki.session-manager.login.example-sso");
  for (const bad of ["", "A", "x/../y", "x.y", "x y", "com.yuki.claude-remote-control"]) {
    assert.throws(() => labelFor(bad), bad);
  }
});

test("選んだサイトを順に kickstart し、登録のないサイトと失敗を結果に残す", async () => {
  const calls: string[][] = [];
  const results = await kickstartSites(
    ["b-site", "unknown-site", "a-site", "BAD"],
    new Set(["a-site", "b-site"]),
    501,
    async (args) => {
      calls.push([...args]);
      if (args[1]?.endsWith(".a-site")) throw new Error("no such service");
    },
  );
  assert.deepEqual(calls, [
    ["kickstart", "gui/501/com.yuki.session-manager.login.b-site"],
    ["kickstart", "gui/501/com.yuki.session-manager.login.a-site"],
  ]);
  assert.deepEqual(results.map((r) => [r.siteId, r.ok]), [
    ["b-site", true],
    ["unknown-site", false],
    ["a-site", false],
    ["BAD", false],
  ]);
});
