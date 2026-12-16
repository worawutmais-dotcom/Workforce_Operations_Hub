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
  attendance_log:["2026-12-01","2027-01-25"].flatMap(date=>["check_in","check_out"].map((event_type,i)=>({employee_id:"A",event_type,event_time:date+(i?"T17:00:00":"T08:30:00")+"+07:00"})))
};
const db={from(table){
  const query=new Proxy({data:records[table]||[]},{get(o,k){return (k==="then"||k==="error")?undefined:k in o?o[k]:()=>query}});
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
