// Sample staff for the trial shop. Everything except clock-ins goes through
// the real API handlers, on the date it would have happened.
export const START = '2026-12-24';
const D = 864e5, iso = (t) => new Date(t).toISOString().slice(0, 10), T = (d) => Date.parse(d + 'T00:00:00Z');
export const addDays = (d, n) => iso(T(d) + n * D);
const F = (o) => ({ dept: 'หน้าร้าน', role: 'พนักงานขาย', in: '08:25', out: '17:32', skip: [], days: {}, ...o });

export const STAFF = [
  F({ name: 'สมชาย ใจดี', basis: 'daily', rate: 500, from: '2026-12-01', note: 'รายวัน · เริ่มเดือนนี้ · เบี้ยขยันขั้น 1' }),
  F({ name: 'สมหญิง แสงทอง', basis: 'monthly', rate: 18000, from: '2026-11-02', role: 'แคชเชียร์', note: 'รายเดือน · ทำงาน 2 เดือน · ขั้น 2' }),
  F({ name: 'มานะ กล้าหาญ', basis: 'daily', rate: 450, from: '2026-10-01', days: { '2026-12-17': { out: '19:35' } }, note: 'รายวัน · 3 เดือน · ขั้น 3 · อยู่เกินกะไม่ได้ขอ OT' }),
  F({ name: 'มานี มีสุข', basis: 'monthly', rate: 20000, from: '2026-09-01', role: 'หัวหน้ากะ', note: 'รายเดือน · 4 เดือน · ขั้น 4' }),
  F({ name: 'ปิติ ยินดี', basis: 'monthly', rate: 25000, from: '2026-07-01', role: 'ผู้จัดการร้าน', note: 'รายเดือน · 6 เดือน · ขั้น 4 (สูงสุด)' }),
  F({ name: 'ชูใจ รักงาน', basis: 'daily', rate: 450, from: '2026-10-01', days: { '2026-12-09': { in: '09:05' } }, note: 'รายวัน · 3 เดือน · มาสายวันที่ 9 เบี้ยขยันหลุด' }),
  F({ name: 'วีระ ศรีสุข', basis: 'monthly', rate: 16000, from: '2026-09-01', dept: 'คลังสินค้า', role: 'พนักงานคลัง', skip: ['2026-12-11'], note: 'รายเดือน · 4 เดือน · ขาดวันที่ 11 เบี้ยขยันหลุด' }),
  F({ name: 'ดวงแก้ว พูนทรัพย์', basis: 'monthly', rate: 17000, from: '2026-11-02', skip: ['2026-12-15'], note: 'รายเดือน · 2 เดือน · ลาป่วยที่อนุมัติแล้ว เบี้ยขยันไม่หลุด' }),
  F({ name: 'กมล ตั้งใจ', basis: 'daily', rate: 420, from: '2026-12-14', note: 'รายวัน · เพิ่งเริ่มกลางเดือน' }),
  F({ name: 'นภา ครึ่งวัน', basis: 'hourly', rate: 65, hours: 4, from: '2026-11-02', out: '12:30', note: 'รายชั่วโมง · ทำครึ่งวันเช้า' }),
  F({ name: 'เพชร รับเหมา', basis: 'daily', rate: 600, from: '2026-11-02', type: 'outsource', wht: 3, dept: 'ช่าง', role: 'ช่างซ่อม', note: 'ผู้รับเหมา · ทำงาน 2 เดือน' }),
  F({ name: 'ใบบัว งานด่วน', basis: 'daily', rate: 650, from: '2026-12-16', type: 'outsource', wht: 1, dept: 'ช่าง', role: 'ช่วยงาน', note: 'ผู้รับเหมา · มาแค่ช่วงสั้นๆ' }),
  F({ name: 'อนันต์ ขยัน', basis: 'daily', rate: 500, from: '2026-10-01', dept: 'คลังสินค้า', role: 'พนักงานคลัง', days: { '2026-12-17': { out: '19:31' }, '2026-12-19': { out: '20:33' }, '2026-12-22': { out: '18:35' } }, leaves: '2026-12-26', note: 'รายวัน · ทำ OT บ่อย · ลาออกสิ้นสัปดาห์นี้' }),
  F({ name: 'ศิริ มั่นคง', basis: 'monthly', rate: 15000, from: '2026-09-01', days: { '2026-11-12': { in: '09:10' }, '2026-12-22': { out: '' } }, note: 'รายเดือน · 4 เดือน · เคยสายเดือนก่อน กลับมาเริ่มขั้น 1 · ลืมกดออกวันที่ 22' }),
];
const SETTINGS = { shift_start: '08:30', shift_end: '17:30', shift_grace_min: '10', lunch_minutes: '60', workdays: '1,2,3,4,5,6', daily_weekly_pay: 'true', daily_pay_weekday: '1',
  pay_frequency: 'monthly', pay_day_1: 'end', pay_day_2: '15', sso_enabled: 'true', sso_daily_enabled: 'true', invoice_company_name: 'ร้านทดลอง (ข้อมูลสมมติ)', invoice_company_address: 'ถนนตัวอย่าง กรุงเทพฯ' };
