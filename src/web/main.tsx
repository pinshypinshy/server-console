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

  if (me.kind === "loading") return <p>読み込み中…</p>;
  if (me.kind === "unavailable") return <p role="alert">{me.message}</p>;
  if (!me.authenticated) {
    return me.hasCredentials ? <Login onDone={refresh} /> : <Register bootstrap onDone={refresh} />;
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
    <main>
      <h1>server-console</h1>
      <button onClick={login}>パスキーでログイン</button>
      {error && <p role="alert">{error}</p>}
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
    <section>
      <h2>{bootstrap ? "最初のパスキーを登録" : "この端末のパスキーを追加"}</h2>
      {bootstrap && (
        <label>
          登録コード（サーバーのログに出る）
          <input value={code} onInput={(e) => setCode(e.currentTarget.value)} autocomplete="one-time-code" />
        </label>
      )}
      <label>
        端末の名前
        <input value={label} onInput={(e) => setLabel(e.currentTarget.value)} placeholder="例：phone" />
      </label>
      <button onClick={register} disabled={label.trim() === "" || (bootstrap && code.trim() === "")}>
        登録
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function Home({ onLogout }: { onLogout: () => void }) {
  const [adding, setAdding] = useState(false);
  const logout = async () => {
    await client.auth.logout.$post();
    onLogout();
  };
  return (
    <main>
      <h1>server-console</h1>
      <Sites />
      <Push />
      <Notifications />
      <Screenshot />
      <Files />
      <section>
        {adding ? <Register bootstrap={false} onDone={() => setAdding(false)} /> : <button onClick={() => setAdding(true)}>パスキーを追加</button>}
        <button onClick={logout}>ログアウト</button>
      </section>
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
    <section>
      <h2>ログイン状態</h2>
      {error && <p role="alert">{error}</p>}
      {sites === null ? (
        !error && <p>読み込み中…</p>
      ) : (
        <ul>
          {sites.map((s) => (
            <li key={s.id}>
              <label>
                <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                {s.displayName}：{stateLabel[s.state]}
              </label>
              {s.lastError && <small>（{s.lastError}）</small>}
            </li>
          ))}
        </ul>
      )}
      <button onClick={login} disabled={selected.size === 0}>
        選んだサイトにログイン
      </button>
      <button onClick={() => void load()}>更新</button>
      {message && <p>{message}</p>}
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
    <section>
      <h2>プッシュ通知</h2>
      {state === "unsupported" && <p>この画面では使えない（iPhone ではホーム画面に追加して開く）</p>}
      {state === "loading" && <p>確認中…</p>}
      {state === "denied" && <p>通知が拒否されている。設定アプリの通知から、このアプリを許可する</p>}
      {state === "off" && <button onClick={subscribe}>この端末で通知を受け取る</button>}
      {state === "on" && (
        <>
          <p>この端末で受け取る設定になっている</p>
          <button onClick={test}>テスト通知を送る</button>
          <button onClick={unsubscribe}>受け取りをやめる</button>
        </>
      )}
      {message && <p>{message}</p>}
    </section>
  );
}

function Notifications() {
  const [items, setItems] = useState<BoundaryNotification[] | null>(null);
  useEffect(() => {
    void (async () => {
      const res = await client.api.notifications.$get();
      if (res.ok) setItems((await res.json()).notifications);
    })();
  }, []);
  if (items === null) return null;
  return (
    <section>
      <h2>通知</h2>
      {items.length === 0 ? (
        <p>まだない</p>
      ) : (
        <ul>
          {items.map((n) => (
            <li key={n.id}>
              <strong>{n.title}</strong> <time dateTime={n.createdAt}>{new Date(n.createdAt).toLocaleString("ja-JP")}</time>
              <div>{n.body}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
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
    <section>
      <h2>サーバーの画面</h2>
      <button onClick={take} disabled={busy}>
        {busy ? "撮影中…" : src ? "撮り直す" : "スクショを撮る"}
      </button>
      {error && <p role="alert">{error}</p>}
      {src && (
        <figure>
          <a href={src} target="_blank" rel="noopener">
            <img src={src} alt="サーバーの画面" style={{ maxWidth: "100%" }} />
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
    <section>
      <h2>ダウンロード</h2>
      {roots.length === 0 ? (
        <p>公開しているフォルダはない（設定の downloadRoots）</p>
      ) : (
        <p>
          {roots.map((r) => (
            <button
              key={r.id}
              onClick={() => {
                setRoot(r.id);
                setPath([]);
              }}
              disabled={root === r.id && path.length === 0}
            >
              {r.name}
            </button>
          ))}
        </p>
      )}
      {root !== null && (
        <>
          <p>
            {[roots.find((r) => r.id === root)?.name ?? root, ...path].join(" / ")}
            {path.length > 0 && <button onClick={() => setPath(path.slice(0, -1))}>上へ</button>}
          </p>
          {error && <p role="alert">{error}</p>}
          {entries === null && !error && <p>読み込み中…</p>}
          {entries && (
            <ul>
              {entries.length === 0 && <li>空</li>}
              {entries.map((e) =>
                e.kind === "dir" ? (
                  <li key={e.name}>
                    <button onClick={() => setPath([...path, e.name])}>{e.name}/</button>
                  </li>
                ) : (
                  <li key={e.name}>
                    <a href={client.api.files.download.$url({ query: { root, path: [...path, e.name].join("/") } }).toString()} download={e.name}>
                      {e.name}
                    </a>{" "}
                    <small>
                      {formatSize(e.size)}・{new Date(e.modifiedAt).toLocaleString("ja-JP")}
                    </small>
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
