import { render } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import { hc } from "hono/client";
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { AppType } from "../server/app.ts";
import type { BoundaryNotification, Site, SiteState } from "../shared/boundary.ts";

// 基準は絶対URLにする。"/" だと $url（ダウンロードのリンクを作る）が Invalid URL で失敗する。
const client = hc<AppType>(`${location.origin}/`);

const stateLabel: Record<SiteState, string> = {
  logged_in: "ログイン済み",
  logged_out: "切れている",
  logging_in: "ログイン中",
  failed: "失敗（自動ログイン停止中）",
  needs_human: "操作が必要",
  unknown: "未確認",
};

// サーバーが返す options は、ライブラリが JSON として作った値（*JSON 型）をそのまま送ったもの。
// hono の型は JSON にしたときの型を推し量るが、拡張（prf）の BufferSource を正しく表せないので、ここでだけ型を戻す。
// 中身を作り変えているわけではない。
const asRequestOptions = (o: unknown) => o as PublicKeyCredentialRequestOptionsJSON;
const asCreationOptions = (o: unknown) => o as PublicKeyCredentialCreationOptionsJSON;

async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

type Me = { kind: "loading" } | { kind: "unavailable"; message: string } | { kind: "ready"; authenticated: boolean; hasCredentials: boolean };

