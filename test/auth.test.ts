import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialStore } from "../src/server/auth/store.ts";
import { AuthService, SESSION_TTL_MS } from "../src/server/auth/service.ts";
import { authConfigSchema } from "../src/server/auth/config.ts";
import { fakeWebAuthn } from "./helpers/fake-webauthn.ts";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

const RP = "example-host.tail0000.ts.net";
const ORIGIN = `https://${RP}`;

async function setup(opts: { verify?: boolean } = {}) {
  const file = join(await mkdtemp(join(tmpdir(), "sc-auth-")), "credentials.json");
  const store = await CredentialStore.open(file);
  const calls = { registration: [] as unknown[], authentication: [] as unknown[] };
  let now = 1_000_000;
  const service = new AuthService({
    rpId: RP,
    origin: ORIGIN,
    store,
    webauthn: fakeWebAuthn({ ...opts, calls }),
    now: () => now,
  });
  return { file, store, service, calls, advance: (ms: number) => (now += ms) };
}

const regRes = (id: string) => fakeWebAuthn.registrationResponse(id) as unknown as RegistrationResponseJSON;
const authRes = (id: string) => fakeWebAuthn.authenticationResponse(id) as unknown as AuthenticationResponseJSON;

async function register(service: AuthService, code: string, id = "cred-1") {
  const o = await service.registrationOptions({ kind: "bootstrap", code });
  assert.ok(o.ok);
  return service.verifyRegistration({ kind: "bootstrap", code }, o.challengeId, regRes(id), "phone");
}

test("登録コードで1つ目を登録でき、ライブラリには正しい期待値を渡す", async () => {
  const { service, calls, store } = await setup();
  const code = service.issueBootstrapCode()!;
  const r = await register(service, code);
  assert.ok(r.ok);
  assert.ok(service.isSessionValid(r.sessionToken));
  assert.equal(store.list().length, 1);
  const call = calls.registration[0] as { expectedOrigin: string; expectedRPID: string; requireUserVerification: boolean; expectedChallenge: string };
  assert.equal(call.expectedOrigin, ORIGIN);
  assert.equal(call.expectedRPID, RP);
  assert.equal(call.requireUserVerification, true);
  assert.match(call.expectedChallenge, /^challenge-/);
});

test("登録コードは1回しか使えず、パスキーがあれば新しく出ない", async () => {
  const { service } = await setup();
  const code = service.issueBootstrapCode()!;
  assert.ok((await register(service, code)).ok);
  const again = await service.registrationOptions({ kind: "bootstrap", code });
  assert.equal(!again.ok && again.status, 403);
  assert.equal(service.issueBootstrapCode(), null);
});

test("登録コードは大文字小文字と前後の空白を問わない", async () => {
  const { service } = await setup();
  const code = service.issueBootstrapCode()!;
  assert.ok((await register(service, ` ${code.toLowerCase()} `)).ok);
});

test("違う登録コードを5回送るとコードは無効になる", async () => {
  const { service } = await setup();
  const code = service.issueBootstrapCode()!;
  for (let i = 0; i < 5; i++) {
    const r = await service.registrationOptions({ kind: "bootstrap", code: "WRONGWRONGWR" });
    assert.equal(!r.ok && r.status, 403);
  }
  const r = await service.registrationOptions({ kind: "bootstrap", code });
  assert.equal(!r.ok && r.status, 403);
});

test("登録コードは15分で切れる", async () => {
  const { service, advance } = await setup();
  const code = service.issueBootstrapCode()!;
  advance(15 * 60 * 1000);
  const r = await service.registrationOptions({ kind: "bootstrap", code });
  assert.equal(!r.ok && r.status, 403);
});

test("検証に失敗しても登録コードは残り、やり直せる", async () => {
  const s = await setup({ verify: false });
  const code = s.service.issueBootstrapCode()!;
  const r = await register(s.service, code);
  assert.equal(!r.ok && r.status, 400);
  const o = await s.service.registrationOptions({ kind: "bootstrap", code });
  assert.ok(o.ok);
});

