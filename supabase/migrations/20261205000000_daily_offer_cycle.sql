-- Ciclo diário do Ofertix: sem estoque.
--   noite (D-1): produtos e cupons são encontrados  ->  entram com publish_date = D
--   dia (D):     as ofertas aprovadas são distribuídas ao longo da janela de publicação
--   madrugada (D+1, 00:10): tudo com publish_date < hoje é APAGADO, publicado ou não
--
-- Esta migração é segura de aplicar: só cria colunas, tabela de configuração e funções.
-- NADA muda de comportamento enquanto daily_cycle_settings.enabled = false (padrão), e nenhuma
-- exclusão acontece enquanto purge_enabled = false (padrão). Não agenda nem desliga nenhum cron:
-- isso é feito, de forma reversível, por daily_cycle_apply_cron(true) quando você autorizar.

-- 1) Configuração (uma única linha)
create table if not exists public.daily_cycle_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,            -- liga a marcação de publish_date nos registros novos
  purge_enabled boolean not null default false,      -- libera as exclusões (travas separadas de propósito)
  timezone text not null default 'America/Sao_Paulo',
  rollover_hour integer not null default 4 check (rollover_hour between 0 and 12), -- antes dessa hora ainda vale "hoje"
  publish_window_start time not null default '08:00',
  publish_window_end time not null default '22:00',
  auto_approve_enabled boolean not null default false, -- aprovação automática (chave própria, nasce desligada)
  daily_limit_per_category integer not null default 40 check (daily_limit_per_category between 1 and 500), -- ofertas aprovadas por categoria e por dia
  auto_approve_min_discount numeric not null default 20 check (auto_approve_min_discount between 0 and 90),
  previous_cron jsonb,                               -- agendas antigas guardadas para poder reverter
  updated_at timestamptz not null default now()
);
insert into public.daily_cycle_settings (id) values (true) on conflict (id) do nothing;
alter table public.daily_cycle_settings enable row level security;
revoke all on public.daily_cycle_settings from anon, authenticated;

-- 2) Dia de publicação dos registros
alter table public.products add column if not exists publish_date date;
alter table public.offers add column if not exists publish_date date;
alter table public.coupons add column if not exists publish_date date;
alter table public.offers add column if not exists auto_approved boolean not null default false;
create index if not exists products_publish_date_idx on public.products (publish_date) where publish_date is not null;
create index if not exists offers_publish_date_idx on public.offers (publish_date) where publish_date is not null;
create index if not exists coupons_publish_date_idx on public.coupons (publish_date) where publish_date is not null;

create or replace function public.daily_cycle_today()
returns date language sql stable set search_path = public, pg_temp as $$
  select (now() at time zone s.timezone)::date from public.daily_cycle_settings s where s.id
$$;

-- Dia em que algo encontrado AGORA deve ser publicado: amanhã; entre 00:00 e rollover_hour ainda é "hoje".
create or replace function public.daily_cycle_next_publish_date()
returns date language sql stable set search_path = public, pg_temp as $$
  select case when extract(hour from (now() at time zone s.timezone)) < s.rollover_hour
              then (now() at time zone s.timezone)::date
              else (now() at time zone s.timezone)::date + 1 end
  from public.daily_cycle_settings s where s.id
$$;

-- 3) Marcação automática dos registros novos (qualquer marketplace, qualquer origem: sync, extensão, n8n...)
create or replace function public.trg_daily_cycle_set_publish_date()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.publish_date is null and exists (select 1 from public.daily_cycle_settings where id and enabled) then
    if tg_table_name = 'offers' then
      select p.publish_date into new.publish_date from public.products p where p.id = new.product_id;
    end if;
    new.publish_date := coalesce(new.publish_date, public.daily_cycle_next_publish_date());
  end if;
  return new;
end;
$$;
drop trigger if exists daily_cycle_publish_date on public.products;
create trigger daily_cycle_publish_date before insert on public.products for each row execute function public.trg_daily_cycle_set_publish_date();
drop trigger if exists daily_cycle_publish_date on public.offers;
create trigger daily_cycle_publish_date before insert on public.offers for each row execute function public.trg_daily_cycle_set_publish_date();
drop trigger if exists daily_cycle_publish_date on public.coupons;
create trigger daily_cycle_publish_date before insert on public.coupons for each row execute function public.trg_daily_cycle_set_publish_date();

