create table if not exists public.payroll_adjustments (
  adjustment_id text primary key,
  employee_id text not null references public.employees(employee_id) on update cascade,
  target_start date not null,
  target_end date not null,
  adjustment_type text not null check (adjustment_type in ('earning','deduction')),
  amount numeric(12,2) not null check (amount > 0),
  reason text not null default '',
  status text not null default 'pending' check (status in ('pending','applied','cancelled')),
  created_at timestamptz not null default now(),
  created_by text not null default '',
  applied_payroll_id text default ''
);
create index if not exists payroll_adjustments_target_idx on public.payroll_adjustments (target_start,target_end,status);
alter table public.payroll_adjustments enable row level security;
