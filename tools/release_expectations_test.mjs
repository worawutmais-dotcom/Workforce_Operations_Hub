import { backendRevisionFromSource } from './release_expectations.mjs';

const expectEqual = (actual, expected, label) => {
  if (actual !== expected) {
    console.error(`FAIL ${label}: expected ${expected}, got ${actual}`);
    process.exitCode = 1;
  }
};

expectEqual(
  backendRevisionFromSource('return reply(true, "ok", { sourceRevision: "2026-11-29-pwa-release-safety" });'),
  '2026-11-29-pwa-release-safety',
  'extracts the deployed source revision',
);
expectEqual(
  backendRevisionFromSource('return reply(true, "ok", { backendVersion: "2" });'),
  '',
  'returns an empty value when source revision is absent',
);

if (!process.exitCode) console.log('Release expectation tests passed');
