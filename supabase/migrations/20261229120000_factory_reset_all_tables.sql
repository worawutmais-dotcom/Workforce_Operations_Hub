-- The reset stopped with "cannot truncate a table referenced in a foreign key
-- constraint" once slips issued, pay adjustments, transfers and contractor
-- bills had tables of their own. All operational tables now go together.
-- Kept: admin users, company settings and the contractor bill number counter,
-- so a bill number already handed out is never used twice.
create or replace function public.app_factory_reset_operational()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  employee_count integer := 0;
begin
  select count(*) into employee_count from employees;

  truncate table employee_identity_requests, mobile_access, attendance_log,
    leave_requests, time_requests, advances, password_requests, invoices,
    payslip_issues, payroll_staff_reviews, payroll_draft_adjustments,
    payroll_adjustments, salary_transfers, employee_pay_accounts,
    payroll_lines, payroll_periods, payroll_rules,
    outsource_bills, outsource_payees,
    employees, work_sites, holidays, login_attempts, audit_log restart identity;

  -- Employee numbers start again from 1: nobody may inherit these.
  delete from settings where key like 'shift:%' or key like 'sso:%' or key like 'payweek:%';

  return jsonb_build_object('employeesRemoved', employee_count);
end;
$$;

revoke all on function public.app_factory_reset_operational() from public, anon, authenticated;
grant execute on function public.app_factory_reset_operational() to service_role;
