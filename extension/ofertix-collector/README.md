# Ofertix Collector — Cupons e Produtos (extensão Chrome, Manifest V3) — v0.4.0

Captura os cupons que a **própria página** da Ofertas da China (`https://ofertachina.com.br/cupons`) já carrega e os
envia ao Ofertix, onde ficam **em revisão** (`pending_review`) — nunca são publicados nem vão para o Telegram.

> **Envio liberado.** A fonte `ofertachina_mercado_livre` está **habilitada** no Ofertix: “Enviar” grava os cupons em
> revisão. “Validar sem gravar (dry run)” continua disponível para conferir antes. Uso local: carregue a pasta em
> `chrome://extensions` → Modo do desenvolvedor → Carregar sem compactação (não precisa publicar no Google).

## O que instalar

**Só o Chrome.** Não precisa instalar Node, npm nem rodar build: a extensão é JavaScript puro, carregada “sem compactação”.
Você precisa do **zip `ofertix-collector.zip`** (ou da pasta `extension/ofertix-collector/` do repositório) e de uma
conta do Ofertix (com o app autenticador, se a conta usa MFA).

## Instalação passo a passo

1. **Extraia** o `ofertix-collector.zip` em uma pasta que você não vá apagar (ex.: `Documentos\ofertix-collector`).
   Dentro deve haver o arquivo `manifest.json`. (A extensão para de funcionar se a pasta for apagada ou movida.)
2. No Chrome, abra o endereço `chrome://extensions`.
3. Ligue o **Modo do desenvolvedor** (canto superior direito).
4. Clique em **Carregar sem compactação** e selecione a pasta que contém o `manifest.json`.
5. “Ofertix Collector” aparece na lista. (Opcional) clique no ícone de peça de quebra-cabeça e **fixe** a extensão.
6. **Para atualizar** depois (nova versão dos arquivos): substitua os arquivos na mesma pasta, volte a
   `chrome://extensions`, clique em ⟳ no cartão da extensão e **recarregue a aba** da Ofertas da China.

> Se você tiver outra versão antiga do “Ofertix Collector” (a de cupons com popup), **remova-a** antes, para não ficar duplicada.

## Como usar

1. Abra `https://ofertachina.com.br/cupons`. O **painel escuro** aparece sozinho no canto inferior direito.
2. Clique na **engrenagem** → **Entrar** com seu e-mail e senha do Ofertix (e o código MFA, se pedir). Volte com “Voltar”.
   O topo do painel passa a mostrar “● Conectado · seu@email”.
3. A **coleta é automática**: ao abrir a lista, o painel rola a página sozinho (como você faria com o mouse) para o
   site carregar os outros lotes de cupons, e devolve a página ao ponto onde você estava. Acompanhe:
   - **Capturados** — cupons recebidos; **Mercado Livre** — os que serão importados; **Páginas** — `lotes/total`.
   - Mensagem no topo: “Coletando…” → **“Captura completa: N cupons em X páginas.”**
   - Se parar antes: “Captura incompleta (…)”. Use **Continuar coleta**.
4. **Validar sem gravar (dry run)**: confere a captura no servidor, sem gravar nada, e mostra o relatório (itens, Mercado
   Livre, a importar, ignorados e o motivo).
5. **Enviar cupons para o Ofertix**: só habilita depois de marcar a confirmação (e uma segunda se a captura estiver
   incompleta). Com a fonte desabilitada o servidor responde que **nada foi gravado** e o painel nunca mostra sucesso nesse caso.
6. Botões: **Coletar cupons / Parar** (liga e desliga a rolagem), **Limpar** (zera a captura), **—** (minimiza para um
   ícone redondo; clique nele para abrir). O ícone da extensão na barra também mostra/oculta o painel.
7. Engrenagem → **Coletar automaticamente…** (liga/desliga a rolagem automática) e **Baixar JSON da captura**
   (arquivo com as respostas capturadas, sem senhas nem tokens).

