// Teste de ponta a ponta no Chromium REAL com a extensão carregada sem compactação (como no chrome://extensions).
// A Ofertas da China e o Supabase são simulados por interceptação de rede: nenhuma requisição sai para a internet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, pageBody, api } from "./helpers.mjs";

process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1"; // permite interceptar também a rede do service worker
const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch { /* sem Playwright: teste ignorado */ }

const SUPA = "https://pndbombvfrxpyqnraqsy.supabase.co";
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

const PAGE_HTML = `<!doctype html><title>Cupons</title><div id="app">cupons</div><script>
  window.__results = [];
  (async () => {
    for (const skip of [0, 50, 100, 150]) {
      const r = await fetch("/api/coupons?status=active&skip=" + skip + "&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc");
      window.__results.push((await r.json()).items.length);
    }
    try { await fetch("/api/coupons?skip=999"); } catch { window.__rejected = true; }
    window.__done = true;
  })();
</script>`;

async function launch() {
  const dir = mkdtempSync(join(tmpdir(), "collector-e2e-"));
  const context = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  return { context, cleanup: async () => { await context.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("Chromium + extensão carregada: detecta a página sozinha, captura as 4 respostas e envia dry run com JWT", { skip: !chromium, timeout: 90_000 }, async () => {
  const { context, cleanup } = await launch();
  const sent = [];
  try {
    await context.route("https://ofertachina.com.br/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/cupons") return route.fulfill({ contentType: "text/html", body: PAGE_HTML });
      const skip = Number(u.searchParams.get("skip") ?? 0);
      if (skip === 999) return route.abort("failed");
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(pageBody(skip)) });
    });
    await context.route(`${SUPA}/**`, async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (u.pathname === "/auth/v1/token") {
        return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ access_token: jwt({ aal: "aal2", email: "a@b.c" }), refresh_token: "r", expires_in: 3600, user: { email: "a@b.c", factors: [] } }) });
      }
      if (u.pathname === "/functions/v1/coupon-extension-import") {
        const body = JSON.parse(req.postData());
        sent.push({ auth: req.headers()["authorization"], apikey: !!req.headers()["apikey"], body });
        return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({
          success: true, status: "succeeded", dry_run: true, written: false, items_seen: 176, mercado_livre: 176, with_valid_code: 176, valid: 176,
          inserted: 0, updated: 0, unchanged: 0, expired: 0, missing_disabled: 0, ignored: {}, errors: [],
          capture: { complete: true, state: "complete", items_captured: 176, total_reported: 176, pages_expected: 4, pages_fetched: 4, reasons: [], written: false, held_for_validation: false, allow_partial: false },
        }) });
      }
      return route.fulfill({ status: 404, headers: cors, body: "{}" });
    });

    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    await page.goto("https://ofertachina.com.br/cupons");
    await page.waitForFunction(() => window.__done === true);
    // a página funciona normalmente com a extensão ativa
    assert.deepEqual(await page.evaluate(() => window.__results), [50, 50, 50, 26]);
    assert.equal(await page.evaluate(() => window.__rejected), true);
    assert.deepEqual(pageErrors, []);

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    // lê a captura como o popup faria (mensagem ao content script da aba), sem nenhum clique
    const read = () => sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: "https://ofertachina.com.br/*" });
      return chrome.tabs.sendMessage(tab.id, { type: "ofertachina:get-captures" });
    });
    let cap;
    for (let i = 0; i < 20; i++) { cap = await read(); if (cap.summary.complete) break; await new Promise((r) => setTimeout(r, 250)); }
    assert.equal(cap.summary.complete, true);
    assert.equal(cap.summary.itemsCaptured, 176);
    assert.equal(cap.summary.pagesCaptured, 4);
    assert.equal(cap.captures.length, 4);

    // O popup real fala com o background por mensagens; aqui a página do popup é aberta numa aba e a da Ofertas da China volta ao primeiro plano.
    const extId = new URL(sw.url()).host;
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
    await page.bringToFront();
    const msg = (m) => popup.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), m);

    // sem login: o envio é bloqueado e nada sai
    const blocked = await msg({ type: "collector:run", mode: "dry" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "not_signed_in");
    assert.equal(sent.length, 0);

    // login e dry run: o JWT do usuário vai no cabeçalho e o corpo traz allow_partial=false
    const login = await msg({ type: "collector:login", email: "a@b.c", password: "x" });
    assert.equal(login.status, "signed_in");
    const dry = await msg({ type: "collector:run", mode: "dry" });
    assert.equal(dry.ok, true);
    assert.equal(dry.kind, "dry_run_ok");
    assert.equal(sent.length, 1);
    assert.match(sent[0].auth, /^Bearer h\./);
    assert.equal(sent[0].apikey, true);
    assert.equal(sent[0].body.dry_run, true);
    assert.equal(sent[0].body.allow_partial, false);
    assert.equal(sent[0].body.captures.length, 4);
    assert.ok(!("status" in sent[0].body));

    // envio real sem confirmação: bloqueado
    const unconfirmed = await msg({ type: "collector:run", mode: "real", confirmed: false });
    const status = await msg({ type: "collector:status" });
    assert.equal(status.page.detected, true);
    assert.equal(status.summary.complete, true);
    assert.equal(status.auth.signedIn, true);
    assert.equal(status.auth.aal, "aal2");
    assert.ok(!JSON.stringify(status).includes("access_token"));
    assert.equal(unconfirmed.kind, "not_confirmed");
    assert.equal(sent.length, 1);
  } finally {
    await cleanup();
  }
});

test("Chromium + extensão: em outro site nada é injetado nem capturado", { skip: !chromium, timeout: 60_000 }, async () => {
  const { context, cleanup } = await launch();
  try {
    await context.route("https://exemplo.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>x</title><script>fetch('/api/coupons?skip=0').catch(()=>{});window.__flag=window.__ofertixCouponInterceptor;</script>" }));
    const page = await context.newPage();
    await page.goto("https://exemplo.com/cupons");
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__flag), undefined);
    assert.equal(await page.evaluate(() => window.__ofertixCouponInterceptor), undefined);
  } finally {
    await cleanup();
  }
});
