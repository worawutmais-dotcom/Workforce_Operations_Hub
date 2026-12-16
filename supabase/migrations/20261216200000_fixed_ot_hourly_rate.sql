-- Customer request 2026-12-16: an optional fixed normal-day OT pay per hour
-- per employee (e.g. 100 baht). Null keeps the wage-based OT rate.
alter table public.payroll_rules add column if not exists ot_hourly_rate numeric
  check (ot_hourly_rate is null or ot_hourly_rate > 0);
notify pgrst, 'reload schema';
