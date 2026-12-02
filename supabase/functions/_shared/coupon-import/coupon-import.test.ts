// Testes da importação de cupons. Rodam sem internet e sem banco:  npm run test:coupons
//
// ATENÇÃO: os cupons abaixo são um FIXTURE PROVISÓRIO no formato interno (RawCatalogCoupon). Eles NÃO
// reproduzem o HTML/JSON real da Ofertas da China, cuja estrutura ainda não foi inspecionada. Quando o
// adaptador real existir, adicione aqui um teste com uma amostra real da página.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanCode, codeKey, isMercadoLivre, parseSourceDate } from "./normalize.ts";
import { prepareBatch } from "./prepare.ts";
import { runImport } from "./runner.ts";
import type { BatchResult, CouponStore, RunPatch } from "./runner.ts";
import { fetchJson, robotsDisallows, SourceFetchError } from "./source.ts";
import { assembleCapturedPages, buildPageUrl, fetchOfertaChinaCatalog, intervalGuard, pageLimit, parseOfertaChinaCatalog, parseOfertaChinaPage } from "./ofertachina.ts";
import { SourceFormatUnknown } from "./types.ts";
import { readFileSync } from "node:fs";
import type { ImportRow, RawCatalogCoupon } from "./types.ts";

const NOW = new Date("2026-11-28T15:00:00Z");
const ctx = { now: NOW, sourceName: "Ofertas da China", sourceUrl: "https://ofertachina.com.br/cupons" };

const ml = (over: RawCatalogCoupon): RawCatalogCoupon => ({ marketplace: "Mercado Livre", ...over });

// ---------- extração e validação do código ----------

test("extrai o código digitável exatamente, sem confundir com descrição", async () => {
  const { rows } = await prepareBatch(
    [ml({ code: "OFFSEMPRENOML", title: "Desconto em ferramentas", discountText: "20% OFF" })],
    ctx,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].coupon_code, "OFFSEMPRENOML");
  assert.equal(rows[0].discount_type, "percentage");
  assert.equal(rows[0].discount_value, 20);
  assert.ok(!rows[0].terms_text?.includes("OFFSEMPRENOML"));
});

test("cleanCode rejeita o que não é código", () => {
  for (const bad of ["20% OFF", "R$ 80", "MLB1234567890", "ATIVAR", "12345678", "", "ab", "COPIAR"]) {
    assert.equal(cleanCode(bad), null, bad);
  }
  assert.equal(cleanCode('  "OFF SEMPRE NO ML" '), "OFFSEMPRENOML"); // aspas e espaços removidos
  assert.equal(cleanCode("ofertaML_10"), "ofertaML_10"); // caixa preservada; letras e dígitos
});

test("palavra que repete título, descrição ou categoria não vira código", async () => {
  const r = await prepareBatch(
    [
      ml({ code: "Ferramentas", title: "Ferramentas", discountText: "20% OFF" }),
      ml({ code: "FERRAMENTAS", category: "Ferramentas", discountText: "20% OFF" }),
      ml({ code: "Descontoemferramentas", description: "Desconto em ferramentas", discountText: "20% OFF" }),
    ],
    ctx,
  );
  assert.equal(r.rows.length, 0);
  assert.equal(r.ignored.invalid_code, 3);
});

// ---------- identificação do Mercado Livre ----------

test("identifica Mercado Livre e ignora outras lojas ou rótulo ausente", async () => {
  assert.ok(isMercadoLivre("Mercado Livre"));
  assert.ok(isMercadoLivre("MERCADOLIVRE"));
  assert.ok(isMercadoLivre("mercado_livre"));
  assert.ok(!isMercadoLivre("Shopee"));
  assert.ok(!isMercadoLivre(undefined));
  const r = await prepareBatch(
    [
      { code: "SHOPEE10", marketplace: "Shopee", discountText: "10% OFF" },
      { code: "SEMLOJA10", discountText: "10% OFF" },
      ml({ code: "MLOK10", discountText: "10% OFF" }),
    ],
    ctx,
  );
  assert.equal(r.rows.length, 1);
  assert.equal(r.ignored.not_mercado_livre, 2);
});

// ---------- exclusões ----------

test("exclui cupom sem código digitável e cupom que exige ativação individual", async () => {
  const r = await prepareBatch(
    [
      ml({ title: "20% OFF em ferramentas", discountText: "20% OFF" }), // só descrição
      ml({ code: "   ", discountText: "20% OFF" }),
      ml({ code: "ATIVAR", discountText: "20% OFF" }), // botão, não código
      ml({ code: "CODIGOATIVO1", discountText: "20% OFF", requiresActivation: true }),
      ml({ code: "SEMDESCONTO" }), // sem desconto numérico: o schema exige discount_value > 0
    ],
    ctx,
  );
  assert.equal(r.rows.length, 0);
  assert.equal(r.ignored.missing_code, 2);
  assert.equal(r.ignored.invalid_code, 1);
  assert.equal(r.ignored.requires_activation, 1);
  assert.equal(r.ignored.missing_discount, 1);
});

test("não importa cupom vencido; rejeita link de origem sem https", async () => {
  const r = await prepareBatch(
    [
      ml({ code: "VENCIDO10", discountText: "10% OFF", validUntil: "27/11/2026" }),
      ml({ code: "HTTPRUIM10", discountText: "10% OFF", sourceUrl: "http://ofertachina.com.br/x" }),
    ],
    ctx,
  );
  assert.equal(r.rows.length, 0);
  assert.equal(r.ignored.expired, 1);
  assert.equal(r.ignored.invalid_source_url, 1);
});

// ---------- validade ----------

