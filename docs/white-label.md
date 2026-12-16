# Uma cópia do sistema por cliente (white-label)

Cada cliente tem o próprio deploy e o próprio banco. Nada é compartilhado entre clientes.

1. **Código:** faça um fork (ou novo repositório a partir deste) e conecte na Vercel, um projeto por cliente.
2. **Banco:** crie um projeto Supabase novo e aplique `supabase/migrations/` em ordem; publique as funções de `supabase/functions/`.
3. **Variáveis na Vercel** (Settings → Environment Variables):
   - `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` do projeto do cliente
   - `VITE_APP_NAME` nome exibido (padrão: Ofertix)
   - `VITE_APP_TAGLINE` slogan do menu
   - `VITE_APP_LOGO` caminho em `public/` ou URL da logo
   - `VITE_APP_ACCENT` cor de destaque em hex, ex.: `#0ea5e9`
4. **Segredos das funções** (Supabase → Edge Functions → Secrets): tokens do Telegram, marketplaces e o segredo dos crons.
5. **Primeiro acesso:** crie o usuário admin pelo Supabase Auth e ative o MFA (o perfil admin exige MFA).
6. Ajuste regras, canais e ritmo em **Configurações**.

## Marca editável pelo painel

Nome, slogan, logo e cor de destaque também podem ser alterados em **Configurações → Marca**. Os valores ficam na tabela `app_settings` e sobrepõem as variáveis `VITE_APP_*`, sem precisar de novo deploy.
