-- A slip for one person and any dates (owner 2026-12-25). pay_group 'one' holds
-- exactly one line. The same person is never paid twice for a day: that is now
-- checked here for every kind of run, not only in the API.
alter table public.payroll_periods drop constraint if exists payroll_periods_pay_group_check;
alter table public.payroll_periods add constraint payroll_periods_pay_group_check check (pay_group in ('all','monthly','daily','outsource','one'));

do $$
declare d text; was text;
begin
  select pg_get_functiondef('public.lock_payroll_commit(text, date, date, text, jsonb, text[], jsonb, text)'::regprocedure) into d;
  if position('''one''' in d) > 0 then return; end if;
  was := d;
  d := replace(d, 'grp not in (''all'',''monthly'',''daily'',''outsource'')', 'grp not in (''all'',''monthly'',''daily'',''outsource'',''one'') or (grp = ''one'' and jsonb_array_length(p_lines) <> 1)');
  if d = was then raise exception 'unexpected function body (group)'; end if;
  was := d;
  d := replace(d, 'and (pay_group = ''all'' or grp = ''all'' or pay_group = grp)) then raise exception ''PERIOD_OVERLAP''; end if;',
    'and pay_group <> ''one'' and grp <> ''one'' and (pay_group = ''all'' or grp = ''all'' or pay_group = grp)) then raise exception ''PERIOD_OVERLAP''; end if;
  if exists (select 1 from payroll_lines l join payroll_periods p using (payroll_id) where p.start_date <= p_end and p.end_date >= p_start
             and l.employee_id in (select x->>''employee_id'' from jsonb_array_elements(p_lines) x)) then raise exception ''PERSON_OVERLAP''; end if;');
  if d = was then raise exception 'unexpected function body (overlap)'; end if;
  execute d;
end $$;
revoke all on function public.lock_payroll_commit(text, date, date, text, jsonb, text[], jsonb, text) from public, anon, authenticated;
grant execute on function public.lock_payroll_commit(text, date, date, text, jsonb, text[], jsonb, text) to service_role;

-- Somebody paid by their own slip is left out of the group's run and named in
-- its snapshot (paid_apart), so the days still unpaid stay open for them.
create or replace function public.ppp_employee_lock(p_employee text,p_start date,p_end date)
returns text language sql stable security invoker set search_path='' as $$
  select p.payroll_id from public.payroll_periods p
  where p.status='locked' and p.start_date<=p_end and p.end_date>=p_start
    and (exists(select 1 from public.payroll_lines l where l.payroll_id=p.payroll_id and l.employee_id=p_employee)
      or (not coalesce(p.issuer_snapshot->'paid_apart' ? p_employee,false)
        and (p.pay_group='all'
          or exists(select 1 from public.employees e left join public.payroll_rules r using(employee_id)
            where e.employee_id=p_employee and p.pay_group=case
              when e.employment_type='outsource' then 'outsource'
              when r.pay_basis='daily' and exists(select 1 from public.settings where key='daily_weekly_pay' and value='true') then 'daily'
              else 'monthly' end))))
  order by p.start_date limit 1
$$;
revoke all on function public.ppp_employee_lock(text,date,date) from public,anon,authenticated;
grant execute on function public.ppp_employee_lock(text,date,date) to service_role;