### Confirmar que nada foi publicado (SQL Editor do Supabase, somente leitura)
```sql
select count(*) from public.coupons;                                    -- deve continuar 0 enquanto a fonte estiver desabilitada
select source_key, enabled from public.coupon_sources;                  -- ofertachina_mercado_livre = false
select count(*) from public.coupon_publications;                        -- nenhuma fila de cupom criada pela extensão
```

## Cupons: Mercado Livre x outras lojas, e captura que acompanha você

- Cada cupom vem com a loja. Só os de **Mercado Livre** (`store.slug = mercadolivre`) são importados. Na aba Cupons, os botões
  **Mercado Livre (N)** e **Outras lojas (N)** mostram cada grupo, com etiqueta da loja em cada linha.
- A captura fica **salva no navegador**: ao sair da Ofertas da China e abrir o Mercado Livre, a aba Cupons continua mostrando os cupons
  coletados (com data/hora) e você pode validar/enviar de lá. **Limpar** apaga também a cópia salva. Ao abrir a lista de cupons de novo, uma captura nova substitui a salva.

## Aba Produtos (Mercado Livre)

O painel tem duas abas: **Produtos** (aparece nas páginas do Mercado Livre) e **Cupons** (Ofertas da China). No Mercado Livre a
aba Cupons só mostra um aviso; na Ofertas da China a aba Produtos só mostra um aviso.

1. Abra uma **busca, categoria ou página de ofertas** do Mercado Livre (`*.mercadolivre.com.br`). O painel aparece no canto.
2. **Coletar produtos**: o painel rola a página (para carregar as fotos) e lê o que já está na tela: foto, nome, preço,
   preço anterior, desconto, frete grátis e **link limpo** (sem rastreio). Produtos repetidos contam uma vez.
   Para mais produtos, vá à próxima página do Mercado Livre e colete de novo: a lista **acumula** (fica guardada no navegador).
3. **Copiar próximos 30**: o gerador do Mercado Livre aceita **no máximo 30 links por vez**, então a extensão copia sempre
   um lote de até 30 pendentes (mostra quantos restam), um link por linha, e guarda a ordem. **Recopiar último lote** repete o lote anterior.
4. Cole os links no **Gerador de produtos recomendados** do Mercado Livre (central de afiliados), com sua etiqueta, e clique em *Gerar*.
5. Copie os links gerados (`meli.la/...`), volte ao painel, cole na caixa e clique em **Aplicar links de afiliado**.
   - Se você colar **a mesma quantidade** de links que copiou, eles são aplicados **na mesma ordem**.
   - Se os links trouxerem o código do produto (MLB…), o casamento é pelo código.
   - Qualquer dúvida (quantidade diferente, link repetido, endereço que não seja do Mercado Livre) → **nada é aplicado** e o painel explica.
   A lista do painel segue **a mesma ordem** dos links copiados (de cima para baixo = linhas coladas no gerador); o lote copiado mostra
   “linha 1, 2, 3…” e, depois de aplicar, cada produto mostra o seu `meli.la/...`, para você conferir.
   Só entram **produtos** (`/p/MLB…`, `MLB-…`); cartões de ranking/categoria (`/mais-vendidos/…`) são ignorados.
   **Produto recusado pelo gerador** (“Este produto não cumpre com os requisitos do Programa de Afiliados”, por exemplo produto
   indisponível): o gerador deixa o aviso no lugar do link. Cole a lista inteira, **com a linha do aviso**: a extensão reconhece a
   posição, aplica os demais links e marca o produto como **RECUSADO** (ele não volta nos próximos lotes e aparece no CSV como `recusado`).
   **Não precisa contar as linhas:** o botão *Copiar todos* do gerador copia só os links e deixa os avisos de fora, então, com o
   gerador aberto na mesma aba, a extensão lê a caixa de resultado da própria página e descobre sozinha quais linhas foram recusadas
   — tanto no botão **Ler resultado do gerador** (preenche os links e as “Linhas recusadas” para você conferir) quanto direto no
   **Aplicar** (quando os links colados são os mesmos da caixa do gerador). A mensagem final informa os números das linhas recusadas.
   Se o gerador estiver em outra aba, informe o número da linha no campo “Linhas recusadas” (ex.: `8`). Sem isso, faltando link, nada é aplicado.
