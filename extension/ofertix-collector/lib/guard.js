// Decide se um envio é permitido. Puro e testável; a interface e o background usam a mesma regra.
(function (root) {
  "use strict";
  /**
   * mode: "dry" (validação, não grava) | "real" (envio do lote de teste; o servidor ainda pode recusar gravar).
   * Regras:
   *  - sem sessão válida: nunca envia;
   *  - sem cupons capturados: nunca envia;
   *  - envio real exige confirmação explícita; captura incompleta exige OUTRA confirmação (allowPartial) e vira `allow_partial: true`;
   *  - mesmo conteúdo (digest) já enviado de verdade: bloqueia (evita envio duplicado). O dry run pode repetir.
   */
  function evaluateSend(i) {
    if (!i.signedIn) return { allowed: false, reason: "not_signed_in", message: "Entre com sua conta Ofertix antes de enviar." };
    if (!i.summary || i.summary.itemsCaptured === 0) return { allowed: false, reason: "no_captures", message: "Nenhum cupom foi capturado ainda." };
    if (i.mode === "dry") return { allowed: true, allowPartial: false };
    if (i.mode !== "real") return { allowed: false, reason: "bad_mode", message: "Modo de envio inválido." };
    if (i.confirmed !== true) return { allowed: false, reason: "not_confirmed", message: "Confirme explicitamente o envio do lote de teste." };
    if (!i.summary.complete && i.allowPartial !== true) {
      return { allowed: false, reason: "incomplete", message: "Captura incompleta: complete a captura ou confirme o envio parcial." };
    }
    if (i.lastSentDigest && i.digest && i.lastSentDigest === i.digest) {
      return { allowed: false, reason: "duplicate", message: "Este mesmo conteúdo já foi enviado. Capture de novo se a página mudou." };
    }
    return { allowed: true, allowPartial: !i.summary.complete && i.allowPartial === true };
  }
  const api = { evaluateSend };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
