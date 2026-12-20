// LLM（llm-gateway）のキーと使用量の画面（docs/design.md「LLM のキーと使用量」）。
// 値は llm-gateway の管理の窓口から server-console のサーバーを通して取る。金額は API の料金に換算した USD。
import { useCallback, useEffect, useState } from "preact/hooks";
import type { LlmKey, LlmKeyUsage, LlmTotals } from "../shared/llm-gateway.ts";
import { client, errorText } from "./api.ts";

type Overview = { now: string; keys: LlmKey[]; usage: LlmKeyUsage[] };

export function Llm({ active }: { active: boolean }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // 発行したキーそのもの。この画面を離れたら消す（あとから見られる場所に残さない）
  const [issued, setIssued] = useState<{ name: string; secret: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await client.api.llm.$get();
      if (!res.ok) return setError(await errorText(res));
      setError(null);
      setData(await res.json());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void load();
    else setIssued(null);
  }, [active, load]);

  return (
    <>
      <div class="toolbar">
        <span class="muted">{data ? `${new Date(data.now).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} 時点` : ""}</span>
        <button class="link" onClick={load} disabled={loading}>
          {loading ? "読み込み中…" : "更新"}
        </button>
      </div>
      {error && (
        <section class="card">
          <p class="error" role="alert">
            {error}
          </p>
        </section>
      )}
      {issued && <Issued {...issued} onClose={() => setIssued(null)} />}
      {data?.keys.map((k) => (
        <KeyCard
          key={`${k.name}:${k.created}`}
          llmKey={k}
          now={data.now}
          usage={data.usage.find((u) => u.name === k.name && u.created === k.created) ?? null}
          onChanged={load}
        />
      ))}
      {data && data.keys.length === 0 && (
        <section class="card">
          <p class="muted">キーはまだない</p>
        </section>
      )}
      {data && (
        <IssueForm
          onIssued={(name, secret) => {
            setIssued({ name, secret });
            void load();
            scrollTo(0, 0);
          }}
        />
      )}
    </>
  );
}

function Issued({ name, secret, onClose }: { name: string; secret: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(secret);
    setCopied(true);
  };
  return (
    <section class="card issued">
      <h2>発行した：{name}</h2>
      <p class="note">キーは今しか見られない（この画面を離れると消える）。コピーして、使う端末に入れる。</p>
      <code class="secret">{secret}</code>
      <div class="actions">
        <button class="primary" onClick={copy}>
          {copied ? "コピーした" : "コピー"}
        </button>
        <button onClick={onClose}>閉じる</button>
      </div>
    </section>
  );
}