-- Produto achado de novo pela busca (last_seen_at muda) passa a valer para o próximo lote: sem isso, um produto
-- encontrado ontem e hoje seria apagado na limpeza da madrugada junto com o lote antigo.
create or replace function public.trg_daily_cycle_bump_publish_date()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare v_next date;
begin
  if new.last_seen_at is distinct from old.last_seen_at and exists (select 1 from public.daily_cycle_settings where id and enabled) then
    v_next := public.daily_cycle_next_publish_date();
    if new.publish_date is null or new.publish_date < v_next then new.publish_date := v_next; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists daily_cycle_bump_publish_date on public.products;
create trigger daily_cycle_bump_publish_date before update on public.products for each row execute function public.trg_daily_cycle_bump_publish_date();

-- 4) Distribuição das publicações ao longo do dia
--    Só mexe em ofertas APROVADAS do dia, com link de afiliado, de produto ativo e não indisponível.
--    Por categoria (cada grupo é abastecido o dia todo), as melhores (maior desconto) primeiro, em intervalos iguais.
--    O publication-worker já respeita status 'scheduled' + scheduled_at: não precisa de alteração.
--    Idempotente: ofertas já agendadas não são mexidas; aprovações tardias dividem o que resta da janela.
create or replace function public.schedule_daily_publications(p_date date default null, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.daily_cycle_settings%rowtype;
  v_date date;
  v_from timestamptz;
  v_to timestamptz;
  v_rec record;
  v_done integer := 0;
  v_skipped integer := 0;
  v_buckets jsonb;
begin
  select * into s from public.daily_cycle_settings where id;
  v_date := coalesce(p_date, public.daily_cycle_today());
  v_to := (v_date + s.publish_window_end) at time zone s.timezone;
  v_from := greatest((v_date + s.publish_window_start) at time zone s.timezone, now() + interval '5 minutes');
  if v_from >= v_to then
    return jsonb_build_object('ok', true, 'date', v_date, 'scheduled', 0, 'reason', 'fora da janela de publicação');
  end if;

  create temporary table if not exists _daily_slots (offer_id uuid, bucket text, slot timestamptz) on commit drop;
  truncate _daily_slots;
  insert into _daily_slots
  select id, bucket, v_from + (v_to - v_from) * ((rn - 0.5) / n)
  from (
    select o.id, coalesce(nullif(r.category, ''), c.name, nullif(p.category, ''), '(sem categoria)') as bucket,
           row_number() over (partition by coalesce(nullif(r.category, ''), c.name, nullif(p.category, ''), '(sem categoria)')
                              order by p.discount_percent desc nulls last, o.id) as rn,
           count(*) over (partition by coalesce(nullif(r.category, ''), c.name, nullif(p.category, ''), '(sem categoria)')) as n
    from public.offers o
    join public.products p on p.id = o.product_id
    left join public.offer_rules r on r.id = o.rule_id
    left join public.offer_categories c on c.id = p.commercial_category_id
    where o.publish_date = v_date
      and o.approval_status = 'approved' and o.status = 'approved'
      and o.affiliate_url is not null
      and p.active is not false
      and coalesce(p.availability_status, 'unknown') <> 'unavailable'
  ) t;

  select coalesce(jsonb_object_agg(bucket, jsonb_build_object('offers', cnt, 'first', first_slot, 'last', last_slot)), '{}'::jsonb)
  into v_buckets
  from (select bucket, count(*) cnt, min(slot) first_slot, max(slot) last_slot from _daily_slots group by bucket) b;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'date', v_date, 'would_schedule', (select count(*) from _daily_slots), 'buckets', v_buckets);
  end if;

  for v_rec in select * from _daily_slots order by slot loop
    begin -- a trava de duplicados (guard_duplicate_offer_approval) pode recusar uma oferta: ela é pulada, o lote segue
      update public.offers set status = 'scheduled', scheduled_at = v_rec.slot where id = v_rec.offer_id and status = 'approved';
      v_done := v_done + 1;
    exception when check_violation then
      v_skipped := v_skipped + 1;
    end;
  end loop;
  return jsonb_build_object('ok', true, 'dry_run', false, 'date', v_date, 'scheduled', v_done, 'skipped_duplicates', v_skipped, 'buckets', v_buckets);
end;
$$;

