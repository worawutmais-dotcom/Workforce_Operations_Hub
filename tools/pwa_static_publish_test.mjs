import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pwaRoot = path.join(root, 'employee_mobile');
const read = (file) => fs.readFileSync(path.join(pwaRoot, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(pwaRoot, file));

const release = JSON.parse(read('version.json'));
const checks = [
  ['Static version matches Flutter release', read('pubspec.yaml').split(/\r?\n/).includes('version: ' + release.version + '+' + release.build_number)],
  ['PPP static branding', read('index.html').includes('<title>PPP</title>') && JSON.parse(read('manifest.json')).short_name === 'PPP' && exists('assets/assets/ppp.png')],
  ['PWA static entry point exists on the Pages source branch', exists('index.html')],
  ['PWA entry point has the stable base path', exists('index.html') && read('index.html').includes('<base href="/Workforce_Operations_Hub/employee_mobile/">')],
  ['PWA bootstrap asset is committed beside the entry point', exists('flutter_bootstrap.js')],
  ['PWA application bundle is committed beside the entry point', exists('main.dart.js')],
  ['PWA keeps a real cache worker instead of the Flutter self-unregister worker', exists('pwa_service_worker.js') && read('index.html').includes('pwa_service_worker.js') && read('flutter_bootstrap.js').includes('_flutter.loader.load({});') && read('pwa_service_worker.js').includes("self.addEventListener('fetch'") && read('pwa_service_worker.js').includes('caches.open(CACHE_NAME)')],
  ['PWA reloads once when an activated worker takes control', exists('index.html') && read('index.html').includes("controllerchange") && read('index.html').includes('bvn-pwa-worker-reloaded')],
  ['Jekyll is bypassed for Flutter PWA assets', exists('../.nojekyll')],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log('PWA_STATIC_PUBLISH=PASS');
