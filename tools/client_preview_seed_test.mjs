import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const seed = fs.readFileSync(path.join(root, 'supabase', 'seed_client_preview_10_employees.sql'), 'utf8');
const app = fs.readFileSync(path.join(root, 'admin_codex', 'src', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'admin_codex', 'src', 'app.css'), 'utf8');
const checks = [
  ['ten demo identifiers', new Set([...seed.matchAll(/'BVN-(9\d{3})'/g)].map((m) => m[1])).size === 10],
  ['demo cleanup remains scoped', seed.includes("employee_id between 'BVN-9001' and 'BVN-9010'") && seed.includes("invoice_no like 'DEMO-INV-%'")],
  ['four-month attendance range', seed.includes("date_trunc('month', current_date) - interval '3 months'")],
  ['invoice lifecycle samples', ['DRAFT','ISSUED','OVERDUE','PAID'].every((state) => seed.includes(`DEMO-INV-${state}-001`))],
  ['compact calendar presence', app.includes('tcd-pill') && app.includes('team-cal-summary-line')],
  ['calendar daily count in cell', app.includes('ครบ ${fmtInt(complete)}/${fmtInt(expectedN)}') && app.includes('ตรวจ ${fmtInt(missing)}')],
  ['calendar has an explicit planning status and OT action cue', app.includes('team-cal-summary-line') && app.includes('tcd-pill s-warn') && app.includes('คลิกขวาเพื่อกำหนด OT')],
  ['calendar renders readable status labels instead of dot-only cells', app.includes('สถานะทีม: ${stateLabel}') && app.includes('tcd-pill') && css.includes('.tcd-pill')],
  ['calendar highlights configured OT dates for planning', app.includes('tcd-pill s-ot') && app.includes('has-ot-plan')],
  ['team calendar offers a person-by-day view', app.includes('team-matrix') && app.includes('data-team-cal-view="matrix"')],
  ['today leave status', app.includes('วันนี้มีคนลา')],
  ['calendar monthly detail copy', app.includes('เดือนนี้มีใครลาวันไหน') && !app.includes('สรุปวันที่เลือก')],
  ['calendar compact height', css.includes('min-height:56px')],
  ['dashboard overview legend matches donut states', app.includes('const _overviewLegend=') && app.includes('overviewLegendHtml')],
  ['dashboard overview uses the selected progress atelier treatment', css.includes('dashboard-progress-atelier') && css.includes('width:180px!important')],
  ['dashboard overview keeps the shift inside the viewport', css.includes('minmax(0,1.65fr)') && css.includes('focused-attendance-shift{align-self:center;min-width:0!important')],
  ['dashboard priority attention uses live attendance risks', app.includes('const priorityAttention=') && app.includes('focused-attention-row')],
  ['priority attention rows stay inside their list', app.includes('priorityAttention.slice(0,3).map') && !app.includes('</span></button></div>`).join("")}</div>`')],
  ['people uses the directory dossier layout with the selected employee summary first', app.includes('people-directory-dossier') && app.includes('class="emp-card people-dossier"') && app.indexOf('<header class="emp-head">') < app.indexOf('<dl class="emp-facts">')],
  ['leave attention impact is interpolated and contained', app.includes('impact:`กำลังคนลด ${fmtInt(_nLeave)} คน`') && css.includes('min-height:190px!important')],
  ['dashboard priority attention routes to existing workflows', app.includes('data-action-target') && app.includes('data-owner-filter')],
  ['team and work queue retain one shared width', css.includes('.dashboard-expanded-workspace .team-register,') && css.includes('.dashboard-expanded-workspace .cc-work-queue-left{width:100%')],
  ['settings uses the compact density pass', css.includes('settings-final-density') && css.includes('min-height:42px!important')],
  ['settings uses an owner control center with separate policy and recovery zones', app.includes('settings-owner-control-center') && app.includes('settings-owner-actions') && css.includes('settings-owner-control-center') && css.includes('settings-recovery-zone')],
  ['settings keeps one section open through the owner section navigator', app.includes('settings-section-nav') && app.includes('data-settings-section') && css.includes('settings-section-nav') && css.includes('.set-tab.active{display:block!important}')],
  ['payroll readiness is a compact utility strip that leaves focus for policy cards', app.includes('settings-payroll-checkline') && app.includes('settings-payroll-check-actions') && css.includes('settings-payroll-checkline') && css.includes('min-height:44px')],
  ['admin has a persistent dark-mode switch with a full console palette', app.includes('ADMIN_THEME_KEY') && app.includes('themeToggle') && css.includes('admin-dark-mode') && css.includes(':root[data-theme="dark"] #app')],
  ['dark mode is not cleared after the persisted preference has been applied', app.includes('initAdminTheme();') && !app.includes('document.documentElement.removeAttribute("data-theme")')],
  ['dark mode uses one final navy console palette instead of legacy green overrides', css.includes('dark-console-v2') && css.includes('--dark-canvas:#0c1317')],
  ['dark dashboard constrains action icons and owns its canvas surfaces', css.includes('dark-dashboard-surface-v2') && css.includes(':root[data-theme="dark"] #page-dashboard .focused-command-actions svg')],
  ['dark mode finishes with one global console reset that prevents legacy light geometry from leaking through', css.includes('dark-console-final-v3') && css.includes(':root[data-theme="dark"] #app,:root[data-theme="dark"] .main,:root[data-theme="dark"] .content,:root[data-theme="dark"] .page') && css.includes(':root[data-theme="dark"] #page-dashboard .focused-attention-icon svg')],
  ['dark dashboard mirrors the operational layout instead of relying on light-only geometry', css.includes('dark-dashboard-geometry-v4') && css.includes(':root[data-theme="dark"] #page-dashboard .focused-attendance-legend{display:grid!important') && css.includes('grid-template-columns:minmax(0,1.12fr) minmax(520px,.88fr)!important') && css.includes(':root[data-theme="dark"] #page-dashboard .team-cal-grid{display:grid!important;grid-template-columns:repeat(7,minmax(0,1fr))!important')],
  ['dark mode gives Timesheet, Employee, and Payroll their own final readable surface layer', css.includes('dark-route-surface-v5') && css.includes(':root[data-theme="dark"] #page-owner') && css.includes(':root[data-theme="dark"] #page-people') && css.includes(':root[data-theme="dark"] #page-payroll')],
  ['dark mode finishes every operational route with explicit Settings, Timesheet, and Payroll surfaces', css.includes('dark-route-completion-v6') && css.includes(':root[data-theme="dark"] #page-settings .settings-policy-console') && css.includes(':root[data-theme="dark"] #page-owner .ts-exception-main>.head') && css.includes(':root[data-theme="dark"] #page-payroll .notice')],
  ['payroll lists its periods with Buddhist-era years in one selector, in addition to date ranges', app.includes('id="payPeriodSel"') && app.includes('เต็มเดือน (พ.ศ.)') && app.includes('+ym(i).slice(0,4)+543') && app.includes('payrollMonthRange')],
  ['settings policy summary uses readable snapshot cards rather than compressed columns', app.includes('policy-snapshot-grid') && css.includes('policy-snapshot-grid') && css.includes('policy-snapshot-item')],
  ['settings policy cards reset legacy grid rules before rendering live policy values', css.includes('settings-policy-card-reset') && css.includes('display:block!important')],
  ['payroll uses a control desk with a distinct readiness and action queue', app.includes('class="pay-pick"') && app.includes('payroll-readiness-desk') && app.includes('payroll-action-queue') && css.includes('.pay-pick')],
  ['approved leave suppresses dashboard clock actions', app.includes('tc-leave') && app.includes('ลางานอนุมัติ') && app.includes('leaveApproved')],
  ['team daily dialog uses the selected compact audit table treatment', app.includes('team-day-audit-table') && app.includes('team-day-summary') && css.includes('team-day-audit-table')],
  ['Timesheet and Payroll edits refresh their data surface in place instead of rebuilding the page', app.includes('refreshOwnerTimesheetInPlace') && app.includes('refreshPayrollPreviewInPlace') && app.includes('refreshPayrollReview=()=>{ closeModal(); void reopen(); }') && app.includes('await refreshPayrollPreviewInPlace();') && !app.includes('refreshSheetPayroll')],
  ['Timesheet roster exposes an explicit actionable status for each employee', app.includes('pm-row-state') && app.includes('พร้อมตรวจ') && css.includes('.pm-row-state.urgent')],
  ['Timesheet detail has a readiness brief before the calendar or editable table', app.includes('pm-detail-readiness') && app.includes('เวลาถูกต้องทุกวัน') && app.includes('markSheet') && css.includes('.pm-detail-readiness')],
  ['Timesheet uses a right-side employee status rail without a duplicate review queue', app.includes('ts-detail-main') && app.includes('ts-status-rail') && !app.includes('ts-review-rail') && !app.includes('pmRenderReviewQueue') && css.includes('.ts-status-rail')],
  ['Admin contrast hierarchy covers every operational route in both themes', css.includes('admin-contrast-pass-v1') && css.includes('--admin-text-primary') && css.includes('--admin-text-secondary') && css.includes('--admin-text-support') && css.includes('--admin-text-quiet') && ['#page-dashboard','#page-owner','#page-people','#page-payroll','#page-settings'].every((route) => css.includes(`${route} :is(`)) && css.includes(':root[data-theme="dark"] #page-dashboard :is(')],
  ['Admin decision text uses a true near-black light-mode primary', css.includes('--admin-text-primary:#0c1317') && css.includes('--admin-text-secondary:#2d393f')],
  ['Admin legacy text tokens share the near-black light-mode ink', ['--bvn-text:#0c1317','--c-ink:#0c1317','--ink:#0c1317','--ds-ink:#0c1317','--m-ink:#0c1317','--ops-text:#0c1317'].every((token) => css.includes(token))],
  ['settings icons use legible outline treatment', app.includes('return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"')],
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log('CLIENT_PREVIEW_SEED=PASS');

import assert from 'node:assert/strict';
import vm from 'node:vm';
const ctx = { state:{reviewer:'tester'}, fmtHours:String };
const oneLine = name => app.split('\n').find(line=>line.startsWith('function '+name+'('));
vm.runInNewContext([app.slice(app.indexOf('function empShift('),app.indexOf('const empLateMin=')),oneLine('pmHM'),oneLine('otRoundMin'),
  app.slice(app.indexOf('function reviewStamp('),app.indexOf('async function overtimeWarnings('))].join('\n'),ctx);
const day={status:'complete',checkIn:'09:00',checkOut:'18:15'};
const policy={shift_end:'17:30',ot_rounding:'half'};
assert.equal(ctx.reviewOvertime(day,policy).check,true);
assert.equal(ctx.reviewOvertime(day,{...policy,ot_rounding:'hour'}).check,false);
for(const status of ['pending','approved','rejected']){
  assert.equal(ctx.reviewOvertime(day,policy,{status,requestedMinutes:30}).check,status==='pending');
}
const model={e:{id:'a'},cells:[{d:day}],pl:{netPay:1234,advanceDeduction:0}};
const stamp=()=>ctx.reviewStamp(model,{start:'2026-11-01',end:'2026-11-30'}).value;
const beforeEdit=stamp();
day.checkOut='18:16';
assert.notEqual(stamp(),beforeEdit);
const beforeAdvance=stamp();
model.pl.advanceDeduction=500;
assert.notEqual(stamp(),beforeAdvance);
assert.ok(!app.includes('piPayRef'));
console.log('TIMESHEET_REVIEW=PASS');

 // Issuing a slip must process only explicitly edited OT, not every pending request.
const cells = ['approved','pending'].map(st=>({
  dataset:{st,orig:'19'},
  box:{checked:true,defaultChecked:true},
  minutes:{value:'19',defaultValue:'19'},
  querySelector(selector){return selector==='[data-otc]'?this.box:this.minutes}
}));
const start=app.indexOf('const plan=()=>[...cells.filter');
const end=app.indexOf('unsavedOt=()=>cells.some(changed)',start);
assert.ok(start>0&&end>start);
const operations=vm.runInNewContext(app.slice(start,end)+';()=>plan().filter(({td})=>changed(td)).map(p=>p.op).join(",")',{cells});
assert.equal(operations(),'');
cells[0].box.checked=false;
assert.equal(operations(),'remove');
cells[0].box.checked=true;
cells[0].minutes.value='60';
assert.equal(operations(),'edit');
cells[1].box.checked=false;
assert.equal(operations(),'edit,reject');
assert.ok(app.includes('await applyOt(true)'));
console.log('TIMESHEET_OT_ISSUE=PASS');

const boundaryCode=app.slice(app.indexOf('function payWindow('),app.indexOf('async function printTimesheet('));
const windowFor=vm.runInNewContext(boundaryCode+';payWindow');
const coverage=windowFor({history:[{effectiveFrom:'2026-12-20'},{effectiveFrom:'2026-12-16'}]},{lastWorkDate:'2026-12-24'});
assert.ok(coverage('2026-12-15'));
assert.equal(coverage('2026-12-16'),'');
assert.equal(coverage('2026-12-24'),'');
assert.ok(coverage('2026-12-25'));
assert.equal(windowFor(null,{})('2026-12-01'),'');
console.log('TIMESHEET_PAY_WINDOW=PASS');