-- 5) Limpeza: apaga o que é de um dia anterior, publicado ou não (cascata leva ofertas, links, anúncios, histórico...)
--    Não apaga o que estiver sendo publicado neste momento (publishing há menos de 30 min).
create or replace function public.daily_cycle_purge_targets(p_legacy boolean)
returns table (kind text, id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  with t as (select public.daily_cycle_today() as today),
  busy as (
    select o.product_id, cp.offer_id from public.channel_publications cp join public.offers o on o.id = cp.offer_id
    where cp.status = 'publishing' and cp.updated_at > now() - interval '30 minutes'
  ),
  busy_coupons as (select coupon_id from public.coupon_publications where status = 'publishing' and updated_at > now() - interval '30 minutes')
  select 'product', p.id from public.products p, t
   where (case when p_legacy then p.publish_date is null else p.publish_date < t.today end)
     and p.id not in (select product_id from busy)
  union all
  select 'offer', o.id from public.offers o, t
   where (case when p_legacy then o.publish_date is null else o.publish_date < t.today end)
     and o.id not in (select offer_id from busy)
     and o.product_id not in (select product_id from busy)
  union all
  select 'coupon', c.id from public.coupons c, t
   where (case when p_legacy then c.publish_date is null else c.publish_date < t.today end)
     and c.id not in (select coupon_id from busy_coupons)
$$;

create or replace function public.purge_daily_cycle(p_dry_run boolean default true, p_legacy boolean default false, p_confirm text default null, p_batch integer default 1000)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.daily_cycle_settings%rowtype;
  v_started timestamptz := clock_timestamp();
  v_n integer;
  v_products integer := 0;
  v_offers integer := 0;
  v_coupons integer := 0;
  v_counts jsonb;
begin
  select * into s from public.daily_cycle_settings where id;
  create temporary table if not exists _daily_targets (kind text, id uuid) on commit drop;
  truncate _daily_targets;
  insert into _daily_targets select * from public.daily_cycle_purge_targets(p_legacy);

  select jsonb_build_object(
    'products', count(*) filter (where kind = 'product'),
    'offers', count(*) filter (where kind = 'offer'),
    'coupons', count(*) filter (where kind = 'coupon')) into v_counts from _daily_targets;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'legacy', p_legacy, 'would_delete', v_counts,
      -- o que sai junto, por cascata (informativo)
      'cascade_estimate', jsonb_build_object(
        'channel_publications', (select count(*) from public.channel_publications cp where cp.offer_id in (select id from _daily_targets where kind = 'offer')),
        'affiliate_links', (select count(*) from public.affiliate_links a where a.product_id in (select id from _daily_targets where kind = 'product')),
        'marketplace_listings', (select count(*) from public.marketplace_listings m where m.product_id in (select id from _daily_targets where kind = 'product'))));
  end if;

  if not s.purge_enabled then
    return jsonb_build_object('ok', false, 'error', 'Exclusões desligadas (daily_cycle_settings.purge_enabled = false).', 'would_delete', v_counts);
  end if;
  if p_legacy and p_confirm is distinct from 'APAGAR TUDO' then
    return jsonb_build_object('ok', false, 'error', 'Para apagar o estoque antigo informe p_confirm = ''APAGAR TUDO''.', 'would_delete', v_counts);
  end if;

  -- cupons: as publicações (FK restrita) saem antes
  delete from public.coupon_publications where coupon_id in (select id from _daily_targets where kind = 'coupon');
  loop
    with d as (select t.id from _daily_targets t join public.coupons c on c.id = t.id where t.kind = 'coupon' limit p_batch)
    delete from public.coupons where id in (select id from d);
    get diagnostics v_n = row_count;
    exit when v_n = 0;
    v_coupons := v_coupons + v_n;
  end loop;
  loop
    with d as (select id from _daily_targets where kind = 'offer' and id in (select id from public.offers) limit p_batch)
    delete from public.offers where id in (select id from d);
    get diagnostics v_n = row_count;
    exit when v_n = 0;
    v_offers := v_offers + v_n;
  end loop;
  loop
    with d as (select id from _daily_targets where kind = 'product' and id in (select id from public.products) limit p_batch)
    delete from public.products where id in (select id from d);
    get diagnostics v_n = row_count;
    exit when v_n = 0;
    v_products := v_products + v_n;
  end loop;

  insert into public.automation_runs (function_name, status, started_at, finished_at, duration_ms, items_processed, metrics)
  values ('daily-cycle-purge', 'succeeded', v_started, clock_timestamp(), (extract(epoch from clock_timestamp() - v_started) * 1000)::int,
          v_products + v_offers + v_coupons,
          jsonb_build_object('legacy', p_legacy, 'products_deleted', v_products, 'offers_deleted', v_offers, 'coupons_deleted', v_coupons));
  return jsonb_build_object('ok', true, 'dry_run', false, 'legacy', p_legacy, 'deleted', jsonb_build_object('products', v_products, 'offers', v_offers, 'coupons', v_coupons));
