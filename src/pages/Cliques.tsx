import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Link2, MousePointerClick, RefreshCw, Send, TrendingUp } from "lucide-react";
import { supabase } from "../lib/supabase";
import { EmptyState, formatCurrency, formatDate, MarketplaceTag, Metric, PageIntro, StatusPill } from "../components/OperationsUI";
import "./Cliques.css";

type DayPoint = { day: string; clicks: number };
type HourPoint = { hour: number; clicks: number };
type ChannelRow = { channel: string; name: string; clicks: number };
type TopOffer = {
  offer_id: string;
  title: string | null;
  image_url: string | null;
  price: number | null;
  marketplace: string | null;
  marketplace_slug: string | null;
  clicks: number;
  last_click: string;
  channels: Record<string, number>;
};
type RecentClick = { clicked_at: string; channel: string | null; channel_name: string | null; title: string | null };
type Report = {
  days: number;
  total: number;
  last_24h: number;
  all_time: number;
  tracked_links: number;
  offers_clicked: number;
  by_day: DayPoint[];
  by_hour: HourPoint[];
  by_channel: ChannelRow[];
  top_offers: TopOffer[];
  recent: RecentClick[];
};

const PERIODS = [7, 30, 90] as const;
const CHANNEL_LABEL: Record<string, string> = { telegram: "Telegram", whatsapp: "WhatsApp", other: "Outros" };

function channelTone(channel: string | null) {
  return channel === "telegram" ? "meli" : channel === "whatsapp" ? "success" : "neutral";
}

function formatDay(day: string) {
  const [, month, date] = day.split("-");
  return `${date}/${month}`;
}

