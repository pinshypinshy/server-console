import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { hc } from "hono/client";
import type { AppType } from "../server/app.ts";
import type { Site, SiteState } from "../shared/boundary.ts";

const client = hc<AppType>("/");

const stateLabel: Record<SiteState, string> = {
  logged_in: "ログイン済み",
  logged_out: "切れている",
  logging_in: "ログイン中",
  failed: "失敗（自動ログイン停止中）",
  needs_human: "操作が必要",
  unknown: "未確認",
};

function SiteList() {
  const [sites, setSites] = useState<Site[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await client.api.sites.$get();
      if (!res.ok) {
        setError(`HTTP ${res.status}`);
        return;
      }
      const body = await res.json();
      if (body.ok) setSites(body.sites);
      else setError(body.error.message);
    })();
  }, []);

  if (error !== null) return <p role="alert">{error}</p>;
  if (sites === null) return <p>読み込み中…</p>;
  return (
    <ul>
      {sites.map((s) => (
        <li key={s.id}>
          {s.displayName}：{stateLabel[s.state]}
        </li>
      ))}
    </ul>
  );
}

const root = document.getElementById("app");
if (root === null) throw new Error("#app がない");
render(<SiteList />, root);
