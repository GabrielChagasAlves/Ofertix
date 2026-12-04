// Regras de apresentação puras (testáveis): estado da captura e texto do resultado.
(function (root) {
  "use strict";
  /** aguardando | capturando | completa | parcial | erro | sem_pagina */
  function captureState(st) {
    if (!st || !st.page || !st.page.detected) return "sem_pagina";
    if (st.page.needsReload) return "erro";
    const s = st.summary;
    if (!s || s.itemsCaptured === 0) return "aguardando";
    if (s.complete) return "completa";
    // Só faltam páginas = a lista ainda está sendo carregada; divergências reais = captura parcial.
    const onlyMissing = s.issues.length > 0 && s.issues.every((m) => m.startsWith("Faltam os offsets"));
    return onlyMissing ? "capturando" : "parcial";
  }
  const LABEL = { sem_pagina: "Página não detectada", aguardando: "Aguardando respostas da página", capturando: "Capturando…", completa: "Completa", parcial: "PARCIAL", erro: "Erro" };

  /** Classe visual do resultado: sucesso só quando o backend confirmou. */
  function resultTone(r) {
    if (!r) return "";
    if (r.ok && (r.kind === "written" || r.kind === "dry_run_ok")) return "ok";
    if (r.ok) return "warn"; // parcial confirmado
    return r.kind === "not_written" || r.kind === "held_partial" ? "warn" : "err";
  }

  /** Relatório textual do backend (contagens, ignorados, motivos). Nunca inclui tokens. */
  function reportText(r) {
    const b = r && r.body;
    if (!b) return "";
    const c = r.capture || {};
    const lines = [];
    if (c.state) lines.push(`Captura: ${c.state}${c.complete ? "" : " (incompleta)"} — ${c.items_captured} itens, total informado ${c.total_reported ?? "?"}, páginas ${c.pages_fetched ?? "?"}/${c.pages_expected ?? "?"}`);
    if (Array.isArray(c.reasons) && c.reasons.length) lines.push(`Motivos: ${c.reasons.join(" | ")}`);
    if (typeof b.items_seen === "number") lines.push(`Itens: ${b.items_seen} | Mercado Livre: ${b.mercado_livre} | com código: ${b.with_valid_code} | a importar: ${b.valid}`);
    if (typeof b.inserted === "number") lines.push(`Gravados: ${b.inserted} novos, ${b.updated} atualizados, ${b.unchanged} sem mudança (gravou: ${b.written ? "sim" : "não"})`);
    const ig = Object.entries(b.ignored || {}).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`);
    if (ig.length) lines.push(`Ignorados: ${ig.join(", ")}`);
    if (Array.isArray(b.errors) && b.errors.length) lines.push(`Avisos/erros: ${b.errors.slice(0, 5).join(" | ")}`);
    return lines.join("\n");
  }

  /** Contagem por loja (store.slug) do que foi capturado; o servidor só importa Mercado Livre. */
  function breakdown(captures) {
    let total = 0, ml = 0;
    const ml_items = [], other_items = [];
    const others = new Map();
    for (const c of captures || []) {
      for (const it of (c && c.body && Array.isArray(c.body.items) ? c.body.items : [])) {
        if (!it || typeof it !== "object") continue;
        total++;
        if (it.store && it.store.slug === "mercadolivre") { ml++; ml_items.push(it); }
        else { other_items.push(it); const n = (it.store && (it.store.name || it.store.slug)) || "sem loja"; others.set(n, (others.get(n) || 0) + 1); }
      }
    }
    return { total, ml, other: total - ml, mlItems: ml_items, otherItems: other_items, others: [...others.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })) };
  }

  /** Mensagem principal do painel. `outcome` é o resultado da última coleta automática. */
  function infoText(ctx) {
    const s = ctx.summary;
    if (ctx.collecting) return `Coletando… rolando a página para carregar os cupons${s && s.pagesExpected ? ` (${s.pagesCaptured} de ${s.pagesExpected} páginas)` : ""}.`;
    if (s && s.itemsCaptured > 0) {
      if (s.complete) return `Captura completa: ${s.itemsCaptured} cupons em ${s.pagesCaptured} páginas.`;
      const why = { idle: "a página parou de carregar mais cupons", timeout: "o tempo limite da coleta acabou", stopped: "a coleta foi interrompida", inconsistent: "as respostas são inconsistentes" }[ctx.outcome];
      return `Captura incompleta${why ? ` (${why})` : ""}: ${s.issues[0] || "faltam dados"}`;
    }
    if (ctx.outcome === "no_response") return "A página não carregou cupons. Confira se é a lista de cupons e toque em coletar.";
    return "Pronta para coleta. Abra a lista de cupons e toque em coletar.";
  }

  const api = { breakdown, infoText, captureState, STATE_LABEL: LABEL, resultTone, reportText };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
