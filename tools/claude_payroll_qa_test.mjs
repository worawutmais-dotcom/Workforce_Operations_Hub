// Independent payroll QA (Claude, 2026-12-16) for docs/CLAUDE_PPP_SALARY_REVIEW.md.
// Runs the real previewPayroll from swift-handler against an in-memory database.
// Expected values are worked out by hand in the comments, not copied from output.
// No network, no production data.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

const src=readFileSync("supabase/functions/swift-handler/index.ts","utf8");
const core=src.slice(src.indexOf("const reply ="),src.indexOf("Deno.serve(")).replace(/const todayISO = .*;/,'const todayISO = () => globalThis.__today || "2027-02-01";');
let records={};
const db={from(table){
  const q=new Proxy({data:[...(records[table]||[])],eq(k,v){this.data=this.data.filter(r=>r[k]===v);return q;}},{get(o,k){return (k==="then"||k==="error")?undefined:k in o?o[k]:()=>q}});
  return q;
}};
const api=new Function("db",stripTypeScriptTypes(core)+"\nreturn {previewPayroll,advanceProgress,computePeriodWHT,bonusForToday,payrollRangeError}")(db);
const {previewPayroll,advanceProgress}=api;

const round2=n=>Math.round(n*100)/100;
const pad=n=>String(n).padStart(2,"0");
const weekdays=(y,m)=>{ const out=[]; const last=new Date(Date.UTC(y,m,0)).getUTCDate(); for(let d=1;d<=last;d++){ const dt=new Date(Date.UTC(y,m-1,d)); const w=dt.getUTCDay(); if(w>0&&w<6) out.push(`${y}-${pad(m)}-${pad(d)}`);} return out; };
const shifts=(id,dates,inT="08:30",outT="17:30")=>dates.flatMap(date=>[["check_in",inT],["check_out",outT]].map(([event_type,t])=>({employee_id:id,validity:"accepted",event_type,event_time:`${date}T${t}:00+07:00`})));
const rule=(rate,eff,extra={})=>({employee_id:"A",pay_basis:"monthly",base_rate:rate,standard_hours:8,days_per_month:30,ot_enabled:true,ot_multiplier:1.5,effective_from:eff,...extra});
const baseSettings=[{key:"absence_deduct_wage",value:"true"},{key:"workdays",value:"1,2,3,4,5"},{key:"shift_start",value:"09:00"},{key:"shift_grace_min",value:"5"},{key:"sso_enabled",value:"false"},{key:"wht_enabled",value:"false"}];
const allDays=["2026-10","2026-11","2026-12","2027-01"].flatMap(m=>weekdays(+m.slice(0,4),+m.slice(5)));
const line=r=>r.lines.find(l=>l.employeeId==="A");
const results=[];
const check=(name,fn)=>{ try{ fn(); results.push(["PASS",name]); }catch(e){ results.push(["FAIL",name,e.message.split("\n")[0]]); } };

// ---- 1. Reference case from the brief: 15,000 → 21,000 from 2027-01-01, then 18,000 back-dated to 2026-11-16.
// What the trigger stores: latest row + rate_history keyed by the replaced row's effective date.
const before={...rule(21000,"2027-01-01"),rate_history:{"0001-01-01":rule(15000,null)}};
const after={...rule(18000,"2026-11-16"),rate_history:{"0001-01-01":rule(15000,null),"2027-01-01":rule(21000,"2027-01-01")}};
const months=[["2026-10-01","2026-10-31"],["2026-11-01","2026-11-30"],["2026-12-01","2026-12-31"],["2027-01-01","2027-01-31"]];
const runAll=async(r)=>{ records={payroll_rules:[r],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:shifts("A",allDays)}; const out=[]; for(const [s,e] of months) out.push(await previewPayroll(s,e)); return out; };
const b=await runAll(before), a=await runAll(after);
// Nov: 15 days at 15,000 + 15 days at 18,000 over 30 calendar days = 16,500.
check("retro raise: base per month 15000/16500/18000/21000",()=>assert.deepEqual(a.map(r=>line(r).baseGross),[15000,16500,18000,21000]));
check("retro raise: before edit 15000/15000/15000/21000",()=>assert.deepEqual(b.map(r=>line(r).baseGross),[15000,15000,15000,21000]));
check("retro raise: October identical in every field",()=>assert.deepEqual(line(a[0]),line(b[0])));

