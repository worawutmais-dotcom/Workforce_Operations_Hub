// Trial shop: the real admin page and the real API code on made-up data.
// Nothing here connects to production; the data lives in memory only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..'), PORT = Number(process.env.TRIAL_PORT || 18803);
const RealDate = Date; let shift = 0;
globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(RealDate.now() + shift); } static now() { return RealDate.now() + shift; } };
const setDate = (d) => { shift = RealDate.parse(d + 'T16:45:00+07:00') - RealDate.now(); };
const today = () => new Date(Date.now() + 252e5).toISOString().slice(0, 10);

const { openDb } = await import('./db.mjs');
const { seed, clockIns, addDays, START } = await import('./seed.mjs');
let store; globalThis.__trialClient = { from: (t) => store.client.from(t), rpc: (f, a) => store.client.rpc(f, a), get storage() { return store.client.storage; } };
let handler;
globalThis.Deno = { env: { get: (k) => k === 'SUPABASE_URL' ? 'http://127.0.0.1:' + PORT + '/off' : 'trial' }, serve: (fn) => { handler = fn; } };
const run = path.join(here, '.run'); fs.mkdirSync(run, { recursive: true });
const src = path.join(root, 'supabase/functions/swift-handler');
for (const f of ['edge_security.ts', 'mobile_session_security.ts']) fs.copyFileSync(path.join(src, f), path.join(run, f));
const code = fs.readFileSync(path.join(src, 'index.ts'), 'utf8'), swapped = code.replace(/import \{ createClient \} from "[^"]+";/, 'const createClient = (..._: any[]): any => (globalThis as any).__trialClient;');
if (swapped === code) throw Error('createClient import not found');
fs.writeFileSync(path.join(run, 'index.ts'), swapped);
await import(pathToFileURL(path.join(run, 'index.ts')).href);

