import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { MiddlewareHandler } from "hono";
import { createApp } from "./app.ts";
import { defaultPaths, LISTEN_HOST, LISTEN_PORT } from "./paths.ts";
import { readStatus } from "./status.ts";
import { kickstartSites, realLaunchctl } from "./login.ts";
import { ensureDirs, listProcessed, watchInbox } from "./inbox.ts";

const paths = defaultPaths();
await ensureDirs(paths);

// パスキーでのログインを作るまでは、API をすべて閉じておく（認証なしで開くことを構造的に起こさない）。
const authNotReady: MiddlewareHandler = async (c) => c.json({ error: "認証が未実装" }, 503);

const app = createApp({
  authenticate: authNotReady,
  readStatus: () => readStatus(paths.statusFile),
  kickstart: (ids, known) => kickstartSites(ids, known, process.getuid!(), realLaunchctl),
  listNotifications: (limit) => listProcessed(paths, limit),
});
app.use("/*", serveStatic({ root: "./dist/web" }));

watchInbox(
  paths,
  (events) => {
    for (const e of events) {
      // プッシュ通知の送信はまだ作っていない。今はログに出すだけ。
      if (e.kind === "accepted") console.log(`[inbox] ${e.notification.source}/${e.notification.kind}: ${e.notification.title}`);
      else console.warn(`[inbox] rejected ${e.file}: ${e.reason}`);
    }
  },
  (e) => console.error("[inbox]", e),
);

// 127.0.0.1 だけで待ち受ける。外からは Tailscale Serve の中継だけが届く。
serve({ fetch: app.fetch, hostname: LISTEN_HOST, port: LISTEN_PORT }, (info) => {
  console.log(`listening on http://${info.address}:${info.port}`);
});
