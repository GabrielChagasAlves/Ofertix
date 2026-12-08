// Mundo isolado da extensão, em ofertachina.com.br (injetado automaticamente pelo manifest: sem botão manual).
// Junta as respostas que o interceptador repassa. Não altera a página nem faz requisições à Ofertas da China.
// Expõe `OfertixCollector.bus` para o painel (ui/panel.js) acompanhar a captura.
(function () {
  "use strict";
  const K = globalThis.OfertixCollector;
  const store = new K.CaptureStore();
  const listeners = new Set();
  let waiters = [];

  const notify = () => {
    for (const fn of listeners) { try { fn(); } catch (_) { /* um ouvinte com erro não pode travar a captura */ } }
    const w = waiters; waiters = [];
    for (const resolve of w) resolve(true);
  };

  K.bus = {
    store,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** true se chegou uma resposta nova dentro de `ms`; false se o prazo acabou. */
    waitChange(ms) {
      return new Promise((resolve) => {
        const t = setTimeout(() => { waiters = waiters.filter((r) => r !== done); resolve(false); }, ms);
        const done = (v) => { clearTimeout(t); resolve(v); };
        waiters.push(done);
      });
    },
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const d = event.data;
    if (!d || d.source !== "ofertix-collector" || d.type !== "ofertachina:page" || typeof d.url !== "string") return;
    if (!store.add({ url: d.url, body: d.body })) return;
    try {
      chrome.runtime.sendMessage({ type: "ofertachina:progress", summary: store.summary() }).catch(() => {});
    } catch (_) { /* extensão recarregada: ignora */ }
    notify();
  });

  // Clique no ícone da extensão na barra: mostra/oculta o painel.
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === "panel:toggle" && K.panel) K.panel.toggle();
    return false;
  });
})();