test("validade: converte datas completas, e nunca inventa quando falta ou está ambígua", () => {
  assert.equal(parseSourceDate("31/12/2026"), "2027-01-01T02:59:59.000Z"); // 23:59:59 em Brasília
  assert.equal(parseSourceDate("31 de dezembro de 2026"), "2027-01-01T02:59:59.000Z");
  assert.equal(parseSourceDate("2026-12-31"), "2027-01-01T02:59:59.000Z");
  assert.equal(parseSourceDate("2026-12-31T10:00:00Z"), "2026-12-31T10:00:00.000Z");
  assert.equal(parseSourceDate("31 de dezembro"), null); // sem ano
  assert.equal(parseSourceDate("31/02/2026"), null); // data inexistente
  assert.equal(parseSourceDate("em breve"), null);
  assert.equal(parseSourceDate(undefined), null);
});

test("sem validade explícita: expires_at fica null e o texto original é preservado", async () => {
  const r = await prepareBatch(
    [
      ml({ code: "SEMDATA10", discountText: "10% OFF" }),
      ml({ code: "SEMANO10", discountText: "10% OFF", validUntil: "Vence em 31 de dezembro" }),
    ],
    ctx,
  );
  assert.equal(r.rows[0].expires_at, null);
  assert.equal(r.rows[1].expires_at, null);
  assert.match(r.rows[1].terms_text ?? "", /Validade informada pela fonte: Vence em 31 de dezembro/);
});

// ---------- valores e condições ----------

test("lê desconto, compra mínima e limite a partir do texto", async () => {
  const r = await prepareBatch(
    [
      ml({ code: "FIXO80", title: "R$ 80 OFF Multicategoria", termsText: "Compra mínima R$ 1.000. Limite de R$ 80." }),
      ml({ code: "PCT15", discountText: "15% OFF", description: "Desconto até R$ 40 de desconto" }),
    ],
    ctx,
  );
  const [a, b] = r.rows;
  assert.deepEqual([a.discount_type, a.discount_value, a.min_purchase_amount, a.max_discount_amount], ["fixed_amount", 80, 1000, 80]);
  assert.deepEqual([b.discount_type, b.discount_value, b.max_discount_amount], ["percentage", 15, 40]);
});

// ---------- deduplicação ----------

test("deduplica no lote ignorando maiúsculas, minúsculas e espaços, e completa campos faltantes", async () => {
  const r = await prepareBatch(
    [
      ml({ code: "oferta 10", discountText: "10% OFF" }),
      ml({ code: "OFERTA10", discountText: "10% OFF", validUntil: "31/12/2099", minPurchase: 200 }),
    ],
    ctx,
  );
  assert.equal(r.rows.length, 1);
  assert.equal(r.ignored.duplicate_in_batch, 1);
  assert.equal(r.rows[0].min_purchase_amount, 200);
  assert.ok(r.rows[0].expires_at?.startsWith("2100-01-01"));
  assert.equal(codeKey("oferta 10"), codeKey("OFERTA10"));
});

test("hash estável: mesma entrada gera o mesmo hash; mudança de valor muda o hash", async () => {
  const input = ml({ code: "HASH10", discountText: "10% OFF" });
  const a = await prepareBatch([input], ctx);
  const b = await prepareBatch([{ ...input }], ctx);
  const c = await prepareBatch([{ ...input, discountText: "12% OFF" }], ctx);
  assert.equal(a.rows[0].content_hash, b.rows[0].content_hash);
  assert.notEqual(a.rows[0].content_hash, c.rows[0].content_hash);
});

// ---------- rotina completa, com banco simulado ----------

function fakeStore(overrides: Partial<CouponStore> = {}) {
  const calls: string[] = [];
  const finished: RunPatch[] = [];
  const sourceMarks: { success: boolean; error: string | null }[] = [];
  const store: CouponStore = {
    async startRun() { calls.push("startRun"); return "run-1"; },
    async importBatch(rows: ImportRow[]): Promise<BatchResult> {
      calls.push(`importBatch:${rows.length}`);
      return { inserted: rows.length, updated: 0, unchanged: 0, errors: [] };
    },
    async expireByDate() { calls.push("expireByDate"); return 0; },
    async disableMissing() { calls.push("disableMissing"); return 2; },
    async finishRun(_id, patch) { calls.push("finishRun"); finished.push(patch); },
    async markSource(p) { calls.push("markSource"); sourceMarks.push({ success: p.success, error: p.error }); },
    ...overrides,
  };
  return { store, calls, finished, sourceMarks };
}

const deps = (store: CouponStore, raws: () => Promise<RawCatalogCoupon[]>) => ({
  store, fetchAndParse: async () => ({ items: await raws(), complete: true }), now: () => NOW, sourceName: ctx.sourceName, sourceUrl: ctx.sourceUrl,
});

test("execução completa: importa, expira por data, marca ausentes e registra o log", async () => {
  const f = fakeStore();
  const s = await runImport(deps(f.store, async () => [
    ml({ code: "OKUM10", discountText: "10% OFF" }),
    ml({ code: "OKDOIS20", discountText: "20% OFF" }),
    { code: "OUTRA10", marketplace: "Shopee", discountText: "10% OFF" },
  ]));
  assert.equal(s.status, "succeeded");
  assert.equal(s.items_seen, 3);
  assert.equal(s.inserted, 2);
  assert.equal(s.ignored.not_mercado_livre, 1);
  assert.equal(s.missing_disabled, 2);
  assert.deepEqual(f.calls, ["startRun", "importBatch:2", "expireByDate", "disableMissing", "finishRun", "markSource"]);
  assert.equal(f.finished[0].coupons_inserted, 2);
});

