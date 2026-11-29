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

const api = read('employee_mobile/lib/bvn_api.dart');
expectIncludes(api, 'String.fromEnvironment', 'employee API transport');
expectIncludes(api, 'Uri.parse(bvnApiUrl)', 'employee API transport');
expectIncludes(api, 'bvnApiKey', 'employee API transport');
for (const token of [
  'class BvnConfig',
  'bvn_endpoint',
  'bvn_apikey',
  'setEndpoint(', 
]) {
  expectExcludes(api, token, 'employee API transport');
}

const main = read('employee_mobile/lib/main.dart');
expectExcludes(main, 'BvnConfig.load()', 'employee app bootstrap');

if (!process.exitCode) console.log('Employee PWA transport contract passed');
