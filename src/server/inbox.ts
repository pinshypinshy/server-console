// 通知の受け取り。取り決め：ほかのツールが inbox/ に <id>.json を1件1ファイルで置く（一時ファイルから移す）。
// 処理済みの扱いは server-console が決める：検証に通ったものは processed/ へ、通らないものは rejected/ へ移す。
// processed/ は通知の履歴として画面に出す。
import { mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { notificationSchema, parseBoundaryJson, type BoundaryNotification } from "../shared/boundary.ts";

export type InboxDirs = { inboxDir: string; processedDir: string; rejectedDir: string };

export type InboxEvent =
  | { kind: "accepted"; file: string; notification: BoundaryNotification }
  | { kind: "rejected"; file: string; reason: string };

/** .json で終わらないファイル（書きかけの一時ファイルなど）は取り決めどおり無視する。 */
function isCandidate(name: string): boolean {
  return name.endsWith(".json") && !name.startsWith(".");
}

export async function ensureDirs(dirs: InboxDirs): Promise<void> {
  for (const d of [dirs.inboxDir, dirs.processedDir, dirs.rejectedDir]) {
    await mkdir(d, { recursive: true });
  }
}

/** inbox/ の中身を1回だけ処理する。移動を先に済ませてから知らせるので、プッシュの送信に失敗しても同じ通知を二度送らない。 */
export async function drainInbox(dirs: InboxDirs): Promise<InboxEvent[]> {
  const names = (await readdir(dirs.inboxDir)).filter(isCandidate).sort();
  const events: InboxEvent[] = [];
  for (const name of names) {
    const src = join(dirs.inboxDir, name);
    let text: string;
    try {
      text = await readFile(src, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // 別の処理が先に移した
      throw e;
    }
    const parsed = parseBoundaryJson(text, notificationSchema);
    let reason: string | null = null;
    if (!parsed.ok) reason = `${parsed.error.kind}: ${parsed.error.message}`;
    else if (name !== `${parsed.value.id}.json`) reason = `ファイル名が <id>.json ではない（id は ${parsed.value.id}）`;

    if (reason !== null || !parsed.ok) {
      await rename(src, join(dirs.rejectedDir, name));
      events.push({ kind: "rejected", file: name, reason: reason ?? "unknown" });
      continue;
    }
    await rename(src, join(dirs.processedDir, name));
    events.push({ kind: "accepted", file: name, notification: parsed.value });
  }
  return events;
}

/** 処理済みの通知を新しい順に返す（画面の履歴用）。 */
export async function listProcessed(dirs: InboxDirs, limit: number): Promise<BoundaryNotification[]> {
  const names = (await readdir(dirs.processedDir)).filter(isCandidate);
  const items: BoundaryNotification[] = [];
  for (const name of names) {
    const parsed = parseBoundaryJson(await readFile(join(dirs.processedDir, name), "utf8"), notificationSchema);
    if (parsed.ok) items.push(parsed.value);
  }
  items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return items.slice(0, limit);
}

/**
 * 処理済みの通知を消す（画面の削除）。processed/ のファイル名は <id>.json だと受け取るときに確かめてある。
 * id は uuid の形を確かめてから受け取るので、ほかの場所のファイルは指せない。消したあとは戻せない。
 * 戻り値は実際に消した件数（すでにないものは数えない）。
 */
export async function deleteProcessed(dirs: InboxDirs, ids: readonly string[]): Promise<number> {
  let deleted = 0;
  for (const id of ids) {
    if (!z.uuid().safeParse(id).success) throw new Error(`id が uuid ではない: ${id}`);
    try {
      await unlink(join(dirs.processedDir, `${id}.json`));
      deleted += 1;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return deleted;
}

/**
 * inbox/ を監視する。fs.watch はイベントを取りこぼすことがあるので、一定間隔の見回りも併用する。
 * 処理は直列にし、同じファイルを2回処理しないようにする。
 */
export function watchInbox(
  dirs: InboxDirs,
  onEvents: (events: InboxEvent[]) => void | Promise<void>,
  onError: (e: unknown) => void,
  pollMs = 30_000,
): { close: () => void } {
  let running: Promise<void> = Promise.resolve();
  let pending = false;
  const kick = () => {
    if (pending) return;
    pending = true;
    running = running.then(async () => {
      pending = false;
      try {
        const events = await drainInbox(dirs);
        if (events.length > 0) await onEvents(events);
      } catch (e) {
        onError(e);
      }
    });
  };
  const watcher: FSWatcher = watch(dirs.inboxDir, kick);
  watcher.on("error", onError);
  const timer = setInterval(kick, pollMs);
  kick();
  return {
    close: () => {
      watcher.close();
      clearInterval(timer);
    },
  };
}
