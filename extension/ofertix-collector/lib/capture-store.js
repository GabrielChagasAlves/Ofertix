// Acumula as respostas JSON da API de cupons que a PRÓPRIA página da Ofertas da China já carregou.
// Sem chrome.* (testável em Node). Trocar de consulta (outros filtros) reinicia a captura: nunca mistura catálogos.
(function (root) {
  "use strict";
  const asRec = (v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {});
  const signatureOf = (url) =>
    [...url.searchParams.entries()].filter(([k]) => k !== "skip").map(([k, v]) => `${k}=${v}`).sort().join("&");

  /** Identificador estável do cupom: id original; senão loja + código (maiúsculo, sem espaços). Códigos parecidos NÃO colidem. */
  function couponKey(item) {
    const it = asRec(item);
    if (it.id !== undefined && it.id !== null && it.id !== "") return `id:${String(it.id)}`;
    const store = asRec(it.store);
    const code = typeof it.code === "string" ? it.code.replace(/\s+/g, "").toUpperCase() : "";
    const slug = typeof store.slug === "string" ? store.slug : "";
    return code ? `code:${slug}:${code}` : null;
  }

  class CaptureStore {
    constructor() {
      // Uma "consulta" = a mesma URL sem o `skip`. O site pode fazer consultas extras (contagens, filtros) depois da lista
      // principal: cada consulta fica separada (nunca se mistura) e o que aparece/é enviado é a consulta com MAIS cupons.
      this.groups = new Map(); // assinatura -> { bySkip: Map, responses, seq }
      this.seq = 0;
      this.extraQueries = 0; // consultas diferentes da principal vistas nesta página (diagnóstico)
    }

    /** Consulta principal: a que tem mais cupons (empate: a mais recente). */
    primary() {
      let best = null, bestN = -1;
      for (const [sig, g] of this.groups) {
        let n = 0;
        for (const c of g.bySkip.values()) n += Array.isArray(asRec(c.body).items) ? c.body.items.length : 0;
        if (n > bestN || (n === bestN && best && g.seq > best.g.seq)) { best = { sig, g }; bestN = n; }
      }
      return best ? best.g : { bySkip: new Map(), responses: 0, seq: 0 };
    }
    get signature() { let r = null; const p = this.primary(); for (const [sig, g] of this.groups) if (g === p) r = sig; return r; }
    get bySkip() { return this.primary().bySkip; }
    get responses() { return this.primary().responses; }

    /** Aceita só respostas com `items` (array). Devolve true se guardou. */
    add(capture) {
      let u;
      try {
        u = new URL(capture && capture.url);
      } catch (_) {
        return false;
      }
      const body = asRec(capture.body);
      if (!Array.isArray(body.items)) return false;
      const rawSkip = u.searchParams.get("skip");
      const skip = rawSkip === null ? 0 : /^\d+$/.test(rawSkip) ? Number(rawSkip) : NaN;
      if (!Number.isInteger(skip)) return false;
      const sig = signatureOf(u);
      let g = this.groups.get(sig);
      if (!g) { g = { bySkip: new Map(), responses: 0, seq: 0 }; this.groups.set(sig, g); if (this.groups.size > 1) this.extraQueries++; }
      g.responses++;
      g.seq = ++this.seq;
      g.bySkip.set(skip, { url: capture.url, body: capture.body });
      return true;
    }

    list() {
      return [...this.bySkip.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    }

    clear() {
      this.groups.clear();
      this.extraQueries = 0;
    }

    /**
     * Mesmas regras do servidor (`assembleCapturedPages`): completa = todos os offsets esperados (0, per_page, 2*per_page...)
     * presentes, cada um com a quantidade esperada de itens, e `total`/`per_page` iguais em todas as páginas.
     * Uma resposta HTTP 200 sozinha nunca torna a captura completa.
     */
    summary() {
      const entries = [...this.bySkip.entries()].sort((a, b) => a[0] - b[0]);
      const first = asRec(entries[0] && entries[0][1].body);
      const total = typeof first.total === "number" && first.total >= 0 ? first.total : null;
      const perPage = typeof first.per_page === "number" && first.per_page > 0 ? first.per_page : null;
      const pagesExpected = total !== null && perPage !== null ? Math.ceil(total / perPage) : null;
      const itemsOf = (c) => (Array.isArray(asRec(c.body).items) ? asRec(c.body).items : []);
      const issues = [];
      let itemsCaptured = 0;
      const keys = new Set();
      let duplicates = 0;
      let withoutKey = 0;
      for (const [, c] of entries) {
        for (const it of itemsOf(c)) {
          itemsCaptured++;
          const k = couponKey(it);
          if (k === null) withoutKey++;
          else if (keys.has(k)) duplicates++;
          else keys.add(k);
        }
      }
      if (total === null || perPage === null) {
        if (entries.length) issues.push("A captura não informa total e per_page válidos.");
      } else {
        for (const [skip, c] of entries) {
          const b = asRec(c.body);
          if (b.total !== total) issues.push(`skip=${skip}: total diferente (${String(b.total)} em vez de ${total}).`);
          if (b.per_page !== perPage) issues.push(`skip=${skip}: per_page diferente (${String(b.per_page)} em vez de ${perPage}).`);
          if (skip % perPage !== 0 || skip >= Math.max(total, 1)) {
            issues.push(`skip=${skip} não é um offset esperado (múltiplo de ${perPage} abaixo de ${total}).`);
            continue;
          }
          const expected = Math.min(perPage, total - skip);
          if (itemsOf(c).length !== expected) issues.push(`skip=${skip}: ${itemsOf(c).length} itens em vez de ${expected}.`);
        }
        const have = new Set(entries.map(([k]) => k));
        const missing = [];
        for (let p = 0; p < pagesExpected; p++) if (!have.has(p * perPage)) missing.push(p * perPage);
        if (missing.length) issues.push(`Faltam os offsets skip=${missing.join(", ")} (${missing.length} de ${pagesExpected} páginas).`);
      }
      if (duplicates > 0) issues.push(`${duplicates} cupom(ns) repetido(s) entre as páginas capturadas.`);
      return {
        total, perPage, pagesExpected,
        pagesCaptured: this.bySkip.size,
        responses: this.responses,
        itemsCaptured,
        uniqueItems: keys.size + withoutKey,
        duplicateItems: duplicates,
        complete: entries.length > 0 && issues.length === 0,
        issues,
      };
    }
  }

  const api = { CaptureStore, couponKey };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
