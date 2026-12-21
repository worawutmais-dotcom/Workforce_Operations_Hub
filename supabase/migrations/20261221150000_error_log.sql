-- System error log (2026-12-21): unexpected Edge Function exceptions and
-- browser/app errors reported by the admin console and employee PWA.
-- Accessed only through the Edge Function (service role); RLS denies direct access.
create table if not exists public.error_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  source text not null,            -- edge | admin | employee
  action text not null default '',
  message text not null,
  detail text not null default '',
  actor text not null default '',
  url text not null default '',
  user_agent text not null default '',
  count integer not null default 1,
  last_at timestamptz not null default now()
);
create index if not exists error_log_last_at_idx on public.error_log (last_at desc);
alter table public.error_log enable row level security;
