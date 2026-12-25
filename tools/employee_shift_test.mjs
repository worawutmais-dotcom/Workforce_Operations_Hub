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
const shop = [['workdays', '1,2,3,4,5'], ['shift_start', '08:30'], ['shift_end', '17:30'], ['shift_grace_min', '5'], ['sso_enabled', 'false'], ['ot_min_hourly', '0'], ['wht_enabled', 'false'], ['late_deduct_wage', 'true']].map(([key, value]) => ({ key, value }));
const run = async (shift, ot = [], times = ['10:00', '20:00']) => {
  records = { employees: ['A', 'B'].map((employee_id) => ({ employee_id, status: 'active' })), payroll_rules: ['A', 'B'].map(pay), settings: [...shop, ...(shift ? [{ key: 'shift:A', value: JSON.stringify(shift) }] : [])],
    attendance_log: days.flatMap((d) => [...punch('A', d, ...times), ...punch('B', d, '10:00', '20:00')]), time_requests: ot };
  const r = await api.previewPayroll('2027-01-11', '2027-01-15');
  return { ...Object.fromEntries(r.lines.map((l) => [l.employeeId, l])), issues: r.reviewIssues };
};
// Default (customer 2026-12-25): lateness is counted and costs the bonus, never wages.
{ const at = shop.findIndex((x) => x.key === 'late_deduct_wage'), [on] = shop.splice(at, 1);
  const d = (await run(null)).A; assert.deepEqual([d.lateDays, d.lateMinutes, d.lateAbsenceDeduction, d.baseGross], [5, 425, 0, 2400]);
  shop.push(on); }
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
assert.match(src, /p_issuer_snapshot: \{ \.\.\.Object\.fromEntries\([^\n]*!\/\^\(shift\|sso\|payweek\):\/\.test\(k\)/);

// OT rules (customer 2026-12-24): 480 a day = 60 an hour, x1.5 = 90, so the
// shop's floor of 100 applies; 960 a day = 180 an hour stays 180.
{
  let base = records.settings; const use = (...x) => { records.settings = [...base.filter((r) => !x.some(([k]) => k === r.key)), ...x.map(([key, value]) => ({ key, value }))]; };
  const line = async () => (await api.previewPayroll('2027-01-11', '2027-01-15')).lines.find((l) => l.employeeId === 'B');
  const hours = async (...mins) => { records.time_requests = mins.map((m, i) => ({ ...ot('B', m)[0], request_id: 'r' + i })); const l = await line(); return [l.otMinutes, l.otGross]; };
  use(['ot_min_hourly', '100']); assert.deepEqual(await hours(60), [60, 100]);
  base = records.settings = base.filter((r) => r.key !== 'ot_min_hourly'); assert.deepEqual(await hours(60), [60, 100], 'missing setting = 100');
  assert.deepEqual(await hours(59), [0, 0], 'under one hour pays nothing');
  assert.deepEqual(await hours(119), [60, 100], '1:59 counts one hour');
  assert.deepEqual(await hours(30, 30), [60, 100], 'whole hours are counted per day');
  use(['ot_rounding', 'half']); assert.deepEqual(await hours(100), [90, 150]);
  use(['ot_rounding', 'none']); assert.deepEqual(await hours(75), [75, 125]);
  use(['ot_rounding', 'hour']);
  records.payroll_rules = records.payroll_rules.map((r) => ({ ...r, base_rate: 960 })); assert.deepEqual(await hours(60), [60, 180], 'a higher wage keeps x1.5');
  records.payroll_rules = records.payroll_rules.map((r) => ({ ...r, ot_enabled: false })); assert.deepEqual(await hours(60), [0, 0], 'the floor never pays somebody without OT');
  records.time_requests = [];

  // Social security: the tick decides per person; the shop switch still rules.
  records.payroll_rules = records.payroll_rules.map((r) => ({ ...r, base_rate: 480 }));
  const sso = async (...x) => { use(...x); return (await api.previewPayroll('2027-01-11', '2027-01-15')).lines.map((l) => [l.employeeId, l.sso > 0]); };
  const on = ['sso_enabled', 'true'], daily = ['sso_daily_enabled', 'true'];
  assert.deepEqual(await sso(on, daily), [['A', true], ['B', true]]);
  assert.deepEqual(await sso(on, daily, ['sso:A', 'false']), [['A', false], ['B', true]]);
  assert.deepEqual(await sso(on, ['sso_daily_enabled', 'false'], ['sso:A', 'true']), [['A', true], ['B', false]]);
  assert.deepEqual(await sso(['sso_enabled', 'false'], ['sso:A', 'true']), [['A', false], ['B', false]]);
}
// Checking out only raises an OT request for whole hours past the finishing time.
{
  let sent = [];
  const at = (rows) => { const q = { eq: () => q, gte: () => q, lte: () => q, limit: () => q, select: () => q, maybeSingle: async () => ({ data: rows[0] || null }), insert: async (r) => { sent.push(r); return {}; }, then: (f) => f({ data: rows }) }; return q; };
  const auto = async (into, out, day = '2027-01-12') => { sent = [];
    const tables = { payroll_rules: [pay('B')], settings: [...shop, { key: 'ot_threshold_hours', value: '8' }], attendance_log: [{ event_time: `${day}T${into}:00+07:00` }] };
    const fn = new Function('db', stripTypeScriptTypes(core) + '\nreturn autoOvertime')({ from: (t) => at(tables[t] || []) });
    await fn('B', Date.parse(`${day}T${out}:00+07:00`)); return sent.map((x) => x.requested_minutes); };
  assert.deepEqual(await auto('08:30', '18:29'), []);
  assert.deepEqual(await auto('08:30', '18:30'), [60]);
  assert.deepEqual(await auto('08:30', '20:10'), [120]);
  assert.deepEqual(await auto('07:00', '17:40'), [], 'an early start is not time past the finishing time');
}
// OT is decided in the day row: only pending requests get buttons, a locked
// round gets none, and approving counts whole hours like payroll does.
{
  const cut = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a))), calls = [];
  const ui = new Function('api', `const state={},allowedPages=()=>['payrules'],esc=String,fmtHours=(m)=>m/60+' h',canEditRecords=()=>true,empShift=()=>({shift_end:'17:00'}),pmHM=(t)=>{const [h,m]=String(t||'').split(':');return (+h||0)*60+(+m||0)};
${cut('function otActualNote', '// OT queue')}${cut('function reviewOvertime', 'function reviewRequests')}${cut('function otLimit', 'function pmBindOt')}return {otCellHtml,otDecide};`)(async (...x) => calls.push(x));
  const m = { e: { id: 'B' }, pl: {}, otLoaded: true, settings: {} }, d = { employeeId: 'B', date: '2027-01-12', checkIn: '09:00', checkOut: '18:40', status: 'complete' };
  const cell = (reqs, over = {}, day = d) => { const c = { d: day, iso: '2027-01-12', dn: 12, plan: 0, otReqs: reqs, otLabel: '—', dayOff: !!over.dayOff, noPay: !!over.noPay }; return ui.otCellHtml({ ...m, ...over, cells: [c] }, c, true); };
  const req = (status, requestedMinutes = 60) => ({ requestId: 'q', workDate: '2027-01-12', status, requestedMinutes, reason: 'r' });
  assert.match(cell([req('pending')]), /data-ot-yes="q".*data-ot-no="q"/);
  assert.doesNotMatch(cell([req('pending')], { pl: { lockedId: 'P' } }), /<button/);
  assert.doesNotMatch(cell([req('approved')]), /data-ot-(yes|no)/);
  assert.doesNotMatch(cell([req('pending', 40)]), /data-ot-yes/, 'under one hour cannot be approved');
  assert.match(cell([req('pending', 180)]), /อนุมัติ 1 h</, 'approves only the time really worked');
  assert.doesNotMatch(cell([req('pending')], {}, { ...d, checkOut: '17:20' }), /data-ot-yes/, 'the server refuses OT nobody worked');
  assert.doesNotMatch(cell([req('pending')], {}, { ...d, checkOut: '' }), /data-ot-yes/);
  assert.match(cell([req('pending', 180)], { dayOff: true }), /data-ot-yes="q">อนุมัติ</, 'a day off counts the whole stay');
  assert.doesNotMatch(cell([req('pending')], { noPay: true }), /data-ot-yes/, 'no approval before pay starts');
  assert.match(cell([req('pending')], { noPay: true, rule: { hasRule: true, payBasis: 'monthly', baseRate: 12000, history: [{ effectiveFrom: '2027-01-15', payBasis: 'monthly', baseRate: 12000 }] } }), /data-ot-yes/, 'one rate: approving asks for the start date first');
  assert.doesNotMatch(cell([req('pending')], { noPay: true, rule: { hasRule: true, payBasis: 'monthly', baseRate: 12000, history: [{ payBasis: 'monthly', baseRate: 12000 }, { payBasis: 'monthly', baseRate: 11000 }] } }), /data-ot-yes/, 'two different rates: the owner picks');
  assert.match(cell([req('pending')], { noPay: true, rule: { hasRule: true, payBasis: 'monthly', baseRate: 12000, history: [{ payBasis: 'monthly', baseRate: 12000 }, { payBasis: 'monthly', baseRate: 12000 }] } }), /data-ot-yes/, 'the same rate saved twice is still one rate');
  assert.match(cell([req('rejected')]), /ไม่อนุมัติ.*data-ot-add="60"/, 'a refusal can be changed');
  assert.match(cell([]), /data-ot-add="60"/, 'work past the shift without a request can be given');
  await ui.otDecide(req('pending', 90), true, 60);
  assert.deepEqual(calls.map(([a, p]) => [a, p.minutes ?? p.decision]), [['admin_update_time_request', 60], ['admin_review_time_request', 'approved']]);
  calls.length = 0; await ui.otDecide(req('pending', 90), false);
  assert.deepEqual(calls.map(([a, p]) => [a, p.decision]), [['admin_review_time_request', 'rejected']]);
}
console.log('employee shift tests passed');
