// リポジトリの境界を越えるJSON（ログイン状態・通知）のスキーマ。
// 正本は設計メモの「インターフェースの取り決め」。ここはその写しで、食い違ったら取り決めが正しい。
// 書く側は別のリポジトリなのでコンパイルでは照合できない。読み込むたびにここで検証し、形が違えば明示的にエラーにする。
import { z } from "zod";

export const SUPPORTED_SCHEMA_VERSION = 1;

/** LaunchAgentのラベルに使うので、英小文字・数字・ハイフンだけ。 */
export const siteIdSchema = z.string().regex(/^[a-z0-9-]+$/);

const timestamp = z.iso.datetime({ offset: true });

export const siteStateSchema = z.enum([
  "logged_in",
  "logged_out",
  "logging_in",
  "failed",
  "needs_human",
  "unknown",
]);

export const siteSchema = z.strictObject({
  id: siteIdSchema,
  displayName: z.string().min(1),
  state: siteStateSchema,
  lastCheckedAt: timestamp.nullable(),
  lastLoginAt: timestamp.nullable(),
  lastError: z.string().nullable(),
});

export const statusFileSchema = z
  .strictObject({
    schemaVersion: z.literal(SUPPORTED_SCHEMA_VERSION),
    sites: z.array(siteSchema),
  })
  .refine((s) => new Set(s.sites.map((x) => x.id)).size === s.sites.length, {
    message: "sites に同じ id が複数ある",
    path: ["sites"],
  });

const sessionManagerKinds = z.enum([
  "login_failed",
  "needs_human",
  "manual_login_succeeded",
  "manual_login_failed",
]);

const agentCronKinds = z.enum([
  "job_succeeded",
  "job_failed",
  "job_stopped_logged_out",
  "job_stopped_unexpected",
]);

const notificationCommon = {
  schemaVersion: z.literal(SUPPORTED_SCHEMA_VERSION),
  id: z.uuid(),
  severity: z.enum(["info", "warning", "error"]),
  title: z.string().min(1),
  body: z.string(),
  createdAt: timestamp,
};

// 送り元ごとに使える種類を分ける（session-managerが job_failed を送る、などを弾く）。
export const notificationSchema = z.discriminatedUnion("source", [
  z.strictObject({ ...notificationCommon, source: z.literal("session-manager"), kind: sessionManagerKinds }),
  z.strictObject({ ...notificationCommon, source: z.literal("agent-cron"), kind: agentCronKinds }),
]);

export type SiteState = z.infer<typeof siteStateSchema>;
export type Site = z.infer<typeof siteSchema>;
export type StatusFile = z.infer<typeof statusFileSchema>;
export type BoundaryNotification = z.infer<typeof notificationSchema>;

export type ParseError =
  | { kind: "invalid_json"; message: string }
  | { kind: "unsupported_version"; message: string }
  | { kind: "invalid_shape"; message: string };

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: ParseError };

/**
 * schemaVersion を先に見てから全体を検証する。
 * 知らない版を「形が違う」と区別して報告するため（書く側が版を上げたのか、壊れているのかを見分けられる）。
 */
export function parseBoundaryJson<T>(text: string, schema: z.ZodType<T>): ParseResult<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: { kind: "invalid_json", message: String(e) } };
  }
  const version = z.looseObject({ schemaVersion: z.unknown() }).safeParse(raw);
  const v = version.success ? version.data.schemaVersion : undefined;
  if (v !== SUPPORTED_SCHEMA_VERSION) {
    return {
      ok: false,
      error: {
        kind: "unsupported_version",
        message: `schemaVersion ${JSON.stringify(v)} は読めない（読めるのは ${SUPPORTED_SCHEMA_VERSION}）`,
      },
    };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid_shape", message: z.prettifyError(parsed.error) } };
  }
  return { ok: true, value: parsed.data };
}
