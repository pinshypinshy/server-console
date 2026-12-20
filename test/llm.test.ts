// llm-gateway の管理の窓口への問い合わせ（src/server/llm.ts）と、その経路（/api/llm）。
// 窓口は本物のソケットの代わりに、決まった応答を返す transport で置き換える。
import assert from "node:assert/strict";
import { test } from "node:test";
import { LlmGateway, type LlmTransport } from "../src/server/llm.ts";

const KEY = { name: "phone", created: "2026-01-05T00:00:00.000Z", webSearch: false, limits: { fiveHourUsd: 2, weeklyUsd: null }, expires: "2026-02-01T00:00:00.000Z" };
const ZERO = { costUsd: 0, input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0, requests: 0 };
const USAGE = {
  name: "phone",
  created: KEY.created,
  fiveHour: { start: null, resetsAt: null, limitUsd: 2, totals: ZERO },
  weekly: { start: "2026-01-05T00:00:00.000+09:00", resetsAt: "2026-01-12T00:00:00.000+09:00", limitUsd: null, totals: ZERO },
  hourly: [{ hour: "2026-01-05T03:00:00.000Z", ...ZERO, costUsd: 0.5, requests: 3 }],
};

type Call = { method: string; path: string; body?: unknown };
function fake(reply: (c: Call) => { status: number; json: unknown } | Error): { transport: LlmTransport; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    transport: async (method, path, body) => {
      const c = { method, path, body };
      calls.push(c);
      const r = reply(c);
      if (r instanceof Error) throw r;
      return { status: r.status, text: JSON.stringify(r.json) };
    },
  };
}

test("一覧と使用量をまとめて返す", async () => {
  const { transport } = fake((c) =>
    c.path === "/keys"
      ? { status: 200, json: { schemaVersion: 2, keys: [KEY] } }
      : { status: 200, json: { schemaVersion: 2, now: "2026-01-05T04:00:00.000Z", usage: [USAGE] } },
  );
  const r = await new LlmGateway(transport).overview();
  assert.deepEqual(r, { ok: true, value: { now: "2026-01-05T04:00:00.000Z", keys: [KEY], usage: [USAGE] } });
});

test("発行・失効・上限の変更は、窓口の決まった経路に送る", async () => {
  const { transport, calls } = fake((c) =>
    c.method === "POST"
      ? { status: 201, json: { schemaVersion: 2, key: KEY, secret: "lgw-example" } }
      : c.method === "DELETE"
        ? { status: 200, json: { schemaVersion: 2, revoked: "phone" } }
        : { status: 200, json: { schemaVersion: 2, key: KEY } },
  );
  const llm = new LlmGateway(transport);
  assert.deepEqual(await llm.issue("phone", true, "2026-02-01T00:00:00.000Z"), { ok: true, value: { key: KEY, secret: "lgw-example" } });
  assert.deepEqual(await llm.revoke("phone"), { ok: true, value: { revoked: "phone" } });
  assert.deepEqual(await llm.setLimits("phone", { fiveHourUsd: null }), { ok: true, value: { key: KEY } });
  assert.deepEqual(await llm.setExpiry("phone", null), { ok: true, value: { key: KEY } });
  assert.deepEqual(calls, [
    { method: "POST", path: "/keys", body: { name: "phone", webSearch: true, expires: "2026-02-01T00:00:00.000Z" } },
    { method: "DELETE", path: "/keys/phone", body: undefined },
    { method: "PUT", path: "/keys/phone/limits", body: { fiveHourUsd: null } },
    { method: "PUT", path: "/keys/phone/expiry", body: { expires: null } },
  ]);
});

test("名前が形に合わなければ、窓口に送らずに断る（パスに入れない）", async () => {
  const { transport, calls } = fake(() => new Error("送らないはず"));
  const llm = new LlmGateway(transport);
  assert.equal((await llm.issue("../x", false, null)).ok, false);
  assert.equal((await llm.revoke("a/b")).ok, false);
  assert.equal((await llm.setLimits("A", {})).ok, false);
  assert.equal((await llm.setExpiry("a/b", null)).ok, false);
  assert.equal(calls.length, 0);
});

test("窓口の断りは、画面向けの文と状態コードにする", async () => {
  const { transport } = fake(() => ({ status: 409, json: { schemaVersion: 2, error: { code: "already_exists", message: "x" } } }));
  assert.deepEqual(await new LlmGateway(transport).issue("phone", false, null), { ok: false, status: 409, message: "同じ名前のキーがある" });
});

test("期限の断りは、画面向けの文にする。版1の応答（expires がない）は通さない", async () => {
  const { transport } = fake(() => ({ status: 400, json: { schemaVersion: 2, error: { code: "invalid_expiry", message: "x" } } }));
  assert.deepEqual(await new LlmGateway(transport).setExpiry("phone", "2000-01-01T00:00:00Z"), {
    ok: false,
    status: 400,
    message: "期限は、これから先の日時にする",
  });
  const { expires: _, ...v1Key } = KEY;
  const old = await new LlmGateway(fake(() => ({ status: 200, json: { schemaVersion: 1, keys: [v1Key] } })).transport).overview();
  assert.ok(!old.ok && old.status === 502);
});

test("窓口に届かない・形が違う・版が違うときは、中身を画面に出さずに断る", async () => {
  const down = await new LlmGateway(fake(() => new Error("connect ENOENT /secret/path/admin.sock")).transport).overview();
  assert.equal(down.ok, false);
  assert.ok(!down.ok && down.status === 503 && !down.message.includes("/secret/path"));
  const wrongShape = await new LlmGateway(fake(() => ({ status: 200, json: { schemaVersion: 2, keys: [{ ...KEY, extra: 1 }] } })).transport).overview();
  assert.ok(!wrongShape.ok && wrongShape.status === 502);
  const newer = await new LlmGateway(fake(() => ({ status: 200, json: { schemaVersion: 3, keys: [] } })).transport).overview();
  assert.ok(!newer.ok && newer.status === 502);
  const leaky = await new LlmGateway(fake(() => ({ status: 201, json: { schemaVersion: 2, key: KEY, secret: "not-a-key" } })).transport).issue("phone", false, null);
  assert.ok(!leaky.ok && !leaky.message.includes("not-a-key"));
});
