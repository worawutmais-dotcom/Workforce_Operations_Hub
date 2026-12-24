// Older unpaid rounds must stay on รอบจ่าย when a later round is closed first.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8');
const src = app.slice(app.indexOf('async function payRoundList(){'), app.indexOf('// Rounds the owner paid before using this system.'));
const weeks = Array.from({ length: 14 }, (_, i) => {
  const d = (n) => new Date(Date.UTC(2026, 11, 21 - 7 * (12 - i) + n)).toISOString().slice(0, 10);
  return { start: d(0), end: d(6), payday: d(7) };
});
const run = async (runs, { out = {}, from = '2026-10-26' } = {}) => {
  const asked = [];
  const api = async (a, p) => { if (a === 'admin_list_payrolls') return { periods: runs }; if (a === 'admin_salary_transfers') return { people: [] }; asked.push(p.startDate); return { lines: [{ workDays: p.endDate >= from ? 5 : 0 }] }; };
  const fn = new Function('api', 'weeks', 'out', `
    let _payWeeklyOn=true,_payHasOutsource=false,_prHidden=[];const state={employees:[1]};
    const loadPayWeeklySetting=async()=>{},prSettings=async()=>({}),todayISO=()=>"2026-12-23",prMonthly=(s,g)=>g==="monthly",prArg=()=>({});
    const prPeriods=g=>g==="daily"?weeks:[],prHasData=pv=>pv.lines.some(l=>l.workDays>0),prKey=r=>[r.group,r.start,r.end].join("|"),prOutside=()=>out;
    ${src}
    return payRoundList().then(l=>({list:l.map(r=>r.start+":"+r.state),hidden:_prHidden.map(r=>r.start)}));`);
  return { ...(await fn(api, weeks, out)), asked };
};
const paid = (s, e) => ({ startDate: s, endDate: e, payGroup: 'daily', status: 'locked', paymentStatus: 'paid', payrollId: 'P' });
const all = weeks.filter((w) => w.end < '2026-12-23' && w.end >= '2026-10-26').map((w) => w.start + ':check');

assert.equal(all.length, 8);
assert.deepEqual((await run([])).list, all, 'nothing closed: every worked round');
assert.deepEqual((await run([paid('2026-12-14', '2026-12-20')])).list, all.slice(0, -1), 'latest closed first: older rounds stay');
assert.deepEqual((await run([paid('2026-12-07', '2026-12-13')])).list, all.filter((x) => !x.startsWith('2026-12-07')), 'middle closed first');
const o = await run([paid('2026-12-14', '2026-12-20')], { out: { 'daily|2026-12-07|2026-12-13': '2026-12-23' } });
assert.deepEqual(o.hidden, ['2026-12-07']); assert.ok(!o.list.some((x) => x.startsWith('2026-12-07'))); assert.equal(o.list.length, 6);
const fresh = await run([], { from: '2026-12-14' });
assert.deepEqual(fresh.list, ['2026-12-14:check']); assert.ok(fresh.asked.length <= 4, 'new shop: no extra calls');
console.log('PAY_ROUND_BACKLOG=PASS (5 cases)');
