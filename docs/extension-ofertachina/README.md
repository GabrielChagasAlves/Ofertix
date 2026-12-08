# Coleta de cupons da Ofertas da China pela extensão (Ofertix Collector)

> **A extensão instalável agora está em `extension/ofertix-collector/`** (veja o README de lá). Esta pasta é só a referência original e seus testes continuam válidos.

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
  quantidade de itens.
- **Captura incompleta NÃO é gravada por padrão.** O servidor responde `status: "partial"`, `written: false` e o bloco
  `capture` (`state`, `items_captured`, `total_reported`, `pages_expected/fetched`, `reasons`, `held_for_validation`),
  e registra a execução como `partial` em `coupon_collection_runs`. Só com `allow_partial: true` (decisão explícita do
  usuário na extensão) os itens capturados são gravados, ainda como `pending_review`, e a execução continua `partial`.
- `dry_run: true` não grava nada e funciona com a fonte desabilitada; a importação real exige `coupon_sources.enabled`.
- Permissão `coupons.import`: admin (com MFA) passa; outros perfis só se `permissions.actions["coupons.import"] = true`.

## Completar a captura

A captura só fica **completa** quando todas as páginas da consulta passaram
pela tela (ex.: rolar/paginar a lista até o fim). A extensão pode exibir "176 de 176" e só então habilitar o envio.
Sugestão: envio automático somente quando `summary.complete` (mesmas regras do servidor: offsets esperados, itens por página, `total`/`per_page` iguais; os motivos ficam em `summary.issues`) e o `digestOfCaptures` mudou desde o último envio. O digest cobre o conteúdo completo de cada cupom (código, desconto, validade, descrição, condições, status, usos), não só os códigos.

## Contrato

Requisição: `{ "dry_run": true|false, "allow_partial": false, "captures": [{ "url": "https://ofertachina.com.br/api/coupons?...&skip=50...", "body": { items, total, page, per_page } }] }`
(até 40 capturas e 3 MB). Resposta: resumo da execução (`items_seen`, `mercado_livre`, `with_valid_code`, `valid`,
`inserted`, `updated`, `unchanged`, `ignored` por motivo, `errors`, `source`).

## Integração na extensão real (somente o que está confirmado)

Confirmado pelo usuário: a extensão é MV3, React/TypeScript/Vite, já coleta produtos do Mercado Livre e usa a sessão
de um usuário Ofertix. **Não há acesso ao repositório**, então os itens abaixo descrevem o *papel* de cada arquivo;
localize-os no repositório. Nomes de arquivos/funções da extensão não foram verificados.

O que localizar e alterar no repositório da extensão:

1. A definição do manifest MV3 (um `manifest.json` ou o gerador do manifest no build Vite). Mesclar
   `manifest.snippet.json`: `host_permissions` e dois `content_scripts` (interceptador com `world: "MAIN"` e content
   script isolado), ambos `run_at: "document_start"`. Isso faz o reconhecimento **automático**: a injeção ocorre pelo
   `matches` da URL, sem botão. Se o build não gerar `page-interceptor.js`/`content-script.js`, ajuste os caminhos `js`
   e inclua os dois arquivos como entradas do Vite.
2. O service worker (background) atual: receber as mensagens do content script e chamar `sendCouponCaptures`
   (de `background-send.ts`).
3. O código que **hoje envia produtos ao Ofertix**: ele já obtém a sessão/JWT. Reutilize essa mesma fonte em
   `getAccessToken` (não crie outro login). Se a extensão usa `@supabase/supabase-js`, o equivalente é
   `(await supabase.auth.getSession()).data.session?.access_token`; se guarda o token por conta própria, leia dali.
   Confirme no repositório qual dos dois vale antes de usar.
4. A UI (popup/painel): exibir o progresso e, para captura incompleta, o aviso com o motivo e a escolha explícita de
   enviar mesmo assim (`allowPartial: true`). Não há botão para *iniciar* a captura.

Acesso: o usuário da sessão precisa de `coupons.import`. **Admin** passa automaticamente, mas só com sessão **MFA
(aal2)**; sem MFA o servidor responde 403. Para um **operador**, o admin marca "Importar cupons pela extensão" em
Usuários (exige o deploy do `admin-user-management` atualizado, que ainda não foi feito).

Envio automático sugerido: enviar sozinho só se `summary.complete` e o digest mudou; captura incompleta nunca é
enviada sem confirmação do usuário.
