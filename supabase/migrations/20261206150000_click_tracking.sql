-- Rastreamento de cliques: cada oferta publicada passa a usar um link curto do Ofertix
-- (https://<site>/r/<código>) que registra o clique e redireciona para o link de afiliado.

-- 1. Links rastreáveis: um por oferta + canal (canal do Telegram ou grupo de WhatsApp).
create table if not exists public.tracked_links (
  code text primary key,
  offer_id uuid not null references public.offers(id) on delete cascade,
  channel text not null check (channel in ('telegram', 'whatsapp', 'other')),
  channel_ref uuid,
  channel_name text,
  target_url text not null check (target_url ~* '^https://'),
  created_at timestamptz not null default now(),
  constraint tracked_links_unique unique nulls not distinct (offer_id, channel, channel_ref, target_url)
);
create index if not exists tracked_links_offer_idx on public.tracked_links (offer_id);

alter table public.tracked_links enable row level security;
revoke all on public.tracked_links from anon, authenticated;
grant select on public.tracked_links to authenticated;
drop policy if exists "users read tracked links by screen" on public.tracked_links;
create policy "users read tracked links by screen" on public.tracked_links for select to authenticated
using (public.has_ofertix_permission('screen.clicks'));

-- 2. Detalhes do clique (a tabela clicks já existe com id, offer_id, source, clicked_at).
alter table public.clicks
  add column if not exists link_code text references public.tracked_links(code) on delete set null,
  add column if not exists channel_ref uuid,
  add column if not exists channel_name text,
  add column if not exists country text;
alter table public.clicks alter column clicked_at set default now();
create index if not exists clicks_clicked_at_idx on public.clicks (clicked_at desc);
create index if not exists clicks_offer_idx on public.clicks (offer_id, clicked_at desc);

-- 3. Usada pelos publicadores (service role): devolve o código do link, criando se preciso.
create or replace function public.ensure_tracked_link(
  p_offer_id uuid, p_channel text, p_channel_ref uuid, p_channel_name text, p_target_url text
) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_code text; v_try int := 0;
begin
  select code into v_code from public.tracked_links
   where offer_id = p_offer_id and channel = p_channel
     and channel_ref is not distinct from p_channel_ref and target_url = p_target_url;
  if found then return v_code; end if;
  loop
    v_try := v_try + 1;
    v_code := left(translate(encode(uuid_send(gen_random_uuid()), 'base64'), '+/=', ''), 8);
    begin
      insert into public.tracked_links (code, offer_id, channel, channel_ref, channel_name, target_url)
      values (v_code, p_offer_id, p_channel, p_channel_ref, p_channel_name, p_target_url);
      return v_code;
    exception when unique_violation then
      -- Outra chamada criou o mesmo link ao mesmo tempo: reaproveita.
      select code into v_code from public.tracked_links
       where offer_id = p_offer_id and channel = p_channel
         and channel_ref is not distinct from p_channel_ref and target_url = p_target_url;
      if found then return v_code; end if;
      if v_try >= 5 then raise; end if;
    end;
  end loop;
end $$;
revoke all on function public.ensure_tracked_link(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.ensure_tracked_link(uuid, text, uuid, text, text) to service_role;

-- 4. Chamada pelo redirecionador público (/r/<código>): registra o clique e devolve o destino.
--    Robôs de pré-visualização (Telegram, WhatsApp etc.) são redirecionados sem contar.
create or replace function public.register_click(p_code text, p_is_bot boolean default false, p_country text default null)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.tracked_links;
begin
  if p_code is null or p_code !~ '^[A-Za-z0-9]{6,16}$' then return null; end if;
  select * into l from public.tracked_links where code = p_code;
  if not found then return null; end if;
  if not coalesce(p_is_bot, false) then
    insert into public.clicks (offer_id, source, clicked_at, link_code, channel_ref, channel_name, country)
    values (l.offer_id, l.channel, now(), l.code, l.channel_ref, l.channel_name, left(nullif(p_country, ''), 2));
  end if;
  return l.target_url;
end $$;
revoke all on function public.register_click(text, boolean, text) from public;
grant execute on function public.register_click(text, boolean, text) to anon, authenticated, service_role;

-- 5. Relatório da tela de Cliques.
create or replace function public.click_report(p_days int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 1), 365);
  v_from timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'
                        - make_interval(days => v_days - 1);
begin
  if not public.has_ofertix_permission('screen.clicks') then
    raise exception 'Sem permissão para ver cliques.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'days', v_days,
    'total', (select count(*) from public.clicks where clicked_at >= v_from),
    'last_24h', (select count(*) from public.clicks where clicked_at >= now() - interval '24 hours'),
    'all_time', (select count(*) from public.clicks),
    'tracked_links', (select count(*) from public.tracked_links where created_at >= v_from),
    'offers_clicked', (select count(distinct offer_id) from public.clicks where clicked_at >= v_from),
    'by_day', (
      select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'clicks', coalesce(c.n, 0)) order by d), '[]'::jsonb)
        from generate_series((v_from at time zone 'America/Sao_Paulo')::date,
                             (now() at time zone 'America/Sao_Paulo')::date, interval '1 day') d
        left join (select (clicked_at at time zone 'America/Sao_Paulo')::date as day, count(*) n
                     from public.clicks where clicked_at >= v_from group by 1) c on c.day = d::date),
    'by_channel', (
      select coalesce(jsonb_agg(x order by (x->>'clicks')::int desc), '[]'::jsonb) from (
        select jsonb_build_object('channel', coalesce(source, 'other'), 'name', coalesce(channel_name, source, 'Outros'),
                                  'clicks', count(*)) x
          from public.clicks where clicked_at >= v_from
         group by coalesce(source, 'other'), coalesce(channel_name, source, 'Outros')) t),
    'by_hour', (
      select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'clicks', coalesce(c.n, 0)) order by h), '[]'::jsonb)
        from generate_series(0, 23) h
        left join (select extract(hour from clicked_at at time zone 'America/Sao_Paulo')::int as hr, count(*) n
                     from public.clicks where clicked_at >= v_from group by 1) c on c.hr = h),
    'top_offers', (
      select coalesce(jsonb_agg(x order by (x->>'clicks')::int desc), '[]'::jsonb) from (
        select jsonb_build_object(
                 'offer_id', o.id, 'title', coalesce(p.title, o.title), 'image_url', p.image_url,
                 'price', coalesce(o.price_snapshot, p.price), 'marketplace', m.name, 'marketplace_slug', m.slug,
                 'clicks', c.n, 'last_click', c.last_click, 'channels', c.channels) x
          from (select offer_id, sum(cnt)::int n, max(clicked_at) last_click,
                       jsonb_object_agg(ch, cnt) channels
                  from (select offer_id, coalesce(source, 'other') ch, count(*) cnt, max(clicked_at) clicked_at
                          from public.clicks where clicked_at >= v_from group by 1, 2) s
                 group by offer_id
                 order by sum(cnt) desc, max(clicked_at) desc limit 50) c
          join public.offers o on o.id = c.offer_id
          left join public.products p on p.id = o.product_id
          left join public.marketplaces m on m.id = p.marketplace_id) t),
    'recent', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select jsonb_build_object('clicked_at', c.clicked_at, 'channel', c.source, 'channel_name', c.channel_name,
                                  'title', coalesce(p.title, o.title)) x
          from public.clicks c
          join public.offers o on o.id = c.offer_id
          left join public.products p on p.id = o.product_id
         order by c.clicked_at desc limit 20) t)
  );
end $$;
revoke all on function public.click_report(int) from public, anon;
grant execute on function public.click_report(int) to authenticated;
