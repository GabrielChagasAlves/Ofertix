# Coleta de cupons da Ofertas da China pela extensão (Ofertix Collector)

Substitui a consulta por API feita pelo servidor (`coupon-catalog-import`, bloqueada pela fonte com HTTP 503).
A extensão reconhece a página da Ofertas da China, lê as respostas JSON que **o próprio site já carrega** e as
envia ao backend, que reprocessa tudo e grava os cupons do Mercado Livre em `pending_review`.

> Estes arquivos são **código de referência**: o repositório da extensão não está acessível a este projeto.
> Foram verificados em Chromium com uma página simulada (`npm run test:extension-ofertachina`), não dentro da
> extensão real. Integre-os ao build do Vite da extensão e ajuste a obtenção do token (`getAccessToken`).

## Fluxo

1. `page-interceptor.ts` (world `MAIN`, `document_start`): envolve `fetch`/`XMLHttpRequest`, clona as respostas de
   `https://ofertachina.com.br/api/coupons` e as repassa por `postMessage`. Só lê; não altera nada nem faz requisições.
2. `content-script.ts` (mundo isolado): guarda as páginas em `CaptureStore` e informa o progresso
   (ex.: "100 de 176 capturados"). Trocar de filtros reinicia a captura (nunca mistura consultas).
3. Background (`background-send.ts`): envia `{ dry_run, captures: [{ url, body }] }` a
   `POST /functions/v1/coupon-extension-import` com o **JWT do usuário Ofertix**. Nenhuma chave de serviço no navegador.
4. Backend (`supabase/functions/coupon-extension-import`): confere JWT + permissão `coupons.import`, reprocessa o
   JSON bruto com o parser testado (`assembleCapturedPages` → `prepareBatch`) e chama `import_catalog_coupons`.

## Regras garantidas no servidor

- Só Mercado Livre (`store.slug`), com código digitável; ignora sem código, inativos, esgotados, vencidos e os que
  dependem de ativação individual (quando identificável). Validade desconhecida fica `expires_at = null`.
- Sempre `pending_review`; nada é ativado nem publicado; nenhuma fila de publicação é criada.
- **Nunca desativa cupons por ausência**: uma captura da tela é uma visão parcial. Só expira o que passou da validade.
- Completo = uma única consulta (mesmos filtros) com todas as páginas, conferidas por `skip`, `total`, `per_page` e
  quantidade de itens. Se faltar página, o que foi capturado ainda é importado (idempotente) e a execução fica `partial`.
- `dry_run: true` não grava nada e funciona com a fonte desabilitada; a importação real exige `coupon_sources.enabled`.
- Permissão `coupons.import`: admin (com MFA) passa; outros perfis só se `permissions.actions["coupons.import"] = true`.

## Completar a captura

O servidor aceita captura parcial, mas a captura só fica **completa** quando todas as páginas da consulta passaram
pela tela (ex.: rolar/paginar a lista até o fim). A extensão pode exibir "176 de 176" e só então habilitar o envio.
Sugestão: envio automático somente quando `summary.complete` e o `digestOfCaptures` mudou desde o último envio.

## Contrato

Requisição: `{ "dry_run": true|false, "captures": [{ "url": "https://ofertachina.com.br/api/coupons?...&skip=50...", "body": { items, total, page, per_page } }] }`
(até 40 capturas e 3 MB). Resposta: resumo da execução (`items_seen`, `mercado_livre`, `with_valid_code`, `valid`,
`inserted`, `updated`, `unchanged`, `ignored` por motivo, `errors`, `source`).
