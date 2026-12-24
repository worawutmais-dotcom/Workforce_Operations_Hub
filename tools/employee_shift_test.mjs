// Own working hours per person (owner 2026-12-24): late, OT and the bonus follow
// the person's hours from the chosen date; everybody else is unchanged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const src = fs.readFileSync('supabase/functions/swift-handler/index.ts', 'utf8').replace(/\r\n/g, '\n');
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8').replace(/\r\n/g, '\n');
const core = src.slice(src.indexOf('const reply ='), src.indexOf('Deno.serve(')).replace(/const todayISO = .*;/, 'const todayISO = () => "2027-01-20";');
let records = {};
const db = { from(table) {
  const q = new Proxy({ data: [...(records[table] || [])], eq(k, v) { this.data = this.data.filter((r) => r[k] === v); return q; } }, { get(o, k) { return k === 'then' || k === 'error' ? undefined : k in o ? o[k] : () => q; } });
  return q;
} };
const api = new Function('db', stripTypeScriptTypes(core) + '\nreturn {previewPayroll,shiftOn,otThresholdMin,bonusView}')(db);

const days = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15'];
const punch = (id, date, a, b) => [['check_in', a], ['check_out', b]].map(([event_type, t]) => ({ employee_id: id, validity: 'accepted', event_type, event_time: `${date}T${t}:00+07:00` }));
const pay = (id) => ({ employee_id: id, pay_basis: 'daily', base_rate: 480, standard_hours: 8, ot_enabled: true, ot_multiplier: 1.5, effective_from: '2026-01-01' });
const shop = [['workdays', '1,2,3,4,5'], ['shift_start', '08:30'], ['shift_end', '17:30'], ['shift_grace_min', '5'], ['sso_enabled', 'false'], ['wht_enabled', 'false']].map(([key, value]) => ({ key, value }));
const run = async (shift, ot = [], times = ['10:00', '20:00']) => {
  records = { employees: ['A', 'B'].map((employee_id) => ({ employee_id, status: 'active' })), payroll_rules: ['A', 'B'].map(pay), settings: [...shop, ...(shift ? [{ key: 'shift:A', value: JSON.stringify(shift) }] : [])],
    attendance_log: days.flatMap((d) => [...punch('A', d, ...times), ...punch('B', d, '10:00', '20:00')]), time_requests: ot };
  const r = await api.previewPayroll('2027-01-11', '2027-01-15');
  return { ...Object.fromEntries(r.lines.map((l) => [l.employeeId, l])), issues: r.reviewIssues };
};
const own = [{ from: '2027-01-01', start: '10:00', end: '19:00' }];

// 480 a day / 480 min = 1 baht a minute; in at 10:00 against 08:30 + 5 is 85 min late.
let r = await run(null);
assert.deepEqual([r.A.lateDays, r.A.lateAbsenceDeduction, r.A.baseGross], [5, 425, 1975]);
r = await run(own);
assert.deepEqual([r.A.lateDays, r.A.lateAbsenceDeduction, r.A.baseGross], [0, 0, 2400]);
assert.deepEqual([r.B.lateDays, r.B.lateAbsenceDeduction], [5, 425], 'the other person keeps the shop hours');
assert.equal((await run(own, [], ['10:05', '19:00'])).A.lateDays, 0, 'grace applies to own hours');
assert.equal((await run(own, [], ['10:06', '19:00'])).A.lateMinutes, 5);

// From Wednesday on: Monday and Tuesday stay as they were.
r = await run([{ from: '2027-01-13', start: '10:00', end: '19:00' }]);
assert.deepEqual([r.A.lateDays, r.A.lateAbsenceDeduction], [2, 170]);
// Back to the shop's hours from Thursday.
r = await run([{ from: '2027-01-11', start: '10:00', end: '19:00' }, { from: '2027-01-14', start: '', end: '' }]);
assert.equal(r.A.lateDays, 2);

// Out at 20:00: one hour past 19:00. OT of 60 is payable, 61 is not; for B (17:30) 150 is.
const ot = (employee_id, requested_minutes) => [{ request_id: 'x', employee_id, request_type: 'overtime', work_date: '2027-01-12', requested_minutes, status: 'approved' }];
r = await run(own, ot('A', 60)); assert.equal(r.A.otGross, 90); assert.equal(r.issues.length, 0);
assert.match((await run(own, ot('A', 61))).issues[0].message, /เกินเวลา/);
assert.equal((await run(own, ot('B', 150))).issues.length, 0);

const s = Object.fromEntries(shop.map((x) => [x.key, x.value])), withOwn = { ...s, 'shift:A': JSON.stringify(own) };
assert.equal(api.otThresholdMin(withOwn, 'A', '2027-01-12'), 480);
assert.equal(api.otThresholdMin({ ...s, ot_threshold_hours: '7.5' }, 'A', '2027-01-12'), 450);
assert.equal(api.shiftOn({ ...s, 'shift:A': 'broken' }, 'A', '2027-01-12').start, '08:30');
const worked = days.map((date) => ({ employeeId: 'A', date, inTs: Date.parse(date + 'T10:00:00+07:00'), outTs: Date.parse(date + 'T19:00:00+07:00') }));
assert.equal(api.bonusView(worked, '2027-01-20', s, ['A'])[0].status, 'late');
assert.equal(api.bonusView(worked, '2027-01-20', withOwn, ['A'])[0].status, 'eligible');

// The console reads the same entries the same way.
const ui = new Function(app.slice(app.indexOf('function empShift('), app.indexOf('const empLateMin=')) + 'return empShift')();
const mixed = { ...s, 'shift:A': JSON.stringify([{ from: '2027-01-13', start: '10:00', end: '19:00' }, { from: '2027-01-15', start: '', end: '' }]) };
for (const d of days) { const a = api.shiftOn(mixed, 'A', d), b = ui(mixed, 'A', d); assert.deepEqual([a.start, a.end], [b.shift_start, b.shift_end], d); }
// Each payroll snapshot is returned with payslips: no colleague's hours in it.
assert.match(src, /p_issuer_snapshot: \{ \.\.\.Object\.fromEntries\([^\n]*startsWith\("shift:"\)/);
console.log('employee shift tests passed');
