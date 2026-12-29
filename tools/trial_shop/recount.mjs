// Recounts pay from the raw clock times with separate, simple arithmetic and
// compares every slip with what the API says. Then tries to close a round
// while something is undecided. Run against a freshly started trial shop.
import assert from 'node:assert/strict';
const base = 'http://localhost:' + (process.env.TRIAL_PORT || 18803);
let token; const login = async () => { token = (await (await fetch(base)).text()).match(/"bvn_token","([^"]+)"/)[1]; };
const raw = async (action, p = {}) => (await fetch(base + '/api', { method: 'POST', body: JSON.stringify({ action, adminToken: token, ...p }) })).json();
const api = async (a, p) => { const r = await raw(a, p); if (!r.ok) throw Error(a + ' ' + r.message); return r.data; };
await login();
const M = (t) => +t.slice(0, 2) * 60 + +t.slice(3), r2 = (n) => Math.round((n + 1e-9) * 100) / 100;
const HOL = ['2026-12-05', '2026-12-10', '2026-12-31', '2027-01-01'];
const recount = async (group, startDate, endDate, bonus) => {
  const p = await api('admin_preview_payroll', { startDate, endDate, payGroup: group }), rules = (await api('admin_list_pay_rules')).rules, emps = (await api('admin_list_employees')).employees;
  const days = (await api('admin_attendance_days', { startDate, endDate })).days, leaves = (await api('admin_list_leave_requests')).requests.filter((l) => l.status === 'approved'), adv = (await api('admin_list_advances')).advances;
  const ot = (await api('admin_list_time_requests')).requests.filter((q) => q.status === 'approved' && q.workDate >= startDate && q.workDate <= endDate);
  const want = emps.filter((e) => { const r = rules.find((x) => x.employeeId === e.id); return group === 'outsource' ? e.employmentType === 'outsource' : e.employmentType !== 'outsource' && (r.payBasis === 'daily') === (group === 'daily'); });
  let n = 0;
  for (const e of want) {
    const r = rules.find((x) => x.employeeId === e.id), mine = days.filter((d) => d.employeeId === e.id && d.checkIn && d.checkOut), l = p.lines.find((x) => x.employeeId === e.id);
    if (!mine.length) continue;
    const hourly = r.payBasis === 'hourly', monthly = r.payBasis === 'monthly', std = r.standardHours * 60;
    let pay = monthly ? r.baseRate : 0;
    for (const d of mine) { pay += monthly ? 0 : hourly ? Math.min(std, M(d.checkOut) - M(d.checkIn)) / 60 * r.baseRate : r.baseRate; }
    // Company holidays on a workday are paid to daily staff who did not come in (not contractors).
    if (r.payBasis === 'daily' && group === 'daily') pay += HOL.filter((d) => d >= startDate && d <= endDate && new Date(d).getUTCDay() && !mine.some((x) => x.date === d)).length * r.baseRate;
    if (monthly) for (let t = Date.parse(startDate); t <= Date.parse(endDate); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10); if (new Date(t).getUTCDay() && !HOL.includes(d) && !days.some((x) => x.employeeId === e.id && x.date === d) && !leaves.some((v) => v.employeeId === e.id && v.startDate <= d && v.endDate >= d)) pay -= r2(r.baseRate / 60); } // half a day per absence
    pay = r2(pay);
    const otPay = r2(ot.filter((q) => q.employeeId === e.id).reduce((t, q) => t + q.requestedMinutes / 60 * Math.max(100, (r.otHourlyRate || (monthly ? r.baseRate / 30 : r.baseRate) / r.standardHours) * 1.5), 0));
    const b = bonus[e.name] || 0, gross = pay + otPay + b, out = group === 'outsource';
    const cap = group === 'monthly' ? 875 : 875 * 7 / 31;
    const sso = out ? 0 : r2(Math.min(pay * 0.05, cap)), wht = out ? r2(gross * e.outsourceWhtRate / 100) : 0;
    const due = adv.filter((a) => a.employeeId === e.id && a.status === 'paid').reduce((t, a) => t + a.nextAmount, 0);
    const net = r2(gross - sso - wht - (due <= gross - sso - wht ? due : 0));
    assert.deepEqual({ base: l.baseGross, ot: l.otGross, bonus: l.attendanceBonus, sso: l.sso, wht: l.wht, net: l.netPay }, { base: pay, ot: otPay, bonus: b, sso, wht, net }, e.name + ' ' + startDate); n++;
  }
  assert.equal(n, p.lines.length, 'nobody extra in the run'); console.log('same to the satang:', group, startDate, endDate, n, 'people, net', p.totalNet); return p;
};
await recount('daily', '2026-12-14', '2026-12-20', {}); await recount('outsource', '2026-12-14', '2026-12-20', {});
assert.ok((await (await fetch(base + '/trial/2027-01-04', { method: 'POST' })).json()).ok); await login();
await recount('daily', '2026-12-28', '2027-01-03', { 'สมชาย ใจดี': 300, 'มานะ กล้าหาญ': 500 });
await recount('outsource', '2026-12-28', '2027-01-03', { 'เพชร รับเหมา': 400 });
const bonus = { 'สมหญิง แสงทอง': 400, 'มานี มีสุข': 600, 'ปิติ ยินดี': 600, 'ดวงแก้ว พูนทรัพย์': 400, 'นภา ครึ่งวัน': 400, 'ศิริ มั่นคง': 300 };
const month = { startDate: '2026-12-01', endDate: '2026-12-31', payGroup: 'monthly' };
await recount('monthly', month.startDate, month.endDate, bonus);

