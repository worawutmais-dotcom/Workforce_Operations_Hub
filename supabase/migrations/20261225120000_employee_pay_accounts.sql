-- Where each person's pay is transferred (owner 2026-12-25). Shown on the
-- transfer step only, to owner, manager and finance. Kept apart from employees
-- so the staff list and the employee app never load it.
-- Accessed only through the Edge Function (service role); RLS denies direct access.
create table if not exists public.employee_pay_accounts (
  employee_id text primary key references public.employees(employee_id) on update cascade on delete cascade,
  bank text not null,
  account_no text not null check (account_no ~ '^[0-9]{10,15}$'),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);
alter table public.employee_pay_accounts enable row level security;
revoke all on table public.employee_pay_accounts from public, anon, authenticated;
grant all on table public.employee_pay_accounts to service_role;