let token = '';
const post = async (body) => (await handler(new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) }))).json();
const call = async (action, p = {}) => { const r = await post({ action, adminToken: token, ...p }); if (!r.ok) throw Error(today() + ' ' + action + ': ' + r.message + ' ' + JSON.stringify(p)); return r.data || {}; };
async function login() { // sessions last 12 hours, so each date jump signs in again
  token = 'trial-' + randomUUID();
  const { error } = await store.client.from('admin_sessions').insert({ token_hash: token, username: 'trial', display_name: 'เจ้าของร้านทดลอง', expires_at: '2099-01-01T00:00:00Z', last_used_at: new Date().toISOString(), status: 'active', role: 'owner' });
  if (error) throw Error(error.message);
}
let busy = Promise.resolve();
const exclusive = (fn) => (busy = busy.catch(() => {}).then(fn));
async function reset() {
  store = await openDb(root); setDate('2026-07-01');
  await store.client.from('admin_users').upsert({ username: 'trial', password: await randomUUID(), display_name: 'เจ้าของร้านทดลอง', active: true, role: 'owner' }, { onConflict: 'username' });
  await login(); await seed({ db: store.client, call, setDate });
}
async function goTo(d) {
  const now = today(); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d <= now) throw Error('เลือกวันหลังจากวันนี้ของร้านทดลอง');
  if (d > addDays(now, 92)) throw Error('ข้ามได้ครั้งละไม่เกิน 3 เดือน');
  setDate(d); await clockIns(store.client, now, d, d);
}
const page = () => {
  const inject = `<script>(()=>{const R=Date,s=${shift};window.Date=class extends R{constructor(...a){a.length?super(...a):super(R.now()+s)}static now(){return R.now()+s}};
localStorage.setItem("bvn_endpoint",location.origin+"/api");localStorage.setItem("bvn_apikey","");localStorage.setItem("bvn_reviewer","เจ้าของร้านทดลอง");
for(const [k,v] of [["bvn_token",${JSON.stringify(token)}],["bvn_username","trial"],["bvn_role","owner"],["bvn_expires","2099-01-01T00:00:00Z"]])sessionStorage.setItem(k,v);
addEventListener("DOMContentLoaded",()=>{const b=document.createElement("div");b.id="trialBar";b.innerHTML='<b>ร้านทดลอง · ข้อมูลสมมติ</b><span>วันที่ ${new RealDate(RealDate.parse(today() + 'T00:00:00Z')).toLocaleDateString('th-TH', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })}</span><button data-d="1">ข้ามไปพรุ่งนี้</button><button data-d="m">ข้ามไปต้นเดือนหน้า</button><button data-d="r">เริ่มใหม่</button>';
document.body.prepend(b);b.onclick=async e=>{const d=e.target.dataset.d;if(!d)return;if(d==="r"&&!confirm("ล้างสิ่งที่ลองทำไว้ แล้วเริ่มจากข้อมูลตัวอย่างใหม่?"))return;b.querySelectorAll("button").forEach(x=>x.disabled=true);e.target.textContent="กำลังทำ…";const r=await(await fetch("/trial/"+d,{method:"POST"})).json();if(!r.ok)alert(r.message);location.reload()}})})()</script>
<style>#trialBar{position:fixed;z-index:99999;left:0;right:0;bottom:0;height:40px;display:flex;gap:10px;align-items:center;padding:0 14px;background:#5b3b00;color:#fff;font:13px sans-serif;overflow-x:auto;white-space:nowrap}#trialBar button{border:1px solid #d9b36b;background:#fff;color:#3a2600;border-radius:6px;padding:5px 10px;font:inherit;cursor:pointer}body{padding-bottom:40px!important}#page-rounds .pr-bar{bottom:40px!important}</style>`;
  return fs.readFileSync(path.join(root, 'admin_codex/index.html'), 'utf8').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace(/https:\/\/[a-z]+\.supabase\.co\/functions\/v1\/swift-handler/g, `http://localhost:${PORT}/api`).replace(/sb_publishable_[\w-]+/g, '').replace(/<head[^>]*>/, (m) => m + inject);
};
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://*.tile.openstreetmap.org; connect-src 'self'";
const send = (res, code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': csp }); res.end(body); };
console.time('sample data'); await reset(); console.timeEnd('sample data');
if (store.skipped.length) console.log('SQL files skipped (not needed here):\n  ' + store.skipped.join('\n  '));
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'POST') {
      if (req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1):/.test(req.headers.origin)) return send(res, 403, 'text/plain', '');
      let body = ''; for await (const c of req) body += c;
      if (url.pathname === '/api') { const r = await exclusive(() => handler(new Request('http://localhost/', { method: 'POST', body }))); return send(res, r.status, 'application/json; charset=utf-8', await r.text()); }
      if (url.pathname.startsWith('/trial/')) {
        const a = url.pathname.slice(7);
        try { await exclusive(async () => { if (a === 'r') return reset(); const t = today(); await goTo(a === '1' ? addDays(t, 1) : a === 'm' ? new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7), 1)).toISOString().slice(0, 10) : a); }); return send(res, 200, 'application/json', '{"ok":true}'); }
        catch (e) { return send(res, 200, 'application/json', JSON.stringify({ ok: false, message: e.message })); }
      }
      return send(res, 200, 'application/json', '{}');
    }
    if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', page());
    const f = path.join(root, 'admin_codex', decodeURIComponent(url.pathname));
    if (url.pathname.startsWith('/assets/') && f.startsWith(path.join(root, 'admin_codex', 'assets')) && fs.existsSync(f)) return send(res, 200, { '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(f)] || 'application/octet-stream', fs.readFileSync(f));
    send(res, 404, 'text/plain', '');
  } catch (e) { console.error(e); send(res, 500, 'text/plain', 'error'); }
}).listen(PORT, '127.0.0.1', () => console.log('trial shop on http://localhost:' + PORT));
