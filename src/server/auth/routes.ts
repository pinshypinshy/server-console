// 認証の経路と、ほかの経路を守る部品。
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { validator } from "hono/validator";
import { z } from "zod";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { SESSION_TTL_MS, type AuthService, type RegistrationGrant } from "./service.ts";

// __Host- 接頭辞：Secure・Path=/・Domain なしを強制し、ほかのサブドメインから上書きされないようにする。
const SESSION_COOKIE = "sc_session";
const CHALLENGE_COOKIE = "sc_challenge";
const cookieBase = { prefix: "host", httpOnly: true, secure: true, sameSite: "Strict", path: "/" } as const;

export function sessionToken(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE, "host");
}

/** API を守る：ログイン済みのセッションがなければ 401。 */
export function requireSession(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    if (!auth.isSessionValid(sessionToken(c))) return c.json({ error: "ログインが必要" }, 401);
    await next();
  };
}

/**
 * 追加の確認：Tailscale Serve が付ける Tailscale-User-Login が許可した中になければ 403。
 * Serve はクライアントが付けた同じ名前のヘッダーを消すので、tailnet の別の利用者や共有先は弾ける。
 * 同じマシンから 127.0.0.1 に直接つなぐものは偽れるので、パスキーの代わりにはならない。
 */
export function tailscaleGate(allowed: readonly string[] | undefined): MiddlewareHandler {
  return async (c, next) => {
    if (allowed !== undefined) {
      const login = c.req.header("Tailscale-User-Login");
      if (login === undefined || !allowed.includes(login)) return c.json({ error: "許可されていない利用者" }, 403);
    }
    await next();
  };
}

// クライアントから来る応答は、ライブラリが中身を検証する。ここでは形の大枠だけを確かめる。
// 大枠の形を確かめたうえで、値はそのまま（知らないキーも消さずに）ライブラリへ渡す。
// 推論される型を object にするのは、ライブラリの型（添字のシグネチャを持たないインターフェース）を画面からそのまま送れるようにするため。
const plainObject = z.custom<object>((v) => typeof v === "object" && v !== null && !Array.isArray(v));
const credentialShape = z.looseObject({
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal("public-key"),
  response: plainObject,
  clientExtensionResults: plainObject,
});
const credentialJson = z.custom<object>((v) => credentialShape.safeParse(v).success, "パスキーの応答の形ではない");

const registerOptionsBody = z.strictObject({ code: z.string().max(64).optional() });
const registerVerifyBody = z.strictObject({
  code: z.string().max(64).optional(),
  label: z.string().trim().min(1).max(50),
  response: credentialJson,
});
const loginVerifyBody = z.strictObject({ response: credentialJson });

function json<T extends z.ZodType>(schema: T) {
  return validator("json", (value, c) => {
    const r = schema.safeParse(value);
    if (!r.success) return c.json({ error: z.prettifyError(r.error) }, 400);
    return r.data as z.infer<T>;
  });
}

function grantFrom(c: Context, code: string | undefined): RegistrationGrant {
  const token = sessionToken(c);
  // ログイン済みならセッションで許可する（2つ目以降のパスキー）。コードはパスキーが1つもないときだけ使える。
  if (token !== undefined && code === undefined) return { kind: "session", token };
  return { kind: "bootstrap", code: code ?? "" };
}

function setSession(c: Context, token: string): void {
  setCookie(c, SESSION_COOKIE, token, { ...cookieBase, maxAge: Math.floor(SESSION_TTL_MS / 1000) });
}

function takeChallengeId(c: Context): string | undefined {
  const id = getCookie(c, CHALLENGE_COOKIE, "host");
  deleteCookie(c, CHALLENGE_COOKIE, { ...cookieBase });
  return id;
}

export function authRoutes(auth: AuthService) {
  return new Hono()
    .get("/me", (c) =>
      c.json({ authenticated: auth.isSessionValid(sessionToken(c)), hasCredentials: auth.hasCredentials() }, 200),
    )
    .post("/register/options", json(registerOptionsBody), async (c) => {
      const r = await auth.registrationOptions(grantFrom(c, c.req.valid("json").code));
      if (!r.ok) return c.json({ error: r.message }, r.status);
      setCookie(c, CHALLENGE_COOKIE, r.challengeId, { ...cookieBase, maxAge: 300 });
      return c.json({ options: r.options }, 200);
    })
    .post("/register/verify", json(registerVerifyBody), async (c) => {
      const body = c.req.valid("json");
      const r = await auth.verifyRegistration(
        grantFrom(c, body.code),
        takeChallengeId(c),
        body.response as unknown as RegistrationResponseJSON,
        body.label,
      );
      if (!r.ok) return c.json({ error: r.message }, r.status);
      setSession(c, r.sessionToken);
      return c.json({ ok: true as const }, 200);
    })
    .post("/login/options", async (c) => {
      const r = await auth.authenticationOptions();
      setCookie(c, CHALLENGE_COOKIE, r.challengeId, { ...cookieBase, maxAge: 300 });
      return c.json({ options: r.options }, 200);
    })
    .post("/login/verify", json(loginVerifyBody), async (c) => {
      const r = await auth.verifyAuthentication(
        takeChallengeId(c),
        c.req.valid("json").response as unknown as AuthenticationResponseJSON,
      );
      if (!r.ok) return c.json({ error: r.message }, r.status);
      setSession(c, r.sessionToken);
      return c.json({ ok: true as const }, 200);
    })
    .post("/logout", (c) => {
      auth.logout(sessionToken(c));
      deleteCookie(c, SESSION_COOKIE, { ...cookieBase });
      return c.json({ ok: true as const }, 200);
    });
}