function IssueForm({ onIssued }: { onIssued: (name: string, secret: string) => void }) {
  const [name, setName] = useState("");
  const [webSearch, setWebSearch] = useState(false);
  const [expiry, setExpiry] = useState<ExpiryChoice>({ preset: "none", date: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    const expires = expiresOf(expiry);
    if (expires === undefined) return setError("期限の日付を選ぶ");
    setBusy(true);
    setError(null);
    try {
      const res = await client.api.llm.keys.$post({ json: { name, webSearch, expires } });
      if (!res.ok) return setError(await errorText(res));
      const body = await res.json();
      setName("");
      setWebSearch(false);
      setExpiry({ preset: "none", date: "" });
      onIssued(body.key.name, body.secret);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="card">
      <h2>キーを発行</h2>
      <form onSubmit={submit}>
        <label class="field">
          名前（英小文字・数字・ハイフン）
          <input
            value={name}
            onInput={(e) => setName(e.currentTarget.value)}
            autocapitalize="off"
            autocomplete="off"
            spellcheck={false}
            placeholder="phone"
          />
        </label>
        <label class="check">
          <input type="checkbox" checked={webSearch} onChange={(e) => setWebSearch(e.currentTarget.checked)} />
          Web 検索を使える
        </label>
        <ExpiryPicker value={expiry} onChange={setExpiry} />
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
        <div class="actions">
          <button class="primary" type="submit" disabled={busy || name === ""}>
            {busy ? "発行中…" : "発行"}
          </button>
        </div>
      </form>
    </section>
  );
}

function KeyCard({ llmKey, now, usage, onChanged }: { llmKey: LlmKey; now: string; usage: LlmKeyUsage | null; onChanged: () => void }) {
  const [mode, setMode] = useState<"view" | "limits" | "expiry" | "revoke">("view");
  // 期限を過ぎたかは、窓口が答えた時刻で決める（端末の時計がずれていても、llm-gateway と同じ判断にする）
  const expired = llmKey.expires !== null && Date.parse(llmKey.expires) <= Date.parse(now);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const revoke = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await client.api.llm.keys[":name"].$delete({ param: { name: llmKey.name } });
      if (!res.ok) return setError(await errorText(res));
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="card">
      <div class="row">
        <h3 class="grow ellipsis key-name">{llmKey.name}</h3>
        {llmKey.webSearch && <span class="badge">Web 検索</span>}
      </div>
      <p class="muted">
        {new Date(llmKey.created).toLocaleDateString("ja-JP")} に発行・
        {llmKey.expires === null ? "期限なし" : expired ? "" : `${formatDateTime(llmKey.expires)} まで`}
        {expired && <span class="reached-label">⚠ 期限切れ（{formatDateTime(llmKey.expires!)}）。このキーは使えない</span>}
      </p>
      {usage ? (
        <>
          <WindowMeter label="5時間" window={usage.fiveHour} idle="まだ使っていない" />
          <WindowMeter label="1週間" window={usage.weekly} idle="" />
          <Breakdown fiveHour={usage.fiveHour.totals} weekly={usage.weekly.totals} />
          <DailyChart hourly={usage.hourly} />
        </>
      ) : (
        <p class="note">使用量を読めない</p>
      )}
      {mode === "limits" && (
        <LimitsForm
          llmKey={llmKey}
          onDone={(changed) => {
            setMode("view");
            if (changed) onChanged();
          }}
        />
      )}
      {mode === "expiry" && (
        <ExpiryForm
          llmKey={llmKey}
          onDone={(changed) => {
            setMode("view");
            if (changed) onChanged();
          }}
        />
      )}
      {mode === "revoke" && (
        <div class="confirm">
          <p>{llmKey.name} を失効させる？このキーを使う端末からは、すぐに使えなくなる。元に戻せない。</p>
          <div class="actions">
            <button class="danger" onClick={revoke} disabled={busy}>
              {busy ? "失効中…" : "失効させる"}
            </button>
            <button onClick={() => setMode("view")} disabled={busy}>
              やめる
            </button>
          </div>
        </div>
      )}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {mode === "view" && (
        <div class="actions">
          <button onClick={() => setMode("limits")}>上限を変える</button>
          <button onClick={() => setMode("expiry")}>{expired ? "期限を延ばす" : "期限を変える"}</button>
          <button class="danger-text" onClick={() => setMode("revoke")}>
            失効させる
          </button>
        </div>
      )}
    </section>
  );
}

function formatUsd(v: number): string {
  if (v === 0) return "$0";
  return v < 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`;
}

function formatReset(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  return sameDay ? `${time} に戻る` : `${d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" })} ${time} に戻る`;
}

/** 枠の使用額を上限と比べる。上限がなければ、金額だけを出す */
function WindowMeter({ label, window: w, idle }: { label: string; window: LlmKeyUsage["fiveHour"]; idle: string }) {
  const cost = w.totals.costUsd;
  const ratio = w.limitUsd === null ? null : w.limitUsd === 0 ? 1 : Math.min(cost / w.limitUsd, 1);
  const reached = w.limitUsd !== null && cost >= w.limitUsd;
  return (
    <div class="meter-block">
      <div class="row">
        <span>{label}</span>
        <span class="num">
          {formatUsd(cost)}
          <span class="muted"> / {w.limitUsd === null ? "上限なし" : formatUsd(w.limitUsd)}</span>
        </span>
      </div>
      {ratio !== null && (
        <div
          class={`meter${reached ? " reached" : ""}`}
          role="meter"
          aria-label={`${label}の使用額`}
          aria-valuemin={0}
          aria-valuemax={w.limitUsd!}
          aria-valuenow={Math.min(cost, w.limitUsd!)}
        >
          <div style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      <p class="muted">
        {reached && <span class="reached-label">⚠ 上限に達した。</span>}
        {w.resetsAt ? formatReset(w.resetsAt) : idle}
      </p>
    </div>
  );
}

const breakdownRows: { key: keyof LlmTotals; label: string }[] = [
  { key: "input", label: "入力" },
  { key: "cacheRead", label: "キャッシュの読み込み" },
  { key: "cacheWrite5m", label: "キャッシュの書き込み（5分）" },
  { key: "cacheWrite1h", label: "キャッシュの書き込み（1時間）" },
  { key: "output", label: "出力" },
  { key: "requests", label: "リクエスト" },
];

function Breakdown({ fiveHour, weekly }: { fiveHour: LlmTotals; weekly: LlmTotals }) {
  return (
    <details class="more">
      <summary>トークンの内訳</summary>
      <table class="table">
        <thead>
          <tr>
            <th />
            <th>5時間</th>
            <th>1週間</th>
          </tr>
        </thead>
        <tbody>
          {breakdownRows.map((r) => (
            <tr key={r.key}>
              <th>{r.label}</th>
              <td>{fiveHour[r.key].toLocaleString("ja-JP")}</td>
              <td>{weekly[r.key].toLocaleString("ja-JP")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

const DAYS = 35;

type Day = { date: Date; costUsd: number; requests: number };

/** 1時間ごとの記録を、この端末の時刻で日ごとにまとめる。使っていない日も0として並べる（古い順） */
function toDays(hourly: LlmKeyUsage["hourly"]): Day[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days: Day[] = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    days.push({ date: d, costUsd: 0, requests: 0 });
  }
  const index = new Map(days.map((d, i) => [d.date.toDateString(), i]));
  for (const h of hourly) {
    const i = index.get(new Date(h.hour).toDateString());
    if (i === undefined) continue;
    days[i]!.costUsd += h.costUsd;
    days[i]!.requests += h.requests;
  }
  return days;
}

const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;

/** 直近35日の、日ごとの使用額。1つの系列なので凡例は付けない。棒を触るとその日の値を出す */
function DailyChart({ hourly }: { hourly: LlmKeyUsage["hourly"] }) {
  const days = toDays(hourly);
  const [selected, setSelected] = useState<number | null>(null);
  const max = Math.max(...days.map((d) => d.costUsd));
  const total = days.reduce((s, d) => s + d.costUsd, 0);
  const W = 350;
  const H = 72;
  const slot = W / DAYS;
  const barW = slot - 2; // 隣の棒との間に 2px のすき間
  const sel = selected === null ? null : days[selected]!;
  // 使っていなければ、空のグラフではなく一言で済ませる
  if (days.every((d) => d.requests === 0)) return <p class="note">この35日は使っていない</p>;
  return (
    <figure class="daily">
      <figcaption class="row">
        <span class="muted">日ごとの使用額（35日）</span>
        <span class="num">{sel ? `${md(sel.date)} ${formatUsd(sel.costUsd)}・${sel.requests}回` : `計 ${formatUsd(total)}`}</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H + 1}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`直近35日の日ごとの使用額。最大 ${formatUsd(max)}`}
        onPointerLeave={() => setSelected(null)}
      >
        <line x1="0" x2={W} y1={H + 0.5} y2={H + 0.5} class="baseline" />
        {days.map((d, i) => {
          const h = max === 0 ? 0 : (d.costUsd / max) * (H - 4);
          const x = i * slot + 1;
          const r = Math.min(2, h / 2, barW / 2);
          // 上だけを丸め、下は基準線に揃える
          const path =
            h === 0
              ? ""
              : `M${x},${H} V${H - h + r} Q${x},${H - h} ${x + r},${H - h} H${x + barW - r} Q${x + barW},${H - h} ${x + barW},${H - h + r} V${H} Z`;
          return (
            <g key={i}>
              {path && <path d={path} class={selected === i ? "bar on" : "bar"} />}
              {/* 触れる範囲は棒より広く、高さいっぱいにする */}
              <rect
                x={i * slot}
                y="0"
                width={slot}
                height={H + 1}
                fill="transparent"
                onPointerEnter={() => setSelected(i)}
                onPointerDown={() => setSelected(i)}
              />
            </g>
          );
        })}
      </svg>
      <div class="row axis muted">
        <span>{md(days[0]!.date)}</span>
        <span>最大 {formatUsd(max)}</span>
        <span>今日</span>
      </div>
      <details class="more">
        <summary>日ごとの表</summary>
        <table class="table">
          <thead>
            <tr>
              <th>日</th>
              <th>使用額</th>
              <th>リクエスト</th>
            </tr>
          </thead>
          <tbody>
            {days
              .filter((d) => d.requests > 0)
              .reverse()
              .map((d) => (
                <tr key={d.date.toISOString()}>
                  <th>{md(d.date)}</th>
                  <td>{formatUsd(d.costUsd)}</td>
                  <td>{d.requests}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** 空欄は上限なし。変えなかった枠も送る（画面に出ている値がそのまま保存される） */
function LimitsForm({ llmKey, onDone }: { llmKey: LlmKey; onDone: (changed: boolean) => void }) {
  const [fiveHour, setFiveHour] = useState(llmKey.limits.fiveHourUsd?.toString() ?? "");
  const [weekly, setWeekly] = useState(llmKey.limits.weeklyUsd?.toString() ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parse = (s: string): number | null | undefined => {
    const t = s.trim();
    if (t === "") return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const save = async (e: Event) => {
    e.preventDefault();
    const f = parse(fiveHour);
    const w = parse(weekly);
    if (f === undefined || w === undefined) return setError("上限は0以上の金額にする（空欄は上限なし）");
    setBusy(true);
    setError(null);
    try {
      const res = await client.api.llm.keys[":name"].limits.$put({
        param: { name: llmKey.name },
        json: { fiveHourUsd: f, weeklyUsd: w },
      });
      if (!res.ok) return setError(await errorText(res));
      onDone(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="confirm" onSubmit={save}>
      <label class="field">
        5時間の上限（USD）
        <input inputMode="decimal" value={fiveHour} onInput={(e) => setFiveHour(e.currentTarget.value)} placeholder="上限なし" />
      </label>
      <label class="field">
        1週間の上限（USD）
        <input inputMode="decimal" value={weekly} onInput={(e) => setWeekly(e.currentTarget.value)} placeholder="上限なし" />
      </label>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button class="primary" type="submit" disabled={busy}>
          {busy ? "保存中…" : "保存"}
        </button>
        <button type="button" onClick={() => onDone(false)} disabled={busy}>
          やめる
        </button>
      </div>
    </form>
  );
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("ja-JP")} ${d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}`;
}

/** 期限の選び方。期間は、送るときの時刻から数える。日付は、この端末の時刻でその日の終わり（翌日 0:00）まで使える */
// 期間の値は時間数
type ExpiryChoice = { preset: "none" | "2" | "6" | "12" | "24" | "168" | "720" | "2160" | "date"; date: string };

const presets: { value: ExpiryChoice["preset"]; label: string }[] = [
  { value: "none", label: "期限なし" },
  { value: "2", label: "2時間" },
  { value: "6", label: "6時間" },
  { value: "12", label: "12時間" },
  { value: "24", label: "1日" },
  { value: "168", label: "7日" },
  { value: "720", label: "30日" },
  { value: "2160", label: "90日" },
  { value: "date", label: "日付を指定" },
];

/** null は期限なし。日付を選んでいなければ undefined */
function expiresOf(c: ExpiryChoice): string | null | undefined {
  if (c.preset === "none") return null;
  if (c.preset !== "date") return new Date(Date.now() + Number(c.preset) * 3_600_000).toISOString();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(c.date);
  if (!m) return undefined;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).toISOString();
}

function ExpiryPicker({ value, onChange }: { value: ExpiryChoice; onChange: (c: ExpiryChoice) => void }) {
  return (
    <>
      <label class="field">
        使用期限
        <select value={value.preset} onChange={(e) => onChange({ ...value, preset: e.currentTarget.value as ExpiryChoice["preset"] })}>
          {presets.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      {value.preset === "date" && (
        <label class="field">
          この日まで使える
          <input type="date" value={value.date} onInput={(e) => onChange({ ...value, date: e.currentTarget.value })} />
        </label>
      )}
    </>
  );
}

function ExpiryForm({ llmKey, onDone }: { llmKey: LlmKey; onDone: (changed: boolean) => void }) {
  const [expiry, setExpiry] = useState<ExpiryChoice>({ preset: llmKey.expires === null ? "none" : "720", date: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: Event) => {
    e.preventDefault();
    const expires = expiresOf(expiry);
    if (expires === undefined) return setError("期限の日付を選ぶ");
    setBusy(true);
    setError(null);
    try {
      const res = await client.api.llm.keys[":name"].expiry.$put({ param: { name: llmKey.name }, json: { expires } });
      if (!res.ok) return setError(await errorText(res));
      onDone(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="confirm" onSubmit={save}>
      <p class="muted">今の期限：{llmKey.expires === null ? "なし" : formatDateTime(llmKey.expires)}</p>
      <ExpiryPicker value={expiry} onChange={setExpiry} />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button class="primary" type="submit" disabled={busy}>
          {busy ? "保存中…" : "保存"}
        </button>
        <button type="button" onClick={() => onDone(false)} disabled={busy}>
          やめる
        </button>
      </div>
    </form>
  );
}
