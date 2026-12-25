// Fixes found while taking the manual pictures (2026-12-24).
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8');
const api = fs.readFileSync('supabase/functions/bvn-api/index.ts', 'utf8');

// 1. "เทียบยอดสุทธิกับงวดก่อน" compares with the same pay group.
const src = app.slice(app.indexOf('async function payrollNetDiffDialog('), app.indexOf('// Skip or restore this run'));
const key = app.match(/const prRunKey=.*;/)[0];
const P = (payrollId, payGroup, startDate, endDate, status = 'locked') => ({ payrollId, payGroup, startDate, endDate, status });
const runs = [
  P('OUT', 'outsource', '2026-12-07', '2026-12-13'), P('DAY', 'daily', '2026-12-07', '2026-12-13'), P('DAY0', 'daily', '2026-11-30', '2026-12-06'),
  P('MON', 'monthly', '2026-11-01', '2026-11-30'), P('OLD', 'all', '2026-10-01', '2026-10-31'), P('OPEN', 'daily', '2026-12-08', '2026-12-13', 'draft'),
];
const asked = async (group, periods = runs, on = true) => {
  let id = '', said = '';
  const fn = new Function('api', 'toast', `const _payWeeklyOn=${on},_payHasOutsource=${on},_payGroup=${JSON.stringify(group)},payGroupsOn=()=>${on};
    ${key}\n${src}\nreturn payrollNetDiffDialog({startDate:"2026-12-14",lines:[{employeeId:"A"}]});`);
  await fn(async (a, p) => { if (a === 'admin_list_payrolls') return { periods }; id = p.payrollId; throw Error('stop'); }, (m) => { said = m; });
  return id || said;
};
assert.equal(await asked('daily'), 'DAY');
assert.equal(await asked('daily', [...runs].reverse()), 'DAY', 'list order must not matter');
assert.equal(await asked('outsource'), 'OUT');
assert.equal(await asked('monthly'), 'MON');
assert.equal(await asked('monthly', runs.filter((r) => r.payrollId !== 'MON')), 'OLD', 'old all-staff run counts as monthly');
assert.equal(await asked('monthly', [runs[4]], false), 'OLD', 'shop without pay groups');
assert.match(await asked('daily', [runs[0]]), /ยังไม่มีงวดก่อนหน้าของกลุ่มนี้/);

// 2. Every action the API writes to the audit log has a Thai name.
const at = app.indexOf('const AUDIT_LABEL={');
const label = new Function(app.slice(at, app.indexOf('};', at) + 2) + 'return AUDIT_LABEL')();
const codes = new Set();
for (const line of api.split('\n')) for (const m of line.matchAll(/\baudit\((.*)/g)) {
  const arg = m[1].match(/^[^,]*(?:\([^)]*\))?[^,]*,\s*(.*)/)?.[1] || '';
  const pre = arg.match(/^"([a-z_]+_)" \+ (decision|status)/);
  if (pre) (pre[2] === 'decision' ? ['approved', 'rejected'] : ['issued', 'paid', 'void']).forEach((x) => codes.add(pre[1] + x));
  else if (/^"/.test(arg)) codes.add(arg.match(/^"([a-z_]+)"/)[1]);
  else [...(arg.match(/^[^,]*\?[^,]*/)?.[0] || '').matchAll(/"([a-z]+_[a-z_]+)"/g)].forEach((x) => codes.add(x[1]));
}
for (const f of fs.readdirSync('supabase/migrations')) for (const m of fs.readFileSync('supabase/migrations/' + f, 'utf8').matchAll(/insert into (?:public\.)?audit_log[^;]*/gi)) for (const x of m[0].matchAll(/'([a-z]+_[a-z_]+)'/g)) codes.add(x[1]);
assert.ok(codes.size > 45, `only ${codes.size} audit actions found`);
assert.deepEqual([...codes].filter((c) => !/[\u0E00-\u0E7F]/.test(label[c] || '')), [], 'audit actions without a Thai name');

// 3. The bill preview header and the select-all box.
assert.match(fs.readFileSync('admin_codex/src/app.css', 'utf8'), /#modal \.obill-preview th\{background:#4e7d1e!important;color:#fff!important/);
assert.match(app, /<label class="check"><input type="checkbox" id="bpAll"/);
// 4. Vacation is not offered in the admin console (owner 2026-12-24); old records still show.
const vac = app.split('\n').filter((l) => /พักร้อน/.test(l) && !/^\s*\/\//.test(l));
assert.equal(vac.length, 1);
assert.match(vac[0], /u\.usedVacation\?tile\(/);
console.log(`ADMIN_MANUAL_FINDINGS=PASS (7 comparisons, ${codes.size} audit actions named)`);