const jitter = (id, d) => (T(d) / D * 7 + Number(id.slice(-4)) * 3) % 5;
const plus = (hm, m) => { const t = +hm.slice(0, 2) * 60 + +hm.slice(3) + m; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };

export async function clockIns(db, from, to, today) {
  const [{ data: emps }, { data: rules }, { data: log }, { data: hol }, { data: leaves }] = await Promise.all([db.from('employees').select('*').eq('status', 'active'), db.from('payroll_rules').select('employee_id,effective_from'),
    db.from('attendance_log').select('employee_id,event_type,event_time').gte('event_time', from + 'T00:00:00+07:00'), db.from('holidays').select('date'), db.from('leave_requests').select('employee_id,start_date,end_date').eq('status', 'approved')]);
  const have = new Set((log || []).map((l) => l.employee_id + iso(Date.parse(l.event_time) + 252e5) + l.event_type)), off = new Set((hol || []).map((h) => h.date));
  const rows = [];
  for (const e of emps) {
    const p = STAFF.find((s) => s.name === e.name) || F({}), start = p.from || (rules || []).find((r) => r.employee_id === e.employee_id)?.effective_from;
    if (!start) continue;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (d < start || (e.last_work_date && d > e.last_work_date) || new Date(T(d)).getUTCDay() === 0 || off.has(d) || (leaves || []).some((l) => l.employee_id === e.employee_id && l.start_date <= d && l.end_date >= d) || p.skip.includes(d)) continue;
      const x = { in: plus(p.in, -jitter(e.employee_id, d)), out: plus(p.out, jitter(e.employee_id, d)), ...p.days[d] };
      for (const [type, hm] of [['check_in', x.in], ['check_out', x.out]]) {
        if (!hm || (d === today && type === 'check_out' && hm > '16:45') || have.has(e.employee_id + d + type)) continue;
        rows.push({ employee_id: e.employee_id, site_id: 'SHOP', event_type: type, event_time: d + 'T' + hm + ':00+07:00', validity: 'accepted', source: 'mobile_api_location', review_status: 'accepted', device_timezone: 'Asia/Bangkok' });
      }
    }
  }
  if (rows.length) { const { error } = await db.from('attendance_log').insert(rows); if (error) throw Error(error.message); }
  return rows.length;
}

