// このアプリの設定。ホスト名や公開するフォルダは環境ごとに違い、個人の情報でもあるのでリポジトリに入れない。
// ~/.config/server-console/config.json に置く（例は config.example.json）。
import { readFile } from "node:fs/promises";
import { z } from "zod";

export const downloadRootSchema = z.strictObject({
  /** URL に使う名前。英小文字・数字・ハイフンだけ。 */
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** 画面に出す名前。 */
  name: z.string().min(1),
  /** 公開するフォルダの絶対パス。この下だけを一覧・ダウンロードできる。 */
  path: z.string().startsWith("/"),
});

export const appConfigSchema = z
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
    /** ダウンロードで公開するフォルダ。省略すると何も公開しない。 */
    downloadRoots: z.array(downloadRootSchema).default([]),
  })
  .refine((c) => new URL(c.origin).host === c.rpId, {
    message: "origin のホストは rpId と同じにする（ポートも付けない）",
    path: ["origin"],
  })
  .refine((c) => new Set(c.downloadRoots.map((r) => r.id)).size === c.downloadRoots.length, {
    message: "downloadRoots に同じ id が複数ある",
    path: ["downloadRoots"],
  });

export type AppConfig = z.infer<typeof appConfigSchema>;
export type DownloadRoot = z.infer<typeof downloadRootSchema>;

export type AppConfigResult =
  | { ok: true; value: AppConfig }
  | { ok: false; message: string };

export async function loadAppConfig(file: string): Promise<AppConfigResult> {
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
  const r = appConfigSchema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, message: z.prettifyError(r.error) };
}
