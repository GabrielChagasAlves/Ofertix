// Service worker (MV3). Cuida da sessão (login/MFA), da validação (dry run) e do envio ao Ofertix.
// Nada aqui consulta a Ofertas da China: as capturas chegam prontas do painel (content script).
importScripts("config.js", "lib/capture-store.js", "lib/digest.js", "lib/guard.js", "lib/auth.js", "lib/api.js");

const C = globalThis.OFERTIX_COLLECTOR_CONFIG;
const K = globalThis.OfertixCollector;
const LAST_SENT = "ofertix_collector_last_sent_v1";

const sessionStore = {
  async get(key) { return (await chrome.storage.session.get(key))[key] ?? null; },
  async set(key, value) { await chrome.storage.session.set({ [key]: value }); },
  async remove(key) { await chrome.storage.session.remove(key); },
};
const localStore = {
  async get(key) { return (await chrome.storage.local.get(key))[key] ?? null; },
  async set(key, value) { await chrome.storage.local.set({ [key]: value }); },
};

const auth = K.createAuth({ baseUrl: C.supabaseUrl, anonKey: C.publishableKey, fetchImpl: (...a) => fetch(...a), storage: sessionStore });

async function status() {
  return { testMode: C.testMode === true, auth: await auth.getStatus(), lastSent: await localStore.get(LAST_SENT) };
}

/** O resumo é recalculado aqui a partir das capturas: a decisão de envio não depende do que o painel diz. */
function summarize(captures) {
  const s = new K.CaptureStore();
  for (const c of Array.isArray(captures) ? captures : []) s.add(c);
  return { summary: s.summary(), captures: s.list() };
}

async function run({ mode, confirmed, allowPartial, captures: raw }) {
  const { summary, captures } = summarize(raw);
  const authStatus = await auth.getStatus();
  const digest = await K.digestOfCaptures(captures);
  const last = await localStore.get(LAST_SENT);
  const verdict = K.evaluateSend({
    signedIn: authStatus.signedIn, summary, mode, confirmed, allowPartial, digest, lastSentDigest: last && last.digest,
  });
  if (!verdict.allowed) return { ok: false, kind: verdict.reason, message: verdict.message };
  let token;
  try { token = await auth.getAccessToken(); } catch (e) { return { ok: false, kind: "auth", message: e.message }; }
  const result = await K.sendCouponCaptures({
    supabaseUrl: C.supabaseUrl, anonKey: C.publishableKey, fn: C.importFunction, accessToken: token,
    captures, dryRun: mode === "dry", allowPartial: verdict.allowPartial === true, fetchImpl: (...a) => fetch(...a),
  });
  // Só um envio real CONFIRMADO como gravado conta como "já enviado" (evita reenviar o mesmo conteúdo).
  if (mode === "real" && result.ok && result.written === true) {
    await localStore.set(LAST_SENT, { digest, at: new Date().toISOString(), kind: result.kind, items: summary.itemsCaptured });
  }
  return result;
}

const handlers = {
  "collector:status": () => status(),
  "collector:login": (m) => auth.signIn(String(m.email || "").trim(), String(m.password || "")),
  "collector:mfa": (m) => auth.verifyMfa(String(m.code || "")),
  "collector:logout": async () => { await auth.signOut(); return { ok: true }; },
  "collector:products": async (m) => {
    if (m.mode === "real" && m.confirmed !== true) return { ok: false, kind: "unconfirmed", message: "Confirme o envio antes de enviar." };
    const st = await auth.getStatus();
    if (!st.signedIn) return { ok: false, kind: "auth", message: "Entre na sua conta para enviar." };
    let token;
    try { token = await auth.getAccessToken(); } catch (e) { return { ok: false, kind: "auth", message: e.message }; }
    return K.sendProducts({ supabaseUrl: C.supabaseUrl, anonKey: C.publishableKey, accessToken: token, products: m.products, dryRun: m.mode !== "real", fetchImpl: (...a) => fetch(...a) });
  },
  "collector:run": (m) => run({ mode: m.mode, confirmed: m.confirmed === true, allowPartial: m.allowPartial === true, captures: m.captures }),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "ofertachina:progress") {
    // Selo no ícone com a quantidade capturada na aba.
    if (sender.tab && message.summary) {
      const s = message.summary;
      chrome.action.setBadgeText({ tabId: sender.tab.id, text: s.itemsCaptured ? String(s.itemsCaptured) : "" });
      chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: s.complete ? "#1a7f37" : "#9a6700" });
    }
    return false;
  }
  const h = message && handlers[message.type];
  if (!h) { if (message && message.type) sendResponse({ ok: false, kind: "unknown", message: "Comando desconhecido na extensão: atualize-a." }); return false; }
  Promise.resolve(h(message)).then(sendResponse, (e) => sendResponse({ ok: false, kind: "error", message: e && e.message ? e.message : "Erro inesperado." }));
  return true; // resposta assíncrona
});

// Clique no ícone: mostra/oculta o painel na aba da Ofertas da China.
chrome.action.onClicked.addListener((tab) => {
  if (tab && tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: "panel:toggle" }).catch(() => {});
});