// Undecided things must stop the close, and each refusal must leave nothing behind.
const siri = (await api('admin_list_employees')).employees.find((e) => e.name.startsWith('ศิริ')).id;
const refuse = async (re, p = month) => { const r = await raw('admin_lock_payroll', p); assert.ok(!r.ok && re.test(r.message), r.message); console.log('refused:', r.message.slice(0, 80)); };
await refuse(/เวลาเข้า–ออกไม่ครบ/);
await api('admin_set_attendance_time', { employeeId: siri, date: '2026-12-22', eventType: 'check_out', expectedTime: '', time: '17:30', reason: 'ทดสอบ' });
await refuse(/ใบลารออนุมัติ/);
const lv = (await api('admin_list_leave_requests')).requests.find((l) => l.status === 'pending');
// Another group's closed week must not stop this person's leave.
// มานี clocked in on 28-29 Dec: approving the leave as well must be refused.
await api('admin_review_leave', { requestId: lv.requestId, decision: 'approved', note: '' });
await refuse(/มีทั้งเวลาทำงานและใบลา/);
await api('admin_delete_leave_request', { requestId: lv.requestId });
await refuse(/ยังไม่ตรวจ/);
const pv = await api('admin_preview_payroll', month);
await Promise.all(pv.lines.map((l) => api('admin_review_sheet', { ...month, employeeId: l.employeeId, token: l.reviewToken })));
const both = await Promise.all([raw('admin_lock_payroll', month), raw('admin_lock_payroll', month)]);
assert.equal(both.filter((x) => x.ok).length, 1, 'two clicks close once');
const payrollId = both.find((x) => x.ok).data.payrollId, got = await api('admin_get_payroll', { payrollId });
assert.equal(got.totalNet, pv.totalNet, 'stored total equals the reviewed total');
await refuse(/ทับกับ|ยังไม่ตรวจ/); // already closed
assert.ok(!(await raw('admin_mark_payroll_paid', { payrollId, paymentReference: 'x', expectedNet: got.totalNet + 1 })).ok, 'wrong total is refused');
await api('admin_mark_payroll_paid', { payrollId, paymentReference: 'ทดสอบ', expectedNet: got.totalNet });
assert.ok(!(await raw('admin_unlock_payroll', { payrollId, reason: 'ทดสอบการเปิด' })).ok, 'paid round stays closed');
console.log('TRIAL_RECOUNT=PASS'); await fetch(base + '/trial/r', { method: 'POST' });
