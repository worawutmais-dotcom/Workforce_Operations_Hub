-- Unlock a locked payroll period (owner action), atomically reversing what
-- lock_payroll_commit did:
--   * advances settled by this run go back to outstanding ('paid')
--   * payroll adjustments applied to this run go back to 'pending'
--   * the period row is deleted; payroll_lines and payslip_issues cascade
-- A period already marked as paid cannot be unlocked.
create or replace function unlock_payroll_commit(p_payroll_id text)
returns jsonb language plpgsql as $$
declare
  v_status text;
  v_adv int;
  v_adj int;
  v_slips int;
begin
  select coalesce(payment_status, 'unpaid') into v_status
    from payroll_periods where payroll_id = p_payroll_id for update;
  if not found then raise exception 'PERIOD_NOT_FOUND'; end if;
  if v_status = 'paid' then raise exception 'PERIOD_PAID'; end if;

  update advances set status = 'paid', settled_payroll = null
   where settled_payroll = p_payroll_id and status = 'settled';
  get diagnostics v_adv = row_count;

  update payroll_adjustments set status = 'pending', applied_payroll_id = null
   where applied_payroll_id = p_payroll_id and status = 'applied';
  get diagnostics v_adj = row_count;

  select count(*) into v_slips from payslip_issues where payroll_id = p_payroll_id;

  delete from payroll_periods where payroll_id = p_payroll_id;

  return jsonb_build_object('advancesReopened', v_adv, 'adjustmentsReopened', v_adj, 'payslipsVoided', v_slips);
end $$;

revoke all on function unlock_payroll_commit(text) from public, anon, authenticated;
