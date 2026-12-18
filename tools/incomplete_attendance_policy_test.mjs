import fs from 'node:fs';

const api = fs.readFileSync(new URL('../supabase/functions/bvn-api/index.ts', import.meta.url), 'utf8');
const mirror = fs.readFileSync(new URL('../supabase/functions/swift-handler/index.ts', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../admin_codex/src/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../admin_codex/src/app.css', import.meta.url), 'utf8');

const requireToken = (source, token, label) => {
  if (!source.includes(token)) throw new Error(`INCOMPLETE_ATTENDANCE_POLICY=FAIL ${label}: missing ${token}`);
};
const forbidToken = (source, token, label) => {
  if (source.includes(token)) throw new Error(`INCOMPLETE_ATTENDANCE_POLICY=FAIL ${label}: found legacy blocker ${token}`);
};

// An incomplete check-in/out remains evidence in Timesheet, but payroll must
// exclude it automatically.  It must never block locking or issuing a slip.
for (const [name, source] of [['bvn-api', api], ['swift-handler', mirror]]) {
  requireToken(source, 'autoExcludedIncompleteDays', `${name} auto exclusion`);
  requireToken(source, 'incompletePolicy: "exclude_from_payroll"', `${name} response policy`);
  forbidToken(source, 'if (data.incompleteDays.length) return reply(false', `${name} payroll lock`);
  forbidToken(source, 'พนักงานมีเวลาเข้า-ออกไม่ครบ กรุณาตรวจ Timesheet ก่อนออกสลิป', `${name} payslip issue`);
}
requireToken(admin, 'ตัดออกอัตโนมัติ', 'admin audit label');
requireToken(admin, 'ยังแสดงใน Timesheet', 'admin audit explanation');
requireToken(admin, 'ตรวจเวลาและ OT ให้ครบก่อนออกสลิป', 'block early issue while allowing timesheet review');
forbidToken(admin, 'data-ts-void', 'manual void control');
requireToken(css, 'ts-auto-cut-cell', 'admin keeps automatic deduction status and correction action from overlapping');

console.log('INCOMPLETE_ATTENDANCE_POLICY=PASS');
