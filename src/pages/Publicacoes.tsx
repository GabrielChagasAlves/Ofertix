import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Clock3, ExternalLink, Package, RefreshCw, Search, Send, Ticket } from "lucide-react";
import { supabase } from "../lib/supabase";
import { EmptyState, formatCurrency, PageIntro } from "../components/OperationsUI";
import "./Publicacoes.css";

type OfferPub = { id: string; offer_id: string; channel_id: string; status: string; attempts: number; published_at: string | null; error_message: string | null; created_at: string };
type CouponPub = { id: string; coupon_id: string; channel_id: string; status: string; external_post_id: string | null; published_at: string | null; error_message: string | null; created_at: string };
type Offer = { id: string; title: string | null; product_id: string; status: string };
type Product = { id: string; title: string; image_url: string | null; price: number | null; product_url: string | null };
type Coupon = { id: string; coupon_code: string; discount_type: string; discount_value: number; marketplace: string };
type Channel = { id: string; name: string; type: string };

type Entry = {
  key: string; kind: "offer" | "coupons"; channelId: string; status: string; at: string; error: string | null;
  attempts: number; title: string; image: string | null; price: number | null; url: string | null; coupons: Coupon[];
};

const TZ = "America/Sao_Paulo";
const statusLabel = (s: string) => ({ pending: "Na fila", publishing: "Publicando", published: "Publicada", failed: "Falhou", cancelled: "Cancelada" } as Record<string, string>)[s] ?? s;
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
function dayTitle(key: string) {
  const today = dayKey(new Date().toISOString());
  const yesterday = dayKey(new Date(Date.now() - 86400000).toISOString());
  const pretty = new Date(key + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  return key === today ? "Hoje · " + pretty : key === yesterday ? "Ontem · " + pretty : pretty;
}
const chunk = <T,>(list: T[], size = 80) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));
const discountText = (c: Coupon) => c.discount_type === "percentage" ? Number(c.discount_value).toLocaleString("pt-BR") + "% OFF" : formatCurrency(Number(c.discount_value)) + " OFF";

