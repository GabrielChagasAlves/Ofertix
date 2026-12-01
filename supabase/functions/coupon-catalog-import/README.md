# coupon-catalog-import

Importa periodicamente cupons **digitáveis** do Mercado Livre publicados em um catálogo público
(primeira fonte: <https://ofertachina.com.br/cupons>) para as tabelas de cupons do Ofertix
(`coupon_sources`, `coupons`, `coupon_collection_runs`).

## Estado atual (leia antes de ligar)

| Parte | Estado |
| --- | --- |
| Migration, funções SQL, validação, dedupe, expiração, logs, edge function | Pronto e testado. **Migration ainda NÃO aplicada; função ainda NÃO publicada** |
| Adaptador da Ofertas da China (`_shared/coupon-import/ofertachina.ts`) | Pronto, escrito sobre a resposta JSON real (`items`, `total`, `page`, `per_page`) |
| URL do endpoint JSON | **A configurar** em `OFERTACHINA_COUPONS_API_URL` (DevTools > Network > Fetch/XHR > *Request URL*) |
| Fonte em `coupon_sources` | Criada **desabilitada** (`enabled = false`) |

## Fonte: formato e regras

- Cada item traz `store.slug`, `code`, `discount_type` (`percentage` | `fixed` -> `fixed_amount`), `discount_value`,
  `minimum_purchase_value`, `max_discount_value`, `expires_at`, `is_active`, `remaining_uses`, `discount_currency`.
- Mercado Livre = `store.slug === "mercadolivre"`. Item sem loja ou de outra loja (ex.: `aliexpress`) é ignorado.
- Só entra cupom com `code` digitável. Ignorados e contados no log: sem código, código inválido, inativo
  (`is_active = false`), esgotado (`remaining_uses = 0`), moeda diferente de BRL, e descrição que indica ativação
  individual/resgate na conta (a fonte não tem um campo para isso, então só o texto é usado).
- Valores e validade são os retornados: `expires_at` nulo continua `null`; nada é deduzido. `minimum_purchase_value = 0`
  vira "sem compra mínima" (`null`). O texto original da descrição vai em `terms_text`.
- **Paginação:** a página 1 informa `total` e `per_page`; o número de páginas é `ceil(total / per_page)` (267 / 50 = 6).
  Se qualquer página falhar, vier vazia, vier trocada ou o teto de 20 páginas for atingido, a leitura é
  *incompleta*: o que foi lido é gravado, mas **nenhum cupom é marcado como ausente** e a execução fica `partial`.
- **Respeito à fonte:** `robots.txt` conferido (página e API), User-Agent identificado, 2 s entre páginas, sem nova
  tentativa em erro ou HTTP 429, e intervalo mínimo de 120 min entre consultas (conta também as que falharam).
- Cupons importados entram como `pending_review`; nenhuma linha é criada em `coupon_publications`.

## O que a rotina faz

1. Confere o `robots.txt` e lê todas as páginas do JSON (timeout 15 s por requisição, pausa entre páginas).
2. Traduz para `RawCatalogCoupon[]` (adaptador `ofertachina.ts`).
3. Valida (`prepare.ts`): só entra cupom do Mercado Livre **com código digitável**, desconto numérico
   (o schema exige `discount_value > 0`) e que não dependa de ativação individual. Vencidos são ignorados.
   Palavras que só repetem título/descrição/categoria não são aceitas como código.
4. Grava via `public.import_catalog_coupons` (atômico por cupom; um erro não derruba o lote).
5. Expira por data e desativa cupons ausentes da fonte por mais de 48 h (`status = 'disabled'`,
   `status_reason = 'missing_from_source'`). Nunca apaga.
6. Registra tudo em `coupon_collection_runs` (`items_seen`, `coupons_inserted`, `coupons_updated`,
   `metadata` com ignorados por motivo, não alterados, expirados, desativados e erros).

Regras de segurança dos dados: falha da fonte, página vazia ou erro de banco **não** desativam nada;
cupom desativado manualmente continua desativado; validade desconhecida fica `expires_at = null`
(o texto original vai em `terms_text`); nenhum código é testado no checkout do Mercado Livre.

Cupons novos entram como **`pending_review`**, e nenhuma linha é criada em `coupon_publications`.
Para entrarem como `active`, defina o secret `COUPON_IMPORT_DEFAULT_STATUS=active` na função
(não recomendado antes de existir uma etapa de aprovação para cupons).

## Configurar

1. Aplicar a migration `supabase/migrations/20261128120000_coupon_catalog_import.sql`
   (`supabase db push` ou pelo painel). Ela torna `expires_at`, `activation_url` e `verified_at` opcionais,
   adiciona `status_reason`, o tipo de fonte `public_catalog`, as 3 funções e cadastra a fonte desabilitada.
2. Criar o segredo da rotina (mesmo padrão das outras funções):
   ```sql
   insert into public.automation_secrets (name, secret)
   values ('coupon_catalog_import', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
   on conflict (name) do nothing;
   ```
3. Publicar a função: `supabase functions deploy coupon-catalog-import`.
4. Variáveis de ambiente (já fornecidas pelo Supabase: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).
   - `OFERTACHINA_COUPONS_API_URL` (obrigatória): URL https do endpoint JSON da lista de cupons.
   - `OFERTACHINA_PAGE_PARAM` (padrão `page`): nome do parâmetro de página; só ele é alterado entre as páginas.
   - `COUPON_IMPORT_MIN_INTERVAL_MINUTES` (padrão 120, mínimo 15) e `COUPON_IMPORT_PAGE_DELAY_MS` (padrão 2000, mínimo 1000).
   - Opcional: `COUPON_IMPORT_DEFAULT_STATUS` (`pending_review` por padrão, ou `active`).

## Testar

```bash
npm run test:coupons                  # 37 testes (fixture real da página 1), sem internet e sem banco
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/coupon_import.sql   # funções SQL; termina em ROLLBACK
```

Execução de teste sem gravar nada (depois do deploy e de configurar `OFERTACHINA_COUPONS_API_URL`):

```bash
curl -X POST "$SUPABASE_URL/functions/v1/coupon-catalog-import" \
  -H "x-ofertix-cron-secret: $SEGREDO" -H "Content-Type: application/json" -d '{"dry_run": true}'
```

## Agendar (a cada 6 horas, depois de ligar a fonte)

```sql
update public.coupon_sources set enabled = true where source_key = 'ofertachina_mercado_livre';

select cron.schedule(
  'ofertix-coupon-catalog-import', '20 */6 * * *',
  $$select net.http_post(
      url := 'https://pndbombvfrxpyqnraqsy.supabase.co/functions/v1/coupon-catalog-import',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-ofertix-cron-secret', (select secret from public.automation_secrets where name = 'coupon_catalog_import' limit 1)),
      body := '{}'::jsonb, timeout_milliseconds := 60000)$$
);
```

## Verificar a importação

```sql
-- últimas execuções
select started_at, status, items_seen, coupons_inserted, coupons_updated, error_message, metadata
from public.coupon_collection_runs order by started_at desc limit 5;

-- cupons importados
select coupon_code, discount_type, discount_value, min_purchase_amount, max_discount_amount,
       expires_at, status, status_reason, last_seen_at
from public.coupons where marketplace = 'mercado_livre' order by created_at desc limit 50;

-- estado da fonte
select source_key, enabled, last_checked_at, last_success_at, last_error from public.coupon_sources;
```

## Pontos de atenção

- As tabelas de cupons já existiam no banco, mas **não estavam nas migrations do repositório**; esta migration
  parte do schema real do projeto `Ofertix`.
- Os cron jobs `publication-worker`, `offer-auto-classifier` e `shopee-price-refresh` chamam funções que não estão
  no repositório. Se o `publication-worker` publicar cupons, confirme que ele respeita `status = 'active'`.
- Tabelas de cupons têm RLS sem políticas de leitura: só o `service_role` acessa. Uma tela de aprovação de cupons
  exigiria políticas no padrão `has_ofertix_permission(...)`.
- Termos de uso: a fonte é um site de terceiros. Confirme que a coleta periódica é aceitável para eles.
