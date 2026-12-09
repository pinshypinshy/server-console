// server-console を常に動かす LaunchAgent の plist を作る。
// 使い方：node scripts/launchagent.ts print  … plist を標準出力に出すだけ（ファイルには書かない）
// 置く・読み込むのは手で行う（リポジトリの外への書き込みなので、このスクリプトはしない）。
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// ラベルは定数で固定し、引数から受け取らない（ほかのラベル、たとえば Remote Control を支えるものを作らないため）。
export const LABEL = "com.yuki.server-console";

export type PlistInput = { nodePath: string; repoDir: string; logDir: string };

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildPlist(input: PlistInput): string {
  for (const p of [input.nodePath, input.repoDir, input.logDir]) {
    if (!p.startsWith("/")) throw new Error(`絶対パスではない: ${p}`); // launchd は ~ を展開しない
  }
  const log = join(input.logDir, "server.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${esc(input.nodePath)}</string>
    <string>${esc(join(input.repoDir, "src/server/main.ts"))}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${esc(input.repoDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${esc(log)}</string>
  <key>StandardErrorPath</key>
  <string>${esc(log)}</string>
</dict>
</plist>
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] !== "print") {
    console.error("使い方: node scripts/launchagent.ts print");
    process.exit(2);
  }
  process.stdout.write(
    buildPlist({
      nodePath: process.execPath,
      repoDir: fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, ""),
      logDir: join(homedir(), "Library", "Logs", "server-console"),
    }),
  );
}
