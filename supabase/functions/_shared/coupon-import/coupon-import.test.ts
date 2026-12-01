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
import { robotsDisallows } from "./source.ts";
import { buildPageUrl, fetchOfertaChinaCatalog, intervalGuard, parseOfertaChinaCatalog, parseOfertaChinaPage } from "./ofertachina.ts";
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
    delayMs: 2000, maxPages: 20,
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
      sleep: async () => {}, delayMs: 0, maxPages: 20,
    }),
  });
  assert.equal(s.items_seen, 267);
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
      sleep: async () => {}, delayMs: 0, maxPages: 20,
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
    sleep: async () => {}, delayMs: 0, maxPages: 20,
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
      sleep: async () => {}, delayMs: 0, maxPages: 20,
    }),
  });
  assert.equal(s.status, "failed");
  assert.deepEqual(f.calls, ["startRun", "finishRun", "markSource"]);
});

test("paginação: respeita o teto de páginas e marca a leitura como incompleta", async () => {
  const asked: number[] = [];
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => { asked.push(p); return p === 1 ? page1Body : syntheticPage(p, 50); },
    sleep: async () => {}, delayMs: 0, maxPages: 3,
  });
  assert.deepEqual(asked, [1, 2, 3]);
  assert.equal(r.complete, false);
  assert.match(r.notes!.join(" "), /limite por execução/);
});

test("paginação: página vazia antes do total, ou página diferente da pedida, é leitura incompleta/erro", async () => {
  const vazia = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => (p === 1 ? page1Body : syntheticPage(p, 0)),
    sleep: async () => {}, delayMs: 0, maxPages: 20,
  });
  assert.equal(vazia.complete, false);
  const trocada = await fetchOfertaChinaCatalog({
    fetchPage: async (p) => (p === 1 ? page1Body : syntheticPage(1, 50)),
    sleep: async () => {}, delayMs: 0, maxPages: 20,
  });
  assert.equal(trocada.complete, false);
  assert.match(trocada.notes!.join(" "), /devolveu a página 1/);
});

test("paginação: catálogo de uma página só é completo", async () => {
  const r = await fetchOfertaChinaCatalog({
    fetchPage: async () => syntheticPage(1, 12, 50, 12),
    sleep: async () => { throw new Error("não deveria esperar"); }, delayMs: 5000, maxPages: 20,
  });
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 12);
});

test("URL da página troca só o parâmetro de paginação; exige https", () => {
  assert.equal(
    buildPageUrl("https://api.exemplo.com/v1/coupons?per_page=50&x=1", 3),
    "https://api.exemplo.com/v1/coupons?per_page=50&x=1&page=3",
  );
  assert.equal(buildPageUrl("https://api.exemplo.com/v1/coupons?page=1", 2), "https://api.exemplo.com/v1/coupons?page=2");
  assert.throws(() => buildPageUrl("http://api.exemplo.com/c", 1), /https/);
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
