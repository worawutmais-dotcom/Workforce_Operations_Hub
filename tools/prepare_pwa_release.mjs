import fs from 'node:fs';
import path from 'node:path';

const target = path.resolve(process.argv[2] || path.join('employee_mobile', 'build', 'web'));
const bootstrapPath = path.join(target, 'flutter_bootstrap.js');
const workerPath = path.join(target, 'pwa_service_worker.js');

if (!fs.existsSync(bootstrapPath)) {
  throw new Error(`Missing Flutter bootstrap: ${bootstrapPath}`);
}
if (!fs.existsSync(workerPath)) {
  throw new Error(`Missing BVN PWA worker: ${workerPath}`);
}

const bootstrap = fs.readFileSync(bootstrapPath, 'utf8');
const alreadyPrepared = bootstrap.includes('_flutter.loader.load({});');
const patched = alreadyPrepared ? bootstrap : bootstrap.replace(
  /_flutter\.loader\.load\(\{\s*serviceWorkerSettings:\s*\{\s*serviceWorkerVersion:\s*"[^"]+"[^}]*\}\s*\}\);/s,
  '_flutter.loader.load({});',
);

if (!patched.includes('_flutter.loader.load({});')) {
  throw new Error('Could not remove Flutter self-unregister service worker configuration.');
}

fs.writeFileSync(bootstrapPath, patched);
console.log(`PWA_RELEASE_PREPARED=${target}`);
