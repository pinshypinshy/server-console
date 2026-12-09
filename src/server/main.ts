import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { join } from "node:path";
import { createApp, type AuthSetup } from "./app.ts";
import { defaultPaths, LISTEN_HOST, LISTEN_PORT } from "./paths.ts";
import { readStatus } from "./status.ts";
import { kickstartSites, realLaunchctl } from "./login.ts";
import { ensureDirs, listProcessed, watchInbox } from "./inbox.ts";
import { loadAuthConfig } from "./auth/config.ts";
import { CredentialStore } from "./auth/store.ts";
import { AuthService } from "./auth/service.ts";

const paths = defaultPaths();
await ensureDirs(paths);

// 認証の設定がなければ、API と認証の経路を 503 にして起動する（画面の配信と通知の受け取りは動く）。
async function setupAuth(): Promise<AuthSetup> {
  const config = await loadAuthConfig(join(paths.configDir, "config.json"));
  if (!config.ok) {
    console.warn(`[auth] 無効：${config.message}`);
    return { kind: "disabled", reason: config.message };
  }
  const store = await CredentialStore.open(join(paths.stateDir, "credentials.json"));
  const service = new AuthService({ rpId: config.value.rpId, origin: config.value.origin, store });
  const code = service.issueBootstrapCode();
  if (code !== null) {
    console.log(`[auth] パスキーが未登録。最初の1つを登録するコード（15分・1回だけ有効）：${code}`);
  }
  return {
    kind: "enabled",
    service,
    origin: config.value.origin,
    allowedTailscaleLogins: config.value.allowedTailscaleLogins,
  };
}

const app = createApp({
  auth: await setupAuth(),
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
