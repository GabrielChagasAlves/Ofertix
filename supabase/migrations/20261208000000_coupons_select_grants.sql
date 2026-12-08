-- A política de leitura da tela de Cupons não bastava: faltava o GRANT de SELECT ao papel `authenticated`
-- (erro "permission denied for table coupons"). Escrita continua só pela RPC set_coupon_status e pelas funções.
grant select on public.coupons to authenticated;
grant select on public.coupon_publications to authenticated;
revoke insert, update, delete, truncate, references, trigger on public.coupon_publish_settings from authenticated;
