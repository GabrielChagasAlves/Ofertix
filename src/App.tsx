import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { BrowserRouter, Routes, Route, Link } from "react-router-dom";
import {
  Bell,
  ChevronDown,
  Menu,
  Search,
  X,
  UserRound,
} from "lucide-react";

import { Sidebar } from "./components/Sidebar";
import { Login } from "./pages/Login";
import { AdminMfaGate } from "./components/AdminMfaGate";
import { supabase } from "./lib/supabase";

import { Dashboard } from "./pages/Dashboard";
import { Produtos } from "./pages/Produtos";
import { Ofertas } from "./pages/Ofertas";
import { Marketplaces } from "./pages/Marketplaces";
import { Regras } from "./pages/Regras";
import { Publicacoes } from "./pages/Publicacoes";
import { Cupons } from "./pages/Cupons";
import { WhatsApp } from "./pages/WhatsApp";
import { Canais } from "./pages/Canais";
import { Cliques } from "./pages/Cliques";
import { Configuracoes } from "./pages/Configuracoes";
import { LinksAfiliado } from "./pages/LinksAfiliado";
import { Execucoes } from "./pages/Execucoes";
import { Aprovacao } from "./pages/Aprovacao";
import { ClassificacaoOrigem } from "./pages/ClassificacaoOrigem";
import { ClassificacaoCategorias } from "./pages/ClassificacaoCategorias";
import { Usuarios } from "./pages/Usuarios";
import { RevisaoDisponibilidade } from "./pages/RevisaoDisponibilidade";
import { Perfil } from "./pages/Perfil";
import { defaultAccess, canScreen, canAction, type AccessData } from "./lib/access";
import { Navigate } from "react-router-dom";

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [showNotifications, setShowNotifications] = useState(false);
  const [notifications, setNotifications] = useState<Array<{id:string;title:string;message:string|null;run_id:string|null;created_at:string;read_at:string|null}>>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [systemAlert, setSystemAlert] = useState<{ id: string; title: string; message: string | null } | null>(null);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showMobileNav, setShowMobileNav] = useState(false);
  const [access, setAccess] = useState<AccessData>(defaultAccess);
  const [accessLoading, setAccessLoading] = useState(true);
  const [mfaVerifiedUserId, setMfaVerifiedUserId] = useState<string | null>(null);
  const handleAdminMfaVerified = useCallback(() => {
    if (session?.user.id) setMfaVerifiedUserId(session.user.id);
  }, [session]);

  useEffect(() => {
    let mounted = true;

    const loadSession = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (mounted) {
        setSession(session);
        setLoading(false);
      }
    };

    void loadSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (mounted) { setSession(session); setAccess(defaultAccess); setAccessLoading(true); setMfaVerifiedUserId(null); }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadAccess = async () => {
      if (!session) { setAccess(defaultAccess); setAccessLoading(false); return; }
      setAccessLoading(true);
      const { data, error } = await supabase.rpc("get_my_access");
      if (!active) return;
      setAccess(error || !data ? defaultAccess : data as AccessData);
      setAccessLoading(false);
    };
    void loadAccess();
    return () => { active = false; };
  }, [session]);

  useEffect(() => {
    if (!session || !showNotifications) return;
    let active = true;
    const loadNotifications = async () => {
      const { data } = await supabase.from("user_notifications")
        .select("id,title,message,run_id,created_at,read_at")
        .order("created_at", { ascending: false }).limit(15);
      if (!active) return;
      const rows = (data ?? []) as Array<{id:string;title:string;message:string|null;run_id:string|null;created_at:string;read_at:string|null}>;
      setNotifications(rows);
      setUnreadCount(rows.filter(item => !item.read_at).length);
    };
    void loadNotifications();
    return () => { active = false; };
  }, [session, showNotifications]);

  useEffect(() => {
    if (!session) { setUnreadCount(0); return; }
    let active = true;
    const loadUnread = async () => {
      const [{ count }, { data: latestSystemAlert }] = await Promise.all([
        supabase.from("user_notifications").select("id", { count: "exact", head: true }).is("read_at", null),
        supabase.from("user_notifications").select("id,title,message").eq("notification_type", "system").is("read_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (!active) return;
      setUnreadCount(count ?? 0);
      if (latestSystemAlert) setSystemAlert({ id: latestSystemAlert.id, title: latestSystemAlert.title, message: latestSystemAlert.message });
    };
    void loadUnread();
    return () => { active = false; };
  }, [session]);

  useEffect(() => {
    if (!session?.user.id) return;
    const channel = supabase.channel("ofertix-system-alerts-" + session.user.id)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "user_notifications", filter: "user_id=eq." + session.user.id }, (payload) => {
        const notification = payload.new as { notification_type?: string; title?: string; message?: string | null };
        if (notification.notification_type === "system") {
          setSystemAlert({ id: String((payload.new as { id?: string }).id || ""), title: notification.title || "Alerta de integração", message: notification.message || "Uma integração precisa de atenção." });
          setUnreadCount((count) => count + 1);
        }
      }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [session?.user.id]);

  if (loading) {
    return (
      <div className="app-loading">
        <div className="loading-spinner" />
        <p>Carregando Ofertix...</p>
      </div>
    );
  }

  if (!session) return <Login />;

  // Busca as permissões efetivas no banco após autenticação.
  // A interface não considera permissões armazenadas apenas no navegador.
  // O backend também aplica RLS e valida as alterações de origem.
  if (accessLoading) {
    return <div className="app-loading"><div className="loading-spinner" /><p>Validando permissões...</p></div>;
  }
  if (!access.is_active) {
    void supabase.auth.signOut();
    return <Login />;
  }
  if (access.role === "admin" && mfaVerifiedUserId !== session.user.id) {
    return <AdminMfaGate onVerified={handleAdminMfaVerified} />;
  }
  const metadata = session.user.user_metadata ?? {};
  const displayName =
    (typeof metadata.full_name === "string" && metadata.full_name) ||
    (typeof metadata.name === "string" && metadata.name) ||
    session.user.email?.split("@")[0] ||
    "Usuário";
  const avatarUrl =
    (typeof metadata.avatar_url === "string" && metadata.avatar_url) ||
    (typeof metadata.picture === "string" && metadata.picture) ||
    "";

  return (
    <BrowserRouter>
      <div className="app-shell">
        <Sidebar isOpen={showMobileNav} onNavigate={() => setShowMobileNav(false)} access={access} />
        {showMobileNav && (
          <button
            type="button"
            className="mobile-nav-backdrop"
            aria-label="Fechar menu"
            onClick={() => setShowMobileNav(false)}
          />
        )}

        <main className="main-content">
          {systemAlert && (
            <div className="system-alert-overlay" role="alertdialog" aria-modal="true" aria-labelledby="system-alert-title">
              <section className="system-alert-dialog">
                <span className="system-alert-kicker">ALERTA DE INTEGRAÇÃO</span>
                <h2 id="system-alert-title">{systemAlert.title}</h2>
                <p>{systemAlert.message}</p>
                <div className="system-alert-actions">
                  <a href="/marketplaces">Ver integrações</a>
                  <button type="button" onClick={async () => { if (!systemAlert.id) { setSystemAlert(null); return; } const { error } = await supabase.from("user_notifications").update({ read_at: new Date().toISOString() }).eq("user_id", session.user.id).eq("notification_type", "system").eq("title", systemAlert.title).is("read_at", null); if (error) { console.error("Não foi possível marcar o alerta como lido:", error); return; } setSystemAlert(null); const { count } = await supabase.from("user_notifications").select("id", { count: "exact", head: true }).is("read_at", null); setUnreadCount(count ?? 0); }}>Entendi</button>
                </div>
              </section>
            </div>
          )}
          <header className="app-topbar">
            <button
              type="button"
              className="mobile-menu-toggle"
              aria-label="Abrir menu de navegação"
              aria-expanded={showMobileNav}
              onClick={() => setShowMobileNav((open) => !open)}
            >
              <Menu size={21} />
            </button>
            <label className="app-global-search">
              <Search size={18} aria-hidden="true" />
              <input
                type="search"
                placeholder="Buscar produtos (nome, marca, categoria...)"
                aria-label="Buscar no Ofertix"
              />
              <kbd>⌘ K</kbd>
            </label>

            <div className="app-topbar-actions">
              <div className="app-popover-anchor">
                <button
                  type="button"
                  className={`app-icon-button ${showNotifications ? "is-open" : ""}`}
                  aria-label="Notificações"
                  aria-expanded={showNotifications}
                  onClick={() => {
                    setShowNotifications((open) => !open);
                    setShowUserMenu(false);
                  }}
                >
                  <Bell size={20} />
                  {unreadCount > 0 && <span className="app-notification-dot" aria-label={unreadCount + " não lidas"} /> }
                </button>

                {showNotifications && (
                  <div className="app-popover app-notification-popover">
                    <div className="app-popover-heading">
                      <strong>Notificações</strong>
                      <button
                        type="button"
                        aria-label="Fechar notificações"
                        onClick={() => setShowNotifications(false)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    {notifications.length === 0 ? <div className="app-popover-empty">
                      <span className="app-popover-empty-icon"><Bell size={20} /></span>
                      <strong>Nenhuma notificação</strong>
                      <p>Os alertas das automações aparecerão aqui.</p>
                    </div> : <div className="app-notification-list">{notifications.map(item => <a key={item.id} className={"app-notification-item " + (!item.read_at ? "is-unread" : "")} href="/revisao-disponibilidade" onClick={() => { void supabase.from("user_notifications").update({read_at:new Date().toISOString()}).eq("id",item.id); }}><strong>{item.title}</strong><p>{item.message}</p><small>{new Date(item.created_at).toLocaleString("pt-BR")}</small></a>)}<a className="app-notification-all" href="/revisao-disponibilidade">Abrir relatório de revisão</a></div>}
                  </div>
                )}
              </div>

              <div className="app-popover-anchor">
                <button
                  type="button"
                  className={`app-user-trigger ${showUserMenu ? "is-open" : ""}`}
                  aria-expanded={showUserMenu}
                  onClick={() => {
                    setShowUserMenu((open) => !open);
                    setShowNotifications(false);
                  }}
                >
                  {avatarUrl ? (
                    <img className="app-user-avatar" src={avatarUrl} alt="" />
                  ) : (
                    <span className="app-user-avatar app-user-avatar-fallback">
                      {displayName.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="app-user-copy">
                    <strong>{displayName}</strong>
                    <small>Usuário</small>
                  </span>
                  <ChevronDown size={16} />
                </button>

                {showUserMenu && (
                  <div className="app-popover app-user-popover">
                    <div className="app-user-menu-profile">
                      {avatarUrl ? (
                        <img className="app-user-avatar" src={avatarUrl} alt="" />
                      ) : (
                        <span className="app-user-avatar app-user-avatar-fallback">
                          {displayName.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <span>
                        <strong>{displayName}</strong>
                        <small>{session.user.email || "Sessão autenticada"}</small>
                      </span>
                    </div>
                    <Link to="/perfil" className="app-user-menu-profile-link" onClick={() => setShowUserMenu(false)}>
                      <span className="app-user-menu-profile-link-icon"><UserRound size={16} /></span>
                      <span><strong>Meu perfil</strong><small>Foto e informações pessoais</small></span>
                    </Link>
                    <button
                      type="button"
                      className="app-user-menu-logout"
                      onClick={async () => {
                        await supabase.auth.signOut();
                        setShowUserMenu(false);
                      }}
                    >
                      Sair da conta
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>

          <div className="app-page-content">
            <Routes>
              <Route path="/perfil" element={<Perfil />} />
              <Route path="/" element={canScreen(access,"dashboard")?<Dashboard/>:<Navigate to={canScreen(access,"origin_classification")?"/classificacao-origem":"/acesso-restrito"} replace/>} />
              <Route path="/produtos" element={canScreen(access,"products")?<Produtos access={access}/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/classificacao-origem" element={canScreen(access,"origin_classification")?<ClassificacaoOrigem access={access}/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/classificacao-categorias" element={canScreen(access,"products")?<ClassificacaoCategorias/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/usuarios" element={canScreen(access,"users")?<Usuarios/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/acesso-restrito" element={<div className="page ops-page"><h1>Acesso não autorizado</h1><p>Seu usuário não possui permissão para acessar esta área. Solicite acesso ao administrador.</p></div>} />
              {/* Mantida por compatibilidade. Não aparece no menu principal. */}
              <Route path="/ofertas" element={canScreen(access,"approval")?<Ofertas />:<Navigate to="/acesso-restrito" replace/>} />
              {/* A página de marketplaces é apresentada como Integrações no menu. */}
              <Route path="/marketplaces" element={canScreen(access,"integrations")?<Marketplaces />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/regras" element={canScreen(access,"rules")?<Regras />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/links-afiliado" element={canScreen(access,"affiliate_links")?<LinksAfiliado />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/aprovacao" element={canScreen(access,"approval")?<Aprovacao />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/execucoes" element={canScreen(access,"executions")?<Execucoes />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/revisao-disponibilidade" element={(canScreen(access,"products") && canAction(access,"products.update"))?<RevisaoDisponibilidade />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/cupons" element={canScreen(access,"coupons")?<Cupons access={access}/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/publicacoes" element={canScreen(access,"publications")?<Publicacoes />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/canais" element={canScreen(access,"channels")?<Canais />:<Navigate to="/acesso-restrito" replace/>} />
              {/* Mantida por compatibilidade. */}
              <Route path="/whatsapp" element={canScreen(access,"channels")?<WhatsApp />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/cliques" element={canScreen(access,"clicks")?<Cliques />:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/configuracoes" element={canScreen(access,"settings")?<Configuracoes />:<Navigate to="/acesso-restrito" replace/>} />
            </Routes>
          </div>
        </main>
      </div>
    </BrowserRouter>
  );
}

export default App;
