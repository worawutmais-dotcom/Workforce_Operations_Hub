// Runs the real schema in PGlite: every column the function selects must exist,
// and the factory reset must empty the shop even after slips and bills exist.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from './trial_shop/db.mjs';
const src = fs.readFileSync('supabase/functions/swift-handler/index.ts', 'utf8');
const opened = await openDb(process.cwd()), pg = opened.pg;
const have = {};
for (const r of (await pg.query("select table_name t, column_name c from information_schema.columns where table_schema='public'")).rows) (have[r.t] ||= new Set()).add(r.c);
const missing = new Set(); let n = 0;
for (const [, t, list] of src.matchAll(/\.from\("([a-z_]+)"\)\s*\.select\("([^"]+)"/g)) for (const c of list.split(',').map((x) => x.trim())) {
  if (c === '*') continue; n++; if (!have[t]?.has(c)) missing.add(t + '.' + c);
}
assert.ok(n > 100, 'selects were found'); assert.deepEqual([...missing], [], 'columns that do not exist');

await pg.exec(`insert into employees (employee_id,name,password) values ('PPP-0001','a','x');
insert into payroll_periods (payroll_id,start_date,end_date,status) values ('P1','2026-12-01','2026-12-31','locked');
insert into payroll_lines (payroll_id,employee_id) values ('P1','PPP-0001');
insert into payslip_issues (payroll_id,employee_id,issued_by) values ('P1','PPP-0001','t');
insert into settings (key,value) values ('shift:PPP-0001','x'),('sso:PPP-0001','on'),('payweek:PPP-0001','x'),('reset_keep','1');`);
await pg.query('select app_factory_reset_operational()');
for (const t of Object.keys(have).filter((t) => !/^(settings|admin_|api_rate|error_log|outsource_bill_seq|attendance_archive|data_reset)/.test(t)))
  assert.equal((await pg.query(`select count(*)::int n from public."${t}"`)).rows[0].n, 0, t + ' is empty after the reset');
const keys = (await pg.query('select key from settings')).rows.map((r) => r.key);
assert.ok(keys.includes('reset_keep') && !keys.some((k) => /^(shift|sso|payweek):/.test(k)), 'company settings stay, per-person ones go');
console.log('SCHEMA_COLUMNS=PASS');

// Managers and finance may not read company settings; their pages use the policy call.
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8');
assert.match(app, /action==="admin_get_settings" && \["manager","finance","operations"\]\.includes\(state\.role\)/);
assert.match(src, /async admin_get_ot_policy[\s\S]{0,2200}absence_deduct_wage/);
console.log('ROLE_SETTINGS=PASS');
