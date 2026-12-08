import { Users, Ticket, Boxes,Cable,ChevronRight,ClipboardCheck,Gauge,Globe2,Link2,LogOut,Megaphone,MousePointerClick,PlayCircle,Settings,Tags,BrainCircuit,AlertTriangle } from "lucide-react";
import { NavLink,useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { canScreen, canAction, type AccessData } from "../lib/access";
const menuItems=[
 {label:"Dashboard",path:"/",icon:Gauge},{label:"Produtos",path:"/produtos",icon:Boxes},{label:"Classificação de categorias",path:"/classificacao-categorias",icon:BrainCircuit},
 {label:"Integrações",path:"/marketplaces",icon:Cable},{label:"Regras",path:"/regras",icon:Tags},
 {label:"Links de Afiliado",path:"/links-afiliado",icon:Link2},{label:"Aprovação",path:"/aprovacao",icon:ClipboardCheck},
 {label:"Execuções",path:"/execucoes",icon:PlayCircle},{label:"Revisão de disponibilidade",path:"/revisao-disponibilidade",icon:AlertTriangle},{label:"Publicações",path:"/publicacoes",icon:Megaphone},{label:"Cupons",path:"/cupons",icon:Ticket},
 {label:"Canais",path:"/canais",icon:Globe2},{label:"Cliques",path:"/cliques",icon:MousePointerClick}
];
type SidebarProps = { isOpen?: boolean; onNavigate?: () => void; access: AccessData };

export function Sidebar({ isOpen = false, onNavigate, access }: SidebarProps){
 const navigate=useNavigate();
 const handleLogout=async()=>{await supabase.auth.signOut();navigate("/");};
 return <aside className={`sidebar${isOpen ? " mobile-open" : ""}`}>
  <div className="sidebar-logo"><div className="ofertix-brand-mark" aria-label="Ofertix"><img src="/ofertix-mark.svg" alt="" /></div><div><strong>Ofertix</strong><span>Automação de ofertas</span></div></div>
  <nav className="sidebar-nav"><div className="nav-section-title">PRINCIPAL</div>{menuItems.filter(item=>{const keys:Record<string,string>={"/":"dashboard","/produtos":"products","/classificacao-categorias":"products","/marketplaces":"integrations","/regras":"rules","/links-afiliado":"affiliate_links","/aprovacao":"approval","/execucoes":"executions","/revisao-disponibilidade":"products","/publicacoes":"publications","/cupons":"coupons","/canais":"channels","/cliques":"clicks"};return canScreen(access,keys[item.path]||"") && (item.path!=="/revisao-disponibilidade" || canAction(access,"products.update"));}).map(item=>{const Icon=item.icon;return <NavLink key={item.path} to={item.path} end={item.path==="/"} onClick={onNavigate} className={({isActive})=>isActive?"nav-item active":"nav-item"}><Icon size={17} strokeWidth={1.9}/><span>{item.label}</span><ChevronRight size={14} strokeWidth={1.8} style={{marginLeft:"auto",opacity:.5}}/></NavLink>;})}</nav>
  {canScreen(access,"origin_classification")&&<NavLink to="/classificacao-origem" onClick={onNavigate} className={({isActive})=>isActive?"nav-item active":"nav-item"}><Globe2 size={17}/><span>Classificação de origem</span><ChevronRight size={14} style={{marginLeft:"auto",opacity:.5}}/></NavLink>}
  {canScreen(access,"users")&&<NavLink to="/usuarios" onClick={onNavigate} className={({isActive})=>isActive?"nav-item active":"nav-item"}><Users size={17}/><span>Usuários</span><ChevronRight size={14} style={{marginLeft:"auto",opacity:.5}}/></NavLink>}
  <div className="sidebar-bottom"><div className="nav-section-title">SISTEMA</div>{canScreen(access,"settings")&&<NavLink to="/configuracoes" onClick={onNavigate} className={({isActive})=>isActive?"nav-item active":"nav-item"}><Settings size={17} strokeWidth={1.9}/><span>Configurações</span><ChevronRight size={14} strokeWidth={1.8} style={{marginLeft:"auto",opacity:.5}}/></NavLink>}<button type="button" className="sidebar-logout" onClick={handleLogout}><LogOut size={17} strokeWidth={1.9}/><span>Sair</span></button><div className="sidebar-version">Ofertix 1.0</div></div>
 </aside>;
}
