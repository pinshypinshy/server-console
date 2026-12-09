// Service Worker。プッシュを受けて通知を出し、通知を押したら画面を開く。
// iOS では、届いたプッシュごとに必ず通知を出す（出さないと購読を取り消されることがある：WebKit のブログ）。
/// <reference lib="webworker" />
import { NOTIFICATIONS_URL, type PushPayload } from "../shared/push-payload.ts";

declare const self: ServiceWorkerGlobalScope;

function parse(data: PushMessageData | null): PushPayload {
  try {
    const p = data?.json() as Partial<PushPayload> | undefined;
    if (p && typeof p.title === "string") {
      return { title: p.title, body: p.body ?? "", tag: p.tag ?? "", url: p.url ?? "/" };
    }
  } catch {
    // 読めなくても通知は出す
  }
  return { title: "server-console", body: "通知が届いた（中身を読めなかった）", tag: "", url: NOTIFICATIONS_URL };
}

self.addEventListener("push", (event) => {
  const p = parse(event.data);
  const options: NotificationOptions = { body: p.body, data: { url: p.url } };
  if (p.tag !== "") options.tag = p.tag;
  event.waitUntil(self.registration.showNotification(p.title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data as { url?: string } | null)?.url ?? "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        if (open.url !== url) await open.navigate(url);
      } else {
        await self.clients.openWindow(url);
      }
    })(),
  );
});

self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
