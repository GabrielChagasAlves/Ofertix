import { test } from "node:test";
import assert from "node:assert/strict";
import { K, fullStore, cap } from "./helpers.mjs";

const sum = (complete = true) => ({ itemsCaptured: 176, complete });
const base = { signedIn: true, summary: sum(), mode: "real", confirmed: true, digest: "d1", lastSentDigest: null };

test("guard: sem autenticação nada é enviado (dry run ou real)", () => {
  for (const mode of ["dry", "real"]) {
    const r = K.evaluateSend({ ...base, signedIn: false, mode });
    assert.equal(r.allowed, false);
    assert.equal(r.reason, "not_signed_in");
  }
});

test("guard: sem cupons capturados nada é enviado", () => {
  assert.equal(K.evaluateSend({ ...base, summary: { itemsCaptured: 0, complete: false } }).reason, "no_captures");
  assert.equal(K.evaluateSend({ ...base, summary: null }).reason, "no_captures");
});

test("guard: envio real exige confirmação explícita; dry run não grava e não exige", () => {
  assert.equal(K.evaluateSend({ ...base, confirmed: false }).reason, "not_confirmed");
  assert.equal(K.evaluateSend({ ...base, confirmed: "true" }).reason, "not_confirmed");
  assert.deepEqual(K.evaluateSend({ ...base, mode: "dry", confirmed: false }), { allowed: true, allowPartial: false });
});

test("guard: captura incompleta só segue com allowPartial === true explícito, e então allow_partial vira true", () => {
  const inc = { ...base, summary: sum(false) };
  assert.equal(K.evaluateSend(inc).reason, "incomplete");
  assert.equal(K.evaluateSend({ ...inc, allowPartial: "true" }).reason, "incomplete");
  assert.deepEqual(K.evaluateSend({ ...inc, allowPartial: true }), { allowed: true, allowPartial: true });
  assert.deepEqual(K.evaluateSend(base), { allowed: true, allowPartial: false }); // completa: nunca partial
  assert.equal(K.evaluateSend({ ...base, allowPartial: true }).allowPartial, false);
});

test("guard: mesmo conteúdo já enviado é bloqueado (envio duplicado); conteúdo novo passa; dry run pode repetir", () => {
  assert.equal(K.evaluateSend({ ...base, lastSentDigest: "d1" }).reason, "duplicate");
  assert.equal(K.evaluateSend({ ...base, lastSentDigest: "d0" }).allowed, true);
  assert.equal(K.evaluateSend({ ...base, mode: "dry", lastSentDigest: "d1" }).allowed, true);
  assert.equal(K.evaluateSend({ ...base, mode: "xx" }).reason, "bad_mode");
});

// ---- API ----
const okBody = (over = {}) => ({ success: true, status: "succeeded", dry_run: false, written: true, items_seen: 176, mercado_livre: 176, with_valid_code: 176, valid: 176, inserted: 176, updated: 0, unchanged: 0, ignored: {}, errors: [], capture: { complete: true, state: "complete", items_captured: 176, total_reported: 176, pages_expected: 4, pages_fetched: 4, reasons: [], written: true, held_for_validation: false, allow_partial: false }, ...over });
const reply = (status, body) => async () => ({ status, ok: status < 400, json: async () => body });

test("api: sem token não há requisição", async () => {
  let called = 0;
  const r = await K.sendCouponCaptures({ supabaseUrl: "https://x", anonKey: "a", accessToken: "", captures: [], dryRun: true, fetchImpl: async () => { called++; } });
  assert.equal(called, 0);
  assert.equal(r.ok, false);
  assert.equal(r.kind, "auth");
});

