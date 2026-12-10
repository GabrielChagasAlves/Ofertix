import type { ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import type { AccessData } from "../lib/access";
import { visibleTabs, type NavSection } from "../lib/nav";
import "./TabsPage.css";

/** Página com abas: cada aba renderiza uma tela existente; só a aba ativa é montada. */
export function TabsPage({ section, access, panels }: { section: NavSection; access: AccessData; panels: Record<string, ReactNode> }) {
  const [params, setParams] = useSearchParams();
  const tabs = visibleTabs(section, access);
  if (!tabs.length) return <Navigate to="/acesso-restrito" replace />;
  const active = tabs.find((t) => t.key === params.get("tab")) ?? tabs[0];
  return <div className="tabs-page">
    {tabs.length > 1 && <div className="tabs-bar" role="tablist" aria-label={section.label}>
      {tabs.map((t) => <button key={t.key} role="tab" type="button" aria-selected={t.key === active.key} className={t.key === active.key ? "on" : ""} onClick={() => setParams({ tab: t.key }, { replace: true })}>{t.label}</button>)}
    </div>}
    <div className="tabs-panel" key={active.key}>{panels[active.key]}</div>
  </div>;
}
