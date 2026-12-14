import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../supabase/functions/bvn-api/index.ts', import.meta.url), 'utf8');
const helpers = ['weekdayOf', 'leaveQuota', 'leaveType', 'leaveDates', 'classifyLeaveDays', 'summarizeLeave']
  .map(name => source.match(new RegExp('^function ' + name + '\\([^\\n]*(?:\\n[\\s\\S]*?^})?', 'm'))?.[0])
  .join('\n');
const { leaveQuota, leaveDates, classifyLeaveDays, summarizeLeave } = new Function(
  stripTypeScriptTypes(source.match(/^const num = .*$/m)[0] + '\n' + helpers) +
  '\nreturn {leaveQuota, leaveDates, classifyLeaveDays, summarizeLeave};'
)();
const settings = { workdays: '1, 2, 3, 4, 5', quota_vacation: '6' };
const from = '2026-12-24', to = '2027-01-04';
const holidays = {
  '2026-12-25': 'Holiday',
  '2026-12-28': 'กำหนด OT รายวัน',
  '2026-12-31': 'Holiday',
  '2027-01-01': 'Holiday',
};
const dates = leaveDates(from, to, from, to, settings, holidays);
assert.deepEqual(dates, ['2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30', '2027-01-04']);
assert.equal(leaveDates(from, to, '2026-01-01', '2026-12-31', settings, holidays).length, 4);
assert.equal(leaveDates(from, to, '2027-01-01', '2027-12-31', settings, holidays).length, 1);
assert.deepEqual(classifyLeaveDays(dates, 'vacation', settings, from), { paid: 5, unpaid: 0 });
const request = { start_date: from, end_date: to, leave_type: 'ลาพักร้อน' };
assert.equal(summarizeLeave([request, request], from, to, settings, holidays).vacation, 5);
assert.equal(leaveQuota(settings, '2026-01-01').vacation, 1);
assert.equal(leaveQuota(settings, '2026-12-31').vacation, 12);
assert.deepEqual(classifyLeaveDays(['2026-01-02', '2026-01-02', '2026-01-05', '2026-02-02'], 'vacation', settings, '2026-01-01'), { paid: 2, unpaid: 1 });
assert.deepEqual(classifyLeaveDays(['2026-01-02', '2026-02-02', '2026-02-03'], 'vacation', settings, '2026-02-01'), { paid: 1, unpaid: 1 });
console.log('LEAVE_WORKDAYS=PASS');
// The employee leave_request handler must refuse vacation beyond monthly accrual
// (approved + pending counted), using the same leaveQuota/leaveDates rules.
const submit = source.slice(source.indexOf('async leave_request(p)'), source.indexOf('async leave_calendar(p)'));
assert.match(submit, /leaveTypeKey\(leaveType\) === "vacation"/);
assert.match(submit, /\.in\("status", \["approved", "pending"\]\)/);
assert.match(submit, /n > leaveQuota\(s, d\)\.vacation/);
assert.ok(submit.indexOf('n > leaveQuota') < submit.indexOf('leave_requests").insert'), 'accrual check runs before insert');
console.log('leave accrual submit guard: OK');
