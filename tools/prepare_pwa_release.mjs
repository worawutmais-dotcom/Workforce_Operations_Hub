import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const target = path.resolve(process.argv[2] || path.join('employee_mobile', 'build', 'web'));
const bootstrapPath = path.join(target, 'flutter_bootstrap.js');
const workerPath = path.join(target, 'pwa_service_worker.js');
const bundlePath = path.join(target, 'main.dart.js');
const indexPath = path.join(target, 'index.html');
const manifestPath = path.join(target, 'manifest.json');

for (const required of [bootstrapPath, workerPath, bundlePath, indexPath, manifestPath]) {
  if (!fs.existsSync(required)) {
    throw new Error(`Missing PWA release asset: ${required}`);
  }
}

// A PWA worker is only checked for updates when its own script changes.  The
// application bundle changes much more frequently, therefore derive one short
// release ID from it and write that ID through every cache boundary.
const releaseId = crypto
  .createHash('sha256')
  .update(fs.readFileSync(bundlePath))
  .digest('hex')
  .slice(0, 12);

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

const worker = fs.readFileSync(workerPath, 'utf8').replace(
  /const CACHE_NAME = 'bvn-package-pwa-[^']+';/,
  `const CACHE_NAME = 'bvn-package-pwa-${releaseId}';`,
);
if (!worker.includes(`bvn-package-pwa-${releaseId}`)) {
  throw new Error('Could not version the PWA cache worker.');
}
fs.writeFileSync(workerPath, worker);

const index = fs.readFileSync(indexPath, 'utf8')
  .replace(/pwa_service_worker\.js(?:\?v=[^']*)?/, `pwa_service_worker.js?v=${releaseId}`)
  .replace(/flutter_bootstrap\.js\?v=[^"']*/, `flutter_bootstrap.js?v=${releaseId}`);
if (!index.includes(`pwa_service_worker.js?v=${releaseId}`) || !index.includes(`flutter_bootstrap.js?v=${releaseId}`)) {
  throw new Error('Could not version the PWA loader references.');
}
fs.writeFileSync(indexPath, index);

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
manifest.start_url = `./?v=${releaseId}`;
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`PWA_RELEASE_PREPARED=${target}`);
console.log(`PWA_RELEASE_ID=${releaseId}`);
