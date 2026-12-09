// 場所の命名は設計メモの「並行開発の共通ルール」と「インターフェースの取り決め」に従う。
import { homedir } from "node:os";
import { join } from "node:path";

export const LISTEN_HOST = "127.0.0.1";
/** 取り決めに追記した番号。変えるときは取り決めの更新から。 */
export const LISTEN_PORT = 7480;

const appSupport = join(homedir(), "Library", "Application Support");

export type Paths = {
  statusFile: string;
  inboxDir: string;
  processedDir: string;
  rejectedDir: string;
  stateDir: string;
  configDir: string;
};

export function defaultPaths(): Paths {
  const stateDir = join(appSupport, "server-console");
  return {
    statusFile: join(appSupport, "session-manager", "status.json"),
    inboxDir: join(stateDir, "inbox"),
    processedDir: join(stateDir, "processed"),
    rejectedDir: join(stateDir, "rejected"),
    stateDir,
    configDir: join(homedir(), ".config", "server-console"),
  };
}
