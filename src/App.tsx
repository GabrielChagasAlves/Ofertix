import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { BrowserRouter, Routes, Route, Link } from "react-router-dom";
import {
  ChevronDown,
  Menu,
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
import { Execucoes } from "./pages/Execucoes";
import { Aprovacao } from "./pages/Aprovacao";
import { ClassificacaoOrigem } from "./pages/ClassificacaoOrigem";
import { ClassificacaoCategorias } from "./pages/ClassificacaoCategorias";
import { Usuarios } from "./pages/Usuarios";
import { RevisaoDisponibilidade } from "./pages/RevisaoDisponibilidade";
import { Perfil } from "./pages/Perfil";
import { TabsPage } from "./components/TabsPage";
import { GlobalSearch } from "./components/GlobalSearch";
import { NotificationsMenu } from "./components/NotificationsMenu";
import { applyStoredBrand, useBrand } from "./lib/brand";
import { legacyRedirects, sections } from "./lib/nav";
import { defaultAccess, canScreen, type AccessData } from "./lib/access";
import { Navigate } from "react-router-dom";

function App() {
  const brand = useBrand();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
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
    if (!session) return;
    void supabase.rpc("get_app_settings").then(({ data }) => { if (data) applyStoredBrand(data as Record<string, string | null>); });
  }, [session]);
  useEffect(() => {
    if (!session) return;
    let active = true;
    void (async () => {
      const { data: latest } = await supabase.from("user_notifications").select("id,title,message").eq("notification_type", "system").is("read_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (active && latest) setSystemAlert({ id: latest.id, title: latest.title, message: latest.message });
    })();
    return () => { active = false; };
  }, [session]);

  useEffect(() => {
    if (!session?.user.id) return;
    const channel = supabase.channel("ofertix-system-alerts-" + session.user.id)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "user_notifications", filter: "user_id=eq." + session.user.id }, (payload) => {
        const notification = payload.new as { notification_type?: string; title?: string; message?: string | null };
        if (notification.notification_type === "system") {
          setSystemAlert({ id: String((payload.new as { id?: string }).id || ""), title: notification.title || "Alerta de integração", message: notification.message || "Uma integração precisa de atenção." });
        }
      }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [session?.user.id]);

  if (loading) {
    return (
      <div className="app-loading">
        <div className="loading-spinner" />
        <p>Carregando {brand.name}...</p>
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
                  <a href="/automacao?tab=integracoes">Ver integrações</a>
                  <button type="button" onClick={async () => { if (!systemAlert.id) { setSystemAlert(null); return; } const { error } = await supabase.from("user_notifications").update({ read_at: new Date().toISOString() }).eq("user_id", session.user.id).eq("notification_type", "system").eq("title", systemAlert.title).is("read_at", null); if (error) { console.error("Não foi possível marcar o alerta como lido:", error); return; } setSystemAlert(null);  }}>Entendi</button>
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
            <GlobalSearch />

            <div className="app-topbar-actions">
              <NotificationsMenu userId={session.user.id} />

              <div className="app-popover-anchor">
                <button
                  type="button"
                  className={`app-user-trigger ${showUserMenu ? "is-open" : ""}`}
                  aria-expanded={showUserMenu}
                  onClick={() => {
                    setShowUserMenu((open) => !open);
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
              <Route path="/" element={canScreen(access,"dashboard")?<Dashboard/>:<Navigate to={canScreen(access,"origin_classification")?"/produtos?tab=origem":"/acesso-restrito"} replace/>} />
              <Route path="/produtos" element={<TabsPage section={sections[1]} access={access} panels={{ produtos: <Produtos access={access}/>, categorias: <ClassificacaoCategorias/>, origem: <ClassificacaoOrigem access={access}/>, disponibilidade: <RevisaoDisponibilidade/> }} />} />
              <Route path="/ofertas" element={<TabsPage section={sections[2]} access={access} panels={{ aprovacao: <Aprovacao/>, todas: <Ofertas/> }} />} />
              <Route path="/cupons" element={canScreen(access,"coupons")?<Cupons access={access}/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/publicacoes" element={<TabsPage section={sections[4]} access={access} panels={{ fila: <Publicacoes/>, cliques: <Cliques/> }} />} />
              <Route path="/canais" element={<TabsPage section={sections[5]} access={access} panels={{ canais: <Canais/>, whatsapp: <WhatsApp/> }} />} />
              <Route path="/automacao" element={<TabsPage section={sections[6]} access={access} panels={{ execucoes: <Execucoes/>, regras: <Regras/>, integracoes: <Marketplaces/> }} />} />
              <Route path="/usuarios" element={canScreen(access,"users")?<Usuarios/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/configuracoes" element={canScreen(access,"settings")?<Configuracoes/>:<Navigate to="/acesso-restrito" replace/>} />
              <Route path="/acesso-restrito" element={<div className="page ops-page"><h1>Acesso não autorizado</h1><p>Seu usuário não possui permissão para acessar esta área. Solicite acesso ao administrador.</p></div>} />
              {Object.entries(legacyRedirects).map(([from, to]) => <Route key={from} path={from} element={<Navigate to={to} replace/>} />)}
            </Routes>
          </div>
        </main>
      </div>
    </BrowserRouter>
  );
}

export default App;
