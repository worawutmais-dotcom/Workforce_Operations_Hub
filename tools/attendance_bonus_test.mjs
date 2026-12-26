import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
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
// Owner policy 2026-12-16: one day worked in each month means absences, so no bonus
// (was 400 under the late-only rule).
assert.equal(jan.lines[0].attendanceBonus||0,0);
assert.equal(jan.lines[0].baseGross,500);
assert.equal(jan.lines[0].grossPay,500);
assert.equal(jan.totalNet,500);
console.log("Split payroll preview passed");
records.payroll_rules[0].pay_basis="monthly";
records.payroll_rules[0].base_rate=15000;
records.settings=[{key:"absence_deduct_wage",value:"true"},{key:"ot_min_hourly",value:"0"},{key:"workdays",value:"1, 2, 3, 4, 5"},{key:"sso_enabled",value:"true"}];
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

// An isolated, deterministic three-month run. No calls to production.
const {bonusView,daysByEmployee,validPlan,advanceProgress}=new Function("db",stripTypeScriptTypes(core)+"\nreturn {bonusView,daysByEmployee:payrollDays,validPlan,advanceProgress}")(db);
for(const amount of [1000,2000,3000,4000,5000]){
  for(let installments=1;installments<=10;installments++){
    assert.ok(validPlan(amount,installments));
    const loan={amount,installments,repayments:[]};
    let cents=0;
    for(let i=0;i<installments;i++){
      const plan=advanceProgress(loan);
      assert.equal(plan.paidCount,i);
      assert.equal(plan.remaining,(amount*100-cents)/100);
      cents+=Math.round(plan.nextAmount*100);
      loan.repayments.push({amount:plan.nextAmount});
    }
    assert.equal(cents,amount*100);
    assert.equal(advanceProgress(loan).remaining,0);
  }
}
assert.ok(!validPlan(500,2)&&!validPlan(1000,11)&&!validPlan(1500,2));
const staff=["มนัสวี","กิตติ","พลอย","ธนกร","ศิริพร"].map((name,i)=>({id:"PPP-000"+(i+1),name:name+" ตัวอย่าง",status:"active"}));
const periods=["2026-12","2027-01","2027-02"];
const lateMonths=[[],[0],[1],[2],[]];
const simulation=[];
for(let i=0;i<periods.length;i++){
  for(let day=1;day<=31;day++){
    const iso=periods[i]+"-"+String(day).padStart(2,"0"),date=new Date(iso);
    if(date.toISOString().slice(0,10)!==iso || [0,6].includes(date.getUTCDay())) continue;
    for(const [j,emp] of staff.entries()){
      for(const event_type of ["check_in","check_out"]){
        const time=event_type==="check_out"?"17:30":lateMonths[j].includes(i)&&day===8?"08:45":"08:25";
        simulation.push({employee_id:emp.id,event_type,event_time:iso+"T"+time+":00+07:00",validity:"accepted"});
      }
    }
  }
}
const histories=periods.map((m,i)=>bonusView(Object.values(daysByEmployee(simulation)),m+"-28",{shift_start:"08:30"},staff.map(e=>e.id)));
assert.deepEqual(histories.map(rows=>rows.map(r=>r.level)),[[1,0,1,1,1],[2,1,0,2,2],[3,2,1,0,3]]);
assert.equal(histories[2].reduce((s,r)=>s+r.amount,0),1700);
console.log("25 repayment plans and 5 employees x 3 months passed");
if(process.env.PPP_DEMO_JSON){

  writeFileSync(process.env.PPP_DEMO_JSON,JSON.stringify({staff,histories,periods,simulation}));
}

// Three completed months before the December rollout. Recalculate open previews after an edit.
const team=staff.slice(0,4);
records.employees=team.map(e=>({employee_id:e.id,status:"active",name:e.name}));
records.payroll_rules=team.map((e,i)=>({employee_id:e.id,pay_basis:"monthly",base_rate:15000+i*3000,standard_hours:8,days_per_month:30,ot_enabled:false}));
records.advances=[];
const sampleRows=[],sampleEvents=[];
for(const [month,last] of [["2026-09",30],["2026-10",31],["2026-11",30]]){
  records.attendance_log=[];
  for(let day=1;day<=last;day++){
    const iso=month+"-"+String(day).padStart(2,"0");
    if([0,6].includes(new Date(iso).getUTCDay()))continue;
    for(const [i,e] of team.entries()){
      for(const event_type of ["check_in","check_out"]){
        const time=event_type==="check_out"?"17:30":i===1&&day===5?"08:50":"08:30";
        records.attendance_log.push({employee_id:e.id,event_type,event_time:iso+"T"+time+":00+07:00",validity:"accepted"});
      }
    }
  }
  sampleEvents.push(...records.attendance_log);
  const calculate=()=>preview(month+"-01",month+"-"+last,[]);
  const before=await calculate();
  assert.equal(before.lines.length,4);
  for(const row of before.lines){
    const emp=team.find(e=>e.id===row.employeeId);
    assert.equal(row.baseGross,records.payroll_rules.find(r=>r.employee_id===emp.id).base_rate);
    sampleRows.push({month,id:emp.id,name:emp.name,days:row.workDays,base:row.baseGross,net:row.netPay});
  }
  records.payroll_rules[0].base_rate=17500;
  const after=await calculate();
  for(const row of after.lines)assert.equal(row.baseGross,before.lines.find(x=>x.employeeId===row.employeeId).baseGross+(row.employeeId===team[0].id?2500:0));
  records.payroll_rules[0].base_rate=15000;
}
if(process.env.PPP_SALARY_DEMO){
  for(const [file,rows] of Object.entries({salary:sampleRows,events:sampleEvents})){
    writeFileSync(process.env.PPP_SALARY_DEMO+"/"+file+".csv","\ufeff"+[Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.join(",")).join("\r\n"));
  }
}
console.log("Salary edit passed for 4 employees x 3 months",sampleEvents.length);

