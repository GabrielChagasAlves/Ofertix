// Roda no MUNDO DA PÁGINA (manifest: world "MAIN", run_at "document_start") em ofertachina.com.br.
// Só LÊ: clona as respostas da API de cupons que o próprio site já consulta e as repassa à extensão por
// postMessage. NÃO altera requisições nem respostas, NÃO faz nenhuma requisição própria e não usa polling.
(function () {
  "use strict";
  const FLAG = "__ofertixCouponInterceptor";
  if (window[FLAG]) return;
  window[FLAG] = true;

  const isCouponsApi = (raw) => {
    try {
      const u = new URL(raw, location.href);
      const hostOk = u.hostname === "ofertachina.com.br" || u.hostname.endsWith(".ofertachina.com.br");
      return u.protocol === "https:" && hostOk && u.pathname === "/api/coupons";
    } catch (_) {
      return false;
    }
  };
  const emit = (url, body) => {
    try {
      window.postMessage({ source: "ofertix-collector", type: "ofertachina:page", url: new URL(url, location.href).toString(), body }, location.origin);
    } catch (_) { /* nunca interfere na página */ }
  };

  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const input = args[0];
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (response.ok && isCouponsApi(url)) response.clone().json().then((body) => emit(url, body)).catch(() => {});
    } catch (_) { /* nunca interfere na página */ }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const target = String(url);
    if (isCouponsApi(target)) {
      this.addEventListener("load", () => {
        try {
          if (this.status !== 200) return;
          if (this.responseType === "" || this.responseType === "text") emit(target, JSON.parse(this.responseText));
          else if (this.responseType === "json" && this.response && typeof this.response === "object") emit(target, this.response);
        } catch (_) { /* resposta não JSON: ignora */ }
      });
    }
    return originalOpen.call(this, method, url, ...rest);
  };
})();
