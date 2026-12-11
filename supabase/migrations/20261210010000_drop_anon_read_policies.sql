-- Leitura anônima de dados internos não é usada pelo app (ele lê como usuário autenticado; funções usam service role).
drop policy if exists "anon can read channel publications" on public.channel_publications;
drop policy if exists "anon can read channels" on public.channels;
drop policy if exists "anon can read automation runs" on public.automation_runs;
drop policy if exists "anon can read automation run items" on public.automation_run_items;
drop policy if exists "anon can read product availability history" on public.product_availability_history;
drop policy if exists "anon can read product rule matches" on public.product_rule_matches;
revoke select on public.channel_publications, public.channels, public.automation_runs, public.automation_run_items, public.product_availability_history, public.product_rule_matches from anon;
