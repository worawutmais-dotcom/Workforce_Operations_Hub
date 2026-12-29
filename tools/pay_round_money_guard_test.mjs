// Money guards around closing a pay round: slips must add up, big changes are
// explained, and a mid-month starter is not called absent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const api = fs.readFileSync('supabase/functions/bvn-api/index.ts', 'utf8').replace(/\r\n/g, '\n');
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8').replace(/\r\n/g, '\n');
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return s.slice(i, j); };

const math = new Function(stripTypeScriptTypes('const num=(v:any)=>Number(v)||0, round=(n:number)=>Math.round((n+Number.EPSILON)*100)/100;\n' + cut(api, 'function payrollMathError(', 'async function outstandingAdvances(')) + '\nreturn payrollMathError')();
const ok = { employeeId: 'A', baseGross: 3000, otGross: 187.5, attendanceBonus: 300, grossPay: 3487.5, sso: 150, wht: 0, otherDeduction: 0, advanceDeduction: 1000, netPay: 2337.5, advanceDetails: [{ amount: 600 }, { amount: 400 }] };
assert.equal(math([ok]), '');
for (const bad of [{ netPay: 2337.51 }, { grossPay: 3500 }, { advanceDetails: [{ amount: 999 }] }, { baseGross: NaN }, { sso: -1 }, { netPay: '2337.5' }]) assert.match(math([ok, { ...ok, ...bad }]), /^A /, JSON.stringify(bad));
assert.equal(math([{ ...ok, otherDeduction: 9000, netPay: 0 }]), '', 'deductions above pay stop at zero');

