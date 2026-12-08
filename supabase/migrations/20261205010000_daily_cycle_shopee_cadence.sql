-- Shopee: a função shopee-sync lê 1 lote (250 itens) por execução. Para ampliar a busca da noite sem alterar a função
-- implantada, as execuções ficam a cada 5 minutos entre 20:00 e 23:55 (São Paulo = 23:00-02:55 UTC): ~48 lotes/noite.
-- A própria função recusa execuções sobrepostas (RUN_ALREADY_ACTIVE).
create or replace function public.daily_cycle_apply_cron(p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_prev jsonb;
  v_job record;
  v_changes constant jsonb := jsonb_build_object(
    'ofertix-mercado-livre-sync', jsonb_build_object('active', false),
    'ofertix-mercado-livre-sync-offset', jsonb_build_object('active', false),
    'ofertix-shopee-sync', jsonb_build_object('schedule', '*/10 23,0-2 * * *'),
    'ofertix-shopee-sync-offset', jsonb_build_object('schedule', '5-59/10 23,0-2 * * *'));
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
revoke all on function public.daily_cycle_apply_cron(boolean) from public, anon, authenticated;
grant execute on function public.daily_cycle_apply_cron(boolean) to service_role;
