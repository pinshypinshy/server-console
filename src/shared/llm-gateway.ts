// llm-gateway の管理の窓口（Unix ドメインソケット）が返す JSON のスキーマ。
// 正本は llm-gateway の設計書9章「管理画面からの操作」。ここはその写しで、食い違ったら llm-gateway の設計書が正しい。
// 書く側は別のリポジトリなので、受け取るたびに検証する。知らない項目は通さない（綴りの食い違いを黙って欠けた値にしないため）。
import { z } from "zod";

// 2：キーに expires（使用期限）が付いた
export const LLM_GATEWAY_SCHEMA_VERSION = 2;

/** llm-gateway のキーの名前（英小文字・数字・ハイフン、32文字まで）。URL に入れる前に確かめる */
export const llmKeyNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);

const timestamp = z.iso.datetime({ offset: true });
const version = z.literal(LLM_GATEWAY_SCHEMA_VERSION);
const usd = z.number().min(0);
const count = z.number().int().min(0);

export const llmKeySchema = z.strictObject({
  name: llmKeyNameSchema,
  created: timestamp,
  webSearch: z.boolean(),
  limits: z.strictObject({ fiveHourUsd: usd.nullable(), weeklyUsd: usd.nullable() }),
  /** 使用期限。null は無期限。期限を過ぎたかどうかは、窓口の now と比べて決める */
  expires: timestamp.nullable(),
});

const totalsShape = {
  costUsd: usd,
  input: count,
  cacheRead: count,
  cacheWrite5m: count,
  cacheWrite1h: count,
  output: count,
  requests: count,
};
export const llmTotalsSchema = z.strictObject(totalsShape);

const windowSchema = z.strictObject({
  start: timestamp.nullable(),
  resetsAt: timestamp.nullable(),
  limitUsd: usd.nullable(),
  totals: llmTotalsSchema,
});

export const llmKeyUsageSchema = z.strictObject({
  name: llmKeyNameSchema,
  created: timestamp,
  fiveHour: windowSchema,
  weekly: windowSchema,
  hourly: z.array(z.strictObject({ hour: timestamp, ...totalsShape })),
});

export const llmKeysResponseSchema = z.strictObject({ schemaVersion: version, keys: z.array(llmKeySchema) });
export const llmUsageResponseSchema = z.strictObject({ schemaVersion: version, now: timestamp, usage: z.array(llmKeyUsageSchema) });
export const llmIssuedResponseSchema = z.strictObject({ schemaVersion: version, key: llmKeySchema, secret: z.string().startsWith("lgw-") });
export const llmKeyResponseSchema = z.strictObject({ schemaVersion: version, key: llmKeySchema });
export const llmRevokedResponseSchema = z.strictObject({ schemaVersion: version, revoked: llmKeyNameSchema });
export const llmErrorResponseSchema = z.strictObject({
  schemaVersion: version,
  error: z.strictObject({
    code: z.enum(["invalid_name", "already_exists", "not_found", "invalid_limit", "invalid_expiry", "usage", "failed"]),
    message: z.string(),
  }),
});

export type LlmKey = z.infer<typeof llmKeySchema>;
export type LlmTotals = z.infer<typeof llmTotalsSchema>;
export type LlmKeyUsage = z.infer<typeof llmKeyUsageSchema>;
export type LlmErrorCode = z.infer<typeof llmErrorResponseSchema>["error"]["code"];
