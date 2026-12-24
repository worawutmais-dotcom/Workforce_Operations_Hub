// Reads the running trial shop and prints pay, bonus and advances per person.
const base = 'http://localhost:' + (process.env.TRIAL_PORT || 18803);
const token = (await (await fetch(base)).text()).match(/"bvn_token","([^"]+)"/)[1];
const api = async (action, p = {}) => { const r = await (await fetch(base + '/api', { method: 'POST', body: JSON.stringify({ action, adminToken: token, ...p }) })).json(); if (!r.ok) throw Error(action + ' ' + r.message); return r.data; };
const { employees } = await api('admin_list_employees'), name = Object.fromEntries(employees.map((e) => [e.id, e.name]));
const b = await api('admin_bonus');
console.log('BONUS', b.date); for (const r of b.rows) console.log(' ', name[r.employeeId], r.level, r.status, r.amount);
const adv = (await api('admin_list_advances')).advances;
console.log('ADVANCES'); for (const a of adv) console.log(' ', name[a.employeeId], a.amount + '/' + a.installments, a.status, 'left', a.remaining, 'next', a.nextAmount);
for (const [g, s, e] of process.argv.slice(2).map((x) => x.split(','))) {
  const p = await api('admin_preview_payroll', { startDate: s, endDate: e, payGroup: g });
  console.log(g, s, e, 'net', p.totalNet, 'incomplete', p.incompleteDays.map((d) => name[d.employeeId] + d.date).join());
  for (const l of p.lines) console.log(' ', name[l.employeeId], 'days', l.workDays, 'base', l.baseGross, 'ot', l.otGross, 'bonus', l.attendanceBonus || 0, 'late', l.lateAbsenceDeduction || 0, 'sso', l.sso, 'wht', l.wht || 0, 'adv', l.advanceDeduction, 'net', l.netPay, (l.reviewIssues || []).join('; '));
}