export async function seed({ db, call, setDate, weekStartsFrom = '2026-10-01' }) {
  setDate('2026-07-01');
  await db.from('settings').upsert(Object.entries(SETTINGS).map(([key, value]) => ({ key, value })), { onConflict: 'key' });
  await db.from('work_sites').upsert({ site_id: 'SHOP', name: 'หน้าร้าน', latitude: 13.7563, longitude: 100.5018, radius_m: 200, active: true });
  await db.from('holidays').upsert([['2026-10-13', 'วันนวมินทรมหาราช'], ['2026-10-23', 'วันปิยมหาราช'], ['2026-12-05', 'วันพ่อแห่งชาติ'], ['2026-12-10', 'วันรัฐธรรมนูญ'], ['2026-12-31', 'วันสิ้นปี'], ['2027-01-01', 'วันขึ้นปีใหม่']].map(([date, name]) => ({ date, name, multiplier: 0 })));
  const id = {};
  for (const [i, s] of STAFF.entries()) {
    const r = await call('admin_upsert_employee', { name: s.name, role: s.role, department: s.dept, nationalId: i < 12 ? '1' + String(i + 1).padStart(12, '0') : '', phone: '08' + String(10000000 + i * 1111111), employmentType: s.type || 'employee', outsourceWhtRate: s.wht ?? 3, locationRequired: true });
    id[s.name] = r.id;
    await call('admin_upsert_pay_rule', { employeeId: r.id, payBasis: s.basis, baseRate: s.rate, standardHours: s.hours || 8, otEnabled: true, otMultiplier: 1.5, premiumMultiplier: 1, daysPerMonth: 30, effectiveFrom: s.from });
    // Bonus history counts from the first of a month before the company start (2026-12-01).
    if (s.from < "2026-12-01") { const { error } = await db.from("employees").update({ bonus_history_from: s.from.slice(0, 7) + "-01" }).eq("employee_id", r.id); if (error) throw Error(error.message); }
  }
  const who = (n) => id[STAFF.find((s) => s.name.startsWith(n)).name];
  await clockIns(db, '2026-07-01', START, START);

  const jobs = [], at = (d, fn, order = 1) => jobs.push({ d, fn, order });
  const advance = (n, amount, installments, reason, d, upto, paidOn = d) => {
    let a; at(d, async () => { a = (await call('admin_submit_advance', { employeeId: who(n), amount, installments, reason })).advanceId;
      if (upto === 'rejected') return call('admin_decide_advance', { advanceId: a, decision: 'rejected' });
      if (upto !== 'pending') await call('admin_decide_advance', { advanceId: a, decision: 'approved' }); }, 2);
    if (upto === 'paid') at(paidOn, () => call('admin_mark_advance_paid', { advanceId: a }), 3);
    return () => a;
  };
  advance('ปิติ', 4000, 4, 'ซ่อมรถ', '2026-10-05', 'paid');
  advance('มานี', 5000, 10, 'ค่าเทอมลูก', '2026-11-10', 'paid');
  advance('ศิริ', 1000, 1, 'ค่ายา', '2026-11-18', 'paid');
  advance('ชูใจ', 2000, 2, 'ค่าเช่าห้อง', '2026-12-01', 'paid');
  const cash = advance('ดวงแก้ว', 2000, 2, 'ของใช้จำเป็น', '2026-12-03', 'paid');
  at('2026-12-18', () => call('admin_record_advance_cash', { advanceId: cash(), amount: 2000, note: 'คืนครบเป็นเงินสด' }));
  advance('วีระ', 3000, 3, 'ซื้อของ', '2026-12-15', 'rejected');
  advance('มานะ', 1000, 1, 'ค่าเดินทาง', '2026-12-16', 'paid');
  advance('สมหญิง', 3000, 3, 'ค่ารักษา', '2026-12-22', 'approved');
  advance('สมชาย', 1000, 2, 'ค่าน้ำค่าไฟ', '2026-12-23', 'pending');

  at('2026-12-15', () => call('admin_add_leave', { employeeId: who('ดวงแก้ว'), leaveType: 'ลาป่วย', startDate: '2026-12-15', endDate: '2026-12-15', reason: 'ไข้หวัด' }));
  at('2026-12-23', () => db.from('leave_requests').insert({ request_id: 'LV-trial-1', employee_id: who('มานี'), leave_type: 'ลาพักร้อน', start_date: '2026-12-28', end_date: '2026-12-29', reason: 'กลับบ้าน', status: 'pending', submitted_at: '2026-12-23T03:00:00Z' }));
  const ot = (n, d, m, reason, ok) => at(d, async () => { await call('admin_add_overtime', { employeeId: who(n), workDate: d, requestedMinutes: m, reason });
    if (ok) { const { data } = await db.from('time_requests').select('request_id').eq('employee_id', who(n)).eq('work_date', d).eq('status', 'pending').maybeSingle(); await call('admin_review_time_request', { requestId: data.request_id, decision: 'approved', reviewerNote: '' }); } });
  ot('อนันต์', '2026-12-17', 120, 'ลงของ', true); ot('อนันต์', '2026-12-19', 180, 'นับสต๊อก', false); ot('อนันต์', '2026-12-22', 60, 'ลงของ', false);
  at('2026-12-21', () => call('admin_set_last_work_date', { employeeId: who('อนันต์'), lastWorkDate: '2026-12-26' }));

  const close = (payGroup, startDate, endDate, d) => at(d, async () => {
    const { lines } = await call("admin_preview_payroll", { startDate, endDate, payGroup });
    for (const l of lines) await call("admin_review_sheet", { startDate, endDate, employeeId: l.employeeId, token: l.reviewToken });
    const r = await call('admin_lock_payroll', { startDate, endDate, payGroup });
    await call('admin_mark_payroll_paid', { payrollId: r.payrollId, paymentReference: 'โอนครบ ' + d });
  }, 0);
  for (const m of ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']) {
    const next = iso(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)); close('monthly', m + '-01', addDays(next, -1), next);
  }
  for (let s = '2026-09-28'; s <= '2026-12-07'; s = addDays(s, 7)) { close('daily', s, addDays(s, 6), addDays(s, 7)); if (s >= '2026-11-02') close('outsource', s, addDays(s, 6), addDays(s, 7)); }
  jobs.sort((a, b) => a.d.localeCompare(b.d) || a.order - b.order);
  for (const j of jobs) { setDate(j.d); const r = await j.fn(); if (r?.error) throw Error(j.d + ' ' + r.error.message); }
  setDate(START);
  return id;
}
