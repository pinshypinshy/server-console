// llm-gateway の管理の窓口（Unix ドメインソケット）への問い合わせ。
// server-console はキーを作る処理もキーのファイルの形も持たず、窓口に頼むだけ（llm-gateway の設計書9章「管理画面からの操作」）。
// llm-gateway のコマンドを子プロセスとして起動しないのは、このアプリの子プロセスに画面収録の許可が届くため（docs/design.md）。
// 発行したキーそのもの（secret）は、画面に返すだけで、ログにもファイルにも書かない。
import { request } from "node:http";
import type { z } from "zod";
import {
  llmErrorResponseSchema,
  llmIssuedResponseSchema,
  llmKeyNameSchema,
  llmKeyResponseSchema,
  llmKeysResponseSchema,
  llmRevokedResponseSchema,
  llmUsageResponseSchema,
  type LlmErrorCode,
  type LlmKey,
  type LlmKeyUsage,
} from "../shared/llm-gateway.ts";

/** ソケットに HTTP で問い合わせる部分。テストでは差し替える。 */
export type LlmTransport = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;

const TIMEOUT_MS = 10_000;

export function socketTransport(socketPath: string): LlmTransport {
  return (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        {
          socketPath,
          method,
          path,
          timeout: TIMEOUT_MS,
          headers: payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
          res.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", reject);
      req.end(payload);
    });
}

/** 画面に返す失敗。理由の詳細（パスなど）はログにだけ出す */
export type LlmFailure = { ok: false; status: 400 | 404 | 409 | 502 | 503; message: string };
export type LlmResult<T> = { ok: true; value: T } | LlmFailure;

const MESSAGES: Record<LlmErrorCode, string> = {
  invalid_name: "名前は英小文字・数字・ハイフンで、32文字まで",
  already_exists: "同じ名前のキーがある",
  not_found: "そのキーはない",
  invalid_limit: "上限は0以上の金額にする",
  invalid_expiry: "期限は、これから先の日時にする",
  usage: "llm-gateway が受け付けなかった（サーバーのログを参照）",
  failed: "llm-gateway で失敗した（サーバーのログを参照）",
};
const STATUS: Record<LlmErrorCode, LlmFailure["status"]> = {
  invalid_name: 400,
  already_exists: 409,
  not_found: 404,
  invalid_limit: 400,
  invalid_expiry: 400,
  usage: 502,
  failed: 502,
};

export type LlmOverview = { now: string; keys: LlmKey[]; usage: LlmKeyUsage[] };

export class LlmGateway {
  private readonly transport: LlmTransport;
  constructor(transport: LlmTransport) {
    this.transport = transport;
  }

  /** キーの一覧と使用量。画面は両方を合わせて出すので、まとめて取る */
  async overview(): Promise<LlmResult<LlmOverview>> {
    const keys = await this.call("GET", "/keys", llmKeysResponseSchema);
    if (!keys.ok) return keys;
    const usage = await this.call("GET", "/usage", llmUsageResponseSchema);
    if (!usage.ok) return usage;
    return { ok: true, value: { now: usage.value.now, keys: keys.value.keys, usage: usage.value.usage } };
  }

  /** expires は使用期限（オフセット付きの ISO 8601）。null は無期限 */
  async issue(name: string, webSearch: boolean, expires: string | null): Promise<LlmResult<{ key: LlmKey; secret: string }>> {
    if (!llmKeyNameSchema.safeParse(name).success) return { ok: false, status: 400, message: MESSAGES.invalid_name };
    const r = await this.call("POST", "/keys", llmIssuedResponseSchema, { name, webSearch, expires });
    return r.ok ? { ok: true, value: { key: r.value.key, secret: r.value.secret } } : r;
  }

  async revoke(name: string): Promise<LlmResult<{ revoked: string }>> {
    if (!llmKeyNameSchema.safeParse(name).success) return { ok: false, status: 404, message: MESSAGES.not_found };
    const r = await this.call("DELETE", `/keys/${encodeURIComponent(name)}`, llmRevokedResponseSchema);
    return r.ok ? { ok: true, value: { revoked: r.value.revoked } } : r;
  }

  /** null は上限をなくす。省略した枠は変えない */
  async setLimits(
    name: string,
    limits: { fiveHourUsd?: number | null; weeklyUsd?: number | null },
  ): Promise<LlmResult<{ key: LlmKey }>> {
    if (!llmKeyNameSchema.safeParse(name).success) return { ok: false, status: 404, message: MESSAGES.not_found };
    const r = await this.call("PUT", `/keys/${encodeURIComponent(name)}/limits`, llmKeyResponseSchema, limits);
    return r.ok ? { ok: true, value: { key: r.value.key } } : r;
  }

  /** null は無期限にする */
  async setExpiry(name: string, expires: string | null): Promise<LlmResult<{ key: LlmKey }>> {
    if (!llmKeyNameSchema.safeParse(name).success) return { ok: false, status: 404, message: MESSAGES.not_found };
    const r = await this.call("PUT", `/keys/${encodeURIComponent(name)}/expiry`, llmKeyResponseSchema, { expires });
    return r.ok ? { ok: true, value: { key: r.value.key } } : r;
  }

  private async call<S extends z.ZodType>(method: string, path: string, schema: S, body?: unknown): Promise<LlmResult<z.infer<S>>> {
    let res: { status: number; text: string };
    try {
      res = await this.transport(method, path, body);
    } catch (e) {
      console.error(`[llm] ${method} ${path} に問い合わせられない: ${e instanceof Error ? e.message : String(e)}`);
      return { ok: false, status: 503, message: "llm-gateway に問い合わせられない（動いていないかもしれない）" };
    }
    let json: unknown;
    try {
      json = JSON.parse(res.text);
    } catch {
      console.error(`[llm] ${method} ${path} の応答が JSON でない（状態 ${res.status}）`);
      return { ok: false, status: 502, message: "llm-gateway の応答を読めない" };
    }
    if (res.status >= 200 && res.status < 300) {
      const parsed = schema.safeParse(json);
      if (parsed.success) return { ok: true, value: parsed.data };
      // 応答には発行したキーが入ることがあるので、中身はログに出さない
      console.error(`[llm] ${method} ${path} の応答の形が違う`);
      return { ok: false, status: 502, message: "llm-gateway の応答の形が違う" };
    }
    const err = llmErrorResponseSchema.safeParse(json);
    if (!err.success) {
      console.error(`[llm] ${method} ${path} の失敗の応答の形が違う（状態 ${res.status}）`);
      return { ok: false, status: 502, message: "llm-gateway の応答の形が違う" };
    }
    console.warn(`[llm] ${method} ${path}: ${err.data.error.code}: ${err.data.error.message}`);
    return { ok: false, status: STATUS[err.data.error.code], message: MESSAGES[err.data.error.code] };
  }
}
