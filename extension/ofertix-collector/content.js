// Mundo isolado da extensão, em ofertachina.com.br (injetado automaticamente pelo manifest: sem botão manual).
// Junta as respostas que o interceptador repassa e responde ao background/popup. Não altera a página.
(function () {
  "use strict";
  const { CaptureStore } = globalThis.OfertixCollector;
  const store = new CaptureStore();

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const d = event.data;
    if (!d || d.source !== "ofertix-collector" || d.type !== "ofertachina:page" || typeof d.url !== "string") return;
    if (!store.add({ url: d.url, body: d.body })) return;
    try {
      chrome.runtime.sendMessage({ type: "ofertachina:progress", summary: store.summary() }).catch(() => {});
    } catch (_) { /* extensão recarregada: ignora */ }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;
    if (message.type === "ofertachina:get-captures") {
      sendResponse({ page: location.href, captures: store.list(), summary: store.summary() });
    } else if (message.type === "ofertachina:clear") {
      store.clear();
      sendResponse({ ok: true });
    }
    return false;
  });
})();
