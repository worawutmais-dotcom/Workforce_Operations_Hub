// Weekly pay for daily staff + "clear the old advance first" rule (Claude, 2026-12-20).
// Runs the real swift-handler code against an in-memory database. No network.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

const src=readFileSync("supabase/functions/swift-handler/index.ts","utf8");
const core=src.slice(src.indexOf("const reply ="),src.indexOf("Deno.serve(")).replace(/const todayISO = .*;/,'const todayISO = () => "2027-02-01";');
let records={};
const db={from(table){
  const q=new Proxy({data:[...(records[table]||[])],eq(k,v){this.data=this.data.filter(r=>r[k]===v);return q;},in(k,vs){this.data=this.data.filter(r=>vs.includes(r[k]));return q;}},{get(o,k){return (k==="then"||k==="error")?undefined:k in o?o[k]:()=>q}});
  return q;
}};
const api=new Function("db",stripTypeScriptTypes(core)+"\nreturn {previewPayroll,advanceBlock,payGroupFor}")(db);
const {previewPayroll,advanceBlock,payGroupFor}=api;

const results=[];
const check=async(name,fn)=>{ try{ await fn(); results.push(["PASS",name]); }catch(e){ results.push(["FAIL",name,e.message.split("\n")[0]]); } };
const shifts=(id,dates)=>dates.flatMap(date=>[["check_in","08:30"],["check_out","17:30"]].map(([event_type,t])=>({employee_id:id,validity:"accepted",event_type,event_time:`${date}T${t}:00+07:00`})));
const week=["2027-01-11","2027-01-12","2027-01-13","2027-01-14","2027-01-15","2027-01-16"];
const settings=[{key:"workdays",value:"1,2,3,4,5,6"},{key:"shift_start",value:"09:00"},{key:"shift_grace_min",value:"10"},{key:"sso_enabled",value:"false"},{key:"wht_enabled",value:"false"},{key:"daily_weekly_pay",value:"true"}];
const base=()=>({
  employees:[{employee_id:"D",status:"active"},{employee_id:"M",status:"active"}],
  payroll_rules:[
    {employee_id:"D",pay_basis:"daily",base_rate:400,standard_hours:8,ot_enabled:false,effective_from:"2026-01-01"},
    {employee_id:"M",pay_basis:"monthly",base_rate:15000,standard_hours:8,days_per_month:30,ot_enabled:false,effective_from:"2026-01-01"}],
  settings,
  attendance_log:[...shifts("D",week),...shifts("M",week)],
  // Paid 2,000 in 2 installments, nothing repaid yet → 1,000 due this week.
  advances:[{employee_id:"D",advance_id:"ADV-1",amount:2000,installments:2,repayments:[],status:"paid",paid_at:"2027-01-05T03:00:00Z",created_at:"2027-01-04T03:00:00Z"}],
});

// ---- Pay groups
await check("payGroupFor: weekly on → default monthly, explicit daily kept",()=>{
  const s={daily_weekly_pay:"true"};
  assert.equal(payGroupFor("",s),"monthly"); assert.equal(payGroupFor("daily",s),"daily"); assert.equal(payGroupFor("",{}),"all");
});
records=base();
const daily=await previewPayroll("2027-01-11","2027-01-17",[],{},"daily");
await check("daily run: only the daily employee",()=>assert.deepEqual(daily.lines.map(l=>l.employeeId),["D"]));
// 6 days × 400 = 2,400; installment 1,000 → net 1,400.
const d=daily.lines[0];
await check("daily run: 6 days × 400 = 2,400, advance 1,000, net 1,400",()=>{ assert.equal(d.baseGross,2400); assert.equal(d.advanceDeduction,1000); assert.equal(d.netPay,1400); });
await check("daily run: shows due 1,000 and owed 2,000",()=>{ assert.equal(d.advanceDue,1000); assert.equal(d.advanceOwed,2000); assert.equal(d.advanceSkipped,false); });
const monthly=await previewPayroll("2027-01-11","2027-01-17",[],{},"monthly");
await check("monthly run: excludes the daily employee",()=>assert.deepEqual(monthly.lines.map(l=>l.employeeId),["M"]));
const all=await previewPayroll("2027-01-11","2027-01-17");
await check("legacy 'all' run: both employees",()=>assert.deepEqual(all.lines.map(l=>l.employeeId).sort(),["D","M"]));

// ---- Skip this week's installment
records={...base(),payroll_draft_adjustments:[{employee_id:"D",period_start:"2027-01-11",period_end:"2027-01-17",advance_deduction:0,other_deduction:null}]};
const ids=[];
const skipped=(await previewPayroll("2027-01-11","2027-01-17",ids,{},"daily")).lines[0];
await check("skip: no advance taken, net = 2,400, nothing to settle",()=>{ assert.equal(skipped.advanceSkipped,true); assert.equal(skipped.advanceDeduction,0); assert.equal(skipped.netPay,2400); assert.deepEqual(ids,[]); });
await check("skip: other deductions still follow the pay rule (null draft value)",()=>assert.equal(skipped.otherDeduction,0));

