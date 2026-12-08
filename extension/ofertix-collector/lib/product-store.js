// Produtos coletados no Mercado Livre: normalização de links, mescla sem duplicar, cópia dos links e aplicação em lote
// dos links de afiliado. Puro (sem DOM nem chrome.*) e testável em Node.
(function (root) {
  "use strict";

  const ML_HOST = /(^|\.)mercadolivre\.com\.br$/i;
  const AFFILIATE_HOST = /(^|\.)(meli\.la|mercadolivre\.com\.br|mercadolibre\.com)$/i;

  /**
   * Código do PRODUTO (MLB123456789 anúncio, MLB19876543 catálogo, MLBU… produto de usuário) só quando o endereço é mesmo
   * de um produto: `/p/MLB…`, `/up/MLBU…` ou `MLB-123…` como 1º trecho do caminho. Páginas de categoria, ranking e listas
   * (ex.: `/mais-vendidos/MLB456111`, `/c/MLB1648`) NÃO são produtos e devolvem null.
   */
  function mlId(text) {
    let path = String(text || "");
    try { path = new URL(path).pathname; } catch (_) { /* já é só o caminho */ }
    path = path.split(/[?#]/)[0];
    const catalog = /\/p\/(MLB\d{7,})(?=[\/?#]|$)/i.exec(path);
    if (catalog) return catalog[1].toUpperCase();
    const user = /\/up\/(MLBU\d{7,})(?=[\/?#]|$)/i.exec(path);
    if (user) return user[1].toUpperCase();
    const item = /^\/(MLB)-?(\d{7,})(?=[-\/?#_]|$)/i.exec(path);
    return item ? (item[1] + item[2]).toUpperCase() : null;
  }

  /** Link limpo do produto (https, sem parâmetros de rastreio nem #). Links de clique (click1…?go=) são desembrulhados. */
  function canonicalUrl(href, base) {
    let u;
    try { u = new URL(href, base || "https://www.mercadolivre.com.br/"); } catch (_) { return null; }
    if (/^click\d*\./i.test(u.hostname) && u.searchParams.get("go")) {
      try { u = new URL(u.searchParams.get("go")); } catch (_) { return null; }
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!ML_HOST.test(u.hostname) || /^lista\./i.test(u.hostname) || !mlId(u.pathname)) return null; // lista.* é página de busca
    return `https://${u.hostname}${u.pathname}`;
  }

  function parseLinks(text) {
    const out = [];
    for (const m of String(text || "").matchAll(/https?:\/\/[^\s<>"']+/gi)) out.push(m[0].replace(/[),.;]+$/, ""));
    return out;
  }

  function isAffiliateUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === "https:" && AFFILIATE_HOST.test(u.hostname);
    } catch (_) { return false; }
  }

  const keep = (next, prev) => (next === undefined || next === null || next === "" ? prev : next);

  /** Junta os produtos novos aos já coletados (chave = id do anúncio). Nunca apaga o link de afiliado já aplicado. */
  function mergeProducts(existing, incoming, nowIso) {
    const list = existing.map((p) => ({ ...p }));
    const byId = new Map(list.map((p) => [p.id, p]));
    let added = 0, updated = 0;
    for (const p of incoming) {
      if (!p || !p.id) continue;
      const cur = byId.get(p.id);
      if (!cur) {
        const fresh = { affiliate_url: null, ...p, collected_at: nowIso };
        list.push(fresh); byId.set(p.id, fresh); added++;
      } else {
        const before = JSON.stringify(cur);
        for (const k of ["title", "image", "price", "old_price", "discount", "free_shipping", "url", "found_on"]) cur[k] = keep(p[k], cur[k]);
        cur.updated_at = nowIso;
        if (JSON.stringify({ ...cur, updated_at: undefined }) !== JSON.stringify({ ...JSON.parse(before), updated_at: undefined })) updated++;
      }
    }
    return { list, added, updated };
  }

  function summaryOf(products) {
    const withAffiliate = products.filter((p) => p.affiliate_url).length;
    const rejected = products.filter((p) => !p.affiliate_url && p.affiliate_status === "recusado").length;
    return { total: products.length, withAffiliate, rejected, pending: products.length - withAffiliate - rejected };
  }

  /** O gerador de links do Mercado Livre aceita no máximo 30 URLs por vez. */
  const MAX_BATCH = 30;

  /**
   * Próximo lote de links para o gerador do Mercado Livre (no máximo 30, na ordem da lista).
   * `pending`: só os sem link de afiliado; `all`: qualquer produto; `batch`: de novo o último lote copiado (`batchIds`).
   * Devolve também a ordem (ids) e quantos ainda ficam de fora.
   */
  function linksFor(products, mode, batchIds) {
    let sel;
    if (mode === "batch") {
      const byId = new Map(products.map((p) => [p.id, p]));
      sel = (Array.isArray(batchIds) ? batchIds : []).map((id) => byId.get(id)).filter(Boolean);
    } else sel = mode === "all" ? products : products.filter((p) => !p.affiliate_url && p.affiliate_status !== "recusado");
    const left = Math.max(0, sel.length - MAX_BATCH);
    sel = sel.slice(0, MAX_BATCH);
    return { ids: sel.map((p) => p.id), urls: sel.map((p) => p.url), text: sel.map((p) => p.url).join("\n"), left };
  }

  /**
   * Aplica de uma vez os links de afiliado colados. Duas formas, ambas verificadas:
   *  1) por id: todos os links trazem o id MLB de um produto coletado;
   *  2) por ordem: a quantidade colada é exatamente a do último lote copiado (links curtos meli.la não trazem o id).
   * Qualquer dúvida (link estranho, repetido, quantidade diferente) => NADA é aplicado.
   */
  const REJECT_LINE = /⚠|requisit|n[aã]o cumpre|indispon[ií]vel|n[aã]o foi poss[ií]vel|n[aã]o p[oô]de|inv[aá]lid|erro/i;

  /**
   * Conta as linhas do resultado do gerador (uma linha por produto, na ordem colada): cada linha é um link ou um aviso de
   * recusa. Devolve os links e os NÚMEROS das linhas recusadas (1 = primeira linha), sem precisar contar à mão.
   */
  function scanGeneratorText(text) {
    const links = [];
    const rejectedLines = [];
    let lines = 0;
    for (const line of String(text || "").split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const found = parseLinks(t);
      if (found.length) { lines++; links.push(found[0]); }
      else if (REJECT_LINE.test(t)) { lines++; rejectedLines.push(lines); }
    }
    return { lines, links, rejectedLines };
  }

  function applyAffiliateLinks(products, text, batchIds, rejectedLines) {
    const raw = String(text || "");
    const urls = parseLinks(raw);
    if (urls.length === 0) return { ok: false, applied: 0, products, message: "Nenhum link foi encontrado no texto colado." };
    const bad = urls.filter((u) => !isAffiliateUrl(u));
    if (bad.length) return { ok: false, applied: 0, products, message: `${bad.length} link(s) não parecem links do Mercado Livre/afiliados (ex.: ${bad[0].slice(0, 60)}). Nada foi aplicado.` };
    if (new Set(urls).size !== urls.length) return { ok: false, applied: 0, products, message: "Há links repetidos na lista colada. Nada foi aplicado." };

    const known = new Set(products.map((p) => p.id));
    const ids = urls.map((u) => mlId(u));
    let pairs;
    let mode;
    let rejected = [];
    const rejectedLineNos = [];
    if (ids.every((id) => id && known.has(id)) && new Set(ids).size === ids.length) {
      pairs = urls.map((u, i) => [ids[i], u]); mode = "id";
    } else {
      const batch = (batchIds || []).filter((id) => known.has(id));
      if (!batch.length) return { ok: false, applied: 0, products, message: "Copie primeiro os links dos produtos (botão Copiar), gere os links de afiliado e cole-os aqui." };
      // O gerador mantém uma linha por produto: o produto recusado vira um aviso (“não cumpre os requisitos…”) NO MESMO LUGAR.
      const scan = scanGeneratorText(raw);
      const auto = scan.lines === batch.length ? scan.rejectedLines : [];
      const manual = [...new Set((rejectedLines || []).filter((n) => Number.isInteger(n)))].sort((a, b2) => a - b2);
      if (manual.some((n) => n < 1 || n > batch.length)) return { ok: false, applied: 0, products, message: `Linha recusada fora do lote (o lote tem ${batch.length} linhas). Nada foi aplicado.` };
      if (auto.length && manual.length && auto.join() !== manual.join()) return { ok: false, applied: 0, products, message: `As linhas recusadas informadas (${manual.join(", ")}) não batem com os avisos colados (${auto.join(", ")}). Nada foi aplicado.` };
      const rej = new Set(auto.length ? auto : manual);
      if (batch.length - rej.size !== urls.length) {
        const dica = rej.size === 0 && urls.length < batch.length ? ` Se o gerador recusou algum produto, cole também a linha de aviso ou informe o número da linha recusada (ex.: 8).` : "";
        return { ok: false, applied: 0, products, message: `Foram colados ${urls.length} links, mas o último lote copiado tinha ${batch.length} produtos${rej.size ? ` (${rej.size} recusado(s))` : ""}. Nada foi aplicado (a ordem não pode ser garantida).${dica}` };
      }
      pairs = []; let k = 0;
      batch.forEach((id, i) => { if (rej.has(i + 1)) { rejected.push(id); rejectedLineNos.push(i + 1); } else pairs.push([id, urls[k++]]); });
      mode = "order";
    }
    const map = new Map(pairs);
    const rej = new Set(rejected);
    const next = products.map((p) => (map.has(p.id) ? { ...p, affiliate_url: map.get(p.id), affiliate_status: null } : rej.has(p.id) ? { ...p, affiliate_url: null, affiliate_status: "recusado" } : p));
    const extra = rejected.length ? ` ${rejected.length} produto(s) recusado(s) pelo programa de afiliados (linha${rejectedLineNos.length > 1 ? "s" : ""} ${rejectedLineNos.join(", ")}), marcados e fora dos próximos lotes.` : "";
    return { ok: true, applied: pairs.length, rejected, rejectedLines: rejectedLineNos, mode, products: next, message: `${pairs.length} links de afiliado aplicados (${mode === "id" ? "pelo código do produto" : "pela ordem do lote copiado"}).${extra}` };
  }
  const csvCell = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  function toCsv(products) {
    const head = ["id", "titulo", "preco", "preco_anterior", "desconto", "frete_gratis", "link", "link_afiliado", "imagem", "status"];
    const rows = products.map((p) => [p.id, p.title, p.price, p.old_price, p.discount, p.free_shipping ? "sim" : "", p.url, p.affiliate_url, p.image, p.affiliate_url ? "afiliado" : p.affiliate_status === "recusado" ? "recusado" : "pendente"].map(csvCell).join(";"));
    return "﻿" + [head.join(";"), ...rows].join("\r\n");
  }

  const api = { mlId, canonicalUrl, parseLinks, isAffiliateUrl, mergeProducts, summaryOf, linksFor, MAX_BATCH, scanGeneratorText, applyAffiliateLinks, toCsv };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
