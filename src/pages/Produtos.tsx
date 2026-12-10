import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Send, CheckCircle2, ExternalLink, Filter, Link2, Package, Power, RefreshCw, Search, Tags } from "lucide-react";
import { supabase } from "../lib/supabase";
import { EmptyState, formatCurrency, formatDate, MarketplaceTag, Metric, PageIntro, StatusPill } from "../components/OperationsUI";
import { ProdutosDuplicados } from "./ProdutosDuplicados";
import { canAction, type AccessData } from "../lib/access";

type Marketplace = { id: string; name: string; slug: string };
type Product = { id: string; marketplace_id: string; external_id?: string | null; affiliate_generation_status?: string | null; title: string; brand: string | null; category: string | null; commercial_category_id: string | null; commercial_category_source: "manual" | "automatic"; origin_type: "national" | "imported" | "unknown"; price: number | null; original_price: number | null; discount_percent: number | null; image_url: string | null; product_url: string | null; affiliate_url: string | null; active: boolean; availability_status: string | null; last_seen_at: string | null; created_at: string };
type Rule = { id: string; name: string; category: string | null };
type Category = { id: string; name: string; slug: string };
type Match = { product_id: string; rule_id: string; status: string; matched_at: string };

export function Produtos({ access }: { access: AccessData }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [marketplaces, setMarketplaces] = useState<Marketplace[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [linkedProductIds, setLinkedProductIds] = useState<Set<string>>(() => new Set());
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(searchParams.get("q") ?? "");
  const urlQuery = searchParams.get("q");
  useEffect(() => { if (urlQuery !== null) setSearch(urlQuery); }, [urlQuery]);
  const [marketplace, setMarketplace] = useState("all");
  const [showHistory, setShowHistory] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [pubStatus, setPubStatus] = useState("all");
  const [published, setPublished] = useState<Map<string, { count: number; last: string; channels: string[] }>>(() => new Map());

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const pageSize = 1000;
      const [marketplaceResult, rulesResult, categoriesResult] = await Promise.all([
        supabase.from("marketplaces").select("id,name,slug").eq("active", true).order("name"),
        supabase.from("offer_rules").select("id,name,category").eq("active", true),
        supabase.from("offer_categories").select("id,name,slug").eq("active", true).order("priority"),
      ]);
      if (marketplaceResult.error) throw marketplaceResult.error;
      if (rulesResult.error) throw rulesResult.error;
      if (categoriesResult.error) throw categoriesResult.error;

      // As três fontes são independentes: buscar seus lotes em paralelo evita
      // que a tela espere terminar uma tabela para só então consultar a próxima.
      const [allProducts, allMatches, linkedIds] = await Promise.all([
        (async () => {
          const rows: Product[] = [];
          for (let from = 0; ; from += pageSize) {
            const { data, error: pageError } = await supabase.from("products")
              .select("id,marketplace_id,external_id,title,brand,category,commercial_category_id,commercial_category_source,origin_type,price,original_price,discount_percent,image_url,product_url,affiliate_url,active,availability_status,affiliate_generation_status,last_seen_at,created_at")
              .order("created_at", { ascending: false }).range(from, from + pageSize - 1);
            if (pageError) throw pageError;
            rows.push(...((data ?? []) as Product[]));
            if (!data || data.length < pageSize) break;
          }
          return rows;
        })(),
        (async () => {
          const rows: Match[] = [];
          for (let from = 0; ; from += pageSize) {
            const { data, error: pageError } = await supabase.from("product_rule_matches")
              .select("product_id,rule_id,status,matched_at")
              .order("matched_at", { ascending: false }).range(from, from + pageSize - 1);
            if (pageError) throw pageError;
            rows.push(...((data ?? []) as Match[]));
            if (!data || data.length < pageSize) break;
          }
          return rows;
        })(),
        (async () => {
          const ids = new Set<string>();
          for (let from = 0; ; from += pageSize) {
            const { data, error: pageError } = await supabase.from("affiliate_links")
              .select("product_id,affiliate_url").range(from, from + pageSize - 1);
            if (pageError) throw pageError;
            (data ?? []).forEach((link: { product_id: string; affiliate_url: string | null }) => {
              if (link.affiliate_url?.trim()) ids.add(link.product_id);
            });
            if (!data || data.length < pageSize) break;
          }
          return ids;
        })(),
      ]);

      const pubMap = new Map<string, { count: number; last: string; channels: string[] }>();
      for (let from = 0; ; from += pageSize) {
        const { data: pubs } = await supabase.from("channel_publications")
          .select("published_at,channels(name),offers!inner(product_id)")
          .eq("status", "published").order("published_at", { ascending: false }).range(from, from + pageSize - 1);
        (pubs ?? []).forEach((row) => {
          const r = row as unknown as { published_at: string | null; channels: { name: string } | { name: string }[] | null; offers: { product_id: string } | { product_id: string }[] | null };
          const offer = Array.isArray(r.offers) ? r.offers[0] : r.offers;
          const channel = Array.isArray(r.channels) ? r.channels[0] : r.channels;
          if (!offer?.product_id) return;
          const cur = pubMap.get(offer.product_id) ?? { count: 0, last: "", channels: [] };
          cur.count += 1;
          if (r.published_at && r.published_at > cur.last) cur.last = r.published_at;
          if (channel?.name && !cur.channels.includes(channel.name)) cur.channels.push(channel.name);
          pubMap.set(offer.product_id, cur);
        });
        if (!pubs || pubs.length < pageSize) break;
      }
      setPublished(pubMap);
      setProducts(allProducts);
      setMarketplaces(marketplaceResult.data ?? []);
      setRules(rulesResult.data ?? []);
      setCategories(categoriesResult.data ?? []);
      setMatches(allMatches);
      setLinkedProductIds(linkedIds);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar os produtos.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const marketplaceById = useMemo(() => new Map(marketplaces.map((item) => [item.id, item])), [marketplaces]);
  const rulesById = useMemo(() => new Map(rules.map((item) => [item.id, item])), [rules]);
  const categoriesById = useMemo(() => new Map(categories.map((item) => [item.id, item])), [categories]);
  const matchesByProduct = useMemo(() => {
    const map = new Map<string, Match[]>();
    matches.filter((match) => rulesById.has(match.rule_id)).forEach((match) => {
      map.set(match.product_id, [...(map.get(match.product_id) ?? []), match]);
    });
    return map;
  }, [matches, rulesById]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return products.filter((product) => {
      const qualified = (matchesByProduct.get(product.id)?.length ?? 0) > 0;
      const searchable = [product.title, product.brand, product.category].filter(Boolean).join(" ").toLowerCase();
      return (showHistory || !["rejected", "manual_review"].includes(product.affiliate_generation_status || "")) && (showHistory || qualified) && (marketplace === "all" || product.marketplace_id === marketplace) && (pubStatus === "all" || (pubStatus === "published") === published.has(product.id)) && (!term || searchable.includes(term));
    });
  }, [products, marketplace, matchesByProduct, search, showHistory, pubStatus, published]);

  // Os indicadores acompanham o marketplace selecionado e usam a mesma
  // fonte de links da Central de Afiliados (products + affiliate_links).
  const scopedProducts = marketplace === "all"
    ? products
    : products.filter((product) => product.marketplace_id === marketplace);
  const qualified = scopedProducts.filter((product) => (matchesByProduct.get(product.id)?.length ?? 0) > 0);
  const pendingRuleProductIds = new Set(
    matches.filter((match) => match.status === "pending_affiliate" && rulesById.has(match.rule_id))
      .map((match) => match.product_id)
  );
  const pendingAffiliate = qualified.filter((product) =>
    (product.active || pendingRuleProductIds.has(product.id))
    && product.affiliate_generation_status !== "rejected"
    && !product.affiliate_url?.trim()
    && !linkedProductIds.has(product.id)
  ).length;

  const toggleProduct = async (product: Product) => {
    const { error: updateError } = await supabase.from("products").update({ active: !product.active }).eq("id", product.id);
    if (updateError) setError(updateError.message); else await load();
  };

  if (showDuplicates) return <ProdutosDuplicados canDelete={canAction(access, "products.delete")} onBack={() => setShowDuplicates(false)} onRefresh={load} />;

  return <div className="page ops-page">
    <PageIntro eyebrow="CATÁLOGO INTELIGENTE" title="Produtos qualificados" description="Itens encontrados pelas integrações e aprovados pelas regras do Ofertix." actions={<><button className="ops-button ops-button-secondary" onClick={() => setShowDuplicates(true)}>Gerenciar duplicados</button><button className="ops-button ops-button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> Atualizar</button></>} />
    {error && <div className="ops-alert">{error}</div>}
    <section className="ops-metrics">
      <Metric icon={<Package size={19} />} value={loading ? "…" : qualified.length} label="Qualificados" detail="Atendem a pelo menos uma regra" />
      <Metric icon={<Link2 size={19} />} value={loading ? "…" : pendingAffiliate} label="Links pendentes" detail="Prontos para associação" />
      <Metric icon={<CheckCircle2 size={19} />} value={loading ? "…" : qualified.filter((item) => item.active).length} label="Ativos" detail="Em operação no catálogo" />
      <Metric icon={<Tags size={19} />} value={loading ? "…" : marketplaces.length} label="Marketplaces" detail="Separados na operação" />
    </section>
    <section className="ops-surface">
      <div className="ops-toolbar">
        <label className="ops-search"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar produto, marca ou categoria" /></label>
        <label className="ops-select"><Filter size={15} /><select value={marketplace} onChange={(event) => setMarketplace(event.target.value)}><option value="all">Todos os marketplaces</option>{marketplaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="ops-select"><Send size={15} /><select value={pubStatus} onChange={(event) => setPubStatus(event.target.value)}><option value="all">Todos os status</option><option value="published">Já publicados</option><option value="waiting">Aguardando publicação</option></select></label>
        <label className="ops-check"><input type="checkbox" checked={showHistory} onChange={(event) => setShowHistory(event.target.checked)} /> Mostrar importações antigas sem regra</label>
      </div>
      {loading ? <div className="ops-empty"><p>Carregando catálogo…</p></div> : visible.length === 0 ? <EmptyState title="Nenhum produto para exibir" detail={showHistory ? "Ajuste os filtros para ver os itens importados." : "Os próximos ciclos incluirão somente produtos que atendam às regras."} /> :
        <div className="ops-product-grid">{visible.map((product, index) => {
          const pub = published.get(product.id);
          const source = marketplaceById.get(product.marketplace_id);
          const productRules = (matchesByProduct.get(product.id) ?? []).map((match) => rulesById.get(match.rule_id)?.name).filter(Boolean);
          return <article className={"ops-product-card ops-fade-in" + (pub ? " is-published" : "")} key={product.id} style={{ animationDelay: Math.min(index, 20) * 25 + "ms" }}>
            <div className="ops-product-image">
              <Package size={25} className="ops-product-image-fallback" />
              {product.image_url && <img src={product.image_url} alt={product.title} loading="lazy" onError={(event) => event.currentTarget.remove()} />}
            </div>
            <div className="ops-product-copy">
              <div className="ops-product-meta"><MarketplaceTag name={source?.name ?? "Marketplace"} slug={source?.slug} />{product.origin_type==="national"?<StatusPill tone="success">Nacional</StatusPill>:product.origin_type==="imported"?<StatusPill tone="warning">Importado</StatusPill>:<StatusPill>Origem não identificada</StatusPill>}{product.discount_percent != null && <StatusPill tone="success">{product.discount_percent}% OFF</StatusPill>}</div>
              <h2>{product.title}</h2>
              <p>{[product.brand || product.category || "Sem marca informada",categoriesById.get(product.commercial_category_id||"")?.name||"Sem categoria comercial",product.commercial_category_source==="manual"?"Categoria manual":null].filter(Boolean).join(" · ")}</p>
              {pub ? <div className="ops-published-badge" title={pub.channels.join(", ")}><Send size={12} /> Publicado{pub.count > 1 ? " ×" + pub.count : ""} · {formatDate(pub.last)}{pub.channels.length ? " · " + pub.channels.slice(0, 2).join(", ") + (pub.channels.length > 2 ? " +" + (pub.channels.length - 2) : "") : ""}</div> : <div className="ops-waiting-badge">Aguardando publicação</div>}
              <div className="ops-rules">{productRules.length ? productRules.map((rule) => <span key={rule}>{rule}</span>) : <span>Importação anterior sem regra</span>}</div>
            </div>
            <div className="ops-product-footer">
              <div className="ops-product-price"><strong>{formatCurrency(product.price)}</strong>{product.original_price && product.original_price > (product.price ?? 0) && <del>{formatCurrency(product.original_price)}</del>}<small>Visto {formatDate(product.last_seen_at || product.created_at)}</small></div>
              <div className="ops-product-actions">{product.product_url && <a className="ops-icon-action" href={product.product_url} target="_blank" rel="noreferrer" aria-label="Abrir produto"><ExternalLink size={16} /></a>}<button className="ops-icon-action" onClick={() => void toggleProduct(product)} aria-label={product.active ? "Desativar produto" : "Ativar produto"}><Power size={16} /></button></div>
            </div>
          </article>;
        })}</div>}
    </section>
  </div>;
}