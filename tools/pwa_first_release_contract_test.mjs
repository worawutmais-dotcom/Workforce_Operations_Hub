import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const fail = (message) => {
  console.error(`FAIL ${message}`);
  process.exitCode = 1;
};
const expectIncludes = (source, token, label) => {
  if (!source.includes(token)) fail(`${label} must include ${token}`);
};
const expectExcludes = (source, token, label) => {
  if (source.includes(token)) fail(`${label} must not include ${token}`);
};

const admin = read('admin_codex/src/app.js');
for (const token of ['เวอร์ชัน APK', 'ลิงก์ดาวน์โหลด APK', 'เข้า APK', 'จาก APK']) {
  expectExcludes(admin, token, 'admin PWA surface');
}
expectExcludes(admin, 'เวอร์ชัน PWA', 'admin settings surface');
expectExcludes(admin, 'PWA web · iPhone + Android', 'admin settings surface');

for (const handler of [
  'supabase/functions/bvn-api/index.ts',
  'supabase/functions/swift-handler/index.ts',
]) {
  const source = read(handler);
  expectIncludes(source, 'pwaVersionName', handler);
  expectIncludes(source, 'pwaVersionCode', handler);
  expectIncludes(source, 'pwaReleaseNotes', handler);
  for (const token of ['appApkUrl', 'appMandatory']) {
    expectExcludes(source, token, handler);
  }
}

const probe = read('tools/production_readiness_probe.mjs');
expectIncludes(probe, 'pwaVersion', 'readiness probe');
for (const token of ['apkVersion', 'apkLink']) {
  expectExcludes(probe, token, 'readiness probe');
}

if (!process.exitCode) console.log('PWA-first release contract passed');
