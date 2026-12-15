// Run with @electric-sql/pglite available in the test environment.
// This test uses only an isolated in-memory PostgreSQL instance.
const {PGlite}=require('@electric-sql/pglite'),assert=require('node:assert/strict');
(async()=>{
const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role;
create table payroll_periods(payroll_id text,status text,start_date date,end_date date);
create table attendance_log(employee_id text,site_id text,event_type text,event_time timestamptz,validity text,source text,review_status text,check(source!='admin_edit:FAIL'));
create table payslip_issues(payroll_id text,employee_id text,issued_at timestamptz,issued_by text,issue_count int,primary key(payroll_id,employee_id));
insert into payroll_periods values('P','locked','2026-11-01','2026-11-30');`);
await db.exec(require('fs').readFileSync(require('path').join(__dirname,'../supabase/migrations/20261215103000_atomic_admin_edits.sql'),'utf8'));
const edit=(time,expected,actor='A',day='2026-12-01')=>db.query("select bvn_edit_time('A',$1,'check_in',$2,$3,$4)",[day,time,expected,actor]);
await edit('08:00','');
await assert.rejects(edit('08:15','08:00','FAIL'),/violates check/);
await assert.rejects(edit('08:15','','A','2026-11-01'),/ล็อก/);
const pair=async(a,b)=>assert.equal((await Promise.allSettled([a,b])).filter(r=>r.status==='fulfilled').length,1);
await pair(edit('08:15','08:00'),edit('08:30','08:00'));
assert.equal((await db.query("select * from attendance_log where validity='accepted'")).rows.length,1);
const issue=()=>db.query("select bvn_register_slip('P','A','QA') n");
await pair(issue(),issue());
await db.exec("update payslip_issues set issued_at=now()-interval '10 seconds'");
assert.equal((await issue()).rows[0].n,2);
console.log('Postgres isolated test passed'); await db.close()
})()