test("falha da fonte: registra o erro e NÃO altera nem desativa nenhum cupom", async () => {
  const f = fakeStore();
  const s = await runImport(deps(f.store, async () => { throw new Error("Tempo esgotado ao consultar a fonte."); }));
  assert.equal(s.status, "failed");
  assert.equal(s.success, false);
  assert.match(s.errors[0], /Tempo esgotado/);
  assert.deepEqual(f.calls, ["startRun", "finishRun", "markSource"]);
  assert.equal(f.sourceMarks[0].success, false);
});

test("página sem cupons (HTML alterado): falha sem desativar os cupons existentes", async () => {
  const f = fakeStore();
  const s = await runImport(deps(f.store, async () => []));
  assert.equal(s.status, "failed");
  assert.ok(!f.calls.includes("disableMissing") && !f.calls.includes("importBatch:0"));
});

test("fonte com estrutura alterada: falha explícita e nenhum cupom é alterado", async () => {
  assert.throws(() => parseOfertaChinaCatalog("<html></html>", "text/html"), SourceFormatUnknown);
  const f = fakeStore();
  const s = await runImport(deps(f.store, async () => parseOfertaChinaCatalog('{"data":[]}')));
  assert.equal(s.status, "failed");
  assert.match(s.errors[0], /items/);
  assert.ok(!f.calls.some((c) => c.startsWith("importBatch") || c === "disableMissing"));
});

test("leitura incompleta: grava o que veio, mas NÃO marca cupons ausentes", async () => {
  const f = fakeStore();
  const s = await runImport({
    ...deps(f.store, async () => []),
    fetchAndParse: async () => ({ items: [ml({ code: "PARCIAL10", discountText: "10% OFF" })], complete: false, notes: ["Falha ao ler a página 3 de 6: x"] }),
  });
  assert.equal(s.status, "partial");
  assert.equal(s.inserted, 1);
  assert.match(s.errors[0], /página 3/);
  assert.ok(f.calls.includes("importBatch:1") && f.calls.includes("expireByDate"));
  assert.ok(!f.calls.includes("disableMissing"));
});

test("falha ao gravar no banco: segue para os próximos lotes e não marca ausentes", async () => {
  let n = 0;
  const f = fakeStore({
    async importBatch(rows) {
      n++;
      if (n === 1) throw new Error("connection reset");
      return { inserted: rows.length, updated: 0, unchanged: 0, errors: [] };
    },
  });
  const raws = Array.from({ length: 5 }, (_, i) => ml({ code: `LOTE${i}ABC`, discountText: "10% OFF" }));
  const s = await runImport({ ...deps(f.store, async () => raws), chunkSize: 2 });
  assert.equal(s.status, "partial");
  assert.equal(s.inserted, 3);
  assert.match(s.errors[0], /Erro ao salvar lote 1: connection reset/);
  assert.ok(f.calls.includes("expireByDate"));
  assert.ok(!f.calls.includes("disableMissing"));
});

test("erro por cupom devolvido pelo banco vira execução parcial e não marca ausentes", async () => {
  const f = fakeStore({
    async importBatch() {
      return { inserted: 1, updated: 0, unchanged: 0, errors: [{ code: "RUIM10", message: "violates check constraint" }] };
    },
  });
  const s = await runImport(deps(f.store, async () => [ml({ code: "BOM10XX", discountText: "10% OFF" }), ml({ code: "RUIM10", discountText: "10% OFF" })]));
  assert.equal(s.status, "partial");
  assert.ok(!f.calls.includes("disableMissing"));
});

test("dry-run não grava nada", async () => {
  const f = fakeStore();
  const s = await runImport({ ...deps(f.store, async () => [ml({ code: "SECO10", discountText: "10% OFF" })]), dryRun: true });
  assert.equal(s.valid, 1);
  assert.equal(s.dry_run, true);
  assert.deepEqual(f.calls, []);
});

// ---------- robots.txt ----------

test("robots.txt: respeita Disallow do grupo *, com Allow mais específico", () => {
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /cupons", "/cupons"), true);
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /api/", "/cupons"), false);
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /cupons\nAllow: /cupons", "/cupons"), false);
  assert.equal(robotsDisallows("User-agent: googlebot\nDisallow: /", "/cupons"), false);
  assert.equal(robotsDisallows("", "/cupons"), false);
});


// ---------- Ofertas da China: estrutura real (fixture da página 1) ----------

const FIXTURE_URL = new URL("./fixtures/ofertachina-cupons-page1.json", import.meta.url);
const page1Body = readFileSync(FIXTURE_URL, "utf8");
const page1Json = JSON.parse(page1Body);

/** Página sintética com a mesma estrutura da fonte (a fixture real só tem a página 1). */
function syntheticPage(page: number, count: number, perPage = 50, total = 267): string {
  const items = Array.from({ length: count }, (_, i) => ({
    id: page * 1000 + i, description: "10% OFF em produtos elegíveis", url: "https://www.mercadolivre.com.br",
    code: `SINT${page}X${i}`, discount_type: "percentage", discount_value: 10, discount_currency: "BRL",
    minimum_purchase_value: null, max_discount_value: null, starts_at: null, expires_at: null,
    max_uses: null, current_uses: 0, remaining_uses: null, is_active: true, category: null,
    store: { id: 1, name: "Mercado Livre", slug: "mercadolivre" },
  }));
  return JSON.stringify({ items, total, page, per_page: perPage });
}

test("fixture real: a resposta indica 267 cupons e traz só 50 na página 1", () => {
  assert.equal(page1Json.total, 267);
  assert.equal(page1Json.per_page, 50);
  assert.equal(page1Json.items.length, 50);
  const p = parseOfertaChinaPage(page1Body);
  assert.equal(p.rawCount, 50);
  assert.equal(Math.ceil(p.total / p.perPage), 6);
});

