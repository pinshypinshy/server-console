import { hc } from "hono/client";
import type { AppType } from "../server/app.ts";

// 基準は絶対URLにする。"/" だと $url（ダウンロードのリンクを作る）が Invalid URL で失敗する。
export const client = hc<AppType>(`${location.origin}/`);

export async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}
