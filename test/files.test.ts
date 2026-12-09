import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentDisposition, fileForDownload, listDir, parseRelPath } from "../src/server/files.ts";

async function setup() {
  const base = await mkdtemp(join(tmpdir(), "sc-files-"));
  const rootPath = join(base, "public");
  const outside = join(base, "secret");
  await mkdir(join(rootPath, "sub"), { recursive: true });
  await mkdir(outside);
  await writeFile(join(rootPath, "a.txt"), "hello");
  await writeFile(join(rootPath, "録画.mp4"), "video");
  await writeFile(join(rootPath, ".hidden"), "x");
  await writeFile(join(rootPath, "sub", "b.txt"), "b");
  await writeFile(join(outside, "key.txt"), "secret");
  await symlink(join(outside, "key.txt"), join(rootPath, "link-out.txt"));
  await symlink(outside, join(rootPath, "dir-out"));
  await symlink(join(rootPath, "sub", "b.txt"), join(rootPath, "link-in.txt"));
  return { root: { id: "pub", name: "公開", path: rootPath }, outside };
}

test("相対パスの検査：..・絶対パス・隠しファイル・空の要素を弾く", () => {
  assert.deepEqual(parseRelPath(""), []);
  assert.deepEqual(parseRelPath("sub/b.txt"), ["sub", "b.txt"]);
  for (const bad of ["..", "../x", "sub/../..", "/etc/passwd", ".hidden", "sub//b.txt", "sub/", "a\0b", "a\\b", "./a.txt"]) {
    assert.equal(parseRelPath(bad), null, bad);
  }
});

test("一覧：フォルダが先、隠しファイルと外を指すリンクは出さない", async () => {
  const { root } = await setup();
  const r = await listDir(root, "");
  assert.ok(r.ok);
  assert.deepEqual(
    r.value.map((e) => `${e.kind}:${e.name}`),
    ["dir:sub", "file:a.txt", "file:link-in.txt", "file:録画.mp4"],
  );
  assert.equal(r.value.find((e) => e.name === "a.txt")?.size, 5);
});

test("外を指すリンクや .. ではダウンロードも一覧もできない", async () => {
  const { root } = await setup();
  for (const rel of ["link-out.txt", "dir-out/key.txt", "../secret/key.txt"]) {
    const r = await fileForDownload(root, rel);
    assert.equal(r.ok, false, rel);
  }
  const l = await listDir(root, "dir-out");
  assert.equal(l.ok, false);
});

test("中のファイルはダウンロードでき、フォルダはダウンロードできない", async () => {
  const { root } = await setup();
  const r = await fileForDownload(root, "sub/b.txt");
  assert.ok(r.ok);
  assert.equal(r.value.name, "b.txt");
  assert.equal(r.value.size, 1);
  const d = await fileForDownload(root, "sub");
  assert.equal(!d.ok && d.error.status, 400);
  const missing = await fileForDownload(root, "nope.txt");
  assert.equal(!missing.ok && missing.error.status, 404);
});

test("ダウンロードのファイル名は日本語も残し、ヘッダーを壊す文字を含めない", () => {
  const h = contentDisposition('録画 "1".mp4');
  assert.equal(h, `attachment; filename="__ _1_.mp4"; filename*=UTF-8''${encodeURIComponent('録画 "1".mp4')}`);
  assert.equal(/[\r\n]/.test(contentDisposition("a\r\nb")), false);
});

test("設定ファイルを書き換えると公開するフォルダが変わり、正しくない書き換えなら前の値を使い続ける", async () => {
  const { DownloadRootsSource, loadAppConfig } = await import("../src/server/config.ts");
  const { utimes } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "sc-cfg-"));
  const f = join(dir, "config.json");
  const base = { rpId: "example-host.tail0000.ts.net", origin: "https://example-host.tail0000.ts.net" };
  const write = async (obj: unknown, t: number) => {
    await writeFile(f, typeof obj === "string" ? obj : JSON.stringify(obj));
    await utimes(f, t, t);
  };
  await write({ ...base, downloadRoots: [{ id: "a", name: "A", path: "/a" }] }, 1000);
  const first = await loadAppConfig(f);
  assert.ok(first.ok);
  const { stat: st } = await import("node:fs/promises");
  const src = new DownloadRootsSource(f, first.value.downloadRoots, (await st(f)).mtimeMs);
  const log = console.log, err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    assert.deepEqual((await src.get()).map((r) => r.id), ["a"]);
    await write({ ...base, downloadRoots: [{ id: "a", name: "A", path: "/a" }, { id: "b", name: "B", path: "/b" }] }, 2000);
    assert.deepEqual((await src.get()).map((r) => r.id), ["a", "b"]);
    await write("{ 書きかけ", 3000);
    assert.deepEqual((await src.get()).map((r) => r.id), ["a", "b"]);
    await write({ ...base, downloadRoots: [{ id: "a", name: "A", path: "relative" }] }, 4000);
    assert.deepEqual((await src.get()).map((r) => r.id), ["a", "b"]);
  } finally {
    console.log = log;
    console.error = err;
  }
});
