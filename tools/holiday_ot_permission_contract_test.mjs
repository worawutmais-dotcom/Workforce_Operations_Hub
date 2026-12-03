// Contract for the holiday-OT permission relationship.  It is intentionally
// source-level because the Edge handler needs Supabase credentials to run.
import fs from 'node:fs';

const admin = fs.readFileSync('admin_codex/src/app.js', 'utf8');
const handler = fs.readFileSync('supabase/functions/swift-handler/index.ts', 'utf8');
const mirror = fs.readFileSync('supabase/functions/bvn-api/index.ts', 'utf8');
const mobile = fs.readFileSync('employee_mobile/lib/main.dart', 'utf8');
const checks = [
  ['Dashboard binds a context menu for each team-calendar date', admin.includes('openTeamHolidayOtMenu') && admin.includes('oncontextmenu')],
  ['Every team-calendar day can open OT from the context menu', admin.includes('const canOpenOt=state.role==="owner"') && !admin.includes('เปิด OT ได้เฉพาะวันหยุด')],
  ['Future calendar dates are actionable for OT configuration', admin.includes('data-team-day="${iso}" title=') && !admin.includes('${future?" disabled":""}')],
  ['Configured OT multiplier is printed in its calendar date', admin.includes('tcd-ot-mult') && admin.includes('เปิด OT ×${otMultiplier}')],
  ['Dashboard offers daily OT multipliers', admin.includes('กำหนด OT ${label} ×${multiplier}') && admin.includes('const choices=[1.5,2,3]')],
  ['Dashboard also permits an owner to open OT on Sunday', admin.includes('isSundayCalendarDate(iso)') && admin.includes('SUNDAY_OT_OVERRIDE_NAME')],
  ['Dashboard permits Saturday OT only when Saturday is configured as an off day', admin.includes('isCompanyDayOff') && admin.includes('isCompanyDayOff(b.dataset.teamDay, dashSettings.workdays)')],
  ['Closing a weekend override deletes it instead of turning it into a closed holiday', admin.includes('api("admin_delete_holiday", {date:iso})') && admin.includes('isWeekendOverride')],
  ['New dates do not crash when no holiday record exists', admin.includes('const current=Number(holiday?.multiplier||0);')],
  ['A normal click on every owner calendar day exposes an OT action', admin.includes('openTeamDayDialog(b.dataset.teamDay, dashboardHolidayByDate[b.dataset.teamDay]') && admin.includes('const canOpenOt=state.role==="owner"')],
  ['Backend blocks check-in on a closed holiday', handler.includes('วันนี้เป็นวันหยุด โปรดรอผู้ดูแลเปิด OT วันหยุดก่อน')],
  ['Backend returns holiday open state and an explicit Admin OT flag to the phone', handler.includes('holidayOpen') && handler.includes('holidayMultiplier') && handler.includes('adminOtOpen') && handler.includes('holidayOpen ? "holiday_work" : "holiday"')],
  ['Phone shows the Admin-open OT multiplier without exposing a pay amount', mobile.includes('เปิดทำงานวันหยุด') && mobile.includes('Admin เปิด OT ×') && mobile.includes('_otMultiplierBadge(') && !mobile.includes('×N = ค่าแรงพิเศษ')],
  ['Mirrored Edge handlers remain identical', handler === mirror],
];
let failures = 0;
for (const [name, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failures++; }
process.exitCode = failures ? 1 : 0;
