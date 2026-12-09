import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlist, LABEL } from "../scripts/launchagent.ts";

const input = { nodePath: "/opt/node/bin/node", repoDir: "/srv/server-console", logDir: "/var/log/server-console" };

test("plist はラベル・起動するファイル・ログの場所を絶対パスで持つ", () => {
  const p = buildPlist(input);
  assert.equal(LABEL, "com.yuki.server-console");
  assert.match(p, /<string>com\.yuki\.server-console<\/string>/);
  // node は起動用アプリを通して動かす（画面収録の許可を node に持たせない）
  assert.match(
    p,
    /<array>\s*<string>\/srv\/server-console\/build\/ServerConsoleLauncher\.app\/Contents\/MacOS\/ServerConsoleLauncher<\/string>\s*<string>\/opt\/node\/bin\/node<\/string>\s*<string>\/srv\/server-console\/src\/server\/main\.ts<\/string>/,
  );
  assert.match(p, /<key>StandardOutPath<\/key>\s*<string>\/var\/log\/server-console\/server\.log<\/string>/);
  assert.match(p, /<key>KeepAlive<\/key>\s*<true\/>/);
});

test("~ や相対パスは launchd が展開しないので弾く", () => {
  assert.throws(() => buildPlist({ ...input, logDir: "~/Library/Logs/server-console" }));
  assert.throws(() => buildPlist({ ...input, repoDir: "server-console" }));
});
