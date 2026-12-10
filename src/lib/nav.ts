import type { AccessData } from "./access";
import { canAction, canScreen } from "./access";

export type NavTab = { key: string; label: string; screen: string; action?: string };
export type NavSection = { path: string; label: string; icon: string; tabs: NavTab[]; screen?: string };

/** Menu único do sistema. Itens com várias abas juntam telas que antes eram separadas. */
export const sections: NavSection[] = [
  { path: "/", label: "Dashboard", icon: "Gauge", screen: "dashboard", tabs: [] },
  { path: "/produtos", label: "Catálogo", icon: "Boxes", tabs: [
    { key: "produtos", label: "Produtos", screen: "products" },
    { key: "categorias", label: "Categorias", screen: "products" },
    { key: "origem", label: "Origem", screen: "origin_classification" },
    { key: "disponibilidade", label: "Disponibilidade", screen: "products", action: "products.update" },
  ] },
  { path: "/ofertas", label: "Ofertas", icon: "ClipboardCheck", tabs: [
    { key: "aprovacao", label: "Aprovação", screen: "approval" },
    { key: "todas", label: "Todas as ofertas", screen: "approval" },
  ] },
  { path: "/cupons", label: "Cupons", icon: "Ticket", screen: "coupons", tabs: [] },
  { path: "/publicacoes", label: "Publicações", icon: "Megaphone", tabs: [
    { key: "fila", label: "Fila e histórico", screen: "publications" },
    { key: "cliques", label: "Cliques", screen: "clicks" },
  ] },
  { path: "/canais", label: "Canais", icon: "Globe2", tabs: [
    { key: "canais", label: "Telegram e grupos", screen: "channels" },
    { key: "whatsapp", label: "WhatsApp", screen: "channels" },
  ] },
  { path: "/automacao", label: "Automação", icon: "PlayCircle", tabs: [
    { key: "execucoes", label: "Execuções", screen: "executions" },
    { key: "regras", label: "Regras", screen: "rules" },
    { key: "integracoes", label: "Integrações", screen: "integrations" },
  ] },
];

export const visibleTabs = (s: NavSection, a: AccessData) =>
  s.tabs.filter((t) => canScreen(a, t.screen) && (!t.action || canAction(a, t.action)));
export const sectionVisible = (s: NavSection, a: AccessData) =>
  s.tabs.length ? visibleTabs(s, a).length > 0 : canScreen(a, s.screen || "");

/** Endereços antigos continuam funcionando e levam para a aba nova. */
export const legacyRedirects: Record<string, string> = {
  "/classificacao-categorias": "/produtos?tab=categorias",
  "/classificacao-origem": "/produtos?tab=origem",
  "/revisao-disponibilidade": "/produtos?tab=disponibilidade",
  "/aprovacao": "/ofertas?tab=aprovacao",
  "/cliques": "/publicacoes?tab=cliques",
  "/whatsapp": "/canais?tab=whatsapp",
  "/execucoes": "/automacao?tab=execucoes",
  "/regras": "/automacao?tab=regras",
  "/marketplaces": "/automacao?tab=integracoes",
  "/links-afiliado": "/produtos",
};
