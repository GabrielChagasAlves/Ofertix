-- Marca configurável pela tela de Configurações (sobrepõe as variáveis VITE_APP_*).
create table if not exists public.app_settings (
  id boolean primary key default true check (id),
  name text, tagline text, logo_url text, accent text,
  updated_at timestamptz not null default now()
);
insert into public.app_settings (id) values (true) on conflict do nothing;
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

create or replace function public.get_app_settings()
returns jsonb language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null then '{}'::jsonb
    else (select to_jsonb(s) - 'id' - 'updated_at' from public.app_settings s limit 1) end;
$$;

create or replace function public.save_app_settings(p_values jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_name text := nullif(btrim(p_values->>'name'), '');
        v_tag text := nullif(btrim(p_values->>'tagline'), '');
        v_logo text := nullif(btrim(p_values->>'logo_url'), '');
        v_accent text := nullif(btrim(p_values->>'accent'), '');
begin
  if not public.has_ofertix_permission('screen.settings') then raise exception 'Sem permissão' using errcode = '42501'; end if;
  if v_name is not null and char_length(v_name) > 40 then raise exception 'Nome muito longo (máx. 40)'; end if;
  if v_tag is not null and char_length(v_tag) > 60 then raise exception 'Slogan muito longo (máx. 60)'; end if;
  if v_accent is not null and v_accent !~* '^#[0-9a-f]{6}$' then raise exception 'Cor inválida (use #RRGGBB)'; end if;
  if v_logo is not null and v_logo !~* '^(https://|/)[^\s]+$' then raise exception 'Logo deve ser um link https ou caminho local'; end if;
  update public.app_settings set name = v_name, tagline = v_tag, logo_url = v_logo, accent = v_accent, updated_at = now() where id;
end $$;

revoke all on function public.get_app_settings() from public, anon;
revoke all on function public.save_app_settings(jsonb) from public, anon;
grant execute on function public.get_app_settings() to authenticated;
grant execute on function public.save_app_settings(jsonb) to authenticated;
