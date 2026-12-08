import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
require("../lib/product-store.js");
const K = globalThis.OfertixCollector;

const P = (n, extra = {}) => ({ id: `MLB${100000000 + n}`, title: `Produto ${n}`, price: 10 * n, url: `https://www.mercadolivre.com.br/produto-${n}/p/MLB${100000000 + n}`, affiliate_url: null, ...extra });
const NOW = "2026-12-03T12:00:00.000Z";

test("links: id MLB, link limpo sem rastreio, clique desembrulhado, só Mercado Livre", () => {
  assert.equal(K.mlId("/MLB-3456789012-nome-_JM"), "MLB3456789012");
  assert.equal(K.mlId("/x/p/MLB19876543"), "MLB19876543");
  assert.equal(K.mlId("/up/MLBU1234567"), "MLBU1234567");
  assert.equal(K.mlId("/ofertas"), null);
  // páginas que levam a outros produtos (ranking, categoria, lista) não são produtos
  for (const bad of ["https://www.mercadolivre.com.br/mais-vendidos/MLB456111", "/mais-vendidos/MLB438364", "/c/MLB1648", "/loja/MLB1234567", "/categoria/MLB1234567"]) assert.equal(K.mlId(bad), null, bad);
  assert.equal(K.canonicalUrl("https://www.mercadolivre.com.br/mais-vendidos/MLB456111"), null);
  assert.equal(K.canonicalUrl("https://lista.mercadolivre.com.br/MLB-3456789012-x"), null);
  assert.equal(K.mlId("https://produto.mercadolivre.com.br/MLB-4136485883-frente-titan-2025-_JM"), "MLB4136485883");
  assert.equal(K.canonicalUrl("https://www.mercadolivre.com.br/t/p/MLB19876543?a=1#polycard_client=x"), "https://www.mercadolivre.com.br/t/p/MLB19876543");
  assert.equal(K.canonicalUrl("https://click1.mercadolivre.com.br/mclics/count?go=" + encodeURIComponent("https://www.mercadolivre.com.br/m/p/MLB777777777?z=1")), "https://www.mercadolivre.com.br/m/p/MLB777777777");
  assert.equal(K.canonicalUrl("https://evil.com/MLB-3456789012-x"), null);
  assert.equal(K.canonicalUrl("https://mercadolivre.com.br.evil.com/MLB-3456789012-x"), null);
  assert.equal(K.canonicalUrl("javascript:alert(1)"), null);
});

test("mescla: não duplica, preserva o link de afiliado e a data da 1ª coleta, atualiza campos novos", () => {
  const a = K.mergeProducts([], [P(1), P(2), P(1)], NOW); // repetido no mesmo lote
  assert.equal(a.list.length, 2); assert.equal(a.added, 2);
  const withAff = a.list.map((p) => (p.id === P(1).id ? { ...p, affiliate_url: "https://meli.la/aaa" } : p));
  const b = K.mergeProducts(withAff, [P(1, { price: 7, title: "Novo nome" }), P(3)], "2026-12-04T00:00:00.000Z");
  assert.equal(b.list.length, 3); assert.equal(b.added, 1); assert.equal(b.updated, 1);
  const p1 = b.list.find((p) => p.id === P(1).id);
  assert.equal(p1.affiliate_url, "https://meli.la/aaa"); assert.equal(p1.price, 7); assert.equal(p1.title, "Novo nome"); assert.equal(p1.collected_at, NOW);
  // campo ausente na nova leitura não apaga o que já havia
  const c = K.mergeProducts(b.list, [{ id: P(1).id, title: null, price: null }], NOW);
  assert.equal(c.list.find((p) => p.id === P(1).id).price, 7);
});

test("copiar links: pendentes x todos, na ordem da lista, e guarda a ordem do lote", () => {
  const list = [P(1, { affiliate_url: "https://meli.la/a" }), P(2), P(3)];
  assert.deepEqual(K.linksFor(list, "pending").ids, [P(2).id, P(3).id]);
  assert.equal(K.linksFor(list, "pending").text, `${P(2).url}\n${P(3).url}`);
  assert.equal(K.linksFor(list, "all").urls.length, 3);
});