test("api: contrato do pedido — URL, cabeçalhos, corpo {dry_run, allow_partial, captures}; NUNCA envia status de cupom", async () => {
  let seen;
  const captures = fullStore().list();
  await K.sendCouponCaptures({ supabaseUrl: "https://p.supabase.co", anonKey: "pub", fn: "coupon-extension-import", accessToken: "JWT", captures, dryRun: true, fetchImpl: async (url, init) => { seen = { url, init }; return { status: 200, json: async () => okBody({ dry_run: true, written: false }) }; } });
  assert.equal(seen.url, "https://p.supabase.co/functions/v1/coupon-extension-import");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.Authorization, "Bearer JWT");
  assert.equal(seen.init.headers.apikey, "pub");
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(Object.keys(body).sort(), ["allow_partial", "captures", "dry_run"]);
  assert.equal(body.dry_run, true);
  assert.equal(body.allow_partial, false); // padrão
  assert.deepEqual(body.captures, captures);
  assert.doesNotMatch(seen.init.body, /pending_review|"status"\s*:\s*"active"|published/); // o status é fixado só no servidor
});

test("api: allow_partial só vai true quando allowPartial === true", async () => {
  const sent = [];
  const mk = (allowPartial) => K.sendCouponCaptures({ supabaseUrl: "https://x", anonKey: "a", accessToken: "t", captures: [], dryRun: false, allowPartial, fetchImpl: async (_u, init) => { sent.push(JSON.parse(init.body).allow_partial); return reply(200, okBody())(); } });
  for (const v of [undefined, "true", 1, null, false, true]) await mk(v);
  assert.deepEqual(sent, [false, false, false, false, false, true]);
});

test("api: erros — 401, 403, 413, rede, resposta fora do contrato, 500 e falha da importação nunca viram sucesso", async () => {
  const run = (status, body, dryRun = false) => K.sendCouponCaptures({ supabaseUrl: "https://x", anonKey: "a", accessToken: "t", captures: [], dryRun, fetchImpl: reply(status, body) });
  assert.equal((await run(401, { success: false, error: "Não autorizado." })).kind, "auth");
  assert.equal((await run(403, { success: false, error: "Sem permissão (coupons.import)." })).kind, "permission");
  assert.equal((await run(413, { success: false })).kind, "too_large");
  assert.equal((await run(500, { success: false, error: "boom" })).kind, "http_error");
  assert.equal((await run(200, { foo: 1 })).kind, "invalid_response");
  assert.equal((await run(200, null)).kind, "invalid_response");
  const failed = await run(422, okBody({ success: false, status: "failed", written: false, errors: ["falhou"] }));
  assert.equal(failed.ok, false); assert.equal(failed.kind, "failed");
  const net = await K.sendCouponCaptures({ supabaseUrl: "https://x", anonKey: "a", accessToken: "t", captures: [], dryRun: true, fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  assert.equal(net.kind, "network"); assert.equal(net.ok, false);
});

test("api: sucesso só quando o backend CONFIRMA — fonte desabilitada, captura retida e dry run mal confirmado não são sucesso", async () => {
  const run = (body, dryRun) => K.sendCouponCaptures({ supabaseUrl: "https://x", anonKey: "a", accessToken: "t", captures: [], dryRun, fetchImpl: reply(200, body) });
  const skipped = await run({ success: true, skipped: "source_disabled", message: "..." }, false);
  assert.equal(skipped.ok, false); assert.equal(skipped.kind, "not_written");
  const held = await run(okBody({ status: "partial", success: false, written: false }), false);
  assert.equal(held.ok, false); assert.equal(held.kind, "held_partial");
  const written = await run(okBody(), false);
  assert.equal(written.ok, true); assert.equal(written.kind, "written");
  const writtenPartial = await run(okBody({ status: "partial" }), false);
  assert.equal(writtenPartial.ok, true); assert.equal(writtenPartial.kind, "written_partial");
  const dry = await run(okBody({ dry_run: true, written: false }), true);
  assert.equal(dry.ok, true); assert.equal(dry.kind, "dry_run_ok");
  const dryPartial = await run(okBody({ dry_run: true, written: false, status: "partial", success: false }), true);
  assert.equal(dryPartial.kind, "dry_run_partial");
  const dryButWrote = await run(okBody({ dry_run: false, written: true }), true); // pedido dry, servidor gravou?!
  assert.equal(dryButWrote.ok, false); assert.equal(dryButWrote.kind, "invalid_response");
  const nothing = await run(okBody({ written: false }), false);
  assert.equal(nothing.ok, false);
});

// ---- Autenticação ----
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const memory = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), remove: async (k) => void m.delete(k), m }; };
const mkAuth = (script, storage = memory(), nowRef = { t: 1_000_000 }) => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); const r = script(url, calls.length); return { ok: r.status < 400, status: r.status, json: async () => r.body }; };
  return { auth: K.createAuth({ baseUrl: "https://p.supabase.co", anonKey: "pub", fetchImpl, storage, now: () => nowRef.t }), calls, storage, nowRef };
};

