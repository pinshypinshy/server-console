// Web Push の送信。VAPID の鍵と、端末ごとの購読情報をリポジトリの外（状態のフォルダ）に置く。
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import * as webPush from "web-push";
import type { PushPayload } from "../shared/push-payload.ts";
import { NOTIFICATIONS_URL } from "../shared/push-payload.ts";

export const pushSubscriptionSchema = z.strictObject({
  endpoint: z.url({ protocol: /^https$/ }),
  expirationTime: z.number().nullable().optional(),
  keys: z.strictObject({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});

/**
 * 送り先は既知のプッシュサービスだけにする。ログインした画面から任意のURLを登録させると、
 * サーバーに内部のURLへ送信させる入口になるため。
 */
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];
const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com"];

export function isKnownPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "") return false;
  return PUSH_HOSTS.includes(url.hostname) || PUSH_HOST_SUFFIXES.some((s) => url.hostname.endsWith(s));
}

const storedSubscriptionSchema = z.strictObject({
  endpoint: z.string(),
  keys: z.strictObject({ p256dh: z.string(), auth: z.string() }),
  createdAt: z.iso.datetime({ offset: true }),
});
const pushStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  vapid: z.strictObject({ publicKey: z.string().min(1), privateKey: z.string().min(1) }),
  subscriptions: z.array(storedSubscriptionSchema),
});
type PushState = z.infer<typeof pushStateSchema>;
export type StoredSubscription = z.infer<typeof storedSubscriptionSchema>;

/** 型は src/shared/push-payload.ts。送る前にここで形を確かめる。 */
const pushPayloadSchema = z.strictObject({
  title: z.string(),
  body: z.string(),
  tag: z.string(),
  url: z.string(),
}) satisfies z.ZodType<PushPayload>;

export type Sender = (
  sub: StoredSubscription,
  payload: string,
  vapid: { subject: string; publicKey: string; privateKey: string },
) => Promise<{ statusCode: number }>;

/** 送信の失敗を、購読を消すべきもの（端末側で解除済み）と、そうでないものに分けて返す。 */
export const realSender: Sender = async (sub, payload, vapid) => {
  try {
    const r = await webPush.sendNotification(sub, payload, { TTL: 24 * 60 * 60, urgency: "high", vapidDetails: vapid });
    return { statusCode: r.statusCode };
  } catch (e) {
    if (e instanceof webPush.WebPushError) return { statusCode: e.statusCode };
    throw e;
  }
};

export type SendSummary = { sent: number; removed: number; failed: { endpointHost: string; reason: string }[] };

export class PushService {
  private readonly file: string;
  private readonly subject: string;
  private readonly sender: Sender;
  private state: PushState;

  private constructor(file: string, subject: string, sender: Sender, state: PushState) {
    this.file = file;
    this.subject = subject;
    this.sender = sender;
    this.state = state;
  }

  /**
   * subject は VAPID の連絡先（https: か mailto:）。画面の origin を使い、メールアドレスを書かずに済ませる。
   * 鍵は初回に作って保存する。作り直すと、すべての端末で購読し直しになる。
   */
  static async open(file: string, subject: string, sender: Sender = realSender): Promise<PushService> {
    let text: string | null = null;
    try {
      text = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const state: PushState =
      text === null
        ? { schemaVersion: 1, vapid: webPush.generateVAPIDKeys(), subscriptions: [] }
        : pushStateSchema.parse(JSON.parse(text));
    const service = new PushService(file, subject, sender, state);
    if (text === null) await service.save();
    return service;
  }

  get publicKey(): string {
    return this.state.vapid.publicKey;
  }

  subscriptionCount(): number {
    return this.state.subscriptions.length;
  }

  async subscribe(sub: z.infer<typeof pushSubscriptionSchema>, now: Date): Promise<void> {
    if (!isKnownPushEndpoint(sub.endpoint)) throw new Error("知らないプッシュサービス");
    const rest = this.state.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
    this.state = {
      ...this.state,
      subscriptions: [...rest, { endpoint: sub.endpoint, keys: sub.keys, createdAt: now.toISOString() }],
    };
    await this.save();
  }

  async unsubscribe(endpoint: string): Promise<void> {
    this.state = { ...this.state, subscriptions: this.state.subscriptions.filter((s) => s.endpoint !== endpoint) };
    await this.save();
  }

  async sendAll(payload: PushPayload): Promise<SendSummary> {
    const body = JSON.stringify(pushPayloadSchema.parse(payload));
    const vapid = { subject: this.subject, ...this.state.vapid };
    const summary: SendSummary = { sent: 0, removed: 0, failed: [] };
    const gone: string[] = [];
    for (const sub of this.state.subscriptions) {
      const host = new URL(sub.endpoint).hostname;
      try {
        const { statusCode } = await this.sender(sub, body, vapid);
        if (statusCode >= 200 && statusCode < 300) summary.sent += 1;
        else if (statusCode === 404 || statusCode === 410) gone.push(sub.endpoint); // 端末側で解除された
        else summary.failed.push({ endpointHost: host, reason: `HTTP ${statusCode}` });
      } catch (e) {
        summary.failed.push({ endpointHost: host, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    if (gone.length > 0) {
      this.state = { ...this.state, subscriptions: this.state.subscriptions.filter((s) => !gone.includes(s.endpoint)) };
      await this.save();
      summary.removed = gone.length;
    }
    return summary;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, this.file);
  }
}

/** 境界の通知を、プッシュ通知の中身にする。開くと画面の先頭に移る。 */
export function payloadFromNotification(n: { id: string; title: string; body: string }): PushPayload {
  return { title: n.title, body: n.body, tag: n.id, url: NOTIFICATIONS_URL };
}