end;
$$;

-- 5b) Aprovação automática
--     Só roda com daily_cycle_settings.auto_approve_enabled = true. Aprova ofertas PENDENTES do dia que cumpram TODOS os critérios:
--       - regra com auto_approve = true, preço até auto_approve_max_price (ou max_price da regra);
--       - link de afiliado pronto (o mesmo que o publication-worker exige), imagem, título e produto ativo/disponível;
--       - desconto REAL (preço anterior maior que o atual) e pelo menos o maior entre a regra e auto_approve_min_discount;
--     e respeita o limite por categoria e por dia (daily_limit_per_category): aprova as melhores (maior desconto, depois menor preço),
--     contando as que já estão aprovadas. O restante fica pendente e é apagado na limpeza. A trava de duplicados continua valendo.
create or replace function public.auto_approve_daily_offers(p_date date default null, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.daily_cycle_settings%rowtype;
  v_date date;
  v_rec record;
  v_done integer := 0;
  v_skipped integer := 0;
  v_buckets jsonb;
begin
  select * into s from public.daily_cycle_settings where id;
  v_date := coalesce(p_date, public.daily_cycle_today());
  if not p_dry_run and not s.auto_approve_enabled then
    return jsonb_build_object('ok', false, 'error', 'Aprovação automática desligada (auto_approve_enabled = false).');
  end if;

  create temporary table if not exists _daily_approve (offer_id uuid, bucket text, rn bigint) on commit drop;
  truncate _daily_approve;
  insert into _daily_approve
  with base as (
    select o.id, coalesce(nullif(r.category, ''), c.name, nullif(p.category, ''), '(sem categoria)') as bucket,
           coalesce(o.price_snapshot, p.price) as price,
           coalesce(o.original_price_snapshot, p.original_price) as original_price
    from public.offers o
    join public.products p on p.id = o.product_id
    join public.offer_rules r on r.id = o.rule_id and r.active and r.auto_approve
    left join public.offer_categories c on c.id = p.commercial_category_id
    where o.publish_date = v_date
      and o.approval_status = 'pending' and o.status = 'draft'
      and p.active is not false
      and coalesce(p.availability_status, 'unknown') <> 'unavailable'
      and p.image_url is not null and length(coalesce(p.title, '')) >= 10
      and o.affiliate_url is not null
      and exists (select 1 from public.affiliate_links a where a.product_id = o.product_id and a.affiliate_url = o.affiliate_url and a.status = 'ready')
      and coalesce(o.price_snapshot, p.price) > 0
      and coalesce(o.price_snapshot, p.price) <= coalesce(r.auto_approve_max_price, r.max_price, 1e12)
      and coalesce(o.original_price_snapshot, p.original_price) > coalesce(o.price_snapshot, p.price)
      and round((1 - coalesce(o.price_snapshot, p.price) / coalesce(o.original_price_snapshot, p.original_price)) * 100, 2)
          >= greatest(coalesce(r.min_discount_percent, 0), s.auto_approve_min_discount)
  ), ranked as (
    select id, bucket, row_number() over (partition by bucket order by (1 - price / original_price) desc, price asc, id) rn from base
  )
  select ranked.id, ranked.bucket, ranked.rn from ranked
  where ranked.rn <= greatest(0, s.daily_limit_per_category - coalesce((
      select count(*) from public.offers ao
      join public.products ap on ap.id = ao.product_id
      left join public.offer_rules ar on ar.id = ao.rule_id
      left join public.offer_categories ac on ac.id = ap.commercial_category_id
      where ao.publish_date = v_date and ao.approval_status = 'approved'
        and coalesce(nullif(ar.category, ''), ac.name, nullif(ap.category, ''), '(sem categoria)') = ranked.bucket), 0));

  select coalesce(jsonb_object_agg(bucket, cnt), '{}'::jsonb) into v_buckets from (select bucket, count(*) cnt from _daily_approve group by bucket) b;
  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'date', v_date, 'would_approve', (select count(*) from _daily_approve), 'buckets', v_buckets);
  end if;

  for v_rec in select offer_id from _daily_approve loop
    begin
      update public.offers set approval_status = 'approved', status = 'approved', approved_at = now(), approved_by = null, auto_approved = true
      where id = v_rec.offer_id and approval_status = 'pending';
      v_done := v_done + 1;
    exception when check_violation then
      v_skipped := v_skipped + 1;
    end;
  end loop;
  return jsonb_build_object('ok', true, 'dry_run', false, 'date', v_date, 'approved', v_done, 'skipped_duplicates', v_skipped, 'buckets', v_buckets);
