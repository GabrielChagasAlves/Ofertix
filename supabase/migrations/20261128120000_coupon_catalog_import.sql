-- Importação periódica de cupons digitáveis do Mercado Livre a partir de catálogos públicos
-- (primeira fonte: Ofertas da China). Reaproveita coupon_sources / coupons / coupon_collection_runs,
-- que já existem no banco; aqui só entram os ajustes necessários e funções de importação. Idempotente.

-- 1) Validade, verificação e link de ativação passam a ser opcionais.
--    Cupom digitável não tem link de ativação; a fonte nem sempre informa validade (não se inventa data);
--    e o Ofertix não testa o código no checkout, portanto não há "verificado em".
alter table public.coupons alter column expires_at drop not null;
alter table public.coupons alter column activation_url drop not null;
alter table public.coupons alter column verified_at drop not null;

-- Motivo de mudanças automáticas de status, para só reverter o que a rotina mesma alterou
-- (nunca um cupom desativado manualmente).
alter table public.coupons add column if not exists status_reason text;
alter table public.coupons drop constraint if exists coupons_status_reason_check;
alter table public.coupons add constraint coupons_status_reason_check
  check (status_reason is null or status_reason in ('expired_by_date', 'missing_from_source'));

-- 2) Novo tipo de fonte: catálogo público de terceiros (não é parceiro nem feed autorizado).
alter table public.coupon_sources drop constraint if exists coupon_sources_source_type_check;
alter table public.coupon_sources add constraint coupon_sources_source_type_check
  check (source_type = any (array['official_api', 'authorized_feed', 'partner_feed', 'public_catalog']));

-- 3) Fonte cadastrada DESABILITADA. Só é ligada manualmente depois de o adaptador estar implementado.
insert into public.coupon_sources (source_key, marketplace, source_name, source_type, base_url, enabled)
values ('ofertachina_mercado_livre', 'mercado_livre', 'Ofertas da China', 'public_catalog', 'https://ofertachina.com.br/cupons', false)
on conflict (source_key) do nothing;

