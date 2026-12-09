// 認証の設定。ホスト名は環境ごとに違い、個人の情報でもあるのでリポジトリに入れない。
// ~/.config/server-console/config.json に置く（例は config.example.json）。
import { readFile } from "node:fs/promises";
import { z } from "zod";

export const authConfigSchema = z
  .strictObject({
    /** パスキーを結び付けるドメイン。マシンの完全なホスト名（ts.net は Public Suffix List にあるため）。 */
    rpId: z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/),
    /** 画面を開くときのURL。https://<rpId> の形。 */
    origin: z.url({ protocol: /^https$/ }),
    /**
     * 追加の確認：Tailscale Serve が付ける Tailscale-User-Login がこの中になければ拒む。
     * 省略すると確認しない。同じマシンのプロセスはヘッダーを偽れるので、これだけでは認証にならない。
     */
    allowedTailscaleLogins: z.array(z.string().min(1)).min(1).optional(),
  })
  .refine((c) => new URL(c.origin).host === c.rpId, {
    message: "origin のホストは rpId と同じにする（ポートも付けない）",
    path: ["origin"],
  });

export type AuthConfig = z.infer<typeof authConfigSchema>;

export type AuthConfigResult =
  | { ok: true; value: AuthConfig }
  | { ok: false; message: string };

export async function loadAuthConfig(file: string): Promise<AuthConfigResult> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, message: `${file} がない` };
    throw e;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, message: `${file} がJSONとして読めない: ${String(e)}` };
  }
  const r = authConfigSchema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, message: z.prettifyError(r.error) };
}
