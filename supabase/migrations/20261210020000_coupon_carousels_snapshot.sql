-- Registro no repositório da tabela usada pelo carrossel de cupons (já existente em produção).
create table if not exists public.coupon_carousels (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null,
  chat_id text not null,
  message_id bigint,
  coupon_ids uuid[] not null,
  current_index integer not null default 0,
  status text not null default 'pending',
  expires_at timestamptz not null default (now() + interval '7 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.coupon_carousels enable row level security;
