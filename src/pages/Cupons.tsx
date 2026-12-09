import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Copy, Check, Clock3, RefreshCw, Search, Send, Ticket, Ban, RotateCcw } from "lucide-react";
import { supabase } from "../lib/supabase";
import { canAction, type AccessData } from "../lib/access";
import { EmptyState, Metric, PageIntro } from "../components/OperationsUI";
import "./Cupons.css";

type Coupon = {
  id: string; marketplace: string; coupon_code: string; discount_type: "percentage" | "fixed_amount"; discount_value: number;
  min_purchase_amount: number | null; max_discount_amount: number | null; expires_at: string | null; activation_url: string | null;
  status: "active" | "pending_review" | "disabled" | "expired"; verified_at: string | null; last_seen_at: string | null;
};
type Pub = { coupon_id: string; status: string };
type Tab = "pending_review" | "active" | "disabled" | "all";

const brl = (n: number | null) => (n == null ? "—" : n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }));
const STATUS: Record<string, string> = { active: "Aprovado", pending_review: "Em revisão", disabled: "Desativado", expired: "Expirado" };
const MKT: Record<string, string> = { mercado_livre: "Mercado Livre", shopee: "Shopee" };

function left(expires: string | null) {
  if (!expires) return "sem validade";
  const ms = new Date(expires).getTime() - Date.now();
  if (ms <= 0) return "expirado";
  const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000);
  return d > 0 ? `${d}d ${h}h restantes` : `${h}h restantes`;
}

