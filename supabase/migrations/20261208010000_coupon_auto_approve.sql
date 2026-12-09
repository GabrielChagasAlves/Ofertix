-- Aprovador automático de cupons: mantém uma "fila" de cupons aprovados e ainda não enviados, MISTURANDO perfis
-- para não ficar só com descontos altos (que exigem compras caras) nem só com descontos baixos.
--
-- Perfis (pelo valor mínimo de compra exigido):
--   baixo  : sem mínimo ou até R$ 100   (alcance amplo, fácil de usar)     -> 50% da fila
--   médio  : mínimo até R$ 300                                              -> 30%
--   alto   : mínimo acima de R$ 300 (descontos grandes em compras caras)    -> 20%
-- Dentro de cada perfil alterna o maior e o menor desconto, para variar. Perfil sem candidatos cede a vaga aos outros.
alter table public.coupons add column if not exists auto_approved boolean not null default false;

create table if not exists public.coupon_auto_approve_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  pool_target integer not null default 16 check (pool_target between 1 and 200),   -- aprovados aguardando envio
  share_low numeric not null default 0.5 check (share_low between 0 and 1),
  share_mid numeric not null default 0.3 check (share_mid between 0 and 1),
  min_hours_left integer not null default 12 check (min_hours_left between 1 and 720),
  min_pct numeric not null default 10 check (min_pct >= 0),       -- desconto efetivo mínimo (%)
  updated_at timestamptz not null default now()
);
insert into public.coupon_auto_approve_settings (id) values (true) on conflict do nothing;
alter table public.coupon_auto_approve_settings enable row level security;
drop policy if exists "users read coupon auto approve settings" on public.coupon_auto_approve_settings;
create policy "users read coupon auto approve settings" on public.coupon_auto_approve_settings
  for select to authenticated using (( select public.has_ofertix_permission('screen.coupons') ));
grant select on public.coupon_auto_approve_settings to authenticated;
revoke insert, update, delete, truncate, references, trigger on public.coupon_auto_approve_settings from authenticated;

