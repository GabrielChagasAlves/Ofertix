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
    assert.deepEqual(store.summary(), { total: 176, perPage: 50, pagesExpected: 4, pagesCaptured: 4, itemsCaptured: 176, complete: true });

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