end;
$$;

-- 6) Liga/desliga as rotinas do ciclo (reversível). Horários em UTC (São Paulo = UTC-3, sem horário de verão).
--    Ligar: desativa a varredura contínua do Mercado Livre (a fonte passa a ser a extensão), move os syncs da Shopee
--    para a noite e agenda a limpeza (00:10) e a distribuição (de hora em hora, :20).
--    Desligar: devolve as agendas anteriores e remove as rotinas do ciclo.
create or replace function public.daily_cycle_apply_cron(p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_prev jsonb;
  v_job record;
  v_new jsonb := '{}'::jsonb;
  v_changes constant jsonb := jsonb_build_object(
    'ofertix-mercado-livre-sync', jsonb_build_object('active', false),
    'ofertix-mercado-livre-sync-offset', jsonb_build_object('active', false),
    -- Shopee: janela da noite, uma execução a cada 10 minutos (20:00 a 23:50 São Paulo = 23:00 a 02:50 UTC)
    'ofertix-shopee-sync', jsonb_build_object('schedule', '*/20 23,0-2 * * *'),
    'ofertix-shopee-sync-offset', jsonb_build_object('schedule', '10-59/20 23,0-2 * * *'));
begin
  if p_enabled then
    select previous_cron into v_prev from public.daily_cycle_settings where id;
    if v_prev is null then
      select coalesce(jsonb_object_agg(jobname, jsonb_build_object('schedule', schedule, 'active', active)), '{}'::jsonb)
      into v_prev from cron.job where jobname in (select jsonb_object_keys(v_changes));
      update public.daily_cycle_settings set previous_cron = v_prev where id;
    end if;
    for v_job in select jobid, jobname from cron.job where jobname in (select jsonb_object_keys(v_changes)) loop
      if (v_changes -> v_job.jobname) ? 'schedule' then
        perform cron.alter_job(v_job.jobid, schedule := v_changes -> v_job.jobname ->> 'schedule');
      end if;
      if (v_changes -> v_job.jobname) ? 'active' then
        perform cron.alter_job(v_job.jobid, active := (v_changes -> v_job.jobname ->> 'active')::boolean);
      end if;
    end loop;
    perform cron.schedule('ofertix-daily-purge', '10 3 * * *', $c$select public.purge_daily_cycle(false)$c$);
    perform cron.schedule('ofertix-daily-auto-approve', '15 * * * *', $c$select public.auto_approve_daily_offers(null, false)$c$);
    perform cron.schedule('ofertix-daily-schedule', '20 * * * *', $c$select public.schedule_daily_publications(null, false)$c$);
    update public.daily_cycle_settings set enabled = true, updated_at = now() where id;
  else
    select previous_cron into v_prev from public.daily_cycle_settings where id;
    for v_job in select jobid, jobname from cron.job where v_prev ? jobname loop
      perform cron.alter_job(v_job.jobid, schedule := v_prev -> v_job.jobname ->> 'schedule', active := (v_prev -> v_job.jobname ->> 'active')::boolean);
    end loop;
    perform cron.unschedule(jobid) from cron.job where jobname in ('ofertix-daily-purge', 'ofertix-daily-auto-approve', 'ofertix-daily-schedule');
    update public.daily_cycle_settings set enabled = false, purge_enabled = false, auto_approve_enabled = false, previous_cron = null, updated_at = now() where id;
  end if;
  return jsonb_build_object('ok', true, 'enabled', p_enabled);
end;
$$;

-- Só o backend privilegiado (e o dono do banco, pelo SQL editor) executa estas funções.
revoke all on function public.schedule_daily_publications(date, boolean) from public, anon, authenticated;
revoke all on function public.daily_cycle_purge_targets(boolean) from public, anon, authenticated;
revoke all on function public.purge_daily_cycle(boolean, boolean, text, integer) from public, anon, authenticated;
revoke all on function public.auto_approve_daily_offers(date, boolean) from public, anon, authenticated;
revoke all on function public.daily_cycle_apply_cron(boolean) from public, anon, authenticated;
grant execute on function public.schedule_daily_publications(date, boolean) to service_role;
grant execute on function public.purge_daily_cycle(boolean, boolean, text, integer) to service_role;
grant execute on function public.auto_approve_daily_offers(date, boolean) to service_role;
grant execute on function public.daily_cycle_apply_cron(boolean) to service_role;