test("fixture real: identifica o Mercado Livre por store.slug e só entram cupons com código", async () => {
  const p = parseOfertaChinaPage(page1Body);
  const slugs = new Set(page1Json.items.map((i: { store: { slug: string } | null }) => i.store?.slug ?? null));
  assert.deepEqual([...slugs].sort(), ["aliexpress", "mercadolivre", null]);
  const r = await prepareBatch(p.items, ctx);
  const expectedMl = page1Json.items.filter((i: { store: { slug: string } | null; code: string }) => i.store?.slug === "mercadolivre" && i.code);
  assert.equal(expectedMl.length, 23);
  assert.equal(r.rows.length, 23);
  assert.equal(r.ignored.not_mercado_livre, 27); // 26 AliExpress + 1 sem loja
  assert.equal(r.ignored.missing_code + r.ignored.invalid_code + r.ignored.requires_activation, 0);
  assert.ok(r.rows.every((x) => x.marketplace === "mercado_livre"));
  assert.ok(!r.rows.some((x) => x.coupon_code === "80OFFSMFJKLM")); // cupom sem loja não é assumido como ML
});

test("fixture real: valores e validade são preservados como a fonte retornou", async () => {
  const r = await prepareBatch(parseOfertaChinaPage(page1Body).items, ctx);
  const by = (c: string) => r.rows.find((x) => x.coupon_code === c)!;

  const a = by("PROMOFLASH18");
  assert.deepEqual([a.discount_type, a.discount_value, a.min_purchase_amount, a.max_discount_amount], ["percentage", 18, 1, 500]);
  assert.equal(a.expires_at, "2027-01-01T05:59:00.000Z");

  const fixo = by("TSKMELI"); // tipo "fixed" da fonte -> fixed_amount
  assert.deepEqual([fixo.discount_type, fixo.discount_value, fixo.min_purchase_amount, fixo.max_discount_amount], ["fixed_amount", 280, 1199, null]);
  assert.equal(fixo.expires_at, null); // a fonte não informou validade: nada é inventado

  const semData = by("BLACKVIPMELI");
  assert.equal(semData.expires_at, null);
  assert.equal(by("MELIOFF35").expires_at, "2026-12-24T08:59:00.000Z");
  assert.equal(by("TECHOFF").expires_at, "2026-12-24T05:59:59.000Z");

  assert.equal(by("LIQUIDA").min_purchase_amount, null); // 0 = sem compra mínima
  assert.equal(by("MAPQHFAPEIC").min_purchase_amount, null); // ausente na fonte
  assert.match(by("PROMOFLASH18").terms_text ?? "", /válido até 31\/12/); // texto original preservado
  assert.equal(by("PROMOFLASH18").source_url, "https://ofertachina.com.br/cupons");
});

test("fixture real: cupom vencido segundo a data da fonte é ignorado, sem alterar os demais", async () => {
  const depois = { ...ctx, now: new Date("2026-12-22T12:00:00Z") };
  const r = await prepareBatch(parseOfertaChinaPage(page1Body).items, depois);
  assert.equal(r.ignored.expired, 2); // MELIVIP15 e APROVEITANOML25 (até 21/12)
  assert.equal(r.rows.length, 21);
});

test("fixture real: importação mantém tudo em pending_review (a rotina não publica)", async () => {
  const f = fakeStore();
  const s = await runImport(deps(f.store, async () => parseOfertaChinaCatalog(page1Body)));
  assert.equal(s.status, "succeeded");
  assert.equal(s.inserted, 23);
  assert.deepEqual(f.calls.filter((c) => !c.startsWith("importBatch")), ["startRun", "expireByDate", "disableMissing", "finishRun", "markSource"]);
});

test("ignora cupom sem código, inativo, esgotado, em outra moeda ou que exige ativação", async () => {
  const base = { ...page1Json.items.find((i: { store: { slug: string } | null }) => i.store?.slug === "mercadolivre") };
  const mk = (over: Record<string, unknown>) => ({ ...base, ...over });
  const body = JSON.stringify({
    total: 6, page: 1, per_page: 50,
    items: [
      mk({ code: "" }),
      mk({ code: null }),
      mk({ code: "INATIVO10", is_active: false }),
      mk({ code: "ESGOTADO10", max_uses: 5, current_uses: 5, remaining_uses: 0 }),
      mk({ code: "DOLAR10", discount_currency: "USD" }),
      mk({ code: "ATIVE10", description: "10% OFF — ative o cupom na sua conta antes de comprar" }),
      mk({ code: "BOM10XX" }),
    ],
  });
  const r = await prepareBatch(parseOfertaChinaPage(body).items, ctx);
  assert.deepEqual(r.rows.map((x) => x.coupon_code), ["BOM10XX"]);
  assert.equal(r.ignored.missing_code, 2);
  assert.equal(r.ignored.inactive, 1);
  assert.equal(r.ignored.exhausted, 1);
  assert.equal(r.ignored.unsupported_currency, 1);
  assert.equal(r.ignored.requires_activation, 1);
});

test("paginação: com 267 cupons e 50 por página lê as 6 páginas e junta tudo", async () => {
  const sizes = [50, 50, 50, 50, 50, 17];
  const asked: number[] = [];
  const sleeps: number[] = [];
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => { asked.push(p); return p === 1 ? page1Body : syntheticPage(p, sizes[p - 1]); },
    sleep: async (ms) => { sleeps.push(ms); },
    delayMs: 2000, maxPages: 20, limit: 50,
  });
  assert.deepEqual(asked, [1, 2, 3, 4, 5, 6]);
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 267);
  assert.deepEqual(sleeps, [2000, 2000, 2000, 2000, 2000]); // intervalo entre páginas, nenhum antes da primeira
  assert.equal(r.meta?.pages_expected, 6);
});

