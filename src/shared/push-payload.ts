// プッシュ通知の中身。サーバー（src/server/push.ts）が作り、Service Worker（src/web/sw.ts）が読む。
// Service Worker は Node の型を持たないので、ここには Node に依存するものを置かない。
export type PushPayload = {
  title: string;
  body: string;
  /** 同じ tag の通知は置き換わる。境界の通知の id を使う。 */
  tag: string;
  /** 通知を押したときに開く、画面の中の場所。 */
  url: string;
};

/** 通知を押したときに開く場所。通知の履歴のタブ（画面の # と合わせる）。 */
export const NOTIFICATIONS_URL = "/#notifications";
