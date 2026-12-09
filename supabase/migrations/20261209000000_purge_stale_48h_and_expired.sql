-- Cupons vencidos ou não vistos há mais de 48 h, e produtos não vistos há mais de 48 h, somem do Ofertix.
-- Estende os alvos do apagador do ciclo diário e roda de hora em hora (antes: uma vez por dia, 00:10 de SP).
create or replace function public.daily_cycle_purge_targets(p_legacy boolean)
 returns table(kind text, id uuid)
 language sql stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with t as (select public.daily_cycle_today() as today),
  busy as (
    select o.product_id, cp.offer_id from public.channel_publications cp join public.offers o on o.id = cp.offer_id
    where cp.status = 'publishing' and cp.updated_at > now() - interval '30 minutes'
  ),
  busy_coupons as (select coupon_id from public.coupon_publications where status = 'publishing' and updated_at > now() - interval '30 minutes'),
  stale_products as (select sp.id from public.products sp where sp.last_seen_at < now() - interval '48 hours')
  select 'product', p.id from public.products p, t
   where (case when p_legacy then p.publish_date is null
               else (p.publish_date < t.today or p.last_seen_at < now() - interval '48 hours') end)
     and p.id not in (select product_id from busy)
  union all
  select 'offer', o.id from public.offers o, t
   where (case when p_legacy then o.publish_date is null
               else (o.publish_date < t.today or o.product_id in (select id from stale_products)) end)
     and o.id not in (select offer_id from busy)
     and o.product_id not in (select product_id from busy)
  union all
  select 'coupon', c.id from public.coupons c, t
   where (case when p_legacy then c.publish_date is null
               else (c.publish_date < t.today or c.expires_at < now() or c.last_seen_at < now() - interval '48 hours') end)
     and c.id not in (select coupon_id from busy_coupons)
$function$;

do $$ begin
  perform cron.unschedule('ofertix-stale-purge') where exists (select 1 from cron.job where jobname = 'ofertix-stale-purge');
  perform cron.schedule('ofertix-stale-purge', '50 * * * *', 'select public.purge_daily_cycle(false, false, null, 1000)');
end $$;
