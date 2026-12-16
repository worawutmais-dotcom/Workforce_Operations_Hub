import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const src=readFileSync("supabase/functions/swift-handler/index.ts","utf8");
const helpers=src.slice(src.indexOf("function bonusMonths("),src.indexOf("async function payrollLogs("));
const clock=src.match(/const hhmm = .*/)[0];
const {bonusMonths,bonusTotals}=new Function(stripTypeScriptTypes("const ICT=420;"+clock+"\n"+helpers)+"\nreturn {bonusMonths,bonusTotals}")();
const dates=["2026-12","2027-01","2027-02","2027-03","2027-04","2027-05","2027-06"];
const logs=dates.map((month,i)=>({employeeId:"A",date:month+"-01",inTs:Date.parse(month+"-01T08:35:00+07:00"),outTs:Date.parse(month+"-01T17:00:00+07:00")}));
logs.push({...logs[5],date:"2027-05-02",inTs:Date.parse("2027-05-02T08:36:00+07:00"),outTs:null});
assert.deepEqual(dates.map(m=>bonusTotals(logs,[m],515).get("A")||0),[300,400,500,600,600,0,300]);
assert.equal(bonusTotals([logs[0],logs[2]],[dates[2]],515).get("A"),300);
assert.deepEqual(bonusMonths("2026-11-01","2026-11-30","2027-01-01"),[]);
assert.deepEqual(bonusMonths("2026-12-01","2026-12-15","2027-01-01"),[]);
assert.deepEqual(bonusMonths("2026-12-16","2026-12-31","2026-12-31"),[]);
assert.deepEqual(bonusMonths("2026-12-16","2027-01-31","2027-02-01"),dates.slice(0,2));
assert.deepEqual(bonusMonths("2028-02-01","2028-02-29","2028-03-01"),["2028-02"]);
console.log("Attendance bonus tests passed");
const core=src.slice(src.indexOf("const reply ="),src.indexOf("Deno.serve(")).replace(/const todayISO = .*;/,'const todayISO = () => "2027-02-01";');
const records={
  payroll_rules:[{employee_id:"A",pay_basis:"daily",base_rate:500,standard_hours:8}],
  employees:[{employee_id:"A",status:"active"}],
  attendance_log:["2026-12-01","2027-01-25"].flatMap(date=>["check_in","check_out"].map((event_type,i)=>({employee_id:"A",validity:"accepted",event_type,event_time:date+(i?"T17:00:00":"T08:30:00")+"+07:00"})))
};
const db={from(table){
  const query=new Proxy({data:records[table]||[],eq(key,value){this.data=this.data.filter(r=>r[key]===value);return query;}},{get(o,k){return (k==="then"||k==="error")?undefined:k in o?o[k]:()=>query}});
  return query;
}};
const {preview,pending}=new Function("db",stripTypeScriptTypes(core)+"\nreturn {preview:previewPayroll,pending:pendingBonusMonth}")(db);
assert.equal(pending("2027-01-01","2027-01-31"),false);
assert.equal(pending("2027-02-01","2027-02-15"),false);
assert.equal(pending("2027-02-01","2027-02-28"),true);
const jan=await preview("2027-01-16","2027-01-31");
assert.equal(jan.lines[0].workDays,1);
assert.equal(jan.lines[0].attendanceBonus,400);
assert.equal(jan.lines[0].baseGross,500);
assert.equal(jan.lines[0].grossPay,900);
assert.equal(jan.totalNet,900);
console.log("Split payroll preview passed");
records.payroll_rules[0].pay_basis="monthly";
records.payroll_rules[0].base_rate=15000;
records.settings=[{key:"workdays",value:"1, 2, 3, 4, 5"},{key:"sso_enabled",value:"true"}];
records.holidays=[{date:"2027-01-01",name:"Company holiday"}];
const logDays=Array.from({length:31},(_,i)=>new Date(Date.UTC(2027,0,i+1))).filter(d=>d.getUTCDay()>0&&d.getUTCDay()<6&&d.getUTCDate()>1);
records.attendance_log=logDays.flatMap(d=>["check_in","check_out"].map((event_type,i)=>({
  employee_id:"A",validity:"accepted",event_type,event_time:d.toISOString().slice(0,10)+(i?"T17:30:00":"T08:30:00")+"+07:00"
})));
records.advances=["pending","approved","rejected","settled","paid","paid","paid"].map((status,i)=>({
  employee_id:"A",advance_id:"ADV-"+i,status,amount:i===4?1000:500,
  paid_at:i===6?"2027-01-31T17:01:00Z":"2027-01-10T10:00:00Z"
}));
const ids=[];
const run=await preview("2027-01-01","2027-01-31",ids);
const line=run.lines[0];
assert.equal(line.scheduledDays,20);
assert.equal(line.absentDays,0);
assert.equal(line.baseGross,15000);
assert.equal(line.attendanceBonus,300);
assert.equal(line.sso,750);
assert.deepEqual(ids,["ADV-4","ADV-5"]);
assert.equal(line.advanceDeduction,1500);
assert.equal(line.netPay,13050);
assert.equal(run.totalNet,13050);
records.advances.forEach(a=>{if(ids.includes(a.advance_id)) a.status="settled"});
records.attendance_log.splice(0,2);
const rerun=await preview("2027-01-01","2027-01-31");
assert.equal(rerun.lines[0].advanceDeduction,0);
assert.equal(rerun.lines[0].absenceDeduction,500);
console.log("Monthly payroll, advance eligibility, settlement and absence passed");
