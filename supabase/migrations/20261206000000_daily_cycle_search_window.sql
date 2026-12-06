-- Aplicada em produção em 2026-12-05. Busca Shopee 01:00-04:55 (SP), aprovação 05:15-23:15, classificador antigo desligado.
select cron.alter_job((select jobid from cron.job where jobname='ofertix-offer-auto-classifier'), active := false);
select cron.alter_job((select jobid from cron.job where jobname='ofertix-shopee-sync'), schedule := '*/10 4-7 * * *');
select cron.alter_job((select jobid from cron.job where jobname='ofertix-shopee-sync-offset'), schedule := '5-59/10 4-7 * * *');
select cron.alter_job((select jobid from cron.job where jobname='ofertix-daily-auto-approve'), schedule := '15 0-2,8-23 * * *');
update public.daily_cycle_settings set rollover_hour = 6, updated_at = now() where id;
do $m$
declare d text;
begin
  select pg_get_functiondef('public.daily_cycle_apply_cron(boolean)'::regprocedure) into d;
  d := replace(d, '''*/10 23,0-2 * * *''', '''*/10 4-7 * * *''');
  d := replace(d, '''5-59/10 23,0-2 * * *''', '''5-59/10 4-7 * * *''');
  d := replace(d, '''15 * * * *''', '''15 0-2,8-23 * * *''');
  execute d;
end $m$;
