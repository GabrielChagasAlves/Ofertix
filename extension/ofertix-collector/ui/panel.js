// Painel flutuante do Ofertix Collector (Shadow DOM) nas páginas /cupons da Ofertas da China.
// Mostra o andamento da captura, faz a coleta automática (rolando a própria página) e envia ao Ofertix.
// Todo texto vindo da página ou do servidor entra por textContent (nunca innerHTML).
(function () {
  "use strict";
  const K = globalThis.OfertixCollector;
  const { bus } = K;
  const store = bus.store;
  const SETTINGS_KEY = "ofertix_collector_settings_v1";

  const ICON = {
    logo: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="7"/><path d="M16.5 7.5l2-2"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    min: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    ticket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9a2 2 0 0 0 0 6v3h18v-3a2 2 0 0 1 0-6V6H3z"/><path d="M13 6v12" stroke-dasharray="2 2"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5v14l12-7z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg>',
  };

  const state = {
    settings: { autoCollect: true, minimized: false },
    loaded: false, auth: { signedIn: false, mfaPending: false }, testMode: true,
    view: "main", collecting: false, stop: false, outcome: null, busy: false,
    result: null, listKey: "", autoRoute: null,
  };

  // ---------- estrutura ----------
  const host = document.createElement("div");
  host.id = "ofertix-collector-host";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
<style></style>
<div class="wrap">
  <section class="panel" id="panel">
    <header>
      <div class="logo">${ICON.logo}</div>
      <div class="title"><b>Ofertix Collector</b><div class="status"><i class="dot" id="dot"></i><span id="status"></span></div></div>
      <button class="icon-btn" id="gear" title="Configurações e conta">${ICON.gear}</button>
      <button class="icon-btn" id="min" title="Minimizar">${ICON.min}</button>
    </header>

    <div id="main">
      <div class="tabs"><div class="tab">${ICON.ticket}<span>Cupons</span></div></div>
      <div class="info">${ICON.info}<span id="info"></span></div>
      <div class="stats">
        <div class="stat"><b id="n-items">0</b><span>Capturados</span></div>
        <div class="stat accent"><b id="n-ml">0</b><span>Mercado Livre</span></div>
        <div class="stat"><b id="n-pages">0</b><span>Páginas</span></div>
      </div>
      <div class="row">
        <button class="btn" id="collect"></button>
        <button class="btn small" id="clear">${ICON.trash}<span>Limpar</span></button>
      </div>
      <div class="list" id="list"></div>
      <button class="btn" id="dry" style="width:100%;margin-top:10px">Validar sem gravar (dry run)</button>
      <label class="check"><input type="checkbox" id="confirm-real"><span>Confirmo o envio ao Ofertix. Os cupons ficam em revisão e nunca são publicados.</span></label>
      <label class="check" id="partial-row" hidden><input type="checkbox" id="confirm-partial"><span>A captura está <b>incompleta</b>: enviar mesmo assim.</span></label>
      <button class="send" id="send" disabled>${ICON.send}<span>Enviar cupons para o Ofertix</span></button>
      <p class="hint" id="hint"></p>
      <p class="result" id="result" role="status"></p>
      <pre class="detail" id="detail" hidden></pre>
    </div>

    <div id="settings" class="settings" hidden>
      <div class="row" style="margin-top:12px"><button class="btn small" id="back">${ICON.back}<span>Voltar</span></button></div>
      <h3>Conta</h3>
      <p id="acc-status" class="hint" style="text-align:left;margin:0"></p>
      <form id="login" hidden>
        <label class="f">E-mail<input id="email" type="email" autocomplete="username" required></label>
        <label class="f">Senha<input id="password" type="password" autocomplete="current-password" required></label>
        <button class="send" type="submit">Entrar</button>
      </form>
      <form id="mfa" hidden>
        <label class="f">Código do app autenticador (MFA)<input class="code" id="mfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required></label>
        <button class="send" type="submit">Confirmar código</button>
      </form>
      <div class="row"><button class="btn" id="logout" hidden>Sair</button></div>
      <h3>Coleta</h3>
      <label class="check"><input type="checkbox" id="auto"><span>Coletar automaticamente ao abrir a lista de cupons (rola a página sozinha)</span></label>
      <div class="row"><button class="btn" id="export">Baixar JSON da captura</button></div>
      <p class="hint" style="text-align:left">Modo de teste: a fonte está desabilitada no Ofertix, então o envio real não grava nada; use “Validar”.</p>
    </div>
  </section>
  <button class="fab" id="fab" title="Abrir Ofertix Collector" hidden><span class="logo">${ICON.logo}</span><span class="badge" id="badge" hidden></span></button>
</div>`;
  root.querySelector("style").textContent = K.PANEL_CSS;
  const $ = (id) => root.getElementById(id);

  // ---------- configurações ----------
  const saveSettings = () => { try { chrome.storage.local.set({ [SETTINGS_KEY]: state.settings }); } catch (_) { /* ignora */ } };
  async function loadSettings() {
    try {
      const r = await chrome.storage.local.get(SETTINGS_KEY);
      if (r[SETTINGS_KEY]) state.settings = { ...state.settings, ...r[SETTINGS_KEY] };
    } catch (_) { /* usa o padrão */ }
    state.loaded = true;
  }

  const send = (m) => chrome.runtime.sendMessage(m);
  async function refreshAuth() {
    try {
      const st = await send({ type: "collector:status" });
      state.auth = st.auth; state.testMode = st.testMode;
    } catch (_) { state.auth = { signedIn: false, mfaPending: false }; }
    render();
  }

  // ---------- coleta automática (rolagem da própria página) ----------
  const onCouponsRoute = () => location.pathname === "/cupons" || location.pathname.startsWith("/cupons/");
  function scrollables() {
    const out = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el === host || host.contains(el)) continue;
      const cs = getComputedStyle(el);
      if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 80 && el.clientHeight > 150) out.push(el);
    }
    return out;
  }
  function toEnd() {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    for (const el of scrollables()) el.scrollTop = el.scrollHeight;
  }
  function clickLoadMore() {
    const btn = [...document.querySelectorAll("button, a")].find((el) => !host.contains(el) && el.offsetParent !== null && /^(carregar|ver|mostrar)\s+mais/i.test((el.textContent || "").trim()));
    if (btn) btn.click();
  }
  function step(kind) {
    if (kind === "nudge") { window.scrollBy(0, -700); setTimeout(toEnd, 150); return; }
    if (kind === "more") clickLoadMore();
    toEnd();
  }
  async function collect() {
    if (state.collecting) return;
    state.collecting = true; state.stop = false; state.outcome = null; state.result = null;
    render();
    const y = window.scrollY;
    try {
      const res = await K.collectAll({ getSummary: () => store.summary(), step, waitChange: (ms) => bus.waitChange(ms), now: () => Date.now(), shouldStop: () => state.stop });
      state.outcome = res.outcome;
    } catch (_) {
      state.outcome = "inconsistent";
    }
    state.collecting = false;
    window.scrollTo({ top: y, behavior: "instant" }); // devolve a página onde o usuário estava
    render();
  }
  function maybeAutoStart() {
    if (!state.loaded || !state.settings.autoCollect || state.collecting || !onCouponsRoute()) return;
    if (state.autoRoute === location.pathname) return;
    state.autoRoute = location.pathname; // uma vez por entrada na lista
    collect();
  }

  // ---------- envio ----------
  const setResult = (text, tone) => { const el = $("result"); el.textContent = text || ""; el.className = "result" + (tone ? " " + tone : ""); };
  const setDetail = (text) => { $("detail").hidden = !text; $("detail").textContent = text || ""; };
  async function run(mode) {
    state.busy = true; render();
    setResult(mode === "dry" ? "Validando…" : "Enviando…", ""); setDetail("");
    try {
      const r = await send({ type: "collector:run", mode, confirmed: $("confirm-real").checked, allowPartial: $("confirm-partial").checked, captures: store.list() });
      setResult(r.message, K.resultTone(r)); // sucesso só quando o backend confirmou
      setDetail(K.reportText(r));
    } catch (e) {
      setResult(e && e.message ? e.message : "Erro inesperado.", "err");
    }
    if (mode === "real") { $("confirm-real").checked = false; $("confirm-partial").checked = false; }
    state.busy = false; await refreshAuth();
  }

  // ---------- desenho ----------
  function renderList(captures) {
    const b = K.breakdown(captures);
    const key = `${b.total}:${b.ml}`;
    if (key === state.listKey) return;
    state.listKey = key;
    const list = $("list");
    list.textContent = "";
    if (b.ml === 0) {
      const d = document.createElement("div"); d.className = "empty"; d.textContent = b.total ? "Nenhum cupom do Mercado Livre nesta captura." : "Nada na lista ainda."; list.appendChild(d);
      return;
    }
    for (const it of b.mlItems.slice(0, 120)) {
      const row = document.createElement("div"); row.className = "item";
      const code = document.createElement("code"); code.textContent = String(it.code || "(sem código)");
      const small = document.createElement("small"); small.textContent = String(it.description || "");
      row.append(code, small); list.appendChild(row);
    }
    if (b.ml > 120) { const m = document.createElement("div"); m.className = "more"; m.textContent = `+ ${b.ml - 120} cupons`; list.appendChild(m); }
  }

  function render() {
    const show = onCouponsRoute();
    host.style.display = show ? "" : "none";
    const a = state.auth;
    $("dot").className = "dot" + (a.signedIn ? " ok" : "");
    $("status").textContent = a.signedIn ? `Conectado · ${a.email || "usuário"}${a.aal === "aal2" ? " (MFA)" : ""}` : a.mfaPending ? "Informe o código MFA" : "Não conectado";
    $("panel").hidden = state.settings.minimized;
    $("fab").hidden = !state.settings.minimized;
    $("main").hidden = state.view !== "main";
    $("settings").hidden = state.view !== "settings";

    const s = store.summary();
    const captures = store.list();
    $("n-items").textContent = String(s.itemsCaptured);
    $("n-ml").textContent = String(K.breakdown(captures).ml);
    $("n-pages").textContent = s.pagesExpected !== null ? `${s.pagesCaptured}/${s.pagesExpected}` : String(s.pagesCaptured);
    $("info").textContent = K.infoText({ collecting: state.collecting, summary: s, outcome: state.outcome });
    renderList(captures);

    const has = s.itemsCaptured > 0;
    const incomplete = has && !s.complete;
    const c = $("collect");
    c.innerHTML = (state.collecting ? ICON.stop : ICON.play) + `<span>${state.collecting ? "Parar" : has && !s.complete ? "Continuar coleta" : "Coletar cupons"}</span>`;
    c.disabled = state.busy;
    $("clear").disabled = state.busy || state.collecting || !has;
    $("partial-row").hidden = !incomplete;
    if (!incomplete) $("confirm-partial").checked = false;
    $("dry").disabled = state.busy || state.collecting || !a.signedIn || !has;
    $("send").disabled = state.busy || state.collecting || !a.signedIn || !has || !$("confirm-real").checked || (incomplete && !$("confirm-partial").checked);
    $("hint").textContent = !a.signedIn ? "Entre na sua conta (engrenagem) para validar e enviar." : "Os cupons enviados ficam em revisão no Ofertix.";

    // configurações
    $("login").hidden = a.signedIn || a.mfaPending;
    $("mfa").hidden = !a.mfaPending;
    $("logout").hidden = !a.signedIn;
    $("acc-status").textContent = a.signedIn ? `Conectado: ${a.email || "usuário"}${a.aal ? (a.aal === "aal2" ? " · MFA ok" : " · sem MFA (admin precisa de MFA)") : ""}` : "Não conectado.";
    $("auto").checked = state.settings.autoCollect;

    const badge = $("badge");
    badge.hidden = !has;
    badge.textContent = String(s.itemsCaptured);
    badge.className = "badge" + (s.complete ? " ok" : "");
  }

  // ---------- eventos ----------
  $("gear").addEventListener("click", () => { state.view = state.view === "settings" ? "main" : "settings"; render(); });
  $("back").addEventListener("click", () => { state.view = "main"; render(); });
  $("min").addEventListener("click", () => { state.settings.minimized = true; saveSettings(); render(); });
  $("fab").addEventListener("click", () => { state.settings.minimized = false; saveSettings(); render(); });
  $("collect").addEventListener("click", () => { if (state.collecting) state.stop = true; else collect(); });
  $("clear").addEventListener("click", () => { store.clear(); state.outcome = null; state.result = null; state.listKey = ""; setResult(""); setDetail(""); render(); });
  $("dry").addEventListener("click", () => run("dry"));
  $("send").addEventListener("click", () => run("real"));
  $("confirm-real").addEventListener("change", render);
  $("confirm-partial").addEventListener("change", render);
  $("auto").addEventListener("change", () => { state.settings.autoCollect = $("auto").checked; saveSettings(); });
  $("logout").addEventListener("click", async () => { await send({ type: "collector:logout" }); setResult(""); setDetail(""); await refreshAuth(); });
  $("login").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await send({ type: "collector:login", email: $("email").value, password: $("password").value });
      $("password").value = "";
      if (r && r.ok === false) setResult(r.message, "err");
      else if (r.status === "signed_in") { setResult("Conectado.", "ok"); state.view = "main"; }
      else setResult("Informe o código do app autenticador.", "");
    } catch (err) { setResult(err.message, "err"); }
    await refreshAuth();
  });
  $("mfa").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await send({ type: "collector:mfa", code: $("mfa-code").value });
      $("mfa-code").value = "";
      if (r && r.ok === false) setResult(r.message, "err");
      else { setResult("Conectado com MFA.", "ok"); state.view = "main"; }
    } catch (err) { setResult(err.message, "err"); }
    await refreshAuth();
  });
  $("export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), summary: store.summary(), captures: store.list() }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ofertachina-captura-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  bus.onChange(render);
  let lastPath = location.pathname;
  setInterval(() => { // só compara o endereço local (a lista é uma SPA); sem nenhuma rede
    if (location.pathname !== lastPath) { lastPath = location.pathname; if (!onCouponsRoute()) state.autoRoute = null; render(); maybeAutoStart(); }
  }, 1000);

  K.panel = { toggle() { state.settings.minimized = !state.settings.minimized; saveSettings(); render(); } };

  const mount = async () => {
    (document.body || document.documentElement).appendChild(host);
    await loadSettings();
    render();
    refreshAuth();
    maybeAutoStart();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
