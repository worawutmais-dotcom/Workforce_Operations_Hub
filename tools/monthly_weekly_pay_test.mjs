// Monthly staff paid ahead of the month-end slip (owner 2026-12-29): what was
// ordered plus what the slip leaves always equal the month's net, to the satang.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const src = fs.readFileSync('supabase/functions/swift-handler/index.ts', 'utf8').replace(/\r\n/g, '\n');
let today = '2026-12-21', records = {};
const core = src.slice(src.indexOf('const reply ='), src.indexOf('// ---------- action handlers ----------')).replace(/const todayISO = .*;/, 'const todayISO = () => clock();');
const db = { rpc: async () => ({ data: '', error: null }), from(table) {
  const state = { data: [...(records[table] || [])], error: null };
  const q = new Proxy(state, { get(o, k) {
    if (k === 'then') return undefined;
    if (k === 'range') return (a, b) => { o.data = o.data.slice(a, b + 1); return q; };
    if (k === 'insert') return (rows) => { (records[table] ||= []).push(...rows.map((r, i) => ({ transfer_id: r.slot + r.paid_on + i, ...r }))); return { error: null }; };
    if (k in o) return o[k];
    const f = { eq: (c, v) => (r) => r[c] === v, in: (c, v) => (r) => v.includes(r[c]), gte: (c, v) => (r) => r[c] >= v, lte: (c, v) => (r) => r[c] <= v, lt: (c, v) => (r) => r[c] < v, gt: (c, v) => (r) => r[c] > v }[k];
    // Clock times are filtered by the caller; only plain dates are compared here.
    return (c, v) => { if (f && !/time|submitted/.test(String(c))) o.data = o.data.filter(f(c, v)); return q; };
  } });
  return q;
} };
const api = new Function('db', 'clock', stripTypeScriptTypes(core) + '\nreturn {payAhead,previewPayroll,payrollMathError}')(db, () => today);

const days = (from, to, off = []) => { const out = []; for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10); if (new Date(t).getUTCDay() && !off.includes(d)) out.push(d); } return out; };
const setup = ({ until, off = [], sent = [], ot = [], periods = [], lines = [], salary = 12000, perMonth = 30 }) => {
  records = { employees: [{ employee_id: 'A', name: 'A', status: 'active' }], payroll_rules: [{ employee_id: 'A', pay_basis: 'monthly', base_rate: salary, standard_hours: 8, ot_enabled: true, ot_multiplier: 1.5, days_per_month: perMonth, effective_from: '2026-01-01' }],
    settings: [['absence_deduct_wage', 'true'], ['workdays', '1,2,3,4,5,6'], ['shift_start', '08:30'], ['shift_end', '17:30'], ['sso_enabled', 'true'], ['daily_weekly_pay', 'true'], ['daily_pay_weekday', '1']].map(([key, value]) => ({ key, value })),
    attendance_log: days('2026-12-01', until, off).flatMap((d) => [['check_in', '08:20'], ['check_out', '18:40']].map(([event_type, t]) => ({ employee_id: 'A', validity: 'accepted', event_type, event_time: `${d}T${t}:00+07:00` }))),
    time_requests: ot, salary_transfers: sent, payroll_periods: periods, payroll_lines: lines };
};
const tr = (cover, amount, month = '2026-12-01') => ({ transfer_id: cover, employee_id: 'A', month_start: month, slot: cover, cover_end: cover, amount, paid_on: cover });
const who = async (day, o = {}) => { today = day; setup({ until: day, ...o }); return (await api.payAhead()).people[0]; };
const otDay = { request_id: 'o', employee_id: 'A', request_type: 'overtime', work_date: '2026-12-09', requested_minutes: 60, status: 'approved' };

// Every Monday pays up to Sunday: 2,400 / 2,800 / 2,800 / 2,800, and the slip the rest.
const w = [tr('2026-12-06', 2400), tr('2026-12-13', 2800), tr('2026-12-20', 2800)];
assert.equal((await who('2026-12-07')).amount, 2400);
assert.equal((await who('2026-12-14', { sent: w.slice(0, 1) })).amount, 2800);
let p = await who('2026-12-28', { sent: w });
assert.deepEqual([p.net, p.left, p.paid, p.amount], [11400, 3400, 8000, 2800]);
assert.equal((await who('2026-12-16', { sent: w.slice(0, 1) })).amount, 3600, 'any day of the week, counted to yesterday');
assert.equal((await who('2026-12-14', { sent: [tr('ahead-1', 1000)] })).amount, 13 * 400 - 1000, 'a part payment leaves the rest');
assert.equal((await who('2026-12-14', { sent: w.slice(0, 1), ot: [otDay] })).amount, 2900);
assert.equal((await who('2026-12-14', { sent: w.slice(0, 1), off: ['2026-12-03'] })).amount, 2400, 'an absence found later comes off the next order');
assert.ok((await who('2026-12-31', { sent: [] })).amount <= 11400, 'never more than the month leaves');
assert.equal((await who('2026-12-01')).amount, 0, 'nothing is earned before the first day is over');
// Ticked only for people paid this way lately and not yet since the last payday.
const on = (cover, amount, paid_on) => ({ ...tr(cover, amount), paid_on });
assert.equal((await who('2026-12-21', { sent: [] })).suggest, false);
assert.equal((await who('2026-12-21', { sent: [on('2026-12-13', 2800, '2026-12-14')] })).suggest, true);
assert.equal((await who('2026-12-23', { sent: [on('2026-12-20', 2800, '2026-12-21')] })).suggest, false);

