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
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { DownloadRoot } from "./config.ts";
import { contentDisposition, fileForDownload, listDir } from "./files.ts";
import type { ScreenshotResult } from "./screenshot.ts";
import type { LlmGateway } from "./llm.ts";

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
  deleteNotifications: (ids: readonly string[]) => Promise<number>;
  push: Pick<PushService, "publicKey" | "subscriptionCount" | "subscribe" | "unsubscribe" | "sendAll">;
  screenshot: { take: () => Promise<ScreenshotResult> };
  /** 公開するフォルダ。空なら何も公開しない。設定を書き換えたら反映されるよう、使うたびに聞く。 */
  downloadRoots: () => Promise<readonly DownloadRoot[]>;
  /** llm-gateway の管理の窓口。設定（llmGateway）がなければ null で、LLM の経路は 503 を返す。 */
  llm: Pick<LlmGateway, "overview" | "issue" | "revoke" | "setLimits" | "setExpiry"> | null;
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

const fileQuery = z.strictObject({ root: z.string(), path: z.string().default("") });

function filesRoutes(deps: AppDeps) {
  const findRoot = async (id: string) => (await deps.downloadRoots()).find((r) => r.id === id);
  return new Hono()
    .get("/roots", async (c) =>
      // 実際のパスは画面に出さない
      c.json({ roots: (await deps.downloadRoots()).map((r) => ({ id: r.id, name: r.name })) }, 200),
    )
    .get("/list", validator("query", (v, c) => {
      const r = fileQuery.safeParse(v);
      return r.success ? r.data : c.json({ error: "root と path を指定する" }, 400);
    }), async (c) => {
      const q = c.req.valid("query");
      const root = await findRoot(q.root);
      if (!root) return c.json({ error: "見つからない" }, 404);
      const r = await listDir(root, q.path);
      if (!r.ok) return c.json({ error: r.error.message }, r.error.status);
      return c.json({ entries: r.value }, 200);
    })
    .get("/download", validator("query", (v, c) => {
      const r = fileQuery.safeParse(v);
      return r.success ? r.data : c.json({ error: "root と path を指定する" }, 400);
    }), async (c) => {
      const q = c.req.valid("query");
      const root = await findRoot(q.root);
      if (!root) return c.json({ error: "見つからない" }, 404);
      const r = await fileForDownload(root, q.path);
      if (!r.ok) return c.json({ error: r.error.message }, r.error.status);
      const stream = Readable.toWeb(createReadStream(r.value.path)) as ReadableStream<Uint8Array>;
      return c.body(stream, 200, {
        "content-type": "application/octet-stream",
        "content-length": String(r.value.size),
        "content-disposition": contentDisposition(r.value.name),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
    });
}

const llmLimit = z.number().min(0).nullable().optional();
// 期限は日時で受ける（期間からの計算は画面でする）。正しい日時か・先の日時かは llm-gateway が確かめる
const llmExpires = z.iso.datetime({ offset: true }).nullable();
const llmIssueBody = z.strictObject({ name: z.string(), webSearch: z.boolean(), expires: llmExpires });
const llmLimitsBody = z.strictObject({ fiveHourUsd: llmLimit, weeklyUsd: llmLimit });
const llmExpiryBody = z.strictObject({ expires: llmExpires });

function llmRoutes(deps: AppDeps) {
  const notConfigured = { error: "llm-gateway の設定がない（設定の llmGateway）" };
  return new Hono()
    .get("/", async (c) => {
      if (!deps.llm) return c.json(notConfigured, 503);
      const r = await deps.llm.overview();
      return r.ok ? c.json(r.value, 200) : c.json({ error: r.message }, r.status);
    })
    .post("/keys", jsonBody(llmIssueBody), async (c) => {
      if (!deps.llm) return c.json(notConfigured, 503);
      const { name, webSearch, expires } = c.req.valid("json");
      const r = await deps.llm.issue(name, webSearch, expires);
      // 発行したキーそのものが入るので、どこにも保存させない
      c.header("cache-control", "no-store");
      return r.ok ? c.json(r.value, 200) : c.json({ error: r.message }, r.status);
    })
    .delete("/keys/:name", async (c) => {
      if (!deps.llm) return c.json(notConfigured, 503);
      const r = await deps.llm.revoke(c.req.param("name"));
      return r.ok ? c.json(r.value, 200) : c.json({ error: r.message }, r.status);
    })
    .put("/keys/:name/limits", jsonBody(llmLimitsBody), async (c) => {
      if (!deps.llm) return c.json(notConfigured, 503);
      const body = c.req.valid("json");
      const r = await deps.llm.setLimits(c.req.param("name"), {
        ...(body.fiveHourUsd === undefined ? {} : { fiveHourUsd: body.fiveHourUsd }),
        ...(body.weeklyUsd === undefined ? {} : { weeklyUsd: body.weeklyUsd }),
      });
      return r.ok ? c.json(r.value, 200) : c.json({ error: r.message }, r.status);
    })
    .put("/keys/:name/expiry", jsonBody(llmExpiryBody), async (c) => {
      if (!deps.llm) return c.json(notConfigured, 503);
      const r = await deps.llm.setExpiry(c.req.param("name"), c.req.valid("json").expires);
      return r.ok ? c.json(r.value, 200) : c.json({ error: r.message }, r.status);
    });
}

const deleteNotificationsBody = z.strictObject({ ids: z.array(z.uuid()).min(1).max(100) });

function apiRoutes(deps: AppDeps) {
  return new Hono()
    .route("/push", pushRoutes(deps))
    .route("/files", filesRoutes(deps))
    .route("/llm", llmRoutes(deps))
    .get("/screenshot", async (c) => {
      const r = await deps.screenshot.take();
      if (!r.ok) return c.json({ error: r.message }, r.status);
      return c.body(new Uint8Array(r.image), 200, { "content-type": "image/jpeg", "cache-control": "no-store" });
    })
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
    })
    .post(
      "/notifications/delete",
      validator("json", (v, c) => {
        const r = deleteNotificationsBody.safeParse(v);
        return r.success ? r.data : c.json({ error: "ids は uuid の配列（1〜100件）" }, 400);
      }),
      async (c) => {
        const deleted = await deps.deleteNotifications(c.req.valid("json").ids);
        return c.json({ deleted }, 200);
      },
    );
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
