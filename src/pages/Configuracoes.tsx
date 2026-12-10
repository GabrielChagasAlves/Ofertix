import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, RefreshCw, Settings2, ShieldCheck, Tags } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { brand } from "../lib/brand";
import { MarketplaceTag, Metric, PageIntro, StatusPill } from "../components/OperationsUI";

type Marketplace = { id: string; name: string; slug: string; active: boolean };
type Connection = { marketplace_id: string; token_expires_at: string | null };

export function Configuracoes() {
  const [marketplaces, setMarketplaces] = useState<Marketplace[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [rulesCount, setRulesCount] = useState(0);
  const [channelsCount, setChannelsCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const [marketplaceResult, connectionResult, ruleResult, channelResult] = await Promise.all([
      supabase.from("marketplaces").select("id,name,slug,active").order("name"),
      supabase.from("marketplace_connections").select("marketplace_id,token_expires_at"),
      supabase.from("offer_rules").select("id", { count: "exact", head: true }).eq("active", true),
      supabase.from("channels").select("id", { count: "exact", head: true }).eq("active", true),
    ]);
    const requestError = marketplaceResult.error || connectionResult.error || ruleResult.error || channelResult.error;
    if (requestError) setError(requestError.message);
    setMarketplaces(marketplaceResult.data ?? []); setConnections(connectionResult.data ?? []); setRulesCount(ruleResult.count ?? 0); setChannelsCount(channelResult.count ?? 0);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <div className="page ops-page">
    <PageIntro eyebrow="CONFIGURAÇÕES" title="Estrutura da operação" description={`Ritmo de publicação, aprovação automática, conexões e atalhos para manter o ${brand.name} organizado conforme novos marketplaces forem adicionados.`} actions={<button className="ops-button ops-button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> Atualizar</button>} />
    {error && <div className="ops-alert">{error}</div>}
    <section className="ops-metrics"><Metric icon={<CheckCircle2 size={19} />} value={loading ? "…" : marketplaces.filter((item) => item.active).length} label="Integrações ativas" detail="Conexões disponíveis" /><Metric icon={<Tags size={19} />} value={loading ? "…" : rulesCount} label="Regras ativas" detail="Controlam as buscas" /><Metric icon={<ShieldCheck size={19} />} value="Automático" label="Proteção de fluxo" detail="Regras antes da importação" /><Metric icon={<Settings2 size={19} />} value={loading ? "…" : channelsCount} label="Canais ativos" detail="Destinos de publicação" /></section>
    <section className="ops-settings-grid"><article className="ops-surface"><div className="ops-section-head"><div><p className="ops-eyebrow">CONEXÕES</p><h2>Marketplaces</h2></div><Link to="/automacao?tab=integracoes">Gerenciar</Link></div><div className="ops-marketplace-list">{marketplaces.map((marketplace) => { const connection = connections.find((item) => item.marketplace_id === marketplace.id); return <div className="ops-marketplace-row" key={marketplace.id}><MarketplaceTag name={marketplace.name} slug={marketplace.slug} /><StatusPill tone={marketplace.active ? "success" : "neutral"}>{marketplace.active ? "Ativo" : "Pausado"}</StatusPill><span>{connection ? "Conexão registrada" : marketplace.slug === "shopee" ? "Sincronização automática" : "Sem conexão de usuário"}</span></div>; })}</div></article><article className="ops-surface"><div className="ops-section-head"><div><p className="ops-eyebrow">ORGANIZAÇÃO</p><h2>Onde configurar cada item</h2></div></div><div className="ops-settings-links"><Link to="/automacao?tab=regras"><Tags size={17} /><span><strong>Regras e termos</strong><small>Definem o que pode entrar no catálogo.</small></span><ExternalLink size={14} /></Link><Link to="/canais"><Settings2 size={17} /><span><strong>Canais de publicação</strong><small>Escolha onde as ofertas serão distribuídas.</small></span><ExternalLink size={14} /></Link><Link to="/automacao?tab=execucoes"><ShieldCheck size={17} /><span><strong>Histórico de automações</strong><small>Acompanhe ciclos e possíveis falhas.</small></span><ExternalLink size={14} /></Link></div></article></section>
    <OpsSettings />
  </div>;
}
type Ops = {
  coupon_publish: { enabled: boolean; daily_limit_per_channel: number; min_interval_minutes: number } | null;
  coupon_auto_approve: { enabled: boolean; pool_target: number; share_low: number; share_mid: number; min_hours_left: number; min_pct: number } | null;
  daily_cycle: { daily_limit_per_category: number; auto_approve_min_discount: number; publish_window_start: string; publish_window_end: string } | null;
};

function NumberField({ label, value, onChange, step = 1 }: { label: string; value: number; onChange: (v: number) => void; step?: number }) {
  return <label>{label}<input type="number" step={step} value={Number.isFinite(value) ? value : ""} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

function OpsSettings() {
  const [ops, setOps] = useState<Ops | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("get_ops_settings");
    if (error) setMessage({ ok: false, text: error.message }); else setOps(data as Ops);
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!ops) return <section className="ops-surface"><p className="ops-eyebrow">AUTOMAÇÃO</p><p>{message ? message.text : "Carregando configurações…"}</p></section>;
  const c = ops.coupon_publish, a = ops.coupon_auto_approve, d = ops.daily_cycle;
  const patch = <K extends keyof Ops>(key: K, values: Partial<NonNullable<Ops[K]>>) => setOps({ ...ops, [key]: { ...(ops[key] as object), ...values } as Ops[K] });
  const save = async () => {
    setSaving(true); setMessage(null);
    const { error } = await supabase.rpc("save_ops_settings", { p_values: ops });
    setSaving(false);
    if (error) setMessage({ ok: false, text: error.message }); else { setMessage({ ok: true, text: "Configurações salvas." }); void load(); }
  };

  return <section className="ops-settings-grid ops-fade-in">
    {c && <article className="ops-surface"><div className="ops-section-head"><div><p className="ops-eyebrow">CUPONS</p><h2>Envio aos grupos</h2></div></div>
      <div className="ops-form-grid">
        <label className="ops-form-toggle"><input type="checkbox" checked={c.enabled} onChange={(event) => patch("coupon_publish", { enabled: event.target.checked })} /> Envio de cupons ativo</label>
        <NumberField label="Máximo por grupo por dia" value={c.daily_limit_per_channel} onChange={(v) => patch("coupon_publish", { daily_limit_per_channel: v })} />
        <NumberField label="Intervalo mínimo entre envios (min)" value={c.min_interval_minutes} onChange={(v) => patch("coupon_publish", { min_interval_minutes: v })} />
      </div></article>}
    {a && <article className="ops-surface"><div className="ops-section-head"><div><p className="ops-eyebrow">CUPONS</p><h2>Aprovação automática</h2></div></div>
      <div className="ops-form-grid">
        <label className="ops-form-toggle"><input type="checkbox" checked={a.enabled} onChange={(event) => patch("coupon_auto_approve", { enabled: event.target.checked })} /> Aprovar automaticamente</label>
        <NumberField label="Cupons na fila" value={a.pool_target} onChange={(v) => patch("coupon_auto_approve", { pool_target: v })} />
        <NumberField label="Parte de compra baixa (0–1)" step={0.05} value={a.share_low} onChange={(v) => patch("coupon_auto_approve", { share_low: v })} />
        <NumberField label="Parte de compra média (0–1)" step={0.05} value={a.share_mid} onChange={(v) => patch("coupon_auto_approve", { share_mid: v })} />
        <NumberField label="Mínimo de horas até vencer" value={a.min_hours_left} onChange={(v) => patch("coupon_auto_approve", { min_hours_left: v })} />
        <NumberField label="Desconto mínimo (%)" value={a.min_pct} onChange={(v) => patch("coupon_auto_approve", { min_pct: v })} />
      </div></article>}
    {d && <article className="ops-surface"><div className="ops-section-head"><div><p className="ops-eyebrow">OFERTAS</p><h2>Ciclo diário</h2></div></div>
      <div className="ops-form-grid">
        <NumberField label="Limite diário por categoria" value={d.daily_limit_per_category} onChange={(v) => patch("daily_cycle", { daily_limit_per_category: v })} />
        <NumberField label="Desconto mínimo para aprovar (%)" value={d.auto_approve_min_discount} onChange={(v) => patch("daily_cycle", { auto_approve_min_discount: v })} />
        <label>Início da janela<input type="time" value={d.publish_window_start} onChange={(event) => patch("daily_cycle", { publish_window_start: event.target.value })} /></label>
        <label>Fim da janela<input type="time" value={d.publish_window_end} onChange={(event) => patch("daily_cycle", { publish_window_end: event.target.value })} /></label>
      </div></article>}
    <article className="ops-surface"><div className="ops-section-head"><div><p className="ops-eyebrow">MARCA</p><h2>Identidade do sistema</h2></div></div>
      <div className="ops-settings-links">
        <div className="ops-marketplace-row"><strong>{brand.name}</strong><span>{brand.tagline}</span></div>
        <p style={{ fontSize: 12, opacity: .75, margin: 0 }}>Nome, slogan, logo e cor são definidos no deploy pelas variáveis VITE_APP_NAME, VITE_APP_TAGLINE, VITE_APP_LOGO e VITE_APP_ACCENT. Veja docs/white-label.md.</p>
      </div></article>
    <div className="ops-form-actions" style={{ gridColumn: "1 / -1" }}>
      {message && <span className={message.ok ? "ops-published-badge" : "ops-alert"}>{message.text}</span>}
      <button className="ops-button ops-button-primary" onClick={() => void save()} disabled={saving}>{saving ? "Salvando…" : "Salvar configurações"}</button>
    </div>
  </section>;
}
