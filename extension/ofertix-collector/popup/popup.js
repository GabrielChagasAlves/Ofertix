(function () {
  "use strict";
  const V = globalThis.OfertixCollector;
  const $ = (id) => document.getElementById(id);
  const send = (message) => chrome.runtime.sendMessage(message);
  let st = null;
  let busy = false;

  function setResult(text, tone) {
    const el = $("result");
    el.textContent = text || "";
    el.className = "result" + (tone ? " " + tone : "");
  }
  const setDetail = (text) => { $("detail").hidden = !text; $("detail").textContent = text || ""; };

  function render() {
    if (!st) return;
    $("mode").textContent = st.testMode ? "MODO DE TESTE" : "";
    $("mode").hidden = !st.testMode;
    const a = st.auth;
    $("auth-status").textContent = a.signedIn
      ? `Conectado: ${a.email || "usuário"}${a.aal ? ` (${a.aal === "aal2" ? "MFA ok" : "sem MFA"})` : ""}`
      : a.mfaPending ? "Informe o código MFA." : "Não conectado.";
    $("login-form").hidden = a.signedIn || a.mfaPending;
    $("mfa-form").hidden = !a.mfaPending;
    $("logout").hidden = !a.signedIn;

    const state = V.captureState(st);
    const s = st.summary;
    $("page").textContent = st.page.detected ? (st.page.url || "Ofertas da China") : "Abra https://ofertachina.com.br/cupons";
    $("state").textContent = V.STATE_LABEL[state] + (st.page.needsReload ? " — recarregue a página" : "");
    $("items").textContent = s ? `${s.itemsCaptured}${s.total !== null ? ` de ${s.total}` : ""} (${s.uniqueItems} únicos)` : "0";
    $("pages").textContent = s ? `${s.pagesCaptured}${s.pagesExpected !== null ? ` de ${s.pagesExpected}` : ""}` : "0";
    $("responses").textContent = s ? String(s.responses) : "0";
    $("dups").textContent = s ? String(s.duplicateItems) : "0";
    const ul = $("issues");
    ul.textContent = "";
    for (const m of (s && s.issues) || []) { const li = document.createElement("li"); li.textContent = m; ul.appendChild(li); }

    const has = !!s && s.itemsCaptured > 0;
    const incomplete = has && !s.complete;
    $("partial-row").hidden = !incomplete;
    if (!incomplete) $("confirm-partial").checked = false;
    $("dry").disabled = busy || !a.signedIn || !has;
    $("real").disabled = busy || !a.signedIn || !has || !$("confirm-real").checked || (incomplete && !$("confirm-partial").checked);
    $("clear").disabled = busy || !st.page.detected;
    $("reload").disabled = busy || !st.page.detected;
    $("export").disabled = busy || !has;
  }

  async function refresh() { st = await send({ type: "collector:status" }); render(); }

  async function guarded(fn) {
    busy = true; render();
    try { await fn(); } catch (e) { setResult(e && e.message ? e.message : "Erro inesperado.", "err"); }
    finally { busy = false; await refresh(); }
  }

  $("login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(async () => {
      const r = await send({ type: "collector:login", email: $("email").value, password: $("password").value });
      $("password").value = "";
      if (r && r.ok === false) return setResult(r.message, "err");
      setResult(r.status === "mfa_required" ? "Informe o código do app autenticador." : "Conectado.", r.status === "signed_in" ? "ok" : "");
    });
  });
  $("mfa-form").addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(async () => {
      const r = await send({ type: "collector:mfa", code: $("mfa-code").value });
      $("mfa-code").value = "";
      if (r && r.ok === false) return setResult(r.message, "err");
      setResult("Conectado com MFA.", "ok");
    });
  });
  $("logout").addEventListener("click", () => guarded(async () => { await send({ type: "collector:logout" }); setResult(""); setDetail(""); }));
  $("clear").addEventListener("click", () => guarded(async () => { await send({ type: "collector:clear" }); setResult("Captura limpa. Recarregue a página para capturar de novo.", "warn"); setDetail(""); }));
  $("reload").addEventListener("click", () => guarded(async () => { await send({ type: "collector:reload-page" }); setResult("Página recarregada; aguarde as respostas.", ""); }));
  $("export").addEventListener("click", () => guarded(async () => {
    const r = await send({ type: "collector:export" });
    if (!r.ok) return setResult("Nada para exportar.", "warn");
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), summary: r.summary, captures: r.captures }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ofertachina-captura-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setResult("Arquivo baixado.", "ok");
  }));

  async function run(mode) {
    setResult(mode === "dry" ? "Validando…" : "Enviando…", "");
    setDetail("");
    const r = await send({ type: "collector:run", mode, confirmed: $("confirm-real").checked, allowPartial: $("confirm-partial").checked });
    // Sucesso só aparece quando o backend confirmou.
    setResult(r.message, V.resultTone(r));
    setDetail(V.reportText(r));
    if (mode === "real") { $("confirm-real").checked = false; $("confirm-partial").checked = false; }
  }
  $("dry").addEventListener("click", () => guarded(() => run("dry")));
  $("real").addEventListener("click", () => guarded(() => run("real")));
  $("confirm-real").addEventListener("change", render);
  $("confirm-partial").addEventListener("change", render);

  refresh();
  setInterval(() => { if (!busy) refresh(); }, 2000); // só lê o estado local da captura; não toca na Ofertas da China
})();
