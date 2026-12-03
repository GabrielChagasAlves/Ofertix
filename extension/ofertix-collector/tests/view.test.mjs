import { test } from "node:test";
import assert from "node:assert/strict";
import { K, fullStore, cap } from "./helpers.mjs";

const st = (summary, page = { detected: true, needsReload: false }) => ({ page, summary });

test("estado da captura: aguardando, capturando, completa, parcial, erro e sem página", () => {
  assert.equal(K.captureState(st(null, { detected: false })), "sem_pagina");
  assert.equal(K.captureState(st(null, { detected: true, needsReload: true })), "erro");
  assert.equal(K.captureState(st(null)), "aguardando");
  assert.equal(K.captureState(st(fullStore().summary())), "completa");
  const missing = new K.CaptureStore(); missing.add(cap(0)); missing.add(cap(50));
  assert.equal(K.captureState(st(missing.summary())), "capturando");
  const bad = new K.CaptureStore();
  for (const k of [0, 50, 100, 150]) bad.add(cap(k, (b) => (k === 100 ? { ...b, total: 177 } : b)));
  assert.equal(K.captureState(st(bad.summary())), "parcial");
});

test("a interface só mostra sucesso quando o backend confirmou", () => {
  assert.equal(K.resultTone({ ok: true, kind: "written" }), "ok");
  assert.equal(K.resultTone({ ok: true, kind: "dry_run_ok" }), "ok");
  assert.equal(K.resultTone({ ok: true, kind: "written_partial" }), "warn");
  assert.equal(K.resultTone({ ok: false, kind: "not_written" }), "warn");
  assert.equal(K.resultTone({ ok: false, kind: "held_partial" }), "warn");
  for (const kind of ["auth", "permission", "network", "http_error", "invalid_response", "failed"]) assert.equal(K.resultTone({ ok: false, kind }), "err");
});

test("relatório mostra captura, motivos, contagens e ignorados", () => {
  const txt = K.reportText({ capture: { state: "partial", complete: false, items_captured: 126, total_reported: 176, pages_fetched: 3, pages_expected: 4, reasons: ["Faltam as páginas 3 de 4"] }, body: { items_seen: 126, mercado_livre: 126, with_valid_code: 120, valid: 118, inserted: 0, updated: 0, unchanged: 0, written: false, ignored: { missing_code: 6, expired: 0 }, errors: ["x"] } });
  assert.match(txt, /partial.*incompleta.*126 itens.*176/);
  assert.match(txt, /Faltam as páginas 3 de 4/);
  assert.match(txt, /missing_code: 6/);
  assert.match(txt, /gravou: não/);
  assert.equal(K.reportText(null), "");
});

test("painel: contagem por loja e mensagem principal", () => {
  const b = K.breakdown([{ body: { items: [{ store: { slug: "mercadolivre" }, code: "A" }, { store: { slug: "aliexpress" } }, { store: null }, null] } }]);
  assert.equal(b.total, 3); assert.equal(b.ml, 1); assert.equal(b.other, 2); assert.equal(b.mlItems.length, 1);
  assert.match(K.infoText({ collecting: false, summary: { itemsCaptured: 0 }, outcome: null }), /Pronta para coleta/);
  assert.match(K.infoText({ collecting: true, summary: { pagesCaptured: 2, pagesExpected: 6, itemsCaptured: 100 } }), /Coletando.*2 de 6/);
  assert.match(K.infoText({ collecting: false, summary: { itemsCaptured: 292, pagesCaptured: 6, complete: true, issues: [] } }), /Captura completa: 292/);
  assert.match(K.infoText({ collecting: false, summary: { itemsCaptured: 50, complete: false, issues: ["Faltam os offsets skip=50"] }, outcome: "idle" }), /incompleta.*parou de carregar/);
  assert.match(K.infoText({ collecting: false, summary: { itemsCaptured: 0 }, outcome: "no_response" }), /não carregou cupons/);
});
