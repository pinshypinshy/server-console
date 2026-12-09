// 経路の組み立て。画面は hc<AppType> でこの型をそのまま使うので、経路や応答の形を変えると画面側のコンパイルが失敗する。
import { Hono, type MiddlewareHandler } from "hono";
import { csrf } from "hono/csrf";
import { validator } from "hono/validator";
import { z } from "zod";
import type { BoundaryNotification, Site } from "../shared/boundary.ts";
import type { StatusReadResult } from "./status.ts";
import type { KickstartResult } from "./login.ts";
import type { AuthService } from "./auth/service.ts";
import { authRoutes, requireSession, tailscaleGate } from "./auth/routes.ts";
import { pushSubscriptionSchema, type PushService } from "./push.ts";

/**
 * 認証は必ず渡す。設定がないときは disabled を渡し、API と認証の経路はすべて 503 になる。
 * 「認証なしで API を開く」という選択肢を型として用意しない。
 */
export type AuthSetup =
  | { kind: "enabled"; service: AuthService; origin: string; allowedTailscaleLogins: readonly string[] | undefined }
  | { kind: "disabled"; reason: string };

export type AppDeps = {
  auth: AuthSetup;
  readStatus: () => Promise<StatusReadResult>;
  kickstart: (siteIds: readonly string[], known: ReadonlySet<string>) => Promise<KickstartResult[]>;
  listNotifications: (limit: number) => Promise<BoundaryNotification[]>;
  push: Pick<PushService, "publicKey" | "subscriptionCount" | "subscribe" | "unsubscribe" | "sendAll">;
  now?: () => Date;
};

const loginRequestSchema = z.strictObject({
  siteIds: z.array(z.string()).min(1).max(50),
});

export type SitesResponse =
  | { ok: true; sites: Site[] }
  | { ok: false; error: { kind: string; message: string } };

function jsonBody<T extends z.ZodType>(schema: T) {
  return validator("json", (value, c) => {
    const r = schema.safeParse(value);
    if (!r.success) return c.json({ error: z.prettifyError(r.error) }, 400);
    return r.data as z.infer<T>;
  });
}

function pushRoutes(deps: AppDeps) {
  const now = deps.now ?? (() => new Date());
  return new Hono()
    .get("/key", (c) => c.json({ publicKey: deps.push.publicKey, subscriptions: deps.push.subscriptionCount() }, 200))
    .post("/subscribe", jsonBody(z.strictObject({ subscription: pushSubscriptionSchema })), async (c) => {
      try {
        await deps.push.subscribe(c.req.valid("json").subscription, now());
      } catch (e) {
        return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
      return c.json({ ok: true as const }, 200);
    })
    .post("/unsubscribe", jsonBody(z.strictObject({ endpoint: z.string() })), async (c) => {
      await deps.push.unsubscribe(c.req.valid("json").endpoint);
      return c.json({ ok: true as const }, 200);
    })
    .post("/test", async (c) => {
      const summary = await deps.push.sendAll({
        title: "テスト通知",
        body: "server-console からのテストです",
        tag: `test-${now().getTime()}`,
        url: "/",
      });
      return c.json({ summary }, 200);
    });
}

function apiRoutes(deps: AppDeps) {
  return new Hono()
    .route("/push", pushRoutes(deps))
    .get("/sites", async (c) => {
      const r = await deps.readStatus();
      const body: SitesResponse = r.ok ? { ok: true, sites: r.value.sites } : { ok: false, error: r.error };
      return c.json(body, 200);
    })
    .post(
      "/login",
      validator("json", (value, c) => {
        const r = loginRequestSchema.safeParse(value);
        if (!r.success) return c.json({ error: z.prettifyError(r.error) }, 400);
        return r.data;
      }),
      async (c) => {
        const { siteIds } = c.req.valid("json");
        const status = await deps.readStatus();
        if (!status.ok) {
          return c.json({ error: `ログイン状態を読めない: ${status.error.message}` }, 503);
        }
        const known = new Set(status.value.sites.map((s) => s.id));
        const results = await deps.kickstart(siteIds, known);
        return c.json({ results }, 200);
      },
    )
    .get("/notifications", async (c) => {
      const notifications = await deps.listNotifications(100);
      return c.json({ notifications }, 200);
    });
}

export function createApp(deps: AppDeps) {
  const a = deps.auth;
  const gates: MiddlewareHandler[] =
    a.kind === "enabled"
      ? [
          tailscaleGate(a.allowedTailscaleLogins),
          // フォーム送信によるCSRFを、Origin と Sec-Fetch-Site で弾く（cookie の SameSite=Strict と二重に守る）。
          csrf({ origin: a.origin, secFetchSite: "same-origin" }),
        ]
      : [];
  // 理由（ファイルの場所など）は画面に出さず、サーバーのログにだけ出す。
  const notReady: MiddlewareHandler = async (c) => c.json({ error: "認証の設定がない（サーバーのログを参照）" }, 503);

  const api = new Hono().use("*", a.kind === "enabled" ? requireSession(a.service) : notReady);
  // disabled のときは、すべてに 503 を返すだけの経路を置く。型は enabled と同じにして、画面の型が設定の有無で変わらないようにする
  // （実行時に存在しない経路の型が見えるだけで、呼べば 503 が返る）。
  const auth: ReturnType<typeof authRoutes> =
    a.kind === "enabled" ? authRoutes(a.service) : (new Hono().all("*", notReady) as unknown as ReturnType<typeof authRoutes>);

  const app = new Hono();
  for (const g of gates) app.use("*", g);
  return app.route("/auth", auth).route("/api", api.route("/", apiRoutes(deps)));
}

export type AppType = ReturnType<typeof createApp>;
