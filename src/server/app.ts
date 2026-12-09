// API の経路。画面は hc<AppType> でこの型をそのまま使うので、経路や応答の形を変えると画面側のコンパイルが失敗する。
import { Hono, type MiddlewareHandler } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";
import type { BoundaryNotification, Site } from "../shared/boundary.ts";
import type { StatusReadResult } from "./status.ts";
import type { KickstartResult } from "./login.ts";

export type AppDeps = {
  /** 認証を通ったかを判定する。通らなければ API はすべて 401 を返す。 */
  authenticate: MiddlewareHandler;
  readStatus: () => Promise<StatusReadResult>;
  kickstart: (siteIds: readonly string[], known: ReadonlySet<string>) => Promise<KickstartResult[]>;
  listNotifications: (limit: number) => Promise<BoundaryNotification[]>;
};

const loginRequestSchema = z.strictObject({
  siteIds: z.array(z.string()).min(1).max(50),
});

export type SitesResponse =
  | { ok: true; sites: Site[] }
  | { ok: false; error: { kind: string; message: string } };

export function createApp(deps: AppDeps) {
  const api = new Hono()
    .use("*", deps.authenticate)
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

  return new Hono().route("/api", api);
}

export type AppType = ReturnType<typeof createApp>;
