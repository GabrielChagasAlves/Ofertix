// Roda no mundo isolado da extensão (manifest: content_scripts, run_at "document_start") em ofertachina.com.br.
// Reconhece a página, junta as respostas capturadas pelo interceptador e responde ao background.
import { CaptureStore } from "./capture-store";

const store = new CaptureStore();

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data as { source?: string; type?: string; url?: string; body?: unknown } | null;
  if (!data || data.source !== "ofertix-collector" || data.type !== "ofertachina:page" || typeof data.url !== "string") return;
  store.add({ url: data.url, body: data.body });
  // Progresso para o popup/badge ("120 de 176 cupons capturados").
  chrome.runtime.sendMessage({ type: "ofertachina:progress", summary: store.summary() }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "ofertachina:get-captures") {
    sendResponse({ captures: store.list(), summary: store.summary() });
  } else if (message?.type === "ofertachina:clear") {
    store.clear();
    sendResponse({ ok: true });
  }
  return false;
});
