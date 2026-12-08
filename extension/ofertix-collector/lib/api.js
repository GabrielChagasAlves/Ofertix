// Comunicação com a Edge Function `coupon-extension-import` (contrato real, conferido no código publicado):
//   POST {supabaseUrl}/functions/v1/coupon-extension-import
//   headers: apikey, Authorization: Bearer <JWT do usuário>
//   corpo:   { dry_run: boolean, allow_partial: boolean, captures: [{ url, body }] }   (até 40 capturas, 3 MB)
//   200/422: { success, status, dry_run, written, items_seen, mercado_livre, with_valid_code, valid, inserted, updated,
//              unchanged, expired, ignored{...}, errors[], source{...}, capture{ complete, state, items_captured,
//              total_reported, pages_expected, pages_fetched, reasons[], written, held_for_validation, allow_partial } }
//   200:     { success:true, skipped:"source_disabled", message }            (importação real com a fonte desabilitada)
//   401/403/400/413/500: { success:false, error }
// O corpo NUNCA leva status de cupom: o servidor fixa `pending_review`.
(function (root) {
  "use strict";

  /**
   * Converte status HTTP + corpo em um resultado que a interface pode mostrar sem exagerar:
   * `ok` só é true quando o backend CONFIRMOU a operação pedida.
   */
  function interpretResponse(status, body, { dryRun }) {
    const b = body && typeof body === "object" ? body : null;
    if (status === 401) return { ok: false, kind: "auth", message: (b && b.error) || "Sessão inválida ou expirada. Entre novamente." };
    if (status === 403) return { ok: false, kind: "permission", message: (b && b.error) || "Sem permissão (coupons.import). Admin precisa de sessão com MFA." };
    if (status === 413) return { ok: false, kind: "too_large", message: "Captura grande demais para um envio (limite de 3 MB)." };
    if (!b) return { ok: false, kind: "invalid_response", message: `Resposta inesperada do servidor (HTTP ${status}).` };
    if (b.skipped === "source_disabled") {
      return { ok: false, kind: "not_written", message: "Nada foi gravado: a fonte de cupons está desabilitada no Ofertix (coupon_sources.enabled).", body: b };
    }
    if (status >= 400 && !("status" in b)) return { ok: false, kind: "http_error", message: b.error || `Erro do servidor (HTTP ${status}).`, body: b };
    if (typeof b.status !== "string" || typeof b.written !== "boolean" || typeof b.dry_run !== "boolean") {
      return { ok: false, kind: "invalid_response", message: "A resposta do servidor não segue o contrato esperado.", body: b };
    }
    const cap = b.capture || {};
    const base = { body: b, capture: cap, written: b.written, status: b.status };
    if (b.status === "failed") return { ...base, ok: false, kind: "failed", message: (b.errors && b.errors[0]) || "A importação falhou." };
    if (dryRun) {
      if (b.dry_run !== true || b.written !== false) return { ...base, ok: false, kind: "invalid_response", message: "O servidor não confirmou o modo dry run." };
      return b.status === "succeeded"
        ? { ...base, ok: true, kind: "dry_run_ok", message: "Validação concluída (nada foi gravado)." }
        : { ...base, ok: true, kind: "dry_run_partial", message: "Validação feita, mas a captura é PARCIAL (nada foi gravado)." };
    }
    if (b.status === "partial" && b.written === false) {
      return { ...base, ok: false, kind: "held_partial", message: "Captura incompleta retida: nada foi gravado." };
    }
    if (b.written === true) {
      return b.status === "succeeded"
        ? { ...base, ok: true, kind: "written", message: "Lote gravado em revisão (pending_review)." }
        : { ...base, ok: true, kind: "written_partial", message: "Lote parcial gravado em revisão (pending_review)." };
    }
    return { ...base, ok: false, kind: "not_written", message: "O servidor não gravou nenhum cupom." };
  }

  async function sendCouponCaptures({ supabaseUrl, anonKey, fn, accessToken, captures, dryRun, allowPartial, fetchImpl }) {
    if (!accessToken) return { ok: false, kind: "auth", message: "Sem sessão: o envio foi bloqueado." }; // nunca envia sem JWT
    let res;
    try {
      res = await fetchImpl(`${supabaseUrl}/functions/v1/${fn || "coupon-extension-import"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: anonKey, Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ dry_run: dryRun === true, allow_partial: allowPartial === true, captures }),
      });
    } catch (e) {
      return { ok: false, kind: "network", message: "Não foi possível falar com o Supabase. Verifique a conexão." };
    }
    const body = await res.json().catch(() => null);
    return interpretResponse(res.status, body, { dryRun: dryRun === true });
  }

  /** Envia produtos do ML (só os que têm link de afiliado) para a função product-extension-import. */
  async function sendProducts({ supabaseUrl, anonKey, accessToken, products, dryRun, fetchImpl }) {
    if (!accessToken) return { ok: false, kind: "auth", message: "Sem sessão: o envio foi bloqueado." };
    const items = (Array.isArray(products) ? products : []).filter((p) => p && p.affiliate_url && p.affiliate_status !== "recusado").slice(0, 500).map((p) => ({
      id: p.id, title: p.title, price: p.price_value != null ? p.price_value : p.price, old_price: p.old_price_value != null ? p.old_price_value : p.old_price,
      url: p.url, image: p.image, free_shipping: p.free_shipping === true, affiliate_url: p.affiliate_url,
    }));
    if (!items.length) return { ok: false, kind: "empty", message: "Nenhum produto com link de afiliado para enviar." };
    let res;
    try {
      res = await fetchImpl(`${supabaseUrl}/functions/v1/product-extension-import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: anonKey, Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ dry_run: dryRun === true, items }),
      });
    } catch (_) { return { ok: false, kind: "network", message: "Não foi possível falar com o Supabase. Verifique a conexão." }; }
    const b = await res.json().catch(() => null);
    if (res.status === 401) return { ok: false, kind: "auth", message: "Sessão expirada ou sem acesso." };
    if (res.status === 403) return { ok: false, kind: "forbidden", message: (b && b.error) || "Sem permissão (products.import)." };
    if (!res.ok || !b || b.success !== true) return { ok: false, kind: "server", message: (b && b.error) || `Erro ${res.status}.`, rejected: b && b.rejected };
    const rej = (b.rejected || []).length;
    return dryRun === true
      ? { ok: true, kind: "dry", written: false, message: `Validação: ${b.valid} válido(s)${rej ? `, ${rej} recusado(s)` : ""}. Nada foi gravado.`, rejected: b.rejected }
      : { ok: true, kind: "written", written: true, message: `Enviado: ${b.products_created} novo(s), ${b.products_updated} atualizado(s); ofertas pendentes: ${b.offers_processed}${rej ? `; ${rej} recusado(s)` : ""}.`, rejected: b.rejected, offerErrors: b.offer_errors };
  }

  const api = { interpretResponse, sendCouponCaptures, sendProducts };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
