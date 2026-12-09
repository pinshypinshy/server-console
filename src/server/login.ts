// ログインの起動。取り決め：session-manager の sync が作る LaunchAgent
// com.yuki.session-manager.login.<サイトID> を launchctl kickstart で起動するだけ。
// server-console はログインの中身に触れない（秘密を扱うコードを持たない）。
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { siteIdSchema } from "../shared/boundary.ts";

const LABEL_PREFIX = "com.yuki.session-manager.login.";

/** launchctl を実際に呼ぶ部分。テストでは差し替える。 */
export type Launchctl = (args: readonly string[]) => Promise<void>;

const execFileAsync = promisify(execFile);
export const realLaunchctl: Launchctl = async (args) => {
  await execFileAsync("/bin/launchctl", [...args]);
};

export type KickstartResult = { siteId: string; ok: true } | { siteId: string; ok: false; message: string };

export function labelFor(siteId: string): string {
  // IDの形を確かめてからラベルを作る。ほかのラベル（Remote Control を支えるものなど）を指せないようにするため。
  const id = siteIdSchema.parse(siteId);
  return `${LABEL_PREFIX}${id}`;
}

/**
 * 選んだサイトのラベルを順に起動する。status.json にないサイトは起動しない。
 * session-manager 側が同時の起動を1つずつ処理する取り決めなので、ここでは待ち合わせない。
 */
export async function kickstartSites(
  siteIds: readonly string[],
  knownSiteIds: ReadonlySet<string>,
  uid: number,
  launchctl: Launchctl,
): Promise<KickstartResult[]> {
  const results: KickstartResult[] = [];
  for (const siteId of siteIds) {
    if (!siteIdSchema.safeParse(siteId).success || !knownSiteIds.has(siteId)) {
      results.push({ siteId, ok: false, message: "登録されていないサイト" });
      continue;
    }
    try {
      await launchctl(["kickstart", `gui/${uid}/${labelFor(siteId)}`]);
      results.push({ siteId, ok: true });
    } catch (e) {
      results.push({ siteId, ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}