export function Cupons({ access }: { access: AccessData }) {
  const canManage = canAction(access, "coupons.manage");
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [pubs, setPubs] = useState<Pub[]>([]);
  const [tab, setTab] = useState<Tab>("pending_review");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const [c, p] = await Promise.all([
      supabase.from("coupons").select("id,marketplace,coupon_code,discount_type,discount_value,min_purchase_amount,max_discount_amount,expires_at,activation_url,status,verified_at,last_seen_at").order("discount_value", { ascending: false }).order("expires_at", { ascending: true }).limit(1000),
      supabase.from("coupon_publications").select("coupon_id,status").limit(5000),
    ]);
    if (c.error) setError(c.error.message); else {
      // Cupons vencidos ou não vistos há mais de 48 h somem (o banco os apaga a cada hora; aqui já saem da tela).
      const now = Date.now();
      setCoupons(((c.data ?? []) as Coupon[]).filter((x) => (!x.expires_at || new Date(x.expires_at).getTime() > now) && (!x.last_seen_at || now - new Date(x.last_seen_at).getTime() <= 48 * 3600 * 1000)));
    }
    if (!p.error) setPubs((p.data ?? []) as Pub[]);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const sentByCoupon = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pubs) if (p.status === "published") m.set(p.coupon_id, (m.get(p.coupon_id) ?? 0) + 1);
    return m;
  }, [pubs]);

  const counts = useMemo(() => ({
    pending_review: coupons.filter((c) => c.status === "pending_review").length,
    active: coupons.filter((c) => c.status === "active").length,
    disabled: coupons.filter((c) => c.status === "disabled").length,
    all: coupons.length,
  }), [coupons]);
  const published = useMemo(() => pubs.filter((p) => p.status === "published").length, [pubs]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return coupons.filter((c) => (tab === "all" || c.status === tab) && (!q || c.coupon_code.toLowerCase().includes(q)));
  }, [coupons, tab, search]);

  async function setStatus(ids: string[], status: "active" | "disabled" | "pending_review") {
    if (!ids.length) return;
    setBusy(true); setError("");
    const { error: e } = await supabase.rpc("set_coupon_status", { p_ids: ids, p_status: status });
    if (e) setError(e.message);
    await load(); setBusy(false);
  }
  async function approveVisible() {
    const ids = visible.filter((c) => c.status === "pending_review" && (!c.expires_at || new Date(c.expires_at) > new Date())).map((c) => c.id);
    if (!ids.length) return;
    if (!window.confirm(`Aprovar ${ids.length} cupom(ns)? Eles passarão a ser enviados gradualmente aos grupos do Telegram.`)) return;
    for (let i = 0; i < ids.length; i += 500) await setStatus(ids.slice(i, i + 500), "active");
  }
  async function copy(code: string) {
    try { await navigator.clipboard.writeText(code); setCopied(code); setTimeout(() => setCopied(null), 1400); } catch { /* sem permissão de área de transferência */ }
  }

  const tabs: [Tab, string][] = [["pending_review", "Em revisão"], ["active", "Aprovados"], ["disabled", "Desativados"], ["all", "Todos"]];

  return <div className="page ops-page cp-page">
    <PageIntro eyebrow="Cupons" title="Cupons" description="Cupons capturados pela extensão. Aprove para liberar o envio gradual aos grupos do Telegram (nada é enviado enquanto estiver em revisão)."
      actions={<button className="ops-button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? "cp-spin" : ""} /> Atualizar</button>} />
    <section className="ops-metrics">
      <Metric icon={<Clock3 size={18} />} label="Em revisão" value={counts.pending_review} detail="aguardando aprovação" />
      <Metric icon={<CheckCircle2 size={18} />} label="Aprovados" value={counts.active} detail="liberados para envio" />
      <Metric icon={<Send size={18} />} label="Envios feitos" value={published} detail="mensagens publicadas" />
      <Metric icon={<Ticket size={18} />} label="Total" value={counts.all} detail="cupons no catálogo" />
    </section>

    <div className="cp-toolbar">
      <div className="cp-tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}<b>{counts[k]}</b></button>)}</div>
      <label className="cp-search"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar código" /></label>
      {canManage && tab === "pending_review" && counts.pending_review > 0 && <button className="cp-approve-all" disabled={busy} onClick={() => void approveVisible()}><CheckCircle2 size={15} /> Aprovar todos ({visible.length})</button>}
    </div>

    {error && <p className="cp-error">{error}</p>}
    {!loading && visible.length === 0 && <EmptyState title="Nenhum cupom aqui" detail={tab === "pending_review" ? "Colete cupons pela extensão Ofertix Collector na página da Ofertas da China." : "Nada nesta aba."} />}

    <div className="cp-grid">
      {visible.map((c, i) => {
        const pct = c.discount_type === "percentage";
        const sent = sentByCoupon.get(c.id) ?? 0;
        return <article key={c.id} className={`cp-card st-${c.status}`} style={{ animationDelay: `${Math.min(i, 24) * 45}ms` }}>
          <span className="cp-glow" aria-hidden />
          <header><span className="cp-mkt">{MKT[c.marketplace] ?? c.marketplace}</span><span className={`cp-status st-${c.status}`}>{STATUS[c.status] ?? c.status}</span></header>
          <div className="cp-main">
            <div className="cp-value"><strong>{pct ? Number(c.discount_value).toLocaleString("pt-BR", { maximumFractionDigits: 0 }) : brl(Number(c.discount_value))}</strong><span>{pct ? "% OFF" : "OFF"}</span></div>
            <ul className="cp-rules">
              {c.min_purchase_amount != null && c.min_purchase_amount > 1 && <li>Compras acima de {brl(c.min_purchase_amount)}</li>}
              {c.max_discount_amount != null && <li>Desconto máx. {brl(c.max_discount_amount)}</li>}
              <li>{left(c.expires_at)}</li>
            </ul>
          </div>
          <div className="cp-tear" aria-hidden />
          <button className="cp-code" onClick={() => void copy(c.coupon_code)} title="Copiar código"><code>{c.coupon_code}</code>{copied === c.coupon_code ? <Check size={15} /> : <Copy size={15} />}</button>
          <footer>
            <span className="cp-sent"><Send size={13} /> {sent ? `${sent} envio(s)` : "não enviado"}</span>
            {canManage && <span className="cp-actions">
              {c.status === "pending_review" && <button disabled={busy} onClick={() => void setStatus([c.id], "active")}><CheckCircle2 size={14} /> Aprovar</button>}
              {c.status === "disabled" && <button disabled={busy} onClick={() => void setStatus([c.id], "pending_review")}><RotateCcw size={14} /> Reativar</button>}
              {(c.status === "pending_review" || c.status === "active") && <button className="danger" disabled={busy} onClick={() => void setStatus([c.id], "disabled")}><Ban size={14} /> Desativar</button>}
            </span>}
          </footer>
        </article>;
      })}
    </div>
  </div>;
}
