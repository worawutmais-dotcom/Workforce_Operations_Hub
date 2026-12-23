// Plain-Thai wording contract + SIT checks between the admin screens and the API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync('admin_codex/src/app.js', 'utf8');
const tpl = fs.readFileSync('admin_codex/src/index.template.html', 'utf8');
const api = fs.readFileSync('supabase/functions/bvn-api/index.ts', 'utf8');

// 1. Jargon must not come back next to Thai text (code comments are ignored).
const strip = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).map((l) => l.replace(/\s\/\/ .*$/, '')).join('\n');
const jargon = /(ปลดล็อก|ล็อกงวด|เรตค่าจ้าง|นโยบาย|ข้อยกเว้น|(?:Timesheet|Outsource|Payroll|PWA|snapshot|audit trail|Archive|popup|Owner)\s?[\u0E00-\u0E7F]|[\u0E00-\u0E7F]\s?(?:Timesheet|Outsource|Payroll|PWA|snapshot|audit|Archive|popup|Owner)\b)/;
for (const [name, src] of [['app.js', app], ['template', tpl], ['bvn-api', api]]) {
  const hits = strip(src).split('\n').filter((l) => jargon.test(l)).map((l) => l.match(jargon)[0]);
  assert.deepEqual(hits, [], `${name} has hard words`);
}

// 2. The session-expired sentences the API sends must be recognised by the admin login guard.
const guard = app.match(/function isSessionExpiredMessage\(m\)\{ return (\/.+?\/)\.test/)[1];
const re = new RegExp(guard.slice(1, -1));
const sent = [...api.matchAll(/"([^"\n]*กรุณาเข้าสู่ระบบใหม่)"/g)].map((m) => m[1]);
assert.ok(sent.length >= 2, 'API session messages found');
for (const s of [...sent, 'session หมดอายุ กรุณาเข้าสู่ระบบใหม่', 'ไม่พบ session กรุณาเข้าสู่ระบบใหม่']) assert.match(s, re);

// 3. Every action the screens call exists in the API.
const actions = [...new Set([...app.matchAll(/\bapi\(\s*"([a-z_]+)"/g)].map((m) => m[1]))];
const missing = actions.filter((a) => !new RegExp(`["']?\\b${a}\\b["']?`).test(api));
assert.ok(actions.length > 40, 'actions found');
assert.deepEqual(missing, [], 'actions missing from API');
console.log(`PLAIN_WORDING=PASS (${actions.length} API actions matched, ${sent.length} session messages recognised)`);
