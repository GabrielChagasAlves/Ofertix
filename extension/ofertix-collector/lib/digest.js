// Digest do CONTEÚDO completo capturado (todos os campos de cada cupom), independente da ordem.
(function (root) {
  "use strict";
  function stableStringify(v) {
    if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
    if (v !== null && typeof v === "object") {
      return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(",")}}`;
    }
    return JSON.stringify(v) === undefined ? "null" : JSON.stringify(v);
  }

  /** Qualquer mudança em código, desconto, validade, descrição, condições, status etc. gera outro digest. */
  async function digestOfCaptures(captures) {
    const items = (captures || []).flatMap((c) => (c && c.body && Array.isArray(c.body.items) ? c.body.items : []));
    const canon = items.map(stableStringify).sort();
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${canon.length}\n${canon.join("\n")}`));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  const api = { stableStringify, digestOfCaptures };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
