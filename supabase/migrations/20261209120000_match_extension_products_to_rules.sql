-- Vincula produtos às regras ativas (categoria comercial, faixa de preço, desconto mínimo).
-- Usada pela importação da extensão (product-extension-import) e para backfill.
-- Mesmo critério da busca automática do Mercado Livre; status 'matched' porque o link
-- de afiliado já existe quando o produto chega pela extensão.
create or replace function public.match_products_to_rules(p_product_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  insert into public.product_rule_matches (product_id, rule_id, status, reason, matched_at, updated_at)
  select p.id, r.id, 'matched',
         'Produto importado pela extensão compatível com categoria e critérios da regra.',
         now(), now()
  from public.products p
  join public.offer_categories c on c.id = p.commercial_category_id
  join public.offer_rules r
    on r.active
   and r.category = c.name
   and (r.marketplace_id is null or r.marketplace_id = p.marketplace_id)
   and (r.min_price is null or p.price >= r.min_price)
   and (r.max_price is null or p.price <= r.max_price)
   and coalesce(p.discount_percent, 0) >= coalesce(r.min_discount_percent, 0)
  where p.id = any(p_product_ids)
  on conflict (product_id, rule_id) do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.match_products_to_rules(uuid[]) from public, anon, authenticated;
grant execute on function public.match_products_to_rules(uuid[]) to service_role;

-- Backfill: produtos do Mercado Livre já importados pela extensão.
select public.match_products_to_rules(array(
  select p.id from public.products p
  join public.marketplaces m on m.id = p.marketplace_id and m.slug = 'mercado_livre'
));
