import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../admin_codex/index.html', import.meta.url), 'utf8');
const match = html.match(/function payrollRange[\s\S]*?async function renderPayroll/);
if (!match) throw new Error('PAYROLL_PERIOD_POLICY=FAIL helper missing');
const source = match[0].slice(0, match[0].lastIndexOf('async function renderPayroll'));
const context = { todayISO: () => '2026-11-18' };
vm.createContext(context);
vm.runInContext(`${source}; this.payrollRange=payrollRange; this.payrollMonthRange=payrollMonthRange;`, context);
const check = (kind, date, start, end) => {
  const actual = context.payrollRange(kind, date);
  if (actual.start !== start || actual.end !== end) throw new Error(`PAYROLL_PERIOD_POLICY=FAIL ${kind}/${date}: ${actual.start}..${actual.end}`);
};
check('current', '2026-11-18', '2026-11-01', '2026-11-18');
check('previous', '2026-11-18', '2026-10-01', '2026-10-31');
check('previous', '2026-01-05', '2025-12-01', '2025-12-31');
if (typeof context.payrollMonthRange !== 'function') throw new Error('PAYROLL_PERIOD_POLICY=FAIL month picker helper missing');
const november = context.payrollMonthRange('2026-11');
if (!november || november.start !== '2026-11-01' || november.end !== '2026-11-30') throw new Error('PAYROLL_PERIOD_POLICY=FAIL selected month must use its complete month');
const february = context.payrollMonthRange('2028-02');
if (!february || february.start !== '2028-02-01' || february.end !== '2028-02-29') throw new Error('PAYROLL_PERIOD_POLICY=FAIL selected leap month must include 29 days');
// The next run keeps the shape of the current one, so an item saved for it is
// stored with the exact dates that run will use.
const runs = html.match(/const prAdd=[^\n]*/)[0].replace('const prAdd=','var prAdd=') + html.match(/function nextPayRuns[\s\S]*?\n\}/)[0];
const nextOf = (weekly, start, end, n) => { context.payWeekly = () => weekly; vm.runInContext(runs, context); return context.nextPayRuns({start,end},n).map(p=>p.start+'..'+p.end).join(' '); };
const same = (label, actual, expected) => { if (actual !== expected) throw new Error(`PAYROLL_PERIOD_POLICY=FAIL ${label}: ${actual}`); };
same('week', nextOf(true,'2026-12-21','2026-12-27',2), '2026-12-28..2027-01-03 2027-01-04..2027-01-10');
same('month', nextOf(false,'2026-12-01','2026-12-31',2), '2027-01-01..2027-01-31 2027-02-01..2027-02-28');
same('first half', nextOf(false,'2026-12-01','2026-12-15',2), '2026-12-16..2026-12-31 2027-01-01..2027-01-15');
same('odd range', nextOf(false,'2026-12-03','2026-12-09',2), '');
console.log('PAYROLL_PERIOD_POLICY=PASS');

const handoff = html.match(/function reviewPayrollRange[\s\S]*?function go\(page\)/)[0];
context.ownerState = {};
vm.runInContext(handoff.slice(0, handoff.lastIndexOf('function go(')), context);
context.pmRange = () => ({start:'2026-12-01',end:'2026-12-31'});
if(context.timesheetPayrollRange().start !== '2026-12-01') throw Error('Timesheet must pass the selected month');
context.reviewPayrollRange('2026-12-16','2027-01-15');
context.pmRange = () => ({start:'2027-01-01',end:'2027-01-31'});
const retained = context.timesheetPayrollRange();
if(retained.start !== '2026-12-16' || retained.end !== '2027-01-15') throw Error('Lost cross-year range');
context.pmRange = () => ({start:'2027-02-01',end:'2027-02-28'});
if(context.timesheetPayrollRange().start !== '2027-02-01') throw Error('Kept unrelated payroll range');

const rangeHelpers=html.slice(html.indexOf('function pmDisplayRange('),html.indexOf('function shiftPersonMonth('));
Object.assign(context,{PM_TH_MON:[],fmtDate:d=>d});
vm.runInContext(rangeHelpers,context);
context.pmRange=()=>({start:'2026-12-01',end:'2026-12-31'});
const range=context.pmDisplayRange();
if(!range.custom||range.start!=='2026-12-16'||range.end!=='2027-01-15')throw Error('Custom period mismatch');
const leave={employeeId:'A',status:'approved',startDate:'2026-12-30',endDate:'2027-01-03'};
const dates=context.pmLeaveDates([leave,leave,{...leave,employeeId:'B',status:'pending'}],'2026-12-31','2027-01-01');
if(dates.size!==2||!dates.has('A:2026-12-31')||!dates.has('A:2027-01-01'))throw Error('Leave dates mismatch');
const slipCode=html.slice(html.indexOf('const issuingSlips='),html.indexOf('// Generic CSV download'));
let issued=0,pending=true;
Object.assign(context,{
  state:{role:'owner'},toast:()=>{},clearApiReadCache:()=>{},printPayslip:async()=>{},
  api:async action=>{
    if(action==='admin_list_time_requests')return {requests:pending?[{employeeId:'A',requestType:'overtime',status:'pending',workDate:'2026-12-20'}]:[]};
    if(action==='admin_issue_payslip')issued++;
    return {};
  }
});
vm.runInContext(slipCode,context);
const issue=()=>context.issuePayslip({startDate:range.start,endDate:range.end},'A');
await issue();
if(issued!==0)throw Error('Pending OT was ignored');
pending=false;
await Promise.all([issue(),issue()]);
if(issued!==1)throw Error('Duplicate issue request');
console.log('Timesheet, leave and issue guards PASS');