test("auth: login sem MFA guarda a sessão e getStatus nunca expõe tokens", async () => {
  const { auth, storage } = mkAuth(() => ({ status: 200, body: { access_token: jwt({ aal: "aal1", email: "a@b.c" }), refresh_token: "R", expires_in: 3600, user: { email: "a@b.c", factors: [] } } }));
  assert.deepEqual(await auth.signIn("a@b.c", "senha"), { status: "signed_in" });
  const st = await auth.getStatus();
  assert.equal(st.signedIn, true); assert.equal(st.aal, "aal1");
  assert.doesNotMatch(JSON.stringify(st), /access_token|refresh_token|"R"/);
  assert.ok(await auth.getAccessToken());
  await auth.signOut();
  assert.equal((await auth.getStatus()).signedIn, false);
  assert.equal(storage.m.size, 0);
});

test("auth: usuário com TOTP verificado exige o código MFA e só então fica aal2", async () => {
  const { auth, calls } = mkAuth((url) => {
    if (url.includes("grant_type=password")) return { status: 200, body: { access_token: jwt({ aal: "aal1" }), refresh_token: "R1", expires_in: 3600, user: { email: "a@b.c", factors: [{ id: "F1", factor_type: "totp", status: "verified" }] } } };
    if (url.endsWith("/factors/F1/challenge")) return { status: 200, body: { id: "CH1" } };
    if (url.endsWith("/factors/F1/verify")) return { status: 200, body: { access_token: jwt({ aal: "aal2", email: "a@b.c" }), refresh_token: "R2", expires_in: 3600, user: { email: "a@b.c" } } };
    return { status: 404, body: {} };
  });
  assert.deepEqual(await auth.signIn("a@b.c", "senha"), { status: "mfa_required" });
  assert.equal((await auth.getStatus()).signedIn, false); // ainda sem sessão utilizável
  await assert.rejects(auth.getAccessToken(), /login/i);
  await auth.verifyMfa(" 123456 ");
  assert.equal((await auth.getStatus()).aal, "aal2");
  assert.equal(calls.at(-1).body.code, "123456");
  assert.equal(calls.at(-1).body.challenge_id, "CH1");
});

test("auth: verifyMfa sem login prévio falha; senha errada propaga a mensagem do Supabase", async () => {
  const { auth } = mkAuth(() => ({ status: 400, body: { msg: "Invalid login credentials" } }));
  await assert.rejects(auth.verifyMfa("123456"), /antes/);
  await assert.rejects(auth.signIn("a@b.c", "x"), /Invalid login credentials/);
});

test("auth: renova o token perto de expirar; se a renovação falhar, apaga a sessão e pede novo login", async () => {
  let refreshes = 0;
  const script = (url) => (url.includes("grant_type=refresh_token")
    ? (refreshes++ === 0 ? { status: 200, body: { access_token: jwt({ aal: "aal2" }), refresh_token: "R2", expires_in: 3600 } } : { status: 400, body: { msg: "refresh inválido" } })
    : { status: 200, body: { access_token: jwt({ aal: "aal2" }), refresh_token: "R1", expires_in: 100, user: { email: "a@b.c", factors: [] } } });
  const { auth, nowRef } = mkAuth(script);
  await auth.signIn("a@b.c", "s");
  nowRef.t += 50_000; // faltam < 60 s
  assert.ok(await auth.getAccessToken());
  assert.equal(refreshes, 1);
  nowRef.t += 10_000_000;
  await assert.rejects(auth.getAccessToken(), /Sessão expirada/);
  assert.equal((await auth.getStatus()).signedIn, false);
});