test("paginação: execução completa não considera a página 1 como catálogo inteiro", async () => {
  const f = fakeStore();
  const s = await runImport({
    ...deps(f.store, async () => []),
    fetchAndParse: () => fetchOfertaChinaCatalog({
      fetchPage: async (p) => (p === 1 ? page1Body : syntheticPage(p, p === 6 ? 17 : 50)),
      sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
    }),
  });
  assert.equal(s.items_seen, 267);
  assert.equal(s.mercado_livre, 23 + 217); // 23 do ML na página 1 + 217 sintéticas (todas ML)
  assert.equal(s.with_valid_code, 23 + 217);
  assert.equal(s.source?.total_reported, 267);
  assert.equal(s.source?.items_received, 267);
  assert.equal(s.valid, 23 + 217); // 23 do ML na página 1 + 5*50-... páginas sintéticas (todas ML)
  assert.ok(f.calls.includes("disableMissing"));
});

test("paginação: falha numa página intermediária deixa a leitura incompleta e não marca ausentes", async () => {
  const f = fakeStore();
  const asked: number[] = [];
  const s = await runImport({
    ...deps(f.store, async () => []),
    fetchAndParse: () => fetchOfertaChinaCatalog({
      fetchPage: async (p) => {
        asked.push(p);
        if (p === 4) throw new Error("Resposta HTTP inesperada da fonte: 500.");
        return p === 1 ? page1Body : syntheticPage(p, 50);
      },
      sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
    }),
  });
  assert.deepEqual(asked, [1, 2, 3, 4]); // para na falha, sem insistir
  assert.equal(s.status, "partial");
  assert.match(s.errors.join(" "), /página 4 de 6/);
  assert.ok(f.calls.some((c) => c.startsWith("importBatch")));
  assert.ok(!f.calls.includes("disableMissing"));
});

test("paginação: HTTP 429 interrompe a coleta sem novas tentativas", async () => {
  const asked: number[] = [];
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => {
      asked.push(p);
      if (p === 2) throw new Error("A fonte pediu para reduzir o ritmo de consultas (HTTP 429).");
      return page1Body;
    },
    sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
  });
  assert.deepEqual(asked, [1, 2]);
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 50);
});

test("paginação: falha na primeira página falha a execução e nada é alterado", async () => {
  const f = fakeStore();
  const s = await runImport({
    ...deps(f.store, async () => []),
    fetchAndParse: () => fetchOfertaChinaCatalog({
      fetchPage: async () => { throw new Error("Falha de conexão com a fonte."); },
      sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
    }),
  });
  assert.equal(s.status, "failed");
  assert.deepEqual(f.calls, ["startRun", "finishRun", "markSource"]);
});

test("paginação: respeita o teto de páginas e marca a leitura como incompleta", async () => {
  const asked: number[] = [];
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => { asked.push(p); return p === 1 ? page1Body : syntheticPage(p, 50); },
    sleep: async () => {}, delayMs: 0, maxPages: 3, limit: 50,
  });
  assert.deepEqual(asked, [1, 2, 3]);
  assert.equal(r.complete, false);
  assert.match(r.notes!.join(" "), /limite por execução/);
});

test("paginação: página vazia antes do total, ou página diferente da pedida, é leitura incompleta/erro", async () => {
  const vazia = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => (p === 1 ? page1Body : syntheticPage(p, 0)),
    sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
  });
  assert.equal(vazia.complete, false);
  const trocada = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => (p === 1 ? page1Body : syntheticPage(1, 50)),
    sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
  });
  assert.equal(trocada.complete, false);
  assert.match(trocada.notes!.join(" "), /devolveu a página 1/);
});

test("paginação: catálogo de uma página só é completo", async () => {
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async () => syntheticPage(1, 12, 50, 12),
    sleep: async () => { throw new Error("não deveria esperar"); }, delayMs: 5000, maxPages: 20, limit: 50,
  });
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 12);
});

const REAL_URL =
  "https://ofertachina.com.br/api/coupons?status=active&skip=0&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc";

test("URL real da API: páginas 1, 2 e 3 usam skip = (página - 1) * limit e preservam os filtros", () => {
  assert.equal(buildPageUrl(REAL_URL, 1), REAL_URL);
  assert.equal(
    buildPageUrl(REAL_URL, 2),
    "https://ofertachina.com.br/api/coupons?status=active&skip=50&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc",
  );
  assert.equal(
    buildPageUrl(REAL_URL, 3),
    "https://ofertachina.com.br/api/coupons?status=active&skip=100&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc",
  );
  const skips = [1, 2, 3, 4, 5, 6].map((p) => new URL(buildPageUrl(REAL_URL, p)).searchParams.get("skip"));
  assert.deepEqual(skips, ["0", "50", "100", "150", "200", "250"]);
  for (const p of [1, 2, 3, 6]) {
    const q = new URL(buildPageUrl(REAL_URL, p)).searchParams;
    assert.deepEqual(
      [q.get("status"), q.get("limit"), q.get("store_id"), q.get("has_code"), q.get("sort_by"), q.get("sort_order"), q.has("page")],
      ["active", "50", "12", "true", "created_at", "desc", false],
    );
  }
});