export function Cliques() {
  const [days, setDays] = useState<number>(30);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const { data, error: rpcError } = await supabase.rpc("click_report", { p_days: days });
    if (rpcError) {
      setError(rpcError.message || "Não foi possível carregar os cliques.");
      setReport(null);
    } else {
      setReport(data as Report);
    }
    setLoading(false);
  }, [days]);

  useEffect(() => { void load(); }, [load]);

  const maxDay = useMemo(() => Math.max(1, ...(report?.by_day ?? []).map((d) => d.clicks)), [report]);
  const maxHour = useMemo(() => Math.max(1, ...(report?.by_hour ?? []).map((h) => h.clicks)), [report]);
  const bestHour = useMemo(() => {
    const hours = report?.by_hour ?? [];
    const best = hours.reduce<HourPoint | null>((acc, h) => (h.clicks > (acc?.clicks ?? 0) ? h : acc), null);
    return best ? `${String(best.hour).padStart(2, "0")}h` : "—";
  }, [report]);
  const average = report ? (report.total / Math.max(1, report.days)) : 0;
  const empty = !loading && report !== null && report.all_time === 0;

  return (
    <div className="page ops-page clicks-page">
      <PageIntro
        eyebrow="ANALYTICS"
        title="Cliques"
        description="Quantas pessoas abriram as ofertas publicadas no Telegram e no WhatsApp."
        actions={
          <>
            <div className="clicks-periods" role="group" aria-label="Período">
              {PERIODS.map((p) => (
                <button key={p} className={p === days ? "active" : ""} onClick={() => setDays(p)} disabled={loading}>
                  {p} dias
                </button>
              ))}
            </div>
            <button className="ops-button ops-button-secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw size={16} /> Atualizar
            </button>
          </>
        }
      />

      {error && <div className="ops-alert">{error}</div>}

      <section className="ops-metrics">
        <Metric icon={<MousePointerClick size={19} />} label={`Cliques em ${days} dias`} value={loading ? "…" : (report?.total ?? 0).toLocaleString("pt-BR")} detail={`${(report?.all_time ?? 0).toLocaleString("pt-BR")} desde o início`} />
        <Metric icon={<CalendarDays size={19} />} label="Últimas 24 horas" value={loading ? "…" : (report?.last_24h ?? 0).toLocaleString("pt-BR")} detail={`Média de ${average.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} por dia`} />
        <Metric icon={<Link2 size={19} />} label="Ofertas clicadas" value={loading ? "…" : (report?.offers_clicked ?? 0).toLocaleString("pt-BR")} detail={`${(report?.tracked_links ?? 0).toLocaleString("pt-BR")} links rastreáveis criados`} />
        <Metric icon={<TrendingUp size={19} />} label="Horário de pico" value={loading ? "…" : bestHour} detail="Hora com mais cliques no período" />
      </section>

      {empty ? (
        <section className="ops-surface">
          <EmptyState
            title="Nenhum clique registrado ainda"
            detail="Os cliques passam a ser contados nas ofertas publicadas a partir de agora, pelos links curtos do Ofertix (/r/...). Publicações antigas usam o link direto e não entram na contagem."
          />
        </section>
      ) : (
        <>
          <div className="clicks-grid">
            <section className="ops-surface clicks-card clicks-card-wide">
              <header><h2>Cliques por dia</h2><span>Horário de Brasília</span></header>
              {loading ? <div className="ops-empty"><p>Carregando…</p></div> : (
                <div className="clicks-bars" style={{ gridTemplateColumns: `repeat(${report?.by_day.length ?? 1}, minmax(0, 1fr))` }}>
                  {report?.by_day.map((d) => (
                    <div className="clicks-bar" key={d.day} title={`${formatDay(d.day)}: ${d.clicks} clique(s)`}>
                      <span className="clicks-bar-value">{d.clicks > 0 && (report.by_day.length <= 31) ? d.clicks : ""}</span>
                      <span className="clicks-bar-fill" style={{ height: `${(d.clicks / maxDay) * 100}%` }} />
                      <span className="clicks-bar-label">{report.by_day.length <= 31 || d.day.endsWith("-01") || d.day.endsWith("-15") ? formatDay(d.day) : ""}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="ops-surface clicks-card">
              <header><h2>Por canal</h2><span>{days} dias</span></header>
              {loading ? <div className="ops-empty"><p>Carregando…</p></div> : (report?.by_channel.length ?? 0) === 0 ? (
                <EmptyState title="Sem cliques no período" detail="Tente um período maior." />
              ) : (
                <ul className="clicks-channel-list">
                  {report?.by_channel.map((c) => (
                    <li key={c.channel + c.name}>
                      <div><StatusPill tone={channelTone(c.channel)}>{CHANNEL_LABEL[c.channel] ?? c.channel}</StatusPill><strong>{c.name}</strong></div>
                      <div className="clicks-channel-meter"><span style={{ width: `${(c.clicks / Math.max(1, report.total)) * 100}%` }} /></div>
                      <b>{c.clicks.toLocaleString("pt-BR")}</b>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="ops-surface clicks-card">
              <header><h2>Por horário</h2><span>0h – 23h</span></header>
              {loading ? <div className="ops-empty"><p>Carregando…</p></div> : (
                <div className="clicks-bars clicks-bars-hours">
                  {report?.by_hour.map((h) => (
                    <div className="clicks-bar" key={h.hour} title={`${h.hour}h: ${h.clicks} clique(s)`}>
                      <span className="clicks-bar-fill" style={{ height: `${(h.clicks / maxHour) * 100}%` }} />
                      <span className="clicks-bar-label">{h.hour % 3 === 0 ? `${h.hour}h` : ""}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <section className="ops-surface clicks-card">
            <header><h2>Ofertas mais clicadas</h2><span>Top 50 em {days} dias</span></header>
            {loading ? <div className="ops-empty"><p>Carregando…</p></div> : (report?.top_offers.length ?? 0) === 0 ? (
              <EmptyState title="Nenhuma oferta clicada no período" detail="As ofertas aparecem aqui assim que receberem o primeiro clique." />
            ) : (
              <ol className="clicks-offer-list">
                {report?.top_offers.map((o, index) => (
                  <li key={o.offer_id}>
                    <span className="clicks-rank">{index + 1}</span>
                    <div className="clicks-offer-image">{o.image_url ? <img src={o.image_url} alt="" loading="lazy" /> : <Send size={17} />}</div>
                    <div className="clicks-offer-copy">
                      <h3>{o.title || "Oferta sem título"}</h3>
                      <p>
                        {o.marketplace && <MarketplaceTag name={o.marketplace} slug={o.marketplace_slug} />}
                        <span>{formatCurrency(o.price)}</span>
                        <span>Último clique {formatDate(o.last_click)}</span>
                        {Object.entries(o.channels ?? {}).map(([ch, n]) => <span key={ch}>{CHANNEL_LABEL[ch] ?? ch}: {n}</span>)}
                      </p>
                    </div>
                    <strong className="clicks-offer-count">{o.clicks.toLocaleString("pt-BR")}<small>cliques</small></strong>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="ops-surface clicks-card">
            <header><h2>Cliques recentes</h2><span>Últimos 20</span></header>
            {loading ? <div className="ops-empty"><p>Carregando…</p></div> : (report?.recent.length ?? 0) === 0 ? (
              <EmptyState title="Nenhum clique ainda" detail="Os cliques mais novos aparecem aqui." />
            ) : (
              <ul className="clicks-recent">
                {report?.recent.map((r, i) => (
                  <li key={r.clicked_at + i}>
                    <time>{formatDate(r.clicked_at)}</time>
                    <StatusPill tone={channelTone(r.channel)}>{r.channel_name || CHANNEL_LABEL[r.channel ?? "other"] || "Outros"}</StatusPill>
                    <span>{r.title || "Oferta"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
