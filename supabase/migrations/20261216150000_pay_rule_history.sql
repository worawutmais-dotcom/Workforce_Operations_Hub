-- Keep one row per employee for existing upserts. PostgreSQL serializes updates
-- to that row; each effective date holds a full snapshot, without nested history.
alter table public.payroll_rules
  add column if not exists effective_from date,
  add column if not exists rate_history jsonb not null default '{}'::jsonb;
create or replace function public.record_pay_rule() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.rate_history := old.rate_history ||
    jsonb_build_object(coalesce(old.effective_from::text,'0001-01-01'),to_jsonb(old)-'rate_history');
  new.rate_history := new.rate_history - coalesce(new.effective_from::text,'0001-01-01');
  return new;
end;
$$;
revoke all on function public.record_pay_rule() from public, anon, authenticated;
drop trigger if exists record_pay_rule_change on public.payroll_rules;
create trigger record_pay_rule_change before update on public.payroll_rules
for each row execute function public.record_pay_rule();
notify pgrst, 'reload schema';
