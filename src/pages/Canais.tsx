import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Edit3, Globe2, MessageCircle, Pause, Play, Plus, RefreshCw, Search, Send, Save, Trash2, Zap, X } from "lucide-react";
import { supabase } from "../lib/supabase";
import { EmptyState, Metric, PageIntro } from "../components/OperationsUI";
import "./Canais.css";

type ChannelType = "facebook" | "instagram" | "tiktok" | "telegram" | "whatsapp";
type Category = { id: string; name: string };
type Channel = { id: string; name: string; type: ChannelType; category_id: string | null; identifier: string | null; active: boolean; auto_publish: boolean; source: "channels" | "whatsapp_groups" };
type ChannelForm = { name: string; type: ChannelType; category_id: string; identifier: string; active: boolean; auto_publish: boolean };
const blank: ChannelForm = { name: "", type: "telegram", category_id: "", identifier: "", active: true, auto_publish: false };
const labels: Record<ChannelType, string> = { telegram: "Telegram", whatsapp: "WhatsApp", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok" };
function Icon({ type, size = 18 }: { type: ChannelType; size?: number }) { const Component = type === "whatsapp" ? MessageCircle : type === "telegram" ? Send : Globe2; return <Component size={size} />; }
const platformOrder: ChannelType[] = ["telegram", "whatsapp", "instagram", "facebook", "tiktok"];

export function Canais() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [form, setForm] = useState<ChannelForm>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [platform, setPlatform] = useState<ChannelType | "all">("all");
  const [search, setSearch] = useState("");
  const [editingSource, setEditingSource] = useState<Channel["source"] | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const [channelResult, groupResult, categoryResult] = await Promise.all([
      supabase.from("channels").select("id,name,type,category_id,identifier,active,auto_publish").order("name"),
      supabase.from("whatsapp_groups").select("id,name,group_identifier,category_id,active").order("name"),
      supabase.from("offer_categories").select("id,name").eq("active", true).order("name"),
    ]);
    const requestError = channelResult.error || groupResult.error || categoryResult.error;
    if (requestError) setError(requestError.message);
    // Grupos de WhatsApp ficam em tabela própria; aqui são exibidos junto dos demais canais.
    const regular = (channelResult.data ?? []).map((row) => ({ ...row, source: "channels" }) as Channel);
    const groups = (groupResult.data ?? []).map((row): Channel => ({ id: row.id, name: row.name, type: "whatsapp", category_id: row.category_id, identifier: row.group_identifier, active: row.active, auto_publish: false, source: "whatsapp_groups" }));
    setChannels([...regular, ...groups]); setCategories(categoryResult.data ?? []); setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const categoryById = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories]);
  const reset = () => { setForm(blank); setEditing(null); setEditingSource(null); setShowForm(false); };
  const edit = (channel: Channel) => { setEditing(channel.id); setEditingSource(channel.source); setForm({ name: channel.name, type: channel.type, category_id: channel.category_id ?? "", identifier: channel.identifier ?? "", active: channel.active, auto_publish: channel.auto_publish }); setShowForm(true); };
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!form.name.trim()) { setError("Informe o nome do canal."); return; }
    const source = editingSource ?? (form.type === "whatsapp" ? "whatsapp_groups" : "channels");
    if (source === "whatsapp_groups" && !form.category_id) { setError("Selecione uma categoria para o grupo de WhatsApp."); return; }
    setSaving(true); setError("");
    const common = { name: form.name.trim(), category_id: form.category_id || null, active: form.active };
    const payload = source === "whatsapp_groups"
      ? { ...common, group_identifier: form.identifier.trim() || null }
      : { ...common, type: form.type, identifier: form.identifier.trim() || null, auto_publish: form.auto_publish };
    const request = editing ? supabase.from(source).update(payload as never).eq("id", editing) : supabase.from(source).insert(payload as never);
    const { error: requestError } = await request;
    if (requestError) setError(requestError.message); else { reset(); await load(); }
    setSaving(false);
  };
  const toggle = async (channel: Channel, field: "active" | "auto_publish") => { const { error: requestError } = await supabase.from(channel.source).update({ [field]: !channel[field] }).eq("id", channel.id); if (requestError) setError(requestError.message); else await load(); };
  const remove = async (channel: Channel) => { if (!window.confirm("Remover o canal " + channel.name + "?")) return; const { error: requestError } = await supabase.from(channel.source).delete().eq("id", channel.id); if (requestError) setError(requestError.message); else await load(); };

  const term = search.trim().toLocaleLowerCase("pt-BR");
  const categoryName = (channel: Channel) => channel.category_id ? categoryById.get(channel.category_id) ?? "Categoria removida" : "Todas as categorias";
  const visible = channels.filter((channel) => (platform === "all" || channel.type === platform) && [channel.name, channel.identifier ?? "", categoryName(channel)].join(" ").toLocaleLowerCase("pt-BR").includes(term));
  // Telegram e WhatsApp aparecem sempre; as demais plataformas só quando têm canal.
  const tabs = platformOrder.filter((type) => type === "telegram" || type === "whatsapp" || channels.some((channel) => channel.type === type));
  const openNew = (type: ChannelType) => { reset(); setForm({ ...blank, type }); setShowForm(true); };
  const isGroup = editingSource ? editingSource === "whatsapp_groups" : form.type === "whatsapp";
  // Um registro não muda de tabela na edição.
  const typeOptions = platformOrder.filter((type) => !editingSource || (editingSource === "whatsapp_groups") === (type === "whatsapp"));

  const card = (channel: Channel) => <article className={"channel-card" + (channel.active ? "" : " is-paused")} key={channel.source + channel.id}>
    <header><span className="channel-avatar"><Icon type={channel.type} /></span><div><h3 title={channel.name}>{channel.name}</h3><p title={channel.identifier ?? undefined}>{channel.identifier || "Sem identificador"}</p></div><span className="channel-status">{channel.active ? "Ativo" : "Pausado"}</span></header>
    <div className="channel-tags"><span>{categoryName(channel)}</span>{channel.source === "channels" && <span>{channel.auto_publish ? "Automático" : "Manual"}</span>}</div>
    <footer>
      <button onClick={() => void toggle(channel, "active")}>{channel.active ? <Pause size={14} /> : <Play size={14} />}{channel.active ? "Pausar" : "Ativar"}</button>
      {channel.source === "channels" && <button onClick={() => void toggle(channel, "auto_publish")} aria-pressed={channel.auto_publish}><Zap size={14} />{channel.auto_publish ? "Tornar manual" : "Automatizar"}</button>}
      <button className="channel-icon-button" onClick={() => edit(channel)} aria-label={"Editar " + channel.name} title="Editar"><Edit3 size={14} /></button>
      <button className="channel-icon-button is-danger" onClick={() => void remove(channel)} aria-label={"Remover " + channel.name} title="Remover"><Trash2 size={14} /></button>
    </footer>
  </article>;

  return <div className="page ops-page">
    <PageIntro eyebrow="DISTRIBUIÇÃO" title="Canais de publicação" description="Configure os destinos da operação e escolha quais canais podem receber ofertas automaticamente." actions={<><button className="ops-button ops-button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> Atualizar</button><button className="ops-button ops-button-primary" onClick={() => { reset(); setShowForm(true); }}><Plus size={16} /> Novo canal</button></>} />
    {error && <div className="ops-alert">{error}</div>}
    <section className="ops-metrics"><Metric icon={<Globe2 size={19} />} value={loading ? "…" : channels.length} label="Canais configurados" detail="Destinos cadastrados" /><Metric icon={<Play size={19} />} value={loading ? "…" : channels.filter((channel) => channel.active).length} label="Canais ativos" detail="Disponíveis para publicação" /><Metric icon={<Send size={19} />} value={loading ? "…" : channels.filter((channel) => channel.type === "telegram").length} label="Telegram" detail="Canais cadastrados" /><Metric icon={<MessageCircle size={19} />} value={loading ? "…" : channels.filter((channel) => channel.type === "whatsapp").length} label="WhatsApp" detail="Grupos cadastrados" /></section>
    {showForm && <section className="ops-surface ops-channel-form"><div className="ops-section-head"><div><p className="ops-eyebrow">{editing ? "EDIÇÃO" : "NOVO DESTINO"}</p><h2>{editing ? "Editar canal" : "Cadastrar canal"}</h2></div><button className="ops-icon-action" onClick={reset} aria-label="Fechar formulário"><X size={16} /></button></div><form onSubmit={save} className="ops-form-grid"><label>Nome do canal<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Ex.: Ofertix no Telegram" /></label><label>Tipo<select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value as ChannelType })}>{typeOptions.map((value) => <option key={value} value={value}>{labels[value]}</option>)}</select></label><label>Identificador<input value={form.identifier} onChange={(event) => setForm({ ...form, identifier: event.target.value })} placeholder={isGroup ? "ID do grupo (termina em @g.us)" : "@canal ou identificador"} /></label><label>Categoria<select value={form.category_id} onChange={(event) => setForm({ ...form, category_id: event.target.value })}><option value="">{isGroup ? "Selecione uma categoria" : "Todas as categorias"}</option>{categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select></label><label className="ops-form-toggle"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} /> Canal ativo</label>{!isGroup && <label className="ops-form-toggle"><input type="checkbox" checked={form.auto_publish} onChange={(event) => setForm({ ...form, auto_publish: event.target.checked })} /> Publicação automática</label>}<div className="ops-form-actions"><button type="button" className="ops-button ops-button-secondary" onClick={reset}>Cancelar</button><button type="submit" className="ops-button ops-button-primary" disabled={saving}><Save size={16} /> {saving ? "Salvando…" : "Salvar canal"}</button></div></form></section>}
    <div className="channel-toolbar">
      <div className="channel-tabs" role="group" aria-label="Filtrar por plataforma">{(["all", ...tabs] as const).map((type) => <button key={type} className={platform === type ? "is-selected" : ""} aria-pressed={platform === type} onClick={() => setPlatform(type)}>{type === "all" ? "Todos" : labels[type]}<span>{type === "all" ? channels.length : channels.filter((channel) => channel.type === type).length}</span></button>)}</div>
      <label className="channel-search"><Search size={15} /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar canal ou categoria" aria-label="Buscar canal ou categoria" /></label>
    </div>
    {loading ? <div className="ops-surface"><p>Carregando canais…</p></div> : term && visible.length === 0 ? <EmptyState title="Nenhum canal encontrado" detail="Tente outro nome ou categoria." /> : tabs.filter((type) => platform === "all" || platform === type).map((type) => {
      const items = visible.filter((channel) => channel.type === type);
      if (term && items.length === 0) return null;
      return <section className={"channel-section platform-" + type} key={type}>
        <div className="channel-section-head"><span className="channel-avatar"><Icon type={type} size={16} /></span><h2>{labels[type]}</h2><small>{items.filter((channel) => channel.active).length} de {items.length} ativos</small><button onClick={() => openNew(type)}><Plus size={14} /> Adicionar</button></div>
        {items.length === 0 ? <EmptyState title={"Nenhum destino no " + labels[type]} detail="Use Adicionar para cadastrar o primeiro." /> : <div className="channel-grid">{items.map(card)}</div>}
      </section>;
    })}
  </div>;
}