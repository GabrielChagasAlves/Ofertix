// Recebe do Ofertix Collector (extensão Chrome) produtos do Mercado Livre JÁ com link de afiliado e os
// cadastra para o ciclo diário: produto + link pronto + anúncio + oferta pendente.
//
// Segurança:
//  - verify_jwt = true E permissão `products.import` conferida com public.has_ofertix_permission, no nome do usuário;
//  - o servidor revalida tudo (_shared/product-import/prepare.ts) e só aceita link de afiliado do Mercado Livre;
//  - NUNCA publica: cria no máximo ofertas pendentes; a aprovação automática (se habilitada) e o agendamento
//    são rotinas separadas e o publication-worker não é tocado;
//  - o `publish_date` é definido pelo trigger do ciclo diário (só quando o ciclo está habilitado);
//  - sem consulta ao Mercado Livre: não há requisição do servidor ao site.
import { createClient } from "npm:@supabase/supabase-js@2";
import { prepareItems, MAX_ITEMS } from "../_shared/product-import/prepare.ts";

const PERMISSION = "products.import";
const MAX_BODY_BYTES = 3_000_000;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "Use POST." }, 405);

  const authorization = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return json({ success: false, error: "Não autorizado." }, 401);
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: allowed, error: permError } = await asUser.rpc("has_ofertix_permission", { permission_key: PERMISSION });
  if (permError) return json({ success: false, error: "Não autorizado." }, 401);
  if (allowed !== true) return json({ success: false, error: `Sem permissão (${PERMISSION}).` }, 403);

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json({ success: false, error: "Corpo grande demais." }, 413);
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json({ success: false, error: "Corpo grande demais." }, 413);
  let payload: { dry_run?: unknown; items?: unknown };
  try { payload = JSON.parse(raw); } catch { return json({ success: false, error: "JSON inválido." }, 400); }
  const dryRun = payload?.dry_run === true;
  if (!Array.isArray(payload?.items) || payload.items.length === 0) {
    return json({ success: false, error: "Envie `items` com ao menos um produto." }, 400);
  }
  if (payload.items.length > MAX_ITEMS) return json({ success: false, error: `No máximo ${MAX_ITEMS} produtos por envio.` }, 413);

  const { items, rejected } = prepareItems(payload.items);
  if (dryRun) {
    return json({ success: true, dry_run: true, received: payload.items.length, valid: items.length, rejected, written: false });
  }
  if (items.length === 0) return json({ success: false, error: "Nenhum produto válido.", rejected }, 422);

  const { data: marketplace } = await admin.from("marketplaces").select("id").eq("slug", "mercado_livre").eq("active", true).maybeSingle();
  if (!marketplace) return json({ success: false, error: "Marketplace Mercado Livre não encontrado ou inativo." }, 500);

  const now = new Date().toISOString();
  const ids = items.map((i) => i.external_id);
  const { data: old, error: oldError } = await admin.from("products").select("id,external_id,created_at,active")
    .eq("marketplace_id", marketplace.id).in("external_id", ids);
  if (oldError) return json({ success: false, error: "Falha ao consultar produtos existentes." }, 500);
  const oldMap = new Map((old ?? []).map((p: any) => [String(p.external_id), p]));

  const productRows = items.map((i) => ({
    id: oldMap.get(i.external_id)?.id ?? crypto.randomUUID(),
    marketplace_id: marketplace.id,
    external_id: i.external_id,
    title: i.title,
    price: i.price,
    original_price: i.original_price,
    discount_percent: i.discount_percent,
    image_url: i.image_url,
    product_url: i.product_url,
    affiliate_url: i.affiliate_url,
    currency: "BRL",
    active: true,
    availability_status: "available",
    last_availability_check: now,
    last_available_at: now,
    last_seen_at: now,
    updated_at: now,
    created_at: oldMap.get(i.external_id)?.created_at ?? now,
  }));
  const { data: saved, error: saveError } = await admin.from("products")
    .upsert(productRows, { onConflict: "marketplace_id,external_id" }).select("id,external_id");
  if (saveError) return json({ success: false, error: "Falha ao salvar produtos: " + saveError.message }, 500);
  const idByExternal = new Map((saved ?? []).map((p: any) => [String(p.external_id), String(p.id)]));

  const linkRows = items.map((i) => ({
    product_id: idByExternal.get(i.external_id), marketplace_id: marketplace.id,
    affiliate_url: i.affiliate_url, status: "ready", source: "extension", updated_at: now,
  }));
  const { error: linkError } = await admin.from("affiliate_links").upsert(linkRows, { onConflict: "product_id,affiliate_url" });
  if (linkError) return json({ success: false, error: "Falha ao salvar links: " + linkError.message }, 500);

  const listingRows = items.map((i) => ({
    product_id: idByExternal.get(i.external_id), marketplace_id: marketplace.id, external_item_id: i.external_id,
    price: i.price, original_price: i.original_price, discount_percent: i.discount_percent, currency: "BRL",
    product_url: i.product_url, image_url: i.image_url, active: true, last_seen_at: now, updated_at: now,
  }));
  const { error: listingError } = await admin.from("marketplace_listings").upsert(listingRows, { onConflict: "marketplace_id,external_item_id" });
  if (listingError) return json({ success: false, error: "Falha ao salvar anúncios: " + listingError.message }, 500);

  // Oferta pendente via offer-generator (ele nunca aprova nem publica).
  let offersCreated = 0;
  const offerErrors: Array<{ id: string; error: string }> = [];
  for (const i of items) {
    try {
      const r = await fetch(SUPABASE_URL + "/functions/v1/offer-generator", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + SERVICE_KEY },
        body: JSON.stringify({ product_id: idByExternal.get(i.external_id), affiliate_url: i.affiliate_url }),
      });
      const b = await r.json().catch(() => null);
      if (r.ok && b?.success) offersCreated += 1;
      else offerErrors.push({ id: i.external_id, error: String(b?.error ?? r.status) });
    } catch (e) {
      offerErrors.push({ id: i.external_id, error: e instanceof Error ? e.message : "falha" });
    }
  }

  // Vincula os produtos às regras ativas (categoria, preço, desconto). Roda depois do
  // offer-generator para usar a categoria comercial já resolvida. Sem vínculo, o produto
  // fica escondido na tela de Produtos.
  const { data: ruleMatchesCreated, error: ruleMatchError } = await admin.rpc("match_products_to_rules", {
    p_product_ids: [...idByExternal.values()],
  });

  return json({
    success: true, dry_run: false, received: payload.items.length, valid: items.length, rejected,
    products_created: items.filter((i) => !oldMap.has(i.external_id)).length,
    products_updated: items.filter((i) => oldMap.has(i.external_id)).length,
    rule_matches_created: ruleMatchError ? 0 : Number(ruleMatchesCreated ?? 0),
    rule_match_error: ruleMatchError ? ruleMatchError.message : null,
    offers_processed: offersCreated, offer_errors: offerErrors, published: false,
  });
});