// ---- 2. Leap year: rate changes on 29 Feb 2028. 28 days at 15,000 + 1 day at 29,000 over 29 days = 15,482.76.
records={payroll_rules:[{...rule(29000,"2028-02-29"),rate_history:{"0001-01-01":rule(15000,null)}}],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:shifts("A",weekdays(2028,2))};
globalThis.__today="2028-03-01";
const leap=await previewPayroll("2028-02-01","2028-02-29");
check("leap Feb 2028: 15,482.76",()=>assert.equal(line(leap).baseGross,15482.76));

// ---- 3. No rate before the first effective date: never borrow a future rate for the gap.
globalThis.__today="2027-02-01";
records={payroll_rules:[rule(15000,"2026-11-16")],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:shifts("A",weekdays(2026,11))};
const gap=await previewPayroll("2026-11-01","2026-11-30");
// 15 of 30 days rated → 7,500; unrated days are not counted as absences.
check("gap before first rate: 7,500 and 0 absences",()=>{ assert.equal(line(gap).baseGross,7500); assert.equal(line(gap).absentDays,0); });

// ---- 4. Deductions in January 2027 (21 weekdays), 15,000/month, daily = 500, per minute = 500/480.
// Absent 4 Jan → 500. Late 5 Jan in at 09:35 (grace 5 → 30 min) → 30 × 500/480 = 31.25.
// OT 120 min on 6 Jan approved at ×1.5 → 2 h × 62.5 × 1.5 = 187.50.
const jan=weekdays(2027,1).filter(d=>d!=="2027-01-04"&&d!=="2027-01-05");
records={payroll_rules:[rule(15000,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],settings:[...baseSettings,{key:"late_deduct_wage",value:"true"}],
  attendance_log:[...shifts("A",jan),...shifts("A",["2027-01-05"],"09:35","17:35")],
  time_requests:[{employee_id:"A",request_type:"overtime",status:"approved",work_date:"2027-01-06",requested_minutes:120}]};
const ded=line(await previewPayroll("2027-01-01","2027-01-31"));
check("absence 1 day = 500",()=>{ assert.equal(ded.absentDays,1); assert.equal(ded.absenceDeduction,500); });
check("late 30 min = 31.25",()=>assert.equal(ded.lateAbsenceDeduction,31.25));
check("base after deductions = 14,468.75",()=>assert.equal(ded.baseGross,14468.75));
check("OT 2 h ×1.5 = 200 (floor 100)",()=>assert.equal(ded.otGross,200));

// ---- 4b. Customer 2026-12-29: by default an absent day costs a salary half a day; leave and lateness cost nothing.
const free=baseSettings.filter(x=>x.key!=="absence_deduct_wage");
const freeCase=async(basis,logs,start="2027-01-01",end="2027-01-31",leave=[])=>{ records={payroll_rules:[rule(basis==="daily"?500:15000,"2026-01-01",{pay_basis:basis})],employees:[{employee_id:"A",status:"active"}],settings:[...free,{key:"quota_personal",value:"3"}],attendance_log:logs,leave_requests:leave};
  return line(await previewPayroll(start,end)); };
const some=shifts("A",weekdays(2027,1).slice(0,10),"09:40","17:00"), off4=[{employee_id:"A",leave_type:"ลากิจ",start_date:"2027-01-18",end_date:"2027-01-21",status:"approved"},{employee_id:"A",leave_type:"ลาอื่น",start_date:"2027-01-22",end_date:"2027-01-22",status:"approved"}];
const kept=await freeCase("monthly",some,undefined,undefined,off4), keptWeek=await freeCase("monthly",some,"2027-01-18","2027-01-24"), ghost=await freeCase("monthly",[]), paidByDay=await freeCase("daily",some);
check("monthly: 6 absent days = 6 x 250, late and over-quota leave free, no bonus",()=>{ assert.equal(kept.absentDays,6); assert.equal(kept.baseGross,13500); assert.equal(kept.absenceDeduction,1500); assert.equal(kept.absenceHalf,true); assert.equal(kept.lateAbsenceDeduction,0); assert.ok(kept.absentDays>0); assert.equal(kept.paidLeaveDays,5); assert.equal(kept.unpaidLeaveDays,0); assert.equal(kept.attendanceBonus||0,0); });
check("monthly: a week away in a week's slip = 7/31 less 5 half days",()=>assert.equal(keptWeek.baseGross,2137.09));
check("monthly: no work and no leave all month → 0",()=>assert.equal(ghost.baseGross,0));
check("daily: still paid for days worked only",()=>assert.equal(paidByDay.baseGross,5000));

// ---- 5. Unpaid leave over quota: personal leave quota 3, 4 days taken → 1 day (500) deducted.
records={payroll_rules:[rule(15000,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],settings:[...baseSettings,{key:"quota_personal",value:"3"}],
  attendance_log:shifts("A",weekdays(2027,1).filter(d=>!["2027-01-11","2027-01-12","2027-01-13","2027-01-14"].includes(d))),
  leave_requests:[{employee_id:"A",leave_type:"ลากิจ",start_date:"2027-01-11",end_date:"2027-01-14",status:"approved"}]};
const lv=line(await previewPayroll("2027-01-01","2027-01-31"));
check("personal leave 4 days, quota 3 → 500 deducted",()=>{ assert.equal(lv.paidLeaveDays,3); assert.equal(lv.unpaidLeaveDays,1); assert.equal(lv.absenceDeduction,500); });

// ---- 6. Advance 1,000 in 3 installments = 333.33 + 333.33 + 333.34.
check("advance 1,000 / 3 installments",()=>{ const loan={amount:1000,installments:3,repayments:[]}; const got=[]; for(let i=0;i<3;i++){ const p=advanceProgress(loan); got.push(p.nextAmount); loan.repayments.push({amount:p.nextAmount}); } assert.deepEqual(got,[333.33,333.33,333.34]); });

// ---- 7. Statutory caps when paying twice a month (Settings allows pay_frequency = semimonthly).
// Social security is capped at 750 per MONTH; two half-month runs of a 30,000 salary must not total 1,500.
// Withholding must annualise each half-month run by 24, not 12.
records={payroll_rules:[rule(30000,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],
  settings:[...baseSettings.filter(s=>!/sso_enabled|wht_enabled/.test(s.key)),{key:"sso_enabled",value:"true"},{key:"pay_frequency",value:"semimonthly"}],
  attendance_log:shifts("A",weekdays(2027,1))};
const h1=line(await previewPayroll("2027-01-01","2027-01-15")), h2=line(await previewPayroll("2027-01-16","2027-01-31"));
const full=line(await previewPayroll("2027-01-01","2027-01-31"));
check("semimonthly: SSO for the month ≤ 875 (2570 statutory cap)",()=>assert.ok(h1.sso+h2.sso<=875,`got ${h1.sso} + ${h2.sso} = ${h1.sso+h2.sso}`));
check("semimonthly: WHT halves both taxed, within 5% of monthly",()=>assert.ok(h1.wht>0&&h2.wht>0&&Math.abs((h1.wht+h2.wht)-full.wht)<=full.wht*0.05,`halves ${h1.wht} + ${h2.wht} = ${(h1.wht+h2.wht).toFixed(2)} vs month ${full.wht}`));

check("full month SSO = 875 in 2570 (auto cap)",()=>assert.equal(full.sso,875));
// Auto cap by year: 2568 → 750, 2572 → 1,000, 2575 → 1,150; manual setting still honoured.
for (const [y, want] of [[2025, 750], [2029, 1000], [2032, 1150]]) {
  records.attendance_log = shifts("A", weekdays(y, 1)); records.payroll_rules = [rule(30000, `${y-1}-01-01`)];
  const l = line(await previewPayroll(`${y}-01-01`, `${y}-01-31`));
  check(`auto SSO cap ${y + 543} = ${want}`, () => assert.equal(l.sso, want));
}
records.settings = [...records.settings, { key: "sso_cap_auto", value: "false" }, { key: "sso_cap", value: "750" }];
{ records.attendance_log = shifts("A", weekdays(2029, 1)); records.payroll_rules = [rule(30000, "2028-01-01")]; const l = line(await previewPayroll("2029-01-01", "2029-01-31")); check("manual cap 750 overrides auto", () => assert.equal(l.sso, 750)); }
check("advance 5,000 / 10 installments = 9×500 + 500, 1,000 / 10 = 9×100 + 100",()=>{ for(const [amt,each] of [[5000,500],[1000,100],[3000,300]]){ const loan={amount:amt,installments:10,repayments:[]}; let sum=0; for(let i=0;i<10;i++){ const p=advanceProgress(loan); assert.equal(p.nextAmount,each); sum+=p.nextAmount; loan.repayments.push({amount:p.nextAmount}); } assert.equal(Math.round(sum*100)/100,amt); assert.equal(advanceProgress(loan).remaining,0); } });
check("advance 2,000 / 7 installments sums to 2,000",()=>{ const loan={amount:2000,installments:7,repayments:[]}; let c=0; for(let i=0;i<7;i++){ const p=advanceProgress(loan); c+=Math.round(p.nextAmount*100); loan.repayments.push({}); } assert.equal(c,200000); });
// ---- 8. Fixed OT rate per employee (customer: 100 baht per hour on a normal day).
// 13,500/month, 7 h/day: wage-based OT = 13500/30/7 x 1.5 = 96.43/h.
const otCase=async(fixed)=>{ records={payroll_rules:[rule(13500,"2026-01-01",{standard_hours:7,ot_hourly_rate:fixed})],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,
  holidays:[{date:"2027-01-13",name:"Company OT day",multiplier:2}],
  attendance_log:shifts("A",weekdays(2027,1),"08:30","16:30"),
  time_requests:[{employee_id:"A",request_type:"overtime",status:"approved",work_date:"2027-01-12",requested_minutes:120},{employee_id:"A",request_type:"overtime",status:"approved",work_date:"2027-01-13",requested_minutes:60}]};
  return line(await previewPayroll("2027-01-01","2027-01-31")); };
const fixedOt=await otCase(100), wageOt=await otCase(null);
check("fixed OT 100/h: 2 h normal + 1 h at x2 = 200 + 133.33",()=>assert.equal(fixedOt.otGross,333.33));
check("no fixed OT keeps wage formula: 2 h x 100 (floor) + 1 h x 128.57 = 328.57",()=>assert.equal(wageOt.otGross,328.57));
// ---- 9. Daily staff are not charged SSO unless sso_daily_enabled is on.
const ssoCase=async(basis,dailyOn)=>{ records={payroll_rules:[rule(basis==="daily"?500:15000,"2026-01-01",{pay_basis:basis})],employees:[{employee_id:"A",status:"active"}],
  settings:[...baseSettings.filter(x=>x.key!=="sso_enabled"),{key:"sso_enabled",value:"true"},...(dailyOn?[{key:"sso_daily_enabled",value:"true"}]:[])],attendance_log:shifts("A",weekdays(2027,1))};
  return line(await previewPayroll("2027-01-01","2027-01-31")); };
const d0=await ssoCase("daily",false), d1=await ssoCase("daily",true), m0=await ssoCase("monthly",false);
check("daily 21 days x 500 = 10,500: SSO 0 by default",()=>{ assert.equal(d0.baseGross,10500,"base"); assert.equal(d0.sso,0,"sso"); assert.equal(d0.netPay,d0.grossPay,`net ${d0.netPay} gross ${d0.grossPay} bonus ${d0.attendanceBonus}`); });
check("daily with sso_daily_enabled: SSO 525",()=>assert.equal(d1.sso,525));
check("monthly 15,000 still SSO 750",()=>assert.equal(m0.sso,750));
// ---- 10. Absent on every scheduled day = 0 base (owner policy). Nov 2026, Mon-Sat, 10,000.
const absCase=async(logDays)=>{ records={payroll_rules:[rule(10000,null)],employees:[{employee_id:"A",status:"active"}],settings:[...baseSettings.filter(x=>x.key!=="workdays"&&x.key!=="sso_enabled"),{key:"workdays",value:"1,2,3,4,5,6"},{key:"sso_enabled",value:"true"}],attendance_log:shifts("A",logDays)};
  return line(await previewPayroll("2026-11-01","2026-11-30")); };
const none=await absCase([]), one=await absCase(["2026-11-02"]);
check("no attendance all month: base 0, SSO 0, net 0 (was 1,666.67)",()=>{ assert.equal(none.scheduledDays,25); assert.equal(none.baseGross,0); assert.equal(none.sso,0); assert.equal(none.netPay,0); });
check("one day worked: 10,000 - 24 x 333.33 = 2,000 (per-day rule unchanged)",()=>assert.equal(one.baseGross,2000));
const lockSrc=src.slice(src.indexOf("async admin_lock_payroll"),src.indexOf("async admin_list_payrolls"));
check("lock refuses pending OT in the period",()=>{ assert.match(lockSrc,/eq\("status", "pending"\)[\s\S]*gte\("work_date", data\.startDate\)[\s\S]*lte\("work_date", data\.endDate\)/); assert.match(lockSrc,/OT รออนุมัติ/); });
const issueSrc=src.slice(src.indexOf("async admin_issue_payslip"),src.indexOf("async admin_list_payslip_issues"));
check("payslip only from a locked period",()=>{ assert.doesNotMatch(issueSrc,/previewPayroll\(/); assert.match(issueSrc,/ปิดงวดก่อนออกสลิป/); });
const app=readFileSync("admin_codex/src/app.js","utf8");
check("draft watermark only inside printPayslip",()=>{ const start=app.indexOf("async function printPayslip("), end=app.indexOf("\nfunction ",start+10); const uses=[...app.matchAll(/isDraft/g)].map(m=>m.index); assert.ok(uses.length>=3); assert.ok(uses.every(i=>i>start&&i<end),"isDraft used outside printPayslip"); });

// ---- 11. Attendance bonus (from 1 Dec 2026): a month with no late arrival scores; streak 1..4 pays 300/400/500/600.
// Shift 09:00 + grace 5 → in at 09:05 is on time, 09:06 is late. Bonus is only paid once the month has ended.
const bonusMonthsList=["2026-12","2027-01","2027-02","2027-03","2027-04"];
const bonusDays=bonusMonthsList.flatMap(m=>weekdays(+m.slice(0,4),+m.slice(5)));
const bonusRun=async(logs,start,end,today,extra={})=>{ globalThis.__today=today; records={payroll_rules:[rule(15000,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:logs,...extra}; return line(await previewPayroll(start,end)); };
const onTime=shifts("A",bonusDays,"09:05","18:00");
const bDec=await bonusRun(onTime,"2026-12-01","2026-12-31","2027-01-05");
const bMar=await bonusRun(onTime,"2027-03-01","2027-03-31","2027-04-05");
const bApr=await bonusRun(onTime,"2027-04-01","2027-04-30","2027-05-05");
check("bonus: Dec on time (in 09:05) = 300",()=>assert.equal(bDec.attendanceBonus,300));
check("bonus: 4th straight month = 600, 5th stays 600",()=>{ assert.equal(bMar.attendanceBonus,600); assert.equal(bApr.attendanceBonus,600); });
const lateJan=[...shifts("A",bonusDays.filter(d=>d!=="2027-01-12"),"09:05","18:00"),...shifts("A",["2027-01-12"],"09:06","18:00")];
const bJan=await bonusRun(lateJan,"2027-01-01","2027-01-31","2027-02-05"), bFeb=await bonusRun(lateJan,"2027-02-01","2027-02-28","2027-03-05");
check("bonus: one late (09:06) in Jan → Jan 0, Feb restarts at 300",()=>{ assert.equal(bJan.attendanceBonus||0,0); assert.equal(bFeb.attendanceBonus,300); });
const bOpen=await bonusRun(onTime,"2026-12-01","2026-12-31","2026-12-20");
check("bonus: month not ended yet → 0 in preview",()=>assert.equal(bOpen.attendanceBonus||0,0));
const bNov=await bonusRun(shifts("A",weekdays(2026,11),"08:30","17:30"),"2026-11-01","2026-11-30","2026-12-05");
check("bonus: before Dec 2026 never paid",()=>assert.equal(bNov.attendanceBonus||0,0));
const h1b=await bonusRun(onTime,"2026-12-01","2026-12-15","2027-01-05"), h2b=await bonusRun(onTime,"2026-12-16","2026-12-31","2027-01-05");
check("bonus: twice-monthly pays once, in the run holding month end",()=>{ assert.equal(h1b.attendanceBonus||0,0); assert.equal(h2b.attendanceBonus,300); });
check("bonus: added to gross, not to SSO base",()=>{ assert.equal(bDec.grossPay,round2(bDec.baseGross+bDec.otGross+300)); });
const lockSrc2=src.slice(src.indexOf("async admin_lock_payroll"),src.indexOf("async admin_lock_payroll")+600);
check("lock refused while the bonus month is still open",()=>assert.match(lockSrc2,/pendingBonusMonth\(/));

// ---- 12. Advances deducted at payroll: only status paid, oldest first, never more than net.
globalThis.__today="2027-02-01";
const advRun=async(advances,rate=15000)=>{ records={payroll_rules:[rule(rate,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:shifts("A",weekdays(2027,1)),advances}; return line(await previewPayroll("2027-01-01","2027-01-31")); };
const adv=(id,amount,installments,status="paid",extra={})=>({advance_id:id,employee_id:"A",amount,installments,status,paid_at:"2027-01-05T03:00:00Z",created_at:"2027-01-04T03:00:00Z",repayments:[],...extra});
const a1=await advRun([adv("X1",3000,3,"approved")]); check("approved-not-paid advance: deduction 0",()=>assert.equal(a1.advanceDeduction,0));
const a2=await advRun([adv("X2",3000,3)]); check("paid 3,000 / 3 → 1,000 this month",()=>assert.equal(a2.advanceDeduction,1000));
const a3=await advRun([adv("X3",5000,1),adv("X4",2000,1,"paid",{created_at:"2027-01-06T03:00:00Z"})],6000);
check("net 6,000: 5,000 taken, next 2,000 does not fit and waits",()=>{ assert.equal(a3.advanceDeduction,5000); assert.equal(a3.netPay,round2(a3.grossPay-5000)); });
const a4=await advRun([adv("X5",3000,3,"paid",{repayments:[{payroll_id:"P1",end:"2026-12-31",amount:1000}]})]);
check("2nd installment after one repaid = 1,000",()=>assert.equal(a4.advanceDeduction,1000));
const a5=await advRun([adv("X6",3000,3,"paid",{repayments:[{payroll_id:"P2",end:"2027-01-31",amount:1000}]})]);
check("already repaid in this period → not taken twice",()=>assert.equal(a5.advanceDeduction,0));
const a6=await advRun([adv("X7",3000,3,"paid",{paid_at:"2027-02-03T03:00:00Z"})]);
check("paid out after period end → not deducted yet",()=>assert.equal(a6.advanceDeduction,0));
const a7=await advRun([adv("X8",3000,3,"settled")]);
check("settled advance → nothing more",()=>assert.equal(a7.advanceDeduction,0));
check("net never negative with advance",()=>assert.ok(a3.netPay>=0));
// edit/delete guards in the server
const updSrc=src.slice(src.indexOf("async admin_update_advance"),src.indexOf("async admin_mark_advance_paid"));
check("edit/delete advance refused once any repayment exists",()=>{ assert.equal((updSrc.match(/repayments \|\| \[\]\)\.length\) return reply\(false/g)||[]).length,2); });
check("edit/delete OT and leave refused inside locked period",()=>{ assert.equal((updSrc.match(/lockedPayrollFor(Date|Range)\(/g)||[]).length,6); });
check("edit/delete limited to owner and manager",()=>{ assert.match(src,/const ADMIN_EDIT = \["owner", "manager"\]/); assert.equal((updSrc.match(/verify\(p\.adminToken, ADMIN_EDIT\)/g)||[]).length,6); });

// ---- 13. Owner policy 2026-12-16: an absence (scheduled workday, no record, no approved leave) loses the month.
const decOn=bonusDays.filter(d=>d<"2027-01"&&d!=="2026-12-10");
const oneDay=await bonusRun(shifts("A",["2026-12-01"],"09:00","18:00"),"2026-12-01","2026-12-31","2027-01-05");
const ab1=await bonusRun(shifts("A",decOn,"09:00","18:00"),"2026-12-01","2026-12-31","2027-01-05");
const lv1=await bonusRun(shifts("A",decOn,"09:00","18:00"),"2026-12-01","2026-12-31","2027-01-05",{leave_requests:[{employee_id:"A",leave_type:"ลาป่วย",start_date:"2026-12-10",end_date:"2026-12-10",status:"approved"}]});
const hol1=await bonusRun(shifts("A",decOn,"09:00","18:00"),"2026-12-01","2026-12-31","2027-01-05",{holidays:[{date:"2026-12-10",name:"วันรัฐธรรมนูญ",multiplier:2}]});
check("bonus: 1 day worked, 22 absent → 0 (was 300)",()=>assert.equal(oneDay.attendanceBonus||0,0));
check("bonus: absent 1 day (10 Dec) → 0",()=>assert.equal(ab1.attendanceBonus||0,0));
check("bonus: approved leave that day keeps 300",()=>assert.equal(lv1.attendanceBonus,300));
check("bonus: day-off holiday is not an absence → 300",()=>assert.equal(hol1.attendanceBonus,300));
const abJan=await bonusRun([...shifts("A",bonusDays.filter(d=>d!=="2027-01-12"),"09:00","18:00")],"2027-02-01","2027-02-28","2027-03-05");
check("bonus: absence in Jan resets streak → Feb 300",()=>assert.equal(abJan.attendanceBonus,300));
// ---- 14. Dashboard estimate mid-month: today without a check-in yet is not an absence.
globalThis.__today="2026-12-17";
records={payroll_rules:[rule(15000,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:shifts("A",weekdays(2026,12).filter(d=>d<"2026-12-17"),"09:00","18:00")};
const est=(await api.bonusForToday(["A"]))[0];
check("dashboard 17 Dec: on time 1–16 Dec, no check-in yet today → eligible 300",()=>{ assert.equal(est.status,"eligible"); assert.equal(est.amount,300); });
// ---- 15. Monthly pay mid-period: today without a check-in yet is not deducted as an absence.
globalThis.__today="2027-01-20";
records={payroll_rules:[rule(15000,"2026-01-01")],employees:[{employee_id:"A",status:"active"}],settings:baseSettings,attendance_log:shifts("A",weekdays(2027,1).filter(d=>d<"2027-01-20"))};
const mid=line(await previewPayroll("2027-01-01","2027-01-20"));
check("preview ending today: no absence for today (was 500)",()=>{ assert.equal(mid.absentDays,0); assert.equal(mid.absenceDeduction,0); });
// ---- 16. Resignation: last working day 15 Jan 2027.
globalThis.__today="2027-02-01";
const quit=async(advances,rate=15000,lwd="2027-01-15")=>{ records={payroll_rules:[rule(rate,"2026-01-01")],employees:[{employee_id:"A",status:"inactive",last_work_date:lwd}],settings:baseSettings,attendance_log:shifts("A",weekdays(2027,1).filter(d=>d<=lwd)),advances}; return await previewPayroll("2027-01-01","2027-01-31"); };
const q1=await quit([adv("R1",5000,5,"paid",{repayments:[{payrollId:"P0",end:"2026-12-31",amount:1000}]})]); const q1l=line(q1);
check("resign 15 Jan: inactive but paid · 15/31 of 15,000 = 7,258.06",()=>assert.equal(q1l.baseGross,7258.06));
check("resign 15 Jan: days after the last day are not absences",()=>{ assert.equal(q1l.absentDays,0); assert.equal(q1l.absenceDeduction||0,0); });
check("resign: remaining advance 4,000 taken in full, marked final",()=>{ assert.equal(q1l.advanceDeduction,4000); assert.equal(q1l.advanceDetails[0].final,true); assert.equal(q1l.advanceDetails[0].remaining,0); });
check("resign: preview reports lastWorkDays",()=>assert.equal(q1.lastWorkDays.A,"2027-01-15"));
const q2=line(await quit([adv("R2",5000,1)],3000)); 
check("resign, pay 1,451.61 < advance 5,000: takes what the pay covers, rest stays owed",()=>{ assert.equal(q2.advanceDeduction,q2.grossPay); assert.equal(q2.netPay,0); assert.equal(q2.advanceDetails[0].remaining,round2(5000-q2.grossPay)); });
const q3=await quit([],15000,"2026-12-20");
check("resign before the period: not in later payroll",()=>assert.equal(line(q3),undefined));
// ---- 17. Payroll range guard (preview + lock)
check("range: normal month ok",()=>assert.equal(api.payrollRangeError("2026-12-01","2026-12-31"),""));
check("range: half month ok",()=>assert.equal(api.payrollRangeError("2026-12-16","2026-12-31"),""));
check("range: end before start refused",()=>assert.notEqual(api.payrollRangeError("2026-12-31","2026-12-01"),""));
check("range: month 13 / 30 Feb refused",()=>{ assert.notEqual(api.payrollRangeError("2026-13-01","2026-13-31"),""); assert.notEqual(api.payrollRangeError("2027-02-01","2027-02-30"),""); });
check("range: 3 years refused",()=>assert.notEqual(api.payrollRangeError("2024-01-01","2026-12-31"),""));
// Payroll review must cover time evidence, even if the gross amount did not change.
records={employees:[{employee_id:"A",status:"active"}],payroll_rules:[rule(18000,"2026-01-01")],
  settings:[...baseSettings,{key:"shift_end",value:"17:30"}],attendance_log:shifts("A",["2026-12-01"])};
const review=()=>previewPayroll("2026-12-01","2026-12-01");
const firstReview=line(await review());
records.payroll_staff_reviews=[{employee_id:"A",period_start:"2026-12-01",period_end:"2026-12-01",
  fingerprint:firstReview.reviewToken,reviewer:"QA",reviewed_at:"2026-12-02"}];
assert.equal(line(await review()).reviewedBy,"QA");
records.attendance_log=shifts("A",["2026-12-01"],"08:31","18:45");
assert.equal(line(await review()).reviewedBy,"");
const request={employee_id:"A",request_id:"test",work_date:"2026-12-01",request_type:"overtime",requested_minutes:105,status:"approved"};
records.time_requests=[request];
assert.match((await review()).reviewIssues[0].message,/75/);
request.requested_minutes=60;
assert.equal((await review()).reviewIssues.length,0);
assert.equal(line(await review()).otMinutes,60);
records.payroll_rules[0].ot_enabled=false;
assert.match((await review()).reviewIssues[0].message,/ปิดสิทธิ/);
records.employees[0].status="inactive";
assert.equal((await review()).lines.length,0);
assert.ok((await review()).reviewIssues.length);
for(const r of results) console.log(r.join(" | "));
const failed=results.filter(r=>r[0]==="FAIL");
console.log(`CLAUDE_PAYROLL_QA ${results.length-failed.length}/${results.length} passed`);
process.exitCode=failed.length?1:0;
