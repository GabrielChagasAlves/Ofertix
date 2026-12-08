import { test } from "node:test";
import assert from "node:assert/strict";
import { K, cap } from "./helpers.mjs";

// Simula o site: cada rolagem "até o fim" faz a página carregar a próxima resposta (como o scroll infinito real).
function fakeSite({ pages = [0, 50, 100, 150], loadOnKinds = ["end", "nudge", "more"], first = true } = {}) {
  const store = new K.CaptureStore();
  let next = 0; const calls = []; let waiter = null;
  const push = () => { const k = pages[next++]; if (k === undefined) return; store.add(cap(k)); if (waiter) { const w = waiter; waiter = null; w(true); } };
  if (first) push();
  return {
    store, calls,
    deps: (extra = {}) => ({
      getSummary: () => store.summary(),
      step: (kind) => { calls.push(kind); if (loadOnKinds.includes(kind)) setTimeout(push, 0); },
      waitChange: (ms) => new Promise((resolve) => { const t = setTimeout(() => { waiter = null; resolve(false); }, 20); waiter = (v) => { clearTimeout(t); resolve(v); }; void ms; }),
      now: () => Date.now(), shouldStop: () => false, ...extra,
    }),
  };
}

test("coleta automática: rola até o site carregar todas as páginas e termina completa", async () => {
  const site = fakeSite();
  const r = await K.collectAll(site.deps());
  assert.equal(r.outcome, "complete");
  assert.equal(site.store.summary().itemsCaptured, 176);
  assert.deepEqual(site.calls, ["end", "end", "end"]); // 1ª página já veio; 3 rolagens carregam as outras
});

test("já completa: não rola nada", async () => {
  const site = fakeSite();
  for (const k of [50, 100, 150]) site.store.add(cap(k));
  const r = await K.collectAll(site.deps());
  assert.equal(r.outcome, "complete");
  assert.deepEqual(site.calls, []);
});

test("a página para de carregar: tenta fim → sacudida → 'ver mais' e termina como idle (parcial)", async () => {
  const site = fakeSite({ pages: [0, 50], loadOnKinds: [] });
  const r = await K.collectAll(site.deps());
  assert.equal(r.outcome, "idle");
  assert.deepEqual(site.calls, ["end", "nudge", "more"]);
  assert.equal(site.store.summary().complete, false);
});

test("só o botão 'ver mais' destrava: a coleta continua após as tentativas anteriores", async () => {
  const site = fakeSite({ loadOnKinds: ["more"] });
  const r = await K.collectAll(site.deps({ opts: { idleLimit: 4 } }));
  assert.equal(r.outcome, "complete");
});

test("sem nenhuma resposta da página: no_response, sem rolar", async () => {
  const site = fakeSite({ first: false, pages: [] });
  const r = await K.collectAll(site.deps({ opts: { firstWaitMs: 10 } }));
  assert.equal(r.outcome, "no_response");
  assert.deepEqual(site.calls, []);
});

test("respostas inconsistentes: rolar não resolve; para como inconsistent", async () => {
  const site = fakeSite({ first: false, pages: [] });
  site.store.add(cap(0)); site.store.add(cap(50, (b) => ({ ...b, total: 999 })));
  const r = await K.collectAll(site.deps());
  assert.equal(r.outcome, "inconsistent");
  assert.deepEqual(site.calls, []);
});

test("usuário para a coleta e o tempo limite também encerram", async () => {
  const a = fakeSite({ loadOnKinds: [] });
  let n = 0;
  assert.equal((await K.collectAll(a.deps({ shouldStop: () => ++n > 1 }))).outcome, "stopped");
  const b = fakeSite({ loadOnKinds: ["end"] });
  let t = 0;
  assert.equal((await K.collectAll(b.deps({ now: () => (t += 60000), opts: { maxMs: 100000 } }))).outcome, "timeout");
});
