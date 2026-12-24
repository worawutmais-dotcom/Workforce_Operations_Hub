-- Monthly staff paid every week (customer 2026-12-24): each transfer made before
-- the month is closed. The month's one payslip lists them and only the rest is
-- paid at the close. One row per person, month and pay round, so a double click
-- or a second device can never record the same round twice.
-- Accessed only through the Edge Function (service role); RLS denies direct access.
create table if not exists public.salary_transfers (
  transfer_id uuid primary key default gen_random_uuid(),
  employee_id text not null references public.employees(employee_id) on update cascade on delete cascade,
  month_start date not null check (extract(day from month_start) = 1),
  slot text not null,                       -- last day counted (YYYY-MM-DD), or 'before' = paid before using this
  cover_end date not null,                  -- pay counted up to this day (month end when paid ahead)
  amount numeric(12,2) not null check (amount > 0),
  paid_on date not null,
  recorded_by text not null default '',
  created_at timestamptz not null default now(),
  unique (employee_id, month_start, slot)
);
create index if not exists salary_transfers_month_idx on public.salary_transfers (month_start);
alter table public.salary_transfers enable row level security;
revoke all on table public.salary_transfers from public, anon, authenticated;
grant all on table public.salary_transfers to service_role;
