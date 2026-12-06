-- Fila de envio ao WhatsApp (Evolution API local). Só ofertas do Mercado Livre, por categoria do grupo,
-- com limite diário, intervalo variável e pausa após falhas. Independente do publication-worker.
create table public.whatsapp_publications (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.whatsapp_groups(id) on delete cascade,
  offer_id uuid references public.offers(id) on delete set null,
  product_external_id text not null,
  status text not null default 'claimed' check (status in ('claimed','sent','failed')),
  error_message text,
  claimed_at timestamptz not null default now(),
  next_allowed_at timestamptz not null,
  sent_at timestamptz
);
create index whatsapp_publications_group_idx on public.whatsapp_publications (group_id, claimed_at desc);
alter table public.whatsapp_publications enable row level security;
revoke all on public.whatsapp_publications from anon, authenticated;

create or replace function public.whatsapp_claim_next(p_dry_run boolean default true, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $f$
declare
  c_daily_limit constant int := 8;
  c_min_gap constant int := 70;  -- minutos
  c_max_gap constant int := 110;
  g record; o record; v_local timestamp := p_now at time zone 'America/Sao_Paulo';
  v_today timestamptz; v_id uuid; v_reason text := 'nenhum grupo ativo';
begin
  if v_local::time < '08:00' or v_local::time >= '21:00' then
    return jsonb_build_object('ok', true, 'item', null, 'reason', 'fora do horário (08h-21h)');
  end if;
  v_today := date_trunc('day', v_local) at time zone 'America/Sao_Paulo';

  for g in select * from public.whatsapp_groups
           where active and group_identifier like '%@g.us' and category_id is not null
           order by created_at for update skip locked loop
    if (select count(*) from public.whatsapp_publications w where w.group_id = g.id and w.claimed_at >= v_today) >= c_daily_limit then
      v_reason := 'limite diário atingido'; continue;
    end if;
    if exists (select 1 from public.whatsapp_publications w where w.group_id = g.id and w.next_allowed_at > p_now) then
      v_reason := 'aguardando intervalo'; continue;
    end if;
    if (select count(*) from (select status from public.whatsapp_publications w
          where w.group_id = g.id and w.claimed_at >= v_today order by claimed_at desc limit 3) l
        where l.status = 'failed') = 3 then
      v_reason := 'pausado até amanhã: 3 falhas seguidas'; continue;
    end if;

    select f.id as offer_id, p.external_id, p.title, p.image_url, f.affiliate_url,
           coalesce(f.price_snapshot, p.price) as price,
           coalesce(f.original_price_snapshot, p.original_price) as original_price
      into o
      from public.offers f
      join public.products p on p.id = f.product_id
      join public.marketplaces m on m.id = p.marketplace_id and m.slug = 'mercado_livre'
      join public.offer_categories gc on gc.id = g.category_id
      left join public.offer_rules r on r.id = f.rule_id
      left join public.offer_categories pc on pc.id = p.commercial_category_id
     where f.publish_date = v_local::date
       and f.approval_status = 'approved' and f.status in ('approved','scheduled')
       and coalesce(nullif(r.category, ''), pc.name) = gc.name
       and p.active is not false and coalesce(p.availability_status, 'unknown') <> 'unavailable'
       and exists (select 1 from public.affiliate_links a
                    where a.product_id = p.id and a.affiliate_url = f.affiliate_url and a.status = 'ready')
       and not exists (select 1 from public.whatsapp_publications w
                        where w.group_id = g.id and w.product_external_id = p.external_id
                          and w.claimed_at > p_now - interval '7 days')
     order by p.discount_percent desc nulls last, f.id
     limit 1;
    if not found then v_reason := 'sem oferta do Mercado Livre aprovada para a categoria'; continue; end if;

    if not p_dry_run then
      insert into public.whatsapp_publications (group_id, offer_id, product_external_id, claimed_at, next_allowed_at)
      values (g.id, o.offer_id, o.external_id, p_now,
              p_now + make_interval(mins => c_min_gap + floor(random() * (c_max_gap - c_min_gap + 1))::int))
      returning id into v_id;
    end if;
    return jsonb_build_object('ok', true, 'dry_run', p_dry_run, 'item', jsonb_build_object(
      'id', v_id, 'group', g.group_identifier, 'group_name', g.name, 'title', o.title, 'image_url', o.image_url,
      'url', o.affiliate_url, 'price', o.price, 'original_price', o.original_price));
  end loop;
  return jsonb_build_object('ok', true, 'item', null, 'reason', v_reason);
end $f$;
revoke all on function public.whatsapp_claim_next(boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.whatsapp_claim_next(boolean, timestamptz) to service_role;

insert into public.automation_secrets (name, secret)
select 'whatsapp_sender', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
where not exists (select 1 from public.automation_secrets where name = 'whatsapp_sender');