export function Publicacoes() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [kind, setKind] = useState("all");
  const [channel, setChannel] = useState("all");
  const [period, setPeriod] = useState("7d");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const since = new Date(Date.now() - 30 * 86400000).toISOString();
      const [offerPubs, couponPubs, channelResult] = await Promise.all([
        supabase.from("channel_publications").select("id,offer_id,channel_id,status,attempts,published_at,error_message,created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(1000),
        supabase.from("coupon_publications").select("id,coupon_id,channel_id,status,external_post_id,published_at,error_message,created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(2000),
        supabase.from("channels").select("id,name,type"),
      ]);
      if (offerPubs.error) throw offerPubs.error;
      if (channelResult.error) throw channelResult.error;
      const cp = couponPubs.error ? [] : (couponPubs.data ?? []) as CouponPub[];
      const op = (offerPubs.data ?? []) as OfferPub[];

      const offerIds = [...new Set(op.map((r) => r.offer_id))];
      const offers: Offer[] = [];
      for (const ids of chunk(offerIds)) { const r = await supabase.from("offers").select("id,title,product_id,status").in("id", ids); if (r.error) throw r.error; offers.push(...(r.data ?? [])); }
      const productIds = [...new Set(offers.map((o) => o.product_id))];
      const products: Product[] = [];
      for (const ids of chunk(productIds)) { const r = await supabase.from("products").select("id,title,image_url,price,product_url").in("id", ids); if (r.error) throw r.error; products.push(...(r.data ?? [])); }
      const couponIds = [...new Set(cp.map((r) => r.coupon_id))];
      const coupons: Coupon[] = [];
      for (const ids of chunk(couponIds)) { const r = await supabase.from("coupons").select("id,coupon_code,discount_type,discount_value,marketplace").in("id", ids); if (!r.error) coupons.push(...((r.data ?? []) as Coupon[])); }

      const offerById = new Map(offers.map((o) => [o.id, o]));
      const productById = new Map(products.map((p) => [p.id, p]));
      const couponById = new Map(coupons.map((c) => [c.id, c]));

      const list: Entry[] = op.map((r) => {
        const offer = offerById.get(r.offer_id); const product = offer ? productById.get(offer.product_id) : undefined;
        return { key: "o-" + r.id, kind: "offer", channelId: r.channel_id, status: r.status, at: r.published_at ?? r.created_at, error: r.error_message, attempts: r.attempts,
          title: offer?.title || product?.title || "Oferta removida", image: product?.image_url ?? null, price: product?.price ?? null, url: product?.product_url ?? null, coupons: [] };
      });
      const groups = new Map<string, CouponPub[]>();
      for (const r of cp) { const k = r.channel_id + "|" + (r.external_post_id ?? r.id); groups.set(k, [...(groups.get(k) ?? []), r]); }
      for (const [k, rows] of groups) {
        const first = rows[0];
        list.push({ key: "c-" + k, kind: "coupons", channelId: first.channel_id, status: first.status, at: first.published_at ?? first.created_at, error: first.error_message, attempts: 1,
          title: rows.length > 1 ? "Carrossel de " + rows.length + " cupons" : "Cupom", image: null, price: null, url: null,
          coupons: rows.map((r) => couponById.get(r.coupon_id)).filter((c): c is Coupon => Boolean(c)) });
      }
      list.sort((a, b) => b.at.localeCompare(a.at));
      setEntries(list); setChannels(channelResult.data ?? []); setLoadedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível carregar as publicações.");
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 120000); return () => clearInterval(t); }, [load]);

  const channelById = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const todayKey = dayKey(new Date().toISOString());

  const perChannel = useMemo(() => channels.map((c) => {
    const mine = entries.filter((e) => e.channelId === c.id);
    const today = mine.filter((e) => e.status === "published" && dayKey(e.at) === todayKey);
    const last = mine.find((e) => e.status === "published");
    return { channel: c, offers: today.filter((e) => e.kind === "offer").length, carousels: today.filter((e) => e.kind === "coupons").length,
      failed: mine.filter((e) => e.status === "failed" && dayKey(e.at) === todayKey).length, queued: mine.filter((e) => e.status === "pending" || e.status === "publishing").length, last: last?.at ?? null };
  }).filter((c) => c.offers + c.carousels + c.failed + c.queued > 0 || c.last), [channels, entries, todayKey]);

  const cutoff = period === "today" ? todayKey : period === "7d" ? dayKey(new Date(Date.now() - 6 * 86400000).toISOString()) : period === "30d" ? "0000" : "0000";
  const visible = useMemo(() => entries.filter((e) => {
    if (dayKey(e.at) < cutoff) return false;
    if (status !== "all" && e.status !== status) return false;
    if (kind !== "all" && e.kind !== kind) return false;
    if (channel !== "all" && e.channelId !== channel) return false;
    const term = search.trim().toLowerCase();
    if (!term) return true;
    return [e.title, channelById.get(e.channelId)?.name, ...e.coupons.map((c) => c.coupon_code)].filter(Boolean).join(" ").toLowerCase().includes(term);
  }), [entries, cutoff, status, kind, channel, search, channelById]);

  const grouped = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const e of visible) { const k = dayKey(e.at); map.set(k, [...(map.get(k) ?? []), e]); }
    return [...map.entries()];
  }, [visible]);

  const todayPublished = entries.filter((e) => e.status === "published" && dayKey(e.at) === todayKey);
  const weekPublished = entries.filter((e) => e.status === "published" && dayKey(e.at) >= dayKey(new Date(Date.now() - 6 * 86400000).toISOString()));
  const failed = entries.filter((e) => e.status === "failed" && dayKey(e.at) >= dayKey(new Date(Date.now() - 6 * 86400000).toISOString()));
  const queued = entries.filter((e) => e.status === "pending" || e.status === "publishing");
  const hours = Array.from({ length: 24 }, (_, h) => todayPublished.filter((e) => Number(new Date(e.at).toLocaleString("pt-BR", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" })) === h).length);
  const hourMax = Math.max(1, ...hours);

  return <div className="page ops-page pb-page">
    <PageIntro eyebrow="DISTRIBUIÇÃO" title="Publicações" description="Tudo o que foi enviado aos canais: ofertas e carrosséis de cupons, com falhas e fila em destaque." actions={<><span className="pb-updated">{loadedAt ? "Atualizado " + timeOf(loadedAt.toISOString()) : ""}</span><button className="ops-button ops-button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} className={loading ? "spin" : ""} /> Atualizar</button></>} />
    {error && <div className="ops-alert">{error}</div>}

    <section className="pb-kpis">
      <article className="pb-kpi green"><span><Send size={18} /></span><div><small>Enviadas hoje</small><strong>{loading ? "…" : todayPublished.length}</strong><em>{todayPublished.filter((e) => e.kind === "offer").length} ofertas · {todayPublished.filter((e) => e.kind === "coupons").length} carrosséis</em></div></article>
      <article className="pb-kpi cyan"><span><CheckCircle2 size={18} /></span><div><small>Últimos 7 dias</small><strong>{loading ? "…" : weekPublished.length}</strong><em>publicações entregues</em></div></article>
      <article className={"pb-kpi amber" + (queued.length ? " live" : "")}><span><Clock3 size={18} /></span><div><small>Na fila</small><strong>{loading ? "…" : queued.length}</strong><em>aguardando processamento</em></div></article>
      <article className={"pb-kpi red" + (failed.length ? " alert" : "")}><span><AlertTriangle size={18} /></span><div><small>Falhas (7 dias)</small><strong>{loading ? "…" : failed.length}</strong><em>{failed.length ? "precisam de revisão" : "tudo certo"}</em></div></article>
    </section>

    <section className="pb-overview">
      <div className="pb-card">
        <div className="pb-card-head"><h2>Canais hoje</h2><span>envios por grupo</span></div>
        {perChannel.length === 0 ? <p className="pb-muted">Nenhum envio registrado ainda.</p> : <ul className="pb-channels">{perChannel.map((c) => <li key={c.channel.id} className={channel === c.channel.id ? "on" : ""}>
          <button type="button" onClick={() => setChannel(channel === c.channel.id ? "all" : c.channel.id)}>
            <span className="pb-ch-name">{c.channel.name}</span>
            <span className="pb-ch-stats"><b>{c.offers}</b> ofertas · <b>{c.carousels}</b> carrosséis{c.queued > 0 && <i className="q">{c.queued} na fila</i>}{c.failed > 0 && <i className="f">{c.failed} falhas</i>}</span>
            <span className="pb-ch-last">{c.last ? "último envio " + timeOf(c.last) : "sem envios"}</span>
          </button></li>)}</ul>}
      </div>
      <div className="pb-card">
        <div className="pb-card-head"><h2>Ritmo de hoje</h2><span>por hora (Brasília)</span></div>
        <div className="pb-hours" role="img" aria-label="Publicações por hora hoje">{hours.map((n, h) => <div key={h} title={h + "h: " + n}><i style={{ height: (n / hourMax) * 100 + "%", animationDelay: h * 20 + "ms" }} className={n ? "has" : ""} /><small>{h % 3 === 0 ? h : ""}</small></div>)}</div>
      </div>
    </section>

    <section className="pb-card pb-feed">
      <div className="pb-filters">
        <label className="pb-search"><Search size={16} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar produto, código do cupom ou canal" /></label>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Tipo"><option value="all">Ofertas e cupons</option><option value="offer">Só ofertas</option><option value="coupons">Só cupons</option></select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="all">Todos os status</option><option value="published">Publicadas</option><option value="pending">Na fila</option><option value="failed">Falhas</option><option value="cancelled">Canceladas</option></select>
        <select value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Canal"><option value="all">Todos os canais</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Período"><option value="today">Hoje</option><option value="7d">7 dias</option><option value="30d">30 dias</option></select>
      </div>

      {loading && entries.length === 0 ? <div className="pb-skeletons"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div>
        : visible.length === 0 ? <EmptyState title="Nenhuma publicação encontrada" detail="Ajuste os filtros ou aguarde o próximo ciclo de envio." />
        : grouped.map(([day, items]) => <div className="pb-day" key={day}>
          <h3>{dayTitle(day)}<span>{items.length}</span></h3>
          <ul className="pb-list">{items.map((e, i) => {
            const isCoupons = e.kind === "coupons"; const expanded = open[e.key] === true;
            return <li key={e.key} className={"pb-item " + e.status} style={{ animationDelay: Math.min(i, 12) * 25 + "ms" }}>
              <div className="pb-item-main">
                <div className="pb-thumb">{e.image ? <img src={e.image} alt="" loading="lazy" onError={(ev) => ev.currentTarget.remove()} /> : isCoupons ? <Ticket size={22} /> : <Package size={22} />}</div>
                <div className="pb-info">
                  <div className="pb-line1"><span className={"pb-status " + e.status}>{statusLabel(e.status)}</span><span className="pb-kind">{isCoupons ? "Cupons" : "Oferta"}</span><span className="pb-chan">{channelById.get(e.channelId)?.name ?? "Canal"}</span></div>
                  <strong className="pb-title">{e.title}</strong>
                  <span className="pb-sub">{timeOf(e.at)}{e.price != null ? " · " + formatCurrency(e.price) : ""}{!isCoupons && e.attempts > 1 ? " · " + e.attempts + " tentativas" : ""}</span>
                  {e.error && <span className="pb-error"><AlertTriangle size={13} /> {e.error}</span>}
                </div>
                <div className="pb-side">
                  {e.url && <a href={e.url} target="_blank" rel="noreferrer" className="pb-icon-btn" aria-label="Abrir produto"><ExternalLink size={15} /></a>}
                  {isCoupons && e.coupons.length > 0 && <button type="button" className="pb-icon-btn" aria-expanded={expanded} aria-label="Ver cupons" onClick={() => setOpen((o) => ({ ...o, [e.key]: !expanded }))}><ChevronDown size={16} className={expanded ? "up" : ""} /></button>}
                </div>
              </div>
              {isCoupons && expanded && <div className="pb-coupons">{e.coupons.map((c) => <span key={c.id}><b>{c.coupon_code}</b>{discountText(c)}</span>)}</div>}
            </li>;
          })}</ul>
        </div>)}
    </section>
  </div>;
}
