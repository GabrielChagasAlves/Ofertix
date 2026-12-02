-- Teste das funções de importação de cupons. Roda tudo dentro de uma transação e termina em ROLLBACK:
-- não deixa dados no banco. Pré-requisito: migration 20261128120000_coupon_catalog_import aplicada.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/coupon_import.sql
begin;

do $$
declare
  v_src uuid;
  r jsonb;
  n int;
  v_row public.coupons%rowtype;
begin
  select id into v_src from public.coupon_sources where source_key = 'ofertachina_mercado_livre';
  if v_src is null then raise exception 'FAIL: fonte semeada não encontrada'; end if;

  -- 1) inserção: validade futura, sem validade, e já vencida
  r := public.import_catalog_coupons(v_src, jsonb_build_array(
    jsonb_build_object('coupon_code','TESTE-A','discount_type','percentage','discount_value',20,'expires_at','2099-12-31T23:59:59-03:00','source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h1'),
    jsonb_build_object('coupon_code','TESTE-B','discount_type','fixed_amount','discount_value',80,'min_purchase_amount',1000,'source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h2'),
    jsonb_build_object('coupon_code','TESTE-C','discount_type','percentage','discount_value',5,'expires_at','2020-01-01T00:00:00Z','source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h3')
  ));
  if (r->>'inserted')::int <> 3 or jsonb_array_length(r->'errors') <> 0 then raise exception 'FAIL 1: %', r; end if;
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-A';
  if v_row.status <> 'pending_review' then raise exception 'FAIL 1: novo cupom deve entrar como pending_review, veio %', v_row.status; end if;
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-B';
  if v_row.expires_at is not null then raise exception 'FAIL 1: validade desconhecida deve ficar null'; end if;
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-C';
  if v_row.status <> 'expired' or v_row.status_reason <> 'expired_by_date' then raise exception 'FAIL 1: cupom vencido deve entrar expired'; end if;

  -- 2) idempotência: repetir a mesma carga não cria nem altera nada
  r := public.import_catalog_coupons(v_src, jsonb_build_array(
    jsonb_build_object('coupon_code','TESTE-A','discount_type','percentage','discount_value',20,'expires_at','2099-12-31T23:59:59-03:00','source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h1'),
    jsonb_build_object('coupon_code','TESTE-B','discount_type','fixed_amount','discount_value',80,'min_purchase_amount',1000,'source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h2')
  ));
  select count(*) into n from public.coupons where source_id = v_src;
  if (r->>'inserted')::int <> 0 or (r->>'unchanged')::int <> 2 or n <> 3 then raise exception 'FAIL 2: % / total %', r, n; end if;

  -- 3) atualização + dedupe sem diferenciar maiúsculas/minúsculas e espaços
  r := public.import_catalog_coupons(v_src, jsonb_build_array(
    jsonb_build_object('coupon_code',' teste-a ','discount_type','percentage','discount_value',25,'expires_at','2099-12-31T23:59:59-03:00','source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h1b')
  ));
  select count(*) into n from public.coupons where source_id = v_src;
  select * into v_row from public.coupons where source_id = v_src and upper(coupon_code) = 'TESTE-A';
  if (r->>'updated')::int <> 1 or (r->>'inserted')::int <> 0 or n <> 3 or v_row.discount_value <> 25 or v_row.coupon_code <> 'TESTE-A' then
    raise exception 'FAIL 3: % / total % / %', r, n, v_row.discount_value;
  end if;

  -- 4) erro em um cupom não derruba o lote (desconto 0 viola o check) e é reportado
  r := public.import_catalog_coupons(v_src, jsonb_build_array(
    jsonb_build_object('coupon_code','TESTE-RUIM','discount_type','percentage','discount_value',0,'source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','x'),
    jsonb_build_object('coupon_code','TESTE-D','discount_type','percentage','discount_value',10,'source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h4')
  ));
  if (r->>'inserted')::int <> 1 or jsonb_array_length(r->'errors') <> 1 then raise exception 'FAIL 4: %', r; end if;

  -- 5) cupom desativado manualmente continua desativado ao reaparecer na fonte
  update public.coupons set status = 'disabled', status_reason = null where source_id = v_src and coupon_code = 'TESTE-D';
  r := public.import_catalog_coupons(v_src, jsonb_build_array(
    jsonb_build_object('coupon_code','TESTE-D','discount_type','percentage','discount_value',10,'source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h4')
  ));
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-D';
  if v_row.status <> 'disabled' then raise exception 'FAIL 5: desativação manual foi revertida'; end if;

  -- 6) ausentes: desativa só depois da carência; ao reaparecer, volta
  update public.coupons set last_seen_at = now() - interval '5 days' where source_id = v_src and coupon_code = 'TESTE-B';
  n := public.disable_missing_catalog_coupons(v_src, now());
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-B';
  if n <> 1 or v_row.status <> 'disabled' or v_row.status_reason <> 'missing_from_source' then raise exception 'FAIL 6a: n=% status=%', n, v_row.status; end if;
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-A';
  if v_row.status <> 'pending_review' then raise exception 'FAIL 6b: cupom visto recentemente foi desativado'; end if;
  r := public.import_catalog_coupons(v_src, jsonb_build_array(
    jsonb_build_object('coupon_code','TESTE-B','discount_type','fixed_amount','discount_value',80,'min_purchase_amount',1000,'source_url','https://ofertachina.com.br/cupons','source_name','Ofertas da China','content_hash','h2')
  ));
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-B';
  if v_row.status <> 'pending_review' or v_row.status_reason is not null then raise exception 'FAIL 6c: não reativou ao reaparecer'; end if;

  -- 7) expiração por data
  update public.coupons set expires_at = now() - interval '1 hour' where source_id = v_src and coupon_code = 'TESTE-A';
  n := public.expire_catalog_coupons(v_src);
  select * into v_row from public.coupons where source_id = v_src and coupon_code = 'TESTE-A';
  if n <> 1 or v_row.status <> 'expired' then raise exception 'FAIL 7: n=% status=%', n, v_row.status; end if;

  -- 8) permissões: anon/authenticated não executam as funções
  if has_function_privilege('anon', 'public.import_catalog_coupons(uuid,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'public.import_catalog_coupons(uuid,jsonb,text)', 'execute') then
    raise exception 'FAIL 8: função exposta a anon/authenticated';
  end if;

  -- 9) a importação não aceita ativar cupons
  begin
    perform public.import_catalog_coupons(v_src, '[]'::jsonb, 'active');
    raise exception 'FAIL 9: p_default_status active deveria ser recusado';
  exception when others then
    if sqlerrm like 'FAIL 9%' then raise; end if;
  end;

  raise notice 'OK: todos os testes de importação de cupons passaram';
end $$;

rollback;
