// パスキーでの登録とログイン、セッションの管理。HTTP には依存しない（経路は routes.ts）。
import { randomBytes, randomInt, timingSafeEqual, createHash } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { CredentialStore } from "./store.ts";

export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const BOOTSTRAP_TTL_MS = 15 * 60 * 1000;
const BOOTSTRAP_MAX_ATTEMPTS = 5;
const MAX_CHALLENGES = 100;

/** テストで差し替えられるよう、ライブラリの関数をまとめて受け取る。 */
export type WebAuthnFns = {
  generateRegistrationOptions: typeof generateRegistrationOptions;
  verifyRegistrationResponse: typeof verifyRegistrationResponse;
  generateAuthenticationOptions: typeof generateAuthenticationOptions;
  verifyAuthenticationResponse: typeof verifyAuthenticationResponse;
};

export const realWebAuthn: WebAuthnFns = {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
};

export type AuthServiceOptions = {
  rpId: string;
  origin: string;
  store: CredentialStore;
  webauthn?: WebAuthnFns;
  now?: () => number;
};

type Challenge = { value: string; purpose: "register" | "login"; expiresAt: number };

/** 登録の許可：ログイン済みのセッションか、最初の1つ目を登録するための一回きりのコード。 */
export type RegistrationGrant = { kind: "session"; token: string } | { kind: "bootstrap"; code: string };

export type AuthFailure = { ok: false; status: 400 | 401 | 403; message: string };

