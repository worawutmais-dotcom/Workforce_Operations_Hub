import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'deploy-pages.yml'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const expectedBase = '/Workforce_Operations_Hub/employee_mobile/';

const checks = [
  ['Flutter base href preserves the published PWA URL', workflow.includes(`--base-href ${expectedBase}`)],
  ['Pages staging preserves the published PWA URL', workflow.includes('employee_mobile/build/web/. _pages/employee_mobile/')],
  ['Release instructions use the published PWA URL', readme.includes(`--base-href ${expectedBase}`)],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log('PWA_DEPLOY_PATH=PASS');
