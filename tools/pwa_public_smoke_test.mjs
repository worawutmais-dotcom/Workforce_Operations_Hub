#!/usr/bin/env node
// Read-only post-deploy check for the actual Employee PWA URL.  This is
// intentionally separate from `npm test`: CI must remain offline-safe, while
// a release owner needs evidence that Pages is serving the Flutter app rather
// than a repository README or a stale asset bundle.

import { readFileSync } from 'node:fs';
const expected = JSON.parse(readFileSync(new URL('../employee_mobile/version.json', import.meta.url)));
const base = process.env.PWA_URL ||
  'https://worawutmais-dotcom.github.io/Workforce_Operations_Hub/employee_mobile/';

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exitCode = 1;
}

async function get(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response;
}

try {
  const page = await get(base);
  const html = await page.text();
  const expectedBase = new URL('.', page.url).pathname;
  const manifest = await (await get(new URL('manifest.json', page.url))).json();
  const version = await (await get(new URL('version.json', page.url))).json();
  const checks = [
    ['PPP login title and installed app name', html.includes('<title>PPP</title>') && manifest.name === 'PPP' && manifest.short_name === 'PPP'],
    ['Published version matches ' + expected.version, version.version === expected.version && version.build_number === expected.build_number],
    ['PWA page serves Flutter bootstrap', html.includes('flutter_bootstrap.js')],
    ['PWA page declares its published base path', html.includes(`<base href="${expectedBase}">`)],
    ['PWA page is not the repository README', !html.includes('<h1 id="employee_mobile">')],
  ];

  const bundle = await get(new URL('main.dart.js', page.url));
  const bundleText = await bundle.text();
  checks.push(
    ['PWA application bundle is substantial', bundleText.length > 100000],
    ['PWA does not disclose employee payroll multipliers', !bundleText.includes('×N = ค่าแรงพิเศษ')],
  );

  for (const [label, passed] of checks) {
    if (passed) console.log(`PASS ${label}`);
    else fail(label);
  }
  if (!process.exitCode) console.log('PWA_PUBLIC_SMOKE=PASS');
} catch (error) {
  fail(`PWA public smoke could not complete: ${error.message}`);
}