test("aplicar links de afiliado: por ordem do lote copiado (links curtos meli.la)", () => {
  const list = [P(1), P(2), P(3)];
  const batch = K.linksFor(list, "all").ids;
  const r = K.applyAffiliateLinks(list, "https://meli.la/AAA\nhttps://meli.la/BBB\r\nhttps://meli.la/CCC\n", batch);
  assert.equal(r.ok, true); assert.equal(r.mode, "order"); assert.equal(r.applied, 3);
  assert.deepEqual(r.products.map((p) => p.affiliate_url), ["https://meli.la/AAA", "https://meli.la/BBB", "https://meli.la/CCC"]);
  assert.equal(list[0].affiliate_url, null); // não altera a lista original
});

test("aplicar por código do produto quando os links trazem o id (ordem embaralhada não importa)", () => {
  const list = [P(1), P(2)];
  const r = K.applyAffiliateLinks(list, `https://www.mercadolivre.com.br/x/p/${P(2).id}?matt_tool=1\nhttps://www.mercadolivre.com.br/y/p/${P(1).id}?matt_tool=1`, []);
  assert.equal(r.ok, true); assert.equal(r.mode, "id");
  assert.match(r.products[0].affiliate_url, new RegExp(P(1).id));
  assert.match(r.products[1].affiliate_url, new RegExp(P(2).id));
});