test("URL da página: ignora skip da URL configurada, respeita outro limit, exige https, limit e página válida", () => {
  assert.equal(new URL(buildPageUrl(REAL_URL.replace("skip=0", "skip=999"), 2)).searchParams.get("skip"), "50");
  assert.equal(new URL(buildPageUrl(REAL_URL.replace("limit=50", "limit=20"), 3)).searchParams.get("skip"), "40");
  assert.equal(pageLimit(REAL_URL), 50);
  assert.throws(() => buildPageUrl(REAL_URL.replace("https:", "http:"), 1), /https/);
  assert.throws(() => buildPageUrl(REAL_URL.replace("&limit=50", ""), 1), /limit/);
  assert.throws(() => buildPageUrl(REAL_URL.replace("limit=50", "limit=0"), 1), /limit/);
  assert.throws(() => buildPageUrl(REAL_URL, 0), /página/);
  assert.throws(() => buildPageUrl(REAL_URL, 1.5), /página/);
});

/** API simulada: lê skip/limit da URL pedida (como a real) e responde com 267 cupons no total. */
function fakeApi(opts: { fail?: (skip: number) => Error | null; perPage?: number; total?: (skip: number) => number } = {}) {
  const asked: string[] = [];
  const handler = async (url: string): Promise<string> => {
    asked.push(url);
    const q = new URL(url).searchParams;
    const skip = Number(q.get("skip"));
    const limit = Number(q.get("limit"));
    const err = opts.fail?.(skip);
    if (err) throw err;
    const page = skip / limit + 1;
    if (page === 1) return page1Body;
    const count = Math.min(limit, 267 - skip);
    return syntheticPage(page, count, opts.perPage ?? limit, opts.total?.(skip) ?? 267);
  };
  return { asked, handler };
}
const runCatalog = (api: { handler(url: string): Promise<string> }) =>
  fetchOfertaChinaCatalog({
    fetchPage: (p) => api.handler(buildPageUrl(REAL_URL, p)),
    sleep: async () => {}, delayMs: 0, maxPages: 20, limit: pageLimit(REAL_URL),
  });

test("coleta completa pela URL real: pede skip 0..250, junta 267 registros e importa só ML com código", async () => {
  const api = fakeApi();
  const r = await runCatalog(api);
  assert.deepEqual(api.asked.map((u) => new URL(u).searchParams.get("skip")), ["0", "50", "100", "150", "200", "250"]);
  assert.ok(api.asked.every((u) => u.startsWith("https://ofertachina.com.br/api/coupons?status=active&skip=")));
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 267);
  assert.equal(r.meta?.pages_fetched, 6);
});

test("consulta real de 01/12/2026 (total 176): 4 páginas, skip 0/50/100/150, a última com 26 registros", async () => {
  const asked: string[] = [];
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => {
      const url = buildPageUrl(REAL_URL, p);
      asked.push(new URL(url).searchParams.get("skip")!);
      return syntheticPage(p, p === 4 ? 26 : 50, 50, 176);
    },
    sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
  });
  assert.deepEqual(asked, ["0", "50", "100", "150"]);
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 176);
  assert.equal(r.meta?.pages_expected, 4);
});

test("página intermediária com erro: execução partial, nada desativado nem apagado", async () => {
  const f = fakeStore();
  const api = fakeApi({ fail: (skip) => (skip === 150 ? new SourceFetchError("Resposta HTTP inesperada da fonte: 503.", 503) : null) });
  const s = await runImport({ ...deps(f.store, async () => []), fetchAndParse: () => runCatalog(api) });
  assert.equal(s.status, "partial");
  assert.match(s.errors.join(" "), /página 4 de 6/);
  assert.ok(!f.calls.includes("disableMissing"));
  assert.ok(f.calls.includes("finishRun") && f.calls.includes("markSource"));
});

test("dados inconsistentes entre páginas (total ou per_page diferentes) tornam a leitura incompleta", async () => {
  const total = await runCatalog(fakeApi({ total: (skip) => (skip === 100 ? 300 : 267) }));
  assert.equal(total.complete, false);
  assert.match(total.notes!.join(" "), /página 3/);
  assert.equal(total.items.length, 100);
});

test("a fonte devolver per_page diferente do limit pedido recusa a coleta (offsets pulariam registros)", async () => {
  await assert.rejects(
    () => fetchOfertaChinaCatalog({ fetchPage: async () => page1Body, sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 100 }),
    /limit=100.*per_page=50/,
  );
});

