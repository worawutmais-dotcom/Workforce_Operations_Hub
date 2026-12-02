import fs from "node:fs";

const read = (path) => fs.readFileSync(path, "utf8");
const handler = read("supabase/functions/swift-handler/index.ts");
const mirror = read("supabase/functions/bvn-api/index.ts");
const app = read("admin_codex/src/app.js");
const schema = read("supabase/schema.sql");

const checks = [
  ["canonical schema records issued payslips", schema, "create table if not exists payslip_issues"],
  ["issue endpoint writes an immutable-period register entry", handler, 'db.from("payslip_issues").upsert'],
  ["issue endpoint increments the issue count", handler, "issue_count: priorIssueCount + 1"],
  ["locked payroll exposes the payslip register", handler, "payslipIssues"],
  ["admin has a dedicated payslip register endpoint", handler, "async admin_list_payslip_issues(p)"],
  ["snapshot UI presents issue state", app, "ออกสลิปแล้ว"],
  ["snapshot UI can open the register", app, "เปิดทะเบียนสลิป"],
  ["edge-function mirrors remain identical", handler, mirror],
];

let failed = 0;
for (const [name, source, expected] of checks) {
  const ok = source.includes(expected);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
