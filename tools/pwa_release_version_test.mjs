import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const releaseTool = path.resolve('tools', 'prepare_pwa_release.mjs');
const sandbox = mkdtempSync(path.join(os.tmpdir(), 'bvn-pwa-release-'));

try {
  writeFileSync(path.join(sandbox, 'flutter_bootstrap.js'), '_flutter.loader.load({serviceWorkerSettings:{serviceWorkerVersion:"old"}});');
  writeFileSync(path.join(sandbox, 'main.dart.js'), 'new employee application bundle');
  writeFileSync(path.join(sandbox, 'pwa_service_worker.js'), "const CACHE_NAME = 'bvn-package-pwa-1.0.19';");
  writeFileSync(
    path.join(sandbox, 'index.html'),
    "navigator.serviceWorker.register('pwa_service_worker.js', {scope: './'});<script src=\"flutter_bootstrap.js?v=1.0.19\"></script>",
  );
  writeFileSync(path.join(sandbox, 'manifest.json'), '{"start_url":"./?v=1.0.19"}');

  execFileSync(process.execPath, [releaseTool, sandbox], { stdio: 'pipe' });

  const worker = readFileSync(path.join(sandbox, 'pwa_service_worker.js'), 'utf8');
  const index = readFileSync(path.join(sandbox, 'index.html'), 'utf8');
  const manifest = readFileSync(path.join(sandbox, 'manifest.json'), 'utf8');
  const version = worker.match(/bvn-package-pwa-([a-f0-9]{12})/i)?.[1];

  assert.ok(version, 'worker cache name must be derived from the bundle hash');
  assert.match(index, new RegExp(`flutter_bootstrap\\.js\\?v=${version}`));
  assert.match(manifest, new RegExp(`"start_url"\\s*:\\s*"\\./\\?v=${version}"`));
  assert.ok(!worker.includes('1.0.19'), 'release must not keep the old cache version');
  console.log('PWA_RELEASE_VERSION=PASS');
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