// The order itself: the server counts again and refuses anything that moved.
const audits = [], replies = (ok, message, more) => ({ ok, message, ...more });
const body = src.slice(src.indexOf('  async admin_save_pay_ahead(p)'), src.indexOf('  async admin_delete_salary_transfer(p)'));
const order = new Function('db', 'payAhead', 'verify', 'FIN', 'reply', 'round', 'audit', stripTypeScriptTypes('const h={' + body + '};') + 'return h.admin_save_pay_ahead')(db, api.payAhead, async () => ({ display_name: 'T' }), [], replies, (n) => Math.round((n + Number.EPSILON) * 100) / 100, async (...x) => audits.push(x));
const buy = (...items) => order({ items: items.map(([amount, paid, employeeId = 'A']) => ({ employeeId, amount, paid })) });
today = '2026-12-14'; setup({ until: today, sent: w.slice(0, 1) });
for (const bad of [[2800.01, 2400], [0, 2400], [-5, 2400], [NaN, 2400], [10.005, 2400], [100, 0], [100, undefined], [100, 2400, 'B']]) assert.equal((await buy(bad)).ok, false, JSON.stringify(bad));
assert.equal((await buy([100, 2400], [100, 2400])).ok, false, 'one person once');
assert.equal(records.salary_transfers.length, 1, 'a refused order stores nothing');
assert.deepEqual((({ ok, total }) => [ok, total])(await buy([1000.55, 2400])), [true, 1000.55]);
assert.equal((await buy([1000.55, 2400])).ok, false, 'the same press again is refused');
assert.equal((await buy([1799.45, 3400.55])).ok, true);
assert.deepEqual(records.salary_transfers.slice(1).map((x) => [x.slot, x.cover_end, x.paid_on]), [['ahead-1', '2026-12-13', '2026-12-14'], ['ahead-2', '2026-12-13', '2026-12-14']]);
assert.equal((await api.payAhead()).people[0].amount, 0);
assert.equal(audits.length, 2);

// After the month: the slip explains every baht, and an absence after being paid ahead is carried.
const month = async (o) => { today = '2027-01-04'; setup({ until: '2026-12-31', ...o }); const r = await api.previewPayroll('2026-12-01', '2026-12-31', [], {}, 'monthly'); assert.equal(api.payrollMathError(r.lines), ''); return r.lines[0]; };
const paid = [...w, tr('2026-12-27', 3400)];
let l = await month({ sent: paid, off: ['2026-12-30'] });
assert.deepEqual([l.netPay, l.prepaid.paid, l.prepaid.due, l.prepaid.carryOut], [11020, 11400, 0, 380]);
l = await month({ sent: paid });
assert.equal(l.prepaid.due, l.attendanceBonus, 'only the bonus is left at the close');
assert.equal((await month({})).prepaid, undefined, 'everybody else is unchanged');
// January waits for December, then takes the 380 off the first transfer.
assert.match((await who('2027-01-04', { sent: paid })).blocked, /ธันวาคม 2569 ยังไม่ปิด/);
const closed = { periods: [{ payroll_id: 'P', start_date: '2026-12-01', end_date: '2026-12-31', pay_group: 'monthly', status: 'locked' }], lines: [{ payroll_id: 'P', employee_id: 'A', breakdown: { prepaid: { carryOut: 380 } } }] };
p = await who('2027-01-04', { sent: paid, ...closed });
assert.deepEqual([p.blocked, p.amount], ['', 820]);

assert.match(src, /db\.from\("salary_transfers"\)\.insert\(rows\)/, 'one write for everybody');
assert.match(src, /const state = await prepaidFor\(month \+ "-01", monthEnd\(month\)\), held/, 'a part-month slip may not skip what was paid ahead');
assert.match(fs.readFileSync('supabase/migrations/20261224200000_salary_transfers.sql', 'utf8'), /unique \(employee_id, month_start, slot\)/);
console.log('pay ahead tests passed');

