-- Official issue register for payslips printed from locked payroll snapshots.
-- One row per employee per payroll; reprints update the timestamp and issue count.
create table if not exists public.payslip_issues (
  payroll_id   text not null references public.payroll_periods(payroll_id) on delete cascade,
  employee_id  text not null references public.employees(employee_id) on update cascade,
  issued_at    timestamptz not null default now(),
  issued_by    text not null default '',
  issue_count  integer not null default 1,
  primary key (payroll_id, employee_id)
);

create index if not exists payslip_issues_issued_at_idx
  on public.payslip_issues (issued_at desc);

alter table public.payslip_issues enable row level security;
