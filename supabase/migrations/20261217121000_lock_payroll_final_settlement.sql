-- Resignation: an advance item marked final settles what is left of the
-- advance (or as much as the last pay covers) instead of one installment.
CREATE OR REPLACE FUNCTION public.lock_payroll_commit(p_payroll_id text, p_start date, p_end date, p_locked_by text, p_lines jsonb, p_settle_ids text[], p_issuer_snapshot jsonb)
 RETURNS void LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
declare
  item record; adv advances%rowtype; due numeric; part integer; owed numeric; seen text[] := '{}';
begin
  lock table payroll_periods in share row exclusive mode;
  if exists (select 1 from payroll_periods where payroll_id = p_payroll_id) then raise exception 'PERIOD_EXISTS'; end if;
  if exists (select 1 from payroll_periods where start_date <= p_end and end_date >= p_start) then raise exception 'PERIOD_OVERLAP'; end if;
  insert into payroll_periods (payroll_id, start_date, end_date, status, locked_at, locked_by, payment_status, issuer_snapshot)
  values (p_payroll_id, p_start, p_end, 'locked', now(), p_locked_by, 'unpaid', coalesce(p_issuer_snapshot, '{}'::jsonb));
  insert into payroll_lines (payroll_id, employee_id, regular_minutes, ot_minutes, base_gross, ot_gross,
    gross_pay, advance_deduction, net_pay, sso, other_deduction, attendance_bonus, work_days, wht, advance_details)
  select p_payroll_id, x.employee_id, x.regular_minutes, x.ot_minutes, x.base_gross, x.ot_gross, x.gross_pay, x.advance_deduction, x.net_pay,
    x.sso, x.other_deduction, x.attendance_bonus, x.work_days, x.wht, x.advance_details
  from jsonb_to_recordset(p_lines) as x(employee_id text, regular_minutes int, ot_minutes int, base_gross numeric,
    ot_gross numeric, gross_pay numeric, advance_deduction numeric, net_pay numeric, sso numeric, other_deduction numeric,
    attendance_bonus numeric, work_days integer, wht numeric, advance_details jsonb);
  for item in
    select l.employee_id, d.* from payroll_lines l
    cross join lateral jsonb_to_recordset(l.advance_details)
      as d(advance_id text, amount numeric, installment integer, installments integer, remaining numeric, final boolean)
    where l.payroll_id = p_payroll_id
  loop
    select * into adv from advances where advance_id=item.advance_id and status='paid' and employee_id=item.employee_id for update;
    if not found or item.advance_id=any(seen)
       or (coalesce(adv.paid_at,adv.created_at) at time zone 'Asia/Bangkok')::date > p_end
       or (adv.repayments->-1->>'end')::date >= p_start then
      raise exception 'ADVANCE_CHANGED';
    end if;
    part := jsonb_array_length(adv.repayments)+1;
    if coalesce(item.final,false) then
      owed := adv.amount - coalesce((select sum((r->>'amount')::numeric) from jsonb_array_elements(adv.repayments) r),0);
      if item.amount <= 0 or item.amount > owed or item.remaining is distinct from owed - item.amount then
        raise exception 'ADVANCE_CHANGED';
      end if;
      seen := array_append(seen,item.advance_id);
      update advances set
        repayments=repayments||jsonb_build_array(jsonb_build_object('payrollId',p_payroll_id,'end',p_end,'amount',item.amount,'final',true)),
        status=case when item.remaining=0 then 'settled' else 'paid' end,
        settled_payroll=case when item.remaining=0 then p_payroll_id else null end
      where advance_id=item.advance_id;
      continue;
    end if;
    due := trunc(adv.amount/adv.installments,2);
    if item.installments is distinct from adv.installments or item.installment is distinct from part
       or item.remaining is distinct from (case when part=adv.installments then 0 else adv.amount-due*part end)
       or item.amount is distinct from (case when part=adv.installments then adv.amount-due*(part-1) else due end) then
      raise exception 'ADVANCE_CHANGED';
    end if;
    seen := array_append(seen,item.advance_id);
    update advances set
      repayments=repayments||jsonb_build_array(jsonb_build_object('payrollId',p_payroll_id,'end',p_end,'amount',item.amount)),
      status=case when part=adv.installments then 'settled' else 'paid' end,
      settled_payroll=case when part=adv.installments then p_payroll_id else null end
    where advance_id=item.advance_id;
  end loop;
  if not (seen @> coalesce(p_settle_ids,'{}') and seen <@ coalesce(p_settle_ids,'{}')) or exists (
    select 1 from payroll_lines l where payroll_id=p_payroll_id and advance_deduction <>
      coalesce((select sum((d->>'amount')::numeric) from jsonb_array_elements(l.advance_details) d),0)
  ) then raise exception 'ADVANCE_CHANGED'; end if;
end $function$;
