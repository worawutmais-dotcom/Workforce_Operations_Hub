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
if (typeof context.defaultPayrollPeriod !== 'function') throw new Error('PAYROLL_PERIOD_POLICY=FAIL default payroll period helper missing');
if (context.defaultPayrollPeriod('2026-12-01') !== 'previous') throw new Error('PAYROLL_PERIOD_POLICY=FAIL first day must open the completed previous month');
if (context.defaultPayrollPeriod('2026-12-02') !== 'previous') throw new Error('PAYROLL_PERIOD_POLICY=FAIL later dates must also open the completed previous month');
if (context.defaultPayrollPeriod('2026-11-18') !== 'previous') throw new Error('PAYROLL_PERIOD_POLICY=FAIL Payroll must always start with the completed previous month');
if (typeof context.payrollMonthRange !== 'function') throw new Error('PAYROLL_PERIOD_POLICY=FAIL month picker helper missing');
const november = context.payrollMonthRange('2026-11');
if (!november || november.start !== '2026-11-01' || november.end !== '2026-11-30') throw new Error('PAYROLL_PERIOD_POLICY=FAIL selected month must use its complete month');
const february = context.payrollMonthRange('2028-02');
if (!february || february.start !== '2028-02-01' || february.end !== '2028-02-29') throw new Error('PAYROLL_PERIOD_POLICY=FAIL selected leap month must include 29 days');
console.log('PAYROLL_PERIOD_POLICY=PASS');
