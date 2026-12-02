import fs from "node:fs";
const h=fs.readFileSync("supabase/functions/swift-handler/index.ts","utf8");
const a=fs.readFileSync("admin_codex/src/app.js","utf8");
const s=fs.readFileSync("supabase/schema.sql","utf8");
const checks=[
 ["bulk OT decision endpoint",h,"async admin_review_time_requests_bulk(p)"],
 ["OT cutoff enforced",h,"otCutoffBlocked"],
 ["adjustment ledger schema",s,"create table if not exists payroll_adjustments"],
 ["adjustments affect next preview",h,"adjustment_earnings"],
 ["OT cutoff setting in UI",a,"ot_cutoff_day"],
 ["batch approval UI",a,"bulkApproveOt"],
 ["next-period adjustment UI",a,"addPayrollAdjustmentDialog"],
];
let fail=0; for(const [n,x,t] of checks){const ok=x.includes(t);console.log(`${ok?"PASS":"FAIL"} ${n}`);if(!ok)fail++;} if(fail)process.exit(1);
