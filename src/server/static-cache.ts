// 画面の静的なファイルに付けるキャッシュの指定。
// serveStatic（@hono/node-server）は Last-Modified だけを付け、Cache-Control を付けない。
// Cache-Control がないと、ブラウザは自分の判断でしばらく古いファイルを使い回してよい（HTTP のヒューリスティックな鮮度）ので、
// 画面をビルドし直しても反映されないことがあった。no-cache にして、毎回変わったかを確かめさせる（変わっていなければ 304 で済む）。
import type { MiddlewareHandler } from "hono";

export const revalidateStatic: MiddlewareHandler = async (c, next) => {
  await next();
  if (!c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "no-cache");
};
