-- Leitura e gravação seguras das configurações operacionais pela tela de Configurações.
create or replace function public.get_ops_settings()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_ofertix_permission('screen.settings') then raise exception 'Sem permissão' using errcode = '42501'; end if;
  return jsonb_build_object(
    'coupon_publish', (select to_jsonb(s) - 'id' from public.coupon_publish_settings s limit 1),
    'coupon_auto_approve', (select to_jsonb(s) - 'id' from public.coupon_auto_approve_settings s limit 1),
    'daily_cycle', (select jsonb_build_object('daily_limit_per_category', d.daily_limit_per_category, 'auto_approve_min_discount', d.auto_approve_min_discount, 'publish_window_start', to_char(d.publish_window_start,'HH24:MI'), 'publish_window_end', to_char(d.publish_window_end,'HH24:MI')) from public.daily_cycle_settings d limit 1)
  );
end $$;

create or replace function public.save_ops_settings(p_values jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare c jsonb := p_values->'coupon_publish'; a jsonb := p_values->'coupon_auto_approve'; d jsonb := p_values->'daily_cycle';
begin
  if not public.has_ofertix_permission('screen.settings') then raise exception 'Sem permissão' using errcode = '42501'; end if;
  if c is not null then
    update public.coupon_publish_settings set
      enabled = coalesce((c->>'enabled')::boolean, enabled),
      daily_limit_per_channel = greatest(1, least(100, coalesce((c->>'daily_limit_per_channel')::int, daily_limit_per_channel))),
      min_interval_minutes = greatest(15, least(1440, coalesce((c->>'min_interval_minutes')::int, min_interval_minutes))),
      updated_at = now()
    where true;
  end if;
  if a is not null then
    update public.coupon_auto_approve_settings set
      enabled = coalesce((a->>'enabled')::boolean, enabled),
      pool_target = greatest(2, least(60, coalesce((a->>'pool_target')::int, pool_target))),
      share_low = greatest(0, least(1, coalesce((a->>'share_low')::numeric, share_low))),
      share_mid = greatest(0, least(1, coalesce((a->>'share_mid')::numeric, share_mid))),
      min_hours_left = greatest(0, least(168, coalesce((a->>'min_hours_left')::int, min_hours_left))),
      min_pct = greatest(0, least(90, coalesce((a->>'min_pct')::numeric, min_pct))),
      updated_at = now()
    where true;
  end if;
  if d is not null then
    update public.daily_cycle_settings set
      daily_limit_per_category = greatest(1, least(500, coalesce((d->>'daily_limit_per_category')::int, daily_limit_per_category))),
      auto_approve_min_discount = greatest(0, least(90, coalesce((d->>'auto_approve_min_discount')::numeric, auto_approve_min_discount))),
      publish_window_start = coalesce((d->>'publish_window_start')::time, publish_window_start),
      publish_window_end = coalesce((d->>'publish_window_end')::time, publish_window_end),
      updated_at = now()
    where true;
  end if;
end $$;

revoke all on function public.get_ops_settings() from public, anon;
revoke all on function public.save_ops_settings(jsonb) from public, anon;
grant execute on function public.get_ops_settings() to authenticated;
grant execute on function public.save_ops_settings(jsonb) to authenticated;