// 紛らわしい文字（0/O、1/I/L）を除いた英数字。
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function hash(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

export class AuthService {
  private readonly webauthn: WebAuthnFns;
  private readonly now: () => number;
  /** セッションのトークンそのものは持たず、ハッシュで引く（メモリを覗かれても使えないように）。 */
  private readonly sessions = new Map<string, number>();
  private readonly challenges = new Map<string, Challenge>();
  private bootstrap: { codeHash: Buffer; expiresAt: number; attemptsLeft: number } | null = null;

  private readonly opts: AuthServiceOptions;

  constructor(opts: AuthServiceOptions) {
    this.opts = opts;
    this.webauthn = opts.webauthn ?? realWebAuthn;
    this.now = opts.now ?? Date.now;
  }

  hasCredentials(): boolean {
    return this.opts.store.list().length > 0;
  }

  /**
   * パスキーが1つもないときだけ、一回きりの登録コードを作る。呼んだ側がログに出す。
   * ログを読めるもの（同じマシンのプロセス）もこのコードを使えることは、受け入れたリスク（docs/design.md）。
   */
  issueBootstrapCode(): string | null {
    if (this.hasCredentials()) return null;
    let code = "";
    for (let i = 0; i < 12; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    this.bootstrap = { codeHash: hash(code), expiresAt: this.now() + BOOTSTRAP_TTL_MS, attemptsLeft: BOOTSTRAP_MAX_ATTEMPTS };
    return code;
  }

  // ---- セッション ----

  isSessionValid(token: string | undefined): boolean {
    if (token === undefined) return false;
    const key = hash(token).toString("base64url");
    const exp = this.sessions.get(key);
    if (exp === undefined) return false;
    if (exp <= this.now()) {
      this.sessions.delete(key);
      return false;
    }
    return true;
  }

  logout(token: string | undefined): void {
    if (token !== undefined) this.sessions.delete(hash(token).toString("base64url"));
  }

  private createSession(): string {
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(hash(token).toString("base64url"), this.now() + SESSION_TTL_MS);
    return token;
  }

  // ---- チャレンジ（1回だけ使える） ----

  private putChallenge(value: string, purpose: Challenge["purpose"]): string {
    const now = this.now();
    for (const [k, c] of this.challenges) if (c.expiresAt <= now) this.challenges.delete(k);
    if (this.challenges.size >= MAX_CHALLENGES) {
      const oldest = this.challenges.keys().next().value;
      if (oldest !== undefined) this.challenges.delete(oldest);
    }
    const id = randomBytes(16).toString("base64url");
    this.challenges.set(id, { value, purpose, expiresAt: now + CHALLENGE_TTL_MS });
    return id;
  }

  private takeChallenge(id: string | undefined, purpose: Challenge["purpose"]): string | null {
    if (id === undefined) return null;
    const c = this.challenges.get(id);
    this.challenges.delete(id);
    if (c === undefined || c.purpose !== purpose || c.expiresAt <= this.now()) return null;
    return c.value;
  }

  // ---- 登録の許可 ----

  /** consume=true のときはコードを使い切る（登録の完了時）。 */
  private checkGrant(grant: RegistrationGrant, consume: boolean): AuthFailure | null {
    if (grant.kind === "session") {
      return this.isSessionValid(grant.token) ? null : { ok: false, status: 401, message: "ログインしていない" };
    }
    const b = this.bootstrap;
    if (b === null || b.expiresAt <= this.now() || b.attemptsLeft <= 0 || this.hasCredentials()) {
      return { ok: false, status: 403, message: "登録コードは使えない（期限切れ、使用済み、またはパスキーが登録済み）" };
    }
    const given = hash(grant.code.trim().toUpperCase());
    if (!timingSafeEqual(given, b.codeHash)) {
      b.attemptsLeft -= 1;
      if (b.attemptsLeft <= 0) this.bootstrap = null;
      return { ok: false, status: 403, message: "登録コードが違う" };
    }
    if (consume) this.bootstrap = null;
    return null;
  }

  // ---- 登録 ----

  async registrationOptions(
    grant: RegistrationGrant,
  ): Promise<{ ok: true; challengeId: string; options: PublicKeyCredentialCreationOptionsJSON } | AuthFailure> {
    const denied = this.checkGrant(grant, false);
    if (denied) return denied;
    const options = await this.webauthn.generateRegistrationOptions({
      rpName: "server-console",
      rpID: this.opts.rpId,
      userName: "server-console",
      userID: Buffer.from(this.opts.store.userId, "base64url"),
      attestationType: "none",
      excludeCredentials: this.opts.store.list().map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    return { ok: true, challengeId: this.putChallenge(options.challenge, "register"), options };
  }

  async verifyRegistration(
    grant: RegistrationGrant,
    challengeId: string | undefined,
    response: RegistrationResponseJSON,
    label: string,
  ): Promise<{ ok: true; sessionToken: string } | AuthFailure> {
    const challenge = this.takeChallenge(challengeId, "register");
    if (challenge === null) return { ok: false, status: 400, message: "チャレンジがない、または期限切れ" };
    // コードは登録が成功してから使い切る。途中で失敗しても、サーバーを起動し直さずにやり直せるように。
    const denied = this.checkGrant(grant, false);
    if (denied) return denied;

    let result;
    try {
      result = await this.webauthn.verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.opts.origin,
        expectedRPID: this.opts.rpId,
        requireUserVerification: true,
      });
    } catch (e) {
      return { ok: false, status: 400, message: `検証に失敗: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!result.verified) return { ok: false, status: 400, message: "検証に失敗" };

    const { credential } = result.registrationInfo;
    const consumed = this.checkGrant(grant, true);
    if (consumed) return consumed;
    await this.opts.store.add({
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: credential.transports ?? [],
      label,
      createdAt: new Date(this.now()).toISOString(),
      lastUsedAt: null,
    });
    return { ok: true, sessionToken: grant.kind === "session" ? grant.token : this.createSession() };
  }

  // ---- ログイン ----

  async authenticationOptions(): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    // 利用者を名乗らせない（discoverable credential）。端末が自分のパスキーを選ぶ。
    const options = await this.webauthn.generateAuthenticationOptions({
      rpID: this.opts.rpId,
      userVerification: "required",
    });
    return { challengeId: this.putChallenge(options.challenge, "login"), options };
  }

  async verifyAuthentication(
    challengeId: string | undefined,
    response: AuthenticationResponseJSON,
  ): Promise<{ ok: true; sessionToken: string } | AuthFailure> {
    const challenge = this.takeChallenge(challengeId, "login");
    if (challenge === null) return { ok: false, status: 400, message: "チャレンジがない、または期限切れ" };
    const stored = this.opts.store.find(response.id);
    if (stored === undefined) return { ok: false, status: 401, message: "登録されていないパスキー" };

    let result;
    try {
      result = await this.webauthn.verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.opts.origin,
        expectedRPID: this.opts.rpId,
        credential: {
          id: stored.id,
          publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64url")),
          counter: stored.counter,
          transports: stored.transports,
        },
        requireUserVerification: true,
      });
    } catch (e) {
      return { ok: false, status: 401, message: `検証に失敗: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!result.verified) return { ok: false, status: 401, message: "検証に失敗" };

    await this.opts.store.recordUse(stored.id, result.authenticationInfo.newCounter, new Date(this.now()).toISOString());
    return { ok: true, sessionToken: this.createSession() };
  }
}
