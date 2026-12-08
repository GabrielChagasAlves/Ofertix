import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const root = new URL("..", import.meta.url).pathname;
// Os módulos são scripts clássicos (carregáveis por <script>/importScripts); em Node entram por require.
export const K = (() => {
  for (const f of ["capture-store", "digest", "guard", "auth", "api", "view", "auto-scroll"]) require(`../lib/${f}.js`);
  return globalThis.OfertixCollector;
})();
export const TOTAL = 176, PER = 50;
export const item = (n, extra = {}) => ({
  id: n, code: `CUPOM${n}X`, description: "10% OFF em itens selecionados", discount_type: "percentage", discount_value: 10,
  discount_currency: "BRL", minimum_purchase_value: 0, max_discount_value: null, starts_at: null, expires_at: null,
  is_active: true, remaining_uses: null, category: "geral", store: { id: 12, name: "Mercado Livre", slug: "mercadolivre" }, ...extra,
});
export const pageBody = (skip, total = TOTAL, per = PER) => ({
  total, page: Math.floor(skip / per) + 1, per_page: per,
  items: Array.from({ length: Math.max(0, Math.min(per, total - skip)) }, (_, i) => item(skip + i)),
});
export const api = (skip, extra = "") =>
  `https://ofertachina.com.br/api/coupons?status=active&skip=${skip}&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc${extra}`;
export const cap = (skip, mut = (b) => b, extra = "") => ({ url: api(skip, extra), body: mut(pageBody(skip)) });
export const fullStore = () => { const s = new K.CaptureStore(); for (const k of [0, 50, 100, 150]) s.add(cap(k)); return s; };
