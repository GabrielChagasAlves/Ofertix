# coupon-catalog-import

> **Atualização (02/12/2026):** a consulta por API feita pelo servidor foi bloqueada pela fonte (HTTP 503 no dry run) e
> a coleta passou a ser feita pela extensão Ofertix Collector: veja `docs/extension-ofertachina/README.md` e a função
> `coupon-extension-import` (ainda não publicada). A migration já foi aplicada; esta função permanece publicada, com a
> fonte desabilitada e sem uso.


Importa periodicamente cupons **digitáveis** do Mercado Livre publicados em um catálogo público
(primeira fonte: <https://ofertachina.com.br/cupons>) para as tabelas de cupons do Ofertix
(`coupon_sources`, `coupons`, `coupon_collection_runs`).

## Estado atual (leia antes de ligar)

| Parte | Estado |
| --- | --- |
| Migration, funções SQL, validação, dedupe, expiração, logs, edge function | **Migration `20261128120000` aplicada** no Supabase (projeto `pndbombvfrxpyqnraqsy`). A função `coupon-catalog-import` está **publicada, porém sem uso** (nenhum cron a chama; verify_jwt desligado, protegida por segredo). |
| Adaptador da Ofertas da China (`_shared/coupon-import/ofertachina.ts`) | Pronto, escrito sobre a resposta JSON real (`items`, `total`, `page`, `per_page`) e a paginação por `skip`/`limit` |
| URL do endpoint JSON | `https://ofertachina.com.br/api/coupons?status=active&skip=0&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc` (Request URL do DevTools, HTTP 200). O segredo `OFERTACHINA_COUPONS_API_URL` está configurado, mas o dry run recebeu **HTTP 503 da fonte**; por isso esta rota por servidor não é usada. |
| Fonte em `coupon_sources` | `ofertachina_mercado_livre` criada e **permanece desabilitada** (`enabled = false`). Nenhuma importação real foi feita. |
| Coleta em uso | Pela extensão: `coupon-extension-import` (**ainda NÃO publicada**), ver `docs/extension-ofertachina/README.md`. Esta função só deve voltar a ser usada se a fonte liberar o acesso por servidor, e só com autorização expressa. |

## Fonte: formato e regras

- Cada item traz `store.slug`, `code`, `discount_type` (`percentage` | `fixed` -> `fixed_amount`), `discount_value`,
  `minimum_purchase_value`, `max_discount_value`, `expires_at`, `is_active`, `remaining_uses`, `discount_currency`.
- Mercado Livre = `store.slug === "mercadolivre"`. Item sem loja ou de outra loja (ex.: `aliexpress`) é ignorado.
  `store_id=12` é apenas o filtro da requisição observada; a identificação do item continua sendo pelo `store.slug`.
- Só entra cupom com `code` digitável. Ignorados e contados no log: sem código, código inválido, inativo
  (`is_active = false`), esgotado (`remaining_uses = 0`), moeda diferente de BRL, e descrição que indica ativação
  individual/resgate na conta (a fonte não tem um campo para isso, então só o texto é usado).
- Valores e validade são os retornados: `expires_at` nulo continua `null`; nada é deduzido. `minimum_purchase_value = 0`
  vira "sem compra mínima" (`null`). O texto original da descrição vai em `terms_text`.
- **Paginação por offset:** a API usa `skip` e `limit` (não número de página). `skip = (página - 1) * limit`:
  página 1 = `skip=0`, 2 = `skip=50`, 3 = `skip=100`, ... 6 = `skip=250`. `buildPageUrl()` altera **somente** `skip`;
  `status`, `limit`, `store_id`, `has_code`, `sort_by` e `sort_order` são mantidos. O `limit` vem da própria URL configurada
  (obrigatório). A página 1 informa `total` e `per_page`; o número de páginas é `ceil(total / per_page)`.
  Consulta real com os filtros da URL (01/12/2026): `total: 176`, ou seja, **4 páginas de 50 registros, a última parcial (26)**
  — `skip` 0, 50, 100 e 150. A fixture offline (`ofertachina-cupons-page1.json`, `total: 267`, com itens de outras lojas) é uma captura
  anterior, **sem** os filtros reais; ela serve só para testar o parser e **não representa** a consulta com `store_id=12`.
  A coleta é recusada se `per_page` diferir do `limit` pedido (os offsets pulariam registros).
  Se qualquer página falhar, vier vazia, vier trocada, informar `total`/`per_page` diferentes da página 1 ou o teto de 20 páginas
  for atingido, a leitura é *incompleta*: o que foi lido é gravado, mas **nenhum cupom é marcado como ausente** e a execução
  fica `partial` (ou `failed` se nada foi lido), com o erro em `coupon_collection_runs`.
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
Não existe configuração para ativar cupons automaticamente: a edge function fixa `pending_review` e a função SQL
`import_catalog_coupons` recusa qualquer outro valor. A ativação é sempre uma decisão manual.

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
   - `OFERTACHINA_COUPONS_API_URL` (obrigatória): `https://ofertachina.com.br/api/coupons?status=active&skip=0&limit=50&store_id=12&has_code=true&sort_by=created_at&sort_order=desc`
     (https, com `limit`; só `skip` é alterado entre as páginas). Defina como secret da função, nunca no frontend:
     `supabase secrets set OFERTACHINA_COUPONS_API_URL='...'`.
   - `COUPON_IMPORT_MIN_INTERVAL_MINUTES` (padrão 120, mínimo 15) e `COUPON_IMPORT_PAGE_DELAY_MS` (padrão 2000, mínimo 1000).

## Testar

```bash
npm run test:coupons                  # 44 testes (fixture real da página 1), sem internet e sem banco
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/coupon_import.sql   # funções SQL; termina em ROLLBACK
```

Execução de teste sem gravar nada (depois do deploy e de configurar `OFERTACHINA_COUPONS_API_URL`). `dry_run: true` lê
todas as páginas da fonte (4 na consulta real de 01/12/2026, com a pausa entre elas), valida e devolve o resumo (total informado, registros recebidos, Mercado Livre, com código, a importar e ignorados por motivo); não cria `coupon_collection_runs`, não grava
cupons e não atualiza `last_checked_at`. Também funciona com a fonte ainda desabilitada:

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
- Publicação (revisado no Supabase em 01/12/2026, somente leitura): o `publication-worker` (cron a cada 30 min) lê só
  `offers`/`channel_publications` e **não toca em cupons**. Cupons são publicados pela `coupon-telegram-publisher`
  (sem cron), que só envia cupom com `status = 'active'`, com `expires_at`, `verified_at` e `activation_url` válidos e
  visto nas últimas 48 h, e é ela que acrescenta o aviso de condições e disponibilidade. Um cupom importado
  (`pending_review`, sem `activation_url`/`verified_at`) é cancelado por ela, nunca publicado. Nada na rotina de
  coleta cria `coupon_publications`.
- Tabelas de cupons têm RLS sem políticas de leitura: só o `service_role` acessa. Uma tela de aprovação de cupons
  exigiria políticas no padrão `has_ofertix_permission(...)`.
- Termos de uso: a fonte é um site de terceiros. Confirme que a coleta periódica é aceitável para eles.
