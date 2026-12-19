// 画面をビルドして dist/web に置く。型の検査は tsc（npm run typecheck）が受け持ち、esbuild は変換と束ねるだけ。
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

await rm("dist/web", { recursive: true, force: true });
await cp("src/web/public", "dist/web", { recursive: true });
await build({
  entryPoints: ["src/web/main.tsx"],
  outfile: "dist/web/main.js",
  bundle: true,
  format: "esm",
  target: "safari16.4",
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: true,
  sourcemap: true,
});
// Service Worker は画面と別のファイルにする（登録する範囲がサイト全体になるよう、最上位に置く）。
await build({
  entryPoints: ["src/web/sw.ts"],
  outfile: "dist/web/sw.js",
  bundle: true,
  // 古典的なスクリプトとして登録する（module の Service Worker に頼らない）。
  format: "iife",
  target: "safari16.4",
  minify: true,
});

// 画面から読み込むファイルの URL に、中身のハッシュを付ける（/main.js?v=…）。
// URL が変わるので、ブラウザは前に保存した古いファイルを使えず、ビルドし直した画面が必ず反映される。
// 静的なファイルの no-cache（src/server/static-cache.ts）は、これから取りに行く分にしか効かないため、両方で守る。
{
  const { createHash } = await import("node:crypto");
  const { readFile, writeFile } = await import("node:fs/promises");
  let html = await readFile("dist/web/index.html", "utf8");
  for (const asset of ["/style.css", "/main.js"]) {
    const hash = createHash("sha256").update(await readFile(`dist/web${asset}`)).digest("hex").slice(0, 12);
    const attr = asset.endsWith(".css") ? `href="${asset}"` : `src="${asset}"`;
    // 見つからなければビルドを失敗させる（index.html を書き換えたのに、ハッシュが付かないまま気づかないことを防ぐ）
    if (html.split(attr).length !== 2) throw new Error(`index.html に ${attr} がちょうど1つない`);
    html = html.replace(attr, attr.slice(0, -1) + `?v=${hash}"`);
  }
  await writeFile("dist/web/index.html", html);
}
