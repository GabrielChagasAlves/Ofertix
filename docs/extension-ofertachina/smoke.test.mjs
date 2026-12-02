// Teste de fumaça em Chromium real, sem internet: a página da Ofertas da China é simulada (rotas do Playwright).
// Confere que o interceptador captura as respostas de /api/coupons (fetch e XHR), ignora outras URLs,
// não altera o que a página recebe, e que as capturas formam leitura completa no núcleo do servidor.
// Requer o pacote `playwright` com Chromium instalado; sem ele o teste é pulado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { CaptureStore } from "./capture-store.ts";
import { digestOfCaptures, sendCouponCaptures } from "./background-send.ts";
import { assembleCapturedPages } from "../../supabase/functions/_shared/coupon-import/ofertachina.ts";

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch { /* sem playwright */ }

const interceptorJs = ts.transpileModule(readFileSync(new URL("./page-interceptor.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

const TOTAL = 176, PER = 50;
const pageBody = (skip) => {
  const n = Math.min(PER, TOTAL - skip);
  return {
    total: TOTAL, page: skip / PER + 1, per_page: PER,
    items: Array.from({ length: n }, (_, i) => ({
      id: skip + i, code: `CUPOM${skip + i}X`, description: "10% OFF", discount_type: "percentage", discount_value: 10,
      discount_currency: "BRL", is_active: true, remaining_uses: null, expires_at: null,
      store: { id: 12, name: "Mercado Livre", slug: "mercadolivre" },
    })),
  };
};
const api = (skip) =>
  `https://ofertachina.com.br/api/coupons?status=active&skip=${skip}&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc`;

test("Chromium: interceptador captura 4 páginas (fetch e XHR), ignora /api/stores e não altera a resposta", { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route("https://ofertachina.com.br/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/cupons") {
        return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Cupons</title><body>ok</body>" });
      }
      if (url.pathname === "/api/coupons") {
        return route.fulfill({ contentType: "application/json", body: JSON.stringify(pageBody(Number(url.searchParams.get("skip")))) });
      }
      if (url.pathname === "/api/stores") {
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [{ id: 12 }], total: 1, page: 1, per_page: 50 }) });
      }
      return route.fulfill({ status: 404, body: "" });
    });
    const page = await context.newPage();
    await page.addInitScript(interceptorJs); // equivalente ao content script world "MAIN" em document_start
    await page.addInitScript(() => {
      window.__msgs = [];
      window.addEventListener("message", (e) => {
        if (e.source === window && e.data?.source === "ofertix-collector") window.__msgs.push(e.data);
      });
    });
    await page.goto("https://ofertachina.com.br/cupons");

    const seenByPage = await page.evaluate(async (urls) => {
      const counts = [];
      for (const u of urls.slice(0, 3)) counts.push((await (await fetch(u)).json()).items.length); // fetch
      counts.push(await new Promise((resolve) => { // XHR
        const x = new XMLHttpRequest();
        x.open("GET", urls[3]);
        x.onload = () => resolve(JSON.parse(x.responseText).items.length);
        x.send();
      }));
      await fetch("https://ofertachina.com.br/api/stores"); // não é cupom: deve ser ignorada
      await new Promise((r) => setTimeout(r, 300));
      return counts;
    }, [0, 50, 100, 150].map(api));
    assert.deepEqual(seenByPage, [50, 50, 50, 26]); // a página recebeu as respostas intactas

    const msgs = await page.evaluate(() => window.__msgs);
    assert.equal(msgs.length, 4);
    assert.ok(msgs.every((m) => m.type === "ofertachina:page" && new URL(m.url).pathname === "/api/coupons"));

    const store = new CaptureStore();
    for (const m of msgs) store.add({ url: m.url, body: m.body });
    assert.deepEqual(store.summary(), { total: 176, perPage: 50, pagesExpected: 4, pagesCaptured: 4, itemsCaptured: 176, complete: true, issues: [] });

    const assembled = assembleCapturedPages(store.list());
    assert.equal(assembled.complete, true);
    assert.equal(assembled.items.length, 176);
  } finally {
    await browser.close();
  }
});