// Persisted history shape from record_pay_rule: final write need not be latest in time.
const original={employee_id:"A",pay_basis:"monthly",standard_hours:8,base_rate:15000,days_per_month:30,ot_enabled:true,ot_multiplier:1.5};
records.employees=[{employee_id:"A",status:"active"}];
const historyPreview=async (start,end,rule,skip=[])=>{
  records.payroll_rules=[rule];
  records.attendance_log=[];
  for(let t=Date.parse(start);t<=Date.parse(end);t+=86400000){
    const day=new Date(t),iso=day.toISOString().slice(0,10);
    if([0,6].includes(day.getUTCDay())||skip.includes(iso))continue;
    for(const event_type of ["check_in","check_out"])
      records.attendance_log.push({employee_id:"A",event_type,event_time:iso+(event_type==="check_in"?"T08:30":"T17:30")+":00+07:00",validity:"accepted"});
  }
  return (await preview(start,end,[])).lines[0];
};
const edited={...original,effective_from:"2026-11-16",base_rate:18000,rate_history:{
  "0001-01-01":original,"2027-01-01":{...original,effective_from:"2027-01-01",base_rate:21000}}};
for(const [start,end,amount] of [["2026-10-01","2026-10-31",15000],["2026-11-01","2026-11-30",16500],["2026-12-01","2026-12-31",18000],["2027-01-01","2027-01-31",21000],["2026-12-16","2027-01-15",19451.61]]){
  const line=await historyPreview(start,end,edited);
  assert.equal(line.baseGross,amount,start);
  if(start==="2026-10-01")assert.deepEqual(line,await historyPreview(start,end,original));
}
const nov=(rule,skip)=>historyPreview("2026-11-01","2026-11-30",rule,skip);
assert.equal((await nov(edited,["2026-11-02","2026-11-16"])).absenceDeduction,1100);
assert.equal(await nov({...original,effective_from:"2026-12-01"}),undefined);
assert.equal((await nov({...original,effective_from:"2026-11-16"})).baseGross,7500);
records.time_requests=["2026-11-02","2026-11-16"].map(work_date=>({employee_id:"A",work_date,requested_minutes:60,status:"approved",request_type:"overtime"}));
assert.equal((await nov(edited)).otGross,206.25);
records.time_requests=[];
const daily={...original,pay_basis:"daily",base_rate:500};
const raise={...daily,base_rate:600,effective_from:"2026-11-16",rate_history:{old:daily}};
assert.equal((await nov(raise)).baseGross,11600);
records.leave_requests=[{employee_id:"A",leave_type:"ลาป่วย",start_date:"2026-11-02",end_date:"2026-11-02",status:"approved"}];
assert.equal((await nov(raise,["2026-11-02"])).baseGross,11600);
records.leave_requests=[];
assert.equal((await nov({...raise,pay_basis:"hourly",base_rate:80,rate_history:{old:{...daily,pay_basis:"hourly",base_rate:70}}})).baseGross,12640);
console.log("Historical salary, mid-month, cross-year, absence, OT, leave, daily and hourly tests passed");

const openShiftStatus=(date,time,approved=false)=>bonusView(
  [{employeeId:"A",date,inTs:Date.parse(date+"T"+time+":00+07:00")}],date,
  {shift_start:"08:30"},["A"],{until:date,workdays:new Set(["1","2","3","4","5"]),offHolidays:new Set(),leave:approved?{A:new Set(["2027-04-01"])}:{}}
)[0].status;
assert.equal(openShiftStatus("2027-04-01","08:30"),"waiting");
assert.equal(openShiftStatus("2027-04-01","09:00"),"late");
assert.equal(openShiftStatus("2027-04-02","08:30"),"absent");
assert.equal(openShiftStatus("2027-04-02","08:30",true),"waiting");

// Imported history affects only explicitly enrolled employees.
const importedStarts = new Map([["imported","2026-08-01"]]);
const importedLogs = ["imported","regular"].flatMap(employeeId =>
  ["08","09","10","11","12"].map(m=>({...logs[0],employeeId,date:"2026-"+m+"-01"})));
assert.deepEqual(bonusMonths("2026-11-01","2026-11-30","2026-12-18","2026-08-01"),["2026-11"]);
const novImported = bonusTotals(importedLogs,["2026-11"],515,undefined,importedStarts);
assert.equal(novImported.get("imported"),600);
assert.equal(novImported.has("regular"),false);
assert.equal(bonusTotals(importedLogs,["2026-12"],515,undefined,importedStarts).get("regular"),300);
