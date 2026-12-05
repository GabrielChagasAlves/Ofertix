# Ciclo diário do Ofertix (sem estoque)

Decisões do dono (04/12/2026): nada fica guardado de um dia para o outro; o que não foi publicado até o fim do dia é excluído;
vale para todos os marketplaces (Mercado Livre, Shopee e os próximos); os produtos achados à noite são publicados no dia seguinte,
distribuídos de modo a abastecer os grupos o dia todo; sem tabela de histórico ("sumir de vez").

## Linha do tempo (horário de São Paulo)

| Hora | O que acontece | Rotina |
|---|---|---|
| 21:00 e 22:30 | Busca de produtos da Shopee (e de qualquer marketplace novo) | `ofertix-shopee-sync` / `-offset` (reagendadas) |
| a qualquer hora | Coleta do Mercado Livre pela extensão Ofertix Collector, links de afiliado, envio | extensão (manual) |
| noite | Ofertas geradas e aprovadas | fluxo atual (aprovação) |
| 00:10 | **Limpeza**: apaga tudo com `publish_date` anterior a hoje, publicado ou não | `ofertix-daily-purge` |
| de hora em hora (:20) | **Distribuição**: aprovadas do dia ganham horário (08:00–22:00) por categoria, maior desconto primeiro | `ofertix-daily-schedule` |
| a cada 30 min | Publicação (já existe; respeita `scheduled_at`, 5 por grupo por ciclo) | `publication-worker` (sem alteração) |

Tudo o que é encontrado entra com `publish_date` = amanhã (entre 00:00 e 04:00 ainda vale "hoje"). Assim, o que foi achado hoje à noite
sobrevive à limpeza das 00:10 e é publicado ao longo do dia seguinte; o que sobrar é apagado na madrugada seguinte.

## O que foi implementado (migração `20261205000000_daily_offer_cycle.sql`)

- `daily_cycle_settings`: `enabled` (marca os registros novos), `purge_enabled` (libera exclusões), fuso, janela de publicação. **Nascem desligados**: aplicar a migração não muda nada.
- Coluna `publish_date` em `products`, `offers` e `coupons`, preenchida por gatilho para qualquer origem (sync, extensão, n8n). Oferta herda o dia do produto.
- `schedule_daily_publications(data, dry_run)`: distribui as ofertas aprovadas (com link, produto ativo e não indisponível) em intervalos iguais. Idempotente; respeita a trava de duplicados.
- `purge_daily_cycle(dry_run, legacy, confirm, batch)`: apaga em cascata (ofertas, links, anúncios, histórico) e registra em `automation_runs`. Preserva o que está sendo publicado agora. Estoque antigo (sem data) só some com `legacy = true`, `purge_enabled = true` e `confirm = 'APAGAR TUDO'`.
- `daily_cycle_apply_cron(true|false)`: liga/desliga as rotinas de forma reversível (guarda as agendas anteriores).
- Testes: `npm run test:daily-cycle` (Postgres em memória, PGlite).

## Roteiro de ativação (só com sua autorização, nesta ordem)

1. Revisar a migração e aplicá-la (não muda comportamento).
2. Conferir o relatório do que seria apagado: `select purge_daily_cycle(true, true);`
3. Backup do banco (painel do Supabase) antes de qualquer exclusão.
4. `update daily_cycle_settings set purge_enabled = true;` e `select purge_daily_cycle(false, true, 'APAGAR TUDO');` (estoque antigo, uma vez).
5. `select daily_cycle_apply_cron(true);` (liga o ciclo; desativa a varredura contínua do Mercado Livre e move a Shopee para a noite).
6. Reverter a qualquer momento: `select daily_cycle_apply_cron(false);`

## Dependências e pontos de atenção

- **Aprovação**: só ofertas aprovadas são distribuídas. A aprovação precisa acontecer entre a noite e a manhã (manual hoje). Aprovações tardias entram no restante da janela.
- **Mercado Livre**: com a varredura contínua desligada, a fonte passa a ser a extensão. Falta a função `product-extension-import` (envio dos produtos com link de afiliado pelo painel). Até lá, não entram produtos novos do Mercado Livre.
- **Sem histórico**: o mesmo produto pode ser achado e publicado de novo em dias seguidos (não há registro do que já saiu).
- **Novos marketplaces**: basta gravar em `products` (o `publish_date` é automático) e rodar a busca na janela da noite.
- `publication-worker` não foi alterado (usa `status = 'scheduled'` + `scheduled_at`, que ele já respeita).

## Atualização: aprovação automática, busca ampliada e envio da extensão

**Aprovação automática** (`auto_approve_daily_offers`, cron `:15`, só roda com `auto_approve_enabled = true`):
aprova ofertas do dia com link pronto, imagem, título ≥ 10 caracteres, preço dentro do teto da regra, desconto real
≥ `max(regra, auto_approve_min_discount)` e no máximo `daily_limit_per_category` por categoria (melhores descontos primeiro).
Marca `offers.auto_approved = true`. O offer-generator continua criando tudo como pendente; quem aprova é essa rotina.
Teste a seco: `select * from auto_approve_daily_offers(current_date, true)`.

**Busca ampliada**: o `shopee-sync` agora processa até 12 lotes por execução (orçamento de 90 s) e descarta itens com
nota < 4,3 (itens sem nota passam). Com o ciclo ligado, os crons da Shopee rodam das 20:00 às 23:50 (São Paulo). A
descoberta do Mercado Livre (que leva 429/403) é desativada pelo ciclo; o Mercado Livre passa a vir da extensão.
Ajustes de dados que continuam possíveis: termos em `search_terms` e palavras-chave em `offer_categories`.

**Sem histórico**: como nada é guardado após a limpeza, um produto pode reaparecer em outro dia; o filtro de interesse
(desconto, teto de preço, top N por categoria) vale a cada dia.

**Função `product-extension-import`** (NÃO publicada): recebe da extensão produtos do ML com link de afiliado
(`items: [{id,title,price,old_price,url,image,free_shipping,affiliate_url}]`, até 500, `dry_run` opcional), exige JWT e a
permissão `products.import`, revalida tudo no servidor, grava produto + link `ready` (source `extension`) + anúncio e pede
a oferta ao offer-generator (pendente). Nunca publica. Na extensão: aba Produtos → "Validar envio" / "Enviar ao Ofertix"
(com caixa de confirmação). Teste: `npm run test:product-import`.

## Estado em produção (2026-12-05)
- Migrations `20261205000000` e `20261205010000` aplicadas; estoque antigo apagado (9.928 produtos / 8.949 ofertas), cópia em `backup_20261205` (mesmo banco; apagar o schema quando não precisar mais).
- Ciclo, limpeza (00:10 SP) e aprovação automática LIGADOS; descoberta do ML desligada.
- Shopee: a função `shopee-sync` implantada é mais nova que a do repositório (origem manual, auditoria por item) e **não foi substituída**. A ampliação da busca foi feita por cadência: execuções a cada 5 min entre 20:00 e 23:55 (SP), ~48 lotes por noite. O filtro de nota e o multilote ficaram de fora; para trazê-los, portar para a versão implantada (não a do repo).
- `product-extension-import` publicada (verify_jwt). `admin-user-management` NÃO foi republicada: a permissão `products.import` só pode ser concedida a não-admins depois disso.
- Reverter tudo: `select daily_cycle_apply_cron(false)`.