// QA 2026-12-24: changes that could never reach money already closed are refused.
assert.match(src, /const paidRun = await paidRunSince\(id, eff\);/);
assert.match(src, /const paidRun = await paidRunSince\(id, lwd\);/);
assert.match(src, /const locked=await lockedPayrollForDate\(start,employeeId,end\);/, 'extra items check the person, not only the dates');
assert.match(src, /ลงเวลาล่วงหน้าไม่ได้/);
const files = fs.readdirSync('supabase/migrations').sort().filter((f) => /function (public\.)?unlock_payroll_commit/.test(fs.readFileSync('supabase/migrations/' + f, 'utf8')));
assert.match(fs.readFileSync('supabase/migrations/' + files.filter((f) => /create or replace function (public\.)?unlock_payroll_commit/.test(fs.readFileSync('supabase/migrations/' + f, 'utf8'))).at(-1), 'utf8'), /repayments - \(-1\)/, 'reopening a run gives the advance installment back');
// A workday on which nobody clocked in is asked about; money sent to somebody switched off blocks the close.
today = '2026-12-28'; setup({ until: '2026-12-27', off: ['2026-12-10'] });
assert.deepEqual((await api.previewPayroll('2026-12-01', '2026-12-27', [], {}, 'monthly')).quietDays, ['2026-12-10']);
today = '2027-01-04'; setup({ until: '2026-12-01', sent: w }); records.employees[0].status = 'inactive'; records.attendance_log = [];
assert.match((await api.previewPayroll('2026-12-01', '2026-12-31', [], {}, 'monthly')).reviewIssues[0].message, /โอนเงินเดือนนี้ไปแล้ว 8,000 บาท/);
console.log('money guard tests passed');

// Shop decision 2026-12-24: daily staff get one day's wage for a company holiday
// on a workday; coming in adds nothing; Sundays, leavers and outsource get none.
const dailyWeek = async ({ came = [], last = null, type = 'employee', hol = ['2026-12-10'] } = {}) => {
  today = '2026-12-14'; setup({ until: '2026-12-12', off: hol.filter((d) => !came.includes(d)), });
  Object.assign(records.employees[0], { employment_type: type, last_work_date: last });
  Object.assign(records.payroll_rules[0], { pay_basis: 'daily', base_rate: 500 });
  if (last) records.attendance_log = records.attendance_log.filter((r) => r.event_time.slice(0, 10) <= last);
  records.holidays = hol.map((date) => ({ date, name: 'หยุด' }));
  const l = (await api.previewPayroll('2026-12-07', '2026-12-13', [], {}, type === 'outsource' ? 'outsource' : 'daily')).lines[0];
  delete records.holidays;
  return [l.baseGross, l.holidayPayDays || 0, l.holidayPay || 0];
};
assert.deepEqual(await dailyWeek(), [3000, 1, 500]);
assert.deepEqual(await dailyWeek({ came: ['2026-12-10'] }), [3000, 0, 0]);
assert.deepEqual(await dailyWeek({ hol: ['2026-12-13'] }), [3000, 0, 0]);
assert.deepEqual(await dailyWeek({ last: '2026-12-09' }), [1500, 0, 0]);
assert.deepEqual(await dailyWeek({ type: 'outsource' }), [2500, 0, 0]);

// One person's slips (owner 2026-12-25): any cut of the month adds up to the
// month, no day is counted twice, and the group's run leaves that person out.
{
  today = '2027-01-05';
  const span = (a, b) => ['2026-12-' + String(a).padStart(2, '0'), '2026-12-' + String(b).padStart(2, '0')];
  const only = async (a, b) => (await api.previewPayroll(...span(a, b), [], {}, 'all', [], { only: 'A' })).lines[0];
  for (const salary of [18000, 87654]) for (const cuts of [[6, 13, 20, 31], [1, 11, 22, 31], [31, 24, 9]]) {
    setup({ until: '2026-12-31', salary });
    const whole = await only(1, 31), periods = records.payroll_periods, rows = records.payroll_lines, got = [];
    const asc = [...cuts].sort((x, y) => x - y), order = cuts.map((to) => [(asc[asc.indexOf(to) - 1] || 0) + 1, to]);
    for (const [a, b] of order) {
      const l = await only(a, b); got.push(l);
      const [x, y] = span(a, b), id = 'PAY1-A-' + (x + '-' + y).replace(/(\d{4})-(\d\d)-(\d\d)/g, '$1$2$3');
      periods.push({ payroll_id: id, start_date: x, end_date: y, status: 'locked', pay_group: 'one' });
      rows.push({ payroll_id: id, employee_id: 'A', base_gross: l.baseGross, gross_pay: l.grossPay, sso: l.sso, wht: l.wht, net_pay: l.netPay });
    }
    for (const k of ['baseGross', 'grossPay', 'sso', 'wht', 'netPay']) assert.equal(Math.round(got.reduce((t, l) => t + (l[k] || 0), 0) * 100) / 100, whole[k], salary + ' ' + cuts + ' ' + k);
  }
  records.payroll_periods.splice(1);
  const round = await api.previewPayroll(...span(1, 31), [], {}, 'all', [], { forRun: true });
  assert.equal(round.lines.length, 0, 'not in the round once paid apart');
  assert.deepEqual(round.apartLeft, [{ employeeId: 'A', spans: [{ start: '2026-12-01', end: '2026-12-24' }] }], 'and the days still open are named');
}

console.log('daily holiday pay tests passed');
