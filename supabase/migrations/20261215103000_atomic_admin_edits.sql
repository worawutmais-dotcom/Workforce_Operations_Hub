-- Only the verified Edge handler may call these transaction helpers.
create function public.bvn_edit_time(p_employee text,p_day date,p_field text,p_time text,p_expected text,p_actor text)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  day_start timestamptz := p_day::timestamp at time zone 'Asia/Bangkok';
  current_time_text text;
begin
  if p_field not in ('check_in','check_out') or p_time is null or
     (p_time <> '' and p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then
    raise exception 'รูปแบบเวลาไม่ถูกต้อง';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_employee), p_day - date '2000-01-01');
  if exists(select 1 from public.payroll_periods where status='locked' and p_day between start_date and end_date) then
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
end $$;
revoke all on function public.bvn_edit_time(text,date,text,text,text,text) from public,anon,authenticated;
grant execute on function public.bvn_edit_time(text,date,text,text,text,text) to service_role;

create function public.bvn_register_slip(p_payroll text,p_employee text,p_actor text)
returns integer language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  perform 1 from public.payroll_periods where payroll_id=p_payroll and status='locked' for share;
  if not found then raise exception 'ไม่พบงวดที่ล็อกแล้ว'; end if;
  insert into public.payslip_issues as reg(payroll_id,employee_id,issued_at,issued_by,issue_count)
    values(p_payroll,p_employee,clock_timestamp(),p_actor,1)
    on conflict(payroll_id,employee_id) do update
    set issue_count=reg.issue_count+1,issued_at=excluded.issued_at,issued_by=excluded.issued_by
    where reg.issued_at <= excluded.issued_at - interval '5 seconds'
    returning issue_count into n;
  if n is null then raise exception 'เพิ่งออกสลิปนี้แล้ว กรุณารอ 5 วินาทีก่อนพิมพ์ซ้ำ'; end if;
  return n;
end $$;
revoke all on function public.bvn_register_slip(text,text,text) from public,anon,authenticated;
grant execute on function public.bvn_register_slip(text,text,text) to service_role;