6. **Baixar CSV** (separador `;`, abre no Excel, com coluna `link_afiliado`) ou **Baixar JSON**. **Limpar** apaga a lista (pede confirmação se há links de afiliado).

A coleta **só lê a página aberta**: não clica em anúncios, não abre outras páginas e não envia nada para lugar nenhum.
Os produtos **não são enviados ao Ofertix** por esta extensão (o contrato dessa API não foi definido): use CSV/JSON.

## O que cada arquivo faz

| Arquivo | Função |
|---|---|
| `manifest.json` | Declara a extensão (MV3): em quais páginas entra (`ofertachina.com.br` e `*.mercadolivre.com.br`), os scripts, as permissões mínimas (`storage`) e os endereços permitidos (Ofertas da China, Mercado Livre e o Supabase do Ofertix). |
| `page-interceptor.js` | Roda **dentro da página** da Ofertas da China. Só **lê**: copia as respostas JSON de `/api/coupons` que o site já recebeu e as repassa à extensão. Não altera a página nem faz requisições. |
| `content.js` | Recebe o que o interceptador copiou, guarda por página (`skip`) sem duplicar e avisa o painel. Clique no ícone da barra = mostrar/ocultar painel. |
| `ui/panel.js` | O **painel flutuante** (interface igual à do Ofertix Collector): cartões, botões, lista de cupons, login, minimizar, e a coleta automática (rolagem da página). |
| `ui/panel-style.js` | O visual do painel (tema escuro), isolado num Shadow DOM para não misturar com o CSS do site. |
| `lib/auto-scroll.js` | A lógica da coleta automática: rola até o fim, “sacode” a página e usa o botão “ver mais” se existir; para quando completa, quando nada novo carrega (3 tentativas), após 2 min, ou se você clicar em Parar. |
| `lib/capture-store.js` | Guarda as páginas capturadas e decide se a captura está **completa** (mesmas regras do servidor: lotes 0, 50, 100…, itens por lote, `total` e `per_page` iguais). Um HTTP 200 sozinho nunca vale como completa. |
| `lib/product-store.js` | Regras da lista de produtos: link limpo e código MLB, mescla sem duplicar (preserva o link de afiliado), copiar pendentes/todos, aplicar links de afiliado (por código ou pela ordem do lote, só hosts do Mercado Livre) e gerar CSV. |
| `lib/ml-extract.js` | Lê os produtos da página do Mercado Livre (cartões da busca e página de produto): foto, nome, preço, desconto, frete e link. Só leitura. |
| `lib/view.js` | Textos e contagens do painel (estado, mensagem principal, relatório do servidor, quantos são Mercado Livre). |
| `lib/guard.js` | Regras de envio: sem login nada é enviado; envio real exige confirmação; captura incompleta exige outra confirmação; mesmo conteúdo não é reenviado. |
| `lib/digest.js` | Impressão digital do conteúdo capturado (muda se qualquer campo de qualquer cupom mudar), usada contra envio duplicado. |
| `lib/auth.js` | Login Supabase (e-mail/senha + MFA). Tokens só em `chrome.storage.session` (memória do navegador); nunca em arquivo nem console. |
| `lib/api.js` | Fala com a função `coupon-extension-import` e traduz a resposta: **só mostra sucesso se o servidor confirmar**. Nunca envia status de cupom (o servidor fixa `pending_review`). |
| `background.js` | Service worker: faz login/logout, valida (dry run) e envia ao Ofertix com o token do usuário; mostra o selo com a contagem no ícone. |
| `icons/` | Ícone do Ofertix (raio verde) em 16/32/48/128 px, usado na barra do Chrome e em `chrome://extensions`; `icon.svg` é o desenho original. |
| `config.js` | Endereço do Supabase e a chave **publishable** (pública). Nunca coloque chaves secretas aqui. |
| `tests/` | Testes automáticos (não são necessários para usar a extensão). |

