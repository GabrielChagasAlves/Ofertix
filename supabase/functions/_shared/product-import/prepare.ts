// Validação pura (sem rede, sem banco) dos produtos enviados pelo Ofertix Collector.
// O servidor não confia na extensão: tudo é revalidado aqui.
export const MAX_ITEMS = 500;
const AFFILIATE_HOST = /(^|\.)(meli\.la|mercadolivre\.com(\.br)?|mercadolibre\.com)$/i;

export type RawItem = Record<string, unknown>;
export type PreparedItem = {
  external_id: string;
  title: string;
  price: number;
  original_price: number | null;
  discount_percent: number | null;
  image_url: string | null;
  product_url: string;
  affiliate_url: string;
  free_shipping: boolean;
};
export type Rejection = { id: string | null; reason: string };

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

export function isAffiliateUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && AFFILIATE_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

function httpsUrl(v: unknown): string | null {
  try {
    const u = new URL(String(v ?? ""));
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function prepareItems(raw: unknown): { items: PreparedItem[]; rejected: Rejection[] } {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_ITEMS) : [];
  const items: PreparedItem[] = [];
  const rejected: Rejection[] = [];
  const seen = new Set<string>();
  for (const r of list as RawItem[]) {
    const id = String(r?.id ?? "").trim().toUpperCase();
    if (!/^MLB\d{7,}$/.test(id)) { rejected.push({ id: id || null, reason: "id inválido (esperado MLB…)" }); continue; }
    if (seen.has(id)) { rejected.push({ id, reason: "repetido no envio" }); continue; }
    const title = String(r?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (title.length < 10) { rejected.push({ id, reason: "título curto demais" }); continue; }
    const price = num(r?.price);
    if (price === null || price <= 0 || price > 1_000_000) { rejected.push({ id, reason: "preço inválido" }); continue; }
    const affiliate = String(r?.affiliate_url ?? "").trim();
    if (!isAffiliateUrl(affiliate)) { rejected.push({ id, reason: "sem link de afiliado válido" }); continue; }
    const productUrl = httpsUrl(r?.url);
    if (!productUrl) { rejected.push({ id, reason: "url do produto inválida" }); continue; }
    let original = num(r?.old_price);
    if (original !== null && original <= price) original = null;
    const discount = original ? Math.round(((original - price) / original) * 10000) / 100 : null;
    seen.add(id);
    items.push({
      external_id: id, title, price, original_price: original, discount_percent: discount,
      image_url: httpsUrl(r?.image), product_url: productUrl, affiliate_url: affiliate,
      free_shipping: r?.free_shipping === true,
    });
  }
  return { items, rejected };
}
