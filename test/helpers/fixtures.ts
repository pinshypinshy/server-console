// 境界のサンプル（fixtures/）を読むための補助。
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const STATUS_FIXTURE = "fixtures/session-manager/status.json";
const NOTIFICATION_DIRS = ["fixtures/session-manager/notifications", "fixtures/agent-cron/notifications"];

/** すべての通知のサンプルのパス（<kind>.json）。 */
export async function notificationFixtures(): Promise<string[]> {
  const out: string[] = [];
  for (const d of NOTIFICATION_DIRS) {
    for (const name of (await readdir(d)).filter((n) => n.endsWith(".json")).sort()) out.push(join(d, name));
  }
  return out;
}

/** サンプルの通知を、取り決めどおり <id>.json の名前で inbox に置く。 */
export async function putInInbox(inboxDir: string, files: readonly string[]): Promise<void> {
  for (const f of files) {
    const text = await readFile(f, "utf8");
    const { id } = JSON.parse(text) as { id: string };
    await writeFile(join(inboxDir, `${id}.json`), text);
  }
}