## Segurança, em resumo
- A extensão **não faz nenhuma requisição à Ofertas da China**; só observa o que a página já pediu e rola a própria página.
- O servidor **reprocessa o JSON bruto** e só aceita cupons do Mercado Livre com código válido; tudo entra como `pending_review`.
- Nunca chama `coupon-ingest`, o publicador do Telegram, `publication-worker` nem mexe em `coupon_publications`.
- Admin precisa de sessão **com MFA** para ter a permissão `coupons.import`; operador só se o admin liberar.

## Diagnóstico

| Sintoma | O que fazer |
|---|---|
| O painel não aparece | Confirme que a URL é `https://ofertachina.com.br/cupons`. Recarregue a aba (F5) depois de instalar/atualizar. Clique no ícone da extensão (pode estar minimizado). |
| “A página não carregou cupons” | Confira se está na lista de cupons; toque em **Coletar cupons**. Se persistir, **Baixar JSON** e envie para análise. |
| Captura incompleta / “Faltam os offsets…” | Toque em **Continuar coleta**. Mudar filtros no meio da coleta reinicia a captura. |
| “Entre com sua conta Ofertix” | Engrenagem → Entrar. |
| 401 “Não autorizado” | Sessão inválida: Sair e entrar de novo. |
| 403 “Sem permissão (coupons.import)” | Admin sem MFA (informe o código) ou operador sem a permissão. |
| “Nada foi gravado: fonte desabilitada” | Esperado no modo de teste. Use o dry run. |
| “Este mesmo conteúdo já foi enviado” | Envio duplicado bloqueado; capture de novo se a página mudou. |
| “Não foi possível falar com o Supabase” | Rede/VPN/bloqueio de `pndbombvfrxpyqnraqsy.supabase.co`. |

## Testes locais (só para desenvolvedores)
```bash
cd extension/ofertix-collector
node --test tests/*.test.mjs       # unidade + Chromium real com a extensão carregada
# da raiz do repositório
npm run test:collector
```
Os testes do Chromium simulam a Ofertas da China e o Supabase por interceptação de rede (nenhuma requisição real).

## Sobre o zip "com testes"
`ofertix-collector-com-testes.zip` é o mesmo código **mais a pasta `tests/`** (testes automáticos para desenvolvedores). **Não precisa dele para usar**: instale sempre o `ofertix-collector.zip`.

## Limitações conhecidas
- Se o site da Ofertas da China fizer consultas extras depois da lista (contagens, filtros), a extensão guarda cada consulta separada e mostra a que tem mais cupons; nunca mistura.
- **Produtos: não testei no site real do Mercado Livre** (sem acesso daqui). A leitura foi validada em páginas de exemplo que
  imitam os layouts da busca (cartão novo e antigo, anúncio patrocinado, página de produto). Se o Mercado Livre mudar o HTML ou
  algum campo vier vazio, me envie a página (Salvar como…) e eu ajusto. Campos que não forem achados ficam vazios, nunca inventados.
- A coleta de produtos é por página: para várias páginas, colete uma a uma (a lista acumula).
- Validado com a resposta real que você exportou (292 cupons, 6 páginas, 230 do Mercado Livre) e com uma página simulada;
  o botão “ver mais” e a rolagem em contêineres internos são tentativas genéricas, pois não vi o HTML real do site.
- A captura vive na aba: recarregar a página reinicia a contagem (a coleta automática roda de novo).
- Operadores só recebem `coupons.import` após o deploy do `admin-user-management` atualizado.
