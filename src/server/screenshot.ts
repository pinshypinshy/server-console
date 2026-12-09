// サーバーの画面のスクショ。macOS の screencapture を使う。
// 画面収録の許可は、screencapture を起動したプロセス（LaunchAgent の node）に対して求められる。
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 画像を outFile に書く。テストでは差し替える。 */
export type Capture = (outFile: string) => Promise<void>;

export const realCapture: Capture = async (outFile) => {
  // -x 音を鳴らさない、-m 主画面だけ、-t jpg 容量を抑える
  await execFileAsync("/usr/sbin/screencapture", ["-x", "-m", "-t", "jpg", outFile], { timeout: 15_000 });
};

export type ScreenshotResult = { ok: true; image: Buffer } | { ok: false; status: 429 | 500; message: string };

/**
 * 同時に1枚だけ撮る。続けて押されても画面を連写しないよう、前の撮影から少し間をあける。
 */
export class Screenshotter {
  private busy = false;
  private last = Number.NEGATIVE_INFINITY;
  private readonly capture: Capture;
  private readonly minIntervalMs: number;
  private readonly now: () => number;

  constructor(capture: Capture, minIntervalMs = 2_000, now: () => number = Date.now) {
    this.capture = capture;
    this.minIntervalMs = minIntervalMs;
    this.now = now;
  }

  async take(): Promise<ScreenshotResult> {
    if (this.busy || this.now() - this.last < this.minIntervalMs) {
      return { ok: false, status: 429, message: "少し待ってからもう一度" };
    }
    this.busy = true;
    const dir = await mkdtemp(join(tmpdir(), "server-console-shot-"));
    try {
      const out = join(dir, "screen.jpg");
      await this.capture(out);
      const image = await readFile(out);
      if (image.length === 0) return { ok: false, status: 500, message: "画像が空だった" };
      return { ok: true, image };
    } catch (e) {
      // 画面収録の許可がないと、ここで失敗することがある（どう失敗するかは確かめていない）。
      // 詳しい理由（一時ファイルの場所を含む）はログにだけ出す。
      console.error("[screenshot]", e);
      return { ok: false, status: 500, message: "撮れなかった（サーバーのログを参照。画面収録の許可がないのかもしれない）" };
    } finally {
      this.last = this.now();
      this.busy = false;
      await rm(dir, { recursive: true, force: true });
    }
  }
}