test("CaptureStore: trocar de filtros reinicia a captura e página repetida não duplica", () => {
  const store = new CaptureStore();
  store.add({ url: api(0), body: pageBody(0) });
  store.add({ url: api(0), body: pageBody(0) });
  assert.equal(store.summary().pagesCaptured, 1);
  store.add({ url: api(50) + "&category=x", body: pageBody(50) });
  const s = store.summary();
  assert.equal(s.pagesCaptured, 1); // recomeçou na nova consulta
  assert.equal(s.complete, false);
});

test("Chromium: não interfere na página — erro de rede, HTTP 500, Request, XHR json e corpo ainda legível", { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route("https://ofertachina.com.br/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/cupons") return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Cupons</title>" });
      if (url.searchParams.get("skip") === "999") return route.abort("failed");
      if (url.searchParams.get("skip") === "500") return route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"erro"}' });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(pageBody(Number(url.searchParams.get("skip") ?? 0))) });
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    await page.addInitScript(interceptorJs);
    await page.addInitScript(() => {
      window.__msgs = [];
      window.addEventListener("message", (e) => { if (e.data?.source === "ofertix-collector") window.__msgs.push(e.data); });
    });
    await page.goto("https://ofertachina.com.br/cupons");
    const out = await page.evaluate(async (urls) => {
      const r = {};
      try { await fetch(urls.fail); r.rejected = false; } catch { r.rejected = true; } // rejeição passa igual
      const bad = await fetch(urls.bad); r.badStatus = bad.status; r.badBody = await bad.json();
      const viaRequest = await fetch(new Request(urls.p0)); r.requestItems = (await viaRequest.json()).items.length;
      const res = await fetch(urls.p50); r.bodyUsedBefore = res.bodyUsed; r.itemsAfter = (await res.json()).items.length;
      r.xhrJson = await new Promise((resolve) => { const x = new XMLHttpRequest(); x.open("GET", urls.p100); x.responseType = "json"; x.onload = () => resolve(x.response.items.length); x.send(); });
      await new Promise((resolve) => setTimeout(resolve, 300));
      r.fetchIsFunction = typeof window.fetch === "function";
      return r;
    }, { fail: api(999), bad: api(500), p0: api(0), p50: api(50), p100: api(100) });
    assert.equal(out.rejected, true);
    assert.equal(out.badStatus, 500);
    assert.deepEqual(out.badBody, { detail: "erro" });
    assert.equal(out.requestItems, 50);
    assert.equal(out.bodyUsedBefore, false); // o interceptador não consumiu o corpo da página
    assert.equal(out.itemsAfter, 50);
    assert.equal(out.xhrJson, 50);
    assert.equal(out.fetchIsFunction, true);
    assert.deepEqual(pageErrors, []);
    const msgs = await page.evaluate(() => window.__msgs);
    assert.equal(msgs.length, 3); // só as respostas 200 (skip 0, 50, 100); 500 e rede falha não são capturadas
  } finally {
    await browser.close();
  }
});

const withBody = (skip, mut = (b) => b) => ({ url: api(skip), body: mut(pageBody(skip)) });
const fullStore = () => { const s = new CaptureStore(); for (const k of [0, 50, 100, 150]) s.add(withBody(k)); return s; };

