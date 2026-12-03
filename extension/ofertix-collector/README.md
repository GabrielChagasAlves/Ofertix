# Ofertix Collector (extensão Chrome, Manifest V3)

Captura os cupons do Mercado Livre que a **própria página** da Ofertas da China (`https://ofertachina.com.br/cupons`)
já carrega e os envia ao backend do Ofertix, onde ficam em `pending_review` (revisão). Esta extensão é **independente**
da extensão "Ofertix — Aprovações". Não precisa de build: é JavaScript puro, carregada "sem compactação".

> **Estado atual: MODO DE TESTE.** A fonte `ofertachina_mercado_livre` está **desabilitada** no Supabase, então o envio
> real é recusado pelo servidor (`skipped: source_disabled`) e nada é gravado. O que funciona hoje é o **dry run**
> (validação completa, sem gravar nada).

## Como funciona

1. `page-interceptor.js` (mundo da página, `document_start`) envolve `fetch`/`XMLHttpRequest` **só para ler**: clona as
   respostas de `https://ofertachina.com.br/api/coupons` que o site já pediu. Não altera requisições nem respostas,
   não faz requisições próprias, não usa polling.
2. `content.js` + `lib/capture-store.js` acumulam as respostas por `skip`, sem duplicar, e decidem se a captura está
   **completa** com as mesmas regras do servidor (offsets 0, per_page, 2·per_page…, itens esperados por página,
   `total`/`per_page` iguais). Trocar de filtros reinicia a captura. HTTP 200 sozinho nunca significa "completa".
3. O popup mostra o estado e chama o `background.js`, que usa o JWT do usuário e chama a Edge Function
   `coupon-extension-import`. O servidor **reprocessa o JSON bruto** (não confia na extensão) e fixa `pending_review`.
4. A extensão **nunca** chama `coupon-ingest`, publicador do Telegram, `publication-worker` nem escreve em
   `coupon_publications` (há testes que garantem isso).

Detecção automática: os scripts entram sozinhos nas páginas `https://ofertachina.com.br/*` (manifest `content_scripts`).
Não existe botão para iniciar a captura.

### Contrato com o backend (conferido no código publicado)

`POST https://pndbombvfrxpyqnraqsy.supabase.co/functions/v1/coupon-extension-import`
com `apikey` e `Authorization: Bearer <JWT do usuário>`; corpo `{ "dry_run": boolean, "allow_partial": boolean, "captures": [{ "url", "body" }] }`
(até 40 capturas, 3 MB). Resposta: `status`, `written`, contagens, `ignored`, `errors` e `capture`
(`complete`, `state`, `items_captured`, `total_reported`, `pages_expected`, `pages_fetched`, `reasons`, `held_for_validation`).
Captura **incompleta não é gravada** a menos que o usuário confirme (`allow_partial: true`).

### Autenticação

- Login com e-mail/senha do Ofertix (Supabase Auth) no popup, mais o código **MFA (TOTP)** quando a conta tem MFA.
  O administrador só passa na permissão `coupons.import` com sessão **MFA (aal2)**.
- Tokens ficam em `chrome.storage.session` (memória do navegador; somem ao fechar o Chrome). Nada é gravado em arquivo,
  nenhum token vai ao console. A chave em `config.js` é a **publishable** (pública), a mesma da extensão de aprovações.
  Nunca coloque `service_role` ou segredos aqui.
- Sem sessão válida, **nenhum envio é feito** (nem dry run).

## Instalação no Chrome

1. Obtenha os arquivos: `git clone https://github.com/GabrielChagasAlves/Ofertix.git` e `git checkout feat/coupon-catalog-import`
   (ou baixe o ZIP dessa branch). A pasta da extensão é `extension/ofertix-collector/`.
2. Abra `chrome://extensions`.
3. Ative **Modo do desenvolvedor** (canto superior direito).
4. Clique em **Carregar sem compactação** e escolha a pasta `extension/ofertix-collector/` (a que contém `manifest.json`).
5. Fixe o ícone "Ofertix Collector" na barra do Chrome.
6. **Atualizar após alterações:** em `chrome://extensions`, clique em ⟳ (recarregar) no cartão da extensão e **recarregue a
   aba da Ofertas da China** (os scripts só entram em páginas abertas depois da instalação/recarga).

## Preparação

1. Clique no ícone → **Entrar** com o e-mail e a senha do Ofertix; se pedir, informe o código do app autenticador.
   O popup deve mostrar `Conectado: seu@email (MFA ok)`.
2. O usuário precisa da permissão `coupons.import`: o **admin com MFA** já tem; um operador só se o admin marcar
   "Importar cupons pela extensão" em *Usuários* (isso exige o deploy do `admin-user-management` atualizado — pendente).
