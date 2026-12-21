-- Employee app payslips (owner 2026-12-21): record when the employee first
-- opened an issued payslip and how many times, for the admin register.
alter table public.payslip_issues add column if not exists viewed_at timestamptz;
alter table public.payslip_issues add column if not exists view_count integer not null default 0;
