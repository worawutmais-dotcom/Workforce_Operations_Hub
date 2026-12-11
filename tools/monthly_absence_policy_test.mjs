// Unit test mirroring previewPayroll() monthly rules:
//  - full calendar month => full salary; partial range => salary/dpm per calendar day (capped)
//  - absent scheduled day (<= today, no attendance/leave, not a day-off holiday) => salary/dpm each
const round = (n) => Math.round(n * 100) / 100;
function monthlyBaseForRange(salary, dpm, start, end) {
  const s = new Date(start + 'T00:00:00Z'), e = new Date(end + 'T00:00:00Z');
  const last = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 0));
  if (s.getUTCDate() === 1 && e.getTime() === last.getTime()) return salary;
  const days = Math.round((e - s) / 86400000) + 1;
  return round(Math.min(salary, (salary / (dpm || 30)) * Math.max(0, days)));
}
const weekdayOf = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
function absence({ start, end, today, workdays = [1, 2, 3, 4, 5], holidays = [], present = [], leave = [], unpaidLeave = 0 }) {
  let scheduled = 0, absent = 0;
  for (let t = new Date(start + 'T00:00:00Z').getTime(); ; t += 86400000) {
    const iso = new Date(t).toISOString().slice(0, 10);
    if (iso > end) break;
    if (!workdays.includes(weekdayOf(iso)) || holidays.includes(iso)) continue;
    scheduled++;
    if (iso > today) continue;
    if (present.includes(iso) || leave.includes(iso)) continue;
    absent++;
  }
  return { scheduled, absent: absent + unpaidLeave };
}
let pass = 0, fail = 0;
const eq = (l, g, w) => (Math.abs(g - w) < 0.01 ? pass++ : (fail++, console.error(`FAIL ${l}: got ${g}, want ${w}`)));
eq('full Nov = full salary', monthlyBaseForRange(15000, 30, '2026-11-01', '2026-11-30'), 15000);
eq('full Feb (28d) = full salary', monthlyBaseForRange(15000, 30, '2027-02-01', '2027-02-28'), 15000);
eq('Nov 18-30 = 13 days', monthlyBaseForRange(15000, 30, '2026-11-18', '2026-11-30'), 6500);
eq('31-day partial capped', monthlyBaseForRange(15000, 30, '2026-12-02', '2027-01-01'), 15000);
// Nov 2026: Mon 2 .. Mon 30; 21 weekdays
let a = absence({ start: '2026-11-01', end: '2026-11-30', today: '2026-12-11' });
eq('no attendance: 21 scheduled', a.scheduled, 21); eq('no attendance: 21 absent', a.absent, 21);
a = absence({ start: '2026-11-01', end: '2026-11-30', today: '2026-12-11', present: ['2026-11-02', '2026-11-03'], leave: ['2026-11-30'], holidays: ['2026-11-04'] });
eq('holiday not scheduled', a.scheduled, 20); eq('present+leave excluded', a.absent, 17);
a = absence({ start: '2026-12-01', end: '2026-12-31', today: '2026-12-11' });
eq('future days not absent', a.absent, 9);
a = absence({ start: '2026-11-01', end: '2026-11-30', today: '2026-12-11', present: Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`), unpaidLeave: 1 });
eq('unpaid leave counts as absent', a.absent, 1);
console.log(`monthly_absence_policy_test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