const lock = cut(api, 'async admin_lock_payroll(p) {', 'async admin_list_payrolls(p) {');
for (const guard of ['data.pendingLeave.length', 'payrollMathError(data.lines)']) assert.ok(lock.indexOf(guard) > 0 && lock.indexOf(guard) < lock.indexOf('db.rpc("lock_payroll_commit"'), guard + ' runs before the commit');
assert.match(cut(api, 'async admin_mark_payroll_paid(p) {', 'async admin_list_invoices(p) {'), /expectedNet[\s\S]*payroll_lines[\s\S]*update\(\{ payment_status/);

const ui = new Function('fmtBaht', cut(app, 'const prExtra=', 'async function prDetail(r){') + '\nreturn {prMathOk,prCompare}')((n) => '฿' + n);
assert.ok(ui.prMathOk(ok)); assert.ok(!ui.prMathOk({ ...ok, netPay: 2437.5 }));
const c = ui.prCompare(ok, { ...ok, advanceDeduction: 0, netPay: 3337.5 });
assert.deepEqual([c.diff, c.big, c.why], [-1000, false, 'เงินเบิก −฿1000']);
assert.ok(ui.prCompare({ ...ok, baseGross: 6000, netPay: 5337.5 }, ok).big);

const view = new Function(stripTypeScriptTypes('const ICT=420;' + api.match(/const hhmm = .*/)[0] + '\nconst num=(v:any)=>Number(v)||0;\n' + api.match(/function weekdayOf.*/)[0] + '\n' + cut(api, 'function shiftOn(', '// Net minutes a day') + cut(api, 'function bonusTotals(', 'async function payrollLogs(') + cut(api, 'function bonusView(', 'async function bonusForToday(')) + '\nreturn bonusView')();
const at = (d) => ({ employeeId: 'A', date: d, inTs: Date.parse(d + 'T08:25:00+07:00'), outTs: Date.parse(d + 'T17:30:00+07:00') });
const abs = { workdays: new Set('123456'), offHolidays: new Set(), leave: {}, until: '2026-12-18' };
const status = (days, hired) => { const v = view(days.map(at), '2026-12-18', { shift_start: '08:30' }, ['A'], abs, undefined, new Map([['A', hired]]))[0]; return [v.status, v.partial, v.amount]; };
assert.deepEqual(status(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'], '2026-12-14'), ['waiting', true, 0]);
assert.deepEqual(status(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'], '2026-12-01'), ['absent', false, 0]);
// The guided page: its total box must end on the transfer total, OT is only
// recommended when the clock supports it, and unasked OT is never recommended.
{
  const guide = new Function('fmtBaht', 'fmtHours', cut(app, 'const prPay=', 'const prExtra=') + cut(app, 'const prSum=', 'const prSame=') + cut(app, 'function prAsk(x){', 'function prSteps(') + cut(app, 'function prTotals(', 'function prDrawCheck(').split('\nfunction prNote')[0] + '\nreturn {prAsk,prTotals}')((n) => '฿' + n, (m) => m / 60 + ' ชม.');
  const box = guide.prTotals([{ baseGross: 3000, otGross: 200, sso: 150, netPay: 3050 }, { baseGross: 500, advanceDeduction: 300, otherDeduction: 400, netPay: 0 }]);
  assert.match(box, /เงินได้สุทธิ<\/dt><dd>฿3050</);
  assert.match(box, /รายได้ไม่พอ<\/dt><dd>฿200</);
  const ot = (o) => guide.prAsk({ kind: 'ot', out: true, plain: true, asked: 180, give: 180, ...o }).pick;
  assert.equal(ot({}), 'yes');
  assert.equal(ot({ give: 0 }), 'no');
  assert.equal(ot({ out: false }), undefined);
  assert.equal(ot({ plain: false }), undefined);
  assert.equal(guide.prAsk({ kind: 'over', give: 120 }).pick, undefined);
}
// Worked time shown to people leaves the break out (customer 2026-12-24:
// 09:00-17:00 with a one-hour break is 7 hours, not 8).
{
  const view = new Function(cut(app, 'const breakMin=', 'const workRules=') + cut(app, 'function calDay(', 'let _calSeq=') + cut(app, 'function otRoundMin(', '\n') + '\nconst payFixable=()=>false;\n' + cut(app, 'function otLimit(', '// One dated rate only') + cut(app, 'function otGive(', 'function otCellHtml(') + cut(app, 'function empShift(', 'function pmRange(') + '\nreturn {calDay,calOt,calOtActs,hourMin}')();
  const shop = { shift_start: '09:00', shift_end: '17:00', shift_grace_min: '10', lunch_break_min: '60', ot_threshold_hours: '7' };
  const day = (checkIn, checkOut, workedMinutes) => view.calDay({ date: '2026-12-01', checkIn, checkOut, workedMinutes, status: checkIn && checkOut ? 'complete' : 'incomplete' }, shop, 'A', '2026-12-24');
  assert.deepEqual(day('09:00', '17:00', 480), { net: 420, late: false, tags: [], full: true });
  assert.deepEqual(day('09:10', '17:00', 470).tags, []);
  assert.deepEqual(day('09:20', '16:30', 430).tags, ['สาย 20 นาที', 'ออกก่อน 30 นาที']);
  assert.deepEqual(day('09:00', '18:00', 540).tags, ['เกิน 1 ชม.']);
  assert.ok(day('09:00', '', 0).check);
  // Green = came for the whole shift; blue = approved OT, in the hours payroll pays.
  assert.deepEqual([day('09:10', '17:00', 470), day('09:20', '17:00', 460), day('09:00', '16:30', 450), day('09:00', '', 0)].map((d) => !!d.full), [true, false, false, false]);
  const ots = (...list) => view.calOt(list.map(([status, requestedMinutes]) => ({ status, requestedMinutes })), {});
  assert.deepEqual(ots(['approved', 90]), { tags: [['is-ot', 'OT 1 ชม.']], approved: 60 });
  assert.deepEqual(ots(['approved', 30], ['approved', 30], ['pending', 120], ['rejected', 60]), { tags: [['is-ot', 'OT 1 ชม.'], ['', 'รอ OT 2 ชม.']], approved: 60 });
  assert.deepEqual(ots(['approved', 30]).tags, [['is-ot', 'OT ไม่ครบชั่วโมง']]);
  assert.deepEqual(ots(['rejected', 60]), { tags: [['is-no', 'ไม่ให้ OT']], approved: 0 });
  assert.deepEqual(ots(), { tags: [], approved: 0 });
  // Deciding OT in the calendar never offers more than the clock times support.
  const acts = (checkOut, reqs, o = {}) => { const c = { iso: '2026-12-01', d: { checkIn: '09:00', checkOut }, otReqs: reqs.map(([status, requestedMinutes]) => ({ status, requestedMinutes, workDate: '2026-12-01' })), ...o };
    return view.calOtActs({ settings: shop, e: { id: 'A' }, cells: [c] }, c, o.over).map((a) => a.add ? 'add ' + a.give : a.on ? 'on ' + a.give : a.give); };
  assert.deepEqual(acts('20:00', [['pending', 180]]), [180]);
  assert.deepEqual(acts('19:10', [['pending', 180]]), [120]);
  assert.deepEqual(acts('17:30', [['pending', 60]]), [0]);
  assert.deepEqual(acts('20:00', [['approved', 120], ['pending', 120]]), ['on 120', 60]);
  assert.deepEqual(acts('20:00', [['pending', 60]], { noPay: true }), [0]);
  assert.deepEqual(acts('18:40', [], { over: true }), ['add 60']);
  assert.deepEqual(acts('18:40', [], { over: true, noPay: true }), []);
  assert.deepEqual(acts('17:40', [], { over: true }), []);
  assert.deepEqual(acts('18:40', [['approved', 60]], { over: true }), ['on 60']);
  assert.deepEqual(acts('18:40', [['rejected', 60]], { over: true }), ['add 60']);
  assert.deepEqual(acts('17:40', [['rejected', 60]], { over: true }), []);
  assert.match(api, /checkOut: outStr, workedMinutes: Math\.max\(0, worked - lunch\)/);
}
console.log('PAY_ROUND_MONEY_GUARD=PASS');
