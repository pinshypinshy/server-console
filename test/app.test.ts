import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testClient } from "hono/testing";
import { createApp, type AppDeps } from "../src/server/app.ts";
import { readStatus } from "../src/server/status.ts";
import { CredentialStore } from "../src/server/auth/store.ts";
import { AuthService } from "../src/server/auth/service.ts";
import { fakeWebAuthn } from "./helpers/fake-webauthn.ts";
import { STATUS_FIXTURE } from "./helpers/fixtures.ts";

const ORIGIN = "https://example-host.tail0000.ts.net";

async function enabledAuth(allowedTailscaleLogins?: string[]) {
  const store = await CredentialStore.open(join(await mkdtemp(join(tmpdir(), "sc-app-")), "credentials.json"));
  const service = new AuthService({ rpId: "example-host.tail0000.ts.net", origin: ORIGIN, store, webauthn: fakeWebAuthn() });
  return { kind: "enabled" as const, service, origin: ORIGIN, allowedTailscaleLogins };
}

function deps(auth: AppDeps["auth"], over: Partial<AppDeps> = {}): AppDeps {
  return {
    auth,
    readStatus: () => readStatus(STATUS_FIXTURE),
    kickstart: async (ids, known) =>
      ids.map((siteId) => (known.has(siteId) ? { siteId, ok: true as const } : { siteId, ok: false as const, message: "x" })),
    listNotifications: async () => [],
    deleteNotifications: async (ids) => ids.length,
    push: {
      publicKey: "test-public-key",
      subscriptionCount: () => 0,
      subscribe: async () => {},
      unsubscribe: async () => {},
      sendAll: async () => ({ sent: 0, removed: 0, failed: [] }),
    },
    screenshot: { take: async () => ({ ok: true as const, image: Buffer.from([0xff, 0xd8, 0xff]) }) },
    downloadRoots: async () => [],
    llm: null,
    ...over,
  };
}

/** 最初のパスキーを登録コードで登録し、セッションの cookie を返す。 */
async function registerFirst(app: ReturnType<typeof createApp>, service: AuthService): Promise<string> {
  const code = service.issueBootstrapCode();
  assert.ok(code);
  const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
  const opt = await app.request("/auth/register/options", { method: "POST", headers, body: JSON.stringify({ code }) });
  assert.equal(opt.status, 200);
  const challenge = opt.headers.get("set-cookie")!.split(";")[0]!;
  const ver = await app.request("/auth/register/verify", {
    method: "POST",
    headers: { ...headers, cookie: challenge },
    body: JSON.stringify({ code, label: "phone", response: fakeWebAuthn.registrationResponse("cred-1") }),
  });
  assert.equal(ver.status, 200, await ver.clone().text());
  const session = ver.headers.getSetCookie().find((s) => s.startsWith("__Host-sc_session="));
  assert.ok(session);
  return session.split(";")[0]!;
}

test("認証の設定がなければ、API も認証の経路も 503", async () => {
  const app = createApp(deps({ kind: "disabled", reason: "config.json がない" }));
  assert.equal((await app.request("/api/sites")).status, 503);
  assert.equal((await app.request("/auth/me")).status, 503);
  assert.equal((await app.request("/auth/login/options", { method: "POST" })).status, 503);
});

test("ログインしていなければ API は 401", async () => {
  const c = testClient(createApp(deps(await enabledAuth())));
  assert.equal((await c.api.sites.$get()).status, 401);
  assert.equal((await c.api.login.$post({ json: { siteIds: ["example-sso"] } })).status, 401);
});

test("登録コードで最初のパスキーを登録すると、そのセッションで API が使える", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth));
  const cookie = await registerFirst(app, auth.service);
  const res = await app.request("/api/sites", { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sites.length, 4);
});

test("ログインの依頼は status.json にあるサイトだけを起動に回す", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth));
  const cookie = await registerFirst(app, auth.service);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ siteIds: ["example-sso", "nope"] }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.results.map((r: { ok: boolean }) => r.ok), [true, false]);
});