-- 4) Importação em lote, atômica por cupom. Entrada: jsonb com colunas de public.coupons.
--    - chave de dedupe = a mesma do índice coupons_source_market_code_uidx (maiúsculas, sem espaços);
--    - cupom novo entra como pending_review (único valor aceito: nada é ativado nem publicado pela rotina);
--    - cupom existente só é atualizado se content_hash mudou; status manual (disabled) é preservado;
--    - um cupom com erro não derruba o lote: o erro é devolvido em "errors".
create or replace function public.import_catalog_coupons(
  p_source_id uuid,
  p_items jsonb,
  p_default_status text default 'pending_review'
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_key text;
  v_existing public.coupons%rowtype;
  v_expires timestamptz;
  v_status text;
  v_reason text;
  v_inserted int := 0;
  v_updated int := 0;
  v_unchanged int := 0;
  v_errors jsonb := '[]'::jsonb;
begin
  -- A importação nunca ativa cupons: só entram (ou reabrem) em revisão.
  if p_default_status is distinct from 'pending_review' then
    raise exception 'p_default_status inválido: % (a importação só aceita pending_review)', p_default_status;
  end if;
  if not exists (select 1 from public.coupon_sources s where s.id = p_source_id) then
    raise exception 'Fonte de cupons não encontrada: %', p_source_id;
  end if;

  for v_item in select e.value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as e(value) loop
    begin
      v_key := upper(regexp_replace(trim(both from v_item->>'coupon_code'), '\s+', '', 'g'));
      if v_key is null or v_key = '' then
        raise exception 'coupon_code vazio';
      end if;
      v_expires := nullif(v_item->>'expires_at', '')::timestamptz;

      select c.* into v_existing
      from public.coupons c
      where c.source_id = p_source_id
        and c.marketplace = coalesce(v_item->>'marketplace', 'mercado_livre')
        and upper(regexp_replace(trim(both from c.coupon_code), '\s+', '', 'g')) = v_key
      for update;

      if not found then
        v_status := case when v_expires is not null and v_expires <= now() then 'expired' else p_default_status end;
        insert into public.coupons (
          source_id, marketplace, coupon_code, discount_type, discount_value, min_purchase_amount,
          max_discount_amount, starts_at, expires_at, activation_url, source_url, source_name, terms_text,
          status, status_reason, verified_at, last_seen_at, content_hash
        ) values (
          p_source_id,
          coalesce(v_item->>'marketplace', 'mercado_livre'),
          trim(both from v_item->>'coupon_code'),
          v_item->>'discount_type',
          (v_item->>'discount_value')::numeric,
          nullif(v_item->>'min_purchase_amount', '')::numeric,
          nullif(v_item->>'max_discount_amount', '')::numeric,
          nullif(v_item->>'starts_at', '')::timestamptz,
          v_expires,
          null,
          v_item->>'source_url',
          v_item->>'source_name',
          nullif(v_item->>'terms_text', ''),
          v_status,
          case when v_status = 'expired' then 'expired_by_date' else null end,
          null,
          now(),
          v_item->>'content_hash'
        );
        v_inserted := v_inserted + 1;
      else
        v_status := v_existing.status;
        v_reason := v_existing.status_reason;
        -- Voltou a aparecer na fonte: reverte só o que a própria rotina tinha desativado.
        if v_status = 'disabled' and v_reason = 'missing_from_source' then
          v_status := p_default_status; v_reason := null;
        end if;
        -- Validade ampliada (ou removida) na fonte: reabre só o que expirou por data.
        if v_status = 'expired' and v_reason = 'expired_by_date' and (v_expires is null or v_expires > now()) then
          v_status := p_default_status; v_reason := null;
        end if;
        if v_status in ('active', 'pending_review') and v_expires is not null and v_expires <= now() then
          v_status := 'expired'; v_reason := 'expired_by_date';
        end if;

        if v_existing.content_hash is distinct from (v_item->>'content_hash')
           or v_status is distinct from v_existing.status
           or v_reason is distinct from v_existing.status_reason then
          update public.coupons set
            discount_type = v_item->>'discount_type',
            discount_value = (v_item->>'discount_value')::numeric,
            min_purchase_amount = nullif(v_item->>'min_purchase_amount', '')::numeric,
            max_discount_amount = nullif(v_item->>'max_discount_amount', '')::numeric,
            starts_at = nullif(v_item->>'starts_at', '')::timestamptz,
            expires_at = v_expires,
            source_url = v_item->>'source_url',
            source_name = v_item->>'source_name',
            terms_text = nullif(v_item->>'terms_text', ''),
            content_hash = v_item->>'content_hash',
            status = v_status,
            status_reason = v_reason,
            last_seen_at = now(),
            updated_at = now()
          where id = v_existing.id;
          v_updated := v_updated + 1;
        else
          update public.coupons set last_seen_at = now() where id = v_existing.id;
          v_unchanged := v_unchanged + 1;
        end if;
      end if;
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('code', v_item->>'coupon_code', 'message', sqlerrm));
    end;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'updated', v_updated, 'unchanged', v_unchanged, 'errors', v_errors);
end;
$$;

-- 5) Expira por data (independe da fonte estar no ar).
create or replace function public.expire_catalog_coupons(p_source_id uuid)
returns int
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare v_count int;
begin
  with u as (
    update public.coupons
       set status = 'expired', status_reason = 'expired_by_date', updated_at = now()
     where source_id = p_source_id
       and status in ('active', 'pending_review')
       and expires_at is not null
       and expires_at <= now()
    returning 1
  )
  select count(*) into v_count from u;
  return v_count;
end;
$$;

-- 6) Cupons que deixaram de aparecer na fonte por mais que a carência são desativados (nunca apagados).
--    Só deve ser chamada depois de uma execução completa e sem erros.
create or replace function public.disable_missing_catalog_coupons(
  p_source_id uuid,
  p_run_started_at timestamptz,
  p_grace interval default interval '48 hours'
)
returns int
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare v_count int;
begin
  with u as (
    update public.coupons
       set status = 'disabled', status_reason = 'missing_from_source', updated_at = now()
     where source_id = p_source_id
       and status in ('active', 'pending_review')
       and last_seen_at < p_run_started_at - p_grace
    returning 1
  )
  select count(*) into v_count from u;
  return v_count;
end;
$$;

-- Execução somente pelo backend (service_role), nunca por anon/authenticated.
revoke all on function public.import_catalog_coupons(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.expire_catalog_coupons(uuid) from public, anon, authenticated;
revoke all on function public.disable_missing_catalog_coupons(uuid, timestamptz, interval) from public, anon, authenticated;
grant execute on function public.import_catalog_coupons(uuid, jsonb, text) to service_role;
grant execute on function public.expire_catalog_coupons(uuid) to service_role;
grant execute on function public.disable_missing_catalog_coupons(uuid, timestamptz, interval) to service_role;