test("CaptureStore.summary: mesmas regras do servidor (offsets, itens por página, total e per_page)", () => {
  assert.equal(fullStore().summary().complete, true);

  const missing = new CaptureStore();
  for (const k of [0, 50, 150]) missing.add(withBody(k));
  assert.equal(missing.summary().complete, false);
  assert.match(missing.summary().issues.join(" "), /skip=100/);

  // 4 páginas, mas offset fora do esperado (skip=75): antes contava como completa
  const badOffset = new CaptureStore();
  for (const k of [0, 50, 75, 150]) badOffset.add(withBody(k, (b) => ({ ...b, items: pageBody(k - (k % 50)).items.slice(0, k === 150 ? 26 : 50) })));
  assert.equal(badOffset.summary().complete, false);
  assert.match(badOffset.summary().issues.join(" "), /skip=75 não é um offset esperado/);

  // página com itens a menos
  const short = new CaptureStore();
  for (const k of [0, 50, 100, 150]) short.add(withBody(k, (b) => (k === 50 ? { ...b, items: b.items.slice(0, 49) } : b)));
  assert.equal(short.summary().complete, false);
  assert.match(short.summary().issues.join(" "), /skip=50: 49 itens em vez de 50/);

  // total ou per_page divergente entre páginas
  const total = new CaptureStore();
  for (const k of [0, 50, 100, 150]) total.add(withBody(k, (b) => (k === 100 ? { ...b, total: 177 } : b)));
  assert.equal(total.summary().complete, false);
  assert.match(total.summary().issues.join(" "), /skip=100: total diferente/);
  const per = new CaptureStore();
  for (const k of [0, 50, 100, 150]) per.add(withBody(k, (b) => (k === 50 ? { ...b, per_page: 25 } : b)));
  assert.equal(per.summary().complete, false);
  assert.match(per.summary().issues.join(" "), /per_page diferente/);

  assert.equal(new CaptureStore().summary().complete, false);
});

test("digestOfCaptures: muda com qualquer campo relevante e não depende da ordem", async () => {
  const base = fullStore().list();
  const d0 = await digestOfCaptures(base);
  assert.equal(await digestOfCaptures(fullStore().list()), d0);
  assert.equal(await digestOfCaptures([...base].reverse()), d0); // ordem das páginas
  const mutate = async (fn) => {
    const copy = structuredClone(base);
    fn(copy[1].body.items[3]);
    return digestOfCaptures(copy);
  };
  const changes = {
    desconto: (i) => { i.discount_value = 15; },
    validade: (i) => { i.expires_at = "2026-12-31T23:59:00Z"; },
    título: (i) => { i.description = "20% OFF em tudo"; },
    condições: (i) => { i.minimum_purchase_value = 199; },
    status: (i) => { i.is_active = false; },
    usos: (i) => { i.remaining_uses = 0; },
    código: (i) => { i.code = "OUTRO10X"; },
  };
  const seen = new Set([d0]);
  for (const [name, fn] of Object.entries(changes)) {
    const d = await mutate(fn);
    assert.ok(!seen.has(d), `alteração de ${name} deve mudar o digest`);
    seen.add(d);
  }
  // ordem das chaves dentro do cupom não altera o digest
  const reordered = structuredClone(base);
  reordered[0].body.items[0] = Object.fromEntries(Object.entries(reordered[0].body.items[0]).reverse());
  assert.equal(await digestOfCaptures(reordered), d0);
});

test("allow_partial: o envio padrão é sempre false; só vai true quando allowPartial === true é passado explicitamente", async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); };
  try {
    const args = { supabaseUrl: "https://x.supabase.co", anonKey: "a", getAccessToken: async () => "t", captures: [], dryRun: true };
    await sendCouponCaptures(args);
    await sendCouponCaptures({ ...args, allowPartial: undefined });
    await sendCouponCaptures({ ...args, allowPartial: "true" });
    await sendCouponCaptures({ ...args, allowPartial: 1 });
    await sendCouponCaptures({ ...args, allowPartial: true });
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(sent.map((b) => b.allow_partial), [false, false, false, false, true]);
});

test("allow_partial: o envio padrão é sempre false; só vai true quando allowPartial === true é passado explicitamente", async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); };
  try {
    const args = { supabaseUrl: "https://x.supabase.co", anonKey: "a", getAccessToken: async () => "t", captures: [], dryRun: true };
    await sendCouponCaptures(args);
    await sendCouponCaptures({ ...args, allowPartial: undefined });
    await sendCouponCaptures({ ...args, allowPartial: "true" });
    await sendCouponCaptures({ ...args, allowPartial: 1 });
    await sendCouponCaptures({ ...args, allowPartial: true });
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(sent.map((b) => b.allow_partial), [false, false, false, false, true]);
});
