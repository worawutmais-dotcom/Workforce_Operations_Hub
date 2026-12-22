import fs from 'node:fs';

const handler = fs.readFileSync('supabase/functions/swift-handler/index.ts', 'utf8');
const mirror = fs.readFileSync('supabase/functions/bvn-api/index.ts', 'utf8');

const checks = [
  ['defines a locked-period lookup by work date', handler.includes('async function lockedPayrollForDate(workDate: string, employeeId: string, end = workDate)')],
  ['blocks approval of OT inside a locked payroll period', handler.includes('const lockedPayroll = decision === "approved" ? await lockedPayrollForDate(request.work_date, request.employee_id) : ""')],
  ['blocks new admin OT inside a locked payroll period', handler.includes('const lockedPayroll = await lockedPayrollForDate(workDate, employeeId)')],
  ['blocks manual attendance edits inside a locked payroll period', handler.includes('await ensurePayrollDateEditable(date, employeeId)')],
  ['keeps both deployed handler sources identical', handler === mirror],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log('LOCKED_PAYROLL_GUARD=PASS');