test("HTTP 429 real em fetchJson vira SourceFetchError(429), sem nova tentativa; a execução falha sem alterar dados", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("slow down", { status: 429 }); }) as typeof fetch;
  try {
    await assert.rejects(() => fetchJson(REAL_URL), (e: unknown) => e instanceof SourceFetchError && e.status === 429);
    assert.equal(calls, 1);
    const f = fakeStore();
    const s = await runImport({ ...deps(f.store, async () => []), fetchAndParse: () => fetchOfertaChinaCatalog({
      fetchPage: (p) => fetchJson(buildPageUrl(REAL_URL, p)), sleep: async () => {}, delayMs: 0, maxPages: 20, limit: 50,
    }) });
    assert.equal(s.status, "failed");
    assert.match(s.errors[0], /429/);
    assert.deepEqual(f.calls, ["startRun", "finishRun", "markSource"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("a rotina nunca ativa: a edge function fixa pending_review e não lê variável de status nem de parâmetro de página", () => {
  const edge = readFileSync(new URL("../../coupon-catalog-import/index.ts", import.meta.url), "utf8");
  assert.match(edge, /const DEFAULT_STATUS = "pending_review"/);
  assert.match(edge, /p_default_status: DEFAULT_STATUS/);
  assert.doesNotMatch(edge, /COUPON_IMPORT_DEFAULT_STATUS|OFERTACHINA_PAGE_PARAM/);
  assert.doesNotMatch(edge, /coupon_publications/);
  const sql = readFileSync(new URL("../../../migrations/20261128120000_coupon_catalog_import.sql", import.meta.url), "utf8");
  assert.match(sql, /p_default_status is distinct from 'pending_review'/);
});

test("intervalo mínimo entre consultas à fonte", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  assert.deepEqual(intervalGuard(null, now, 120), { skip: false, waitMinutes: 0 });
  assert.deepEqual(intervalGuard("2026-12-01T11:00:00Z", now, 120), { skip: true, waitMinutes: 60 });
  assert.equal(intervalGuard("2026-12-01T09:59:00Z", now, 120).skip, false);
});

test("JSON inválido ou sem items/total falha de forma explícita", () => {
  assert.throws(() => parseOfertaChinaPage("não é json"), SourceFormatUnknown);
  assert.throws(() => parseOfertaChinaPage('{"items":[]}'), /total/);
  assert.throws(() => parseOfertaChinaPage('{"total":1}'), /items/);
});

// ---- Captura pela extensão (páginas que a própria página da Ofertas da China consultou) ----
const cap = (skip: number, count: number, total = 176, perPage = 50, extra = "") => ({
  url: `https://ofertachina.com.br/api/coupons?status=active&skip=${skip}&limit=${perPage}&store_id=12&has_code=true&sort_by=created_at&sort_order=desc${extra}`,
  body: JSON.parse(syntheticPage(skip / perPage + 1, count, perPage, total)),
});
const full176 = () => [cap(0, 50), cap(50, 50), cap(100, 50), cap(150, 26)];

test("extensão: 4 capturas (176 cupons) formam leitura completa, mesmo fora de ordem", () => {
  const r = assembleCapturedPages([cap(100, 50), cap(0, 50), cap(150, 26), cap(50, 50)]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.notes, []);
  assert.equal(r.items.length, 176);
  assert.deepEqual(r.items.slice(0, 2).map((i) => i.code), ["SINT1X0", "SINT1X1"]); // ordenado por página
  assert.equal(r.meta?.pages_expected, 4);
  assert.equal(r.meta?.items_received, 176);
});

test("extensão: página faltando, captura repetida e contagem divergente tornam a leitura incompleta", () => {
  const missing = assembleCapturedPages([cap(0, 50), cap(50, 50), cap(150, 26)]);
  assert.equal(missing.complete, false);
  assert.match(missing.notes!.join(" "), /Faltam as páginas 3 de 4/);
  assert.equal(missing.items.length, 126);

  const repeated = assembleCapturedPages([...full176(), cap(50, 50)]);
  assert.equal(repeated.complete, true);
  assert.equal(repeated.items.length, 176); // a mesma página capturada duas vezes não duplica

  const wrongCount = assembleCapturedPages([cap(0, 50), cap(50, 40), cap(100, 50), cap(150, 26)]);
  assert.equal(wrongCount.complete, false);
  assert.match(wrongCount.notes!.join(" "), /skip=50: vieram 40 itens, esperados 50/);
});

test("extensão: consultas com filtros diferentes ou total divergente não contam como catálogo completo", () => {
  const mixed = assembleCapturedPages([...full176(), cap(0, 50, 176, 50, "&category=x")]);
  assert.equal(mixed.complete, false);
  assert.match(mixed.notes!.join(" "), /2 consultas diferentes/);
  const diverge = assembleCapturedPages([cap(0, 50), cap(50, 50, 200)]);
  assert.equal(diverge.complete, false);
  assert.match(diverge.notes!.join(" "), /divergem em total\/per_page/);
});

test("extensão: só aceita o endpoint de cupons da Ofertas da China, em https, e ignora o resto", () => {
  const bad = [
    { url: "https://evil.example/api/coupons?skip=0&limit=50", body: JSON.parse(syntheticPage(1, 50, 50, 50)) },
    { url: "http://ofertachina.com.br/api/coupons?skip=0&limit=50", body: JSON.parse(syntheticPage(1, 50, 50, 50)) },
    { url: "https://ofertachina.com.br/api/stores?skip=0", body: JSON.parse(syntheticPage(1, 50, 50, 50)) },
    { url: "not a url", body: {} },
    { url: "https://ofertachina.com.br/api/coupons?skip=-1&limit=50", body: JSON.parse(syntheticPage(1, 50, 50, 50)) },
    { url: "https://ofertachina.com.br/api/coupons?skip=0&limit=50", body: { items: "x" } },
  ];
  const r = assembleCapturedPages(bad);
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 0);
  assert.equal(r.notes!.filter((n) => /ignorada/.test(n)).length, 6);
  assert.throws(() => assembleCapturedPages([]), /Nenhuma página/);
});

test("extensão: pipeline completo pelas capturas — importa só ML com código, em revisão, sem desativar ausentes", async () => {
  const f = fakeStore();
  const s = await runImport({ ...deps(f.store, async () => []), fetchAndParse: async () => assembleCapturedPages(full176()) });
  assert.equal(s.status, "succeeded");
  assert.equal(s.items_seen, 176);
  assert.equal(s.mercado_livre, 176);
  assert.equal(s.with_valid_code, 176);
  assert.equal(s.valid, 176);
  assert.equal(s.source?.total_reported, 176);
});

test("coupon-extension-import: JWT + permissão, pending_review fixo, sem desativar ausentes, sem fila de publicação, sem consulta à fonte", () => {
  const edge = readFileSync(new URL("../../coupon-extension-import/index.ts", import.meta.url), "utf8");
  assert.match(edge, /has_ofertix_permission/);
  assert.match(edge, /const PERMISSION = "coupons\.import"/);
  assert.match(edge, /const DEFAULT_STATUS = "pending_review"/);
  assert.match(edge, /p_default_status: DEFAULT_STATUS/);
  assert.match(edge, /async disableMissing\(\) \{\s*return 0;/); // nunca chama disable_missing_catalog_coupons
  assert.doesNotMatch(edge, /disable_missing_catalog_coupons|coupon_publications|fetchJson|assertRobotsAllow/);
  assert.match(edge, /!source\.enabled && !dryRun/);
});

const partial3 = () => [cap(0, 50), cap(50, 50), cap(150, 26)]; // falta a página skip=100

test("captura incompleta é retida por padrão: partial, nada gravado, motivo e quantidade no relatório", async () => {
  const f = fakeStore();
  const s = await runImport({ ...deps(f.store, async () => []), holdIncomplete: true, fetchAndParse: async () => assembleCapturedPages(partial3()) });
  assert.equal(s.status, "partial");
  assert.equal(s.success, false);
  assert.equal(s.written, false);
  assert.equal(s.items_seen, 126);
  assert.equal(s.source?.complete, false);
  assert.match(s.errors.join(" "), /Faltam as páginas 3 de 4/);
  assert.match(s.errors.join(" "), /não foi gravada/);
  assert.ok(!f.calls.includes("importBatch"), "não pode gravar cupons");
  assert.ok(!f.calls.includes("expireByDate"));
  assert.equal(f.finished.at(-1)?.status, "partial"); // a execução fica registrada como partial
});

test("captura incompleta com allow_partial explícito: grava em revisão, status partial, sem desativar ausentes", async () => {
  const f = fakeStore();
  const s = await runImport({ ...deps(f.store, async () => []), holdIncomplete: false, fetchAndParse: async () => assembleCapturedPages(partial3()) });
  assert.equal(s.status, "partial");
  assert.equal(s.written, true);
  assert.equal(s.inserted, 126);
  assert.equal(s.missing_disabled, 0);
  assert.match(s.errors.join(" "), /Faltam as páginas/);
});

test("captura completa é gravada normalmente mesmo com holdIncomplete", async () => {
  const f = fakeStore();
  const s = await runImport({ ...deps(f.store, async () => []), holdIncomplete: true, fetchAndParse: async () => assembleCapturedPages(full176()) });
  assert.equal(s.status, "succeeded");
  assert.equal(s.written, true);
  assert.equal(s.inserted, 176);
});

test("dry run de captura incompleta: partial, written=false, nenhuma gravação", async () => {
  const f = fakeStore();
  const s = await runImport({ ...deps(f.store, async () => []), dryRun: true, holdIncomplete: true, fetchAndParse: async () => assembleCapturedPages(partial3()) });
  assert.equal(s.status, "partial");
  assert.equal(s.written, false);
  assert.deepEqual(f.calls, []);
});

test("coupon-extension-import: allow_partial só vale se enviado como true; padrão retém captura incompleta", () => {
  const edge = readFileSync(new URL("../../coupon-extension-import/index.ts", import.meta.url), "utf8");
  assert.match(edge, /const allowPartial = payload\?\.allow_partial === true/);
  assert.match(edge, /holdIncomplete: !allowPartial/);
  assert.match(edge, /held_for_validation/);
});

test("isolamento: o fluxo da extensão não chama coupon-ingest, publisher, Telegram nem fila de publicação", () => {
  const files = [
    "../../coupon-extension-import/index.ts",
    "./runner.ts", "./prepare.ts", "./normalize.ts", "./ofertachina.ts",
    "../../../../docs/extension-ofertachina/background-send.ts",
    "../../../../docs/extension-ofertachina/content-script.ts",
    "../../../../docs/extension-ofertachina/page-interceptor.ts",
    "../../../../docs/extension-ofertachina/capture-store.ts",
  ];
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /coupon-ingest|coupon-telegram-publisher|telegram|coupon_publications|publication-worker|functions\/v1\/(?!coupon-extension-import)/i, f);
  }
  // A RPC usada grava só pending_review e não toca em publicação.
  const mig = readFileSync(new URL("../../../migrations/20261128120000_coupon_catalog_import.sql", import.meta.url), "utf8");
  const fn = mig.slice(mig.indexOf("function public.import_catalog_coupons"), mig.indexOf("function public.expire_catalog_coupons"));
  assert.ok(fn.length > 100);
  assert.doesNotMatch(fn, /coupon_publications|telegram/i);
});

