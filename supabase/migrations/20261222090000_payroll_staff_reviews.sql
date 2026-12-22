create table if not exists public.payroll_staff_reviews (
  employee_id text not null references public.employees(employee_id) on delete cascade,
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  fingerprint text not null,
  reviewer text not null,
  reviewed_at timestamptz not null default now(),
  primary key (period_start,period_end,employee_id)
);
alter table public.payroll_staff_reviews enable row level security;
revoke all on public.payroll_staff_reviews from public,anon,authenticated;
grant select,insert,update,delete on public.payroll_staff_reviews to service_role;

-- Resolve overlapping weekly and monthly locks by recipient first. A new
-- employee in an already closed group must not be silently added either.
create or replace function public.ppp_employee_lock(p_employee text,p_start date,p_end date)
returns text language sql stable security invoker set search_path='' as $$
  select p.payroll_id from public.payroll_periods p
  where p.status='locked' and p.start_date<=p_end and p.end_date>=p_start
    and (p.pay_group='all'
      or exists(select 1 from public.payroll_lines l where l.payroll_id=p.payroll_id and l.employee_id=p_employee)
      or exists(select 1 from public.employees e left join public.payroll_rules r using(employee_id)
        where e.employee_id=p_employee and p.pay_group=case
          when e.employment_type='outsource' then 'outsource'
          when r.pay_basis='daily' and exists(select 1 from public.settings where key='daily_weekly_pay' and value='true') then 'daily'
          else 'monthly' end))
  order by p.start_date limit 1
$$;
revoke all on function public.ppp_employee_lock(text,date,date) from public,anon,authenticated;
grant execute on function public.ppp_employee_lock(text,date,date) to service_role;

CREATE OR REPLACE FUNCTION public.bvn_edit_time(p_employee text, p_day date, p_field text, p_time text, p_expected text, p_actor text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  day_start timestamptz := p_day::timestamp at time zone 'Asia/Bangkok';
  current_time_text text;
begin
  if p_field not in ('check_in','check_out') or p_time is null or
     (p_time <> '' and p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then
    raise exception 'รูปแบบเวลาไม่ถูกต้อง';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_employee), p_day - date '2000-01-01');
  if public.ppp_employee_lock(p_employee,p_day,p_day) is not null then
    raise exception 'งวดถูกล็อกแล้ว';
  end if;
  select coalesce(to_char((case when p_field='check_in' then min(event_time) else max(event_time) end)
    at time zone 'Asia/Bangkok','HH24:MI'),'') into current_time_text
    from public.attendance_log where employee_id=p_employee and event_type=p_field and validity='accepted'
      and event_time>=day_start and event_time<day_start+interval '24 hours';
  if current_time_text is distinct from p_expected then
    raise exception 'มีการแก้เวลาแล้ว กรุณาโหลดข้อมูลล่าสุดก่อนแก้ไขอีกครั้ง';
  end if;
  if current_time_text='' and p_time='' then raise exception 'ไม่มีเวลาให้ลบในวันนั้น'; end if;
  update public.attendance_log set validity='voided',source='edited by '||p_actor
    where employee_id=p_employee and event_type=p_field and validity='accepted'
      and event_time>=day_start and event_time<day_start+interval '24 hours';
  if p_time<>'' then
    insert into public.attendance_log(employee_id,site_id,event_type,event_time,validity,source,review_status)
    values(p_employee,'',p_field,(p_day+p_time::time) at time zone 'Asia/Bangkok','accepted','admin_edit:'||p_actor,'accepted');
  end if;
end $function$
;
