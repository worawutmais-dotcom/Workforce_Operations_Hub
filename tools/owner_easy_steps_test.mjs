// Owner review 2026-12-25: forgotten check-outs, pay accounts, one-step advance,
// clock for any day. Runs the real functions cut out of app.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8').replace(/\r\n/g, '\n');
const fn = fs.readFileSync('supabase/functions/swift-handler/index.ts', 'utf8');
const sql = fs.readFileSync('supabase/migrations/20261225120000_employee_pay_accounts.sql', 'utf8');
const cut = (from, to) => { const i = app.indexOf(from); assert.ok(i >= 0, from); return app.slice(i, app.indexOf(to, i) + to.length); };

// setDayTimes: check-out stays after check-in at every single step.
const steps = [];
const pmHM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
let day;
const api = async (_a, p) => {
  const key = p.eventType === 'check_in' ? 'checkIn' : 'checkOut';
  assert.equal(p.expectedTime, day[key], 'sends the time it replaces');
  day[key] = p.time; steps.push(p);
  if (day.checkIn && day.checkOut) assert.ok(day.checkOut > day.checkIn, JSON.stringify(day));
};
const setDayTimes = new Function('api', 'pmHM', cut('async function setDayTimes', '\n}') + ';return setDayTimes')(api, pmHM);
const T = ['', '08:00', '09:00', '12:00', '17:00', '20:00'];
let n = 0;
for (const a of T) for (const b of T) for (const c of T) for (const d of T) {
  if ((a && b && b <= a) || !c || (d && d <= c) || (b && !d) || (b && !a)) continue;
  day = { checkIn: a, checkOut: b };
  await setDayTimes('PPP-0001', '2026-12-22', { ...day }, { checkIn: c, checkOut: d }, 'x');
  assert.deepEqual(day, { checkIn: c, checkOut: d }); n++;
}
assert.ok(n > 50);

// Account rules on the screen match the server.
const err = new Function(cut('function payAccountError', '\n') + ';return payAccountError')();
assert.equal(err('กสิกรไทย', '1234567890'), ''); assert.ok(err('กสิกรไทย', '123')); assert.ok(err('', '1234567890'));
assert.equal(err('พร้อมเพย์', '0812345678'), ''); assert.ok(err('พร้อมเพย์', '1812345678')); assert.equal(err('พร้อมเพย์', ''), '');
const banks = (s) => s.match(/const PAY_BANKS ?= ?(\[[^\]]*\])/)[1].replace(/\s*,\s*/g, ',');
assert.equal(banks(app), banks(fn));

