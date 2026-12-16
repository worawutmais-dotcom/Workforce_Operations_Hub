alter table public.payroll_lines
  add column if not exists attendance_bonus numeric,
  add column if not exists work_days integer,
  add column if not exists wht numeric;
CREATE OR REPLACE FUNCTION public.lock_payroll_commit(p_payroll_id text, p_start date, p_end date, p_locked_by text, p_lines jsonb, p_settle_ids text[], p_issuer_snapshot jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  settled_count integer;
begin
  -- Serialize competing locks before checking for overlapping periods.
  lock table payroll_periods in share row exclusive mode;
  if exists (select 1 from payroll_periods where payroll_id = p_payroll_id) then
    raise exception 'PERIOD_EXISTS';
  end if;
  if exists (
    select 1 from payroll_periods
    where start_date <= p_end and end_date >= p_start
  ) then
    raise exception 'PERIOD_OVERLAP';
  end if;
  insert into payroll_periods (
    payroll_id, start_date, end_date, status, locked_at, locked_by,
    payment_status, issuer_snapshot
  ) values (
    p_payroll_id, p_start, p_end, 'locked', now(), p_locked_by,
    'unpaid', coalesce(p_issuer_snapshot, '{}'::jsonb)
  );
  insert into payroll_lines (
    payroll_id, employee_id, regular_minutes, ot_minutes, base_gross, ot_gross,
    gross_pay, advance_deduction, net_pay, sso, other_deduction, attendance_bonus, work_days, wht
  )
  select p_payroll_id, x.employee_id, x.regular_minutes, x.ot_minutes,
    x.base_gross, x.ot_gross, x.gross_pay, x.advance_deduction, x.net_pay,
    x.sso, x.other_deduction, x.attendance_bonus, x.work_days, x.wht
  from jsonb_to_recordset(p_lines) as x(
    employee_id text, regular_minutes int, ot_minutes int, base_gross numeric,
    ot_gross numeric, gross_pay numeric, advance_deduction numeric,
    net_pay numeric, sso numeric, other_deduction numeric, attendance_bonus numeric, work_days integer, wht numeric
  );
  if p_settle_ids is not null and array_length(p_settle_ids,1) is not null then
    update advances set status='settled', settled_payroll=p_payroll_id
    where advance_id = any(p_settle_ids) and status='paid';
    get diagnostics settled_count = row_count;
    if settled_count <> cardinality(p_settle_ids) then
      raise exception 'ADVANCE_CHANGED';
    end if;
  end if;
  if exists (
    select 1 from
      (select employee_id, advance_deduction from payroll_lines where payroll_id = p_payroll_id) l
      full join (select employee_id, sum(amount) amount from advances
        where settled_payroll = p_payroll_id and status='settled' group by employee_id) a using (employee_id)
    where coalesce(l.advance_deduction,0) <> coalesce(a.amount,0)
  ) then
    raise exception 'ADVANCE_CHANGED';
  end if;
end $function$
;
