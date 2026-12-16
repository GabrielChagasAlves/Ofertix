import { Boxes, ChevronRight, ClipboardCheck, Gauge, Globe2, LogOut, Megaphone, PlayCircle, Settings, Ticket, Users, type LucideIcon } from "lucide-react";
import { NavLink, useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { canScreen, type AccessData } from "../lib/access";
import { useBrand } from "../lib/brand";
import { sectionVisible, sections } from "../lib/nav";

const icons: Record<string, LucideIcon> = { Gauge, Boxes, ClipboardCheck, Ticket, Megaphone, Globe2, PlayCircle };
type SidebarProps = { isOpen?: boolean; onNavigate?: () => void; access: AccessData };
const cls = ({ isActive }: { isActive: boolean }) => (isActive ? "nav-item active" : "nav-item");

export function Sidebar({ isOpen = false, onNavigate, access }: SidebarProps) {
  const brand = useBrand();
  const navigate = useNavigate();
  const logout = async () => { await supabase.auth.signOut(); navigate("/"); };
  const Item = ({ to, label, Icon, end }: { to: string; label: string; Icon: LucideIcon; end?: boolean }) =>
    <NavLink to={to} end={end} onClick={onNavigate} className={cls}><Icon size={17} strokeWidth={1.9} /><span>{label}</span><ChevronRight size={14} strokeWidth={1.8} style={{ marginLeft: "auto", opacity: .5 }} /></NavLink>;
  return <aside className={`sidebar${isOpen ? " mobile-open" : ""}`}>
    <div className="sidebar-logo"><div className="ofertix-brand-mark" aria-label={brand.name}><img src={brand.logo} alt="" /></div><div><strong>{brand.name}</strong><span>{brand.tagline}</span></div></div>
    <nav className="sidebar-nav">
      <div className="nav-section-title">PRINCIPAL</div>
      {sections.filter((s) => sectionVisible(s, access)).map((s) => <Item key={s.path} to={s.path} label={s.label} Icon={icons[s.icon]} end={s.path === "/"} />)}
      {canScreen(access, "users") && <Item to="/usuarios" label="Usuários" Icon={Users} />}
    </nav>
    <div className="sidebar-bottom">
      <div className="nav-section-title">SISTEMA</div>
      {canScreen(access, "settings") && <Item to="/configuracoes" label="Configurações" Icon={Settings} />}
      <button type="button" className="sidebar-logout" onClick={logout}><LogOut size={17} strokeWidth={1.9} /><span>Sair</span></button>
      <div className="sidebar-version">{brand.name} 1.0</div>
    </div>
  </aside>;
}
