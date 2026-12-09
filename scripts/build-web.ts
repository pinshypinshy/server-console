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
