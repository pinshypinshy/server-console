// web-push v4 は ESM で型を同梱しておらず、@types/web-push（v3向け）とは形が合わない。
// 使う関数だけを、v4 のソース（node_modules/web-push/src）に合わせて宣言する。
declare module "web-push" {
  export type PushSubscription = {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  export type SendResult = { statusCode: number; body: string; headers: Record<string, string> };
  export type RequestOptions = {
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    topic?: string;
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
  };
  export class WebPushError extends Error {
    statusCode: number;
    headers: Record<string, string>;
    body: string;
    endpoint: string;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: PushSubscription,
    payload?: string | Buffer | null,
    options?: RequestOptions,
  ): Promise<SendResult>;
}
