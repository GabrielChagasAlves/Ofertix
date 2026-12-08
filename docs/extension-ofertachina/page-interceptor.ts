// Roda no MUNDO DA PÁGINA (manifest: world "MAIN", run_at "document_start") em ofertachina.com.br.
// Só LÊ: clona as respostas da API de cupons que o próprio site já consulta e as repassa à extensão por
// postMessage. Não altera requisições nem respostas e não faz nenhuma requisição própria.
(() => {
  const FLAG = "__ofertixCouponInterceptor";
  const w = window as unknown as Record<string, unknown>;
  if (w[FLAG]) return;
  w[FLAG] = true;

  const isCouponsApi = (raw: string): boolean => {
    try {
      const u = new URL(raw, location.href);
      const hostOk = u.hostname === "ofertachina.com.br" || u.hostname.endsWith(".ofertachina.com.br");
      return u.protocol === "https:" && hostOk && u.pathname === "/api/coupons";
    } catch {
      return false;
    }
  };
  const emit = (url: string, body: unknown) => {
    window.postMessage(
      { source: "ofertix-collector", type: "ofertachina:page", url: new URL(url, location.href).toString(), body },
      location.origin,
    );
  };

  const originalFetch = window.fetch;
  window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    const response = await originalFetch.apply(this, args);
    try {
      const input = args[0];
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      if (response.ok && isCouponsApi(url)) {
        response.clone().json().then((body) => emit(url, body)).catch(() => {});
      }
    } catch {
      /* nunca interfere na página */
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    const target = String(url);
    if (isCouponsApi(target)) {
      this.addEventListener("load", () => {
        try {
          if (this.status !== 200) return;
          if (this.responseType === "" || this.responseType === "text") emit(target, JSON.parse(this.responseText));
          else if (this.responseType === "json" && this.response && typeof this.response === "object") emit(target, this.response);
        } catch {
          /* resposta não JSON: ignora */
        }
      });
    }
    return (originalOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
})();