test("ログインの依頼の形が違えば 400", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth));
  const cookie = await registerFirst(app, auth.service);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ siteIds: [] }),
  });
  assert.equal(res.status, 400);
});

test("status.json がなければ、その旨を返す", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth, { readStatus: () => readStatus("fixtures/none.json") }));
  const cookie = await registerFirst(app, auth.service);
  const body = await (await app.request("/api/sites", { headers: { cookie } })).json();
  assert.equal(body.ok, false);
  assert.equal(body.error.kind, "missing");
});

test("Tailscale の利用者を絞ると、ヘッダーがないか違う利用者なら 403", async () => {
  const app = createApp(deps(await enabledAuth(["someone@example.com"])));
  assert.equal((await app.request("/auth/me")).status, 403);
  assert.equal((await app.request("/auth/me", { headers: { "Tailscale-User-Login": "other@example.com" } })).status, 403);
  assert.equal((await app.request("/auth/me", { headers: { "Tailscale-User-Login": "someone@example.com" } })).status, 200);
});

test("別のサイトからのフォーム送信は CSRF として弾く", async () => {
  const app = createApp(deps(await enabledAuth()));
  const res = await app.request("/auth/logout", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    body: "",
  });
  assert.equal(res.status, 403);
});

test("パスキーの応答の形でなければ 400", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth));
  const code = auth.service.issueBootstrapCode()!;
  const res = await app.request("/auth/register/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ code, label: "phone", response: { id: "x", type: "public-key" } }),
  });
  assert.equal(res.status, 400);
});

test("画面に返すエラーに、サーバーのファイルの場所を含めない", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth, { readStatus: () => readStatus("/nonexistent-dir/status.json") }));
  const cookie = await registerFirst(app, auth.service);
  const text = await (await app.request("/api/sites", { headers: { cookie } })).text();
  assert.equal(text.includes("/nonexistent-dir"), false);
  const disabled = await createApp(deps({ kind: "disabled", reason: "/secret/path がない" })).request("/api/sites");
  assert.equal((await disabled.text()).includes("/secret/path"), false);
});

test("プッシュの購読の形が違えば 400、ログインしていなければ 401", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth));
  assert.equal((await app.request("/api/push/key")).status, 401);
  const cookie = await registerFirst(app, auth.service);
  const res = await app.request("/api/push/subscribe", {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ subscription: { endpoint: "http://web.push.apple.com/x", keys: { p256dh: "p", auth: "a" } } }),
  });
  assert.equal(res.status, 400);
  const key = await (await app.request("/api/push/key", { headers: { cookie } })).json();
  assert.equal(key.publicKey, "test-public-key");
});

