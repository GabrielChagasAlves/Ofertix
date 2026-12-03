// Service worker (MV3). Orquestra: sessão, leitura da captura da aba, validação (dry run) e envio.
// Nada aqui consulta a Ofertas da China: só lê o que o content script já acumulou da própria página.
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

const isCouponsPage = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "ofertachina.com.br" || u.hostname.endsWith(".ofertachina.com.br"));
  } catch (_) { return false; }
};

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

/** Lê a captura da aba ativa. Se a aba é a da Ofertas da China mas o content script não responde, a página foi aberta antes da extensão. */
async function readCapture() {
  const tab = await activeTab();
  if (!tab || !tab.url || !isCouponsPage(tab.url)) return { detected: false, tabId: tab ? tab.id : null, url: tab ? tab.url || null : null };
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: "ofertachina:get-captures" });
    return { detected: true, tabId: tab.id, url: r.page, captures: r.captures, summary: r.summary };
  } catch (_) {
    return { detected: true, tabId: tab.id, url: tab.url, needsReload: true, captures: [], summary: null };
  }
}

async function status() {
  const cap = await readCapture();
  return {
    testMode: C.testMode === true,
    auth: await auth.getStatus(),
    page: { detected: cap.detected, url: cap.url, needsReload: cap.needsReload === true },
    summary: cap.summary || null,
    lastSent: await localStore.get(LAST_SENT),
  };
}

async function run({ mode, confirmed, allowPartial }) {
  const cap = await readCapture();
  if (!cap.detected) return { ok: false, kind: "no_page", message: "Abra a página de cupons da Ofertas da China nesta aba." };
  if (cap.needsReload) return { ok: false, kind: "needs_reload", message: "Recarregue a página da Ofertas da China para a extensão acompanhá-la." };
  const authStatus = await auth.getStatus();
  const digest = await K.digestOfCaptures(cap.captures);
  const last = await localStore.get(LAST_SENT);
  const verdict = K.evaluateSend({
    signedIn: authStatus.signedIn, summary: cap.summary, mode, confirmed, allowPartial, digest, lastSentDigest: last && last.digest,
  });
  if (!verdict.allowed) return { ok: false, kind: verdict.reason, message: verdict.message };
  let token;
  try { token = await auth.getAccessToken(); } catch (e) { return { ok: false, kind: "auth", message: e.message }; }
  const result = await K.sendCouponCaptures({
    supabaseUrl: C.supabaseUrl, anonKey: C.publishableKey, fn: C.importFunction, accessToken: token,
    captures: cap.captures, dryRun: mode === "dry", allowPartial: verdict.allowPartial === true, fetchImpl: (...a) => fetch(...a),
  });
  // Só um envio real CONFIRMADO como gravado conta como "já enviado" (evita reenviar o mesmo conteúdo).
  if (mode === "real" && result.ok && result.written === true) {
    await localStore.set(LAST_SENT, { digest, at: new Date().toISOString(), kind: result.kind, items: cap.summary.itemsCaptured });
  }
  return result;
}

const handlers = {
  "collector:status": () => status(),
  "collector:login": (m) => auth.signIn(String(m.email || "").trim(), String(m.password || "")),
  "collector:mfa": (m) => auth.verifyMfa(String(m.code || "")),
  "collector:logout": async () => { await auth.signOut(); return { ok: true }; },
  "collector:clear": async () => {
    const cap = await readCapture();
    if (cap.detected && !cap.needsReload) await chrome.tabs.sendMessage(cap.tabId, { type: "ofertachina:clear" });
    return { ok: true };
  },
  "collector:reload-page": async () => {
    const tab = await activeTab();
    if (tab && tab.url && isCouponsPage(tab.url)) await chrome.tabs.reload(tab.id);
    return { ok: true };
  },
  "collector:run": (m) => run({ mode: m.mode, confirmed: m.confirmed === true, allowPartial: m.allowPartial === true }),
  "collector:export": async () => {
    const cap = await readCapture();
    return { ok: cap.detected && !cap.needsReload, captures: cap.captures || [], summary: cap.summary || null };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "ofertachina:progress") {
    // Badge com a quantidade capturada na aba que enviou o progresso.
    if (sender.tab) {
      const s = message.summary;
      chrome.action.setBadgeText({ tabId: sender.tab.id, text: s.itemsCaptured ? String(s.itemsCaptured) : "" });
      chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: s.complete ? "#1a7f37" : "#9a6700" });
    }
    return false;
  }
  const h = message && handlers[message.type];
  if (!h) return false;
  Promise.resolve(h(message)).then(sendResponse, (e) => sendResponse({ ok: false, kind: "error", message: e && e.message ? e.message : "Erro inesperado." }));
  return true; // resposta assíncrona
});