test("チャレンジは1回だけで、5分で切れ、用途を取り違えられない", async () => {
  const { service, advance } = await setup();
  const code = service.issueBootstrapCode()!;
  const o = await service.registrationOptions({ kind: "bootstrap", code });
  assert.ok(o.ok);
  assert.ok((await service.verifyRegistration({ kind: "bootstrap", code }, o.challengeId, regRes("a"), "x")).ok);
  // 使用済み
  const reuse = await service.verifyAuthentication(o.challengeId, authRes("a"));
  assert.equal(!reuse.ok && reuse.status, 400);
  // ログイン用のチャレンジを登録には使えない
  const l = await service.authenticationOptions();
  const wrong = await service.verifyRegistration({ kind: "bootstrap", code }, l.challengeId, regRes("b"), "x");
  assert.equal(!wrong.ok && wrong.status, 400);
  // 期限切れ
  const l2 = await service.authenticationOptions();
  advance(5 * 60 * 1000);
  const late = await service.verifyAuthentication(l2.challengeId, authRes("a"));
  assert.equal(!late.ok && late.status, 400);
});

test("登録したパスキーでログインでき、署名の回数を記録する", async () => {
  const { service, store, calls } = await setup();
  assert.ok((await register(service, service.issueBootstrapCode()!)).ok);
  const o = await service.authenticationOptions();
  const r = await service.verifyAuthentication(o.challengeId, authRes("cred-1"));
  assert.ok(r.ok);
  assert.equal(store.find("cred-1")?.counter, 1);
  const call = calls.authentication[0] as { expectedOrigin: string; expectedRPID: string; requireUserVerification: boolean };
  assert.deepEqual([call.expectedOrigin, call.expectedRPID, call.requireUserVerification], [ORIGIN, RP, true]);
});

test("登録されていないパスキーではログインできない", async () => {
  const { service } = await setup();
  const o = await service.authenticationOptions();
  const r = await service.verifyAuthentication(o.challengeId, authRes("nope"));
  assert.equal(!r.ok && r.status, 401);
});

test("2つ目以降のパスキーはログイン済みのセッションで登録する", async () => {
  const { service, store } = await setup();
  const first = await register(service, service.issueBootstrapCode()!);
  assert.ok(first.ok);
  const grant = { kind: "session" as const, token: first.sessionToken };
  const o = await service.registrationOptions(grant);
  assert.ok(o.ok);
  assert.ok((await service.verifyRegistration(grant, o.challengeId, regRes("cred-2"), "laptop")).ok);
  assert.equal(store.list().length, 2);
  const denied = await service.registrationOptions({ kind: "session", token: "forged" });
  assert.equal(!denied.ok && denied.status, 401);
});

test("セッションは期限で切れ、ログアウトで消える", async () => {
  const { service, advance } = await setup();
  const r = await register(service, service.issueBootstrapCode()!);
  assert.ok(r.ok);
  service.logout(r.sessionToken);
  assert.equal(service.isSessionValid(r.sessionToken), false);

  const o = await service.authenticationOptions();
  const r2 = await service.verifyAuthentication(o.challengeId, authRes("cred-1"));
  assert.ok(r2.ok);
  advance(SESSION_TTL_MS);
  assert.equal(service.isSessionValid(r2.sessionToken), false);
});

test("パスキーの保存ファイルは本人だけが読み書きでき、読み直せる", async () => {
  const { service, file } = await setup();
  assert.ok((await register(service, service.issueBootstrapCode()!)).ok);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const reopened = await CredentialStore.open(file);
  assert.equal(reopened.list().length, 1);
});

test("保存ファイルが壊れていたら、空として扱わずに止まる", async () => {
  const { file } = await setup();
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), credentials: "x" }));
  await assert.rejects(CredentialStore.open(file));
});

test("設定：origin は https で、ホストが rpId と同じでなければならない", () => {
  assert.ok(authConfigSchema.safeParse({ rpId: RP, origin: ORIGIN }).success);
  assert.equal(authConfigSchema.safeParse({ rpId: RP, origin: `http://${RP}` }).success, false);
  assert.equal(authConfigSchema.safeParse({ rpId: RP, origin: `https://${RP}:8443` }).success, false);
  assert.equal(authConfigSchema.safeParse({ rpId: RP, origin: "https://other.example" }).success, false);
  assert.equal(authConfigSchema.safeParse({ rpId: "ts.net", origin: "https://ts.net", extra: 1 }).success, false);
});
