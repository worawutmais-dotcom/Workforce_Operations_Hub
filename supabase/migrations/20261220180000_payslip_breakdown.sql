-- Payslip breakdown (owner 2026-12-20): keep the absence / lateness / short-hours
-- detail of each locked line so an issued payslip can show them as separate
-- deduction rows instead of a reduced base pay.
alter table public.payroll_lines add column if not exists breakdown jsonb not null default '{}'::jsonb;

-- lock_payroll_commit: also insert x.breakdown (body otherwise unchanged).
do $$
declare d text;
begin
  select pg_get_functiondef('public.lock_payroll_commit(text, date, date, text, jsonb, text[], jsonb, text)'::regprocedure) into d;
  if position('x.wht, x.advance_details' in d) = 0 or position('wht, advance_details)' in d) = 0 then raise exception 'unexpected function body'; end if;
  d := replace(d, 'wht, advance_details)', 'wht, advance_details, breakdown)');
  d := replace(d, 'x.wht, x.advance_details', 'x.wht, x.advance_details, coalesce(x.breakdown, ''{}''::jsonb)');
  d := replace(d, 'wht numeric, advance_details jsonb)', 'wht numeric, advance_details jsonb, breakdown jsonb)');
  execute d;
end $$;
revoke all on function public.lock_payroll_commit(text, date, date, text, jsonb, text[], jsonb, text) from public, anon, authenticated;
grant execute on function public.lock_payroll_commit(text, date, date, text, jsonb, text[], jsonb, text) to service_role;
