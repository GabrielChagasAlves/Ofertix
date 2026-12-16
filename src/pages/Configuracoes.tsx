import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Circle, Clock3, ExternalLink, Palette, Radio, RefreshCw, Rocket, Save, Store, Trash2, Upload, Ticket, Wand2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { applyStoredBrand, brandDefaults, useBrand } from "../lib/brand";
import { MarketplaceTag, PageIntro, StatusPill } from "../components/OperationsUI";
import "./Configuracoes.css";

type Marketplace = { id: string; name: string; slug: string; active: boolean };
type Connection = { marketplace_id: string; token_expires_at: string | null };
type Channel = { id: string; name: string; type: string; active: boolean; auto_publish: boolean | null };
type Ops = {
  coupon_publish: { enabled: boolean; daily_limit_per_channel: number; min_interval_minutes: number } | null;
  coupon_auto_approve: { enabled: boolean; pool_target: number; share_low: number; share_mid: number; min_hours_left: number; min_pct: number } | null;
  daily_cycle: { daily_limit_per_category: number; auto_approve_min_discount: number; publish_window_start: string; publish_window_end: string } | null;
};
type BrandForm = { name: string; tagline: string; logo_url: string; accent: string };

const SECTIONS = [
  { id: "inicio", label: "Primeiros passos", hint: "O que falta configurar", icon: Rocket },
  { id: "marca", label: "Marca", hint: "Nome, logo e cor", icon: Palette },
  { id: "marketplaces", label: "Marketplaces", hint: "Lojas e conexões", icon: Store },
  { id: "canais", label: "Canais", hint: "Onde publicar", icon: Radio },
  { id: "cupons", label: "Cupons", hint: "Envio e aprovação", icon: Ticket },
  { id: "ciclo", label: "Ofertas do dia", hint: "Limites e horários", icon: Clock3 },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return <label className={"cf-switch" + (checked ? " on" : "")}>
    <span className="cf-switch-text"><b>{label}</b>{hint && <small>{hint}</small>}</span>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span className="cf-track"><i /></span>
  </label>;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="cf-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
function Num({ label, hint, value, onChange, step = 1, min, max, suffix }: { label: string; hint?: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
  return <Field label={label} hint={hint}><div className="cf-num"><input type="number" step={step} min={min} max={max} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(Number(e.target.value))} />{suffix && <em>{suffix}</em>}</div></Field>;
}

export function Configuracoes() {
  const brand = useBrand();
  const [params, setParams] = useSearchParams();
  const section = (SECTIONS.find((s) => s.id === params.get("s"))?.id ?? "inicio") as SectionId;
  const go = (id: SectionId) => setParams({ s: id }, { replace: true });

  const [marketplaces, setMarketplaces] = useState<Marketplace[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [rules, setRules] = useState(0);
  const [categories, setCategories] = useState(0);
  const [ops, setOps] = useState<Ops | null>(null);
  const [savedOps, setSavedOps] = useState("");
  const [brandForm, setBrandForm] = useState<BrandForm>({ name: "", tagline: "", logo_url: "", accent: "" });
  const [savedBrand, setSavedBrand] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [mk, cn, rl, ct, ch, o, b] = await Promise.all([
      supabase.from("marketplaces").select("id,name,slug,active").order("name"),
      supabase.from("marketplace_connections").select("marketplace_id,token_expires_at"),
      supabase.from("offer_rules").select("id", { count: "exact", head: true }).eq("active", true),
      supabase.from("offer_categories").select("id", { count: "exact", head: true }).eq("active", true),
      supabase.from("channels").select("id,name,type,active,auto_publish").order("name"),
      supabase.rpc("get_ops_settings"),
      supabase.rpc("get_app_settings"),
    ]);
    setMarketplaces(mk.data ?? []); setConnections(cn.data ?? []); setRules(rl.count ?? 0); setCategories(ct.count ?? 0); setChannels((ch.data ?? []) as Channel[]);
    if (o.data) { setOps(o.data as Ops); setSavedOps(JSON.stringify(o.data)); }
    const stored = (b.data ?? {}) as Record<string, string | null>;
    const form = { name: stored.name ?? "", tagline: stored.tagline ?? "", logo_url: stored.logo_url ?? "", accent: stored.accent ?? "" };
    setBrandForm(form); setSavedBrand(JSON.stringify(form));
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const opsDirty = ops !== null && JSON.stringify(ops) !== savedOps;
  const brandDirty = JSON.stringify(brandForm) !== savedBrand;

  const flash = (ok: boolean, text: string) => { setMessage({ ok, text }); window.setTimeout(() => setMessage(null), 4500); };
  const saveOps = async (keys: (keyof Ops)[]) => {
    if (!ops) return;
    setSaving(true);
    const payload = Object.fromEntries(keys.map((k) => [k, ops[k]]));
    const { error } = await supabase.rpc("save_ops_settings", { p_values: payload });
    setSaving(false);
    if (error) flash(false, error.message); else { flash(true, "Configurações salvas."); void load(); }
  };
  const uploadLogo = async (file: File) => {
    const ext: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" };
    if (!ext[file.type]) { flash(false, "Formato não suportado. Use PNG, JPG, WebP ou SVG."); return; }
    if (file.size > 1024 * 1024) { flash(false, "O arquivo passa de 1 MB."); return; }
    setUploading(true);
    const path = "logo-" + Date.now() + "." + ext[file.type];
    const { error } = await supabase.storage.from("brand").upload(path, file, { contentType: file.type, cacheControl: "31536000" });
    setUploading(false);
    if (error) { flash(false, "Não foi possível enviar: " + error.message); return; }
    setBrandForm((cur) => ({ ...cur, logo_url: supabase.storage.from("brand").getPublicUrl(path).data.publicUrl }));
    flash(true, "Logo enviada. Salve para aplicar.");
  };
  const saveBrand = async () => {
    setSaving(true);
    const { error } = await supabase.rpc("save_app_settings", { p_values: brandForm });
    setSaving(false);
    if (error) { flash(false, error.message); return; }
    applyStoredBrand(brandForm); setSavedBrand(JSON.stringify(brandForm)); flash(true, "Marca atualizada.");
  };
  const patch = <K extends keyof Ops>(key: K, values: Partial<NonNullable<Ops[K]>>) => setOps((cur) => cur ? { ...cur, [key]: { ...(cur[key] as object), ...values } as Ops[K] } : cur);

  const activeMarkets = marketplaces.filter((m) => m.active);
  const autoChannels = channels.filter((c) => c.active && c.auto_publish);
  const steps = useMemo(() => [
    { done: activeMarkets.length > 0, title: "Conectar um marketplace", detail: activeMarkets.length ? activeMarkets.length + " ativo(s)" : "Ative ao menos uma loja para importar produtos.", to: "/automacao?tab=integracoes", section: "marketplaces" as SectionId },
    { done: categories > 0 && rules > 0, title: "Criar categorias e regras", detail: rules ? rules + " regra(s) ativa(s) em " + categories + " categoria(s)" : "As regras definem o que entra no catálogo (termos, preço, desconto).", to: "/automacao?tab=regras" },
    { done: channels.some((c) => c.active), title: "Cadastrar um canal de publicação", detail: channels.filter((c) => c.active).length ? channels.filter((c) => c.active).length + " canal(is) ativo(s)" : "Telegram ou WhatsApp, onde as ofertas serão enviadas.", to: "/canais", section: "canais" as SectionId },
    { done: autoChannels.length > 0, title: "Ligar a publicação automática", detail: autoChannels.length ? autoChannels.length + " canal(is) em automático" : "Marque \"publicar automaticamente\" em pelo menos um canal.", to: "/canais" },
    { done: !!ops?.coupon_publish?.enabled || !!ops?.daily_cycle, title: "Definir o ritmo de envio", detail: "Limites por dia, intervalos e janela de horário.", to: "", section: "cupons" as SectionId },
    { done: !!(brandForm.name || brandDefaults.name !== "Ofertix"), title: "Personalizar a marca", detail: "Nome, slogan, logo e cor do seu sistema.", to: "", section: "marca" as SectionId },
  ], [activeMarkets.length, categories, rules, channels, autoChannels.length, ops, brandForm.name]);
  const doneCount = steps.filter((s) => s.done).length;

  const accentPreview = /^#[0-9a-f]{6}$/i.test(brandForm.accent) ? brandForm.accent : "#20d477";
  const shareHigh = ops?.coupon_auto_approve ? Math.max(0, Math.round((1 - ops.coupon_auto_approve.share_low - ops.coupon_auto_approve.share_mid) * 100)) : 0;
  const shareInvalid = ops?.coupon_auto_approve ? ops.coupon_auto_approve.share_low + ops.coupon_auto_approve.share_mid > 1 : false;

  const SaveBar = ({ dirty, onSave, onReset }: { dirty: boolean; onSave: () => void; onReset: () => void }) => <div className={"cf-savebar" + (dirty ? " show" : "")}>
    <span>{dirty ? "Você tem alterações não salvas." : "Tudo salvo."}</span>
    <div><button type="button" className="ops-button ops-button-secondary" disabled={!dirty || saving} onClick={onReset}>Descartar</button><button type="button" className="ops-button ops-button-primary" disabled={!dirty || saving} onClick={onSave}><Save size={15} /> {saving ? "Salvando…" : "Salvar alterações"}</button></div>
  </div>;

  return <div className="page ops-page cf-page">
    <PageIntro eyebrow="CONFIGURAÇÕES" title="Central de configurações" description={`Monte e ajuste o seu ${brand.name}: marca, lojas, canais e ritmo de publicação. Cada seção salva separadamente.`} actions={<button className="ops-button ops-button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} className={loading ? "spin" : ""} /> Atualizar</button>} />
    {message && <div className={"cf-toast " + (message.ok ? "ok" : "err")} role="status">{message.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}{message.text}</div>}

    <div className="cf-layout">
      <nav className="cf-nav" aria-label="Seções">
        {SECTIONS.map((s) => { const Icon = s.icon; return <button key={s.id} type="button" className={section === s.id ? "on" : ""} onClick={() => go(s.id)}><span className="cf-nav-icon"><Icon size={17} /></span><span><b>{s.label}</b><small>{s.hint}</small></span></button>; })}
      </nav>

      <main className="cf-main" key={section}>
        {section === "inicio" && <section className="cf-panel">
          <header className="cf-head"><div><h2>Primeiros passos</h2><p>Siga a lista para deixar a operação pronta. Os itens concluídos são detectados automaticamente.</p></div><div className="cf-progress"><strong>{doneCount}/{steps.length}</strong><div><i style={{ width: (doneCount / steps.length) * 100 + "%" }} /></div></div></header>
          <ol className="cf-steps">{steps.map((s, i) => <li key={s.title} className={s.done ? "done" : ""} style={{ animationDelay: i * 45 + "ms" }}>
            <span className="cf-step-mark">{s.done ? <CheckCircle2 size={20} /> : <Circle size={20} />}</span>
            <div><b>{s.title}</b><small>{s.detail}</small></div>
            {s.to ? <Link to={s.to} className="cf-step-go">Abrir <ExternalLink size={13} /></Link> : s.section ? <button type="button" className="cf-step-go" onClick={() => go(s.section!)}>Configurar <ChevronRight size={14} /></button> : null}
          </li>)}</ol>
        </section>}

        {section === "marca" && <section className="cf-panel">
          <header className="cf-head"><div><h2>Marca e identidade</h2><p>O nome, o slogan, a logo e a cor aparecem no menu, no título da aba e nos botões. Deixe em branco para usar o padrão.</p></div></header>
          <div className="cf-brand">
            <div className="cf-form">
              <Field label="Nome do sistema" hint="Até 40 caracteres."><input value={brandForm.name} maxLength={40} placeholder={brandDefaults.name} onChange={(e) => setBrandForm({ ...brandForm, name: e.target.value })} /></Field>
              <Field label="Slogan" hint="Aparece abaixo do nome no menu."><input value={brandForm.tagline} maxLength={60} placeholder={brandDefaults.tagline} onChange={(e) => setBrandForm({ ...brandForm, tagline: e.target.value })} /></Field>
              <Field label="Logo" hint="PNG, JPG, WebP ou SVG, até 1 MB. De preferência quadrada."><div className="cf-logo">
                <span className="cf-logo-thumb">{brandForm.logo_url ? <img src={brandForm.logo_url} alt="" /> : <Upload size={18} />}</span>
                <div className="cf-logo-actions">
                  <label className={"ops-button ops-button-secondary" + (uploading ? " is-disabled" : "")}><Upload size={15} /> {uploading ? "Enviando…" : brandForm.logo_url ? "Trocar arquivo" : "Escolher arquivo"}<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden disabled={uploading} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadLogo(f); }} /></label>
                  {brandForm.logo_url && <button type="button" className="cf-logo-remove" onClick={() => setBrandForm({ ...brandForm, logo_url: "" })}><Trash2 size={14} /> Remover</button>}
                </div></div></Field>
              <Field label="Cor de destaque" hint="Usada nos botões principais."><div className="cf-color"><input type="color" value={accentPreview} onChange={(e) => setBrandForm({ ...brandForm, accent: e.target.value })} /><input value={brandForm.accent} placeholder="#20D477" maxLength={7} onChange={(e) => setBrandForm({ ...brandForm, accent: e.target.value })} />{brandForm.accent && <button type="button" onClick={() => setBrandForm({ ...brandForm, accent: "" })}>Padrão</button>}</div></Field>
            </div>
            <aside className="cf-preview" aria-label="Pré-visualização">
              <small>PRÉ-VISUALIZAÇÃO</small>
              <div className="cf-preview-side"><span className="cf-preview-logo" style={{ borderColor: accentPreview }}><img src={brandForm.logo_url || brandDefaults.logo} alt="" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} /></span><div><b>{brandForm.name || brandDefaults.name}</b><em>{brandForm.tagline || brandDefaults.tagline}</em></div></div>
              <button type="button" className="cf-preview-btn" style={{ background: accentPreview }}>Botão principal</button>
              <p>Dica: cada cliente pode ter a própria marca sem novo deploy.</p>
            </aside>
          </div>
          <SaveBar dirty={brandDirty} onSave={() => void saveBrand()} onReset={() => setBrandForm(JSON.parse(savedBrand))} />
        </section>}

        {section === "marketplaces" && <section className="cf-panel">
          <header className="cf-head"><div><h2>Marketplaces</h2><p>Lojas de onde os produtos e cupons são importados.</p></div><Link to="/automacao?tab=integracoes" className="ops-button ops-button-secondary">Gerenciar integrações <ExternalLink size={14} /></Link></header>
          {marketplaces.length === 0 ? <p className="cf-empty">Nenhum marketplace cadastrado.</p> : <ul className="cf-list">{marketplaces.map((m) => { const c = connections.find((x) => x.marketplace_id === m.id); const exp = c?.token_expires_at ? new Date(c.token_expires_at) : null; const expired = exp ? exp.getTime() < Date.now() : false;
            return <li key={m.id}><MarketplaceTag slug={m.slug} name={m.name} /><div className="cf-grow"><b>{m.name}</b><small>{c ? (expired ? "Conexão expirada, reconecte" : exp ? "Conectado até " + exp.toLocaleDateString("pt-BR") : "Conexão ativa") : m.slug === "shopee" ? "Sincronização automática" : "Sem conexão de usuário"}</small></div><StatusPill tone={m.active ? "success" : "neutral"}>{m.active ? "Ativo" : "Inativo"}</StatusPill></li>; })}</ul>}
          <p className="cf-note"><Wand2 size={14} /> Novos marketplaces entram aqui conforme forem integrados.</p>
        </section>}

        {section === "canais" && <section className="cf-panel">
          <header className="cf-head"><div><h2>Canais de publicação</h2><p>Grupos e destinos que recebem ofertas e cupons.</p></div><Link to="/canais" className="ops-button ops-button-secondary">Gerenciar canais <ExternalLink size={14} /></Link></header>
          {channels.length === 0 ? <p className="cf-empty">Nenhum canal cadastrado. Crie o primeiro em Canais.</p> : <ul className="cf-list">{channels.map((c) => <li key={c.id}><span className="cf-type">{c.type}</span><div className="cf-grow"><b>{c.name}</b><small>{c.auto_publish ? "Publicação automática ligada" : "Publicação manual"}</small></div><StatusPill tone={c.active ? "success" : "neutral"}>{c.active ? "Ativo" : "Pausado"}</StatusPill></li>)}</ul>}
        </section>}

        {section === "cupons" && <section className="cf-panel">
          <header className="cf-head"><div><h2>Cupons</h2><p>Como os cupons são aprovados e enviados aos grupos.</p></div></header>
          {!ops?.coupon_publish || !ops.coupon_auto_approve ? <p className="cf-empty">{loading ? "Carregando…" : "Configurações indisponíveis para o seu usuário."}</p> : <>
            <div className="cf-block"><h3>Envio aos grupos</h3>
              <Switch checked={ops.coupon_publish.enabled} onChange={(v) => patch("coupon_publish", { enabled: v })} label="Envio de cupons ativo" hint="Desligue para pausar todos os carrosséis." />
              <div className="cf-grid"><Num label="Máximo por grupo por dia" hint="Carrosséis enviados a cada grupo." min={1} max={100} value={ops.coupon_publish.daily_limit_per_channel} onChange={(v) => patch("coupon_publish", { daily_limit_per_channel: v })} />
                <Num label="Intervalo mínimo entre envios" hint="Mínimo de 15 minutos." min={15} max={1440} suffix="min" value={ops.coupon_publish.min_interval_minutes} onChange={(v) => patch("coupon_publish", { min_interval_minutes: v })} /></div></div>
            <div className="cf-block"><h3>Aprovação automática</h3>
              <Switch checked={ops.coupon_auto_approve.enabled} onChange={(v) => patch("coupon_auto_approve", { enabled: v })} label="Aprovar cupons automaticamente" hint="Mantém a fila abastecida com um mix de descontos altos e baixos." />
              <div className="cf-grid"><Num label="Cupons na fila" hint="Quantos cupons aprovados aguardam envio." min={2} max={60} value={ops.coupon_auto_approve.pool_target} onChange={(v) => patch("coupon_auto_approve", { pool_target: v })} />
                <Num label="Desconto mínimo" min={0} max={90} suffix="%" value={ops.coupon_auto_approve.min_pct} onChange={(v) => patch("coupon_auto_approve", { min_pct: v })} />
                <Num label="Validade mínima restante" min={0} max={168} suffix="h" value={ops.coupon_auto_approve.min_hours_left} onChange={(v) => patch("coupon_auto_approve", { min_hours_left: v })} /></div>
              <div className="cf-mix"><b>Mix por valor da compra mínima</b>
                <div className="cf-mixbar"><i style={{ flex: Math.max(0, ops.coupon_auto_approve.share_low), background: "#34d399" }} /><i style={{ flex: Math.max(0, ops.coupon_auto_approve.share_mid), background: "#22d3ee" }} /><i style={{ flex: Math.max(0.0001, 1 - ops.coupon_auto_approve.share_low - ops.coupon_auto_approve.share_mid), background: "#a78bfa" }} /></div>
                <div className="cf-grid"><Num label="Compras baixas (até R$ 100)" hint="Fração de 0 a 1. Ex.: 0,5 = 50%." step={0.05} min={0} max={1} value={ops.coupon_auto_approve.share_low} onChange={(v) => patch("coupon_auto_approve", { share_low: v })} />
                  <Num label="Compras médias (até R$ 300)" hint="Fração de 0 a 1." step={0.05} min={0} max={1} value={ops.coupon_auto_approve.share_mid} onChange={(v) => patch("coupon_auto_approve", { share_mid: v })} />
                  <Field label="Compras altas (acima de R$ 300)" hint="Calculado: o que sobra."><div className="cf-num ro"><input readOnly value={shareHigh + "%"} /></div></Field></div>
                {shareInvalid && <p className="cf-warn"><AlertTriangle size={14} /> A soma de baixas e médias passa de 100%.</p>}</div></div>
            <SaveBar dirty={opsDirty && !shareInvalid} onSave={() => void saveOps(["coupon_publish", "coupon_auto_approve"])} onReset={() => setOps(JSON.parse(savedOps))} />
          </>}
        </section>}

        {section === "ciclo" && <section className="cf-panel">
          <header className="cf-head"><div><h2>Ofertas do dia</h2><p>Limites e janela de horário do ciclo diário de ofertas.</p></div></header>
          {!ops?.daily_cycle ? <p className="cf-empty">{loading ? "Carregando…" : "Configurações indisponíveis para o seu usuário."}</p> : <>
            <div className="cf-block"><h3>Seleção</h3><div className="cf-grid">
              <Num label="Limite diário por categoria" hint="Ofertas aprovadas por categoria a cada dia." min={1} max={500} value={ops.daily_cycle.daily_limit_per_category} onChange={(v) => patch("daily_cycle", { daily_limit_per_category: v })} />
              <Num label="Desconto mínimo para aprovar" min={0} max={90} suffix="%" value={ops.daily_cycle.auto_approve_min_discount} onChange={(v) => patch("daily_cycle", { auto_approve_min_discount: v })} /></div></div>
            <div className="cf-block"><h3>Janela de publicação</h3><div className="cf-grid">
              <Field label="Início" hint="Horário de Brasília."><input type="time" value={ops.daily_cycle.publish_window_start} onChange={(e) => patch("daily_cycle", { publish_window_start: e.target.value })} /></Field>
              <Field label="Fim"><input type="time" value={ops.daily_cycle.publish_window_end} onChange={(e) => patch("daily_cycle", { publish_window_end: e.target.value })} /></Field></div></div>
            <SaveBar dirty={opsDirty} onSave={() => void saveOps(["daily_cycle"])} onReset={() => setOps(JSON.parse(savedOps))} />
          </>}
        </section>}
      </main>
    </div>
  </div>;
}