test("スクショは JPEG をキャッシュさせずに返し、ログインしていなければ 401", async () => {
  const auth = await enabledAuth();
  const app = createApp(deps(auth));
  assert.equal((await app.request("/api/screenshot")).status, 401);
  const cookie = await registerFirst(app, auth.service);
  const res = await app.request("/api/screenshot", { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("ダウンロード：公開したフォルダの一覧とファイルを返し、知らない root は 404", async () => {
  const { mkdtemp: mk, writeFile: wf } = await import("node:fs/promises");
  const dir = await mk(join(tmpdir(), "sc-dl-"));
  await wf(join(dir, "a.txt"), "hello");
  const auth = await enabledAuth();
  const app = createApp(deps(auth, { downloadRoots: async () => [{ id: "pub", name: "公開", path: dir }] }));
  const cookie = await registerFirst(app, auth.service);
  const roots = await (await app.request("/api/files/roots", { headers: { cookie } })).json();
  assert.deepEqual(roots, { roots: [{ id: "pub", name: "公開" }] }); // 実際のパスは出さない
  const list = await (await app.request("/api/files/list?root=pub", { headers: { cookie } })).json();
  assert.equal(list.entries[0].name, "a.txt");
  const dl = await app.request("/api/files/download?root=pub&path=a.txt", { headers: { cookie } });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), "hello");
  assert.match(dl.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.equal((await app.request("/api/files/list?root=nope", { headers: { cookie } })).status, 404);
  assert.equal((await app.request("/api/files/download?root=pub&path=..%2F..%2Fetc%2Fpasswd", { headers: { cookie } })).status, 400);
});

test("通知の削除は uuid の配列だけを受け付け、ログインが要る", async () => {
  const auth = await enabledAuth();
  let got: readonly string[] = [];
  const app = createApp(deps(auth, { deleteNotifications: async (ids) => ((got = ids), ids.length) }));
  const id = "0b6f3c1e-0d55-4b8e-9a5c-1f0a2b3c4d01";
  const post = (body: unknown, cookie?: string) =>
    app.request("/api/notifications/delete", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
  assert.equal((await post({ ids: [id] })).status, 401);
  const cookie = await registerFirst(app, auth.service);
  const ok = await post({ ids: [id] }, cookie);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { deleted: 1 });
  assert.deepEqual(got, [id]);
  assert.equal((await post({ ids: ["../x"] }, cookie)).status, 400);
  assert.equal((await post({ ids: [] }, cookie)).status, 400);
});

test("LLM：ログインが要り、設定がなければ 503、発行の応答はキャッシュさせない", async () => {
  const auth = await enabledAuth();
  const key = { name: "phone", created: "2026-01-05T00:00:00.000Z", webSearch: false, limits: { fiveHourUsd: null, weeklyUsd: null }, expires: null };
  let limits: unknown;
  let issuedExpires: unknown;
  let expiry: unknown;
  const llm: NonNullable<AppDeps["llm"]> = {
    overview: async () => ({ ok: true, value: { now: "2026-01-05T00:00:00.000Z", keys: [key], usage: [] } }),
    issue: async (_name, _webSearch, e) => ((issuedExpires = e), { ok: true, value: { key, secret: "lgw-example" } }),
    revoke: async (name) => ({ ok: true, value: { revoked: name } }),
    setLimits: async (_name, l) => ((limits = l), { ok: true, value: { key } }),
    setExpiry: async (_name, e) => ((expiry = e), { ok: true, value: { key } }),
  };
  const app = createApp(deps(auth, { llm }));
  assert.equal((await app.request("/api/llm")).status, 401);
  const cookie = await registerFirst(app, auth.service);
  const headers = { cookie, "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" };
  assert.equal((await app.request("/api/llm", { headers })).status, 200);
  const issued = await app.request("/api/llm/keys", { method: "POST", headers, body: JSON.stringify({ name: "phone", webSearch: false, expires: "2026-02-01T00:00:00+09:00" }) });
  assert.equal(issued.status, 200);
  assert.equal(issuedExpires, "2026-02-01T00:00:00+09:00");
  assert.equal(issued.headers.get("cache-control"), "no-store");
  const put = await app.request("/api/llm/keys/phone/limits", { method: "PUT", headers, body: JSON.stringify({ weeklyUsd: 5 }) });
  assert.equal(put.status, 200);
  assert.deepEqual(limits, { weeklyUsd: 5 });
  const negative = await app.request("/api/llm/keys/phone/limits", { method: "PUT", headers, body: JSON.stringify({ weeklyUsd: -1 }) });
  assert.equal(negative.status, 400);
  const setExpiry = await app.request("/api/llm/keys/phone/expiry", { method: "PUT", headers, body: JSON.stringify({ expires: null }) });
  assert.equal(setExpiry.status, 200);
  assert.equal(expiry, null);
  // 期間や日付だけの値は、画面で日時にしてから送る
  for (const expires of ["30d", "2026-02-01"]) {
    const bad = await app.request("/api/llm/keys/phone/expiry", { method: "PUT", headers, body: JSON.stringify({ expires }) });
    assert.equal(bad.status, 400, expires);
  }
  assert.equal((await app.request("/api/llm/keys/phone", { method: "DELETE", headers })).status, 200);


  const offAuth = await enabledAuth();
  const off = createApp(deps(offAuth));
  const offCookie = await registerFirst(off, offAuth.service);
  assert.equal((await off.request("/api/llm", { headers: { cookie: offCookie } })).status, 503);
});