// Who may read and change accounts; the log never holds the full number.
const read = fn.slice(fn.indexOf('async admin_pay_accounts'), fn.indexOf('async admin_save_pay_account'));
const save = fn.slice(fn.indexOf('async admin_save_pay_account'), fn.indexOf('async admin_list_sites'));
assert.match(read, /verify\(p\.adminToken, FIN\)/);
assert.match(save, /verify\(p\.adminToken, \["owner", "manager"\]\)/);
assert.match(save, /n\.slice\(-4\)/);
for (const line of save.split('\n').filter((x) => x.includes('audit('))) assert.match(line, /mask\(/);
assert.doesNotMatch(fn.slice(fn.indexOf('async admin_list_employees'), fn.indexOf('async admin_upsert_employee')), /account_no|pay_accounts/);
assert.match(sql, /enable row level security/); assert.match(sql, /revoke all on table public\.employee_pay_accounts from public, anon, authenticated/);

// Paying at once is one write, and only from the state the button was shown for.
assert.match(fn, /p\.payNow === true \? \{ status: "paid"/);
assert.match(fn, /\.eq\("status", approve \? "pending" : "approved"\)/);

// Earlier days are checked, and an unfinished period is never called money to transfer.
assert.match(app, /startDate:prAdd\(todayISO\(\),-35\)/);
assert.ok(!app.includes('ยอดต้องโอนให้พนักงานงวดนี้'));
// Full-month attendance never touches a day with time, a holiday, leave, today or days after leaving.
const shift = (s, id, date) => (id === 'B' && date >= '2026-11-10' ? { ...s, shift_start: '10:00', shift_end: '19:00' } : s);
const fill = new Function('empShift', 'DAY_OT_OVERRIDE_NAME', cut('function fillTimeDays', '\n}') + ';return fillTimeDays')(shift, 'OT');
const set = { workdays: '1,2,3,4,5,6', shift_start: '09:00', shift_end: '17:00' };
const go = (id, emp, today = '2026-12-25', days = [], leaves = [], hol = []) => fill(id, '2026-11-01', '2026-11-30', days, emp, set, hol, leaves, today);
assert.equal(go('A', {}).length, 25);
assert.ok(go('A', {}).every((d) => new Date(d.date).getUTCDay() !== 0 && d.checkIn === '09:00' && d.checkOut === '17:00'));
assert.equal(go('B', {}).find((d) => d.date === '2026-11-10').checkOut, '19:00');
const some = go('A', { lastWorkDate: '2026-11-20' }, '2026-12-25', [{ employeeId: 'A', date: '2026-11-02', checkIn: '09:30', checkOut: '' }, { employeeId: 'B', date: '2026-11-03', checkIn: '09:00', checkOut: '17:00' }],
  [{ employeeId: 'A', status: 'approved', startDate: '2026-11-04', endDate: '2026-11-05' }, { employeeId: 'A', status: 'pending', startDate: '2026-11-06' }, { employeeId: 'A', status: 'rejected', startDate: '2026-11-07' }],
  [{ date: '2026-11-09', name: 'หยุด' }, { date: '2026-11-10', name: 'OT' }]).map((d) => d.date);
for (const d of ['02', '04', '05', '06', '09', '21']) assert.ok(!some.includes('2026-11-' + d), d);
for (const d of ['03', '07', '10', '20']) assert.ok(some.includes('2026-11-' + d), d);
assert.equal(go('A', {}, '2026-11-03').length, 1);

// One person at a time: questions first, then unconfirmed, then confirmed; nobody is dropped.
const people = new Function(cut('function prPeople', '\n}') + ';return prPeople')();
const list = people([{ employeeId: 'A', reviewedAt: 'x' }, { employeeId: 'B' }, { employeeId: 'C', reviewedAt: 'x' }], [{ id: 'C' }, { id: 'D' }, { text: 'whole round' }]);
assert.equal(list.map((x) => x.id + ':' + x.state).join(' '), 'C:ask D:ask B:ready A:ok');
// Points to look at never count as questions, and never let a person look finished.
const look = people([{ employeeId: 'A', reviewedAt: 'x' }, { employeeId: 'B', reviewedAt: 'x' }], [{ id: 'A', look: 'ค่าจ้างใหม่' }]);
assert.equal(look.map((x) => x.id + ':' + x.state + ':' + x.open.length + ':' + x.looks.length).join(' '), 'A:ready:0:1 B:ok:0:0');
// One problem of one person is one question, however many days it covers.
const group = new Function(cut('function prGroupIssue', '\n}') + ';return prGroupIssue')();
const issue = (employeeId, message) => ({ employeeId, message });
assert.deepEqual([issue('B', '2026-11-03 ไม่มีค่าจ้างที่มีผล'), issue('B', '2026-11-02 ไม่มีค่าจ้างที่มีผล'), issue('A', '2026-11-02 ไม่มีค่าจ้างที่มีผล'), issue('B', 'อื่น')].reduce((a, x) => group(a, x), []),
  [{ id: 'B', why: 'ไม่มีค่าจ้างที่มีผล', dates: ['2026-11-02', '2026-11-03'] }, { id: 'A', why: 'ไม่มีค่าจ้างที่มีผล', dates: ['2026-11-02'] }, { id: 'B', why: 'อื่น', dates: [] }]);
console.log('OWNER_EASY_STEPS=PASS', n);

// Owner 2026-12-25: no draft, closed-period or paid/unpaid steps around pay.
{
  const { readFileSync } = await import('node:fs');
  const { default: check } = await import('node:assert/strict');
  const src = readFileSync('admin_codex/src/app.js', 'utf8');
  const part = (a) => { const i = src.indexOf(a); check.ok(i > 0, a); return src.slice(i, src.indexOf('\n}\n', i)); };
  for (const fn of ['function prDrawIssued(', 'function prDrawCheck(', 'function ahDraw(', 'function ahPayDialog(', 'async function loadPayrollHistory(', 'async function prClose(', 'async function renderOutsourceBills('])
    check.doesNotMatch(part(fn), /ร่าง|ปิดงวด|ปิดยอด|โอนครบ|รอโอน|ยังไม่จ่าย|admin_mark_payroll_paid/, fn);
  const plainPay = new Function(part('function plainPay(') + '\n}\nreturn plainPay')();
  check.equal(plainPay('มี OT รออนุมัติ — อนุมัติก่อนปิดงวด'), 'มี OT รออนุมัติ — อนุมัติก่อนออกสลิป');
  check.match(plainPay('งวดปิดแล้ว · เปิดงวดกลับมาแก้ก่อน'), /ออกสลิปแล้ว · กด “แก้แล้วออกใหม่” ที่หน้าจ่ายเงินและสลิปก่อน/);
  check.match(part('function prDrawCheck('), /← กลับไปรายชื่อ/);
}

// Customer 2026-12-25: pale blue slip, navy table head as on the earlier bills.
{
  const { readFileSync } = await import('node:fs');
  const { default: check } = await import('node:assert/strict');
  const src = readFileSync('admin_codex/src/app.js', 'utf8');
  const slip = src.slice(src.indexOf('async function printPayslip('), src.indexOf('async function issueAllPayslips('));
  check.match(src, /PAY_DOC_BLUE=`[\s\S]{0,120}\.sheet\{background:#dbeaf8\}/);
  check.equal(src.split('${PAY_DOC_BLUE}').length, 3, 'slip and contractor bill share it');
  check.match(slip, /th\{background:#173a63/);
  check.match(slip, /print-color-adjust:exact/);
  check.doesNotMatch(src.slice(src.indexOf('PAY_DOC_BLUE=`'), src.indexOf('async function printPayslip(')), /background:(#fff|rgba\(255)/, 'no white boxes');
}

// Owner 2026-12-25: timesheet and slip from the review page and the calendar.
{
  const { readFileSync } = await import('node:fs');
  const { default: check } = await import('node:assert/strict');
  const src = readFileSync('admin_codex/src/app.js', 'utf8').replaceAll('\r\n', '\n');
  const part = (a) => { const i = src.indexOf(a); check.ok(i > 0, a); return src.slice(i, src.indexOf('\n}\n', i)); };
  for (const fn of ['function openAttendanceCalendar(', 'function pmRenderDetail(']) check.match(part(fn), /personDocButtons\(/, fn);
  // Owner 2026-12-25: the real slip for the chosen dates, never a preview.
  const dialog = part('async function personSlipDialog(');
  check.doesNotMatch(src.slice(src.indexOf('function personDocButtons('), src.indexOf('async function calendarQuickClock(')), /ตัวอย่าง|draft:true/, 'no preview here');
  check.match(dialog, /admin_lock_payroll",\{startDate:span\.start,endDate:span\.end,employeeId:id,token:line\.reviewToken\}/, 'issues exactly the amount on screen');
  check.match(dialog, /go\.hidden=!line\|\|!!open\.length\|\|!prMathOk\(line\)/, 'open questions block the button');
  check.match(src, /<span class="k">ตำแหน่ง<\/span> \$\{esc\(l\.role/, 'the slip has a position row');
  check.match(part('async function printTimesheet('), /\.sheet\{[^}]*background:#dbeaf8/);
  check.doesNotMatch(part('async function printTimesheet('), /#4e7d1e|background:#fff|#f7f9fb|#f6f7f8/i, 'timesheet uses the payslip colours');
  check.match(part('async function printTimesheet('), /netWork\(d\.workedMinutes,hours\)/, 'printed hours leave the break out');
  const f = new Function('prAdd', part('function slipWeeks(') + '\n}\n' + part('function slipFree(') + '\n}\nreturn {slipWeeks,slipFree}')((iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10));
  const dec = { start: '2026-12-01', end: '2026-12-31' }, paid = [{ start: '2026-12-07', end: '2026-12-13' }], show = (l) => l.map((w) => w.free ? w.free.start.slice(5) + '..' + w.free.end.slice(5) : '-');
  check.deepEqual(show(f.slipWeeks(dec, false, paid, '2026-12-24')), ['12-01..12-06', '-', '12-14..12-20', '12-21..12-24', '-'], 'salaried weeks stay inside the month, paid and future weeks are off');
  check.deepEqual(show(f.slipWeeks(dec, true, [], '2027-01-04')), ['11-30..12-06', '12-07..12-13', '12-14..12-20', '12-21..12-27', '12-28..01-03'], 'weekly staff keep full weeks');
  check.deepEqual(f.slipFree('2026-12-01', '2026-12-24', paid), { start: '2026-12-01', end: '2026-12-06' });
  check.equal(f.slipFree('2026-12-08', '2026-12-10', paid), null);
}
