// サーバーの画面のスクショ。macOS の screencapture を使う。
// 画面収録の許可は、screencapture を起動したプロセスの持ち主（起動用アプリ）に対して求められる。
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** ディスプレイが消えていて、画面を撮れなかったことを表す。 */
export class DisplayUnavailableError extends Error {}

/** 画像を outFile に書く。ディスプレイが消えていたら DisplayUnavailableError を投げる。テストでは差し替える。 */
export type Capture = (outFile: string) => Promise<void>;

/** ディスプレイを点ける。テストでは差し替える。 */
export type Wake = () => Promise<void>;

export const realCapture: Capture = async (outFile) => {
  try {
    // -x 音を鳴らさない、-m 主画面だけ、-t jpg 容量を抑える
    await execFileAsync("/usr/sbin/screencapture", ["-x", "-m", "-t", "jpg", outFile], { timeout: 15_000 });
  } catch (e) {
    // ディスプレイがスリープで消えていると、この文で失敗する（2026-12-11 に確認）。
    // 画面収録の許可がないときは失敗せず、壁紙だけの画像になる。
    const stderr = (e as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.includes("could not create image from display")) {
      throw new DisplayUnavailableError(stderr.trim(), { cause: e });
    }
    throw e;
  }
};

export const realWake: Wake = async () => {
  // -u 利用者の操作があったことにしてディスプレイを点ける。-t 1 で1秒後に終わる。
  // 蓋を閉じていても点き、撮れることを確かめた（2026-12-11）。
  await execFileAsync("/usr/bin/caffeinate", ["-u", "-t", "1"], { timeout: 10_000 });
};

export type ScreenshotResult = { ok: true; image: Buffer } | { ok: false; status: 429 | 500 | 503; message: string };

export type ScreenshotterOptions = {
  /** 前の撮影から、次の撮影を受け付けるまでの間隔。 */
  minIntervalMs?: number;
  /** ディスプレイを点けたあと、撮れるまで試す回数と、その間隔。点いてから撮れるまでの時間は測っていないので、撮れるまで繰り返す。 */
  attempts?: number;
  retryDelayMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * 撮る前にディスプレイを点け、同時に1枚だけ撮る。続けて押されても画面を連写しないよう、前の撮影から少し間をあける。
 */
export class Screenshotter {
  private busy = false;
  private last = Number.NEGATIVE_INFINITY;
  private readonly wake: Wake;
  private readonly capture: Capture;
  private readonly minIntervalMs: number;
  private readonly attempts: number;
  private readonly retryDelayMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(wake: Wake, capture: Capture, options: ScreenshotterOptions = {}) {
    this.wake = wake;
    this.capture = capture;
    this.minIntervalMs = options.minIntervalMs ?? 2_000;
    this.attempts = options.attempts ?? 5;
    this.retryDelayMs = options.retryDelayMs ?? 1_000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => delay(ms));
  }

  async take(): Promise<ScreenshotResult> {
    if (this.busy || this.now() - this.last < this.minIntervalMs) {
      return { ok: false, status: 429, message: "少し待ってからもう一度" };
    }
    this.busy = true;
    const dir = await mkdtemp(join(tmpdir(), "server-console-shot-"));
    try {
      const out = join(dir, "screen.jpg");
      await this.wake();
      await this.captureUntilDisplayReady(out);
      const image = await readFile(out);
      if (image.length === 0) return { ok: false, status: 500, message: "画像が空だった" };
      return { ok: true, image };
    } catch (e) {
      // 詳しい理由（一時ファイルの場所を含む）はログにだけ出す。
      console.error("[screenshot]", e);
      if (e instanceof DisplayUnavailableError) {
        return { ok: false, status: 503, message: "ディスプレイを点けられず、撮れなかった（サーバーのログを参照）" };
      }
      return { ok: false, status: 500, message: "撮れなかった（サーバーのログを参照）" };
    } finally {
      this.last = this.now();
      this.busy = false;
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async captureUntilDisplayReady(out: string): Promise<void> {
    for (let i = 1; ; i++) {
      try {
        await this.capture(out);
        return;
      } catch (e) {
        if (!(e instanceof DisplayUnavailableError) || i >= this.attempts) throw e;
        await this.sleep(this.retryDelayMs);
      }
    }
  }
}
