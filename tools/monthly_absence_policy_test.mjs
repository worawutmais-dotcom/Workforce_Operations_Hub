// Unit test mirroring previewPayroll() monthly rules:
//  - full calendar month => full salary; partial range => salary × (days ÷ days in that calendar month)
//  - absent scheduled day (<= today, no attendance/leave, not a day-off holiday) => salary/dpm each
const round = (n) => Math.round(n * 100) / 100;
function monthlyBaseForRange(salary, dpm, start, end) {
  const s = Date.parse(start + 'T00:00:00Z'), e = Date.parse(end + 'T00:00:00Z');
  let share = 0;
  for (let t = s; t <= e; t += 86400000) { const d = new Date(t); share += 1 / new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); }
  return round(salary * Math.round(share * 1e6) / 1e6);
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
eq('Dec 2 – Jan 1 = 30/31 + 1/31 = one salary', monthlyBaseForRange(15000, 30, '2026-12-02', '2027-01-01'), 15000);
eq('Dec halves add up to one salary', round(monthlyBaseForRange(18000, 30, '2026-12-01', '2026-12-15') + monthlyBaseForRange(18000, 30, '2026-12-16', '2026-12-31')), 18000);
eq('Dec 1–15 = 15/31', monthlyBaseForRange(18000, 30, '2026-12-01', '2026-12-15'), 8709.68);
eq('Feb halves add up to one salary', round(monthlyBaseForRange(15000, 30, '2027-02-01', '2027-02-14') + monthlyBaseForRange(15000, 30, '2027-02-15', '2027-02-28')), 15000);
eq('two whole months = two salaries', monthlyBaseForRange(15000, 30, '2026-11-01', '2026-12-31'), 30000);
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
