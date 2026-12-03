// Sessão Supabase da extensão (login com e-mail/senha + MFA TOTP). Os tokens ficam só em memória do navegador
// (chrome.storage.session, que nunca vai para o disco e some ao fechar o navegador). Nada é gravado em arquivo
// de configuração e nenhum token é escrito no console.
(function (root) {
  "use strict";
  const KEY = "ofertix_collector_session_v1";

  function decodeClaims(token) {
    try {
      const p = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(p.padEnd(Math.ceil(p.length / 4) * 4, "=")));
    } catch (_) {
      return {};
    }
  }

  /**
   * deps: { baseUrl, anonKey, fetchImpl, storage:{get(key),set(key,val),remove(key)}, now():ms }
   */
  function createAuth(deps) {
    const f = deps.fetchImpl;
    const now = deps.now || (() => Date.now());
    let pending = null; // sessão aal1 aguardando o código MFA (somente em memória)

    async function call(path, body, bearer) {
      const res = await f(`${deps.baseUrl}/auth/v1/${path}`, {
        method: "POST",
        headers: { apikey: deps.anonKey, "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.msg || data.message || data.error_description || data.error || `Falha na autenticação (HTTP ${res.status}).`);
      return data;
    }

    const withExpiry = (s) => ({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: now() + Number(s.expires_in || 3600) * 1000, email: (s.user && s.user.email) || null });

    async function signIn(email, password) {
      const s = await call("token?grant_type=password", { email, password });
      const factors = ((s.user && s.user.factors) || []).filter((x) => x.factor_type === "totp" && x.status === "verified");
      if (factors.length) {
        pending = { session: withExpiry(s), factorId: factors[0].id };
        return { status: "mfa_required" };
      }
      await deps.storage.set(KEY, withExpiry(s));
      return { status: "signed_in" };
    }

    async function verifyMfa(code) {
      if (!pending) throw new Error("Entre com e-mail e senha antes de informar o código MFA.");
      const ch = await call(`factors/${pending.factorId}/challenge`, {}, pending.session.access_token);
      const s = await call(`factors/${pending.factorId}/verify`, { challenge_id: ch.id, code: String(code).trim() }, pending.session.access_token);
      pending = null;
      await deps.storage.set(KEY, withExpiry({ ...s, user: s.user || { email: null } }));
      return { status: "signed_in" };
    }

    /** Token válido (renova se faltar menos de 1 min). Lança se não houver sessão. */
    async function getAccessToken() {
      const s = await deps.storage.get(KEY);
      if (!s || !s.access_token) throw new Error("Faça login para continuar.");
      if (now() < Number(s.expires_at || 0) - 60000) return s.access_token;
      try {
        const fresh = await call("token?grant_type=refresh_token", { refresh_token: s.refresh_token });
        const next = withExpiry({ ...fresh, user: fresh.user || { email: s.email } });
        if (!next.email) next.email = s.email;
        await deps.storage.set(KEY, next);
        return next.access_token;
      } catch (e) {
        await deps.storage.remove(KEY);
        throw new Error("Sessão expirada. Entre novamente.");
      }
    }

    /** Estado para a interface — nunca devolve tokens. */
    async function getStatus() {
      const s = await deps.storage.get(KEY);
      if (!s || !s.access_token) return { signedIn: false, mfaPending: !!pending };
      const claims = decodeClaims(s.access_token);
      return { signedIn: true, email: s.email || claims.email || null, aal: claims.aal || null, expired: now() >= Number(s.expires_at || 0), mfaPending: false };
    }

    async function signOut() {
      pending = null;
      await deps.storage.remove(KEY);
    }

    return { signIn, verifyMfa, getAccessToken, getStatus, signOut };
  }

  const api = { createAuth, decodeClaims };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