create or replace function public._auto_approve_coupons(p_dry boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.coupon_auto_approve_settings;
  v_channels integer;
  v_pool integer;
  v_need integer;
  v_low integer; v_mid integer; v_high integer;
  v_ids uuid[];
  v_picked jsonb;
begin
  select * into s from public.coupon_auto_approve_settings where id;
  if not found or not s.enabled then return jsonb_build_object('ok', true, 'skipped', 'desabilitado'); end if;

  select count(*) into v_channels from public.channels where active and auto_publish and type = 'telegram';
  -- fila atual: aprovados que ainda não foram publicados em nenhum grupo
  select count(*) into v_pool from public.coupons c
   where c.status = 'active'
     and not exists (select 1 from public.coupon_publications p where p.coupon_id = c.id);  -- mesma definição do publicador: nunca publicado em nenhum grupo
  v_need := greatest(s.pool_target - v_pool, 0);
  if v_need = 0 then return jsonb_build_object('ok', true, 'skipped', 'fila_cheia', 'pool', v_pool); end if;

  v_low  := ceil(v_need * s.share_low);
  v_mid  := least(ceil(v_need * s.share_mid), v_need - v_low);
  v_high := v_need - v_low - v_mid;

  create temp table _cand on commit drop as
  with base as (
    select c.id, c.coupon_code, c.discount_type, c.discount_value, c.min_purchase_amount, c.max_discount_amount, c.expires_at,
      case when c.min_purchase_amount is null or c.min_purchase_amount <= 100 then 'baixo'
           when c.min_purchase_amount <= 300 then 'medio' else 'alto' end as tier,
      case when c.discount_type = 'percentage' then c.discount_value
           else c.discount_value / nullif(greatest(coalesce(c.min_purchase_amount, 0), c.discount_value), 0) * 100 end as eff_pct
    from public.coupons c
    where c.status = 'pending_review'
      and c.coupon_code ~ '^[A-Za-z0-9_-]{3,40}$'
      and c.last_seen_at >= now() - interval '48 hours'
      and (c.expires_at is null or c.expires_at > now() + make_interval(hours => s.min_hours_left))
      and (c.starts_at is null or c.starts_at <= now())
      -- um código só entra uma vez (o mais vantajoso)
      and not exists (select 1 from public.coupons a where a.status = 'active' and upper(a.coupon_code) = upper(c.coupon_code))
  ), ok as (select * from base where eff_pct >= s.min_pct and eff_pct <= 60)  -- descarta ofertas boas demais (vale/cupom pessoal),
  dedup as (select distinct on (upper(coupon_code)) * from ok order by upper(coupon_code), eff_pct desc, expires_at desc),
  ranked as (
    select d.*,
      row_number() over (partition by tier order by eff_pct desc, expires_at desc) as r_hi,
      row_number() over (partition by tier order by eff_pct asc,  expires_at desc) as r_lo
    from dedup d
  )
  -- alterna extremos: 1º maior, 1º menor, 2º maior, 2º menor...
  select *, (least(r_hi, r_lo) * 2 - case when r_hi <= r_lo then 1 else 0 end) as variety_rank from ranked;

  create temp table _pick on commit drop as
  with q as (
    select id, tier, variety_rank,
      row_number() over (partition by tier order by variety_rank) as pos from _cand
  ), quota as (
    select id from q where (tier = 'baixo' and pos <= v_low) or (tier = 'medio' and pos <= v_mid) or (tier = 'alto' and pos <= v_high)
  ), spare as (   -- vagas não preenchidas por falta de candidatos vão para quem sobrou
    select id from _cand where id not in (select id from quota) order by variety_rank, eff_pct desc
    limit greatest(v_need - (select count(*) from quota), 0)
  )
  select id from quota union select id from spare;

  select array_agg(id), jsonb_agg(jsonb_build_object('code', c.coupon_code, 'tier', c.tier, 'discount', c.discount_value, 'type', c.discount_type, 'min', c.min_purchase_amount, 'eff_pct', round(c.eff_pct, 1)) order by c.tier, c.eff_pct desc)
    into v_ids, v_picked from _cand c join _pick p using (id);

  if not p_dry and v_ids is not null then
    update public.coupons set status = 'active', verified_at = now(), auto_approved = true, status_reason = null, updated_at = now()
     where id = any(v_ids) and status = 'pending_review';
  end if;
  return jsonb_build_object('ok', true, 'dry_run', p_dry, 'pool_before', v_pool, 'need', v_need, 'approved', coalesce(cardinality(v_ids), 0), 'picked', coalesce(v_picked, '[]'::jsonb));
end $$;
revoke all on function public._auto_approve_coupons(boolean) from public, anon, authenticated;

-- Cron (sem checagem de usuário).
create or replace function public.auto_approve_coupons() returns jsonb language sql security definer set search_path = public as
$$ select public._auto_approve_coupons(false) $$;
revoke all on function public.auto_approve_coupons() from public, anon, authenticated;

-- Botão da tela (exige permissão de gerenciar cupons).
create or replace function public.run_coupon_auto_approve(p_dry boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_ofertix_permission('coupons.manage') then
    raise exception 'Sem permissão para gerenciar cupons.' using errcode = '42501';
  end if;
  return public._auto_approve_coupons(p_dry);
end $$;
revoke all on function public.run_coupon_auto_approve(boolean) from public, anon;
grant execute on function public.run_coupon_auto_approve(boolean) to authenticated;

-- Hora cheia + 40 min, de 07:40 a 21:40 (São Paulo) = 10:40–00:40 UTC.
do $$ begin
  perform cron.unschedule('ofertix-coupon-auto-approve') where exists (select 1 from cron.job where jobname = 'ofertix-coupon-auto-approve');
  perform cron.schedule('ofertix-coupon-auto-approve', '40 10-23,0 * * *', 'select public.auto_approve_coupons()');
end $$;
