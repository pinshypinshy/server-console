import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, type AuthSetup } from "./app.ts";
import { defaultPaths, LISTEN_HOST, LISTEN_PORT } from "./paths.ts";
import { readStatus } from "./status.ts";
import { kickstartSites, realLaunchctl } from "./login.ts";
import { ensureDirs, listProcessed, deleteProcessed, watchInbox } from "./inbox.ts";
import { loadAppConfig } from "./config.ts";
import { CredentialStore } from "./auth/store.ts";
import { AuthService } from "./auth/service.ts";
import { PushService, payloadFromNotification, type SendSummary } from "./push.ts";
import { Screenshotter, realCapture, realWake } from "./screenshot.ts";
import { DownloadRootsSource } from "./config.ts";
import { stat } from "node:fs/promises";
import { revalidateStatic } from "./static-cache.ts";
import { LlmGateway, socketTransport } from "./llm.ts";

const paths = defaultPaths();
await ensureDirs(paths);

type Push = Parameters<typeof createApp>[0]["push"];

// 認証が無効なら購読もできないので、送るものがない。
const noPush: Push = {
  publicKey: "",
  subscriptionCount: () => 0,
  subscribe: async () => {
    throw new Error("認証が無効");
  },
  unsubscribe: async () => {},
  sendAll: async (): Promise<SendSummary> => ({ sent: 0, removed: 0, failed: [] }),
};

// 認証の設定がなければ、API と認証の経路を 503 にして起動する（画面の配信と通知の受け取りは動く）。
const configFile = join(paths.configDir, "config.json");

async function setupAuth(): Promise<{ auth: AuthSetup; push: Push; downloadRoots: DownloadRootsSource | null; llm: LlmGateway | null }> {
  const config = await loadAppConfig(configFile);
  if (!config.ok) {
    console.warn(`[auth] 無効：${config.message}`);
    return { auth: { kind: "disabled", reason: config.message }, push: noPush, downloadRoots: null, llm: null };
  }
  const store = await CredentialStore.open(join(paths.stateDir, "credentials.json"));
  const service = new AuthService({ rpId: config.value.rpId, origin: config.value.origin, store });
  const code = service.issueBootstrapCode();
  if (code !== null) {
    console.log(`[auth] パスキーが未登録。最初の1つを登録するコード（15分・1回だけ有効）：${code}`);
  }
  const push = await PushService.open(join(paths.stateDir, "push.json"), config.value.origin);
  return {
    auth: { kind: "enabled", service, origin: config.value.origin, allowedTailscaleLogins: config.value.allowedTailscaleLogins },
    push,
    downloadRoots: new DownloadRootsSource(configFile, config.value.downloadRoots, (await stat(configFile)).mtimeMs),
    llm: config.value.llmGateway ? new LlmGateway(socketTransport(config.value.llmGateway.socket)) : null,
  };
}

const { auth, push, downloadRoots, llm } = await setupAuth();

const app = createApp({
  auth,
  push,
  downloadRoots: async () => (downloadRoots ? downloadRoots.get() : []),
  screenshot: new Screenshotter(realWake, realCapture),
  llm,
  readStatus: () => readStatus(paths.statusFile),
  kickstart: (ids, known) => kickstartSites(ids, known, process.getuid!(), realLaunchctl),
  listNotifications: (limit) => listProcessed(paths, limit),
  deleteNotifications: (ids) => deleteProcessed(paths, ids),
});
// 起動したフォルダに依らないよう、このファイルからの位置で決める（launchd から起動するため）。
app.use("/*", revalidateStatic);
app.use("/*", serveStatic({ root: fileURLToPath(new URL("../../dist/web/", import.meta.url)) }));

watchInbox(
  paths,
  async (events) => {
    for (const e of events) {
      if (e.kind === "rejected") {
        console.warn(`[inbox] rejected ${e.file}: ${e.reason}`);
        continue;
      }
      const n = e.notification;
      const r = await push.sendAll(payloadFromNotification(n));
      console.log(
        `[inbox] ${n.source}/${n.kind}: sent=${r.sent} removed=${r.removed} failed=${r.failed.map((f) => `${f.endpointHost}(${f.reason})`).join(",") || 0}`,
      );
    }
  },
  (e) => console.error("[inbox]", e),
);

// 127.0.0.1 だけで待ち受ける。外からは Tailscale Serve の中継だけが届く。
serve({ fetch: app.fetch, hostname: LISTEN_HOST, port: LISTEN_PORT }, (info) => {
  console.log(`listening on http://${info.address}:${info.port}`);
});