function App() {
  const [me, setMe] = useState<Me>({ kind: "loading" });
  const refresh = useCallback(async () => {
    const res = await client.auth.me.$get();
    if (!res.ok) {
      setMe({ kind: "unavailable", message: await errorText(res) });
      return;
    }
    setMe({ kind: "ready", ...(await res.json()) });
  }, []);
  useEffect(() => void refresh(), [refresh]);

  if (me.kind === "loading") return <main class="app"><p class="muted">読み込み中…</p></main>;
  if (me.kind === "unavailable") return <main class="app"><p class="error" role="alert">{me.message}</p></main>;
  if (!me.authenticated) {
    return me.hasCredentials ? (
      <Login onDone={refresh} />
    ) : (
      <main class="app">
        <h1>server-console</h1>
        <Register bootstrap onDone={refresh} />
      </main>
    );
  }
  return <Home onLogout={refresh} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const login = async () => {
    setError(null);
    try {
      const opt = await client.auth.login.options.$post();
      if (!opt.ok) return setError(await errorText(opt));
      const { options } = await opt.json();
      const response = await startAuthentication({ optionsJSON: asRequestOptions(options) });
      const ver = await client.auth.login.verify.$post({ json: { response } });
      if (!ver.ok) return setError(await errorText(ver));
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <main class="app">
      <h1>server-console</h1>
      <section class="card">
        <button class="primary" onClick={login}>パスキーでログイン</button>
        {error && <p class="error" role="alert">{error}</p>}
      </section>
    </main>
  );
}

/** bootstrap=true は最初の1つ（登録コードが要る）。false はログイン済みで、この端末のパスキーを足す。 */
function Register({ bootstrap, onDone }: { bootstrap: boolean; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const register = async () => {
    setError(null);
    try {
      const codePart = bootstrap ? { code } : {};
      const opt = await client.auth.register.options.$post({ json: codePart });
      if (!opt.ok) return setError(await errorText(opt));
      const { options } = await opt.json();
      const response = await startRegistration({ optionsJSON: asCreationOptions(options) });
      const ver = await client.auth.register.verify.$post({ json: { ...codePart, label, response } });
      if (!ver.ok) return setError(await errorText(ver));
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section class="card">
      <h2>{bootstrap ? "最初のパスキーを登録" : "この端末のパスキーを追加"}</h2>
      {bootstrap && (
        <label class="field">
          登録コード（サーバーのログに出る）
          <input value={code} onInput={(e) => setCode(e.currentTarget.value)} autocomplete="one-time-code" />
        </label>
      )}
      <label class="field">
        端末の名前
        <input value={label} onInput={(e) => setLabel(e.currentTarget.value)} placeholder="例：phone" />
      </label>
      <button class="primary" onClick={register} disabled={label.trim() === "" || (bootstrap && code.trim() === "")}>
        登録
      </button>
      {error && <p class="error" role="alert">{error}</p>}
    </section>
  );
}

// 画面の構成（docs/design.md「画面の構成」）：タブは使わず、最初の画面は機能の一覧にする。
// 機能を足すときは、features に1行足し、pages に画面を足す。pages は Record なので、画面を作り忘れるとコンパイルが通らない。
// 通知と設定は一覧に入れず、見出しの右のボタンから開く。
const sections = [
  { id: "services", title: "サービス" },
  { id: "tools", title: "ツール" },
] as const;

const features = [
  { id: "sites", section: "services", label: "ログイン", title: "ログイン状態", icon: "M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm-7 17c0-3.9 3.1-7 7-7s7 3.1 7 7" },
  { id: "screen", section: "tools", label: "画面", title: "サーバーの画面", icon: "M3 5h18v11H3zM8 20h8M12 16v4" },
  { id: "files", section: "tools", label: "ファイル", title: "ダウンロード", icon: "M3 7h6l2 2h10v10H3zM12 12v5m-2.5-2.5L12 17l2.5-2.5" },
] as const satisfies readonly { id: string; section: (typeof sections)[number]["id"]; label: string; title: string; icon: string }[];
type FeatureId = (typeof features)[number]["id"];

const pages: Record<FeatureId, () => preact.JSX.Element> = {
  sites: () => <Sites />,
  screen: () => <Screenshot />,
  files: () => <Files />,
};

type View = "list" | FeatureId | "notifications" | "settings";

const viewTitles: Record<Exclude<View, "list" | FeatureId>, string> = {
  notifications: "通知",
  settings: "設定",
};

function titleOf(view: Exclude<View, "list">): string {
  return view === "notifications" || view === "settings" ? viewTitles[view] : features.find((f) => f.id === view)!.title;
}

// 開いている画面は URL の # に残す（開き直しても同じ画面に戻る）。# がないか知らない値なら一覧
function viewFromHash(): View {
  const h = location.hash.slice(1);
  if (h === "notifications" || h === "settings") return h;
  return features.find((f) => f.id === h)?.id ?? "list";
}

const gearIcon =
  "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z";
const bellIcon = "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4";

/** 通知をどこまで見たか。端末ごとに、ブラウザに覚える */
const SEEN_KEY = "notificationsSeenAt";

/**
 * 前に通知の画面を開いたあとに届いた通知があるか。
 * 一覧に戻ったときと、アプリが前に出てきたときに確かめる。通知の画面を開いたら、見たことにする
 */
function useUnread(view: View): boolean {
  const [newest, setNewest] = useState<string | null>(null);
  const [seen, setSeen] = useState<string | null>(() => localStorage.getItem(SEEN_KEY));
  const check = useCallback(async () => {
    const res = await client.api.notifications.$get();
    if (!res.ok) return;
    const { notifications } = await res.json();
    setNewest(notifications.reduce<string | null>((m, n) => (m === null || n.createdAt > m ? n.createdAt : m), null));
  }, []);
  useEffect(() => {
    if (view === "list") void check();
  }, [view, check]);
  useEffect(() => {
    const on = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [check]);
  useEffect(() => {
    if (view !== "notifications" || newest === null) return;
    localStorage.setItem(SEEN_KEY, newest);
    setSeen(newest);
  }, [view, newest]);
  // 時刻は時差付きの ISO 8601 なので、Date にして比べる
  return newest !== null && view !== "notifications" && (seen === null || Date.parse(newest) > Date.parse(seen));
}

function Home({ onLogout }: { onLogout: () => void }) {
  const [view, setView] = useState<View>(viewFromHash);
  const [adding, setAdding] = useState(false);
  const unread = useUnread(view);
  useEffect(() => {
    const on = () => setView(viewFromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const select = (id: View) => {
    history.replaceState(null, "", id === "list" ? location.pathname : `#${id}`);
    setView(id);
    scrollTo(0, 0);
  };
  const logout = async () => {
    await client.auth.logout.$post();
    onLogout();
  };
  // 一覧に戻っても、撮ったスクショや開いたフォルダが消えないよう、全部を描いたまま隠す
  const pane = (id: View) => ({ hidden: view !== id });
  return (
    <main class="app">
      <header class="navbar">
        {view === "list" ? (
          <>
            <h1>server-console</h1>
            <div class="nav-icons">
              <button class="icon" aria-label={unread ? "通知（新しい通知あり）" : "通知"} onClick={() => select("notifications")}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={bellIcon} />
                </svg>
                {unread && <span class="dot" aria-hidden="true" />}
              </button>
              <button class="icon" aria-label="設定" onClick={() => select("settings")}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={gearIcon} />
                </svg>
              </button>
            </div>
          </>
        ) : (
          <button class="link back" onClick={() => select("list")}>
            ‹ 戻る
          </button>
        )}
      </header>
      {view !== "list" && <h1 class="page-title">{titleOf(view)}</h1>}
      <div {...pane("list")}>
        {sections.map((sec) => (
          <section key={sec.id} class="card nav-list">
            <h2>{sec.title}</h2>
            <ul class="list">
              {features
                .filter((f) => f.section === sec.id)
                .map((f) => (
                  <li key={f.id}>
                    <button class="nav-row" onClick={() => select(f.id)}>
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d={f.icon} />
                      </svg>
                      <span class="grow">{f.label}</span>
                      <span class="chevron" aria-hidden="true">
                        ›
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      {features.map((f) => (
        <div key={f.id} {...pane(f.id)}>
          {pages[f.id]()}
        </div>
      ))}
      <div {...pane("notifications")}>
        <Notifications active={view === "notifications"} />
      </div>
      <div {...pane("settings")}>
        <Push />
        {adding && <Register bootstrap={false} onDone={() => setAdding(false)} />}
        <section class="card">
          <h2>アカウント</h2>
          <div class="actions">
            {!adding && <button onClick={() => setAdding(true)}>パスキーを追加</button>}
            <button onClick={logout}>ログアウト</button>
          </div>
        </section>
      </div>
    </main>
  );
}

function Sites() {
  const [sites, setSites] = useState<Site[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await client.api.sites.$get();
    if (!res.ok) return setError(await errorText(res));
    const body = await res.json();
    if (body.ok) {
      setSites(body.sites);
      setError(null);
    } else setError(body.error.message);
  }, []);
  useEffect(() => void load(), [load]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const login = async () => {
    setMessage(null);
    const res = await client.api.login.$post({ json: { siteIds: [...selected] } });
    if (!res.ok) return setMessage(await errorText(res));
    const body = await res.json();
    const failed = body.results.filter((r) => !r.ok);
    setMessage(failed.length === 0 ? "ログインを始めた。終わったら通知が届く" : `起動できなかった：${failed.map((f) => f.siteId).join("、")}`);
    setSelected(new Set());
    void load();
  };

  return (
    <section class="card">
      {error && <p class="muted">{error}</p>}
      {sites === null ? (
        !error && <p class="muted">読み込み中…</p>
      ) : (
        <ul class="list">
          {sites.map((s) => (
            <li key={s.id}>
              <label class="check">
                <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                <span class="grow">
                  <span class="row">
                    <span class="ellipsis">{s.displayName}</span>
                    <span class={`badge s-${s.state}`}>{stateLabel[s.state]}</span>
                  </span>
                  {s.lastError && <span class="muted">{s.lastError}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div class="actions">
        <button class="primary" onClick={login} disabled={selected.size === 0}>
          選んだサイトにログイン
        </button>
        <button onClick={() => void load()}>更新</button>
      </div>
      {message && <p class="note">{message}</p>}
    </section>
  );
}

function urlBase64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = (s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type PushState = "unsupported" | "loading" | "off" | "on" | "denied";

/**
 * プッシュ通知の購読。iOS ではホーム画面に追加した Web アプリでだけ使え、許可の確認はボタンを押したときにしか出せない
 * （WebKit のブログ）。そのため、購読はボタンから始める。
 */
function Push() {
  const [state, setState] = useState<PushState>("loading");
  const [message, setMessage] = useState<string | null>(null);

  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  useEffect(() => {
    if (!supported) return setState("unsupported");
    void (async () => {
      const reg = await navigator.serviceWorker.register("/sw.js");
      const sub = await reg.pushManager.getSubscription();
      setState(Notification.permission === "denied" ? "denied" : sub ? "on" : "off");
    })().catch((e) => setMessage(String(e)));
  }, [supported]);

  const subscribe = async () => {
    setMessage(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState(permission === "denied" ? "denied" : "off");
      const keyRes = await client.api.push.key.$get();
      if (!keyRes.ok) return setMessage(await errorText(keyRes));
      const { publicKey } = await keyRes.json();
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey) });
      const json = sub.toJSON();
      const res = await client.api.push.subscribe.$post({
        json: { subscription: { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" } } },
      });
      if (!res.ok) {
        await sub.unsubscribe();
        return setMessage(await errorText(res));
      }
      setState("on");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const unsubscribe = async () => {
    setMessage(null);
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await client.api.push.unsubscribe.$post({ json: { endpoint: sub.endpoint } });
      await sub.unsubscribe();
    }
    setState("off");
  };

  const test = async () => {
    setMessage(null);
    const res = await client.api.push.test.$post();
    if (!res.ok) return setMessage(await errorText(res));
    const { summary } = await res.json();
    setMessage(
      `送信 ${summary.sent} 件` +
        (summary.removed > 0 ? `、解除済みを ${summary.removed} 件削除` : "") +
        (summary.failed.length > 0 ? `、失敗：${summary.failed.map((f) => `${f.endpointHost}（${f.reason}）`).join("、")}` : ""),
    );
  };

  return (
    <section class="card">
      <h2>プッシュ通知</h2>
      {state === "unsupported" && <p class="muted">この画面では使えない（iPhone ではホーム画面に追加して開く）</p>}
      {state === "loading" && <p class="muted">確認中…</p>}
      {state === "denied" && <p class="muted">通知が拒否されている。設定アプリの通知から、このアプリを許可する</p>}
      {state === "off" && (
        <button class="primary" onClick={subscribe}>
          この端末で通知を受け取る
        </button>
      )}
      {state === "on" && (
        <>
          <p>この端末で受け取っている</p>
          <div class="actions">
            <button onClick={test}>テスト通知を送る</button>
            <button onClick={unsubscribe}>受け取りをやめる</button>
          </div>
        </>
      )}
      {message && <p class="note">{message}</p>}
    </section>
  );
}

const notificationFilters = [
  { id: "all", label: "すべて" },
  { id: "session-manager", label: "ログイン" },
  { id: "agent-cron", label: "予約作業" },
] as const satisfies readonly { id: "all" | BoundaryNotification["source"]; label: string }[];
type NotificationFilter = (typeof notificationFilters)[number]["id"];

function Notifications({ active }: { active: boolean }) {
  const [items, setItems] = useState<BoundaryNotification[] | null>(null);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  // 編集中だけ、選ぶ欄と削除のボタンを出す（iOS の「編集」と同じ形。ふだんの一覧で押し間違えて消さないように）
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await client.api.notifications.$get();
    if (res.ok) setItems((await res.json()).notifications);
  }, []);
  // 画面を開くたびに読み直す（開いている間に届いた通知も出す）
  useEffect(() => {
    if (!active) return;
    void load();
  }, [active, load]);
  useEffect(() => {
    if (!active) setEditing(false);
  }, [active]);
  useEffect(() => setSelected(new Set()), [editing, filter]);

  if (items === null) return null;
  const shown = filter === "all" ? items : items.filter((n) => n.source === filter);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const allSelected = shown.length > 0 && shown.every((n) => selected.has(n.id));
  const remove = async () => {
    setError(null);
    // 消した通知は戻せないので、件数を見せて確かめる
    if (!confirm(`${selected.size} 件の通知を削除する（元に戻せない）`)) return;
    const res = await client.api.notifications.delete.$post({ json: { ids: [...selected] } });
    if (!res.ok) return setError(await errorText(res));
    setEditing(false);
    await load();
  };

  return (
    <>
      {/* 同じ通知の一覧を、どこから来たかで絞り込む */}
      <div class="segmented" role="tablist">
        {notificationFilters.map((f) => (
          <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      <div class="toolbar">
        {editing ? (
          <>
            <button class="link" onClick={() => setSelected(allSelected ? new Set() : new Set(shown.map((n) => n.id)))}>
              {allSelected ? "選択を解除" : "すべて選択"}
            </button>
            <button class="link" onClick={() => setEditing(false)}>
              完了
            </button>
          </>
        ) : (
          <>
            <span />
            <button class="link" onClick={() => setEditing(true)} disabled={shown.length === 0}>
              編集
            </button>
          </>
        )}
      </div>
      <section class="card">
        {shown.length === 0 ? (
          <p class="muted">まだない</p>
        ) : (
          <ul class="list">
            {shown.map((n) => (
              <li key={n.id} class={`sev-${n.severity}`}>
                <label class={editing ? "check" : undefined}>
                  {editing && <input type="checkbox" checked={selected.has(n.id)} onChange={() => toggle(n.id)} />}
                  <span class="grow">
                    <span class="row">
                      <span class="n-title grow">{n.title}</span>
                      <time class="muted" dateTime={n.createdAt}>
                        {new Date(n.createdAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </time>
                    </span>
                    {n.body && <span class="n-body">{n.body}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {error && <p class="error" role="alert">{error}</p>}
      </section>
      {editing && (
        <div class="actions">
          <button class="danger" onClick={remove} disabled={selected.size === 0}>
            {selected.size > 0 ? `${selected.size} 件を削除` : "削除"}
          </button>
        </div>
      )}
    </>
  );
}

function Screenshot() {
  const [src, setSrc] = useState<string | null>(null);
  const [takenAt, setTakenAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const take = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await client.api.screenshot.$get();
      if (!res.ok) return setError(await errorText(res));
      const url = URL.createObjectURL(await res.blob());
      setSrc((old) => {
        if (old) URL.revokeObjectURL(old);
        return url;
      });
      setTakenAt(new Date());
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="card">
      <button class={src ? "" : "primary"} onClick={take} disabled={busy}>
        {busy ? "撮影中…" : src ? "撮り直す" : "スクショを撮る"}
      </button>
      {error && <p class="error" role="alert">{error}</p>}
      {src && (
        <figure class="shot">
          <a href={src} target="_blank" rel="noopener">
            <img src={src} alt="サーバーの画面" />
          </a>
          {takenAt && <figcaption>{takenAt.toLocaleTimeString("ja-JP")} に撮影</figcaption>}
        </figure>
      )}
    </section>
  );
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

type Entry = { name: string; kind: "dir" | "file"; size: number; modifiedAt: string };

function Files() {
  const [roots, setRoots] = useState<{ id: string; name: string }[] | null>(null);
  const [root, setRoot] = useState<string | null>(null);
  const [path, setPath] = useState<string[]>([]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await client.api.files.roots.$get();
      if (res.ok) setRoots((await res.json()).roots);
    })();
  }, []);

  useEffect(() => {
    if (root === null) return;
    setEntries(null);
    setError(null);
    void (async () => {
      const res = await client.api.files.list.$get({ query: { root, path: path.join("/") } });
      if (!res.ok) return setError(await errorText(res));
      setEntries((await res.json()).entries);
    })();
  }, [root, path]);

  if (roots === null) return null;
  return (
    <section class="card">
      {roots.length === 0 ? (
        <p class="muted">公開しているフォルダはない（設定の downloadRoots）</p>
      ) : (
        <div class="chips">
          {roots.map((r) => (
            <button
              key={r.id}
              aria-pressed={root === r.id}
              onClick={() => {
                setRoot(r.id);
                setPath([]);
              }}
            >
              {r.name}
            </button>
          ))}
        </div>
      )}
      {root !== null && (
        <>
          <div class="crumbs">
            {path.length > 0 && (
              <button class="link" onClick={() => setPath(path.slice(0, -1))}>
                ‹ 上へ
              </button>
            )}
            <span class="ellipsis">{[roots.find((r) => r.id === root)?.name ?? root, ...path].join(" / ")}</span>
          </div>
          {error && <p class="error" role="alert">{error}</p>}
          {entries === null && !error && <p class="note">読み込み中…</p>}
          {entries && (
            <ul class="list">
              {entries.length === 0 && <li class="muted">空</li>}
              {entries.map((e) =>
                e.kind === "dir" ? (
                  <li key={e.name}>
                    <button class="link" onClick={() => setPath([...path, e.name])}>
                      {e.name}/
                    </button>
                  </li>
                ) : (
                  <li key={e.name} class="row">
                    <a
                      class="grow ellipsis"
                      href={client.api.files.download.$url({ query: { root, path: [...path, e.name].join("/") } }).toString()}
                      download={e.name}
                    >
                      {e.name}
                    </a>
                    <span class="muted">{formatSize(e.size)}</span>
                  </li>
                ),
              )}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

const root = document.getElementById("app");
if (root === null) throw new Error("#app がない");
render(<App />, root);