test("aplicar: qualquer dúvida => nada é aplicado", () => {
  const list = [P(1), P(2), P(3)];
  const batch = list.map((p) => p.id);
  const none = (r) => { assert.equal(r.ok, false); assert.equal(r.applied, 0); assert.deepEqual(r.products, list); return r.message; };
  assert.match(none(K.applyAffiliateLinks(list, "sem links aqui", batch)), /Nenhum link/);
  assert.match(none(K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://meli.la/B", batch)), /colados 2 links.*tinha 3/);
  assert.match(none(K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://meli.la/B\nhttps://meli.la/B", batch)), /repetidos/);
  assert.match(none(K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://phishing.example/B\nhttps://meli.la/C", batch)), /não parecem links do Mercado Livre/);
  assert.match(none(K.applyAffiliateLinks(list, "http://meli.la/A\nhttps://meli.la/B\nhttps://meli.la/C", batch)), /não parecem/); // só https
  assert.match(none(K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://meli.la/B\nhttps://meli.la/C", [])), /Copie primeiro/);
});

test("CSV: separador ;, BOM, aspas escapadas e colunas esperadas", () => {
  const csv = K.toCsv([P(1, { title: 'Tênis "Pro"; azul', affiliate_url: "https://meli.la/A", old_price: 20, discount: "50% OFF", free_shipping: true, image: "https://img/x.webp" })]);
  assert.ok(csv.startsWith("﻿id;titulo;preco;preco_anterior;desconto;frete_gratis;link;link_afiliado;imagem"));
  assert.match(csv, /"Tênis ""Pro""; azul"/);
  assert.match(csv, /;sim;/);
  assert.deepEqual(K.summaryOf([P(1, { affiliate_url: "https://meli.la/A" }), P(2)]), { total: 2, withAffiliate: 1, rejected: 0, pending: 1 });
});

test("lotes de no máximo 30 links (limite do gerador do Mercado Livre): próximos pendentes, sobra e recopiar o último lote", () => {
  const list = Array.from({ length: 75 }, (_, i) => P(i + 1));
  const a = K.linksFor(list, "pending");
  assert.equal(a.ids.length, 30); assert.equal(a.left, 45); assert.equal(a.text.split("\n").length, 30);
  assert.deepEqual(a.ids, list.slice(0, 30).map((p) => p.id));
  const r = K.applyAffiliateLinks(list, a.ids.map((_, i) => `https://meli.la/L${i}`).join("\n"), a.ids);
  assert.equal(r.ok, true); assert.equal(r.applied, 30);
  assert.equal(r.products.filter((p) => p.affiliate_url).length, 30);
  assert.equal(r.products[30].affiliate_url, null);
  const b = K.linksFor(r.products, "pending"); // o 2º lote começa no 31º produto
  assert.equal(b.ids[0], list[30].id); assert.equal(b.left, 15);
  assert.deepEqual(K.linksFor(r.products, "batch", a.ids).ids, a.ids); // recopiar o lote anterior
  assert.equal(K.linksFor(list, "all").ids.length, 30);
  // colar mais links do que o lote => nada é aplicado
  const bad = K.applyAffiliateLinks(list, Array.from({ length: 31 }, (_, i) => `https://meli.la/X${i}`).join("\n"), a.ids);
  assert.equal(bad.ok, false); assert.equal(bad.applied, 0);
});

test("produto recusado pelo gerador (aviso no lugar do link): os demais casam pela posição e o recusado sai dos próximos lotes", () => {
  const list = [1, 2, 3, 4].map((n) => P(n));
  const batch = list.map((p) => p.id);
  const warn = "⚠️ Este produto não cumpre com os requisitos do Programa de Afiliados";
  // 1) o aviso veio colado junto: detectado sozinho
  const r = K.applyAffiliateLinks(list, `https://meli.la/A\nhttps://meli.la/B\n${warn}\nhttps://meli.la/D`, batch);
  assert.equal(r.ok, true); assert.deepEqual(r.rejected, [P(3).id]);
  assert.deepEqual(r.products.map((p) => p.affiliate_url), ["https://meli.la/A", "https://meli.la/B", null, "https://meli.la/D"]);
  assert.equal(r.products[2].affiliate_status, "recusado");
  assert.deepEqual(K.summaryOf(r.products), { total: 4, withAffiliate: 3, rejected: 1, pending: 0 });
  assert.deepEqual(K.linksFor(r.products, "pending").ids, []); // recusado não volta para o lote
  assert.match(K.toCsv(r.products), /;recusado/);
  assert.match(r.message, /linha 3\b/); assert.deepEqual(r.rejectedLines, [3]);
  // contagem das linhas do gerador: links e avisos, na ordem, ignorando linhas vazias
  const s = K.scanGeneratorText(`https://meli.la/A\n\n${warn}\n  https://meli.la/C  \n${warn}\nhttps://meli.la/E\n`);
  assert.deepEqual(s, { lines: 5, links: ["https://meli.la/A", "https://meli.la/C", "https://meli.la/E"], rejectedLines: [2, 4] });
  // 2) o aviso não veio: informando a linha recusada (3), também aplica
  const m = K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://meli.la/B\nhttps://meli.la/D", batch, [3]);
  assert.equal(m.ok, true); assert.equal(m.products[3].affiliate_url, "https://meli.la/D"); assert.equal(m.products[2].affiliate_status, "recusado");
  // 3) faltou link e nada foi informado: não aplica e explica o que fazer
  const n = K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://meli.la/B\nhttps://meli.la/D", batch);
  assert.equal(n.ok, false); assert.match(n.message, /informe o número da linha recusada/);
  // 4) avisos e linhas informadas que não batem, ou linha fora do lote: nada é aplicado
  assert.equal(K.applyAffiliateLinks(list, `https://meli.la/A\nhttps://meli.la/B\n${warn}\nhttps://meli.la/D`, batch, [2]).ok, false);
  assert.equal(K.applyAffiliateLinks(list, "https://meli.la/A\nhttps://meli.la/B\nhttps://meli.la/D", batch, [9]).ok, false);
});

test("sendProducts: bloqueia sem sessão, ignora sem afiliado/recusado e envia só o necessário", async () => {
  await import("../lib/capture-store.js"); await import("../lib/api.js"); const K = globalThis.OfertixCollector;
  assert.equal((await K.sendProducts({ products: [], accessToken: null })).kind, "auth");
  let sent;
  const fetchImpl = async (url, init) => { sent = { url, init }; return { status: 200, ok: true, json: async () => ({ success: true, valid: 1, rejected: [] }) }; };
  const r = await K.sendProducts({ supabaseUrl: "https://x.supabase.co", anonKey: "k", accessToken: "t", dryRun: true, fetchImpl,
    products: [{ id: "MLB1234567", title: "Produto bom demais", price: 10, url: "https://a", affiliate_url: "https://meli.la/x" }, { id: "MLB7654321", title: "sem link" }, { id: "MLB1111111", affiliate_url: "https://meli.la/y", affiliate_status: "recusado" }] });
  assert.equal(r.kind, "dry");
  const body = JSON.parse(sent.init.body);
  assert.equal(body.dry_run, true); assert.equal(body.items.length, 1);
  assert.match(sent.url, /product-extension-import$/);
  assert.equal((await K.sendProducts({ accessToken: "t", products: [{ id: "MLB1" }], fetchImpl })).kind, "empty");
});