// ---- Outsource staff: own run, flat 3% WHT, no SSO
records={...base(),advances:[],
  employees:[{employee_id:"D",status:"active"},{employee_id:"M",status:"active"},{employee_id:"O",status:"active",employment_type:"outsource",outsource_wht_rate:3}],
  payroll_rules:[...base().payroll_rules,{employee_id:"O",pay_basis:"daily",base_rate:450,standard_hours:8,ot_enabled:false,effective_from:"2026-01-01"}],
  settings:settings.map(s=>s.key==="sso_enabled"?{key:"sso_enabled",value:"true"}:s).concat([{key:"sso_daily_enabled",value:"true"}]),
  attendance_log:[...shifts("D",week),...shifts("M",week),...shifts("O",week)]};
const out=await previewPayroll("2027-01-11","2027-01-17",[],{},"outsource");
await check("outsource run: only the outsource person",()=>assert.deepEqual(out.lines.map(l=>l.employeeId),["O"]));
await check("outsource: 6 × 450 = 2,700, WHT 3% = 81, no SSO, net 2,619",()=>{ const o=out.lines[0]; assert.equal(o.grossPay,2700); assert.equal(o.wht,81); assert.equal(o.sso,0); assert.equal(o.netPay,2619); assert.equal(o.employmentType,"outsource"); });
await check("outsource is excluded from daily and monthly runs",async()=>{
  assert.deepEqual((await previewPayroll("2027-01-11","2027-01-17",[],{},"daily")).lines.map(l=>l.employeeId),["D"]);
  assert.deepEqual((await previewPayroll("2027-01-11","2027-01-17",[],{},"monthly")).lines.map(l=>l.employeeId),["M"]);
});
await check("payGroupFor keeps 'outsource'",()=>assert.equal(payGroupFor("outsource",{}),"outsource"));
records.settings=records.settings.filter(s=>s.key!=="daily_weekly_pay");
await check("weekly pay off: monthly run includes daily staff, still not outsource",async()=>assert.deepEqual((await previewPayroll("2027-01-11","2027-01-17",[],{},"monthly")).lines.map(l=>l.employeeId).sort(),["D","M"]));

// ---- Named extra items (outsource event fees) are listed on the line
records.settings=records.settings.concat([{key:"daily_weekly_pay",value:"true"}]);
records.payroll_adjustments=[
  {employee_id:"O",target_start:"2027-01-11",target_end:"2027-01-17",adjustment_type:"earning",amount:1500,reason:"งาน Event A",status:"pending"},
  {employee_id:"O",target_start:"2027-01-11",target_end:"2027-01-17",adjustment_type:"earning",amount:800,reason:"งาน Event B",status:"pending"}];
const ev=(await previewPayroll("2027-01-11","2027-01-17",[],{},"outsource")).lines[0];
await check("event items: listed, gross 2,700 + 2,300 = 5,000, WHT 3% = 150",()=>{ assert.deepEqual(ev.adjustmentItems.map(i=>i.label),["งาน Event A","งาน Event B"]); assert.equal(ev.grossPay,5000); assert.equal(ev.wht,150); assert.equal(ev.netPay,4850); });
records.payroll_adjustments=[];

// ---- Advance rule
records={advances:[{employee_id:"D",advance_id:"ADV-1",amount:2000,installments:2,repayments:[{amount:1000}],status:"paid"}]};
await check("block: 1,000 still owed",async()=>{ const b=await advanceBlock("D"); assert.equal(b.blocked,true); assert.equal(b.owed,1000); assert.match(b.reason,/ค้างคืน/); });
records={advances:[{employee_id:"D",advance_id:"ADV-1",amount:2000,installments:2,repayments:[{amount:1000},{amount:1000}],status:"settled"}]};
await check("allowed: fully repaid",async()=>{ const b=await advanceBlock("D"); assert.equal(b.blocked,false); assert.equal(b.owed,0); });
records={advances:[{employee_id:"D",advance_id:"ADV-2",amount:1000,installments:1,repayments:[],status:"pending"}]};
await check("block: a request is pending",async()=>{ const b=await advanceBlock("D"); assert.equal(b.blocked,true); assert.match(b.reason,/รออนุมัติ/); });
records={advances:[{employee_id:"D",advance_id:"ADV-3",amount:1000,installments:1,repayments:[],status:"approved"}]};
await check("block: approved and waiting to be paid",async()=>{ const b=await advanceBlock("D"); assert.equal(b.blocked,true); assert.match(b.reason,/รอจ่าย/); });
records={advances:[{employee_id:"D",advance_id:"ADV-4",amount:1000,installments:1,repayments:[],status:"rejected"}]};
await check("allowed: only a rejected request",async()=>assert.equal((await advanceBlock("D")).blocked,false));

for(const r of results) console.log(r.join(" · "));
const failed=results.filter(r=>r[0]==="FAIL").length;
console.log(`weekly_pay_advance_test: ${results.length-failed} passed, ${failed} failed`);
if(failed) process.exit(1);