test("permissão coupons.import é concedível: está no catálogo da UI e na lista aceita pela função admin-user-management", () => {
  const ui = readFileSync(new URL("../../../../src/pages/Usuarios.tsx", import.meta.url), "utf8");
  const adm = readFileSync(new URL("../../admin-user-management/index.ts", import.meta.url), "utf8");
  assert.match(ui, /\["coupons\.import",/);
  assert.match(adm, /const actionKeys=\[[^\]]*"coupons\.import"/);
});

test("captura automática: o manifest injeta os scripts na página da Ofertas da China sem botão manual", () => {
  const m = JSON.parse(readFileSync(new URL("../../../../docs/extension-ofertachina/manifest.snippet.json", import.meta.url), "utf8"));
  const toRe = (p: string) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
  for (const cs of m.content_scripts) {
    assert.equal(cs.run_at, "document_start");
    assert.ok(cs.matches.some((p: string) => toRe(p).test("https://ofertachina.com.br/cupons")));
    assert.ok(!cs.matches.some((p: string) => toRe(p).test("https://exemplo.com/cupons")));
  }
  assert.equal(m.content_scripts[0].world, "MAIN");
  const content = readFileSync(new URL("../../../../docs/extension-ofertachina/content-script.ts", import.meta.url), "utf8");
  assert.doesNotMatch(content, /addEventListener\(\s*["']click["']/); // nenhum botão manual
});