3. Abra `https://ofertachina.com.br/cupons` (ou recarregue a aba). Aplique os filtros normais do site (Mercado Livre,
   com código) e percorra a lista/paginação **como um usuário comum** até carregar todos os cupons. A extensão só
   registra o que a página recebe; ela nunca pede páginas por conta própria.
4. Abra o popup e confira: *Estado* = **Completa**, *Cupons capturados* = `N de N`, *Páginas* = `X de X`, sem avisos.
   - **Capturando…**: ainda faltam páginas; continue percorrendo a lista.
   - **PARCIAL**: há divergência (página curta, total diferente, filtros diferentes…); os motivos aparecem na lista de avisos.
   - Se o popup disser "recarregue a página", use o botão **Recarregar página**.

## Primeiro teste (dry run) — não grava nada

1. Com *Estado = Completa*, clique em **1. Validar (dry run, não grava)**.
2. Resultado esperado: `Validação concluída (nada foi gravado).` e o relatório com: captura (completa, itens, total
   informado, páginas), itens, Mercado Livre, com código, a importar, **Ignorados** (e o motivo) e `gravou: não`.
3. Confirme que nada foi gravado/publicado (SQL Editor do Supabase, somente leitura):
   ```sql
   select count(*) from public.coupons;                                  -- deve continuar 0
   select count(*) from public.coupon_publications;                      -- sem novas linhas de cupom
   select source_key, enabled from public.coupon_sources;                -- ofertachina_mercado_livre = false
   select * from public.coupon_collection_runs order by started_at desc; -- dry run não cria execução
   ```
4. Para anexar a evidência, use **Baixar JSON** (guarda as respostas capturadas, sem tokens).

O botão **2. Enviar lote de teste** só habilita após marcar a confirmação (e uma segunda, se a captura for incompleta).
Com a fonte desabilitada o servidor responde `source_disabled` e a extensão mostra "Nada foi gravado" (nunca "sucesso").
**Não use o envio real até a fonte ser habilitada com autorização expressa.** Depois disso, o lote entra como
`pending_review`; consulte-o em `public.coupons` filtrando `status = 'pending_review'` e `source_name`.

## Diagnóstico

| Sintoma | Causa provável / o que fazer |
|---|---|
| "Entre com sua conta Ofertix" | Sem sessão. Faça login no popup. |
| "Sessão expirada. Entre novamente." | Refresh token inválido; faça login de novo. |
| HTTP 401 / "Não autorizado" | JWT inválido. Saia e entre de novo. |
| HTTP 403 / "Sem permissão (coupons.import)" | Admin sem MFA (aal2) ou operador sem a permissão. Entre com o código MFA ou peça a permissão. |
| "Página não detectada" | A aba ativa não é `ofertachina.com.br`. Abra `https://ofertachina.com.br/cupons`. |
| "Recarregue a página" | A aba foi aberta antes da extensão. Use *Recarregar página*. |
| "Aguardando respostas da página" | O site ainda não pediu a lista, ou usa um endpoint diferente de `/api/coupons`. Baixe o JSON e avise: o formato precisa ser reconferido. |
| Estado PARCIAL / "Faltam os offsets…" | Percorra toda a lista; mudar filtros no meio reinicia a captura. Parcial só segue com confirmação extra e fica retido no servidor sem `allow_partial`. |
| "Repetidos" > 0 | O site devolveu o mesmo cupom em páginas diferentes (mesmo `id`). Cupons com códigos parecidos mas ids distintos NÃO são tratados como repetidos. |
| "Não foi possível falar com o Supabase" | Rede/VPN/bloqueio. A extensão só fala com `pndbombvfrxpyqnraqsy.supabase.co`. |
| "Nada foi gravado: fonte desabilitada" | Esperado em modo de teste. |
| "Este mesmo conteúdo já foi enviado" | Envio duplicado bloqueado; capture de novo se a página mudou. |

## Testes locais

```bash
cd extension/ofertix-collector
node --test tests/*.test.mjs            # tudo (unidade + Chromium real)
node --test tests/e2e-chromium.test.mjs # só o teste com a extensão carregada no Chromium (precisa de Playwright)

# da raiz do repositório:
npm run test:collector                  # extensão
npm run test:coupons                    # parsing/normalização/validação do backend
npm run test:extension-ofertachina      # código de referência antigo (docs/extension-ofertachina)
```

Os testes do Chromium simulam a Ofertas da China e o Supabase por interceptação de rede (nenhuma requisição real).
Sem Playwright instalado eles são ignorados (`skip`).

## Limitações conhecidas

- Não foi possível validar contra o site real neste ambiente (bloqueio de rede); o formato `/api/coupons` vem da URL
  observada no DevTools. O primeiro dry run real confirma o formato.
- A captura vive na memória da aba: recarregar a página da Ofertas da China reinicia a contagem.
- Operadores só recebem `coupons.import` após o deploy do `admin-user-management` atualizado.
