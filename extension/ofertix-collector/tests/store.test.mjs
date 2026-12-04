import { test } from "node:test";
import assert from "node:assert/strict";
import { K, cap, item, pageBody, api, fullStore } from "./helpers.mjs";

test("parsing: 4 respostas (skip 0/50/100/150) formam captura completa de 176 cupons", () => {
  const s = fullStore().summary();
  assert.deepEqual({ ...s }, { total: 176, perPage: 50, pagesExpected: 4, pagesCaptured: 4, responses: 4, itemsCaptured: 176, uniqueItems: 176, duplicateItems: 0, complete: true, issues: [] });
});

test("múltiplas páginas fora de ordem e a mesma página repetida não duplicam", () => {
  const s = new K.CaptureStore();
  for (const k of [100, 0, 150, 50, 50, 0]) s.add(cap(k));
  const sum = s.summary();
  assert.equal(sum.pagesCaptured, 4);
  assert.equal(sum.responses, 6); // respostas recebidas
  assert.equal(sum.itemsCaptured, 176); // sem duplicar itens
  assert.equal(sum.complete, true);
  assert.deepEqual(s.list().map((c) => new URL(c.url).searchParams.get("skip")), ["0", "50", "100", "150"]);
});

test("captura parcial: falta página, página curta, total/per_page divergentes, offset inesperado", () => {
  const miss = new K.CaptureStore();
  for (const k of [0, 50, 150]) miss.add(cap(k));
  assert.equal(miss.summary().complete, false);
  assert.match(miss.summary().issues.join(" "), /Faltam os offsets skip=100/);

  const short = new K.CaptureStore();
  for (const k of [0, 50, 100, 150]) short.add(cap(k, (b) => (k === 50 ? { ...b, items: b.items.slice(0, 49) } : b)));
  assert.match(short.summary().issues.join(" "), /skip=50: 49 itens em vez de 50/);

  const tot = new K.CaptureStore();
  for (const k of [0, 50, 100, 150]) tot.add(cap(k, (b) => (k === 100 ? { ...b, total: 177 } : b)));
  assert.match(tot.summary().issues.join(" "), /skip=100: total diferente/);

  const per = new K.CaptureStore();
  for (const k of [0, 50, 100, 150]) per.add(cap(k, (b) => (k === 50 ? { ...b, per_page: 25 } : b)));
  assert.match(per.summary().issues.join(" "), /per_page diferente/);

  const off = new K.CaptureStore();
  off.add(cap(0)); off.add({ url: api(75), body: pageBody(50) });
  assert.match(off.summary().issues.join(" "), /skip=75 não é um offset esperado/);
});

test("HTTP 200 sozinho não é captura completa: só a primeira página não basta", () => {
  const s = new K.CaptureStore();
  s.add(cap(0));
  assert.equal(s.summary().complete, false);
});

test("respostas inválidas são ignoradas: sem items, JSON estranho, URL inválida, skip inválido", () => {
  const s = new K.CaptureStore();
  assert.equal(s.add({ url: api(0), body: { total: 1 } }), false);
  assert.equal(s.add({ url: api(0), body: null }), false);
  assert.equal(s.add({ url: "não é url", body: pageBody(0) }), false);
  assert.equal(s.add({ url: api("abc"), body: pageBody(0) }), false);
  assert.equal(s.add(undefined), false);
  assert.equal(s.summary().itemsCaptured, 0);
  assert.equal(s.summary().complete, false);
});

test("campos ausentes: cupom sem código/loja continua contado e nada é inventado", () => {
  const s = new K.CaptureStore();
  s.add({ url: api(0), body: { total: 2, page: 1, per_page: 50, items: [{ id: 1 }, { description: "sem id nem código" }] } });
  const sum = s.summary();
  assert.equal(sum.itemsCaptured, 2);
  assert.equal(sum.uniqueItems, 2);
  assert.equal(sum.complete, true); // 2 itens esperados e recebidos; a validação de conteúdo é do servidor
  assert.deepEqual(s.list()[0].body.items[1], { description: "sem id nem código" }); // dado original preservado
});

test("deduplicação: id igual repetido conta como duplicado; códigos parecidos com ids diferentes NÃO colidem", () => {
  assert.equal(K.couponKey(item(1)), "id:1");
  const s = new K.CaptureStore();
  s.add({ url: api(0), body: { total: 4, page: 1, per_page: 50, items: [item(1), item(2, { code: "CUPOM1X " }), item(1), item(3, { code: "cupom1x" })] } });
  const sum = s.summary();
  assert.equal(sum.duplicateItems, 1); // só o id 1 repetido
  assert.equal(sum.uniqueItems, 3);
  assert.match(sum.issues.join(" "), /1 cupom\(ns\) repetido/);
  // sem id: loja + código normalizado
  assert.equal(K.couponKey({ code: " ab c1 ", store: { slug: "mercadolivre" } }), "code:mercadolivre:ABC1");
  assert.notEqual(K.couponKey({ code: "ABC1", store: { slug: "mercadolivre" } }), K.couponKey({ code: "ABC1", store: { slug: "shopee" } }));
  assert.equal(K.couponKey({}), null);
});

test("consultas extras do site não apagam a lista principal (nunca se misturam) e clear() zera", () => {
  const s = new K.CaptureStore();
  s.add(cap(0)); s.add(cap(50));
  // o site faz outra consulta (ex.: contagem ou filtro) depois: a lista principal continua, sem misturar
  s.add({ url: api(0, "&category=x"), body: { total: 0, page: 1, per_page: 50, items: [] } });
  s.add(cap(100, (b) => b, "&category=y"));
  assert.equal(s.summary().pagesCaptured, 2);
  assert.equal(s.summary().itemsCaptured, 100);
  assert.equal(s.groups.size, 3);
  assert.deepEqual(s.list().map((c) => c.url), [api(0), api(50)]);
  // uma consulta maior passa a ser a principal (também sem misturar)
  const big = new K.CaptureStore(); big.add(cap(0, (b) => ({ ...b, items: b.items.slice(0, 10) }), "&category=x")); big.add(cap(0)); 
  assert.equal(big.summary().itemsCaptured, 50);
  s.clear();
  assert.equal(s.summary().itemsCaptured, 0);
  assert.equal(s.summary().responses, 0);
});

test("digest: muda com qualquer campo relevante e não depende da ordem", async () => {
  const base = fullStore().list();
  const d0 = await K.digestOfCaptures(base);
  assert.equal(await K.digestOfCaptures(fullStore().list()), d0);
  assert.equal(await K.digestOfCaptures([...base].reverse()), d0);
  const seen = new Set([d0]);
  const changes = {
    desconto: (i) => { i.discount_value = 15; }, validade: (i) => { i.expires_at = "2026-12-31T23:59:00Z"; },
    título: (i) => { i.description = "20% OFF"; }, condições: (i) => { i.minimum_purchase_value = 199; },
    status: (i) => { i.is_active = false; }, usos: (i) => { i.remaining_uses = 0; }, código: (i) => { i.code = "OUTRO10X"; },
  };
  for (const [name, fn] of Object.entries(changes)) {
    const copy = structuredClone(base);
    fn(copy[1].body.items[3]);
    const d = await K.digestOfCaptures(copy);
    assert.ok(!seen.has(d), `${name} deve mudar o digest`);
    seen.add(d);
  }
  const re = structuredClone(base);
  re[0].body.items[0] = Object.fromEntries(Object.entries(re[0].body.items[0]).reverse());
  assert.equal(await K.digestOfCaptures(re), d0);
});
