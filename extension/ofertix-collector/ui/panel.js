// Painel flutuante do Ofertix Collector (Shadow DOM) nas páginas /cupons da Ofertas da China.
// Mostra o andamento da captura, faz a coleta automática (rolando a própria página) e envia ao Ofertix.
// Todo texto vindo da página ou do servidor entra por textContent (nunca innerHTML).
(function () {
  "use strict";
  const K = globalThis.OfertixCollector;
  const bus = K.bus || null; // só existe na Ofertas da China (captura de cupons)
  let store = bus ? bus.store : new K.CaptureStore(); // no Mercado Livre vem da captura salva na Ofertas da China
  const site = /(^|\.)ofertachina\.com\.br$/.test(location.hostname) ? "oc" : "ml";
  const PRODUCTS_KEY = "ofertix_collector_products_v1";
  const BATCH_KEY = "ofertix_collector_batch_v1";
  const SETTINGS_KEY = "ofertix_collector_settings_v1";
  const CAPTURES_KEY = "ofertix_collector_captures_v1"; // cupons capturados: seguem você da Ofertas da China para o Mercado Livre

  const ICON = {
    logo: '<svg viewBox="0 0 24 24" fill="#073B2B"><path d="M13.5 2 5 13.5h5.6L9.4 22 19 10h-5.8L13.5 2Z"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    min: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    ticket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9a2 2 0 0 0 0 6v3h18v-3a2 2 0 0 1 0-6V6H3z"/><path d="M13 6v12" stroke-dasharray="2 2"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8l-9-5-9 5 9 5z"/><path d="M3 8v8l9 5 9-5V8M12 13v8"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5v14l12-7z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg>',
  };

  const state = {
    settings: { autoCollect: true, minimized: false },
    loaded: false, auth: { signedIn: false, mfaPending: false }, testMode: true,
    view: "main", tab: site === "oc" ? "coupons" : "products", products: [], batch: [], pCollecting: false, pMsg: null, pListKey: "",
    collecting: false, stop: false, outcome: null, busy: false,
    result: null, listKey: "", autoRoute: null, filter: "ml", savedAt: null,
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
      <div class="tabs">
        <button class="tab" id="tab-p">${ICON.box}<span>Produtos</span></button>
        <button class="tab" id="tab-c">${ICON.ticket}<span>Cupons</span></button>
      </div>
      <div id="tab-coupons">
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
      <div class="row"><button class="chip on" id="f-ml">Mercado Livre</button><button class="chip" id="f-ot">Outras lojas</button></div>
      <div class="list" id="list"></div>
      <button class="btn" id="dry" style="width:100%;margin-top:10px">Validar sem gravar (dry run)</button>
      <label class="check"><input type="checkbox" id="confirm-real"><span>Confirmo o envio ao Ofertix. Os cupons ficam em revisão e nunca são publicados.</span></label>
      <label class="check" id="partial-row" hidden><input type="checkbox" id="confirm-partial"><span>A captura está <b>incompleta</b>: enviar mesmo assim.</span></label>
      <button class="send" id="send" disabled>${ICON.send}<span>Enviar cupons para o Ofertix</span></button>
      <p class="hint" id="others" style="color:#aeb1c0"></p>
      <p class="hint" id="hint"></p>
      <p class="result" id="result" role="status"></p>
      <pre class="detail" id="detail" hidden></pre>
      </div>

      <div id="tab-products" hidden>
        <div class="info">${ICON.info}<span id="p-info"></span></div>
        <div class="stats">
          <div class="stat"><b id="p-total">0</b><span>Coletados</span></div>
          <div class="stat accent"><b id="p-aff">0</b><span>Com afiliado</span></div>
          <div class="stat"><b id="p-pend">0</b><span>Pendentes</span></div>
        </div>
        <div class="row">
          <button class="btn" id="p-collect"></button>
          <button class="btn small" id="p-clear">${ICON.trash}<span>Limpar</span></button>
        </div>
        <div class="list" id="p-list"></div>
        <div class="row">
          <button class="btn" id="p-copy-pending">Copiar próximos 30</button>
          <button class="btn" id="p-copy-all">Recopiar último lote</button>
        </div>
        <label class="f" style="display:block;margin-top:10px;color:#aeb1c0">Cole aqui os links de afiliado gerados no Mercado Livre (um por linha):
          <textarea class="paste" id="p-paste" placeholder="https://meli.la/..."></textarea>
        </label>
        <button class="btn" id="p-read" style="width:100%;margin-top:6px" title="Lê a caixa de resultado do gerador nesta página, com os avisos, e conta sozinho as linhas recusadas">Ler resultado do gerador (conta as linhas recusadas)</button>
        <input class="paste" id="p-rej" style="height:auto;padding:7px 9px;margin-top:6px" placeholder="Linhas recusadas (preenchido sozinho; opcional), ex.: 8, 15">
        <button class="send" id="p-apply">${ICON.send}<span>Aplicar links de afiliado em todos</span></button>
        <div class="row">
          <button class="btn" id="p-csv">Baixar CSV</button>
          <button class="btn" id="p-json">Baixar JSON</button>
        </div>
        <label class="check"><input type="checkbox" id="p-confirm"><span>Confirmo enviar ao Ofertix os produtos com link de afiliado (viram ofertas pendentes; nada é publicado).</span></label>
        <div class="row">
          <button class="btn" id="p-dry">Validar envio</button>
          <button class="btn" id="p-send">Enviar ao Ofertix</button>
        </div>
        <p class="result" id="p-result" role="status"></p>
      </div>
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
      <p class="hint" style="text-align:left">Use “Validar” para conferir sem gravar; “Enviar” grava os cupons em revisão no Ofertix.</p>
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

  // ---------- cupons salvos (para continuar no Mercado Livre) ----------
  let saveTimer = null;
  function persistCaptures() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const list = store.list();
        if (list.length === 0) chrome.storage.local.remove(CAPTURES_KEY);
        else { state.savedAt = new Date().toISOString(); chrome.storage.local.set({ [CAPTURES_KEY]: { saved_at: state.savedAt, captures: list.map((c) => ({ url: c.url, body: c.body })) } }); }
      } catch (_) { /* sem armazenamento: segue só na aba */ }
    }, 400);
  }
  function restoreCaptures(saved) {
    const fresh = new K.CaptureStore();
    if (saved && Array.isArray(saved.captures)) for (const c of saved.captures) fresh.add(c);
    store = fresh; state.savedAt = (saved && saved.saved_at) || null; state.listKey = "";
  }
  async function loadCaptures() {
    if (bus) return; // na Ofertas da China a captura é sempre nova
    try { restoreCaptures((await chrome.storage.local.get(CAPTURES_KEY))[CAPTURES_KEY]); } catch (_) { /* vazio */ }
  }

  // Sempre devolve um objeto: o service worker pode estar desatualizado/dormindo e responder `undefined`
  // (era isso que causava "Cannot read properties of undefined (reading 'message')").
  const STALE = "A extensão não respondeu. Abra chrome://extensions, clique em recarregar (↻) no Ofertix Collector e atualize esta página.";
  const send = async (m) => {
    let r;
    try { r = await chrome.runtime.sendMessage(m); }
    catch (e) { return { ok: false, kind: "no_response", message: /context invalidated|Receiving end|port closed/i.test(String(e && e.message)) ? STALE : (e && e.message) || STALE }; }
    if (r === undefined || r === null) return { ok: false, kind: "no_response", message: STALE };
    return r;
  };
  async function refreshAuth() {
    try {
      const st = await send({ type: "collector:status" });
      state.auth = st.auth; state.testMode = st.testMode;
    } catch (_) { state.auth = { signedIn: false, mfaPending: false }; }
    render();
  }

  // ---------- coleta automática (rolagem da própria página) ----------
  const onCouponsRoute = () => site === "oc" && (location.pathname === "/cupons" || location.pathname.startsWith("/cupons/"));
  const panelVisible = () => site === "ml" || onCouponsRoute();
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
  function maybeAutoStart(force) {
    if (!state.loaded || !state.settings.autoCollect || state.collecting || !onCouponsRoute()) return;
    if (!force && state.autoRoute === location.pathname) return; // `force`: chegou a 1ª resposta de uma captura vazia (ex.: depois de Limpar)
    state.autoRoute = location.pathname; // uma vez por entrada na lista
    collect();
  }

  // ---------- produtos do Mercado Livre ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const brl = (n) => (typeof n === "number" ? n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "");
  const setP = (text, tone) => { state.pMsg = { text: text || "", tone: tone || "" }; render(); };
  async function loadProducts() {
    try {
      const r = await chrome.storage.local.get([PRODUCTS_KEY, BATCH_KEY]);
      state.products = Array.isArray(r[PRODUCTS_KEY]) ? r[PRODUCTS_KEY] : [];
      state.batch = Array.isArray(r[BATCH_KEY]) ? r[BATCH_KEY] : [];
    } catch (_) { /* sem armazenamento: começa vazio */ }
  }
  async function saveProducts(list, batch) {
    state.products = list;
    const o = { [PRODUCTS_KEY]: list };
    if (batch) { state.batch = batch; o[BATCH_KEY] = batch; }
    try { await chrome.storage.local.set(o); } catch (_) { setP("Não foi possível salvar os produtos no navegador (armazenamento cheio?).", "err"); }
  }
  /** Percorre a página (como o usuário faria) para o Mercado Livre carregar fotos e cartões preguiçosos. */
  async function scrollThrough() {
    const step = Math.max(300, Math.floor(window.innerHeight * 0.8));
    let y = 0;
    for (let i = 0; i < 80 && !state.pStop; i++) {
      window.scrollTo({ top: y, behavior: "instant" });
      await sleep(160);
      if (y + window.innerHeight >= document.documentElement.scrollHeight - 4) break;
      y += step;
    }
    await sleep(300);
  }
  async function collectProducts() {
    if (state.pCollecting) return;
    state.pCollecting = true; state.pStop = false; setP("Coletando… percorrendo a página para carregar as fotos.");
    const y = window.scrollY;
    try {
      await scrollThrough();
      const where = location.origin + location.pathname;
      const found = K.extractProducts(document, location.href, host).map((p) => ({ ...p, found_on: where }));
      if (found.length === 0) setP("Nenhum produto encontrado nesta página. Abra uma busca, categoria ou oferta do Mercado Livre.", "warn");
      else {
        const r = K.mergeProducts(state.products, found, new Date().toISOString());
        await saveProducts(r.list);
        setP(`${found.length} produtos nesta página: ${r.added} novos, ${r.updated} atualizados. Vá à próxima página e colete de novo para acrescentar.`, "ok");
      }
    } catch (e) {
      setP("Erro ao ler a página: " + (e && e.message ? e.message : "desconhecido"), "err");
    }
    state.pCollecting = false;
    window.scrollTo({ top: y, behavior: "instant" });
    render();
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* tenta o método antigo */ }
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }
  async function copyLinks(mode) {
    const sel = K.linksFor(state.products, mode, state.batch);
    if (sel.urls.length === 0) { setP(mode === "batch" ? "Ainda não há lote copiado." : "Não há produtos pendentes: todos já têm link de afiliado.", "warn"); return; }
    if (await copyText(sel.text)) {
      await saveProducts(state.products, sel.ids); // guarda a ordem do lote para casar com os links de afiliado depois
      setP(`${sel.urls.length} links copiados (o gerador aceita até ${K.MAX_BATCH} por vez). Cole-os no gerador, clique em Gerar, copie os links curtos e cole o resultado aqui embaixo.${sel.left ? ` Ainda restam ${sel.left} para os próximos lotes.` : ""}`, "ok");
    } else setP("O navegador bloqueou a cópia. Clique de novo ou use “Baixar CSV”.", "err");
  }
  /**
   * Texto da caixa de resultado do gerador de links do Mercado Livre, lido direto da página (o botão "Copiar todos" do
   * gerador copia só os links e deixa de fora os avisos "Este produto não cumpre…", então a posição se perderia).
   * Escolhe a caixa com mais links meli.la; textarea primeiro, depois blocos de texto comuns.
   */
  function generatorText() {
    const count = (t) => K.scanGeneratorText(t).lines;
    let best = null, bestN = 0;
    for (const ta of document.querySelectorAll("textarea, input[type=text]")) {
      const n = count(ta.value);
      if (n > bestN && /meli\.la/i.test(ta.value)) { best = ta.value; bestN = n; }
    }
    if (best) return best;
    for (const el of document.querySelectorAll("pre, div, ul, ol, section, p")) {
      const t = el.innerText || "";
      if (!/meli\.la/i.test(t) || t.length > 20000) continue;
      const n = count(t);
      if (n > bestN || (n === bestN && best !== null && t.length < best.length)) { best = t; bestN = n; }
    }
    return best;
  }
  const lineList = (arr) => (arr.length ? `linha${arr.length > 1 ? "s" : ""} ${arr.join(", ")}` : "nenhuma");
  function readGenerator() {
    const t = generatorText();
    if (!t) { setP("Não achei o resultado do gerador nesta página. Abra o gerador de links do Mercado Livre, clique em Gerar e tente de novo (ou cole os links aqui).", "warn"); return null; }
    const s = K.scanGeneratorText(t);
    $("p-paste").value = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join("\n");
    $("p-rej").value = s.rejectedLines.join(", ");
    const lote = state.batch.length;
    const bate = s.lines === lote ? "" : ` Atenção: o último lote copiado tinha ${lote} produtos.`;
    setP(`Li ${s.lines} linhas do gerador: ${s.links.length} links e ${s.rejectedLines.length} recusado(s) (${lineList(s.rejectedLines)}). Confira e clique em Aplicar.${bate}`, s.lines === lote ? "ok" : "warn");
    return s;
  }
  async function applyLinks() {
    let text = $("p-paste").value;
    // Colou só os links (via "Copiar todos") e faltam produtos? Se o resultado do gerador estiver nesta página, com os
    // MESMOS links na mesma ordem, usa-o para saber quais linhas foram recusadas — sem precisar contar.
    if (!$("p-rej").value.trim()) {
      const pasted = K.scanGeneratorText(text);
      if (!text.trim() || (pasted.rejectedLines.length === 0 && pasted.lines < state.batch.length)) {
        const page = generatorText();
        const ps = page ? K.scanGeneratorText(page) : null;
        if (ps && ps.rejectedLines.length && (!text.trim() || ps.links.join("\n") === pasted.links.join("\n"))) text = page;
      }
    }
    const rejected = $("p-rej").value.split(/[^0-9]+/).filter(Boolean).map(Number);
    const r = K.applyAffiliateLinks(state.products, text, state.batch, rejected);
    if (!r.ok) { setP((r && r.message) || "Sem resposta.", "err"); return; }
    await saveProducts(r.products);
    $("p-paste").value = ""; $("p-rej").value = "";
    setP(r.message, r.rejected && r.rejected.length ? "warn" : "ok");
  }
  function download(name, mime, content) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = name; a.click(); URL.revokeObjectURL(a.href);
  }
  function renderProducts() {
    const sm = K.summaryOf(state.products);
    $("p-total").textContent = String(sm.total);
    $("p-aff").textContent = String(sm.withAffiliate);
    $("p-pend").textContent = String(sm.pending);
    const onMl = site === "ml";
    $("p-info").textContent = !onMl ? "Abra uma busca, categoria ou oferta do Mercado Livre para coletar produtos."
      : sm.total ? `${sm.total} produtos guardados. ${sm.pending ? `Copie os ${sm.pending} links pendentes, gere os links de afiliado e cole-os aqui.` : "Nenhum pendente."}${sm.rejected ? ` ${sm.rejected} recusado(s) pelo programa de afiliados.` : ""}`
      : "Pronta para coleta. Abra uma busca ou categoria e toque em coletar.";
    const c = $("p-collect");
    c.innerHTML = (state.pCollecting ? ICON.stop : ICON.play) + `<span>${state.pCollecting ? "Parar" : "Coletar produtos"}</span>`;
    c.disabled = !onMl;
    $("p-clear").disabled = state.pCollecting || sm.total === 0;
    const nextN = Math.min(K.MAX_BATCH, sm.pending);
    $("p-copy-pending").textContent = sm.pending ? `Copiar próximos ${nextN}${sm.pending > nextN ? ` (restam ${sm.pending - nextN})` : ""}` : "Nenhum pendente";
    $("p-copy-all").textContent = `Recopiar último lote (${state.batch.length})`;
    $("p-copy-pending").disabled = sm.pending === 0;
    $("p-copy-all").disabled = K.linksFor(state.products, "batch", state.batch).ids.length === 0;
    $("p-apply").disabled = sm.total === 0;
    $("p-read").disabled = sm.total === 0 || !onMl;
    $("p-csv").disabled = $("p-json").disabled = sm.total === 0;
    $("p-dry").disabled = state.busy || !state.auth.signedIn || sm.withAffiliate === 0;
    $("p-send").disabled = state.busy || !state.auth.signedIn || sm.withAffiliate === 0 || !$("p-confirm").checked;
    const m = state.pMsg;
    $("p-result").textContent = m ? m.text : "";
    $("p-result").className = "result" + (m && m.tone ? " " + m.tone : "");
    const key = state.products.map((p) => p.id + (p.affiliate_url || p.affiliate_status || "")).join(",") + "|" + state.batch.join(",");
    if (key === state.pListKey) return;
    state.pListKey = key;
    const list = $("p-list");
    list.textContent = "";
    if (!state.products.length) { const d = document.createElement("div"); d.className = "empty"; d.textContent = "Nada na lista ainda."; list.appendChild(d); return; }
    // mesma ordem da cópia dos links (lista de cima para baixo = linhas coladas no gerador)
    const lineOf = new Map(state.batch.map((id, i) => [id, i + 1]));
    for (const p of state.products.slice(0, 150)) {
      const row = document.createElement("div"); row.className = "prod";
      const img = document.createElement("img"); img.referrerPolicy = "no-referrer"; if (p.image) img.src = p.image; img.alt = "";
      const t = document.createElement("div"); t.className = "t";
      const b = document.createElement("b"); b.textContent = p.title || p.id; b.title = p.title || "";
      const sm2 = document.createElement("small"); sm2.textContent = [brl(p.price), p.discount, p.free_shipping ? "frete grátis" : ""].filter(Boolean).join(" · ") || "sem preço";
      const ln = lineOf.get(p.id);
      if (ln) { const tag = document.createElement("em"); tag.className = "tag ml"; tag.textContent = `linha ${ln}`; sm2.append(" ", tag); }
      t.append(b, sm2); row.append(img, t);
      if (p.affiliate_url) { const ok = document.createElement("span"); ok.className = "ok"; ok.textContent = "✓ " + p.affiliate_url.replace(/^https:\/\//, ""); row.appendChild(ok); }
      else if (p.affiliate_status === "recusado") { const bad = document.createElement("span"); bad.className = "ok bad"; bad.textContent = "RECUSADO"; bad.title = "O programa de afiliados do Mercado Livre não aceitou este produto (ex.: indisponível)."; row.appendChild(bad); }
      list.appendChild(row);
    }
    if (state.products.length > 150) { const m2 = document.createElement("div"); m2.className = "more"; m2.textContent = `Mostrando os 150 primeiros de ${state.products.length}. O CSV traz todos.`; list.appendChild(m2); }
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
    const key = `${b.total}:${b.ml}:${state.filter}`;
    if (key === state.listKey) return;
    state.listKey = key;
    const list = $("list");
    list.textContent = "";
    const items = state.filter === "ml" ? b.mlItems : b.otherItems;
    if (items.length === 0) {
      const d = document.createElement("div"); d.className = "empty";
      d.textContent = !b.total ? "Nada na lista ainda." : state.filter === "ml" ? "Nenhum cupom do Mercado Livre nesta captura." : "Nenhum cupom de outras lojas.";
      list.appendChild(d); return;
    }
    if (state.filter === "other") { const n = document.createElement("div"); n.className = "more"; n.textContent = "Estes cupons NÃO são do Mercado Livre e não serão importados."; list.appendChild(n); }
    for (const it of items.slice(0, 120)) {
      const row = document.createElement("div"); row.className = "item";
      const code = document.createElement("code"); code.textContent = String(it.code || "(sem código)");
      const tag = document.createElement("em"); tag.className = "tag" + (state.filter === "ml" ? " ml" : ""); tag.textContent = state.filter === "ml" ? "ML" : String((it.store && (it.store.name || it.store.slug)) || "outra loja");
      const small = document.createElement("small"); small.textContent = String(it.description || "");
      row.append(code, tag, small); list.appendChild(row);
    }
    if (items.length > 120) { const m = document.createElement("div"); m.className = "more"; m.textContent = `+ ${items.length - 120} cupons`; list.appendChild(m); }
  }

  function render() {
    host.style.display = panelVisible() ? "" : "none";
    const a = state.auth;
    $("dot").className = "dot" + (a.signedIn ? " ok" : "");
    $("status").textContent = a.signedIn ? `Conectado · ${a.email || "usuário"}${a.aal === "aal2" ? " (MFA)" : ""}` : a.mfaPending ? "Informe o código MFA" : "Não conectado";
    $("panel").hidden = state.settings.minimized;
    $("fab").hidden = !state.settings.minimized;
    $("main").hidden = state.view !== "main";
    $("settings").hidden = state.view !== "settings";

    $("tab-p").className = "tab" + (state.tab === "products" ? " on" : "");
    $("tab-c").className = "tab" + (state.tab === "coupons" ? " on" : "");
    $("tab-products").hidden = state.tab !== "products";
    $("tab-coupons").hidden = state.tab !== "coupons";
    renderProducts();

    const s = store.summary();
    const captures = store.list();
    const bk0 = K.breakdown(captures);
    const here = site === "oc";
    $("n-items").textContent = String(s.itemsCaptured);
    $("n-ml").textContent = String(K.breakdown(captures).ml);
    $("n-pages").textContent = s.pagesExpected !== null ? `${s.pagesCaptured}/${s.pagesExpected}` : String(s.pagesCaptured);
    const when = state.savedAt ? new Date(state.savedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    $("info").textContent = here ? K.infoText({ collecting: state.collecting, summary: s, outcome: state.outcome })
      : s.itemsCaptured ? `Captura salva da Ofertas da China (${when}). ${K.infoText({ collecting: false, summary: s, outcome: null })} Você já pode validar/enviar daqui.`
      : "Nenhuma captura salva. Para coletar cupons, abra https://ofertachina.com.br/cupons.";
    $("f-ml").className = "chip" + (state.filter === "ml" ? " on" : ""); $("f-ot").className = "chip" + (state.filter === "other" ? " on" : "");
    $("f-ml").textContent = `Mercado Livre (${bk0.ml})`; $("f-ot").textContent = `Outras lojas (${bk0.other})`;
    const bk = K.breakdown(captures);
    $("others").textContent = bk.other ? "Outras lojas (não serão importadas): " + bk.others.map((o) => `${o.name} ${o.count}`).join(" · ") : "";
    renderList(captures);

    const has = s.itemsCaptured > 0;
    const incomplete = has && !s.complete;
    const c = $("collect");
    c.innerHTML = (state.collecting ? ICON.stop : ICON.play) + `<span>${state.collecting ? "Parar" : has && !s.complete ? "Continuar coleta" : "Coletar cupons"}</span>`;
    c.disabled = state.busy || !here;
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
    const psum = K.summaryOf(state.products);
    const count = here ? s.itemsCaptured : psum.total;
    badge.hidden = !count;
    badge.textContent = String(count);
    badge.className = "badge" + ((here ? s.complete : psum.total > 0 && psum.pending === 0) ? " ok" : "");
  }

  // ---------- eventos ----------
  $("gear").addEventListener("click", () => { state.view = state.view === "settings" ? "main" : "settings"; render(); });
  $("back").addEventListener("click", () => { state.view = "main"; render(); });
  $("min").addEventListener("click", () => { state.settings.minimized = true; saveSettings(); render(); });
  $("fab").addEventListener("click", () => { state.settings.minimized = false; saveSettings(); render(); });
  $("collect").addEventListener("click", () => { if (state.collecting) state.stop = true; else collect(); });
  $("clear").addEventListener("click", () => { store.clear(); persistCaptures(); state.outcome = null; state.result = null; state.listKey = ""; setResult(""); setDetail(""); render(); });
  $("dry").addEventListener("click", () => run("dry"));
  $("send").addEventListener("click", () => run("real"));
  $("confirm-real").addEventListener("change", render);
  $("confirm-partial").addEventListener("change", render);
  $("f-ml").addEventListener("click", () => { state.filter = "ml"; state.listKey = ""; render(); });
  $("f-ot").addEventListener("click", () => { state.filter = "other"; state.listKey = ""; render(); });
  $("tab-p").addEventListener("click", () => { state.tab = "products"; render(); });
  $("tab-c").addEventListener("click", () => { state.tab = "coupons"; render(); });
  $("p-collect").addEventListener("click", () => { if (state.pCollecting) state.pStop = true; else collectProducts(); });
  $("p-clear").addEventListener("click", async () => {
    const withAff = state.products.filter((p) => p.affiliate_url).length;
    if (withAff && !window.confirm(`Apagar os ${state.products.length} produtos coletados (${withAff} já têm link de afiliado)?`)) return;
    state.pListKey = ""; await saveProducts([], []); setP("Lista de produtos limpa.", "");
  });
  $("p-copy-pending").addEventListener("click", () => copyLinks("pending"));
  $("p-copy-all").addEventListener("click", () => copyLinks("batch"));
  $("p-apply").addEventListener("click", applyLinks);
  $("p-read").addEventListener("click", readGenerator);
  async function sendProductsToOfertix(mode) {
    state.busy = true; setP(mode === "real" ? "Enviando…" : "Validando…", ""); render();
    try {
      const r = await send({ type: "collector:products", mode, confirmed: $("p-confirm").checked, products: state.products });
      setP((r && r.message) || "Sem resposta do envio.", r && r.ok ? "ok" : "err");
    } catch (e) { setP(e && e.message ? e.message : "Erro inesperado.", "err"); }
    if (mode === "real") $("p-confirm").checked = false;
    state.busy = false; render();
  }
  $("p-dry").addEventListener("click", () => sendProductsToOfertix("dry"));
  $("p-send").addEventListener("click", () => sendProductsToOfertix("real"));
  $("p-confirm").addEventListener("change", render);
  $("p-csv").addEventListener("click", () => download(`produtos-mercadolivre-${Date.now()}.csv`, "text/csv;charset=utf-8", K.toCsv(state.products)));
  $("p-json").addEventListener("click", () => download(`produtos-mercadolivre-${Date.now()}.json`, "application/json", JSON.stringify(state.products, null, 2)));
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

  if (bus) {
    let prevItems = store.summary().itemsCaptured;
    bus.onChange(() => {
      const n = store.summary().itemsCaptured;
      render();
      persistCaptures();
      if (prevItems === 0 && n > 0) maybeAutoStart(true); // 1ª resposta de uma captura vazia (abertura da lista ou depois de Limpar)
      prevItems = n;
    });
  }
  try { // mantém a lista igual entre abas do Mercado Livre (ex.: busca e gerador de afiliados)
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === "local" && ch[CAPTURES_KEY] && !bus) { restoreCaptures(ch[CAPTURES_KEY].newValue); render(); }
      if (area !== "local" || !(ch[PRODUCTS_KEY] || ch[BATCH_KEY])) return;
      if (ch[PRODUCTS_KEY]) state.products = Array.isArray(ch[PRODUCTS_KEY].newValue) ? ch[PRODUCTS_KEY].newValue : [];
      if (ch[BATCH_KEY]) state.batch = Array.isArray(ch[BATCH_KEY].newValue) ? ch[BATCH_KEY].newValue : [];
      render();
    });
  } catch (_) { /* ignora */ }
  let lastPath = location.pathname;
  setInterval(() => { if (!host.isConnected) document.documentElement.appendChild(host); }, 1000); // o site removeu o painel? recoloca
  setInterval(() => { // só compara o endereço local (a lista é uma SPA); sem nenhuma rede
    if (location.pathname !== lastPath) { lastPath = location.pathname; if (!onCouponsRoute()) state.autoRoute = null; render(); maybeAutoStart(); }
  }, 1000);

  K.panel = { toggle() { state.settings.minimized = !state.settings.minimized; saveSettings(); render(); } };

  const mount = async () => {
    document.documentElement.appendChild(host); // fora do <body>: o site (React) não apaga o painel ao redesenhar a página
    await loadSettings();
    await loadProducts();
    await loadCaptures();
    render();
    refreshAuth();
    maybeAutoStart();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
