-- Tela de Cupons + envio gradual de cupons ao Telegram.
-- Segurança: cupons continuam nascendo em `pending_review`; NADA é enviado até alguém aprovar (status `active`).

-- 1) Leitura pelo app (antes a tabela tinha RLS sem nenhuma política, então o front não enxergava os cupons).
drop policy if exists "users read coupons by screen" on public.coupons;
create policy "users read coupons by screen" on public.coupons
  for select to authenticated using (( select public.has_ofertix_permission('screen.coupons') ));

drop policy if exists "users read coupon publications by screen" on public.coupon_publications;
create policy "users read coupon publications by screen" on public.coupon_publications
  for select to authenticated using (( select public.has_ofertix_permission('screen.coupons') ));

-- 2) Aprovação/desativação pelo app (única porta de escrita: valida permissão e transições permitidas).
create or replace function public.set_coupon_status(p_ids uuid[], p_status text)
returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if not public.has_ofertix_permission('coupons.manage') then
    raise exception 'Sem permissão para gerenciar cupons.' using errcode = '42501';
  end if;
  if p_status not in ('active', 'disabled', 'pending_review') then
    raise exception 'Status inválido.' using errcode = '22023';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then
    raise exception 'Informe de 1 a 500 cupons.' using errcode = '22023';
  end if;
  update public.coupons c set
      status = p_status,
      verified_at = case when p_status = 'active' then now() else c.verified_at end,
      status_reason = null,
      updated_at = now()
    where c.id = any(p_ids)
      and (
        (p_status = 'active'  and c.status in ('pending_review', 'disabled') and (c.expires_at is null or c.expires_at > now()))
        or (p_status = 'disabled' and c.status in ('pending_review', 'active'))
        or (p_status = 'pending_review' and c.status = 'disabled')
      );
  get diagnostics v_n = row_count;
  if p_status = 'disabled' then
    update public.coupon_publications set status = 'cancelled', error_message = 'Cupom desativado.', updated_at = now()
      where coupon_id = any(p_ids) and status in ('pending', 'failed');
  end if;
  return v_n;
end $$;
revoke all on function public.set_coupon_status(uuid[], text) from public, anon;
grant execute on function public.set_coupon_status(uuid[], text) to authenticated;

-- 3) Ritmo do envio (uma linha só). Padrão: no máximo 8 cupons por grupo por dia, com 90 min entre um e outro.
create table if not exists public.coupon_publish_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  daily_limit_per_channel integer not null default 8 check (daily_limit_per_channel between 1 and 50),
  min_interval_minutes integer not null default 90 check (min_interval_minutes between 5 and 720),
  updated_at timestamptz not null default now()
);
insert into public.coupon_publish_settings (id) values (true) on conflict do nothing;
alter table public.coupon_publish_settings enable row level security;
drop policy if exists "users read coupon publish settings" on public.coupon_publish_settings;
create policy "users read coupon publish settings" on public.coupon_publish_settings
  for select to authenticated using (( select public.has_ofertix_permission('screen.coupons') ));

-- 4) Segredo do agendador (gerado aqui; o valor nunca aparece no código nem em log).
insert into public.automation_secrets (name, secret)
select 'coupon_publisher', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
where not exists (select 1 from public.automation_secrets where name = 'coupon_publisher');

-- 5) Agendamento: a cada 15 min dentro da janela 08:00–22:00 (São Paulo) = 11:00–01:59 UTC.
--    A função decide se é hora de enviar (intervalo mínimo e limite diário por grupo).
do $$
begin
  perform cron.unschedule('ofertix-coupon-publisher') where exists (select 1 from cron.job where jobname = 'ofertix-coupon-publisher');
  perform cron.schedule('ofertix-coupon-publisher', '*/15 11-23,0,1 * * *', $cmd$
    select net.http_post(
      url := 'https://pndbombvfrxpyqnraqsy.supabase.co/functions/v1/coupon-telegram-publisher',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-ofertix-cron-secret', (select secret from public.automation_secrets where name = 'coupon_publisher' limit 1)),
      body := '{}'::jsonb, timeout_milliseconds := 60000) as request_id;
  $cmd$);
end $$;
