-- Same function as production already runs (checked 2026-12-24). The older
-- migration 20261211120000 is replayed after the settlement patch on a fresh
-- database and brought back a version that kept the advance installment marked
-- as repaid after a run was reopened, so the re-closed run did not deduct it.
create or replace function public.unlock_payroll_commit(p_payroll_id text)
returns jsonb language plpgsql set search_path to public as $$
declare
  v_status text;
  v_adv int;
  v_adj int;
  v_slips int;
begin
  lock table payroll_periods in share row exclusive mode;
  select coalesce(payment_status, 'unpaid') into v_status
    from payroll_periods where payroll_id = p_payroll_id for update;
  if not found then raise exception 'PERIOD_NOT_FOUND'; end if;
  if v_status = 'paid' then raise exception 'PERIOD_PAID'; end if;

  if exists (select 1 from advances where repayments @> jsonb_build_array(jsonb_build_object('payrollId',p_payroll_id))
      and repayments->-1->>'payrollId' <> p_payroll_id) then
    raise exception 'ADVANCE_LATER_PERIOD';
  end if;
  update advances set status='paid', settled_payroll=null,
    repayments=case when jsonb_array_length(repayments)>0 then repayments - (-1) else repayments end
   where repayments->-1->>'payrollId'=p_payroll_id or (settled_payroll=p_payroll_id and status='settled');
  get diagnostics v_adv = row_count;

  update payroll_adjustments set status = 'pending', applied_payroll_id = null
   where applied_payroll_id = p_payroll_id and status = 'applied';
  get diagnostics v_adj = row_count;

  select count(*) into v_slips from payslip_issues where payroll_id = p_payroll_id;

  delete from payroll_periods where payroll_id = p_payroll_id;

  return jsonb_build_object('advancesReopened', v_adv, 'adjustmentsReopened', v_adj, 'payslipsVoided', v_slips);
end $$;

revoke all on function public.unlock_payroll_commit(text) from public, anon, authenticated;
grant execute on function public.unlock_payroll_commit(text) to service_role;
