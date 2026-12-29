
/* =================================================================
   PPP Admin Codex — isolated UX pilot, single-file vanilla JS.
   Talks to the Apps Script Operations API (see apps_script/Code.gs).
   ================================================================= */
"use strict";

// Primary backend is now Supabase. Apps Script is retired as the default (kept
// only as a manual fallback an admin can still type into the connection fields).
const DEFAULT_ENDPOINT = "https://vqualksnbctfukcbxqdd.supabase.co/functions/v1/swift-handler";
const DEFAULT_APIKEY = "sb_publishable_E302-Dm85ztBPl-3o5xL_w_0UkW2fG4";
const LEGACY_APPS_SCRIPT = "https://script.google.com/macros/s/AKfycbzIlBl0KxAI2ibRDiODZDu-m4WYYUHloSvGkm37rMAsc_be0jUikQP0ytPRho-62wN2/exec";
const isSupabaseEndpoint = (u)=>/\.supabase\.co\/functions\//.test(String(u||""));
const REALTIME_TOPIC = "bvn-admin-refresh-v1";
const SS = sessionStorage, LS = localStorage;
const ADMIN_THEME_KEY = "bvn_admin_theme";

/* ---------- ผู้ออกใบแจ้งหนี้ (หัวบิล) ---------- */
// A print-safe embedded BVN mark. Documents must never lose their identity
// merely because a Drive-hosted logo has not yet been authorised or loaded.
const BUILTIN_PPP_LOGO = "data:image/jpeg;base64,__PPP_PRINT_LOGO__";
const PRINT_FONTS = `__PPP_PRINT_FONTS__`;
const ISSUER = {
  name: "บริษัท พนมพร พาณิชย์ จำกัด",
  nameEn: "Phanomporn Phanich Co., Ltd.",
  address: "479/162 ซอยสุทธิพร แขวงดินแดง เขตดินแดง กรุงเทพมหานคร 10400",
  phone: "096-797-9923",
  taxId: "0105569191266",
  vatRate: "7",
  prefix: "INV",
  footer: "ขอบคุณที่ใช้บริการ",
  logoUrl: BUILTIN_PPP_LOGO,
};

function invoiceIssuer(settings={}){
  return {
    name: settings.invoice_company_name || ISSUER.name,
    nameEn: settings.invoice_company_name_en || ISSUER.nameEn,
    address: settings.invoice_address || ISSUER.address,
    phone: settings.invoice_phone || ISSUER.phone,
    taxId: settings.invoice_tax_id || ISSUER.taxId,
    vatRate: settings.invoice_vat_rate == null || settings.invoice_vat_rate === "" ? ISSUER.vatRate : settings.invoice_vat_rate,
    prefix: settings.invoice_prefix || ISSUER.prefix,
    footer: settings.invoice_footer || ISSUER.footer,
    logoUrl: settings.invoice_logo_url || BUILTIN_PPP_LOGO,
  };
}

// Print windows are isolated documents.  A Storage URL can be unavailable
// because an old file was removed or a browser had not loaded it yet.  Every
// printable document therefore gets the configured company logo first and a
// self-contained, print-safe company mark only if that image fails.  This
// avoids the broken-image glyph that previously appeared in PDFs.
// Print windows inherit the console's Content-Security-Policy, which blocks
// inline onclick/onerror. Wire the print button and logo fallback here.
function wirePrintDoc(w){
  try{
    const d=w.document;
    d.querySelectorAll(".pbtn").forEach(b=>b.addEventListener("click",()=>d.fonts.ready.then(()=>w.print())));
    d.querySelectorAll("img[data-fallback]").forEach(img=>{ const swap=()=>{ img.onerror=null; img.src=img.dataset.fallback; img.removeAttribute("data-fallback"); }; if(img.complete&&!img.naturalWidth) swap(); else img.addEventListener("error",swap,{once:true}); });
  }catch(_){ /* window closed */ }
}
function printLogoMarkup(issuer, className="issuer-logo"){
  const src=String(issuer?.logoUrl||BUILTIN_PPP_LOGO);
  const fallback=esc(BUILTIN_PPP_LOGO);
  return `<img class="${esc(className)}" src="${esc(src)}" alt="โลโก้บริษัท" data-fallback="${fallback}">`;
}

const state = {
  endpoint: "",
  token: "",
  username: "",
  reviewer: "",
  role: "owner",
  employees: [],         // cached admin_list_employees
  empById: {},
  invoiceSettings: {},
  backendCapabilities: {},
  backendRevision: "",
  backendHealth: "checking",
  backendHealthyAt: 0,
  realtimeStatus: "off",
  realtimePending: false,
  page: "dashboard",
};

function applyAdminTheme(theme){
  const dark=theme==="dark";
  document.documentElement.dataset.theme=dark?"dark":"light";
  try{ LS.setItem(ADMIN_THEME_KEY,dark?"dark":"light"); }catch(_){ /* Private browsing may reject storage. */ }
  const button=$("#themeToggle"), label=$("#themeToggleText");
  if(button){ button.setAttribute("aria-pressed",String(dark)); button.setAttribute("aria-label",dark?"เปิดโหมดสว่าง":"เปิดโหมดมืด"); }
  if(label) label.textContent=dark?"สว่าง":"มืด";
  // The OT calendar paints colours inline; repaint it for the new theme.
  if(typeof otCalRender==="function" && document.querySelector(".otcal-day")) try{ otCalRender(); }catch(_){ /* calendar not mounted */ }
}
function initAdminTheme(){
  let saved="light";
  try{ saved=LS.getItem(ADMIN_THEME_KEY)||"light"; }catch(_){ /* Keep light fallback. */ }
  applyAdminTheme(saved);
  const button=$("#themeToggle");
  if(button) button.onclick=()=>applyAdminTheme(document.documentElement.dataset.theme==="dark"?"light":"dark");
}

/* ---------- small DOM helpers ---------- */
const $ = (sel, root=document) => root.querySelector(sel);
const el = (html) => { const t=document.createElement("template"); t.innerHTML=html.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s==null?"":s).replace(/[&<>"]/g, c=>({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c]));
let fieldSequence=0;
// Whole baht stays short (฿5,000); any satang shows both digits (฿47,820.80, never ฿47,820.8).
const fmtBaht = (n) => { const v=Math.round(Number(n||0)*100)/100, frac=Number.isInteger(v)?0:2; return "฿" + v.toLocaleString("th-TH",{minimumFractionDigits:frac,maximumFractionDigits:2}); };
const fmtInt = (n) => Number(n||0).toLocaleString("th-TH");
// Same schedule as the server's ssoStatutoryCap (AD year of the pay date).
const ssoStatutoryCap = (iso) => { const y=Number(String(iso||todayISO()).slice(0,4)); return y<2026?750:y<=2028?875:y<=2031?1000:1150; };
document.addEventListener("change",e=>{ const m={sSsoCapAuto:"sSsoCap",policySsoCapAuto:"policySsoCap"}[e.target?.id]; if(m){ const i=document.getElementById(m); if(i) i.disabled=e.target.checked; } });
const ssoCapAuto = (s) => String(s?.sso_cap_auto??"true")!=="false";
const ssoCapText = (s) => ssoCapAuto(s) ? `${fmtBaht(ssoStatutoryCap(todayISO()))} (อัตโนมัติตามปี)` : fmtBaht(Number(s?.sso_cap||750));
const fmtMoney = (n) => Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
const fmtNum = (n) => Number(n||0).toLocaleString("th-TH",{maximumFractionDigits:2});
const fmtHours = (minutes) => { const n=Math.round(Number(minutes||0)); return n>0&&n<60 ? `${n} นาที` : (n/60).toLocaleString("th-TH",{maximumFractionDigits:1}) + " ชม."; };
const todayISO = () => new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Bangkok"});
function normaliseTime(value, fallback="09:00"){
  // Google Sheets may serialise a time-only cell as 30 Dec 1899. Never expose
  // that implementation detail in an operational screen or feed it to a time input.
  const matched=String(value||"").match(/(?:^|\s)([01]?\d|2[0-3]):([0-5]\d)(?::\d\d)?(?:\s|$)/);
  return matched ? `${matched[1].padStart(2,"0")}:${matched[2]}` : fallback;
}
function fmtDateTime(iso){ if(!iso) return "—"; const d=new Date(iso); return isNaN(d)?esc(iso):d.toLocaleString("th-TH",{dateStyle:"medium",timeStyle:"short"}); }
function fmtDate(iso){ if(!iso) return "—"; const d=new Date(iso+"T00:00:00+07:00"); return isNaN(d)?esc(iso):d.toLocaleDateString("th-TH",{dateStyle:"medium"}); }

/* ---------- toast ---------- */
let toastTimer;
/* Field-level validation: mark + focus the offending input, then toast. Clears prior marks inside the same root. */
// The message sits under the wrong field, so it is seen where it must be fixed.
function clearFieldBad(root=document){ root.querySelectorAll('[aria-invalid="true"]').forEach(x=>x.removeAttribute("aria-invalid")); root.querySelectorAll(".field-err").forEach(x=>x.remove()); }
function fieldBad(sel,msg,root=document){
  clearFieldBad(root);
  const f=root.querySelector(sel), box=f&&f.closest(".field");
  if(f){ const fold=f.closest("details"); if(fold) fold.open=true; f.setAttribute("aria-invalid","true"); f.focus(); }
  if(!box){ toast(msg,"bad"); return; }
  const note=el('<div class="field-err" role="alert"></div>'); note.textContent=msg; box.append(note);
  f.addEventListener(f.matches("input,select,textarea")?"input":"click",()=>{ f.removeAttribute("aria-invalid"); note.remove(); },{once:true});
  note.scrollIntoView({block:"nearest"});
}
function toast(msg, kind=""){
  const t=$("#toast"); t.className="toast show "+kind; t.textContent=msg;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove("show"),3200);
}

/* ---------- API ---------- */
// Google Apps Script starts a fresh execution for every request.  Repeating the
// same read while the operator moves between screens is therefore expensive.
// Keep short-lived, per-session snapshots in the console and merge requests
// already in flight.  Writes clear the snapshot so an approval or edit is
// always reflected immediately.
const READ_CACHE_TTL = Object.freeze({
  dashboard: 8000,
  admin_list_employees: 15000,
  admin_list_leave_requests: 8000,
  admin_list_time_requests: 8000,
  admin_attendance_days: 8000,
  admin_get_settings: 120000,
  admin_list_sites: 30000,
  admin_list_pay_rules: 15000,
  admin_list_advances: 8000,
  admin_list_invoices: 8000,
  admin_list_payrolls: 10000,
  admin_list_audit_log: 10000,
  admin_get_invoice_settings: 30000,
  admin_list_holidays: 120000,
  admin_leave_usage: 10000,
  admin_list_password_requests: 10000,
  // Heavy payroll computations — cache briefly so navigation and the per-tick
  // auto-refresh don't recompute them every time (they are "ประมาณการ" anyway).
  admin_preview_payroll: 20000,
  admin_owner_overview: 20000,
});
// Data that changes often enough to re-fetch on every auto-refresh tick; the
// rest (settings, holidays, employees, pay rules, sites, payroll preview) stays
// cached across ticks so a silent refresh only pulls what actually moves.
const VOLATILE_ACTIONS = new Set([
  "dashboard","admin_attendance_days","admin_list_leave_requests",
  "admin_list_time_requests","admin_list_advances","admin_list_invoices",
  "admin_list_payrolls","admin_list_audit_log","admin_list_password_requests",
]);
function invalidateVolatile(){
  for(const key of apiReadCache.keys()){ const act=key.split("|")[2]; if(VOLATILE_ACTIONS.has(act)) apiReadCache.delete(key); }
}
const apiReadCache = new Map();
const apiInFlight = new Map();
function cloneApiData(value){ return JSON.parse(JSON.stringify(value)); }
function stableRequestFields(fields){
  const sorted={};
  Object.keys(fields||{}).sort().forEach(key=>{ sorted[key]=fields[key]; });
  return JSON.stringify(sorted);
}
function clearApiReadCache(){ apiReadCache.clear(); }

// ---------- error reporting (2026-12-21) ----------
// Uncaught errors go to the server error log (Settings → บันทึกการใช้งาน).
// At most 5 reports per minute and each distinct message once per page load.
const _errSeen=new Set(); let _errWindow=[];
function reportClientError(message, stack, where){
  try{
    const msg=String(message||"").slice(0,500); if(!msg||_errSeen.has(msg)) return; _errSeen.add(msg);
    const now=Date.now(); _errWindow=_errWindow.filter(t=>now-t<60000); if(_errWindow.length>=5) return; _errWindow.push(now);
    if(!state.endpoint) return;
    // Same simple CORS request as api(): text/plain, apikey in the query string.
    let url=state.endpoint; if(/\.supabase\.co\/functions\//.test(url)&&state.apikey) url+=(url.indexOf("?")<0?"?":"&")+"apikey="+encodeURIComponent(state.apikey);
    fetch(url,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},
      body:JSON.stringify({action:"client_error",source:"admin",adminToken:state.token||"",message:msg,stack:String(stack||"").slice(0,4000),where:where||location.hash,url:location.origin+location.pathname+location.hash,userAgent:navigator.userAgent})}).catch(()=>{});
  }catch(_){ /* never throw from the reporter */ }
}
window.addEventListener("error",e=>{ if(e.target&&e.target!==window) return; reportClientError(e.message,e.error?.stack||(e.filename+":"+e.lineno+":"+e.colno)); });
window.addEventListener("unhandledrejection",e=>{ const r=e.reason; reportClientError(r?.message||String(r),r?.stack||""); });
document.addEventListener("securitypolicyviolation",e=>reportClientError("CSP blocked "+e.violatedDirective+" "+(e.blockedURI||"inline"),e.sourceFile+":"+e.lineNumber,"csp"));
// One wording everywhere: a round is checked, then its slips are issued. The
// server still freezes the amounts behind each issued slip.
function plainPay(msg){
  return String(msg||"").replace(/เปิดงวดกลับมาแก้ก่อน/g,"กด “แก้แล้วออกใหม่” ที่หน้ารอบจ่ายก่อน").replace(/เปิดงวด(\S*)กลับมาแก้/g,"แก้แล้วออกใหม่$1").replace(/เปิดกลับมาแก้/g,"แก้แล้วออกใหม่")
    .replace(/ปิดงวดก่อนออกสลิป/g,"ออกสลิปจากหน้ารอบจ่าย").replace(/ยังไม่ได้ปิดงวด/g,"ยังไม่ได้ออกสลิป").replace(/ปิดยอดแล้ว/g,"ออกสลิปแล้ว").replace(/ปิดงวด|ปิดยอด/g,"ออกสลิป").replace(/ปิดแล้ว/g,"ออกสลิปแล้ว").replace(/ \(ร่าง\)/g,"");
}
async function api(action, fields={}, timeoutMs=15000){
  const ttl=READ_CACHE_TTL[action]||0;
  const cacheKey=ttl ? [state.endpoint,state.token,action,stableRequestFields(fields)].join("|") : "";
  const cached=ttl ? apiReadCache.get(cacheKey) : null;
  if(cached && Date.now()-cached.at < ttl) return cloneApiData(cached.data);
  if(ttl && apiInFlight.has(cacheKey)) return cloneApiData(await apiInFlight.get(cacheKey));
  // Writes: the same action with the same fields while the first is still in
  // flight (double click, Enter + click) joins that request instead of
  // writing twice.
  const writeKey=ttl ? "" : "w|"+[state.token,action,stableRequestFields(fields)].join("|");
  if(writeKey && apiInFlight.has(writeKey)) return cloneApiData(await apiInFlight.get(writeKey));

  const request=(async()=>{
  // text/plain avoids a CORS preflight; Apps Script parses the body as JSON regardless.
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(), timeoutMs);
  let res;
  try{
    // Supabase Edge Functions need the project's public apikey to be routed.
    // Pass it in the query string (not a header) so the request stays a simple
    // CORS request (text/plain, no preflight) exactly like the Apps Script call.
    let url=state.endpoint;
    if(/\.supabase\.co\/functions\//.test(url) && state.apikey){
      url += (url.indexOf("?")<0?"?":"&") + "apikey=" + encodeURIComponent(state.apikey);
    }
    res = await fetch(url, {
      method:"POST",
      headers:{ "Content-Type":"text/plain;charset=utf-8" },
      body: JSON.stringify({ action, adminToken: state.token, ...fields }),
      redirect:"follow",
      signal:controller.signal,
    });
  }catch(err){
    setBackendHealth("offline");
    if(err?.name==="AbortError") throw new Error(ttl||/^(admin_)?(list|preview|get|version)/.test(action)?"การเชื่อมต่อใช้เวลานานเกิน 15 วินาที กรุณาลองใหม่":"เซิร์ฟเวอร์ตอบช้าเกิน 15 วินาที — อาจบันทึกไปแล้ว ตรวจรายการก่อนกดซ้ำ");
    if(err instanceof TypeError) throw new Error("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองใหม่ (ข้อมูลที่กรอกยังอยู่)");
    throw err;
  }finally{ clearTimeout(timer); }
  let body;
  try { body = await res.json(); }
  catch(e){ throw new Error("ระบบหลังบ้านตอบกลับไม่ถูกต้อง · ลองใหม่ หรือแจ้งผู้ดูแลระบบ"); }
  if(!body || typeof body!=="object"){ setBackendHealth("offline"); throw new Error("รูปแบบคำตอบไม่ถูกต้อง"); }
  if(!body.ok){ if(action!=="admin_console_login" && isSessionExpiredMessage(body.message)) handleSessionExpired(); throw new Error(plainPay(body.message) || "คำขอไม่สำเร็จ"); }
  setBackendHealth("online");
  const data=body.data || {};
  if(ttl) apiReadCache.set(cacheKey,{at:Date.now(),data:cloneApiData(data)});
  else clearApiReadCache();
  return data;
  })();
  if(!ttl){ apiInFlight.set(writeKey,request); try{ return cloneApiData(await request); } finally{ apiInFlight.delete(writeKey); } }
  apiInFlight.set(cacheKey,request);
  try{ return cloneApiData(await request); }
  finally{ apiInFlight.delete(cacheKey); }
}
function hasBackendCapability(name){ return state.backendCapabilities?.[name]===true; }
async function refreshBackendCapabilities(){
  try{
    const version=await api("version");
    state.backendCapabilities=version.capabilities||{};
    state.backendRevision=String(version.sourceRevision||"");
  }catch(_){ state.backendCapabilities={}; state.backendRevision=""; }
}
// run a button into a loading state while awaiting
async function withBtn(btn, fn){
  if(!btn) return fn();
  const html=btn.innerHTML; btn.disabled=true; btn.innerHTML='<span class="spin"></span> กำลังทำงาน…';
  try{ return await fn(); } finally{ btn.disabled=false; btn.innerHTML=html; }
}

/* ---------- modal ---------- */
let lastModalFocus=null, modalSequence=0;
function openModal(title, bodyNode, footNodes){
  { const prevHook=modalCloseHook; modalCloseHook=null; if(prevHook) try{ prevHook(); }catch(_){} }
  lastModalFocus=document.activeElement; _calDirty=0;
  const m=$("#modal");
  m.classList.remove("employee-review-modal","obill-modal");
  m.innerHTML="";
  const titleId=`modalTitle${++modalSequence}`;
  const head=el(`<div class="m-head"><h3 id="${titleId}">${esc(title)}</h3><button class="x" aria-label="ปิดหน้าต่าง">×</button></div>`);
  m.setAttribute("aria-labelledby",titleId);
  head.querySelector(".x").onclick=closeModal;
  const body=el(`<div class="m-body"></div>`); body.appendChild(bodyNode);
  const foot=el(`<div class="m-foot"></div>`); (footNodes||[]).forEach(n=>foot.appendChild(n));
  m.append(head, body, foot);
  $("#scrim").classList.add("show");
  setTimeout(()=> (m.querySelector("input,select,textarea,button:not(.x),[tabindex]:not([tabindex='-1'])") || head.querySelector(".x"))?.focus(),0);
}
// A dialog that waits for an answer registers here, so ×, Esc or a click
// outside still settles it instead of leaving the caller waiting.
let modalCloseHook=null;
function closeModal(){
  if(!calLeave()) return;
  const hook=modalCloseHook; modalCloseHook=null; if(hook) try{ hook(); }catch(_){}
  $("#scrim").classList.remove("show"); $("#modal").classList.remove("employee-review-modal"); $("#modal").innerHTML="";
  const previous=lastModalFocus; lastModalFocus=null;
  if(previous && document.contains(previous)) setTimeout(()=>previous.focus(),0);
}
$("#scrim").addEventListener("click", e=>{ if(e.target.id==="scrim") closeModal(); });
document.addEventListener("keydown", e=>{
  if(!$("#scrim").classList.contains("show")) return;
  if(e.key==="Escape"){ e.preventDefault(); closeModal(); return; }
  if(e.key!=="Tab") return;
  const focusable=[...$("#modal").querySelectorAll("button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])")];
  if(!focusable.length) return;
  const first=focusable[0], last=focusable.at(-1);
  if(e.shiftKey && document.activeElement===first){ e.preventDefault(); last.focus(); }
  else if(!e.shiftKey && document.activeElement===last){ e.preventDefault(); first.focus(); }
});

function confirmDialog(title, message, {danger=false, okText="ยืนยัน"}={}){
  return new Promise(resolve=>{
    const body=el(`<div><p style="margin:0;line-height:1.6">${message}</p></div>`);
    const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=()=>{closeModal();resolve(false);};
    const ok=el(`<button class="btn ${danger?"danger":""}">${esc(okText)}</button>`);
    ok.onclick=()=>{closeModal();resolve(true);};
    openModal(title, body, [cancel, ok]);
  });
}

// Text-entry confirm dialog. Resolves to the trimmed string on confirm, or
// null when cancelled. Used e.g. for an optional leave-rejection reason.
function promptDialog(title, {message="", label="", placeholder="", value="", okText="ยืนยัน", danger=false}={}){
  return new Promise(resolve=>{
    const body=el(`<div>${message?`<p style="margin:0 0 10px;line-height:1.6">${message}</p>`:""}${label?`<label style="display:block;font-size:13px;color:#58656c;margin-bottom:4px">${esc(label)}</label>`:""}<textarea id="promptDlgInput" rows="3" style="width:100%;padding:9px 10px;border:1px solid var(--line,#d9dcde);border-radius:8px;font:inherit;resize:vertical" placeholder="${esc(placeholder)}">${esc(value)}</textarea></div>`);
    const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=()=>{closeModal();resolve(null);};
    const ok=el(`<button class="btn ${danger?"danger":""}">${esc(okText)}</button>`);
    ok.onclick=()=>{ const v=String(body.querySelector("#promptDlgInput").value||"").trim(); closeModal(); resolve(v); };
    openModal(title, body, [cancel, ok]);
    setTimeout(()=>body.querySelector("#promptDlgInput")?.focus(),30);
  });
}

/* field factory for forms */
function field(label, inputHTML, hint){
  const node=el(`<div class="field"><label>${esc(label)}</label>${inputHTML}${hint?`<div class="hint">${hint}</div>`:""}</div>`);
  const control=node.querySelector("input,select,textarea"), caption=node.querySelector("label");
  if(control && caption){ const id=control.id || `bvnField${++fieldSequence}`; control.id=id; caption.htmlFor=id; }
  return node;
}

/* =================================================================
   AUTH
   ================================================================= */
async function doLogin(e){
  e.preventDefault();
  const username=$("#inUser").value.trim();
  const password=$("#inPass").value;
  const endpoint=($("#inEndpoint").value||"").trim() || DEFAULT_ENDPOINT;
  const apikey=(($("#inApikey")&&$("#inApikey").value)||"").trim();
  const errBox=$("#loginErr"); errBox.textContent="";
  state.endpoint=endpoint; state.apikey=apikey;
  LS.setItem("bvn_endpoint", endpoint);
  LS.setItem("bvn_apikey", apikey);
  await withBtn($("#loginBtn"), async ()=>{
    try{
      // This Codex console never accepts a master API key. The backend issues
      // only a revocable session after it verifies username/password.
      if(!username||!password){
        errBox.textContent="กรอกชื่อผู้ใช้และรหัสผ่าน";
        const first=!username?$("#inUser"):$("#inPass");
        $("#inUser").setAttribute("aria-invalid",String(!username));
        $("#inPass").setAttribute("aria-invalid",String(!password));
        first&&first.focus();
        return;
      }
      $("#inUser").removeAttribute("aria-invalid"); $("#inPass").removeAttribute("aria-invalid");
      clearApiReadCache();
      state.token="";
      const login=await api("admin_console_login",{username, password});
      const token=login.adminToken, reviewer=login.displayName||username;
      state.token=token; state.username=login.username||username; state.reviewer=reviewer; state.role=login.role||"owner";
      state.employees=[]; state.empById={};
      // Start independent Sheet reads now, rather than making the operator wait
      // for Dashboard and then wait for these three calls in a second round.
      const canOperate=["owner","manager","operations"].includes(state.role);
      const preloaded={ employees: loadEmployees().catch(()=>[]) };
      if(canOperate){
        preloaded.leaveD=api("admin_list_leave_requests").catch(error=>({requests:[],_loadError:error.message}));
        preloaded.timeD=api("admin_list_time_requests").catch(error=>({requests:[],_loadError:error.message}));
        preloaded.attendanceD=api("admin_attendance_days").catch(error=>({days:[],_loadError:error.message}));
      }
      const data=await api("dashboard");          // verifies the token works
      SS.setItem("bvn_token", token);
      if(login.expiresAt) SS.setItem("bvn_expires", login.expiresAt); else SS.removeItem("bvn_expires");
      SS.setItem("bvn_username", state.username);
      LS.setItem("bvn_reviewer", reviewer);
      SS.setItem("bvn_role", state.role);
      enterApp(data, preloaded);
    }catch(err){
      const m=err.message||"";
      errBox.textContent = /Unsupported action/i.test(m) ? "ระบบหลังบ้านยังไม่รองรับการเข้าสู่ระบบแบบบัญชีผู้ใช้ — แจ้งผู้ดูแลระบบให้อัปเดต"
        : /authentication/i.test(m) ? "ยืนยันตัวตนไม่ผ่าน" : m;
    }
  });
}
function enterApp(dashboardData, preloaded={}){
  $("#loginErr").textContent=""; $("#sessionWarn")?.remove(); startSessionWatch();
  $("#login").style.display="none";
  $("#app").style.display="grid";
  $(".skip-link").hidden=false;
  applyRoleNavigation();
  renderDashboard(dashboardData, preloaded);
  // A newer Console can be served before its Edge Function. Feature gates turn
  // that release mismatch into a clear notice instead of a raw API error.
  refreshBackendCapabilities().then(()=>{
    startRealtime();
    if(["people","employees"].includes(state.page)) softReload();
  });
  // warm the employee cache (used by many pages)
  if(!preloaded.employees) loadEmployees().catch(()=>{});
  // Restore the deep-linked page on refresh / shared link; otherwise anchor at dashboard.
  const requestedStart=(location.hash||"").replace(/^#/,"");
  // Old bookmarks remain useful after consolidating employee work into one
  // workspace. Do not strand a manager on an obsolete, duplicate page.
  const start=LEGACY_ROUTE_REDIRECT[requestedStart]||requestedStart;
  if(start && start!=="dashboard" && PAGES[start] && allowedPages().includes(start)) go(start);
  else { try{ history.replaceState(null,"","#dashboard"); }catch(_){} }
}
// Session lifetime (owner review 2026-12-14): an expired token used to surface
// as a raw error on whatever page was open. Now the console warns 10 minutes
// ahead and, on expiry, returns to the sign-in form without reloading, so the
// current page (URL hash) is restored after signing in again.
function isSessionExpiredMessage(m){ return /session หมดอายุ|ไม่พบ session|หมดเวลาการเข้าสู่ระบบ|ยังไม่ได้เข้าสู่ระบบ/.test(String(m||"")); }
let _sessionWatchTimer=null;
function startSessionWatch(){
  if(_sessionWatchTimer) clearInterval(_sessionWatchTimer);
  const tick=()=>{
    const exp=Date.parse(SS.getItem("bvn_expires")||""); if(!state.token||!exp) return;
    const left=Math.round((exp-Date.now())/60000);
    if(left<=0){ handleSessionExpired(); return; }
    let bar=$("#sessionWarn");
    if(left>10){ bar&&bar.remove(); return; }
    if(!bar){ bar=document.createElement("div"); bar.id="sessionWarn"; bar.className="session-warn"; bar.setAttribute("role","status"); document.body.appendChild(bar); }
    bar.innerHTML=`<span>การเข้าสู่ระบบจะหมดอายุในอีก <b>${left}</b> นาที — บันทึกงานที่ค้างไว้ก่อน</span><button type="button" class="btn sm" id="sessionRelogin">เข้าสู่ระบบใหม่ตอนนี้</button>`;
    $("#sessionRelogin").onclick=()=>handleSessionExpired("เข้าสู่ระบบใหม่ แล้วระบบจะพากลับมาหน้าเดิม");
  };
  tick(); _sessionWatchTimer=setInterval(tick,60000);
}
function handleSessionExpired(msg){
  if(!state.token) return;
  if(_sessionWatchTimer){ clearInterval(_sessionWatchTimer); _sessionWatchTimer=null; }
  const oldToken=state.token;
  stopRealtime(); clearApiReadCache(); state.token="";
  SS.removeItem("bvn_token"); SS.removeItem("bvn_expires");
  if(msg) api("admin_console_logout",{adminToken:oldToken}).catch(()=>{ /* expires on its own */ });
  $("#sessionWarn")?.remove(); document.querySelectorAll("dialog[open]").forEach(d=>{ try{ d.close(); }catch(_){ /* already closed */ } });
  $("#app").style.display="none"; $("#login").style.display="";
  $("#inUser").value=state.username||$("#inUser").value; $("#inPass").value="";
  $("#loginErr").textContent=msg||"การเข้าสู่ระบบหมดอายุแล้ว — เข้าสู่ระบบอีกครั้ง แล้วระบบจะพากลับมาหน้าเดิม";
  setTimeout(()=>$("#inPass").focus(),50);
}
async function logout(){
  const activeToken=state.token;
  stopRealtime();
  SS.removeItem("bvn_token");
  SS.removeItem("bvn_username");
  SS.removeItem("bvn_role");
  SS.removeItem("bvn_expires");
  clearApiReadCache();
  state.token="";
  if(activeToken){ try{ await api("admin_console_logout",{adminToken:activeToken}); }catch(_){ /* local logout still succeeds */ } }
  location.reload();
}

/* =================================================================
   NAVIGATION
   ================================================================= */
// Employee master data and approval decisions used to be exposed as three
// separate screens. They are one operational workflow, so old URLs now lead
// to the combined workspace instead of creating competing sources of truth.
const LEGACY_ROUTE_REDIRECT={employees:"people",approvals:"people",invoices:"dashboard"};
const PAGES = {
  // Compatibility copy retained for the admin redesign contract:
  // ทะเบียนพนักงาน ข้อมูลเอกสาร และคิวอนุมัติ
  dashboard:{title:"หน้าหลัก", sub:"ภาพรวมทีมและงานที่ต้องตัดสินใจ", load:()=>renderDashboard()},
  owner:{title:"ตรวจเวลา", sub:"ตรวจเวลาเข้า–ออกและแก้ไขเฉพาะรายการที่ได้รับอนุญาต", load:()=>renderOwner()},
  people:{title:"พนักงาน", sub:"รายชื่อพนักงาน ข้อมูลเอกสาร และข้อมูลการจ้าง", load:()=>renderPeople()},
  employees:{title:"จัดการบัญชีพนักงาน", sub:"สร้าง แก้ไข ปิดใช้งาน และตั้งรหัสผ่าน", load:()=>renderEmployees()},
  approvals:{title:"งานรออนุมัติ", sub:"คำขอลา OT และรายการที่ต้องตัดสินใจ", load:()=>renderApprovals()},
  rounds:{title:"รอบจ่าย", sub:"ตรวจเรื่องค้าง ยืนยันยอด และออกสลิป", load:()=>renderRounds()},
  payroll:{title:"งวดพิเศษและเอกสาร", sub:"ปรับรายการรายคน ออกเอกสารเฉพาะคน และดูงวดเก่า", load:()=>renderPayroll()},
  payweek:{title:"สั่งจ่ายรายสัปดาห์", sub:"ใครต้องจ่ายเท่าไร จ่ายไปแล้วเท่าไร และยังค้างเท่าไร", load:()=>renderPayWeek()},
  advances:{title:"เงินล่วงหน้า", sub:"รายการค้างอนุมัติ จ่าย และหักคืน", load:()=>renderAdvances()},
  obills:{title:"บิลผู้รับเหมา", sub:"ออกบิลจ่ายผู้รับจ้างภายนอกโดยไม่ต้องเพิ่มเป็นพนักงาน", load:()=>renderOutsourceBills()},
  payrules:{title:"ค่าจ้างและ OT", sub:"กติกาบริษัทและอัตราค่าจ้างรายบุคคล", load:()=>renderPayrules()},
  settings:{title:"ตั้งค่าระบบ", sub:"บริษัท เอกสาร กติกา ความปลอดภัย และข้อมูล", load:()=>renderSettings()},
  audit:{title:"บันทึกการใช้งาน", sub:"ใครทำอะไรเมื่อไหร่", load:()=>renderAudit()},
};
const ROLE_LABEL={owner:"เจ้าของระบบ",manager:"ผู้จัดการ",operations:"ฝ่ายปฏิบัติการ",finance:"ฝ่ายการเงิน"};
const ROLE_PAGES={
  owner:["dashboard","owner","people","rounds","payweek","advances","payroll","obills","payrules","settings","audit"],
  manager:["dashboard","owner","people","rounds","payweek","advances","payroll","obills","payrules"],
  operations:["dashboard","people"],
  finance:["dashboard","rounds","payweek","payroll","obills","payrules"],
};
function allowedPages(){ return ROLE_PAGES[state.role]||ROLE_PAGES.owner; }
function applyRoleNavigation(){
  const allowed=allowedPages();
  $("#nav").querySelectorAll("button[data-page]").forEach(b=>{
    const p=b.dataset.page, parent=NAV_GROUP[p];
    // Grouped children live inside their parent page as subtabs; show them in the
    // sidebar only for roles whose parent page is hidden, so they stay reachable.
    const show = allowed.includes(p) && (!b.hasAttribute("data-grp-child") || !allowed.includes(parent));
    b.style.display = show ? "" : "none";
  });
  // Hide a sidebar section header when every item under it is hidden for this role.
  const navKids=[...$("#nav").children];
  navKids.forEach((el,i)=>{
    if(!el.classList.contains("nav-section")) return;
    let anyVisible=false;
    for(let j=i+1;j<navKids.length;j++){ const c=navKids[j]; if(c.classList.contains("nav-section")) break; if(c.tagName==="BUTTON" && c.style.display!=="none"){ anyVisible=true; break; } }
    el.style.display=anyVisible?"":"none";
  });
  if(!allowed.includes(state.page)) state.page="dashboard";
  const foot=$("#footReviewer"); if(foot) foot.textContent=(state.reviewer||"ผู้ดูแลระบบ")+" · "+(ROLE_LABEL[state.role]||ROLE_LABEL.owner);
}
const NAV_GROUP={payroll:"rounds",payrules:"rounds",audit:"settings"};
const GROUP_TABS={
  rounds:[["rounds","รอบจ่าย"],["payrules","ค่าจ้างและ OT"],["payroll","งวดพิเศษและเอกสาร"]],
  settings:[["settings","ตั้งค่าระบบ"],["audit","บันทึกการใช้งาน"]]
};
function groupTabsHtml(active){
  const grp=NAV_GROUP[active]||active, all=GROUP_TABS[grp]; if(!all) return "";
  const allow=allowedPages(), tabs=all.filter(([p])=>allow.includes(p));
  if(tabs.length<2) return "";
  return `<div class="subtabs grp-tabs" style="margin-bottom:14px">`+tabs.map(([p,label])=>
    `<button type="button" class="${p===active?"active":""}" data-grp="${p}">${label}</button>`).join("")+`</div>`;
}
function wireGroupTabs(node){ node.querySelectorAll("[data-grp]").forEach(b=>b.onclick=()=>go(b.dataset.grp)); }
let _navFromPop=false;
let pmSaving=false;
function pmDirty(){
  return pmSaving || [...document.querySelectorAll("#page-owner.active .pm-ts-row")].some(row=>{
    const start=row.querySelector(".pm-ts-in"),end=row.querySelector(".pm-ts-out");
    return start && (start.value!==row.dataset.oin || end.value!==row.dataset.oout);
  });
}
function pmLeave(){
  if(pmSaving){toast("กำลังบันทึกเวลา กรุณารอสักครู่","bad");return false;}
  return !pmDirty() || confirm("ยังมีเวลาที่ไม่ได้บันทึก ละทิ้งการแก้ไขและไปต่อหรือไม่?");
}
window.addEventListener("beforeunload",e=>{
  if(pmDirty()){ e.preventDefault(); e.returnValue=""; }
});
let _reviewReturn="payroll";
function reviewPayrollRange(start,end,from="payroll"){
  _reviewReturn=from;
  _payrollLastRange={start,end};
  _payrollReturnBanner=true;
  ownerState.filter="review";
  ownerState.pmMonth=new Date(start+"T00:00:00");
}
// Open ตรวจเวลา on the exact person and day that was clicked.
function openTimesheetDay(id,day){
  _payrollReturnBanner=false;
  ownerState.emp=id; ownerState.pmSel=id; ownerState.pmType="all";
  if(day){ ownerState.pmMonth=new Date(day+"T00:00:00"); ownerState.focusDay=day; pmDetailView="table"; }
  go("owner");
}
function timesheetPayrollRange(){
  const {start,end}=pmRange();
  if(_payrollReturnBanner && _payrollLastRange && _payrollLastRange.start<=end && _payrollLastRange.end>=start) return _payrollLastRange;
  return {start,end};
}
function go(page){
  page=LEGACY_ROUTE_REDIRECT[page]||page;
  if(!PAGES[page]||!allowedPages().includes(page)){ toast("บัญชีนี้ไม่มีสิทธิ์เปิดหน้านี้","bad"); return; }
  if(state.page==="owner"&&!pmLeave()) return;
  if(document.querySelector("#scrim.show")) closeModal();
  if(state.page==="owner" && page==="payroll") _payrollLastRange=timesheetPayrollRange();
  if(state.page==="payroll" && page==="owner"){
    const start=$("#pStart")?.value,end=$("#pEnd")?.value;
    if(start&&end&&start<=end) reviewPayrollRange(start,end);
  }
  state.page=page;
  // Keep the URL hash in sync so Back/Forward, refresh and shared deep-links work.
  if(!_navFromPop){ const h="#"+page; try{ if(location.hash!==h) history.pushState(null,"",h); }catch(_){ try{ location.hash=page; }catch(_e){} } }
  const navHi=NAV_GROUP[page]||page;
  $("#nav").querySelectorAll("button").forEach(b=>{
    const active=b.dataset.page===navHi; b.classList.toggle("active",active);
    if(b.dataset.page) b.toggleAttribute("aria-current",active);
  });
  document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active", p.id==="page-"+page));
  $("#prBackBar")?.remove();
  if(_prFrom&&page!=="rounds"&&page!=="owner"){ const bar=el(`<div class="payroll-return-bar" id="prBackBar" role="status"><span>เปิดมาจากหน้ารอบจ่าย${_prWho&&_prWho!=="*"?" · <b>"+esc(prName(_prWho))+"</b>":""}</span><button type="button" class="btn sm">← กลับไปรอบจ่าย</button></div>`); bar.querySelector("button").onclick=()=>go("rounds"); $("#page-"+page).before(bar); }
  _prFrom=false;
  $("#pageTitle").textContent=PAGES[page].title;
  $("#pageSub").textContent=PAGES[page].sub;
  syncQuickAction();
  $("#side").classList.remove("open");
  $("#menuBtn").setAttribute("aria-expanded","false");
  $("#mainContent").focus({preventScroll:true});
  PAGES[page].load();
  scheduleAutoRefresh();
  syncBackendBadge();
}
$("#nav").querySelectorAll("button[data-page]").forEach(b=>b.setAttribute("aria-controls","page-"+b.dataset.page));
$("#nav").addEventListener("click", e=>{ const b=e.target.closest("button[data-page]"); if(b) go(b.dataset.page); });
document.addEventListener("click", e=>{ const b=e.target.closest("[data-grp]"); if(b){ e.preventDefault(); go(b.dataset.grp); } });
window.addEventListener("popstate", ()=>{ if(!state.token) return; if(state.page==="rounds"&&_prWho&&!history.state?.prPerson&&/^#?rounds$/.test(location.hash||"")){ _prWho=""; _prPick=""; const r=_prRounds.find(x=>prKey(x)===_prSel); if(r?.pv) prDrawCheck(r,document.querySelector("#page-rounds .pr-view")); return; } const requested=(location.hash||"").replace(/^#/,""); const p=LEGACY_ROUTE_REDIRECT[requested]||requested; if(p && PAGES[p] && allowedPages().includes(p) && p!==state.page){ _navFromPop=true; try{ go(p); } finally { _navFromPop=false; } } });
async function refreshConsole(btn){
  if(state.page==="owner"&&!pmLeave())return;
  clearApiReadCache();
  state.backendHealth="checking";
  syncSystemStatus();
  await withBtn(btn, async()=>{ await softReload(); refreshApprovalBadge(); });
}
$("#systemRefresh").addEventListener("click", ()=>refreshConsole($("#systemRefresh")));
initAdminTheme();
$("#menuBtn").addEventListener("click", ()=>{
  const opened=$("#side").classList.toggle("open");
  $("#menuBtn").setAttribute("aria-expanded",String(opened));
});
$("#logoutLink").addEventListener("click", e=>{e.preventDefault();logout();});

/* ===== Live auto-refresh: the console keeps itself current so a check-in shows
   up without a manual refresh. Silent (no skeleton/flash), paused while a dialog
   is open or the tab is hidden, and it refreshes immediately when the tab is
   refocused. Apps Script has no push, so this is a gentle poll of the active
   page only; the per-read cache is cleared each tick so data is fresh. ===== */
// Only the dashboard is a live monitoring surface. Manual entry must stay
// stable while an administrator is selecting an employee or typing a time.
const AUTO_REFRESH_MS={dashboard:6000};
var silentRefresh=false, _arTimer=null;
let _realtimeClient=null, _realtimeChannel=null, _realtimeTimer=null;
// Reload the current page after an action the way a desktop program would:
// keep what is on screen (no spinner), keep the scroll position and the open
// panels, and swap in fresh numbers when they arrive.
let _softReloading=null;
// Screen state the user set (search text, dropdowns) lives in the page DOM,
// which a refresh rebuilds. Capture it first and put it back, re-running the
// same input/change handlers, so a save never resets the user's view.
function captureViewState(pageEl){
  if(!pageEl) return [];
  return [...pageEl.querySelectorAll("input,select,textarea")].filter(x=>{
    const t=(x.type||"").toLowerCase();
    return x.offsetParent && !["hidden","password","file","checkbox","radio","button","submit"].includes(t) && x.value!=="" ;
  }).map(x=>({key:x.id?"#"+x.id:x.name?`[name="${x.name}"]`:x.placeholder?`[placeholder="${x.placeholder}"]`:"", tag:x.tagName, value:x.value})).filter(v=>v.key);
}
function restoreViewState(pageEl,snap){
  if(!pageEl) return;
  for(const v of snap){ let x=null; try{ x=pageEl.querySelector(v.tag.toLowerCase()+v.key); }catch(_){}
    if(!x||x.value===v.value) continue;
    if(x.tagName==="SELECT"&&![...x.options].some(o=>o.value===v.value)) continue;
    x.value=v.value; x.dispatchEvent(new Event(x.tagName==="SELECT"?"change":"input",{bubbles:true})); }
}
async function softReload(){
  if(_softReloading) return _softReloading;
  const main=$("#mainContent"), y=window.scrollY, top=main?main.scrollTop:0;
  const pageEl=$("#page-"+state.page); if(pageEl) pageEl.classList.add("is-soft-refreshing");
  const snap=captureViewState(pageEl);
  const was=silentRefresh; silentRefresh=true; clearApiReadCache();
  _softReloading=(async()=>{ try{ await PAGES[state.page].load(); } finally{
    silentRefresh=was; _softReloading=null;
    restoreViewState($("#page-"+state.page),snap);
    const restore=()=>{ window.scrollTo(0,y); if(main) main.scrollTop=top; };
    restore(); requestAnimationFrame(restore); setTimeout(restore,120);
    if(pageEl) pageEl.classList.remove("is-soft-refreshing");
  } })();
  return _softReloading;
}
function modalOpen(){ const s=$("#scrim"); return !!(s && s.classList.contains("show")); }
function syncLiveBadge(){
  const b=$("#liveBadge");
  const realtime=state.realtimeStatus==="connected", polling=!!AUTO_REFRESH_MS[state.page];
  if(b){
    b.style.display=(state.token && (realtime||polling))?"":"none";
    b.innerHTML=realtime?"<i></i>Realtime":polling?"<i></i>อัปเดตอัตโนมัติ":"";
    b.title=realtime?"ข้อมูลอัปเดตอัตโนมัติ":"กำลังตรวจข้อมูลเป็นระยะ";
    b.classList.toggle("is-realtime",realtime);
  }
  syncSystemStatus();
}
function setBackendHealth(status){
  state.backendHealth=status;
  if(status==="online") state.backendHealthyAt=Date.now();
  syncSystemStatus();
}
function syncSystemStatus(){
  const host=$("#systemStatus"), label=$("#systemHealthText"), meta=$("#systemSyncText");
  if(!host || !label || !meta) return;
  const health=state.backendHealth||"checking";
  const realtime=state.realtimeStatus==="connected";
  host.dataset.health=health;
  if(health==="online"){
    label.textContent="ระบบออนไลน์";
    const time=state.backendHealthyAt ? new Date(state.backendHealthyAt).toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"}) : "—";
    meta.textContent=`${realtime?"อัปเดตอัตโนมัติ":"ซิงก์สำเร็จ"} · ${time}`;
    host.title="ยืนยันจากการตอบกลับของระบบล่าสุด";
  }else if(health==="offline"){
    label.textContent="ตรวจระบบไม่สำเร็จ";
    meta.textContent="ลองรีเฟรช หรือตรวจสอบการเชื่อมต่อ";
    host.title="การเรียก API ล่าสุดไม่สำเร็จ";
  }else{
    label.textContent="กำลังตรวจระบบ";
    meta.textContent="รอยืนยันการเชื่อมต่อ";
    host.title="กำลังตรวจสอบการตอบกลับของระบบ";
  }
}
function syncBackendBadge(){ syncSystemStatus(); }
function scheduleAutoRefresh(){
  clearTimeout(_arTimer);
  syncLiveBadge();
  if(!state.token || !AUTO_REFRESH_MS[state.page]) return;
  _arTimer=setTimeout(runAutoRefresh, AUTO_REFRESH_MS[state.page]);
}
var _dashSig=null;
async function runAutoRefresh(){
  const page=state.page;
  if(!state.token || !AUTO_REFRESH_MS[page]) return;
  if(pmDirty() || document.hidden || modalOpen()){ scheduleAutoRefresh(); return; }
  silentRefresh=true; document.body.classList.add("ar-busy");
  try{
    invalidateVolatile();
    if(page==="dashboard"){
      // Cheap heartbeat: pull only the light `dashboard` summary each tick and
      // re-render the full screen (team grid + queues) ONLY when a headline
      // number actually changed. Keeps 6s polling near-realtime without burning
      // the Apps Script daily quota on every tick.
      const d=await api("dashboard");
      const sig=[d.present,d.totalEmployees,d.pendingApprovals,d.exceptions,d.overdueInvoices].join("|");
      if(sig!==_dashSig){ _dashSig=sig; await renderDashboard(d); }
    }
  }catch(_){ /* keep current view; next tick retries */ }
  finally{ silentRefresh=false; document.body.classList.remove("ar-busy"); }
  scheduleAutoRefresh();
}
function supabaseProjectUrl(endpoint){
  const match=String(endpoint||"").match(/^(https:\/\/[^/]+\.supabase\.co)\/functions\//i);
  return match?match[1]:"";
}
function stopRealtime(){
  clearTimeout(_realtimeTimer); _realtimeTimer=null;
  if(_realtimeClient && _realtimeChannel) _realtimeClient.removeChannel(_realtimeChannel);
  _realtimeChannel=null; _realtimeClient=null;
  state.realtimeStatus="off"; state.realtimePending=false;
  syncLiveBadge();
}
function queueRealtimeRefresh(){
  state.realtimePending=true;
  if(document.hidden || modalOpen()) return;
  clearTimeout(_realtimeTimer);
  _realtimeTimer=setTimeout(async()=>{
    if(!state.token || document.hidden || modalOpen()) return;
    state.realtimePending=false;
    // A realtime ping (often our own save) must not rebuild the page shell:
    // Timesheet redraws its data in place, other pages keep scroll + filters.
    document.body.classList.add("ar-busy");
    try{ clearApiReadCache(); if(state.page==="owner") await refreshOwnerTimesheetInPlace(); else await softReload(); refreshApprovalBadge(); }
    catch(_){ /* The dashboard poll and manual refresh remain safe fallbacks. */ }
    finally{ document.body.classList.remove("ar-busy"); }
  },450);
}
function startRealtime(){
  stopRealtime();
  if(!state.token || !hasBackendCapability("adminRealtimeBroadcast") || !isSupabaseEndpoint(state.endpoint)) return;
  const url=supabaseProjectUrl(state.endpoint), key=state.apikey||DEFAULT_APIKEY;
  if(!url || !key || !window.supabase?.createClient) return;
  try{
    _realtimeClient=window.supabase.createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    _realtimeChannel=_realtimeClient.channel(REALTIME_TOPIC,{config:{broadcast:{self:false}}})
      .on("broadcast",{event:"refresh"},queueRealtimeRefresh)
      .subscribe(status=>{ state.realtimeStatus=status==="SUBSCRIBED"?"connected":"connecting"; syncLiveBadge(); });
  }catch(_){ stopRealtime(); }
}
document.addEventListener("visibilitychange", ()=>{
  if(!document.hidden && state.token){
    if(state.realtimePending) queueRealtimeRefresh();
    else if(AUTO_REFRESH_MS[state.page]) runAutoRefresh();
  }
});

// Re-rendering a page that is already on screen (after a save, approve,
// delete...) must not blank it to a spinner: keep the current content until
// the new data replaces it in one step, so scroll and layout stay put.
function skeleton(node){ if(silentRefresh) return; if(node.dataset.painted==="1"&&node.firstElementChild&&!node.querySelector(":scope > .loading")) return; node.dataset.painted="1"; node.innerHTML=`<div class="loading"><span class="spin" style="border-color:var(--line);border-top-color:var(--blue)"></span><div style="margin-top:10px">กำลังโหลดข้อมูล…</div></div>`; }
function errorBox(node, err, retry){
  if(silentRefresh) return; // keep the current view; the next auto-refresh retries
  node.innerHTML="";
  const box=el(`<div class="panel"><div class="body"><div class="notice">โหลดข้อมูลไม่สำเร็จ: ${esc(err.message)}</div></div></div>`);
  const btn=el(`<button class="btn sub sm">ลองใหม่</button>`); btn.onclick=retry;
  box.querySelector(".body").appendChild(btn);
  node.appendChild(box);
}
function setRouteShell(node, kind){ node.classList.add("bvn-route",`bvn-route--${kind}`); }

/* shared employee cache */
// First-run guide for a new shop. It goes away by itself once the first
// employee has clocked in, or once any pay round has been closed.
async function fillStartGuide(box,{settings,payrolls,punched,failed}){
  if(!box||failed||(payrolls.periods||[]).length) return;
  if(LS.getItem("ppp_start_guide_off")==="1") return;
  let sites; try{ sites=(await api("admin_list_sites")).sites||[]; }catch(_){ return; }
  if(!box.isConnected) return;
  const s=settings.settings||{}, staff=(state.employees||[]).filter(e=>String(e.status||"").toLowerCase()==="active");
  const hasSite=sites.some(x=>x.active!==false), needSite=!staff.length||staff.some(e=>e.locationRequired!==false);
  const steps=[
    {done:!!(s.shift_start&&s.shift_end),t:"ตั้งเวลาทำงานของร้าน",d:s.shift_start&&s.shift_end?`ตอนนี้ ${s.shift_start}–${s.shift_end} น.`:"วันทำงาน เวลาเข้า และเวลาเลิก",b:"ตั้งเวลา",again:"แก้ไข",fn:()=>workScheduleDialog(s)},
    {done:hasSite||!needSite,t:"ตั้งจุดเช็กอิน",d:hasSite?"พนักงานเช็กอินได้เมื่ออยู่ที่ร้าน":needSite?"ปักหมุดร้านบนแผนที่ ถ้ายังไม่มี พนักงานจะเช็กอินไม่ได้":"ไม่มีใครต้องเช็กอินด้วย GPS",b:"ปักหมุดร้าน",fn:()=>siteDialog(null)},
    {done:staff.length>0,t:"เพิ่มพนักงาน",d:staff.length?`มีแล้ว ${fmtInt(staff.length)} คน`:"ใส่ชื่อ ประเภท และค่าจ้าง",b:"เพิ่มพนักงาน",again:"เพิ่มอีก",fn:()=>employeeDialog(null)},
    {done:punched,wait:!staff.length,t:"ส่งแอปให้พนักงาน",d:"พนักงานลงเวลาเองจากมือถือ ขั้นนี้เสร็จเมื่อมีคนลงเวลาครั้งแรก",b:"ดูข้อความที่ต้องส่ง",fn:()=>employeeAppDialog()},
  ];
  const left=steps.filter(x=>!x.done).length; if(!left) return;
  const now=steps.findIndex(x=>!x.done);
  box.innerHTML=`<div class="head"><h2>เริ่มใช้งาน</h2><span class="sub">เหลือ ${left} จาก ${steps.length} ขั้น · เสร็จแล้วรอบจ่ายเงินจะขึ้นให้เอง</span><div class="spacer"></div><button type="button" class="btn sub sm" data-sg-off>ซ่อน</button></div>
    <ol>${steps.map((x,i)=>`<li class="${x.done?"done":i===now?"now":""}"><span class="sg-mark" aria-hidden="true">${x.done?"✓":i+1}</span><div><b>${esc(x.t)}</b>${x.done?'<span class="sub"> เสร็จแล้ว</span>':""}<p>${esc(x.d)}</p></div>${x.done&&!x.again?"":`<button type="button" class="btn ${i===now?"":"sub"} sm" data-sg="${i}" ${x.wait?"disabled":""}>${esc(x.done?x.again:x.b)}</button>`}</li>`).join("")}</ol>`;
  box.hidden=false;
  box.querySelectorAll("[data-sg]").forEach(b=>b.onclick=()=>steps[+b.dataset.sg].fn());
  box.querySelector("[data-sg-off]").onclick=()=>{ LS.setItem("ppp_start_guide_off","1"); box.hidden=true; };
}
async function loadEmployees(force){
  if(state.employees.length && !force) return state.employees;
  const data=await api("admin_list_employees");
  state.employees=data.employees||[];
  state.empById={}; state.employees.forEach(e=>state.empById[e.id]=e);
  return state.employees;
}
function empName(id){ const e=state.empById[id]; return e?e.name:id; }
function empNationalId(id){ const e=state.empById[id]; return e&&e.nationalId?String(e.nationalId):""; }
// Convert any pay basis to an equivalent day rate, for minimum-wage checks.
function effectiveDailyRate(basis,rate,standardHours,daysPerMonth){
  const b=String(basis||"").toLowerCase(), rt=Number(rate)||0;
  if(b==="daily") return rt;
  if(b==="hourly") return rt*((Number(standardHours)||8));
  if(b==="monthly") return rt/((Number(daysPerMonth)||30));
  return 0;
}

/* =================================================================
   DASHBOARD
   ================================================================= */
function ring(pct,label){
  pct=Math.max(0,Math.min(100,Math.round(pct)));
  return `<div class="ring" style="--p:${pct}"><div class="ring-in">${label}</div></div>`;
}
function lineIcon(kind){
  const paths={
    pulse:'<path d="M3 12h4l2.2-5 4 10 2.1-5H21"/><path d="M3 19h18"/>',
    clock:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
    calendar:'<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/>',
    approve:'<path d="m4 12 4.2 4.2L20 5"/><path d="M20 12v7H4V5h11"/>',
    alert:'<path d="M12 3 21 20H3L12 3Z"/><path d="M12 9v4"/><path d="M12 16h.01"/>',
    users:'<circle cx="9" cy="8" r="3"/><path d="M3.5 20c.5-3.4 2.4-5.2 5.5-5.2s5 1.8 5.5 5.2"/><path d="M16 5.5a3 3 0 0 1 0 5"/><path d="M17 14.7c2.2.2 3.4 2 3.8 4.3"/>',
    exit:'<path d="M10 4H5v16h5"/><path d="M13 8l4 4-4 4"/><path d="M8 12h9"/>',
    bill:'<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6"/>',
    shield:'<path d="M12 3 19 6v5c0 4.5-2.8 7.6-7 10-4.2-2.4-7-5.5-7-10V6l7-3Z"/><path d="m9.2 12 1.8 1.8 3.9-4"/>',
    pin:'<path d="M12 21s6-5.2 6-11a6 6 0 0 0-12 0c0 5.8 6 11 6 11Z"/><circle cx="12" cy="10" r="2"/>',
    file:'<path d="M6 3h8l4 4v14H6V3Z"/><path d="M14 3v5h5M9 12h6M9 16h6"/>',
    edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[kind]||paths.pulse}</svg>`;
}
let _dashCalendarMonth=null;
const DASH_CAL_DOW=["จ","อ","พ","พฤ","ศ","ส","อา"];
function dashboardTeamCalendarHtml(month, team, attendanceDays, workdays, leaves=[], holidays=[], overtime=[]){
  const y=month.getFullYear(), m=month.getMonth(), last=new Date(y,m+1,0).getDate();
  const pad=n=>String(n).padStart(2,"0"), today=todayISO();
  const allowedDays=new Set(String(workdays||"1,2,3,4,5").split(",").filter(v=>v!==""));
  const byDate={};
  (attendanceDays||[]).forEach(row=>{ if(!row.date) return; (byDate[row.date]||(byDate[row.date]=[])).push(row); });
  const teamIds=new Set((team||[]).map(person=>person.id));
  const presentToday=new Set((byDate[today]||[]).filter(row=>teamIds.has(row.employeeId)&&!!row.checkIn).map(row=>row.employeeId)).size;
  // Approved leave spread across each covered day, with names, so the calendar
  // shows who is off on which day (combined with attendance status).
  const leaveByDate={};
  (leaves||[]).filter(l=>l.status==="approved"&&l.startDate&&l.endDate).forEach(l=>{
    for(let dd=1;dd<=last;dd++){ const iso=`${y}-${pad(m+1)}-${pad(dd)}`;
      if(l.startDate<=iso&&l.endDate>=iso){ (leaveByDate[iso]||(leaveByDate[iso]=[])).push({name:empName(l.employeeId)||l.employeeId, type:l.leaveType||"ลา"}); } }
  });
  const todayLeaveCount=new Set((leaveByDate[today]||[]).map(item=>item.name)).size;
  const holidayByDate={};
  (holidays||[]).forEach(h=>{ if(h.date) holidayByDate[h.date]=h; });
  const otByDate={};
  (overtime||[]).filter(r=>r.requestType==="overtime"&&r.status==="approved"&&r.workDate).forEach(r=>{
    (otByDate[r.workDate]||(otByDate[r.workDate]=[])).push({name:empName(r.employeeId)||r.employeeId, minutes:Number(r.requestedMinutes||r.requested_minutes||0)});
  });
  let grid=DASH_CAL_DOW.map((name,i)=>`<div class="team-cal-dow" style="color:${i===5?"#4e7d1e":i===6?"#8f322c":"var(--muted)"}">${name}</div>`).join("");
  const lead=(new Date(y,m,1).getDay()+6)%7;
  for(let i=0;i<lead;i++) grid+=`<div class="team-cal-day blank" aria-hidden="true"></div>`;
  let mWorkdays=0,mComplete=0,mRunning=0,mReview=0,monthPresent=0,monthLeave=0,monthOt=0,mOtConfigured=0;
  const dailySummaries={};
  for(let day=1;day<=last;day++){
    const iso=`${y}-${pad(m+1)}-${pad(day)}`, date=new Date(y,m,day), dow=date.getDay(), rows=byDate[iso]||[];
    const complete=rows.filter(r=>r.status==="complete"||!!(r.checkIn&&r.checkOut)).length;
    // Still open after the day has passed = forgot to check out, not at work.
    const started=rows.filter(r=>!!r.checkIn&&!r.checkOut).length, open=iso<today?0:started, forgot=started-open;
    const leaveList=leaveByDate[iso]||[]; const leaveNames=[...new Set(leaveList.map(x=>x.name))]; const leaveCount=leaveNames.length;
    const holiday=holidayByDate[iso]||null, otList=otByDate[iso]||[];
    monthPresent+=complete+started; monthLeave+=leaveCount; monthOt+=otList.length;
    const scheduled=allowedDays.has(String(dow)), employed=team.filter(p=>!(p.startDate&&iso<p.startDate)&&!(p.lastWorkDate&&iso>p.lastWorkDate)).length, dayOff=!!holiday&&holiday.name!==DAY_OT_OVERRIDE_NAME, expected=dayOff?0:Math.max(0,employed-leaveCount), missing=forgot+Math.max(0, scheduled?expected-complete-started:0);
    const future=iso>today, isToday=iso===today;
    const expectedN=Math.max(expected,complete+started);
    const ratio=expectedN>0?Math.round((complete/expectedN)*100):0;
    const holidayOpen=!!holiday&&Number(holiday.multiplier||0)>0;
    let cls="";
    if(!scheduled){ cls=forgot?"warn":"off weekend"; }
    else if(future){ cls="off future"; }
    else if(isToday){ cls=complete+open>0?"ok run":"off"; }
    else if(missing>0){ cls="warn"; }
    else if(open>0){ cls="ok run"; }
    else if(expectedN>0){ cls="ok"; }
    else { cls="off"; }
    if(scheduled && !future && !isToday){ mWorkdays++; if(missing>0) mReview++; else if(open>0) mRunning++; else mComplete++; }
    dailySummaries[iso]={day,iso,scheduled,future,complete,open,started,missing,expected:expectedN,ratio,cls,leaveList,leaveNames,holiday,holidayOpen,otList};
    const title=`${fmtDate(iso)} · มา ${fmtInt(complete+started)}/${fmtInt(team.length)}${holiday?` · ${holiday.name||"วันหยุด"}${holidayOpen?` · เปิด OT ×${holiday.multiplier}`:" · ยังไม่เปิด OT"}`:""}${leaveCount?` · ลา: ${leaveNames.join(", ")}`:""}${otList.length?` · OT: ${otList.map(x=>x.name).join(", ")}`:""}${forgot?` · ลืมเช็กเอาต์ ${fmtInt(forgot)} คน`:""}`;
    const dots=[complete?`<i class="tcd-dot is-complete" title="ครบ ${fmtInt(complete)}"></i>`:"",open?`<i class="tcd-dot is-running" title="กำลังทำงาน ${fmtInt(open)}"></i>`:"",missing?`<i class="tcd-dot is-review" title="ต้องตรวจ ${fmtInt(missing)}"></i>`:"",leaveCount?`<i class="tcd-dot is-leave" title="ลา ${fmtInt(leaveCount)}"></i>`:"",holiday?`<i class="tcd-dot ${holidayOpen?"is-holiday-open":"is-holiday"}" title="${esc(holidayOpen?`เปิด OT ×${holiday.multiplier}`:holiday.name||"วันหยุด")}"></i>`:"",otList.length?`<i class="tcd-dot is-ot" title="เปิด OT ${fmtInt(otList.length)} คน"></i>`:""].join("");
    const otMultiplier=Number(holiday?.multiplier||0);
    if(otMultiplier>0) mOtConfigured++;
    const stateLabel=holidayOpen?`เปิด OT ×${otMultiplier}`:holiday?"วันหยุด":!scheduled?"หยุด":future?"ตามแผน":isToday?`วันนี้ · มา ${fmtInt(complete+open)}`:missing>0?"ต้องตรวจ":open>0?"กำลังทำงาน":"ครบ";
    grid+=`<button type="button" class="team-cal-day ${cls}${holidayOpen?" holiday-open":""}${otMultiplier>0?" has-ot-plan":""}${isToday?" today":""}" data-team-day="${iso}" title="${esc(title)} · คลิกดูทีม / คลิกขวากำหนด OT" aria-label="เปิดข้อมูลทีมวันที่ ${fmtDate(iso)} · สถานะทีม: ${stateLabel}"><span class="tcd-date"><span class="tcd-n">${day}</span>${isToday?'<span class="tcd-today">วันนี้</span>':""}</span><span class="tcd-body">${(scheduled||forgot)&&!future?(missing>0?`<span class="tcd-pill s-warn">ตรวจ ${fmtInt(missing)}</span>`:open>0?`<span class="tcd-pill s-run">ทำงาน ${fmtInt(open)}</span>`:expectedN>0?`<span class="tcd-pill s-ok">ครบ ${fmtInt(complete)}/${fmtInt(expectedN)}</span>`:""):""}${leaveCount?`<span class="tcd-pill s-leave">ลา ${fmtInt(leaveCount)}</span>`:""}${otMultiplier>0?`<span class="tcd-pill s-ot">OT ×${otMultiplier}</span>`:holiday?`<span class="tcd-note">${esc(holiday.name||"วันหยุด")}</span>`:""}</span></button>`;
  }
  const anchor=(today.startsWith(`${y}-${pad(m+1)}`)?new Date(y,m,Math.min(new Date().getDate(),last)):new Date(y,m,last));
  const monday=new Date(anchor); monday.setDate(anchor.getDate()-((anchor.getDay()+6)%7));
  const weekLabels=["จ","อ","พ","พฤ","ศ","ส","อา"];
  let weekComplete=0,weekOpen=0,weekReview=0,weekWorkdays=0;
  const weekBars=Array.from({length:7},(_,index)=>{
    const date=new Date(monday); date.setDate(monday.getDate()+index); const iso=`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
    const item=dailySummaries[iso];
    if(!item) return `<div class="tcw-day is-outside"><span>${weekLabels[index]}</span><i></i><small>—</small></div>`;
    if(item.scheduled&&!item.future){ weekWorkdays++; weekComplete+=item.complete; weekOpen+=item.open; weekReview+=item.missing; }
    const state=!item.scheduled?"off":item.future?"future":item.missing?"warn":item.open?"run":"ok";
    const height=item.scheduled&&!item.future?Math.max(12,item.ratio):14;
    return `<button type="button" class="tcw-day ${state}" data-team-day="${iso}" title="${esc(fmtDate(iso))}: ครบ ${fmtInt(item.complete)} · ทำงาน ${fmtInt(item.open)} · ตรวจ ${fmtInt(item.missing)}"><span>${weekLabels[index]}</span><i style="height:${height}%"></i><small>${item.scheduled&&!item.future?`${fmtInt(item.ratio)}%`:"—"}</small></button>`;
  }).join("");
  const eventRows=Object.values(dailySummaries).filter(d=>d.holiday||d.leaveList.length||d.otList.length).map(d=>{
    const details=[d.holiday?`<span class="cal-event holiday">วันหยุด · ${esc(d.holiday.name||"วันหยุด")}</span>`:"",d.otList.length?`<span class="cal-event ot">OT · ${esc(d.otList.map(x=>x.name).join(", "))}</span>`:"",d.leaveNames.length?`<span class="cal-event leave">ลา · ${esc(d.leaveNames.join(", "))}</span>`:""].filter(Boolean).join("");
    return `<button type="button" class="calendar-event-row" data-team-day="${d.iso}"><time>${fmtDate(d.iso)}</time><span>${details}</span><b>${fmtInt(d.complete+d.started)}/${fmtInt(team.length)}</b></button>`;
  }).join("");
  // Team × day matrix (owner option B): one row per person, one column per
  // day of the month. Same data as the calendar; cells open the same day view.
  const leaveIdsByDate={};
  (leaves||[]).filter(l=>l.status==="approved"&&l.startDate&&l.endDate).forEach(l=>{ for(let dd=1;dd<=last;dd++){ const iso=`${y}-${pad(m+1)}-${pad(dd)}`; if(l.startDate<=iso&&l.endDate>=iso) (leaveIdsByDate[iso]||(leaveIdsByDate[iso]=new Set())).add(l.employeeId); } });
  const dayIsos=Array.from({length:last},(_,i)=>`${y}-${pad(m+1)}-${pad(i+1)}`);
  const matrixHead=dayIsos.map(iso=>{ const d=new Date(iso+"T00:00:00"), dw=(d.getDay()+6)%7, off=!allowedDays.has(String(d.getDay())); return `<th class="${iso===today?"is-today":""}${off?" is-off":""}"><small>${DASH_CAL_DOW[dw]}</small>${Number(iso.slice(8))}</th>`; }).join("");
  const matrixRows=(team||[]).map(p=>{
    const cells=dayIsos.map(iso=>{
      const d=new Date(iso+"T00:00:00"), scheduled=allowedDays.has(String(d.getDay())), hol=holidayByDate[iso];
      const row=(byDate[iso]||[]).find(r=>r.employeeId===p.id);
      let cls="", txt="", tip="";
      if(leaveIdsByDate[iso]&&leaveIdsByDate[iso].has(p.id)){ cls="m-leave"; txt="ลา"; tip="ลา"; }
      else if(row&&row.checkIn&&row.checkOut){ cls="m-ok"; txt="✓"; tip=`${row.checkIn}–${row.checkOut}`; }
      else if(row&&row.checkIn){ cls=iso===today?"m-run":"m-warn"; txt=iso===today?"●":"!"; tip=iso===today?`เข้า ${row.checkIn} · กำลังทำงาน`:`เข้า ${row.checkIn} · ไม่ได้เช็กเอาต์`; }
      else if(iso>today){ cls="m-future"; }
      else if(p.startDate&&iso<p.startDate){ cls="m-future"; tip="ก่อนเริ่มงาน"; }
      else if(p.lastWorkDate&&iso>p.lastWorkDate){ cls="m-future"; tip="พ้นสภาพ"; }
      else if(!scheduled||hol){ cls="m-off"; txt="–"; tip=hol?(hol.name||"วันหยุด"):"วันหยุด"; }
      else if(iso===today){ cls="m-run"; txt="·"; tip="ยังไม่เข้า"; }
      else { cls="m-warn m-miss"; txt="✕"; tip="ขาดงาน · ไม่มีการลงเวลา"; }
      return `<td class="${cls}${iso===today?" is-today":""}"><button type="button" data-team-day="${iso}" title="${esc(p.name||p.id)} · ${esc(fmtDate(iso))}${tip?" · "+esc(tip):""}">${txt}</button></td>`;
    }).join("");
    return `<tr><th scope="row"><b>${esc(p.name||p.id)}</b></th>${cells}</tr>`;
  }).join("");
  const matrixHtml=`<div class="team-matrix-wrap"><table class="team-matrix"><thead><tr><th class="tm-name">พนักงาน</th>${matrixHead}</tr></thead><tbody>${matrixRows||`<tr><td colspan="${last+1}">ยังไม่มีพนักงาน</td></tr>`}</tbody></table><div class="team-matrix-legend"><span class="m-ok">✓ ครบ</span><span class="m-run">● กำลังทำงาน</span><span class="m-warn">! ไม่เช็กเอาต์</span><span class="m-warn m-miss">✕ ขาด</span><span class="m-leave">ลา</span><span class="m-off">– วันหยุด</span></div></div>`;
  const eventDetails=`<section class="calendar-event-details" aria-label="รายละเอียดวันหยุด OT และลา"><div class="calendar-event-head"><b>เดือนนี้มีใครลาวันไหน</b><span>วันหยุด · OT · การลา</span></div>${eventRows||`<div class="calendar-event-empty">ไม่มีวันหยุด, OT หรือการลาในเดือนนี้</div>`}</section>`;
  return `<section class="panel dashboard-team-calendar team-calendar-split" aria-label="ปฏิทินทีม"><div class="head"><div><b>ปฏิทินทีม</b><span class="team-cal-presence">วันนี้มาเข้างาน <strong>${fmtInt(presentToday)}/${fmtInt(team.length)}</strong> คน</span><span class="team-cal-today-leave">วันนี้มีคนลา <strong>${fmtInt(todayLeaveCount)}</strong> คน</span><span class="sub" style="margin-left:8px">คลิกดูทีม · คลิกขวาเพื่อกำหนด OT</span></div><div class="spacer"></div><div class="team-cal-viewtoggle" role="group" aria-label="มุมมองปฏิทิน"><button type="button" data-team-cal-view="month">ปฏิทิน</button><button type="button" data-team-cal-view="matrix">รายคน</button></div><div class="team-cal-head"><button class="btn sub sm" data-team-cal-nav="prev" aria-label="เดือนก่อน">‹</button><b class="team-cal-label">${CAL_TH_MON[m]} ${y+543}</b><button class="btn sub sm" data-team-cal-nav="next" aria-label="เดือนถัดไป">›</button></div></div><div class="body team-cal-split-body"><div class="team-cal-month"><div class="team-cal-summary-line"><span>วันทำงาน <b>${fmtInt(mWorkdays)}</b></span><span class="s-ok">ครบ <b>${fmtInt(mComplete)}</b></span>${mRunning?`<span class="s-run">กำลังทำงาน <b>${fmtInt(mRunning)}</b></span>`:""}<span class="s-warn">ต้องตรวจ <b>${fmtInt(mReview)}</b></span><span class="s-leave">ลา <b>${fmtInt(monthLeave)}</b> คน-วัน</span><span class="s-ot">เปิด OT <b>${fmtInt(mOtConfigured)}</b> วัน</span></div><div class="team-cal-view-month"><div class="team-cal-grid">${grid}</div></div><div class="team-cal-view-matrix">${matrixHtml}</div>${eventDetails}</div></div></section>`;
}
// Same colours as the employee app: LV4 gold, LV3 silver, LV2 bronze, LV1 green.
function lvBadge(level){
  const n=Number(level)||0; if(!n) return '<span class="lv-badge lv0">ยังไม่ได้</span>';
  const icon=n===4?'<path d="M7 4h10v5a5 5 0 0 1-10 0V4Z"/><path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3M12 14v4M8 20h8"/>'
    :n===1?'<path d="m12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7 9.6 9 12 4Z"/>'
    :'<path d="m8 3 4 6 4-6"/><circle cx="12" cy="15" r="6"/>';
  return `<span class="lv-badge lv${n}"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>LV${n}</span>`;
}
function bonusTable(rows,date,employees){
  const counts=kind=>rows.filter(row=>row.status===kind).length;
  const stats=[["เข้าเกณฑ์ ณ วันนี้",counts("eligible")+" / "+rows.length,"✓"],["ยอดประมาณการ",fmtBaht(rows.reduce((sum,r)=>sum+r.amount,0)),"฿"],["รอข้อมูล / เริ่มกลางเดือน",counts("waiting"),"…"],["มาสาย / ขาดงาน",counts("late")+counts("absent"),"×"]];
  return `<div class="head"><div><h2>เบี้ยขยันประจำเดือน</h2><span class="sub">ณ ${fmtDate(date)} · ยืนยันยอดจริงหลังสิ้นเดือน</span></div></div>
    <div class="bonus-stats">${stats.map(([label,n,icon])=>`<div><i>${icon}</i><span>${label}<b>${n}</b></span></div>`).join('')}</div>
    <div class="bonus-list"><table><thead><tr><th>พนักงาน</th><th>ระดับ</th><th>ขั้นเบี้ยขยัน</th><th>สถานะ</th><th class="num" title="ประมาณการเบี้ยขยัน">ยอด (฿)</th></tr></thead><tbody>
    ${rows.slice().sort((a,b)=>b.level-a.level).map(r=>{
      const emp=employees.find(e=>e.id===r.employeeId);
      return `<tr><td><b>${esc(emp?.name||r.employeeId)}</b><span class="sub">${esc(r.employeeId)}</span></td><td>${lvBadge(r.level)}</td>
      <td><div class="bonus-track">${[1,2,3,4].map(n=>`<i class="${n<=r.level?'hit':''}"></i>`).join('')}</div></td>
      <td><span class="badge ${r.level?'good':r.status==='late'||r.status==='absent'?'bad':'amber'}">${r.level?'เข้าเกณฑ์':r.status==='late'?'มาสาย':r.status==='absent'?'ขาดงาน':r.partial?'เริ่มกลางเดือน':'รอข้อมูล'}</span></td>
      <td class="num"><b>${fmtBaht(r.amount)}</b></td></tr>`;
    }).join('')||'<tr><td colspan="5">ยังไม่มีพนักงานที่เปิดใช้งาน</td></tr>'}
    </tbody></table></div><p class="sub">ไม่สายและไม่ขาดงานต่อเนื่อง 1–4 เดือนขึ้นไป · 300 / 400 / 500 / 600 บาท · มาสายหรือขาดงานเริ่มนับใหม่เดือนถัดไป · วันลาที่อนุมัติไม่ตัดสิทธิ์ · เริ่มงานกลางเดือน เริ่มนับเดือนเต็มเดือนแรก</p>`;
}
async function loadBonusPanel(panel){
  try{
    const {rows,date}=await api("admin_bonus");
    if(!panel.isConnected)return;
    panel.innerHTML=bonusTable(rows,date,state.employees);
  }catch(err){panel.textContent="โหลดเบี้ยขยันไม่สำเร็จ · "+err.message;}
}
async function renderDashboard(data, preloaded={}){
  const node=$("#page-dashboard");
  setRouteShell(node,"dashboard");
  try{
    skeleton(node);
    // Pull the headline stats plus richer context in parallel (frontend-only).
    // Speed: fire every request in one parallel wave. Role decides what to ask
    // for up front; server capabilities still decide what is shown.
    const roleOps=["owner","manager","operations"].includes(state.role), roleFin=["owner","manager","finance"].includes(state.role);
    const dashP = data ? Promise.resolve(data) : api("dashboard");
    const canOperations=roleOps, canFinance=roleFin;
    // Do not request hidden data and then silently turn a 403/error into zero.
    // A role-specific dashboard must be honest about what this account can see.
    const optional=(allowed, action, empty)=>allowed ? api(action).catch(error=>({...empty,_loadError:error.message})) : Promise.resolve({...empty,_restricted:true});
    const calendarMonth=_dashCalendarMonth||new Date();
    const calendarStart=`${calendarMonth.getFullYear()}-${String(calendarMonth.getMonth()+1).padStart(2,"0")}-01`;
    const calendarEnd=`${calendarMonth.getFullYear()}-${String(calendarMonth.getMonth()+1).padStart(2,"0")}-${String(new Date(calendarMonth.getFullYear(),calendarMonth.getMonth()+1,0).getDate()).padStart(2,"0")}`;
    const finP=canFinance ? Promise.all([optional(true,"admin_owner_overview",{}), optional(true,"admin_list_payrolls",{periods:[]}), optional(true,"admin_list_advances",{advances:[]})]) : null;
    // Times left open on earlier days still change pay, so look back 35 days
    // (a whole month plus the round that crosses it), not only at today.
    const [leaveD, timeD, attendanceD, setD, calendarD, holidayD, pastD] = await Promise.all([
      preloaded.leaveD || optional(canOperations,"admin_list_leave_requests",{requests:[]}),
      preloaded.timeD || optional(canOperations,"admin_list_time_requests",{requests:[]}),
      preloaded.attendanceD || optional(canOperations,"admin_attendance_days",{days:[]}),
      // Only the owner may read all settings; a manager gets the shift times from the policy call.
      state.role==="manager" ? api("admin_get_ot_policy").then(d=>({settings:d.policy||{}})).catch(e=>({settings:{},_loadError:e.message})) : optional(canOperations,"admin_get_settings",{settings:{}}),
      canOperations ? api("admin_attendance_days",{startDate:calendarStart,endDate:calendarEnd}).catch(error=>({days:[],_loadError:error.message})) : Promise.resolve({days:[],_restricted:true}),
      optional(canOperations,"admin_list_holidays",{holidays:[]}),
      canOperations ? api("admin_attendance_days",{startDate:prAdd(todayISO(),-35),endDate:prAdd(todayISO(),-1)}).catch(()=>({days:[]})) : Promise.resolve({days:[]}),
    ]);
    data=await dashP;
    const dashSettings=setD.settings||{};
    const dashShiftStart=dashSettings.shift_start||"09:00", dashGrace=Number(dashSettings.shift_grace_min||5);
    const dashLate=t=>!!t?.checkIn&&pmHM(t.checkIn)>empLateMin(dashSettings,t.employeeId,t.date||todayISO());
    // HR needs to know whether attendance is ready for payroll before leaving
    // the dashboard. This is a summary read only; the payroll page remains the
    // sole place that can calculate, lock, pay, or issue a statement.
    const [owner, payrollList, dashAdvD]=canFinance ? await finP : [{}, {periods:[]}, {advances:[]}];
    const dashAdvs=dashAdvD.advances||[];
    const advOwed=dashAdvs.filter(a=>a.status==="paid").reduce((t,a)=>t+Number(a.remaining||0),0);
    const advOwedPeople=new Set(dashAdvs.filter(a=>a.status==="paid"&&Number(a.remaining||0)>0).map(a=>a.employeeId)).size;
    const advToPay=dashAdvs.filter(a=>a.status==="approved");
    // Locked but not yet marked paid for more than a day: easy to forget, and
    // employees ask "was I paid?". Surface it in the work queue (owner review).
    const unpaidLocked=(payrollList.periods||[]).filter(p=>p.status==="locked"&&p.paymentStatus!=="paid"&&p.lockedAt&&(Date.now()-Date.parse(p.lockedAt))>24*3600*1000);
    $("#asof").innerHTML = "ข้อมูลล่าสุด<br>"+fmtDateTime(data.asOf);
    const present=Number(data.present||0), total=Number(data.totalEmployees||0);
    const absent=Math.max(0,total-present);
    const presentPct = total? present/total*100 : 0;
    const leaves=(leaveD.requests||[]), times=(timeD.requests||[]);
    if(canOperations) await (preloaded.employees || loadEmployees()).catch(()=>{});
    const attendanceDays=attendanceD.days||[];
    // People still on shift are not "forgot to check out" (owner 2026-12-23).
    const _otByDay=reviewRequests(timeD.requests||[]);
    const reviewRows=(pastD.days||[]).concat(attendanceDays).filter(d=>d.date<=todayISO()&&d.status!=="complete"&&!stillAtWork(d,setD.settings,_otByDay.get(d.employeeId+"|"+d.date)));
    const reviewSet=new Set(reviewRows);
    const calendarDays=calendarD.days||attendanceDays;
    const dashboardTeam=(state.employees||[]).filter(e=>String(e.status||"").toLowerCase()==="active");
    const attendanceByEmployee={};
    attendanceDays.forEach(d=>{ const x=attendanceByEmployee[d.employeeId]||{complete:0,incomplete:0}; if(d.status==="complete") x.complete++; else if(reviewSet.has(d)) x.incomplete++; attendanceByEmployee[d.employeeId]=x; });
    const todayAtt=todayISO(), todayByEmp={};
    attendanceDays.filter(d=>d.date===todayAtt).forEach(d=>{ todayByEmp[d.employeeId]=d; });
    const attendancePeople=(state.employees||[]).filter(e=>String(e.status||"").toLowerCase()==="active").slice(0,12);
    const attendanceRows=attendancePeople.length?attendancePeople.map(e=>{
      const a=attendanceByEmployee[e.id]||{complete:0,incomplete:0}; const needsReview=a.incomplete>0;
      const t=todayByEmp[e.id]; const inDone=!!(t&&t.checkIn), outDone=!!(t&&t.checkOut);
      const chip=outDone?`<span class="att-chip att-chip-done">ครบแล้ว</span>`
        : inDone?`<span class="att-chip att-chip-in">เข้าแล้ว ${esc(t.checkIn)}</span>`
        : `<span class="att-chip att-chip-out">ยังไม่เข้า</span>`;
      return `<div class="attendance-row">
        <button class="att-name" data-calendar="${esc(e.id)}" aria-label="เปิดปฏิทินการทำงานของ ${esc(e.name)}"><b>${esc(e.name)}${chip}</b><small>${esc(e.role||"พนักงาน")} · ${esc(e.id)}</small></button>
        <span class="att-total"><b>${fmtInt(a.complete)}</b><small>ครบ</small></span>
        <span class="att-review ${needsReview?"is-warning":""}"><b>${fmtInt(a.incomplete)}</b><small>ต้องตรวจ</small></span>
        <span class="att-state ${needsReview?"is-warning":""}"><i></i>${needsReview?"ต้องตรวจ":"ปกติ"}</span>
        <span class="att-clock-cell">
          <button class="att-clock in" data-checkin="${esc(e.id)}"${inDone?" disabled":""} title="ลงเวลาเข้างานให้ ${esc(e.name)}">เข้า</button>
          <button class="att-clock out" data-checkout="${esc(e.id)}"${(!inDone||outDone)?" disabled":""} title="ลงเวลาออกงานให้ ${esc(e.name)}">ออก</button>
        </span></div>`;
    }).join(""):`<div class="empty">ยังไม่มีรายชื่อพนักงานที่ใช้งานอยู่</div>`;
      const pendL=leaves.filter(r=>r.status==="pending"), pendT=times.filter(r=>r.status==="pending");
    setApprovalBadge(pendL.length+pendT.length);
    // Pending approvals scoped to the current month (for the "วันนี้" notification).
    const _ymNow=todayISO().slice(0,7), _inMonth=(d)=>String(d||"").slice(0,7)===_ymNow;
    const mLeave=pendL.filter(r=>_inMonth(r.startDate)).length;
    const mOt=pendT.filter(r=>r.requestType==="overtime"&&_inMonth(r.workDate)).length;
    const mEdit=pendT.filter(r=>r.requestType!=="overtime"&&_inMonth(r.workDate)).length;
    const mPend=mLeave+mOt+mEdit, _thMon=["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."][new Date().getMonth()];
    const totalNet = owner.totalNet!=null?owner.totalNet:(owner.totalGross||0);
    const payrollPeriod=owner.period||{};
    const payrollPeriodLabel=payrollPeriod.start?`${fmtDate(payrollPeriod.start)} – ${fmtDate(payrollPeriod.end)}`:"ยังไม่มีงวดที่กำลังตรวจ";
    const payrollIncomplete=(owner.incompleteDays||[]).length;
    const payrollEligible=Number(owner.paidCount||0);
    const payrollGross=Number(owner.totalGross||0);
    const payrollDed=Number(owner.totalAdvance||0)+Number(owner.totalSso||0)+Number(owner.totalWht||0)+Number(owner.totalOther||0);
    const latestPayrollPaid=String(data.latestPayrollStatus||"").toLowerCase()==="paid";
    const payrollActionLabel="ตรวจใบลงเวลา · ออกสลิป";
    const pendingList=[
      ...pendL.map(r=>({type:"ลา",name:empName(r.employeeId),detail:`${r.leaveType} · ${fmtDate(r.startDate)}`,nav:"approvals"})),
      ...pendT.map(r=>({type:r.requestType==="overtime"?"OT":"แก้เวลา",name:empName(r.employeeId),detail:`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)}`,nav:"approvals"})),
    ].slice(0,6);
    if(canOperations){
      // "วันนี้" v2: a team-at-a-glance donut, a clickable team grid that reopens
      // the per-person calendar, and the decisions queue. Deep per-person history
      // lives on เวลาทำงาน → รายคน; this stays a fast operational home.
      const reviewCount=attendanceD._loadError?Number(data.exceptions)||0:reviewRows.length;
      const team=dashboardTeam;
      const _todayISO=todayISO();
      const _approvedLeaveByEmployee=new Map((leaves||[])
        .filter(l=>l.status==="approved"&&l.employeeId&&(l.startDate||l.leaveDate)&&((l.startDate||l.leaveDate)<=_todayISO)&&((l.endDate||l.startDate||l.leaveDate)>=_todayISO))
        .map(l=>[l.employeeId,l]));
      const leaveApproved=(employeeId)=>_approvedLeaveByEmployee.get(employeeId)||null;
      const tstat=(e)=>{ const t=todayByEmp[e.id]; if(leaveApproved(e.id)) return "leave"; if(!t||!t.checkIn) return "out"; if(t.checkOut) return "done"; return dashLate(t)?"late":"in"; };
      let cOn=0,cLate=0,cDone=0,cLeave=0;
      team.forEach(e=>{ const s=tstat(e); if(s==="in") cOn++; else if(s==="late") cLate++; else if(s==="done") cDone++; else if(s==="leave") cLeave++; });
      const cOut=team.length-cOn-cLate-cDone-cLeave, tot=team.length||1;
      const pOn=Math.round(cOn/tot*100), pLate=Math.round(cLate/tot*100);
      const arrivalHours=[6,7,8,9,10,11,12];
      const arrivals=arrivalHours.map(hour=>team.filter(e=>{
        const v=todayByEmp[e.id]?.checkIn; return v&&Math.floor(pmHM(v)/60)===hour;
      }).length);
      const arrivalPeak=Math.max(1,...arrivals);
      const arrivalBars=arrivals.map((count,i)=>{
        const height=Math.max(4,Math.round(count/arrivalPeak*100));
        return `<span class="arrival-bar" style="--bar:${height}%">${count?`<em>${fmtInt(count)}</em>`:""}<i class="${count===arrivalPeak&&count?"is-peak":""}" style="height:${height}%"></i></span>`;
      }).join("");
      const arrivalLabels=arrivalHours.map(h=>`<span>${String(h).padStart(2,"0")}:00</span>`).join("");
      const SMETA={
        in:{soft:"#f2f7ea",ink:"#4e7d1e",ring:"#7cb037",label:"กำลังทำงาน"},
        late:{soft:"#fff1df",ink:"#c57410",ring:"#f0a11f",label:"เข้างานสาย"},
        done:{soft:"#ecf0f3",ink:"#4e7d1e",ring:"#5d8c16",label:"ออกงานแล้ว"},
        out:{soft:"#fdecee",ink:"#cd3531",ring:"#f45a51",label:"ยังไม่เข้างาน"},
        leave:{soft:"#e8eef1",ink:"#3f5b6b",ring:"#6f8a98",label:"ลางานอนุมัติ"}
      };
      const nowMin=(()=>{ const n=new Date(); return n.getHours()*60+n.getMinutes(); })();
      // Render one person row (used by the grouped team board below).
      const teamRow=(e)=>{
        const s=tstat(e), t=todayByEmp[e.id], m=SMETA[s], approvedLeave=leaveApproved(e.id);
        const checkIn=t&&t.checkIn?esc(t.checkIn):"—";
        const checkOut=t&&t.checkOut?esc(t.checkOut):"—";
        const canCheckIn=s==="out", canCheckOut=s==="in"||s==="late";
        const rowClass=s==="in"?"is-online":s==="late"?"is-late":s==="done"?"is-done":s==="leave"?"is-leave":"is-offline";
        return `<div class="team-row tc-${s} ${rowClass}" data-calendar="${esc(e.id)}" role="button" tabindex="0" title="ดูปฏิทินของ ${esc(e.name)}">
          <span class="pm-av" style="background:${m.soft};color:${m.ink}">${esc((e.name||e.id).trim().slice(0,2))}<i class="presence-dot"></i></span>
          <span><span class="tc-name">${esc(e.name)}</span><span class="tc-role">${esc(e.role||e.id)}</span></span>
          <span class="tc-time-flow" aria-label="เวลาเข้างาน ${checkIn} ออกงาน ${checkOut}">
            <span class="tc-clock-cell tc-clock-in"><i></i><b>${checkIn}</b></span><span class="tc-flow-line"></span><span class="tc-clock-cell tc-clock-out"><i></i><b>${checkOut}</b></span>
          </span>
          <span class="tc-pill"><i></i>${m.label}</span>
          ${s==="leave"?`<span class="tc-leave-note" aria-label="ลางานอนุมัติ">${esc(approvedLeave?.leaveType||"ลางาน")}</span>`:`<span class="tc-actions" aria-label="บันทึกเวลาแทน"><button type="button" class="btn ok sm" data-checkin="${esc(e.id)}" ${canCheckIn?"":"disabled"}>เข้างาน</button><button type="button" class="btn sub sm" data-checkout="${esc(e.id)}" ${canCheckOut?"":"disabled"}>ออกงาน</button></span>`}
        </div>`;
      };
      // Group the team board by presence so "ใครเข้าแล้ว / ยังไม่เข้า" is obvious
      // at a glance. Approved leave is isolated so it can never be clocked by mistake.
      const teamByStatus={out:[],leave:[],late:[],in:[],done:[]};
      team.forEach(e=>{ const s=tstat(e); (teamByStatus[s]||teamByStatus.out).push(e); });
      const byInTime=(a,b)=>pmHM(todayByEmp[a.id]&&todayByEmp[a.id].checkIn)-pmHM(todayByEmp[b.id]&&todayByEmp[b.id].checkIn);
      teamByStatus.leave.sort((a,b)=>String(a.name||a.id).localeCompare(String(b.name||b.id),"th")); teamByStatus.late.sort(byInTime); teamByStatus.in.sort(byInTime); teamByStatus.done.sort(byInTime);
      teamByStatus.out.sort((a,b)=>String(a.name||a.id).localeCompare(String(b.name||b.id),"th"));
      // Attendance donut + recent-activity feed (modern summary, ref-styled).
      const _leaveSet=new Set(_approvedLeaveByEmployee.keys());
      const _nLeave=cLeave;
      const _nPresent=cOn+cDone, _nLate=cLate, _nAbsent=cOut;
      const _present=cOn+cLate+cDone, _presentPct=Math.round(_present/tot*100);
      // A dashboard ring must never introduce an unlabelled colour.  Review is
      // an overlapping work queue, not a mutually exclusive attendance state,
      // so it remains a red alert in the legend and does not distort the ring.
      const _overviewLegend=[
        {tone:"ok",label:"เข้างานแล้ว",value:_present,color:"#4e7d1e"},
        {tone:"out",label:"ยังไม่เข้า",value:_nAbsent,color:"#d0d4d7"},
        ...( _nLeave?[{tone:"leave",label:"ลา",value:_nLeave,color:"#6f8a98"}]:[] ),
        {tone:"review",label:"ต้องตรวจ",value:reviewCount,color:"#d13934",alert:true}
      ];
      const _attendanceTotal=Math.max(1,_present+_nAbsent+_nLeave);
      const _segs=_overviewLegend.filter(item=>!item.alert).map(item=>[item.color,item.value]);
      let _acc=0; const _stops=_segs.filter(s=>s[1]>0).map(([c,v])=>{const a0=_acc/_attendanceTotal*360;_acc+=v;const a1=_acc/_attendanceTotal*360;return `${c} ${a0.toFixed(1)}deg ${a1.toFixed(1)}deg`;}).join(",")||"#e7e9eb 0deg 360deg";
      // Ring states (mutually exclusive slices) and the overlapping review alert
      // are presented as two distinct groups so no legend colour looks like a ring
      // slice that isn't there. Numbers only: the people are listed in the queue.
      const _ringLegend=_overviewLegend.filter(i=>!i.alert);
      const _alertLegend=_overviewLegend.filter(i=>i.alert&&i.value>0);
      const overviewLegendHtml=
        `<div class="oal-group oal-ring"><small class="oal-cap">สถานะในวงกลม</small>`
        +_ringLegend.map(item=>`<span class="${item.tone}"><i></i>${item.label} <b>${fmtInt(item.value)}</b></span>`).join("")
        +`</div>`
        +(_alertLegend.length
          ?`<div class="oal-group oal-alert"><small class="oal-cap">ต้องจัดการแยก (ไม่อยู่ในวง)</small>`
            +_alertLegend.map(item=>`<span class="${item.tone}"><i></i>${item.label} <b>${fmtInt(item.value)}</b></span>`).join("")
            +`</div>`
          :"");
      const _acts=[];
      team.forEach(e=>{ const t=todayByEmp[e.id]; if(!t)return; const late=dashLate(t);
        if(t.checkOut) _acts.push({time:t.checkOut,name:e.name,label:"ออกงาน",tone:"out"});
        if(t.checkIn) _acts.push({time:t.checkIn,name:e.name,label:late?"เข้างาน · สาย":"เข้างาน",tone:late?"late":"in"}); });
      team.filter(e=>_leaveSet.has(e.id)).forEach(e=>_acts.push({time:"",name:e.name,label:"ลางานวันนี้",tone:"leave"}));
      _acts.sort((a,b)=>pmHM(b.time||"00:00")-pmHM(a.time||"00:00"));
      const _actHtml=_acts.slice(0,6).map(a=>`<li class="act-row act-${a.tone}"><span class="act-time">${a.time?esc(a.time):"—"}</span><span class="act-dot"></span><span class="act-copy"><b>${esc(a.name)}</b><small>${a.label}</small></span></li>`).join("")||`<li class="act-empty">ยังไม่มีกิจกรรมวันนี้</li>`;
      const insightsHtml=`<div class="panel att-summary"><div class="head"><b>สรุปการเข้างานวันนี้</b></div><div class="body att-summary-body">
            <div class="att-donut" style="background:conic-gradient(${_stops})"><div class="att-hole"><b>${_presentPct}%</b><span>เข้างานแล้ว</span></div></div>
            <ul class="att-legend"><li><i style="background:#669d01"></i><span>เข้างาน</span><b>${fmtInt(_nPresent)}</b></li><li><i style="background:#f59e0b"></i><span>สาย</span><b>${fmtInt(_nLate)}</b></li><li><i style="background:#6f8a98"></i><span>ลา</span><b>${fmtInt(_nLeave)}</b></li><li><i style="background:#cfd5d8"></i><span>ยังไม่เข้า</span><b>${fmtInt(_nAbsent)}</b></li></ul>
          </div></div>
          <div class="panel act-panel"><div class="head"><b>กิจกรรมล่าสุด</b><span class="sub" style="margin-left:8px">เข้า–ออกงานวันนี้</span></div><div class="body flush"><ul class="act-list">${_actHtml}</ul></div></div>`;
      const teamGroupMeta=[
        {key:"out",label:"ยังไม่เข้างาน",tone:"out"},
        {key:"leave",label:"ลางานอนุมัติ",tone:"leave"},
        {key:"late",label:"เข้างานสาย",tone:"late"},
        {key:"in",label:"กำลังทำงาน",tone:"in"},
        {key:"done",label:"ออกงานแล้ว",tone:"done"}
      ];
      const teamHtml=team.length?teamGroupMeta.map(g=>{
        const people=teamByStatus[g.key]; if(!people.length) return "";
        return `<div class="team-group tg-${g.tone}"><div class="team-group-head"><span class="tg-dot"></span><b>${g.label}</b><em>${fmtInt(people.length)} คน</em></div>${people.map(teamRow).join("")}</div>`;
      }).join(""):`<div class="empty">ยังไม่มีพนักงานที่ใช้งานอยู่</div>`;
      // One queue, ordered by payroll risk.  A generic count made operators
      // hunt for the affected employee before they could act.
      const incompleteRows=reviewRows;
      const actionQueue=[];
      incompleteRows.forEach(d=>actionQueue.push({kind:"time",name:d.name||empName(d.employeeId)||d.employeeId,detail:`${fmtDate(d.date)} · ${d.checkIn&&!d.checkOut?"ลืมเช็กเอาต์ · ยังไม่ได้คิดเงินของวันนั้น":!d.checkIn?"ไม่มีเวลาเข้า · ยังไม่ได้คิดเงินของวันนั้น":"เวลาเข้าและออกใกล้กันผิดปกติ"}`,cta:"ตรวจเวลา",target:"owner",filter:"review",emp:d.employeeId,day:d.date,priority:0}));
      pendT.filter(r=>String(r.requestType||"").toLowerCase()==="overtime").forEach(r=>actionQueue.push({kind:"ot",name:empName(r.employeeId),detail:`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)} · รออนุมัติก่อนนำไปคำนวณเงินเดือน`,cta:"อนุมัติ OT",target:"dashboard-approvals",requestId:r.requestId,priority:1}));
      dashboardTeam.filter(e=>!e.nationalId||!e.phone).forEach(e=>actionQueue.push({kind:"profile",name:e.name||e.id,detail:`ข้อมูลเอกสารยังไม่ครบ · ${!e.nationalId?"ยังไม่มีเลขบัตรประชาชน":"ยังไม่มีเบอร์โทรศัพท์"}`,cta:"จัดการข้อมูล",target:"people",emp:e.id,priority:2}));
      pendL.forEach(r=>actionQueue.push({kind:"leave",name:empName(r.employeeId),detail:`${fmtDate(r.startDate||r.leaveDate||r.workDate)} · คำขอลารออนุมัติ`,cta:"พิจารณา",target:"dashboard-approvals",requestId:r.requestId,priority:2}));
      unpaidLocked.forEach(p=>actionQueue.push({kind:"payroll",name:`งวด ${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}`,detail:`ปิดมาแล้ว ${fmtInt(Math.floor((Date.now()-Date.parse(p.lockedAt))/86400000))} วัน · ยังไม่บันทึกว่าจ่ายเงิน`,cta:"บันทึกการจ่าย",target:"rounds",round:p,priority:1}));
      if(canFinance&&actionQueue.length===0&&payrollEligible>0) actionQueue.push({kind:"payroll",name:"งวดเงินเดือนปัจจุบัน",detail:`คำนวณได้ ${fmtInt(payrollEligible)} คน · พร้อมตรวจและออกสลิป`,cta:"ออกสลิป",target:"rounds",priority:3});
      actionQueue.sort((a,b)=>a.priority-b.priority);
      const goAttrs=item=>`data-action-target="${esc(item.target)}" data-owner-filter="${esc(item.filter||"")}" data-go-emp="${esc(item.emp||"")}" data-go-day="${esc(item.day||"")}"${item.round?` data-go-round="${esc(prRunKey(item.round))}"`:""}`;
      // The top strip answers the owner's first question: what needs attention
      // before it becomes a payroll or staffing issue?  It is intentionally a
      // compact summary of live data, not a second generic notification panel.
      const priorityAttention=[];
      // Late and on leave only. Missing times are listed person by person in
      // "งานที่ต้องจัดการ", so they are not repeated here.
      team.filter(e=>tstat(e)==="late").forEach(e=>{
        const t=todayByEmp[e.id]||{};
        priorityAttention.push({tone:"late",icon:"alert",priority:1,name:e.name||e.id,detail:`เข้างาน ${t.checkIn||"—"} · มาสาย`,impact:"ตรวจเหตุผลก่อนปิดวัน",cta:"ดูเวลา",target:"owner",filter:"",emp:e.id,day:todayAtt});
      });
      Array.from(_approvedLeaveByEmployee.entries()).forEach(([employeeId,leave])=>priorityAttention.push({
        tone:"leave", icon:"calendar", priority:2, name:empName(employeeId),
        detail:`${leave?.leaveType||"ลางาน"} · อนุมัติแล้ววันนี้`,
        impact:`กำลังคนลด ${fmtInt(_nLeave)} คน`, cta:"ดูพนักงาน", target:"people", filter:"", emp:employeeId
      }));
      priorityAttention.sort((a,b)=>a.priority-b.priority||String(a.name).localeCompare(String(b.name),"th"));
      const priorityAttentionHtml=priorityAttention.length
        ? `<div class="focused-attention-list">${priorityAttention.slice(0,3).map(item=>`<button type="button" class="focused-attention-row is-${item.tone}" ${goAttrs(item)}><span class="focused-attention-icon">${lineIcon(item.icon)}</span><span class="focused-attention-copy"><b>${esc(item.name)}</b><span>${esc(item.detail)}</span></span><span class="focused-attention-impact"><small>ผลกระทบ</small><b>${esc(item.impact)}</b></span><span class="focused-attention-cta">${esc(item.cta)} <i>›</i></span></button>`).join("")}</div>`
        : `<div class="focused-attention-empty"><span>${lineIcon("approve")}</span><b>วันนี้ไม่มีคนสายหรือลา</b><small>${incompleteRows.length?`เวลาไม่ครบ ${fmtInt(incompleteRows.length)} รายการ อยู่ในงานที่ต้องจัดการ`:"เวลาและกำลังคนอยู่ในสถานะปกติ"}</small></div>`;
      const priorityAttentionLabel=priorityAttention.length?`${fmtInt(priorityAttention.length)} เรื่องที่ควรดู`:"สถานะปกติ";
      const queueStyle={time:"red",ot:"amber",profile:"blue",leave:"blue",payroll:"green"};
      const queueGroups=[
        {key:"time",title:"ตรวจเวลา",icon:"clock",kinds:["time"]},
        {key:"profile",title:"ข้อมูลพนักงาน",icon:"profile",kinds:["profile"]},
        {key:"approval",title:"คำขอรออนุมัติ",icon:"approval",kinds:["ot","leave"]},
        {key:"payroll",title:"เงินเดือน",icon:"payroll",kinds:["payroll"]}
      ];
      const queueIcon={clock:lineIcon("clock"),profile:lineIcon("users"),approval:lineIcon("approve"),payroll:lineIcon("bill")};
      const workQueueHtml=(leaveD._loadError||timeD._loadError)?`<div class="empty">โหลดรายการงานไม่สำเร็จ</div>`
        :actionQueue.length?queueGroups.map(group=>{
          const items=actionQueue.filter(item=>group.kinds.includes(item.kind)).slice(0,4);
          if(!items.length) return "";
          return `<section class="wq-group wq-${group.key}"><div class="wq-group-head"><span class="wq-group-icon">${queueIcon[group.icon]}</span><b>${group.title}</b><em>${fmtInt(items.length)}</em></div><div class="wq-rows">${items.map((item,index)=>{const canApprove=(item.kind==="ot"||item.kind==="leave")&&item.requestId;return `<div class="wq-row${index===0&&item.priority===0?" is-priority":""}${canApprove?" wq-approve":""}" ${canApprove?"":`${goAttrs(item)} role="button" tabindex="0"`}><span class="wq-kind ${queueStyle[item.kind]||"grey"}">${item.kind==="time"?lineIcon("clock"):item.kind==="profile"?lineIcon("users"):item.kind==="ot"?"OT":item.kind==="leave"?"ลา":lineIcon("bill")}</span><div class="wq-copy"><b>${esc(item.name)}</b><span>${esc(item.detail)}</span></div>${index===0&&item.priority===0?'<span class="wq-urgent">เร่งด่วน</span>':""}${canApprove?`<span class="wq-approve-actions"><button class="btn ok sm" type="button" data-inbox-approve="${item.kind}:${esc(item.requestId)}">อนุมัติ</button><button class="btn danger sm" type="button" data-inbox-reject="${item.kind}:${esc(item.requestId)}">ปฏิเสธ</button></span>`:`<button class="btn sub sm aq-action" type="button" ${goAttrs(item)}>${esc(item.cta)}<i>›</i></button>`}</div>`}).join("")}</div></section>`;
        }).join("")
        :`<div class="empty">วันนี้ไม่มีรายการค้างตรวจ</div>`;
      const approvalSets={
        ot:pendT.filter(r=>r.requestType==="overtime").map(r=>({kind:"OT",name:empName(r.employeeId),detail:`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)}${r.reason?` · ${r.reason}`:""}`,requestId:r.requestId})),
        leave:pendL.map(r=>({kind:"การลา",name:empName(r.employeeId),detail:`${r.leaveType||"ลา"} · ${fmtDate(r.startDate)}${r.endDate&&r.endDate!==r.startDate?` – ${fmtDate(r.endDate)}`:""}`,requestId:r.requestId}))
      };
      const approvalTotal=approvalSets.ot.length+approvalSets.leave.length;
      const initialApprovalMode=approvalSets.ot.length?"ot":"leave";
      const approvalTabLabel={ot:"OT",leave:"การลา"};
      const dashboardApprovalHtml=`<section class="panel dashboard-approval-queue" id="dashboardApprovals" aria-label="รายการรออนุมัติ"><div class="head"><div class="wq-title"><b>รายการรออนุมัติ</b><span>${fmtInt(approvalTotal)} รายการ</span></div><div class="spacer"></div><button class="btn ok sm" type="button" id="dashAddOt">บันทึก OT</button></div><div class="body"><p class="daq-note">คำขอที่อนุมัติแล้วจึงจะนำไปคำนวณเงินเดือนได้</p><div class="daq-tabs" role="tablist">${Object.keys(approvalSets).map(mode=>`<button type="button" data-daq-mode="${mode}" class="${mode===initialApprovalMode?"active":""}">${approvalTabLabel[mode]} <b>${fmtInt(approvalSets[mode].length)}</b></button>`).join("")}</div>${Object.entries(approvalSets).map(([mode,items])=>`<div class="daq-list ${mode===initialApprovalMode?"active":""}" data-daq-list="${mode}">${items.length?items.map(item=>`<div class="daq-row"><span class="daq-kind ${mode}">${esc(item.kind)}</span><div class="daq-copy"><b>${esc(item.name)}</b><span>${esc(item.detail)}</span></div><div class="daq-actions">${mode==="advance"?`<button class="btn ok sm" data-daq-advance="${esc(item.advanceId)}">อนุมัติ</button><button class="btn danger sm" data-daq-advance-reject="${esc(item.advanceId)}">ปฏิเสธ</button>`:`<button class="btn ok sm" data-daq-approve="${mode}:${esc(item.requestId)}">อนุมัติ</button><button class="btn danger sm" data-daq-reject="${mode}:${esc(item.requestId)}">ปฏิเสธ</button>`}</div></div>`).join(""):`<div class="daq-empty">ไม่มีคำขอรออนุมัติ</div>`}</div>`).join("")}</div></section>`;
      // ---- Live staffing instrument: the dashboard's first reading, not a decorative chart. ----
      const ringTotal=team.length||1;
      const staffingStates=[
        {key:"on",label:"ตรงเวลา",value:cOn,icon:"approve"},
        {key:"late",label:"มาสาย",value:cLate,icon:"alert"},
        {key:"done",label:"ออกแล้ว",value:cDone,icon:"exit"},
        {key:"out",label:"ยังไม่เข้า",value:cOut,icon:"clock"}
      ];
      const staffingBar=staffingStates.map(state=>`<i class="is-${state.key}" style="width:${(state.value/ringTotal*100).toFixed(2)}%"></i>`).join("");
      const staffingRows=staffingStates.map(state=>`<div class="cc-staff-row ${state.key}"><span class="cc-staff-icon">${lineIcon(state.icon)}</span><span>${state.label}</span><b>${fmtInt(state.value)}</b></div>`).join("");
      const shiftEnd=dashSettings.shift_end||"18:00";
      const workdaysCount=String(dashSettings.workdays||"1,2,3,4,5").split(",").filter(x=>x!=="").length;
      const heroHeadline = team.length ? (cOut===0?"ทีมเข้างานครบทุกคนแล้ว":`เข้างานแล้ว ${fmtInt(cOn+cLate+cDone)} จาก ${fmtInt(team.length)} คน`) : "ยังไม่มีพนักงานที่ใช้งาน";
      const heroSub = [cLate?`เข้าสาย ${fmtInt(cLate)} คน`:"", cOut?`ยังไม่เข้า ${fmtInt(cOut)} คน`:"", reviewCount?`เวลาต้องตรวจ ${fmtInt(reviewCount)} รายการ`:""].filter(Boolean).join(" · ")||"สถานะทีมเป็นปกติทุกอย่าง";
      const commandAlertCount=Number(cOut||0)+Number(cLate||0)+reviewCount;
      const commandAlert=commandAlertCount
        ? `<button class="cc-command-alert" type="button" data-nav="owner"><span class="cc-command-alert-icon">!</span><span><b>มี ${fmtInt(commandAlertCount)} จุดที่ต้องติดตามวันนี้</b><small>${heroSub}</small></span><em>เปิดใบลงเวลา ›</em></button>`
        : `<div class="cc-command-alert calm"><span class="cc-command-alert-icon">✓</span><span><b>สถานะเวลาทำงานปกติ</b><small>ไม่มีเวลาเข้า–ออกหรือสถานะทีมที่ต้องตรวจเพิ่ม</small></span></div>`;
      const SVG={clock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',late:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01"/><path d="M10.3 4.3 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z"/></svg>',inbox:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h5l2 3h4l2-3h5"/><path d="M4 7h16v12H4z"/></svg>',search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',wallet:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12"/><circle cx="17" cy="13" r="1.3"/></svg>'};
      const queueBreakdown=[["time","เวลาไม่ครบ"],["ot","OT รออนุมัติ"],["leave","ลารออนุมัติ"],["profile","ข้อมูลไม่ครบ"],["payroll","เงินเดือน"]]
        .map(([k,l])=>[l,actionQueue.filter(x=>x.kind===k).length]).filter(x=>x[1]>0).map(x=>`${x[0]} ${fmtInt(x[1])}`).join(" · ")||"ไม่มีงานค้าง";
      node.innerHTML=`
        ${state.role==="owner"?'<section class="panel start-guide" id="startGuide" aria-label="เริ่มใช้งาน" hidden></section>':""}
        ${canFinance?'<section class="payday-alert" id="dashRounds" aria-label="รอบจ่ายที่ยังไม่เสร็จ" hidden></section>':""}
        <div class="cc dashboard-operations-canvas dash-bento">
          <section class="bento-hero" aria-label="สถานะวันนี้">
            <div class="bento-hero-top"><span class="cc-eyebrow"><i></i>${fmtDate(todayISO())} · <span id="ccClock" aria-label="เวลาปัจจุบัน">--:--</span> · กะงานวันนี้ ${esc(dashShiftStart)}–${esc(shiftEnd)} น. · ผ่อนผัน ${fmtInt(dashGrace)} นาที</span>
              <button class="btn dashboard-time-entry" data-act="clock">${SVG.clock} บันทึกเวลาแทน</button></div>
            <h2>${heroHeadline}</h2>
            <div class="bento-hero-bar" role="img" aria-label="สัดส่วนสถานะทีมวันนี้">${[["on",cOn],["late",cLate],["done",cDone],["leave",cLeave],["out",cOut]].map(([k,v])=>v?`<i class="is-${k}" style="flex:${v}"></i>`:"").join("")}</div>
            <div class="bento-hero-feed"><div class="bento-hero-feed-head"><b>เข้า–ออกล่าสุด</b><span>${_acts.length?fmtInt(_acts.length)+" รายการวันนี้":""}</span></div><ul>${_acts.length?_acts.slice(0,4).map(a=>`<li class="act-${a.tone}"><span>${a.time?esc(a.time):"—"}</span><i></i><b>${esc(a.name)}</b><small>${a.label}</small></li>`).join(""):`<li class="is-empty">ยังไม่มีใครลงเวลาวันนี้ · กะเริ่ม ${esc(dashShiftStart)} น.</li>`}</ul></div>
            <div class="bento-hero-stats">
              <span><small>ตรงเวลา</small><b>${fmtInt(cOn)}</b></span>
              <span><small>มาสาย</small><b>${fmtInt(cLate)}</b></span>
              <span><small>ลา</small><b>${fmtInt(cLeave)}</b></span>
              <span><small>ยังไม่เข้า</small><b>${fmtInt(cOut)}</b></span>
              <span><small>ออกแล้ว</small><b>${fmtInt(cDone)}</b></span>
            </div>
          </section>
          <section class="bento-card bento-ring" aria-label="สัดส่วนการเข้างาน"><b class="bento-title">ภาพรวมการลงเวลา</b>
            <div class="focused-attendance-donut" style="background:conic-gradient(${_stops})"><div><b>${_presentPct}%</b><span>เข้างานแล้ว</span></div></div>
            <div class="focused-attendance-legend">${overviewLegendHtml}</div>
          </section>
          <section class="bento-card bento-kpis" aria-label="ตัวเลขสำคัญ">
            <div class="bento-kpi is-plain"><small>งานค้าง</small><b>${fmtInt(actionQueue.length)}</b><span>${esc(queueBreakdown)}</span></div>
            ${canFinance?`<button type="button" class="bento-kpi" data-nav="advances"><small>เงินเบิกค้างคืน</small><b>${fmtBaht(advOwed)}</b><span>${fmtInt(advOwedPeople)} คน${advToPay.length?` · รอจ่าย ${fmtInt(advToPay.length)} รายการ`:""}</span></button>`:""}
          </section>
          <section class="panel team-register hr-team bento-team"><div class="head"><div><b>ทีมวันนี้</b><span class="sub" style="margin-left:8px">คลิกชื่อเพื่อดูประวัติ · ปุ่ม ⋯ เพื่อบันทึกเวลาหรือแก้ข้อมูล</span></div></div><div class="body"><div class="team-register-head"><span></span><span>พนักงาน</span><span>เข้างาน</span><span>ออกงาน</span><span>สถานะ</span><span>การทำงาน</span></div><div class="team-grid">${teamHtml}</div></div></section>
          <section class="panel cc-decide cc-work-queue-left bento-queue"><div class="head"><div class="wq-title"><b>งานที่ต้องจัดการ</b><span>${fmtInt(actionQueue.length)} รายการ</span></div><div class="spacer"></div><button class="btn ok sm" type="button" id="dashOt">${state.role==="owner"?"OT ▾":"บันทึก OT"}</button></div><div class="body flush work-queue">${workQueueHtml}</div></section>
          <aside class="panel focused-attention bento-alert" aria-label="เรื่องที่ต้องดูก่อน"><div class="focused-attention-head"><div><b>เรื่องผิดปกติวันนี้</b><span>สาย · ลา</span></div><em>${priorityAttentionLabel}</em></div>${priorityAttentionHtml}</aside>
          <section class="dash-cal-full bento-cal">
            ${canOperations?`<aside class="dashboard-calendar-rail" aria-label="ปฏิทินทีม">${dashboardTeamCalendarHtml(calendarMonth, team, calendarDays, String(dashSettings.workdays||"1,2,3,4,5"), leaves, holidayD.holidays||[], times)}</aside>`:""}
          </section>
        </div>`;
    } else {
      // Finance-only account: focused financial summary (unchanged layout).
      node.innerHTML=`
        <div class="dashboard-pulse"><div class="cards">
          <div class="card"><div class="label">ยอดสุทธิต้องจ่ายงวดนี้</div>
            ${owner._loadError?`<div class="value">—</div><div class="note bad">โหลดข้อมูลการเงินไม่สำเร็จ</div>`:`<div class="value">${fmtBaht(totalNet)}</div>
            <div class="note">รายได้ก่อนหัก ${fmtBaht(owner.totalGross||0)} · ${fmtInt(owner.paidCount||0)} คน</div>`}</div>
          <div class="card"><div class="label">เวลาค้างตรวจ</div>
            <div class="value">${fmtInt(payrollIncomplete)}</div>
            <div class="note ${payrollIncomplete?"bad":""}">${payrollIncomplete?"ตรวจให้ครบก่อนออกสลิป":"ไม่มีรายการค้าง"}</div></div>
        </div></div>
        <div style="display:grid;grid-template-columns:1fr;gap:18px;margin-top:18px" class="dash-grid"></div>
        <div class="panel dashboard-shortcuts"><div class="head"><b>งานอื่น</b></div>
          <div class="body toolbar">
            <button class="btn ghost" data-nav="rounds">เปิดรอบจ่าย</button>
            <div class="spacer"></div>
            <span class="sub">งวดล่าสุด: ${data.latestPayrollId?`<b>${esc(data.latestPayrollId)}</b> <span class="badge ${data.latestPayrollStatus==="locked"?"blue":"grey"}">${esc(data.latestPayrollStatus||"—")}</span>`:"ยังไม่มีงวดที่ออกสลิป"}</span>
          </div>
        </div>`;
      const financialGrid=node.querySelector(".dash-grid");
      if(financialGrid) financialGrid.innerHTML=`<div class="panel" style="margin:0;grid-column:1/-1"><div class="head"><b>สรุปงวดเงินเดือนปัจจุบัน</b><span class="sub" style="margin-left:8px">${owner.period?`${fmtDate(owner.period.start)} – ${fmtDate(owner.period.end)}`:"กำลังโหลดงวดปัจจุบัน"}</span><div class="spacer"></div><button class="btn sub sm" data-nav="rounds">เปิดรอบจ่าย</button></div><div class="body"><div class="dash-main-grid"><div class="finance-box"><span>ยอดก่อนหัก</span><b class="f-value">${owner._loadError?"—":fmtBaht(owner.totalGross)}</b><small>พนักงาน ${owner._loadError?"—":fmtInt(owner.paidCount||0)} คน</small></div><div class="finance-box"><span>รายการหักทั้งหมด</span><b class="f-value">${owner._loadError?"—":fmtBaht(Number(owner.totalAdvance||0)+Number(owner.totalSso||0)+Number(owner.totalOther||0))}</b><small>ล่วงหน้า · SSO · หักอื่น</small></div><div class="finance-box"><span>ยอดสุทธิตามใบลงเวลา</span><b class="f-value">${owner._loadError?"—":fmtBaht(totalNet)}</b><small>${owner._loadError?"โหลดข้อมูลการเงินไม่สำเร็จ":"ตรวจใบลงเวลาก่อนออกสลิป"}</small></div><div class="finance-box"><span>เวลาค้างตรวจ</span><b class="f-value">${owner._loadError?"—":fmtInt(payrollIncomplete)}</b><small>${payrollIncomplete?"ตรวจให้ครบก่อนออกสลิป":"ไม่มีรายการค้าง"}</small></div></div></div></div>`;
      const hero=el(`<section class="ops-hero"><div><div class="hero-kicker"><i class="live"></i> การเงิน · ${fmtDate(todayISO())}</div><h2>${payrollIncomplete?"มีรายการเวลาที่ต้องตรวจก่อนออกสลิป":"ภาพรวมเงินเดือนพร้อมตรวจสอบ"}</h2><p>ดูยอดค่าแรง ตรวจใบลงเวลาและออกสลิปเงินเดือนได้จากหน้าเดียว</p><div class="hero-actions"><button class="btn" data-nav="rounds">เปิดรอบจ่าย</button></div></div><div class="hero-attendance"><div class="ring-in" style="width:46px;height:46px">฿</div><div><b>ยอดสุทธิงวดนี้</b><span>${owner._loadError?"โหลดข้อมูลไม่สำเร็จ":fmtBaht(totalNet)}</span></div></div></section>`);
      const priority=el(`<section class="action-grid" aria-label="งานสำคัญ"><button class="action-card ${payrollIncomplete?"warn":""}" data-nav="rounds"><span class="a-icon">฿</span><span><b>${payrollIncomplete?`ตรวจเวลา ${fmtInt(payrollIncomplete)} รายการ`:`ตรวจและออกสลิป ${fmtInt(payrollEligible)} คน`}</b><span>${payrollIncomplete?"ตรวจใบลงเวลาให้ครบก่อนออกสลิป":"เออกสลิปเงินเดือนเพื่อดูยอดและออกสลิป"}</span></span></button></section>`);
      node.prepend(hero); hero.after(priority);
    }
    if(canFinance){
      const bonusPanel=el('<section class="panel bonus-panel"><div class="empty">กำลังตรวจเบี้ยขยัน…</div></section>');
      const cal=node.querySelector(".dash-cal-full");
      if(cal) cal.before(bonusPanel); else node.append(bonusPanel);
      void loadBonusPanel(bonusPanel);
    }
    node.querySelectorAll("[data-nav]").forEach(b=>b.onclick=()=>go(b.dataset.nav));
    if(canFinance) prDashFill();
    void fillStartGuide($("#startGuide"),{settings:setD,payrolls:payrollList,punched:attendanceDays.length+calendarDays.length>0,failed:!!(setD._loadError||payrollList._loadError||attendanceD._loadError||calendarD._loadError)});
    node.querySelectorAll("[data-action-target]").forEach(b=>b.onclick=(ev)=>{
      ev.stopPropagation();
      if(b.dataset.actionTarget==="dashboard-approvals"){
        const queue=node.querySelector("#dashboardApprovals");
        if(queue) queue.scrollIntoView({behavior:"smooth",block:"center"});
        return;
      }
      if(b.dataset.ownerFilter) ownerState.filter=b.dataset.ownerFilter;
      const who=b.dataset.goEmp||"";
      if(who&&b.dataset.actionTarget==="owner") return openTimesheetDay(who,b.dataset.goDay);
      if(who&&b.dataset.actionTarget==="people"){ _peopleSel=who; _peopleProfileFilter="all"; }
      if(b.dataset.goRound) _prSel=b.dataset.goRound;
      go(b.dataset.actionTarget);
    });
    node.querySelectorAll(".wq-row[data-action-target]").forEach(row=>row.onkeydown=(ev)=>{
      if(ev.key!=="Enter"&&ev.key!==" ") return;
      ev.preventDefault();
      if(row.dataset.ownerFilter) ownerState.filter=row.dataset.ownerFilter;
      go(row.dataset.actionTarget);
    });
    // Action Inbox: approve/reject OT and leave requests inline from the work queue.
    node.querySelectorAll("[data-inbox-approve]").forEach(b=>b.onclick=(ev)=>{ ev.stopPropagation(); const [mode,id]=b.dataset.inboxApprove.split(":"); if(mode==="ot") reviewTime(b,id,"approved"); else reviewLeave(b,id,"approved"); });
    node.querySelectorAll("[data-inbox-reject]").forEach(b=>b.onclick=(ev)=>{ ev.stopPropagation(); const [mode,id]=b.dataset.inboxReject.split(":"); if(mode==="ot") reviewTime(b,id,"rejected"); else reviewLeave(b,id,"rejected"); });
    const dashApproval=node.querySelector("#dashboardApprovals");
    if(dashApproval){
      dashApproval.querySelectorAll("[data-daq-mode]").forEach(tab=>tab.onclick=()=>{
        const mode=tab.dataset.daqMode;
        dashApproval.querySelectorAll("[data-daq-mode]").forEach(x=>x.classList.toggle("active",x===tab));
        dashApproval.querySelectorAll("[data-daq-list]").forEach(x=>x.classList.toggle("active",x.dataset.daqList===mode));
      });
      dashApproval.querySelectorAll("[data-daq-approve]").forEach(button=>button.onclick=()=>{
        const [mode,id]=button.dataset.daqApprove.split(":");
        if(mode==="ot") reviewTime(button,id,"approved"); else reviewLeave(button,id,"approved");
      });
      dashApproval.querySelectorAll("[data-daq-reject]").forEach(button=>button.onclick=()=>{
        const [mode,id]=button.dataset.daqReject.split(":");
        if(mode==="ot") reviewTime(button,id,"rejected"); else reviewLeave(button,id,"rejected");
      });
      dashApproval.querySelectorAll("[data-daq-advance]").forEach(button=>button.onclick=()=>decideAdvance(button.dataset.daqAdvance,"approved"));
      dashApproval.querySelectorAll("[data-daq-advance-reject]").forEach(button=>button.onclick=()=>decideAdvance(button.dataset.daqAdvanceReject,"rejected"));
      const addOt=dashApproval.querySelector("#dashAddOt"); if(addOt) addOt.onclick=()=>addOvertimeDialog();
      attachButtonMenu(dashApproval,".daq-row",row=>{
        const ap=row.querySelector("[data-daq-approve]")?.dataset.daqApprove, adv=row.querySelector("[data-daq-advance]")?.dataset.daqAdvance;
        const reload=()=>softReload();
        if(adv) return recordMenu("advance",adv,reload);
        if(ap){ const [mode,id]=ap.split(":"); return recordMenu(mode==="ot"?"ot":"leave",id,reload); }
        return [];
      });
    }
    node.querySelectorAll("[data-daq-focus]").forEach(button=>button.onclick=()=>node.querySelector("#dashboardApprovals")?.scrollIntoView({behavior:"smooth",block:"center"}));
    node.querySelectorAll("[data-calendar]").forEach(b=>{ b.onclick=()=>openAttendanceCalendar(b.dataset.calendar, attendanceDays, attendanceD, owner); b.onkeydown=e=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); openAttendanceCalendar(b.dataset.calendar, attendanceDays, attendanceD, owner); } }; });
    node.querySelectorAll('[data-checkin]').forEach(b=>b.onclick=e=>{ e.stopPropagation(); quickClock(b.dataset.checkin,"check_in",b); });
    node.querySelectorAll('[data-checkout]').forEach(b=>b.onclick=e=>{ e.stopPropagation(); quickClock(b.dataset.checkout,"check_out",b); });
    // Right-click a person on the team board to edit their data directly.
    node.querySelectorAll(".team-row[data-calendar]").forEach(row=>{
      const id=row.dataset.calendar; const emp=state.empById[id];
      attachRowMenu(row, [
        {label:"บันทึก/แก้ไขเวลาวันนี้", fn:()=>attendanceCorrectionDialog(id)},
        {label:"ลงเวลาเข้า", fn:()=>quickClock(id,"check_in")},
        {label:"ลงเวลาออก", fn:()=>quickClock(id,"check_out")},
        {label:"เปิดปฏิทินการทำงาน", fn:()=>openAttendanceCalendar(id, attendanceDays, attendanceD, owner)},
        ...(emp?[{label:"แก้ไขข้อมูลพนักงาน", fn:()=>employeeDialog(emp)}]:[]),
      ], {button:true, into:".tc-actions"});
    });
    node.querySelectorAll('[data-act="clock"]').forEach(b=>b.onclick=()=>adminAttendanceDialog());
    node.querySelectorAll('[data-act="emp"]').forEach(b=>b.onclick=()=>employeeDialog(null));
    node.querySelectorAll("[data-team-cal-nav]").forEach(b=>b.onclick=()=>{
      const base=_dashCalendarMonth||new Date();
      const offset=b.dataset.teamCalNav==="prev"?-1:1;
      _dashCalendarMonth=new Date(base.getFullYear(),base.getMonth()+offset,1);
      renderDashboard();
    });
    {
      const cal=node.querySelector(".dashboard-team-calendar");
      const setView=v=>{ if(!cal) return; cal.dataset.view=v; cal.querySelectorAll("[data-team-cal-view]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.teamCalView===v))); try{ LS.setItem("bvn_team_cal_view",v); }catch(_){ /* storage optional */ } };
      let saved="month"; try{ saved=LS.getItem("bvn_team_cal_view")||"month"; }catch(_){ /* default */ }
      setView(saved==="matrix"?"matrix":"month");
      node.querySelectorAll("[data-team-cal-view]").forEach(b=>b.onclick=()=>setView(b.dataset.teamCalView));
    }
    const dashboardHolidayByDate=Object.fromEntries((holidayD.holidays||[]).filter(h=>h.date).map(h=>[h.date,h]));
    const otMenu=node.querySelector("#dashOt");
    if(otMenu){
      const one=()=>addOvertimeDialog();
      if(state.role==="owner") bindMenuButton(otMenu,()=>[
        {label:"บันทึก OT ให้พนักงาน 1 คน",fn:one},
        {label:"เปิด OT หลายวัน / หลายคน",fn:()=>planTeamOt(node,dashboardHolidayByDate,dashSettings.workdays)},
      ]);
      else otMenu.onclick=one;
    }
    node.querySelectorAll("[data-team-day]").forEach(b=>{
      b.onclick=()=>openTeamDayDialog(b.dataset.teamDay, dashboardHolidayByDate[b.dataset.teamDay], isCompanyDayOff(b.dataset.teamDay, dashSettings.workdays));
      b.oncontextmenu=e=>openTeamHolidayOtMenu(e, b.dataset.teamDay, dashboardHolidayByDate[b.dataset.teamDay], isCompanyDayOff(b.dataset.teamDay, dashSettings.workdays));
    });
    if(canOperations && node.querySelector("#peopleReadiness")) renderPeoplePulse(dashboardTeam, dashLate, dashSettings.workdays);
    // Live wall clock in the command-center header (premium touch; cheap).
    const _ccTick=()=>{ const c=document.querySelector("#ccClock"); if(!c) return; const n=new Date(); c.textContent=String(n.getHours()).padStart(2,"0")+":"+String(n.getMinutes()).padStart(2,"0"); };
    if(window._ccClockTimer) clearInterval(window._ccClockTimer);
    if(node.querySelector("#ccClock")){ _ccTick(); window._ccClockTimer=setInterval(_ccTick,20000); }
    if(canOperations && node.querySelector("#siteRows")){
      $("#siteAddBtn").onclick=()=>siteDialog(null);
      loadSites();
    }
  }catch(err){ dashboardFallback(node, err); }
}
function dashboardFallback(node, err){
  node.innerHTML=`<section class="panel dashboard-recovery" aria-live="polite">
    <div class="head"><b>ภาพรวมวันนี้ยังโหลดไม่เสร็จ</b><span class="badge amber">ต้องตรวจ</span></div>
    <div class="body">
      <p class="sub" style="margin:0 0 16px">${esc(err.message||"ไม่สามารถโหลดข้อมูลสรุปได้")}</p>
      <p style="margin:0 0 18px">คุณยังทำงานหลักต่อได้โดยไม่ต้องรอหน้าหลัก</p>
      <div class="toolbar"><button class="btn" data-retry-dashboard>ลองโหลดภาพรวมอีกครั้ง</button><button class="btn ghost" data-nav="owner">ตรวจและลงเวลา</button><button class="btn ghost" data-nav="payroll">เปิดเงินเดือน</button></div>
    </div>
  </section>`;
  node.querySelector("[data-retry-dashboard]").onclick=()=>renderDashboard();
  node.querySelectorAll("[data-nav]").forEach(b=>b.onclick=()=>go(b.dataset.nav));
}
async function openTeamDayDialog(date, holiday=null, saturdayOff=false){
  const body=el(`<div><div class="sub" style="margin-bottom:14px">${fmtDate(date)} · เลือกพนักงานเพื่อเปิดปฏิทินและตรวจรายละเอียดเวลา</div><div id="teamDayRows"><div class="empty">กำลังโหลดข้อมูลทีม…</div></div></div>`);
  const manual=el(`<button class="btn">บันทึกเวลาแทน</button>`); manual.onclick=()=>adminAttendanceDialog();
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  const canOpenOt=state.role==="owner";
  const openOt=canOpenOt?el(`<button class="btn ok" id="teamDayOpenOt">เปิด OT</button>`):null;
  if(openOt) openOt.onclick=()=>{ closeModal(); openTeamHolidayOtMenu(null, date, holiday, saturdayOff); };
  openModal(`สถานะทีม · ${fmtDate(date)}`,body,[...(openOt?[openOt]:[]),manual,close]);
  try{
    const [response,rules]=await Promise.all([api("admin_attendance_days",{startDate:date,endDate:date}),workRules()]);
    const byEmployee={}; (response.days||[]).forEach(day=>{ byEmployee[day.employeeId]=day; });
    const active=(state.employees||[]).filter(emp=>String(emp.status||"").toLowerCase()==="active");
    const completeCount=active.filter(emp=>{const r=byEmployee[emp.id]; return !!(r?.checkIn&&r?.checkOut);}).length;
    const workingCount=active.filter(emp=>{const r=byEmployee[emp.id]; return !!r?.checkIn&&!r?.checkOut;}).length;
    const missingCount=Math.max(0,active.length-completeCount-workingCount);
    const html=active.length?`<div class="team-day-summary"><span><b>${fmtInt(active.length)}</b> พนักงานทั้งหมด</span><span class="is-complete"><b>${fmtInt(completeCount)}</b> ครบ</span><span class="is-working"><b>${fmtInt(workingCount)}</b> กำลังทำงาน</span><span class="is-missing"><b>${fmtInt(missingCount)}</b> ยังไม่มีบันทึก</span></div><div class="team-day-audit-table"><table><thead><tr><th>พนักงาน</th><th class="num">เข้า</th><th class="num">ออก</th><th class="num">เวลาทำงาน</th><th>สถานะ</th><th data-nosort></th></tr></thead><tbody>${active.map(emp=>{
      const row=byEmployee[emp.id], complete=!!(row?.checkIn&&row?.checkOut), started=!!row?.checkIn;
      const status=complete?"ครบแล้ว":started?"กำลังทำงาน":"ยังไม่มีบันทึก";
      const tone=complete?"ok":started?"working":"amber";
      return `<tr class="team-day-row is-${tone}" data-team-employee="${esc(emp.id)}" tabindex="0" role="button" aria-label="ดูรายละเอียด ${esc(emp.name)}"><td><span class="pm-av">${esc((emp.name||emp.id).trim().slice(0,2))}</span><span class="team-day-name"><b>${esc(emp.name)}</b><small>${esc(emp.employeeId||emp.id)}</small></span></td><td class="num">${esc(row?.checkIn||"—")}</td><td class="num">${esc(row?.checkOut||"—")}</td><td class="num">${row?.workedMinutes?fmtHours(netWork(row.workedMinutes,rules)):"—"}</td><td><span class="badge ${tone==="amber"?"amber":""}">${status}</span></td><td class="team-day-open">ดู ›</td></tr>`;
    }).join("")}</tbody></table></div>`:`<div class="empty">ยังไม่มีพนักงานที่ใช้งานอยู่</div>`;
    const host=body.querySelector("#teamDayRows"); if(host) host.innerHTML=html;
    body.querySelectorAll("[data-team-employee]").forEach(row=>{row.onclick=()=>openAttendanceCalendar(row.dataset.teamEmployee);row.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openAttendanceCalendar(row.dataset.teamEmployee);}};});
    if(date!==todayISO()){ manual.disabled=true; manual.title="ลงเวลาแทนได้เฉพาะเวลาปัจจุบัน"; }
  }catch(err){ const host=body.querySelector("#teamDayRows"); if(host) host.innerHTML=`<div class="empty">${esc(err.message||"โหลดข้อมูลทีมไม่สำเร็จ")}</div>`; }
}
// Per-person attendance pulse for the dashboard: a mini donut (on-time vs late)
// + counts for the current month. Clicking opens that person's calendar.
async function renderPeoplePulse(team, isLate, workdays){
  const box=document.getElementById("peoplePulse"), readiness=document.getElementById("peopleReadiness");
  if(!box&&!readiness) return;
  try{
    const now=new Date(), start=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-01`, end=todayISO();
    const [attD, holD]=await Promise.all([
      api("admin_attendance_days",{startDate:start,endDate:end}),
      api("admin_list_holidays").catch(()=>({holidays:[]})),
    ]);
    const by={}; (attD.days||[]).forEach(r=>{ if(!r.checkIn) return; const x=by[r.employeeId]||{present:0,late:0}; x.present++; if(isLate(r)) x.late++; by[r.employeeId]=x; });
    // Expected workdays elapsed this month (per the schedule, excluding holidays) → used for "ขาด".
    const wd=String(workdays||"1,2,3,4,5").split(",").map(x=>x.trim()).filter(x=>x!=="");
    const holSet=new Set((holD.holidays||[]).map(h=>h.date));
    let expected=0;
    for(let dt=new Date(now.getFullYear(),now.getMonth(),1); dt<=now; dt.setDate(dt.getDate()+1)){
      const iso=`${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;
      if(wd.includes(String(dt.getDay())) && !holSet.has(iso)) expected++;
    }
    const people=(team||[]).filter(e=>String(e.status||"").toLowerCase()==="active");
    if(!people.length){ box.innerHTML=`<div class="empty">ยังไม่มีพนักงานที่ใช้งานอยู่</div>`; return; }
    const stats=people.map(e=>{ const s=by[e.id]||{present:0,late:0}; const onTime=Math.max(0,s.present-s.late), late=s.late, absent=Math.max(0,expected-s.present); return {e,present:s.present,onTime,late,absent}; });
    const agg=(k)=>stats.reduce((a,x)=>a+x[k],0);
    const tPresent=agg("present"), tOn=agg("onTime"), tLate=agg("late"), tAbs=agg("absent");
    const monthLabel=`${CAL_TH_MON[now.getMonth()]} ${now.getFullYear()+543}`;
    const teamRate=tPresent?Math.round(tOn/tPresent*100):0;
    const sumTot=(tOn+tLate+tAbs)||1;
    const barOn=Math.round(tOn/sumTot*100), barLate=Math.round(tLate/sumTot*100), barAbs=Math.max(0,100-barOn-barLate);
    const rank=stats.map(s=>({...s,rate:s.present?Math.round(s.onTime/s.present*100):0})).sort((a,b)=>b.absent-a.absent||b.late-a.late||a.rate-b.rate||String(a.e.name).localeCompare(String(b.e.name)));
    const actionable=rank.filter(x=>x.absent>0||x.late>0);
    const shown=rank.slice(0,5);
    if(box){
      box.className="team-readiness-ranking";
      box.innerHTML=`<div class="tr-overview"><span>สรุปเดือน ${monthLabel}</span><small>${fmtInt(people.length)} คน · ผ่านวันทำงาน ${fmtInt(expected)} วัน</small></div><div class="tr-list">${shown.map((item,index)=>`<button class="tr-row ${item.absent>0?"risk":item.late>0?"watch":""}" data-calendar="${esc(item.e.id)}" aria-label="เปิดเวลาทำงาน ${esc(item.e.name)}"><span class="tr-rank">${index+1}</span><span class="tr-score ${item.rate>=90?"good":item.rate>=70?"warn":"bad"}">${item.rate}%</span><span class="tr-copy"><b>${esc(item.e.name)}</b><small><i class="on">มา ${fmtInt(item.onTime)}</i> · <i class="late">สาย ${fmtInt(item.late)}</i> · <i class="absent">ขาด ${fmtInt(item.absent)}</i></small></span><span class="tr-go">›</span></button>`).join("")}</div><button class="tr-all" type="button" data-nav="owner">ดูใบลงเวลาทั้งหมด (${fmtInt(people.length)} คน) <i>›</i></button>`;
    }
    if(readiness){
      const ready=Math.max(0,people.length-actionable.length), readinessRate=people.length?Math.round(ready/people.length*100):0;
      const next=actionable[0];
      readiness.innerHTML=`<div class="pr-top"><div class="pr-gauge" style="--ready:${readinessRate}"><b>${readinessRate}%</b><span>พร้อมจ่าย</span></div><div class="pr-states"><span class="ready"><i></i><em>พร้อม</em><b>${fmtInt(ready)}</b></span><span class="review"><i></i><em>ต้องตรวจ</em><b>${fmtInt(actionable.length)}</b></span><span class="hold"><i></i><em>ต้องติดตาม</em><b>${fmtInt(rank.filter(x=>x.absent>0).length)}</b></span></div></div><div class="pr-next ${next?"":"is-clear"}">${next?`<span class="pr-next-icon">!</span><div><b>ดำเนินการถัดไป</b><small>ตรวจเวลา ${esc(next.e.name)} · สาย ${fmtInt(next.late)} · ขาด ${fmtInt(next.absent)}</small></div><button class="btn sub sm" type="button" data-calendar="${esc(next.e.id)}">ตรวจ</button>`:`<span class="pr-next-icon">✓</span><div><b>ไม่มีรายการต้องติดตาม</b><small>ใบลงเวลาของทีมพร้อมตรวจต่อในหน้ารอบจ่าย</small></div>`}</div>`;
    }
    box?.querySelectorAll("[data-calendar]").forEach(b=>b.onclick=()=>openAttendanceCalendar(b.dataset.calendar));
    readiness?.querySelectorAll("[data-calendar]").forEach(b=>b.onclick=()=>openAttendanceCalendar(b.dataset.calendar));
    box?.querySelectorAll("[data-nav]").forEach(b=>b.onclick=()=>go(b.dataset.nav));
  }catch(_){ if(box) box.innerHTML=`<div class="empty">โหลดภาพรวมรายคนไม่สำเร็จ</div>`; if(readiness) readiness.innerHTML=`<div class="empty">ประเมินความพร้อมเงินเดือนไม่สำเร็จ</div>`; }
}
function bar(label,val,total,color){
  const pct=total?Math.round(val/total*100):0;
  return `<div style="margin-bottom:14px"><div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:5px"><span>${esc(label)}</span><b>${fmtInt(val)}</b></div>
    <div class="track"><div class="fill" style="width:${pct}%;background:${color}"></div></div></div>`;
}

// Per-person attendance calendar modal: shows a full month (in–out + hours per
// day) and lets the admin page to other months — fetches that month on demand.
let _calEmp=null, _calMonth=null;
const CAL_TH_MON=["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
// The server sends the plain span from check-in to check-out. Pay leaves the
// break out, so every place that shows worked time goes through netWork.
const breakMin=s=>Number(s?.lunch_break_min)||60;
const netWork=(minutes,s)=>Math.max(0,(Number(minutes)||0)-breakMin(s));
const hourMin=n=>{ const h=Math.floor(n/60), m=Math.round(n%60); return [h?h+" ชม.":"",m||!h?m+" นาที":""].filter(Boolean).join(" "); };
const workRules=()=>api("admin_get_settings").then(d=>d.settings||{}).catch(()=>api("admin_get_ot_policy").then(d=>d.policy||{}));
// What one recorded day says next to that person's own shift.
function calDay(rec,s,id,today){
  const shift=empShift(s,id,rec.date), start=pmHM(shift.shift_start||"09:00"), end=pmHM(shift.shift_end||"18:00"), tags=[];
  if(!rec.checkOut) return rec.date===today&&rec.checkIn?{net:0,working:true,tags}:{net:0,check:true,tags:["ไม่มีเวลาออก"]};
  if(!rec.checkIn) return {net:0,check:true,tags:["ไม่มีเวลาเข้า"]};
  if(rec.status!=="complete") return {net:0,check:true,tags:["เวลาสั้นผิดปกติ"]};
  const net=netWork(rec.workedMinutes,s), inAt=pmHM(rec.checkIn), outAt=pmHM(rec.checkOut), late=inAt>empLateMin(s,id,rec.date);
  const full=shift===s?(Number(s.ot_threshold_hours)||8)*60:Math.max(0,end-start-breakMin(s));
  if(late) tags.push("สาย "+hourMin(inAt-start));
  if(outAt<end) tags.push("ออกก่อน "+hourMin(end-outAt));
  if(net-full>=30) tags.push("เกิน "+hourMin(net-full));
  return {net,late,tags,full:!late&&outAt>=end};
}
// The OT ticks one calendar day offers, by the same limits as the timesheet:
// approve what the clock times support, take an approval back, or give OT for
// time past the shift that nobody asked for (also after an earlier refusal).
function calOtActs(m,c,over){
  const live=c.otReqs.filter(r=>r.status!=="rejected");
  if(live.length) return live.map(r=>r.status==="approved"?{req:r,on:true,give:otRoundMin(r.requestedMinutes,m.settings.ot_rounding||"hour")}:{req:r,give:otGive(m,r)});
  const give=over&&!c.noPay?otRoundMin(pmHM(c.d.checkOut)-pmHM(empShift(m.settings,m.e.id,c.iso).shift_end||"17:00"),m.settings.ot_rounding||"hour"):0;
  return give?[{add:true,refused:c.otReqs.length>0,give}]:[];
}
// Ticked = this person gets the OT. Until then the words say why it is there.
function calOtLabel(a,on){
  const h=hourMin(a.give), asked=Number(a.req?.requestedMinutes)||0;
  if(a.on||on) return "OT "+(a.give?h:"ไม่ครบชั่วโมง");
  if(a.add) return a.refused?"ไม่ให้ OT":"เกิน "+h;
  return !a.give?"ขอ "+hourMin(asked):"ขอ OT "+h;
}
// One day's OT in the calendar, counted the way payroll counts it.
function calOt(list,s){
  const sum=st=>otRoundMin(list.filter(r=>r.status===st).reduce((t,r)=>t+Number(r.requestedMinutes||0),0),s.ot_rounding||"hour");
  const has=st=>list.some(r=>r.status===st), txt=m=>m?hourMin(m):"ไม่ครบชั่วโมง", out=[];
  if(has("approved")) out.push(["is-ot","OT "+txt(sum("approved"))]);
  if(has("pending")) out.push(["","รอ OT "+txt(sum("pending"))]);
  if(!out.length&&has("rejected")) out.push(["is-no","ไม่ให้ OT"]);
  return {tags:out,approved:sum("approved")};
}
// OT floor per hour, the same default as the server (missing = 100, 0 = none).
const otFloor=s=>String(s?.ot_min_hourly??"").trim()===""?100:Number(s.ot_min_hourly)||0;
// Tick for social security, with a line that says when the shop rule is off.
function ssoTick(id,on){
  const box=el(`<div class="sso-tick"><label class="check"><input type="checkbox" id="${id}" ${on?"checked":""}> <span>อยู่ในประกันสังคม หัก <b>5</b>% ของค่าจ้าง</span></label><small class="sub"></small></div>`);
  api("admin_get_ot_policy").then(d=>{ const s=d.policy||{}; if(s.sso_rate) box.querySelector("b").textContent=s.sso_rate;
    if(s.sso_enabled&&s.sso_enabled!=="true") box.querySelector("small").textContent="ตอนนี้ร้านปิดหักประกันสังคมอยู่ เปิดได้ที่หน้าตั้งค่า"; }).catch(()=>{});
  return box;
}
let _calSeq=0, _calDirty=0;
// OT ticks are saved with a button, so leaving with unsaved ones asks first.
function calLeave(){
  if(_calDirty&&!confirm(`ติ๊ก OT ไว้ ${_calDirty} วัน ยังไม่ได้บันทึก\nออกโดยไม่บันทึกใช่ไหม`)) return false;
  _calDirty=0; return true;
}
function openAttendanceCalendar(employeeId,month){
  _calEmp=employeeId; _calMonth=month instanceof Date?month:new Date();
  const emp=state.empById[employeeId]||{id:employeeId,name:employeeId,role:""};
  const body=el(`<div class="wt">
    <header class="wt-head"><div><h3>${esc(emp.name)}</h3><p>${esc(emp.id)}${emp.role?` · ${esc(emp.role)}`:""}</p></div>
      <div class="wt-month"><button class="btn sub" id="calPrev" type="button" aria-label="เดือนก่อน">‹</button><b id="calLabel" aria-live="polite">—</b><button class="btn sub" id="calNext" type="button" aria-label="เดือนถัดไป">›</button></div></header>
    <div class="wt-line"><p class="wt-rule" id="calRule"></p><div id="calToday" class="wt-today"></div></div>
    <div id="calBody"><div class="empty">กำลังโหลด…</div></div>
  </div>`);
  const checkIn=el(`<button class="btn ok" id="calCheckIn" hidden>บันทึกเข้างานตอนนี้</button>`);
  const checkOut=el(`<button class="btn ok" id="calCheckOut" hidden>บันทึกออกงานตอนนี้</button>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  checkIn.onclick=()=>calLeave()&&calendarQuickClock(employeeId,"check_in",checkIn);
  checkOut.onclick=()=>calLeave()&&calendarQuickClock(employeeId,"check_out",checkOut);
  const span=()=>{ const y=_calMonth.getFullYear(), m=_calMonth.getMonth(), iso=d=>`${y}-${String(m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`; return {start:iso(1),end:iso(new Date(y,m+1,0).getDate())}; };
  const docs=personDocButtons(employeeId,span,()=>_calDirty?"บันทึก OT ก่อน":"",b=>showDoc(b,()=>personSheetHtml(employeeId,span())),()=>openAttendanceCalendar(employeeId,_calMonth));
  openModal("เวลาทำงานรายคน", body, [el(`<div class="wt-save" id="calOtBar" aria-live="polite"></div>`),...docs,checkIn,checkOut,close]);
  $("#modal").classList.add("employee-review-modal");
  const step=n=>{ if(!calLeave()) return; _calMonth=new Date(_calMonth.getFullYear(),_calMonth.getMonth()+n,1); calRender(); };
  body.querySelector("#calPrev").onclick=()=>step(-1);
  body.querySelector("#calNext").onclick=()=>step(1);
  calRender();
}
async function calRender(){
  const seq=++_calSeq, id=_calEmp, host=$("#calBody"); if(!host) return;
  _calDirty=0; const bar=$("#calOtBar"); if(bar) bar.innerHTML="";
  const y=_calMonth.getFullYear(), m=_calMonth.getMonth(), pad=n=>String(n).padStart(2,"0"), lastD=new Date(y,m+1,0).getDate();
  const start=`${y}-${pad(m+1)}-01`, end=`${y}-${pad(m+1)}-${pad(lastD)}`, today=todayISO(), thisMonth=today.slice(0,7)===start.slice(0,7);
  $("#calLabel").textContent=`${CAL_TH_MON[m]} ${y+543}`; $("#calNext").disabled=start.slice(0,7)>=today.slice(0,7);
  let days, s, hol, leave, rules, ots;
  try{
    [days,s,hol,leave,rules,ots]=await Promise.all([api("admin_attendance_days",{employeeId:id,startDate:start,endDate:end}).then(d=>d.days||[]), workRules(),
      api("admin_list_holidays").then(d=>d.holidays||[]).catch(()=>[]), api("admin_list_leave_requests").then(d=>d.requests||[]).catch(()=>[]), api("admin_list_pay_rules").then(d=>d.rules||[]).catch(()=>[]),
      api("admin_list_time_requests",{startDate:start,endDate:end}).then(d=>(d.requests||[]).filter(r=>r.employeeId===id)).catch(()=>null)]);
  }catch(e){ if(seq===_calSeq&&host.isConnected) host.innerHTML=`<div class="empty">${esc(e.message)}</div>`; return; }
  if(seq!==_calSeq||!host.isConnected) return;
  const emp=state.empById[id]||{id}, by=Object.fromEntries(days.map(d=>[d.date,d])), leaves=pmLeaveDates(leave,start,end), outside=payWindow(rules.find(r=>r.employeeId===id),emp);
  const offName=Object.fromEntries(hol.filter(h=>h.name!==DAY_OT_OVERRIDE_NAME).map(h=>[h.date,h.name||"วันหยุด"])), workdays=String(s.workdays||"1,2,3,4,5").split(",").filter(Boolean).map(Number);
  const canEdit=(state.role==="owner"||state.role==="manager")&&hasBackendCapability("attendanceEdit"), shift=empShift(s,id,thisMonth?today:end), brk=breakMin(s);
  const from=shift.shift_start||"09:00", to=shift.shift_end||"18:00";
  $("#calRule").innerHTML=`เวลางาน <b>${esc(from)}–${esc(to)}</b> หักพัก ${hourMin(brk)} เหลือวันละ <b>${hourMin(Math.max(0,pmHM(to)-pmHM(from)-brk))}</b>`;
  const now=by[today], inBtn=$("#calCheckIn"), outBtn=$("#calCheckOut");
  $("#calToday").innerHTML=thisMonth?`<span>วันนี้</span><b>${now?.checkOut?`${esc(now.checkIn||"—")}–${esc(now.checkOut)}`:now?.checkIn?`เข้า ${esc(now.checkIn)} · กำลังทำงาน`:"ยังไม่เข้างาน"}</b>`:"";
  if(inBtn) inBtn.hidden=!thisMonth||!!now?.checkIn;
  if(outBtn) outBtn.hidden=!thisMonth||!now?.checkIn||!!now?.checkOut;
  let sum=0, came=0, late=0, check=0, otMin=0, cells=""; const otActs=[];
  const names=["อา","จ","อ","พ","พฤ","ศ","ส"];
  for(let dn=1;dn<=lastD;dn++){
    const iso=`${start.slice(0,8)}${pad(dn)}`, dow=new Date(y,m,dn).getDay(), rec=by[iso], future=iso>today;
    let cls="", text="", tags=[];
    if(rec){
      const c=calDay(rec,s,id,today); tags=c.tags; came++; sum+=c.net; if(c.late) late++; if(c.check) check++;
      cls=c.check?"is-check":c.working?"is-working":c.full?"is-full":"";
      text=`${c.net?`<strong>${hourMin(c.net)}</strong>`:c.working?"<strong>กำลังทำงาน</strong>":""}<span>${rec.checkIn&&rec.checkOut?`${esc(rec.checkIn)}–${esc(rec.checkOut)}`:rec.checkIn?`เข้า ${esc(rec.checkIn)}`:`ออก ${esc(rec.checkOut)}`}</span>`;
    }else{
      const work=workdays.includes(dow)&&!offName[iso]&&!outside(iso), away=leaves.has(id+":"+iso), missing=work&&!away&&iso<today;
      if(missing) check++;
      cls=missing?"is-check":"is-off"; text=`<span>${outside(iso)?"—":work&&away?"ลา":missing?"ไม่มีเวลา":work?(future?"":"ยังไม่เข้างาน"):esc(offName[iso]||"วันหยุด")}</span>`;
    }
    const cell={iso,d:rec,noPay:!!outside(iso),dayOff:!workdays.includes(dow)||!!offName[iso],otReqs:(ots||[]).filter(r=>r.workDate===iso)};
    const ot=calOt(cell.otReqs,s), over=tags.some(t=>t.startsWith("เกิน ")), day=esc(fmtDate(iso)); otMin+=ot.approved;
    const acts=canEdit&&ots&&!future?calOtActs({settings:s,e:{id},cells:[cell]},cell,over):[]; acts.forEach(a=>{ a.iso=iso; a.key=otActs.push(a)-1; });
    if(ot.tags.length||acts.length) tags=tags.filter(t=>!t.startsWith("เกิน "));
    // A day with ticks says its OT on the tick itself.
    if(acts.length) ot.tags=[]; if(ot.approved) cls+=" has-ot";
    const actHtml=acts.map(a=>{ const off=a.on?!canEditRecords():!a.give;
      return `<label class="wt-ot" ${off&&!a.on?`title="เวลาออกจริงไม่ถึงเกณฑ์ OT หรือค่าจ้างยังไม่เริ่ม จึงให้ไม่ได้"`:""}><input type="checkbox" data-cal-ot="${a.key}" ${a.on?"checked":""} ${off?"disabled":""} aria-label="ให้ OT ${a.give?hourMin(a.give)+" ":""}${day}"><span>${esc(calOtLabel(a,a.on))}</span></label>`; }).join("");
    const tag=canEdit&&!future&&!acts.length?"button":"div";
    cells+=`<${tag} ${tag==="button"?`type="button" data-cal-day="${iso}" aria-label="แก้เวลา ${day}"`:""} class="wt-day ${cls} ${iso===today?"is-today":""} ${future?"is-future":""}" ${dn===1?`style="grid-column-start:${(dow+6)%7+1}"`:""}><i><em>${names[dow]} </em>${dn}</i>${text}${tags.map(t=>`<small>${esc(t)}</small>`).join("")}${ot.tags.map(([c,t])=>`<small class="${c}">${esc(t)}</small>`).join("")}${acts.length?`<button type="button" class="wt-open" data-cal-day="${iso}" aria-label="แก้เวลา ${day}"></button>`:""}${actHtml}</${tag}>`;
  }
  host.innerHTML=`<dl class="wt-sum"><div><dt>ชั่วโมงทำงานรวม</dt><dd>${hourMin(sum)}</dd></div><div><dt>มาทำงาน</dt><dd>${came} วัน</dd></div><div><dt>มาสาย</dt><dd>${late} วัน</dd></div>${ots?`<div class="is-ot"><dt>OT อนุมัติแล้ว</dt><dd>${hourMin(otMin)}</dd></div>`:""}<div class="${check?"is-check":""}"><dt>ต้องตรวจ</dt><dd>${check} วัน</dd></div></dl>
    <div class="wt-week" aria-hidden="true">${["จ","อ","พ","พฤ","ศ","ส","อา"].map(d=>`<b>${d}</b>`).join("")}</div><div class="wt-grid">${cells}</div><p class="wt-hint">${canEdit?"กดวันที่เพื่อแก้เวลาเข้า–ออก · ":""}<b class="is-full">เขียว</b> มาครบ · <b class="is-ot">ม่วง</b> ได้ OT${otActs.length?" · ติ๊กวันที่ให้ OT แล้วกดบันทึก":""}</p>`;
  const month=_calMonth, back=()=>openAttendanceCalendar(id,month);
  const ticks=[...host.querySelectorAll("[data-cal-ot]")], actOf=t=>otActs[+t.dataset.calOt];
  const changed=()=>ticks.filter(t=>t.checked!==!!actOf(t).on), asked=()=>ticks.filter(t=>actOf(t).req?.status==="pending"&&!t.checked);
  const dates=list=>list.map(t=>+actOf(t).iso.slice(8)).join(", ");
  // Saves one day after another; whatever the server refuses is named, and the
  // calendar is drawn again from what was really stored.
  const save=async(list,work,okText)=>{
    _calDirty=0; ticks.forEach(t=>t.disabled=true); bar.querySelectorAll("button").forEach(b=>b.disabled=true); bar.setAttribute("aria-busy","true");
    let done=0; const bad=[];
    for(const t of list){ try{ await work(actOf(t)); done++; }catch(err){ bad.push(`วันที่ ${+actOf(t).iso.slice(8)}: ${err.message}`); } }
    toast(bad.length?`${done?`บันทึกแล้ว ${done} วัน · `:""}ไม่สำเร็จ ${bad.length} วัน · ${bad[0]}`:okText,bad.length?"bad":"good");
    bar.removeAttribute("aria-busy"); clearApiReadCache(); try{ refreshApprovalBadge(); }catch(_){}
    if(!host.isConnected) return softReload();
    modalCloseHook=()=>softReload();
    const box=host.closest(".m-body"), top=box?.scrollTop||0; await calRender(); if(box) box.scrollTop=top;
  };
  const drawBar=()=>{
    const list=changed(), wait=asked(), min=ticks.filter(t=>t.checked).reduce((n,t)=>n+actOf(t).give,0); _calDirty=list.length;
    bar.innerHTML=list.length?`<span>OT รวม <b>${hourMin(min)}</b> · แก้ ${list.length} วัน</span><button class="btn wt-go" type="button">บันทึก OT</button>`
      :wait.length?`<button class="btn sub wt-refuse" type="button">ไม่ให้ OT ที่ขอมา ${wait.length} วัน</button>`:"";
    const go=bar.querySelector(".wt-go"), refuse=bar.querySelector(".wt-refuse");
    if(go) go.onclick=()=>{
      let why=""; const drop=list.filter(t=>!t.checked), give=list.filter(t=>t.checked);
      try{ if(drop.length) why=cancelReason(); }catch(err){ return toast(err.message,"bad"); }
      return save([...drop,...give],async a=>{
        if(a.on) return api("admin_delete_time_request",{requestId:a.req.requestId,reason:why});
        if(!a.add) return otDecide(a.req,true,a.give);
        await api("admin_add_overtime",{employeeId:id,workDate:a.iso,requestedMinutes:a.give,reason:"เกินกะ · ผู้ดูแลให้ OT",reviewer:state.reviewer||"Admin"});
        const q=(await pendingOtFor(id,a.iso,a.iso))[0]; if(!q) throw new Error("ไม่พบ OT ที่เพิ่งเพิ่ม"); await otDecide(q,true,a.give);
      },`บันทึก OT ${list.length} วันแล้ว`);
    };
    if(refuse) refuse.onclick=()=>{
      bar.innerHTML=`<span>ไม่ให้ OT วันที่ <b>${dates(wait)}</b> ใช่ไหม</span><button class="btn sub" type="button" data-yes>ไม่ให้</button><button class="btn sub" type="button" data-back>กลับ</button>`;
      bar.querySelector("[data-back]").onclick=drawBar; bar.querySelector("[data-back]").focus();
      bar.querySelector("[data-yes]").onclick=()=>save(wait,a=>otDecide(a.req,false),`ไม่ให้ OT ${wait.length} วัน`);
    };
  };
  ticks.forEach(t=>t.onchange=()=>{ const cell=t.closest(".wt-day"); t.nextElementSibling.textContent=calOtLabel(actOf(t),t.checked);
    if(actOf(t).on&&!t.checked) t.nextElementSibling.textContent="ยกเลิก OT";
    cell.classList.toggle("has-ot",!!cell.querySelector("[data-cal-ot]:checked")); drawBar(); });
  if(bar) drawBar();
  host.querySelectorAll("[data-cal-day]").forEach(b=>b.onclick=()=>{ if(!calLeave()) return; const iso=b.dataset.calDay, d=by[iso];
    openAttendanceRecordDialog(d?{...d,name:emp.name,workedMinutes:d.status==="complete"?netWork(d.workedMinutes,s):0}:{employeeId:id,name:emp.name,date:iso,checkIn:"",checkOut:"",status:"incomplete"},back,back); });
}

// Documents of one person, from ตรวจเวลา and from the calendar (owner 2026-12-25).
// The window opens on the click itself, or the browser blocks it as a pop-up.
async function showDoc(btn,make){
  const w=openIssueWindow(); if(!w) return;
  await withBtn(btn,async()=>{ try{ const html=await make(); w.document.open(); w.document.write(html); w.document.close(); wirePrintDoc(w); }
    catch(err){ try{ w.close(); }catch(_){} toast(err.message||"เปิดเอกสารไม่สำเร็จ","bad"); } });
}
function personDocButtons(id,span,blocked,sheet,back=null){
  const guard=fn=>b=>{ const why=blocked(); return why?toast(why,"bad"):fn(b); }, doc=isOutsourceEmp(id)?"บิล":"สลิป";
  const make=(text,fn)=>{ const b=el(`<button type="button" class="btn sub person-doc">${text}</button>`); b.onclick=()=>guard(fn)(b); return b; };
  const out=[make("พิมพ์ใบลงเวลา",sheet)];
  if(allowedPages().includes("rounds")){ const b=make("ออก"+doc,()=>void personSlipDialog(id,span(),{back})); b.setAttribute("aria-haspopup","dialog"); out.push(b); }
  return out;
}
async function personSheetHtml(id,{start,end}){
  const [att,pay,s]=await Promise.all([api("admin_attendance_days",{employeeId:id,startDate:start,endDate:end}),api("admin_preview_payroll",{startDate:start,endDate:end},30000).catch(()=>null),workRules()]);
  const days=(att.days||[]).map(d=>({...d,base:d.status==="complete"&&d.checkIn&&pmHM(d.checkIn)>empLateMin(s,id,d.date)?"late":undefined}));
  const line=(pay?.lines||[]).find(l=>l.employeeId===id);
  return printTimesheet({employeeId:id,regularMinutes:line?.regularMinutes,otMinutes:line?.otMinutes||0},{start,end},days,{},true);
}
// One person's slip for any dates (owner 2026-12-25): pick a week or type the
// dates, see the real amount, issue. The server stores it as a run of one
// person, refuses a day that was already paid, and leaves that person out of
// the group's round. Everything the round asks about is asked here too.
function slipWeeks(month,whole,issued,lastDay){
  const out=[]; let t=prAdd(month.start,-((new Date(month.start+"T00:00:00Z").getUTCDay()+6)%7));
  for(;t<=month.end;t=prAdd(t,7)){ const a=!whole&&t<month.start?month.start:t, b=!whole&&prAdd(t,6)>month.end?month.end:prAdd(t,6);
    out.push({start:a,end:b,free:slipFree(a,b<lastDay?b:lastDay,issued)}); }
  return out;
}
// First unbroken stretch of days in a range that is not on a slip yet.
function slipFree(start,end,issued){
  const paid=d=>issued.some(x=>x.start<=d&&x.end>=d); let a=start; while(a<=end&&paid(a)) a=prAdd(a,1);
  if(a>end) return null; let b=a; while(prAdd(b,1)<=end&&!paid(prAdd(b,1))) b=prAdd(b,1); return {start:a,end:b};
}
const slipDays=(a,b)=>a===b?fmtDate(a):a.slice(0,7)===b.slice(0,7)?Number(a.slice(8))+"–"+fmtDate(b):fmtDate(a)+" – "+fmtDate(b);
async function personIssued(id,{start,end}){
  const pl=await api("admin_list_payrolls"), touch=p=>String(p.status)==="locked"&&p.startDate<=end&&p.endDate>=start;
  const runs=[...(pl.personRuns||[]).filter(p=>p.employeeId===id).map(p=>({...p,own:true})),...(pl.periods||[])].filter(touch);
  return (await Promise.all(runs.map(async p=>{ const data=await api("admin_get_payroll",{payrollId:p.payrollId}); return {start:p.startDate,end:p.endDate,own:!!p.own,data,line:(data.lines||[]).find(l=>l.employeeId===id)}; }))).filter(x=>x.line).sort((a,b)=>a.start.localeCompare(b.start));
}
async function personSlipDialog(id,month,{range=null,from="",back=null}={}){
  const doc=isOutsourceEmp(id)?"บิล":"สลิป", canTime=["owner","manager"].includes(state.role), again=o=>personSlipDialog(id,month,{range:cur,back,...o});
  const body=el(`<div class="ps"><div class="ps-main"><div class="loading"><span class="spin"></span> กำลังโหลด…</div></div></div>`), main=body.firstChild; let cur=range, version=0;
  const shut=el(`<button type="button" class="btn sub">${back?"← กลับไปปฏิทิน":"ปิด"}</button>`), go=el(`<button type="button" class="btn" hidden></button>`); shut.onclick=()=>back?back():closeModal();
  openModal(`ออก${doc} · ${prName(id)}`,body,[shut,go]); $("#modal").classList.add("obill-modal");
  let issued, rule, set, lastDay, weekly;
  try{
    const wide={start:prAdd(month.start,-7),end:prAdd(month.end,7)}, today=todayISO();
    const [a,rl,s,att]=await Promise.all([personIssued(id,wide),api("admin_list_pay_rules"),prSettings(),api("admin_attendance_days",{employeeId:id,startDate:today,endDate:today}),loadPayWeeklySetting()]);
    issued=a; set=s; rule=(rl.rules||[]).find(x=>x.employeeId===id); lastDay=(att.days||[]).some(d=>d.date===today&&d.status==="complete")?today:prAdd(today,-1);
    weekly=_payWeeklyOn&&(isOutsourceEmp(id)||rule?.payBasis==="daily");
  }catch(err){ if(main.isConnected) main.innerHTML=`<div class="notice amber">${esc(err.message||"โหลดไม่สำเร็จ")}</div>`; return; }
  if(!main.isConnected) return;
  const every=!isOutsourceEmp(id)&&rule?.payBasis==="monthly"&&rule.payWeeklyFrom&&rule.payWeeklyFrom<=month.start.slice(0,7);
  const rest=slipFree(month.start,month.end<lastDay?month.end:lastDay,issued), weeks=every?[]:slipWeeks(month,weekly,issued,lastDay);
  const shown=issued.filter(x=>x.start<=month.end&&x.end>=month.start), full=rest&&rest.start===month.start&&rest.end===month.end;
  if(!cur&&(!every||full)) cur=from&&slipFree(from,month.end<lastDay?month.end:lastDay,issued)||rest;
  const chip=(r,text,note)=>`<button type="button" class="ps-chip" ${r?`data-a="${r.start}" data-b="${r.end}"`:"disabled"}><b>${text}</b><span>${note}</span></button>`;
  main.innerHTML=`${shown.length?`<section class="ps-done"><h4>ออกแล้ว</h4>${shown.map((x,i)=>`<div><span>✓ ${slipDays(x.start,x.end)}</span><b>${fmtBaht(prPay(x.line))}</b><button type="button" class="btn sub sm" data-ps-print="${i}">พิมพ์</button>${x.own&&state.role==="owner"?`<button type="button" class="btn sub sm" data-ps-redo="${i}">แก้แล้วออกใหม่</button>`:""}</div>`).join("")}</section>`:""}
    ${every&&!full?`<div class="notice amber"><span><b>คนนี้สั่งจ่ายทุกสัปดาห์อยู่แล้ว</b> สลิปออกใบเดียวเมื่อครบเดือน ${shown.length?"":"ออกได้ "+fmtDate(prAdd(month.end,1))} · ถ้าต้องการสลิปทุกสัปดาห์ ให้เปลี่ยนวิธีจ่ายที่หน้าค่าจ้างก่อน</span></div>`
    :!rest&&!weeks.some(w=>w.free)?`<p class="ps-none">${shown.length?`ออก${doc}ของเดือนนี้ครบถึงวันนี้แล้ว`:"เดือนนี้ยังไม่มีวันที่ออกได้"}</p>`
    :`<section class="ps-pick"><h4>ออกช่วงไหน</h4><div class="ps-chips">${chip(rest,full?"ทั้งเดือน":"ทุกวันที่ยังไม่ออก",rest?slipDays(rest.start,rest.end):"ออกแล้ว")}${weeks.map((w,i)=>chip(w.free,"สัปดาห์ที่ "+(i+1),w.free?slipDays(w.free.start,w.free.end):w.start>lastDay?"ยังไม่ถึง":"ออกแล้ว")).join("")}</div>
      ${every?"":`<div class="ps-dates"><label>ตั้งแต่ <input type="date" data-ps="a" max="${lastDay}"></label><label>ถึง <input type="date" data-ps="b" max="${lastDay}"></label></div>`}</section><div class="ps-out" aria-live="polite"></div>`}`;
  const out=main.querySelector(".ps-out"), a=main.querySelector('[data-ps="a"]'), b=main.querySelector('[data-ps="b"]');
  const pop=(btn,data)=>{ const win=openIssueWindow(); if(win) void withBtn(btn,()=>issueAllPayslips(data,win).catch(err=>{ try{ win.close(); }catch(_){} toast(err.message,"bad"); })); };
  main.querySelectorAll("[data-ps-print]").forEach(x=>x.onclick=()=>{ const y=shown[x.dataset.psPrint]; pop(x,{...y.data,lines:[y.line]}); });
  main.querySelectorAll("[data-ps-redo]").forEach(x=>x.onclick=async()=>{ const y=shown[x.dataset.psRedo]; await unlockPayrollDialog(y.data.payrollId); clearApiReadCache(); _prDash=null; void again({range:{start:y.start,end:y.end}}); });
  const mark=()=>{ main.querySelectorAll(".ps-chip").forEach(x=>x.setAttribute("aria-pressed",String(!!cur&&x.dataset.a===cur.start&&x.dataset.b===cur.end))); if(a){ a.value=cur?.start||""; b.value=cur?.end||""; } };
  const load=async()=>{
    const v=++version; go.hidden=true; mark(); if(!cur||!out) return;
    const say=t=>{ out.innerHTML=`<div class="notice amber">${esc(t)}</div>`; };
    if(cur.end<cur.start) return say("วันสิ้นสุดต้องไม่ก่อนวันเริ่ม");
    if(cur.end>lastDay) return say("ออกได้ถึง "+fmtDate(lastDay)+" · วันหลังจากนั้นยังทำงานไม่จบ");
    const hit=issued.find(x=>x.start<=cur.end&&x.end>=cur.start); if(hit) return say("วันที่ "+slipDays(hit.start,hit.end)+" ออก"+doc+"ไปแล้ว · เลือกวันอื่น");
    out.innerHTML='<div class="loading"><span class="spin"></span> กำลังตรวจเวลา OT และคิดยอด…</div>';
    const r={group:isOutsourceEmp(id)?"outsource":"all",start:cur.start,end:cur.end,state:"check",only:id};
    try{ await prDetail(r); }catch(err){ if(v===version&&out.isConnected) say(err.message||"คิดยอดไม่สำเร็จ"); return; }
    if(v===version&&out.isConnected) draw(r);
  };
  const draw=r=>{
    const line=(r.pv.lines||[])[0], open=prOpen(r), reload=async()=>{ clearApiReadCache(); _prDash=null; await load(); };
    if(r.pv.paidIn) return void(out.innerHTML=`<div class="notice amber">ช่วงนี้อยู่ในรอบที่ออก${doc}ไปแล้ว (${esc(r.pv.paidIn)}) · เลือกวันอื่น</div>`);
    const acts=(x,i)=>{ const cal=canTime&&x.id&&(x.date||x.dates?.length)?`<button type="button" class="btn sub sm" data-ps-cal="${i}">แก้ในปฏิทิน</button>`:"", yes=t=>`<button type="button" class="btn sm" data-ps-ack="${i}">${esc(t)}</button>`;
      if(x.kind==="ot"&&canTime) return `<button type="button" class="btn sub sm" data-ps-ot="${i}">ไม่ให้ OT</button>`+(x.give>0?`<button type="button" class="btn sm" data-ps-ot="${i}" data-give="1">ให้ OT ${fmtHours(x.give)}</button>`:"");
      if(x.kind==="over"&&canTime) return `<button type="button" class="btn sub sm" data-ps-over="${i}">ให้ OT ${fmtHours(x.give)}</button>`+yes("ไม่ให้ OT");
      if(x.kind==="leave"&&canTime) return `<button type="button" class="btn sub sm" data-ps-leave="${i}">ไม่อนุมัติ</button>${x.came?.length?"":`<button type="button" class="btn sm" data-ps-leave="${i}" data-give="1">อนุมัติลา</button>`}`;
      if(x.kind==="ack"||x.kind==="advance") return cal+yes(x.yes); return cal||(canTime?"":'<span class="sub">ให้เจ้าของหรือผู้จัดการแก้</span>'); };
    const monthEnd=d=>prAdd(d,1).slice(8)==="01"; let bonus=false; for(let d=cur.start;d<=cur.end;d=prAdd(d,1)) if(monthEnd(d)) bonus=true;
    out.innerHTML=`${open.length?`<section class="ps-ask"><h4>ตอบก่อนออก${doc} ${fmtInt(open.length)} เรื่อง</h4>${open.map((x,i)=>`<article><div><b>${esc(prAsk(x).q)}</b><p>${x.date?prDay(x.date)+" · ":""}${esc(x.text)}</p></div><div class="ps-acts">${acts(x,i)}</div></article>`).join("")}</section>`:""}
      ${line?`<section class="ps-sum"><h4>${slipDays(cur.start,cur.end)}</h4><p>${esc(prBrief(line))}</p>${prTotals([line])}${line.prepaid?'<p class="ps-week">สลิปแสดงยอดเต็มเดือน ส่วนที่ยังต้องจ่ายดูที่หน้าสั่งจ่ายรายสัปดาห์</p>':""}<div class="ps-more"><button type="button" class="pg-link" data-ps-item>เพิ่มหรือหักเงิน</button>${Number(line.advanceDue||0)&&(line.advanceSkipped||Number(line.advanceDeduction||0))?`<button type="button" class="pg-link" data-ps-skip>${line.advanceSkipped?"หักเงินเบิกตามเดิม":"ใบนี้ไม่หักเงินเบิก"}</button>`:""}</div>${bonus||doc==="บิล"?"":'<p class="ps-note">เบี้ยขยันของเดือนนี้ จะอยู่ในสลิปใบที่มีวันสิ้นเดือน</p>'}</section>`:open.length?"":`<p class="ps-none">ช่วงนี้ไม่มีเวลาทำงาน จึงไม่มียอดให้ออก${doc}</p>`}`;
    const on=(q,fn)=>out.querySelectorAll(q).forEach(x=>x.onclick=()=>fn(x)), work=(btn,fn)=>withBtn(btn,async()=>{ try{ await fn(); try{ refreshApprovalBadge(); }catch(_){} }catch(err){ toast(err.message,"bad"); } await reload(); });
    on("[data-ps-cal]",x=>{ const y=open[x.dataset.psCal], d=y.date||y.dates?.[0]||cur.start; openAttendanceCalendar(id,new Date(Number(d.slice(0,4)),Number(d.slice(5,7))-1,1)); });
    on("[data-ps-ack]",x=>{ const y=open[x.dataset.psAck], t=y.kind==="over"?"ไม่ให้ OT":y.yes; prAck(y.key,t); y.ack=t; draw(r); });
    on("[data-ps-ot]",x=>work(x,()=>{ const y=open[x.dataset.psOt]; return otDecide(y.req,!!x.dataset.give,y.give); }));
    on("[data-ps-over]",x=>work(x,async()=>{ const y=open[x.dataset.psOver]; await api("admin_add_overtime",{employeeId:id,workDate:y.date,requestedMinutes:y.give,reason:"เกินกะ · ให้ตอนออกสลิป",reviewer:state.reviewer||"Admin"});
      const q=(await pendingOtFor(id,y.date,y.date))[0]; if(q) await otDecide(q,true,y.give); }));
    on("[data-ps-leave]",x=>work(x,()=>api("admin_review_leave",{requestId:open[x.dataset.psLeave].req.requestId,decision:x.dataset.give?"approved":"rejected",reviewer:state.reviewer||"Admin",note:""})));
    on("[data-ps-item]",()=>{ const keep={...cur}; addRunItemDialog(keep,id,line.adjustmentItems||[],()=>{}); modalCloseHook=()=>setTimeout(()=>{ clearApiReadCache(); void again({range:keep}); },0); });
    on("[data-ps-skip]",x=>work(x,()=>api("admin_set_advance_skip",{startDate:cur.start,endDate:cur.end,employeeId:id,skip:!line.advanceSkipped,reason:line.advanceSkipped?"":"เลื่อนหักจากหน้าออกสลิป"})));
    go.hidden=!line||!!open.length||!prMathOk(line); go.textContent=line?`ออก${doc} ${fmtBaht(prPay(line))}`:"";
    go.onclick=()=>issue(line,{...cur});
  };
  const issue=(line,span)=>{ if(_prClosing) return; const win=openIssueWindow(); if(!win) return; _prClosing=true; let payrollId="";
    void withBtn(go,async()=>{ shut.disabled=true;
      try{ payrollId=(await api("admin_lock_payroll",{startDate:span.start,endDate:span.end,employeeId:id,token:line.reviewToken},45000)).payrollId; clearApiReadCache();
        await issueAllPayslips({...await api("admin_get_payroll",{payrollId}),payrollId},win); }
      catch(err){ try{ win.close(); }catch(_){} toast((payrollId?`ออก${doc}แล้ว แต่เปิดหน้าพิมพ์ไม่ได้ กด “พิมพ์” อีกครั้ง · `:`ยังไม่ได้ออก${doc} · `)+(err.message||""),"bad"); }
      finally{ _prClosing=false; shut.disabled=false; } clearApiReadCache(); _prDash=null;
      if(!payrollId) return void(main.isConnected&&await load());
      if(main.isConnected) void personSlipDialog(id,month,{back});
      if(state.page==="rounds") void renderRounds(); }); };
  main.querySelectorAll(".ps-chip[data-a]").forEach(x=>x.onclick=()=>{ cur={start:x.dataset.a,end:x.dataset.b}; void load(); });
  if(a) a.onchange=b.onchange=()=>{ if(a.value&&b.value){ cur={start:a.value,end:b.value}; void load(); } };
  await load();
}

async function calendarQuickClock(employeeId,eventType,button){
  const emp=state.empById[employeeId]||(state.employees||[]).find(e=>e.id===employeeId);
  const label=eventType==="check_in"?"เข้างาน":"ออกงาน";
  if(!await confirmDialog(`ยืนยัน ${label}`, `${label} ให้ <b>${esc(emp?.name||employeeId)}</b> ณ เวลาปัจจุบัน?<br><span class="sub">บันทึกโดย ${esc(state.reviewer||"Admin")} และตรวจสอบย้อนหลังได้</span>`, {okText:label})) { openAttendanceCalendar(employeeId); return; }
  await withBtn(button,async()=>{
    try{ const data=await api("admin_record_attendance",{employeeId,eventType,reviewer:state.reviewer||"Admin"}); toast(data.message||"บันทึกเวลาสำเร็จ","good"); renderDashboard(); }
    catch(err){ toast(err.message,"bad"); }
    finally{ openAttendanceCalendar(employeeId); }
  });
}

function attendanceCorrectionDialog(employeeId){
  if(!hasBackendCapability("attendanceCorrection")){ toast("การแก้ไขเวลาอดีตใช้ได้หลังอัปเดตระบบหลังบ้าน", "bad"); return; }
  const emp=state.empById[employeeId]||{id:employeeId,name:employeeId};
  const body=el(`<div><div class="notice blue"><b>แก้ไขเวลาย้อนหลัง</b> เพิ่มบันทึกที่ระบุผู้ดำเนินการและเหตุผล ระบบไม่เขียนทับประวัติเดิม</div></div>`);
  body.append(field("วันที่", `<input id="corDate" type="date" value="${todayISO()}" max="${todayISO()}">`));
  body.append(field("รายการ", `<select id="corType"><option value="check_in">เข้างาน</option><option value="check_out">ออกงาน</option></select>`));
  body.append(field("เวลา", `<input id="corTime" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="09:00">`));
  body.append(field("เหตุผล", `<textarea id="corReason" rows="3" maxlength="400" placeholder="เช่น เครื่องสแกนไม่ทำงาน หรือได้รับหลักฐานเวลาเข้า"></textarea>`, "ต้องระบุอย่างน้อย 5 ตัวอักษร · ใช้สำหรับตรวจสอบย้อนหลัง"));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=()=>openAttendanceCalendar(employeeId);
  const save=el(`<button class="btn">บันทึกการแก้ไข</button>`);
  save.onclick=()=>withBtn(save,async()=>{
    const date=body.querySelector("#corDate").value, time=body.querySelector("#corTime").value;
    const eventType=body.querySelector("#corType").value, reason=body.querySelector("#corReason").value.trim();
    if(!date||!time||reason.length<5){ toast("กรอกวันที่ เวลา และเหตุผลอย่างน้อย 5 ตัวอักษร", "bad"); return; }
    if(!await confirmDialog("ยืนยันแก้ไขเวลา", `บันทึก <b>${eventType==="check_in"?"เข้างาน":"ออกงาน"}</b> ให้ <b>${esc(emp.name)}</b><br>${esc(date)} ${esc(time)} · ${esc(reason)}`, {okText:"ยืนยันบันทึก"})) return;
    try{
      const data=await api("admin_record_attendance_correction",{employeeId,eventType,eventAt:`${date}T${time}`,reason});
      toast(data.message||"บันทึกการแก้ไขแล้ว", "good"); openAttendanceCalendar(employeeId); renderDashboard();
    }catch(err){ toast(err.message||"บันทึกไม่สำเร็จ", "bad"); }
  });
  openModal(`แก้ไขเวลา · ${emp.name}`,body,[cancel,save]);
}

function setApprovalBadge(n){
  const pill=$("#navApprovals");
  if(!pill) return;
  pill.style.display = n>0 ? "" : "none";
  pill.textContent=n;
}
async function refreshApprovalBadge(){
  try{
    const [l,t]=await Promise.all([api("admin_list_leave_requests"), api("admin_list_time_requests")]);
    const n=(l.requests||[]).filter(r=>r.status==="pending").length
           +(t.requests||[]).filter(r=>r.status==="pending").length;
    setApprovalBadge(n);
  }catch(e){/* silent */}
}

/* =================================================================
   PEOPLE & APPROVALS (merged, minimal)
   ================================================================= */
let _peopleSel=null, _peopleMode="ot", _peopleProfileFilter="all";
function peopleRow(i,idx,kind){
  const tag=i.tag||(kind==="adv"?"เบิก":"");
  const tagCls=i.mode==="leave"?"blue":i.mode==="advance"?"amber":i.tag==="OT"?"":"grey";
  let acts="";
  if(kind==="adv"){
    if(i._adv.status==="pending") acts=`<button class="btn ok sm" data-ap="${esc(i._adv.advanceId)}">อนุมัติ</button><button class="btn danger sm" data-rj="${esc(i._adv.advanceId)}">ปฏิเสธ</button>`;
    else if(i._adv.status==="approved") acts=`<button class="btn sm" data-paid="${esc(i._adv.advanceId)}">บันทึกจ่ายแล้ว</button>`;
    else acts=`<span class="badge grey">${esc(ADV_LABEL[i._adv.status]||i._adv.status)}</span>`;
  } else {
    acts=`<button class="btn ok sm" data-ap="${idx}">อนุมัติ</button><button class="btn danger sm" data-rj="${idx}">ปฏิเสธ</button>`;
  }
  return `<div class="people-req-row" style="display:flex;align-items:center;gap:11px;padding:10px 12px;border-bottom:1px solid var(--line-soft)">
    ${tag?`<span class="badge ${tagCls}" style="flex:none;min-width:44px;justify-content:center">${esc(tag)}</span>`:""}
    <div style="flex:1;min-width:0"><b style="font-weight:600">${esc(i.name)}</b> <span class="sub">${esc(i.eid)}</span><div class="sub" style="margin-top:1px">${i.detail}</div></div>
    <div class="row-actions" style="flex:none">${acts}</div>
  </div>`;
}
let peopleRulesD={rules:[]};
async function renderPeople(){
  const node=$("#page-people"); skeleton(node);
  setRouteShell(node,"people");
  try{
    // Load the directory and its supporting work queues together.  Previously
    // the employee call completed first, then four more reads started, making
    // the directory feel unresponsive even when every endpoint was healthy.
    const [,leaveD,timeD,advD,usageD]=await Promise.all([
      loadEmployees().catch(()=>state.employees),
      api("admin_list_leave_requests").catch(()=>({requests:[]})),
      api("admin_list_time_requests").catch(()=>({requests:[]})),
      api("admin_list_advances").catch(()=>({advances:[]})),
      api("admin_leave_usage").catch(()=>({quota:{},rows:[]})),
      api("admin_list_pay_rules").catch(()=>({rules:[]})),
    ]).then(r=>{ peopleRulesD=r[5]; return r; });
    const ruleBy={}; (peopleRulesD.rules||[]).forEach(r=>ruleBy[r.employeeId]=r);
    const oweBy={}; (advD.advances||[]).filter(a=>a.status==="paid").forEach(a=>oweBy[a.employeeId]=(oweBy[a.employeeId]||0)+Number(a.remaining||0));
    const payCell=(id)=>{ const r=ruleBy[id]; if(!r||!r.hasRule) return '<span class="employee-meta is-missing">ยังไม่ตั้งค่าจ้าง</span>';
      return fmtBaht(r.baseRate)+'<span class="employee-meta">'+(r.payBasis==="daily"?"ต่อวัน":r.payBasis==="hourly"?"ต่อชั่วโมง":"ต่อเดือน")+'</span>'; };
    const missingOf=(e)=>[!e.phone&&"เบอร์โทร",!e.nationalId&&"บัตรประชาชน"].filter(Boolean).join(" · ");
    const leaves=leaveD.requests||[], times=timeD.requests||[], advs=advD.advances||[];
    const leaveItems=leaves.map(r=>({mode:"leave",status:r.status,eid:r.employeeId,name:empName(r.employeeId),tag:"ลา",
      detail:`${esc(r.leaveType||"ลา")} · ${fmtDate(r.startDate)}${r.endDate&&r.endDate!==r.startDate?" – "+fmtDate(r.endDate):""}${r.reason?" · "+esc(r.reason):""}`,
      review:(b,d)=>reviewLeave(b,r.requestId,d)}));
    const timeItems=times.filter(r=>r.requestType==="overtime").map(r=>({mode:"ot",status:r.status,eid:r.employeeId,name:empName(r.employeeId),tag:"OT",
      detail:`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)}${r.reason?" · "+esc(r.reason):""}`,
      review:(b,d)=>reviewTime(b,r.requestId,d)}));
    const advItems=advs.map(a=>({mode:"advance",status:a.status,eid:a.employeeId,name:esc(a.name),tag:"เบิก",
      detail:`${fmtBaht(a.amount)}${a.reason?" · "+esc(a.reason):""} · ${fmtDate(a.requestDate)}`,_adv:a}));
    const all=[...leaveItems,...timeItems,...advItems];
    const pendBy={}; all.filter(i=>i.status==="pending").forEach(i=>pendBy[i.eid]=(pendBy[i.eid]||0)+1);
    const modeCount=(m)=>all.filter(i=>i.mode===m&&i.status==="pending").length;
    const emps=(state.employees||[]).slice().sort((a,b)=>(pendBy[b.id]||0)-(pendBy[a.id]||0)||String(a.id).localeCompare(String(b.id)));
    const activeCount=emps.filter(e=>String(e.status||"").toLowerCase()==="active").length;
    const inactiveCount=Math.max(0,emps.length-activeCount);
    const pendingCount=Object.values(pendBy).reduce((sum,n)=>sum+Number(n||0),0);
    const profileReadyCount=emps.filter(e=>e.nationalId&&e.phone).length;
    const profileMissingCount=Math.max(0,emps.length-profileReadyCount);
    if(!_peopleSel||!emps.some(e=>e.id===_peopleSel)) _peopleSel=emps[0]?.id||null;
    node.innerHTML=`
      <div id="pwReqPanel"></div>
      <div id="identityReqPanel"></div>
      <div class="people-directory-dossier">
        <section class="panel people-directory" style="margin:0">
          <div class="head">
            <div class="people-directory-title"><h2>รายชื่อพนักงาน</h2><span class="sub">จัดการข้อมูลและสิทธิการใช้งาน</span></div>
            <div class="spacer"></div>
            <button class="btn" id="pAdd">เพิ่มพนักงาน</button>
          </div>
          <div class="people-tools">
            <input class="people-search" type="search" id="pSearch" placeholder="ค้นหาชื่อ รหัส ตำแหน่ง หรือแผนก">
            <div class="people-profile-filter" role="group" aria-label="กรองความพร้อมข้อมูลพนักงาน"><button class="active" data-profile-filter="all">ทั้งหมด <b>${fmtInt(emps.length)}</b></button><button data-profile-filter="ready">ข้อมูลครบ <b>${fmtInt(profileReadyCount)}</b></button><button data-profile-filter="missing">ต้องติดตาม <b>${fmtInt(profileMissingCount)}</b></button></div>
            <div class="people-summary"><span><b>${fmtInt(activeCount)}</b> ใช้งาน</span><span><b>${fmtInt(inactiveCount)}</b> ปิดใช้งาน</span><span><b>${fmtInt(pendingCount)}</b> งานค้าง</span></div>
            <button class="btn sub sm" id="pExport">ส่งออก Excel</button>
          </div>
          <div class="employee-table-wrap"><div id="pList"></div></div>
        </section>
        <section class="panel people-dossier-top" style="margin:0"><div id="pDetail"></div></section>
      </div>`;
    // Leave rights for the selected employee: remaining days first, with what was
    // used and the entitlement underneath. Vacation is not offered any more (owner
    // 2026-12-24); it shows only for somebody who already has some on record.
    const leaveQuotaHtml=(u,q)=>{
      const tile=(name,used,limit)=>{ const n=Number(used||0),m=Number(limit||0),left=Math.max(0,m-n); return `<div class="${m&&!left?"is-out":""}"><b>${name}</b><strong>${m?`เหลือ ${fmtInt(left)} วัน`:`ใช้ ${fmtInt(n)} วัน`}</strong><span>${m?`ใช้ ${fmtInt(n)} จาก ${fmtInt(m)} วัน`:"ไม่ได้กำหนดโควตา"}</span></div>`; };
      return `<section class="emp-sec"><h3>สิทธิการลาปี ${new Date().getFullYear()+543}<small>นับเฉพาะวันทำงาน</small></h3><div class="emp-leave">${tile("ลาป่วย",u.usedSick,q.sick)}${tile("ลากิจ",u.usedPersonal,q.personal)}${u.usedVacation?tile("ลาพักร้อน",u.usedVacation,q.vacation):""}</div>${(u.usedOther||0)>0?`<p class="emp-note">ลาอื่น ๆ (รายวันไม่ได้รับค่าจ้าง) ${fmtInt(u.usedOther)} วัน</p>`:""}</section>`;
    };
      // The detail card already has calendar and edit buttons, so its menu leaves them out.
      const menuFor=(id,inDetail=false)=>{ const emp=state.empById[id]; if(!emp) return []; return [
        ...(inDetail?[]:[{label:"ดูปฏิทินรายคน", fn:()=>openAttendanceCalendar(id)},{label:"แก้ไขข้อมูล", fn:()=>employeeDialog(emp)}]),
        {label:"กำหนดเวลาเข้า–ออก", fn:()=>shiftDialog(emp)},
        {label:"รีเซ็ตรหัสผ่าน", fn:()=>resetPassword(emp)},
        ...(canResign()&&(emp.status==="active"||emp.lastWorkDate)?[{label:emp.lastWorkDate?"แก้ไข / ยกเลิกการลาออก…":"พนักงานลาออก…", fn:()=>resignDialog(emp)}]:[]),
        ...(emp.status==="active"?[{label:"ปิดใช้งาน", danger:true, fn:()=>deactivate(emp)}]:emp.lastWorkDate?[]:[{label:"เปิดใช้งาน", fn:()=>reactivate(emp)}]),
        ...(state.role==="owner"&&hasBackendCapability("employeeDelete")?[{label:"ลบถาวร…", danger:true, fn:()=>deleteEmployee(emp)}]:[]),
      ]; };
    const drawDetail=()=>{
      const host=$("#pDetail"), e=emps.find(x=>x.id===_peopleSel); if(!host) return;
      if(!e){ host.innerHTML=`<div class="empty">เลือกพนักงานเพื่อดูรายละเอียด</div>`; return; }
      const active=String(e.status||"").toLowerCase()==="active", pending=pendBy[e.id]||0;
      const usage=(usageD.rows||[]).find(x=>x.employeeId===e.id)||{};
      const todo=[]; if(!e.phone) todo.push(["โทรศัพท์","เพิ่มช่องทางติดต่อ"]); if(!e.nationalId) todo.push(["เอกสาร","บันทึกเลขบัตรประชาชน"]); if(!e.role||e.role==="Employee") todo.push(["ตำแหน่ง","ระบุตำแหน่งงาน"]); if(pending) todo.push(["งานค้าง",`รอจัดการ ${pending} รายการ`]);
      const canPay=allowedPages().includes("payrules"), missing='<span class="people-missing">ยังไม่มี</span>';
      const job=[e.id,e.role&&e.role!=="Employee"?e.role:"ยังไม่ระบุตำแหน่ง",e.department].filter(Boolean).map(esc).join(" · ");
      const todoHtml=todo.length?`<section class="emp-sec emp-todo"><h3>ต้องจัดการ ${todo.length} เรื่อง</h3>${todo.map(x=>`<button type="button" data-pc-action="${x[0]==="งานค้าง"?"queue":"edit"}"><b>${x[0]}</b><span>${x[1]}</span><i aria-hidden="true">›</i></button>`).join("")}</section>`:"";
      host.innerHTML=`<div class="emp-card people-dossier">
        <header class="emp-head"><div class="employee-avatar" aria-hidden="true">${esc((e.name||e.id).trim().slice(0,2))}</div>
          <div class="emp-who"><h2>${esc(e.name||e.id)}</h2><p>${job}</p></div><span class="badge ${active?"good":"grey"}">${active?"ใช้งาน":"ปิดใช้งาน"}</span></header>
        <div class="emp-acts">${active||e.lastWorkDate?"":'<button class="btn sm" id="pDetailOn">เปิดใช้งาน</button>'}<button class="btn sm${active||e.lastWorkDate?"":" sub"}" id="pDetailEdit">แก้ไขข้อมูล</button>${canPay?`<button class="btn sub sm" id="pDetailSalary">แก้ไขเงินเดือน</button>`:""}<button class="btn sub sm" id="pDetailCalendar">ปฏิทินเวลา</button><button class="btn sub sm" id="pDetailMenu" aria-haspopup="true">จัดการ ▾</button></div>
        ${todoHtml}
        <section class="emp-sec"><h3>ข้อมูลการจ้าง</h3><dl class="emp-facts">
          <div><dt>ค่าจ้าง</dt><dd>${payCell(e.id).replace('employee-meta','employee-meta inline')}</dd></div>
          <div><dt>เงินเบิกค้าง</dt><dd>${oweBy[e.id]?fmtBaht(oweBy[e.id]):"ไม่มี"}</dd></div>
          <div><dt>เบอร์โทร</dt><dd>${e.phone?esc(e.phone):missing}</dd></div>
          <div><dt>บัตรประชาชน</dt><dd>${e.nationalId?"•••••••••"+esc(String(e.nationalId).slice(-4)):missing}</dd></div>
          <div><dt>เวลาทำงาน</dt><dd>${esc(shiftText(e))} <button type="button" class="emp-link" id="pDetailShift">แก้เวลา</button></dd></div>
          ${e.employmentType!=="outsource"&&typeof e.ssoEnabled==="boolean"?`<div><dt>ประกันสังคม</dt><dd>${e.ssoEnabled?"หัก":"ไม่หัก"}</dd></div>`:""}
          <div><dt>การลงเวลา</dt><dd>${e.locationRequired?"เช็กอินตามพื้นที่":"ไม่บังคับตำแหน่ง"}</dd></div>
        </dl></section>
        ${leaveQuotaHtml(usage, usageD.quota||{})}</div>`;
      const salary=host.querySelector("#pDetailSalary");
      if(salary) salary.onclick=()=>withBtn(salary,async()=>{
        try{
          clearApiReadCache();
          const {rules}=await api("admin_list_pay_rules");
          if(salary.isConnected && state.page==="people") payRuleDialog(rules.find(r=>r.employeeId===e.id));
        }catch(err){ toast(err.message,"bad"); }
      });
      $("#pDetailShift").onclick=()=>shiftDialog(e);
      { const on=$("#pDetailOn",host); if(on) on.onclick=()=>withBtn(on,()=>reactivate(e)); }
      $("#pDetailEdit").onclick=()=>employeeDialog(e); $("#pDetailCalendar").onclick=()=>openAttendanceCalendar(e.id);
      host.querySelectorAll("[data-pc-action]").forEach(b=>b.onclick=()=>b.dataset.pcAction==="queue"?go("dashboard"):employeeDialog(e));
      bindMenuButton($("#pDetailMenu"),()=>menuFor(e.id,true));
    };
    const selectEmployee=(id)=>{
      if(!id||_peopleSel===id) return;
      _peopleSel=id;
      node.querySelectorAll(".p-emp").forEach(row=>{
        const selected=row.dataset.emp===id;
        row.classList.toggle("is-selected",selected);
        row.setAttribute("aria-selected",String(selected));
      });
      drawDetail();
    };
    const drawList=(q="")=>{
      q=q.trim().toLowerCase();
      const list=emps.filter(e=>{
        const matched=!q||[e.id,e.name,e.role,e.department].join(" ").toLowerCase().includes(q);
        const ready=!!(e.nationalId&&e.phone);
        const profileMatched=_peopleProfileFilter==="all"||(_peopleProfileFilter==="ready"&&ready)||(_peopleProfileFilter==="missing"&&!ready);
        return matched&&profileMatched;
      });
      if(list.length&&!list.some(e=>e.id===_peopleSel)) _peopleSel=list[0].id;
      $("#pList").innerHTML=list.length?`<table class="employee-table"><thead><tr><th>พนักงาน</th><th>ตำแหน่ง / แผนก</th><th class="num">ค่าจ้าง</th><th class="num">เงินเบิกค้าง</th><th class="num">งานค้าง</th><th aria-label="จัดการ"></th></tr></thead><tbody>${list.map(e=>{
        const pc=pendBy[e.id]||0, ini=(e.name||e.id).trim().slice(0,2), sel=_peopleSel===e.id;
        const active=String(e.status||"").toLowerCase()==="active";
        return `<tr class="p-emp ${sel?"is-selected":""}" data-emp="${esc(e.id)}" role="button" tabindex="0" aria-selected="${sel?"true":"false"}" title="เลือก ${esc(e.name||e.id)} เพื่อดูรายละเอียด">
          <td><button class="p-open employee-name" data-emp="${esc(e.id)}" style="border:0;background:none;cursor:pointer;text-align:left;color:var(--ink);padding:0;width:100%"><span class="employee-avatar">${esc(ini)}</span><span><strong>${esc(e.name||e.id)}</strong><span class="employee-meta">${esc(e.id)}${missingOf(e)?` · <b class="people-missing">⚠ ขาด${missingOf(e)}</b>`:""} · ${e.lastWorkDate?`<b style="color:#b45309">ลาออก · วันสุดท้าย ${fmtDate(e.lastWorkDate)}</b>`:active?"ใช้งาน":"ปิดใช้งาน"}</span></span></button>${e.status!=="active"&&!e.lastWorkDate?`<button type="button" class="btn sm p-on" data-emp="${esc(e.id)}">เปิดใช้งาน</button>`:""}</td>
          <td>${esc(e.role||"—")}<span class="employee-meta">${esc(e.department||"ไม่ระบุแผนก")}</span></td>
          <td class="num">${payCell(e.id)}</td>
          <td class="num">${oweBy[e.id]?fmtBaht(oweBy[e.id]):`<span class="sub">—</span>`}</td>
          <td class="num">${pc?`<span class="badge amber">${fmtInt(pc)}</span>`:`<span class="sub">—</span>`}</td>
          <td><button class="people-kebab p-menu" data-emp="${esc(e.id)}" aria-label="จัดการ ${esc(e.name)}" title="ปฏิทิน · แก้ไข · ปิดใช้งาน · ลบ">⋯</button></td>
        </tr>`;
      }).join("")}</tbody></table>`:`<div class="empty">${!emps.length?"ยังไม่มีพนักงานในระบบ — กด “เพิ่มพนักงาน” เพื่อเริ่มต้น":q?`ไม่พบพนักงานตามคำค้นหา “${esc(q)}”`:"ไม่มีพนักงานในตัวกรองนี้ — ลองเลือก “ทั้งหมด”"}</div>`;
      $("#pList").querySelectorAll(".p-open").forEach(b=>b.onclick=()=>selectEmployee(b.dataset.emp));
      $("#pList").querySelectorAll(".p-cal").forEach(b=>b.onclick=(e)=>{ e.stopPropagation(); openAttendanceCalendar(b.dataset.emp); });
      $("#pList").querySelectorAll(".p-on").forEach(b=>b.onclick=(e)=>{ e.stopPropagation(); void withBtn(b,()=>reactivate(state.empById[b.dataset.emp])); });
      $("#pList").querySelectorAll(".p-menu").forEach(b=>b.onclick=(e)=>{ e.stopPropagation(); openRowMenu(e.clientX, e.clientY, menuFor(b.dataset.emp)); });
      $("#pList").querySelectorAll(".p-emp").forEach(row=>{
        row.onclick=(event)=>{ if(!event.target.closest("button,a,input,select,textarea")) selectEmployee(row.dataset.emp); };
        row.onkeydown=(event)=>{ if(event.key==="Enter"||event.key===" "){ event.preventDefault(); selectEmployee(row.dataset.emp); } };
        attachRowMenu(row, menuFor(row.dataset.emp));
      });
    };
    const drawMode=()=>{
      $("#pModes").querySelectorAll("[data-mode]").forEach(b=>b.classList.toggle("active",b.dataset.mode===_peopleMode));
      const box=$("#pModeBody");
      if(_peopleMode==="advance"){
        box.innerHTML=advItems.length?advItems.map((i,idx)=>peopleRow(i,idx,"adv")).join(""):`<div class="empty">ยังไม่มีคำขอเบิกเงิน</div>`;
        box.querySelectorAll("[data-ap]").forEach(b=>b.onclick=()=>decideAdvance(b.dataset.ap,"approved"));
        box.querySelectorAll("[data-rj]").forEach(b=>b.onclick=()=>decideAdvance(b.dataset.rj,"rejected"));
        box.querySelectorAll("[data-paid]").forEach(b=>b.onclick=()=>markAdvancePaid(b.dataset.paid));
        attachButtonMenu(box,".people-req-row");
        return;
      }
      const items=(_peopleMode==="leave"?leaveItems:timeItems).filter(i=>i.status==="pending");
      const extra=_peopleMode==="ot"?`<div class="toolbar" style="margin-bottom:10px"><button class="btn sub sm" id="pGoRules">ตั้งค่า OT / วันหยุด / ตัวคูณ ›</button><button class="btn ok sm" id="pAddOt">บันทึก OT</button></div>`:"";
      let after="";
      if(_peopleMode==="leave"){
        const q=usageD.quota||{}, rows=usageD.rows||[];
        const cell=(u,qt)=>qt?`${fmtInt(u||0)}<span class="sub"> /${fmtInt(qt)}</span>`:fmtInt(u||0);
        after=`<div style="margin-top:14px"><div class="sub" style="margin:0 0 6px;font-weight:600">โควตาวันลา (ปีนี้)</div>
          <table><thead><tr><th>พนักงาน</th><th class="num">ป่วย</th><th class="num">กิจ</th><th class="num">อื่นๆ</th></tr></thead>
          <tbody>${rows.length?rows.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td>
            <td class="num">${cell(r.usedSick,q.sick)}</td><td class="num">${cell(r.usedPersonal,q.personal)}</td>
            <td class="num">${fmtInt((r.usedOther||0)+(r.usedVacation||0))}</td></tr>`).join(""):`<tr><td colspan="4"><div class="empty">ไม่มีข้อมูลโควตา</div></td></tr>`}</tbody></table></div>`;
      }
      box.innerHTML=extra+(items.length?items.map((i,idx)=>peopleRow(i,idx)).join(""):`<div class="empty">ไม่มีคำขอรออนุมัติ</div>`)+after;
      box.querySelectorAll("[data-ap]").forEach(b=>b.onclick=(e)=>items[+b.dataset.ap].review(e.target,"approved"));
      box.querySelectorAll("[data-rj]").forEach(b=>b.onclick=(e)=>items[+b.dataset.rj].review(e.target,"rejected"));
      attachButtonMenu(box,".people-req-row");
      if($("#pGoRules")) $("#pGoRules").onclick=()=>go("payrules");
      if($("#pAddOt")) $("#pAddOt").onclick=()=>addOvertimeDialog();
    };
    drawList(); drawDetail(); loadPwRequests(); loadIdentityRequests();
    $("#pSearch").oninput=e=>{ drawList(e.target.value); drawDetail(); };
    node.querySelectorAll("[data-profile-filter]").forEach(button=>button.onclick=()=>{ _peopleProfileFilter=button.dataset.profileFilter; node.querySelectorAll("[data-profile-filter]").forEach(x=>x.classList.toggle("active",x===button)); drawList($("#pSearch").value); drawDetail(); });
    $("#pAdd").onclick=()=>employeeDialog(null);
    $("#pExport").onclick=()=>exportEmployeesCSV();
  }catch(err){ errorBox(node, err, renderPeople); }
}

/* =================================================================
   EMPLOYEES
   ================================================================= */
async function renderEmployees(){
  const node=$("#page-employees");
  setRouteShell(node,"employees");
  skeleton(node);
  try{
    await loadEmployees(true);
    node.innerHTML=`
      <div id="pwReqPanel"></div>
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">พนักงาน</div><h2>รายชื่อพนักงาน</h2><p>ค้นหา แก้ไขข้อมูล และจัดการสิทธิ์จากรายการเดียว</p></div><div class="directory-count"><b>${fmtInt(state.employees.length)}</b> รายการ</div></div>
      <div class="panel">
        <div class="head">
          <div class="toolbar"><input type="search" id="empSearch" placeholder="ค้นหา ชื่อ / รหัส / แผนก" style="width:260px"></div>
          <div class="spacer"></div>
          <button class="btn sub" id="expEmpBtn">ส่งออก Excel</button>
          <button class="btn" id="addEmpBtn">+ เพิ่มพนักงาน</button>
        </div>
        <div class="body flush"><table id="empTable">
          <thead><tr><th>พนักงาน</th><th>รหัสผ่าน</th><th>ตำแหน่ง / แผนก</th><th>กติกาลงเวลา</th><th>สถานะ</th><th data-nosort>จัดการ</th></tr></thead>
          <tbody id="empRows"></tbody></table>
          <div class="pager" id="empPager" style="display:none"></div>
        </div>
      </div>`;
    const PAGE=15; let page=1;
    const draw=(q="")=>{
      q=q.trim().toLowerCase();
      const all=state.employees
        .filter(e=>!q || (e.id+e.name+(e.role||"")+(e.department||"")).toLowerCase().includes(q))
        .sort((a,b)=> (a.status===b.status)? a.id.localeCompare(b.id) : (a.status==="active"?-1:1));
      const tb=$("#empRows"), pager=$("#empPager");
      if(!all.length){ tb.innerHTML=`<tr><td colspan="6"><div class="empty">ไม่พบพนักงาน</div></td></tr>`; pager.style.display="none"; return; }
      const pages=Math.ceil(all.length/PAGE); if(page>pages)page=pages; if(page<1)page=1;
      const rows=all.slice((page-1)*PAGE, page*PAGE);
      if(pages>1){ pager.style.display="flex";
        pager.innerHTML=`<span>แสดง ${(page-1)*PAGE+1}–${Math.min(page*PAGE,all.length)} จาก ${all.length} คน</span>
          <button id="empPrev" ${page<=1?"disabled":""}>‹ ก่อนหน้า</button><span>หน้า ${page}/${pages}</span><button id="empNext" ${page>=pages?"disabled":""}>ถัดไป ›</button>`;
        pager.querySelector("#empPrev").onclick=()=>{page--;draw(q);};
        pager.querySelector("#empNext").onclick=()=>{page++;draw(q);};
      } else pager.style.display="none";
      tb.innerHTML=rows.map(e=>`
        <tr data-id="${esc(e.id)}">
          <td class="person">${esc(e.name)}<span class="sub">${esc(e.id)} · ${e.nationalId&&e.phone?"ข้อมูลติดต่อครบ":"รอยืนยันข้อมูลติดต่อ"}</span></td>
          <td>${(()=>{const pw=e.password;
            if(!pw) return '<span class="sub">•••• ซ่อนไว้</span>';
            if(/^(pbkdf2|scrypt|argon2|\$2[aby]\$)/i.test(pw)) return '<span class="badge"><span class="dot"></span>ตั้งรหัสแล้ว</span>';
            return `<code style="font-size:14px">${esc(pw)}</code>`;})()}</td>
          <td>${esc(e.role||"—")}<span class="sub">${esc(e.department||"")}</span></td>
          <td>${e.locationRequired?'<span class="badge blue">บังคับ GPS</span>':'<span class="badge grey">ไม่บังคับ</span>'}</td>
          <td>${e.lastWorkDate?`<span class="badge amber" title="วันทำงานวันสุดท้าย">ลาออก ${fmtDate(e.lastWorkDate)}</span>`:e.status==="active"?'<span class="badge"><span class="dot"></span>ใช้งาน</span>':'<span class="badge grey">ปิดใช้งาน</span>'}</td>
          <td><div class="row-actions">
            <button class="btn sub sm" data-edit="${esc(e.id)}">แก้ไข</button>
            <button class="btn ghost sm" data-reset="${esc(e.id)}">รีเซ็ตรหัส</button>
            ${e.status==="active"?`<button class="btn danger sm" data-off="${esc(e.id)}">ปิดใช้งาน</button>`:""}
            ${state.role==="owner"&&hasBackendCapability("employeeDelete")?`<button class="btn ghost sm" data-delete="${esc(e.id)}" title="ลบถาวรเฉพาะพนักงานที่ยังไม่มีประวัติ">ลบถาวร</button>`:""}
          </div></td>
        </tr>`).join("");
      tb.querySelectorAll("[data-edit]").forEach(b=>b.onclick=()=>employeeDialog(state.empById[b.dataset.edit]));
      tb.querySelectorAll("[data-reset]").forEach(b=>b.onclick=()=>resetPassword(state.empById[b.dataset.reset]));
      tb.querySelectorAll("[data-off]").forEach(b=>b.onclick=()=>deactivate(state.empById[b.dataset.off]));
      tb.querySelectorAll("[data-delete]").forEach(b=>b.onclick=()=>deleteEmployee(state.empById[b.dataset.delete]));
      tb.querySelectorAll("tr[data-id]").forEach(tr=>{ const e=state.empById[tr.dataset.id]; if(!e) return;
        attachRowMenu(tr, [
          {label:"แก้ไขข้อมูล", fn:()=>employeeDialog(e)},
          {label:"กำหนดเวลาเข้า–ออก", fn:()=>shiftDialog(e)},
          {label:"รีเซ็ตรหัสผ่าน", fn:()=>resetPassword(e)},
          ...(canResign()&&(e.status==="active"||e.lastWorkDate)?[{label:e.lastWorkDate?"แก้ไข / ยกเลิกการลาออก…":"พนักงานลาออก…", fn:()=>resignDialog(e)}]:[]),
          ...(e.status==="active"?[{label:"⛔ ปิดใช้งาน", danger:true, fn:()=>deactivate(e)}]:e.lastWorkDate?[]:[{label:"เปิดใช้งาน", fn:()=>reactivate(e)}]),
          ...(state.role==="owner"&&hasBackendCapability("employeeDelete")?[{label:"ลบถาวร…", danger:true, fn:()=>deleteEmployee(e)}]:[]),
        ]);
      });
      attachSort($("#empTable"));
    };
    draw();
    $("#empSearch").oninput=e=>{ page=1; draw(e.target.value); };
    $("#addEmpBtn").onclick=()=>employeeDialog(null);
    $("#expEmpBtn").onclick=()=>exportEmployeesCSV();
    loadPwRequests();
  }catch(err){ errorBox(node, err, renderEmployees); }
}

async function loadPwRequests(){
  const panel=$("#pwReqPanel"); if(!panel) return;
  try{
    const data=await api("admin_list_password_requests");
    const reqs=data.requests||[];
    if(!reqs.length){ panel.innerHTML=""; return; }
    panel.innerHTML=`<div class="panel" style="border-left:3px solid #e0a800">
      <div class="head"><b>คำขอรีเซ็ตรหัสผ่าน</b> <span class="badge blue">${fmtInt(reqs.length)}</span></div>
      <div class="body flush"><table><thead><tr><th>พนักงาน</th><th>ขอเมื่อ</th><th></th></tr></thead>
      <tbody>${reqs.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td>
        <td>${fmtDateTime(r.requestedAt)}</td>
        <td><div class="row-actions"><button class="btn ok sm" data-pwr="${esc(r.requestId)}" data-emp="${esc(r.employeeId)}">ออกรหัสใหม่</button></div></td></tr>`).join("")}</tbody></table></div></div>`;
    panel.querySelectorAll("[data-pwr]").forEach(b=>b.onclick=()=>issueResetForRequest(b.dataset.emp, b.dataset.pwr));
  }catch(_){ panel.innerHTML=""; }
}
async function loadIdentityRequests(){
  const panel=$("#identityReqPanel"); if(!panel) return;
  if(!hasBackendCapability("employeeIdentity")){
    panel.innerHTML=`<div class="notice blue"><b>การยืนยันข้อมูลจากแอปพนักงาน ใช้ได้หลังอัปเดตระบบหลังบ้าน</b><br><span class="sub">ระบบหลังบ้านที่เชื่อมต่ออยู่ยังเป็นรุ่นเก่า จึงยังไม่แสดงคำขอ</span></div>`;
    return;
  }
  try{
    const data=await api("admin_list_identity_requests"); const rows=data.requests||[];
    if(!rows.length){ panel.innerHTML=""; return; }
    panel.innerHTML=`<section class="panel" style="border-left:3px solid var(--amber)"><div class="head"><div><h2>ยืนยันข้อมูลพนักงาน</h2><span class="sub">ข้อมูลจากแอปพนักงานต้องอนุมัติก่อนบันทึกจริง</span></div><div class="spacer"></div><span class="badge amber">${fmtInt(rows.length)} รอตรวจ</span></div><div class="body flush"><table><thead><tr><th>พนักงาน</th><th>เลขบัตรประชาชน</th><th>เบอร์โทรศัพท์</th><th>ส่งเมื่อ</th><th></th></tr></thead><tbody>${rows.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td><td style="font-variant-numeric:tabular-nums">${esc(r.nationalId)}</td><td>${esc(r.phone||"—")}</td><td>${fmtDateTime(r.submittedAt)}</td><td><div class="row-actions"><button class="btn ok sm" data-id-ok="${esc(r.requestId)}">อนุมัติ</button><button class="btn danger sm" data-id-no="${esc(r.requestId)}">ปฏิเสธ</button></div></td></tr>`).join("")}</tbody></table></div></section>`;
    panel.querySelectorAll("[data-id-ok]").forEach(b=>b.onclick=()=>reviewIdentityRequest(b,"approved"));
    panel.querySelectorAll("[data-id-no]").forEach(b=>b.onclick=()=>reviewIdentityRequest(b,"rejected"));
  }catch(err){ panel.innerHTML=`<div class="notice">โหลดคำขอยืนยันข้อมูลไม่ได้: ${esc(err.message||"")}</div>`; }
}
async function reviewIdentityRequest(btn, decision){
  if(decision==="rejected"&&!await confirmDialog("ปฏิเสธข้อมูลพนักงาน","ปฏิเสธคำขอนี้? พนักงานจะสามารถส่งข้อมูลใหม่ได้",{danger:true,okText:"ปฏิเสธ"})) return;
  await withBtn(btn,async()=>{
    try{ await api("admin_review_identity_request",{requestId:btn.dataset[decision==="approved"?"idOk":"idNo"],decision}); toast(decision==="approved"?"อนุมัติและบันทึกข้อมูลแล้ว":"ปฏิเสธคำขอแล้ว","good"); await loadEmployees(true); renderPeople(); }
    catch(err){ toast(err.message,"bad"); }
  });
}
async function issueResetForRequest(employeeId, requestId){
  const emp=state.empById[employeeId];
  if(!await confirmDialog("ออกรหัสผ่านใหม่", `สุ่มรหัสผ่านใหม่ให้ <b>${esc(emp?emp.name:employeeId)}</b> (${esc(employeeId)})?`, {okText:"ออกรหัสใหม่"})) return;
  try{ const data=await api("admin_reset_employee_password",{employeeId, requestId, reviewer:state.reviewer||"Admin"});
    showSecret("ออกรหัสผ่านใหม่แล้ว", [["รหัสพนักงาน", employeeId],["รหัสผ่าน", data.temporaryPassword]], "รหัสเดิมใช้ไม่ได้แล้ว · ส่งรหัสใหม่นี้ให้พนักงาน", {name:emp?.name,gps:emp?.locationRequired!==false});
    softReload();
  }catch(err){ toast(err.message,"bad"); }
}

async function employeeOnboardingDialog(){
  let hasSite=null; // null = unknown, so no warning
  const draft={name:"",role:"",department:"",nationalId:"",phone:"",password:"",locationRequired:true,kind:"",taxId:"",wht:"3",payBasis:"monthly",baseRate:"",standardHours:"8",otEnabled:true,otMultiplier:"1.5",daysPerMonth:"30",sso:true};
  let syncSites=()=>{};
  const checkSites=()=>api("admin_list_sites").then(d=>{ hasSite=(d.sites||[]).some(x=>x.active!==false); syncSites(); }).catch(()=>{});
  const readIdentity=()=>{
    draft.name=$("#obName").value.trim(); draft.role=$("#obRole").value.trim();
    draft.department=$("#obDept").value.trim();
    draft.nationalId=$("#obNationalId").value.replace(/[^0-9]/g,""); draft.phone=$("#obPhone").value.trim();
    draft.password=$("#obPass").value.trim(); draft.locationRequired=$("#obLoc").checked;
    draft.taxId=$("#obTaxId").value.replace(/[^0-9]/g,""); draft.wht=$("#obWht").value;
    return draft.name;
  };
  const showIdentity=()=>{
    const body=el(`<div><div class="flow-steps"><span class="step"><span class="n">1</span>ชื่อและประเภท</span><span class="line"></span><span class="step"><span class="n">2</span>ค่าจ้าง</span></div></div>`);
    body.append(field("ชื่อ-นามสกุล",`<input id="obName" type="text" value="${esc(draft.name)}" autocomplete="name" required>`));
    const kinds=el(`<div class="field"><label id="obKindLabel">ประเภท</label><div class="ob-kinds" id="obKinds" tabindex="-1" role="group" aria-labelledby="obKindLabel">${[["daily","รายวัน","จ่ายตามวันที่มาทำงาน"],["monthly","รายเดือน","เงินเดือนเท่ากันทุกเดือน"],["outsource","ผู้รับเหมา","หัก ณ ที่จ่าย · ออกเป็นบิล"]].map(k=>`<button type="button" data-ob-kind="${k[0]}" aria-pressed="${draft.kind===k[0]}"><b>${k[1]}</b><small>${k[2]}</small></button>`).join("")}</div></div>`);
    const outs=el(`<div class="grid2 ob-outs"${draft.kind==="outsource"?"":" hidden"}><div class="field"><label for="obTaxId">เลขผู้เสียภาษี (ถ้ามี)</label><input id="obTaxId" inputmode="numeric" maxlength="17" value="${esc(draft.taxId)}" placeholder="13 หลัก"></div><div class="field"><label for="obWht">หัก ณ ที่จ่าย (%)</label><input id="obWht" type="number" min="0" max="15" step="0.5" value="${esc(draft.wht)}"><small>0 = ไม่หัก · ไม่หักประกันสังคม</small></div></div>`);
    kinds.querySelectorAll("[data-ob-kind]").forEach(b=>b.onclick=()=>{ if(draft.kind!==b.dataset.obKind){ draft.kind=b.dataset.obKind; draft.payBasis=draft.kind==="monthly"?"monthly":"daily"; } kinds.querySelectorAll("[data-ob-kind]").forEach(x=>x.setAttribute("aria-pressed",String(x===b))); outs.hidden=draft.kind!=="outsource"; });
    body.append(kinds,outs);
    body.append(el(`<label class="check"><input type="checkbox" id="obLoc" ${draft.locationRequired?"checked":""}> ต้องอยู่ที่ร้านจึงเช็กอินได้ (ใช้ GPS มือถือ)</label>`));
    const warn=el(`<div class="notice amber ob-site" hidden><span>${state.role==="owner"?"ร้านยังไม่มีจุดเช็กอิน พนักงานคนนี้จะเช็กอินไม่ได้จนกว่าจะตั้งจุด":"ร้านยังไม่มีจุดเช็กอิน พนักงานคนนี้จะเช็กอินไม่ได้ · แจ้งเจ้าของร้านให้ตั้งจุดก่อน"}</span>${state.role==="owner"?'<button type="button" class="btn sub sm" id="obSite">ตั้งจุดเช็กอิน</button>':""}</div>`);
    body.append(warn);
    const loc=body.querySelector("#obLoc"), syncWarn=()=>{ warn.hidden=!(hasSite===false&&loc.checked); };
    loc.onchange=syncWarn; syncWarn();
    // Setting the site replaces this window; come back with what was typed.
    if(warn.querySelector("#obSite")) warn.querySelector("#obSite").onclick=()=>{ readIdentity(); siteDialog(null); modalCloseHook=()=>setTimeout(()=>{ showIdentity(); void checkSites(); },0); };
    syncSites=syncWarn;
    const more=el(`<details class="ob-more"${draft.nationalId||draft.phone||draft.role||draft.department||draft.password?" open":""}><summary>ข้อมูลเพิ่มเติม · ไม่กรอกตอนนี้ก็ได้</summary></details>`);
    const identity=el(`<div class="grid2"></div>`);
    identity.append(field("เบอร์โทรศัพท์",`<input id="obPhone" type="tel" maxlength="20" value="${esc(draft.phone)}" placeholder="เช่น 0812345678">`),field("เลขบัตรประชาชน",`<input id="obNationalId" type="text" inputmode="numeric" maxlength="17" value="${esc(draft.nationalId)}" placeholder="13 หลัก">`,"พนักงานกรอกเองในแอปทีหลังได้"),
      field("ตำแหน่ง",`<input id="obRole" type="text" value="${esc(draft.role)}" placeholder="เช่น พนักงานขาย">`),field("แผนก",`<input id="obDept" type="text" value="${esc(draft.department)}">`),
      field("รหัสผ่านเข้าแอป",`<input id="obPass" type="text" value="${esc(draft.password)}" autocomplete="new-password" placeholder="เว้นว่างให้ระบบสุ่ม">`));
    more.append(identity); body.append(more);
    const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
    const next=el(`<button class="btn">ต่อไป: ค่าจ้าง</button>`); next.onclick=()=>{ if(!readIdentity()){fieldBad("#obName","กรอกชื่อพนักงานก่อน",body);return;} if(!draft.kind){fieldBad("#obKinds","เลือกประเภท: รายวัน รายเดือน หรือผู้รับเหมา",body);return;} if(draft.kind==="outsource"){ if(draft.taxId&&!validThaiId(draft.taxId)){fieldBad("#obTaxId","เลขผู้เสียภาษีไม่ถูกต้อง");return;} const w=Number(draft.wht); if(draft.wht===""||!(w>=0&&w<=15)){fieldBad("#obWht","ต้องอยู่ระหว่าง 0–15%");return;} } if(draft.nationalId&&!/^\d{13}$/.test(draft.nationalId)){fieldBad("#obNationalId","เลขบัตรประชาชนต้องมี 13 หลัก หรือเว้นไว้ก่อน",body);return;} if(draft.nationalId&&!validThaiId(draft.nationalId)){fieldBad("#obNationalId","เลขบัตรประชาชนไม่ถูกต้อง (เลขหลักสุดท้ายไม่ตรง) · ตรวจอีกครั้งหรือเว้นไว้ก่อน",body);return;} if(draft.phone&&!PHONE_RE.test(draft.phone)){fieldBad("#obPhone","รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง · ใช้ตัวเลข 7–20 หลัก เช่น 0812345678",body);return;} closeModal(); showPay(); };
    openModal("เพิ่มพนักงาน · ขั้นที่ 1 จาก 2",body,[cancel,next]);
  };
  const showPay=()=>{
    const body=el(`<div><div class="flow-steps"><span class="step"><span class="n">1</span>ชื่อและประเภท</span><span class="line"></span><span class="step"><span class="n">2</span>ค่าจ้าง</span></div><p class="ob-who"><b>${esc(draft.name)}</b> · ${({daily:"รายวัน",monthly:"รายเดือน",outsource:"ผู้รับเหมา"})[draft.kind]}</p></div>`);
    const grid=el(`<div class="grid2"></div>`); grid.append(field("ค่าจ้าง",`<input id="obRate" type="number" inputmode="decimal" min="0.01" step="0.01" value="${esc(draft.baseRate)}">`,`<span id="obRateHelp"></span>`),field("คิดค่าจ้างตั้งแต่วันที่",`<input id="obEff" type="date" value="${esc(draft.effectiveFrom||"")}">`,"เวลาทำงานก่อนวันนี้จะไม่ได้เงิน"));
    const since=el(`<div class="field"><span>พนักงานคนนี้</span><div class="ob-since" id="obSince" role="group" aria-label="เริ่มงานเมื่อไร"><button type="button" data-since="old"><b>ทำงานอยู่ก่อนแล้ว</b><small>คิดตั้งแต่ต้นเดือนนี้ ลงเวลาย้อนหลังได้</small></button><button type="button" data-since="new"><b>เพิ่งเริ่มงาน</b><small>คิดตั้งแต่วันนี้ หรือเลือกวันเอง</small></button></div></div>`);
    const mark=()=>since.querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.since===draft.since)));
    since.querySelectorAll("button").forEach(b=>b.onclick=()=>{ draft.since=b.dataset.since; $("#obEff").value=draft.since==="old"?todayISO().slice(0,8)+"01":todayISO(); mark(); }); mark();
    body.append(since,grid);
    if(draft.kind!=="outsource") body.append(ssoTick("obSso",draft.sso));
    const weekFor={employeeId:""}, week=draft.kind==="monthly"&&["owner","manager","finance"].includes(state.role)?payWeekChoice(weekFor):null; if(week) body.append(week.box);
    const more=el(`<details class="ob-more"><summary><span>เวลาทำงานและ OT</span> <span class="sub" id="obPayPreview"></span></summary></details>`), adv=el(`<div class="grid2"></div>`);
    adv.append(field("เวลาเข้างาน",`<input id="obIn" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(draft.shIn||"")}">`,"เว้นว่าง = เวลาร้าน"),field("เวลาเลิกงาน",`<input id="obOut" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(draft.shOut||"")}">`,"เว้นว่าง = เวลาร้าน"),field("คิดค่าจ้างแบบ",`<select id="obBasis">${draft.kind==="monthly"?'<option value="monthly">รายเดือน</option>':`<option value="daily">รายวัน</option><option value="hourly">รายชั่วโมง</option>${draft.kind==="outsource"?'<option value="monthly">รายเดือน</option>':""}`}</select>`),field("ชั่วโมงทำงานต่อวัน",`<input id="obHours" type="number" min="1" max="24" step="0.5" value="${esc(draft.standardHours)}">`),field("ค่า OT กี่เท่า",`<input id="obOtMul" type="number" min="1" step="0.25" value="${esc(draft.otMultiplier)}">`),field("วันที่ใช้หารเงินเดือน",`<input id="obDays" type="number" min="1" max="31" step="1" value="${esc(draft.daysPerMonth)}">`));
    more.append(adv,el(`<label class="check"><input type="checkbox" id="obOt" ${draft.otEnabled?"checked":""}> พนักงานคนนี้ได้ค่า OT</label>`)); body.append(more);
    const back=el(`<button class="btn sub">ย้อนกลับ</button>`); back.onclick=()=>{ if($("#obSso")) draft.sso=$("#obSso").checked; draft.shIn=$("#obIn").value; draft.shOut=$("#obOut").value; draft.payBasis=$("#obBasis").value; draft.baseRate=$("#obRate").value; draft.standardHours=$("#obHours").value; draft.otMultiplier=$("#obOtMul").value; draft.daysPerMonth=$("#obDays").value; draft.otEnabled=$("#obOt").checked; draft.effectiveFrom=$("#obEff").value; closeModal(); showIdentity(); };
    const save=el(`<button class="btn">สร้างพนักงาน</button>`);
    save.onclick=()=>withBtn(save,async()=>{
      const baseRate=Number($("#obRate").value), standardHours=Number($("#obHours").value), otMultiplier=Number($("#obOtMul").value), daysPerMonth=Number($("#obDays").value);
      if(!Number.isFinite(baseRate)||baseRate<=0){fieldBad("#obRate","อัตราค่าจ้างต้องมากกว่า 0 บาท");return;}
      if(!Number.isFinite(standardHours)||standardHours<=0){fieldBad("#obHours","ชั่วโมงทำงานต่อวันต้องมากกว่า 0");return;}
      const effectiveFrom=$("#obEff").value; if(!effectiveFrom){fieldBad("#obEff","เลือกว่าทำงานอยู่ก่อนแล้ว หรือเพิ่งเริ่มงาน");return;}
      const shIn=$("#obIn").value.trim(), shOut=$("#obOut").value.trim();
      if((shIn||shOut)&&!(/^\d{2}:\d{2}$/.test(shIn)&&/^\d{2}:\d{2}$/.test(shOut)&&shOut>shIn)){fieldBad("#obOut","กรอกเวลาเข้าและเลิกงานให้ครบ และเลิกหลังเข้าในวันเดียวกัน");return;}
      if(week&&!week.ready(body)) return;
      { const warn=rateLooksWrong($("#obBasis").value,baseRate); if(warn&&!confirm(warn)) return; }
      try{
        const created=await api("admin_upsert_employee",{name:draft.name,role:draft.role,department:draft.department,nationalId:draft.nationalId,phone:draft.phone,locationRequired:draft.locationRequired,employmentType:draft.kind==="outsource"?"outsource":"employee",...(draft.kind==="outsource"?{taxId:draft.taxId,outsourceWhtRate:Number(draft.wht)}:{ssoEnabled:$("#obSso").checked}),password:draft.password,updatedBy:state.reviewer||"Admin"});
        const employeeId=created.employee?.id;
        let payWarning="";
        try{ await api("admin_upsert_pay_rule",{employeeId,payBasis:$("#obBasis").value,baseRate,standardHours,otEnabled:$("#obOt").checked,otMultiplier,daysPerMonth,effectiveFrom,updatedBy:state.reviewer||"Admin"}); }
        catch(err){ payWarning="สร้างบัญชีแล้ว แต่บันทึกค่าจ้างไม่สำเร็จ: "+err.message; }
        if(shIn) try{ await api("admin_save_shift",{employeeId,start:shIn,end:shOut,from:effectiveFrom}); }
        catch(err){ payWarning=(payWarning?payWarning+" · ":"สร้างบัญชีแล้ว แต่")+"บันทึกเวลาเข้า–ออกไม่สำเร็จ: "+err.message; }
        if(week?.on()&&!payWarning) try{ weekFor.employeeId=employeeId; await week.save(body); }
        catch(err){ payWarning="สร้างบัญชีแล้ว แต่ตั้งจ่ายทุกสัปดาห์ไม่สำเร็จ: "+err.message; }
        closeModal(); await loadEmployees(true); softReload();
        showSecret("เพิ่ม "+draft.name+" แล้ว",[["รหัสพนักงาน",employeeId||"—"],["รหัสผ่าน",created.initialPassword||draft.password||"—"]],payWarning||(hasSite===false&&draft.locationRequired?"ร้านยังไม่มีจุดเช็กอิน พนักงานจะเช็กอินไม่ได้จนกว่าจะตั้งจุดที่หน้า “ตั้งค่า”":""),{name:draft.name,gps:draft.locationRequired});
        if(payWarning) toast(payWarning,"bad");
      }catch(err){ toast(err.message,"bad"); }
    });
    openModal("เพิ่มพนักงาน · ขั้นที่ 2 จาก 2",body,[back,save]);
    $("#obBasis").value=draft.payBasis;
    const syncPayCopy=()=>{
      const basis=$("#obBasis").value;
      const copy={monthly:["เงินเดือนต่อเดือน (บาท)","ยอดเต็มก่อนหักประกันสังคมและภาษี","เช่น 18000"],daily:["ค่าจ้างต่อวัน (บาท)","จ่ายตามวันที่มาทำงาน","เช่น 450"],hourly:["ค่าจ้างต่อชั่วโมง (บาท)","จ่ายตามชั่วโมงที่ทำงาน","เช่น 60"]}[basis]||[];
      body.querySelector('label[for="obRate"]').textContent=copy[0]; $("#obRateHelp").textContent=copy[1]; $("#obRate").placeholder=copy[2];
      body.querySelector("#obDays").closest(".field").hidden=basis!=="monthly";
      $("#obPayPreview").textContent=`วันละ ${$("#obHours").value||"—"} ชม. · ${$("#obOt").checked?"OT × "+($("#obOtMul").value||"—"):"ไม่มี OT"}`;
    };
    if(week){ const feed=()=>{ weekFor.history=[{effectiveFrom:$("#obEff").value}]; week.show("monthly",Number($("#obRate").value||0)); }; ["#obRate","#obEff"].forEach(q=>$(q).addEventListener("input",feed)); body.querySelectorAll("[data-since]").forEach(b=>b.addEventListener("click",feed)); feed(); }
    $("#obBasis").onchange=syncPayCopy; ["#obHours","#obOtMul","#obOt"].forEach(q=>$(q).addEventListener("input",syncPayCopy)); syncPayCopy();
  };
  showIdentity(); void checkSites();
}

// Thai national ID: 13 digits, last digit = (11 - Σ digit_i × (13 - i)) mod 11, mod 10.
function validThaiId(id){ if(!/^\d{13}$/.test(id)) return false; let s=0; for(let i=0;i<12;i++) s+=Number(id[i])*(13-i); return (11-s%11)%10===Number(id[12]); }
const PHONE_RE=/^[0-9+()\-\s]{7,20}$/;
// A rate that does not fit the chosen pay type is almost always a slip (e.g.
// switching monthly → daily and keeping 12,000). Ask before saving it.
function rateLooksWrong(basis,rate){
  if(basis==="daily"&&rate>3000) return `ค่าจ้างรายวัน ${fmtBaht(rate)} ต่อวัน สูงผิดปกติ (เดือนละประมาณ ${fmtBaht(rate*26)}) · ตั้งใจใส่ยอดนี้หรือไม่?`;
  if(basis==="hourly"&&rate>500) return `ค่าจ้างรายชั่วโมง ${fmtBaht(rate)} ต่อชั่วโมง สูงผิดปกติ · ตั้งใจใส่ยอดนี้หรือไม่?`;
  if(basis==="monthly"&&rate<3000) return `เงินเดือน ${fmtBaht(rate)} ต่อเดือน ต่ำผิดปกติ ดูเหมือนเป็นค่าจ้างรายวัน · ตั้งใจใส่ยอดนี้หรือไม่?`;
  return "";
}
// Own working hours (owner 2026-12-24): one person may start and finish at
// times other than the shop's, from a chosen date on.
function shiftEntries(e){ try{ const l=JSON.parse(e?.shifts||"[]"); return Array.isArray(l)?l:[]; }catch(_){ return []; } }
function shiftText(e){
  const list=shiftEntries(e), today=todayISO(), now=list.filter(x=>x.from<=today).pop(), next=list.find(x=>x.from>today);
  const say=x=>x?.start?x.start+"–"+x.end+" น.":"ตามเวลาร้าน";
  return say(now)+(next?" · ตั้งแต่ "+fmtDate(next.from)+" "+say(next):"");
}
async function shiftDialog(emp){
  let s={}, rule=null;
  const [a,b]=await Promise.all([api("admin_get_ot_policy").catch(()=>({})),api("admin_list_pay_rules").catch(()=>({}))]);
  s=a.policy||{}; rule=(b.rules||[]).find(r=>r.employeeId===emp.id);
  const shopIn=normaliseTime(s.shift_start,"09:00"), shopOut=normaliseTime(s.shift_end,"18:00");
  const cur=shiftEntries(emp).pop(), own=!!cur?.start;
  const time=(id,v)=>`<input id="${id}" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(v)}">`;
  const body=el(`<div><p class="ob-who"><b>${esc(emp.name||emp.id)}</b> · ตอนนี้ใช้ ${esc(shiftText(emp))}</p>
    <label class="check"><input type="radio" name="shMode" value="shop" ${own?"":"checked"}> ใช้เวลาร้าน ${esc(shopIn)}–${esc(shopOut)} น.</label>
    <label class="check"><input type="radio" name="shMode" value="own" ${own?"checked":""}> กำหนดเวลาเอง</label></div>`);
  const g=el(`<div class="grid2"></div>`);
  g.append(field("เวลาเข้างาน",time("shIn",own?cur.start:shopIn)),field("เวลาเลิกงาน",time("shOut",own?cur.end:shopOut)));
  body.append(g,field("เริ่มใช้ตั้งแต่วันที่",`<input id="shFrom" type="date" value="${todayISO()}">`,"วันก่อนหน้านี้คิดตามเวลาเดิม"),el('<div class="notice blue" id="shNote"></div>'));
  const isOwn=()=>body.querySelector('[name="shMode"]:checked').value==="own";
  const sync=()=>{
    g.hidden=!isOwn(); const i=$("#shIn",body).value, o=$("#shOut",body).value, mins=pmHM(o)-pmHM(i), std=Number(rule?.standardHours||0);
    $("#shNote",body).innerHTML="<div>สาย OT เบี้ยขยัน และเวลาในแอปของคนนี้ จะคิดจากเวลาที่ตั้ง"+(isOwn()&&mins>0&&rule?.hasRule!==false&&std>0&&mins<std*60?`<br><b>อยู่ร้านวันละ ${fmtHours(mins)} แต่หน้าค่าจ้างตั้งวันทำงานไว้ ${std} ชม. · แก้ให้ตรงกันด้วย ไม่อย่างนั้นอาจถูกนับว่าทำงานไม่ครบ</b>`:"")+"</div>";
  };
  body.addEventListener("input",sync); body.addEventListener("change",sync); sync();
  const cancel=el('<button class="btn sub">ยกเลิก</button>'), save=el('<button class="btn">บันทึกเวลา</button>'); cancel.onclick=closeModal;
  save.onclick=()=>withBtn(save,async()=>{
    const start=isOwn()?$("#shIn",body).value:"", end=isOwn()?$("#shOut",body).value:"", from=$("#shFrom",body).value;
    if(isOwn()&&!/^\d{2}:\d{2}$/.test(start)){ fieldBad("#shIn","กรอกเวลาเข้า เช่น 10:00",body); return; }
    if(isOwn()&&(!/^\d{2}:\d{2}$/.test(end)||end<=start)){ fieldBad("#shOut","เวลาเลิกงานต้องหลังเวลาเข้า ในวันเดียวกัน",body); return; }
    if(!from){ fieldBad("#shFrom","เลือกวันที่เริ่มใช้",body); return; }
    try{ await api("admin_save_shift",{employeeId:emp.id,start,end,from}); closeModal(); toast("บันทึกเวลาทำงานแล้ว","good"); clearApiReadCache(); await loadEmployees(true); softReload(); }
    catch(err){ toast(err.message,"bad"); }
  });
  openModal("กำหนดเวลาเข้า–ออก",body,[cancel,save]);
}
function employeeDialog(emp){
  if(!emp){ void employeeOnboardingDialog(); return; }
  const isEdit=!!emp;
  const body=el(`<div></div>`);
  body.append(
    field("ชื่อ-นามสกุล", `<input id="fName" type="text" value="${esc(emp?.name||"")}" required>`),
    el(`<div class="grid2"></div>`),
  );
  const g=body.querySelector(".grid2");
  g.append(
    field("ตำแหน่ง", `<input id="fRole" type="text" value="${esc(emp?.role||"")}" placeholder="Employee">`),
    field("แผนก", `<input id="fDept" type="text" value="${esc(emp?.department||"")}">`),
  );
  const identity=el(`<div class="grid2"></div>`);
  identity.append(
    field("เลขบัตรประชาชน", `<input id="fNationalId" type="text" inputmode="numeric" maxlength="17" value="${esc(emp?.nationalId||"")}" placeholder="13 หลัก">`, "เก็บในหลังบ้าน ไม่แสดงในแอปพนักงาน"),
    field("เบอร์โทรศัพท์", `<input id="fPhone" type="tel" maxlength="20" value="${esc(emp?.phone||"")}" placeholder="เช่น 0812345678">`),
  );
  body.append(identity);
  body.append(el(`<div class="notice blue">จุดเช็กอินจัดการรวมที่หน้า “ตั้งค่า” ไม่ต้องกำหนดรายพนักงาน</div>`));
  body.append(field(isEdit?"รหัสผ่าน":"รหัสผ่านเริ่มต้น (ถ้าต้องการ)", `<input id="fPw" type="text" value="${esc(emp?.password||"")}" autocomplete="new-password" placeholder="${isEdit?"เว้นว่าง = ไม่เปลี่ยนรหัส":"เว้นว่าง = ระบบสุ่มให้"}">`,
    isEdit?"ใส่รหัสใหม่เมื่อต้องการเปลี่ยน":"ระบบจะแสดงรหัสที่สุ่มให้หลังบันทึก"));
  const outs=emp?.employmentType==="outsource";
  const typeBox=el(`<div class="grid2"><div class="field"><label for="fEmpType">ประเภทการจ้าง</label><select id="fEmpType"><option value="employee">พนักงาน</option><option value="outsource" ${outs?"selected":""}>ผู้รับเหมา (จ้างทำของ)</option></select></div>
    <div class="field outs-only" ${outs?"":"hidden"}><label for="fTaxId">เลขผู้เสียภาษี (13 หลัก)</label><input id="fTaxId" inputmode="numeric" maxlength="17" value="${esc(emp?.taxId||"")}"></div>
    <div class="field outs-only" ${outs?"":"hidden"}><label for="fWht">หัก ณ ที่จ่าย (%) · 0 = ไม่หัก</label><input id="fWht" type="number" min="0" max="15" step="0.5" value="${emp?.outsourceWhtRate??3}"></div>
    <div class="field outs-only sub" ${outs?"":"hidden"} style="align-self:end">ผู้รับเหมา: ใช้ลงเวลา ลา OT เบิก เบี้ยขยันเหมือนพนักงาน · ไม่หักประกันสังคม · ออกเป็นบิลค่าจ้าง</div></div>`);
  body.append(typeBox);
  // Loaded on its own: the staff list never carries account numbers.
  let accOld=null; const accBox=el('<div class="grid2"></div>'); body.append(accBox);
  if(canPayAccounts()) void payAccounts().then(all=>{ if(all&&accBox.isConnected){ accOld=all[emp.id]||{bank:"",accountNo:""}; accBox.append(...payAccountFields("f",accOld)); } });
  const sso=ssoTick("fSso",emp?.ssoEnabled!==false); sso.hidden=outs; body.append(sso);
  typeBox.querySelector("#fEmpType").onchange=e=>{ sso.hidden=e.target.value==="outsource"; typeBox.querySelectorAll(".outs-only").forEach(x=>x.hidden=e.target.value!=="outsource"); };
  const chk=el(`<label class="check"><input type="checkbox" id="fLoc" ${(!emp||emp.locationRequired)?"checked":""}> บังคับ GPS ตอนเช็กอิน</label>`);
  body.append(chk);
  if(isEdit){
    const st=el(`<label class="check"><input type="checkbox" id="fActive" ${emp.status==="active"?"checked":""}> พนักงานใช้งานอยู่</label>`);
    body.append(st);
  }

  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">${isEdit?"บันทึก":"สร้างพนักงาน"}</button>`);
  save.onclick=()=>withBtn(save, async ()=>{
    const name=$("#fName").value.trim();
    if(!name){ fieldBad("#fName","ต้องกรอกชื่อพนักงาน"); return; }
    { const nid=$("#fNationalId").value.replace(/[^0-9]/g,""), ph=$("#fPhone").value.trim();
      if(nid&&!validThaiId(nid)){ fieldBad("#fNationalId",nid.length===13?"เลขบัตรประชาชนไม่ถูกต้อง (เลขหลักสุดท้ายไม่ตรง)":"เลขบัตรประชาชนต้องมี 13 หลัก"); return; }
      if(ph&&!PHONE_RE.test(ph)){ fieldBad("#fPhone","รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง เช่น 0812345678"); return; } }
    const fields={
      name, role:$("#fRole").value.trim(), department:$("#fDept").value.trim(), nationalId:$("#fNationalId").value.replace(/[^0-9]/g,""), phone:$("#fPhone").value.trim(),
      locationRequired:$("#fLoc").checked, password:$("#fPw").value.trim(), updatedBy:state.reviewer||"Admin",
      employmentType:$("#fEmpType").value, taxId:$("#fTaxId").value.replace(/[^0-9]/g,""), outsourceWhtRate:Number($("#fWht").value||0),
    };
    if(fields.employmentType==="outsource"&&fields.taxId&&!validThaiId(fields.taxId)){ fieldBad("#fTaxId","เลขผู้เสียภาษีไม่ถูกต้อง"); return; }
    // Saved only when the tick changed, so others keep following the shop rule.
    if(fields.employmentType!=="outsource"&&typeof emp?.ssoEnabled==="boolean"&&($("#fSso").checked!==emp.ssoEnabled||outs)) fields.ssoEnabled=$("#fSso").checked;
    if(isEdit){ fields.employeeId=emp.id; fields.status=$("#fActive").checked?"active":"inactive"; }
    const acc=accOld&&$("#fAccNo")?payAccountRead("f"):null;
    { const bad=acc&&payAccountError(acc.bank,acc.accountNo); if(bad){ fieldBad(/ธนาคาร$/.test(bad)?"#fBank":"#fAccNo",bad); return; } }
    try{
      const data=await api("admin_upsert_employee", fields);
      if(acc&&(acc.accountNo!==accOld.accountNo||acc.accountNo&&acc.bank!==accOld.bank)) try{ await api("admin_save_pay_account",{employeeId:emp.id,...acc}); }
      catch(err){ toast("บันทึกข้อมูลแล้ว แต่บันทึกเลขบัญชีไม่สำเร็จ: "+err.message,"bad"); return; }
      closeModal();
      await loadEmployees(true); softReload();
      if(!isEdit && data.initialPassword) showSecret("สร้างพนักงานสำเร็จ",
        [["รหัสพนักงาน", data.employee?.id||""],["รหัสผ่าน", data.initialPassword]],
        "แสดงรหัสครั้งนี้เท่านั้น หากลืม ให้ผู้ดูแลรีเซ็ตรหัสใหม่", {name:fields.name,gps:fields.locationRequired});
      else toast("บันทึกพนักงานแล้ว","good");
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal(isEdit?`แก้ไข ${emp.name}`:"เพิ่มพนักงานใหม่", body, [cancel, save]);
}

async function resetPassword(emp){
  if(!await confirmDialog("ตั้งรหัสผ่านใหม่", `สุ่มรหัสผ่านใหม่ให้ <b>${esc(emp.name)}</b> (${esc(emp.id)})?<br>พนักงานต้องใช้รหัสใหม่นี้ในการเข้าสู่ระบบครั้งถัดไป<br><span class="sub">หรือกด “แก้ไข” เพื่อตั้งรหัสที่ต้องการเองก็ได้</span>`, {okText:"สุ่มรหัสใหม่"})) return;
  try{
    const data=await api("admin_reset_employee_password",{employeeId:emp.id});
    showSecret("ตั้งรหัสผ่านใหม่แล้ว", [["รหัสพนักงาน", emp.id],["รหัสผ่าน", data.temporaryPassword]],
      "แสดงรหัสครั้งนี้เท่านั้น หากลืม ให้ผู้ดูแลรีเซ็ตรหัสใหม่", {name:emp.name,gps:emp.locationRequired});
  }catch(err){ toast(err.message,"bad"); }
}

// Resignation: pick the last working day, see the final pay before saving.
// Pay runs to that day, the last pay collects what is left of each advance
// (as far as it covers), and locking that period deactivates the employee.
const canResign=()=>["owner","manager"].includes(state.role);
async function resignDialog(emp){
  const firstOfMonth=d=>d.slice(0,8)+"01", lastOfMonth=d=>{ const [y,m]=d.split("-").map(Number); const p2=n=>String(n).padStart(2,"0"); return `${y}-${p2(m)}-${p2(new Date(y,m,0).getDate())}`; };
  const body=el(`<div class="resign-dialog">
    <p style="margin:0 0 12px;line-height:1.6">ระบบจะคิดค่าจ้าง<b>ถึงวันทำงานวันสุดท้าย</b> วันหลังจากนั้นไม่นับเป็นขาดงาน · เงินเบิกที่ค้างจะ<b>หักทั้งหมดจากค่าจ้างงวดสุดท้าย</b>เท่าที่ค่าจ้างพอ · เมื่อออกสลิปนั้นแล้ว ระบบปิดใช้งานพนักงานให้อัตโนมัติ</p>
    <div class="field"><span>วันทำงานวันสุดท้าย</span><input id="rsDate" type="date" value="${esc(emp.lastWorkDate||todayISO())}"></div>
    <div id="rsPreview" class="resign-preview"><div class="sub">กำลังคำนวณ…</div></div></div>`);
  const preview=body.querySelector("#rsPreview"), dateIn=body.querySelector("#rsDate");
  let seq=0;
  const calc=async()=>{
    const lwd=dateIn.value; if(!lwd){ preview.innerHTML='<div class="sub">เลือกวันที่</div>'; return; }
    const my=++seq; preview.innerHTML='<div class="sub">กำลังคำนวณ…</div>';
    try{
      // Daily staff on weekly pay settle in the Mon–Sun run that holds the last day (owner 2026-12-22).
      let weekly=false; try{ weekly=(await api("admin_get_ot_policy")).policy?.daily_weekly_pay==="true"; }catch(_){}
      let rs=firstOfMonth(lwd), re=lastOfMonth(lwd), grp;
      const [pvM,advData]=await Promise.all([api("admin_preview_payroll",{startDate:rs,endDate:re,whatIfEmployeeId:emp.id,whatIfLastWorkDate:lwd}),api("admin_list_advances")]);
      let pv=pvM, l=(pv.lines||[]).find(x=>x.employeeId===emp.id);
      if(weekly&&l&&String(l.payBasis||"").toLowerCase()==="daily"){
        const d=new Date(lwd+"T00:00:00"), mon=new Date(d); mon.setDate(d.getDate()-((d.getDay()+6)%7)); const sun=new Date(mon); sun.setDate(mon.getDate()+6);
        const iso=x=>`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,"0")}-${String(x.getDate()).padStart(2,"0")}`;
        rs=iso(mon); re=iso(sun); grp="daily";
        pv=await api("admin_preview_payroll",{startDate:rs,endDate:re,payGroup:"daily",whatIfEmployeeId:emp.id,whatIfLastWorkDate:lwd}); l=(pv.lines||[]).find(x=>x.employeeId===emp.id);
      }
      if(my!==seq) return;
      const owed=(advData.advances||[]).filter(a=>a.employeeId===emp.id&&a.status==="paid").reduce((t,a)=>t+Number(a.remaining||0),0);
      const pending=(advData.advances||[]).filter(a=>a.employeeId===emp.id&&["pending","approved"].includes(a.status));
      const gross=l?Number(l.grossPay||0):0, sso=l?Number(l.sso||0):0, wht=l?Number(l.wht||0):0, other=l?Number(l.otherDeduction||0):0;
      const room=Math.max(0,gross-sso-wht-other), take=Math.min(owed,room), net=Math.max(0,room-take), left=Math.max(0,owed-take);
      const row=(k,v,cls="")=>`<div class="rs-row ${cls}"><span>${k}</span><b>${v}</b></div>`;
      preview.innerHTML=`<div class="rs-head">ค่าจ้างงวดสุดท้าย${grp?" (รายสัปดาห์)":""} · ${fmtDate(rs)} – ${fmtDate(re)} (ทำงานถึง ${fmtDate(lwd)})</div>
        ${row("ค่าจ้าง"+(l?` (ทำงาน ${fmtInt(l.workDays||0)} วัน${l.absentDays?` · ขาด ${fmtInt(l.absentDays)} วัน`:""})`:""),fmtBaht(gross))}
        ${sso?row("หักประกันสังคม","−"+fmtBaht(sso)):""}${wht?row("หักภาษี ณ ที่จ่าย","−"+fmtBaht(wht)):""}${other?row("หักอื่นๆ","−"+fmtBaht(other)):""}
        ${owed?row(`หักเงินเบิกคงเหลือ (ค้าง ${fmtBaht(owed)})`,"−"+fmtBaht(take)):""}
        ${row("รับสุทธิ",fmtBaht(net),"total")}
        ${left?`<div class="notice bad" style="margin-top:10px">ค่าจ้างไม่พอหักเงินเบิก · <b>พนักงานต้องคืนเงินสดอีก ${fmtBaht(left)}</b> ก่อนวันสุดท้าย</div>`:""}
        ${pending.length?`<div class="notice amber" style="margin-top:10px">มีคำขอเบิกที่ยังไม่จ่าย ${fmtInt(pending.length)} รายการ · ควรปฏิเสธก่อน</div>`:""}
        ${owed?`<div class="sub" style="margin-top:8px;line-height:1.5">การหักหนี้จากค่าจ้างควรมีหนังสือยินยอมที่พนักงานลงชื่อ</div>`:""}
        <div class="sub" style="margin-top:6px">ยอดประมาณการ · ยอดจริงตามวันออกสลิป · จ่ายพร้อมรอบเงินเดือนปกติ</div>`;
    }catch(err){ if(my===seq) preview.innerHTML=`<div class="notice bad">${esc(err.message)}</div>`; }
  };
  dateIn.onchange=calc;
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  const btns=[cancel];
  if(emp.lastWorkDate){ const undo=el('<button class="btn sub">ยกเลิกการลาออก</button>'); undo.onclick=()=>withBtn(undo,async()=>{ try{ await api("admin_set_last_work_date",{employeeId:emp.id,lastWorkDate:""}); closeModal(); await loadEmployees(true); softReload(); toast("ยกเลิกการลาออกแล้ว","good"); }catch(err){ toast(err.message,"bad"); } }); btns.push(undo); }
  const save=el('<button class="btn danger">บันทึกการลาออก</button>');
  save.onclick=()=>withBtn(save,async()=>{ const lwd=dateIn.value; if(!lwd){ fieldBad("#rsDate","เลือกวันที่",body); return; }
    try{ await api("admin_set_last_work_date",{employeeId:emp.id,lastWorkDate:lwd}); closeModal(); await loadEmployees(true); softReload(); toast(`บันทึกแล้ว · ${emp.name} ทำงานวันสุดท้าย ${fmtDate(lwd)}`,"good"); }catch(err){ toast(err.message,"bad"); } });
  btns.push(save);
  openModal(`พนักงานลาออก · ${emp.name}`, body, btns);
  calc();
}
async function reactivate(emp){
  try{
    await api("admin_upsert_employee",{employeeId:emp.id, name:emp.name, role:emp.role||"Employee",
      department:emp.department||"", status:"active", locationRequired:emp.locationRequired, updatedBy:state.reviewer||"Admin"});
    await loadEmployees(true); softReload(); toast("เปิดใช้งาน "+emp.name+" แล้ว","good");
  }catch(err){ toast(err.message,"bad"); }
}
async function deactivate(emp){
  if(!await confirmDialog("ปิดใช้งานพนักงาน", `ปิดใช้งาน <b>${esc(emp.name)}</b>?<br>ประวัติเวลางาน เงินเดือน และบันทึกการใช้งานจะยังอยู่ครบ<br>เปิดกลับได้ทุกเมื่อ ด้วยปุ่ม <b>เปิดใช้งาน</b> ในแถวของพนักงาน`, {danger:true, okText:"ปิดใช้งาน"})) return;
  try{
    await api("admin_upsert_employee",{employeeId:emp.id, name:emp.name, role:emp.role||"Employee",
      department:emp.department||"", status:"inactive", locationRequired:emp.locationRequired, updatedBy:state.reviewer||"Admin"});
    await loadEmployees(true); softReload(); toast("ปิดใช้งานแล้ว","good");
  }catch(err){ toast(err.message,"bad"); }
}

// A password the owner must type each time. A real password box makes the browser
// fill it in, and put the saved user name in the search box behind it.
function typedSecret(id){
  const hide=window.CSS?.supports?.("-webkit-text-security","disc");
  return `<input id="${id}" type="${hide?"text":"password"}" class="typed-secret" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true">`;
}
async function deleteEmployee(emp){
  if(state.role!=="owner"){ toast("เฉพาะเจ้าของร้านเท่านั้นที่ลบพนักงานถาวรได้", "bad"); return; }
  if(!hasBackendCapability("employeeDelete")){ toast("ลบถาวรใช้ได้หลังอัปเดตระบบหลังบ้าน — ตอนนี้ใช้ “ปิดใช้งาน” ได้ตามปกติ", "bad"); return; }
  // Ask the server first what would block the delete, and say it before the
  // owner types anything. People with payroll/leave/OT/advance history are
  // deactivated instead (their records stay for audit).
  let check=null;
  try{ check=await api("admin_employee_delete_check",{employeeId:emp.id}); }catch(_){ check=null; }
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  if(check&&!check.canDelete){
    const body=el(`<div><div class="notice amber"><b>ลบถาวรไม่ได้</b> เพราะ ${esc(emp.name)} มีประวัติที่ต้องเก็บไว้เป็นหลักฐาน:<ul style="margin:8px 0 0 18px">${check.blockers.map(b=>`<li>${esc(b.label)} ${fmtInt(b.count)} รายการ</li>`).join("")}</ul></div>
      <p class="sub" style="line-height:1.6;margin:10px 0 0">รายการที่เคยลบหรือปฏิเสธไปแล้ว (เช่น OT, เงินเบิก) ระบบยังเก็บไว้เป็นหลักฐานและนับรวมด้วย · พนักงานที่เคยมีรายการเงินหรือ OT จึงลบถาวรไม่ได้ ใช้ปิดใช้งานเท่านั้น</p>
      <p style="line-height:1.6">ใช้ <b>ปิดใช้งาน</b> แทน: พนักงานเข้าแอปไม่ได้ ไม่ถูกคิดเงินเดือนงวดใหม่ แต่ประวัติ สลิป และรายการเงินยังอยู่ครบ · เปิดใช้งานกลับได้ภายหลัง</p></div>`);
    const off=el(`<button class="btn danger">ปิดใช้งานแทน</button>`);
    off.onclick=()=>withBtn(off,async()=>{ try{ await api("admin_upsert_employee",{id:emp.id,employeeId:emp.id,name:emp.name,role:emp.role,department:emp.department,nationalId:emp.nationalId,phone:emp.phone,locationRequired:emp.locationRequired,status:"inactive",updatedBy:state.reviewer||"Admin"}); closeModal(); await loadEmployees(true); softReload(); toast("ปิดใช้งาน "+emp.name+" แล้ว","good"); }catch(err){ toast(err.message,"bad"); } });
    openModal(`ลบ ${emp.name}`, body, [cancel,off]);
    return;
  }
  const logs=check?.items?.find(x=>x.label==="บันทึกเข้า-ออกงาน")?.count||0;
  const body=el(`<div><div class="notice bad"><b>ลบถาวร</b> จะลบบัญชี ค่าจ้าง${logs?` และบันทึกเข้า-ออกงาน <b>${fmtInt(logs)} รายการ</b>`:""}ของคนนี้ · กู้คืนไม่ได้</div>
    <p style="line-height:1.6;margin:12px 0 8px">พิมพ์รหัส <b>${esc(emp.id)}</b> และ<b>รหัสผ่านผู้ดูแล</b>เพื่อยืนยันการลบ <b>${esc(emp.name)}</b></p></div>`);
  body.append(field("ยืนยันรหัสพนักงาน", `<input id="deleteEmployeeId" type="text" autocomplete="off" spellcheck="false">`));
  body.append(field("รหัสผ่านผู้ดูแล", typedSecret("deleteAdminPw")));
  const confirm=el(`<button class="btn danger" disabled>ลบถาวร</button>`);
  const idInput=body.querySelector("#deleteEmployeeId"), pwInput=body.querySelector("#deleteAdminPw");
  const recheck=()=>{ confirm.disabled=!(idInput.value.trim().toUpperCase()===emp.id && pwInput.value.length>0); };
  idInput.oninput=recheck; pwInput.oninput=recheck;
  confirm.onclick=()=>withBtn(confirm,async()=>{
    try{
      await api("admin_delete_employee",{employeeId:emp.id,password:pwInput.value});
      closeModal(); await loadEmployees(true); softReload(); toast("ลบพนักงานแล้ว", "good");
    }catch(err){ toast(String(err?.message||err),"bad"); }
  });
  openModal(`ลบ ${emp.name} ถาวร`, body, [cancel,confirm]);
}

// What a new employee needs to open the app: link, ID, password, first steps.
// openExternalBrowser=1 makes LINE open the phone's own browser, which is
// needed for installing the app and for GPS.
function employeeAppUrl(){ return new URL("../employee_mobile/?openExternalBrowser=1",location.href).href; }
function employeeAppMessage({name="",id="",password="",gps=true}={}){
  return [`${name?"คุณ"+name+" ":""}นี่คือแอปลงเวลาทำงานครับ/ค่ะ`,"",
    "1. เปิดลิงก์นี้ในมือถือ",employeeAppUrl(),"",
    ...(id?["2. เข้าสู่ระบบด้วย","รหัสพนักงาน: "+id,"รหัสผ่าน: "+password]:["2. เข้าสู่ระบบด้วยรหัสพนักงานและรหัสผ่านที่ได้รับ"]),"",
    "3. เก็บแอปไว้ที่หน้าจอมือถือ","iPhone: เปิดด้วย Safari กดปุ่มแชร์ แล้วเลือก “เพิ่มไปยังหน้าจอโฮม”","Android: เปิดด้วย Chrome กด ⋮ แล้วเลือก “ติดตั้งแอป” หรือ “เพิ่มลงในหน้าจอหลัก”",
    ...(gps?["","4. ตอนเช็กอิน ให้กด “อนุญาต” เมื่อมือถือถามตำแหน่ง"]:[])].join("\n");
}
function copyMessageBtn(box){
  const b=el(`<button class="btn">คัดลอกข้อความส่ง LINE</button>`);
  b.onclick=async()=>{
    try{ await navigator.clipboard.writeText(box.value); }
    catch(_){ box.focus(); box.select(); let ok=false; try{ ok=document.execCommand("copy"); }catch(_e){} if(!ok){ toast("คัดลอกไม่ได้ · เลือกข้อความในกล่องแล้วคัดลอกเอง","bad"); return; } }
    b.textContent="คัดลอกแล้ว ✓"; toast("คัดลอกแล้ว · วางใน LINE ของพนักงานได้เลย","good");
  };
  return b;
}
// rows: [label, value] with the employee ID first and the password second.
function showSecret(title, rows, hint, {name="",gps=true}={}){
  const body=el(`<div></div>`), pair=el(`<div class="secret-pair"></div>`);
  rows.forEach(([k,v])=>pair.append(el(`<div class="secretbox"><b>${esc(k)}</b><div class="v">${esc(v)}</div></div>`)));
  body.append(pair);
  if(hint) body.append(el(`<div class="notice" style="margin-top:14px">${esc(hint)}</div>`));
  const msg=el(`<div class="field"><label for="handoverMsg">ข้อความสำหรับส่งให้พนักงาน (แก้ได้)</label><textarea id="handoverMsg" rows="9"></textarea></div>`);
  const box=msg.querySelector("textarea"); box.value=employeeAppMessage({name,id:rows[0][1],password:rows[1][1],gps}); box.setSelectionRange(0,0);
  body.append(msg);
  const ok=el(`<button class="btn sub">เรียบร้อย</button>`); ok.onclick=closeModal;
  openModal(title, body, [ok, copyMessageBtn(box)]);
}
function employeeAppDialog(){
  const body=el(`<div><p style="margin:0 0 12px;line-height:1.6">พนักงานใช้มือถือลงเวลาเอง ส่งข้อความนี้ให้ทุกคนได้ ส่วนรหัสพนักงานและรหัสผ่านต้องส่งแยกให้แต่ละคน</p><div class="field"><label for="handoverMsg">ข้อความสำหรับส่งให้พนักงาน (แก้ได้)</label><textarea id="handoverMsg" rows="9"></textarea></div><div class="notice blue">ไม่มีรหัสผ่านของพนักงานแล้ว? ไปที่หน้า “พนักงาน” กด ⋯ ที่ชื่อ แล้วเลือก “รีเซ็ตรหัสผ่าน”</div></div>`);
  const box=body.querySelector("textarea"); box.value=employeeAppMessage(); box.setSelectionRange(0,0);
  const ok=el(`<button class="btn sub">ปิด</button>`); ok.onclick=closeModal;
  openModal("ส่งแอปให้พนักงาน", body, [ok, copyMessageBtn(box)]);
}

/* =================================================================
   APPROVALS (leave + time requests)
   ================================================================= */
async function renderApprovals(){
  const node=$("#page-approvals");
  setRouteShell(node,"approvals");
  skeleton(node);
  try{
    await loadEmployees().catch(()=>{});
    const [leaveData, timeData]=await Promise.all([api("admin_list_leave_requests"), api("admin_list_time_requests")]);
    const leaves=(leaveData.requests||[]), times=(timeData.requests||[]).filter(r=>r.requestType==="overtime");
    const pendL=leaves.filter(r=>r.status==="pending"), pendT=times.filter(r=>r.status==="pending");
    const leaveDays=(a,b)=>{ const d1=new Date(a+"T00:00:00+07:00"), d2=new Date(b+"T00:00:00+07:00"); if(isNaN(d1)||isNaN(d2)) return "—"; return Math.round((d2-d1)/86400000)+1; };
    const statusBadge=(s)=> s==="approved"?'<span class="badge">อนุมัติ</span>':s==="rejected"?'<span class="badge red">ปฏิเสธ</span>':'<span class="badge amber">รออนุมัติ</span>';
    const kindBadge={leave:'blue',ot:'amber'}, typeShort={leave:'ลา',ot:'OT'};
    const items=[
      ...leaves.map(r=>({kind:'leave',status:r.status,name:empName(r.employeeId),eid:r.employeeId,
        detail:`${esc(r.leaveType)} · ${fmtDate(r.startDate)} – ${fmtDate(r.endDate)} (${leaveDays(r.startDate,r.endDate)} วัน)${r.reason?' · '+esc(r.reason):''}`,
        impact:'ตรวจสิทธิ์ลาคงเหลือก่อนอนุมัติ',
        review:(b,d)=>reviewLeave(b,r.requestId,d)})),
      ...times.map(r=>({kind:'ot',status:r.status,name:empName(r.employeeId),eid:r.employeeId,
        detail:`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)}${r.reason?' · '+esc(r.reason):''}${r.reviewerNote?' · หมายเหตุ: '+esc(r.reviewerNote):''}`,
        impact:`เมื่ออนุมัติ จะรวมในค่าแรง OT ของงวดที่มีวันที่ ${fmtDate(r.workDate)}`,
        review:(b,d)=>reviewTime(b,r.requestId,d)})),
    ];
    items.sort((a,b)=>{
      const rank=i=>i.status!=="pending"?3:i.kind==="ot"?0:1;
      return rank(a)-rank(b)||String(a.name).localeCompare(String(b.name),"th");
    });
    const cnt=k=>items.filter(i=>i.status==='pending'&&(k==='all'||i.kind===k)).length;
    node.innerHTML=`
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">งานรออนุมัติ</div><h2>คำขอที่รอการพิจารณา</h2><p>อนุมัติ OT ก่อนจึงนำยอดเข้ารอบเงินเดือนได้</p></div><div class="directory-count"><b>${fmtInt(pendL.length+pendT.length)}</b> รายการ</div></div>
      <div class="notice blue">อนุมัติที่นี่เพื่อเก็บผลการตัดสินใจแยกจากเวลาเข้า–ออก · ผู้อนุมัติ: <b>${esc(state.reviewer||"Admin")}</b></div>
      ${pendT.length?`<div class="approval-queue-note"><i></i><span><b>มี OT รออนุมัติ ${fmtInt(pendT.length)} รายการ</b> — ยอดเหล่านี้จะยังไม่ถูกรวมในเงินเดือน จนกว่าจะอนุมัติ</span></div>`:""}
      <div class="appr-stats">
        <div class="appr-stat${pendL.length?" warn":""}"><span class="n">${fmtInt(pendL.length)}</span><span class="l">คำขอลารออนุมัติ</span></div>
        <div class="appr-stat${pendT.length?" warn":""}"><span class="n">${fmtInt(pendT.length)}</span><span class="l">OT รออนุมัติ · ยังไม่คิดเงินเดือน</span></div>
        <div class="appr-stat${(pendL.length+pendT.length)?" accent":""}"><span class="n">${fmtInt(pendL.length+pendT.length)}</span><span class="l">รวมรอตัดสินใจ</span></div>
      </div>
      <div class="panel"><div class="head"><h2>คำขอรออนุมัติ</h2><div class="spacer"></div>
        <div class="toolbar" id="apFilters" style="gap:4px">
          <button class="btn sm" data-filter="all">ทั้งหมด ${cnt('all')}</button>
          <button class="btn sub sm" data-filter="leave">ลา ${cnt('leave')}</button>
          <button class="btn sub sm" data-filter="ot">OT ${cnt('ot')}</button>
        </div>
        <label class="check" style="margin:0 0 0 8px"><input type="checkbox" id="apDecided"> แสดงที่ตัดสินใจแล้ว</label>
        ${pendT.length?`<button class="btn ok sm" id="bulkApproveOt" style="margin-left:8px">อนุมัติ OT หลายรายการ</button>`:""}<button class="btn ok sm" id="addOtBtn" style="margin-left:8px">บันทึก OT</button></div>
        <div class="body flush" id="apList"></div>
      </div>
      <div class="approval-support-grid">
        <div class="panel" style="margin-top:0"><div class="head"><h2>ใครลาวันไหน</h2><div class="spacer"></div>
          <button class="btn sub sm" id="calPrev">‹</button><span id="calLabel" style="min-width:110px;text-align:center;font-weight:600"></span><button class="btn sub sm" id="calNext">›</button></div>
          <div class="body" id="leaveCalWrap"></div>
        </div>
        <div class="panel" style="margin-top:0"><div class="head"><h2>โควตาวันลา (ปีนี้)</h2></div>
          <div class="body flush"><table id="quotaTable"><thead><tr><th>พนักงาน</th><th class="num">ป่วย</th><th class="num">กิจ</th><th class="num">อื่นๆ</th></tr></thead>
          <tbody id="quotaRows"><tr><td colspan="4"><div class="empty">กำลังโหลด…</div></td></tr></tbody></table></div>
        </div>
      </div>`;

    let filter='all';
    const drawList=()=>{
      const decided=$("#apDecided").checked;
      const list=items.filter(i=>(filter==='all'||i.kind===filter)&&(decided||i.status==='pending'));
      const box=$("#apList");
      box.innerHTML=list.length? list.map((i,idx)=>`
        <div class="approval-row ${i.status==='pending'?`pending-${i.kind}`:""}">
          <span class="badge ${kindBadge[i.kind]}" style="flex:none;min-width:50px;justify-content:center">${typeShort[i.kind]}</span>
          <div style="flex:1;min-width:0"><b style="font-weight:600">${esc(i.name)}</b> <span class="sub" style="font-weight:400">${esc(i.eid)}</span><div class="sub" style="margin-top:1px">${i.detail}</div>${i.status==='pending'?`<div class="approval-impact ${i.kind==='ot'?'ot':''}">${esc(i.impact)}</div>`:''}</div>
          ${i.status==='pending'?`<div class="approval-actions"><button class="btn ok sm" data-ap="${idx}">อนุมัติ</button><button class="btn danger sm" data-rj="${idx}">ปฏิเสธ</button></div>`:statusBadge(i.status)}
        </div>`).join("")
        : `<div class="empty">${!items.length?"ยังไม่มีคำขอจากพนักงาน":(filter!=='all'||!decided)?"ไม่พบคำขอตามตัวกรองนี้ — ลองเลือก “ทั้งหมด” หรือเปิด “แสดงที่ตัดสินใจแล้ว”":"ไม่มีคำขอที่รอตัดสินใจ"}</div>`;
      box.querySelectorAll("[data-ap]").forEach(b=>b.onclick=()=>list[+b.dataset.ap].review(b,"approved"));
      box.querySelectorAll("[data-rj]").forEach(b=>b.onclick=()=>list[+b.dataset.rj].review(b,"rejected"));
      attachButtonMenu(box,".approval-row");
    };
    $("#apFilters").querySelectorAll("[data-filter]").forEach(b=>b.onclick=()=>{
      filter=b.dataset.filter;
      $("#apFilters").querySelectorAll("[data-filter]").forEach(x=>x.className="btn sub sm");
      b.className="btn sm"; drawList();
    });
    $("#apDecided").onchange=drawList;
    drawList();
    let calBase=new Date();
    // Holidays/OT-days so the approvals calendar can also set a day's OT rate.
    try{ _otHolidays=(await api("admin_list_holidays")).holidays||[]; }catch(_){ _otHolidays=[]; }
    const drawCal=()=>{
      const y=calBase.getFullYear(), m=calBase.getMonth();
      $("#calLabel").textContent=["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน","กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"][m]+" "+(y+543);
      // map day -> [{name,type}] from approved leaves overlapping this month
      const byDay={};
      leaves.filter(r=>r.status==="approved").forEach(r=>{
        let d=new Date(r.startDate+"T00:00:00+07:00"); const end=new Date((r.endDate||r.startDate)+"T00:00:00+07:00");
        if(isNaN(d)||isNaN(end)) return;
        for(;d<=end;d.setDate(d.getDate()+1)){ if(d.getFullYear()===y&&d.getMonth()===m){ const k=d.getDate(); (byDay[k]=byDay[k]||[]).push(empName(r.employeeId)+" ("+r.leaveType+")"); } }
      });
      const holBy={}; _otHolidays.forEach(h=>holBy[h.date]=h);
      const first=new Date(y,m,1).getDay(), days=new Date(y,m+1,0).getDate(), todayISOv=todayISO();
      let cells=""; for(let i=0;i<first;i++) cells+=`<div class="cal-cell empty-cell"></div>`;
      for(let dn=1;dn<=days;dn++){ const iso=`${y}-${String(m+1).padStart(2,"0")}-${String(dn).padStart(2,"0")}`; const list=byDay[dn]||[];
        const h=holBy[iso], mul=h?Number(h.multiplier||0):0, col=otMulColor(mul);
        const tip=[list.length?list.join(", "):"", h?("วันพิเศษ: "+(h.name||"")+(mul>1?" ×"+mul:"")):""].filter(Boolean).join(" · ")||"คลิกเพื่อตั้งค่า OT วันนี้";
        cells+=`<div class="cal-cell otcell${iso===todayISOv?" today":""}${list.length?" has":""}" data-otdate="${iso}" tabindex="0" role="button" style="position:relative;cursor:pointer${col?`;background:${col[0]}`:""}" title="${esc(tip)}">
          <span class="cal-d"${col?` style="color:${col[1]}"`:""}>${dn}</span>${list.length?`<span class="cal-n">${list.length}</span>`:""}${mul>1?`<span class="cal-ot" style="position:absolute;right:3px;bottom:2px;font-size:12px;font-weight:700;color:${col[1]}">×${mul}</span>`:""}</div>`; }
      $("#leaveCalWrap").innerHTML=`<div class="cal-grid">${["อา","จ","อ","พ","พฤ","ศ","ส"].map(d=>`<div class="cal-head">${d}</div>`).join("")}${cells}</div>`;
      $("#leaveCalWrap").querySelectorAll("[data-otdate]").forEach(c=>{
        const iso=c.dataset.otdate;
        c.onclick=()=>otDayDialog(iso, holBy[iso]);
        c.oncontextmenu=(e)=>{ e.preventDefault(); otDayQuickMenu(e, iso, holBy[iso]); };
      });
    };
    $("#calPrev").onclick=()=>{calBase.setMonth(calBase.getMonth()-1);drawCal();};
    $("#calNext").onclick=()=>{calBase.setMonth(calBase.getMonth()+1);drawCal();};
    drawCal();
    api("admin_leave_usage").then(u=>{
      const q=u.quota||{}, tb=$("#quotaRows"); if(!tb) return;
      const cell=(used,quota)=>{ const rem=quota-used; return `${fmtInt(used)}<span class="sub">เหลือ ${fmtInt(rem)}/${fmtInt(quota)}</span>`; };
      tb.innerHTML=(u.rows||[]).length? u.rows.map(r=>`<tr>
        <td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td>
        <td class="num">${cell(r.usedSick,q.sick)}</td><td class="num">${cell(r.usedPersonal,q.personal)}</td>
        <td class="num">${fmtInt((r.usedOther||0)+(r.usedVacation||0))}</td></tr>`).join("")
        : `<tr><td colspan="4"><div class="empty">ไม่มีข้อมูล</div></td></tr>`;
      attachSort($("#quotaTable"));
    }).catch(()=>{ const tb=$("#quotaRows"); if(tb) tb.innerHTML=`<tr><td colspan="4"><div class="empty">โหลดโควตาไม่ได้ (ต้องอัปเดตระบบหลังบ้าน)</div></td></tr>`; });
    $("#addOtBtn").onclick=()=>addOvertimeDialog();
    const bulk=$("#bulkApproveOt"); if(bulk) bulk.onclick=()=>bulkApproveOt(pendT);
  }catch(err){ errorBox(node, err, renderApprovals); }
}

async function bulkApproveOt(requests){
  const body=el(`<div><div class="notice blue">อนุมัติพร้อมกันได้ไม่เกิน 100 รายการ · ระบบจะตรวจงวดปิดและวันตัดรอบ OT ทุกครั้งก่อนบันทึก</div><div id="bulkOtRows"></div></div>`);
  const rows=$("#bulkOtRows",body); rows.innerHTML=requests.map(r=>`<label class="check" style="display:flex;margin:10px 0"><input type="checkbox" value="${esc(r.requestId)}" checked><span><b>${esc(empName(r.employeeId))}</b> · ${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)}<br><small class="sub">${esc(r.reason||"—")}</small></span></label>`).join("");
  body.append(field("หมายเหตุการอนุมัติ (ไม่บังคับ)",`<input id="bulkOtNote" maxlength="500" placeholder="เช่น ตรวจหลักฐานแล้ว">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`);cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">อนุมัติรายการที่เลือก</button>`);ok.onclick=()=>withBtn(ok,async()=>{const ids=[...body.querySelectorAll('input[type=checkbox]:checked')].map(x=>x.value);if(!ids.length){toast("เลือกรายการ OT ก่อน","bad");return;}try{const r=await api("admin_review_time_requests_bulk",{requestIds:ids,decision:"approved",reviewerNote:$("#bulkOtNote",body).value.trim()});closeModal();toast(r.message||"อนุมัติ OT แล้ว","good");renderApprovals();refreshApprovalBadge();}catch(err){toast(err.message,"bad");}});
  openModal("อนุมัติ OT หลายรายการ",body,[cancel,ok]);
}

// Add a named item to this unlocked run (owner 2026-12-20): e.g. an outsource
// event fee. Each item is its own row on the slip/bill; WHT/SSO follow the run.
function addRunItemDialog(period, employeeId, items=null, done=refreshPayrollPreviewInPlace){
  // Items already on this run: delete to remove, or delete and add again to edit.
  const cur=items||((lastPreview?.lines||[]).find(x=>x.employeeId===employeeId)?.adjustmentItems)||[];
  const curHtml=cur.length?`<div class="field"><label>รายการในงวดนี้</label><div class="run-items">${cur.map(i=>`<div class="run-item"><span>${esc(i.label)}</span><b>${i.type==="earning"?"+":"−"}${fmtBaht(i.amount)}</b>${i.id?`<button type="button" class="btn sub sm" data-del-item="${esc(i.id)}">ลบ</button>`:""}</div>`).join("")}</div><span class="sub">แก้ไข = ลบแล้วเพิ่มใหม่</span></div>`:"";
  const body=el(`<div><div class="notice blue">${esc(empName(employeeId))} · งวด ${fmtDate(period.start)} – ${fmtDate(period.end)} · แสดงเป็นรายการแยกในบิล/สลิป</div>${curHtml}
    <div class="field"><label for="riLabel">ชื่อรายการ</label><input id="riLabel" maxlength="120" placeholder="เช่น งานอีเวนต์ เปิดตัวสินค้า 24 ธ.ค." required></div>
    <div class="grid2"><div class="field"><label for="riType">ประเภท</label><select id="riType"><option value="earning">เพิ่มเงิน</option><option value="deduction">หักเงิน</option></select></div>
    <div class="field"><label for="riAmount">จำนวนเงิน (บาท)</label><input id="riAmount" type="number" min="0.01" step="0.01" required></div></div></div>`);
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  const save=el('<button class="btn ok">เพิ่มรายการ</button>');
  save.onclick=()=>withBtn(save,async()=>{
    const label=$("#riLabel",body).value.trim(), amount=Number($("#riAmount",body).value);
    if(!label||!(amount>0)) return toast("กรอกชื่อรายการและจำนวนเงิน","bad");
    try{ await api("admin_create_payroll_adjustment",{employeeId,targetStart:period.start,targetEnd:period.end,type:$("#riType",body).value,amount,reason:label}); closeModal(); toast("เพิ่มรายการแล้ว","good"); await done(); }
    catch(err){ toast(err.message,"bad"); }
  });
  body.querySelectorAll("[data-del-item]").forEach(b=>b.onclick=()=>withBtn(b,async()=>{
    try{ await api("admin_delete_payroll_adjustment",{adjustmentId:b.dataset.delItem}); b.closest(".run-item").remove(); toast("ลบรายการแล้ว","good"); await done(); }
    catch(err){ toast(err.message,"bad"); }
  }));
  openModal("รายการเงินในงวดนี้",body,[cancel,save]);
}
// One item for many people at once (owner 2026-12-21), e.g. New Year bonus
// ฿500 for everyone: this run only, or as a recurring item on every run.
async function bulkPayItemsDialog(){
  await loadEmployees().catch(()=>{});
  const start=lastPreview?.startDate||$("#pStart")?.value, end=lastPreview?.endDate||$("#pEnd")?.value;
  const inRun=new Set((lastPreview?.lines||[]).map(l=>l.employeeId));
  const emps=(state.employees||[]).filter(e=>inRun.size?inRun.has(e.id):e.status==="active");
  const body=el(`<div><div class="notice blue">งวด ${fmtDate(start)} – ${fmtDate(end)} · ${inRun.size?"พนักงานในงวดที่คำนวณอยู่":"พนักงานที่ใช้งานอยู่"}</div>
    <div class="grid2" style="grid-template-columns:2fr 1fr 1fr">
      <div class="field"><label>ชื่อรายการ</label><input id="bpLabel" maxlength="120" placeholder="เช่น โบนัสปีใหม่"></div>
      <div class="field"><label>ประเภท</label><select id="bpType"><option value="earning">เพิ่มเงิน</option><option value="deduction">หักเงิน</option></select></div>
      <div class="field"><label>บาท / คน</label><input id="bpAmt" type="number" min="0.01" step="0.01"></div></div>
    <label class="check"><input type="checkbox" id="bpRec"> ทำเป็นรายการประจำ ใส่ให้อัตโนมัติทุกงวด</label>
    <label class="check"><input type="checkbox" id="bpAll" checked> เลือกทั้งหมด (${emps.length} คน)</label>
    <div class="bp-list" style="margin-top:8px;max-height:260px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px">${emps.map(e=>`<label class="check" style="display:flex;gap:8px;padding:3px 0"><input type="checkbox" data-bp="${esc(e.id)}" checked> ${esc(e.name)} <span class="sub">${esc(e.id)}</span></label>`).join("")}</div>
    <p class="sub" id="bpSum"></p></div>`);
  const boxes=[...body.querySelectorAll("[data-bp]")];
  const sum=()=>{ const n=boxes.filter(b=>b.checked).length, a=Number($("#bpAmt",body).value)||0; $("#bpSum",body).textContent=n&&a?`รวม ${n} คน · ${fmtBaht(n*a)}${$("#bpRec",body).checked?" ต่องวด":""}`:""; };
  $("#bpAll",body).onchange=e=>{ boxes.forEach(b=>b.checked=e.target.checked); sum(); };
  body.oninput=sum; body.onchange=sum;
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  const save=el('<button class="btn ok">บันทึก</button>');
  save.onclick=()=>withBtn(save,async()=>{
    const label=$("#bpLabel",body).value.trim(), type=$("#bpType",body).value, amount=Number($("#bpAmt",body).value), rec=$("#bpRec",body).checked;
    const ids=boxes.filter(b=>b.checked).map(b=>b.dataset.bp);
    if(!label) return toast("ใส่ชื่อรายการ","bad"); if(!(amount>0)) return toast("ใส่จำนวนเงิน","bad"); if(!ids.length) return toast("เลือกพนักงานอย่างน้อย 1 คน","bad");
    if(!rec&&(!start||!end)) return toast("คำนวณงวดก่อน","bad");
    let ok=0, fail=[];
    for(const employeeId of ids){ try{ if(rec) await api("admin_save_recurring_item",{employeeId,label,type,amount}); else await api("admin_create_payroll_adjustment",{employeeId,targetStart:start,targetEnd:end,type,amount,reason:label}); ok++; }catch(err){ fail.push(empName(employeeId)+": "+err.message); } }
    closeModal(); toast(`บันทึก ${ok} คน${fail.length?` · ไม่สำเร็จ ${fail.length}`:""}`,fail.length?"bad":"good"); if(fail.length) console.warn(fail);
    void refreshPayrollPreviewInPlace();
  });
  openModal("เพิ่ม / หักรายการหลายคน",body,[cancel,save]); sum();
}
// The runs that follow a period, in the same shape: week, half month or month.
// Any other length has no predictable next run.
function nextPayRuns(cur,n){
  const out=[]; let p={start:cur.start,end:cur.end};
  const days=(Date.parse(p.end)-Date.parse(p.start))/864e5+1, whole=payrollMonthRange(p.start.slice(0,7));
  for(let i=0;i<n;i++){
    const month=payrollMonthRange(p.start.slice(0,7)), from=prAdd(p.end,1);
    if(payWeekly()&&days===7) p={start:from,end:prAdd(from,6)};
    else if(whole.start===cur.start&&whole.end===cur.end) p=payrollMonthRange(from.slice(0,7));
    else if(p.start===month.start&&p.end.endsWith("-15")) p={start:from,end:month.end};
    else if(p.start.endsWith("-16")&&p.end===month.end) p={start:from,end:from.slice(0,8)+"15"};
    else break;
    out.push({start:p.start,end:p.end});
  }
  return out;
}
async function addPayrollAdjustmentDialog(){
  await loadEmployees().catch(()=>{});
  const cur=lastPreview?.period||_payrollLastRange;
  if(!cur?.start||!cur?.end) return toast("เลือกงวดก่อน","bad");
  // An item is paid only by the run with exactly these dates, so offer real
  // runs of this pay group (a week for weekly staff), never a plain month.
  const targets=[], locked=!!(lastPreview?.payrollId&&lastPreview.status&&lastPreview.status!=="draft");
  if(!locked) targets.push({start:cur.start,end:cur.end,name:"งวดนี้"});
  nextPayRuns(cur,2).forEach((p,i)=>targets.push({...p,name:i?"ถัดไปอีกงวด":"งวดถัดไป"}));
  if(!targets.length) return toast("งวดนี้ปิดแล้ว เลือกงวดที่ยังไม่ปิดก่อน","bad");
  const inRun=new Set((lastPreview?.lines||[]).map(l=>l.employeeId));
  const opts=(state.employees||[]).filter(e=>inRun.size?inRun.has(e.id):e.status==="active").map(e=>`<option value="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</option>`).join("");
  const body=el(`<div><div class="grid2"><div class="field"><label for="adjEmp">พนักงาน</label><select id="adjEmp">${opts}</select></div><div class="field"><label for="adjType">ประเภท</label><select id="adjType"><option value="earning">เพิ่มเงิน</option><option value="deduction">หักเงิน</option></select></div><div class="field"><label for="adjAmount">จำนวนเงิน (บาท)</label><input id="adjAmount" type="number" min="0.01" step="0.01"></div><div class="field"><label for="adjPeriod">ใส่ในงวด</label><select id="adjPeriod">${targets.map((p,i)=>`<option value="${i}">${p.name} · ${fmtDate(p.start)} – ${fmtDate(p.end)}</option>`).join("")}</select></div></div></div>`);
  body.append(field("รายการ / เหตุผล",`<input id="adjReason" maxlength="500" placeholder="เช่น ชดเชย OT รอบก่อนที่ออกสลิปแล้ว">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`);cancel.onclick=closeModal;const save=el(`<button class="btn ok">บันทึกรายการ</button>`);
  save.onclick=()=>withBtn(save,async()=>{
    const p=targets[Number($("#adjPeriod",body).value)], amount=Number($("#adjAmount",body).value), reason=$("#adjReason",body).value.trim();
    if(!p||!$("#adjEmp",body).value||!(amount>0)||!reason) return toast("กรอกจำนวนเงินและรายการให้ครบ","bad");
    try{
      await api("admin_create_payroll_adjustment",{employeeId:$("#adjEmp",body).value,targetStart:p.start,targetEnd:p.end,type:$("#adjType",body).value,amount,reason});
      closeModal(); toast("บันทึกแล้ว · "+p.name,"good");
      if(p.name==="งวดนี้") await refreshPayrollPreviewInPlace();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("เพิ่ม / หักเงินรายคน",body,[cancel,save]);
}

async function addOvertimeDialog(){
  await loadEmployees().catch(()=>{});
  const opts=(state.employees||[]).filter(e=>e.status==="active")
    .map(e=>`<option value="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</option>`).join("");
  const body=el(`<div></div>`);
  body.append(el(`<div class="notice blue">บันทึก OT แล้วรายการจะอยู่ในสถานะ “รออนุมัติ” และจะนำไปคิดเงินเดือนต่อเมื่อผู้ดูแลกดอนุมัติเท่านั้น</div>`));
  body.append(field("พนักงาน", `<select id="otEmp">${opts||'<option value="">— ไม่มีพนักงาน active —</option>'}</select>`));
  const g=el(`<div class="grid2"></div>`);
  g.append(
    field("วันที่ทำ OT", `<input id="otDate" type="date" value="${todayISO()}">`),
    field("จำนวนนาที", `<input id="otMin" type="number" min="1" max="1440" step="1" placeholder="เช่น 120 = 2 ชม.">`),
  );
  body.append(g);
  body.append(field("เหตุผล / หมายเหตุ", `<input id="otReason" type="text" placeholder="เช่น ปิดร้านช่วยสต๊อก">`));
  const ok=el(`<button class="btn ok">ส่งรออนุมัติ</button>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  ok.onclick=()=>withBtn(ok, async ()=>{
    const employeeId=$("#otEmp").value, workDate=$("#otDate").value, requestedMinutes=Number($("#otMin").value), reason=$("#otReason").value.trim();
    if(!employeeId){ fieldBad("#otEmp","เลือกพนักงานก่อน"); return; }
    if(!workDate){ fieldBad("#otDate","เลือกวันที่"); return; }
    if(!(requestedMinutes>0&&requestedMinutes<=1440)){ fieldBad("#otMin","จำนวนนาทีต้องอยู่ระหว่าง 1–1440"); return; }
    try{
      await api("admin_add_overtime",{employeeId, workDate, requestedMinutes, reason, reviewer:state.reviewer||"Admin"});
      closeModal(); toast("ส่ง OT รออนุมัติแล้ว","good"); renderApprovals();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("บันทึก OT เพื่อรออนุมัติ", body, [cancel, ok]);
}

async function reviewLeave(btn, requestId, decision){
  let note="";
  if(decision==="rejected"){
    const r=await promptDialog("ปฏิเสธคำขอลา",{message:"ระบุเหตุผลให้พนักงานทราบ (ไม่บังคับ)",label:"เหตุผลการปฏิเสธ",placeholder:"เช่น ช่วงนี้มีงานด่วน ขอเลื่อนวันลา",okText:"ปฏิเสธคำขอ",danger:true});
    if(r===null) return; // cancelled
    note=r;
  }
  await withBtn(btn, async ()=>{
    try{ await api("admin_review_leave",{requestId, decision, reviewer:state.reviewer||"Admin", note});
      toast("บันทึกการ"+(decision==="approved"?"อนุมัติ":"ปฏิเสธ")+"แล้ว","good"); softReload(); refreshApprovalBadge();
    }catch(err){ toast(err.message,"bad"); }
  });
}
async function reviewTime(btn, requestId, decision){
  if(decision==="rejected" && !await confirmDialog("ปฏิเสธคำขอ OT","ยืนยันการปฏิเสธคำขอ OT นี้?",{danger:true,okText:"ปฏิเสธ"})) return;
  await withBtn(btn, async ()=>{
    try{ await api("admin_review_time_request",{requestId, decision, reviewer:state.reviewer||"Admin", reviewerNote:""});
      toast("บันทึกการ"+(decision==="approved"?"อนุมัติ":"ปฏิเสธ")+"แล้ว","good"); softReload(); refreshApprovalBadge();
    }catch(err){ toast(err.message,"bad"); }
  });
}

/* =================================================================
   PAYROLL
   ================================================================= */
let lastPreview=null;
// Weekly pay for daily staff (owner 2026-12-20). When it is on, payroll runs
// one pay group at a time: monthly staff by month, daily staff by week.
let _payWeeklyOn=false, _payWeekday="1", _payWeekOffset=0, _payWeekPicked=false, _payHasOutsource=false;
// Pay groups are on when weekly pay is on or any outsource staff exist.
const payGroupsOn=()=>_payWeeklyOn||_payHasOutsource;
const isOutsourceEmp=id=>state.empById?.[id]?.employmentType==="outsource";
const payWeekly=()=>_payWeeklyOn&&(_payGroup==="daily"||_payGroup==="outsource");
let _payGroup=(()=>{ try{ return sessionStorage.getItem("ppp_pay_group")||"monthly"; }catch(_){ return "monthly"; } })();
const payGroupArg=()=>payGroupsOn()?{payGroup:_payGroup,forRun:true}:{forRun:true};
const PAY_WEEKDAY_TH=["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"];
// The 7 days ending the day before the next payday on or after today
// (offset 1 = the week before that).
function weeklyPayRange(offset=0, weekday=_payWeekday, reference=todayISO()){
  const ref=Date.parse(reference+"T00:00:00Z"), wd=Number(weekday)||0;
  const ahead=(wd-new Date(ref).getUTCDay()+7)%7;
  const pay=ref+ahead*864e5-offset*7*864e5;
  const iso=t=>new Date(t).toISOString().slice(0,10);
  const start=iso(pay-7*864e5), end=iso(pay-864e5), payday=iso(pay);
  return {start,end,payday,label:`สัปดาห์ ${fmtDate(start)} – ${fmtDate(end)} · จ่าย${PAY_WEEKDAY_TH[wd]} ${fmtDate(payday)}`};
}
// Until the admin picks a week: last week if it still has to be paid.
async function dueWeekOffset(){
  if(_payWeekPicked) return _payWeekOffset;
  const w=weeklyPayRange(1); if(weeklyPayRange(0).end<todayISO()) return 0;
  try{ const [pl,at]=await Promise.all([api("admin_list_payrolls"),api("admin_attendance_days",{startDate:w.start,endDate:w.end})]);
    const closed=(pl.periods||[]).some(p=>((p.payGroup||"all")==="all"||p.payGroup===_payGroup)&&p.startDate<=w.end&&p.endDate>=w.start);
    return !closed&&(at.days||[]).length?1:0; }catch(_){ return 0; }
}
function payGroupBarHtml(){
  if(!payGroupsOn()) return "";
  return `<div class="pay-group-tabs" role="tablist" aria-label="กลุ่มการจ่าย">
      <button type="button" role="tab" data-pay-group="monthly" aria-selected="${_payGroup==="monthly"}">${_payWeeklyOn?"พนักงานรายเดือน":"พนักงาน"}</button>
      ${_payWeeklyOn?`<button type="button" role="tab" data-pay-group="daily" aria-selected="${_payGroup==="daily"}">พนักงานรายวัน · จ่ายรายสัปดาห์</button>`:""}
      ${_payHasOutsource?`<button type="button" role="tab" data-pay-group="outsource" aria-selected="${_payGroup==="outsource"}">ผู้รับเหมา</button>`:""}
    </div>`;
}
function bindPayGroupBar(){
  const host=$("#payGroupBar"); if(!host) return;
  host.innerHTML=payGroupBarHtml();
  host.querySelectorAll("[data-pay-group]").forEach(b=>b.onclick=async()=>{
    _payGroup=b.dataset.payGroup; try{ sessionStorage.setItem("ppp_pay_group",_payGroup); }catch(_){}
    if(payWeekly()){ _payWeekPicked=false; const g=_payGroup, o=await dueWeekOffset(); if(g!==_payGroup||!b.isConnected) return; _payWeekOffset=o; syncPayrollPeriod(weeklyPayRange(o),"week"); }
    else { const r=payrollRange("previous"); syncPayrollPeriod(r,"previous"); }
    bindPayGroupBar(); void doPreview();
  });
}
// Every period the current group can open, newest first. One list replaces the
// old month/year selects, week arrows and presets.
function payPeriodOptions(){
  const list=[];
  if(payWeekly()){
    for(let o=0;o<=12;o++){ const w=weeklyPayRange(o); list.push({start:w.start,end:w.end,week:o,text:`${fmtDate(w.start)} – ${fmtDate(w.end)}`}); }
    return [{label:"สัปดาห์",list}];
  }
  const t=todayISO(), y=+t.slice(0,4), m=+t.slice(5,7);
  const half=[], ym=i=>new Date(Date.UTC(y,m-1-i,1)).toISOString().slice(0,7);
  list.push({start:t.slice(0,8)+"01",end:t,text:"เดือนนี้ถึงวันนี้"});
  for(let i=0;i<=12;i++){ const r=payrollMonthRange(ym(i)), name=`${OTCAL_TH_MON[+ym(i).slice(5,7)-1]} ${+ym(i).slice(0,4)+543}`;
    list.push({start:r.start,end:r.end,text:name});
    if(i<2) half.push({start:ym(i)+"-16",end:r.end,text:"16–สิ้นเดือน "+name},{start:r.start,end:ym(i)+"-15",text:"1–15 "+name}); }
  return [{label:"เต็มเดือน (พ.ศ.)",list},{label:"ครึ่งเดือน",list:half}];
}
let _payClosed=[];
function paintPayPeriods(){
  const sel=$("#payPeriodSel"); if(!sel) return false;
  const cur=_payrollLastRange, key=cur?.start?cur.start+"|"+cur.end:"", groups=payPeriodOptions(), g=payGroupsOn()?_payGroup:"all";
  const closed=o=>_payClosed.some(p=>p.startDate<=o.end&&p.endDate>=o.start&&(g==="all"||(p.payGroup||"all")==="all"||p.payGroup===g));
  const known=groups.some(x=>x.list.some(o=>o.start+"|"+o.end===key));
  sel.innerHTML=(key?"":'<option value="">เลือกงวด…</option>')
    +(key&&!known?`<option value="${key}">กำหนดเอง ${fmtDate(cur.start)} – ${fmtDate(cur.end)}</option>`:"")
    +groups.map(x=>`<optgroup label="${x.label}">${x.list.map(o=>`<option value="${o.start}|${o.end}"${o.week!=null?` data-week="${o.week}"`:""}>${esc(o.text)}${closed(o)?" · ปิดแล้ว":""}</option>`).join("")}</optgroup>`).join("");
  sel.value=key;
  return known||!key;
}
function bindPayPeriods(){
  const sel=$("#payPeriodSel"); if(!sel) return;
  paintPayPeriods();
  sel.onchange=()=>{
    if(!sel.value) return;
    const [start,end]=sel.value.split("|"), week=sel.selectedOptions[0].dataset.week;
    if(week!=null){ _payWeekPicked=true; _payWeekOffset=Number(week); }
    $("#pCustomRange").hidden=true;
    syncPayrollPeriod({start,end},week!=null?"week":"");
    void doPreview();
  };
  api("admin_list_payrolls").then(d=>{ _payClosed=(d.periods||[]).filter(p=>p.status==="locked"); if(sel.isConnected&&document.activeElement!==sel) paintPayPeriods(); }).catch(()=>{});
}
async function loadPayWeeklySetting(){
  try{ const pol=(await api("admin_get_ot_policy")).policy||{}; _payWeeklyOn=pol.daily_weekly_pay==="true"; _payWeekday=String(pol.daily_pay_weekday||"1"); }
  catch(_){ _payWeeklyOn=false; }
  try{ await loadEmployees(); }catch(_){}
  _payHasOutsource=(state.employees||[]).some(e=>e.employmentType==="outsource"&&String(e.status||"active")==="active");
  if((_payGroup==="daily"&&!_payWeeklyOn)||(_payGroup==="outsource"&&!_payHasOutsource)||!["monthly","daily","outsource"].includes(_payGroup)) _payGroup="monthly";
  return payGroupsOn();
}
function payrollRange(kind="current", reference=todayISO()){
  const y=Number(reference.slice(0,4)), m=Number(reference.slice(5,7));
  const iso=(yy,mm,dd)=>`${yy}-${String(mm).padStart(2,"0")}-${String(dd).padStart(2,"0")}`;
  if(kind==="previous"){
    const previous=new Date(Date.UTC(y,m-2,1));
    const py=previous.getUTCFullYear(), pm=previous.getUTCMonth()+1;
    const last=new Date(Date.UTC(py,pm,0)).getUTCDate();
    return {start:iso(py,pm,1),end:iso(py,pm,last),label:"เดือนก่อน (เต็มเดือน)"};
  }
  return {start:reference.slice(0,8)+"01",end:reference,label:"เดือนนี้ถึงวันนี้"};
}
// Payroll opens on the last completed month every time.  It is safer than a
// partial current-month calculation; an owner can still select the current
// month or type any custom dates without losing this predictable default.
function payrollMonthRange(value){
  const match=String(value||"").match(/^(\d{4})-(\d{2})$/);
  if(!match) return null;
  const year=Number(match[1]), month=Number(match[2]);
  if(month<1||month>12) return null;
  const endDay=new Date(Date.UTC(year,month,0)).getUTCDate();
  const padded=String(month).padStart(2,"0");
  return {start:`${year}-${padded}-01`,end:`${year}-${padded}-${String(endDay).padStart(2,"0")}`,label:`${month}/${year+543} (เต็มเดือน)`};
}
// Payroll flow return path (owner review 2026-12-14): remember the period the
// operator is working on so a trip to ตรวจเวลา and back keeps it.
let _payrollLastRange=null, _payrollReturnBanner=false;
function syncPayrollPeriod(range, activeKind=""){
  if(range&&range.start&&range.end){ _payrollLastRange={start:range.start,end:range.end,label:range.label||"",kind:activeKind}; try{ sessionStorage.setItem(PAY_PERIOD_KEY,JSON.stringify(_payrollLastRange)); }catch(_){} }
  const start=$("#pStart"),end=$("#pEnd");
  if(!start||!end) return;
  start.value=range.start; end.value=range.end;
  const startEcho=$("#pStartEcho"), endEcho=$("#pEndEcho");
  if(startEcho) startEcho.textContent=fmtDate(range.start);
  if(endEcho) endEcho.textContent=fmtDate(range.end);
  // Dates outside the list stay visible, so the open period is never a mystery.
  if(!paintPayPeriods()&&$("#pCustomRange")) $("#pCustomRange").hidden=false;
}
// The chosen period is remembered for the browser session.
const PAY_PERIOD_KEY="ppp_pay_period";
function savedPayPeriod(){ try{ const v=JSON.parse(sessionStorage.getItem(PAY_PERIOD_KEY)||"null"); return v&&/^\d{4}-\d{2}-\d{2}$/.test(v.start)&&/^\d{4}-\d{2}-\d{2}$/.test(v.end)&&v.start<=v.end?v:null; }catch(_){ return null; } }
async function renderPayroll(){
  const node=$("#page-payroll");
  _payrollReturnBanner=false;
  setRouteShell(node,"payroll");
  if(!_payrollLastRange&&savedPayPeriod()) _payrollLastRange=savedPayPeriod();
  const {start:first="",end:t=""}=_payrollLastRange||{};
  node.innerHTML=`
    ${groupTabsHtml("payroll")}
    <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">เงินเดือน</div><h2>สลิปเงินเดือนและบิลค่าจ้าง</h2><p>งวดปกติออกสลิปที่รอบจ่าย · หน้านี้ใช้กับงวดพิเศษ เอกสารยื่นภาษี และงวดที่ออกสลิปแล้ว</p></div></div>
    <section class="pay-pick" aria-label="เลือกงวดเงินเดือน">
      <div id="payGroupBar" class="pay-group-bar"></div>
      <label class="pay-pick-period">เลือกงวด<select id="payPeriodSel"></select></label>
      <button type="button" class="btn sub sm" id="pCustomToggle">กำหนดช่วงเอง</button>
      <div class="spacer"></div>
      <button type="button" class="btn sub sm" id="payItemsMenu">เพิ่ม / หักเงิน ▾</button><button type="button" class="btn sub sm" id="payDocsMenu">เอกสาร ▾</button>
      <div class="payroll-custom-range" id="pCustomRange" hidden><label>เริ่ม<input type="date" id="pStart" value="${first}"><small class="th-date-echo" id="pStartEcho">${first?fmtDate(first):""}</small></label><label>สิ้นสุด<input type="date" id="pEnd" value="${t}"><small class="th-date-echo" id="pEndEcho">${t?fmtDate(t):""}</small></label></div>
    </section>
    <div id="payrollCashHero"></div>
    <section class="payroll-summary" id="payrollSummary"><div class="payroll-loading">กำลังคำนวณงวดปัจจุบัน…</div></section>
    <div class="notice">สุทธิที่แสดงคือ <b>ยอดโอนจริง</b> — รายได้รวม − เบิกล่วงหน้า − ประกันสังคม − <b>ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1)</b> − หักอื่นๆ · คำนวณภาษีแบบขั้นบันไดแล้ว</div>
    <div class="panel"><div class="head"><h2>รายละเอียดงวดและเอกสาร</h2><span class="sub" style="margin-left:8px">ตรวจความครบถ้วนก่อนออกเอกสาร</span></div>
      <div class="body flush" id="previewResult"></div>
    </div>
    <div class="panel"><div class="head"><h2>งวดที่ออกสลิปแล้ว</h2><span class="sub" style="margin-left:8px">ดูและพิมพ์ซ้ำ · แก้แล้วออกใหม่ (เจ้าของร้าน)</span></div>
      <div class="body flush" id="histResult"><div class="empty">กำลังโหลด…</div></div>
    </div>`;
  void loadPayrollHistory();
  const withPreview=fn=>()=>lastPreview?fn(lastPreview):toast("เลือกงวดและรอให้คำนวณเสร็จก่อน","bad");
  bindMenuButton($("#payItemsMenu"),()=>[
    {label:"คนเดียว",fn:withPreview(()=>addPayrollAdjustmentDialog())},
    {label:"หลายคนพร้อมกัน",fn:withPreview(()=>bulkPayItemsDialog())},
  ]);
  bindMenuButton($("#payDocsMenu"),()=>[
    {label:"ส่งออก Excel",fn:withPreview(p=>exportCSV(p,"preview"))},
    {label:"สปส.1-10 (ไฟล์ Excel)",fn:withPreview(exportSsoFiling)},
    {label:"ภ.ง.ด.1 (ไฟล์ Excel)",fn:withPreview(exportPndFiling)},
    {label:"เทียบยอดสุทธิกับงวดก่อน",fn:withPreview(payrollNetDiffDialog)},
    {label:"พิมพ์สรุป (PDF)",fn:withPreview(printMonthlySummary)},
  ]);
  $("#pCustomToggle").onclick=()=>{ const box=$("#pCustomRange"); box.hidden=!box.hidden; };
  bindPayPeriods();
  if(_payrollLastRange&&_payrollLastRange.start&&_payrollLastRange.end) syncPayrollPeriod(_payrollLastRange,_payrollLastRange.kind||"");
  [$("#pStart"),$("#pEnd")].forEach(input=>input.onchange=()=>{
    const range={start:$("#pStart").value,end:$("#pEnd").value};
    if(range.start&&range.end&&range.start<=range.end){ syncPayrollPeriod(range); void doPreview(); }
    else if(range.start&&range.end){ previewVersion++; lastPreview=null; $("#previewResult").replaceChildren(); $("#payrollCashHero").replaceChildren(); $("#payrollSummary").innerHTML='<div class="payroll-loading">วันสิ้นสุดต้องไม่ก่อนวันเริ่ม</div>'; }
  });
  // Weekly pay: daily staff open on last week's run; switching tabs swaps the period.
  if(await loadPayWeeklySetting()){
    if(payWeekly()){ _payWeekOffset=await dueWeekOffset(); if(!node.isConnected||state.page!=="payroll") return; const w=weeklyPayRange(_payWeekOffset); _payrollLastRange={...w,kind:"week"}; syncPayrollPeriod(w,"week"); }
    bindPayGroupBar(); $("#pCustomRange").hidden=paintPayPeriods();
  }
  // Nothing is calculated until a period is chosen from the list.
  if(_payrollLastRange) void doPreview();
  else $("#payrollSummary").innerHTML='<div class="payroll-loading">เลือกงวดด้านบน ระบบจะคำนวณให้ทันที</div>';
}

// #8 Monthly summary report (print → PDF): payroll net + leave days + OT per employee.
async function printMonthlySummary(data){
  const money=(n)=>Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const dateTh=(iso)=>{ if(!iso)return"—"; const d=new Date(iso+"T00:00:00+07:00"); return isNaN(d)?iso:d.toLocaleDateString("th-TH",{dateStyle:"long"}); };
  let invoiceSettings={};
  try{ invoiceSettings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){}
  const issuer=invoiceIssuer(invoiceSettings);
  const rows=(data.lines||[]).map(l=>`<tr>
    <td>${esc(l.name||empName(l.employeeId))}<br><span style="color:#6d7376;font-size:11px">${esc(l.employeeId)}</span></td>
    <td class="num">${l.workDays||0}</td><td class="num">${Math.round((l.otMinutes||0)/60*10)/10}</td>
    <td class="num">${Number(l.paidLeaveDays||0)+Number(l.unpaidLeaveDays||0)}</td>
    <td class="num">${money(l.grossPay)}</td><td class="num">${money(l.advanceDeduction)}</td>
    <td class="num">${money((l.sso||0)+(l.otherDeduction||0))}</td><td class="num">${money(l.wht||0)}</td><td class="num"><b>${money(l.netPay!=null?l.netPay:l.grossPay)}</b></td></tr>`).join("");
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>สรุปเงินเดือน ${esc(data.startDate)}</title>
    <style>${PRINT_FONTS}*{box-sizing:border-box}body{font-family:"Sarabun","Tahoma",sans-serif;color:#111;margin:0;padding:24px;background:#f3f4f6}
    .sheet{max-width:900px;margin:0 auto;background:#fff;padding:36px 40px;box-shadow:0 1px 6px rgba(0,0,0,.12)}
    .top{display:flex;justify-content:space-between;gap:22px;border-bottom:3px solid #212d33;padding-bottom:14px}.issuer-brand{display:flex;gap:12px;align-items:flex-start}.issuer-logo{width:58px;height:58px;object-fit:contain;flex:none}
    .co{font-size:18px;font-weight:700;color:#212d33;margin:0}.co-l{font-size:12px;color:#394246}
    h1{font-size:20px;margin:0}.sub{font-size:12px;color:#6d7376}
    table{width:100%;border-collapse:collapse;margin-top:20px;font-size:13px}
    th{background:#212d33;color:#fff;text-align:left;padding:8px 10px}th.num,td.num{text-align:right}
    td{padding:8px 10px;border-bottom:1px solid #e6e7e8}tfoot td{border-top:2px solid #212d33;font-weight:700}
    .pbtn{font:inherit;padding:8px 18px;border:0;border-radius:8px;background:#212d33;color:#fff;cursor:pointer}
    .tb{max-width:900px;margin:0 auto 12px;text-align:right}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none}.tb{display:none}}</style></head><body>
    <div class="tb"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet">
      <div class="top"><div class="issuer-brand">${printLogoMarkup(issuer)}<div><p class="co">${esc(issuer.name)}</p><div class="co-l">เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div></div></div>
        <div style="text-align:right"><h1>สรุปเงินเดือน</h1><div class="sub">งวด ${dateTh(data.startDate)} – ${dateTh(data.endDate)}</div></div></div>
      <table><thead><tr><th>พนักงาน</th><th class="num">วันทำงาน</th><th class="num">OT (ชม.)</th><th class="num">ลา (วัน)</th><th class="num">รวมรายได้ก่อนหัก</th><th class="num">หักเบิก</th><th class="num">ปกส./อื่นๆ</th><th class="num">ภาษี</th><th class="num">สุทธิ</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4">รวม ${fmtInt((data.lines||[]).length)} คน</td><td class="num">${money(data.totalGross)}</td><td class="num">${money(data.totalAdvance)}</td><td class="num">${money((data.totalSso||0)+(data.totalOther||0))}</td><td class="num">${money(data.totalWht||0)}</td><td class="num">${money(data.totalNet)}</td></tr></tfoot></table>
      <div class="sub" style="margin-top:16px">* ยอดสุทธิรวมภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) แบบขั้นบันไดแล้ว · ออกเมื่อ ${new Date().toLocaleDateString("th-TH",{dateStyle:"long"})}</div>
    </div></body></html>`;
  const w=window.open("","_blank"); if(!w){ toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างใหม่","bad"); return; }
  w.document.open(); w.document.write(html); w.document.close(); wirePrintDoc(w);
}

// Build a "forgot to check out" warning from preview/overview incompleteDays.
function incompleteWarningHtml(incompleteDays){
  const inc=incompleteDays||[];
  if(!inc.length) return "";
  const issueLabel=i=> i==="no_checkout"?"ลืมเช็กเอาต์" : i==="no_checkin"?"ไม่มีเช็กอิน" : "เวลาไม่ถูกต้อง";
  const rows=inc.slice(0,40).map(d=>`<li><b>${esc(d.name)}</b> <span class="sub">(${esc(d.employeeId)})</span> · ${fmtDate(d.date)} · <span style="color:#b45309">${issueLabel(d.issue)}</span>${d.checkIn?` · เข้า ${esc(d.checkIn)}`:""}${d.checkOut?` · ออก ${esc(d.checkOut)}`:""}</li>`).join("");
  return `<div class="notice" style="flex-direction:column;align-items:stretch">
    <div><b>มี ${fmtInt(inc.length)} วันที่เวลาไม่ครบ — ต้องแก้ก่อนออกสลิปทั้งงวด</b></div>
    <ul style="margin:8px 0 0;padding-left:20px;font-size:13px;line-height:1.7">${rows}${inc.length>40?`<li class="sub">… และอีก ${fmtInt(inc.length-40)} วัน</li>`:""}</ul>
    <div class="sub" style="margin-top:6px">พิมพ์ใบลงเวลาเพื่อตรวจสอบได้ เวลาที่ไม่ครบจะถูกตัดออกอัตโนมัติจากชั่วโมงรวมในตัวอย่าง</div>
  </div>`;
}

let previewVersion=0;
async function doPreview(){
  const host=$("#previewResult"); if(!host) return;
  const startDate=$("#pStart").value, endDate=$("#pEnd").value;
  const version=++previewVersion;
  const stale=()=>version!==previewVersion||!host.isConnected||startDate!==$("#pStart")?.value||endDate!==$("#pEnd")?.value;
  $("#previewResult").replaceChildren();
  lastPreview=null;
  if(startDate>endDate){ toast("วันสิ้นสุดต้องไม่ก่อนวันเริ่ม","bad");return; }
  if(!startDate||!endDate){ toast("เลือกช่วงวันที่ก่อน","bad"); return; }
  const summary=$("#payrollSummary");
  if(summary) summary.innerHTML=`<div class="payroll-loading">กำลังคำนวณ ${fmtDate(startDate)} – ${fmtDate(endDate)}…</div>`;
  await loadEmployees().catch(()=>{});
  if(stale())return;
  await withBtn(null, async ()=>{
    try{
      const [previewData, rulesData, timeData, periodsData]=await Promise.all([
        api("admin_preview_payroll",{startDate, endDate, ...payGroupArg()}),
        api("admin_list_pay_rules").catch(()=>({rules:[]})),
        api("admin_list_time_requests").catch(()=>({requests:[]})),
        api("admin_list_payrolls").catch(()=>({periods:[]})),
      ]);
      if(stale())return;
      // A range overlapping an already-locked period would pay those days twice
      // in the preview and is rejected at lock time — say so up front.
      const grpNow=payGroupsOn()?_payGroup:"all";
      const lockedOverlap=(periodsData.periods||[]).filter(p=>String(p.startDate)<=endDate&&String(p.endDate)>=startDate&&(grpNow==="all"||(p.payGroup||"all")==="all"||p.payGroup===grpNow)).sort((a,b)=>String(b.endDate).localeCompare(String(a.endDate)));
      const lockedPeriod=lockedOverlap.find(p=>p.startDate===startDate&&p.endDate===endDate);
      let data=previewData;
      if(lockedPeriod){
        const locked=await api("admin_get_payroll",{payrollId:lockedPeriod.payrollId});
        if(stale())return;
        data={...locked,incompleteDays:[],totalWht:locked.lines.reduce((n,l)=>n+Number(l.wht||0),0)};
      }
      const nextFree=lockedOverlap.length?(()=>{ const d=new Date(String(lockedOverlap[0].endDate).slice(0,10)+"T00:00:00Z"); d.setUTCDate(d.getUTCDate()+1); return d.toISOString().slice(0,10); })():"";
      lastPreview={startDate:data.startDate, endDate:data.endDate, lines:data.lines, totalGross:data.totalGross, totalAdvance:data.totalAdvance, totalNet:data.totalNet, totalSso:data.totalSso, totalOther:data.totalOther, totalWht:data.totalWht, incompleteDays:data.incompleteDays||[], reviewIssues:data.reviewIssues||[], payrollId:data.payrollId, status:data.status, period:{start:data.startDate, end:data.endDate, label:""}};
      const box=$("#previewResult");
      // Today's check-in without check-out is a shift still running, not a
      // problem to fix (owner 2026-12-21): keep it out of the action counts.
      const todayIso=todayISO(), openToday=(data.incompleteDays||[]).filter(d=>d.date===todayIso&&d.issue==="no_checkout");
      if(openToday.length) data.incompleteDays=(data.incompleteDays||[]).filter(d=>!openToday.includes(d));
      if(lastPreview) lastPreview.incompleteDays=data.incompleteDays||[];
      const openTodayNote=openToday.length?`<div class="notice blue">วันนี้ยังไม่เลิกงาน <b>${fmtInt(openToday.length)} คน</b> · ไม่นับเป็นรายการต้องแก้ และยังไม่นำวันนี้ไปคิดเงิน</div>`:"";
      const incWarn=openTodayNote+incompleteWarningHtml(data.incompleteDays);
      const lineByEmpIds=new Set((data.lines||[]).map(l=>l.employeeId));
      const incompleteCount=(data.incompleteDays||[]).length;
      const eligibleCount=(data.lines||[]).length;
      const incompleteByEmp=(data.incompleteDays||[]).reduce((map,d)=>{ map[d.employeeId]=(map[d.employeeId]||0)+1; return map; },{});
      const pendingOtList=(timeData.requests||[]).filter(r=>lineByEmpIds.has(r.employeeId)&&r.requestType==="overtime"&&r.status==="pending"&&r.workDate>=startDate&&r.workDate<=endDate);
      const pendingOtByEmp=new Set(pendingOtList.map(r=>r.employeeId)), pendingOtDays={}, pendingOtMin={};
      pendingOtList.forEach(r=>{ pendingOtDays[r.employeeId]=(pendingOtDays[r.employeeId]||0)+1; pendingOtMin[r.employeeId]=(pendingOtMin[r.employeeId]||0)+Number(r.requestedMinutes||0); });
      const ruleByEmp={};
      for(const r of rulesData.rules||[]){
        ruleByEmp[r.employeeId]=r.history ? { ...r, hasRule:r.history.some(v=>!v.effectiveFrom||v.effectiveFrom<=endDate) } : r;
      }
      const changes=(rulesData.rules||[]).flatMap(r=>lineByEmpIds.has(r.employeeId)
        ?(r.history||[]).filter(v=>v.effectiveFrom>data.startDate && v.effectiveFrom<=data.endDate)
          .map(v=>esc(r.name)+" · "+fmtDate(v.effectiveFrom)+" "+fmtBaht(v.baseRate)):[]);
      const overlapWarn=lockedPeriod?`<div class="notice blue">งวด ${esc(lockedPeriod.payrollId)} ปิดแล้ว · แสดงรายชื่อและยอดที่บันทึกเมื่อออกสลิป</div>`:lockedOverlap.length?`<div class="notice" style="border-color:#e6a59d;background:#fdeeee">⛔ ช่วงนี้ทับกับงวดที่ออกสลิปแล้ว: <b>${lockedOverlap.map(p=>`${esc(p.payrollId)} (${fmtDate(p.startDate)} – ${fmtDate(p.endDate)})`).join(" · ")}</b> — ยอดด้านล่างนับวันในงวดเดิมซ้ำ และจะออกสลิปงวดนี้ไม่ได้${nextFree&&nextFree<=endDate?` <button class="btn sub sm" id="pFixOverlap" type="button">เริ่มงวดใหม่ ${fmtDate(nextFree)}</button>`:""}</div>`:"";
      // Monthly staff: absent scheduled days (no attendance/leave, up to today) are deducted at salary ÷ days/month.
      const absLines=(data.lines||[]).filter(l=>l.absentDays>0&&Number(l.absenceDeduction||0)>0);
      const absWarn=absLines.length?`<div class="notice blue">หักขาดงาน (พนักงานรายเดือน${absLines.some(l=>l.absenceHalf)?" · ขาด 1 วัน หักค่าจ้างครึ่งวัน":" · เงินเดือน ÷ วัน/เดือน × วันขาด"}): ${absLines.map(l=>`<b>${esc(empName(l.employeeId))}</b> ขาด ${fmtInt(l.absentDays)} วัน จาก ${fmtInt(l.scheduledDays||0)} วันทำงาน = −${fmtBaht(l.absenceDeduction||0)}`).join(" · ")}</div>`:"";
      const rateWarn=changes.length?'<div class="notice blue">อัตราที่เริ่มใช้ระหว่างงวด · '+changes.join(" / ")+'</div>':"";
      const groupBasis=id=>{ const r=ruleByEmp[id]; const b=r&&(r.payBasis||r.history?.[0]?.payBasis); return b==="daily"?"daily":"monthly"; };
      const apartIds=new Set((data.paidApart||[]).map(x=>x.employeeId)), apartNote=apartIds.size?`<div class="notice blue">ออก${_payGroup==="outsource"?"บิล":"สลิป"}รายคนไปแล้ว จึงไม่รวมในงวดนี้: ${data.paidApart.map(x=>`<b>${esc(empName(x.employeeId))}</b> ${slipDays(x.startDate,x.endDate)}`).join(" · ")}${(data.apartLeft||[]).length?"<br><b>ยังเหลือวันที่ไม่ได้ออก</b> "+data.apartLeft.map(x=>esc(empName(x.employeeId))+" "+x.spans.map(s=>slipDays(s.start,s.end)).join(", ")).join(" · "):""}</div>`:"";
      const inPayGroup=id=>{ if(apartIds.has(id)) return false; if(!payGroupsOn()) return true; const out=isOutsourceEmp(id); if(_payGroup==="outsource") return out; if(out) return false; const daily=groupBasis(id)==="daily"; return _payGroup==="daily"?daily:(!daily||!_payWeeklyOn); };
      const activeEmployees=lockedPeriod?data.lines.map(l=>({id:l.employeeId,name:l.name||empName(l.employeeId)})):
        (state.employees||[]).filter(e=>String(e.status||"active").toLowerCase()==="active"&&inPayGroup(e.id));
      for(const l of data.lines||[])if(!activeEmployees.some(e=>e.id===l.employeeId))
        activeEmployees.push({id:l.employeeId,name:l.name||empName(l.employeeId)});
      if(payGroupsOn()&&_payGroup!=="monthly"&&!activeEmployees.length&&!data.reviewIssues?.length){
        box.innerHTML=`<div class="empty" style="padding:28px">${_payGroup==="daily"?"ยังไม่มีพนักงานรายวัน · ตั้งประเภทค่าจ้างเป็น “รายวัน” ในหน้าค่าจ้างและ OT ก่อน":"ยังไม่มีผู้รับเหมา · ตั้งประเภทการจ้างเป็นผู้รับเหมาในหน้าพนักงาน"}</div>`;
        if(summary) summary.innerHTML=`<div class="payroll-loading">ไม่มี${_payGroup==="daily"?"พนักงานรายวัน":" ผู้รับเหมา"}ในงวดนี้</div>`;
        return;
      }
      const payDoc=_payGroup==="outsource"?"บิล":"สลิป";
      const lineByEmp={}; (data.lines||[]).forEach(l=>lineByEmp[l.employeeId]=l);
      const payrollRows=(activeEmployees.length?activeEmployees:(data.lines||[]).map(l=>({id:l.employeeId,name:empName(l.employeeId)}))).map(emp=>{
        const line=lineByEmp[emp.id];
        let state="ready", label=payDoc==="บิล"?"พร้อมออกบิล":"พร้อมออกสลิป", action="ออก"+payDoc, target="slip";
        if(lockedPeriod&&line)label="ยอดที่ปิดไว้";
        else if(pendingOtByEmp.has(emp.id)){ state="waiting"; label=`OT รอ ${fmtInt(pendingOtDays[emp.id])} วัน · ${fmtHours(pendingOtMin[emp.id])}`; action="อนุมัติ OT"; target="otq:"+emp.id; }
        else if(!ruleByEmp[emp.id]?.hasRule){ state="blocked"; label="ยังไม่ตั้งค่าจ้าง"; action="ตั้งค่าจ้าง"; target="payrules"; }
        else if(incompleteByEmp[emp.id]&&line){ state="blocked"; label=`แก้เวลาไม่ครบ ${fmtInt(incompleteByEmp[emp.id])} วัน`; action="ดูใบลงเวลา"; target="slip"; }
        else if(line?.reviewIssues?.length){state="blocked";label=line.reviewIssues[0];}
        else if(line&&!line.reviewedAt){state="waiting";label="รอตรวจยอด";action="ตรวจรายคน";}
        else if(Number(line?.lateAbsenceDeduction||0)>0){ label=`มาสาย ${fmtInt(line.lateMinutes||0)} นาที · หัก ${fmtBaht(line.lateAbsenceDeduction)}`; }
        else if(!line){ state="waiting"; label="ไม่มีเวลาครบในงวด"; action="ตรวจเวลา"; target="owner"; }
        return {emp,line,state,label,action,target};
      }).sort((a,b)=>Number(a.state==="ready")-Number(b.state==="ready") || String(a.emp.name||a.emp.id).localeCompare(String(b.emp.name||b.emp.id),"th"));
      const payrollReady=!data.reviewIssues?.length&&payrollRows.some(r=>r.state==="ready") && payrollRows.every(r=>r.state!=="blocked"&&r.state!=="waiting");
      const pendingOtCount=pendingOtByEmp.size;
      const periodBlocked=incompleteCount>0||pendingOtCount>0||!!data.reviewIssues?.length||payrollRows.some(r=>r.state!=="ready");
      const readyPayrollRows=periodBlocked?[]:payrollRows.filter(r=>r.state==="ready"&&r.target==="slip"&&r.line);
      const readyCount=payrollRows.filter(r=>r.state==="ready").length;
      const missingRateCount=payrollRows.filter(r=>r.target==="payrules").length;
      const lateAbsenceHasDeduct=Number(data.totalLateAbsenceDeduction||0)>0;
      const lateAbsenceNotice=Number(data.totalLateMinutes||0)>0?`<div class="notice" style="margin:0 0 12px;border-color:#f0d49a;background:#fff7ea"><div><b>กติกามาสาย:</b> มาสายเกินเวลาผ่อนผันรวม ${fmtInt(data.totalLateMinutes||0)} นาทีในงวดนี้${lateAbsenceHasDeduct?` · หักค่าจ้างตามนาทีที่สายรวม −${fmtBaht(data.totalLateAbsenceDeduction)}`:" · ไม่หักค่าจ้าง ตัดที่เบี้ยขยันของเดือนนั้น"}<br><span class="sub">เปลี่ยนได้ที่ ตั้งค่า · เมื่อมาสาย</span></div></div>`:"";
      const cashPending=incompleteCount||pendingOtCount||missingRateCount;
      // Only a finished period with nothing left to check is money to transfer.
      const running=!lockedPeriod&&String(data.endDate||endDate)>=todayISO();
      const cashHero=$("#payrollCashHero");
      if(cashHero) cashHero.innerHTML=`<section class="payroll-cash-hero ${cashPending||running?"is-pending":""}" aria-label="ยอดเงินของงวด">
          <div class="pch-main"><span>${lockedPeriod?"ยอดสุทธิที่ออกสลิปแล้ว":running?"ยอดประมาณการ · งวดยังไม่จบ อย่าเพิ่งโอน":cashPending?"ยอดประมาณการ · ยังมีเรื่องต้องตรวจ อย่าเพิ่งโอน":"ยอดของงวดนี้ · ออกสลิปก่อนแล้วค่อยโอน"}</span><b>${fmtBaht(data.totalNet!=null?data.totalNet:data.totalGross)}</b><small>${fmtInt((data.lines||[]).length)} คน · งวด ${fmtDate(data.startDate)} – ${fmtDate(data.endDate)} · ${lockedPeriod?"อ้างอิงข้อมูลเมื่อออกสลิป":running?"พนักงานรายเดือนคิดเงินเดือนเต็มงวดไว้แล้ว ยอดเปลี่ยนได้ถ้ามีขาด ลา หรือ OT":cashPending?"ยอดอาจเปลี่ยนหลังเคลียร์รายการค้าง":"ยอดคำนวณก่อนยืนยันการจ่าย"}</small></div>
          <div class="pch-side"><div><span>นำส่งสรรพากร (ภ.ง.ด.1)</span><b>${fmtBaht(data.totalWht||0)}</b></div><div><span>นำส่ง ปกส. (สปส.1-10)</span><b>${fmtBaht((data.totalSso||0)*2)}</b></div></div>
        </section>`;
      if(summary) summary.innerHTML=`
        <section class="payroll-readiness-desk ${readyPayrollRows.length?"is-ready":"is-blocked"}"><div class="payroll-readiness-copy"><span>${readyPayrollRows.length?"พร้อมดำเนินการ":`ยังออก${payDoc}ไม่ได้`}</span><b>${readyPayrollRows.length?`ออก${payDoc}ได้ ${fmtInt(readyPayrollRows.length)} คน`:"ตรวจใบลงเวลาและตั้งค่าจ้างก่อน"}</b><small>${payrollRows.length?`ทั้งหมด ${fmtInt(payrollRows.length)} คน · ต้องตรวจเพิ่ม ${fmtInt(payrollRows.length-readyPayrollRows.length)} คน · ยืนยันก่อนออก${payDoc}`:"ยังไม่มีข้อมูลในงวดนี้"}</small></div><div class="payroll-readiness-action">${readyPayrollRows.length?`<button class="btn" data-payroll-desk-action="issue">ตรวจและออก${payDoc} ${fmtInt(readyPayrollRows.length)} คน</button>`:""}</div></section>
        <div class="payroll-metric"><span>พนักงานที่คำนวณได้</span><b>${fmtInt((data.lines||[]).length)} คน</b><em>มีค่าจ้างและเวลาเข้าครบ</em></div>
        <div class="payroll-metric"><span>รายได้รวม</span><b>${fmtBaht(data.totalGross)}</b><em>ก่อนหักรายการ</em></div>
        <div class="payroll-metric"><span>ยอดหักรวม</span><b>${fmtBaht((data.totalAdvance||0)+(data.totalSso||0)+(data.totalWht||0)+(data.totalOther||0))}</b><em>เบิก / ปกส. / ภาษี / อื่นๆ</em></div>`;
      const thB={monthly:"รายเดือน",daily:"รายวัน",hourly:"รายชั่วโมง"};
      const basisWarn=(data.basisChanges||[]).length?`<div class="notice amber"><b>ออกสลิปงวดนี้ไม่ได้: มีคนเปลี่ยนประเภทค่าจ้างกลางงวด</b> · ${data.basisChanges.map(c=>`${esc(empName(c.employeeId))} เปลี่ยนจาก${thB[c.from]||esc(c.from)}เป็น${thB[c.to]||esc(c.to)} วันที่ ${fmtDate(c.date)}`).join(" · ")}<br>ให้แยกงวด: งวดแรกจบก่อนวันเปลี่ยน แล้วเริ่มงวดใหม่ตั้งแต่วันเปลี่ยน</div>`:"";
      box.innerHTML=basisWarn+overlapWarn+apartNote+rateWarn+absWarn+`<div class="payroll-readiness ${readyCount?"":"is-blocked"}"><div><span class="ready-dot"></span><b>${periodBlocked?`รอแก้เวลาและตรวจ OT ก่อนออก${payDoc}`:payrollReady?`พร้อมออก${payDoc}ทั้งงวด`:readyCount?`ออก${payDoc}ได้ ${fmtInt(readyCount)} คนที่พร้อม`:`ยังไม่มีคนพร้อมออก${payDoc}`}</b><span class="sub"> · ${incompleteCount?`เวลาไม่ครบ ${fmtInt(incompleteCount)} วัน`:pendingOtCount?`OT รออนุมัติ ${fmtInt(pendingOtCount)} คน`:"ตรวจสถานะรายบุคคลด้านล่าง"}</span></div></div><section class="payroll-action-queue" aria-label="งานที่ต้องจัดการก่อนออก${payDoc}"><div class="payroll-action-queue-head"><div><b>งานที่ต้องจัดการ</b><small>แก้เฉพาะรายการที่ทำให้งวดหยุดหรือรออนุมัติ</small></div><span>${fmtInt(Math.max(0,payrollRows.length-readyCount))} รายการ</span></div><div class="payroll-status-rail"><div class="payroll-state ready"><span>พร้อมออก${payDoc}</span><b>${fmtInt(readyCount)}</b><small>คำนวณจากเวลาเข้าครบ</small></div><div class="payroll-state review"><span>เวลาไม่ครบ</span><b>${fmtInt(incompleteCount)} วัน</b><small>ยังแสดงในใบลงเวลา</small></div><div class="payroll-state waiting"><span>OT รออนุมัติ</span><b>${fmtInt(pendingOtList.length)} วัน</b><small>${fmtInt(pendingOtCount)} คน</small></div><div class="payroll-state blocked"><span>ต้องตั้งค่าจ้าง</span><b>${fmtInt(missingRateCount)}</b><small>แก้ก่อนออก${payDoc}</small></div></div></section>`+lateAbsenceNotice+((data.shortfallPolicy&&data.shortfallPolicy!=="none"&&(data.shortDaysCount||0)>0)?`<div class="notice" style="margin:0 0 12px;border-color:#f0d49a;background:#fff7ea"><div><b>กติกาไม่ครบกะ:</b> ${data.shortfallPolicy==="deduct_wage"?"ตัดค่าแรงตามสัดส่วน":"หัก OT เท่าชั่วโมงที่ขาด"} · มี ${fmtInt(data.shortDaysCount)} วันที่ไม่ครบกะในงวดนี้${(data.totalShortfallDeduction||0)>0?` · ตัดค่าแรงรวม −${fmtBaht(data.totalShortfallDeduction)}`:""}</div></div>`:"")+incWarn+`
        <div class="payroll-table-tools"><span class="table-caption">${fmtDate(startDate)} – ${fmtDate(endDate)} · รายการในงวด <b>${fmtInt(payrollRows.length)}</b> คน · เรียงตามผู้ที่ต้องดำเนินการ</span><div class="payroll-filter-set" role="group" aria-label="กรองรายการเงินเดือน"><button class="active" data-payroll-filter="all">ทั้งหมด ${fmtInt(payrollRows.length)}</button><button data-payroll-filter="action">ต้องจัดการ ${fmtInt(Math.max(0,payrollRows.length-readyCount))}</button></div></div>
        <div class="payroll-pay-scroll"><table class="payroll-pay-table"><thead><tr><th>พนักงาน</th><th>ความพร้อม</th><th class="num">วันทำงาน</th><th class="num">ชม.ปกติ</th><th class="num">OT</th>
          <th class="num">รวมรายได้ก่อนหัก</th><th class="num">หักรวม</th><th class="num net-col">สุทธิที่ต้องจ่าย</th><th data-nosort></th></tr></thead>
        <tbody>${payrollRows.map((row,idx)=>{ const l=row.line||{}; const badge=row.state==="ready"?"green":row.state==="waiting"?"amber":"red"; return `
          <tr data-payroll-state="${esc(row.state)}" data-emp="${esc(row.emp.id)}"><td class="person">${esc(row.emp.name||empName(row.emp.id))}<span class="sub">${esc(row.emp.id)}</span></td>
            <td><span class="badge ${badge}">${esc(row.label)}</span></td><td class="num">${l.workDays!=null?fmtInt(l.workDays):"—"}</td><td class="num">${l.regularMinutes!=null?fmtHours(l.regularMinutes):"—"}</td>
            <td class="num">${l.otMinutes!=null?fmtHours(l.otMinutes):"—"}</td>
            <td class="num">${l.grossPay!=null?fmtBaht(l.grossPay):"—"}${l.attendanceBonus?`<span class="sub">รวมเบี้ยขยัน ${fmtBaht(l.attendanceBonus)}</span>`:""}</td>
            <td class="num" title="เบิก ${fmtBaht(l.advanceDeduction||0)} · ปกส. ${fmtBaht(l.sso||0)} · ภาษี ${fmtBaht(l.wht||0)} · อื่นๆ ${fmtBaht(l.otherDeduction||0)}">${((l.advanceDeduction||0)+(l.sso||0)+(l.wht||0)+(l.otherDeduction||0))?'-'+fmtBaht((l.advanceDeduction||0)+(l.sso||0)+(l.wht||0)+(l.otherDeduction||0)):"—"}${l.advanceOwed>0?`<label class="adv-skip-toggle${l.advanceSkipped?"":" on"}" title="เงินเบิกค้างคืน ${fmtBaht(l.advanceOwed)}"><input type="checkbox" data-adv-skip="${esc(row.emp.id)}" ${l.advanceSkipped?"":"checked"}> ${l.advanceSkipped?"ไม่หักเบิกงวดนี้":"หักเบิก "+fmtBaht(l.advanceDeduction||0)}</label>`:""}</td>
            <td class="num net-col"><b>${l.grossPay!=null?fmtBaht(l.netPay!=null?l.netPay:l.grossPay):"—"}</b></td>
            <td class="num">${row.target==="slip"?`<button class="btn sub sm" data-timesheet="${idx}">${lockedPeriod?"ดูเวลา / พิมพ์":"ตรวจเวลารายคน"}</button>`:`<button class="btn sub sm" data-payroll-nav="${esc(row.target)}">${esc(row.action)}</button>`}</td></tr>`; }).join("")}
        </tbody>
        <tfoot><tr><td colspan="5" style="text-align:right;font-weight:700;padding:13px 14px">รวมทั้งงวด</td>
          <td class="num" style="padding:13px 14px">${fmtBaht(data.totalGross)}</td>
          <td class="num" style="padding:13px 14px">${((data.totalAdvance||0)+(data.totalSso||0)+(data.totalWht||0)+(data.totalOther||0))?"-"+fmtBaht((data.totalAdvance||0)+(data.totalSso||0)+(data.totalWht||0)+(data.totalOther||0)):"—"}</td>
          <td class="num net-col" style="font-weight:800;padding:13px 14px">${fmtBaht(data.totalNet!=null?data.totalNet:data.totalGross)}</td><td></td></tr></tfoot></table></div><div class="payroll-table-empty" id="payrollTableEmpty">ไม่มีรายการในตัวกรองนี้</div>
        <div class="body payroll-foot-note sub">${payrollReady?`กดตรวจเวลารายคนเพื่อแก้รายการและออก${payDoc}`:`แก้รายการที่ต้องจัดการให้ครบก่อนออก${payDoc}`}</div>`;
      if(!lockedPeriod && data.reviewIssues?.length){
        const warn=el('<div class="notice amber"></div>');
        warn.textContent="ยังออกสลิปไม่ได้ · "+[...new Set(data.reviewIssues.map(x=>x.employeeId+" "+x.message.replace(/^\d{4}-\d{2}-\d{2} มีเวลา/,"มีเวลา")))].join(" • ");
        box.prepend(warn);
      }
      const fixOv=box.querySelector("#pFixOverlap"); if(fixOv) fixOv.onclick=()=>{ syncPayrollPeriod({start:nextFree,end:endDate}); void doPreview(); };
      box.querySelectorAll("[data-timesheet]").forEach(b=>b.onclick=()=>{
        const line=payrollRows[+b.dataset.timesheet].line;
        if(lockedPeriod)return openLockedPerson(lockedPeriod.payrollId,line.employeeId);
        return payrollTimesheetDialog(line,{...lastPreview.period,periodBlocked});
      });
      box.querySelectorAll("[data-adv-skip]").forEach(cb=>{ cb.onclick=e=>e.stopPropagation(); cb.onchange=()=>{ const per=lastPreview?.period; if(!per) return; cb.disabled=true; void setAdvanceSkip(per,cb.dataset.advSkip,!cb.checked); }; });
      attachButtonMenu(box,"tr[data-emp]",row=>{ const emp=row.dataset.emp, per=lastPreview?.period; if(!per) return [];
        const ln=(lastPreview?.lines||[]).find(x=>x.employeeId===emp);
        const advItem=ln&&ln.advanceOwed>0?[{label:ln.advanceSkipped?`หักเงินเบิกงวดนี้ (${fmtBaht(ln.advanceDue)})`:`ไม่หักเงินเบิกงวดนี้ · เลื่อนไปงวดหน้า`,fn:()=>setAdvanceSkip(per,emp,!ln.advanceSkipped)}]:[];
        const nItems=(ln?.adjustmentItems||[]).length;
        const itemLbl=(isOutsourceEmp(emp)?"รายการงาน (เช่น ค่างานอีเวนต์)":"รายการเงินในงวดนี้")+(nItems?` · ${nItems} รายการ`:" · เพิ่ม");
        return [...advItem,{label:itemLbl,fn:()=>addRunItemDialog(per,emp)},{label:"ตรวจ OT รออนุมัติ",fn:()=>otReviewDialog(emp,per.start,per.end,()=>refreshPayrollPreviewInPlace())},
          {label:"ออก"+(isOutsourceEmp(emp)?"บิล":"สลิป")+"คนนี้",fn:()=>void personSlipDialog(emp,{start:per.start,end:per.end})},
          {label:"เปิดปฏิทินการทำงาน",fn:()=>openAttendanceCalendar(emp)}]; });
      if(lockedPeriod){
        const label="ออกสลิปแล้ว";
        const desk=summary?.querySelector(".payroll-readiness-desk");
        if(desk){
          desk.innerHTML=`<div class="payroll-readiness-copy"><span>${label}</span><b>ตรวจและพิมพ์เอกสารจากงวดเดิม</b></div><button class="btn" type="button">ดูงวดที่ออกสลิปแล้ว</button>`;
          desk.querySelector("button").onclick=()=>viewSnapshot(lockedPeriod.payrollId);
        }
        box.querySelectorAll("[data-adv-skip]").forEach(cb=>cb.disabled=true);
      }else{
        summary?.querySelectorAll("[data-payroll-desk-action]").forEach(button=>button.onclick=()=>readyPayslipReviewDialog(readyPayrollRows,lastPreview.period));
      }
      box.querySelectorAll("[data-payroll-filter]").forEach(button=>button.onclick=()=>{
        const filter=button.dataset.payrollFilter;
        box.querySelectorAll("[data-payroll-filter]").forEach(x=>x.classList.toggle("active",x===button));
        let shown=0;
        box.querySelectorAll("tr[data-payroll-state]").forEach(row=>{ const visible=filter==="all"||(filter==="action"&&row.dataset.payrollState!=="ready"); row.hidden=!visible; if(visible)shown++; });
        $("#payrollTableEmpty",box).classList.toggle("show",shown===0);
      });
      box.querySelectorAll("[data-payroll-nav]").forEach(b=>b.onclick=()=>{
        if(b.dataset.payrollNav.startsWith("otq:")) return otReviewDialog(b.dataset.payrollNav.slice(4),startDate,endDate,()=>refreshPayrollPreviewInPlace());
        if(b.dataset.payrollNav==="owner") reviewPayrollRange(startDate,endDate);
        go(b.dataset.payrollNav);
      });
    }catch(err){ if(stale())return; toast(err.message,"bad"); $("#previewResult").innerHTML=`<div class="empty">${esc(err.message)}</div>`; if(summary) summary.innerHTML=`<div class="payroll-loading">ยังคำนวณงวดนี้ไม่ได้: ${esc(err.message)}</div>`; }
  });
}

function readyPayslipReviewDialog(rows, period){
  const body=el(`<div><div class="notice blue"><div><b>รายการที่พร้อมออกสลิป</b><br><span class="sub">แสดงเฉพาะผู้ที่มีเวลาเข้าครบ ค่าจ้างครบ และไม่มี OT รออนุมัติในงวดนี้ เลือกพนักงานเพื่อตรวจรายการหักและออกสลิป</span></div></div><div class="panel" style="margin:12px 0 0"><div class="body flush"><table><thead><tr><th>พนักงาน</th><th class="num">รายได้ก่อนหัก</th><th class="num">เงินได้สุทธิ</th><th data-nosort></th></tr></thead><tbody>${rows.map((row,index)=>`<tr><td class="person">${esc(row.emp.name||empName(row.emp.id))}<span class="sub">${esc(row.emp.id)}</span></td><td class="num">${fmtBaht(row.line.grossPay)}</td><td class="num"><b>${fmtBaht(row.line.netPay!=null?row.line.netPay:row.line.grossPay)}</b></td><td class="num"><button class="btn sub sm" data-ready-slip="${index}">ตรวจใบลงเวลา</button></td></tr>`).join("")}</tbody></table></div></div></div>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  openModal("ตรวจสลิปที่พร้อมออก",body,[close]);
  body.querySelectorAll("[data-ready-slip]").forEach(b=>b.onclick=()=>{ const row=rows[+b.dataset.readySlip]; closeModal(); payrollTimesheetDialog(row.line,period); });
}

// Net for any payroll line, preview or locked snapshot: use the server net when
// present, else reconstruct it from the same components the payslip uses.
function payrollLineNet(l){
  if(!l) return 0;
  if(l.netPay!=null) return Number(l.netPay);
  return Math.max(0, Number(l.grossPay||0)-Number(l.advanceDeduction||0)-Number(l.sso||0)-Number(l.wht||0)-Number(l.otherDeduction||0));
}
// #4 — per-person net difference vs the previous locked period, with the reason
// taken from which calculation components moved.  On-demand so it only fetches
// the prior snapshot when the reviewer asks.  Sum of per-person Δ reconciles to
// (new total net − old total net) by construction, since the rows are the union
// of both periods' employees.
async function payrollNetDiffDialog(preview){
  if(!preview||!(preview.lines||[]).length){ toast("ยังไม่มียอดงวดนี้ให้เทียบ","bad"); return; }
  const curStart=preview.startDate||preview.period?.start||"";
  try{
    const list=await api("admin_list_payrolls");
    // Compare with the same pay group only: a daily week next to an outsource
    // week makes everybody look new.
    const grp=payGroupsOn()?_payGroup:"all";
    const prior=(list.periods||[])
      .filter(p=>String(p.status)==="locked" && prRunKey(p).split("|")[0]===grp && String(p.endDate||"")<String(curStart))
      .sort((a,b)=>String(b.endDate).localeCompare(String(a.endDate)))[0];
    if(!prior){ toast("ยังไม่มีงวดก่อนหน้าของกลุ่มนี้ที่ปิดไว้ให้เทียบ","bad"); return; }
    const prev=await api("admin_get_payroll",{payrollId:prior.payrollId});
    const prevByEmp={}; (prev.lines||[]).forEach(l=>prevByEmp[l.employeeId]=l);
    const curByEmp={}; (preview.lines||[]).forEach(l=>curByEmp[l.employeeId]=l);
    const ids=Array.from(new Set([...(preview.lines||[]).map(l=>l.employeeId),...(prev.lines||[]).map(l=>l.employeeId)]));
    const comp=[["grossPay","รายได้"],["advanceDeduction","เบิก"],["sso","ปกส."],["wht","ภาษี"],["otherDeduction","อื่นๆ"]];
    const money=v=>`${v>0?"+":"−"}${fmtBaht(Math.abs(Math.round(v*100)/100))}`;
    let sumNew=0,sumOld=0,sumDiff=0;
    const rows=ids.map(id=>{
      const c=curByEmp[id],p=prevByEmp[id];
      const nNew=c?payrollLineNet(c):0, nOld=p?payrollLineNet(p):0, d=nNew-nOld;
      sumNew+=nNew; sumOld+=nOld; sumDiff+=d;
      let reason;
      if(!p) reason='<span class="badge green">พนักงานใหม่ในงวดนี้</span>';
      else if(!c) reason='<span class="badge red">ไม่มีในงวดนี้</span>';
      else {
        // A deduction rising LOWERS net, so flip its sign for a net-effect reason.
        const parts=comp.map(([k,lbl])=>{ const dv=Number(c[k]||0)-Number(p[k]||0); if(!Math.round(dv)) return null; const eff=k==="grossPay"?dv:-dv; return `${lbl} ${money(eff)}`; }).filter(Boolean);
        reason=parts.length?`<span class="sub">${esc(parts.join(" · "))}</span>`:'<span class="sub">ไม่เปลี่ยนแปลง</span>';
      }
      return {id,nNew,nOld,d,reason};
    }).sort((a,b)=>Math.abs(b.d)-Math.abs(a.d));
    const reconcile=Math.round(sumDiff)===Math.round(sumNew-sumOld);
    const body=el(`<div>
      <div class="notice blue">เทียบยอดสุทธิรายคน · งวดนี้ ${fmtDate(curStart)} เทียบกับงวดก่อน <b>${esc(prior.payrollId)}</b> (${fmtDate(prior.startDate)} – ${fmtDate(prior.endDate)})<br><span class="sub">เหตุผลมาจากรายการคำนวณที่เปลี่ยน (ผลต่อยอดสุทธิ) · งวดต่างกันยอดจึงต่างได้ตามปกติ</span></div>
      <div class="net-diff" style="max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:10px">
      <table><thead><tr><th>พนักงาน</th><th class="num">สุทธิงวดก่อน</th><th class="num">สุทธิงวดนี้</th><th class="num">ส่วนต่าง</th><th>เหตุผล</th></tr></thead>
      <tbody>${rows.map(r=>`<tr><td class="person">${esc(empName(r.id))}<span class="sub">${esc(r.id)}</span></td>
        <td class="num">${r.nOld?fmtBaht(r.nOld):"—"}</td><td class="num">${r.nNew?fmtBaht(r.nNew):"—"}</td>
        <td class="num"><b style="color:${r.d>0?"#4e7d1e":r.d<0?"#b91c1e":"var(--muted)"}">${Math.round(r.d)?money(r.d):"0"}</b></td>
        <td>${r.reason}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td style="text-align:right;font-weight:700">รวม</td><td class="num">${fmtBaht(sumOld)}</td><td class="num">${fmtBaht(sumNew)}</td><td class="num"><b>${money(sumNew-sumOld)}</b></td>
        <td>${reconcile?'<span class="badge good">ผลรวมส่วนต่างตรงกับยอดสุทธิใหม่ − เดิม</span>':'<span class="badge red">ผลรวมไม่ตรง — โปรดตรวจสอบ</span>'}</td></tr></tfoot></table></div></div>`);
    const close=el(`<button class="btn">ปิด</button>`); close.onclick=closeModal;
    openModal("ส่วนต่างสุทธิเทียบงวดก่อน",body,[close]);
  }catch(err){ toast(err.message||"เทียบงวดก่อนไม่สำเร็จ","bad"); }
}

// Skip or restore this run's advance installment, then recalculate in place.
async function setAdvanceSkip(period, employeeId, skip){
  try{
    const r=await api("admin_set_advance_skip",{startDate:period.start,endDate:period.end,employeeId,skip,reason:skipReason(skip)});
    toast(r.message||"บันทึกแล้ว","good");
    await refreshPayrollPreviewInPlace();
  }catch(err){ toast(err.message||"เปลี่ยนการหักเบิกไม่สำเร็จ","bad"); }
}
async function refreshPayrollPreviewInPlace(){
  // Recalculate only the existing preview panel.  Inputs, selected period and
  // scroll position stay in place so editing feels like a desktop app.
  await doPreview();
}

// Payroll review is deliberately a read-only, per-person timesheet.  It makes
// the evidence behind a payroll line visible before the irreversible lock;
// corrections still flow through attendance/OT rules so the preview can be
// recalculated from one source of truth.
async function payrollTimesheetDialog(line, period, snapshot=null, opts={}){
  if(!line||!period?.start||!period?.end){ toast("ไม่พบข้อมูลงวดสำหรับใบลงเวลา","bad"); return; }
  // In-place refresh: keep the old content and scroll position on screen while
  // the new numbers load, so approving OT does not flash or jump to the top.
  const oldBody=$("#modal .m-body"), keepTop=opts.inPlace&&oldBody?oldBody.scrollTop:0;
  const body=el(`<div>${opts.inPlace&&oldBody?oldBody.firstElementChild?.innerHTML||"":'<div class="empty">กำลังโหลดใบลงเวลา…</div>'}</div>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  openModal(`ตรวจใบลงเวลา · ${empName(line.employeeId)}`,body,[close]);
  const restoreTop=()=>{ if(keepTop){ const mb=$("#modal .m-body"); if(mb) mb.scrollTop=keepTop; } };
  restoreTop(); setTimeout(restoreTop,0);
  // Walk through the run person by person (owner 2026-12-21).
  const navLines=(snapshot?.lines||period.people||lastPreview?.lines||[]).filter(l=>l&&l.employeeId);
  const navIdx=navLines.findIndex(l=>l.employeeId===line.employeeId);
  try{
    let [attendance, holidays, policyData,shiftData]=await Promise.all([
      api("admin_attendance_days",{employeeId:line.employeeId,startDate:period.start,endDate:period.end}),
      api("admin_list_holidays").catch(()=>({holidays:[]})),
      api("admin_get_ot_policy").catch(()=>({policy:{}})),
      api("admin_get_settings"),
    ]);
    const shift=shiftData.settings||{};
    const lunch=Math.max(0,Number(shift.lunch_break_min||60));
    attendance={...attendance,days:(attendance.days||[]).map(d=>({...d,workedMinutes:Math.max(0,d.workedMinutes-lunch),
      base:d.status==="complete"&&pmHM(d.checkIn)>empLateMin(shift,line.employeeId,d.date)?"late":undefined}))};
    const holidayByDate={}; (holidays.holidays||[]).forEach(h=>holidayByDate[h.date]=h);
    const policy=policyData.policy||{}, specialByDate={};
    // Mirror the server's documented priority for display only. Payroll itself
    // remains authoritative on the Edge Function; this explains why a date has
    // a premium instead of inventing a value in the client.
    (attendance.days||[]).forEach(d=>{
      const holiday=holidayByDate[d.date], dow=new Date(d.date+"T00:00:00Z").getUTCDay();
      let multiplier=1, label="", source="";
      if(policy.ot_auto_apply!=="false"){
        if(holiday&&Number(holiday.multiplier)>0){ multiplier=Number(holiday.multiplier); label=holiday.name||"วันพิเศษ"; source="day"; }
        else if(holiday){ multiplier=Number(policy.holiday_multiplier)||2; label=holiday.name||"วันหยุด"; source="policy"; }
        else if(dow===0){ multiplier=Number(policy.ot_sunday_multiplier)||2; label="วันอาทิตย์"; source="policy"; }
        else if(dow===6&&policy.ot_saturday_enabled==="true"){ multiplier=Number(policy.ot_saturday_multiplier)||1.5; label="วันเสาร์"; source="policy"; }
      }
      // #6 — say whether the premium came from the OT policy defaults or an
      // explicit per-day rate the admin set, so reviewers can trust the number.
      if(multiplier>1) specialByDate[d.date]={label,multiplier,source};
    });
    const stdOf=date=>{ const x=empShift(shift,line.employeeId,date); return Math.max(0,pmHM(x.shift_end||"17:00")-pmHM(x.shift_start||"09:00")-lunch); };
    const reviewDays=(attendance.days||[]).slice();
    if(!snapshot&&!isOutsourceEmp(line.employeeId)){
      const [lr,rr]=await Promise.all([api("admin_list_leave_requests"),api("admin_list_pay_rules")]);
      if(!body.isConnected)return;
      const rule=rr.rules?.find(r=>r.employeeId===line.employeeId);
      reviewDays.push(...reviewCalendarGaps(line.employeeId,period,reviewDays,rule,shift,holidays.holidays||[],pmLeaveDates(lr.requests||[],period.start,period.end),todayISO()));
    }
    reviewDays.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    const rows=reviewDays.map(d=>{
      if(d.status==="leave"||d.status==="missing"){
        const onLeave=d.status==="leave";
        return `<tr><td>${fmtDate(d.date)}</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td><span class="badge ${onLeave?"":"amber"}">${onLeave?"ลาอนุมัติ":"ไม่มีบันทึก"}</span></td><td>${onLeave?"—":'<button type="button" class="btn sub sm" data-ts-edit="'+esc(d.date)+'">เพิ่มเวลา</button>'}</td></tr>`;
      }
      const special=specialByDate[d.date], premium=special?`×${special.multiplier}`:"—";
      const short=d.status==="complete"&&d.workedMinutes>0&&d.workedMinutes<stdOf(d.date);
      // Say briefly WHY the day is incomplete so the reviewer knows what to fix
      // (missing check-in vs check-out vs no punch at all) instead of a generic label.
      const incReason=d.checkIn&&!d.checkOut?"ลืมเช็กเอาต์ · ไม่มีเวลาออก":!d.checkIn&&d.checkOut?"ไม่มีเวลาเข้า":"ไม่มีการลงเวลา";
      const status=d.status!=="complete"?`<div class="ts-auto-cut-cell"><span class="badge amber">เวลาไม่ครบ</span><small>${incReason}</small></div>`:short?`<span class="badge amber">ไม่ครบกะ</span>`:`<span class="badge"><span class="dot"></span>ครบ</span>`;
      const worked=d.workedMinutes?(short?`<span style="color:#c9780f;font-weight:700">${fmtHours(d.workedMinutes)}</span> <small style="color:#c9780f">−${fmtHours(stdOf(d.date)-d.workedMinutes)}</small>`:fmtHours(d.workedMinutes)):"—";
      const incomplete=d.status!=="complete";
      const manage=incomplete?`<div class="row-actions ts-review-actions"><span>ตรวจสอบเวลาจริง</span><button type="button" class="btn sub sm" data-ts-edit="${esc(d.date)}" title="ใช้เมื่อบันทึกเวลาเดิมไม่ถูกต้อง">แก้ไขเวลา</button></div>`:(d.checkIn||d.checkOut)?`<button type="button" class="btn sub sm ts-edit-lite" data-ts-edit="${esc(d.date)}" title="แก้เวลาเข้า–ออกของวันนี้">แก้</button>`:"—";
      const srcNote=special?(special.source==="day"?`<small class="sub" title="อัตราที่ตั้งเฉพาะวันนี้">กำหนดเฉพาะวัน · มีผล ${fmtDate(d.date)}</small>`:`<small class="sub" title="มาจากกติกา OT">ตามกติกา</small>`):"";
      return `<tr${incomplete?' class="ts-incomplete-row"':''}><td>${fmtDate(d.date)}</td><td class="num">${esc(d.checkIn||"—")}</td><td class="num">${esc(d.checkOut||"—")}</td><td class="num">${worked}</td><td>${special?`${esc(special.label)} <b>${premium}</b>${srcNote?`<br>${srcNote}`:""}`:"—"}</td><td class="ts-ot-cell" data-ot-cell="${esc(d.date)}"></td><td>${status}</td><td>${manage}</td></tr>`;
    }).join("");
    // Base field = base pay without listed extra items (they are added on top).
    const itemEarn=(line.adjustmentItems||[]).filter(i=>i.type==="earning").reduce((t,i)=>t+Number(i.amount||0),0);
    const calculatedBase=round2(Number(line.baseGross||0)-itemEarn), calculatedOt=Number(line.otGross||0), adv=Number(line.advanceDeduction||0), sso=Number(line.sso||0);
    const startBase=line.draftBaseGrossOverride!=null?Number(line.draftBaseGrossOverride):calculatedBase;
    const startOt=line.draftOtGrossOverride!=null?Number(line.draftOtGrossOverride):calculatedOt;
    const startOther=Number(line.otherDeduction||0), draftNote0=line.draftNote||"";
    const docLabel=line.employmentType==="outsource"||isOutsourceEmp(line.employeeId)?"บิล":"สลิป";
    body.innerHTML=`
      <div class="notice blue"><div><b>ตรวจใบลงเวลาแล้วเลือกพิมพ์ใบลงเวลาหรือ${docLabel==="บิล"?"บิลค่าจ้าง":"สลิปเงินเดือน"}</b><br><span class="sub">ปรับได้เฉพาะงวดนี้ก่อนออก${docLabel} · การแก้เวลาเข้า–ออกต้องทำจากบันทึกเวลา ไม่แก้จากเอกสาร</span></div></div>
      <div class="grid2" style="margin:12px 0">
        <div class="field"><label>พนักงาน</label><b>${esc(empName(line.employeeId))}</b><span class="sub">${esc(line.employeeId)}</span></div>
        <div class="field"><label>งวด</label><b>${fmtDate(period.start)} – ${fmtDate(period.end)}</b><span class="sub">ฐาน ${fmtBaht(line.baseGross)} · OT ${fmtBaht(line.otGross)}</span></div>
      </div>
      ${line.attendanceBonus?`<p>เบี้ยขยัน <b>${fmtBaht(line.attendanceBonus)}</b> · บวกเพิ่มจากค่าแรงฐานอัตโนมัติ</p>`:""}
      <div class="ts-review-table-wrap"><div class="ts-review-table-note">พิมพ์ใบลงเวลาเพื่อตรวจสอบได้ทันที หากเวลาไม่ครบ ให้ยืนยันเวลาจริงแล้วกด “แก้ไขเวลา” ก่อนออก${docLabel}</div><table><thead><tr><th>วันที่</th><th class="num">เข้า</th><th class="num">ออก</th><th class="num">เวลาทำงาน</th><th>อัตราพิเศษ</th><th>ให้ OT</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>${rows||`<tr><td colspan="8" class="empty">ยังไม่มีบันทึกเวลาในงวดนี้</td></tr>`}</tbody></table></div>
      ${(line.shortDays||0)>0?`<div class="notice" style="margin-top:12px;border-color:#f0d49a;background:#fff7ea"><div><b>ทำงานไม่ครบกะ ${fmtInt(line.shortDays)} วัน</b> · ขาดรวม ${fmtHours(line.shortfallMinutes||0)}${(line.shortfallDeduction||0)>0?` · ตัดค่าแรง <b>−${fmtBaht(line.shortfallDeduction)}</b>`:""}${(line.otTrimmedMinutes||0)>0?` · หัก OT <b>−${fmtHours(line.otTrimmedMinutes)}</b>`:""}${!(line.shortfallDeduction||0)&&!(line.otTrimmedMinutes||0)?` · <span class="sub">กติกาปัจจุบัน: ไม่ตัด</span>`:""}<br><span class="sub">ปรับกติกาได้ที่ ตั้งค่า → ตั้งค่าการจ่ายเงินเดือน → เมื่อทำงานไม่ครบกะ</span></div></div>`:""}
      <div class="panel" style="margin:12px 0 0"><div class="head"><b>ปรับยอดก่อนออก${docLabel}</b><span class="sub" style="margin-left:8px">แก้แล้วกดบันทึก ระบบคิดยอดให้ใหม่</span></div>
        <div class="body">
          <div class="grid2"><div class="field"><label>ค่าแรงฐาน (บาท)</label><input id="tsBase" type="number" min="0" step="0.01" value="${startBase}"><span class="hint">คำนวณเดิม ${fmtBaht(calculatedBase)}</span></div><div class="field"><label>ค่า OT (บาท)</label><input id="tsOt" type="number" min="0" step="0.01" value="${startOt}"><span class="hint">คำนวณเดิม ${fmtBaht(calculatedOt)}</span></div><div class="field"><label>หักอื่น (บาท)</label><input id="tsOther" type="number" min="0" step="0.01" value="${startOther}"></div><div class="field"><label>เหตุผลที่ปรับ</label><input id="tsNote" type="text" maxlength="500" placeholder="ต้องระบุเมื่อปรับยอด" value="${esc(draftNote0)}"></div></div>
          <div class="notice" style="margin-top:12px;align-items:center"><div><b>ยอดจ่ายสุทธิ (โดยประมาณ)</b><br><span class="sub">รายได้ − เบิก − ปกส. − ภาษี ณ ที่จ่าย − หักอื่น · ระบบคิดภาษีจริงตอนออก${docLabel}</span></div><b id="tsNet" style="font-size:22px;color:var(--blue-ink)">—</b></div>
        </div>
      </div>`;
    const summary=el(`<div class="notice" style="flex-wrap:wrap;gap:12px"><span>ยอดก่อนปรับ · รายได้รวม <b>${fmtBaht(line.grossPay)}</b></span><span>หักเงินเบิกล่วงหน้า <b>${fmtBaht(adv)}</b></span><span>สุทธิ <b>${fmtBaht(line.netPay)}</b></span></div>`);
    for(const d of line.advanceDetails||[]){
      const detail=el('<span></span>');
      detail.textContent=`เงินเบิกงวด ${d.installment}/${d.installments} · หัก ${fmtBaht(d.amount)} · คงเหลือ ${fmtBaht(d.remaining)}`;
      summary.append(detail);
    }
    if(line.reviewIssues?.length){
      const warn=el('<strong class="badge red"></strong>');
      warn.textContent=line.reviewIssues.join(" · ");
      summary.append(warn);
    }
    summary.classList.add("sheet-totals");
    summary.append(el(`<span>OT <b>${fmtBaht(line.otGross||0)}</b></span><span>ประกันสังคม <b>${fmtBaht(sso)}</b></span><span>ภาษี <b>${fmtBaht(line.wht||0)}</b></span><span>หักอื่น <b>${fmtBaht(line.otherDeduction||0)}</b></span>`));
    if(line.advanceOwed>0)summary.append(el(`<span>เหลือหลังหัก <b>${fmtBaht(Math.max(0,line.advanceOwed-adv))}</b></span>`));
    body.querySelector(".ts-review-table-wrap").before(summary);
    body.querySelector(".ts-review-table-note").textContent=snapshot?"งวดปิดแล้ว · ดูเวลาได้อย่างเดียว ยอด OT บนเอกสารยึดตามงวดที่ออกสลิป":"เวลาสุทธิหลังหักพัก · ตรวจวันที่เกินกะ · กดบันทึกและออก"+docLabel+"เพื่อยืนยัน OT ที่แก้ไข";
    if(snapshot){
      body.querySelectorAll(".ts-ot-cell").forEach(td=>td.textContent="—");
      body.querySelectorAll("tr").forEach(tr=>{if(tr.cells.length===8){tr.cells[5].hidden=true;tr.cells[7].hidden=true;}});
    }
    if(snapshot){
      body.querySelector(".panel")?.remove();
      body.querySelectorAll("[data-ts-edit]").forEach(btn=>btn.remove());
      body.querySelector(".notice").textContent="งวดปิดแล้ว · ตรวจเวลาและเลือกเอกสาร ยอดเงินอ้างอิงงวดที่ออกสลิป";
      const print=el('<button class="btn sub">พิมพ์ใบลงเวลา</button>');
      print.onclick=()=>printTimesheet(line,period,attendance.days||[],specialByDate);
      const slip=el('<button class="btn">พิมพ์สลิปเงินเดือน</button>');
      if(line.employmentType==="outsource")slip.textContent="พิมพ์บิลค่าจ้าง";
      slip.onclick=()=>withBtn(slip,()=>issuePayslip(snapshot,line.employeeId));
      const both=el('<button class="btn sub">พิมพ์ทั้งสองแบบ</button>');
      both.onclick=()=>withBtn(both,()=>printSheetPair(snapshot,line,period,attendance.days,specialByDate));
      const issued=new Set((snapshot.payslipIssues||[]).map(i=>i.employeeId));
      const pending=[...navLines.slice(navIdx+1),...navLines.slice(0,navIdx)].filter(l=>!issued.has(l.employeeId));
      const printedAlready=issued.has(line.employeeId);
      if(printedAlready){
        slip.textContent="พิมพ์ซ้ำ · "+slip.textContent;
        both.textContent="พิมพ์ซ้ำทั้งสองแบบ";
      }
      const next=el('<button class="btn"></button>');
      next.textContent=(printedAlready?"ข้ามไปคนที่ยังไม่ออก":"ออกและไปคนถัดไป")+" → "+(pending[0]?.employeeId||"");
      next.onclick=()=>withBtn(next,async()=>{
        if(!printedAlready&&!await issuePayslip(snapshot,line.employeeId))return;
        if(body.isConnected&&pending.length)await payrollTimesheetDialog(pending[0],period,snapshot);
      });
      const foot=$("#modal .m-foot");
      if(body.isConnected){
        foot.prepend(print,slip,both);
        if(navIdx>=0&&pending.length)foot.insertBefore(next,close);
        foot.prepend(el(`<span class="sub">คนที่ ${navIdx+1} / ${navLines.length}</span>`));
      }
      return;
    }
    const refreshPayrollReview=()=>{ closeModal(); void reopen(); };
    // Per-person OT and slip items (owner 2026-12-21): decide OT day by day
    // and add named earnings/deductions without leaving this review.
    const reopen=async()=>{ await refreshPayrollPreviewInPlace();
      // A realtime refresh can start a second recalculation that cancels this
      // one; wait for whichever finishes instead of giving up (owner 2026-12-22).
      const findLine=()=>(lastPreview?.lines||[]).find(x=>x.employeeId===line.employeeId);
      let nl=findLine(); for(let i=0;!nl&&i<60;i++){ await new Promise(r=>setTimeout(r,150)); nl=findLine(); }
      if(!nl) nl=line; let blocked=period.periodBlocked; if(blocked){ try{ const left=await pendingOtFor('',period.start,period.end); blocked=left.length>0||(lastPreview?.incompleteDays||[]).length>0; }catch(_){} } await payrollTimesheetDialog(nl,{...period,periodBlocked:blocked},null,{inPlace:true}); };
    const extras=el('<div class="ts-extras"></div>');
    body.querySelector(".panel")?.before(extras);
    let unsavedOt=()=>false, applyOt;
    const otReady=(async()=>{
      let rejected=new Set(), reqs=[], st={}, recs=[], rmode="hour";
      try{ clearApiReadCache(); const [tr,se,rc]=await Promise.all([api("admin_list_time_requests",{startDate:period.start,endDate:period.end}),api("admin_get_settings"),api("admin_list_recurring_items").catch(()=>({items:[]}))]); recs=(rc.items||[]).filter(x=>x.employeeId===line.employeeId); rejected=new Set((tr.requests||[]).filter(x=>x.employeeId===line.employeeId&&x.status==="rejected"&&x.requestType==="overtime").map(x=>x.workDate)); reqs=(tr.requests||[]).filter(x=>x.requestType==="overtime"&&x.employeeId===line.employeeId&&x.workDate>=period.start&&x.workDate<=period.end&&x.status!=="rejected").sort((a,b)=>a.workDate.localeCompare(b.workDate)); st=se.settings||{}; rmode=st.ot_rounding||"hour"; }catch(err){ extras.innerHTML=`<div class="notice amber">โหลด OT ไม่สำเร็จ: ${esc(err.message)}</div>`; return; }
      const hm=t=>{ const [h,m]=String(t||"").split(":").map(Number); return (h||0)*60+(m||0); };
      const endOf=date=>empShift(st,line.employeeId,date).shift_end||"17:00", has=new Set(reqs.map(x=>x.workDate));
      const over=reviewDays.filter(d=>d.checkOut&&!has.has(d.date)&&hm(d.checkOut)-hm(endOf(d.date))>=15).map(d=>{ const raw=hm(d.checkOut)-hm(endOf(d.date)); return {date:d.date,out:d.checkOut,raw,minutes:otRoundMin(raw,rmode)}; });
      const items=(line.adjustmentItems||[]).filter(i=>!i.recurring);
      extras.innerHTML=`<div class="panel" style="margin:12px 0 0"><div class="head"><b>OT ในงวดนี้</b><span class="sub" style="margin-left:8px">ติ๊กช่อง "ให้ OT" ในตารางด้านบนทีละวัน · คิดเงินเฉพาะที่บันทึกแล้ว</span></div><div class="body">
        <div class="ts-tick-bar"><span id="tsOtSum"></span><span class="spacer"></span><button class="btn ok sm" id="tsOtSave" disabled>บันทึก OT</button></div>
        ${Number(line.advanceOwed||0)>0?`<label class="check ts-adv-tick"><input type="checkbox" id="tsAdvDeduct" ${line.advanceSkipped?"":"checked"}> หักเงินเบิกล่วงหน้างวดนี้ <b>${fmtBaht(line.advanceSkipped?line.advanceDue:line.advanceDeduction)}</b> <span class="sub">· ค้างอยู่ ${fmtBaht(line.advanceOwed)}${!line.advanceSkipped&&Number(line.advanceDeduction||0)<Number(line.advanceDue||0)?(Number(line.advanceDeduction||0)===0?` · <b style="color:#b45309">ค่าจ้างงวดนี้ไม่พอหักงวดละ ${fmtBaht(line.advanceDue)} · เลื่อนไปหักงวดหน้า</b>`:" · ค่าจ้างไม่พอ หักได้เท่านี้"):""}</span></label>`:""}
      </div></div>
      <div class="panel" style="margin:12px 0 0"><div class="head"><b>รายการเพิ่ม / หักใน${docLabel}</b><span class="sub" style="margin-left:8px">แสดงเป็นแถวแยกใน${docLabel}</span></div><div class="body">
        ${items.length?`<div class="run-items">${items.map(i=>`<div class="run-item"><span>${esc(i.label)}</span><b>${i.type==="earning"?"+":"−"}${fmtBaht(i.amount)}</b>${i.id?`<button class="btn sub sm" data-item-edit="${esc(i.id)}">แก้ไข</button><button class="btn sub sm" data-item-del="${esc(i.id)}">ลบ</button>`:""}</div>`).join("")}</div>`:(recs.length?"":'<p class="sub">ยังไม่มีรายการ</p>')}
        ${recs.length?`<div class="run-items" style="margin-top:6px">${recs.map(x=>`<div class="run-item"><span>${esc(x.label)} <span class="badge ${x.active?"good":"grey"}">${x.active?"ประจำทุกงวด":"หยุดไว้"}</span></span><b>${x.type==="earning"?"+":"−"}${fmtBaht(x.amount)}</b><button class="btn sub sm" data-rec-toggle="${esc(x.id)}">${x.active?"หยุด":"ใช้ต่อ"}</button><button class="btn sub sm" data-rec-del="${esc(x.id)}">ลบ</button></div>`).join("")}</div>`:""}
        <div class="grid2" style="margin-top:8px;grid-template-columns:2fr 1fr 1fr auto;align-items:end">
          <div class="field"><label>ชื่อรายการ</label><input id="tsItemLabel" maxlength="120" placeholder="เช่น ค่าเดินทาง / หักค่าเสียหาย"></div>
          <div class="field"><label>ประเภท</label><select id="tsItemType"><option value="earning">เพิ่มเงิน</option><option value="deduction">หักเงิน</option></select></div>
          <div class="field"><label>บาท</label><input id="tsItemAmt" type="number" min="0.01" step="0.01"></div>
          <button class="btn sm" id="tsItemAdd" style="margin-bottom:12px">เพิ่มรายการ</button>
        </div><label class="check"><input type="checkbox" id="tsItemRec"> ทำเป็นรายการประจำ ใส่ให้อัตโนมัติทุกงวด (เช่น ค่าตำแหน่ง ค่าโทรศัพท์)</label></div></div>`;
      restoreTop();
      const run=(b,fn,msg)=>withBtn(b,async()=>{ try{ await fn(); toast(msg,"good"); await reopen(); }catch(err){ if(b.type==="checkbox")b.checked=!b.checked; toast(err.message,"bad"); } });
      const minOf=id=>Math.round(Number(extras.querySelector(`[data-ot-min="${id}"]`)?.value)||0);
      // Per-day OT ticks live in the Timesheet table (owner 2026-12-21): tick =
      // give OT that day. Saving applies the difference: new ticks are approved,
      // unticked pending requests are cut, unticked approved OT is removed.
      const cells=[...body.querySelectorAll('[data-ot-cell]')];
      cells.forEach(td=>{ const d=reviewDays.find(x=>x.date===td.dataset.otCell)||{}; const req=reqs.find(x=>x.workDate===d.date); const raw=d.checkOut?Math.max(0,hm(d.checkOut)-hm(endOf(d.date))):0;
        if(!req&&rejected.has(d.date)){
          td.textContent="ไม่อนุมัติ";return;
        }
        const give=req?(req.status==='approved'?req.requestedMinutes:otRoundMin(req.requestedMinutes,rmode)):otRoundMin(raw,rmode);
        if(give<=0){ if(req&&req.status==='pending'){ td.dataset.req=req.requestId; td.dataset.st='short'; td.innerHTML=`<small class="sub">ขอ ${fmtHours(req.requestedMinutes)} · ไม่ถึง 1 ชม. ไม่ให้ OT</small>`; return; } if(!req){ td.innerHTML=raw>=15?`<small class="sub">เกิน ${fmtHours(raw)} · ไม่ถึง 1 ชม.</small>`:''; return; } }
        td.dataset.req=req?req.requestId:''; td.dataset.st=req?req.status:''; td.dataset.orig=req?req.requestedMinutes:'';
        td.innerHTML=`<label class="ts-ot-pick"><input type="checkbox" data-otc ${req?'checked':''}><input type="number" min="0" max="720" step="1" value="${give}" data-otm> นาที</label>${req?`<small class="sub">${req.status==='approved'?'อนุมัติแล้ว':'พนักงานขอ '+fmtHours(req.requestedMinutes)}</small>`:''}<span data-otw>${otActualNote(give,d.checkOut,endOf(d.date))}</span>`;
        const m=td.querySelector('[data-otm]'); m.oninput=()=>{ td.querySelector('[data-otw]').innerHTML=otActualNote(Number(m.value),d.checkOut,endOf(d.date)); otSum(); }; const box=td.querySelector('[data-otc]'), label=td.querySelector('small.sub'), original=label?.textContent;
        box.onchange=()=>{
          if(label)label.textContent=box.checked?original:(req.status==='approved'?'รอยืนยันลบ OT':'รอยืนยันไม่ให้ OT');
          otSum();
        }; });
      const plan=()=>[...cells.filter(td=>td.dataset.st==='short').map(td=>({td,op:'reject'})),...cells.filter(td=>td.querySelector('[data-otc]')).map(td=>{ const on=td.querySelector('[data-otc]').checked, m=Number(td.querySelector('[data-otm]').value), st0=td.dataset.st;
        if(on){ if(st0==='approved') return m!==Number(td.dataset.orig)?{td,op:'edit',m}:null; return {td,op:st0==='pending'?'approve':'add',m}; }
        if(st0==='pending') return {td,op:'reject'}; if(st0==='approved') return {td,op:'remove'}; return null; })].filter(Boolean);
      const changed=td=>{
        const box=td.querySelector("[data-otc]"), minutes=td.querySelector("[data-otm]");
        return box&&(box.checked!==box.defaultChecked||(box.checked&&minutes.value!==minutes.defaultValue));
      };
      unsavedOt=()=>cells.some(changed);
      const candidates=cells.filter(td=>!td.dataset.req&&td.querySelector("[data-otc]"));
      candidates.forEach(td=>td.closest("tr").classList.add("ot-candidate"));
      if(candidates.length){
        const jump=el(`<button class="btn sub sm">ตรวจวันที่เกินกะ ${candidates.length} วัน ↓</button>`);
        let idx=0;
        jump.onclick=()=>candidates[idx++%candidates.length].querySelector("input").focus();
        body.querySelector(".ts-review-table-note").append(jump);
      }
      function otSum(){ const on=cells.filter(td=>td.querySelector('[data-otc]')?.checked), mins=on.reduce((t,td)=>t+Math.round(Number(td.querySelector('[data-otm]').value)||0),0), ch=plan().length; const s=$('#tsOtSum',extras); if(s) s.innerHTML=`ให้ OT <b>${fmtInt(on.length)} วัน · ${fmtHours(mins)}</b>`; const b=$('#tsOtSave',extras); if(b){ b.disabled=!ch; b.textContent=ch?`บันทึก OT (เปลี่ยน ${ch} วัน)`:'บันทึก OT'; } }
      otSum();
      const advT=$('#tsAdvDeduct',extras); if(advT) advT.onchange=()=>{if(unsavedOt()||dirtyAmount()){advT.checked=!advT.checked;return toast('บันทึก OT และยอดที่แก้ก่อนเปลี่ยนการหักเงิน','bad');}return run(advT,()=>api('admin_set_advance_skip',{startDate:period.start,endDate:period.end,employeeId:line.employeeId,skip:!advT.checked,reason:skipReason(!advT.checked)}),advT.checked?'หักเงินเบิกงวดนี้':'ไม่หักเงินเบิกงวดนี้');};
      const otSave=$('#tsOtSave',extras); let savingOt=false;
      applyOt=async (onlyChanged=false)=>{
        if(savingOt)throw Error("กำลังบันทึก OT");
        const changes=plan().filter(({td})=>!onlyChanged||changed(td));
        if(!changes.length)return;
        if(dirtyAmount())throw Error("บันทึกยอดที่แก้ก่อนบันทึก OT");
        for(const {td,op} of changes){
          if(!["add","approve","edit"].includes(op))continue;
          const m=Number(td.querySelector("[data-otm]").value);
          if(!Number.isInteger(m)||m<1||m>720||otRoundMin(m,rmode)!==m)throw Error("ตรวจจำนวนนาที OT และเกณฑ์ปัดเศษ "+fmtDate(td.dataset.otCell));
        }
        const who=state.reviewer||'Admin';
        if(onlyChanged&&!confirm("บันทึกการเปลี่ยน OT ของ "+empName(line.employeeId)+" ก่อนตรวจยอด?\n"+changes.map(({td,op,m})=>fmtDate(td.dataset.otCell)+" · "+(op==="remove"?"ยกเลิกการอนุมัติ OT":op==="reject"?"ไม่ให้ OT":m+" นาที")).join("\n")+"\nการเปลี่ยน OT จะมีผลทันที แม้ยกเลิกออกสลิปภายหลัง"))return false;
        savingOt=true;
        try{
        for(const p of changes){ const id=p.td.dataset.req, date=p.td.dataset.otCell, x=reqs.find(r=>r.requestId===id);
          if(p.op==='reject') await api('admin_review_time_request',{requestId:id,decision:'rejected',reviewer:who,reviewerNote:p.td.dataset.st==='short'?'ไม่ถึง 1 ชม.':'ไม่ให้ OT'});
          else if(p.op==='remove') await api('admin_delete_time_request',{requestId:id,reason:cancelReason()});
          else if(p.op==='edit') await api('admin_update_time_request',{requestId:id,workDate:date,minutes:p.m,reason:x.reason});
          else if(p.op==='approve'){ if(p.m!==x.requestedMinutes) await api('admin_update_time_request',{requestId:id,workDate:date,minutes:p.m,reason:x.reason}); await api('admin_review_time_request',{requestId:id,decision:'approved',reviewer:who,reviewerNote:p.m!==x.requestedMinutes?`ปัดเหลือ ${p.m} นาที`:''}); }
          else { await api('admin_add_overtime',{employeeId:line.employeeId,workDate:date,requestedMinutes:p.m,reason:'เกินกะ · ผู้ดูแลให้ OT',reviewer:who}); const q=(await pendingOtFor(line.employeeId,date,date))[0]; if(q) await api('admin_review_time_request',{requestId:q.requestId,decision:'approved',reviewer:who,reviewerNote:''}); } }
        }catch(err){
          if(changes.length>1&&body.isConnected)await reopen();
          throw err;
        }finally{ savingOt=false;clearApiReadCache(); }
      };
      if(otSave)otSave.onclick=()=>run(otSave,()=>applyOt(),'บันทึก OT แล้ว');
      extras.querySelectorAll("[data-ot-save]").forEach(b=>b.onclick=()=>run(b,async()=>{ const id=b.dataset.otSave, x=reqs.find(q=>q.requestId===id); await api("admin_update_time_request",{requestId:id,workDate:x.workDate,minutes:minOf(id),reason:x.reason}); },"บันทึกนาที OT แล้ว"));
      extras.querySelectorAll("[data-ot-cut]").forEach(b=>b.onclick=()=>run(b,async()=>{ const id=b.dataset.otCut; if(b.dataset.st==="pending") await api("admin_review_time_request",{requestId:id,decision:"rejected",reviewer:state.reviewer||"Admin",reviewerNote:"ตัด OT"}); else await api("admin_delete_time_request",{requestId:id,reason:cancelReason()}); },"ตัด OT แล้ว"));
      extras.querySelectorAll("[data-item-del]").forEach(b=>b.onclick=()=>run(b,()=>api("admin_delete_payroll_adjustment",{adjustmentId:b.dataset.itemDel}),"ลบรายการแล้ว"));
      let editId="";
      const add=$("#tsItemAdd",extras); add.onclick=()=>{ const label=$("#tsItemLabel",extras).value.trim(), amount=Number($("#tsItemAmt",extras).value), type=$("#tsItemType",extras).value, rec=$("#tsItemRec",extras).checked; if(!label) return toast("ใส่ชื่อรายการ","bad"); if(!(amount>0)) return toast("ใส่จำนวนเงิน","bad");
        if(editId) return run(add,()=>api("admin_update_payroll_adjustment",{adjustmentId:editId,type,amount,reason:label}),"แก้ไขรายการแล้ว");
        if(rec) return run(add,()=>api("admin_save_recurring_item",{employeeId:line.employeeId,label,type,amount}),"เพิ่มรายการประจำแล้ว");
        run(add,()=>api("admin_create_payroll_adjustment",{employeeId:line.employeeId,targetStart:period.start,targetEnd:period.end,type,amount,reason:label}),"เพิ่มรายการแล้ว"); };
      extras.querySelectorAll("[data-item-edit]").forEach(b=>b.onclick=()=>{ const it=items.find(i=>i.id===b.dataset.itemEdit); if(!it) return; editId=it.id; $("#tsItemLabel",extras).value=it.label; $("#tsItemType",extras).value=it.type; $("#tsItemAmt",extras).value=it.amount; $("#tsItemRec",extras).checked=false; $("#tsItemRec",extras).disabled=true; add.textContent="บันทึกการแก้ไข"; $("#tsItemLabel",extras).focus(); });
      extras.querySelectorAll("[data-rec-toggle]").forEach(b=>b.onclick=()=>{ const x=recs.find(q=>q.id===b.dataset.recToggle); run(b,()=>api("admin_save_recurring_item",{...x,active:!x.active}),x.active?"หยุดรายการประจำแล้ว":"ใช้รายการประจำต่อแล้ว"); });
      extras.querySelectorAll("[data-rec-del]").forEach(b=>b.onclick=()=>run(b,()=>api("admin_delete_recurring_item",{id:b.dataset.recDel}),"ลบรายการประจำแล้ว"));
    })();
    body.querySelectorAll("[data-ts-edit]").forEach(button=>button.onclick=()=>{
      const day=reviewDays.find(d=>d.date===button.dataset.tsEdit); if(!day) return;
      openAttendanceRecordDialog({...day,employeeId:line.employeeId,name:empName(line.employeeId)},refreshPayrollReview);
    });
    const baseInput=body.querySelector("#tsBase"), otInput=body.querySelector("#tsOt"), otherInput=body.querySelector("#tsOther"), noteInput=body.querySelector("#tsNote"), netEl=body.querySelector("#tsNet");
    const values=()=>({base:Math.max(0,Number(baseInput.value)||0),ot:Math.max(0,Number(otInput.value)||0),other:Math.max(0,Number(otherInput.value)||0)});
    // ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) — ประมาณการฝั่ง client แบบเดียวกับ server (annualised ×12,
    // ค่าใช้จ่าย 50% สูงสุด 100,000, ลดหย่อนส่วนตัว 60,000, ปกส.ทั้งปีสูงสุด 9,000).
    // ยอดจริงคำนวณที่ server ตอนออกสลิป; ลูกจ้างต่ำกว่าเกณฑ์ = 0 บาท.
    const estWHT=(gross,ssoM)=>{ const inc=Math.max(0,gross)*12; if(inc<=0)return 0; const exp=Math.min(inc*0.5,100000); const ssoY=Math.min(Math.max(0,ssoM)*12,9000); let t=Math.max(0,inc-exp-60000-ssoY),tax=0; const br=[[150000,0],[150000,.05],[200000,.10],[250000,.15],[250000,.20],[1000000,.25],[3000000,.30],[Infinity,.35]]; for(const[s,r]of br){ if(t<=0)break; const a=Math.min(t,s); tax+=a*r; t-=a; } return tax/12; };
    const reNet=()=>{ const v=values(); if(v.base===startBase && v.ot===startOt && v.other===startOther && line.netPay!=null){ netEl.textContent=fmtBaht(line.netPay); return; } const wht=estWHT(v.base+itemEarn+v.ot+Number(line.attendanceBonus||0),sso); netEl.textContent=fmtBaht(Math.max(0,v.base+itemEarn+v.ot+Number(line.attendanceBonus||0)-adv-sso-wht-v.other)); };
    [baseInput,otInput,otherInput].forEach(input=>input.oninput=reNet); reNet();
    const amountState=()=>JSON.stringify([values().base,values().ot,values().other,noteInput.value]);
    let savedAmount=amountState();
    const dirtyAmount=()=>amountState()!==savedAmount;
    const saveDraft=async(btn)=>{ const v=values(), note=(noteInput.value||"").trim(); const adjusted=v.base!==calculatedBase||v.ot!==calculatedOt||v.other>0;
      if(adjusted&&!note){ toast("กรุณาระบุเหตุผลสำหรับรายการที่ปรับ","bad"); noteInput.focus(); return false; }
      return await withBtn(btn,async()=>{ try{ await api("admin_save_payroll_draft",{startDate:period.start,endDate:period.end,employeeId:line.employeeId,baseGrossOverride:v.base===startBase?(line.draftBaseGrossOverride??null):v.base,otGrossOverride:v.ot===startOt?(line.draftOtGrossOverride??null):v.ot,otherDeduction:v.other,note}); Object.assign(line,{baseGross:v.base,otGross:v.ot,grossPay:v.base+v.ot+Number(line.attendanceBonus||0),otherDeduction:v.other,wht:estWHT(v.base+v.ot+Number(line.attendanceBonus||0),sso),netPay:Math.max(0,v.base+v.ot+Number(line.attendanceBonus||0)-adv-sso-estWHT(v.base+v.ot+Number(line.attendanceBonus||0),sso)-v.other),draftBaseGrossOverride:v.base===startBase?(line.draftBaseGrossOverride??null):v.base,draftOtGrossOverride:v.ot===startOt?(line.draftOtGrossOverride??null):v.ot,draftNote:note}); toast("บันทึกรายการเงินเดือนแล้ว","good"); return true; }catch(err){ toast(err.message||"บันทึกไม่สำเร็จ","bad"); return false; } }); };
    const calendar=el(`<button class="btn sub">ดูบันทึกเวลา</button>`);
    calendar.onclick=()=>openAttendanceCalendar(line.employeeId);
    const printTimesheetBtn=el(`<button class="btn sub">พิมพ์ใบลงเวลา</button>`);
    printTimesheetBtn.onclick=()=>printTimesheet(line,period,attendance.days||[],specialByDate);
    const saveBtn=el(`<button class="btn sub">บันทึก</button>`); saveBtn.onclick=async()=>{
      const before=amountState();
      if(await saveDraft(saveBtn)&&body.isConnected){
        savedAmount=before;
        if(!unsavedOt()&&!dirtyAmount())await reopen();
      }
    };
    const check=el('<button class="btn sub">ยืนยันผลตรวจ</button>');
    if(line.reviewedAt)check.textContent="✓ ตรวจแล้ว";
    check.onclick=()=>withBtn(check,async()=>{
      try{
        await otReady;
        if(!applyOt||dirtyAmount()||unsavedOt())return toast("บันทึกยอดและ OT ก่อนยืนยัน","bad");
        await saveSheetReview(line,period);
        // Go straight to the next person who still needs review (owner 2026-12-22).
          await refreshPayrollPreviewInPlace();
          const lines=(lastPreview?.lines||[]).filter(l=>l&&l.employeeId);
          const at=lines.findIndex(l=>l.employeeId===line.employeeId);
          const next=[...lines.slice(at+1),...lines.slice(0,Math.max(0,at))].find(l=>!l.reviewedAt);
          if(next){ toast("ยืนยันแล้ว · ไปคนถัดไป: "+empName(next.employeeId),"good"); return payrollTimesheetDialog(next,{...period,periodBlocked:true},null,{inPlace:true}); }
          toast("ยืนยันครบทุกคนแล้ว · ออกสลิปได้","good"); return payrollTimesheetDialog((lastPreview.lines||[]).find(l=>l.employeeId===line.employeeId)||line,{...period,periodBlocked:false},null,{inPlace:true});
      }catch(e){toast(e.message,"bad");}
    });
    const issue=el(`<button class="btn">บันทึกและออกสลิป</button>`);
    if(docLabel==="บิล")issue.textContent="บันทึกและออกบิล";
    issue.title="การออกสลิปมีผลกับทุกคนในกลุ่มนี้";
    if(period.periodBlocked || reviewDays.some(d=>d.status!=="complete" && (d.checkIn||d.checkOut) && !(d.date===todayISO() && d.checkIn && !d.checkOut))){
      issue.disabled=true;
      const ownBad=reviewDays.some(d=>d.status!=="complete" && (d.checkIn||d.checkOut) && !(d.date===todayISO() && d.checkIn && !d.checkOut));
      const pv=lastPreview&&lastPreview.period&&lastPreview.period.start===period.start?lastPreview:null;
      const notReviewed=pv?(pv.lines||[]).filter(l=>!l.reviewedAt&&l.employeeId!==line.employeeId):[];
      const issues=pv?(pv.reviewIssues||[]).length+(pv.incompleteDays||[]).length:0;
      issue.textContent=ownBad?"แก้เวลาที่ไม่ครบก่อนออกสลิป"
        :issues?"ยังมีเวลาไม่ครบ/รายการต้องแก้ในงวด · ออกสลิปไม่ได้"
        :!line.reviewedAt&&!notReviewed.length?"กดยืนยันผลตรวจคนนี้ก่อน แล้วออกสลิปได้":notReviewed.length?`ยังไม่ยืนยันผลตรวจ ${notReviewed.length} คน`
        :"ตรวจเวลาและ OT ให้ครบก่อนออกสลิป";
      if(notReviewed.length) issue.title="รอยืนยัน: "+notReviewed.map(l=>empName(l.employeeId)).join(", ")+" · การออกสลิปจะปิดทั้งงวด";
    }
    if(docLabel==="บิล"){ issue.textContent=issue.textContent.replaceAll("สลิป","บิล"); issue.title=issue.title.replaceAll("สลิป","บิล"); }
    issue.onclick=async()=>{
      if(issue.dataset.busy)return;
      issue.dataset.busy="1";saveBtn.disabled=true;issue.disabled=true;
      try{
        await otReady;
        if(!applyOt)return toast("โหลด OT ไม่สำเร็จ กรุณาเปิดตรวจเวลาอีกครั้ง","bad");
        if(dirtyAmount()){
          const before=amountState();
          if(!await saveDraft(issue))return;
          savedAmount=before;
        }
        if(!body.isConnected)return;
        const changedOt=unsavedOt();
        if(changedOt&&(await applyOt(true))===false)return;
        if(!body.isConnected)return;
        if(changedOt||!line.reviewedAt){
          await reopen();
          toast("ตรวจยอดล่าสุดและยืนยันผลตรวจก่อนปิดทั้งงวด","bad");return;
        }
        if(!confirm("ใช้ยอดนี้กับทุกคนในกลุ่มและออก"+docLabel+"?"))return;
        const issued=await lockThenIssue(period,line.employeeId);
        if(changedOt&&!issued&&body.isConnected)await reopen();
      }catch(err){toast(err.message||"บันทึก OT ไม่สำเร็จ","bad");}
      finally{delete issue.dataset.busy;issue.disabled=false;saveBtn.disabled=false;}
    };
    const modalFooter=$("#modal .m-foot"); if(body.isConnected && modalFooter){ modalFooter.prepend(calendar,printTimesheetBtn,saveBtn,check,issue);
      if(navLines.length>1&&navIdx>=0){ const nav=el(`<div class="ts-nav"><button class="btn sub sm" data-tsn="-1" ${navIdx>0?"":"disabled"}>‹ ก่อนหน้า</button><span class="sub">คนที่ ${navIdx+1} / ${navLines.length}</span><button class="btn sub sm" data-tsn="1" ${navIdx<navLines.length-1?"":"disabled"}>ถัดไป ›</button></div>`);
        nav.querySelectorAll("[data-tsn]").forEach(b=>b.onclick=()=>{ const nl=navLines[navIdx+Number(b.dataset.tsn)]; if((unsavedOt()||dirtyAmount())&&!confirm("ละทิ้งรายการที่ยังไม่ได้บันทึกหรือไม่?"))return; if(nl) payrollTimesheetDialog(nl,period); });
        modalFooter.prepend(nav); } }
  }catch(err){ body.innerHTML=`<div class="empty">${esc(err.message||"โหลดใบลงเวลาไม่สำเร็จ")}</div>`; }
}

// The first effective pay rule is the payroll boundary, not a guessed hire date.
function payWindow(rule,employee){
  const versions=rule?.history?.length?rule.history:rule?[rule]:[];
  const first=versions.map(v=>v.effectiveFrom||"").sort()[0];
  const last=employee?.lastWorkDate;
  return iso=>first&&iso<first?"ก่อนเริ่มงาน":last&&iso>last?"พ้นสภาพ":"";
}
async function printTimesheet(line,period,days,specialByDate={},asHtml=false){
  let invoiceSettings={}; try{ invoiceSettings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){}
  const issuer=invoiceIssuer(invoiceSettings), dateTh=(iso)=>fmtDate(iso);
  const DOW=["อา","จ","อ","พ","พฤ","ศ","ส"];
  const hm=(m)=>{ m=Number(m||0); if(!m) return "—"; return Math.floor(m/60)+":"+String(m%60).padStart(2,"0"); };
  if(!state.empById[line.employeeId]){ try{ await loadEmployees(true); }catch(_){} }
  const empRole=state.empById[line.employeeId]?.role||line.role||"";
  // A timesheet lists every day of the period, not only days with a punch:
  // absent workdays, approved leave, days off and holidays are part of the record.
  let list=(days||[]).slice();
  if(period?.start&&period?.end){
    const [st,hl,lv,rules]=await Promise.all([api("admin_get_settings").catch(()=>({settings:{}})),api("admin_list_holidays").catch(()=>({holidays:[]})),api("admin_list_leave_requests").catch(()=>({requests:[]})),api("admin_list_pay_rules").catch(()=>({rules:[]}))]);
    const outside=payWindow(rules.rules?.find(r=>r.employeeId===line.employeeId),state.empById[line.employeeId]);
    const workdays=new Set(String(st.settings?.workdays||"1,2,3,4,5").split(",").map(x=>x.trim()));
    const hol={}; (hl.holidays||[]).forEach(h=>{ if(String(h.name||"")!=="กำหนด OT รายวัน") hol[h.date]=h.name||"วันหยุด"; });
    const leave=new Set(); (lv.requests||[]).filter(r=>r.employeeId===line.employeeId&&r.status==="approved").forEach(r=>{ for(let t=Date.parse(r.startDate+"T00:00:00Z");t<=Date.parse((r.endDate||r.startDate)+"T00:00:00Z");t+=864e5) leave.add(new Date(t).toISOString().slice(0,10)); });
    const have=new Map(list.map(d=>[String(d.date),d])), today=todayISO();
    for(let t=Date.parse(period.start+"T00:00:00Z");t<=Date.parse(period.end+"T00:00:00Z");t+=864e5){
      const iso=new Date(t).toISOString().slice(0,10); const cur=have.get(iso);
      if(cur&&(cur.checkIn||cur.checkOut)) continue;
      const dow=new Date(t).getUTCDay();
      const base=outside(iso)?"off":leave.has(iso)?"leave":hol[iso]?"off":!workdays.has(String(dow))?"off":iso>=today?"future":"absent";
      have.set(iso,{...(cur||{}),date:iso,checkIn:"",checkOut:"",workedMinutes:0,status:base,base,holName:outside(iso)||hol[iso]||cur?.holName||""});
    }
    list=[...have.values()];
  }
  list.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  // Hours after the break, the same as the calendar and the pay use.
  const hours=await workRules().catch(()=>null);
  let sumWorked=0, present=0, absent=0, late=0, holidayWork=0;
  const rows=list.map(d=>{
    const dt=new Date(String(d.date)+"T00:00:00+07:00"), dow=isNaN(dt)?0:dt.getDay();
    const special=specialByDate[d.date], premium=special?`×${special.multiplier}`:"";
    const worked=d.status==="complete"?netWork(d.workedMinutes,hours):Number(d.workedMinutes||0); sumWorked+=worked;
    const base=d.base||(d.status==="complete"?"present":d.status||"");
    let st,cls;
    if(base==="leave"){st="ลาอนุมัติ";cls="st-off";}
    else if(d.status!=="complete"&&(d.checkIn||d.checkOut)){st="เวลาไม่ครบ";cls="st-late";}
    else if(base==="late"){ present++; late++; st="มาสาย"; cls="st-late"; }
    else if(base==="present"||d.status==="complete"){ present++; st="มาทำงาน"; cls="st-ok"; }
    else if(base==="absent"){ absent++; st="ขาดงาน"; cls="st-absent"; }
    else if(base==="off"){ st=d.holName?esc(d.holName):"วันหยุด"; cls="st-off"; }
    else if(base==="future"){ st="—"; cls="st-off"; }

    else { st="—"; cls="st-off"; }
    if(special&&worked) holidayWork++;
    const weekend=dow===0||dow===6;
    return `<tr class="${weekend?'wk':''}"><td class="c">${isNaN(dt)?esc(d.date):dt.getDate()}</td><td class="c d-${dow}">${DOW[dow]}</td><td class="c">${esc(d.checkIn||"—")}</td><td class="c">${esc(d.checkOut||"—")}</td><td class="c num">${hm(worked)}</td><td class="prem">${special?esc(special.label)+" <b>"+premium+"</b>":"—"}</td><td class="st ${cls}">${st}</td></tr>`;
  }).join("")||`<tr><td colspan="7" class="empty">ไม่มีบันทึกเวลาในงวดนี้</td></tr>`;
  const totalNormal=Number(line.regularMinutes!=null?line.regularMinutes:sumWorked), totalOt=Number(line.otMinutes||0);
  const docNo="TS-"+esc(line.employeeId)+"-"+esc(String(period?.start||"").replaceAll("-",""));
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>ใบลงเวลาทำงาน ${esc(empName(line.employeeId))}</title><style>
    ${PRINT_FONTS}
    /* Same pale blue as the payslip (owner 2026-12-25). Compact A4: a full 31-day month fits on ONE page. */
    *{box-sizing:border-box}body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#182328;margin:0;padding:16px;background:#f0f1f2;print-color-adjust:exact;-webkit-print-color-adjust:exact}
    .sheet{max-width:760px;margin:0 auto;background:#dbeaf8;padding:24px 34px;box-shadow:0 3px 14px rgba(33,45,51,.12)}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:18px;border-bottom:2px solid #173a63;padding-bottom:10px}
    .brand{display:flex;gap:11px;align-items:flex-start;min-width:0}.logo{width:48px;height:48px;object-fit:contain;flex:none;mix-blend-mode:multiply;filter:brightness(1.03)}
    .co{font-size:15px;font-weight:700;color:#173a63;margin:0;line-height:1.2}.muted{font-size:12px;color:#3f4b52;line-height:1.35}
    .doc{min-width:180px;text-align:right}.doc h1{font-size:18px;margin:0;color:#173a63;font-weight:700;line-height:1.1}.doc .en{font-size:12px;letter-spacing:.8px;color:#4f5b61;margin-top:2px}.doc .no{font-size:12px;color:#4f5b61;margin-top:4px}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:8px 0 3px;padding:6px 0;border-bottom:1px solid #b9d3ea;font-size:12px;line-height:1.35}.meta .k{color:#4f5b61;display:inline-block;min-width:48px}.meta strong{color:#1b272d}
    .sum{display:grid;grid-template-columns:repeat(5,1fr);gap:0;margin:7px 0 2px;border:1px solid #b9d3ea;border-radius:7px;overflow:hidden}
    .sum>div{padding:4px 10px;border-right:1px solid #b9d3ea;text-align:center}.sum>div:last-child{border-right:0}.sum span{display:block;font-size:12px;color:#4f5b61}.sum b{display:block;font-size:13px;margin-top:1px;color:#173a63;font-variant-numeric:tabular-nums}.sum b.a{color:#a81f1e}.sum b.l{color:#8f3d06}
    table{width:100%;border-collapse:collapse;margin-top:7px;font-size:12px}
    thead th{background:#173a63;color:#fff;font-weight:600;padding:4px 7px;text-align:left}thead th.c{text-align:center}
    tbody tr.wk{background:#cde0f2}
    td{padding:1.8px 7px;border-bottom:1px solid #b9d3ea;line-height:1.2}td.c{text-align:center}td.num{text-align:right;font-variant-numeric:tabular-nums}td.d-0{color:#a3332c}td.d-6{color:#173a63}
    td.prem{font-size:12px;color:#3f4b52}td.st{font-weight:600;font-size:12px}.st-ok{color:#173a63}.st-late{color:#8f3d06}.st-absent{color:#a81f1e}.st-off{color:#4f5b61;font-weight:500}
    td.empty{text-align:center;color:#4f5b61;padding:12px}
    tfoot td{border-top:1.5px solid #173a63;padding:4px 7px;font-weight:700;color:#173a63;font-size:12px}tfoot td.num{text-align:right;font-variant-numeric:tabular-nums}
    .note{margin-top:7px;padding:5px 10px;border:1px solid #b9d3ea;border-left:3px solid #173a63;font-size:12px;color:#46545c;line-height:1.35}
    .sign{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:16px;font-size:12px;color:#3f4b52;text-align:center}.sign .l{margin-top:26px;border-top:1px dotted #5d6b73;padding-top:4px}
    .tb{max-width:760px;margin:0 auto 10px;text-align:right}.pbtn{font:inherit;font-size:13px;padding:8px 16px;border:0;border-radius:8px;background:#2e3b41;color:#fff;cursor:pointer}
    @page{size:A4;margin:0}@media print{html,body{background:#dbeaf8;padding:0}.sheet{box-shadow:none;max-width:none;padding:10mm;min-height:296mm}.tb{display:none}}
  </style></head><body>
    <div class="tb"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <main class="sheet">
      <div class="top"><div class="brand">${printLogoMarkup(issuer,"logo")}<div><p class="co">${esc(issuer.name)}</p><div class="muted">${esc(issuer.address)}<br>เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div></div></div>
        <div class="doc"><h1>ใบลงเวลาทำงาน</h1><div class="en">TIMESHEET</div><div class="no">เลขที่ ${docNo}</div></div></div>
      <div class="meta">
        <div><div><span class="k">พนักงาน</span> <strong>${esc(empName(line.employeeId))}</strong></div><div><span class="k">รหัส</span> ${esc(line.employeeId)}${empRole?" · "+esc(empRole):""}</div></div>
        <div style="text-align:right"><div><span class="k">งวด</span> <strong>${dateTh(period.start)} – ${dateTh(period.end)}</strong></div><div><span class="k">จัดทำ</span> ${new Date().toLocaleDateString("th-TH",{dateStyle:"long"})}</div></div>
      </div>
      <div class="sum"><div><span>วันมาทำงาน</span><b>${fmtInt(present)}</b></div><div><span>มาสาย/ไม่ครบ</span><b class="l">${fmtInt(late)}</b></div><div><span>ขาดงาน</span><b class="a">${fmtInt(absent)}</b></div><div><span>ชั่วโมงปกติ</span><b>${hm(totalNormal)}</b></div><div><span>OT</span><b>${hm(totalOt)}</b></div></div>
      <table>
        <thead><tr><th class="c">วันที่</th><th class="c">วัน</th><th class="c">เข้า</th><th class="c">ออก</th><th class="c">ชม.ทำงาน</th><th>อัตราพิเศษ</th><th>สถานะ</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4" style="text-align:right">รวมชั่วโมงทำงาน</td><td class="num">${hm(sumWorked)}</td><td>OT ${hm(totalOt)}</td><td>มา ${fmtInt(present)} · ขาด ${fmtInt(absent)}</td></tr></tfoot>
      </table>
      <div class="note">เอกสารแสดงเวลาเข้า–ออกตามข้อมูลที่บันทึกในระบบ ณ วันที่จัดทำ · ตัวคูณอัตราพิเศษ (×N) อ้างอิงปฏิทินวันหยุด/กติกาที่ตั้งไว้หลังบ้าน</div>
      <div class="sign"><div><div class="l">ผู้จัดทำ</div></div><div><div class="l">ผู้ตรวจสอบ</div></div><div><div class="l">พนักงาน</div></div></div>
    </main></body></html>`;
  if(asHtml)return html;
  const w=window.open("","_blank"); if(!w){toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างใหม่","bad");return;} w.document.open();w.document.write(html);w.document.close();wirePrintDoc(w);
}

async function doLock(btn){
  if(!lastPreview) return;
  if(!await prelockChecklist({start:lastPreview.startDate,end:lastPreview.endDate})) return;
  if(!await preIssueReview({start:lastPreview.startDate,end:lastPreview.endDate})) return;
  if(false&&!await confirmDialog("ออกสลิปเงินเดือน",
    `ออกสลิป <b>${fmtDate(lastPreview.startDate)} – ${fmtDate(lastPreview.endDate)}</b> ยอดรวม <b>${fmtBaht(lastPreview.totalGross)}</b>?<br>
     เมื่อปิดแล้ว ยอดจะแก้ไม่ได้อีก ตรวจตัวเลขให้ตรงกับที่คำนวณมือก่อน`,
    {danger:true, okText:"ยืนยันปิด"})) return;
  await withBtn(btn, async ()=>{
    try{
      const data=await api("admin_lock_payroll",{startDate:lastPreview.startDate, endDate:lastPreview.endDate, lockedBy:state.reviewer||"Admin", ...payGroupArg()});
      toast("ออกสลิป "+data.payrollId+" แล้ว","good"); loadPayrollHistory(); await runAfterLock(data.payrollId);
    }catch(err){ toast(err.message,"bad"); }
  });
}

async function loadPayrollHistory(){
  const box=$("#histResult"); if(!box) return;
  try{
    const data=await api("admin_list_payrolls");
    const periods=[...(data.periods||[]),...(data.personRuns||[])].sort((a,b)=>String(b.startDate).localeCompare(String(a.startDate)));
    box.innerHTML = periods.length? `<table><thead><tr><th>งวด</th><th>ช่วง</th><th>ออกเมื่อ</th><th>ผู้ออก</th><th>ดำเนินการ</th></tr></thead>
      <tbody>${periods.map(p=>`<tr><td class="person">${p.employeeId?esc(empName(p.employeeId)):esc(p.payrollId)}</td>
        <td>${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}</td>
        <td>${fmtDateTime(p.lockedAt)}</td><td>${esc(p.lockedBy||"—")}</td>
        <td><div class="row-actions"><button class="btn sub sm" data-pid="${esc(p.payrollId)}">ตรวจงวด / ออก${p.payGroup==="outsource"||p.employeeId&&isOutsourceEmp(p.employeeId)?"บิล":"สลิป"}</button>${state.role==="owner"&&p.paymentStatus!=="paid"?`<button class="btn sub sm" data-unlock="${esc(p.payrollId)}">แก้แล้วออกใหม่</button>`:""}</div></td></tr>`).join("")}</tbody></table>`
      : `<div class="empty">ยังไม่มีงวดที่ออกสลิป</div>`;
    box.querySelectorAll("[data-pid]").forEach(b=>b.onclick=()=>viewSnapshot(b.dataset.pid));
    box.querySelectorAll("[data-unlock]").forEach(b=>b.onclick=()=>unlockPayrollDialog(b.dataset.unlock));
    attachButtonMenu(box,"tbody tr");
  }catch(err){ box.innerHTML=`<div class="empty">${esc(err.message)}</div>`; }
}

// Owner-only: reopen a locked, unpaid period. Shows the exact impact from a
// server dry-run, requires a reason, and (when payslips were issued) an
// explicit acknowledgement that those payslips become void.
async function unlockPayrollDialog(payrollId,onDone=null){
  let imp;
  try{ imp=await api("admin_unlock_payroll",{payrollId,dryRun:true}); }
  catch(err){ toast(err.message,"bad"); return; }
  if(!await confirmDialog("แก้แล้วออกใหม่",`แก้รอบ <b>${fmtDate(imp.startDate)} – ${fmtDate(imp.endDate)}</b> ใช่ไหม?${imp.payslipsVoided?`<br>เอกสารเดิม <b>${fmtInt(imp.payslipsVoided)} ใบใช้ไม่ได้แล้ว</b> แก้เสร็จต้องกดออกใหม่`:""}${imp.advancesReopened?`<br><span class="sub">เงินเบิกที่หักในรอบนี้ ${fmtInt(imp.advancesReopened)} รายการ ระบบจะคิดให้ใหม่</span>`:""}`,{okText:"ใช่ แก้รอบนี้"})) return;
  try{ await api("admin_unlock_payroll",{payrollId,reason:"แก้แล้วออกสลิปใหม่"}); toast("แก้รอบนี้ได้แล้ว · เสร็จแล้วกดออกใหม่","good"); loadPayrollHistory(); onDone?.(); }catch(err){ toast(err.message,"bad"); }
}
async function viewSnapshot(payrollId){
  try{
    const data=await api("admin_get_payroll",{payrollId});
    const docLabel=data.payGroup==="outsource"?"บิล":"สลิป";
    const issueByEmployee=Object.fromEntries((data.payslipIssues||[]).map(x=>[x.employeeId,x]));
    const body=el(`<div></div>`);
    body.append(el(`<div class="notice blue">${esc(data.payrollId)} · ${fmtDate(data.startDate)} – ${fmtDate(data.endDate)} · <b>${fmtBaht(data.totalGross)}</b><br><span class="sub">ออกสลิปแล้วจากใบลงเวลา · ตรวจรายการแล้วออก${docLabel}ได้ทันที</span></div>`));
    const tbl=el(`<div style="max-height:50vh;overflow:auto;border:1px solid var(--line);border-radius:10px">
      <table><thead><tr><th>พนักงาน</th><th class="num">ปกติ</th><th class="num">OT</th><th class="num">รวม</th><th>เอกสาร</th></tr></thead>
      <tbody>${(data.lines||[]).map(l=>{const issue=issueByEmployee[l.employeeId]; return `<tr><td class="person">${esc(empName(l.employeeId))}<span class="sub">${esc(l.employeeId)}</span></td>
        <td class="num">${fmtHours(l.regularMinutes)}</td><td class="num">${fmtHours(l.otMinutes)}</td>
        <td class="num"><b>${fmtBaht(l.grossPay)}</b></td><td>${issue?`<span class="badge good">ออก${docLabel}แล้ว · ${fmtDateTime(issue.issuedAt)} · #${issue.issueCount||1}</span>`:"<span class=\"sub\">ยังไม่ออก"+docLabel+"</span>"}<br><button class="btn sub sm" data-payslip="${esc(l.employeeId)}">${issue?"ตรวจเวลา / พิมพ์ซ้ำ":"ตรวจใบลงเวลา"}</button></td></tr>`;}).join("")}</tbody></table></div>`);
    body.append(tbl);
    const exp=el(`<button class="btn sub">ส่งออก Excel</button>`); exp.onclick=()=>exportCSV(data,"locked");
    const register=el(`<button class="btn sub">เปิดรายการ${docLabel}</button>`); register.onclick=()=>viewPayslipRegister(payrollId,docLabel);
    const outstanding=(data.lines||[]).filter(l=>!issueByEmployee[l.employeeId]);
    const all=el(`<button class="btn">${outstanding.length?"ออกเฉพาะที่เหลือ ("+outstanding.length+" ใบ)":"พิมพ์ซ้ำทุกคน"}</button>`); all.onclick=()=>withBtn(all,async()=>{ await issueAllPayslips(outstanding.length?{...data,lines:outstanding}:data); closeModal(); viewSnapshot(payrollId); });
    const sheets=el('<button class="btn sub">ใบเวลา / ' + docLabel + 'หลายคน</button>');
    sheets.onclick=()=>batchSheets(data.lines,{start:data.startDate,end:data.endDate},data);
    const close=el(`<button class="btn">ปิด</button>`); close.onclick=closeModal;
    tbl.querySelectorAll("[data-payslip]").forEach(b=>b.onclick=()=>payrollTimesheetDialog(data.lines.find(l=>l.employeeId===b.dataset.payslip),{start:data.startDate,end:data.endDate},data));
    openModal("ตรวจงวดและออก"+docLabel+" "+payrollId, body, [register, exp, sheets, close, all]);
  }catch(err){ toast(err.message,"bad"); }
}

async function viewPayslipRegister(payrollId,docLabel="สลิป"){
  try{
    const data=await api("admin_list_payslip_issues",{payrollId});
    const rows=data.issues||[];
    const body=el(`<div class="stack"><div class="notice blue">รายการ${docLabel}ของงวด <b>${esc(payrollId)}</b> · เก็บเฉพาะ${docLabel}ที่ออกจากยอดงวดที่ออกสลิปแล้ว</div>${rows.length?`<div style="max-height:50vh;overflow:auto;border:1px solid var(--line);border-radius:10px"><table><thead><tr><th>พนักงาน</th><th>ออกล่าสุด</th><th>ผู้ออก</th><th class="num">ครั้งที่พิมพ์</th></tr></thead><tbody>${rows.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td><td>${fmtDateTime(r.issuedAt)}</td><td>${esc(r.issuedBy||"—")}</td><td class="num">${r.issueCount||1}</td></tr>`).join("")}</tbody></table></div>`:`<div class="empty">ยังไม่มีการออก${docLabel}ในงวดนี้</div>`}</div>`);
    const close=el(`<button class="btn">ปิด</button>`); close.onclick=closeModal;
    openModal("รายการ"+docLabel+" "+payrollId,body,[close]);
  }catch(err){toast(err.message||"เปิดรายการสลิปไม่สำเร็จ","bad");}
}

const issuingSlips=new Set();
// One click from the Timesheet review: a real payslip needs a locked period,
// so lock it first (after one confirmation) and issue from the locked snapshot.
// Everything that blocks locking a period, for every employee, fixed in place:
// missing check-in/out gets a time box, pending OT gets approve/reject. Resolves
// true once nothing is left, false if the admin closes the list.
async function prelockIssues(period){
  clearApiReadCache();
  const [pv,ot]=await Promise.all([api("admin_preview_payroll",{startDate:period.start,endDate:period.end,...payGroupArg()}),api("admin_list_time_requests")]);
  const days=(pv.incompleteDays||[]).filter(d=>d.payrollTreatment!=="included").map(d=>({kind:"time",employeeId:d.employeeId,date:d.date,field:d.issue==="no_checkin"?"check_in":"check_out"}));
  const groupIds=new Set([...(pv.lines||[]),...days].map(x=>x.employeeId));
  const ots=(ot.requests||[]).filter(r=>groupIds.has(r.employeeId)&&r.requestType==="overtime"&&r.status==="pending"&&r.workDate>=period.start&&r.workDate<=period.end).map(r=>({kind:"ot",employeeId:r.employeeId,date:r.workDate,id:r.requestId,minutes:r.requestedMinutes,reason:r.reason}));
  return [...days,...ots].sort((a,b)=>String(a.date).localeCompare(b.date));
}
function prelockChecklist(period){
  return new Promise(async resolve=>{
    let items; try{ items=await prelockIssues(period); }catch(err){ toast(err.message,"bad"); return resolve(false); }
    if(!items.length) return resolve(true);
    let done=false; const finish=v=>{ if(done) return; done=true; resolve(v); };
    const body=el(`<div class="prelock"><div class="notice amber">ต้องแก้ ${items.length} รายการก่อนออกสลิป ${fmtDate(period.start)} – ${fmtDate(period.end)} · การปิดรวมพนักงานทุกคน แก้ได้ในรายการนี้เลย</div><div class="prelock-list"></div></div>`);
    const list=body.querySelector(".prelock-list");
    // Bulk fill (owner 2026-12-21): forgotten check-outs/ins get the shift
    // time in one click; each save goes through the normal audited edit.
    let st={}; try{ st=(await api("admin_get_settings")).settings||{}; }catch(_){}
    const inOf=it=>empShift(st,it.employeeId,it.date).shift_start||"09:00", outOf=it=>empShift(st,it.employeeId,it.date).shift_end||"17:00";
    const timeCount=items.filter(i=>i.kind==="time").length;
    if(timeCount>1){
      const bulk=el(`<button class="btn ok sm" style="margin:8px 0">ใส่เวลาตามกะของแต่ละคนทุกรายการ (${timeCount})</button>`);
      bulk.onclick=()=>withBtn(bulk,async()=>{ for(const b of [...list.querySelectorAll(".prelock-row:not(.done) [data-time-save]")]){ b.click(); await new Promise(r=>setTimeout(r,50)); while(b.disabled) await new Promise(r=>setTimeout(r,100)); } });
      list.before(bulk);
    }
    const next=el('<button class="btn" disabled>ไปขั้นออกสลิป</button>'), cancel=el('<button class="btn sub">ปิด</button>');
    const refresh=()=>{ const left=list.querySelectorAll(".prelock-row:not(.done)").length; next.disabled=left>0; next.textContent=left?`เหลือ ${left} รายการ`:"ไปขั้นออกสลิป"; };
    const markDone=(row,text)=>{ row.classList.add("done"); row.querySelector(".prelock-act").innerHTML=`<span class="badge good">${esc(text)}</span>`; refresh(); };
    items.forEach(it=>{
      const who=esc(empName(it.employeeId)||it.employeeId);
      const row=el(`<div class="prelock-row"><div class="prelock-what"><b>${who}</b><small>${fmtDate(it.date)} · ${it.kind==="ot"?`OT รออนุมัติ ${fmtHours(it.minutes)}${it.reason?" · "+esc(it.reason):""}`:it.field==="check_out"?"ไม่มีเวลาออกงาน":"ไม่มีเวลาเข้างาน"}</small></div><div class="prelock-act"></div></div>`);
      const act=row.querySelector(".prelock-act");
      if(it.kind==="time"){
        const inp=el(`<input type="time" aria-label="เวลา${it.field==="check_out"?"ออก":"เข้า"}งาน" value="${it.field==="check_out"?outOf(it):inOf(it)}">`), save=el('<button class="btn sm" data-time-save>บันทึกเวลา</button>');
        save.onclick=()=>withBtn(save,async()=>{ try{ await api("admin_set_attendance_time",{employeeId:it.employeeId,date:it.date,eventType:it.field,expectedTime:"",time:inp.value}); markDone(row,"บันทึก "+inp.value); }catch(err){ toast(err.message,"bad"); } });
        act.append(inp,save);
      }else{
        const ok=el('<button class="btn sm">อนุมัติ</button>'), no=el('<button class="btn sub sm">ปฏิเสธ</button>');
        const decide=(b,d)=>withBtn(b,async()=>{ try{ await api("admin_review_time_request",{requestId:it.id,decision:d,reviewer:state.reviewer||"Admin",reviewerNote:""}); markDone(row,d==="approved"?"อนุมัติแล้ว":"ปฏิเสธแล้ว"); }catch(err){ toast(err.message,"bad"); } });
        ok.onclick=()=>decide(ok,"approved"); no.onclick=()=>decide(no,"rejected"); act.append(ok,no);
      }
      list.append(row);
    });
    refresh();
    cancel.onclick=()=>{ closeModal(); finish(false); };
    next.onclick=()=>{ finish(true); closeModal(); clearApiReadCache(); };
    openModal("ตรวจก่อนออกสลิป",body,[cancel,next]);
    modalCloseHook=()=>finish(false);
  });
}
// Before a run is locked (owner 2026-12-20): 1) review advance installments
// due this run and choose who is deducted, 2) preview slips/bills, 3) confirm
// totals. Nothing is locked until step 3 is confirmed.
// One-step close (owner 2026-12-21): what to do right after the lock.
let _afterLock=null;
async function runAfterLock(payrollId){
  const opt=_afterLock; _afterLock=null; if(!opt||!payrollId) return;
  try{

    // Popups need a click, so open the issue screen; its button prints all.
    if(opt.issueAll) await viewSnapshot(payrollId);
  }catch(err){ toast(err.message,"bad"); }
  try{ loadPayrollHistory(); }catch(_){}
}
function preIssueReview(period,individualId=null,openWindow=null){
  return new Promise(async resolve=>{
    let done=false; const finish=v=>{ if(done) return; done=true; resolve(v); };
    let pv;
    const load=async()=>{ clearApiReadCache(); pv=await api("admin_preview_payroll",{startDate:period.start,endDate:period.end,...payGroupArg()}); };
    let warnings;
    try{ await load(); warnings=await overtimeWarnings(period,pv.lines||[]); }
    catch(err){ toast(err.message,"bad"); return resolve(false); }
    const docName=_payGroup==="outsource"&&payGroupsOn()?"บิล":"สลิป";
    let step=1;
    const body=el('<div class="preissue"></div>');
    const back=el('<button class="btn sub">ยกเลิก</button>'), next=el('<button class="btn"></button>');
    const lines=()=>(pv.lines||[]).filter(l=>(l.grossPay||0)>0||(l.netPay||0)>0);
    const draw=()=>{
      const steps=["งวดเงินเบิกที่ครบกำหนด",`ดู${docName}ตัวอย่าง`,"ยืนยันและออก"].map((t,i)=>`<span class="${i+1===step?"on":i+1<step?"done":""}">${i+1} ${t}</span>`).join("");
      let html=`<div class="preissue-steps">${steps}</div>`;
      if(step===1){
        if(warnings.length){
          html+=`<div class="notice amber"><div><b>ตรวจเวลาเกินกะ ${warnings.length} วัน · ยังไม่รวมเป็น OT</b>
            <div style="max-height:140px;overflow:auto">${warnings.map(d=>esc(empName(d.employeeId))+" · "+fmtDate(d.date)+" · ออก "+esc(d.checkOut)).join("<br>")}</div>
            <label class="check"><input type="checkbox" id="otAcknowledged"> ตรวจแล้ว ยืนยันไม่เพิ่ม OT สำหรับรายการนี้</label>
            <small>หากต้องให้ OT ให้ย้อนกลับไปตรวจใบลงเวลารายคนก่อน</small></div></div>`;
        }
        const due=(pv.lines||[]).filter(l=>l.advanceOwed>0);
        const sumDue=due.filter(l=>!l.advanceSkipped).reduce((t,l)=>t+(l.advanceDeduction||0),0);
        html+=due.length?`<div class="notice amber">งวดนี้มีเงินเบิกครบกำหนด <b>${fmtInt(due.length)} คน</b> · จะหักรวม <b>${fmtBaht(sumDue)}</b> · เลือกว่าจะหักใครในงวดนี้</div>
          <div class="table-wrap"><table><thead><tr><th>ผู้รับเงิน</th><th>งวดที่</th><th class="num">ครบกำหนดงวดนี้</th><th class="num">ค้างหลังงวดนี้</th><th>หักงวดนี้</th></tr></thead><tbody>${due.map(l=>{
            const d=(l.advanceDetails||[])[0], short=!l.advanceSkipped&&(l.advanceDeduction||0)<(l.advanceDue||0);
            const after=Math.max(0,(l.advanceOwed||0)-(l.advanceDeduction||0));
            return `<tr><td class="person">${esc(empName(l.employeeId))}<span class="sub">${esc(l.employeeId)}</span></td>
              <td>${d?`${d.installment}/${d.installments}${d.remaining===0?' <span class="badge good">งวดสุดท้าย</span>':""}`:"—"}</td>
              <td class="num">${fmtBaht(l.advanceDue)}</td><td class="num">${fmtBaht(after)}</td>
              <td>${short&&!(l.advanceDeduction>0)?'<span class="badge red">ค่าจ้างไม่พอ · เลื่อนอัตโนมัติ</span>':`<label class="adv-skip-toggle${l.advanceSkipped?"":" on"}" style="justify-content:flex-start"><input type="checkbox" data-pi-skip="${esc(l.employeeId)}" ${l.advanceSkipped?"":"checked"}> ${l.advanceSkipped?"ไม่หัก · เลื่อนไปงวดหน้า":"หัก "+fmtBaht(l.advanceDeduction)}</label>`}</td></tr>`;}).join("")}</tbody></table></div>
          <p class="sub">ถ้าค่าจ้างงวดนั้นไม่พอหักทั้งงวด ระบบเลื่อนทั้งงวดไปงวดหน้าให้เอง · สุทธิไม่ติดลบ</p>`
          :'<div class="notice blue">งวดนี้ไม่มีเงินเบิกที่ต้องหัก</div>';
        back.textContent="ยกเลิก"; next.textContent=`ถัดไป: ดู${docName}ตัวอย่าง ›`;
      }else if(step===2){
        html+=`<div class="notice blue">ดูยอดทุกคนก่อนออก${docName}</div><div class="table-wrap"><table><thead><tr><th>ผู้รับเงิน</th><th class="num">รายได้</th><th class="num">หัก</th><th class="num">สุทธิ</th></tr></thead><tbody>${lines().map(l=>`<tr><td class="person">${esc(empName(l.employeeId))}${l.employmentType==="outsource"?' <span class="badge purple">ผู้รับเหมา</span>':""}</td><td class="num">${fmtBaht(l.grossPay)}</td><td class="num">-${fmtBaht((l.advanceDeduction||0)+(l.sso||0)+(l.wht||0)+(l.otherDeduction||0))}</td><td class="num"><b>${fmtBaht(l.netPay)}</b></td></tr>`).join("")||'<tr><td colspan="4"><div class="empty">ไม่มีรายการ</div></td></tr>'}</tbody></table></div>`;
        back.textContent="‹ ย้อนกลับ"; next.textContent="ถัดไป: ยืนยัน ›";
      }else{
        const L=lines(), t=k=>L.reduce((a,l)=>a+(l[k]||0),0);
        html+=`<table class="preissue-sum"><tbody>
          <tr><td>ผู้รับเงิน</td><td class="num">${fmtInt(L.length)} คน</td></tr>
          <tr><td>รายได้รวม</td><td class="num">${fmtBaht(t("grossPay"))}</td></tr>
          ${t("sso")?`<tr><td>ประกันสังคม</td><td class="num">-${fmtBaht(t("sso"))}</td></tr>`:""}
          ${t("wht")?`<tr><td>หัก ณ ที่จ่าย</td><td class="num">-${fmtBaht(t("wht"))}</td></tr>`:""}
          ${t("advanceDeduction")?`<tr><td>หักเงินเบิก (${fmtInt(L.filter(l=>l.advanceDeduction>0).length)} คน)</td><td class="num">-${fmtBaht(t("advanceDeduction"))}</td></tr>`:""}
          ${t("otherDeduction")?`<tr><td>หักอื่นๆ</td><td class="num">-${fmtBaht(t("otherDeduction"))}</td></tr>`:""}
          <tr class="tot"><td><b>ยอดโอนรวม</b></td><td class="num"><b>${fmtBaht(t("netPay"))}</b></td></tr></tbody></table>
          <div class="notice amber" style="margin-top:10px">กดแล้ว: ออกสลิป ${fmtDate(period.start)} – ${fmtDate(period.end)} · บันทึกการหักเงินเบิกจริง · ถ้าผิด เจ้าของร้านกดแก้แล้วออกใหม่ได้</div>`;
        html+=`<div class="preissue-after" style="margin-top:12px;display:grid;gap:8px">${individualId
          ? `<strong>ปิดทั้งงวด ${fmtInt(L.length)} คน · ออก${docName}เฉพาะ ${esc(empName(individualId))} (${esc(individualId)})</strong>`
          : `<label class="check"><input type="checkbox" id="piIssueAll" checked> เปิดหน้าออก${docName}ทุกคนต่อทันทีหลังปิด</label>`}
          <span>ระบบไม่ได้โอนเงินให้</span></div>`;
        back.textContent="‹ ย้อนกลับ"; next.textContent=`ยืนยัน ออก${docName}`;
      }
      for(const button of [back,next]){
        button.setAttribute("aria-label",button.textContent);
        button.title=button.textContent;
      }
      body.innerHTML=html;
      body.querySelectorAll("[data-pi-skip]").forEach(cb=>cb.onchange=async()=>{
        cb.disabled=true;
        try{ await api("admin_set_advance_skip",{startDate:period.start,endDate:period.end,employeeId:cb.dataset.piSkip,skip:!cb.checked,reason:skipReason(!cb.checked)}); await load(); }
        catch(err){ toast(err.message,"bad"); }
        draw();
      });
    };
    back.onclick=()=>{ if(step===1){ closeModal(); finish(false); } else { step--; draw(); } };
    next.onclick=()=>{
      if(step===1&&warnings.length&&!$("#otAcknowledged",body)?.checked)return toast("กรุณาตรวจวันที่เกินกะก่อนดำเนินการ","bad");
      if(step<3){ step++; draw(); } else { if(openWindow&&!openWindow()) return; _afterLock={issueAll:!openWindow&&!!$("#piIssueAll",body)?.checked}; finish(true); closeModal(); } };
    draw();
    openModal(`ตรวจก่อนออก${docName} · ${fmtDate(period.start)} – ${fmtDate(period.end)}`,body,[back,next]);
    modalCloseHook=()=>finish(false);
  });
}
async function lockThenIssue(period, employeeId){
  try{
    clearApiReadCache();
    const list=await api("admin_list_payrolls");
    const grp=payGroupsOn()?_payGroup:"all";
    let payrollId=(list.periods||[]).find(x=>x.startDate===period.start&&x.endDate===period.end&&(grp==="all"||(x.payGroup||"all")===grp||(x.payGroup||"all")==="all"))?.payrollId;
    if(!payrollId){
      if(!await prelockChecklist(period)) return false;
      if(!await preIssueReview(period,employeeId)) return false;
      const d=await api("admin_lock_payroll",{startDate:period.start,endDate:period.end,lockedBy:state.reviewer||"Admin",...payGroupArg()});
      payrollId=d.payrollId; await runAfterLock(payrollId);
      try{ loadPayrollHistory(); }catch(_){}
    }
    const ok=await issuePayslip({payrollId,startDate:period.start,endDate:period.end},employeeId);
    await viewSnapshot(payrollId);
    return ok;
  }catch(err){ toast(err.message||"ออกสลิปไม่สำเร็จ","bad"); return false; }
}
// Lock the run and issue every slip in one go (owner 2026-12-22): same
// checklist + 3-step review as a single slip, then issueAllPayslips.
// ---------- Admin edit / delete of request records (owner, manager) ----------
const canEditRecords=()=>["owner","manager"].includes(state.role);
const REQ_STATUS={pending:"รออนุมัติ",approved:"อนุมัติแล้ว",rejected:"ไม่อนุมัติ",paid:"จ่ายแล้ว",settled:"หักคืนครบ"};
async function findRecord(kind,id){
  clearApiReadCache();
  if(kind==="advance") return ((await api("admin_list_advances")).advances||[]).find(x=>x.advanceId===id);
  if(kind==="ot") return ((await api("admin_list_time_requests")).requests||[]).find(x=>x.requestId===id);
  return ((await api("admin_list_leave_requests")).requests||[]).find(x=>x.requestId===id);
}
function recordMenu(kind,id,onDone){
  if(!canEditRecords()) return [];
  return [{label:"แก้ไขรายการ",fn:()=>editRecordDialog(kind,id,onDone)},{label:"ลบรายการ",danger:true,fn:()=>deleteRecord(kind,id,onDone)}];
}
async function editRecordDialog(kind,id,onDone){
  let r; try{ r=await findRecord(kind,id); }catch(err){ return toast(err.message,"bad"); }
  if(!r) return toast("ไม่พบรายการ อาจถูกลบไปแล้ว","bad");
  const who=esc(empName(r.employeeId)||r.employeeId), body=el("<div></div>"); let save, title;
  if(kind==="advance"){
    if((r.paidCount||0)>0||r.status==="settled") return toast("หักคืนจากเงินเดือนไปแล้ว จึงแก้ไขไม่ได้","bad");
    title="แก้ไขรายการเบิกเงิน";
    body.innerHTML=`<div class="notice blue">${who} · ${esc(REQ_STATUS[r.status]||r.status)}</div>
      <div class="grid2"><div class="field"><label>จำนวนเงิน (บาท)</label><select id="eAmt">${[1000,2000,3000,4000,5000].map(n=>`<option value="${n}"${n===Number(r.amount)?" selected":""}>${fmtBaht(n)}</option>`).join("")}</select></div>
      <div class="field"><label>หักจากเงินเดือน</label><select id="eInst">${[1,2,3,4,5,6,7,8,9,10].map(n=>`<option value="${n}"${n===Number(r.installments||1)?" selected":""}>${n} งวด</option>`).join("")}</select></div></div>
      <div class="field"><label>เหตุผล</label><input id="eReason" maxlength="500" value="${esc(r.reason||"")}"></div>`;
    save=()=>api("admin_update_advance",{advanceId:id,amount:Number($("#eAmt",body).value),installments:Number($("#eInst",body).value),reason:$("#eReason",body).value});
  }else if(kind==="ot"){
    title="แก้ไขคำขอ OT";
    body.innerHTML=`<div class="notice blue">${who} · ${esc(REQ_STATUS[r.status]||r.status)} · สถานะคงเดิมหลังแก้ไข</div>
      <div class="grid2"><div class="field"><label>วันที่ทำ OT</label><input id="eDate" type="date" value="${esc(r.workDate||"")}"></div>
      <div class="field"><label>จำนวนนาที</label><input id="eMin" type="number" min="1" max="720" step="1" value="${Number(r.requestedMinutes||0)}"></div></div>
      <div class="field"><label>เหตุผล</label><input id="eReason" maxlength="500" value="${esc(r.reason||"")}"></div>`;
    save=()=>api("admin_update_time_request",{requestId:id,workDate:$("#eDate",body).value,minutes:Number($("#eMin",body).value),reason:$("#eReason",body).value});
  }else{
    title="แก้ไขคำขอลา";
    const types=[...new Set(["ลาป่วย","ลากิจ","อื่นๆ",r.leaveType].filter(Boolean))];
    body.innerHTML=`<div class="notice blue">${who} · ${esc(REQ_STATUS[r.status]||r.status)} · สถานะคงเดิมหลังแก้ไข</div>
      <div class="field"><label>ประเภทการลา</label><select id="eType">${types.map(t=>`<option${t===r.leaveType?" selected":""}>${esc(t)}</option>`).join("")}</select></div>
      <div class="grid2"><div class="field"><label>ตั้งแต่</label><input id="eStart" type="date" value="${esc(r.startDate||"")}"></div>
      <div class="field"><label>ถึง</label><input id="eEnd" type="date" value="${esc(r.endDate||r.startDate||"")}"></div></div>
      <div class="field"><label>เหตุผล</label><input id="eReason" maxlength="500" value="${esc(r.reason||"")}"></div>`;
    save=()=>api("admin_update_leave_request",{requestId:id,leaveType:$("#eType",body).value,startDate:$("#eStart",body).value,endDate:$("#eEnd",body).value,reason:$("#eReason",body).value});
  }
  const ok=el('<button class="btn">บันทึก</button>'), cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  ok.onclick=()=>withBtn(ok,async()=>{ try{ await save(); closeModal(); clearApiReadCache(); toast("บันทึกการแก้ไขแล้ว","good"); onDone&&onDone(); }catch(err){ toast(err.message,"bad"); } });
  openModal(title,body,[cancel,ok]);
}
async function deleteRecord(kind,id,onDone){
  const label=kind==="advance"?"รายการเบิกเงิน":kind==="ot"?"คำขอ OT":"คำขอลา";
  let r; try{ r=await findRecord(kind,id); }catch(err){ return toast(err.message,"bad"); }
  if(!r) return toast("ไม่พบรายการ อาจถูกลบไปแล้ว","bad");
  const detail=kind==="advance"?`${fmtBaht(r.amount)} · ${REQ_STATUS[r.status]||r.status}${r.status==="paid"?" (จ่ายเงินให้พนักงานแล้ว ระบบจะไม่หักคืน)":""}`
    :kind==="ot"?`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)} · ${REQ_STATUS[r.status]||r.status}`
    :`${r.leaveType} ${fmtDate(r.startDate)}–${fmtDate(r.endDate||r.startDate)} · ${REQ_STATUS[r.status]||r.status}`;
  if(!confirm(`ลบ${label}ของ ${empName(r.employeeId)||r.employeeId}?\n${detail}\n\nลบแล้วกู้คืนไม่ได้ ระบบเก็บประวัติการลบไว้ในบันทึกการใช้งาน`)) return;
  const call=kind==="advance"?["admin_delete_advance",{advanceId:id}]:kind==="ot"?["admin_delete_time_request",{requestId:id,reason:cancelReason()}]:["admin_delete_leave_request",{requestId:id}];
  try{ await api(call[0],call[1]); clearApiReadCache(); toast("ลบ"+label+"แล้ว","good"); try{ refreshApprovalBadge(); }catch(_){} onDone&&onDone(); }catch(err){ toast(err.message,"bad"); }
}
// Timesheet: every OT and leave request of this employee in the period, so
// approved records can be found and corrected, not only pending ones.
async function loadPmRequests(host,employeeId,range){
  if(!canEditRecords()) return;
  try{
    clearApiReadCache();
    const [ot,lv]=await Promise.all([api("admin_list_time_requests"),api("admin_list_leave_requests")]);
    if(ownerState.pmSel!==employeeId||!host.isConnected) return;
    const inTable=pmDetailView==="table";
    const rows=[
      ...(inTable?[]:ot.requests||[]).filter(x=>x.employeeId===employeeId&&x.requestType==="overtime"&&x.workDate>=range.start&&x.workDate<=range.end).map(x=>({kind:"ot",id:x.requestId,date:x.workDate,text:`OT ${fmtHours(x.requestedMinutes)}`,status:x.status,reason:x.reason})),
      ...(lv.requests||[]).filter(x=>x.employeeId===employeeId&&(x.endDate||x.startDate)>=range.start&&x.startDate<=range.end).map(x=>({kind:"leave",id:x.requestId,date:x.startDate,text:`${x.leaveType} ${fmtDate(x.startDate)}${x.endDate&&x.endDate!==x.startDate?" – "+fmtDate(x.endDate):""}`,status:x.status,reason:x.reason})),
    ].sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    host.querySelector(".pm-req-panel")?.remove();
    if(!rows.length&&inTable) return;
    const panel=el(`<section class="pm-req-panel"><div class="pm-req-head"><b>${inTable?"คำขอลาในงวดนี้":"คำขอ OT และลาในงวดนี้"}</b><small>${rows.length?"คลิกขวาหรือปุ่ม ⋯ เพื่อแก้ไขหรือลบ":"ไม่มีคำขอในงวดนี้"}</small></div>${rows.map(x=>`<div class="pm-req-row" data-kind="${x.kind}" data-id="${esc(x.id)}"><span class="pm-req-date">${fmtDate(x.date)}</span><span class="pm-req-text">${esc(x.text)}${x.reason?`<small>${esc(x.reason)}</small>`:""}</span><span class="badge ${x.status==="approved"?"good":x.status==="pending"?"amber":"grey"}">${esc(REQ_STATUS[x.status]||x.status)}</span><span class="pm-req-act"></span></div>`).join("")}</section>`);
    host.append(panel);
    const reload=()=>softReload();
    panel.querySelectorAll(".pm-req-row").forEach(row=>{
      const items=[...(row.dataset.kind==="ot"&&row.querySelector(".badge.amber")?[{label:"อนุมัติ / ปฏิเสธ OT",fn:()=>pmShowOt(employeeId)}]:[]),...recordMenu(row.dataset.kind,row.dataset.id,reload)];
      attachRowMenu(row,items,{button:true,into:".pm-req-act"});
    });
  }catch(_){ }
}
async function pendingOtFor(employeeId,start,end){
  clearApiReadCache();
  const res=await api("admin_list_time_requests");
  return (res.requests||[]).filter(r=>r.requestType==="overtime"&&r.status==="pending"&&(!employeeId||r.employeeId===employeeId)&&(!start||r.workDate>=start)&&(!end||r.workDate<=end))
    .sort((a,b)=>String(a.workDate).localeCompare(String(b.workDate)));
}
// Decide pending OT without leaving Timesheet or Payroll. Locking refuses a
// period that still has pending OT, so this is the step before the lock.
// Payroll pays OT from the real clock-out, so OT above the time actually
// worked past the shift pays nothing. Say so before the admin approves.
function otActualNote(give,out,shiftEnd){ if(!out||!(give>0)) return ""; const hm=t=>{ const [h,m]=String(t||"").split(":").map(Number); return (h||0)*60+(m||0); }; const real=Math.max(0,hm(out)-hm(shiftEnd||"17:00")); if(give<=real) return ""; return `<div class="ot-warn">⚠ เลิกงานจริงเกินกะแค่ ${real?fmtHours(real):"0 นาที"} · ส่วนเกินจะไม่ได้เงิน</div>`; }
function otRoundMin(min,mode){ min=Math.max(0,Math.round(Number(min)||0)); return mode==="none"?min:mode==="half"?Math.floor(min/30)*30:Math.floor(min/60)*60; }
// OT queue (owner 2026-12-21): decide OT day by day, across everyone or one
// person, without leaving the page. Rows update in place; the payroll preview
// refreshes in the background so totals follow each decision.
async function otReviewDialog(employeeId,start,end,onDone){
  let list, mode="hour", outBy={}, shiftSet={};
  try{
    clearApiReadCache();
    const [tr,se,att]=await Promise.all([api("admin_list_time_requests"),api("admin_get_settings").catch(()=>({settings:{}})),start?api("admin_attendance_days",{startDate:start,endDate:end}).catch(()=>({days:[]})):Promise.resolve({days:[]})]);
    list=(tr.requests||[]).filter(r=>r.requestType==="overtime"&&r.status==="pending"&&(!start||r.workDate>=start)&&(!end||r.workDate<=end)).sort((x,y)=>String(x.workDate).localeCompare(String(y.workDate))||String(empName(x.employeeId)).localeCompare(String(empName(y.employeeId)),"th"));
    mode=(se.settings||{}).ot_rounding||"hour"; shiftSet=se.settings||{};
    (att.days||[]).forEach(d=>{ outBy[d.employeeId+"|"+d.date]=d.checkOut||""; });
  }catch(err){ return toast(err.message,"bad"); }
  list.forEach(r=>{ r._give=otRoundMin(r.requestedMinutes,mode); r._done=""; });
  let who=employeeId||"", timer=null;
  const changed=()=>{ clearTimeout(timer); timer=setTimeout(()=>{ try{ refreshApprovalBadge(); }catch(_){} if(onDone) onDone(); },700); };
  const modeTxt=mode==="hour"?"นับเฉพาะชั่วโมงเต็ม":mode==="half"?"ปัดลงทีละ 30 นาที":"ไม่ปัด";
  const body=el('<div class="stack ot-review ot-queue"></div>');
  const people=[...new Set(list.map(r=>r.employeeId))];
  const draw=()=>{
    const rows=list.filter(r=>!who||r.employeeId===who), open=rows.filter(r=>!r._done);
    const sel=open.filter(r=>r._sel!==false&&r._give>0);
    body.innerHTML=`<div class="ot-queue-bar"><b>OT รออนุมัติ ${fmtInt(open.length)} วัน</b><span class="sub">${start?fmtDate(start)+" – "+fmtDate(end)+" · ":""}กฎ: ${modeTxt}</span><span class="spacer"></span>
      ${people.length>1?`<select id="otqWho"><option value="">ทุกคน (${fmtInt(people.length)})</option>${people.map(id=>`<option value="${esc(id)}"${id===who?" selected":""}>${esc(empName(id)||id)}</option>`).join("")}</select>`:""}
      <button class="btn ok sm" id="otqAll" ${sel.length?"":"disabled"}>อนุมัติที่เลือก (${fmtInt(sel.length)})</button></div>
      ${rows.length?`<div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="otqChk" ${open.length&&open.every(r=>r._sel!==false)?"checked":""} aria-label="เลือกทั้งหมด"></th><th>วันที่</th><th>พนักงาน</th><th class="num">เลิกงาน</th><th class="num">ขอ</th><th class="num">ให้ (นาที)</th><th></th></tr></thead><tbody>${rows.map(r=>{ const i=list.indexOf(r), out=outBy[r.employeeId+"|"+r.workDate];
        return r._done?`<tr class="otq-done"><td></td><td>${fmtDate(r.workDate)}</td><td>${esc(empName(r.employeeId)||r.employeeId)}</td><td class="num">${esc(out||"—")}</td><td class="num">${fmtHours(r.requestedMinutes)}</td><td class="num">${r._done==="approved"?fmtHours(r._give):"—"}</td><td><span class="badge ${r._done==="approved"?"good":"bad"}">${r._done==="approved"?"อนุมัติแล้ว":"ตัดแล้ว"}</span></td></tr>`
        :`<tr data-i="${i}"><td><input type="checkbox" data-otq-sel ${r._sel!==false?"checked":""}></td><td>${fmtDate(r.workDate)}</td><td>${esc(empName(r.employeeId)||r.employeeId)}</td><td class="num">${esc(out||"—")}</td><td class="num">${fmtHours(r.requestedMinutes)}</td><td class="num"><input type="number" min="0" max="720" step="1" value="${r._give}" data-otq-min style="width:72px">${r._give!==r.requestedMinutes?`<br><small class="sub">${r._give?"ปัดเป็น "+fmtHours(r._give):"ไม่ถึง 1 ชม."}</small>`:""}${otActualNote(r._give,out,empShift(shiftSet,r.employeeId,r.workDate).shift_end)}</td><td><div class="row-actions"><button type="button" class="btn ok sm" data-otq="approved" ${r._give>0?"":"disabled"}>อนุมัติ</button><button type="button" class="btn danger sm" data-otq="rejected">ตัด</button></div></td></tr>`; }).join("")}</tbody></table></div>`
      :`<div class="empty">ไม่มี OT รออนุมัติ${start?"ในงวดนี้":""}</div>`}`;
    const w=$("#otqWho",body); if(w) w.onchange=()=>{ who=w.value; draw(); };
    const ca=$("#otqChk",body); if(ca) ca.onchange=()=>{ open.forEach(r=>r._sel=ca.checked); draw(); };
    body.querySelectorAll("tr[data-i]").forEach(tr=>{ const r=list[+tr.dataset.i];
      tr.querySelector("[data-otq-sel]").onchange=e=>{ r._sel=e.target.checked; draw(); };
      tr.querySelector("[data-otq-min]").onchange=e=>{ r._give=Math.max(0,Math.min(720,Math.round(Number(e.target.value)||0))); draw(); };
      tr.querySelectorAll("[data-otq]").forEach(b=>b.onclick=()=>withBtn(b,async()=>{ try{ await decide(r,b.dataset.otq); toast(b.dataset.otq==="approved"?"อนุมัติ OT แล้ว":"ตัด OT แล้ว","good"); changed(); draw(); }catch(err){ toast(err.message,"bad"); } }));
    });
    const all=$("#otqAll",body); if(all) all.onclick=()=>withBtn(all,async()=>{ let n=0; try{ for(const r of sel){ await decide(r,"approved"); n++; } toast(`อนุมัติ OT ${fmtInt(n)} วันแล้ว`,"good"); }catch(err){ toast(err.message,"bad"); } if(n) changed(); draw(); });
  };
  const decide=async(r,decision)=>{
    if(decision==="approved"&&r._give!==r.requestedMinutes) await api("admin_update_time_request",{requestId:r.requestId,workDate:r.workDate,minutes:r._give,reason:r.reason});
    await api("admin_review_time_request",{requestId:r.requestId,decision,reviewer:state.reviewer||"Admin",reviewerNote:decision==="approved"?(r._give!==r.requestedMinutes?`ปัดเหลือ ${r._give} นาที`:""):"ตัด OT"});
    r._done=decision;
  };
  draw();
  const done=el('<button class="btn">เสร็จ</button>');
  done.onclick=closeModal;
  openModal("OT รออนุมัติ",body,[done]);
  $("#modal").classList.add("employee-review-modal");
}
// Right-click on a row offers the same buttons the row already shows, plus
// optional extras. The visible buttons stay the primary way in.
function attachButtonMenu(container,rowSelector,extra){
  container.querySelectorAll(rowSelector).forEach(row=>{
    if(row.dataset.btnMenu) return; row.dataset.btnMenu="1";
    row.addEventListener("contextmenu",e=>{
      const items=[...row.querySelectorAll("button")].filter(b=>!b.disabled&&b.offsetParent&&!b.classList.contains("row-menu-btn")&&b.textContent.trim())
        .map(b=>({label:esc(b.textContent.trim()),fn:()=>b.click(),danger:b.classList.contains("danger")}));
      const more=extra?extra(row):[];
      const all=[...items.filter(i=>!i.danger),...more,...items.filter(i=>i.danger)];
      if(!all.length) return;
      e.preventDefault(); openRowMenu(e.clientX,e.clientY,all);
    });
  });
}
async function printSheetPair(snapshot,line,period,days,special){
  const w=window.open("","_blank");
  if(!w)return toast("อนุญาตหน้าต่างพิมพ์ก่อนออกเอกสาร","bad");
  try{
    const sheet=await printTimesheet(line,period,days,special,true);
    if(!await issuePayslip(snapshot,line.employeeId,{w,sheet}))w.close();
  }catch(err){w.close();toast(err.message,"bad");}
}
// Keep both A4 templates isolated, including their table and logo styles.
function chooseTeamEdit(r){
  const box=el('<div><label>วันที่ <input type="date"></label> <select><option value="check_in">เวลาเข้า</option><option value="check_out">เวลาออก</option></select></div>');
  const date=box.querySelector("input");
  date.min=r.start;date.max=r.end<todayISO()?r.end:todayISO();date.value=date.max;
  const go=el('<button class="btn">เลือกรายชื่อ</button>');
  go.onclick=()=>{
    if(!date.value||!date.checkValidity())return toast("เลือกวันที่ภายในงวดถึงวันนี้","bad");
    const entries=pmModel.filter(m=>!m.pl.lockedId&&m.e.status==="active")
      .map(m=>({m,c:m.cells.find(c=>c.iso===date.value)})).filter(x=>x.c&&!x.c.outside);
    if(!entries.length)return toast("ไม่มีรายการที่แก้ได้","bad");
    missingCheckout(entries,box.querySelector("select").value);
  };
  openModal("แก้เวลาหลายคน",box,[go]);
}
function missingCheckout(entries,field="check_out"){
  const isIn=field==="check_in",label=isIn?"เวลาเข้า":"เวลาออก";
  const box=el('<div><p>เลือกเฉพาะคนที่ตรวจสอบแล้ว ระบบจะแทนที่เวลาเดิม</p><label>'+label+' <input type="time" required></label><input type="text" placeholder="เหตุผล / หลักฐาน" required><div class="rows"></div></div>');
  const list=box.querySelector(".rows");
  for(const {m,c} of entries){
    const item=el('<label style="display:block;padding:8px"><input type="checkbox"> </label>');
    item.append(fmtDate(c.iso)+" · "+m.e.name+" "+m.e.id+" · "+(c.d?.checkIn||"—")+" – "+(c.d?.checkOut||"—"));
    list.append(item);
  }
  const save=el('<button class="btn">ยืนยัน'+label+'</button>');
  save.onclick=()=>withBtn(save,async()=>{
    const selected=entries.filter((_,i)=>list.children[i].firstChild.checked);
    const time=box.querySelector('[type=time]').value,reason=box.querySelector('[type=text]').value.trim();
    if(!selected.length||!reason||!time||selected.some(({c})=>isIn?(c.d?.checkOut&&c.d.checkOut.slice(0,5)<=time):(!c.d?.checkIn||c.d.checkIn.slice(0,5)>=time)))return toast("เลือกคน ระบุเหตุผล และตรวจเวลาออกให้หลังเวลาเข้า","bad");
    if(!confirm("บันทึก"+label+" "+time+" จำนวน "+selected.length+" รายการ?"))return;
    const failed=[];
    for(const {m,c} of selected){
      try{await api("admin_set_attendance_time",{employeeId:m.e.id,date:c.iso,eventType:field,time,expectedTime:(isIn?c.d?.checkIn:c.d?.checkOut)||"",reason});}
      catch(e){failed.push(m.e.id+" "+c.iso+" "+e.message);}
    }
    closeModal();clearApiReadCache();await refreshOwnerTimesheetInPlace();
    if(failed.length)alert("บันทึกไม่สำเร็จ\n"+failed.join("\n"));else toast("บันทึกแล้ว "+selected.length+" รายการ","good");
  });
  openModal("แก้"+label+"หลายคน",box,[save]);
}
function batchSheets(lines,period,snapshot){
  const box=el('<div><label><input type="checkbox" checked> ทั้งหมด</label><div class="rows"></div></div>');
  const rows=box.querySelector(".rows");
  for(const l of lines){
    const label=el('<label style="display:block;padding:6px"><input type="checkbox" checked> </label>');
    label.append(l.employeeId+" · "+empName(l.employeeId));rows.append(label);
  }
  box.firstChild.firstChild.onchange=e=>rows.querySelectorAll("input").forEach(c=>c.checked=e.target.checked);
  const buttons=(snapshot?["ใบเวลา","สลิป","ทั้งสองแบบ"]:["ใบเวลา"]).map(mode=>{
    const b=el('<button class="btn sub">พิมพ์'+mode+'</button>');
    b.onclick=()=>withBtn(b,async()=>{
      const selected=lines.filter((_,i)=>rows.children[i].firstChild.checked);
      if(!selected.length)return toast("เลือกพนักงาน","bad");
      if(mode==="สลิป")return issueAllPayslips({...snapshot,lines:selected});
      const w=window.open("","_blank");if(!w)return toast("อนุญาตเปิดหน้าต่างพิมพ์","bad");
      try{
        const pages=[];
        const att=await api("admin_attendance_days",{startDate:period.start,endDate:period.end});
        for(const l of selected){
          pages.push(await printTimesheet(l,period,att.days.filter(d=>d.employeeId===l.employeeId),{},true));
          if(mode==="ทั้งสองแบบ"){
            const v=await api("admin_issue_payslip",{payrollId:snapshot.payrollId,employeeId:l.employeeId});
            pages.push(await printPayslip(v.line,{...period,lockedAt:v.lockedAt,payrollId:v.payrollId},false,v.issuerSettings,true));
          }
        }
        renderSheetPair({w,pages});
      }catch(e){w.close();toast(e.message,"bad");}
    });
    return b;
  });
  openModal("เลือกพนักงาน · "+fmtDate(period.start)+" – "+fmtDate(period.end),box,buttons);
}
function renderSheetPair({w,sheet,pages},slip){
  w.document.write(`<!doctype html><html lang="th"><meta charset="utf-8"><title>ใบลงเวลาและเอกสารค่าจ้าง</title><style>
    @page{size:A4;margin:0}body{margin:0;background:#f0f2f4;print-color-adjust:exact;-webkit-print-color-adjust:exact}section+section{break-before:page}
    button{margin:12px;padding:10px;background:#2c393f;color:white;border:none}
    @media print{button{display:none}body{background:white}}</style>
    <body><button class="pbtn">พิมพ์ / บันทึก PDF</button></body></html>`);
  w.document.close();
  for(const html of pages||[sheet,slip]){
    const doc=new DOMParser().parseFromString(html,"text/html");
    doc.querySelectorAll(".toolbar,.tb,script").forEach(n=>n.remove());
    const root=w.document.body.appendChild(w.document.createElement("section")).attachShadow({mode:"open"});
    for(const style of doc.querySelectorAll("style")){
      style.textContent=style.textContent.replace(/@page[^{}]*[{][^}]*[}]/g,"").replace(/\bbody\b/g,":host");
      root.append(style);
    }
    root.append(...doc.body.childNodes);
    wirePrintDoc({document:root});
  }
  wirePrintDoc(w);
}
async function issuePayslip(source, employeeId, pair=null){
  if(!source||!employeeId)return;
  const key=[employeeId,source.payrollId,source.startDate,source.endDate].join("|");
  if(issuingSlips.has(key))return toast("กำลังออกสลิปนี้","bad");
  issuingSlips.add(key);
  try{
    if(!source.payrollId&&["owner","manager"].includes(state.role)){
      clearApiReadCache();
      const pending=await api("admin_list_time_requests");
      if((pending.requests||[]).some(r=>r.employeeId===employeeId&&r.requestType==="overtime"&&r.status==="pending"&&r.workDate>=source.startDate&&r.workDate<=source.endDate)){
        toast("มี OT รออนุมัติในงวดนี้ กรุณาตรวจก่อนออกสลิป","bad");return;
      }
    }
    const result=await api("admin_issue_payslip",{payrollId:source.payrollId||"",startDate:source.startDate||"",endDate:source.endDate||"",employeeId});
    if(source.payrollId){
      source.payslipIssues=source.payslipIssues||[];
      if(!source.payslipIssues.some(i=>i.employeeId===employeeId))source.payslipIssues.push({employeeId});
    }
    const printed=await printPayslip(result.line,{start:result.startDate,end:result.endDate,payrollId:result.payrollId,lockedAt:result.lockedAt,paidAt:result.paidAt,paymentReference:result.paymentReference},false,result.issuerSettings||{},!!pair);
    if(!printed){toast("บันทึกสลิปแล้ว แต่เปิดหน้าพิมพ์ไม่ได้ · ดูรายการก่อนพิมพ์ซ้ำ","bad");return false;}
    if(pair)renderSheetPair(pair,printed);
    toast(result.line?.employmentType==="outsource"||state.empById[employeeId]?.employmentType==="outsource"?"ออกบิลค่าจ้างแล้ว":"ออกสลิปเงินเดือนแล้ว","good");
    return true;
  }catch(err){ toast(err.message||"ออกสลิปไม่สำเร็จ","bad"); }
  finally{ issuingSlips.delete(key); }
}

// Generic CSV download used by every export (payroll, employees, attendance, backup).
// Writes a UTF-8 BOM so Thai text opens correctly in Excel.
function downloadCSV(filename, rows, msg){
  const csv="﻿"+rows.map(r=>r.map(c=>`"${String(c==null?"":c).replace(/"/g,'""')}"`).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a"); a.href=url; a.download=filename; a.click();
  URL.revokeObjectURL(url); toast(msg||"ส่งออก Excel แล้ว","good");
}
function exportCSV(data, kind){
  const rows=[["payroll_id","employee_id","employee_name","regular_minutes","ot_minutes","base_gross","ot_gross","attendance_bonus","gross_pay","advance_deduction","sso","other_deduction","net_pay"]];
  (data.lines||[]).forEach(l=>rows.push([
    data.payrollId||("PREVIEW "+data.startDate+".."+data.endDate), l.employeeId, empName(l.employeeId),
    l.regularMinutes||0, l.otMinutes||0, l.baseGross||0, l.otGross||0, l.attendanceBonus||0, l.grossPay||0,
    l.advanceDeduction||0, l.sso||0, l.otherDeduction||0, (l.netPay!=null?l.netPay:l.grossPay)||0]));
  downloadCSV((data.payrollId||("payroll_"+kind+"_"+(data.startDate||todayISO())))+".csv", rows);
}
// Monthly ประกันสังคม (สปส.1-10) filing sheet: one row per employee with the
// wage base, employee 5% and the matching employer 5% (same rate, same 750 cap),
// so the owner can file both sides. Only lines that actually incur SSO are listed.
function exportSsoFiling(data){
  const lines=(data&&data.lines||[]).filter(l=>Number(l.sso||0)>0);
  if(!lines.length){ toast("งวดนี้ไม่มีรายการที่ต้องนำส่งประกันสังคม","bad"); return; }
  const period=data.payrollId||((data.startDate||"")+".."+(data.endDate||""));
  let totWage=0,totEmp=0,totEr=0,missingId=0;
  const rows=[["งวด","เลขบัตรประชาชน","รหัสพนักงาน","ชื่อ-สกุล","ค่าจ้างฐาน (บาท)","เงินสมทบลูกจ้าง 5% (บาท)","เงินสมทบนายจ้าง 5% (บาท)","รวมนำส่ง (บาท)"]];
  lines.forEach(l=>{
    const emp=Number(l.sso||0), er=emp, wage=Number(l.baseGross||0), nid=empNationalId(l.employeeId);
    if(!nid) missingId++;
    totWage+=wage; totEmp+=emp; totEr+=er;
    rows.push([period, nid||"(ยังไม่ระบุ)", l.employeeId, empName(l.employeeId), wage, emp, er, emp+er]);
  });
  rows.push(["รวม","","","", totWage, totEmp, totEr, totEmp+totEr]);
  downloadCSV("sso_filing_"+(data.startDate||todayISO())+".csv", rows,
    missingId?`ส่งออกแล้ว · ${fmtInt(missingId)} คนยังไม่มีเลขบัตรประชาชน ต้องเติมก่อนยื่น`:"ส่งออกไฟล์นำส่งประกันสังคมแล้ว");
}
// Monthly ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) filing sheet: one row per employee whose
// pay this period incurs withholding, with the period income and the tax withheld,
// so the owner can file ภ.ง.ด.1. Mirrors the สปส.1-10 export; only taxed lines show.
function exportPndFiling(data){
  const lines=(data&&data.lines||[]).filter(l=>Number(l.wht||0)>0);
  if(!lines.length){ toast("งวดนี้ไม่มีรายการที่ต้องหักภาษี ณ ที่จ่าย","bad"); return; }
  const period=data.payrollId||((data.startDate||"")+".."+(data.endDate||""));
  let totIncome=0,totTax=0,missingId=0;
  const rows=[["งวด","เลขบัตรประชาชน","รหัสพนักงาน","ชื่อ-สกุล","เงินได้ (บาท)","ภาษีหัก ณ ที่จ่าย (บาท)"]];
  lines.forEach(l=>{
    const income=Number(l.grossPay||0), tax=Number(l.wht||0), nid=empNationalId(l.employeeId);
    if(!nid) missingId++;
    totIncome+=income; totTax+=tax;
    rows.push([period, nid||"(ยังไม่ระบุ)", l.employeeId, empName(l.employeeId), income, tax]);
  });
  rows.push(["รวม","","","", totIncome, totTax]);
  downloadCSV("pnd1_filing_"+(data.startDate||todayISO())+".csv", rows,
    missingId?`ส่งออกแล้ว · ${fmtInt(missingId)} คนยังไม่มีเลขบัตรประชาชน ต้องเติมก่อนยื่น`:"ส่งออกไฟล์ยื่นภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) แล้ว");
}
// Export the full employee directory (no password values — hashes stay server-only).
function exportEmployeesCSV(){
  const list=(state.employees||[]).slice().sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  if(!list.length){ toast("ยังไม่มีพนักงานให้ส่งออก","bad"); return; }
  const rows=[["employee_id","name","role","department","location_required","status"]];
  list.forEach(e=>rows.push([e.id, e.name, e.role||"", e.department||"", e.locationRequired?"yes":"no", e.status||""]));
  downloadCSV("employees_"+todayISO()+".csv", rows, "ส่งออกรายชื่อพนักงานแล้ว");
}
// Export attendance days for a date range (uses the same admin_attendance_days
// feed as the calendar, so the export always matches what the console shows).
async function exportAttendanceCSV(startDate, endDate){
  const [data,rules]=await Promise.all([api("admin_attendance_days",{startDate,endDate}),workRules()]);
  const list=(data&&data.days)||[];
  if(!list.length){ toast("ไม่มีข้อมูลเวลาในช่วงที่เลือก","bad"); return; }
  const rows=[["date","employee_id","employee_name","check_in","check_out","worked_minutes","status"]];
  list.forEach(r=>rows.push([
    r.date||"", r.employeeId||"", r.name||empName(r.employeeId)||"",
    r.checkIn||"", r.checkOut||"", netWork(r.workedMinutes,rules), r.status||""]));
  downloadCSV("attendance_"+startDate+"_"+endDate+".csv", rows, "ส่งออกเวลาเข้าออกแล้ว");
}
// Date-range picker for the attendance export; defaults to the current month.
function attendanceExportDialog(defaultStart=null,defaultEnd=null){
  const range=payrollRange("current");
  const first=defaultStart||range.start;
  const today=defaultEnd||range.end;
  const body=el(`<div>
    <p class="sub" style="margin:0 0 12px">เลือกช่วงวันที่เพื่อส่งออกเวลาเข้า-ออกเป็นไฟล์ที่เปิดใน Excel ได้</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="field"><label>ตั้งแต่วันที่</label><input id="attExpStart" type="date" value="${first}"></div>
      <div class="field"><label>ถึงวันที่</label><input id="attExpEnd" type="date" value="${today}"></div>
    </div></div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const run=el(`<button class="btn">ส่งออก Excel</button>`);
  run.onclick=()=>withBtn(run, async()=>{
    const s=body.querySelector("#attExpStart").value, e=body.querySelector("#attExpEnd").value;
    if(!s){ fieldBad("#attExpStart","เลือกวันที่เริ่ม",body); return; }
    if(!e){ fieldBad("#attExpEnd","เลือกวันที่สิ้นสุด",body); return; }
    if(s>e){ fieldBad("#attExpEnd","วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด",body); return; }
    await exportAttendanceCSV(s,e); closeModal();
  });
  openModal("ส่งออกเวลาเข้า-ออก", body, [cancel, run]);
}
// Full backup: settings + directory + pay rules + sites + holidays + payroll index
// as one JSON file, so the owner always holds a portable copy of their data.
async function exportFullBackup(){
  const sections={
    settings:"admin_get_settings", employees:"admin_list_employees", payRules:"admin_list_pay_rules",
    sites:"admin_list_sites", holidays:"admin_list_holidays", payrolls:"admin_list_payrolls",
  };
  const bundle={ exportedAt:new Date().toISOString(), app:"PPP", kind:"admin_backup" };
  const errors=[];
  for(const [key,action] of Object.entries(sections)){
    try{ bundle[key]=await api(action); }
    catch(err){ bundle[key]=null; errors.push(key); }
  }
  const json=JSON.stringify(bundle,null,2);
  const url=URL.createObjectURL(new Blob([json],{type:"application/json;charset=utf-8"}));
  const a=document.createElement("a"); a.href=url; a.download="bvn_backup_"+todayISO()+".json"; a.click();
  URL.revokeObjectURL(url);
  toast(errors.length?("สำรองข้อมูลแล้ว (บางส่วนไม่สำเร็จ: "+errors.join(", ")+")"):"ดาวน์โหลดไฟล์สำรองแล้ว", errors.length?"bad":"good");
}

/* =================================================================
   PAY RULES
   ================================================================= */
let payRulesCache=[];
async function renderPayrules(){
  const node=$("#page-payrules");
  setRouteShell(node,"payrules");
  skeleton(node);
  try{
    const [data,setRes]=await Promise.all([
      api("admin_list_pay_rules"),
      api("admin_get_settings").catch(()=>({settings:{}})),
    ]);
    payRulesCache=data.rules||[];
    const minWage=Number((setRes&&setRes.settings&&setRes.settings.min_wage_daily)||0);
    const belowMin=minWage>0?payRulesCache.filter(r=>r.hasRule&&r.status==="active"&&effectiveDailyRate(r.payBasis,r.baseRate,r.standardHours,r.daysPerMonth)<minWage).length:0;
    const withRule=payRulesCache.filter(r=>r.hasRule).length;
    const missing=payRulesCache.filter(r=>r.status==="active"&&!r.hasRule).length;
    node.innerHTML=`
      ${groupTabsHtml("payrules")}
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">กติกาค่าจ้าง</div><h2>อัตราค่าจ้างและสิทธิ์ OT</h2><p>กำหนดอัตรารายบุคคลก่อน แล้วจึงใช้กติกาส่วนกลางสำหรับ OT ที่อนุมัติแล้ว</p></div><div class="directory-count"><b>${fmtInt(missing)}</b> คนยังไม่ตั้งค่าจ้าง</div></div>
      ${missing?`<div class="notice amber"><b>ยังไม่ตั้งค่าจ้าง ${fmtInt(missing)} คน</b> คนที่ยังไม่ตั้งจะไม่มียอดจ่าย</div>`:""}
      ${belowMin?`<div class="notice" style="border-color:#e6a59d;background:#fdeeee"><div>⚠ <b>${fmtInt(belowMin)} คน</b> มีค่าจ้างต่ำกว่าค่าจ้างขั้นต่ำ (${fmtBaht(minWage)}/วัน) ที่ตั้งไว้ — ตรวจสอบและปรับให้เป็นไปตามกฎหมาย (ดูเครื่องหมายในคอลัมน์อัตราฐาน)</div></div>`:""}
      <div class="panel"><div class="head"><h2>อัตราค่าจ้างพนักงาน</h2><span class="sub" style="margin-left:8px">เลือกพนักงาน แล้วตั้งค่าจ้างหรือแก้ไขในหน้าต่างเดียว</span></div>
        <div class="body flush"><table id="ruleTable">
          <thead><tr><th>พนักงาน</th><th>รูปแบบ</th><th class="num">อัตราฐาน</th><th class="num">ชม./วัน</th><th>มีผลตั้งแต่</th><th>OT</th><th>วันพิเศษ</th><th>สถานะ</th><th data-nosort></th></tr></thead>
          <tbody id="ruleRows"></tbody>
        </table></div>
      </div>
      <div class="notice blue" style="margin-top:18px"><b>ส่วนที่ 2 · กติกาค่าจ้างของบริษัท</b> — ใช้ร่วมกันทุกคน และมีผลเฉพาะ OT ที่ผู้ดูแลอนุมัติแล้ว</div>
      <div class="panel" id="otRulesPanel"><div class="head"><h2>ตัวคูณ OT และวันพิเศษ</h2><span class="sub" style="margin-left:8px">เมื่ออนุมัติ OT ระบบจะเลือกตัวคูณตามกติกานี้</span></div>
        <div class="body"><div id="otRulesBody"><div class="empty">กำลังโหลด…</div></div></div>
      </div>
      <div class="panel" id="otCalPanel"><div class="head"><h2>ปฏิทินตัวคูณ OT</h2><span class="sub" style="margin-left:8px">คลิกวัน = ตั้งตัวคูณ · คลิกขวา = เมนูด่วน</span>
        <div class="spacer"></div><button class="btn sub sm" id="otCalPrev" aria-label="เดือนก่อน" style="margin-left:8px">‹</button><b id="otCalLabel" style="min-width:120px;text-align:center">—</b><button class="btn sub sm" id="otCalNext" aria-label="เดือนถัดไป">›</button></div>
        <div class="body">
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;font-size:14px;color:var(--muted)">
            <span><span class="lgd" style="background:#eff0f1;border:.5px solid var(--line)"></span> ปกติ ×1</span>
            <span><span class="lgd" style="background:#f2f7ea;border:1px solid #4e7d1e"></span> ×1.5</span>
            <span><span class="lgd" style="background:#fbeed9;border:1px solid #a95e00"></span> ×2</span>
            <span><span class="lgd" style="background:#fce7ea;border:1px solid #b83732"></span> ×3 / วันหยุด</span>
          </div>
          <div class="otcal-dow" style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px;font-size:14px;color:var(--muted);margin-bottom:5px">
            <div>อา</div><div>จ</div><div>อ</div><div>พ</div><div>พฤ</div><div>ศ</div><div>ส</div></div>
          <div id="otCalGrid" style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px"></div>
        </div>
      </div>`;
    const tb=$("#ruleRows");
    const basisLabel=b=>b==="monthly"?"เงินเดือน":b==="daily"?"รายวัน":b==="hourly"?"รายชั่วโมง":"—";
    tb.innerHTML=payRulesCache.map(r=>`<tr data-id="${esc(r.employeeId)}">
        <td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}${r.role?" · "+esc(r.role):""}</span></td>
        <td>${r.hasRule?basisLabel(r.payBasis):'<span class="sub">ยังไม่ตั้ง</span>'}</td>
        <td class="num">${r.hasRule?fmtBaht(r.baseRate)+(minWage>0&&r.status==="active"&&effectiveDailyRate(r.payBasis,r.baseRate,r.standardHours,r.daysPerMonth)<minWage?` <span title="ต่ำกว่าค่าจ้างขั้นต่ำ ${fmtBaht(minWage)}/วัน" style="color:#c03832;font-weight:700">⚠</span>`:""):"—"}</td>
        <td class="num">${r.hasRule?r.standardHours:"—"}</td>
        <td>${r.hasRule?(r.effectiveFrom?fmtDate(r.effectiveFrom):(r.updatedAt?`<span class="sub" title="ยังไม่ได้ระบุวันที่มีผล — แสดงวันที่แก้ไขล่าสุด">แก้ไข ${fmtDate(String(r.updatedAt).slice(0,10))}</span>`:"—")):"—"}</td>
        <td>${r.hasRule?(r.otEnabled?(r.otHourlyRate?`<span class="badge">${fmtBaht(r.otHourlyRate)}/ชม.</span>`:`<span class="badge">×${r.otMultiplier}</span>`):'<span class="badge grey">ปิด</span>'):"—"}</td>
        <td>${r.hasRule&&r.premiumDate?`${esc(r.premiumDate)} <span class="sub">×${r.premiumMultiplier}</span>`:"—"}</td>
        <td>${r.status==="active"?'<span class="badge"><span class="dot"></span>ใช้งาน</span>':'<span class="badge grey">ปิดใช้งาน</span>'}</td>
        <td><div class="row-actions"><button class="btn sub sm" data-rule="${esc(r.employeeId)}">${r.hasRule?"แก้ไข":"ตั้งค่าจ้าง"}</button></div></td>
      </tr>`).join("");
    tb.querySelectorAll("[data-rule]").forEach(b=>b.onclick=()=>payRuleDialog(payRulesCache.find(x=>x.employeeId===b.dataset.rule)));
    tb.querySelectorAll("tr[data-id]").forEach(tr=>{ const r=payRulesCache.find(x=>x.employeeId===tr.dataset.id);
      attachRowMenu(tr, [{label:(r.hasRule?"แก้ไขค่าจ้าง":"ตั้งค่าจ้าง"), fn:()=>payRuleDialog(r)}]); });
    attachSort($("#ruleTable"));
    renderOtRules();
    _otCalMonth=new Date(); _otCalMonth.setDate(1);
    $("#otCalPrev").onclick=()=>{ _otCalMonth.setMonth(_otCalMonth.getMonth()-1); otCalLoad(); };
    $("#otCalNext").onclick=()=>{ _otCalMonth.setMonth(_otCalMonth.getMonth()+1); otCalLoad(); };

    otCalLoad();
  }catch(err){ errorBox(node, err, renderPayrules); }
}

/* ===== OT rules (configurable multipliers) ===== */
async function renderOtRules(){
  const box=$("#otRulesBody"); if(!box) return;
  let s={};
  try{ const d=await api("admin_get_settings"); s=d.settings||{}; }
  catch(err){ box.innerHTML=`<div class="empty">โหลดกติกาไม่สำเร็จ: ${esc(err.message)}</div>`; return; }
  const v=(k,def)=>s[k]!=null&&s[k]!==""?s[k]:def;
  const autoOn=v("ot_auto_apply","true")!=="false", satOn=v("ot_saturday_enabled","false")==="true";
  box.innerHTML=`
    <label class="check" style="display:flex;gap:10px;align-items:center;padding:10px 12px;background:var(--blue-soft);border-radius:8px;margin-bottom:14px">
      <input type="checkbox" id="otAuto" ${autoOn?"checked":""}> คิดค่าแรงให้อัตโนมัติเมื่ออนุมัติ (ปิด = ใช้ตัวคูณ OT รายคนแบบเดิม)</label>
    <div style="display:grid;grid-template-columns:1fr auto;gap:10px 14px;align-items:center;max-width:460px">
      <div><span class="lgd" style="background:#f2f7ea;border:1px solid #4e7d1e"></span> OT วันทำงานปกติ</div>
      <div>× <input id="otMul" type="number" min="1" step="0.1" value="${esc(v("ot_multiplier","1.5"))}" style="width:80px"></div>
      <div><span class="lgd" style="background:#fbeed9;border:1px solid #a95e00"></span> วันอาทิตย์</div>
      <div>× <input id="otSun" type="number" min="1" step="0.1" value="${esc(v("ot_sunday_multiplier","2"))}" style="width:80px"></div>
      <div><label class="check" style="gap:6px"><input type="checkbox" id="otSatOn" ${satOn?"checked":""}> วันเสาร์</label></div>
      <div>× <input id="otSat" type="number" min="1" step="0.1" value="${esc(v("ot_saturday_multiplier","1.5"))}" style="width:80px"></div>
      <div><span class="lgd" style="background:#fce7ea;border:1px solid #b83732"></span> วันหยุดนักขัตฤกษ์</div>
      <div>× <input id="otHol" type="number" min="1" step="0.1" value="${esc(v("holiday_multiplier","2"))}" style="width:80px"></div>
      <div><label for="otMin">ขั้นต่ำต่อชั่วโมง (บาท)</label></div>
      <div><input id="otMin" type="number" min="0" max="5000" step="1" value="${otFloor(s)}" style="width:96px"></div>
    </div>
    <details class="rule-note"><summary>ดูกติกา · ระบบเลือกตัวคูณอย่างไร</summary><div class="notice blue">ค่า OT ต่อชั่วโมงใช้ยอดที่สูงกว่า ระหว่างค่าจ้างต่อชั่วโมง × ตัวคูณ กับขั้นต่ำ · 0 = ไม่มีขั้นต่ำ</div>
    <div class="notice blue" style="margin-top:8px">ลำดับ: ตัวคูณในปฏิทิน (รายวัน) → วันหยุดนักขัตฤกษ์ → เสาร์/อาทิตย์ → OT ปกติ</div></details>
    <div class="toolbar" style="margin-top:12px"><button class="btn" id="otSave">บันทึกกติกา</button></div>`;
  $("#otSave").onclick=(e)=>withBtn(e.target, async()=>{
    const min=$("#otMin").value.trim(); if(min===""||!(Number(min)>=0&&Number(min)<=5000)) return fieldBad("#otMin","ใส่ตัวเลข 0–5,000 บาท");
    const satWorkday=String(v("workdays","1,2,3,4,5")).split(",").map(x=>x.trim()).includes("6");
    if(satWorkday && $("#otSatOn").checked && !(Number($("#otSat").value||"1.5")>=1.5))
      return fieldBad("#otSat","วันเสาร์เป็นวันทำงาน ตัวคูณ OT วันเสาร์ต้องไม่ต่ำกว่า 1.5 เท่า (กฎหมายแรงงาน)");
    try{
      await api("admin_save_settings",{settings:{
        ot_auto_apply:$("#otAuto").checked?"true":"false",
        ot_multiplier:$("#otMul").value||"1.5", ot_sunday_multiplier:$("#otSun").value||"2",
        ot_saturday_enabled:$("#otSatOn").checked?"true":"false", ot_saturday_multiplier:$("#otSat").value||"1.5",
        holiday_multiplier:$("#otHol").value||"2", ot_min_hourly:min}});
      clearApiReadCache(); toast("บันทึกกติกา OT แล้ว","good");
    }catch(err){ toast(err.message,"bad"); }
  });
}

/* ===== OT multiplier calendar ===== */
let _otCalMonth=null, _otHolidays=[];
const OTCAL_TH_MON=["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน","กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"];
const OT_COLORS={1.5:["#f2f7ea","#4e7d1e"],2:["#fbeed9","#a95e00"],3:["#fce7ea","#b83732"]};
// Dark theme: same hue per multiplier, as deep tints with light text, so the
// calendar keeps its colour meaning without bright pastel blocks.
const OT_COLORS_DARK={1.5:["#303e21","#bbe88b"],2:["#4a3410","#fbd08a"],3:["#4d201c","#f7a99f"]};
function otMulColor(m){ if(!m||m<=1) return null; const P=document.documentElement.dataset.theme==="dark"?OT_COLORS_DARK:OT_COLORS; if(m>=3) return P[3]; if(m>=2) return P[2]; return P[1.5]; }
let _otRules={};
async function otCalLoad(){
  try{ const d=await api("admin_list_holidays"); _otHolidays=d.holidays||[]; }
  catch(_){ _otHolidays=[]; }
  try{ _otRules=(await api("admin_get_settings")).settings||{}; }catch(_){ _otRules={}; }
  otCalRender();
}
// Effective OT multiplier shown on the calendar for a given date, applying the
// same priority as payroll: calendar override → holiday → Sunday/Saturday → normal.
// Returns {mult, derived, isHoliday} — derived=true means it comes from a rule
// (weekend/holiday default), not an explicit per-day value.
function otEffectiveMult(iso, h){
  const s=_otRules||{}, auto=s.ot_auto_apply!=="false";
  let m=h?Number(h.multiplier||0):0;
  if(m>0) return {mult:m, derived:false, isHoliday:!!h};
  if(!auto) return {mult:0, derived:false, isHoliday:!!h};
  const dow=new Date(iso+"T00:00:00Z").getUTCDay();
  if(h) return {mult:Number(s.holiday_multiplier)||2, derived:true, isHoliday:true};
  if(dow===0) return {mult:Number(s.ot_sunday_multiplier)||2, derived:true, isHoliday:false};
  if(dow===6 && s.ot_saturday_enabled==="true") return {mult:Number(s.ot_saturday_multiplier)||1.5, derived:true, isHoliday:false};
  return {mult:0, derived:false, isHoliday:false, weekend:(dow===0||dow===6)};
}
function otCalRender(){
  const grid=$("#otCalGrid"); if(!grid||!_otCalMonth) return;
  const y=_otCalMonth.getFullYear(), mo=_otCalMonth.getMonth();
  $("#otCalLabel").textContent=OTCAL_TH_MON[mo]+" "+(y+543);
  const first=new Date(y,mo,1).getDay(), days=new Date(y,mo+1,0).getDate();
  const byDate={}; _otHolidays.forEach(h=>byDate[h.date]=h);
  let html="";
  for(let i=0;i<first;i++) html+="<div></div>";
  for(let d=1;d<=days;d++){
    const iso=`${y}-${String(mo+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
    const dow=(first+d-1)%7;
    const h=byDate[iso], eff=otEffectiveMult(iso,h), m=eff.mult, col=otMulColor(m);
    // weekends with no premium still read as a soft "day off" tint.
    const weekendTint=(!col && (dow===0||dow===6));
    const bg=col?col[0]:(weekendTint?"var(--line-soft)":"var(--card)");
    const fg=col?col[1]:"var(--muted)";
    const dayLabel=(h&&h.name)?h.name:(eff.derived?(eff.isHoliday?"วันหยุด":dow===0?"อาทิตย์":"เสาร์"):"");
    html+=`<div class="otcal-day" data-date="${iso}" tabindex="0" role="button"
      style="position:relative;min-height:46px;border-radius:8px;padding:5px 6px;cursor:pointer;background:${bg};border:.5px solid ${col?"transparent":"var(--line)"}">
      <div style="font-size:14px;color:${col?fg:(dow===0?"var(--c-red)":dow===6?"var(--c-blue)":"var(--ink)")}">${d}</div>
      ${m>1?`<div style="position:absolute;right:5px;bottom:4px;font-size:13px;font-weight:600;color:${fg};opacity:${eff.derived?.72:1}">×${m}</div>`:""}
      ${dayLabel?`<div style="font-size:14px;line-height:1.15;margin-top:1px;padding-right:30px;color:${col?fg:"var(--muted)"};overflow:hidden;max-height:36px">${esc(dayLabel)}</div>`:""}
    </div>`;
  }
  grid.innerHTML=html;
  grid.querySelectorAll(".otcal-day").forEach(c=>{
    const iso=c.dataset.date;
    c.onclick=()=>otDayDialog(iso, byDate[iso]);
    c.oncontextmenu=(e)=>{ e.preventDefault(); otDayQuickMenu(e, iso, byDate[iso]); };
    c.onkeydown=(e)=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); otDayDialog(iso, byDate[iso]); } };
  });
}
async function otSetDay(iso, mult, name){
  try{
    if(mult<=0){
      // Normal day: remove the special-day row entirely (weekend rules may still apply).
      await api("admin_delete_holiday",{date:iso});
    }else{
      await api("admin_save_holiday",{date:iso, name:name||"วันพิเศษ", multiplier:mult});
    }
    clearApiReadCache();
    if(document.getElementById("otCalGrid")) await otCalLoad();
    if(state.page==="approvals") renderApprovals();
    toast(mult>0?`ตั้ง ${iso} เป็น ×${mult} แล้ว`:`ล้าง ${iso} เป็นวันปกติแล้ว`,"good");
  }catch(err){ toast(err.message,"bad"); }
}
function otDayQuickMenu(e, iso, h){
  closeOtMenu();
  const menu=el(`<div class="otcal-menu" style="position:fixed;z-index:9999;background:var(--card);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);overflow:hidden;font-size:13px;min-width:180px">
    <div style="padding:7px 12px;color:var(--muted);font-size:14px;border-bottom:1px solid var(--line)">${esc(iso)}${h&&h.name?" · "+esc(h.name):""}</div>
    <button class="otm" data-m="0" style="display:block;width:100%;text-align:left;padding:8px 12px;border:0;background:none;cursor:pointer;color:var(--ink)">ปกติ ×1 (ล้าง)</button>
    <button class="otm" data-m="1.5" style="display:block;width:100%;text-align:left;padding:8px 12px;border:0;background:var(--blue-soft);cursor:pointer;color:var(--ink)">OT ×1.5</button>
    <button class="otm" data-m="2" style="display:block;width:100%;text-align:left;padding:8px 12px;border:0;background:none;cursor:pointer;color:var(--ink)">OT ×2</button>
    <button class="otm" data-m="3" style="display:block;width:100%;text-align:left;padding:8px 12px;border:0;background:none;cursor:pointer;color:var(--ink)">วันหยุด ×3</button>
    <button class="otm" data-dlg="1" style="display:block;width:100%;text-align:left;padding:8px 12px;border:0;border-top:1px solid var(--line);background:none;cursor:pointer;color:var(--ink)">ตั้งค่าเอง + ตั้งชื่อ…</button>
  </div>`);
  document.body.appendChild(menu);
  const vw=innerWidth, vh=innerHeight, r=menu.getBoundingClientRect();
  menu.style.left=Math.min(e.clientX,vw-r.width-8)+"px";
  menu.style.top=Math.min(e.clientY,vh-r.height-8)+"px";
  menu.querySelectorAll(".otm").forEach(b=>b.onclick=()=>{
    closeOtMenu();
    if(b.dataset.dlg) return otDayDialog(iso, h);
    otSetDay(iso, Number(b.dataset.m), h&&h.name);
  });
  setTimeout(()=>document.addEventListener("click", closeOtMenu, {once:true}),0);
}
function closeOtMenu(){ document.querySelectorAll(".otcal-menu").forEach(m=>m.remove()); }
function otDayDialog(iso, h){
  const cur=h?Number(h.multiplier||0):0;
  const body=el(`<div>
    <p class="sub" style="margin:0 0 12px">วันที่ <b>${esc(iso)}</b> — ตั้งตัวคูณค่าแรง OT สำหรับวันนี้</p>
    <div class="field"><label>ชื่อวัน (ไม่บังคับ)</label><input id="otdName" type="text" value="${esc(h&&h.name?h.name:"")}" placeholder="เช่น วันหยุดบริษัท"></div>
    <div class="field"><label>ตัวคูณ</label>
      <div class="toolbar" style="gap:6px;flex-wrap:wrap" id="otdPresets">
        ${[["0","ปกติ ×1"],["1.5","×1.5"],["2","×2"],["3","×3"]].map(([m,l])=>`<button type="button" class="btn sub sm otd-p" data-m="${m}" ${String(cur)===m?'style="border-color:#80b144;color:#80b144"':""}>${l}</button>`).join("")}
      </div>
      <input id="otdMul" type="number" min="0" step="0.1" value="${cur}" style="margin-top:8px;width:120px">
    </div></div>`);
  body.querySelectorAll(".otd-p").forEach(b=>b.onclick=()=>{ body.querySelector("#otdMul").value=b.dataset.m; });
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">บันทึก</button>`);
  save.onclick=()=>withBtn(save, async()=>{
    const m=Number(body.querySelector("#otdMul").value||0), nm=body.querySelector("#otdName").value.trim();
    await otSetDay(iso, m, nm); closeModal();
  });
  openModal("ตั้งตัวคูณ OT · "+iso, body, [cancel, save]);
}

// How a monthly salary is sent: once at the end, or every week with one slip.
function payWeekChoice(r){
  const was=r.payWeeklyFrom||"", now=todayISO().slice(0,7), next=prAdd(now+"-28",7).slice(0,7), name=m=>new Date(m+"-01T00:00:00Z").toLocaleDateString("th-TH",{month:"long",timeZone:"UTC"});
  const box=el(`<fieldset class="pay-week"><legend>จ่ายเงินเมื่อไร</legend>
    <label><input type="radio" name="rWeek" value="" ${was?"":"checked"}><span><b>สิ้นเดือนครั้งเดียว</b></span></label>
    <label><input type="radio" name="rWeek" value="1" ${was?"checked":""}><span><b data-wd>ทุกสัปดาห์</b><small data-rate>สลิปออกใบเดียวตอนสิ้นเดือน</small></span></label>
    <div class="pay-week-more" hidden><label>เริ่มเดือน <select id="rWeekFrom"><option value="${now}">${name(now)} (เดือนนี้)</option><option value="${next}">${name(next)} (เดือนหน้า)</option></select></label>
      <div data-before><div class="field"><label for="rWeekUpto">เดือนนี้จ่ายเงินเดือนไปแล้วถึงวันไหน</label><select id="rWeekUpto"></select></div>
      <div class="field" data-paid hidden><label for="rWeekPaid">ยอดที่จ่ายไปแล้ว (บาท)</label><input id="rWeekPaid" type="number" min="0" step="0.01" inputmode="decimal"><div class="sub">แก้ให้ตรงกับยอดที่โอนจริง เดือนนี้จะหักยอดนี้ออก</div></div><p class="pay-week-next" data-next hidden></p></div></div></fieldset>`);
  const on=()=>box.querySelector("[name=rWeek]:checked").value==="1", more=box.querySelector(".pay-week-more"), from=box.querySelector("#rWeekFrom");
  const upto=box.querySelector("#rWeekUpto"), paidIn=box.querySelector("#rWeekPaid"), next1=box.querySelector("[data-next]"); let rate=0, weekday=1, show0=null;
  // The same calendar the server uses: each round counts up to a Sunday.
  const today=todayISO(), monthOf=iso=>iso.slice(0,7), start=()=>{ const f=(r.history||[]).map(v=>v.effectiveFrom||"").sort()[0]||""; return f>now+"-01"?f:now+"-01"; };
  const days=(a,b)=>a>b?0:Math.round((Date.parse(b)-Date.parse(a))/864e5)+1, worth=(a,b)=>Math.round(rate/30*days(a,b)*100)/100;
  const slots=()=>{ const out=[]; for(let d=now+"-01";monthOf(d)===now;d=prAdd(d,1)) if(new Date(d).getUTCDay()===0){ const pay=prAdd(d,(weekday+6)%7+1); if(monthOf(pay)===now) out.push({cover:d,pay}); } return out; };
  const options=()=>{ const keep=upto.value, a=start(), suns=[]; for(let d=a;d<=today&&monthOf(d)===now;d=prAdd(d,1)) if(new Date(d).getUTCDay()===0) suns.unshift(d);
    upto.innerHTML='<option value="">เลือก…</option><option value="0">ยังไม่ได้จ่ายเลย</option>'+suns.map(d=>`<option value="${d}">จ่ายแล้วถึง ${esc(prDay(d))}${rate>0?" · "+fmtBaht(worth(a,d)):""}</option>`).join("")+'<option value="x">อื่นๆ ใส่ยอดเอง</option>'; upto.value=keep; if(upto.selectedIndex<0) upto.value=""; };
  const hint=()=>{ const p=Number(paidIn.value||0), a=start(), due=slots().filter(x=>x.pay<=today).pop(), nx=slots().find(x=>x.pay>today);
    next1.hidden=!upto.value||!(rate>0)||paidIn.value===""; if(next1.hidden) return;
    const owed=due?Math.round((worth(a,due.cover)-p)*100)/100:0, then=nx?Math.round((worth(a,nx.cover)-Math.max(p,due?worth(a,due.cover):0))*100)/100:0;
    next1.innerHTML=(owed>0?`<b>โอนตอนนี้ประมาณ ${fmtBaht(owed)}</b> ถึง ${esc(prDay(due.cover))}<br>`:"")+(nx?`ครั้งต่อไป ${esc(prDay(nx.pay))} ประมาณ <b>${fmtBaht(Math.max(0,then))}</b> คิดถึง ${esc(prDay(nx.cover))}`:"ที่เหลือจ่ายตอนสิ้นเดือน")+"<br><small>ยังไม่รวม OT วันขาด และรายการหัก</small>"; };
  const pick=()=>{ const v=upto.value; box.querySelector("[data-paid]").hidden=!v||v==="0"; if(v==="0") paidIn.value="0"; else if(v&&v!=="x") paidIn.value=worth(start(),v); else paidIn.value=""; hint(); };
  const sync=()=>{ more.hidden=!on()||!!was; box.querySelector("[data-before]").hidden=from.value!==now; };
  upto.addEventListener("change",pick); paidIn.oninput=hint;
  box.querySelectorAll("input[type=radio],#rWeekFrom").forEach(x=>x.onchange=sync); sync(); options();
  api("admin_get_ot_policy").then(d=>{ weekday=Number(d.policy?.daily_pay_weekday??1); box.querySelector("[data-wd]").textContent="ทุกวัน"+["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"][weekday]; hint(); }).catch(()=>{});
  const paid=paidIn, thisMonth=()=>on()&&!was&&from.value===now;
  return { box, on, changed:()=>on()!==!!was,
    ready:root=>{ if(!thisMonth()||(paid.value!==""&&Number(paid.value)>=0)) return true; if(!upto.value) fieldBad("#rWeekUpto","เลือกว่าเดือนนี้จ่ายไปแล้วถึงวันไหน",root); else fieldBad("#rWeekPaid","ใส่ยอดที่จ่ายไปแล้วเดือนนี้",root); return false; },
    show:(basis,amount)=>{ if(amount!==rate||r.history!==show0){ rate=Number(amount)||0; show0=r.history; options(); pick(); } box.hidden=basis!=="monthly"||state.empById[r.employeeId]?.employmentType==="outsource"; box.querySelector("[data-rate]").textContent=(rate>0?"คิดวันละ "+fmtBaht(rate/30)+" (เงินเดือน ÷ 30) · ":"")+"สลิปออกใบเดียวตอนสิ้นเดือน"; },
    save:async function(root){ if(!this.ready(root)) return false;
      await api("admin_save_pay_schedule",on()?{employeeId:r.employeeId,weekly:true,fromMonth:from.value,...(thisMonth()?{paidBefore:Number(paid.value)}:{})}:{employeeId:r.employeeId,weekly:false}); clearApiReadCache(); _prDash=null; return true; } };
}
// Weekly pay for monthly staff, reachable from the pay round (owner 2026-12-25).
function payWeekDialog(rule,done){
  const week=payWeekChoice(rule), body=el(`<div><p class="ob-who"><b>${esc(empName(rule.employeeId))}</b> · เงินเดือน ${fmtBaht(rule.baseRate)}</p></div>`); body.append(week.box); week.show("monthly",Number(rule.baseRate||0));
  const cancel=el('<button class="btn sub">ยกเลิก</button>'), save=el('<button class="btn">บันทึก</button>'); cancel.onclick=closeModal;
  save.onclick=()=>withBtn(save,async()=>{ if(!week.changed()) return closeModal();
    try{ if(!await week.save(body)) return; closeModal(); toast(week.on()?"จ่ายทุกสัปดาห์แล้ว · ยอดแต่ละครั้งอยู่ที่หน้าสั่งจ่ายรายสัปดาห์ สลิปออกใบเดียวสิ้นเดือน":"เปลี่ยนเป็นจ่ายสิ้นเดือนครั้งเดียวแล้ว","good"); done?.(); }catch(err){ toast(err.message,"bad"); } });
  openModal("จ่ายเงินเดือนเมื่อไร",body,[cancel,save]);
}
const payWeekStaff=rules=>rules.filter(x=>x.hasRule&&x.payBasis==="monthly"&&String(x.status||"").toLowerCase()==="active"&&state.empById[x.employeeId]?.employmentType!=="outsource");
async function payWeekListDialog(done){
  let list; try{ clearApiReadCache(); await loadEmployees(); list=payWeekStaff((await api("admin_list_pay_rules")).rules||[]); }catch(err){ return toast(err.message,"bad"); }
  const body=el(`<div class="ft"><p class="hint">เลือกได้เป็นรายคน ระบบคิดยอดตามวันที่ผ่านไปในแต่ละสัปดาห์ และออกสลิปใบเดียวตอนสิ้นเดือน</p>${list.map((x,i)=>`<div class="ft-row pw-row"><span><b>${esc(x.name)}</b><small>เงินเดือน ${fmtBaht(x.baseRate)} · ${x.payWeeklyFrom?"จ่ายทุกสัปดาห์":"จ่ายสิ้นเดือนครั้งเดียว"}</small></span><button type="button" class="btn sub" data-pw="${i}">เปลี่ยน</button></div>`).join("")||'<div class="empty">ยังไม่มีพนักงานรายเดือน</div>'}</div>`);
  const close=el('<button class="btn sub">ปิด</button>'); close.onclick=closeModal;
  body.querySelectorAll("[data-pw]").forEach(b=>b.onclick=()=>payWeekDialog(list[b.dataset.pw],async()=>{ done?.(); await payWeekListDialog(done); }));
  openModal("รายเดือน จ่ายทุกสัปดาห์",body,[close]);
}
function payRuleDialog(r){
  if(!r){ toast("ไม่พบพนักงาน","bad"); return; }
  const body=el(`<div></div>`);
  body.append(el(`<div class="notice blue">ค่าจ้างของ <b>${esc(r.name)}</b> <span class="sub">(${esc(r.employeeId)})</span></div>`));
  body.append(field("รูปแบบค่าจ้าง",`<select id="rBasis"><option value="monthly">เงินเดือน (รายเดือน)</option><option value="daily">รายวัน</option><option value="hourly">รายชั่วโมง</option></select>`));
  const g=el(`<div class="grid2"></div>`);
  g.append(
    field("อัตราฐาน (บาท)",`<input id="rRate" type="number" min="0" step="0.01" placeholder="เช่น 15000">`),
    field("ชม.มาตรฐาน/วัน",`<input id="rHours" type="number" min="1" step="0.5" value="8">`),
    field("วันทำงาน/เดือน (ฐาน OT)",`<input id="rDays" type="number" min="1" max="31" step="1" value="30">`),
    field("ตัวคูณ OT",`<input id="rOtMul" type="number" min="1" step="0.1" value="1.5">`),
    field("ค่า OT ต่อชั่วโมง (บาท)",`<input id="rOtFixed" type="number" min="0" step="0.01" placeholder="ว่าง = คิดจากค่าจ้าง">`),
    field("วันพิเศษ (ทางเลือก)",`<input id="rPremDate" type="date">`),
    field("ตัวคูณวันพิเศษ",`<input id="rPremMul" type="number" min="1" step="0.1" value="1">`),
    field("หักอื่นๆ ต่องวด (บาท)",`<input id="rOther" type="number" min="0" step="1" value="0">`),
  );
  body.append(g);
  const week=payWeekChoice(r); body.append(week.box);
  body.append(field("ค่าจ้างนี้มีผลตั้งแต่",`<input id="rEff" type="date">`));
  const history=r.history||[];
  body.append(el('<div class="sub">เริ่มใช้อัตราใหม่ในวันที่เลือก เงินเดือนเต็มเดือนที่เปลี่ยนระหว่างเดือนจะเฉลี่ยตามวันปฏิทิน งวดที่ออกสลิปแล้วคงยอดเดิม</div>'));
  if(history.length){
    const list=el('<section class="notice blue" style="display:block;margin-top:10px"><b>ประวัติค่าจ้างและอัตราล่วงหน้า</b></section>');
    for(const v of history){
      const when=v.effectiveFrom?fmtDate(v.effectiveFrom):"อัตราเดิม";
      const unit={monthly:"เดือน",daily:"วัน",hourly:"ชั่วโมง"}[v.payBasis]||"";
      const row=el('<div style="display:flex;justify-content:space-between;gap:12px;padding-top:5px"></div>');
      row.append(when+(v.effectiveFrom>todayISO()?" · รอมีผล":""),el('<b>'+fmtBaht(v.baseRate)+' / '+unit+'</b>'));
      list.append(row);
    }
    body.append(list);
  }
  body.append(el(`<label class="check" style="margin-top:6px"><input type="checkbox" id="rOt" checked> เปิดใช้ OT</label>`));
  const otBox=el(`<div class="notice blue" id="rOtBox" style="margin-top:8px"></div>`); body.append(otBox);
  const ok=el(`<button class="btn ok">บันทึกค่าจ้าง</button>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const rateLabelEl=()=>body.querySelector("#rRate").closest(".field").querySelector("label");
  let min=100;
  const updOt=()=>{
    const basis=body.querySelector("#rBasis").value, rate=parseFloat(body.querySelector("#rRate").value)||0,
      hours=parseFloat(body.querySelector("#rHours").value)||8, days=parseFloat(body.querySelector("#rDays").value)||30,
      mul=parseFloat(body.querySelector("#rOtMul").value)||1.5, fixed=parseFloat(body.querySelector("#rOtFixed").value)||0;
    if(rateLabelEl()) rateLabelEl().textContent = basis==="monthly"?"เงินเดือน (บาท/เดือน)":basis==="daily"?"ค่าแรง (บาท/วัน)":"ค่าแรง (บาท/ชม.)";
    body.querySelector("#rDays").closest(".field").style.display = basis==="monthly"?"":"none";
    week.show(basis,rate);
    const baseHr = basis==="monthly"? rate/days/hours : basis==="daily"? rate/hours : rate;
    const legal=baseHr*1.5;
    otBox.innerHTML = fixed>0
      ? `ค่า OT วันปกติ <b>${fmtBaht(Math.max(min,fixed))}</b>/ชม. (${fixed<min?"ใช้ขั้นต่ำของร้าน":"กำหนดเอง"}) · วันหยุด ×2 = <b>${fmtBaht(Math.max(min,fixed*2/mul))}</b>/ชม.${Math.max(min,fixed)+0.005<legal?`<br><b style="color:#b42221">ต่ำกว่าขั้นต่ำตามกฎหมาย ${fmtBaht(legal)}/ชม.</b> <span class="sub">(1.5 เท่าของค่าจ้างต่อชั่วโมง ${fmtBaht(baseHr)})</span>`:""}`
      : `ค่าแรง/ชม. (ฐาน) ≈ <b>${fmtBaht(baseHr)}</b> · อัตรา OT/ชม. ≈ <b>${fmtBaht(Math.max(min,baseHr*mul))}</b>${baseHr>0&&baseHr*mul<min?` (คิดได้ ${fmtBaht(baseHr*mul)} จึงใช้ขั้นต่ำของร้าน)`:""}${basis==="monthly"?` <span class="sub">(${rate} ÷ ${days} ÷ ${hours})</span>`:""}`;
  };
  ["#rBasis","#rRate","#rHours","#rDays","#rOtMul","#rOtFixed"].forEach(s=>body.querySelector(s).oninput=updOt);
  void workRules().then(s=>{ min=otFloor(s); if(body.isConnected) updOt(); }).catch(()=>{});
  body.querySelector("#rBasis").onchange=()=>{ const rr=body.querySelector("#rRate"); if(rr.value){ rr.value=""; fieldBad("#rRate","เปลี่ยนรูปแบบค่าจ้างแล้ว กรอกยอดใหม่ตามรูปแบบนี้",body); } rr.focus(); updOt(); };
  body.querySelector("#rBasis").value = r.hasRule?r.payBasis:"monthly";
  if(r.hasRule){
    body.querySelector("#rRate").value=r.baseRate;
    body.querySelector("#rHours").value=r.standardHours;
    body.querySelector("#rDays").value=r.daysPerMonth||30;
    body.querySelector("#rOtMul").value=r.otMultiplier;
    body.querySelector("#rOtFixed").value=r.otHourlyRate||"";
    body.querySelector("#rPremDate").value=r.premiumDate||"";
    body.querySelector("#rPremMul").value=r.premiumMultiplier;
    body.querySelector("#rOther").value=r.otherDeduction||0;
    body.querySelector("#rOt").checked=r.otEnabled;
  }
  const firstRate=!r.hasRule&&!history.length;
  body.querySelector("#rEff").value=firstRate?todayISO().slice(0,8)+"01":todayISO();
  if(firstRate){
    const warn=el('<div class="notice" id="rEffFirst" style="margin-top:8px">ค่าจ้างแรกของพนักงานคนนี้ · วันที่ทำงานก่อนวันที่มีผลจะ<b>ไม่ได้รับค่าจ้าง</b> ตั้งเป็นวันเริ่มงานจริง</div>');
    body.querySelector("#rEff").closest(".field").after(warn);
  }
  updOt();
  // Changing only how the salary is sent must not add a new pay rate.
  const typed=()=>JSON.stringify([...body.querySelectorAll("input,select")].filter(x=>!x.closest(".pay-week")).map(x=>x.type==="checkbox"?x.checked:x.value)), opened=typed();
  ok.onclick=()=>withBtn(ok, async ()=>{
    if(r.hasRule&&week.changed()&&typed()===opened){
      try{ if(!await week.save(body)) return; closeModal(); toast("บันทึกวิธีจ่ายเงินของ "+r.name+" แล้ว","good"); if(state.page==="payrules") await renderPayrules(); }catch(err){ toast(err.message,"bad"); }
      return;
    }
    const baseRate=parseFloat(body.querySelector("#rRate").value);
    if(!(baseRate>0)||!body.querySelector("#rRate").validity.valid){ fieldBad("#rRate","กรอกค่าจ้างมากกว่า 0 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง",body); return; }
    { const warn=rateLooksWrong(body.querySelector("#rBasis").value,baseRate); if(warn&&!confirm(warn)) return; }
    const effectiveFrom=body.querySelector("#rEff").value;
    if(!effectiveFrom){ fieldBad("#rEff","เลือกวันที่ค่าจ้างนี้มีผล",body); return; }
    const same=history.find(v=>v.effectiveFrom===effectiveFrom);
    if(same && !confirm("มีอัตรา "+fmtBaht(same.baseRate)+" เริ่มวันที่ "+fmtDate(effectiveFrom)+" อยู่แล้ว ต้องการแทนที่รายการนี้หรือไม่?")) return;
    try{
      await api("admin_upsert_pay_rule",{
        employeeId:r.employeeId, payBasis:body.querySelector("#rBasis").value, baseRate,
        standardHours:parseFloat(body.querySelector("#rHours").value)||8,
        otEnabled:body.querySelector("#rOt").checked, otMultiplier:parseFloat(body.querySelector("#rOtMul").value)||1.5,
        otHourlyRate:parseFloat(body.querySelector("#rOtFixed").value)||null,
        premiumDate:body.querySelector("#rPremDate").value||"", premiumMultiplier:parseFloat(body.querySelector("#rPremMul").value)||1,
        otherDeduction:parseFloat(body.querySelector("#rOther").value)||0,
        daysPerMonth:parseFloat(body.querySelector("#rDays").value)||30,
        effectiveFrom,
        updatedBy:state.reviewer||"Admin",
      });
      if(week.changed()&&body.querySelector("#rBasis").value==="monthly"&&!await week.save(body)) return;
      closeModal(); toast("บันทึกค่าจ้างของ "+r.name+" แล้ว · "+fmtBaht(baseRate)+" มีผล "+fmtDate(effectiveFrom),"good"); if(state.page==="payrules") await renderPayrules();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("แก้ไขเงินเดือนและค่าจ้าง", body, [cancel, ok]);
}

/* =================================================================
   INVOICES
   ================================================================= */
/* ======================= หน้าเจ้าของธุรกิจ (owner) ======================= */
const ownerState={emp:"",filter:"",attRange:"current",attStart:"",attEnd:"",pmMonth:null,pmSel:null,pmLoaded:false};
const FREQ_LABEL={monthly:"รายเดือน",semimonthly:"เดือนละ 2 ครั้ง",weekly:"รายสัปดาห์"};
const DOW_SHORT=["อา","จ","อ","พ","พฤ","ศ","ส"];
const payDayLabel=(v)=>String(v)==="end"?"สิ้นเดือน":("วันที่ "+v);
// Re-rendering a section replaces its scroll containers; remember every
// scrolled box (by class + order) and the page scroll, then put them back.
async function keepScroll(root,fn){
  const main=$("#mainContent"), y=window.scrollY, top=main?main.scrollTop:0;
  const key=el=>el.tagName+"."+String(el.className||"").trim().split(/\s+/).sort().join(".");
  const all=()=>root?[...root.querySelectorAll("*")]:[];
  const saved=all().filter(el=>el.scrollTop>0||el.scrollLeft>0).map(el=>{ const k=key(el); return {k,i:all().filter(x=>key(x)===k).indexOf(el),t:el.scrollTop,l:el.scrollLeft}; });
  try{ return await fn(); }
  finally{
    const restore=(innerOnly)=>{ if(!innerOnly){ window.scrollTo(0,y); if(main) main.scrollTop=top; } const now=all(); for(const v of saved){ const el=now.filter(x=>key(x)===v.k)[v.i]; if(el&&(!innerOnly||el.scrollTop===0)){ el.scrollTop=v.t; el.scrollLeft=v.l; } } };
    restore(); requestAnimationFrame(()=>restore()); setTimeout(()=>restore(),150);
    // Sections that finish loading later (bonus table, OT panel) get their
    // inner scroll back when they appear; stop as soon as the user scrolls.
    if(saved.length&&root&&window.MutationObserver){ let stop=false; const quit=()=>{ stop=true; mo.disconnect(); };
      const mo=new MutationObserver(()=>{ if(!stop) restore(true); }); mo.observe(root,{childList:true,subtree:true});
      ["wheel","touchstart","keydown"].forEach(ev=>window.addEventListener(ev,quit,{once:true,passive:true})); setTimeout(quit,3000); }
  }
}
async function refreshOwnerTimesheetInPlace(){
  // Keep the operator on the same employee/month surface after an edit: no
  // "กำลังโหลด…" wipe, same scroll positions, only the data is redrawn.
  if(pmDirty())return;
  const matrix=$("#pmMatrix"), detail=$("#pmDetail");
  matrix?.setAttribute("aria-busy","true"); detail?.setAttribute("aria-busy","true");
  const wasSilent=silentRefresh; silentRefresh=true;
  try{ await keepScroll($("#page-owner"),()=>loadPersonMonth()); }
  finally{ silentRefresh=wasSilent; matrix?.removeAttribute("aria-busy"); detail?.removeAttribute("aria-busy"); }
}
// Compute the next payday Date from pay settings (monthly / เดือนละ 2 ครั้ง /
// รายสัปดาห์). Used by the dashboard payday reminder. Pure date math, no I/O.
async function renderOwner(){
  const node=$("#page-owner"); skeleton(node);
  setRouteShell(node,"owner");
  try{
    // Attendance must remain usable even while a payroll calculation is slow.
    // Do not make this operational page wait for admin_owner_overview.
    const settingsResponse=await api("admin_get_settings");
    const data={settings:settingsResponse.settings||{},period:{},lines:[],incompleteDays:[],totalNet:0,totalGross:0,totalAdvance:0,totalSso:0,totalOther:0,paidCount:0,activeEmployees:0,nextPayday:"",advancesPending:{},advancesApprovedUnpaid:{},advancesPaidUnsettled:{}};
    const s=data.settings, p=data.period;
    const freqLabel=FREQ_LABEL[s.pay_frequency]||s.pay_frequency;
    const wdLabel=(s.workdays||"").split(",").filter(x=>x!=="").map(d=>DOW_SHORT[+d]).join(" ")||"—";
    const paydayText=s.pay_frequency==="semimonthly"?(payDayLabel(s.pay_day_2)+" และ "+payDayLabel(s.pay_day_1)):(s.pay_frequency==="weekly"?"ทุกวันศุกร์":payDayLabel(s.pay_day_1));
    node.innerHTML=`
      <div class="directory-page-head bvn-page-head timesheet-page-head"><div><div class="route-eyebrow">เวลาทำงาน</div><h2>ตรวจเวลา</h2><p>ตรวจทั้งเดือน เลือกพนักงาน และแก้ไขเวลาได้จากหน้าเดียว</p></div>
        <div class="time-month-nav" id="pmNav"><button class="btn sub sm" id="pmPrev" aria-label="เดือนก่อน" title="เดือนก่อน">‹</button><b id="pmLabel" style="min-width:120px;text-align:center">—</b><button class="btn sub sm" id="pmNext" aria-label="เดือนถัดไป" title="เดือนถัดไป">›</button></div>
      </div>

      ${_payrollReturnBanner&&_payrollLastRange?`<div class="payroll-return-bar" role="status"><span>กำลังตรวจเวลาสำหรับงวด <b>${fmtDate(_payrollLastRange.start)} – ${fmtDate(_payrollLastRange.end)}</b> · ตรวจเสร็จแล้วกลับไปออกเอกสาร</span><button type="button" class="btn sm" id="payrollReturnBtn">← ${_reviewReturn==="rounds"?"กลับไปรอบจ่าย":"กลับไปงวดเงินเดือน"}</button></div>`:""}
      <div class="ts-exception-view">
        <div class="ts-exception-note ts-operator-brief"><span id="pmShiftNote"></span><span>แก้วันที่มีปัญหาก่อนออกสลิป</span></div>
        <div class="ts-exception-layout ts-detail-layout">
          <label class="pm-jump">ดูเวลาของ<select id="pmJump" aria-label="เลือกพนักงาน"></select></label><section class="panel ts-detail-main"><div id="pmDetail" class="pm-detail"><div class="empty">กำลังโหลดรายละเอียดพนักงาน…</div></div></section>
          <aside class="panel ts-status-rail"><div class="head"><div><b>สถานะพนักงาน</b><span class="sub">เลือกคนเพื่อดูและแก้ไขเวลา</span></div><span id="pmRosterCount" class="badge">—</span></div><div class="body flush"><div class="pm-type-filter" role="group" aria-label="กรองตามประเภทพนักงาน"><button type="button" data-pm-type="all">ทั้งหมด</button><button type="button" data-pm-type="daily">รายวัน</button><button type="button" data-pm-type="monthly">รายเดือน</button><button type="button" data-pm-type="outsource">ผู้รับเหมา</button></div><input type="search" id="pmSearch" placeholder="ค้นหาชื่อหรือรหัสพนักงาน" aria-label="ค้นหาชื่อหรือรหัสพนักงาน"><div id="pmMatrix" class="pm-exception-host"><div class="empty">กำลังโหลด…</div></div></div></aside>
        </div>
      </div>

      `;
    // Timesheet is a single monthly review surface. A selected employee opens
    // daily details inline, so there is no duplicate attendance ledger below.
    if(!ownerState.pmMonth) ownerState.pmMonth=new Date();
    const backToPayroll=node.querySelector("#payrollReturnBtn"); if(backToPayroll) backToPayroll.onclick=()=>go(_reviewReturn);
    $("#pmPrev").onclick=()=>shiftPersonMonth(-1);
    $("#pmNext").onclick=()=>shiftPersonMonth(1);
    loadPersonMonth();
  }catch(err){ errorBox(node, err, renderOwner); }
}

// Record approved leave for a missed day (owner 2026-12-21).
function addLeaveDialog(pre, refresh){
  const body=el(`<div><div class="notice blue"><b>${esc(pre.name||empName(pre.employeeId))} (${esc(pre.employeeId)})</b> · บันทึกเป็นวันลาที่อนุมัติแล้ว วันนี้จะไม่ถูกนับเป็นขาดงาน</div>
    <div class="grid2"><div class="field"><label>ประเภท</label><select id="lvType"><option>ลาป่วย</option><option>ลากิจ</option></select></div>
    <div class="field"><label>ถึงวันที่</label><input id="lvEnd" type="date" value="${esc(pre.date)}" min="${esc(pre.date)}"></div></div>
    <div class="field"><label>เหตุผล (ไม่บังคับ)</label><input id="lvReason" maxlength="300" placeholder="เช่น แจ้งทางโทรศัพท์"></div>
    <p class="sub">เริ่มวันที่ ${fmtDate(pre.date)} · ระบบนับสิทธิลาตามโควตาเหมือนใบลาปกติ</p></div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">บันทึกวันลา</button>`);
  ok.onclick=()=>withBtn(ok,async()=>{ try{ await api("admin_add_leave",{employeeId:pre.employeeId,startDate:pre.date,endDate:$("#lvEnd",body).value||pre.date,leaveType:$("#lvType",body).value,reason:$("#lvReason",body).value}); clearApiReadCache(); closeModal(); toast("บันทึกวันลาแล้ว","good"); if(typeof refresh==="function") refresh(); }catch(err){ toast(err.message,"bad"); } });
  openModal("บันทึกเป็นวันลา",body,[cancel,ok]);
}
function openAttendanceRecordDialog(day, refresh, back){
  if(!day) return;
  const today=todayISO(), isToday=day.date===today;
  const status=day.status==="complete"?"เวลาครบ":day.checkIn?"รอเช็กเอาต์":"ไม่มีเวลาเข้า";
  const body=el(`<div><section class="employee-review-summary"><div class="employee-review-identity"><div class="profile-line"><div class="pm-av">${esc((day.name||day.employeeId||"?").trim().slice(0,2))}</div><div><h4>${esc(day.name||empName(day.employeeId)||day.employeeId)}</h4><p>${esc(day.employeeId||"")} · ${fmtDate(day.date)}</p></div></div></div><div class="employee-review-history"><h4>สถานะใบลงเวลา</h4><div><span>${esc(status)}</span><b>${day.status==="complete"?"ครบ":"ต้องตรวจ"}</b></div></div></section><section class="employee-review-calendar"><div class="employee-review-today"><div><span>เวลาเข้า</span><b>${esc(day.checkIn||"—")}</b></div><div><span>เวลาออก</span><b>${esc(day.checkOut||"—")}</b></div><div><span>ชั่วโมงทำงาน (หักพักแล้ว)</span><b>${day.workedMinutes?fmtHours(day.workedMinutes):"—"}</b></div><div><span>แหล่งข้อมูล</span><b>บันทึกเวลา</b></div></div><div class="notice blue" style="margin-top:12px"><div><b>การแก้ไขต้องทำจากรายการที่จำเป็นเท่านั้น</b><br><span class="sub">ระบบจะไม่แก้ยอดเงินเดือนย้อนหลังจนกว่าจะคำนวณเงินเดือนงวดนั้นใหม่</span></div></div></section></div>`);
  const empId=day.employeeId, name=day.name||empName(day.employeeId)||day.employeeId, curIn=day.checkIn||"", curOut=day.checkOut||"";
  const refreshAfter=()=>{ if(typeof refresh==="function") refresh(); if(state.page==="dashboard") void renderDashboard(); };
  const close=el(`<button class="btn sub">${back?"กลับ":"ปิด"}</button>`); close.onclick=back||closeModal;
  if(hasBackendCapability("attendanceEdit")){
    const editor=el(`<section class="att-edit" style="margin-top:4px">
      <div style="display:flex;align-items:center;gap:10px;margin:10px 0"><label style="width:72px;font-size:14px;color:var(--muted)">เวลาเข้า</label><input id="edIn" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(curIn)}" style="width:150px;flex:none"><button type="button" class="btn danger sm" data-clr="check_in"${curIn?"":" disabled"}>ลบ</button></div>
      <div style="display:flex;align-items:center;gap:10px;margin:10px 0"><label style="width:72px;font-size:14px;color:var(--muted)">เวลาออก</label><input id="edOut" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(curOut)}" style="width:150px;flex:none"><button type="button" class="btn danger sm" data-clr="check_out"${curOut?"":" disabled"}>ลบ</button></div>
      <div class="notice blue" style="margin-top:6px">แก้ไข/ลบเวลาจะบันทึกโดย ${esc(state.reviewer||"Admin")} และเก็บประวัติเดิมไว้เพื่อตรวจสอบย้อนหลัง (ไม่ลบจริงจากฐานข้อมูล)</div></section>`);
    body.appendChild(editor);
    editor.querySelectorAll("[data-clr]").forEach(btn=>btn.onclick=async()=>{
      const field=btn.dataset.clr, lbl=field==="check_in"?"เวลาเข้า":"เวลาออก";
      if(!await confirmDialog("ลบ"+lbl, `ลบ${lbl}ของ <b>${esc(name)}</b> วันที่ <b>${fmtDate(day.date)}</b>?<br><span class="sub">ประวัติเดิมยังเก็บไว้ให้ตรวจย้อนหลัง</span>`, {danger:true,okText:"ลบ"})) return;
      await withBtn(btn,async()=>{ try{ const d=await api("admin_set_attendance_time",{employeeId:empId,date:day.date,eventType:field,expectedTime:field==="check_in"?curIn:curOut,time:""}); toast(d.message||"ลบแล้ว","good"); closeModal(); refreshAfter(); }catch(e){ toast(e.message,"bad"); } });
    });
    const save=el(`<button class="btn">บันทึกการแก้ไข</button>`);
    save.onclick=()=>withBtn(save,async()=>{
      const nIn=editor.querySelector("#edIn").value||"", nOut=editor.querySelector("#edOut").value||"";
      const jobs=[]; if(nIn!==curIn) jobs.push(["check_in",nIn]); if(nOut!==curOut) jobs.push(["check_out",nOut]);
      if(!jobs.length){ toast("ไม่มีการเปลี่ยนแปลง","bad"); return; }
      if(nIn&&nOut&&pmHM(nOut)<=pmHM(nIn)){ toast("เวลาออกต้องหลังเวลาเข้า","bad"); return; }
      try{ for(const [field,time] of jobs){ await api("admin_set_attendance_time",{employeeId:empId,date:day.date,eventType:field,expectedTime:field==="check_in"?curIn:curOut,time}); } toast("บันทึกการแก้ไขเวลาแล้ว","good"); closeModal(); refreshAfter(); }catch(e){ toast(e.message,"bad"); }
    });
    const asLeave=el(`<button class="btn sub">บันทึกเป็นวันลา</button>`); asLeave.onclick=()=>addLeaveDialog({employeeId:empId,name,date:day.date},refreshAfter);
    openModal("แก้ไขเวลา · "+fmtDate(day.date),body,[close,...(!curIn&&!curOut&&day.date<=today?[asLeave]:[]),save]); return;
  }
  const actions=[close];
  if(isToday&&!curIn){ const checkIn=el(`<button class="btn ok">ลงเวลาเข้า</button>`); checkIn.onclick=()=>adminClock("check_in",empId,()=>{closeModal(); refreshAfter();},checkIn); actions.push(checkIn); }
  else if(isToday&&!curOut){ const checkOut=el(`<button class="btn danger">ลงเวลาออก</button>`); checkOut.onclick=()=>adminClock("check_out",empId,()=>{closeModal(); refreshAfter();},checkOut); actions.push(checkOut); }
  openModal("รายละเอียดใบลงเวลา",body,actions);
}

async function adminClock(eventType, empId, after, btn){
  const target=empId||ownerState.emp;
  if(!target){ toast("เลือกพนักงานก่อน (ต้องไม่ใช่ 'ทุกคน')","bad"); return; }
  const emp=(state.employees||[]).find(e=>e.id===target);
  const label=eventType==="check_in"?"ลงเวลาเข้า":"ลงเวลาออก";
  if(!await confirmDialog(label, `${label}ให้ <b>${esc(emp?emp.name:target)}</b> (${esc(target)}) ณ เวลาปัจจุบัน?`, {okText:label})) return;
  await withBtn(btn, async()=>{
    try{ const d=await api("admin_record_attendance",{employeeId:target, eventType, reviewer:state.reviewer||"Admin"});
      toast(d.message||"บันทึกแล้ว","good"); if(typeof after==="function") after(); else if(state.page==="owner") void refreshOwnerTimesheetInPlace(); else renderOwner();
    }catch(err){ toast(err.message,"bad"); }
  });
}

/* ============ Per-employee monthly view (รายคน) ============
   Built from two deployed endpoints: admin_attendance_days (per-day in/out/hours)
   and admin_preview_payroll (authoritative per-employee totals + pay). Pay numbers
   are the same "ประมาณการ" the payroll page shows (locked only at period close).
   Per-day ฿ is the employee's effective daily rate = baseGross / workDays. */
const PM_TH_MON=["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
const pmPayBasis={}; let pmPayBasisLoaded=false;
// Settings as they apply to one person on one day: own working hours when the
// person has them (key "shift:<id>", dated entries), the shop's otherwise.
function empShift(s,id,date){
  let hit=null; s=s||{};
  try{ for(const x of JSON.parse(s["shift:"+id]||"[]")) if(x.from<=date) hit=x; }catch(_){ hit=null; }
  return hit?.start&&hit?.end?{...s,shift_start:hit.start,shift_end:hit.end}:s;
}
const empLateMin=(s,id,date)=>{ const x=empShift(s,id,date); return pmHM(x.shift_start||"09:00")+Number(x.shift_grace_min||5); };
function pmHM(s){ const p=String(s||"").split(":"); return (+p[0]||0)*60+(+p[1]||0); }
function pmRange(){ const d=ownerState.pmMonth||new Date(); const y=d.getFullYear(),m=d.getMonth();
  const first=new Date(y,m,1), last=new Date(y,m+1,0);
  const iso=x=>`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,"0")}-${String(x.getDate()).padStart(2,"0")}`;
  return {y,m,first,last,lastD:last.getDate(),start:iso(first),end:iso(last)}; }
function pmDisplayRange(){
  const month=pmRange(),range=timesheetPayrollRange();
  const custom=month.start!==range.start||month.end!==range.end;
  const label=custom?fmtDate(range.start)+" – "+fmtDate(range.end):PM_TH_MON[month.m]+" "+(month.y+543);
  return {...range,custom,label};
}
function pmLeaveDates(requests,start,end){
  const result=new Set();
  for(const r of requests){
    if(r.status!=="approved"||!r.startDate)continue;
    const first=r.startDate>start?r.startDate:start;
    const last=(r.endDate||r.startDate)<end?(r.endDate||r.startDate):end;
    for(let t=Date.parse(first);t<=Date.parse(last);t+=86400000){
      result.add(r.employeeId+":"+new Date(t).toISOString().slice(0,10));
    }
  }
  return result;
}
function shiftPersonMonth(delta){
  if(!pmLeave())return;
  const r=pmDisplayRange();
  const d=new Date((delta>0?r.end:r.start)+"T00:00:00");
  ownerState.pmMonth=new Date(d.getFullYear(),d.getMonth()+delta,1);
  _payrollReturnBanner=false;
  $("#payrollReturnBtn")?.closest(".payroll-return-bar")?.remove();
  loadPersonMonth();
}

let pmModel=[];
// Review markers are local workflow hints, never payroll approvals.
function reviewStamp(m,r){
  const key=["ppp-review-v1",state.reviewer,r.start,r.end,m.e.id].join(":");
  const data=JSON.stringify([m.cells.map(c=>[c.iso,c.base,c.d?.checkIn,c.d?.checkOut,c.plan,c.otLabel]),m.pl.netPay,m.pl.advanceDeduction,m.pl.advanceOwed,m.pl.otMinutes,m.pl.attendanceBonus,m.pl.absenceDeduction]);
  let sig=0;
  for(const ch of data) sig=(Math.imul(sig,31)+ch.charCodeAt(0))|0;
  return {key,value:String(sig)};
}
function sheetReviewed(m,r){return !!(m.pl.lockedId||m.pl.reviewedAt);}
async function saveSheetReview(line,r,undo=false){
  if(!line.reviewToken)throw Error("โหลดงวดใหม่ก่อนตรวจ");
  const result=await api("admin_review_sheet",{employeeId:line.employeeId,startDate:r.start,endDate:r.end,token:line.reviewToken,undo});
  clearApiReadCache();
  toast(undo?"ยกเลิกสถานะแล้ว":"ตรวจและบันทึกแล้ว","good");
  return result;
}
function skipReason(skip){
  if(!skip)return "";
  const reason=prompt("เลื่อนหักไปงวดถัดไป · ระบุเหตุผล")?.trim();
  if(!reason)throw Error("ยังไม่ได้เลื่อนงวด");
  return reason;
}
function cancelReason(){
  const reason=prompt("ระบุเหตุผลยกเลิก OT ที่อนุมัติแล้ว")?.trim();
  if(!reason)throw Error("ยังไม่ได้ยกเลิก OT");
  return reason;
}
function stillAtWork(day,settings,request){
  if(!day||day.date!==todayISO()||!day.checkIn||day.checkOut) return false;
  const now=new Date(Date.now()+7*36e5), mins=now.getUTCHours()*60+now.getUTCMinutes();
  const ot=request&&request.status!=="rejected"?Number(request.requestedMinutes||0):0;
  return mins<pmHM(empShift(settings,day.employeeId,day.date).shift_end||"17:00")+ot;
}
function reviewOvertime(day,settings,request){
  if(!day?.checkIn||!day.checkOut||day.status!=="complete")return {label:"—",check:false};
  const extra=Math.max(0,pmHM(day.checkOut)-pmHM(empShift(settings,day.employeeId,day.date).shift_end||"17:00"));
  const mins=otRoundMin(extra,settings.ot_rounding||"hour");
  if(request?.status==="rejected")return {label:"ไม่อนุมัติ",check:false};
  if(request?.status==="approved")return {label:"อนุมัติ "+fmtHours(request.requestedMinutes),check:false};
  if(request?.status==="pending")return {label:"รออนุมัติ "+fmtHours(request.requestedMinutes),check:true};
  return {label:mins?"เกินกะ "+fmtHours(extra):extra>=15?"ต่ำกว่าเกณฑ์":"—",check:mins>0};
}
function reviewRequests(requests){
  const byDay=new Map();
  for(const r of requests){
    if(r.requestType!=="overtime")continue;
    const key=r.employeeId+"|"+r.workDate;
    if(!byDay.has(key)||byDay.get(key).status==="rejected")byDay.set(key,r);
  }
  return byDay;
}
// OT is decided in the day's own row (owner 2026-12-24). An approval counts
// whole hours by the shop rule, exactly as payroll does.
// The most OT the clock times support: past the finishing time on a working day,
// the whole stay on a day off. The server refuses anything above this.
function otLimit(m,c){
  if(!c.d?.checkIn||!c.d.checkOut) return 0;
  const from=c.dayOff?0:pmHM(empShift(m.settings||{},m.e.id,c.iso).shift_end||"17:00");
  return Math.max(0,pmHM(c.d.checkOut)-Math.max(pmHM(c.d.checkIn),from));
}
// One dated rate only: moving its start earlier keeps the same pay.
function payFixable(m){ const h=m.rule?.history||[]; /* same pay in every version: starting it earlier cannot pick a wrong rate */ return !!m.rule?.hasRule&&h.length>0&&h.every(v=>v.payBasis===m.rule.payBasis&&Number(v.baseRate)===Number(m.rule.baseRate))&&allowedPages().includes("payrules"); }
function otGive(m,x){
  const c=m.cells.find(d=>d.iso===x.workDate); if(!c||c.noPay&&!payFixable(m)) return 0;
  const used=c.otReqs.filter(q=>q.status==="approved").reduce((n,q)=>n+Number(q.requestedMinutes||0),0);
  return otRoundMin(Math.min(Number(x.requestedMinutes)||0,otLimit(m,c)-used),m.settings?.ot_rounding||"hour");
}
function otCellHtml(m,c,canEdit){
  const mode=m.settings?.ot_rounding||"hour", out=c.d?.checkOut||"", live=!m.pl.lockedId, menu=canEditRecords()&&live;
  const list=c.otReqs||[], shown=list.some(x=>x.status!=="rejected")?list.filter(x=>x.status!=="rejected"):list.slice(0,1);
  const plan=c.plan>0?` <small>×${c.plan}</small>`:"";
  const refused=shown.length&&shown[0].status==="rejected";
  if(!shown.length||refused){
    const v=reviewOvertime(c.d,m.settings||{},null), extra=v.check?otRoundMin(pmHM(out)-pmHM(empShift(m.settings||{},m.e.id,c.iso).shift_end||"17:00"),mode):0;
    if(refused) return `<span class="ot-in"><span class="ot-done no">ไม่อนุมัติ${plan}</span>${live&&canEdit&&extra&&(!c.noPay||payFixable(m))?`<button type="button" class="btn sub sm" data-ot-add="${extra}">เปลี่ยนเป็นให้ ${fmtHours(extra)}</button>`:""}</span>`;
    return m.otLoaded&&live&&canEdit&&extra&&(!c.noPay||payFixable(m))?`<span class="ot-in"><span>${esc(v.label)}${plan}</span><button type="button" class="btn ok sm" data-ot-add="${extra}">ให้ ${fmtHours(extra)}</button></span>`:esc(c.otLabel)+plan;
  }
  return shown.map(x=>{ const more=menu?`<button type="button" class="row-menu-btn" data-ot-more="${esc(x.requestId)}" aria-label="แก้ไขหรือลบ OT วันที่ ${c.dn}">⋯</button>`:"";
    if(x.status!=="pending") return `<span class="ot-in"><span class="ot-done ${x.status==="approved"?"yes":"no"}">${x.status==="approved"?"อนุมัติแล้ว "+fmtHours(x.requestedMinutes):"ไม่อนุมัติ"}${plan}</span>${more}</span>`;
    const give=otGive(m,x), real=otLimit(m,c);
    const note=c.noPay&&!give&&real>=60?'<div class="ot-warn">ค่าจ้างยังไม่เริ่มในวันนี้ · แก้วันเริ่มค่าจ้างด้านบนก่อน</div>':!c.d?.checkIn||!out?'<div class="ot-warn">ใส่เวลาเข้า–ออกก่อนจึงอนุมัติได้</div>':give>=x.requestedMinutes?"":`<div class="ot-warn">${c.dayOff?"อยู่จริง":"เลยเวลาเลิกงานจริง"} ${real<60?real+" นาที":fmtHours(real)}${give?"":" · ให้ OT ไม่ได้"}</div>`;
    return `<span class="ot-in"><span title="${esc(x.reason||"")}">ขอ <b>${fmtHours(x.requestedMinutes)}</b>${plan}</span>${live?`${give?`<button type="button" class="btn ok sm" data-ot-yes="${esc(x.requestId)}">อนุมัติ${give!==x.requestedMinutes?" "+fmtHours(give):""}</button>`:""}<button type="button" class="btn sub sm ot-no" data-ot-no="${esc(x.requestId)}">ไม่อนุมัติ</button>`:""}${more}</span>${note}`;
  }).join("");
}
async function otDecide(x,yes,give){
  const cut=yes&&give!==x.requestedMinutes;
  if(yes&&!give) throw new Error("เวลาไม่ถึงเกณฑ์ขั้นต่ำ");
  if(cut) await api("admin_update_time_request",{requestId:x.requestId,workDate:x.workDate,minutes:give,reason:x.reason});
  await api("admin_review_time_request",{requestId:x.requestId,decision:yes?"approved":"rejected",reviewer:state.reviewer||"Admin",reviewerNote:cut?`ปัดเหลือ ${give} นาที`:yes?"":"ไม่ให้ OT"});
}
function pmBindOt(host,m){
  const all=m.cells.flatMap(c=>c.otReqs||[]), find=id=>all.find(x=>x.requestId===id);
  const run=async(b,work,msg,days=[])=>{
    if(pmDirty()) return toast("บันทึกเวลาที่แก้ไว้ก่อน","bad");
    // Pay not started on that day yet: settle the start date first, then go on.
    if(m.cells.some(c=>c.noPay&&days.includes(c.iso))&&!await startPayEarlier(m)) return;
    const cell=b.closest("td,.pm-ot-pending"), group=[...cell.querySelectorAll("button")];
    group.forEach(x=>x.disabled=true);
    return withBtn(b,async()=>{ let ok=false;
      try{ await work(); ok=true; toast(msg,"good"); }catch(err){ toast(err.message,"bad"); }
      clearApiReadCache(); try{ refreshApprovalBadge(); }catch(_){}
      await refreshOwnerTimesheetInPlace();
      if(!ok) group.forEach(x=>x.disabled=false);
    });
  };
  host.querySelectorAll("[data-ot-yes]").forEach(b=>b.onclick=()=>{ const x=find(b.dataset.otYes); return run(b,()=>otDecide(x,true,otGive(m,x)),"อนุมัติ OT "+fmtDate(x.workDate)+" แล้ว",[x.workDate]); });
  host.querySelectorAll("[data-ot-no]").forEach(b=>b.onclick=()=>{ const x=find(b.dataset.otNo); return run(b,()=>otDecide(x,false),"ไม่อนุมัติ OT "+fmtDate(x.workDate)); });
  host.querySelectorAll("[data-ot-add]").forEach(b=>b.onclick=()=>{ const iso=b.closest("[data-iso]").dataset.iso, give=+b.dataset.otAdd;
    return run(b,async()=>{ await api("admin_add_overtime",{employeeId:m.e.id,workDate:iso,requestedMinutes:give,reason:"เกินกะ · ผู้ดูแลให้ OT",reviewer:state.reviewer||"Admin"});
      const q=(await pendingOtFor(m.e.id,iso,iso))[0]; if(q) await otDecide(q,true,give); },"ให้ OT "+fmtDate(iso)+" แล้ว",[iso]); });
  host.querySelectorAll("[data-ot-more]").forEach(b=>b.onclick=()=>{ const q=b.getBoundingClientRect(); openRowMenu(q.left,q.bottom+4,recordMenu("ot",b.dataset.otMore,()=>softReload())); });
  const pending=m.pl.lockedId?[]:all.filter(x=>x.status==="pending"), can=pending.filter(x=>otGive(m,x)>0);
  if(!pending.length) return;
  const table=pmDetailView==="table";
  const bar=el(`<div class="notice pm-ot-pending" role="status"><span><b>OT รออนุมัติ ${fmtInt(pending.length)} วัน</b> · ${table?"กดในแถวของวันนั้นได้เลย":"กดอนุมัติได้ในใบลงเวลา"}${table?`<span class="ot-days">${pending.map(x=>`<button type="button" data-ot-day="${x.workDate}">${fmtDate(x.workDate)}</button>`).join("")}</span>`:""}</span>${!table?'<button class="btn sm" type="button">เปิดใบลงเวลา</button>':can.length>1?`<button class="btn sm" type="button">อนุมัติทั้ง ${fmtInt(can.length)} วัน</button>`:""}</div>`);
  bar.querySelectorAll("[data-ot-day]").forEach(d=>d.onclick=()=>{ const row=host.querySelector(`.pm-ts-row[data-iso="${d.dataset.otDay}"]`); if(!row) return;
    host.querySelectorAll(".pm-ts-row.is-open").forEach(x=>x.classList.remove("is-open")); row.classList.add("is-open"); row.scrollIntoView({block:"center",behavior:"smooth"}); });
  const b=bar.querySelector(".btn");
  if(b) b.onclick=()=>table?run(b,async()=>{ for(const x of can) await otDecide(x,true,otGive(m,x)); },`อนุมัติ OT ${fmtInt(can.length)} วันแล้ว`,can.map(x=>x.workDate)):pmShowOt(m.e.id);
  host.querySelector(".pm-detail-head")?.after(bar);
}
// Clock times before the first pay date earn nothing and block the round. Say so
// in baht terms and offer the fix here (customer case PPP-0002, 2026-12-24).
function payGap(m){ return m.pl.lockedId||!m.rule?.history?.length?[]:m.cells.filter(c=>c.noPay&&c.d); }
function payGapHtml(m){
  const gap=payGap(m); if(!gap.length) return "";
  const first=m.rule.history.map(v=>v.effectiveFrom||"").sort()[0];
  return `<div class="notice amber pay-gap" role="alert"><span><b>มาทำงาน ${fmtInt(gap.length)} วันที่ยังไม่ได้คิดเงิน</b><br>ลงเวลาตั้งแต่ ${fmtDate(gap[0].iso)} แต่ตั้งค่าจ้างให้เริ่ม ${fmtDate(first)}</span>${allowedPages().includes("payrules")?`<button type="button" class="btn sm" id="payGapFix">แก้วันเริ่มค่าจ้าง</button>`:"<span>แจ้งเจ้าของร้านให้แก้วันเริ่มค่าจ้าง</span>"}</div>`;
}
// Ask since when this person's pay counts, then save the same rate from there.
// Resolves true once saved, false when cancelled.
function startPayEarlier(m){
  const r=m.rule, from=payGap(m)[0]?.iso; if(!from) return Promise.resolve(true);
  const first=from.slice(0,8)+"01", unit={monthly:"เดือน",daily:"วัน",hourly:"ชั่วโมง"}[r.payBasis]||"";
  return new Promise(done=>{
    let ok=false;
    const body=el(`<div><p style="margin:0 0 10px;line-height:1.6"><b>${esc(m.e.name||m.e.id)}</b> มีเวลาทำงานตั้งแต่ ${fmtDate(from)} แต่ค่าจ้างเริ่ม ${fmtDate(r.history.map(v=>v.effectiveFrom||"").sort()[0])}<br>ให้คิดค่าจ้าง <b>${fmtBaht(r.baseRate)} / ${unit}</b> ตั้งแต่วันไหน</p></div>`);
    const save=(iso,b)=>withBtn(b,async()=>{ try{
      await api("admin_upsert_pay_rule",{employeeId:r.employeeId,payBasis:r.payBasis,baseRate:r.baseRate,standardHours:r.standardHours,otEnabled:r.otEnabled,otMultiplier:r.otMultiplier,otHourlyRate:r.otHourlyRate||0,premiumDate:r.premiumDate,premiumMultiplier:r.premiumMultiplier,otherDeduction:r.otherDeduction,daysPerMonth:r.daysPerMonth,effectiveFrom:iso,updatedBy:state.reviewer||"Admin"});
      ok=true; clearApiReadCache(); closeModal(); toast("ค่าจ้างเริ่ม "+fmtDate(iso)+" แล้ว","good");
    }catch(err){ toast(err.message,"bad"); } });
    const old=el(`<button class="btn">ทำงานมาก่อนแล้ว · เริ่ม ${fmtDate(first)}</button>`); old.onclick=()=>save(first,old);
    const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
    const foot=[cancel];
    if(first!==from){ const fresh=el(`<button class="btn sub">เพิ่งเริ่มงาน ${fmtDate(from)}</button>`); fresh.onclick=()=>save(from,fresh); foot.push(fresh); }
    openModal("ค่าจ้างเริ่มวันไหน",body,[...foot,old]);
    modalCloseHook=()=>done(ok);
  });
}
async function fixPayGap(m){
  if(pmDirty()) return toast("บันทึกเวลาที่แก้ไว้ก่อน","bad");
  // More than one rate on file: which one applied then is the owner's call.
  if(!payFixable(m)){ payRuleDialog(m.rule); const eff=$("#rEff"), at=payGap(m)[0]?.iso; if(eff&&at) eff.value=at; return; }
  if(await startPayEarlier(m)) await refreshOwnerTimesheetInPlace();
}
function pmShowOt(id){
  if(!pmLeave()) return;
  ownerState.pmSel=id; pmDetailView="table"; pmRenderMatrix(); pmRenderDetail();
  const first=$("#pmDetail [data-ot-yes],#pmDetail [data-ot-no]")?.closest("tr"); if(first) first.scrollIntoView({block:"center"});
}
async function overtimeWarnings(period,lines){
  const range={startDate:period.start,endDate:period.end};
  const [att,ot,config]=await Promise.all([api("admin_attendance_days",range),api("admin_list_time_requests",range),api("admin_get_settings")]);
  const ids=new Set(lines.map(l=>l.employeeId)),requests=reviewRequests(ot.requests||[]);
  return (att.days||[]).filter(d=>ids.has(d.employeeId)&&reviewOvertime(d,config.settings||{},requests.get(d.employeeId+"|"+d.date)).check);
}
async function openLockedPerson(payrollId,id){
  try{
    clearApiReadCache();
    const snap=await api("admin_get_payroll",{payrollId});
    const line=snap.lines.find(l=>l.employeeId===id);
    if(!line)return toast("ไม่มีพนักงานคนนี้ในงวดที่เลือก","bad");
    await payrollTimesheetDialog(line,{start:snap.startDate,end:snap.endDate},snap);
  }catch(err){toast(err.message,"bad");}
}
let pmDetailView="table";
let monthVersion=0;
async function loadPersonMonth(){
  if(!ownerState.pmMonth) ownerState.pmMonth=new Date();
  const version=++monthVersion;
  const r=pmDisplayRange();
  $("#pmLabel").textContent=r.label;
  if(!silentRefresh){ const mx=$("#pmMatrix"); if(mx) mx.innerHTML=`<div class="empty">กำลังโหลด…</div>`; const dt=$("#pmDetail"); if(dt) dt.innerHTML=""; }
  try{
    if(!state.employees||!state.employees.length){ try{ await loadEmployees(true); }catch(_){} }
    const [att,pay,setRes,holRes,leaveRes,requestRes,ruleRes]=await Promise.all([
      api("admin_attendance_days",{startDate:r.start,endDate:r.end}),
      api("admin_preview_payroll",{startDate:r.start,endDate:r.end}).catch(()=>null),
      api("admin_get_settings"),
      api("admin_list_holidays"),
      api("admin_list_leave_requests"),
      api("admin_list_time_requests",{startDate:r.start,endDate:r.end}).catch(()=>null),
      api("admin_list_pay_rules").catch(()=>({rules:[]}))
    ]);
    if(version!==monthVersion||pmDirty())return;
    const leaveSet=pmLeaveDates(leaveRes.requests||[],r.start,r.end);
    const days=(att.days||[]).map(d=>({...d})), lines=pay?.lines||[], settings=setRes.settings||{};
    const lockedPeriods=pay?(d=>[...d.periods,...(d.personRuns||[])])(await api("admin_list_payrolls")).filter(p=>p.startDate===r.start&&p.endDate===r.end):[];
    const snapshots=await Promise.all(lockedPeriods.map(p=>api("admin_get_payroll",{payrollId:p.payrollId})));
    if(version!==monthVersion||pmDirty())return;
    const requests=reviewRequests(requestRes?.requests||[]);
    // Worked hours must exclude the lunch break (payroll already nets it out).
    // The API returns the raw check-in→out span, so deduct lunch here so the
    // "ชม." column, OT tint and totals all match the paid hours.
    const lunchMin=Math.max(0,Number(settings.lunch_break_min||60));
    days.forEach(d=>{ const w=Number(d.workedMinutes||0); if(w>0) d.workedMinutes=Math.max(0, w-lunchMin); });
    const workdays=String(settings.workdays||"1,2,3,4,5").split(",").filter(x=>x!=="").map(Number);
    const shiftLabel=settings.shift_start||"09:00", graceMin=Number(settings.shift_grace_min||5);
    ownerState.pmShift=`${shiftLabel}${graceMin?` (+${graceMin} น.)`:""}${Object.keys(settings).some(k=>k.startsWith("shift:"))?" · คนที่ตั้งเวลาเองใช้เวลาของตัวเอง":""}`;
    const holSet={}; (holRes.holidays||[]).forEach(h=>{ if(h.name!==DAY_OT_OVERRIDE_NAME) holSet[h.date]=h.name||"วันหยุด"; });
    const plans=new Map((holRes.holidays||[]).map(h=>[h.date,Number(h.multiplier)||0]));
    const payBy={}; lines.forEach(l=>payBy[l.employeeId]=l);
    for(const snap of snapshots)for(const line of snap.lines){
      payBy[line.employeeId]={...line,payBasis:line.payBasis||payBy[line.employeeId]?.payBasis,lockedId:snap.payrollId};
    }
    const byEmp={}; days.forEach(d=>{ (byEmp[d.employeeId]=byEmp[d.employeeId]||{})[d.date]=d; });
    const today=todayISO();
    // Keep former staff visible when reviewing an earlier period with punches.
    const emps=(state.employees||[]).filter(e=>payBy[e.id]||byEmp[e.id]||String(e.status||"").toLowerCase()==="active"||
      (e.lastWorkDate&&e.lastWorkDate>=r.start&&(byEmp[e.id]||payBy[e.id]||e.lastWorkDate<=r.end)));
    pmModel=emps.map(e=>{
      const rec=byEmp[e.id]||{};
      const outside=payWindow(ruleRes.rules?.find(v=>v.employeeId===e.id),e);
      let present=0,late=0,absent=0,incomplete=0,workedMin=0,full8=0,incNoOut=0,incNoIn=0;
      const cells=[];
      for(let t=Date.parse(r.start);t<=Date.parse(r.end);t+=86400000){
        const dt=new Date(t), iso=dt.toISOString().slice(0,10), dn=r.custom?dt.getUTCDate()+"/"+(dt.getUTCMonth()+1):dt.getUTCDate();
        const dow=dt.getUTCDay(), holName=holSet[iso], isHoliday=!!holName, isWork=workdays.includes(dow)&&!isHoliday, future=iso>today, d=rec[iso];
        let base,ot=false,working=false;
        if(d){
          const ws=d.workedMinutes||0; workedMin+=ws;
          const lateFlag=d.checkIn && pmHM(d.checkIn)>empLateMin(settings,e.id,iso);
          if(d.status==="complete"){ if(ws>=480) full8++; ot=reviewOvertime(d,settings,requests.get(e.id+"|"+iso)).check;
            if(lateFlag){ late++; base="late"; } else { present++; base="present"; } }
          // Today is not over: checked in without a check-out yet means at work, not incomplete.
          else if(stillAtWork(d,settings,requests.get(e.id+"|"+iso))){ working=true; base=lateFlag?"late":"present"; }
          else { incomplete++; base="late"; if(d.checkIn&&!d.checkOut) incNoOut++; else if(!d.checkIn&&d.checkOut) incNoIn++; }
        } else if(outside(iso)){ base="off"; }
        else if(isWork && leaveSet.has(e.id+":"+iso)){ base="leave"; }
        else if(isWork && !future && iso!==today){ absent++; base="absent"; }
        else base=isWork?"future":"off";
        const otReqs=(requestRes?.requests||[]).filter(x=>x.requestType==="overtime"&&x.employeeId===e.id&&x.workDate===iso);
        if(otReqs.some(x=>x.status==="pending")) ot=true;
        cells.push({otReqs,dayOff:!isWork,noPay:outside(iso)==="ก่อนเริ่มงาน",otLabel:requestRes?reviewOvertime(d,settings,requests.get(e.id+"|"+iso)).label:"ตรวจ OT ไม่ได้",outside:!d?outside(iso):"",plan:plans.get(iso)||0,dn,iso,dow,base,ot,working,d,isToday:iso===today,holName:holName||""});
      }
      return {e,rule:ruleRes.rules?.find(v=>v.employeeId===e.id),alerts:(pay?.reviewIssues||[]).filter(i=>i.employeeId===e.id),otLoaded:!!requestRes,present,late,absent,incomplete,incNoOut,incNoIn,workedMin,full8,cells,settings,previewOk:!!payBy[e.id],pl:payBy[e.id]||{}};
    });
    const nav=$("#pmNav");
    if(nav){
      nav.parentNode.querySelectorAll(".sheet-tools,.sheet-pick").forEach(n=>n.remove());
      const tools=el('<span class="sheet-tools"></span>');
      nav.after(tools);
      $("#pmLabel").hidden=false;
      if(settings.daily_weekly_pay==="true"){
        const pick=el('<select class="sheet-pick" aria-label="เลือกช่วงตรวจเวลา"></select>');
        const month=pmRange();
        pick.add(new Option("ทั้งเดือน "+PM_TH_MON[month.m]+" "+(month.y+543),""));
        for(let t=Date.parse(month.start);t<=Date.parse(month.end)+6*864e5;t+=864e5){
          const day=new Date(t);
          if(day.getUTCDay()!==Number(settings.daily_pay_weekday||1))continue;
          const w=weeklyPayRange(0,settings.daily_pay_weekday||"1",day.toISOString().slice(0,10));
          if(w.end<month.start||w.start>month.end)continue;
          pick.add(new Option(fmtDate(w.start)+" – "+fmtDate(w.end),w.start+"|"+w.end,false,w.start===r.start&&w.end===r.end));
        }
        pick.onchange=()=>{
          if(!pmLeave())return loadPersonMonth();
          _payrollReturnBanner=!!pick.value;
          if(pick.value){const [start,end]=pick.value.split("|");_payrollLastRange={start,end};}
          loadPersonMonth();
        };
        $("#pmLabel").hidden=true;
        nav.insertBefore(pick,$("#pmNext"));
      }
      const missing=pmModel.filter(m=>!m.pl.lockedId).flatMap(m=>m.cells.filter(c=>c.d?.checkIn&&!c.d.checkOut&&c.iso<today&&m.e.status==="active").map(c=>({m,c})));
      const clean=(fn,what="ก่อน")=>()=>pmDirty()?toast("บันทึกเวลา"+what,"bad"):fn();
      if(hasBackendCapability("attendanceEdit")){
        const many=el('<button type="button" class="btn sub sm" id="pmMany">ทำหลายคน ▾</button>');
        bindMenuButton(many,()=>[
          ...(missing.length?[{label:"เติมเวลาออกที่ขาด ("+missing.length+")",fn:clean(()=>missingCheckout(missing))}]:[]),
          {label:"ลงเวลามาครบทั้งเดือน",fn:clean(()=>fillTimeDialog({start:r.start,end:r.end,done:()=>refreshOwnerTimesheetInPlace()}))},
          {label:"แก้เวลาหลายคน",fn:clean(()=>chooseTeamEdit(r))},
        ]);
        tools.append(many);
      }
      const print=el('<button type="button" class="btn sub sm" id="pmPrint">พิมพ์ ▾</button>');
      bindMenuButton(print,()=>{
        const m=pmModel.find(x=>x.e.id===ownerState.pmSel);
        return [
          ...(m?[{label:"ใบเวลา "+esc(m.e.name||m.e.id),fn:clean(()=>showDoc(print,()=>pmPrintSheet(m,r)),"ก่อนพิมพ์")}]:[]),
          {label:"ใบเวลาหลายคน",fn:clean(()=>batchSheets(pmModel.map(x=>({...x.pl,employeeId:x.e.id})),r),"ก่อนพิมพ์")},
        ];
      });
      tools.append(print);
    }
    { const sn=$("#pmShiftNote"); if(sn) sn.textContent=`เกณฑ์สาย: เข้าหลัง ${ownerState.pmShift}`; }
    if(!pmModel.some(m=>m.e.id===ownerState.pmSel)){ const best=pmOrder(pmModel)[0]; ownerState.pmSel=best?best.e.id:null; }
    pmRenderMatrix();
    pmRenderDetail();
  }catch(err){ if(version!==monthVersion)return; const mx=$("#pmMatrix"); if(mx) mx.innerHTML=`<div class="empty">${esc(err.message)}</div>`; }
}
// One rule for "this day needs a look", shared by the list and the detail.
function pmNeeds(c){ return !c.outside&&!c.working&&(c.ot||c.base==="late"||c.base==="absent"||!!(c.d&&c.d.status!=="complete")); }
function pmIssues(m){ return m.cells.filter(pmNeeds).length; }
function pmOrder(list){
  const r=pmDisplayRange(), done=m=>sheetReviewed(m,r)?1:0;
  return list.slice().sort((a,b)=>(done(a)-done(b))||(b.incomplete-a.incomplete)||(b.absent-a.absent)||(pmIssues(b)-pmIssues(a))||(b.late-a.late)||(a.workedMin-b.workedMin));
}
function pmRenderMatrix(){
  const host=$("#pmMatrix"); if(!host) return;
  if(!pmModel.length){ host.innerHTML=`<div class="empty">ไม่มีพนักงานที่ใช้งานอยู่</div>`; return; }
  const ordered=pmOrder(pmModel);
  // Briefly name the dominant incomplete reason (missing check-out vs check-in)
  // so the reviewer knows what to fix before opening the person's detail.
  const incKind=m=>m.incomplete&&m.incNoOut===m.incomplete?"ลืมเช็กเอาต์":m.incomplete&&m.incNoIn===m.incomplete?"ไม่มีเวลาเข้า":"";
  const summary=m=>`${m.incomplete?`เวลาไม่ครบ ${m.incomplete}${incKind(m)?` (${incKind(m)})`:""} · `:""}มา ${m.present+m.late} · สาย ${m.late} · ขาด ${m.absent}`;
  const rows=ordered.map((m,i)=>{ const active=ownerState.pmSel===m.e.id, needs=pmIssues(m), done=sheetReviewed(m,pmDisplayRange());
    const status=done?{label:m.pl.lockedId?"ปิดแล้ว":"ตรวจแล้ว",tone:"ready"}:m.incomplete?{label:`เวลาไม่ครบ ${m.incomplete}${incKind(m)?` · ${incKind(m)}`:""}`,tone:"urgent"}:m.absent?{label:`ขาด ${m.absent}`,tone:"missing"}:m.late?{label:`สาย ${m.late}`,tone:"late"}:needs?{label:`ตรวจ OT ${needs}`,tone:"late"}:{label:"พร้อมตรวจ",tone:"ready"};
    return `<button class="pm-exception-row pm-line${active?" active":""}" data-pm-emp="${esc(m.e.id)}" type="button" title="ดูรายละเอียดและแก้ไขเวลาของ ${esc(m.e.name||m.e.id)}">
      <span class="pm-rank">${i+1}</span><span class="pm-av">${esc((m.e.name||m.e.id).trim().slice(0,2))}</span>
      <span class="pm-nm"><b>${esc(m.e.name||m.e.id)}</b></span>
      <span class="pm-mini">${sheetReviewed(m,pmDisplayRange())?"✓ ตรวจแล้ว · ":""}${summary(m)}${m.cells.some(c=>c.ot)?" · ตรวจ OT":""}</span>
      <span class="pm-roster-meta"><span class="pm-code">${esc(m.e.id)}${m.e.role?` · ${esc(m.e.role)}`:""}</span><span class="pm-row-state ${status.tone}">${status.label}</span></span>
      <span class="pm-pct ${needs&&!done?"watch":"good"}">${needs&&!done?`ต้องดู ${needs} วัน`:"✓"}</span>
    </button>`;
  }).join("");
  host.innerHTML=rows;
  const jump=$("#pmJump");
  if(jump){ jump.innerHTML=ordered.map(m=>{ const n=pmIssues(m), done=sheetReviewed(m,pmDisplayRange()); return `<option value="${esc(m.e.id)}" ${ownerState.pmSel===m.e.id?"selected":""}>${esc(m.e.name||m.e.id)}${n&&!done?` · ต้องดู ${fmtInt(n)} วัน`:" ✓"}</option>`; }).join("");
    jump.onchange=async()=>{ await pmSelectEmployee(jump.value); const j=$("#pmJump"); if(j) j.value=ownerState.pmSel; }; }
  const search=$("#pmSearch");
  // Type filter (owner 2026-12-22): ทั้งหมด / รายวัน / รายเดือน / Outsource.
  const typeOf=id=>{ if(isOutsourceEmp(id)) return "outsource"; const b=pmPayBasis[id]; return b==="daily"||b==="hourly"?"daily":"monthly"; };
  const typeBar=document.querySelector("#page-owner .pm-type-filter");
  const filterPeople=()=>{
    const term=(search?.value||"").trim().toLowerCase(), type=ownerState.pmType||"all";
    let n=0; const counts={all:0,daily:0,monthly:0,outsource:0};
    host.querySelectorAll("[data-pm-emp]").forEach(row=>{
      const t=typeOf(row.dataset.pmEmp); counts.all++; counts[t]++;
      row.hidden=(type!=="all"&&t!==type)||!(!term||[...row.querySelectorAll(".pm-nm,.pm-code")].some(node=>node.textContent.toLowerCase().includes(term)));
      if(!row.hidden)n++;
    });
    if(typeBar) typeBar.querySelectorAll("[data-pm-type]").forEach(b=>{ const k=b.dataset.pmType; b.classList.toggle("active",k===type); b.setAttribute("aria-pressed",String(k===type)); b.textContent=({all:"ทั้งหมด",daily:"รายวัน",monthly:"รายเดือน",outsource:"ผู้รับเหมา"})[k]+" "+counts[k]; b.disabled=k!=="all"&&!counts[k]; });
    $("#pmRosterCount").textContent=(term||type!=="all")?n+" / "+pmModel.length+" คน":n+" คน";
  };
  if(typeBar) typeBar.querySelectorAll("[data-pm-type]").forEach(b=>b.onclick=()=>{ ownerState.pmType=b.dataset.pmType; filterPeople(); });
  if(search) search.oninput=filterPeople;
  filterPeople();
  if(!pmPayBasisLoaded){ pmPayBasisLoaded=true; api("admin_list_pay_rules").then(d=>{ (d.rules||[]).forEach(r=>pmPayBasis[r.employeeId]=r.payBasis); filterPeople(); }).catch(()=>{ pmPayBasisLoaded=false; }); }
  host.querySelectorAll("[data-pm-emp]").forEach(row=>{
    row.onclick=()=>pmSelectEmployee(row.dataset.pmEmp);
    const id=row.dataset.pmEmp, emp=state.empById[id];
    attachRowMenu(row, [
      {label:"ดูรายละเอียด", fn:()=>pmSelectEmployee(id)},
      {label:"บันทึก/แก้ไขเวลาวันนี้", fn:()=>attendanceCorrectionDialog(id)},
      {label:"เปิดปฏิทินการทำงาน", fn:()=>openAttendanceCalendar(id)},
      {label:"ตรวจ OT รออนุมัติ", fn:()=>pmShowOt(id)},
      ...(emp?[{label:"แก้ไขข้อมูลพนักงาน", fn:()=>employeeDialog(emp)}]:[]),
    ]);
  });
}
function pmSelectEmployee(id){ if(!pmLeave())return; ownerState.pmSel=id; pmRenderMatrix(); pmRenderDetail(); }
function pmPrintSheet(m,r){
  const days=m.cells.map(c=>({date:c.iso,checkIn:c.d?c.d.checkIn:"",checkOut:c.d?c.d.checkOut:"",workedMinutes:c.d?c.d.workedMinutes:0,status:c.d?c.d.status:"",base:c.base,holName:c.holName}));
  return printTimesheet({employeeId:m.e.id,role:m.e.role,regularMinutes:m.pl.regularMinutes,otMinutes:(m.pl.otMinutes||0)},{start:r.start,end:r.end},days,{},true);
}
function pmRenderDetail(){
  const host=$("#pmDetail"); if(!host) return;
  const m=pmModel.find(x=>x.e.id===ownerState.pmSel); if(!m){ host.innerHTML=""; return; }
  const r=pmDisplayRange(), pl=m.pl, net=pl.netPay!=null?pl.netPay:(pl.grossPay||0);
  const otCount=m.cells.filter(c=>c.ot).length;
  const reviewed=sheetReviewed(m,r);
  const needsCheck=pmNeeds;
  const attentionCount=m.cells.filter(needsCheck).length;
  const blocked=!m.previewOk||m.alerts.length>0;
  const reasons=[m.incomplete&&`เวลาไม่ครบ ${m.incomplete}`,m.absent&&`ไม่มีเวลา ${m.absent}`,m.late&&`สาย ${m.late}`,otCount&&`ตรวจ OT ${otCount}`].filter(Boolean);
  const readiness={
    title:blocked?"ตรวจข้อมูลก่อนออกสลิป":reviewed?"บันทึกผลตรวจแล้ว":attentionCount?`มี ${attentionCount} วันที่ควรตรวจ`:"เวลาถูกต้องทุกวัน",
    copy:[...reasons,pl.advanceSkipped?"เลื่อนหักเงินเบิก":pl.advanceDeduction>0?`ตรวจยอดเบิก ${fmtBaht(pl.advanceDeduction)}`:"",m.absent?"ตรวจวันลาและกะก่อนสรุปว่าขาดงาน":"",!m.previewOk?"โหลดยอดอีกครั้ง":"ตรวจยอดก่อนสั่งออกเอกสาร"].filter(Boolean).join(" · "),
    tone:blocked||attentionCount&&!reviewed?"needs-review":"is-ready"
  };
  const canEdit=!pl.lockedId&&hasBackendCapability("attendanceEdit")&&String(m.e.status).toLowerCase()==="active";
  const dowTH=["อา","จ","อ","พ","พฤ","ศ","ส"];
  const days=m.cells.map(c=>{ const type=c.d&&c.d.status!=="complete"&&!c.working?"review":c.base;
    const text=c.outside?c.outside:type==="leave"?"ลา":type==="review"?"ไม่ครบ":c.working?(type==="late"?"สาย · กำลังทำงาน":"กำลังทำงาน"):type==="present"?"ครบ":type==="late"?"สาย":type==="absent"?"ไม่มีเวลา":type==="off"?"หยุด":"รอ";
    const times=c.d?`${esc(c.d.checkIn||"—")} – ${esc(c.d.checkOut||"—")}`:"—";
    return `<button class="pm-day ${type}${c.ot?" ot":""}${c.isToday?" today":""}" data-detail-iso="${c.iso}" type="button"><b>${c.dn}</b><small>${text}${c.plan>0?" · OT ×"+c.plan:c.ot?" · เกินกะ":""}</small><em>${times}</em></button>`;
  }).join("");
  const tableRows=m.cells.map(c=>{ const type=c.d&&c.d.status!=="complete"&&!c.working?"review":c.base;
    const text=c.outside?c.outside:type==="leave"?"ลา":type==="review"?"ไม่ครบ":c.working?(type==="late"?"สาย · กำลังทำงาน":"กำลังทำงาน"):type==="present"?"ครบ":type==="late"?"สาย":type==="absent"?"ไม่มีเวลา":type==="off"?"หยุด":"รอ";
    const ci=c.d?esc(c.d.checkIn||""):"", co=c.d?esc(c.d.checkOut||""):"";
    const hrs=c.d&&c.d.workedMinutes?fmtHours(c.d.workedMinutes):"—";
    const dow=dowTH[c.dow];
    const inCell=canEdit?`<input type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" class="pm-ts-in" value="${ci}" aria-label="เวลาเข้า ${c.dn}">`:`<span>${ci||"—"}</span>`;
    const outCell=canEdit?`<input type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" class="pm-ts-out" value="${co}" aria-label="เวลาออก ${c.dn}">`:`<span>${co||"—"}</span>`;
    const act=canEdit?`<button class="btn sm pm-ts-save" type="button">บันทึก</button><button class="btn danger sm pm-ts-clr" type="button"${(ci||co)?"":" disabled"}>ลบ</button>`:"";
    return `<tr class="pm-ts-row tc-${type}${c.ot?" ot":""}${c.isToday?" is-today":""}" data-iso="${c.iso}" data-oin="${ci}" data-oout="${co}"><td class="pm-ts-date">${canEdit?`<input type="checkbox" class="pm-pick" aria-label="เลือกวันที่ ${c.dn}">`:""}<b>${c.dn}</b> <span>${dow}</span></td><td>${inCell}</td><td>${outCell}</td><td class="num">${hrs}</td><td class="paper-ot">${otCellHtml(m,c,canEdit)}</td><td><span class="pm-ts-st s-${type}">${text}</span></td><td class="pm-ts-act">${act}</td></tr>`;
  }).join("");
  const isTable=pmDetailView==="table";
  const toggle=`<span class="pm-view-toggle" role="group" aria-label="สลับมุมมอง"><button type="button" data-pmview="calendar" class="${isTable?"":"active"}">ปฏิทิน</button><button type="button" data-pmview="table" class="${isTable?"active":""}">ใบลงเวลา</button></span>`;
  const bodyView=isTable
    ? `${canEdit?`<div class="pm-ts-toolbar"><button id="pmSaveAll" class="btn sm" type="button" disabled>บันทึกทุกวันที่แก้ไข</button><button type="button" class="btn sub sm" id="pmFill" hidden></button><span role="status" class="pm-ts-dirty" id="pmDirtyCount">ยังไม่มีการแก้ไข</span></div>`:""}<div class="pm-ts-table-wrap"><table class="pm-ts-table"><thead><tr><th>วันที่</th><th>เข้า</th><th>ออก</th><th class="num">สุทธิ</th><th>OT / อัตรา</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>${tableRows}</tbody></table></div>`
    : `<div class="pm-cal-legend" aria-label="คำอธิบายสีสถานะ"><span class="pm-lg present">ครบ</span><span class="pm-lg ot">OT</span><span class="pm-lg late">สาย / ต้องตรวจ</span><span class="pm-lg absent">ขาด</span><span class="pm-lg off">หยุด</span><span class="pm-lg waiting">รอ</span><span class="pm-lg today">วันนี้</span></div><div class="pm-recent-days">${days}</div>`;
  const hint=canEdit?(isTable?"แก้เวลาในช่องแล้วกดบันทึก":"คลิกวันเพื่อแก้ไข/ลบเวลา"):"คลิกวันเพื่อดูรายละเอียด";
  host.innerHTML=`<div class="pm-detail-head"><div class="pm-av">${esc((m.e.name||m.e.id).slice(0,2))}</div><div><b>${esc(m.e.name||m.e.id)}</b><span>${esc(m.e.id)}${m.e.role?` · ${esc(m.e.role)}`:""}</span></div><div class="pm-detail-total"><small>ประมาณการงวดนี้</small><b>${m.previewOk?fmtBaht(net):"โหลดไม่สำเร็จ"}</b></div></div>
    <div class="pm-detail-readiness ${readiness.tone}"><span class="pm-readiness-mark">${blocked||attentionCount?"!":"✓"}</span><div><b>${readiness.title}</b><small>${readiness.copy}</small></div><span class="pm-readiness-period">งวด ${r.label}</span></div>
    <div class="pm-detail-stats"><span class="worked"><small>มาทำงาน</small><b>${m.present+m.late}</b><em>วัน</em></span><span class="late"><small>เข้างานสาย</small><b>${m.late}</b><em>วัน</em></span><span class="absent"><small>ขาด/ไม่มีเวลา</small><b>${m.absent}</b><em>วัน</em></span><span class="hours"><small>เวลาทำงาน</small><b>${fmtHours(m.workedMin)}</b><em>รวม</em></span></div>
    ${payGapHtml(m)||(m.alerts.length?'<div class="notice amber">'+esc(m.alerts[0].message)+' · ยังออกสลิปไม่ได้</div>':"")}
    <div class="paper-pay" style="flex-wrap:wrap">
      <span>สุทธิ <b>${m.previewOk?fmtBaht(net):"—"}</b></span>
      ${(pl.advanceDetails||[]).map(d=>'<span>เงินเบิกงวด '+fmtInt(d.installment)+'/'+fmtInt(d.installments)+'</span>').join("")}
      ${!pl.lockedId&&pl.advanceOwed?'<button class="btn sub sm" id="sheetAdvance">'+(pl.advanceSkipped?"กลับมาหักงวดนี้":"เลื่อนหักเงินเบิก")+'</button>':""}
      <span>ค่า OT <b>${m.previewOk?fmtBaht(pl.otGross||0):"—"}</b></span>
      <span>เบี้ยขยัน <b>${m.previewOk?fmtBaht(pl.attendanceBonus||0):"—"}</b></span>
      <span>หักเบิก <b>${m.previewOk?fmtBaht(pl.advanceDeduction||0):"—"}</b></span>
      ${pl.advanceOwed?'<span>เหลือหลังหัก <b>'+fmtBaht(Math.max(0,pl.advanceOwed-pl.advanceDeduction))+'</b></span>':""}
      <button class="btn ${reviewed?"sub ":""}sm" id="markSheet" data-reviewed="${reviewed}" type="button" title="บันทึกผลตรวจของงวดนี้ · ยอดหรือเวลาเปลี่ยนต้องตรวจใหม่">${reviewed?"✓ ตรวจแล้ว · ยกเลิก":"ตรวจแล้ว ไปคนถัดไป"}</button>
    </div>
    <div class="pm-recent-label">${r.label} ${toggle}<span>${hint}</span></div>${bodyView}`;
  $(".pm-detail-head",host).append(...personDocButtons(m.e.id,()=>({start:r.start,end:r.end}),()=>pmDirty()?"บันทึกเวลาก่อน":"",b=>showDoc(b,()=>pmPrintSheet(m,r))));
  { const fix=$("#payGapFix",host); if(fix) fix.onclick=()=>withBtn(fix,()=>fixPayGap(m)); }
  const advance=$("#sheetAdvance",host);
  if(advance)advance.onclick=()=>withBtn(advance,async()=>{
    if(pmDirty())return toast("บันทึกเวลาก่อน","bad");
    await setAdvanceSkip(r,m.e.id,!pl.advanceSkipped);
    clearApiReadCache();await refreshOwnerTimesheetInPlace();
  });
  if(pl.lockedId){
    $("#markSheet",host).disabled=true;
    $("#markSheet",host).textContent="ปิดแล้ว · ยอดตามสลิป";
  }
  $("#markSheet",host).onclick=()=>withBtn($("#markSheet",host),async()=>{
    if(pmDirty()||!m.otLoaded||!m.previewOk)return toast("บันทึกเวลาและโหลดข้อมูล OT กับยอดเงินให้ครบก่อน","bad");
    if(!reviewed&&attentionCount&&!confirm("ดูวันที่ต้องแก้ "+attentionCount+" รายการแล้วใช่ไหม? การทำเครื่องหมายนี้ไม่อนุมัติ OT หรือเปลี่ยนยอดเงิน"))return;
    try{
      await saveSheetReview(pl,r,reviewed);
      const next=reviewed?null:pmOrder(pmModel).find(other=>other!==m&&other.previewOk&&!sheetReviewed(other,r));
      ownerState.pmSel=next?.e.id||m.e.id;
      await refreshOwnerTimesheetInPlace();
    }catch(e){toast(e.message,"bad");}
  });
  // Every day is always listed; the days to decide are linked from the notice (owner 2026-12-24).
  const focusDay=ownerState.focusDay; ownerState.focusDay="";
  host.querySelectorAll("[data-pmview]").forEach(b=>b.onclick=()=>{ if(!pmLeave())return; pmDetailView=b.dataset.pmview; pmRenderDetail(); });
  loadPmRequests(host,m.e.id,r);
  pmBindOt(host,m);
  if(!isTable){
    host.querySelectorAll("[data-detail-iso]").forEach(btn=>btn.onclick=()=>{ const c=m.cells.find(x=>x.iso===btn.dataset.detailIso); if(!c) return; const day=c.d||{employeeId:m.e.id,name:m.e.name,date:c.iso,checkIn:"",checkOut:"",status:"incomplete"}; openAttendanceRecordDialog(day,()=>refreshOwnerTimesheetInPlace()); });
    // Guard: right-click must never reach a delete/clear path for check-in/out times.
    host.querySelectorAll(".pm-day").forEach(b=>b.oncontextmenu=e=>{ e.preventDefault(); const iso=b.dataset.detailIso;
      openRowMenu(e.clientX,e.clientY,[
        {label:"ดู / แก้เวลาเข้า–ออกวันนี้",fn:()=>b.click()},
        {label:"ตรวจ OT ในใบลงเวลา",fn:()=>pmShowOt(m.e.id)},
        {label:"เปิดปฏิทินการทำงาน",fn:()=>openAttendanceCalendar(m.e.id)}]); });
  } else {
    const setT=(iso,field,time,expectedTime)=>api("admin_set_attendance_time",{employeeId:m.e.id,date:iso,eventType:field,time,expectedTime});
    const saveAll=host.querySelector("#pmSaveAll"),dirtyLbl=host.querySelector("#pmDirtyCount");
    const rows=[...host.querySelectorAll(".pm-ts-row")];
    // Row buttons show only on the row being worked on.
    rows.forEach(row=>row.addEventListener("focusin",()=>rows.forEach(x=>x.classList.toggle("is-open",x===row))));
    const fields=[["check_in",".pm-ts-in","oin"],["check_out",".pm-ts-out","oout"]];
    function changes(){
      return rows.flatMap(row=>fields.flatMap(([field,selector,key])=>{
        const input=row.querySelector(selector);
        if(!input||input.value===row.dataset[key])return [];
        return [{row,input,key,field,time:input.value,iso:row.dataset.iso}];
      }));
    }
    function syncDirty(){
      if(!saveAll)return;
      const tasks=changes(),dirty=new Set(tasks.map(t=>t.row));
      for(const row of rows)row.classList.toggle("edited",dirty.has(row));
      saveAll.disabled=pmSaving||!dirty.size;
      saveAll.hidden=!pmSaving&&!dirty.size;
      dirtyLbl.textContent=pmSaving?"กำลังบันทึก…":dirty.size?"แก้ไข "+dirty.size+" วัน · ยังไม่บันทึก":"ยังไม่มีการแก้ไข";
    }
    async function saveTimes(confirmedDelete=false){
      if(pmSaving)return;
      const tasks=changes();
      if(!tasks.length)return toast("ไม่มีการเปลี่ยนแปลง","bad");
      for(const {row,input,time,iso} of tasks){
        const start=row.querySelector(".pm-ts-in").value,end=row.querySelector(".pm-ts-out").value;
        if((time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||(start&&end&&pmHM(end)<=pmHM(start))){
          input.focus();
          return toast(fmtDate(iso)+" · ตรวจรูปแบบ HH:MM และเวลาออกต้องหลังเวลาเข้า","bad");
        }
      }
      const dates=[...new Set(tasks.map(t=>t.iso))];
      if(!confirmedDelete&&tasks.some(t=>!t.time)&&!confirm("ยืนยันบันทึกรวมช่องที่เว้นว่าง\n"+dates.map(d=>fmtDate(d)).join(", ")))return;
      pmSaving=true;
      // Busy state only on the rows being saved (+ the save-all button), so
      // the rest of the table does not grey out and flash (owner 2026-12-22).
      const busyRows=[...new Set(tasks.map(t=>t.row))];
      const controls=[...busyRows.flatMap(row=>[...row.querySelectorAll("input:enabled,button:enabled")]),...[saveAll,host.querySelector("#pmFill")].filter(b=>b&&!b.disabled)];
      controls.forEach(b=>b.disabled=true);
      busyRows.forEach(row=>{ row.classList.add("is-saving"); const b=row.querySelector(".pm-ts-save"); if(b){ b.dataset.label=b.textContent; b.textContent="กำลังบันทึก…"; } });
      syncDirty();
      const failed=new Set();
      try{
        for(const {field,time,iso,row,key,input} of tasks){
          if(failed.has(iso))continue;
          try{
            await setT(iso,field,time,row.dataset[key]);
            row.dataset[key]=time;
            input.removeAttribute("aria-invalid");
          }catch(err){
            failed.add(iso);
            input.setAttribute("aria-invalid","true");
            input.title=err.message;
          }
        }
      }finally{
        pmSaving=false;
        controls.forEach(b=>b.disabled=false);
        busyRows.forEach(row=>{ row.classList.remove("is-saving"); const b=row.querySelector(".pm-ts-save"); if(b&&b.dataset.label){ b.textContent=b.dataset.label; delete b.dataset.label; } });
        syncDirty();
      }
      clearApiReadCache();
      if(failed.size){
        dirtyLbl.textContent="บันทึกไม่ครบ "+[...failed].map(d=>fmtDate(d)).join(", ")+" · "+(host.querySelector('[aria-invalid="true"]')?.title||"ลองบันทึกซ้ำเฉพาะช่องค้าง");
        host.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }
      toast("บันทึกเวลาแล้ว "+dates.length+" วัน","good");
      await refreshOwnerTimesheetInPlace();
      // Back-dated time before pay starts: ask now, not when the money is missing.
      const now=pmModel.find(x=>x.e.id===m.e.id);
      if(now&&payFixable(now)&&payGap(now).some(c=>dates.includes(c.iso))) await fixPayGap(now);
    }
    const fill=host.querySelector("#pmFill");
    // Shown only while days are ticked.
    const syncFill=()=>{ if(!fill)return; const n=rows.filter(row=>row.querySelector(".pm-pick:checked")).length; fill.hidden=!n; fill.textContent="กรอก "+n+" วันที่เลือก"; };
    host.querySelectorAll(".pm-pick").forEach(box=>box.addEventListener("change",syncFill));
    if(fill)fill.onclick=()=>{
      const picked=rows.filter(row=>row.querySelector(".pm-pick:checked"));
      if(!picked.length)return;
      const body=el('<div><p></p><div class="desk-tools"><label>เข้า <input type="time"></label><label>ออก <input type="time"></label></div><small>เว้นว่างเพื่อคงค่าเดิม · ตรวจตารางก่อนกดบันทึก</small></div>');
      body.querySelector("p").textContent=m.e.name+" · "+picked.map(row=>fmtDate(row.dataset.iso)).join(", ");
      const apply=el('<button class="btn">ใส่ในตาราง</button>'),cancel=el('<button class="btn sub">ยกเลิก</button>');
      cancel.onclick=closeModal;
      apply.onclick=()=>{
        const [start,end]=[...body.querySelectorAll("input")].map(i=>i.value);
        if(!start&&!end)return toast("ระบุเวลาอย่างน้อยหนึ่งช่อง","bad");
        for(const row of picked){
          if(start)row.querySelector(".pm-ts-in").value=start;
          if(end)row.querySelector(".pm-ts-out").value=end;
          row.querySelector(".pm-pick").checked=false;
        }
        syncDirty();syncFill();closeModal();
      };
      openModal("กรอกเวลา "+picked.length+" วัน",body,[cancel,apply]);
    };
    host.querySelectorAll(".pm-ts-in,.pm-ts-out").forEach(inp=>{
      inp.addEventListener("input",syncDirty);
      inp.addEventListener("keydown",e=>{
        if(e.key!=="Enter"||e.isComposing)return;
        e.preventDefault();
        const inputs=[...host.querySelectorAll(".pm-ts-row:not([hidden]) input:not(.pm-pick)")];
        inputs[inputs.indexOf(inp)+1]?.focus();
      });
    });
    host.querySelectorAll(".pm-ts-save").forEach(btn=>btn.onclick=()=>{
      if(changes().some(t=>!t.row.contains(btn)))return toast("กรุณาบันทึกทุกวันที่แก้ไขพร้อมกัน","bad");
      return saveTimes();
    });
    host.querySelectorAll(".pm-ts-clr").forEach(btn=>btn.onclick=async()=>{
      if(pmDirty())return toast("บันทึกการแก้ไขก่อนลบ","bad");
      const row=btn.closest(".pm-ts-row"),iso=row.dataset.iso;
      if(!await confirmDialog("ลบเวลา",`ลบเวลาเข้า–ออกของ <b>${esc(m.e.name||m.e.id)}</b> วันที่ <b>${fmtDate(iso)}</b>?<br><span class="sub">ประวัติเดิมยังเก็บไว้ให้ตรวจย้อนหลัง</span>`,{danger:true,okText:"ลบ"})) return;
      if(!row.isConnected||pmDirty())return;
      row.querySelectorAll(".pm-ts-in,.pm-ts-out").forEach(input=>input.value="");
      syncDirty();
      await saveTimes(true);
    });
    if(saveAll)saveAll.onclick=()=>saveTimes();
    syncDirty();
    const target=focusDay&&rows.find(row=>row.dataset.iso===focusDay);
    if(target){
      const box=target.querySelector(target.dataset.oin?".pm-ts-out":".pm-ts-in");
      target.classList.add("is-open"); target.scrollIntoView({block:"center"}); (box||target).focus?.({preventScroll:true});
    }
  }
}

/* Dashboard path for exceptional, Admin-recorded attendance. The server remains
   responsible for Bangkok-date duplicate/order validation and writes admin_manual
   to the immutable attendance/audit trail. */
async function adminAttendanceDialog(){
  let employees;
  try { employees=await loadEmployees(); }
  catch(err){ toast(`โหลดรายชื่อพนักงานไม่สำเร็จ: ${err.message}`,"bad"); return; }
  const active=employees.filter(e=>String(e.status||"").toLowerCase()==="active");
  if(!active.length){ toast("ยังไม่มีพนักงานที่ใช้งานอยู่สำหรับลงเวลา","bad"); return; }
  const T=(id,label)=>`<div class="field"><label for="${id}">${label}</label><div class="clock-now"><input id="${id}" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1"><button type="button" class="btn sub sm" data-now="${id}">ตอนนี้</button></div></div>`;
  const body=el(`<div>
    <div class="grid2"><div class="field"><label for="adminClockEmp">พนักงาน</label>
      <select id="adminClockEmp"><option value="">— เลือกพนักงาน —</option>${active.map(e=>`<option value="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</option>`).join("")}</select></div>
      <div class="field"><label for="adminClockDay">วันที่</label><input id="adminClockDay" type="date" max="${todayISO()}" value="${todayISO()}"></div>
      ${T("adminClockIn","เวลาเข้า")}${T("adminClockOut","เวลาออก")}</div>
    <p class="hint" id="adminClockNote">เลือกพนักงานก่อน · เว้นเวลาออกว่างไว้ได้ถ้ายังทำงานอยู่</p>
  </div>`);
  const q=x=>body.querySelector("#"+x), emp=q("adminClockEmp"), day=q("adminClockDay"), inp=q("adminClockIn"), out=q("adminClockOut"), note=q("adminClockNote");
  const nowHM=()=>new Date(Date.now()+7*36e5).toISOString().slice(11,16);
  // What is on record now. null = not loaded, so nothing can be overwritten blind.
  let cur=null, turn=0;
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`), save=el(`<button class="btn" disabled>บันทึกเวลา</button>`); cancel.onclick=closeModal;
  const load=async()=>{ const t=++turn; cur=null; save.disabled=true; inp.value=out.value="";
    body.querySelectorAll("[data-now]").forEach(b=>b.hidden=day.value!==todayISO());
    if(!emp.value||!day.value) return; if(day.value>todayISO()){ note.textContent="ลงเวลาล่วงหน้าไม่ได้"; return; }
    note.textContent="กำลังดูเวลาที่บันทึกไว้…";
    try{ const d=(await api("admin_attendance_days",{startDate:day.value,endDate:day.value,employeeId:emp.value})).days.find(x=>x.employeeId===emp.value&&x.date===day.value)||{};
      if(t!==turn) return; cur={checkIn:d.checkIn||"",checkOut:d.checkOut||""}; inp.value=cur.checkIn; out.value=cur.checkOut; save.disabled=false;
      const start=active.find(e=>e.id===emp.value)?.startDate||"";
      note.textContent=(cur.checkIn||cur.checkOut?`บันทึกไว้แล้ว เข้า ${cur.checkIn||"—"} ออก ${cur.checkOut||"—"} แก้ทับได้`:(day.value===todayISO()?"วันนี้":"วันนั้น")+"ยังไม่มีเวลา")+(start&&day.value<start?` · ก่อนวันเริ่มค่าจ้าง (${fmtDate(start)}) จะยังไม่ได้เงินของวันนั้น`:"");
    }catch(err){ if(t===turn) note.textContent="โหลดเวลาเดิมไม่สำเร็จ: "+err.message; } };
  emp.onchange=day.onchange=load;
  body.querySelectorAll("[data-now]").forEach(b=>b.onclick=()=>{ q(b.dataset.now).value=nowHM(); });
  save.onclick=()=>withBtn(save,async()=>{
    const nIn=inp.value.trim(), nOut=out.value.trim(), ok=t=>!t||/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
    if(!cur) return;
    if(!ok(nIn)) return fieldBad("#adminClockIn","ใส่เวลาแบบ 08:30"); if(!ok(nOut)) return fieldBad("#adminClockOut","ใส่เวลาแบบ 17:30");
    if((cur.checkIn&&!nIn)||(cur.checkOut&&!nOut)) return toast("ถ้าต้องการลบเวลา ให้ลบที่หน้าตรวจเวลา","bad");
    if(nIn===cur.checkIn&&nOut===cur.checkOut) return toast("ยังไม่ได้ใส่เวลาใหม่","bad");
    if(nOut&&!nIn) return fieldBad("#adminClockIn","ใส่เวลาเข้าด้วย ไม่อย่างนั้นจะคิดเงินวันนั้นไม่ได้");
    if(nIn&&nOut&&pmHM(nOut)<=pmHM(nIn)) return fieldBad("#adminClockOut","เวลาออกต้องหลังเวลาเข้า");
    if(day.value===todayISO()&&(nIn>nowHM()||nOut>nowHM())) return fieldBad(nIn>nowHM()?"#adminClockIn":"#adminClockOut","ยังไม่ถึงเวลานี้");
    try{ await setDayTimes(emp.value,day.value,cur,{checkIn:nIn,checkOut:nOut},"ลงเวลาแทนพนักงาน");
      closeModal(); toast(`บันทึกเวลา ${empName(emp.value)} ${fmtDate(day.value)} แล้ว`,"good"); softReload();
    }catch(err){ toast(err.message,"bad"); await load(); } });
  openModal("ลงเวลาแทนพนักงาน",body,[cancel,save]);
}
// Full attendance for a month (owner 2026-12-25): fills only working days with no
// time at all, with each person's own shift. Days that have any time, holidays,
// leave (approved or asked), days after the last working day and today are left alone.
function fillTimeDays(id,start,end,days,emp,settings,holidays,leaves,today){
  const work=new Set(String(settings.workdays||"1,2,3,4,5").split(",").map(x=>x.trim()));
  const off=new Set(holidays.filter(h=>h.name!==DAY_OT_OVERRIDE_NAME).map(h=>h.date)), has=new Set(days.filter(d=>d.employeeId===id&&(d.checkIn||d.checkOut)).map(d=>d.date));
  const away=leaves.filter(q=>q.employeeId===id&&["approved","pending"].includes(q.status)), out=[];
  for(let t=Date.parse(start);t<=Date.parse(end);t+=864e5){ const date=new Date(t).toISOString().slice(0,10);
    if(date>=today||has.has(date)||off.has(date)||!work.has(String(new Date(t).getUTCDay()))||(emp?.lastWorkDate&&date>emp.lastWorkDate)||away.some(q=>q.startDate<=date&&(q.endDate||q.startDate)>=date)) continue;
    const x=empShift(settings,id,date); out.push({date,checkIn:x.shift_start||"09:00",checkOut:x.shift_end||"17:00"}); }
  return out;
}
async function fillTimeDialog({start="",end="",ids=null,done}={}){
  const today=todayISO(), y=+today.slice(0,4), m=+today.slice(5,7)-1, months=[-1,0,-2,-3].map(k=>{ const a=new Date(Date.UTC(y,m+k,1)), b=new Date(Date.UTC(y,m+k+1,0)); return [a.toISOString().slice(0,10),b.toISOString().slice(0,10),(k===-1?"เดือนที่แล้ว · ":k===0?"เดือนนี้ · ":"")+PM_TH_MON[a.getUTCMonth()]+" "+(a.getUTCFullYear()+543)]; });
  if(!start) [start,end]=months[0]; if(!months.some(x=>x[0]===start&&x[1]===end)) months.unshift([start,end,fmtDate(start)+" – "+fmtDate(end)]);
  const body=el(`<div class="ft"><div class="field"><label for="ftMonth">ช่วงวันที่</label><select id="ftMonth">${months.map(x=>`<option value="${x[0]}|${x[1]}" ${x[0]===start&&x[1]===end?"selected":""}>${esc(x[2])}</option>`).join("")}</select></div><p class="hint">ใส่ให้เฉพาะวันที่ยังไม่มีเวลา ตามเวลางานของแต่ละคน ไม่แก้เวลาที่มีอยู่ และข้ามวันหยุดกับวันลาให้</p><div id="ftList"></div></div>`);
  const list=body.querySelector("#ftList"), pick=body.querySelector("#ftMonth"), cancel=el('<button class="btn sub">ยกเลิก</button>'), save=el('<button class="btn" disabled>ลงเวลา</button>'); cancel.onclick=closeModal;
  let people=[], turn=0, busy=false;
  const chosen=()=>people.filter(p=>p.on).map(p=>({...p,todo:p.days.filter(d=>!p.skip.has(d.date))})).filter(p=>p.todo.length);
  const count=()=>{ const c=chosen(), n=c.reduce((t,p)=>t+p.todo.length,0); save.disabled=!n||busy; save.textContent=n?`ลงเวลา ${fmtInt(c.length)} คน รวม ${fmtInt(n)} วัน`:"ไม่มีวันให้ลง";
    list.querySelectorAll("[data-ft]").forEach(row=>{ const p=people[row.dataset.ft]; row.querySelector("[data-ft-n]").textContent=p.days.length?fmtInt(p.days.length-p.skip.size)+" วัน":"ไม่มีวันว่าง"; }); };
  const load=async()=>{ const t=++turn; people=[]; count(); list.innerHTML='<div class="loading"><span class="spin"></span> กำลังดูวันที่ยังไม่มีเวลา…</div>'; const [a,b]=pick.value.split("|");
    try{
      const [emps,set,hol,lv,at,rl]=await Promise.all([loadEmployees(),prSettings(),api("admin_list_holidays"),api("admin_list_leave_requests"),api("admin_attendance_days",{startDate:a,endDate:b}),api("admin_list_pay_rules").catch(()=>({rules:[]}))]);
      if(t!==turn) return;
      people=emps.filter(e=>String(e.status||"").toLowerCase()==="active"&&(!ids||ids.includes(e.id))).map(e=>{ const days=fillTimeDays(e.id,a,b,at.days||[],e,set,hol.holidays||[],lv.requests||[],today), rule=(rl.rules||[]).find(x=>x.employeeId===e.id);
        const from=(rule?.history?.length?rule.history:rule?[rule]:[]).map(v=>v.effectiveFrom||"").sort()[0]||"";
        const early=from?days.filter(d=>d.date<from).length:0;
        // Pay not started in this range usually means not hired yet: the owner ticks those.
        return {e,days,skip:new Set(),on:!!days.length&&early<days.length&&(!!ids||!isOutsourceEmp(e.id)),from,half:(at.days||[]).filter(d=>d.employeeId===e.id&&d.date<today&&(!d.checkIn||!d.checkOut)).length,early}; });
      const full=people.filter(p=>!p.days.length&&!p.half); people=people.filter(p=>!full.includes(p)).sort((x,z)=>Number(z.on)-Number(x.on));
      list.innerHTML=(people.map((p,i)=>`<div class="ft-row" data-ft="${i}"><label class="check"><input type="checkbox" data-ft-on ${p.on?"checked":""} ${p.days.length?"":"disabled"}> <span><b>${esc(p.e.name||p.e.id)}</b><small>${p.days.length?esc(p.days[p.days.length-1].checkIn+"–"+p.days[p.days.length-1].checkOut+" น."):""}${isOutsourceEmp(p.e.id)?" · ผู้รับเหมา":""}</small></span><em data-ft-n></em></label>
        ${p.early?`<p class="ft-warn">ค่าจ้างเริ่ม ${fmtDate(p.from)}${p.early===p.days.length?" · ถ้าทำงานมาก่อนแล้วให้ติ๊กชื่อ":""} · ${fmtInt(p.early)} วันก่อนวันเริ่มจะยังไม่ได้เงิน จนกว่าจะกดแก้วันเริ่มค่าจ้างในใบลงเวลาของคนนี้</p>`:""}${p.half?`<p class="ft-warn">มี ${fmtInt(p.half)} วันที่เวลาไม่ครบ ระบบไม่แตะ ต้องแก้เอง</p>`:""}
        ${p.days.length?`<details><summary>มีวันที่ไม่ได้มา</summary><div class="ft-days">${p.days.map(d=>`<button type="button" aria-pressed="true" data-ft-day="${d.date}">${esc(prDay(d.date).replace(/ \d{4}$/,""))}</button>`).join("")}</div><small>กดวันที่ไม่ได้มา เพื่อเอาออก</small></details>`:""}</div>`).join("")||(full.length?"":'<div class="empty">ไม่มีพนักงาน</div>'))+(full.length?`<p class="hint">ไม่มีวันว่างให้เติม ${fmtInt(full.length)} คน · ${full.map(p=>esc(p.e.name||p.e.id)).join(", ")}</p>`:"");
      list.querySelectorAll("[data-ft]").forEach(row=>{ const p=people[row.dataset.ft]; row.querySelector("[data-ft-on]").onchange=ev=>{ p.on=ev.target.checked; count(); };
        row.querySelectorAll("[data-ft-day]").forEach(b2=>b2.onclick=()=>{ const d=b2.dataset.ftDay, was=p.skip.has(d); was?p.skip.delete(d):p.skip.add(d); b2.setAttribute("aria-pressed",String(was)); count(); }); });
      count();
    }catch(err){ if(t===turn) list.innerHTML=`<div class="notice amber">${esc(err.message)}</div>`; } };
  pick.onchange=load;
  save.onclick=async()=>{ if(busy) return; const c=chosen(), total=c.reduce((t,p)=>t+p.todo.length,0), bad=[]; let ok=0, lost=0, next=0; busy=true;
    body.querySelectorAll("input,select,button").forEach(x=>x.disabled=true); save.disabled=cancel.disabled=true;
    // Days of one person go in order; four people at a time.
    await Promise.all(Array.from({length:Math.min(4,c.length)},async()=>{ while(next<c.length){ const p=c[next++], shut=[];
      for(const d of p.todo){ if(shut.some(x=>d.date>=x[0]&&d.date<=x[1])){ lost++; continue; } try{ await setDayTimes(p.e.id,d.date,{checkIn:"",checkOut:""},d,"ลงเวลามาครบ"); ok++; }catch(err){ lost++; const z=/PAY-(\d{4})(\d\d)(\d\d)-(\d{4})(\d\d)(\d\d)/.exec(err.message);
          // A closed period refuses every day in it: say so once.
          if(z){ const a=z.slice(1,4).join("-"), b=z.slice(4,7).join("-"); shut.push([a,b]); bad.push(`${p.e.name||p.e.id} · งวด ${fmtDate(a)} – ${fmtDate(b)} ปิดแล้ว กดแก้แล้วออกใหม่ที่หน้ารอบจ่ายก่อน`); }
          else bad.push(`${p.e.name||p.e.id} · ${prDay(d.date)} · ${err.message}`); }
        save.textContent=`กำลังลงเวลา ${fmtInt(ok+lost)} / ${fmtInt(total)} วัน`; } } }));
    busy=false; clearApiReadCache(); _prDash=null; cancel.disabled=false; cancel.textContent="ปิด";
    if(bad.length){ save.remove(); list.innerHTML=`<div class="notice amber"><span><b>ลงแล้ว ${fmtInt(ok)} วัน · ไม่สำเร็จ ${fmtInt(lost)} วัน</b><br>${bad.slice(0,12).map(esc).join("<br>")}${bad.length>12?"<br>…":""}</span></div>`; }
    else{ closeModal(); toast(`ลงเวลาให้ ${fmtInt(c.length)} คน รวม ${fmtInt(ok)} วันแล้ว`,"good"); }
    done?.(); };
  openModal("ลงเวลามาครบทั้งเดือน",body,[cancel,save]); await load();
}
// The server refuses out <= in at every step, so pick an order that is valid
// throughout; when neither works the old check-out is cleared first.
async function setDayTimes(employeeId,date,cur,next,reason){
  let jobs=[["check_in",cur.checkIn,next.checkIn],["check_out",cur.checkOut,next.checkOut]].filter(j=>j[1]!==j[2]);
  if(jobs.length===2&&cur.checkIn&&cur.checkOut&&pmHM(next.checkIn)>=pmHM(cur.checkOut)) jobs=pmHM(next.checkOut)>pmHM(cur.checkIn)?jobs.reverse():[["check_out",cur.checkOut,""],jobs[0],["check_out","",next.checkOut]];
  for(const [eventType,expectedTime,time] of jobs) await api("admin_set_attendance_time",{employeeId,date,eventType,expectedTime,time,reason});
}

/* Per-employee quick clock straight from the dashboard attendance table. Same
   immutable admin_manual path as adminAttendanceDialog — server validates the
   Bangkok-date order/duplicates and records the acting Admin in the audit trail. */
function bangkokClockNow(){
  return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Bangkok",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date());
}
function patchDashboardClockRow(employeeId,eventType){
  const row=[...document.querySelectorAll("#page-dashboard [data-calendar]")].find(x=>x.dataset.calendar===employeeId);
  if(!row) return;
  const time=bangkokClockNow();
  const inTime=row.querySelector(".tc-clock-in b"), outTime=row.querySelector(".tc-clock-out b"), pill=row.querySelector(".tc-pill");
  const inBtn=row.querySelector("[data-checkin]"), outBtn=row.querySelector("[data-checkout]");
  row.classList.remove("tc-out","tc-in","tc-late","tc-done","is-offline","is-online","is-late","is-done");
  if(eventType==="check_in"){
    row.classList.add("tc-in","is-online");
    if(inTime) inTime.textContent=time;
    if(pill) pill.innerHTML="<i></i>กำลังทำงาน";
    if(inBtn) inBtn.disabled=true;
    if(outBtn) outBtn.disabled=false;
  }else{
    row.classList.add("tc-done","is-done");
    if(outTime) outTime.textContent=time;
    if(pill) pill.innerHTML="<i></i>ออกงานแล้ว";
    if(inBtn) inBtn.disabled=true;
    if(outBtn) outBtn.disabled=true;
  }
}
async function quickClock(employeeId, eventType, button){
  const emp=state.empById[employeeId]||(state.employees||[]).find(e=>e.id===employeeId);
  const label=eventType==="check_in"?"เช็กอิน":"เช็กเอาต์";
  if(!await confirmDialog(`ยืนยัน${label}`, `${label}ให้ <b>${esc(emp?.name||employeeId)}</b> (${esc(employeeId)}) ณ เวลาปัจจุบัน?<br><span class="sub">บันทึกโดย ${esc(state.reviewer||"Admin")} · แหล่งที่มา admin_manual ตรวจสอบย้อนหลังได้</span>`, {okText:`${label}ให้`})) return;
  try{
    const data=await withBtn(button,()=>api("admin_record_attendance",{employeeId,eventType,reviewer:state.reviewer||"Admin"}));
    toast(data.message||"บันทึกเวลาสำเร็จ","good");
    // Run after withBtn restores its loading state, so the new disabled/enabled
    // action state is not overwritten by the generic button helper.
    patchDashboardClockRow(employeeId,eventType);
  }catch(err){ toast(err.message,"bad"); }
}

function settingsDialog(s){
  const body=el(`<div></div>`);
  const freqField=el(`<div class="field"><label>รอบการจ่าย</label><select id="sFreq" style="width:100%;padding:9px 10px;border:1px solid #d9dcde;border-radius:8px;font:inherit">
    <option value="monthly">รายเดือน (เดือนละครั้ง)</option><option value="semimonthly">เดือนละ 2 ครั้ง</option><option value="weekly">รายสัปดาห์ (จ่ายทุกวันศุกร์)</option></select></div>`);
  body.append(freqField); freqField.querySelector("#sFreq").value=s.pay_frequency||"monthly";
  const payDayOpts=(sel)=>{ let o=`<option value="end"${String(sel)==="end"?" selected":""}>สิ้นเดือน</option>`;
    for(let d=1;d<=31;d++) o+=`<option value="${d}"${String(sel)===String(d)?" selected":""}>วันที่ ${d}</option>`; return o; };
  const g=el(`<div class="grid2"></div>`);
  g.append(
    field("วันจ่าย (หลัก)", `<select id="sPay1">${payDayOpts(s.pay_day_1||"end")}</select>`),
    field("วันจ่ายรอบ 2 (เฉพาะเดือนละ 2 ครั้ง)", `<select id="sPay2">${payDayOpts(s.pay_day_2||"15")}</select>`),
  );
  body.append(g);
  const weekly=el(`<div class="field" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px">
    <label class="check" style="margin:0"><input type="checkbox" id="sDailyWeekly" ${s.daily_weekly_pay==="true"?"checked":""}> พนักงานรายวัน: จ่ายเงินทุกสัปดาห์ (แยกจากรอบรายเดือน)</label>
    <div style="display:flex;align-items:center;gap:8px;margin-top:8px"><span class="sub">จ่ายทุกวัน</span>
      <select id="sDailyWeekday" style="padding:7px 10px;border:1px solid #d9dcde;border-radius:8px;font:inherit">${[["1","จันทร์"],["2","อังคาร"],["3","พุธ"],["4","พฤหัสบดี"],["5","ศุกร์"],["6","เสาร์"],["0","อาทิตย์"]].map(([v,n])=>`<option value="${v}"${String(s.daily_pay_weekday||"1")===v?" selected":""}>${n}</option>`).join("")}</select>
      <span class="sub">· จ่ายค่าแรง 7 วันก่อนวันจ่าย</span></div></div>`);
  body.append(weekly);
  const wd=el(`<div class="field"><label>วันทำงาน (เลือกวันที่พนักงานต้องมาทำงาน)</label><div id="sWd" style="display:flex;flex-wrap:wrap;gap:10px;margin-top:4px"></div></div>`);
  const set=new Set((s.workdays||"").split(",").filter(x=>x!==""));
  [["1","จันทร์"],["2","อังคาร"],["3","พุธ"],["4","พฤหัส"],["5","ศุกร์"],["6","เสาร์"],["0","อาทิตย์"]].forEach(([v,n])=>{
    wd.querySelector("#sWd").append(el(`<label class="check" style="margin:0"><input type="checkbox" value="${v}" ${set.has(v)?"checked":""}> ${n}</label>`));
  });
  body.append(wd);
  body.append(el(`<div style="border-top:1px solid var(--line);margin:14px 0 2px;padding-top:12px"></div>`));
  body.append(el(`<label class="check" style="margin:0"><input type="checkbox" id="sSso" ${String(s.sso_enabled).toLowerCase()==="true"?"checked":""}> หักประกันสังคมอัตโนมัติ</label>`));
  body.append(el(`<label class="check" style="margin:0 0 10px"><input type="checkbox" id="sSsoDaily" ${String(s.sso_daily_enabled).toLowerCase()==="true"?"checked":""}> หักประกันสังคมพนักงานรายวันด้วย <span class="sub">(ปิด = พนักงานรายวันไม่ถูกหัก)</span></label>`));
  const sg=el(`<div class="grid2" style="margin-top:8px"></div>`);
  sg.append(
    field("อัตราประกันสังคม (%)", `<input id="sSsoRate" type="number" min="0" max="100" step="0.5" value="${esc(s.sso_rate||"5")}">`),
    field("เพดานต่อเดือน (บาท)", `<label class="check" style="margin:0 0 6px"><input type="checkbox" id="sSsoCapAuto" ${ssoCapAuto(s)?"checked":""}> อัตโนมัติตามปี (750 → 875 ปี 2569 → 1,000 ปี 2572 → 1,150 ปี 2575)</label><input id="sSsoCap" type="number" min="0" step="1" value="${esc(s.sso_cap||"750")}" ${ssoCapAuto(s)?"disabled":""}>`),
    field("ค่าจ้างขั้นต่ำ/วัน (บาท)", `<input id="sMinWage" type="number" min="0" step="1" value="${esc(s.min_wage_daily||"")}" placeholder="เช่น 370">`, "ใช้เตือนเมื่อตั้งค่าจ้างต่ำกว่าขั้นต่ำของจังหวัด · เว้นว่าง = ปิด"),
  );
  body.append(sg);
  body.append(el(`<div style="border-top:1px solid var(--line);margin:14px 0 2px;padding-top:12px"><div class="label">โควตาวันลาต่อปี (วัน)</div></div>`));
  const qg=el(`<div class="grid2" style="margin-top:8px"></div>`);
  qg.append(
    field("ลาป่วย", `<input id="sQSick" type="number" min="0" step="1" value="${esc(s.quota_sick||"30")}">`),
    field("ลากิจ", `<input id="sQPer" type="number" min="0" step="1" value="${esc(s.quota_personal||"6")}">`),
  );
  body.append(qg);
  body.append(el(`<div style="border-top:1px solid var(--line);margin:14px 0 2px;padding-top:12px"><div class="label">เวลาทำงาน / OT</div></div>`));
  const tg=el(`<div class="grid2" style="margin-top:8px"></div>`);
  tg.append(
    field("เวลาเข้างาน", `<input id="sShift" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(normaliseTime(s.shift_start,"09:00"))}">`),
    field("เวลาเลิกงาน", `<input id="sShiftEnd" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(normaliseTime(s.shift_end,"18:00"))}">`),
    field("ผ่อนผันสาย (นาที)", `<input id="sGrace" type="number" min="0" step="1" value="${esc(s.shift_grace_min||"5")}">`),
    field("รายเดือนขาดงาน", `<select id="sAbsent"><option value="half">หักค่าจ้างครึ่งวัน ต่อวันที่ขาด</option><option value="false"${String(s.absence_deduct_wage)==="false"?" selected":""}>ไม่หักเงินเดือน</option><option value="true"${String(s.absence_deduct_wage)==="true"?" selected":""}>หักเต็มวัน รวมลาเกินสิทธิ์</option></select>`, "ขาดงานแล้วเดือนนั้นไม่ได้เบี้ยขยัน · ไม่มาทำงานเลยทั้งเดือน ไม่จ่ายเงินเดือน · รายวันได้ค่าจ้างเฉพาะวันที่มา"),
    field("เมื่อมาสาย", `<select id="sLate"><option value="false">ไม่หักค่าจ้าง ตัดที่เบี้ยขยัน</option><option value="true"${String(s.late_deduct_wage)==="true"?" selected":""}>หักค่าจ้างตามนาทีที่สาย และไม่ได้เบี้ยขยัน</option></select>`, "สายเกินเวลาผ่อนผันครั้งเดียว เดือนนั้นไม่ได้เบี้ยขยัน · รายชั่วโมงได้ค่าจ้างตามเวลาที่ทำจริงเหมือนเดิม"),
    field("พักเที่ยง (นาที)", `<input id="sLunch" type="number" min="0" step="5" value="${esc(s.lunch_break_min||"60")}">`),
    field("เริ่มคิด OT เมื่อเกิน (ชม.)", `<input id="sOtTh" type="number" min="1" max="24" step="0.5" value="${esc(s.ot_threshold_hours||"8")}">`),
    field("ปัดเศษ OT", `<select id="sOtRound"><option value="hour"${(s.ot_rounding||"hour")==="hour"?" selected":""}>นับเฉพาะชั่วโมงเต็ม (1:40 → 1:00)</option><option value="half"${s.ot_rounding==="half"?" selected":""}>ปัดลงทีละ 30 นาที (1:40 → 1:30)</option><option value="none"${s.ot_rounding==="none"?" selected":""}>ไม่ปัด (ตามนาทีจริง)</option></select>`, "ตอนคิดเงินใช้กติกานี้ด้วย เศษที่ไม่ครบไม่ได้ค่า OT"),
    field("วันตัดรอบ OT (เดือนถัดไป)", `<input id="sOtCut" type="number" min="0" max="31" step="1" value="${esc(s.ot_cutoff_day||"0")}">`, "0 = ไม่ตัดรอบ · เช่น 3 = OT ของเดือนก่อนต้องอนุมัติภายในวันที่ 3"),
    field("เตือนก่อนเข้างาน (นาที)", `<input id="sRemBef" type="number" min="0" step="1" value="${esc(s.remind_before_min||"15")}">`),
    field("เตือนเช็กเอาต์หลังเลิก (นาที)", `<input id="sRemOut" type="number" min="0" step="1" value="${esc(s.remind_checkout_after_min||"10")}">`),
  );
  body.append(tg);
  body.append(el(`<label class="check" style="margin-top:8px"><input type="checkbox" id="sHolOt" ${String(s.holiday_ot_enabled).toLowerCase()==="true"?"checked":""}> คิด OT เมื่อทำงานวันหยุด (ทั้งวันเป็น OT)</label>`));
  const shortField=el(`<div class="field" style="margin-top:12px"><label>เมื่อทำงานไม่ครบกะ (น้อยกว่าเวลามาตรฐานต่อวัน)</label><select id="sShort" style="width:100%;padding:9px 10px;border:1px solid #d9dcde;border-radius:8px;font:inherit">
    <option value="none">ไม่ตัด — จ่ายเต็มตามปกติ (ค่าเริ่มต้น)</option>
    <option value="deduct_wage">ตัดค่าแรงตามสัดส่วนชั่วโมงที่ขาด</option>
    <option value="trim_ot">ไม่ตัดค่าแรง แต่หัก OT เท่าชั่วโมงที่ขาด</option>
  </select><div class="sub" style="margin-top:6px">ใช้กับพนักงานทุกคน · ตรวจผลรายคนได้ที่หน้าตรวจเวลา</div></div>`);
  shortField.querySelector("#sShort").value=s.payroll_shortfall_policy||"none";
  body.append(shortField);
  // Settings are global. State the scope before save so Finance can decide
  // without opening each employee record or re-running payroll first.
  const impact=el(`<div class="notice blue" id="settingsImpact" style="margin-top:12px"><div></div></div>`);
  body.append(impact);
  const updateImpact=()=>{
    const active=(state.employees||[]).filter(e=>String(e.status||"active").toLowerCase()==="active").length;
    const workdays=[...body.querySelectorAll('#sWd input:checked')].map(c=>c.value);
    const ssoOn=$("#sSso",body).checked;
    const shortLabel={none:"ไม่ตัดค่าแรง",deduct_wage:"ตัดค่าแรงตามสัดส่วน",trim_ot:"ตัด OT ตามชั่วโมงที่ขาด"}[$("#sShort",body).value]||"—";
    impact.firstElementChild.innerHTML=`<b>ผลกระทบก่อนบันทึก</b><br><span class="sub">มีผลกับพนักงานที่ใช้งาน ${fmtInt(active)} คน · วันทำงาน ${fmtInt(workdays.length)} วัน/สัปดาห์ · ประกันสังคม ${ssoOn?"เปิด":"ปิด"} · ไม่ครบกะ: ${esc(shortLabel)}<br>มาสายเกินเวลาผ่อนผัน = ${$("#sLate",body).value==="true"?"หักค่าจ้างตามนาทีที่สาย และไม่ได้เบี้ยขยัน":"ไม่หักค่าจ้าง ตัดที่เบี้ยขยัน"}${$("#sShort",body).value==="deduct_wage"?" (แต่เวลาที่ขาดยังถูกตัดตามกติกาไม่ครบกะ)":""} · การเปลี่ยนแปลงจะใช้ในการคำนวณใบลงเวลาครั้งถัดไป และไม่แก้สลิปที่ออกไปแล้ว</span>`;
  };
  body.querySelectorAll("input,select").forEach(control=>control.addEventListener("change",updateImpact));
  updateImpact();
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">บันทึก</button>`);
  save.onclick=()=>withBtn(save, async ()=>{
    const workdays=[...body.querySelectorAll('#sWd input:checked')].map(c=>c.value).join(",");
    try{ await api("admin_save_settings",{settings:{pay_frequency:$("#sFreq").value, pay_day_1:$("#sPay1").value.trim(), pay_day_2:$("#sPay2").value.trim(), workdays,
        daily_weekly_pay:String($("#sDailyWeekly").checked), daily_pay_weekday:$("#sDailyWeekday").value,
        sso_enabled:$("#sSso").checked, sso_daily_enabled:$("#sSsoDaily").checked, sso_rate:$("#sSsoRate").value, sso_cap:$("#sSsoCap").value, sso_cap_auto:$("#sSsoCapAuto").checked, min_wage_daily:$("#sMinWage").value.trim(),
        quota_sick:$("#sQSick").value, quota_personal:$("#sQPer").value,
        shift_start:$("#sShift").value, shift_end:$("#sShiftEnd").value, shift_grace_min:$("#sGrace").value, lunch_break_min:$("#sLunch").value, ot_threshold_hours:$("#sOtTh").value, ot_rounding:$("#sOtRound").value, ot_cutoff_day:$("#sOtCut").value, holiday_ot_enabled:$("#sHolOt").checked, payroll_shortfall_policy:$("#sShort").value, late_deduct_wage:$("#sLate").value, absence_deduct_wage:$("#sAbsent").value,
        remind_before_min:$("#sRemBef").value, remind_checkout_after_min:$("#sRemOut").value}});
      closeModal(); toast("บันทึกการตั้งค่าแล้ว","good"); renderOwner();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("ตั้งค่าการจ่ายเงินเดือน", body, [cancel, save]);
}

function workScheduleDialog(s){
  const body=el(`<div><div class="notice blue">การตั้งค่านี้ใช้กับพนักงานทุกคน: การแจ้งเตือน, ปฏิทิน, สถานะสาย และเงื่อนไข OT · ใครเข้าออกคนละเวลา ตั้งรายคนได้ที่หน้าพนักงาน</div></div>`);
  const days=new Set(String(s.workdays||"1,2,3,4,5").split(","));
  const dayWrap=el(`<div class="field"><label>วันทำงานประจำ</label><div id="wsDays" style="display:flex;flex-wrap:wrap;gap:8px"></div></div>`);
  [["1","จันทร์"],["2","อังคาร"],["3","พุธ"],["4","พฤหัส"],["5","ศุกร์"],["6","เสาร์"],["0","อาทิตย์"]].forEach(([value,label])=>dayWrap.querySelector("#wsDays").append(el(`<label class="check" style="margin:0"><input type="checkbox" value="${value}" ${days.has(value)?"checked":""}> ${label}</label>`)));
  body.append(dayWrap);
  const grid=el(`<div class="grid2"></div>`);
  grid.append(
    field("เวลาเข้างาน", `<input id="wsStart" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(normaliseTime(s.shift_start,"09:00"))}">`),
    field("เวลาเลิกงาน", `<input id="wsEnd" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(normaliseTime(s.shift_end,"18:00"))}">`),
    field("ผ่อนผันสาย (นาที)", `<input id="wsGrace" type="number" min="0" max="180" step="1" value="${esc(s.shift_grace_min||"5")}">`),
    field("พักกลางวัน (นาที)", `<input id="wsLunch" type="number" min="0" max="240" step="5" value="${esc(s.lunch_break_min||"60")}">`),
    field("เริ่มคิด OT เมื่อทำงานเกิน (ชม.)", `<input id="wsOt" type="number" min="1" max="24" step="0.5" value="${esc(s.ot_threshold_hours||"8")}">`),
    field("เตือนก่อนเข้างาน (นาที)", `<input id="wsBefore" type="number" min="0" max="240" step="1" value="${esc(s.remind_before_min||"15")}">`),
    field("เตือนเช็กเอาต์หลังเลิก (นาที)", `<input id="wsAfter" type="number" min="0" max="240" step="1" value="${esc(s.remind_checkout_after_min||"10")}">`),
  );
  body.append(grid);
  body.append(el(`<label class="check"><input id="wsHolidayOt" type="checkbox" ${String(s.holiday_ot_enabled).toLowerCase()==="true"?"checked":""}> ทำงานวันหยุดให้คิดเป็น OT ทั้งวัน</label>`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">บันทึกกะงาน</button>`);
  save.onclick=()=>withBtn(save, async()=>{
    const workdays=[...body.querySelectorAll("#wsDays input:checked")].map(input=>input.value).join(",");
    if(!workdays){ toast("เลือกวันทำงานอย่างน้อย 1 วัน","bad"); return; }
    try{
      await api("admin_save_settings",{settings:{workdays,shift_start:$("#wsStart",body).value,shift_end:$("#wsEnd",body).value,shift_grace_min:$("#wsGrace",body).value,lunch_break_min:$("#wsLunch",body).value,ot_threshold_hours:$("#wsOt",body).value,holiday_ot_enabled:$("#wsHolidayOt",body).checked,remind_before_min:$("#wsBefore",body).value,remind_checkout_after_min:$("#wsAfter",body).value}});
      closeModal(); toast("บันทึกกะงานแล้ว","good"); if(state.page==="dashboard"){ softReload(); return; } loadSettingsCommandSummary(); loadWorkRulesSummary();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("แก้ไขเวลาทำงาน",body,[cancel,save]);
}

async function lockFromOwner(p){
  if(!await prelockChecklist({start:p.start,end:p.end})) return;
  if(!await preIssueReview({start:p.start,end:p.end}))return;
  if(!await confirmDialog("ออกสลิปเงินเดือน", `ออกสลิป <b>${fmtDate(p.start)} – ${fmtDate(p.end)}</b> และเก็บยอดนี้ไว้ถาวร?<br>หลังออกสลิปแล้วจะแก้ไขไม่ได้ (เป็นการบันทึกยอด ไม่ใช่การจ่ายเงินจริง)`, {okText:"ออกสลิป"})) return;
  try{ const d=await api("admin_lock_payroll",{startDate:p.start, endDate:p.end, lockedBy:state.reviewer||"Admin", ...payGroupArg()});
    toast("ออกสลิปแล้ว: "+d.payrollId,"good"); loadPayrollHistory();
  }catch(err){ toast(err.message,"bad"); }
}

async function loadSites(){
  const tb=$("#siteRows"); if(!tb) return;
  try{
    const d=await api("admin_list_sites"); const sites=(d.sites||[]).slice().sort((a,b)=>Number(b.active)-Number(a.active));
    const archived=sites.filter(st=>!st.active).length;
    const table=tb.closest("table");
    document.getElementById("showArchivedSites")?.remove();
    if(archived){
      const toggle=el(`<button id="showArchivedSites" class="btn sub sm" aria-expanded="false">จุดที่ลบแล้ว (${archived}) · ดูเพื่อกู้คืน</button>`);
      table.before(toggle);
      toggle.onclick=()=>{
        const show=toggle.getAttribute("aria-expanded")!=="true";
        toggle.setAttribute("aria-expanded",String(show));
        tb.querySelectorAll(".site-off").forEach(row=>row.hidden=!show);
      };
    }
    tb.innerHTML = sites.length? sites.map((st,i)=>`<tr data-si="${i}" ${st.active?"":"hidden"} class="${st.active?"":"site-off"}">
      <td class="person"><div class="site-name-cell"><span class="site-pin" aria-hidden="true"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/></svg></span><span class="site-name-txt"><b>${esc(st.name||st.siteId)}</b><span class="sub">${esc(st.siteId)} · ${st.lat}, ${st.lng}</span></span></div></td>
      <td class="num"><span class="radius-badge">${fmtInt(st.radius)} ม.</span></td>
      <td>${st.active?'<span class="badge good"><span class="dot"></span>ใช้งาน</span>':'<span class="badge grey">ปิด</span>'}</td>
      <td><div class="row-actions"><button class="btn sub sm" data-sedit="${i}">แก้ไข</button><button class="btn sub sm" data-stoggle="${i}">${st.active?"ลบจุด":"กู้คืน"}</button></div></td></tr>`).join("")
      : `<tr><td colspan="4"><div class="empty">ยังไม่มีจุดเช็กอิน — กด “เพิ่มจุดเช็กอิน”</div></td></tr>`;
    tb.querySelectorAll("[data-stoggle]").forEach(b=>b.onclick=()=>{const st=sites[+b.dataset.stoggle];toggleSite(st,!st.active);});
    tb.querySelectorAll("[data-sedit]").forEach(b=>b.onclick=()=>siteDialog(sites[+b.dataset.sedit]));
    tb.querySelectorAll("tr[data-si]").forEach(tr=>{ const st=sites[+tr.dataset.si];
      attachRowMenu(tr, [{label:"แก้ไขจุด", fn:()=>siteDialog(st)}, st.active?{label:"ปิดใช้งานจุดนี้", danger:true, fn:()=>toggleSite(st,false)}:{label:"เปิดใช้งาน", fn:()=>toggleSite(st,true)}]); });
    attachSort($("#siteTable"));
  }catch(err){ tb.innerHTML=`<tr><td colspan="5"><div class="empty">${esc(err.message)}</div></td></tr>`; }
}
async function toggleSite(st,active){
  const last = document.querySelectorAll("#siteRows tr[data-si]:not(.site-off)").length===1;
  if(!active && !await confirmDialog("ลบจุดลงเวลา",`พนักงานจะใช้จุด <b>${esc(st.name||st.siteId)}</b> เช็กอินและเช็กเอาต์ไม่ได้อีก ประวัติเดิมยังอยู่และกู้คืนจุดนี้ได้${last?"<br><b>นี่เป็นจุดสุดท้าย พนักงานที่ต้องเช็กพิกัดจะลงเวลาไม่ได้จนกว่าจะเพิ่มหรือกู้คืนจุด</b>":""}`,{danger:true,okText:"ลบจุด"})) return;
  try{ await api("admin_save_site",{siteId:st.siteId, name:st.name, lat:st.lat, lng:st.lng, radius:st.radius, active});
    toast(active?"เปิดใช้งานจุดแล้ว":"ปิดใช้งานจุดแล้ว","good"); loadSites();
  }catch(err){ toast(err.message,"bad"); }
}
function siteDialog(site){
  const isNew=!site;
  const body=el(`<div></div>`);
  body.append(field("ชื่อพื้นที่ / สาขา", `<input id="tName" type="text" value="${esc(site?site.name:"")}" placeholder="เช่น สาขาสีลม">`));
  body.append(field("รหัสจุด", `<input id="tSite" type="text" value="${esc(site?site.siteId:("SITE-"+Date.now().toString(36).toUpperCase().slice(-5)))}" ${site?"readonly":""}>`, isNew?"ตั้งอัตโนมัติให้แล้ว แก้ได้":"แก้ไม่ได้หลังสร้าง"));
  const g=el(`<div class="grid2"></div>`);
  g.append(field("ละติจูด", `<input id="tLat" type="text" value="${site?site.lat:""}">`), field("ลองจิจูด", `<input id="tLng" type="text" value="${site?site.lng:""}">`));
  body.append(g);
  body.append(field("รัศมีอนุญาต (เมตร)", `<input id="tRad" type="number" min="1" value="${site?site.radius:200}">`, "พนักงานต้องอยู่ในรัศมีนี้ถึงจะเช็กอินผ่าน"));
  const paste=field("วางพิกัดจาก Google Maps", `<input id="tPaste" type="text" placeholder="13.7629, 100.5582">`, "คัดลอกพิกัดจาก Google Maps มาวาง ระบบเติมละติจูดและลองจิจูดให้เอง");
  body.append(paste);
  paste.querySelector("#tPaste").oninput=(e)=>{ const m=/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(e.target.value); if(m){ body.querySelector("#tLat").value=m[1]; body.querySelector("#tLng").value=m[2]; } };
  // Map picker (owner request 2026-12-14): most shop owners don't know what
  // lat/long are. Click the map or drag the pin; the fields above stay as the
  // source of truth and are filled automatically.
  const mapBox=el(`<div class="site-map-picker"><div class="site-map-tools"><input id="tMapQ" type="search" placeholder="ค้นหาสถานที่ เช่น ตลาดนัดจตุจักร" aria-label="ค้นหาสถานที่บนแผนที่"><button type="button" class="btn sub sm" id="tMapFind">ค้นหา</button><button type="button" class="btn sub sm" id="tMapHere">ตำแหน่งปัจจุบัน</button></div><div id="tMap" class="site-map" role="application" aria-label="แผนที่เลือกจุดเช็กอิน"><div class="site-map-loading">กำลังโหลดแผนที่…</div></div><div class="hint" id="tMapHint">คลิกบนแผนที่ หรือลากหมุด เพื่อวางจุดเช็กอิน · วงกลม = รัศมีที่เช็กอินได้</div></div>`);
  body.insertBefore(mapBox, g);
  setTimeout(()=>initSiteMapPicker(body, mapBox), 0);
  if(!isNew) body.append(el(`<label class="check" style="margin-top:8px"><input type="checkbox" id="tActive" ${site.active?"checked":""}> เปิดใช้งานจุดนี้</label>`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn ok">บันทึก</button>`);
  save.onclick=()=>withBtn(save, async ()=>{
    const lat=parseFloat(body.querySelector("#tLat").value), lng=parseFloat(body.querySelector("#tLng").value), radius=parseFloat(body.querySelector("#tRad").value);
    // #7 — point to the exact field that is wrong (name empty / bad coords /
    // bad radius) and focus it, instead of a single generic "fill everything".
    const bad=(sel,msg)=>fieldBad(sel,msg,body);
    if(!body.querySelector("#tName").value.trim()){ bad("#tName","กรอกชื่อพื้นที่ / สาขา"); return; }
    if(!body.querySelector("#tSite").value.trim()){ bad("#tSite","กรอกรหัสจุด"); return; }
    if(isNaN(lat)||lat<-90||lat>90){ bad("#tLat","ละติจูดไม่ถูกต้อง (ต้องอยู่ระหว่าง -90 ถึง 90) — วางพิกัดจาก Google Maps ได้"); return; }
    if(isNaN(lng)||lng<-180||lng>180){ bad("#tLng","ลองจิจูดไม่ถูกต้อง (ต้องอยู่ระหว่าง -180 ถึง 180)"); return; }
    if(!(radius>0)){ bad("#tRad","รัศมีต้องมากกว่า 0 เมตร"); return; }
    try{ await api("admin_save_site",{siteId:body.querySelector("#tSite").value.trim(), name:body.querySelector("#tName").value.trim(), lat, lng, radius, active: isNew?true:body.querySelector("#tActive").checked});
      closeModal(); toast("บันทึกจุดเช็กอินแล้ว","good"); loadSites(); if(state.page==="dashboard") softReload();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal(isNew?"เพิ่มจุดเช็กอิน":"แก้ไขจุดเช็กอิน", body, [cancel, save]);
}

let _leafletLoading=null;
function loadLeaflet(){
  if(window.L) return Promise.resolve(window.L);
  if(_leafletLoading) return _leafletLoading;
  _leafletLoading=new Promise((resolve,reject)=>{
    const css=document.createElement("link"); css.rel="stylesheet"; css.href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; css.integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY="; css.crossOrigin=""; document.head.append(css);
    const js=document.createElement("script"); js.src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; js.integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="; js.crossOrigin="";
    js.onload=()=>resolve(window.L); js.onerror=()=>{ _leafletLoading=null; reject(new Error("โหลดแผนที่ไม่สำเร็จ")); };
    document.head.append(js);
  });
  return _leafletLoading;
}
async function initSiteMapPicker(body, box){
  const hint=box.querySelector("#tMapHint"), host=box.querySelector("#tMap");
  let L;
  try{ L=await loadLeaflet(); }catch(err){ host.innerHTML=`<div class="site-map-loading">${esc(err.message)} — ใช้ช่องพิกัดด้านล่างแทนได้</div>`; return; }
  if(!host.isConnected) return;
  host.innerHTML="";
  const latEl=body.querySelector("#tLat"), lngEl=body.querySelector("#tLng"), radEl=body.querySelector("#tRad");
  const cur=()=>{ const a=parseFloat(latEl.value), b=parseFloat(lngEl.value); return isFinite(a)&&isFinite(b)?[a,b]:null; };
  const start=cur()||[13.7563,100.5018];
  const map=L.map(host,{zoomControl:true}).setView(start, cur()?17:11);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:"© OpenStreetMap"}).addTo(map);
  let marker=null, circle=null;
  const place=(lat,lng,{pan=false,write=true}={})=>{
    const r=Math.max(1,parseFloat(radEl.value)||200);
    if(!marker){ marker=L.marker([lat,lng],{draggable:true}).addTo(map); marker.on("dragend",()=>{ const p=marker.getLatLng(); place(p.lat,p.lng); }); }
    else marker.setLatLng([lat,lng]);
    if(!circle) circle=L.circle([lat,lng],{radius:r,color:"#365600",weight:1.5,fillOpacity:.12}).addTo(map); else circle.setLatLng([lat,lng]).setRadius(r);
    if(write){ latEl.value=lat.toFixed(6); lngEl.value=lng.toFixed(6); latEl.removeAttribute("aria-invalid"); lngEl.removeAttribute("aria-invalid"); }
    if(pan) map.setView([lat,lng], Math.max(map.getZoom(),17));
    hint.textContent=`จุดเช็กอิน: ${lat.toFixed(6)}, ${lng.toFixed(6)} · รัศมี ${Math.round(r)} เมตร · ลากหมุดเพื่อขยับได้`;
  };
  if(cur()) place(start[0],start[1],{write:false});
  map.on("click",e=>place(e.latlng.lat,e.latlng.lng));
  const syncFromFields=()=>{ const p=cur(); if(p) place(p[0],p[1],{pan:true,write:false}); };
  latEl.addEventListener("change",syncFromFields); lngEl.addEventListener("change",syncFromFields);
  body.querySelector("#tPaste")?.addEventListener("input",()=>setTimeout(syncFromFields,0));
  radEl.addEventListener("input",()=>{ if(circle) circle.setRadius(Math.max(1,parseFloat(radEl.value)||1)); const p=cur(); if(p) place(p[0],p[1],{write:false}); });
  box.querySelector("#tMapHere").onclick=()=>{
    if(!navigator.geolocation){ toast("เบราว์เซอร์นี้หาตำแหน่งไม่ได้","bad"); return; }
    hint.textContent="กำลังหาตำแหน่งปัจจุบัน…";
    navigator.geolocation.getCurrentPosition(p=>place(p.coords.latitude,p.coords.longitude,{pan:true}), ()=>{ hint.textContent="หาตำแหน่งไม่ได้ (ไม่ได้อนุญาตตำแหน่ง) — คลิกบนแผนที่แทน"; },{enableHighAccuracy:true,timeout:10000});
  };
  const find=async()=>{
    const q=box.querySelector("#tMapQ").value.trim(); if(!q) return;
    hint.textContent="กำลังค้นหา…";
    try{
      const r=await fetch("https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=th&accept-language=th&q="+encodeURIComponent(q));
      const list=await r.json();
      if(!list.length){ hint.textContent="ไม่พบสถานที่นี้ — ลองชื่ออื่น หรือคลิกบนแผนที่"; return; }
      map.setView([+list[0].lat,+list[0].lon],17);
      hint.textContent=`พบ: ${list[0].display_name.split(",").slice(0,3).join(",")} — คลิกจุดที่ร้านอยู่จริงเพื่อวางหมุด`;
    }catch(_){ hint.textContent="ค้นหาไม่สำเร็จ — คลิกบนแผนที่แทน"; }
  };
  box.querySelector("#tMapFind").onclick=find;
  box.querySelector("#tMapQ").onkeydown=e=>{ if(e.key==="Enter"){ e.preventDefault(); find(); } };
  setTimeout(()=>map.invalidateSize(),150);
}

const ADV_BADGE={pending:"blue",approved:"",paid:"amber",settled:"grey",rejected:"red"};
const ADV_LABEL={pending:"รออนุมัติ",approved:"อนุมัติแล้ว · รอจ่ายเงิน",paid:"จ่ายแล้ว · รอตรวจในเงินเดือน",settled:"หักจากเงินเดือนแล้ว",rejected:"ปฏิเสธ"};
// Repayment overview: everyone with money still owed (or just finished), how
// many installments are repaid, what is left, and what the next payroll takes.
function advanceRepaySummary(adv){
  const rows=(adv||[]).filter(a=>a.status==="paid"||a.status==="settled").sort((x,y)=>(y.remaining||0)-(x.remaining||0)||String(x.employeeId).localeCompare(y.employeeId));
  if(!rows.length) return "";
  const owed=rows.filter(a=>a.status==="paid"&&a.remaining>0);
  const totalLeft=owed.reduce((t,a)=>t+Number(a.remaining||0),0), nextTotal=owed.reduce((t,a)=>t+Number(a.nextAmount||0),0);
  const body=rows.map(a=>{
    const n=a.installments||1, done=Math.min(a.paidCount||0,n), repaid=Math.max(0,Number(a.amount||0)-Number(a.remaining||0));
    const last=(a.repayments||[]).slice(-1)[0];
    const finished=a.status==="settled"||a.remaining<=0;
    return `<tr><td class="person">${esc(a.name||empName(a.employeeId))}<span class="sub">${esc(a.employeeId)}</span></td>
      <td class="num">${fmtBaht(a.amount)}</td>
      <td><div class="repay-bar" role="img" aria-label="คืนแล้ว ${done} จาก ${n} งวด">${Array.from({length:n},(_,i)=>`<i class="${i<done?"hit":""}"></i>`).join("")}</div><small>คืนแล้ว <b>${done}/${n}</b> งวด</small></td>
      <td class="num">${fmtBaht(repaid)}</td><td class="num"><b>${fmtBaht(finished?0:a.remaining)}</b></td>
      <td class="num">${finished?'<span class="badge good">คืนครบ</span>':fmtBaht(a.nextAmount)}</td>
      <td>${last?`${fmtBaht(last.amount)}<span class="sub" style="display:block" title="${esc(last.payrollId||"")}">งวดสิ้นสุด ${last.end?fmtDate(last.end):"—"}</span>`:'<span class="sub">ยังไม่เคยหัก</span>'}</td></tr>`;
  }).join("");
  return `<div class="panel advance-repay"><div class="head"><div><h2>สรุปการคืนเงินเบิก</h2><span class="sub">ค้างคืน ${fmtInt(owed.length)} รายการ · คงเหลือรวม <b>${fmtBaht(totalLeft)}</b> · งวดเงินเดือนถัดไปหักรวม <b>${fmtBaht(nextTotal)}</b></span></div></div>
    <div class="body flush"><table><thead><tr><th>พนักงาน</th><th class="num">ยอดเบิก</th><th>ความคืบหน้า</th><th class="num">คืนแล้ว</th><th class="num">คงเหลือ</th><th class="num">งวดถัดไป</th><th>หักล่าสุด</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}
async function renderAdvances(){
  const node=$("#page-advances"); skeleton(node);
  setRouteShell(node,"advances");
  try{
    const data=await api("admin_list_advances");
    const adv=data.advances||[];
    const pending=adv.filter(a=>a.status==="pending"), approved=adv.filter(a=>a.status==="approved"), paid=adv.filter(a=>a.status==="paid");
    const sum=(arr)=>arr.reduce((s,a)=>s+Number(a.status==="paid" ? a.remaining ?? a.amount : a.amount),0);
    const lockedNow={};
    for(const a of adv){
      if(a.status==="paid"&&Number(a.remaining||0)>0) (lockedNow[a.employeeId]||={name:a.name,owed:0,req:false}).owed+=Number(a.remaining||0);
      else if(a.status==="pending"||a.status==="approved") (lockedNow[a.employeeId]||={name:a.name,owed:0,req:false}).req=true;
    }
    const advLockedHtml=Object.keys(lockedNow).length?`<div style="margin-top:6px">ตอนนี้เบิกใหม่ไม่ได้: ${Object.values(lockedNow).map(x=>`<b>${esc(x.name)}</b> (${x.owed>0?"ค้าง "+fmtBaht(x.owed):"มีคำขอค้าง"})`).join(" · ")}</div>`:"";
    node.innerHTML=`
      ${groupTabsHtml("advances")}
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">รายการหักเงินเดือน</div><h2>เงินล่วงหน้าพนักงาน</h2><p>อนุมัติ จ่าย และตรวจผลกระทบก่อนออกสลิปจากตารางเดียว</p></div><div class="directory-count"><b>${fmtInt(pending.length+approved.length)}</b> รายการต้องดำเนินการ</div></div>
      <details class="rule-note"><summary>ดูกติกา${Object.keys(lockedNow).length?` · ตอนนี้เบิกใหม่ไม่ได้ ${fmtInt(Object.keys(lockedNow).length)} คน`:""}</summary>
      <div class="notice amber">กติกา: พนักงานต้อง<b>หักเงินเบิกเดิมครบ</b>และไม่มีคำขอค้าง จึงขอเบิกใหม่ได้ · เจ้าของข้ามได้โดยระบุเหตุผล${advLockedHtml}</div>
      <div class="notice blue">ขั้นตอน: <b>อนุมัติ</b> → <b>บันทึกจ่ายแล้ว</b> → <b>ตรวจยอดหักในเงินเดือน</b> → ออกสลิป · แบ่งคืนได้ 1–10 งวด ระบบหักงวดละเท่ากันทุกครั้งที่ออกสลิปเงินเดือน และเปลี่ยนเป็น “คืนครบ” เมื่อหักครบ</div>
      </details>
      <div class="cards">
        <div class="card"><div class="label">รออนุมัติ</div><div class="value">${fmtInt(pending.length)}</div><div class="note ${pending.length?"bad":""}">${fmtBaht(sum(pending))}</div></div>
        <div class="card"><div class="label">อนุมัติแล้ว รอจ่ายเงิน</div><div class="value">${fmtBaht(sum(approved))}</div><div class="note">${fmtInt(approved.length)} รายการ</div></div>
        <div class="card"><div class="label">ค้างคืน · หักผ่านเงินเดือน</div><div class="value">${fmtBaht(sum(paid))}</div><div class="note">${fmtInt(paid.length)} รายการ · ยอดคงเหลือที่ยังไม่ได้หัก</div></div>
        <div class="card"><div class="label">คำขอทั้งหมด</div><div class="value">${fmtInt(adv.length)}</div><div class="note">ทุกสถานะ</div></div>
      </div>
      <div class="panel"><div class="head"><div><h2>รายการเงินเบิก</h2><span class="sub">เรียงรายการที่ต้องดำเนินการก่อน</span></div><div class="spacer"></div><button class="btn ok sm" id="newAdvance">+ บันทึกเงินเบิก</button><div class="toolbar" id="advFilters" style="gap:4px"><button class="btn sm active" data-adv-filter="action">ต้องดำเนินการ ${fmtInt(pending.length+approved.length)}</button><button class="btn sub sm" data-adv-filter="all">ทั้งหมด ${fmtInt(adv.length)}</button></div></div>
        <div class="body flush"><table>
          <thead><tr><th>พนักงาน</th><th class="num">จำนวน</th><th>เหตุผล</th><th>วันที่ขอ</th><th>ผลกระทบเงินเดือน</th><th>สถานะ</th><th></th></tr></thead>
          <tbody id="advRows"></tbody></table></div>
      </div>
      ${advanceRepaySummary(adv)}`;
    // Rule (2026-12-20): a new advance waits until the old one is cleared.
    const lockBy={}, owedBy={};
    for(const a of adv) if(a.status==="paid"&&Number(a.remaining||0)>0) owedBy[a.employeeId]=(owedBy[a.employeeId]||0)+Number(a.remaining||0);
    for(const a of adv) if(a.status==="pending"||a.status==="approved") lockBy[a.employeeId]="ยังเบิกใหม่ไม่ได้ · มีคำขอค้าง";
    for(const [id,owed] of Object.entries(owedBy)) lockBy[id]=`ยังเบิกใหม่ไม่ได้ · ค้าง ${fmtBaht(owed)}`;
    const tb=$("#advRows");
    const drawAdv=(filter=state.advFilter||"action")=>{ state.advFilter=filter;
      $("#advFilters").querySelectorAll("[data-adv-filter]").forEach(b=>b.classList.toggle("active",b.dataset.advFilter===filter));
      const rows=filter==="action"?adv.filter(a=>a.status==="pending"||a.status==="approved"):adv;
      tb.innerHTML=rows.length? rows.map(a=>{
      const acts=[];
      if(a.status==="pending"){ acts.push(`<button class="btn ok sm" data-payap="${esc(a.advanceId)}">อนุมัติและจ่ายแล้ว</button>`); acts.push(`<button class="btn sub sm" data-ap="${esc(a.advanceId)}">อนุมัติ ยังไม่จ่าย</button>`); acts.push(`<button class="btn danger sm" data-rj="${esc(a.advanceId)}">ปฏิเสธ</button>`); }
      if(a.status==="approved"){ acts.push(`<button class="btn sm" data-paid="${esc(a.advanceId)}">บันทึกจ่ายแล้ว</button>`); }
      if(a.status==="paid"&&Number(a.remaining||0)>0){ acts.push(`<button class="btn sm" data-cash="${esc(a.advanceId)}">คืนเงินสด</button>`); }
      const payrollImpact=a.status==="paid"?"แสดงเป็นยอดหักเมื่อคิดเงินเดือน ก่อนออกสลิป":a.status==="settled"?"หักจากเงินเดือนแล้ว":a.status==="approved"?"ยังไม่กระทบจนกว่าจะบันทึกจ่าย":"ยังไม่กระทบเงินเดือน";
      const lock=lockBy[a.employeeId];
      return `<tr data-adv="${esc(a.advanceId)}"><td class="person">${esc(a.name)}<span class="sub">${esc(a.employeeId)}</span>${lock?`<span class="badge red" style="margin-top:3px" title="กติกา: เคลียร์ของเดิมก่อนจึงเบิกใหม่ได้">${esc(lock)}</span>`:""}</td>
        <td class="num"><b>${fmtBaht(a.amount)}</b></td><td>${esc(a.reason||"—")}</td><td>${fmtDate(a.requestDate)}</td>
        <td><b>${a.paidCount||0}/${a.installments||1} งวด</b> ${a.status==="paid"?`· คงเหลือ ${fmtBaht(a.remaining)} · งวดถัดไป ${fmtBaht(a.nextAmount)}`:""}<span class="sub">${payrollImpact}</span></td>
        <td><span class="badge ${ADV_BADGE[a.status]||"grey"}">${ADV_LABEL[a.status]||a.status}</span></td>
        <td><div class="row-actions">${acts.join("")}</div></td></tr>`;
      }).join("") : `<tr><td colspan="7"><div class="empty">ไม่มีรายการในสถานะนี้</div></td></tr>`;
      tb.querySelectorAll("[data-ap]").forEach(b=>b.onclick=()=>decideAdvance(b.dataset.ap,"approved"));
      tb.querySelectorAll("[data-rj]").forEach(b=>b.onclick=()=>decideAdvance(b.dataset.rj,"rejected"));
      tb.querySelectorAll("[data-paid]").forEach(b=>b.onclick=()=>markAdvancePaid(b.dataset.paid));
      tb.querySelectorAll("[data-payap]").forEach(b=>b.onclick=()=>{ const a=adv.find(x=>x.advanceId===b.dataset.payap); void markAdvancePaid(b.dataset.payap,a); });
      tb.querySelectorAll("[data-cash]").forEach(b=>b.onclick=()=>recordAdvanceCash(adv.find(x=>x.advanceId===b.dataset.cash)));
      attachButtonMenu(tb,"tr[data-adv]",row=>recordMenu("advance",row.dataset.adv,()=>softReload()));
    };
    $("#advFilters").querySelectorAll("[data-adv-filter]").forEach(b=>b.onclick=()=>drawAdv(b.dataset.advFilter));
    $("#newAdvance").onclick=async()=>{
      try{
        const staff=(await loadEmployees(true)).filter(e=>String(e.status||"active").toLowerCase()==="active"&&e.employmentType!=="outsource"); // advances: daily + monthly staff only (owner 2026-12-21)
        const body=el(`<div><div class="field"><label>พนักงาน</label><select required><option value="">เลือกพนักงาน</option>${staff.map(e=>`<option value="${esc(e.id)}">${esc(e.name)} · ${esc(e.id)}</option>`).join("")}</select></div>
          <div class="field"><label>จำนวนเงิน (บาท)</label><select id="advAmount">${[1000,2000,3000,4000,5000].map(n=>`<option value="${n}">${fmtBaht(n)}</option>`).join("")}</select></div><div class="field"><label>หักจากเงินเดือน</label><select id="advTerms">${[1,2,3,4,5,6,7,8,9,10].map(n=>`<option value="${n}">${n} งวด</option>`).join("")}</select></div>
          <div class="field"><label>เหตุผล</label><textarea required maxlength="500"></textarea></div>
          <p class="hint">กด “จ่ายเงินแล้ว” เมื่อให้เงินพนักงานไปแล้ว ระบบจะเริ่มหักคืนในงวดถัดไป</p></div>`);
        const save=el('<button class="btn ok">จ่ายเงินแล้ว</button>'), later=el('<button class="btn sub">ยังไม่จ่าย บันทึกไว้ก่อน</button>'), cancel=el('<button class="btn sub">ยกเลิก</button>');
        cancel.onclick=()=>closeModal();
        const submit=(btn,payNow)=>withBtn(btn,async()=>{
          for(const input of body.querySelectorAll("select,input,textarea")) if(!input.reportValidity()) return;
          save.disabled=later.disabled=true;
          try{
            const ovr=body.querySelector("#advOverrideReason");
            const sent=await api("admin_submit_advance",{payNow,employeeId:body.querySelector("select").value,amount:Number(body.querySelector("#advAmount").value),installments:Number(body.querySelector("#advTerms").value),reason:body.querySelector("textarea").value.trim(),...(ovr&&ovr.value.trim()?{override:true,overrideReason:ovr.value.trim()}:{})});
            const ok=!payNow||sent.status==="paid";
            closeModal();toast(!payNow?"บันทึกไว้แล้ว ยังไม่ได้จ่าย":ok?"บันทึกว่าจ่ายเงินเบิกแล้ว":"บันทึกคำขอแล้ว แต่ยังไม่ได้บันทึกว่าจ่าย กดอนุมัติในรายการ",ok?"good":"bad");await renderAdvances();
          }catch(e){
            // Rule: clear the old advance first. The owner may override with a reason.
            if(/เจ้าของข้ามได้/.test(e.message||"")&&!body.querySelector("#advOverrideReason")){
              body.append(el('<div class="field"><label for="advOverrideReason">เหตุผลที่ให้เบิกทั้งที่ยังค้าง (บันทึกในประวัติการแก้ไข)</label><textarea id="advOverrideReason" rows="2" required></textarea></div>'));
              body.querySelector("#advOverrideReason").focus();
            }
            toast(e.message,"bad");
          }finally{ save.disabled=later.disabled=false; }
        });
        save.onclick=()=>submit(save,true); later.onclick=()=>submit(later,false);
        openModal("เบิกเงินล่วงหน้า",body,[cancel,later,save]);
      }catch(e){toast(e.message,"bad");}
    };
    drawAdv();
  }catch(err){ errorBox(node, err, renderAdvances); }
}
async function decideAdvance(id, decision){
  const t=decision==="approved"?"อนุมัติ":"ปฏิเสธ";
  if(!await confirmDialog(t+"คำขอเบิกเงิน", `${t}คำขอเบิกเงินรายการนี้?`, {okText:t})) return;
  try{ await api("admin_decide_advance",{advanceId:id, decision, reviewer:state.reviewer||"Admin"}); toast("บันทึกแล้ว","good"); softReload(); }
  catch(err){ toast(err.message,"bad"); }
}
// Cash payoff of the whole remaining balance before the plan ends.
function recordAdvanceCash(a){
  if(!a) return;
  const body=el(`<div><div class="notice blue"><b>${esc(a.name)} (${esc(a.employeeId)})</b> คืนเงินสดยอดคงเหลือทั้งหมด<br><span class="sub">เบิก ${fmtBaht(a.amount)} · หักจากเงินเดือนแล้ว ${a.paidCount||0}/${a.installments||1} งวด · ปิดรายการทันที งวดเงินเดือนถัดไปจะไม่หักอีก</span></div>
    <div class="field"><label>ยอดรับคืน (บาท)</label><input value="${fmtBaht(a.remaining)}" disabled></div>
    <div class="field"><label>หมายเหตุ (ไม่บังคับ)</label><input id="cashNote" maxlength="200" placeholder="เช่น รับเงินสด / โอนเข้าบัญชีบริษัท"></div></div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">บันทึกรับคืน ${fmtBaht(a.remaining)}</button>`);
  ok.onclick=()=>withBtn(ok,async()=>{ try{ await api("admin_record_advance_cash",{advanceId:a.advanceId,amount:Number(a.remaining),note:$("#cashNote",body).value}); clearApiReadCache(); closeModal(); toast("บันทึกคืนเงินสดแล้ว · ปิดรายการเบิก","good"); softReload(); }catch(err){ toast(err.message,"bad"); } });
  openModal("คืนเงินเบิกเป็นเงินสด", body, [cancel, ok]);
}
async function markAdvancePaid(id,pending=null){
  if(!await confirmDialog(pending?"อนุมัติและจ่ายแล้ว":"บันทึกการจ่ายเงิน", pending?`ให้เงิน <b>${esc(pending.name)}</b> ${fmtBaht(pending.amount)} ไปแล้วใช่ไหม? ระบบจะเริ่มหักคืนในงวดถัดไป`:"ยืนยันว่าได้จ่ายเงินเบิกล่วงหน้ารายการนี้ให้พนักงานแล้ว?", {okText:"จ่ายแล้ว"})) return;
  try{ await api("admin_mark_advance_paid",{advanceId:id,...(pending?{approve:true}:{})}); toast("บันทึกการจ่ายแล้ว","good"); softReload(); }
  catch(err){ toast(err.message,"bad"); }
}

async function renderInvoices(){
  const node=$("#page-invoices");
  setRouteShell(node,"invoices");
  skeleton(node);
  try{
    const [data, invoiceConfig]=await Promise.all([
      api("admin_list_invoices"),
      api("admin_get_invoice_settings").catch(()=>({settings:{}})),
    ]);
    state.invoiceSettings=invoiceConfig.settings||{};
    const inv=data.invoices||[];
    const sum=(pred)=>inv.filter(pred).reduce((s,i)=>s+Number(i.total||0),0);
    const badge=(s)=>({draft:"grey",issued:"blue",paid:"",overdue:"red",void:"grey"}[s]||"grey");
    const label=(s)=>({draft:"ร่าง",issued:"ออกบิลแล้ว",paid:"ชำระแล้ว",overdue:"เกินกำหนด","void":"ยกเลิก"}[s]||s);
    node.innerHTML=`
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">ลูกหนี้การค้า</div><h2>ใบแจ้งหนี้ลูกค้า</h2><p>ติดตามสถานะเอกสารและการชำระเงินจากตารางเดียว</p></div><div class="directory-count"><b>${fmtInt(inv.filter(i=>i.status==="overdue").length)}</b> ใบเกินกำหนด</div></div>
      <div class="cards">
        <div class="card"><div class="label">เอกสารร่าง</div><div class="value">${fmtBaht(sum(i=>i.status==="draft"))}</div><div class="note">${inv.filter(i=>i.status==="draft").length} ใบ</div></div>
        <div class="card"><div class="label">รอรับชำระ</div><div class="value">${fmtBaht(sum(i=>i.status==="issued"))}</div><div class="note">${inv.filter(i=>i.status==="issued").length} ใบ</div></div>
        <div class="card"><div class="label">เกินกำหนด</div><div class="value">${fmtBaht(sum(i=>i.status==="overdue"))}</div><div class="note bad">${inv.filter(i=>i.status==="overdue").length} ใบต้องติดตาม</div></div>
        <div class="card"><div class="label">ชำระแล้ว</div><div class="value">${fmtBaht(sum(i=>i.status==="paid"))}</div><div class="note">${inv.filter(i=>i.status==="paid").length} ใบ</div></div>
      </div>
      <div class="panel"><div class="head"><div class="toolbar"><input type="search" id="invSearch" placeholder="ค้นหา เลขที่ / ลูกค้า" style="width:260px"></div>
        <div class="spacer"></div>${allowedPages().includes("settings")?`<button class="btn sub sm" id="invoiceConfig">ตั้งค่าหัวบิล</button>`:""}<button class="btn" id="newInv">+ สร้างใบแจ้งหนี้</button></div>
        <div class="body flush"><table><thead><tr><th>เลขที่</th><th>ลูกค้า</th><th>ครบกำหนด</th><th class="num">ยอดรวม</th><th>สถานะ</th><th></th></tr></thead>
        <tbody id="invRows"></tbody></table></div>
      </div>`;
    const draw=(q="")=>{
      q=q.trim().toLowerCase();
      const rows=inv.filter(i=>!q||(i.invoiceNo+i.customer).toLowerCase().includes(q));
      const tb=$("#invRows");
      tb.innerHTML=rows.length? rows.map(i=>{
        const acts=[];
        acts.push(`<button class="btn ghost sm" data-print="${esc(i.invoiceNo)}">พิมพ์</button>`);
        if(i.status==="draft"){ acts.push(`<button class="btn ghost sm" data-issue="${esc(i.invoiceNo)}">ออกบิล</button>`); acts.push(`<button class="btn danger sm" data-void="${esc(i.invoiceNo)}">ยกเลิก</button>`); }
        if(i.status==="issued"||i.status==="overdue"){ acts.push(`<button class="btn ok sm" data-pay="${esc(i.invoiceNo)}">บันทึกชำระ</button>`); acts.push(`<button class="btn danger sm" data-void="${esc(i.invoiceNo)}">ยกเลิก</button>`); }
        return `<tr><td class="person">${esc(i.invoiceNo)}<span class="sub">${esc(i.description||"")}</span></td>
          <td>${esc(i.customer)}</td><td>${fmtDate(i.dueDate)}</td><td class="num"><b>${fmtBaht(i.total)}</b><span class="sub">VAT ${fmtBaht(i.vat)}</span></td>
          <td><span class="badge ${badge(i.status)}">${label(i.status)}</span>${i.paymentReference?`<span class="sub">ref: ${esc(i.paymentReference)}</span>`:""}</td>
          <td><div class="row-actions">${acts.join("")}</div></td></tr>`;
      }).join("") : `<tr><td colspan="6"><div class="empty">ยังไม่มีใบแจ้งหนี้</div></td></tr>`;
      tb.querySelectorAll("[data-issue]").forEach(b=>b.onclick=()=>invStatus(b,b.dataset.issue,"issued"));
      tb.querySelectorAll("[data-void]").forEach(b=>b.onclick=()=>invStatus(b,b.dataset.void,"void"));
      tb.querySelectorAll("[data-pay]").forEach(b=>b.onclick=()=>payInvoice(b.dataset.pay));
      tb.querySelectorAll("[data-print]").forEach(b=>b.onclick=()=>printInvoice(inv.find(x=>x.invoiceNo===b.dataset.print)));
    };
    draw();
    $("#invSearch").oninput=e=>draw(e.target.value);
    $("#newInv").onclick=newInvoiceDialog;
    $("#invoiceConfig")?.addEventListener("click", invoiceSettingsDialog);
  }catch(err){ errorBox(node, err, renderInvoices); }
}

function printInvoice(i){
  if(!i){ toast("ไม่พบใบแจ้งหนี้","bad"); return; }
  const issuer=invoiceIssuer(state.invoiceSettings);
  const label={draft:"ร่าง",issued:"ออกบิลแล้ว",paid:"ชำระแล้ว",overdue:"เกินกำหนด","void":"ยกเลิก"}[i.status]||i.status;
  const money=(n)=>Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const dateTh=(iso)=>{ if(!iso) return "—"; const d=new Date(iso.length<=10?iso+"T00:00:00+07:00":iso); return isNaN(d)?esc(iso):d.toLocaleDateString("th-TH",{dateStyle:"long"}); };
  const invoiceDate=i.createdAt?dateTh(i.createdAt):new Date().toLocaleDateString("th-TH",{dateStyle:"long"});
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8">
    <title>${esc(i.invoiceNo)}</title>
    <style>${PRINT_FONTS}
      *{box-sizing:border-box} body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#111;margin:0;padding:24px;background:#f3f4f6}
      .sheet{max-width:780px;margin:0 auto;background:#fff;padding:40px 44px;box-shadow:0 1px 6px rgba(0,0,0,.12)}
      .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:3px solid #212d33;padding-bottom:16px}
      .issuer-brand{display:flex;align-items:flex-start;gap:14px}.issuer-logo{width:74px;height:74px;object-fit:contain;flex:none}
      .co-name{font-size:20px;font-weight:700;color:#212d33;margin:0} .co-en{font-size:13px;color:#394246;margin:2px 0 8px}
      .co-line{font-size:13px;color:#394246;line-height:1.5}
      .doc-title{text-align:right} .doc-title h1{font-size:26px;margin:0;letter-spacing:1px;color:#111} .doc-title .sub{font-size:12px;color:#6d7376}
      .meta{display:flex;justify-content:space-between;margin-top:20px;gap:24px}
      .meta .box{font-size:13px;line-height:1.7} .meta .k{color:#6d7376} .meta b{color:#111}
      table{width:100%;border-collapse:collapse;margin-top:22px;font-size:14px}
      th{background:#212d33;color:#fff;text-align:left;padding:9px 12px;font-weight:600} th.num,td.num{text-align:right}
      td{padding:10px 12px;border-bottom:1px solid #e6e7e8;vertical-align:top}
      .totals{margin-top:14px;margin-left:auto;width:280px;font-size:14px}
      .totals div{display:flex;justify-content:space-between;padding:6px 2px} .totals .grand{border-top:2px solid #212d33;margin-top:4px;padding-top:10px;font-size:17px;font-weight:700;color:#212d33}
      .status{display:inline-block;margin-top:4px;padding:2px 10px;border-radius:999px;font-size:12px;background:#f2f7ea;color:#212d33}
      .foot{margin-top:40px;display:flex;justify-content:space-between;font-size:13px;color:#394246}
      .sign{text-align:center;width:220px} .sign .line{margin-top:48px;border-top:1px dotted #9ea3a6;padding-top:6px}
      .toolbar{max-width:780px;margin:0 auto 14px;text-align:right}
      .pbtn{font:inherit;font-size:14px;padding:8px 18px;border:0;border-radius:8px;background:#212d33;color:#fff;cursor:pointer}
      @media print{body{background:#fff;padding:0}.sheet{box-shadow:none;max-width:none;padding:24px}.toolbar{display:none}}
    </style></head><body>
    <div class="toolbar"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet">
      <div class="top">
        <div class="issuer-brand">${printLogoMarkup(issuer)}<div>
          <p class="co-name">${esc(issuer.name)}</p>
          ${issuer.nameEn?`<p class="co-en">${esc(issuer.nameEn)}</p>`:""}
          <div class="co-line">${esc(issuer.address)}</div>
          <div class="co-line">โทร. ${esc(issuer.phone)}</div>
          <div class="co-line">เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div>
        </div></div>
        <div class="doc-title"><h1>ใบแจ้งหนี้</h1><div class="sub">INVOICE</div></div>
      </div>
      <div class="meta">
        <div class="box"><div><span class="k">ลูกค้า</span></div><div><b>${esc(i.customer)}</b></div><div class="status">${esc(label)}</div></div>
        <div class="box" style="text-align:right">
          <div><span class="k">เลขที่</span> <b>${esc(i.invoiceNo)}</b></div>
          <div><span class="k">วันที่ออกบิล</span> <b>${invoiceDate}</b></div>
          <div><span class="k">ครบกำหนดชำระ</span> <b>${dateTh(i.dueDate)}</b></div>
          ${i.paymentReference?`<div><span class="k">อ้างอิงการชำระ</span> <b>${esc(i.paymentReference)}</b></div>`:""}
        </div>
      </div>
      <table><thead><tr><th>รายการ</th><th class="num">จำนวนเงิน (บาท)</th></tr></thead>
        <tbody><tr><td>${esc(i.description||"-")}</td><td class="num">${money(i.subtotal)}</td></tr></tbody></table>
      <div class="totals">
        <div><span>ยอดก่อนภาษี</span><span>${money(i.subtotal)}</span></div>
        <div><span>ภาษีมูลค่าเพิ่ม ${esc(issuer.vatRate)}%</span><span>${money(i.vat)}</span></div>
        <div class="grand"><span>ยอดรวมทั้งสิ้น</span><span>฿${money(i.total)}</span></div>
      </div>
      <div class="foot">
        <div>หมายเหตุ: ${esc(issuer.footer)}</div>
        <div class="sign"><div class="line">ผู้มีอำนาจลงนาม<br>${esc(issuer.name)}</div></div>
      </div>
    </div></body></html>`;
  const w=window.open("","_blank");
  if(!w){ toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างใหม่ — อนุญาตแล้วลองใหม่","bad"); return; }
  w.document.open(); w.document.write(html); w.document.close(); wirePrintDoc(w);
}


// Year-to-date income and ประกันสังคม totals for a payslip, summed from the
// employee's LOCKED payroll periods in the same calendar year (preview periods
// are excluded so YTD only reflects finalised pay). Resilient: returns null on
// any failure so the slip still prints without the YTD block.
const ytdRunCache=new Map();
async function payslipYtd(employeeId, year){
  try{
    const list=await api("admin_list_payrolls");
    const periods=[...(list.periods||[]),...(list.personRuns||[]).filter(p=>p.employeeId===employeeId)].filter(p=>String(p.status)==="locked"&&String(p.startDate||"").slice(0,4)===String(year));
    if(!periods.length) return null;
    let gross=0, sso=0, count=0;
    // Locked runs never change: fetch them in parallel and reuse across a
    // batch of slips (owner 2026-12-22: issue-all spent ~13 s per slip here).
    const dets=await Promise.all(periods.map(p=>{ const k=p.payrollId+"|"+(p.lockedAt||""); let c=ytdRunCache.get(k); if(!c){ c=api("admin_get_payroll",{payrollId:p.payrollId}).catch(()=>{ ytdRunCache.delete(k); return null; }); ytdRunCache.set(k,c); } return c; }));
    for(let i=0;i<periods.length;i++){
      const det=dets[i];
      const ln=det&&(det.lines||[]).find(x=>x.employeeId===employeeId);
      // Count only the runs this person was paid in (monthly, weekly, outsource runs share the list).
      if(ln){ gross+=Number(ln.grossPay||0); sso+=Number(ln.sso||0); count++; }
    }
    return gross>0?{gross,sso,periods:count}:null;
  }catch(_){ return null; }
}
// A weekly run (PAYW-…, or a 7-day daily run) is paid on the payday after it
// ends, not on the day it was locked. Returns "" for any other run.
function weeklyPayday(period,l){
  if(!period?.end) return "";
  const id=String(period.payrollId||""), days=Math.round((Date.parse(period.end)-Date.parse(period.start))/864e5)+1;
  if(!(/^PAYW-/.test(id)||(/^PAYO-/.test(id)&&days===7)||(!id&&l?.payBasis==="daily"&&days===7&&_payWeeklyOn))) return "";
  const wd=Number(_payWeekday)||0; let t=Date.parse(period.end+"T00:00:00Z")+864e5;
  while(new Date(t).getUTCDay()!==wd) t+=864e5;
  return new Date(t).toISOString().slice(0,10);
}
// Weekly-paid monthly staff: the transfers behind this month's one slip.
const round2=n=>Math.round((Number(n)||0)*100)/100;
// Shared by payslips and every contractor bill (owner 2026-12-25).
const PAY_DOC_BLUE=`/* Pale blue document (owner 2026-12-25): the colour runs to the paper edge. */
      .sheet{background:#dbeaf8}.meta,.paysum,.paysum>div,td{border-color:#b9d3ea}.note{background:none;border:1px solid #b9d3ea;border-left:3px solid #173a63;color:#46545c}.issuer-logo{mix-blend-mode:multiply;filter:brightness(1.03)}
      .meta .k,.paysum span,.document-id,.doc-title .sub,.doc-title .no{color:#4f5b61}.totals .grand{color:#173a63}
      @page{margin:0}@media print{html,body{background:#dbeaf8;print-color-adjust:exact;-webkit-print-color-adjust:exact}.totals div{padding:4px}.totals .grand{padding:8px 4px 2px}.meta{margin-top:14px}table{margin-top:16px}.foot{margin-top:28px}.sign .line{margin-top:40px}.sheet{padding:12mm;min-height:296mm;-webkit-box-decoration-break:clone;box-decoration-break:clone}}`;
async function printPayslip(l, period, isInternal=false, issuerSnapshot=null, asHtml=false){
  if(!l){ toast("ไม่พบข้อมูลพนักงาน","bad"); return; }
  // Payroll preview may be opened directly after login, before the people
  // cache is warm. Load the register once so the document has a real name.
  if(!state.empById[l.employeeId]){ try{ await loadEmployees(true); }catch(_){} }
  const money=(n)=>Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const hrs=(m)=>{ m=Number(m||0); return (Math.floor(m/60))+" ชม. "+(m%60)+" นาที"; };
  const dateTh=(iso)=>{ if(!iso) return "—"; const d=new Date(iso.length<=10?iso+"T00:00:00+07:00":iso); return isNaN(d)?esc(iso):d.toLocaleDateString("th-TH",{dateStyle:"long"}); };
  const today=new Date().toLocaleDateString("th-TH",{dateStyle:"long"});
  let invoiceSettings=issuerSnapshot||{};
  if(!issuerSnapshot) try{ invoiceSettings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){}
  const issuer=invoiceIssuer(invoiceSettings);
  const payYear=String(period?.start||period?.end||todayISO()).slice(0,4);
  const nationalId=empNationalId(l.employeeId);
  const ytd=await payslipYtd(l.employeeId, payYear);
  const isDraft=!!period?.draft;
  const outsourceDoc=l.employmentType==="outsource"||state.empById[l.employeeId]?.employmentType==="outsource";
  const documentTitle=outsourceDoc?(isDraft?"ตัวอย่างบิลค่าจ้างผู้รับเหมา":"บิลค่าจ้างผู้รับเหมา"):(isDraft?"ตัวอย่างสลิป":"สลิปเงินเดือน");
  const documentSub=outsourceDoc?"OUTSOURCE PAYMENT VOUCHER":"PAYSLIP";
  const periodText=(period&&period.start)?(dateTh(period.start)+" – "+dateTh(period.end)):(period&&period.label?esc(period.label):"—");
  // Payroll lines carry the immutable rate data, while the employee register is
  // the source of the display name. Never let an internal BVN code take the
  // place of the employee's name on a document sent to that employee.
  const payloadName=(l.employeeName||l.name)&&String(l.employeeName||l.name)!==String(l.employeeId)?(l.employeeName||l.name):"";
  const employeeName=String(state.empById[l.employeeId]?.name||payloadName||"ไม่พบชื่อพนักงาน").trim();
  const gross=Number(l.grossPay||0), adv=Number(l.advanceDeduction||0), sso=Number(l.sso||0), wht=Number(l.wht||0), other=Number(l.otherDeduction||0), lateAbsenceDeduction=Number(l.lateAbsenceDeduction||0);
  const net=l.netPay!=null?Number(l.netPay):Math.max(0,gross-adv-sso-wht-other);
  // Owner 2026-12-20: show full base pay, then each attendance deduction on its
  // own row (absence, lateness, short hours) so the employee can see why.
  const absenceDed=Number(l.absenceDeduction||0), shortDed=Number(l.shortfallDeduction||0);
  const attendDed=round2(absenceDed+lateAbsenceDeduction+shortDed);
  // Extra items (e.g. outsource event fees) are listed one per row; base pay
  // excludes them so the rows add up to the gross.
  const items=Array.isArray(l.adjustmentItems)?l.adjustmentItems:[];
  const earnItems=items.filter(i=>i.type==="earning"), dedItems=items.filter(i=>i.type!=="earning");
  const earnSum=round2(earnItems.reduce((t,i)=>t+Number(i.amount||0),0)), dedSum=round2(dedItems.reduce((t,i)=>t+Number(i.amount||0),0));
  const pureBase=round2(Number(l.baseGross||0)-earnSum);
  const holDays=Number(l.holidayPayDays||l.breakdown?.holidayPayDays||0), holPay=round2(Number(l.holidayPay||l.breakdown?.holidayPay||0));
  const workBase=round2(pureBase-holPay), fullBase=round2(workBase+attendDed);
  const holRowHtml=holPay>0?`<tr><td>ค่าจ้างวันหยุด</td><td class="num">${fmtInt(holDays)} วัน</td><td class="num">${money(holPay)}</td></tr>`:"";
  const itemRowsHtml=earnItems.map(i=>`<tr><td>${esc(i.label||"รายการเพิ่ม")}</td><td class="num">1 รายการ</td><td class="num">${money(i.amount)}</td></tr>`).join("");
  const otherRest=round2(other-dedSum);
  const subRow=(label,amt)=>`<tr><td style="padding-left:26px;color:#7b2c27">${label}</td><td class="num">—</td><td class="num" style="color:#7b2c27">-${money(amt)}</td></tr>`;
  const isMonthlyLine=(l.payBasis||state.empById[l.employeeId]?.payBasis)!=="daily";
  // Paid leave (owner 2026-12-21): kept inside the base row; the label and
  // day count include it so the days match the money.
  const paidLeave=Number(l.paidLeaveDays||l.breakdown?.paidLeaveDays||0), workD=Number(l.workDays||0);
  const leaveTxt=paidLeave>0?` + ลาได้รับค่าจ้าง ${fmtInt(paidLeave)} วัน`:"", dayCount=fmtInt(workD+paidLeave);
  const baseRowsHtml=(attendDed>0
    ? `<tr><td>${isMonthlyLine?"เงินเดือน (เต็มงวด)":"ค่าแรงฐาน"} · ทำงาน ${fmtInt(l.workDays)} วัน (${hrs(l.regularMinutes)})${leaveTxt}</td><td class="num">${dayCount} วัน</td><td class="num">${money(fullBase)}</td></tr>`
      +(absenceDed?subRow(`หักขาดงาน${l.absentDays?` ${fmtInt(l.absentDays)} วัน`:""}${l.absenceHalf||l.breakdown?.absenceHalf?" (วันละครึ่งแรง)":""}`,absenceDed):"")
      +(lateAbsenceDeduction?subRow(`หักมาสาย ${fmtInt(l.lateMinutes||0)} นาที`,lateAbsenceDeduction):"")
      +(shortDed?subRow(`หักชั่วโมงไม่ครบ${l.shortfallMinutes?` ${hrs(l.shortfallMinutes)}`:""}`,shortDed):"")
    : (workBase>0||(!earnItems.length&&!holPay)?`<tr><td>ค่าแรงฐาน · ทำงาน ${fmtInt(l.workDays)} วัน (${hrs(l.regularMinutes)})${leaveTxt}</td><td class="num">${dayCount} วัน</td><td class="num">${money(workBase)}</td></tr>`:""));
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8">
    <title>${documentTitle} ${esc(employeeName)}</title>
    <style>${PRINT_FONTS}
      *{box-sizing:border-box} body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#182328;margin:0;padding:24px;background:#f0f1f2}
      .sheet{max-width:720px;min-height:960px;margin:0 auto;background:#fff;padding:44px 48px;box-shadow:0 3px 14px rgba(33,45,51,.12)}
      .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:2px solid #173a63;padding-bottom:20px}.issuer-brand{display:flex;align-items:flex-start;gap:16px;min-width:0}.issuer-logo{width:84px;height:84px;object-fit:contain;flex:none}.issuer-brand>div{min-width:0;overflow-wrap:anywhere}
      .co-name{font-size:20px;font-weight:700;line-height:1.25;color:#173a63;margin:0}.co-en{font-size:12px;color:#48545b;margin:2px 0 8px}.co-line{font-size:12px;color:#48545b;line-height:1.55}
      .doc-title{flex:0 0 220px;overflow-wrap:anywhere;text-align:right;padding-top:2px}.doc-title h1{font-size:25px;line-height:1.4;margin:0;color:#1b272d;font-weight:700}.doc-title .sub{font-size:11px;letter-spacing:.7px;color:#677074;margin-top:4px}.document-id{font-size:12px;color:#737c80;margin-top:9px}
      .meta{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:22px;padding:14px 0;border-bottom:1px solid #dfe2e5;font-size:13px;line-height:1.7}.meta .k{display:inline-block;min-width:50px;color:#737c80}.meta strong{font-weight:700;color:#1b272d}
      .paysum{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid #dfe2e5;border-radius:8px;overflow:hidden;margin:16px 0 2px}.paysum>div{padding:10px 12px;border-right:1px solid #eaedef;text-align:center}.paysum>div:last-child{border-right:0}.paysum span{display:block;font-size:12px;color:#737c80}.paysum b{display:block;font-size:16px;margin-top:3px;color:#1b272d;font-variant-numeric:tabular-nums}
      table{width:100%;border-collapse:collapse;margin-top:24px;font-size:14px}th{background:#173a63;color:#fff;text-align:left;padding:10px 12px;font-weight:600}th.num,td.num{text-align:right}td{padding:10px 12px;border-bottom:1px solid #dfe2e5}td.num{font-variant-numeric:tabular-nums}
      .totals{margin-top:18px;margin-left:auto;width:330px;font-size:14px}.totals div{display:flex;justify-content:space-between;gap:20px;padding:7px 4px}.totals .ded{color:#48545b}.totals .grand{border-top:2px solid #173a63;margin-top:5px;padding:12px 4px 4px;font-size:21px;font-weight:700;color:#2e3b41}.totals .grand span:last-child{font-variant-numeric:tabular-nums}
      .totrow{display:flex;gap:28px;align-items:flex-start}.totals.pays{margin-left:0;flex:1;width:auto;font-size:13px}
      .note{margin-top:22px;padding:10px 12px;border-left:3px solid #2e3b41;background:#f6f7f8;font-size:11px;line-height:1.55;color:#58656c}.foot{margin-top:54px;display:flex;justify-content:space-between;align-items:flex-end;font-size:13px;color:#48545b}.recipient{padding-bottom:6px}.sign{text-align:center;width:220px;color:#48545b}.sign .line{margin-top:54px;border-top:1px dotted #80888d;padding-top:7px;line-height:1.45}
      .toolbar{max-width:720px;margin:0 auto 14px;text-align:right}.pbtn{font:inherit;font-size:14px;padding:9px 18px;border:0;border-radius:8px;background:#2e3b41;color:#fff;cursor:pointer}
      @page{size:A4;margin:12mm}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none;max-width:none;min-height:0;padding:0}.toolbar{display:none}}
      .sheet,.sheet *{print-color-adjust:exact;-webkit-print-color-adjust:exact}
      ${PAY_DOC_BLUE}
    </style></head><body>
    <div class="toolbar"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet"${isDraft?' style="position:relative"':""}>${isDraft?'<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;font-size:120px;font-weight:700;color:rgba(188,33,34,.12);transform:rotate(-28deg)">ตัวอย่าง</div><div style="margin-bottom:14px;padding:8px 12px;border:1px solid #e6a59d;background:#fdeeee;color:#8a1f1d;font-size:13px;border-radius:6px">ตัวอย่างก่อนออกสลิป · ยอดอาจเปลี่ยน · ห้ามใช้เป็นหลักฐานการจ่ายเงิน</div>':""}
      <div class="top">
        <div class="issuer-brand">${printLogoMarkup(issuer)}<div>
          <p class="co-name">${esc(issuer.name)}</p>
          ${issuer.nameEn?`<p class="co-en">${esc(issuer.nameEn)}</p>`:""}
          <div class="co-line">${esc(issuer.address)}</div>
          <div class="co-line">เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div>
        </div></div>
        <div class="doc-title"><h1>${documentTitle}</h1><div class="sub">${documentSub}</div><div class="document-id">เลขที่เอกสาร PAY-${esc(l.employeeId)}-${esc(String(period?.start||"").replaceAll("-",""))}</div></div>
      </div>
      <div class="meta">
        <div><div><span class="k">พนักงาน</span> <strong>${esc(employeeName)}</strong></div><div><span class="k">ตำแหน่ง</span> ${esc(l.role&&l.role!=="Employee"?l.role:"—")}</div><div><span class="k">รหัส</span> ${esc(l.employeeId)}${outsourceDoc&&state.empById[l.employeeId]?.taxId?" · เลขผู้เสียภาษี "+esc(state.empById[l.employeeId].taxId):""}</div>${nationalId?`<div><span class="k">ผู้ประกันตน</span> ${esc(nationalId)}</div>`:""}</div>
        <div style="text-align:right"><div><span class="k">งวดค่าจ้าง</span> <strong>${periodText}</strong></div><div><span class="k">${isInternal?"จัดทำเมื่อ":"วันที่จ่าย"}</span> ${isInternal?today:dateTh(period.paidAt||weeklyPayday(period,l)||period.lockedAt)}</div></div>
      </div>
      <div class="paysum"><div><span>วันทำงาน</span><b>${fmtInt(l.workDays)} วัน</b></div><div><span>ชั่วโมงปกติ</span><b>${hrs(l.regularMinutes)}</b></div><div><span>ล่วงเวลา (OT)</span><b>${Number(l.otMinutes||0)?hrs(l.otMinutes):"—"}</b></div></div>
      <table><thead><tr><th>รายการ</th><th class="num">จำนวน</th><th class="num">เงิน (บาท)</th></tr></thead>
        <tbody>
          ${baseRowsHtml}${holRowHtml}${itemRowsHtml}
          <tr><td>เบี้ยขยัน</td><td class="num">—</td><td class="num">${money(l.attendanceBonus||0)}</td></tr>
          ${Number(l.otGross||0)?`<tr><td>ค่าล่วงเวลา (OT) · ${hrs(l.otMinutes)}</td><td class="num">${hrs(l.otMinutes)}</td><td class="num">${money(l.otGross)}</td></tr>`:""}
        </tbody></table>
      <div class="totrow"><div class="totals">
        <div><span>รวมรายได้ก่อนหัก</span><span>${money(gross)}</span></div>
        ${(l.advanceDetails||[]).map(d=>`<div class="ded" style="font-size:11px"><span>เงินเบิก งวด ${d.installment}/${d.installments} · คงเหลือ ${money(d.remaining)}</span><span>${money(d.amount)}</span></div>`).join('')}
        <div class="ded"><span>หักเงินเบิกล่วงหน้า</span><span>${adv?"-"+money(adv):money(0)}</span></div>
        ${outsourceDoc?"":`<div class="ded"><span>เงินสมทบกองทุนประกันสังคม</span><span>${sso?"-"+money(sso):money(0)}</span></div>`}
        ${wht?`<div class="ded"><span>${outsourceDoc?`หัก ณ ที่จ่าย ${l.whtRate??state.empById[l.employeeId]?.outsourceWhtRate??3}% (ภ.ง.ด.3)`:"ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1)"}</span><span>-${money(wht)}</span></div>`:""}
        ${dedItems.map(i=>`<div class="ded"><span>${esc(i.label||"รายการหัก")}</span><span>-${money(i.amount)}</span></div>`).join("")}${otherRest>0?`<div class="ded"><span>รายการหักอื่น</span><span>-${money(otherRest)}</span></div>`:""}
        <div class="grand"><span>เงินได้สุทธิ</span><span>฿${money(net)}</span></div>
      </div></div>
      ${ytd?`<div class="paysum" style="margin-top:20px;grid-template-columns:repeat(${outsourceDoc?1:2},1fr)"><div><span>รายได้สะสมทั้งปี ${esc(String(Number(payYear)+543))} (${fmtInt(ytd.periods)} งวด)</span><b>฿${money(ytd.gross)}</b></div>${outsourceDoc?"":`<div><span>เงินสมทบประกันสังคมสะสม ${esc(String(Number(payYear)+543))}</span><b>฿${money(ytd.sso)}</b></div>`}</div>`:""}
      <div class="note">${isInternal?"เอกสารแสดงรายละเอียดค่าจ้างตามข้อมูลที่บันทึกในระบบ ณ วันที่จัดทำ":`${period.paymentReference?"อ้างอิงการจ่ายเงิน: "+esc(period.paymentReference)+" · ":""}เอกสารฉบับนี้แสดงรายละเอียดรายได้ รายการหัก และยอดเงินสุทธิประจำงวด`}</div>
      <div class="foot">
        <div class="recipient">ลงชื่อผู้รับเงิน</div>
        <div class="sign"><div class="line">ผู้จ่ายเงิน<br>${esc(issuer.name)}</div></div>
      </div>
    </div></body></html>`;
  if(asHtml)return html;
  if(payslipCapture){ payslipCapture.push(html); return true; }
  const w=window.open("","_blank");
  if(!w){ toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างใหม่ — อนุญาตแล้วลองใหม่","bad"); return; }
  w.document.open(); w.document.write(html); w.document.close(); wirePrintDoc(w);
  return true;
}
// Issue every slip of a locked period at once and print them in ONE document
// (one page per employee). The window is opened on the click itself so the
// browser's pop-up blocker allows it; slips are written in when ready.
let payslipCapture=null;
async function issueAllPayslips(data,win=null){
  const lines=data.lines||[];
  if(!lines.length){ win?.close(); return toast("งวดนี้ไม่มีพนักงาน","bad"); }
  const w=win||window.open("","_blank");
  if(!w) return toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างใหม่ — อนุญาตแล้วลองใหม่","bad");
  w.document.write('<p style="font:16px sans-serif;padding:24px">กำลังออกสลิป '+lines.length+' ใบ…</p>');
  const pages=[], failed=[], isBill=String(data.payrollId).startsWith("PAYO-")||lines[0].employmentType==="outsource";
  payslipCapture=pages;
  try{
    // Issue in parallel (5 at a time) and render in run order afterwards
    // (owner 2026-12-22: was one-by-one, ~12 s per slip).
    const results=new Array(lines.length); let next=0, done=0;
    const progress=()=>{ try{ w.document.body.innerHTML='<p style="font:16px sans-serif;padding:24px">กำลังออกสลิป '+done+' / '+lines.length+' ใบ…</p>'; }catch(_){} };
    const worker=async()=>{ while(next<lines.length){ const i=next++, l=lines[i];
      try{ results[i]={r:await api("admin_issue_payslip",{payrollId:data.payrollId,startDate:data.startDate,endDate:data.endDate,employeeId:l.employeeId})}; }
      catch(err){ results[i]={err:empName(l.employeeId)+": "+err.message}; }
      done++; progress(); } };
    await Promise.all(Array.from({length:Math.min(5,lines.length)},worker));
    for(const x of results){
      if(x.err){ failed.push(x.err); continue; }
      const r=x.r;
      try{ await printPayslip(r.line,{start:r.startDate,end:r.endDate,payrollId:r.payrollId,lockedAt:r.lockedAt,paidAt:r.paidAt,paymentReference:r.paymentReference},false,r.issuerSettings||{}); }
      catch(err){ failed.push(empName(r.line?.employeeId)+": "+err.message); }
    }
  }finally{ payslipCapture=null; }
  if(!pages.length){ w.close(); return toast("ออกสลิปไม่สำเร็จ · "+failed.join(" · "),"bad"); }
  const style=(pages[0].match(/<style[\s\S]*?<\/style>/)||[""])[0];
  const bodyOf=h=>(h.match(/<body[^>]*>([\s\S]*)<\/body>/)||[,h])[1].replace(/<div class="tb">[\s\S]*?<\/div>/,"");
  const doc=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${isBill?"บิลค่าจ้างผู้รับเหมา":"สลิปเงินเดือน"} ${esc(data.payrollId)} (${pages.length} ใบ)</title>${style}<style>@media print{.tb{display:none}}.slip-page{break-after:page;page-break-after:always}.slip-page:last-child{break-after:auto;page-break-after:auto}@media screen{.slip-page{margin-bottom:28px}}</style></head><body><div class="tb"><button class="pbtn">พิมพ์ทั้งหมด / บันทึก PDF (${pages.length} ใบ)</button></div>${pages.map(h=>'<section class="slip-page">'+bodyOf(h)+'</section>').join("")}</body></html>`;
  w.document.open(); w.document.write(doc); w.document.close(); wirePrintDoc(w);
  toast(`ออก${isBill?"บิล":"สลิป"}แล้ว ${pages.length} ใบ${failed.length?" · ไม่สำเร็จ "+failed.length+": "+failed.join(" · "):""}`,failed.length?"bad":"good");
}

// ---------- Direct outsource bills (owner 2026-12-20) ----------
// Bills for outside people/companies with no employee record: payee + work
// items, withholding 0/1/2/3/5%, numbered OSB-<พ.ศ.>-NNNN when issued.
const OBILL_STATUS={draft:["ยังไม่ได้ออก","grey"],unpaid:["ออกแล้ว","ok"],paid:["ออกแล้ว","ok"],void:["ยกเลิก","grey"]};
let _obillMonth="";
function obillCalc(items, rate, advance=0, bonus=0){
  const rows=items.map(i=>({...i,amount:round2(Number(i.qty||0)*Number(i.unitPrice||0))}));
  const subtotal=round2(rows.reduce((t,i)=>t+i.amount,0)), bon=round2(Math.max(0,Number(bonus||0))), gross=round2(subtotal+bon), wht=round2(gross*Number(rate||0)/100);
  const adv=round2(Math.max(0,Number(advance||0)));
  return {rows,subtotal,bonus:bon,gross,wht,advance:adv,net:round2(gross-wht-adv)};
}
async function renderOutsourceBills(){
  const node=$("#page-obills"); skeleton(node); setRouteShell(node,"obills");
  if(!_obillMonth) _obillMonth=todayISO().slice(0,7);
  try{
    const data=await api("admin_list_outsource_bills",{month:_obillMonth});
    const bills=data.bills||[], payees=data.payees||[];
    const live=bills.filter(b=>b.status==="unpaid"||b.status==="paid");
    const sumNet=arr=>arr.reduce((t,b)=>t+Number(b.net||0),0);
    const unpaid=bills.filter(b=>b.status==="unpaid"), drafts=bills.filter(b=>b.status==="draft");
    const monthLabel=new Date(_obillMonth+"-01T00:00:00+07:00").toLocaleDateString("th-TH",{month:"long",year:"numeric"});
    node.innerHTML=`
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">เงินเดือน</div><h2>บิลผู้รับเหมา</h2><p>จ่ายผู้รับจ้างภายนอกโดยไม่ต้องเพิ่มเป็นพนักงาน · ไม่ลงเวลา ไม่มีเงินเบิก แยกจากงวดเงินเดือน</p></div>
        <div class="obill-head-actions"><input id="obMonth" type="month" aria-label="เดือน" value="${esc(_obillMonth)}"><button class="btn ok" id="obNew">+ ออกบิลใหม่</button></div></div>
      <div class="cards">
        <div class="card"><div class="label">บิลที่ออก · ${esc(monthLabel)}</div><div class="value">${fmtInt(live.length)}</div><div class="note">ยอดจ่ายสุทธิ ${fmtBaht(sumNet(live))}</div></div>
        <div class="card"><div class="label">หัก ณ ที่จ่ายรวม (ภ.ง.ด.3)</div><div class="value">${fmtBaht(live.reduce((t,b)=>t+Number(b.wht||0),0))}</div><div class="note">เฉพาะบิลที่ไม่ยกเลิก</div></div>
${drafts.length?`        <div class="card"><div class="label">ทำค้างไว้ ยังไม่ได้ออก</div><div class="value">${fmtInt(drafts.length)}</div><div class="note">กดที่แถวเพื่อทำต่อ</div></div>`:""}
      </div>
      <div class="panel"><div class="head"><div><h2>บิลของเดือน</h2><span class="sub">กดที่แถวเพื่อพิมพ์หรือยกเลิก</span></div></div>
        <div class="body flush">${bills.length?`<table class="obill-table"><thead><tr><th>เลขที่</th><th>วันที่</th><th>ผู้รับเงิน</th><th>รายการ</th><th class="num">ยอดรวม</th><th class="num">หัก ณ ที่จ่าย</th><th class="num">จ่ายสุทธิ</th><th>สถานะ</th></tr></thead><tbody>
          ${bills.map(b=>{const st=OBILL_STATUS[b.status]||[b.status,"grey"];const first=b.items[0]?.label||"—";return `<tr data-bill="${esc(b.billId)}" tabindex="0" class="${b.status==="void"?"obill-void":""}">
            <td>${b.billNo?esc(b.billNo):'<span class="sub">—</span>'}</td><td>${fmtDate(b.billDate)}</td>
            <td><b>${esc(b.payeeName)}</b>${b.taxId?`<div class="sub">${esc(b.taxId)}</div>`:""}</td>
            <td>${esc(first)}${b.items.length>1?` <span class="sub">+${b.items.length-1} รายการ</span>`:""}</td>
            <td class="num">${fmtBaht(b.subtotal)}</td><td class="num">${b.wht?"−"+fmtBaht(b.wht):"—"} <span class="sub">${b.whtRate}%</span></td><td class="num"><b>${fmtBaht(b.net)}</b></td>
            <td><span class="obill-tag ${st[1]}">${st[0]}</span>${b.status==="paid"&&b.paidRef?`<div class="sub">${esc(b.paidRef)}</div>`:""}${b.status==="void"&&b.voidReason?`<div class="sub">${esc(b.voidReason)}</div>`:""}</td></tr>`;}).join("")}
          </tbody></table>`:`<div class="empty" style="padding:28px;text-align:center">ยังไม่มีบิลในเดือนนี้ · กด <b>+ ออกบิลใหม่</b></div>`}</div></div>`;
    $("#obMonth",node).onchange=e=>{ _obillMonth=e.target.value||todayISO().slice(0,7); renderOutsourceBills(); };
    $("#obNew",node).onclick=()=>outsourceBillDialog(null,payees);
    node.querySelectorAll("tr[data-bill]").forEach(tr=>{
      const open=(x,y)=>{ const b=bills.find(v=>v.billId===tr.dataset.bill); if(!b) return;
        const items=[];
        if(b.status==="draft"){ items.push({label:"ทำต่อ / ออกบิล",fn:()=>outsourceBillDialog(b,payees)}); items.push({label:"ลบ",danger:true,fn:()=>deleteOutsourceDraft(b)}); }
        else{
          items.push({label:"พิมพ์ / PDF",fn:()=>printOutsourceBill(b)});
          items.push({label:"ทำซ้ำเป็นบิลใหม่",fn:()=>outsourceBillDialog({...b,billId:"",billNo:"",status:"draft",billDate:todayISO(),payDate:""},payees)});
          if(b.status==="unpaid") items.push({label:"ยกเลิกบิล",danger:true,fn:()=>voidOutsourceBill(b)});
        }
        openRowMenu(x,y,items); };
      tr.onclick=e=>open(e.clientX,e.clientY);
      tr.onkeydown=e=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); const r=tr.getBoundingClientRect(); open(r.left+24,r.bottom); } };
    });
  }catch(err){ node.innerHTML=`<div class="notice red">โหลดบิลไม่สำเร็จ · ${esc(err.message)}</div>`; }
}
function outsourceBillDialog(bill, payees=[]){
  if(!(state.employees||[]).length) loadEmployees().catch(()=>{});
  const b=bill||{attendanceBonus:0,advanceDeduction:0,payeeName:"",taxId:"",address:"",whtRate:3,billDate:todayISO(),payDate:"",items:[{label:"",qty:1,unitPrice:""}],note:""};
  const rates=[0,1,2,3,5];
  const body=el(`<div class="obill-form"><div class="obill-left">
    <div class="field"><label for="obName">ผู้รับเงิน (ชื่อบุคคลหรือบริษัท)</label><input id="obName" list="obPayees" maxlength="160" value="${esc(b.payeeName)}" placeholder="พิมพ์ชื่อใหม่ หรือเลือกคนเดิม" autocomplete="off"><datalist id="obPayees">${payees.map(p=>`<option value="${esc(p.name)}">${esc(p.taxId||"")}</option>`).join("")}</datalist></div>
    <div class="grid2"><div class="field"><label for="obTax">เลขผู้เสียภาษี 13 หลัก</label><input id="obTax" inputmode="numeric" maxlength="17" value="${esc(b.taxId)}" placeholder="ไม่บังคับ"></div>
      <div class="field"><label for="obRate">หัก ณ ที่จ่าย</label><select id="obRate">${rates.map(x=>`<option value="${x}"${Number(b.whtRate)===x?" selected":""}>${x}%${x===3?" (ค่าบริการ)":x===0?" (ไม่หัก)":""}</option>`).join("")}</select></div></div>
    <div class="field"><label for="obAddr">ที่อยู่ (ถ้ามี)</label><input id="obAddr" maxlength="500" value="${esc(b.address)}"></div>
    <div class="grid2"><div class="field"><label for="obDate">วันที่บิล</label><input id="obDate" type="date" value="${esc(b.billDate)}"></div><div class="field"><label for="obPay">วันที่จ่าย</label><input id="obPay" type="date" value="${esc(b.payDate)}"></div></div>
    <div class="field"><label>รายการงาน</label><table class="obill-items"><thead><tr><th>รายการ</th><th style="width:70px">จำนวน</th><th style="width:110px">ราคา/หน่วย</th><th class="num" style="width:96px">รวม</th><th style="width:34px"></th></tr></thead><tbody id="obItems"></tbody></table>
      <button type="button" class="btn sub sm" id="obAdd" style="margin-top:6px">+ เพิ่มรายการ</button></div>
    <div class="grid2"><div class="field"><label for="obBonus">เบี้ยขยัน (บาท)</label><input id="obBonus" type="number" min="0" step="0.01" value="${esc(String(b.attendanceBonus||0))}"></div>
      <div class="field"><label for="obAdv">หักเงินเบิกล่วงหน้า (บาท)</label><input id="obAdv" type="number" min="0" step="0.01" value="${esc(String(b.advanceDeduction||0))}"></div></div>
    <span class="sub">กรอกเอง ไม่เชื่อมกับรายการเงินเบิกหรือเบี้ยขยันของพนักงาน · ไม่มีให้ใส่ 0 · ทั้งสองแถวแสดงในบิลทุกครั้ง</span>
    <div class="notice amber" id="obEmpWarn" hidden></div>
    <div class="field"><label for="obNote">หมายเหตุ</label><input id="obNote" maxlength="500" value="${esc(b.note)}"></div>
  </div><div class="obill-right"><div class="obill-preview" id="obPreview"></div></div></div>`);
  const tbody=$("#obItems",body);
  const addRow=(it={label:"",qty:1,unitPrice:""})=>{
    const tr=el(`<tr><td><input class="ob-l" maxlength="160" placeholder="เช่น งานอีเวนต์ 24 ธ.ค." aria-label="ชื่อรายการ"></td><td><input class="ob-q" type="number" min="0.01" step="0.01" aria-label="จำนวน"></td><td><input class="ob-u" type="number" min="0.01" step="0.01" aria-label="ราคาต่อหน่วย"></td><td class="num ob-a">—</td><td><button type="button" class="btn sub sm ob-x" aria-label="ลบรายการ">✕</button></td></tr>`);
    $(".ob-l",tr).value=it.label||""; $(".ob-q",tr).value=it.qty??1; $(".ob-u",tr).value=it.unitPrice??"";
    $(".ob-x",tr).onclick=()=>{ if(tbody.children.length>1){ tr.remove(); refresh(); } };
    tr.querySelectorAll("input").forEach(i=>i.oninput=refresh); tbody.append(tr);
  };
  const read=()=>({payeeName:$("#obName",body).value.trim(),taxId:$("#obTax",body).value.replace(/\D/g,""),address:$("#obAddr",body).value.trim(),whtRate:Number($("#obRate",body).value),
    advanceDeduction:Number($("#obAdv",body).value||0),attendanceBonus:Number($("#obBonus",body).value||0),billDate:$("#obDate",body).value,payDate:$("#obPay",body).value,note:$("#obNote",body).value.trim(),
    items:[...tbody.children].map(tr=>({label:$(".ob-l",tr).value.trim(),qty:Number($(".ob-q",tr).value),unitPrice:Number($(".ob-u",tr).value)})).filter(i=>i.label||i.unitPrice)});
  const refresh=()=>{
    { // Payee looks like an employee: their advances/bonus belong in payroll.
      const nm=$("#obName",body).value.trim().toLowerCase(), w=$("#obEmpWarn",body);
      const emp=nm&&(state.employees||[]).find(e=>e.status==="active"&&String(e.name||"").trim().toLowerCase()===nm);
      w.hidden=!emp; if(emp) w.innerHTML=`ชื่อนี้ตรงกับพนักงาน <b>${esc(emp.name)} (${esc(emp.id)})</b> · เงินเบิกและเบี้ยขยันของพนักงานให้หักผ่านหน้ารอบจ่าย › งวดพิเศษและเอกสาร ถ้ากรอกที่นี่ด้วยจะถูกนับซ้ำ`;
    }
    const v=read(), c=obillCalc(v.items,v.whtRate,v.advanceDeduction,v.attendanceBonus);
    [...tbody.children].forEach(tr=>{ const a=round2(Number($(".ob-q",tr).value||0)*Number($(".ob-u",tr).value||0)); $(".ob-a",tr).textContent=a?fmtMoney(a):"—"; });
    $("#obPreview",body).innerHTML=`<div class="obp-top"><b>บิลค่าจ้างผู้รับเหมา</b><span>${b.billNo?esc(b.billNo):"เลขที่ออกให้ตอนกดออกบิล"}</span></div>
      <div class="obp-meta"><div><span>ผู้รับเงิน</span> <b>${esc(v.payeeName||"—")}</b>${v.taxId?`<div class="sub">เลขผู้เสียภาษี ${esc(v.taxId)}</div>`:""}</div><div style="text-align:right"><span>วันที่</span> ${v.billDate?fmtDate(v.billDate):"—"}${v.payDate?`<div><span>วันที่จ่าย</span> ${fmtDate(v.payDate)}</div>`:""}</div></div>
      <table><tr><th>รายการ</th><th class="num">จำนวน</th><th class="num">เงิน (บาท)</th></tr>${c.rows.filter(i=>i.label).map(i=>`<tr><td>${esc(i.label)}</td><td class="num">${fmtNum(i.qty)}</td><td class="num">${fmtMoney(i.amount)}</td></tr>`).join("")||'<tr><td colspan="3" class="sub">ยังไม่มีรายการ</td></tr>'}<tr><td>เบี้ยขยัน</td><td class="num">—</td><td class="num">${fmtMoney(c.bonus)}</td></tr></table>
      <div class="obp-sum"><div><span>รวมรายได้ก่อนหัก</span><span>${fmtMoney(c.gross)}</span></div>${v.whtRate?`<div><span>หัก ณ ที่จ่าย ${v.whtRate}% (ภ.ง.ด.3)</span><span>−${fmtMoney(c.wht)}</span></div>`:""}<div><span>หักเงินเบิกล่วงหน้า</span><span>${c.advance?"−"+fmtMoney(c.advance):fmtMoney(0)}</span></div><div class="t"><span>จ่ายสุทธิ</span><span>฿${fmtMoney(c.net)}</span></div></div>`;
  };
  (b.items?.length?b.items:[{label:"",qty:1,unitPrice:""}]).forEach(addRow);
  $("#obAdd",body).onclick=()=>{ addRow(); refresh(); $(".ob-l",tbody.lastElementChild).focus(); };
  body.querySelectorAll("#obName,#obTax,#obAddr,#obRate,#obDate,#obPay,#obNote,#obAdv,#obBonus").forEach(i=>{ i.oninput=refresh; i.onchange=refresh; });
  $("#obName",body).addEventListener("change",()=>{ const p=payees.find(x=>x.name===$("#obName",body).value.trim()); if(p){ if(!$("#obTax",body).value) $("#obTax",body).value=p.taxId; if(!$("#obAddr",body).value) $("#obAddr",body).value=p.address; $("#obRate",body).value=String(p.whtRate); refresh(); } });
  refresh();
  let billId=b.billId||"";
  const send=async(issue,btn)=>withBtn(btn,async()=>{
    const v=read();
    if(!v.payeeName) return toast("กรอกชื่อผู้รับเงิน","bad");
    if(!v.items.length||v.items.some(i=>!i.label||!(i.qty>0)||!(i.unitPrice>0))) return toast("ทุกรายการต้องมีชื่องาน จำนวน และราคา","bad");
    if(v.taxId&&v.taxId.length!==13) return toast("เลขผู้เสียภาษีต้องมี 13 หลัก","bad");
    { const c=obillCalc(v.items,v.whtRate,v.advanceDeduction,v.attendanceBonus); if(v.advanceDeduction<0||c.net<0) return toast("ยอดหักเงินเบิกต้องไม่เกินยอดหลังหัก ณ ที่จ่าย","bad"); }
    if(issue){ const c=obillCalc(v.items,v.whtRate,v.advanceDeduction,v.attendanceBonus); if(!confirm(`ออกบิลให้ ${v.payeeName}\nจ่ายสุทธิ ฿${fmtMoney(c.net)}\n\nถ้าผิด ยกเลิกแล้วออกใหม่ได้`)) return; }
    try{
      const r=await api("admin_save_outsource_bill",{...v,billId,issue});
      billId=r.billId||billId; closeModal(); toast(issue?`ออกบิล ${r.billNo} แล้ว`:"บันทึกไว้แล้ว ยังไม่ได้ออกบิล","good");
      await renderOutsourceBills();
      if(issue&&r.bill) printOutsourceBill(r.bill);
    }catch(err){ toast(err.message,"bad"); }
  });
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
    const issue=el('<button class="btn ok">ออกบิล</button>'); issue.onclick=()=>send(true,issue);
  openModal(b.billId?"ออกบิลผู้รับเหมา":"ออกบิลผู้รับเหมาใหม่",body,[cancel,issue]);
  $("#modal").classList.add("obill-modal");
}
async function deleteOutsourceDraft(b){
  if(!confirm(`ลบบิลที่ยังไม่ได้ออกของ ${b.payeeName} (${fmtBaht(b.net)})?`)) return;
  try{ await api("admin_delete_outsource_draft",{billId:b.billId}); toast("ลบแล้ว","good"); renderOutsourceBills(); }catch(err){ toast(err.message,"bad"); }
}
function voidOutsourceBill(b){
  const body=el(`<div><div class="notice amber">ยกเลิก <b>${esc(b.billNo)}</b> · ${esc(b.payeeName)} · ${fmtBaht(b.net)}<br>เลขที่บิลนี้จะไม่ถูกนำกลับมาใช้ ถ้าต้องการแก้ยอด ให้ใช้ “ทำซ้ำเป็นบิลใหม่”</div><div class="field"><label for="obWhy">เหตุผลที่ยกเลิก</label><input id="obWhy" maxlength="500" required></div></div>`);
  const cancel=el('<button class="btn sub">ไม่ยกเลิก</button>'); cancel.onclick=closeModal;
  const ok=el('<button class="btn danger">ยกเลิกบิล</button>');
  ok.onclick=()=>withBtn(ok,async()=>{ const reason=$("#obWhy",body).value.trim(); if(!reason) return toast("ระบุเหตุผล","bad"); try{ await api("admin_void_outsource_bill",{billId:b.billId,reason}); closeModal(); toast("ยกเลิกบิลแล้ว","good"); renderOutsourceBills(); }catch(err){ toast(err.message,"bad"); } });
  openModal("ยกเลิกบิลผู้รับเหมา",body,[cancel,ok]);
}
async function printOutsourceBill(b){
  const w=window.open("","_blank");
  if(!w) return toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างใหม่ — อนุญาตแล้วลองใหม่","bad");
  let settings={}; try{ settings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){}
  const issuer=invoiceIssuer(settings);
  const money=n=>Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const dateTh=iso=>{ if(!iso) return "—"; const d=new Date(iso+"T00:00:00+07:00"); return isNaN(d)?esc(iso):d.toLocaleDateString("th-TH",{dateStyle:"long"}); };
  const isVoid=b.status==="void";
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>บิลค่าจ้างผู้รับเหมา ${esc(b.billNo)}</title>
    <style>${PRINT_FONTS}
      *{box-sizing:border-box} body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#182328;margin:0;padding:24px;background:#f0f1f2}
      .sheet{position:relative;max-width:720px;min-height:960px;margin:0 auto;background:#fff;padding:44px 48px;box-shadow:0 3px 14px rgba(33,45,51,.12)}
      .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:2px solid #173a63;padding-bottom:20px}.issuer-brand{display:flex;align-items:flex-start;gap:16px;min-width:0}.issuer-logo{width:84px;height:84px;object-fit:contain}
      .co-name{font-size:20px;font-weight:700;line-height:1.25;color:#173a63;margin:0}.co-en{font-size:12px;color:#48545b;margin:2px 0 8px}.co-line{font-size:12px;color:#48545b;line-height:1.55}
      .doc-title{flex:0 0 220px;text-align:right}.doc-title h1{font-size:25px;line-height:1.4;margin:0;color:#1b272d}.doc-title .sub{font-size:11px;letter-spacing:.7px;color:#677074}.doc-title .no{font-size:12px;color:#48545b;margin-top:6px}
      .meta{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:22px;padding:14px 0;border-bottom:1px solid #dfe2e5;font-size:13px;line-height:1.7}.meta .k{color:#737c80}
      table{width:100%;border-collapse:collapse;margin-top:24px;font-size:14px}th{background:#173a63;color:#fff;text-align:left;padding:10px 12px;font-weight:600}th.num,td.num{text-align:right}td{padding:10px 12px;border-bottom:1px solid #dfe2e5}
      .totals{margin-top:18px;margin-left:auto;width:330px;font-size:14px}.totals div{display:flex;justify-content:space-between;gap:20px;padding:7px 4px}.totals .ded{color:#48545b}.totals .grand{border-top:2px solid #173a63;margin-top:5px;padding-top:10px;font-size:19px;font-weight:700;color:#1b272d}
      .note{margin-top:22px;padding:10px 12px;border-left:3px solid #2e3b41;background:#f6f7f8;font-size:12px;line-height:1.55;color:#58656c}
      .foot{margin-top:64px;display:flex;justify-content:space-between;font-size:13px;color:#48545b}.foot div{width:44%;border-top:1px solid #929b9f;padding-top:8px;text-align:center}
      .void{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;font-size:120px;font-weight:700;color:rgba(188,33,34,.14);transform:rotate(-24deg)}
      .toolbar{max-width:720px;margin:0 auto 14px;text-align:right}.pbtn{font:inherit;font-size:14px;padding:9px 18px;border:0;border-radius:8px;background:#2e3b41;color:#fff;cursor:pointer}
      @page{size:A4;margin:12mm}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none;max-width:none;min-height:0;padding:0}.toolbar{display:none}}
      .sheet,.sheet *{print-color-adjust:exact;-webkit-print-color-adjust:exact}
      ${PAY_DOC_BLUE}
      @media print{.foot{margin-top:72px}}
    </style></head><body>
    <div class="toolbar"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet">${isVoid?'<div class="void">ยกเลิก</div>':""}
      <div class="top"><div class="issuer-brand">${printLogoMarkup(issuer)}<div><p class="co-name">${esc(issuer.name)}</p>${issuer.nameEn?`<p class="co-en">${esc(issuer.nameEn)}</p>`:""}<div class="co-line">${esc(issuer.address)}</div><div class="co-line">เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div></div></div>
        <div class="doc-title"><h1>บิลค่าจ้างผู้รับเหมา</h1><div class="sub">OUTSOURCE PAYMENT VOUCHER</div><div class="no">เลขที่ ${esc(b.billNo)}</div></div></div>
      <div class="meta"><div><div><span class="k">ผู้รับเงิน</span> <strong>${esc(b.payeeName)}</strong></div>${b.taxId?`<div><span class="k">เลขผู้เสียภาษี</span> ${esc(b.taxId)}</div>`:""}${b.address?`<div><span class="k">ที่อยู่</span> ${esc(b.address)}</div>`:""}</div>
        <div style="text-align:right"><div><span class="k">วันที่</span> <strong>${dateTh(b.billDate)}</strong></div>${b.payDate?`<div><span class="k">วันที่จ่าย</span> ${dateTh(b.payDate)}</div>`:""}${b.status==="paid"?`<div><span class="k">สถานะ</span> จ่ายแล้ว${b.paidRef?" · "+esc(b.paidRef):""}</div>`:""}</div></div>
      <table><thead><tr><th>รายการ</th><th class="num">จำนวน</th><th class="num">ราคา/หน่วย</th><th class="num">เงิน (บาท)</th></tr></thead><tbody>
        ${b.items.map(i=>`<tr><td>${esc(i.label)}</td><td class="num">${fmtNum(i.qty)}</td><td class="num">${money(i.unitPrice)}</td><td class="num">${money(i.amount)}</td></tr>`).join("")}<tr><td>เบี้ยขยัน</td><td class="num">—</td><td class="num">—</td><td class="num">${money(b.attendanceBonus||0)}</td></tr></tbody></table>
      <div class="totals"><div><span>รวมรายได้ก่อนหัก</span><span>${money(round2(b.subtotal+(b.attendanceBonus||0)))}</span></div>${b.whtRate?`<div class="ded"><span>หัก ณ ที่จ่าย ${b.whtRate}% (ภ.ง.ด.3)</span><span>-${money(b.wht)}</span></div>`:""}<div class="ded"><span>หักเงินเบิกล่วงหน้า</span><span>${b.advanceDeduction?"-"+money(b.advanceDeduction):money(0)}</span></div><div class="grand"><span>จ่ายสุทธิ</span><span>฿${money(b.net)}</span></div></div>
      ${b.note||isVoid?`<div class="note">${b.note?esc(b.note):""}${isVoid?`${b.note?"<br>":""}<b>ยกเลิกแล้ว</b> · ${esc(b.voidReason)}`:""}</div>`:""}
      <div class="foot"><div>ลงชื่อผู้รับเงิน<br>${esc(b.payeeName)}</div><div>ผู้จ่ายเงิน<br>${esc(issuer.name)}</div></div>
    </div></body></html>`;
  w.document.open(); w.document.write(html); w.document.close(); wirePrintDoc(w);
}

function compressInvoiceLogo(file){
  return new Promise((resolve,reject)=>{
    if(!file) return reject(new Error("ไม่พบไฟล์โลโก้"));
    if(!/^image\/(png|jpeg|webp)$/i.test(file.type)) return reject(new Error("เลือกไฟล์ PNG, JPG หรือ WEBP เท่านั้น"));
    if(file.size>8*1024*1024) return reject(new Error("ไฟล์ต้นฉบับต้องไม่เกิน 8 MB"));
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("อ่านไฟล์โลโก้ไม่สำเร็จ"));
    reader.onload=()=>{
      const image=new Image();
      image.onerror=()=>reject(new Error("ไฟล์รูปภาพไม่สมบูรณ์"));
      image.onload=()=>{
        const max=640, scale=Math.min(1,max/Math.max(image.naturalWidth,image.naturalHeight));
        const canvas=document.createElement("canvas");
        canvas.width=Math.max(1,Math.round(image.naturalWidth*scale)); canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
        const ctx=canvas.getContext("2d"); ctx.fillStyle="#ffffff"; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(image,0,0,canvas.width,canvas.height);
        const imageData=canvas.toDataURL("image/jpeg",.86);
        if(imageData.length>1400000) return reject(new Error("โลโก้หลังบีบอัดยังใหญ่เกินไป กรุณาใช้รูปที่เล็กลง"));
        resolve({imageData,fileName:(file.name||"invoice-logo").replace(/\.[^.]+$/," ").trim()+".jpg"});
      };
      image.src=String(reader.result||"");
    };
    reader.readAsDataURL(file);
  });
}

async function invoiceSettingsDialog(){
  let settings;
  try{ settings=(await api("admin_get_settings")).settings||{}; }
  catch(err){ toast(err.message||"โหลดการตั้งค่าหัวบิลไม่สำเร็จ","bad"); return; }
  const issuer=invoiceIssuer(settings), body=el(`<div>
    <div class="notice blue">ข้อมูลนี้จะแสดงบนใบลงเวลาและสลิปเงินเดือนที่ออกหลังจากบันทึก การเปลี่ยนค่าไม่แก้เอกสารเดิม</div>
    <div class="grid2">
      ${field("ชื่อบริษัท / ร้าน", `<input id="invCompany" maxlength="160" value="${esc(issuer.name)}">`).outerHTML}
      ${field("ชื่อภาษาอังกฤษ", `<input id="invCompanyEn" maxlength="160" value="${esc(issuer.nameEn)}">`).outerHTML}
    </div>
    ${field("ที่อยู่บริษัท", `<textarea id="invAddress" maxlength="500" rows="3">${esc(issuer.address)}</textarea>`).outerHTML}
    <div class="grid2">
      ${field("โทรศัพท์", `<input id="invPhone" maxlength="80" value="${esc(issuer.phone)}">`).outerHTML}
      ${field("เลขประจำตัวผู้เสียภาษี", `<input id="invTaxId" maxlength="40" value="${esc(issuer.taxId)}">`).outerHTML}
      ${field("เลขนำหน้าเอกสาร", `<input id="invPrefix" maxlength="20" value="${esc(issuer.prefix)}" placeholder="เช่น PAY">`).outerHTML}
      ${field("VAT (%)", `<input id="invVat" type="number" min="0" max="100" step="0.01" value="${esc(issuer.vatRate)}">`).outerHTML}
    </div>
    ${field("ข้อความท้ายเอกสาร", `<input id="invFooter" maxlength="300" value="${esc(issuer.footer)}">`).outerHTML}
    <div class="field"><label>โลโก้บนเอกสาร</label><input id="invLogo" type="file" accept="image/png,image/jpeg,image/webp"><div class="hint">PNG, JPG หรือ WEBP · ระบบย่อภาพก่อนอัปโหลดและเก็บไว้ในระบบ · ใช้กับใบลงเวลาและสลิปเงินเดือน</div><div id="invLogoPreview" style="margin-top:8px">${printLogoMarkup(issuer,"invoice-logo-preview")}</div></div>
  </div>`);
  const fileInput=$("#invLogo",body), preview=$("#invLogoPreview",body);
  fileInput.onchange=()=>{ const f=fileInput.files&&fileInput.files[0]; if(!f) return; const url=URL.createObjectURL(f); preview.innerHTML=`<img src="${esc(url)}" alt="ตัวอย่างโลโก้ใหม่" style="max-width:110px;max-height:72px;object-fit:contain;border:1px solid var(--line);border-radius:8px;padding:5px;background:#fff"> <span class="sub">จะอัปโหลดเมื่อกดบันทึก</span>`; };
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">บันทึกข้อมูลเอกสาร</button>`);
  save.onclick=()=>withBtn(save, async ()=>{
    const payload={invoice_company_name:$("#invCompany",body).value,invoice_company_name_en:$("#invCompanyEn",body).value,invoice_address:$("#invAddress",body).value,invoice_phone:$("#invPhone",body).value,invoice_tax_id:$("#invTaxId",body).value,invoice_prefix:$("#invPrefix",body).value,invoice_vat_rate:$("#invVat",body).value,invoice_footer:$("#invFooter",body).value};
    const saved=await api("admin_save_settings",{settings:payload});
    let finalSettings=saved.settings||payload;
    const file=fileInput.files&&fileInput.files[0];
    if(file){ const packed=await compressInvoiceLogo(file); const uploaded=await api("admin_upload_invoice_logo",packed); finalSettings={...finalSettings,...(uploaded.settings||{})}; }
    state.invoiceSettings=finalSettings; closeModal(); toast(file?"บันทึกข้อมูลเอกสารและอัปโหลดโลโก้แล้ว":"บันทึกข้อมูลเอกสารแล้ว","good"); renderSettings();
  });
  openModal("บริษัทและโลโก้เอกสาร",body,[cancel,save]);
}

async function newInvoiceDialog(){
  if(!Object.keys(state.invoiceSettings||{}).length){
    try{ state.invoiceSettings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){ /* Server remains source of truth on create. */ }
  }
  const issuer=invoiceIssuer(state.invoiceSettings), vatRate=Math.max(0,Number(issuer.vatRate||0))/100;
  const body=el(`<div></div>`);
  body.append(
    field("ลูกค้า", `<input id="iCust" type="text" required>`),
    field("รายละเอียด", `<textarea id="iDesc" rows="2"></textarea>`),
  );
  const g=el(`<div class="grid2"></div>`);
  g.append(
    field("ยอดก่อน VAT (บาท)", `<input id="iSub" type="number" min="0" step="0.01">`),
    field("ครบกำหนด", `<input id="iDue" type="date" value="${todayISO()}">`),
  );
  body.append(g);
  const vatLine=el(`<div class="notice blue" style="margin-top:4px">VAT ${esc(issuer.vatRate)}% และยอดรวมจะคำนวณโดยเซิร์ฟเวอร์</div>`);
  body.append(vatLine);
  const sub=g.querySelector("#iSub");
  sub.oninput=()=>{ const s=parseFloat(sub.value)||0; vatLine.innerHTML=`VAT ${esc(issuer.vatRate)}% = <b>${fmtBaht(s*vatRate)}</b> · ยอดรวม = <b>${fmtBaht(s*(1+vatRate))}</b>`; };
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">สร้างใบแจ้งหนี้</button>`);
  save.onclick=()=>withBtn(save, async ()=>{
    const customer=$("#iCust").value.trim(), description=$("#iDesc").value.trim(), subtotal=parseFloat($("#iSub").value), dueDate=$("#iDue").value;
    if(!customer){ fieldBad("#iCust","กรอกชื่อลูกค้า"); return; }
    if(!description){ fieldBad("#iDesc","กรอกรายละเอียด"); return; }
    if(!(subtotal>=0)){ fieldBad("#iSub","ยอดก่อน VAT ต้องเป็นตัวเลขตั้งแต่ 0 บาทขึ้นไป"); return; }
    if(!dueDate){ fieldBad("#iDue","เลือกวันครบกำหนด"); return; }
    try{ await api("admin_create_invoice",{customer, description, subtotal, dueDate});
      closeModal(); renderInvoices(); toast("สร้างใบแจ้งหนี้แล้ว (สถานะ: ร่าง)","good");
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("สร้างใบแจ้งหนี้ใหม่", body, [cancel, save]);
}

async function invStatus(btn, invoiceNo, status){
  const verb={issued:"ออกบิล","void":"ยกเลิก"}[status];
  if(status==="void" && !await confirmDialog("ยกเลิกใบแจ้งหนี้",`ยกเลิก <b>${esc(invoiceNo)}</b>?`,{danger:true,okText:"ยกเลิกบิล"})) return;
  await withBtn(btn, async ()=>{
    try{ await api("admin_update_invoice_status",{invoiceNo, status}); toast(verb+"แล้ว","good"); renderInvoices(); }
    catch(err){ toast(err.message,"bad"); }
  });
}
function payInvoice(invoiceNo){
  const body=el(`<div></div>`);
  body.append(field("เลขอ้างอิงการโอน", `<input id="payRef" type="text" placeholder="เช่น เลขสลิป / เลขโอน" required>`,
    "จำเป็นต้องมีเมื่อเปลี่ยนสถานะเป็น “ชำระแล้ว”"));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">บันทึกชำระ</button>`);
  ok.onclick=()=>withBtn(ok, async ()=>{
    const paymentReference=$("#payRef").value.trim();
    if(!paymentReference){ toast("กรอกเลขอ้างอิงก่อน","bad"); return; }
    try{ await api("admin_update_invoice_status",{invoiceNo, status:"paid", paymentReference});
      closeModal(); renderInvoices(); toast("บันทึกการชำระแล้ว","good");
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("บันทึกการชำระ "+invoiceNo, body, [cancel, ok]);
}

async function voidAttendanceDay(d, reload, btn){
  if(!d) return;
  if(!await confirmDialog("ยกเลิกบันทึกเวลา",
    `ยกเลิก (void) บันทึกเวลาของ <b>${esc(d.name)}</b> วันที่ <b>${fmtDate(d.date)}</b>?<br>วันนี้จะไม่ถูกนับในเงินเดือน แต่ยัง<b>เก็บประวัติไว้</b> (ไม่ลบจริง)`,
    {danger:true, okText:"ยกเลิกวันนี้"})) return;
  await withBtn(btn, async()=>{
    try{ const r=await api("admin_void_attendance_day",{employeeId:d.employeeId, date:d.date, reviewer:state.reviewer||"Admin"});
      toast("ยกเลิกแล้ว ("+(r.voided||0)+" รายการ)","good"); if(reload) reload();
    }catch(err){ toast(err.message,"bad"); }
  });
}

/* =================================================================
   AUDIT LOG
   ================================================================= */
const AUDIT_LABEL={
  advance_approved:"อนุมัติเบิกเงิน",advance_rejected:"ปฏิเสธเบิกเงิน",advance_paid:"จ่ายเงินเบิก",
  leave_approved:"อนุมัติลา",leave_rejected:"ปฏิเสธลา",time_request_approved:"อนุมัติ OT/เวลา",time_request_rejected:"ปฏิเสธ OT/เวลา",
  overtime_added:"บันทึก OT",payroll_locked:"ออกสลิปเงินเดือน",attendance_voided:"ยกเลิกบันทึกเวลา",
  attendance_manual_check_in:"ลงเวลาเข้าแทน",attendance_manual_check_out:"ลงเวลาออกแทน",
  password_reset:"รีเซ็ตรหัสผ่าน",pay_rule_saved:"ตั้งค่าจ้าง",settings_saved:"แก้ตั้งค่า",
  admin_user_saved:"บันทึกบัญชีแอดมิน",admin_user_deleted:"ลบบัญชีแอดมิน",
  advance_deleted:"ลบคำขอเบิก",advance_edited:"แก้ไขคำขอเบิก",attendance_admin:"แอดมินแก้เวลา",attendance_clear:"ล้างเวลาวันนั้น",attendance_set:"ตั้งเวลาเข้า/ออก",
  employee_resignation_set:"บันทึกลาออก",employee_resignation_cleared:"ยกเลิกการลาออก",employee_resigned_deactivated:"ปิดบัญชีพนักงานที่ลาออก",
  invoice_created:"สร้างใบแจ้งหนี้",invoice_issued:"ออกใบแจ้งหนี้",invoice_paid:"ชำระใบแจ้งหนี้",invoice_void:"ยกเลิกใบแจ้งหนี้",
  leave_deleted:"ลบคำขอลา",leave_edited:"แก้ไขคำขอลา",payroll_paid:"จ่ายงวดเงินเดือน",payroll_unlocked:"แก้สลิปแล้วออกใหม่",payslip_issued:"ออกสลิปเงินเดือน",
  time_request_deleted:"ลบคำขอ OT/เวลา",time_request_edited:"แก้ไขคำขอ OT/เวลา",employee_deleted:"ลบพนักงาน",employee_deactivated:"ปิดใช้งานพนักงาน",pay_schedule_saved:"ตั้งวิธีจ่ายเงินเดือน",salary_transfer_saved:"บันทึกการโอนเงินเดือน",salary_transfer_deleted:"ยกเลิกรายการโอนเงินเดือน",
  admin_login:"เข้าสู่ระบบหลังบ้าน",admin_password_upgraded:"ปรับรหัสผ่านให้ปลอดภัยขึ้น",employee_saved:"บันทึกข้อมูลพนักงาน",employee_sso_saved:"ตั้งประกันสังคมรายคน",employee_shift_saved:"กำหนดเวลาเข้า–ออกรายคน",
  employee_identity_approved:"ยืนยันข้อมูลส่วนตัว",employee_identity_rejected:"ไม่รับข้อมูลส่วนตัว",
  invoice_logo_uploaded:"เปลี่ยนโลโก้เอกสาร",holiday_saved:"บันทึกวันหยุด",holiday_deleted:"ลบวันหยุด",site_saved:"บันทึกจุดเช็กอิน",
  leave_added:"บันทึกวันลาให้",overtime_requested:"บันทึก OT รออนุมัติ",time_request_cancelled:"ยกเลิก OT/เวลา",
  outsource_bill_issued:"ออกบิลผู้รับเหมา",outsource_bill_paid:"จ่ายบิลผู้รับเหมา",outsource_bill_void:"ยกเลิกบิลผู้รับเหมา",
  payroll_adjustment_created:"เพิ่ม/หักเงิน",payroll_adjustment_edited:"แก้รายการเพิ่ม/หักเงิน",payroll_adjustment_deleted:"ลบรายการเพิ่ม/หักเงิน",
  recurring_item_saved:"บันทึกรายการประจำ",recurring_item_deleted:"ลบรายการประจำ",
  sheet_reviewed:"ตรวจใบลงเวลาแล้ว",sheet_unreviewed:"ยกเลิกการตรวจใบลงเวลา",
  advance_submitted:"บันทึกคำขอเบิก",pay_account_saved:"บันทึกเลขบัญชีโอนเงิน",pay_account_deleted:"ลบเลขบัญชีโอนเงิน",advance_rule_override:"อนุญาตเบิกเกินกติกา",advance_cash_repaid:"คืนเงินเบิกเป็นเงินสด",
  advance_skip_set:"เลื่อนหักเงินเบิก",advance_skip_cleared:"ยกเลิกการเลื่อนหัก",error_log_cleared:"ล้างรายการข้อผิดพลาด"};
async function renderErrorPanel(node){
  let data; try{ data=await api("admin_list_errors"); }catch(_){ return; }
  const list=data.errors||[], src={edge:"ระบบหลังบ้าน",admin:"หน้าแอดมิน",employee:"แอปพนักงาน"};
  const day=Date.now()-86400000, recent=list.filter(e=>new Date(e.lastAt).getTime()>day).length;
  const panel=el(`<div class="panel" id="errorPanel"><div class="head"><h2>ข้อผิดพลาดของระบบ</h2><span class="sub" style="margin-left:8px">${list.length?`${fmtInt(list.length)} รายการ · 24 ชม.ล่าสุด ${fmtInt(recent)}`:"ไม่มีข้อผิดพลาด"}</span><div class="spacer"></div>${list.length?'<button class="btn sub sm" id="errClear">ล้างทั้งหมด</button>':""}</div>
    ${list.length?`<div class="body flush"><table><thead><tr><th>ล่าสุด</th><th>ที่มา</th><th>ข้อความ</th><th class="num">ครั้ง</th><th>ผู้ใช้ / หน้า</th></tr></thead><tbody>${list.map(e=>`<tr><td>${fmtDateTime(e.lastAt)}</td><td>${esc(src[e.source]||e.source)}${e.action?`<br><span class="sub">${esc(e.action)}</span>`:""}</td><td><details><summary>${esc(e.message)}</summary><pre style="white-space:pre-wrap;font-size:14px;margin:6px 0 0">${esc(e.detail||"—")}${e.userAgent?"\n\n"+esc(e.userAgent):""}</pre></details></td><td class="num">${fmtInt(e.count)}</td><td>${esc(e.actor||"—")}<br><span class="sub">${esc(e.url||"")}</span></td></tr>`).join("")}</tbody></table></div>`:'<div class="body"><p class="sub">ระบบจะบันทึกข้อผิดพลาดที่ไม่คาดคิดจากหลังบ้าน หน้าแอดมิน และแอปพนักงานไว้ที่นี่</p></div>'}</div>`);
  node.querySelector("#errorPanel")?.remove(); node.append(panel);
  const c=panel.querySelector("#errClear"); if(c) c.onclick=()=>withBtn(c,async()=>{ try{ await api("admin_clear_errors"); toast("ล้างแล้ว","good"); renderErrorPanel(node); }catch(err){ toast(err.message,"bad"); } });
}
async function renderAudit(){
  const node=$("#page-audit"); skeleton(node);
  try{
    const data=await api("admin_list_audit_log");
    const entries=data.entries||[];
    node.innerHTML=`
      ${groupTabsHtml("audit")}
      <div class="notice blue">ปัจจุบันระบบบันทึกเฉพาะการกระทำด้านการเงิน (ค่าจ้าง · ปิด/จ่ายงวด · ออกสลิป · เบิก · อนุมัติเวลา · ใบแจ้งหนี้) — รายการเก่าก่อนเปิดโหมดเก็บข้อมูลน้อยอาจมีการกระทำอื่นด้วย เช่น แก้/ลบเวลาลงงาน · แสดง 500 รายการล่าสุด ใช้ตรวจสอบย้อนหลังว่าใครทำอะไร</div>
      <div class="panel"><div class="head"><h2>ประวัติการใช้งาน</h2><span class="sub" id="auditCount" style="margin-left:8px">${fmtInt(entries.length)} รายการล่าสุด</span><div class="spacer"></div>
        <input type="search" id="auditSearch" placeholder="ค้นหา ผู้ทำ / การกระทำ / เป้าหมาย" style="width:240px;border:1px solid var(--line);border-radius:9px;padding:9px 11px;background:var(--card);color:var(--ink)"></div>
        <div class="body" style="padding:12px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line)">
          <div class="subtabs" id="auditFilters" style="flex-wrap:wrap"></div>
          <div class="spacer"></div>
          <label class="sub" style="display:flex;gap:6px;align-items:center">ผู้ทำ <select id="auditActor" style="border:1px solid var(--line);border-radius:8px;padding:6px 8px;background:var(--card);color:var(--ink)"></select></label>
          <label class="sub" style="display:flex;gap:6px;align-items:center">ตั้งแต่ <input type="date" id="auditFrom" style="border:1px solid var(--line);border-radius:8px;padding:6px 8px;background:var(--card);color:var(--ink)"></label>
          <label class="sub" style="display:flex;gap:6px;align-items:center">ถึง <input type="date" id="auditTo" style="border:1px solid var(--line);border-radius:8px;padding:6px 8px;background:var(--card);color:var(--ink)"></label>
          <button class="btn ghost" id="auditClear" type="button">ล้างตัวกรอง</button>
        </div>
        <div class="body flush"><table id="auditTable">
          <thead><tr><th>เวลา</th><th>ผู้ทำ</th><th>การกระทำ</th><th>เป้าหมาย</th><th>รายละเอียด</th></tr></thead>
          <tbody id="auditRows"></tbody></table></div>
      </div>`;
    void renderErrorPanel(node);
    const actionCounts={};
    entries.forEach(e=>{ actionCounts[e.action]=(actionCounts[e.action]||0)+1; });
    const actions=Object.keys(actionCounts).sort((a,b)=>actionCounts[b]-actionCounts[a]);
    let actFilter="";
    $("#auditFilters").innerHTML=`<button class="active" data-act="">ทั้งหมด</button>`+
      actions.map(a=>`<button data-act="${esc(a)}">${esc(AUDIT_LABEL[a]||a)} <span class="sub">${actionCounts[a]}</span></button>`).join("");
    // Dedicated "who did it" filter — distinct actors, sorted by frequency.
    const actorCounts={}; entries.forEach(e=>{ const a=e.actor||"—"; actorCounts[a]=(actorCounts[a]||0)+1; });
    const actors=Object.keys(actorCounts).sort((a,b)=>actorCounts[b]-actorCounts[a]);
    $("#auditActor").innerHTML=`<option value="">ทุกคน</option>`+
      actors.map(a=>`<option value="${esc(a)}">${esc(a)} (${actorCounts[a]})</option>`).join("");
    const draw=()=>{
      const q=($("#auditSearch").value||"").trim().toLowerCase();
      const actorSel=$("#auditActor").value;
      const from=$("#auditFrom").value, to=$("#auditTo").value;
      const fromT=from?new Date(from+"T00:00:00").getTime():null;
      const toT=to?new Date(to+"T23:59:59").getTime():null;
      const list=entries.filter(e=>{
        if(actFilter && e.action!==actFilter) return false;
        if(actorSel && (e.actor||"—")!==actorSel) return false;
        if(q && !(e.actor+e.action+(AUDIT_LABEL[e.action]||"")+e.target+e.detail).toLowerCase().includes(q)) return false;
        if(fromT||toT){ const t=new Date(e.at).getTime(); if(isNaN(t)) return false; if(fromT&&t<fromT) return false; if(toT&&t>toT) return false; }
        return true;
      });
      $("#auditCount").textContent=`${fmtInt(list.length)} / ${fmtInt(entries.length)} รายการ`;
      const tb=$("#auditRows");
      tb.innerHTML=list.length? list.map(e=>`<tr>
        <td class="sub" style="white-space:nowrap">${fmtDateTime(e.at)}</td>
        <td class="person">${esc(e.actor)}</td>
        <td><span class="badge grey">${esc(AUDIT_LABEL[e.action]||e.action)}</span></td>
        <td>${esc(e.target||"—")}</td><td class="sub">${esc(e.detail||"—")}</td></tr>`).join("")
        : `<tr><td colspan="5"><div class="empty">ไม่พบรายการ</div></td></tr>`;
      attachSort($("#auditTable"));
    };
    draw();
    $("#auditSearch").oninput=draw;
    $("#auditActor").onchange=draw;
    $("#auditFrom").onchange=draw;
    $("#auditTo").onchange=draw;
    $("#auditFilters").onclick=ev=>{ const b=ev.target.closest("button[data-act]"); if(!b) return;
      actFilter=b.dataset.act; $("#auditFilters").querySelectorAll("button").forEach(x=>x.classList.toggle("active",x===b)); draw(); };
    $("#auditClear").onclick=()=>{ actFilter=""; $("#auditSearch").value=""; $("#auditActor").value=""; $("#auditFrom").value=""; $("#auditTo").value="";
      $("#auditFilters").querySelectorAll("button").forEach(x=>x.classList.toggle("active",x.dataset.act==="")); draw(); };
  }catch(err){ errorBox(node, err, renderAudit); }
}

/* =================================================================
   SETTINGS (connection + admin accounts)
   ================================================================= */
async function renderSettings(){
  const node=$("#page-settings");
  setRouteShell(node,"settings");
  node.innerHTML=`
    ${groupTabsHtml("settings")}
    <div class="settings-workspace">
    <div class="directory-page-head bvn-page-head settings-page-head"><div><div class="route-eyebrow">การควบคุมระบบ</div><h2>ตั้งค่าบริษัทและกติกา</h2><p>กำหนดเอกสาร กะงาน และสิทธิ์ที่ใช้ทั้งบริษัท</p></div><div class="directory-count">สิทธิ์<br><b>${esc(ROLE_LABEL[state.role]||"ผู้ดูแล")}</b></div></div>
    <section class="settings-owner-control-center settings-payroll-checkline" aria-label="สิ่งที่ต้องตรวจสอบก่อนเปิดรอบเงินเดือน"><div class="settings-payroll-check-copy"><span class="settings-owner-kicker">ความพร้อมก่อนคิดเงินเดือน</span><b>สิ่งที่ต้องตรวจสอบก่อนเปิดรอบเงินเดือน</b><small>แก้ไขเฉพาะค่าที่มีผลต่อเงินเดือน</small></div><div class="settings-owner-actions settings-payroll-check-actions" id="settingsReady">${[["document","bill","บริษัท"],["work","clock","กะงาน"],["social","shield","ประกันสังคม"],["sites","pin","พื้นที่"]].map(([key,icon,label])=>`<div class="ready-mark" data-ready="${key}"><span>${lineIcon(icon)}</span><b>${label}</b><em>…</em></div>`).join("")}</div></section>
    <nav class="settings-section-nav" aria-label="หมวดการตั้งค่า"><button type="button" class="active" data-settings-section="policy"><span>01</span><b>กติกาบริษัท</b><small>กะงาน ประกันสังคม และพื้นที่เช็กอิน</small></button><button type="button" data-settings-section="admins"><span>02</span><b>ทีมผู้ดูแล</b><small>บัญชีและสิทธิ์การเข้าถึง</small></button><button type="button" data-settings-section="calendar"><span>03</span><b>ปฏิทินบริษัท</b><small>วันหยุดที่ใช้คำนวณรอบงาน</small></button><button type="button" data-settings-section="system"><span>04</span><b>สำรองและระบบ</b><small>กู้คืนข้อมูลและคำสั่งเสี่ยง</small></button></nav>
    <div class="set-tab active" data-tabpanel="policy">
    <div class="setting-group-label">กติกาและเวลา</div>
    <section class="settings-command settings-policy-console settings-simple-layout" aria-label="สิ่งที่มีผลต่อเวลาและสลิป"><header class="settings-policy-console-head"><div><span class="settings-kicker">ค่าที่ใช้งานจริง</span><h3>กติกาที่ใช้คำนวณรอบงาน</h3><p>ตรวจค่าเวลาและเงินสมทบที่มีผลต่อใบลงเวลาและสลิป</p></div><button type="button" class="btn sub sm" data-settings-action="document">แก้ไขข้อมูลบริษัท</button></header><div class="settings-core-grid settings-policy-grid policy-snapshot-grid" aria-label="สรุปกติกา"><article class="panel settings-policy-item policy-snapshot-item is-work"><div class="head"><div><span class="settings-policy-icon" aria-hidden="true">${lineIcon("clock")}</span><div><h2>กะงานและเวลา</h2><small>เวลาเข้าออกและเกณฑ์ OT</small></div></div><div class="spacer"></div><button class="btn sub sm settings-edit-btn" id="editWorkRules" data-settings-action="work">${lineIcon("edit")} แก้ไขกะงาน</button></div><div class="body"><span class="settings-policy-status" id="settingsWorkStatus">กำลังโหลดกติกา…</span><div id="workRulesSummary"><div class="empty">กำลังโหลดการตั้งค่าเวลาทำงาน…</div></div></div></article><article class="panel settings-policy-item policy-snapshot-item is-social"><div class="head"><div><span class="settings-policy-icon" aria-hidden="true">${lineIcon("bill")}</span><div><h2>ประกันสังคม</h2><small>อัตราหักและเพดานต่อเดือน</small></div></div><div class="spacer"></div><button class="btn sub sm settings-edit-btn" id="editSocialSecurity" data-settings-action="social">${lineIcon("edit")} แก้ไขประกันสังคม</button></div><div class="body"><span class="settings-policy-status" id="settingsSsoStatus">กำลังโหลดกติกา…</span><div id="socialSecuritySummary"><div class="empty">กำลังโหลดกติกาประกันสังคม…</div></div></div></article></div></section>
    <div class="setting-group-label">จุดเช็กอินที่อนุญาต</div>
    <section class="panel site-policy" aria-label="จุดเช็กอินที่อนุญาต"><div class="head"><div><b>จุดเช็กอินที่อนุญาต</b><span class="sub" style="margin-left:8px">กติกาพื้นที่สำหรับการลงเวลา</span></div><div class="spacer"></div><button class="btn ok sm" id="siteAddBtn">เพิ่มจุดเช็กอิน</button></div><div class="site-policy-note">พนักงานเช็กอินและเช็กเอาต์ได้เมื่ออยู่ในรัศมีของจุดที่เปิดใช้งาน</div><div class="body flush"><table id="siteTable"><thead><tr><th>พื้นที่</th><th class="num">รัศมี</th><th>สถานะ</th><th data-nosort></th></tr></thead><tbody id="siteRows"><tr><td colspan="4"><div class="empty">กำลังโหลดจุดเช็กอิน…</div></td></tr></tbody></table></div></section>
    </div>
    <div class="set-tab settings-admin-simple" data-tabpanel="admins">
    <div class="setting-group-label">ทีมผู้ดูแล</div>
    <details class="panel settings-fold" open><summary><span><b>บัญชีผู้ดูแลระบบ</b><small>จัดการผู้เข้าถึงและสิทธิ์การใช้งาน</small></span><span aria-hidden="true">⌄</span></summary><div class="body settings-fold-toolbar"><button class="btn ok sm" id="addAdmin">เพิ่มบัญชี</button></div>
      <div class="body flush"><table>
        <thead><tr><th>ชื่อผู้ใช้</th><th>รหัสผ่าน</th><th>ชื่อแสดง</th><th>สิทธิ์</th><th>สถานะ</th><th>จัดการ</th></tr></thead>
        <tbody id="adminRows"><tr><td colspan="6"><div class="empty">กำลังโหลด…</div></td></tr></tbody>
      </table></div>
    </details>
    </div>
    <div class="set-tab settings-calendar-simple" data-tabpanel="calendar">
    <div class="setting-group-label">ปฏิทินบริษัท</div>
    <section class="settings-support-grid settings-holiday-workspace" aria-label="วันหยุดบริษัท">
    <div class="panel settings-holiday-panel"><div class="head"><h2>วันหยุดบริษัท</h2><div class="spacer"></div><button class="btn ok sm" id="addHoliday">เพิ่ม</button></div>
      <div class="body flush"><table id="holTable"><thead><tr><th>วันที่</th><th>ชื่อวันหยุด</th></tr></thead>
      <tbody id="holRows"><tr><td colspan="2"><div class="empty">กำลังโหลด…</div></td></tr></tbody></table></div>
    </div></section>
    </div>
    <div class="set-tab settings-system-simple settings-recovery-zone" data-tabpanel="system">
    <div class="setting-group-label">ข้อมูลสำรอง</div>
    <details class="panel settings-fold"><summary><span><b>สำรองข้อมูล</b><small>ดาวน์โหลดข้อมูลตั้งค่าและพนักงานเป็นไฟล์สำรอง</small></span><span aria-hidden="true">⌄</span></summary>
      <div class="body">
        <p class="sub" style="margin:0 0 12px">ดาวน์โหลดข้อมูลตั้งค่า + รายชื่อพนักงาน + ค่าจ้าง + จุดเช็กอิน + วันหยุด + รายการงวดเงินเดือน เป็นไฟล์เดียว (เก็บไว้สำรอง หรือย้ายระบบในอนาคต) สำหรับเวลาเข้า-ออกให้ใช้ปุ่มส่งออก Excel ในหน้าเวลาทำงาน</p>
        <div class="toolbar"><button class="btn" id="backupBtn">ดาวน์โหลดไฟล์สำรอง</button></div>
      </div>
    </details>
    <div class="setting-group-label">คำสั่งที่ย้อนกลับไม่ได้</div>
    <div class="panel" style="border-color:#fecaca"><div class="head"><h2>เก็บเวลาเช็กอิน/เอาต์ 1 ปี</h2><span class="sub" style="margin-left:8px">เก็บไฟล์สำรองลงเครื่องก่อนล้างข้อมูลเก่า (การล้างย้อนกลับไม่ได้)</span>
      <div class="spacer"></div><button class="btn sub sm" id="readAttendanceArchive">เปิดดูไฟล์สำรอง</button><button class="btn sm" id="createAttendanceArchive">สร้างไฟล์สำรอง</button></div>
      <div class="body"><p class="sub" style="margin:0">ฐานข้อมูลเก็บเวลาเข้า–ออกย้อนหลัง 1 ปีเท่านั้น ข้อมูลที่เก่ากว่านั้นต้องดาวน์โหลดเป็นไฟล์สำรองลงเครื่องและเลือกไฟล์กลับมาเพื่อตรวจสอบก่อนระบบอนุญาตให้ล้าง</p>
      <input id="verifyAttendanceArchiveFile" type="file" accept="application/json,.json" style="display:none"><div class="notice blue" id="attendanceArchiveStatus" style="margin-top:12px">ยังไม่ได้สร้างไฟล์สำรอง ในรอบนี้</div><div class="toolbar" style="margin-top:12px"><button class="btn danger sm" id="purgeOldAttendance" disabled>ล้างเวลาเกิน 1 ปี</button></div></div>
    </div>
    <details class="settings-danger-fold"><summary>แสดงคำสั่งล้างข้อมูลทั้งหมด (ใช้เมื่อเริ่มใช้งานจริงเท่านั้น)</summary>
    <div class="panel" style="border-color:#fecaca"><div class="head"><h2 style="color:#b91c1e">เริ่มเก็บข้อมูลใหม่</h2><span class="sub" style="margin-left:8px">ล้างเฉพาะข้อมูลปฏิบัติการแบบถาวร</span>
      <div class="spacer"></div><button class="btn danger sm" id="factoryResetBtn">ล้างข้อมูล</button></div>
      <div class="body"><p class="sub" style="margin:0">ลบพนักงาน, ไซต์, เวลาเข้าออก, คำขอ, เงินล่วงหน้า, งวดเงินเดือน, ใบแจ้งหนี้, วันหยุด, การเข้าสู่ระบบของพนักงาน และบันทึกการใช้งานทั้งหมด แต่เก็บบัญชีผู้ดูแล และข้อมูลบริษัท/หัวบิลไว้</p>
      <div class="notice" style="margin-top:12px;border-color:#fecaca;background:#fff7f7;color:#991b1b">คำสั่งนี้ย้อนกลับไม่ได้ ต้องดาวน์โหลดไฟล์สำรองก่อน และยืนยันรหัสผ่านเจ้าของร้าน สองรอบภายใน 10 นาที</div></div>
    </div>
    </details>
    <details class="panel advanced-settings"><summary><span><b>การเชื่อมต่อขั้นสูง</b><small>สำหรับผู้ดูแลระบบเมื่อย้ายระบบหลังบ้าน</small></span><span aria-hidden="true">⌄</span></summary>
      <div class="body">
        <div class="field"><label>ที่อยู่ระบบหลังบ้าน (URL)</label><input id="setEndpoint" type="url" value="${esc(state.endpoint||"")}"></div>
        <div class="field"><label>รหัสเชื่อมต่อ (publishable key)</label><input id="setApikey" type="text" value="${esc(state.apikey||"")}" placeholder="sb_publishable_... (ถ้ามี)"></div>
        <div class="notice blue">ค่าเชื่อมต่อนี้บันทึกในเครื่องนี้เท่านั้น · รหัสเชื่อมต่อนี้เป็นแบบเปิดเผยได้ ไม่ใช่รหัสผ่าน</div>
        <div class="toolbar"><button class="btn" id="saveEndpoint">บันทึกที่อยู่</button></div>
      </div>
    </details></div></div>`;
  const selectSettingsSection=(t)=>{
    node.querySelectorAll(".set-tabs [data-set-tab]").forEach(x=>x.classList.toggle("active",x.dataset.setTab===t));
    node.querySelectorAll("[data-settings-section]").forEach(x=>x.classList.toggle("active",x.dataset.settingsSection===t));
    node.querySelectorAll("[data-tabpanel]").forEach(p=>p.classList.toggle("active",p.dataset.tabpanel===t));
  };
  node.querySelectorAll(".set-tabs [data-set-tab]").forEach(tab=>tab.onclick=()=>selectSettingsSection(tab.dataset.setTab));
  node.querySelectorAll("[data-settings-section]").forEach(tab=>tab.onclick=()=>selectSettingsSection(tab.dataset.settingsSection));
  $("#setEndpoint").value = state.endpoint || LS.getItem("bvn_endpoint") || DEFAULT_ENDPOINT;
  $("#saveEndpoint").onclick=(e)=>{ const v=$("#setEndpoint").value.trim(); if(!v){ toast("กรอกที่อยู่ระบบหลังบ้าน","bad"); return; }
    const k=(($("#setApikey")&&$("#setApikey").value)||"").trim();
    state.endpoint=v; state.apikey=k; LS.setItem("bvn_endpoint", v); LS.setItem("bvn_apikey", k); clearApiReadCache(); syncBackendBadge(); toast("บันทึกการเชื่อมต่อแล้ว","good"); };
  $("#addAdmin").onclick=()=>adminUserDialog(null);
  // Check-in sites are a company-wide policy — manage them here in Settings.
  if($("#siteAddBtn")){ $("#siteAddBtn").onclick=()=>siteDialog(null); loadSites(); }
  const openDocumentIdentity=()=>invoiceSettingsDialog();
  const openWorkRules=async()=>{
    try{ const d=await api("admin_get_settings"); workScheduleDialog(d.settings||{}); }
    catch(err){ toast(err.message,"bad"); }
  };
  const openSocialSecurity=async()=>{
    try{ const d=await api("admin_get_settings"); socialSecurityDialog(d.settings||{}); }
    catch(err){ toast(err.message,"bad"); }
  };
  // The compact settings layout opens document identity from the primary
  // command card, so the old standalone button may not be rendered.
  const documentIdentityButton=$("#editDocumentIdentity");
  if(documentIdentityButton) documentIdentityButton.onclick=openDocumentIdentity;
  $("#editWorkRules").onclick=openWorkRules;
  $("#editSocialSecurity").onclick=openSocialSecurity;
  node.querySelectorAll("[data-settings-action]").forEach(button=>button.onclick=()=>{
    const action=button.dataset.settingsAction;
    if(action==="document") openDocumentIdentity();
    if(action==="work") openWorkRules();
    if(action==="social") openSocialSecurity();
  });
  $("#addHoliday").onclick=()=>holidayDialog();

  $("#backupBtn").onclick=(e)=>withBtn(e.target, exportFullBackup);
  $("#createAttendanceArchive").onclick=(e)=>createAttendanceArchive(e.target);
  $("#readAttendanceArchive").onclick=()=>openAttendanceArchiveReader();
  $("#verifyAttendanceArchiveFile").onchange=(e)=>verifyAttendanceArchiveFile(e.target.files&&e.target.files[0]);
  $("#purgeOldAttendance").onclick=()=>purgeOldAttendanceDialog();
  $("#factoryResetBtn").onclick=()=>factoryResetDialog();
  loadSettingsCommandSummary(); loadSocialSecuritySummary(); loadWorkRulesSummary(); loadAdminUsers(); loadHolidays();
}

// ✓ = set, – = not set yet, ? = could not read. Read-only marks, not buttons.
async function markSettingsReady(){
  const host=$("#settingsReady"); if(!host) return;
  const [cfg,doc,sites]=await Promise.allSettled([api("admin_get_settings"),api("admin_get_invoice_settings"),api("admin_list_sites")]);
  const s=cfg.value?.settings, d=doc.value?.settings;
  const marks={
    document:d&&!!(invoiceIssuer(d).name&&invoiceIssuer(d).taxId),
    work:s&&!!(s.shift_start&&s.shift_end),
    social:s&&String(s.sso_enabled).toLowerCase()==="true",
    sites:sites.value&&(sites.value.sites||[]).some(x=>x.active),
  };
  host.querySelectorAll("[data-ready]").forEach(node=>{
    const v=marks[node.dataset.ready], em=node.querySelector("em");
    node.classList.toggle("is-set",v===true);
    em.textContent=v===true?"✓":v===false?"–":"?";
    em.title=v===true?"ตั้งค่าแล้ว":v===false?"ยังไม่ได้ตั้งค่า":"โหลดไม่สำเร็จ";
    em.setAttribute("aria-label",em.title);
  });
}
async function loadSettingsCommandSummary(){
  void markSettingsReady();
  const sso=$("#settingsSsoStatus"), work=$("#settingsWorkStatus");
  if(!sso&&!work) return;
  try{
    const s=(await api("admin_get_settings")).settings||{};
    const ssoEnabled=String(s.sso_enabled).toLowerCase()==="true";
    if(sso) sso.textContent=ssoEnabled?`หัก ${s.sso_rate||"5"}% · สูงสุด ${ssoCapText(s)}`:"ยังไม่เปิดหักประกันสังคม";
    if(work) work.textContent=`${normaliseTime(s.shift_start,"09:00")}–${normaliseTime(s.shift_end,"18:00")} · ผ่อนผัน ${s.shift_grace_min||"5"} นาที`;
  }catch(_){
    if(sso) sso.textContent="เปิดการตั้งค่าเพื่อดูรายละเอียด";
    if(work) work.textContent="เปิดการตั้งค่าเพื่อดูรายละเอียด";
  }
}

function socialSecurityDialog(s){
  const enabled=String(s.sso_enabled).toLowerCase()==="true";
  const body=el(`<div><div class="notice blue"><div><b>ใช้กับสลิปทุกคนในทุกงวด</b><br><span class="sub">ระบบคำนวณจากรายได้ก่อนหักตามอัตราและเพดานที่กำหนด ไม่สามารถเปลี่ยนแยกรายสลิปได้</span></div></div><label class="check" style="margin:14px 0"><input type="checkbox" id="policySso" ${enabled?"checked":""}> หักเงินสมทบกองทุนประกันสังคม</label><label class="check" style="margin:0 0 10px"><input type="checkbox" id="policySsoDaily" ${String(s.sso_daily_enabled).toLowerCase()==="true"?"checked":""}> หักประกันสังคมพนักงานรายวันด้วย <span class="sub">(ปิด = พนักงานรายวันไม่ถูกหัก)</span></label><div class="grid2"><div class="field"><label>อัตราเงินสมทบ (%)</label><input id="policySsoRate" type="number" min="0" max="100" step="0.5" value="${esc(s.sso_rate||"5")}"></div><div class="field"><label>เพดานเงินสมทบต่อเดือน (บาท)</label><label class="check" style="margin:0 0 6px"><input type="checkbox" id="policySsoCapAuto" ${ssoCapAuto(s)?"checked":""}> อัตโนมัติตามปี · ตอนนี้ ${fmtBaht(ssoStatutoryCap(todayISO()))}</label><input id="policySsoCap" type="number" min="0" step="1" value="${esc(s.sso_cap||"750")}" ${ssoCapAuto(s)?"disabled":""}></div></div></div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const save=el(`<button class="btn">บันทึกประกันสังคม</button>`);
  save.onclick=()=>withBtn(save,async()=>{try{await api("admin_save_settings",{settings:{sso_enabled:$("#policySso").checked,sso_daily_enabled:$("#policySsoDaily").checked,sso_rate:$("#policySsoRate").value,sso_cap:$("#policySsoCap").value,sso_cap_auto:$("#policySsoCapAuto").checked}}); clearApiReadCache(); closeModal(); toast("บันทึกกติกาประกันสังคมแล้ว","good"); loadSettingsCommandSummary(); loadSocialSecuritySummary();}catch(err){toast(err.message,"bad");}});
  openModal("ตั้งค่าประกันสังคม",body,[cancel,save]);
}

async function loadSocialSecuritySummary(){
  const box=$("#socialSecuritySummary"); if(!box) return;
  try{const s=(await api("admin_get_settings")).settings||{}, enabled=String(s.sso_enabled).toLowerCase()==="true";
    box.innerHTML=`<div class="policy-brief"><div class="policy-brief-main"><span class="badge ${enabled?"good":"grey"}">${enabled?"เปิดใช้งาน":"ไม่หัก"}</span><b>${enabled?`${esc(s.sso_rate||"5")}%`:"—"}</b><small>อัตราเงินสมทบ</small></div><div class="policy-brief-list"><span>เพดานต่อคน <b>${ssoCapText(s)}</b></span><span>ขอบเขต <b>สลิปทุกคน</b></span></div></div>`;
  }catch(err){box.innerHTML=`<div class="empty">${esc(err.message)}</div>`;}
}

async function loadWorkRulesSummary(){
  const box=$("#workRulesSummary"); if(!box) return;
  try{
    const s=(await api("admin_get_settings")).settings||{};
    const labels=[["1","จ."],["2","อ."],["3","พ."],["4","พฤ."],["5","ศ."],["6","ส."],["0","อา."]];
    const active=new Set(String(s.workdays||"1,2,3,4,5").split(","));
    const days=labels.filter(([id])=>active.has(id)).map(([,label])=>label).join(" ")||"ยังไม่ได้เลือก";
    box.innerHTML=`<div class="policy-brief policy-brief-work"><div class="policy-brief-main"><span class="policy-time">${esc(normaliseTime(s.shift_start,"09:00"))}–${esc(normaliseTime(s.shift_end,"18:00"))}</span><small>เวลาทำงานมาตรฐาน</small></div><div class="policy-brief-list"><span>ผ่อนผัน <b>${esc(s.shift_grace_min||"5")} นาที</b></span><span>พัก <b>${esc(s.lunch_break_min||"60")} นาที</b></span><span>OT <b>เกิน ${esc(s.ot_threshold_hours||"8")} ชม.</b></span><span>วันทำงาน <b>${days}</b></span></div></div>`;
  }catch(err){ box.innerHTML=`<div class="empty">${esc(err.message)}</div>`; }
}
async function loadHolidays(){
  const tb=$("#holRows"); if(!tb) return;
  try{ const d=await api("admin_list_holidays"); const hs=d.holidays||[];
    tb.innerHTML=hs.length? hs.map(h=>`<tr><td style="white-space:nowrap">${fmtDate(h.date)}</td><td class="holiday-name"><span class="holiday-name-text">${esc(h.name)}</span><button type="button" class="holiday-delete" data-holdel="${esc(h.date)}" aria-label="ลบวันหยุด ${esc(h.name)}">ลบ</button></td></tr>`).join("")
      : `<tr><td colspan="2"><div class="empty">ยังไม่มีวันหยุด</div></td></tr>`;
    tb.querySelectorAll("[data-holdel]").forEach(b=>b.onclick=()=>deleteHoliday(b.dataset.holdel));
  }catch(err){ tb.innerHTML=`<tr><td colspan="2"><div class="empty">${esc(err.message)}</div></td></tr>`; }
}
function holidayDialog(){
  const body=el(`<div></div>`);
  body.append(field("วันที่", `<input id="hDate" type="date" value="${todayISO()}">`));
  body.append(field("ชื่อวันหยุด", `<input id="hName" type="text" placeholder="เช่น วันปีใหม่">`, "พนักงานรายวันได้ค่าจ้างวันนี้ 1 วัน · ถ้าตรงกับวันหยุดประจำสัปดาห์ ให้ใส่วันหยุดชดเชยแทน"));
  const ok=el(`<button class="btn ok">บันทึก</button>`), cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  ok.onclick=()=>withBtn(ok, async ()=>{ const date=$("#hDate").value, name=$("#hName").value.trim()||"วันหยุด";
    if(!date){ toast("เลือกวันที่","bad"); return; }
    try{ const d=await api("admin_save_holiday",{date,name,reviewer:state.reviewer||"Admin"}); closeModal(); toast(d?.message||"บันทึกวันหยุดแล้ว",d?.closed?"bad":"good"); loadHolidays(); }
    catch(err){ toast(err.message,"bad"); } });
  openModal("เพิ่มวันหยุด", body, [cancel, ok]);
}
async function deleteHoliday(date){
  if(!await confirmDialog("ลบวันหยุด",`ลบวันหยุด <b>${fmtDate(date)}</b>?`,{danger:true,okText:"ลบ"})) return;
  try{ await api("admin_delete_holiday",{date,reviewer:state.reviewer||"Admin"}); toast("ลบแล้ว","good"); loadHolidays(); }
  catch(err){ toast(err.message,"bad"); }
}

async function loadAdminUsers(){
  const tb=$("#adminRows");
  try{
    const data=await api("admin_list_admin_users");
    const users=data.users||[];
    tb.innerHTML = users.length? users.map(u=>`<tr data-user="${esc(u.username)}">
        <td class="person">${esc(u.username)}</td><td><code style="font-size:14px">${esc(u.password||"ต้องตั้งใหม่")}</code></td><td>${esc(u.displayName)}</td>
        <td><span class="badge grey">${esc(ROLE_LABEL[u.role]||u.role||"เจ้าของระบบ")}</span></td>
        <td>${u.active?'<span class="badge">ใช้งาน</span>':'<span class="badge red">ปิด</span>'}</td>
        <td><div class="row-actions">
          <button class="btn sub sm" data-edit>แก้ไข</button>
          <button class="btn danger sm" data-del>ลบ</button></div></td></tr>`).join("")
      : `<tr><td colspan="6"><div class="empty">ยังไม่มีบัญชี</div></td></tr>`;
    tb.querySelectorAll("tr[data-user]").forEach(tr=>{
      const u=users.find(x=>x.username===tr.dataset.user);
      tr.querySelector("[data-edit]").onclick=()=>adminUserDialog(u);
      tr.querySelector("[data-del]").onclick=()=>deleteAdminUser(u);
      attachRowMenu(tr, [
        {label:"แก้ไข", fn:()=>adminUserDialog(u)},
        {label:"ลบบัญชี", danger:true, fn:()=>deleteAdminUser(u)},
      ]);
    });
  }catch(err){ tb.innerHTML=`<tr><td colspan="6"><div class="empty">${esc(err.message)}</div></td></tr>`; }
}

function adminUserDialog(u){
  const body=el(`<div></div>`);
  body.append(field("ชื่อผู้ใช้", `<input id="auUser" type="text" value="${u?esc(u.username):""}" ${u?"readonly":""} placeholder="เช่น admin2">`));
  body.append(field("ชื่อแสดง", `<input id="auName" type="text" value="${u?esc(u.displayName):""}" placeholder="เช่น คุณวรวุฒิ">`));
  body.append(field("สิทธิ์", `<select id="auRole"><option value="owner">เจ้าของระบบ — ทุกสิทธิ์</option><option value="manager">ผู้จัดการ — งานปฏิบัติการและการเงิน</option><option value="operations">ฝ่ายปฏิบัติการ — พนักงาน อนุมัติ เบิกเงิน</option><option value="finance">ฝ่ายการเงิน — ค่าจ้าง เงินเดือน บิล</option></select>`, "ระบบหลังบ้านตรวจสิทธิ์ซ้ำ ไม่ใช่เพียงซ่อนเมนู"));
  body.append(field(u?"รหัสผ่าน":"รหัสผ่าน", `<input id="auPass" type="text" value="${esc(u?.password||"")}" autocomplete="new-password" placeholder="รหัสผ่าน">`, u?"ใส่รหัสใหม่เมื่อต้องการเปลี่ยน":"ตั้งรหัสผ่านที่ผู้ดูแลคนนี้ใช้เข้าสู่ระบบ"));
  if(u) body.append(el(`<label class="check" style="margin-top:6px"><input type="checkbox" id="auActive" ${u.active?"checked":""}> เปิดใช้งานบัญชีนี้</label>`));
  const ok=el(`<button class="btn ok">บันทึก</button>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  ok.onclick=()=>withBtn(ok, async ()=>{
    const username=($("#auUser").value||"").trim(), displayName=($("#auName").value||"").trim(), password=$("#auPass").value, role=$("#auRole").value;
    const active=u?$("#auActive").checked:true;
    if(!username){ toast("กรอกชื่อผู้ใช้","bad"); return; }
    if(!u && !password){ toast("ตั้งรหัสผ่านให้บัญชีใหม่","bad"); return; }
    try{ await api("admin_upsert_admin_user",{username, displayName:displayName||username, password, active, role});
      const currentUser=String(state.username||"").toLowerCase()===username.toLowerCase();
      const accessChanged=currentUser && (!!password || role!==state.role || !active);
      closeModal();
      if(accessChanged){
        toast("สิทธิ์หรือรหัสผ่านของบัญชีนี้เปลี่ยนแล้ว — กรุณาเข้าสู่ระบบใหม่","good");
        setTimeout(()=>logout(),900);
        return;
      }
      toast("บันทึกบัญชีแล้ว","good"); loadAdminUsers();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal(u?"แก้ไขบัญชีแอดมิน":"เพิ่มบัญชีแอดมิน", body, [cancel, ok]);
  $("#auRole").value=u?.role||"owner";
}

async function deleteAdminUser(u){
  if(!u) return;
  if(!await confirmDialog("ลบบัญชีแอดมิน", `ลบบัญชี <b>${esc(u.username)}</b>?`, {danger:true, okText:"ลบ"})) return;
  try{ await api("admin_delete_admin_user",{username:u.username});
    if(String(state.username||"").toLowerCase()===String(u.username).toLowerCase()){
      toast("ลบบัญชีที่กำลังใช้งานแล้ว — กรุณาเข้าสู่ระบบใหม่","good"); setTimeout(()=>logout(),900); return;
    }
    toast("ลบบัญชีแล้ว","good"); loadAdminUsers(); }
  catch(err){ toast(err.message,"bad"); }
}

function factoryResetDialog(){
  const firstPassword=el(typedSecret("resetPasswordOne"));
  const phrase=el(`<input id="resetPhraseOne" type="text" autocomplete="off" placeholder="พิมพ์ RESET BVN">`);
  const body=el(`<div>
    <div class="notice" style="border-color:#fecaca;background:#fff7f7;color:#991b1b"><b>โปรดอ่านก่อนดำเนินการ</b><br>การดำเนินการนี้ลบข้อมูลปฏิบัติการทั้งหมดและย้อนกลับไม่ได้ หากยังไม่ได้สำรองข้อมูล ให้ปิดหน้าต่างนี้และดาวน์โหลดไฟล์สำรองก่อน</div>
    <div class="field"><label>ขอบเขตที่ล้าง</label><div class="sub">พนักงาน · จุดเช็กอิน · เวลาเข้าออก · คำขอ · เงินล่วงหน้า · เงินเดือน · ใบแจ้งหนี้ · วันหยุด · การเข้าสู่ระบบของพนักงาน · บันทึกการใช้งาน</div><div class="sub" style="margin-top:4px">คงไว้: บัญชีผู้ดูแล, การตั้งค่าบริษัท, หัวบิล และโลโก้</div></div>
  </div>`);
  body.append(field("รหัสผ่านเจ้าของร้าน",firstPassword.outerHTML));
  body.append(field("ข้อความยืนยัน",phrase.outerHTML,"พิมพ์ RESET BVN ให้ตรงทั้งหมด"));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const next=el(`<button class="btn danger">ยืนยันชั้นที่ 1</button>`);
  next.onclick=()=>withBtn(next,async()=>{
    const password=$("#resetPasswordOne",body).value, confirmation=$("#resetPhraseOne",body).value;
    try{
      const r=await api("admin_begin_factory_reset",{password,confirmation});
      factoryResetConfirmDialog(r.challengeId,r.expiresAt);
    }catch(err){ toast(err.message||"ยืนยันชั้นที่ 1 ไม่สำเร็จ","bad"); }
  });
  openModal("ยืนยันการล้างข้อมูล",body,[cancel,next]);
}

function factoryResetConfirmDialog(challengeId,expiresAt){
  const body=el(`<div>
    <div class="notice" style="border-color:#fecaca;background:#fff7f7;color:#991b1b"><b>ยืนยันชั้นที่ 2</b><br>รายการนี้จะหมดอายุ ${fmtDateTime(expiresAt)} เมื่อกดยืนยัน ระบบจะล้างข้อมูลทันที</div>
  </div>`);
  body.append(field("รหัสผ่านเจ้าของร้านอีกครั้ง",typedSecret("resetPasswordTwo")));
  body.append(field("ข้อความยืนยันอีกครั้ง",`<input id="resetPhraseTwo" type="text" autocomplete="off" placeholder="พิมพ์ RESET BVN">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const confirm=el(`<button class="btn danger">ล้างข้อมูลถาวร</button>`);
  confirm.onclick=()=>withBtn(confirm,async()=>{
    const password=$("#resetPasswordTwo",body).value, confirmation=$("#resetPhraseTwo",body).value;
    try{
      const r=await api("admin_confirm_factory_reset",{challengeId,password,confirmation});
      clearApiReadCache(); closeModal(); toast(`${r.message||"ล้างข้อมูลแล้ว"} · เริ่มเพิ่มพนักงานและตั้งค่าจุดเช็กอินใหม่ได้`,"good"); go("dashboard");
    }catch(err){ toast(err.message||"ล้างข้อมูลไม่สำเร็จ","bad"); }
  });
  openModal("ยืนยันการล้างข้อมูลครั้งสุดท้าย",body,[cancel,confirm]);
}

let attendanceArchiveSession=null;
function downloadJson(filename, content){
  const url=URL.createObjectURL(new Blob([content],{type:"application/json;charset=utf-8"}));
  const a=document.createElement("a"); a.href=url; a.download=filename; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function createAttendanceArchive(btn){
  await withBtn(btn,async()=>{
    try{
      const r=await api("admin_create_attendance_archive");
      downloadJson(r.fileName||"BVN-attendance-archive.json",r.content||"");
      attendanceArchiveSession={archiveId:r.archiveId,sha256:r.sha256,verified:false,recordCount:Number(r.recordCount||0),cutoff:r.cutoff||"",expiresAt:r.expiresAt||""};
      const box=$("#attendanceArchiveStatus"); if(box) box.textContent=`ดาวน์โหลด ${attendanceArchiveSession.recordCount.toLocaleString("th-TH")} รายการแล้ว · เลือกไฟล์เดิมกลับมาเพื่อตรวจสอบก่อนล้าง`;
      $("#verifyAttendanceArchiveFile")?.click();
    }catch(err){ toast(err.message||"สร้างไฟล์สำรองไม่สำเร็จ","bad"); }
  });
}
async function sha256Text(text){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,"0")).join("");
}
async function verifyAttendanceArchiveFile(file){
  if(!file) return;
  try{
    const content=await file.text(), parsed=JSON.parse(content);
    if(parsed?.format!=="BVN-ATTENDANCE-ARCHIVE/1"||!parsed?.archiveId) throw new Error("ไฟล์นี้ไม่ใช่ไฟล์สำรองเวลาเข้าออกของ BVN");
    const checksum=await sha256Text(content);
    const r=await api("admin_verify_attendance_archive",{archiveId:parsed.archiveId,sha256:checksum});
    attendanceArchiveSession={archiveId:parsed.archiveId,sha256:checksum,verified:true,recordCount:Number(r.recordCount||parsed.attendance?.length||0),cutoff:r.cutoff||parsed.cutoff||"",expiresAt:r.expiresAt||""};
    const box=$("#attendanceArchiveStatus"); if(box) box.textContent=`ตรวจไฟล์สำรองแล้ว · ${attendanceArchiveSession.recordCount.toLocaleString("th-TH")} รายการ · พร้อมล้างเฉพาะข้อมูลก่อน ${fmtDateTime(attendanceArchiveSession.cutoff)}`;
    const purge=$("#purgeOldAttendance"); if(purge) purge.disabled=false;
    toast("ตรวจไฟล์สำรองแล้ว","good");
  }catch(err){ attendanceArchiveSession=null; const purge=$("#purgeOldAttendance"); if(purge) purge.disabled=true; toast(err.message||"ตรวจไฟล์สำรองไม่สำเร็จ","bad"); }
}
function openAttendanceArchiveReader(){
  const body=el(`<div><input id="archiveReaderFile" type="file" accept="application/json,.json"><div class="empty" id="archiveReaderResult">เลือกไฟล์สำรองที่ดาวน์โหลดไว้เพื่อเปิดดูเวลาเช็กอิน/เอาต์ย้อนหลัง</div></div>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  openModal("เปิดดูไฟล์สำรองเวลาเข้าออก",body,[close]);
  $("#archiveReaderFile",body).onchange=async(e)=>{
    try{
      const content=await e.target.files[0].text(), a=JSON.parse(content);
      if(a?.format!=="BVN-ATTENDANCE-ARCHIVE/1") throw new Error("ไฟล์ไม่ถูกต้อง");
      const rows=Array.isArray(a.attendance)?a.attendance:[];
      $("#archiveReaderResult",body).innerHTML=`<div class="notice blue"><b>ไฟล์สำรอง ${esc(a.archiveId||"")}</b><br><span class="sub">สร้าง ${esc(fmtDateTime(a.generatedAt))} · เก็บ ${fmtInt(rows.length)} รายการ · ก่อน ${esc(fmtDateTime(a.cutoff))}</span></div><div style="max-height:48vh;overflow:auto;margin-top:12px"><table><thead><tr><th>พนักงาน</th><th>เหตุการณ์</th><th>เวลา</th><th>สถานะ</th></tr></thead><tbody>${rows.slice(0,500).map(r=>`<tr><td>${esc(r.employee_id||"")}</td><td>${esc(r.event_type||"")}</td><td>${esc(fmtDateTime(r.event_time))}</td><td>${esc(r.validity||"")}</td></tr>`).join("")||`<tr><td colspan="4" class="empty">ไม่มีข้อมูล</td></tr>`}</tbody></table></div>${rows.length>500?`<p class="sub">แสดง 500 รายการแรกจาก ${fmtInt(rows.length)} รายการ</p>`:""}`;
    }catch(err){ $("#archiveReaderResult",body).textContent=err.message||"อ่านไฟล์ไม่สำเร็จ"; }
  };
}
function purgeOldAttendanceDialog(){
  if(!attendanceArchiveSession?.verified){ toast("ต้องดาวน์โหลดและตรวจไฟล์สำรองก่อน","bad"); return; }
  const body=el(`<div><div class="notice" style="border-color:#fecaca;background:#fff7f7;color:#991b1b"><b>ล้างเวลาเข้าออกที่เกิน 1 ปี</b><br>ตรวจไฟล์สำรองแล้ว ${fmtInt(attendanceArchiveSession.recordCount)} รายการ · ระบบจะลบเฉพาะรายการก่อน ${fmtDateTime(attendanceArchiveSession.cutoff)}</div></div>`);
  body.append(field("รหัสผ่านเจ้าของร้าน",typedSecret("purgeAttendancePassword")));
  body.append(field("ข้อความยืนยัน",`<input id="purgeAttendancePhrase" type="text" placeholder="พิมพ์ PURGE 1 YEAR">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const purge=el(`<button class="btn danger">ล้างเวลาเก่า</button>`);
  purge.onclick=()=>withBtn(purge,async()=>{
    try{
      const r=await api("admin_purge_attendance_before_cutoff",{archiveId:attendanceArchiveSession.archiveId,password:$("#purgeAttendancePassword",body).value,confirmation:$("#purgeAttendancePhrase",body).value});
      attendanceArchiveSession=null; clearApiReadCache(); closeModal(); const b=$("#attendanceArchiveStatus"); if(b)b.textContent=r.message||"ล้างเวลาเก่าแล้ว"; const pb=$("#purgeOldAttendance"); if(pb)pb.disabled=true; toast(r.message||"ล้างเวลาเก่าแล้ว","good");
    }catch(err){ toast(err.message||"ล้างเวลาเก่าไม่สำเร็จ","bad"); }
  });
  openModal("ยืนยันล้างเวลาเกิน 1 ปี",body,[cancel,purge]);
}

/* ---------- reusable sortable table ---------- */
// Click a header to sort the current tbody rows (auto number vs text). Re-callable
// after a re-render. Add data-nosort on headers that shouldn't sort (action columns).
function attachSort(table){
  if(!table) return;
  const ths=[...table.tHead.rows[0].cells];
  ths.forEach((th,ci)=>{
    if(th.hasAttribute("data-nosort")||!th.textContent.trim()) return;
    th.style.cursor="pointer"; th.classList.add("sortable");
    th.onclick=()=>{
      const tb=table.tBodies[0]; const rows=[...tb.rows].filter(r=>r.cells.length>ci && !r.querySelector(".empty"));
      if(rows.length<2) return;
      const asc=th.dataset.sort!=="asc";
      ths.forEach(x=>{x.removeAttribute("data-sort");x.querySelector(".sort-ar")?.remove();});
      th.dataset.sort=asc?"asc":"desc";
      const val=(r)=>{ const t=(r.cells[ci].innerText||"").replace(/[,฿\s]/g,"").trim();
        const n=parseFloat(t); return (t!==""&&!isNaN(n)&&/^-?[\d.]+$/.test(t))?n:(r.cells[ci].innerText||"").trim().toLowerCase(); };
      rows.sort((a,b)=>{ const x=val(a),y=val(b); if(x<y)return asc?-1:1; if(x>y)return asc?1:-1; return 0; });
      rows.forEach(r=>tb.appendChild(r));
      const ar=document.createElement("span"); ar.className="sort-ar"; ar.textContent=asc?" ▲":" ▼"; th.appendChild(ar);
    };
  });
}

/* ---------- global quick-create menu ---------- */
function quickCreateMenu(btn){
  const r=btn.getBoundingClientRect();
  openRowMenu(r.right-176, r.bottom+6, [
    {label:"เพิ่มพนักงาน", fn:()=>employeeDialog(null)},
    {label:"บันทึก OT", fn:()=>addOvertimeDialog()},
  ]);
}

/* One visible primary action, based on the task the Admin is doing now. */
function syncQuickAction(){
  const b=$("#quickBtn"); if(!b) return;
  const page=state.page||"dashboard";
  const actions={
    employees:{label:"+ เพิ่มพนักงาน", fn:()=>employeeDialog(null)},
    approvals:{label:"งานรออนุมัติ", fn:()=>go("approvals")},
  };
  const action=actions[page];
  if(!action){ b.style.display="none"; b.onclick=null; return; }
  b.style.display=""; b.textContent=action.label; b.onclick=action.fn;
}

/* ---------- reusable right-click row menu ---------- */
function attachRowMenu(tr, items, opts={}){
  tr.addEventListener("contextmenu",(e)=>{ e.preventDefault(); openRowMenu(e.clientX, e.clientY, items); });
  // Right-click is a shortcut, never the only way in: rows whose actions are not
  // otherwise visible get an explicit "⋯" button that opens the same menu.
  if(opts.button && !tr.querySelector(".row-menu-btn")){
    const b=el(`<button type="button" class="row-menu-btn" aria-label="เมนูจัดการ" title="จัดการ (บันทึกเวลา · ปฏิทิน · แก้ข้อมูล)">⋯</button>`);
    b.onclick=(e)=>{ e.stopPropagation(); const r=b.getBoundingClientRect(); openRowMenu(r.left, r.bottom+4, items); };
    b.onkeydown=(e)=>e.stopPropagation();
    (opts.into&&tr.querySelector(opts.into)||tr).append(b);
  }
}
function openRowMenu(x, y, items){
  closeRowMenu();
  const menu=el(`<div class="ctxmenu"></div>`);
  items.forEach(it=>{ const b=el(`<button class="${it.danger?"danger":""}">${it.label}</button>`); b.onclick=()=>{ closeRowMenu(); it.fn(); }; menu.append(b); });
  document.body.append(menu);
  const w=menu.offsetWidth, h=menu.offsetHeight;
  menu.style.left=Math.min(x, window.innerWidth-w-8)+"px";
  menu.style.top=Math.min(y, window.innerHeight-h-8)+"px";
  setTimeout(()=>document.addEventListener("click", ()=>menu.remove(), {once:true}),0); // only this menu, never a newer one
}
function closeRowMenu(){ const m=$(".ctxmenu"); if(m) m.remove(); }
// "ชื่อ ▾" buttons: one button that opens the related actions as a menu.
function bindMenuButton(btn, items){
  if(!btn) return;
  btn.setAttribute("aria-haspopup","menu");
  btn.onclick=()=>showButtonMenu(btn,items());
}
function showButtonMenu(btn, items){
  const rect=btn.getBoundingClientRect(); openRowMenu(rect.left,rect.bottom+4,items);
  const menu=$(".ctxmenu"); menu.querySelector("button")?.focus();
  menu.onkeydown=e=>{ if(e.key==="Escape"){ e.stopPropagation(); closeRowMenu(); btn.focus(); } };
}

// Holiday work is deliberately owner-controlled.  Right-click is used here so
// the normal click keeps its existing role of opening the daily team detail.
const SUNDAY_OT_OVERRIDE_NAME="วันอาทิตย์เปิด OT";
const SATURDAY_OT_OVERRIDE_NAME="วันเสาร์เปิด OT";
const DAY_OT_OVERRIDE_NAME="กำหนด OT รายวัน";
function isSundayCalendarDate(iso){
  return /^\d{4}-\d{2}-\d{2}$/.test(String(iso||"")) && new Date(`${iso}T00:00:00Z`).getUTCDay()===0;
}
function isCompanyDayOff(iso, workdays){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(iso||""))) return false;
  const day=new Date(`${iso}T00:00:00Z`).getUTCDay();
  const configured=String(workdays||"1,2,3,4,5").split(",").map(v=>v.trim());
  return !configured.includes(String(day));
}
async function writeTeamOt(iso,holiday,saturdayOff,multiplier){
  const isSunday=isSundayCalendarDate(iso);
  const isSaturday=new Date(iso+"T00:00:00Z").getUTCDay()===6;
  const name=holiday?.name||(isSunday?SUNDAY_OT_OVERRIDE_NAME:isSaturday&&saturdayOff?SATURDAY_OT_OVERRIDE_NAME:DAY_OT_OVERRIDE_NAME);
  if(multiplier<=0&&[DAY_OT_OVERRIDE_NAME,SUNDAY_OT_OVERRIDE_NAME,SATURDAY_OT_OVERRIDE_NAME].includes(name)){
    if(holiday) await api("admin_delete_holiday",{date:iso});
  }else await api("admin_save_holiday",{date:iso,name,multiplier});
}
function planTeamOt(node,holidays,workdays){
  if(state.role!=="owner")return;
  const dates=[...node.querySelectorAll(".team-cal-day[data-team-day]")].map(b=>b.dataset.teamDay);
  if(!dates.length)return;
  const body=el('<div><p>เลือกวันที่สำหรับทั้งทีม · ตัวคูณใหม่จะแทนค่าเดิม</p><div class="ot-pick"></div><div class="desk-tools"><label>อัตรา OT <select><option value="1.5">×1.5</option><option value="2">×2</option><option value="3">×3</option><option value="0">ปิด OT</option></select></label><output aria-live="polite"></output></div></div>');
  const grid=body.querySelector(".ot-pick");
  const cancel=el('<button class="btn sub">ยกเลิก</button>'),save=el('<button class="btn">ตรวจสอบ</button>');
  const selected=new Set();
  cancel.onclick=closeModal;
  save.disabled=true;
  for(const date of dates){
    const b=document.createElement("button"),rate=Number(holidays[date]?.multiplier||0);
    b.type="button"; b.textContent=Number(date.slice(-2))+(rate?" ×"+rate:"");
    b.title=fmtDate(date); b.setAttribute("aria-pressed","false");
    if(!grid.childElementCount)b.style.gridColumnStart=new Date(date+"T00:00:00").getDay()||7;
    b.onclick=()=>{
      if(selected.has(date))selected.delete(date);else selected.add(date);
      b.setAttribute("aria-pressed",String(selected.has(date)));
      save.disabled=!selected.size;
      body.querySelector("output").textContent="เลือก "+selected.size+" วัน";
    };
    grid.append(b);
  }
  save.onclick=()=>withBtn(save,async()=>{
    const rate=Number(body.querySelector("select").value),days=[...selected].sort();
    if(!confirm((rate?"เปิด OT ×"+rate:"ปิด OT")+" ทั้งทีม "+days.length+" วัน\n"+days.map(d=>fmtDate(d)).join(", ")))return;
    cancel.disabled=true;
    body.querySelectorAll("button,select").forEach(b=>b.disabled=true);
    const failed=[];
    for(const d of days){
      try{await writeTeamOt(d,holidays[d],isCompanyDayOff(d,workdays),rate);}
      catch{failed.push(d);}
    }
    clearApiReadCache();
    if(body.isConnected)closeModal();
    if(state.page==="dashboard")renderDashboard();
    if(failed.length)alert("บันทึก OT ไม่สำเร็จ "+failed.join(", "));
    else toast("อัปเดต OT แล้ว "+days.length+" วัน","good");
  });
  openModal("จัดการ OT · "+fmtDate(dates[0])+" – "+fmtDate(dates.at(-1)),body,[cancel,save]);
}
function openTeamHolidayOtMenu(e, iso, holiday, saturdayOff=false){
  e?.preventDefault?.();
  if(state.role!=="owner")return;
  const isSunday=isSundayCalendarDate(iso);
  const isSaturday=new Date(`${iso}T00:00:00Z`).getUTCDay()===6;
  const isDayOverride=holiday?.name===DAY_OT_OVERRIDE_NAME;
  const isWeekendOverride=(isSunday||isSaturday&&saturdayOff)&&(!holiday||holiday.name===SUNDAY_OT_OVERRIDE_NAME||holiday.name===SATURDAY_OT_OVERRIDE_NAME);
  // Owner may declare a multiplier on every calendar date.  A normal workday
  // uses a named per-day override and remains a normal day in the employee PWA.
  const label=isDayOverride?"วันนี้":isWeekendOverride?(isSunday?"วันอาทิตย์":"วันเสาร์"):holiday?"วันหยุด":"วันนี้";
  const current=Number(holiday?.multiplier||0);
  const save=async multiplier=>{
    try{
      await writeTeamOt(iso,holiday,saturdayOff,multiplier);

      clearApiReadCache();
      toast(multiplier>0?`เปิด OT ${label} ${fmtDate(iso)} ×${multiplier} แล้ว`:`ปิด OT ${label} ${fmtDate(iso)} แล้ว`, "good");
      renderDashboard();
    }catch(err){ toast(err.message||"บันทึก OT ไม่สำเร็จ", "bad"); }
  };
  const choices=[1.5,2,3].map(multiplier=>({
    label:current===multiplier?`✓ เปิด OT ×${multiplier} อยู่`:`กำหนด OT ${label} ×${multiplier}`,
    fn:()=>save(multiplier),
  }));
  if(current>0) choices.push({label:`ปิด OT ${label}`, danger:true, fn:()=>save(0)});
  openRowMenu(Number.isFinite(e?.clientX)?e.clientX:window.innerWidth/2, Number.isFinite(e?.clientY)?e.clientY:window.innerHeight/2, choices);
}

/* =================================================================
   BOOT
   ================================================================= */
// Auto-heal: any saved Apps Script /exec URL that isn't the current default → migrate
// it to the default. The owner never overrides the endpoint intentionally, so this
// guarantees the console always points at the latest deployment baked into this file.
try{
  let ep=LS.getItem("bvn_endpoint");
  // No endpoint, or still on the retired default Apps Script → move to Supabase.
  // A custom /exec an owner typed is left alone (manual fallback).
  if(!ep || ep===LEGACY_APPS_SCRIPT){ ep=DEFAULT_ENDPOINT; LS.setItem("bvn_endpoint", ep); }
  // On the baked-in default backend, always refresh the publishable key to the one
  // shipped in this file. A stale/rotated key left in a browser makes Supabase reject
  // the request with an auth error ("ยืนยันตัวตนไม่ผ่าน") even though the username/
  // password are correct — self-heal it so no manual cache-clear is needed. A custom
  // endpoint an owner typed keeps its own key.
  if(ep===DEFAULT_ENDPOINT){ LS.setItem("bvn_apikey", DEFAULT_APIKEY); }
  else if(isSupabaseEndpoint(ep) && !LS.getItem("bvn_apikey")){ LS.setItem("bvn_apikey", DEFAULT_APIKEY); }
}catch(_){}
$("#inEndpoint").value = LS.getItem("bvn_endpoint") || DEFAULT_ENDPOINT;
$("#inApikey") && ($("#inApikey").value = LS.getItem("bvn_apikey") || (isSupabaseEndpoint($("#inEndpoint").value)?DEFAULT_APIKEY:""));
state.apikey = LS.getItem("bvn_apikey") || "";
$("#loginForm").addEventListener("submit", doLogin);
// Connection settings are for the system owner only: hidden on the sign-in
// page unless opened with ?setup or a non-default endpoint is already saved.
try{ const setup=$("#loginSetup"); if(setup && (new URLSearchParams(location.search).has("setup") || (LS.getItem("bvn_endpoint")||DEFAULT_ENDPOINT)!==DEFAULT_ENDPOINT)) setup.hidden=false; }catch(_){ /* keep hidden */ }

// 24-hour time fields: all time inputs are text with data-time24 so they always
// read/write "HH:mm" (13:00, 22:00) regardless of the browser's am/pm locale.
function _fmtTimeType(v){ const d=String(v||"").replace(/\D/g,"").slice(0,4); return d.length<=2?d:d.slice(0,2)+":"+d.slice(2); }
function _normTime24(v){ const d=String(v||"").replace(/\D/g,""); if(!d) return ""; let h,m; if(d.length<=2){h=d;m="0";}else{h=d.slice(0,d.length-2);m=d.slice(-2);} const H=Math.min(23,parseInt(h,10)||0), M=Math.min(59,parseInt(m,10)||0); return String(H).padStart(2,"0")+":"+String(M).padStart(2,"0"); }
document.addEventListener("input",e=>{ const el=e.target; if(el&&el.dataset&&el.dataset.time24!=null){ const s=_fmtTimeType(el.value); if(s!==el.value){ el.value=s; } } });
document.addEventListener("blur",e=>{ const el=e.target; if(el&&el.dataset&&el.dataset.time24!=null&&el.value.trim()){ el.value=_normTime24(el.value); } }, true);

// Retire only the old, unused preference key.  The active bvn_admin_theme
// value has already been applied above and must remain intact after boot.
try{ LS.removeItem("bvn_codex_theme"); }catch(_){}
syncQuickAction();
// Auto-resume a session token kept in this tab.
(function resume(){
  const token=SS.getItem("bvn_token"), endpoint=LS.getItem("bvn_endpoint")||DEFAULT_ENDPOINT, username=SS.getItem("bvn_username")||"", reviewer=LS.getItem("bvn_reviewer")||"", role=SS.getItem("bvn_role")||"owner";
  if(!token) return;
  state.apikey=LS.getItem("bvn_apikey")||"";
  state.endpoint=endpoint; state.token=token; state.username=username; state.reviewer=reviewer; state.role=role;
  api("dashboard").then(enterApp).catch(err=>{ SS.removeItem("bvn_token"); SS.removeItem("bvn_expires"); if(isSessionExpiredMessage(err&&err.message)) $("#loginErr").textContent="การเข้าสู่ระบบหมดอายุแล้ว — เข้าสู่ระบบอีกครั้ง แล้วระบบจะพากลับมาหน้าเดิม"; });
})();

// Row-level re-render (owner 2026-12-22). Page renderers rebuild their HTML
// after every save; wrap each one so a re-render of a page already on screen
// keeps scroll (page + inner boxes), focus and open sections, and only rows
// whose content actually changed are marked. Data still comes from the server.
function rowSignatures(node){
  const map=new Map();
  node.querySelectorAll("tbody tr, .run-item, .pm-line, .adv-row, .ob-row, li[data-id]").forEach((row,i)=>{
    const id=row.dataset.id||row.dataset.req||row.dataset.emp||row.dataset.iso||row.getAttribute("data-payroll-state")&&row.querySelector("td")?.textContent?.trim()||"";
    const table=row.closest("table,section,.panel"); const tKey=table?[...node.querySelectorAll("table,section,.panel")].indexOf(table):-1;
    const key=tKey+"|"+(id||(row.firstElementChild?.textContent||"").trim().slice(0,60)||i);
    map.set(key,row.textContent.replace(/\s+/g," ").trim());
  });
  return map;
}
function inPlaceRender(render,pageId){
  return async function(...args){
    const node=document.getElementById("page-"+pageId);
    const painted=node&&node.dataset.painted==="1"&&node.firstElementChild&&!node.querySelector(":scope > .loading");
    if(!painted) return render.apply(this,args);
    const before=rowSignatures(node);
    const act=document.activeElement, focusId=act&&node.contains(act)&&act.id?act.id:"";
    const openKeys=[...node.querySelectorAll("details[open]")].map(d=>(d.querySelector("summary")?.textContent||"").trim());
    let result;
    await keepScroll(node,async()=>{ result=await render.apply(this,args); });
    if(openKeys.length) node.querySelectorAll("details").forEach(d=>{ if(openKeys.includes((d.querySelector("summary")?.textContent||"").trim())) d.open=true; });
    if(focusId){ const f=document.getElementById(focusId); if(f&&node.contains(f)) try{ f.focus({preventScroll:true}); }catch(_){} }
    const after=rowSignatures(node), changed=[];
    node.querySelectorAll("tbody tr, .run-item, .pm-line, .adv-row, .ob-row, li[data-id]").forEach((row,i)=>{
      const id=row.dataset.id||row.dataset.req||row.dataset.emp||row.dataset.iso||row.getAttribute("data-payroll-state")&&row.querySelector("td")?.textContent?.trim()||"";
      const table=row.closest("table,section,.panel"); const tKey=table?[...node.querySelectorAll("table,section,.panel")].indexOf(table):-1;
      const key=tKey+"|"+(id||(row.firstElementChild?.textContent||"").trim().slice(0,60)||i);
      if(before.size&&before.get(key)!==after.get(key)) changed.push(row);
    });
    // Mark only a handful of rows; a big change (new month/filter) is not a "row edit".
    if(changed.length&&changed.length<=8) changed.forEach(row=>{ row.classList.remove("row-changed"); void row.offsetWidth; row.classList.add("row-changed"); setTimeout(()=>row.classList.remove("row-changed"),1600); });
    return result;
  };
}
renderDashboard=inPlaceRender(renderDashboard,"dashboard");
renderPeople=inPlaceRender(renderPeople,"people");
renderEmployees=inPlaceRender(renderEmployees,"employees");
renderApprovals=inPlaceRender(renderApprovals,"approvals");
renderPayroll=inPlaceRender(renderPayroll,"payroll");
renderAdvances=inPlaceRender(renderAdvances,"advances");
renderOutsourceBills=inPlaceRender(renderOutsourceBills,"obills");
renderPayrules=inPlaceRender(renderPayrules,"payrules");
renderSettings=inPlaceRender(renderSettings,"settings");
renderAudit=inPlaceRender(renderAudit,"audit");


// ---------- รอบจ่าย (owner 2026-12-23) ----------
// One screen per pay round: only what needs a decision, one button that
// confirms the totals and issues every document. No paid/unpaid step (owner 2026-12-25).
// Nothing is filled in or approved without a click, and the server still
// re-checks every total at the lock (review token per person).
const PR_GROUP={part:"สั่งจ่ายรายสัปดาห์",owed:"สั่งจ่ายรายสัปดาห์ ยังค้างจ่าย",daily:"รายวัน",outsource:"ผู้รับเหมา",monthly:"รายเดือน",all:"พนักงาน"};
const prAdd=(iso,n)=>new Date(Date.parse(iso+"T00:00:00Z")+n*864e5).toISOString().slice(0,10);
const prDay=iso=>["อา.","จ.","อ.","พ.","พฤ.","ศ.","ส."][new Date(iso+"T00:00:00Z").getUTCDay()]+" "+fmtDate(iso);
const prArg=g=>g==="all"?{forRun:true}:{payGroup:g,forRun:true};
const prKey=r=>r.group+"|"+r.start+"|"+r.end;
const prRunKey=p=>((p.payGroup||"all")==="all"&&(_payWeeklyOn||_payHasOutsource)?"monthly":p.payGroup||"all")+"|"+p.startDate+"|"+p.endDate;
const prMonthly=(set,g)=>!(_payWeeklyOn&&(g==="daily"||g==="outsource"))&&set.pay_frequency!=="weekly";
// Every pay period around today for one group, oldest first, with its payday.
function prPeriods(group,set,today=todayISO()){
  if(!prMonthly(set,group)){
    const wd=_payWeeklyOn&&group!=="monthly"&&group!=="all"?_payWeekday:"5";
    return Array.from({length:14},(_,i)=>{ const w=weeklyPayRange(12-i,wd,today); return {start:w.start,end:w.end,payday:w.payday}; });
  }
  const out=[], y=Number(today.slice(0,4)), m=Number(today.slice(5,7))-1;
  const iso=(yy,mm,dd)=>new Date(Date.UTC(yy,mm,dd)).toISOString().slice(0,10), last=(yy,mm)=>new Date(Date.UTC(yy,mm+1,0)).getUTCDate();
  const on=(v,yy,mm)=>iso(yy,mm,v==="end"?last(yy,mm):Math.min(Math.max(1,parseInt(v,10)||last(yy,mm)),last(yy,mm)));
  for(let k=-4;k<=1;k++){
    if(set.pay_frequency==="semimonthly"){
      const first=on(set.pay_day_2||"15",y,m+k), end1=iso(y,m+k,15);
      out.push({start:iso(y,m+k,1),end:end1,payday:first<end1?end1:first});
      out.push({start:iso(y,m+k,16),end:iso(y,m+k,last(y,m+k)),payday:on(set.pay_day_1||"end",y,m+k)});
    }else{
      // A payday early in the month (e.g. 5) pays the month before it.
      const v=set.pay_day_1||"end", same=v==="end"||parseInt(v,10)>=25;
      out.push({start:iso(y,m+k,1),end:iso(y,m+k,last(y,m+k)),payday:on(v,y,same?m+k:m+k+1)});
    }
  }
  return out;
}
const prHasData=pv=>(pv.lines||[]).some(l=>Number(l.workDays||0)>0||Number(l.paidLeaveDays||0)>0||Number(l.holidayPayDays||0)>0||Number(l.regularMinutes||0)>0)||(pv.incompleteDays||[]).length>0;
// Owner-only settings are not readable by managers and finance; the payroll
// policy call returns the shift and pay-day fields every payroll role may see.
async function prSettings(){
  if(state.role==="owner") return (await api("admin_get_settings")).settings||{};
  const p=(await api("admin_get_ot_policy")).policy||{};
  if(!p.shift_end) throw Error("หน้านี้ใช้ได้เฉพาะเจ้าของระบบ จนกว่าจะอัปเดตเซิร์ฟเวอร์ · ใช้หน้างวดพิเศษและเอกสารไปก่อน");
  return p;
}
// Rounds the owner still has to act on: ended but not locked, and locked but
// not marked paid. A group with nothing waiting shows its next round instead.
async function payRoundList(){
  await loadPayWeeklySetting();
  const [set,pl]=await Promise.all([prSettings(),api("admin_list_payrolls")]);
  const today=todayISO(), runs=pl.periods||[];
  const outs=_payHasOutsource||!(state.employees||[]).length; // finance cannot read the staff list
  const groups=_payWeeklyOn||outs?[...(_payWeeklyOn?["daily"]:[]),...(outs?["outsource"]:[]),"monthly"]:["all"];
  const outside=prOutside(), hidden=[], done=[];
  const all=await Promise.all(groups.map(async group=>{
    const cover=runs.filter(p=>group==="all"||(p.payGroup||"all")==="all"||p.payGroup===group);
    const own=runs.filter(p=>group==="all"||p.payGroup===group||(group==="monthly"&&(p.payGroup||"all")==="all"));
    const runsDone=own.filter(p=>String(p.status)==="locked").sort((a,b)=>b.endDate.localeCompare(a.endDate)).slice(0,4);
    const periods=prPeriods(group,set,today), first=cover.map(p=>p.startDate).sort()[0];
    const paydayOf=p=>periods.find(x=>x.start===p.startDate&&x.end===p.endDate)?.payday||"";
    const back=prMonthly(set,group)?2:4;
    const ended=periods.filter(p=>p.end<today);
    const free=p=>!cover.some(c=>c.startDate<=p.start&&c.endDate>=p.end);
    const open=first?ended.filter(p=>p.end>=first&&free(p)):[];
    // Rounds older than the first closed one were never paid here. They stay
    // until they are closed or marked paid outside; stop where work has no data.
    const older=ended.filter(p=>(!first||p.end<first)&&free(p)), early=[];
    const load=async(p,state)=>{ const pv=await api("admin_preview_payroll",{startDate:p.start,endDate:p.end,...prArg(group)},30000);
      return {...p,group,state,pv,canHide:!first||p.end<first,overlap:cover.find(c=>c.startDate<=p.end&&c.endDate>=p.start)?.payrollId||""}; };
    for(let n=older.length;n>0;n-=back){
      const part=await Promise.all(older.slice(Math.max(0,n-back),n).map(p=>outside[prKey({...p,group})]?{...p,group,outside:true}:load(p,"check")));
      early.unshift(...part);
      if(!part[0].outside&&!prHasData(part[0].pv)) break;
    }
    hidden.push(...early.filter(r=>r.outside));
    const waiting=[...early.filter(r=>!r.outside),...await Promise.all(open.map(p=>load(p,"check")))].filter(r=>prHasData(r.pv)||(r.pv.apartLeft?.length&&(a=>prApart(r.pv,r.start,r.end).some(x=>!a[x.key]))(prAcks())));
    // Issued rounds are finished and wait at the bottom of the page. One whose
    // printing stopped half way keeps its card until every document is out.
    const issued=await Promise.all(runsDone.map(async(p,i)=>{ const x={start:p.startDate,end:p.endDate,payday:paydayOf(p),group,state:"issued",run:p,done:true};
      if(i<2) try{ x.data=await api("admin_get_payroll",{payrollId:p.payrollId}); x.done=p.paymentStatus==="paid"||!prSlipsLeft(x.data).length; }catch(_){ x.data=null; } return x; }));
    done.push(...issued.filter(x=>x.done));
    const list=[...waiting,...issued.filter(x=>!x.done)].sort((a,b)=>a.start.localeCompare(b.start));
    if(list.length) return list;
    const next=periods.find(p=>p.end>=today&&!cover.some(c=>c.startDate<=p.start&&c.endDate>=p.end));
    if(!next) return [];
    const r=await load(next,"early");
    return (r.pv.lines||[]).length||(r.pv.incompleteDays||[]).length?[r]:[];
  }));
  _prHidden=hidden; _prDone=done.sort((a,b)=>b.end.localeCompare(a.end));
  return all.flat();
}
// Monthly staff paid every week: what is due now and what earlier slips still
// owe, for the dashboard and the page of its own (owner 2026-12-29).
// A server from before this feature has no such call and no such staff.
async function prPartRound(){
  let d=null;
  try{ d=await api("admin_salary_transfers",{},45000); }catch(err){ if(!/ยังไม่รองรับคำสั่งนี้/.test(err.message||"")) throw err; }
  const wait=!!d?.due&&d.people.some(x=>!x.done&&(x.blocked||x.amount>0||x.aheadAmount>0)), owed=(d?.ledger||[]).filter(x=>x.left>0);
  return {d,owed,round:d?.people?.length?{group:"part",start:d.monthStart,end:d.monthEnd,shown:wait?d.due.cover:"",payday:(wait?d.due:d.next).payday,state:wait?"part":"early",part:d}:null};
}
// Rounds the owner paid before using this system. Kept on this device only:
// another device shows the round again, which is the safe direction.
const PR_OUT_KEY="ppp_round_outside"; let _prHidden=[], _prDone=[];
const prSlipsLeft=d=>{ const got=new Set((d?.payslipIssues||[]).map(x=>x.employeeId)); return (d?.lines||[]).filter(l=>!got.has(l.employeeId)); };
function prOutside(){ try{ return JSON.parse(LS.getItem(PR_OUT_KEY)||"{}")||{}; }catch(_){ return {}; } }
function prSetOutside(r,on){ const a=prOutside(); if(on) a[prKey(r)]=todayISO(); else delete a[prKey(r)]; try{ LS.setItem(PR_OUT_KEY,JSON.stringify(a)); }catch(_){} _prDash=null; }
function prDrawHidden(){
  const box=$("#page-rounds .pr-hidden"); if(!box) return;
  const can=state.role==="owner";
  box.innerHTML=(_prDone.length?`<details class="pr-done"><summary>ออกสลิปแล้ว ${fmtInt(_prDone.length)} รอบล่าสุด</summary>${_prDone.map((r,i)=>`<div class="pr-item"><div><b>${esc(PR_GROUP[r.group])}</b><p>${fmtDate(r.start)} – ${fmtDate(r.end)}</p></div><div class="pr-acts"><button type="button" class="btn sub" data-pr-old="${i}">เปิดดู</button></div></div>`).join("")}</details>`:"")+(_prHidden.length?`<details class="pr-done"><summary>รอบที่ไม่ต้องทำ ${fmtInt(_prHidden.length)} รอบ</summary>${_prHidden.map((r,i)=>`<div class="pr-item"><div><b>${esc(PR_GROUP[r.group])}</b><p>${fmtDate(r.start)} – ${fmtDate(r.end)}</p></div><div class="pr-acts">${can?`<button type="button" class="btn sub sm" data-pr-back="${i}">นำกลับมา</button>`:""}</div></div>`).join("")}</details>`:"");
  box.querySelectorAll("[data-pr-old]").forEach(b=>b.onclick=()=>{ _prSel=prKey(_prDone[b.dataset.prOld]); _prWho=""; prCards(); void prShow(++_prVersion).then(()=>$("#page-rounds .pr-view")?.scrollIntoView({block:"start"})); });
  box.querySelectorAll("[data-pr-back]").forEach(b=>b.onclick=()=>{ const r=_prHidden[b.dataset.prBack]; prSetOutside(r,false); _prSel=prKey(r); void renderRounds(); });
}
function prDue(r,today=todayISO()){
  if(r.group==="part"&&r.state==="early") return {text:"สั่งจ่ายแล้ว · ครั้งต่อไป "+fmtDate(r.payday),cls:""};
  if(r.state==="issued") return {text:"ยังออก"+prDoc(r)+"ไม่ครบ",cls:"pr-late"};
  if(!r.payday) return {text:"",cls:""};
  const n=Math.round((Date.parse(r.payday)-Date.parse(today))/864e5);
  if(n<0) return {text:"เลยกำหนด "+fmtInt(-n)+" วัน · จ่าย "+fmtDate(r.payday),cls:"pr-late"};
  if(n===0) return r.state==="early"?{text:"ออก"+prDoc(r)+"ได้พรุ่งนี้ เมื่อเวลาครบทั้งรอบ",cls:""}:{text:"จ่ายวันนี้",cls:"pr-late"};
  return {text:"อีก "+fmtInt(n)+" วัน · จ่าย "+fmtDate(r.payday),cls:""};
}
const prDoc=r=>r.group==="outsource"?"บิล":"สลิป";
// Someone paid by their own slip for part of this round: the days still open.
const prApart=(pv,start,end)=>(pv.apartLeft||[]).map(x=>({id:x.employeeId,spans:x.spans,key:["apart",x.employeeId,start,end,...x.spans.map(s=>s.start+s.end)].join("|")}));
// "ไม่ให้ OT" / "ไม่ได้มาทำงาน" are answers, not records: remembered on this
// device so the same day is not asked again. Pay does not depend on them.
const PR_ACK_KEY="ppp_round_ack";
function prAcks(){ try{ return JSON.parse(LS.getItem(PR_ACK_KEY)||"{}")||{}; }catch(_){ return {}; } }
function prAck(key,text){ const a=prAcks(); if(text) a[key]=text; else delete a[key]; const e=Object.entries(a).slice(-400); try{ LS.setItem(PR_ACK_KEY,JSON.stringify(Object.fromEntries(e))); }catch(_){} }
// The last closed run of the same group, to compare each person with.
async function prPrevious(r){
  try{
    const runs=((await api("admin_list_payrolls")).periods||[]).filter(p=>p.endDate<r.start&&prRunKey(p).split("|")[0]===r.group).sort((a,b)=>b.endDate.localeCompare(a.endDate));
    return runs.length?await api("admin_get_payroll",{payrollId:runs[0].payrollId}):null;
  }catch(_){ return null; }
}
// Rounds and slips always show the whole net pay. What was ordered during the
// month and what is still owed is on the weekly pay page (owner 2026-12-29).
const prPay=l=>Number(l.netPay||0);
const prExtra=l=>(l.adjustmentItems||[]).filter(i=>i.type==="earning").reduce((t,i)=>t+Number(i.amount||0),0);
const prSum=(l,...k)=>k.reduce((t,x)=>t+Number(l[x]||0),0);
const prSame=(a,b)=>Math.abs(a-b)<0.005;
// Adds the slip up again on this side; a slip that does not add up is never closed.
function prMathOk(l){
  const cut=prSum(l,"sso","wht","otherDeduction","advanceDeduction");
  return prSame(prSum(l,"baseGross","otGross","attendanceBonus"),Number(l.grossPay||0))&&prSame(Math.max(0,Number(l.grossPay||0)-cut),Number(l.netPay||0));
}
function prCompare(l,p){
  if(!p) return null;
  const was=Number(p.netPay||0), diff=Math.round((Number(l.netPay||0)-was)*100)/100, why=[];
  const part=(label,a,b)=>{ const d=Math.round((a-b)*100)/100; if(d) why.push([label,d]); };
  part("ค่าจ้าง",prSum(l,"baseGross")-prExtra(l),prSum(p,"baseGross")-prExtra(p)); part("รายการเพิ่ม",prExtra(l),prExtra(p));
  part("OT",prSum(l,"otGross"),prSum(p,"otGross")); part("เบี้ยขยัน",prSum(l,"attendanceBonus"),prSum(p,"attendanceBonus"));
  part("เงินเบิก",-prSum(l,"advanceDeduction"),-prSum(p,"advanceDeduction")); part("รายการหัก",-prSum(l,"sso","wht","otherDeduction"),-prSum(p,"sso","wht","otherDeduction"));
  why.sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
  const sign=n=>(n>0?"+":"−")+fmtBaht(Math.abs(n));
  return {was,diff,big:Math.abs(diff)>=Math.max(1000,was*0.4),text:sign(diff),why:why.slice(0,2).map(([k,d])=>k+" "+sign(d)).join(" · ")};
}
// The server reports one line per day; the same problem of one person is one question.
function prGroupIssue(all,x){
  const [,date="",why=""]=/^(\d{4}-\d{2}-\d{2})?\s*([\s\S]*)$/.exec(String(x.message||x))||[], g=all.find(y=>y.id===x.employeeId&&y.why===why);
  if(g){ if(date) g.dates.push(date); g.dates.sort(); } else all.push({id:x.employeeId,why,dates:date?[date]:[]});
  return all;
}
async function prDetail(r){
  const range={startDate:r.start,endDate:r.end};
  if(r.state==="issued"){ r.data=await api("admin_get_payroll",{payrollId:r.run.payrollId}); return r; }
  const ops=state.role!=="finance";
  const [prev,pv,at,tr,lv,hl,rl,set]=await Promise.all([r.only?null:prPrevious(r),api("admin_preview_payroll",{...range,...(r.only?{employeeId:r.only}:prArg(r.group))},30000),api("admin_attendance_days",r.only?{...range,employeeId:r.only}:range),ops?api("admin_list_time_requests"):{},
    ops?api("admin_list_leave_requests").catch(()=>null):null,api("admin_list_holidays").catch(()=>null),api("admin_list_pay_rules"),prSettings()]);
  r.pv=pv; [...(pv.incompleteDays||[]),...(pv.lines||[])].forEach(x=>{ if(x.name) _prNames[x.employeeId]=x.name; });
  const mode=set.ot_rounding||"hour", shiftEnd=(id,date)=>empShift(set,id,date).shift_end||"17:00", shiftIn=(id,date)=>empShift(set,id,date).shift_start||"09:00", today=todayISO(), acks=prAcks();
  r.rules=rl.rules||[];
  const lines=pv.lines||[], ids=new Set([...lines,...(pv.incompleteDays||[])].map(x=>x.employeeId));
  const rules=Object.fromEntries((rl.rules||[]).map(x=>[x.employeeId,x])), byEmp={};
  (at.days||[]).forEach(d=>{ if(ids.has(d.employeeId)) (byEmp[d.employeeId]=byEmp[d.employeeId]||[]).push(d); });
  const dayOf=(id,date)=>(byEmp[id]||[]).find(d=>d.date===date);
  const items=[], add=x=>items.push({...x,ack:x.key?acks[x.key]||"":""});
  if((pv.quietDays||[]).length) add({kind:"ack",yes:"ร้านเปิดปกติ",key:["quiet",r.group,r.start,r.end,...pv.quietDays].join("|"),text:"ไม่มีใครลงเวลาเลย "+fmtInt(pv.quietDays.length)+" วัน · "+pv.quietDays.map(prDay).join(", ")});
  if(r.overlap) add({kind:"block",text:"ช่วงวันที่ทับกับงวด "+r.overlap+" ที่ปิดแล้ว",hint:"ตรวจในหน้างวดพิเศษและเอกสาร"});
  (pv.basisChanges||[]).forEach(c=>add({kind:"block",id:c.employeeId,text:"เปลี่ยนประเภทค่าจ้างกลางงวด วันที่ "+fmtDate(c.date),hint:r.only?"เลือกช่วงวันให้จบก่อนวันที่เปลี่ยน แล้วออกอีกใบตั้งแต่วันนั้น":"ต้องแยกงวดในหน้างวดพิเศษและเอกสาร"}));
  if(!r.only&&r.state==="check") prApart(pv,r.start,r.end).forEach(x=>{ const done=(pv.paidApart||[]).filter(y=>y.employeeId===x.id).map(y=>slipDays(y.startDate,y.endDate)).join(", ");
    add({kind:"ack",id:x.id,span:x.spans[0],yes:"ไว้ออกทีหลัง",key:x.key,text:"ออก"+prDoc(r)+"รายคนไปแล้ว "+done+" · เหลือ "+x.spans.map(s=>slipDays(s.start,s.end)).join(", ")+" ที่ยังไม่ได้ออก · รอบนี้จะไม่รวมคนนี้"}); });
  const older=r.state==="check"&&!r.only?_prRounds.find(x=>x.group===r.group&&x.state==="check"&&x.end<r.start):null;
  if(older) add({kind:"ack",older:prKey(older),yes:"ปิดรอบนี้ก่อน",key:["order",older.start,r.group,r.start,r.end].join("|"),text:"รอบ "+fmtDate(older.start)+" – "+fmtDate(older.end)+" ยังไม่ปิด · ควรปิดรอบเก่าก่อน เพราะเงินเบิกจะถูกหักในรอบที่ปิดก่อน"});
  const clash=pv.leaveClash||[];
  // Every working day of the leave was worked: deleting the leave settles all of them.
  const allWorked=c=>{ if(c.startDate<r.start||c.endDate>r.end) return 0; const on=new Set(clash.filter(y=>y.requestId===c.requestId).map(y=>y.date)), work=new Set(String(set.workdays||"1,2,3,4,5").split(",").map(v=>v.trim()));
    for(let t=Date.parse(c.startDate);t<=Date.parse(c.endDate);t+=864e5){ const d=new Date(t); if(work.has(String(d.getUTCDay()))&&!on.has(d.toISOString().slice(0,10))) return 0; } return on.size; };
  clash.forEach(c=>add({kind:"clash",worked:allWorked(c),id:c.employeeId,date:c.date,req:c,text:"มีทั้งเวลาทำงานและใบ"+c.leaveType+" ในวันเดียวกัน · คิดเงินซ้ำได้ ต้องเลือกอย่างเดียว"}));
  (pv.reviewIssues||[]).filter(x=>!clash.some(c=>c.employeeId===x.employeeId&&String(x.message).startsWith(c.date+" มีทั้ง"))).reduce((all,x)=>prGroupIssue(all,x),[]).forEach(g=>{
    const n=g.dates.length, span=n?prDay(g.dates[0])+(n>1?" ถึง "+prDay(g.dates[n-1])+" รวม "+fmtInt(n)+" วัน":""):"";
    if(g.why!=="ไม่มีค่าจ้างที่มีผล") return add({kind:"block",id:g.id,text:(span?span+" · ":"")+g.why});
    const from=(rules[g.id]?.history||[]).map(v=>v.effectiveFrom||"").sort()[0]||"";
    add({kind:"block",fix:"pay",out:r.canHide&&state.role==="owner",dates:g.dates,id:g.id,text:"มีเวลาทำงาน "+span+(from?" · แต่ค่าจ้างเริ่ม "+fmtDate(from):" · แต่ยังไม่ได้ตั้งค่าจ้าง")});
  });
  (pv.incompleteDays||[]).filter(d=>d.payrollTreatment!=="included"&&!(d.date===today&&d.issue==="no_checkout")).forEach(d=>{
    const day=dayOf(d.employeeId,d.date)||d;
    add({kind:"time",id:d.employeeId,date:d.date,curIn:day.checkIn||"",curOut:day.checkOut||"",sugIn:day.checkIn||shiftIn(d.employeeId,d.date),sugOut:day.checkIn&&day.checkOut?day.checkOut:day.checkOut||shiftEnd(d.employeeId,d.date),
      text:(!day.checkIn?"ไม่มีเวลาเข้า · ออก "+day.checkOut:!day.checkOut?"ไม่มีเวลาออก · เข้า "+day.checkIn:"เวลาออกไม่หลังเวลาเข้า · "+day.checkIn+"–"+day.checkOut)});
  });
  r.prev=Object.fromEntries((prev?.lines||[]).map(l=>[l.employeeId,l]));
  lines.filter(l=>!prMathOk(l)).forEach(l=>add({kind:"block",id:l.employeeId,text:"ตัวเลขไม่ลงตัว · รายได้หักรายการหักไม่เท่ากับยอดโอน",hint:"กดรีเฟรช ถ้ายังขึ้นอยู่ อย่าเพิ่งโอนเงินคนนี้"}));
  const pendLeave=pv.pendingLeave||[];
  const cameOn=q=>(byEmp[q.employeeId]||[]).filter(d=>(d.checkIn||d.checkOut)&&d.date>=q.startDate&&d.date<=q.endDate).map(d=>d.date).sort();
  pendLeave.forEach(q=>add({kind:"leave",came:cameOn(q),part:cameOn(q).length<(Date.parse(q.endDate)-Date.parse(q.startDate))/864e5+1,id:q.employeeId,req:q,text:"ขอ"+(q.leaveType||"ลา")+" "+prDay(q.startDate)+(q.endDate!==q.startDate?" ถึง "+prDay(q.endDate):"")+(q.reason?" · "+q.reason:"")+(cameOn(q).length?" · แต่มีเวลาทำงานแล้ว "+cameOn(q).map(prDay).join(", "):" · ถ้าไม่ตัดสินใจ จะถูกคิดเป็นวันที่ไม่ได้มาทำงาน")}));
  const asksLeave=(id,date)=>pendLeave.some(q=>q.employeeId===id&&q.startDate<=date&&q.endDate>=date);
  const reqs=reviewRequests((tr.requests||[]).filter(x=>ids.has(x.employeeId)&&x.workDate>=r.start&&x.workDate<=r.end));
  (tr.requests||[]).filter(x=>x.requestType==="overtime"&&x.status==="pending"&&ids.has(x.employeeId)&&x.workDate>=r.start&&x.workDate<=r.end).forEach(q=>{
    const d=dayOf(q.employeeId,q.workDate), real=d?.checkOut?otRoundMin(pmHM(d.checkOut)-pmHM(shiftEnd(q.employeeId,q.workDate)),mode):0, asked=Number(q.requestedMinutes||0);
    // Days off and early starts have no "after shift" time to compare with.
    const plain=d?.checkIn&&d?.checkOut&&pmHM(d.checkIn)<pmHM(shiftEnd(q.employeeId,q.workDate))&&String(set.workdays||"").split(",").map(x=>x.trim()).includes(String(new Date(q.workDate+"T00:00:00Z").getUTCDay()));
    const give=plain?Math.min(otRoundMin(asked,mode),real):otRoundMin(asked,mode);
    add({kind:"ot",id:q.employeeId,date:q.workDate,req:q,asked,give,plain:!!plain,out:!!d?.checkOut,text:"ขอ OT "+fmtHours(asked)+(d?.checkOut?" · ออกจริง "+d.checkOut:" · ยังไม่มีเวลาออก")+(q.reason?" · "+q.reason:"")});
  });
  const leave=lv?pmLeaveDates(lv.requests||[],r.start,r.end):null;
  lines.forEach(l=>{
    const id=l.employeeId, ds=byEmp[id]||[];
    ds.forEach(d=>{
      const rv=reviewOvertime(d,set,reqs.get(id+"|"+d.date));
      if(ops&&rv.check&&!reqs.get(id+"|"+d.date)){ const give=otRoundMin(pmHM(d.checkOut)-pmHM(shiftEnd(id,d.date)),mode);
        if(give>0) add({kind:"over",id,date:d.date,give,key:["over",id,d.date,d.checkOut].join("|"),text:"อยู่เกินกะ "+fmtHours(pmHM(d.checkOut)-pmHM(shiftEnd(id,d.date)))+" ไม่ได้ขอ OT · ออก "+d.checkOut}); }
      if(d.status==="anomaly"&&d.checkIn<d.checkOut) add({kind:"ack",id,date:d.date,yes:"ถูกต้อง",key:["short",id,d.date,d.checkIn,d.checkOut].join("|"),text:"ทำงานแค่ "+fmtInt(d.workedMinutes)+" นาที · "+d.checkIn+"–"+d.checkOut});
    });
    // A daily rate pays the whole day however short it was, so show those days.
    const half=r.state==="check"&&rules[id]?.payBasis==="daily"?ds.filter(d=>d.checkIn&&d.checkOut&&d.status!=="anomaly"&&pmHM(d.checkOut)>pmHM(d.checkIn)&&pmHM(d.checkOut)-pmHM(d.checkIn)<=pmHM(shiftEnd(id,d.date))-pmHM(shiftIn(id,d.date))-60):[];
    if(half.length) add({kind:"ack",look:"ทำงานไม่เต็มวัน "+fmtInt(half.length)+" วัน",id,yes:"ให้เต็มวัน",key:["half",id,...half.map(d=>d.date+d.checkIn+d.checkOut)].join("|"),text:"ทำงานไม่เต็มวันแต่ได้ค่าจ้างเต็มวัน "+half.map(d=>prDay(d.date)+" "+d.checkIn+"–"+d.checkOut).join(", ")+" · ถ้าจะจ่ายไม่เต็ม กด “เพิ่มหรือหักเงิน” ด้านล่าง"});
    if(leave&&hl&&!isOutsourceEmp(id)){
      const miss=reviewCalendarGaps(id,{start:r.start,end:r.end},ds,rules[id],set,hl.holidays||[],leave,today).filter(g=>g.status==="missing"&&!asksLeave(id,g.date));
      if(miss.length) add({kind:"ack",id,yes:"ไม่ได้มาทำงาน",key:["gap",id,miss.map(g=>g.date).join(",")].join("|"),text:"ไม่มีบันทึกเวลา "+fmtInt(miss.length)+" วัน · "+miss.slice(0,4).map(g=>prDay(g.date)).join(", ")+(miss.length>4?" …":"")+(Number(l.absenceDeduction||0)>0?" · หักขาดงานแล้ว "+fmtInt(l.absentDays)+" วัน"+(l.absenceHalf?" วันละครึ่งแรง":""):"")});
    }
    if(Number(l.uncollected||0)>0) add({kind:"ack",id,yes:"รับทราบ",key:["over-cut",id,r.start,r.end,l.uncollected].join("|"),text:"รายการหักมากกว่ารายได้ · อีก "+fmtBaht(l.uncollected)+" จะไม่ถูกหักในรอบนี้และไม่ยกไปรอบหน้า"});
    if(l.prepaid?.carryOut>0&&pv.lastWorkDays?.[id]&&pv.lastWorkDays[id]<=r.end) add({kind:"ack",id,yes:"รับทราบ",key:["leave-over",id,r.start,r.end,l.prepaid.carryOut].join("|"),text:"ลาออกแล้ว แต่จ่ายเกินไป "+fmtBaht(l.prepaid.carryOut)+" · ไม่มีเดือนหน้าให้หัก"});
    const cmp=prCompare(l,r.prev[id]);
    if(cmp?.big&&r.state==="check") add({kind:"ack",look:"ยอดต่างจากรอบก่อนมาก",id,yes:"ยอดถูกต้อง",key:["diff",id,r.start,r.end,l.netPay].join("|"),text:"ยอดโอน "+fmtBaht(l.netPay)+(cmp.diff>0?" มากกว่า":" น้อยกว่า")+"รอบก่อนมาก ("+fmtBaht(cmp.was)+")"+(cmp.why?" · เพราะ "+cmp.why:"")});
    if(Number(l.netPay||0)<=0&&r.state==="check") add({kind:"ack",look:"ยอดโอน ฿0",id,yes:"ถูกต้อง",key:["zero",id,r.start,r.end].join("|"),text:"ยอดโอน ฿0"});
  });
  // A rate that starts in this round is shown with that person's amount.
  const unit={monthly:"/เดือน",daily:"/วัน",hourly:"/ชม."}, wage=v=>fmtBaht(v.baseRate)+(unit[v.payBasis]||"");
  if(r.state==="check") lines.forEach(l=>{ const h=(rules[l.employeeId]?.history||[]).slice().sort((a,b)=>String(a.effectiveFrom).localeCompare(String(b.effectiveFrom))).filter((v,k,all)=>!k||wage(v)!==wage(all[k-1]));
    const i=h.findLastIndex(v=>v.effectiveFrom&&v.effectiveFrom>=r.start&&v.effectiveFrom<=r.end); if(i<0) return;
    const now=(i?wage(h[i-1])+" → ":"")+wage(h[i]); add({kind:"ack",look:"ค่าจ้างใหม่",id:l.employeeId,yes:"ค่าจ้างถูกต้อง",key:["wage",l.employeeId,r.start,r.end,now].join("|"),text:(i?"เปลี่ยนค่าจ้าง ":"ค่าจ้างที่เพิ่งตั้ง ")+now+" ตั้งแต่ "+fmtDate(h[i].effectiveFrom)}); });
  const holOnly=r.state==="check"?lines.filter(l=>Number(l.holidayPayDays||0)&&!Number(l.workDays||0)&&!Number(l.paidLeaveDays||0)):[];
  if(holOnly.length) add({kind:"ack",yes:"ยังทำงานอยู่",key:["holonly",r.group,r.start,r.end,...holOnly.map(l=>l.employeeId)].join("|"),text:"ไม่มีเวลาทำงานเลย "+fmtInt(holOnly.length)+" คน แต่ได้ค่าจ้างวันหยุด · "+holOnly.map(l=>prName(l.employeeId)+" "+fmtBaht(l.holidayPay)).join(", ")});
  const idle=r.only||r.group==="outsource"||r.state!=="check"?[]:(pv.noWork||[]);
  if(idle.length) add({kind:"ack",ids:idle,yes:"ไม่ได้มาทำงาน",key:["idle",r.group,r.start,r.end,...idle].join("|"),text:"ไม่มีเวลาทำงานเลย "+fmtInt(idle.length)+" คน จึงไม่มีสลิปรอบนี้ · "+idle.map(prName).join(", ")});
  (pv.strayAdjustments||[]).forEach(x=>add({kind:"ack",id:x.employeeId,yes:"รับทราบ",key:["stray",x.id,r.start,r.end].join("|"),text:(x.type==="earning"?"รายการเพิ่ม ":"รายการหัก ")+fmtBaht(x.amount)+(x.label?" ("+x.label+")":"")+" ตั้งไว้สำหรับ "+fmtDate(x.startDate)+" – "+fmtDate(x.endDate)+" จึงไม่ถูกคิดในรอบนี้"}));
  (pv.unpaidAdvances||[]).forEach(x=>add({kind:"advance",id:x.employeeId,yes:"ยังไม่ได้จ่าย",key:["adv",x.id,r.start,r.end].join("|"),text:"เงินเบิก "+fmtBaht(x.amount)+" อนุมัติแล้วแต่ยังไม่บันทึกว่าจ่าย · รอบนี้จะไม่หัก"}));
  if(!ops) add({kind:"ack",yes:"ยืนยันแล้ว",key:["fin",r.group,r.start,r.end].join("|"),text:"บัญชีฝ่ายการเงินเห็นวันลา วันขาด และเวลาเกินกะที่ไม่ได้ขอ OT ไม่ได้ · ยืนยันกับผู้จัดการก่อน"});
  else if(!leave||!hl) add({kind:"block",text:"โหลดวันลาหรือวันหยุดไม่สำเร็จ",hint:"กดรีเฟรชแล้วลองใหม่"});
  r.items=items; return r;
}
// Facts beside the slip total; the money itself is in the box below them.
function prBrief(l){
  const n=[Number(l.workDays||0)?"มาทำงาน "+fmtInt(l.workDays)+" วัน":"ไม่มีวันทำงาน"], add=(v,t)=>{ if(Number(v||0)) n.push(t); };
  add(l.otMinutes,"OT "+fmtHours(l.otMinutes)); add(l.holidayPayDays,"วันหยุดได้ค่าจ้าง "+fmtInt(l.holidayPayDays)+" วัน"); add(l.paidLeaveDays,"ลาได้ค่าจ้าง "+fmtInt(l.paidLeaveDays)+" วัน");
  add(l.absentDays,"ขาด "+fmtInt(l.absentDays)+" วัน"); add(l.lateMinutes,"สาย "+fmtInt(l.lateMinutes)+" นาที");
  if(l.advanceSkipped) n.push("รอบนี้ไม่หักเงินเบิก"); else if(Number(l.advanceDue||0)&&!Number(l.advanceDeduction||0)) n.push("ค่าจ้างไม่พอหักเงินเบิก เลื่อนไปงวดหน้า");
  if(l.draftBaseGrossOverride!=null||l.draftOtGrossOverride!=null) n.push("มียอดที่แก้เอง");
  return n.join(" · ");
}
const prOpen=r=>(r.items||[]).filter(x=>!x.ack);
// Guided page (owner 2026-12-24): one question at a time. prAsk words the
// question and says why it is asked; it never changes what an answer saves.
const prId=x=>[x.kind,x.id||"",x.date||"",x.key||x.text].join("|");
let _prPick="", _prSkip=new Set(), _prFocus=false;
// Person being worked on: "" = the list of people, "*" = questions about the whole round.
let _prWho="", _prTrail=[], _prFrom=false;
function prAsk(x){
  const key=String(x.key||"").split("|")[0];
  if(x.fix==="pay") return {q:"ช่วงนี้ต้องจ่ายค่าจ้างผ่านระบบไหม?",tip:"ถ้าต้องจ่าย ให้แก้วันเริ่มค่าจ้าง"+(x.out?" · ถ้าทั้งรอบจ่ายไปแล้วนอกระบบ กด “รอบนี้จ่ายนอกระบบแล้ว” ด้านล่าง":" · ถ้าไม่ต้องจ่าย ให้ลบเวลาที่ลงผิดในใบลงเวลา")};
  if(x.kind==="block") return {q:"ต้องแก้เรื่องนี้ก่อน จึงจะจ่ายรอบนี้ได้",tip:x.hint||""};
  if(x.kind==="clash") return {q:"วันนั้นมาทำงาน หรือลา?",tip:"เลือกได้อย่างเดียว ไม่อย่างนั้นจะคิดเงินซ้ำ"};
  if(x.kind==="time") return {q:x.curIn&&x.curOut?"เวลาที่ถูกต้องคือกี่โมง?":x.curIn?"ออกงานกี่โมง?":"เข้างานกี่โมง?",tip:"เวลาที่ใส่ไว้ให้มาจากเวลางานของคนนี้ ไม่ใช่เวลาที่บันทึกจริง ถามพนักงานแล้วแก้ให้ตรงก่อนกด"};
  if(x.kind==="leave"&&x.came?.length) return {q:"วันที่ขอลามีเวลาทำงานแล้ว อนุมัติไหม?",tip:(x.part?"มาทำงานแค่บางวัน ถ้าไม่อนุมัติ วันที่เหลือในใบลาจะนับเป็นขาดงาน":"ถ้ามาทำงานจริง กดไม่อนุมัติ")+" · ถ้าลาจริง ให้ลบเวลาในใบลงเวลาก่อน ไม่อย่างนั้นจะปิดรอบไม่ได้"};
  if(x.kind==="leave") return {q:"อนุมัติให้ลาไหม?",tip:"ถ้าไม่อนุมัติ วันนั้นจะนับเป็นวันที่ไม่ได้มาทำงาน"};
  if(x.kind==="ot"){
    if(!x.out) return {q:"ให้ OT ไหม?",tip:"ยังไม่มีเวลาออก จึงเทียบกับเวลาจริงไม่ได้ ตรวจกับหัวหน้างานก่อน"};
    if(!x.plain) return {q:"ให้ OT "+fmtHours(x.give)+" ไหม?",tip:"วันนี้เทียบกับเวลาเลิกงานปกติไม่ได้ ตรวจเวลาทำงานจริงก่อน"};
    if(!(x.give>0)) return {q:"เวลาออกจริงไม่ถึง OT ที่ขอ",tip:"แนะนำไม่อนุมัติ",pick:"no"};
    if(x.give<x.asked) return {q:"ให้ OT "+fmtHours(x.give)+" ไหม?",tip:"ขอมา "+fmtHours(x.asked)+" แต่เวลาออกจริงได้ "+fmtHours(x.give)+" แนะนำให้ตามเวลาจริง",pick:"yes"};
    return {q:"ให้ OT "+fmtHours(x.give)+" ไหม?",tip:"เวลาออกจริงครบตามที่ขอ แนะนำอนุมัติ",pick:"yes"};
  }
  if(x.kind==="over") return {q:"อยู่เกินเวลางาน จะให้ OT ไหม?",tip:"ให้เฉพาะถ้าสั่งให้อยู่ทำงานต่อ ถ้าไม่ให้ ค่าจ้างปกติยังเท่าเดิม"};
  if(x.kind==="advance") return {q:"จ่ายเงินเบิกก้อนนี้ให้พนักงานหรือยัง?",tip:"ถ้าจ่ายแล้ว ให้ไปบันทึกที่หน้าเบิกเงินก่อน ระบบจึงจะหักคืนให้"};
  return {
    quiet:{q:"วันเหล่านี้ร้านหยุดหรือเปล่า?",tip:"ถ้าร้านหยุด ให้ไปเพิ่มเป็นวันหยุดที่หน้าตั้งค่าก่อน ไม่อย่างนั้นทุกคนจะถูกนับว่าขาดงาน และไม่ได้เบี้ยขยัน"},
    "leave-over":{q:"ต้องเรียกเงินคืนเอง รับทราบไหม?",tip:"ตกลงวิธีคืนเงินกับพนักงานก่อนปิดเดือน"},
    order:{q:"มีรอบเก่ากว่านี้ที่ยังไม่ปิด",tip:"แนะนำให้ปิดรอบเก่าก่อน"},
    short:{q:"ทำงานสั้นแบบนี้ถูกต้องไหม?",tip:"ถ้าลงเวลาผิด ให้เปิดใบลงเวลาไปแก้"},
    gap:{q:"วันที่ไม่มีเวลา ไม่ได้มาทำงานจริงไหม?",tip:"ถ้ามาทำงานแต่ลืมลงเวลา ให้เปิดใบลงเวลาไปเติม"},
    "over-cut":{q:"รายการหักมากกว่ารายได้ รับทราบไหม?",tip:"ส่วนที่หักไม่ได้จะหายไป ถ้ายังต้องเก็บ ให้ตั้งหักใหม่ในรอบหน้า"},
    diff:{q:"ยอดต่างจากรอบก่อนมาก ถูกต้องไหม?",tip:"ถ้าเหตุผลตรงกับที่รู้อยู่แล้ว กดยอดถูกต้องได้เลย"},
    zero:{q:"คนนี้ไม่ได้รับเงินรอบนี้ ถูกต้องไหม?",tip:""},
    wage:{q:"ค่าจ้างใหม่ในรอบนี้ถูกต้องไหม?",tip:"เทียบกับที่ตกลงไว้กับพนักงาน"},
    holonly:{q:"คนเหล่านี้ยังทำงานกับร้านอยู่ไหม?",tip:"ถ้าลาออกแล้ว ให้ใส่วันทำงานวันสุดท้ายที่หน้าพนักงานก่อน"},
    idle:{q:"คนเหล่านี้ไม่ได้มาทำงานทั้งรอบจริงไหม?",tip:"ถ้ามาทำงาน ให้ไปเติมเวลาที่หน้าตรวจเวลาก่อน"},
    apart:{q:"วันที่เหลือของคนนี้ จะออกเลยไหม?",tip:"คนที่ออกรายคนไปแล้วบางวัน ต้องออกวันที่เหลือเป็นรายคนเหมือนกัน จะได้ไม่จ่ายซ้ำ"},
    stray:{q:"รายการนี้อยู่นอกช่วงวันที่ รับทราบไหม?",tip:"ถ้าต้องคิดในรอบนี้ ให้แก้วันที่ในแบบละเอียด"},
    fin:{q:"ผู้จัดการยืนยันวันลา วันขาด และเวลาแล้วใช่ไหม?",tip:""}
  }[key]||{q:"เรื่องนี้ถูกต้องไหม?",tip:""};
}
function prSteps(at){
  return `<ol class="pg-steps">${["ตอบคำถาม","ดูยอดและออกสลิป"].map((t,i)=>`<li class="${i+1<at?"is-done":i+1===at?"is-now":""}" ${i+1===at?'aria-current="step"':""}><i>${i+1<at?"✓":i+1}</i><span>${t}</span></li>`).join("")}</ol>`;
}
// Adds the totals the same way each slip does, so the box ends on the transfer total.
function prTotals(lines){
  const t=(...k)=>lines.reduce((a,l)=>a+prSum(l,...k),0), net=lines.reduce((a,l)=>a+prPay(l),0), rows=[["ค่าจ้าง",t("baseGross")],["OT",t("otGross")],["เบี้ยขยัน",t("attendanceBonus")],["ประกันสังคม",-t("sso")],["หัก ณ ที่จ่าย",-t("wht")],["หักเงินเบิก",-t("advanceDeduction")],["หักอื่นๆ",-t("otherDeduction")]];
  const short=Math.round((net-rows.reduce((a,x)=>a+x[1],0))*100)/100; if(short) rows.push(["หักไม่ได้เพราะรายได้ไม่พอ",short]);
  return `<dl class="pg-sum">${rows.filter((x,i)=>!i||Math.abs(x[1])>=0.005).map(([k,v])=>`<div><dt>${k}</dt><dd>${v<0?"−":""}${fmtBaht(Math.abs(v))}</dd></div>`).join("")}<div class="is-net"><dt>เงินได้สุทธิ</dt><dd>${fmtBaht(net)}</dd></div></dl>`;
}
function prNote(l){
  const n=[Number(l.workDays||0)?fmtInt(l.workDays)+" วัน":"ไม่มีวันทำงาน"];
  const extra=prExtra(l), base=prSum(l,"baseGross")-extra;
  n.push("ค่าจ้าง "+fmtBaht(base)+(l.draftBaseGrossOverride!=null?" (แก้เอง)":""));
  if(extra) n.push("รายการเพิ่ม "+fmtBaht(extra));
  if(Number(l.otMinutes||0)||Number(l.otGross||0)) n.push("OT "+fmtHours(l.otMinutes)+" "+fmtBaht(l.otGross)+(l.draftOtGrossOverride!=null?" (แก้เอง)":""));
  if(Number(l.attendanceBonus||0)) n.push("เบี้ยขยัน "+fmtBaht(l.attendanceBonus));
  if(Number(l.holidayPayDays||0)) n.push("รวมค่าจ้างวันหยุด "+fmtInt(l.holidayPayDays)+" วัน "+fmtBaht(l.holidayPay));
  if(Number(l.paidLeaveDays||0)) n.push("ลาได้ค่าจ้าง "+fmtInt(l.paidLeaveDays)+" วัน");
  if(Number(l.absentDays||0)) n.push(Number(l.absenceDeduction||0)>0?"ขาด "+fmtInt(l.absentDays)+" วัน หัก"+(l.absenceHalf?"วันละครึ่งแรง ":" ")+fmtBaht(l.absenceDeduction):"ขาด "+fmtInt(l.absentDays)+" วัน ไม่หักค่าจ้าง");
  if(Number(l.lateAbsenceDeduction||0)) n.push("สาย "+fmtInt(l.lateMinutes)+" นาที หัก "+fmtBaht(l.lateAbsenceDeduction)+" แล้ว");
  else if(Number(l.lateMinutes||0)) n.push("สาย "+fmtInt(l.lateMinutes)+" นาที ไม่หักค่าจ้าง");
  if(Number(l.sso||0)) n.push("ประกันสังคม "+fmtBaht(l.sso));
  if(Number(l.wht||0)) n.push("หัก ณ ที่จ่าย "+fmtBaht(l.wht));
  if(Number(l.advanceDeduction||0)) n.push("หักเงินเบิก "+fmtBaht(l.advanceDeduction));
  else if(l.advanceSkipped) n.push("งวดนี้ไม่หักเงินเบิก");
  else if(Number(l.advanceDue||0)) n.push("ค่าจ้างไม่พอหักเงินเบิก · เลื่อนไปงวดหน้า");
  if(Number(l.otherDeduction||0)) n.push("หักอื่นๆ "+fmtBaht(l.otherDeduction));
  if(l.prepaid) n.push("จ่ายเป็นรายสัปดาห์ ดูยอดที่จ่ายแล้วและค้างจ่ายในหน้าสั่งจ่ายรายสัปดาห์");
  return n.join(" · ");
}
const _prNames={}, prName=id=>state.empById[id]?.name||_prNames[id]||id;
let _prRounds=[], _prSel="", _prVersion=0, _prLog={};
async function renderRounds(){
  const node=$("#page-rounds"), v=++_prVersion;
  if(!node.querySelector(".pr-cards")) skeleton(node);
  setRouteShell(node,"rounds");
  try{
    const list=await payRoundList(); if(v!==_prVersion) return;
    _prRounds=[...list,..._prDone];
    if(!_prRounds.some(r=>prKey(r)===_prSel)) _prSel=list.length?prKey([...list].sort((a,b)=>Number(a.state==="early")-Number(b.state==="early")||String(a.payday||a.end).localeCompare(String(b.payday||b.end)))[0]):"";
    node.innerHTML=groupTabsHtml("rounds")+'<div class="pr-cards" role="group" aria-label="เลือกรอบจ่าย"></div><div class="pr-view"></div><div class="pr-hidden"></div>'; prDrawHidden();
    if(!list.length&&!_prRounds.some(r=>prKey(r)===_prSel)){ await prDrawEmpty(node.querySelector(".pr-view")); return; }
    await prShow(v);
  }catch(err){ if(v===_prVersion) node.innerHTML='<div class="notice amber">'+esc(err.message||"โหลดรอบจ่ายไม่สำเร็จ")+'</div>'; }
}
async function prDrawEmpty(view){
  const ops=["owner","manager","operations"].includes(state.role);
  const staff=ops?(await loadEmployees().catch(()=>null)):null;
  if(!view.isConnected) return;
  const none=staff&&!staff.some(e=>String(e.status||"").toLowerCase()==="active");
  view.innerHTML=`<section class="panel pr-empty"><h2>ยังไม่มีรอบจ่าย</h2><p>${none?"เพิ่มพนักงานก่อน เมื่อมีคนลงเวลาแล้ว ระบบจะคิดเงินและเปิดรอบจ่ายให้ที่นี่":"เมื่อพนักงานลงเวลาแล้ว ระบบจะคิดเงินและเปิดรอบจ่ายให้ที่นี่"}</p>${none?'<button type="button" class="btn" data-pr-hire>เพิ่มพนักงาน</button>':staff?'<div class="pr-acts"><button type="button" class="btn" data-pr-clock>บันทึกเวลาแทน</button><button type="button" class="btn sub" data-pr-app>ส่งแอปให้พนักงาน</button></div>':""}</section>`;
  const on=(q,fn)=>{ const b=view.querySelector(q); if(b) b.onclick=fn; };
  on("[data-pr-hire]",()=>employeeDialog(null)); on("[data-pr-clock]",()=>adminAttendanceDialog()); on("[data-pr-app]",()=>employeeAppDialog());
}
function prCards(){
  const box=$("#page-rounds .pr-cards"); if(!box) return;
  box.innerHTML=_prRounds.filter(r=>!r.done).map(r=>{ const k=prKey(r), due=prDue(r), net=(r.data||r.pv)?((r.data||r.pv).lines||[]).reduce((t,l)=>t+prPay(l),0):null;
    return `<button type="button" class="pr-card" data-pr="${esc(k)}" aria-pressed="${k===_prSel}"><b>${esc(PR_GROUP[r.group])}</b><span>${fmtDate(r.start)} – ${fmtDate(r.end)}</span><span class="pr-due ${due.cls}">${esc(due.text)}</span><strong>${net==null?"":(r.state==="early"?(r.group==="monthly"?"ประมาณ ":"ถึงวันนี้ "):"")+fmtBaht(net)}</strong></button>`; }).join("");
  box.querySelectorAll("[data-pr]").forEach(b=>b.onclick=()=>{ _prSel=b.dataset.pr; _prPick=""; _prWho=""; _prSkip.clear(); prCards(); void prShow(++_prVersion); });
}
async function prShow(v=_prVersion){
  const r=_prRounds.find(x=>prKey(x)===_prSel), view=$("#page-rounds .pr-view"); if(!r||!view) return;
  prCards(); if(!r.items&&!r.data) view.innerHTML='<div class="loading"><span class="spin"></span> กำลังตรวจเวลา OT วันลา เงินเบิก และยอดของทุกคน…</div>';
  try{ await prDetail(r); }catch(err){ if(v===_prVersion&&view.isConnected) view.innerHTML='<div class="notice amber">'+esc(err.message||"โหลดไม่สำเร็จ")+'</div>'; return; }
  if(v!==_prVersion||!view.isConnected) return;
  prCards(); r.state==="issued"?prDrawIssued(r,view):prDrawCheck(r,view);
}
// Reload one round after a change; the rest of the page stays as it is.
async function prReload(){ clearApiReadCache(); _prDash=null; await prShow(++_prVersion); }
let _prAhead=true;
const prPartAmount=(r,x)=>x.done||x.blocked?0:r.part.due?.last&&_prAhead?x.aheadAmount:x.amount;
const prPartSum=r=>r.part.people.reduce((t,x)=>t+prPartAmount(r,x),0);
function prDrawPart(r,view){
  const d=r.part, due=d.due, ahead=!!due?.last&&_prAhead, wait=r.state==="part", sum=prPartSum(r), today=todayISO();
  const day=["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"][d.weekday], short=iso=>String(Number(iso.slice(8)))+" "+fmtDate(iso).split(" ")[1];
  const row=(k,v)=>`<small>${k}${v===undefined?"":" "+(v<0?"− ":"")+fmtBaht(Math.abs(v))}</small>`;
  const how=x=>{ if(!due) return "ยังไม่ถึงวันจ่ายครั้งแรกของเดือน";
    const m=x.month, e=x.earned, sent=(x.paid?row("สั่งจ่ายไปแล้ว",-x.paid):"")+(x.carryIn?row("จ่ายเกินเดือนก่อน",-x.carryIn):"");
    if(ahead) return `คิดเต็มเดือนถึง ${short(d.monthEnd)}`+row("ค่าจ้าง",m.base)+(m.absentDays?row(m.absence?"หักขาด "+fmtInt(m.absentDays)+" วัน"+(m.absenceHalf?"ละครึ่งแรง":"")+"แล้ว":"ขาด "+fmtInt(m.absentDays)+" วัน ไม่หักค่าจ้าง"):"")+(m.ot?row("OT",m.ot):"")+(m.bonus?row("เบี้ยขยัน",m.bonus):"")+(m.sso?row("ประกันสังคม",-m.sso):"")+(m.wht?row("ภาษี",-m.wht):"")+(m.advance?row("หักเงินเบิก",-m.advance):"")+(m.other?row("หักอื่นๆ",-m.other):"")+sent;
    return (e.wholeAbsent?"ไม่ได้มาทำงานเลยตั้งแต่ต้นเดือน":`${fmtInt(e.days)} วัน = ${fmtBaht(e.full)}`)+(e.absence&&!e.wholeAbsent?row("ขาด "+fmtInt(e.absentDays)+" วัน",-e.absence):"")+(e.late+e.short&&!e.wholeAbsent?row("สายหรือชั่วโมงไม่ครบ",-(e.late+e.short)):"")+(e.ot?row("OT "+fmtHours(e.otMinutes),e.ot):"")+sent+(x.capped?row("ลดยอดให้ไม่เกินเงินสุทธิของเดือนนี้"):""); };
  const act=x=>{ const last=x.transfers.filter(t=>due&&t.slot===due.cover)[0], amt=prPartAmount(r,x);
    if(last) return `<span class="badge good">สั่งจ่ายแล้ว ${fmtDate(last.paidOn)}</span><button type="button" class="pg-link" data-part-undo="${esc(last.id)}" data-who="${esc(x.name)}" data-amt="${last.amount}">ยกเลิก</button>`;
    if(x.blocked) return '<span class="badge amber">ต้องแก้ก่อน</span>'; if(!due) return "";
    return amt>0?`<button type="button" class="btn sm" data-part-pay="${esc(x.employeeId)}">สั่งจ่าย</button>`:'<span class="sub">รอบนี้ไม่ต้องจ่าย</span>'; };
  const canAll=d.people.filter(x=>!x.blocked&&!x.notes.length&&prPartAmount(r,x)>0);
  let days=""; if(wait&&due.last){ const from=nextDayAfter(d,due); for(let t=from;t<=d.monthEnd;t=prAdd(t,1)) days+=`<span class="${t>=today?"is-ahead":""}"><b>${Number(t.slice(8))}</b>${t>=today?"ล่วงหน้า":"ผ่านแล้ว"}</span>`; }
  view.innerHTML=`<div class="pg-say"><h2>${wait?`จ่ายรอบนี้ รวม <span data-part-sum>${fmtBaht(sum)}</span>`:due?"รอบนี้สั่งจ่ายครบแล้ว":"ยังไม่ถึงวันจ่าย"}</h2>
      <p>${wait?(ahead?`ครั้งสุดท้ายของเดือน คิดถึงวันที่ ${short(d.monthEnd)}`:`วันจ่าย ${prDay(due.payday)} · คิดถึงวันที่ ${short(due.cover)}`):`ครั้งต่อไป วัน${day}ที่ ${fmtDate(d.next.payday)} · คิดถึงวันที่ ${short(d.next.cover)}`} · สลิปออกใบเดียวตอนสิ้นเดือน</p></div>
    ${wait&&due.last?`<label class="check part-ahead"><input type="checkbox" data-part-ahead ${_prAhead?"checked":""}> <span><b>จ่ายล่วงหน้าถึงสิ้นเดือน</b><small>ไม่ติ๊ก = จ่ายถึงวันที่ ${short(due.cover)} แล้วจ่ายที่เหลือหลังออกสลิป</small></span></label>`:""}
    ${ahead&&wait?`<div class="part-days">${days}</div><div class="notice amber"><span><b>วันที่ ${Number((today>due.cover?today:prAdd(due.cover,1)).slice(8))}–${Number(d.monthEnd.slice(8))} เป็นยอดคิดล่วงหน้า</b> ถือว่ามาเต็มวันทุกวันรวมถึงวันนี้ ถ้าขาดจริง ส่วนที่จ่ายเกินจะไปหักการจ่ายครั้งแรกของเดือนหน้า · เบี้ยขยันคิดได้ตอนสิ้นเดือน</span></div>`:""}
    ${(d.quietDays||[]).length?`<div class="notice amber"><span><b>ไม่มีใครลงเวลาเลย ${esc(d.quietDays.map(prDay).join(", "))}</b> ถ้าร้านหยุด ให้เพิ่มเป็นวันหยุดที่หน้าตั้งค่าก่อนโอน ไม่อย่างนั้นทุกคนจะถูกนับว่าขาดงาน และไม่ได้เบี้ยขยัน</span></div>`:""}
    ${wait&&canAll.length>1?`<div class="pp-start"><button type="button" class="btn pg-go" data-part-all>สั่งจ่ายทุกคน ${fmtInt(canAll.length)} คน ${fmtBaht(canAll.reduce((a,x)=>a+prPartAmount(r,x),0))}</button></div>`:""}
    <div class="table-wrap"><table class="pr-table part-table"><thead><tr><th>ชื่อ</th><th>คิดอย่างไร</th><th class="num">จ่ายครั้งนี้</th><th></th></tr></thead><tbody>${d.people.map(x=>{ const done=x.transfers.find(t=>due&&t.slot===due.cover);
      return `<tr data-id="${esc(x.employeeId)}"><td><b>${esc(x.name)}</b><span class="sub">วันละ ${fmtBaht(x.dayRate)} · เดือนนี้สั่งจ่ายไป ${fmtBaht(x.paid)}</span></td><td class="part-how">${x.blocked?`<b class="part-bad">${esc(x.blocked)}</b>`:done?`คิดถึงวันที่ ${short(done.coverEnd)}`:how(x)}${!done&&x.notes.length?`<b class="part-bad">${esc(x.notes.join(" · "))} · แก้แล้วยอดจะเปลี่ยน</b>`:""}</td><td class="num"><b>${fmtBaht(done?done.amount:prPartAmount(r,x))}</b></td><td class="part-act">${act(x)}</td></tr>`; }).join("")}</tbody></table></div>
    <p class="pg-cap">กด “สั่งจ่าย” แล้วยอดนี้จะไม่ถูกคิดซ้ำในครั้งต่อไป ส่วนการโอนเงินทำในแอปธนาคาร สลิปสิ้นเดือนแสดงยอดเต็มเดือน${wait&&!ahead?" · ประกันสังคม ภาษี และเงินเบิก หักครั้งสุดท้ายของเดือน":""}</p>`;
  const on=(q,fn)=>view.querySelectorAll(q).forEach(b=>b.onclick=()=>fn(b));
  const again=async()=>{ clearApiReadCache(); _prDash=null; if(state.page==="payweek") await renderPayWeek(); };
  const tick=view.querySelector("[data-part-ahead]"); if(tick) tick.onchange=()=>{ _prAhead=tick.checked; prDrawPart(r,view); };
  on("[data-part-pay]",b=>withBtn(b,async()=>{ const x=d.people.find(q=>q.employeeId===b.dataset.partPay), amount=prPartAmount(r,x);
    if(!await confirmDialog("สั่งจ่าย",`จ่ายให้ <b>${esc(x.name)}</b> <b>${fmtBaht(amount)}</b> ใช่ไหม${x.notes.length?`<br><b class="part-bad">ยังมี ${esc(x.notes.join(" · "))}</b>`:""}`,{okText:"สั่งจ่าย "+fmtBaht(amount)})) return;
    try{ await api("admin_save_salary_transfer",{employeeId:x.employeeId,slot:due.cover,ahead,expectedAmount:amount},45000); toast("สั่งจ่าย "+x.name+" แล้ว","good"); }catch(err){ toast(err.message,"bad"); }
    await again(); }));
  // One click for everybody; the server checks each amount again, and stops there if one moved.
  on("[data-part-all]",b=>withBtn(b,async()=>{ const rows=canAll.map(x=>[x,prPartAmount(r,x)]), rest=d.people.filter(x=>!canAll.includes(x)&&(x.blocked||prPartAmount(r,x)>0));
    if(!await confirmDialog("สั่งจ่ายทุกคน",`${rows.map(([x,a])=>`${esc(x.name)} <b>${fmtBaht(a)}</b>`).join("<br>")}<br><br>รวม <b>${fmtBaht(rows.reduce((t,x)=>t+x[1],0))}</b>${rest.length?`<br><b class="part-bad">ยังไม่รวม ${esc(rest.map(x=>x.name).join(", "))} มีเรื่องต้องดูก่อน</b>`:""}`,{okText:"สั่งจ่าย "+fmtInt(rows.length)+" คน"})) return;
    let n=0; try{ for(const [x,amount] of rows){ await api("admin_save_salary_transfer",{employeeId:x.employeeId,slot:due.cover,ahead,expectedAmount:amount},45000); n++; } toast("สั่งจ่ายแล้ว "+fmtInt(n)+" คน","good"); }catch(err){ toast("สั่งจ่ายแล้ว "+fmtInt(n)+" คน หยุดที่ "+rows[n][0].name+" · "+err.message,"bad"); }
    await again(); }));
  if(due) void prFillAccounts(view);
  on("[data-part-undo]",b=>withBtn(b,async()=>{ if(!await confirmDialog("ยกเลิกการสั่งจ่าย",`ยกเลิกของ <b>${esc(b.dataset.who)}</b> ${fmtBaht(Number(b.dataset.amt))}?<br>ใช้เมื่อกดผิดหรือยังไม่ได้ให้เงินจริงเท่านั้น`,{danger:true,okText:"ยกเลิกรายการ"})) return;
    try{ await api("admin_delete_salary_transfer",{transferId:b.dataset.partUndo}); toast("ยกเลิกแล้ว","good"); }catch(err){ toast(err.message,"bad"); }
    await again(); }));
}
// The page for ordering weekly pay: what is owed after a slip, what is due this
// week, and one row per person per month with every order made.
let _pwVersion=0, _pwMonth="";
async function renderPayWeek(){
  const node=$("#page-payweek"), v=++_pwVersion; if(!node.querySelector(".pw-page")) skeleton(node);
  let w; try{ [w]=await Promise.all([prPartRound(),loadEmployees().catch(()=>null)]); }catch(err){ if(v===_pwVersion) node.innerHTML='<div class="notice amber">'+esc(err.message||"โหลดไม่สำเร็จ")+'</div>'; return; }
  if(v!==_pwVersion) return;
  const now=(w.d?.monthStart||todayISO()).slice(0,7), people=w.d?.people||[], ledger=[...(w.d?.ledger||[])], thai=m=>new Date(m+"-01T00:00:00Z").toLocaleDateString("th-TH",{month:"long",year:"numeric",timeZone:"UTC"});
  // The month in progress has no slip yet: its net is an estimate.
  for(const x of people){ let r=ledger.find(q=>q.employeeId===x.employeeId&&q.month===now); if(!r) ledger.push(r={employeeId:x.employeeId,name:x.name,month:now,payrollId:"",net:null,paid:x.paid,left:null,over:0,transfers:x.transfers}); r.guess=x.month.net; r.carryIn=x.carryIn; }
  const months=[...new Set([now,...ledger.map(x=>x.month)])].sort().reverse(); const month=months.includes(_pwMonth)?_pwMonth:now;
  const owed=w.owed, can=["owner","manager","finance"].includes(state.role);
  const paidList=x=>x.transfers.length?x.transfers.map(t=>`<span class="pw-pay">${t.slot==="before"?"จ่ายก่อนใช้ระบบ":fmtDate(t.paidOn)} <b>${fmtBaht(t.amount)}</b>${t.canUndo&&t.slot!=="before"?` <button type="button" class="pg-link" data-pw-undo="${esc(t.id)}" data-who="${esc(x.name)}" data-amt="${t.amount}">ยกเลิก</button>`:""}</span>`).join(""):'<span class="sub">ยังไม่ได้จ่าย</span>';
  const rows=ledger.filter(x=>x.month===month).sort((a,b)=>a.name.localeCompare(b.name,"th")), wait=x=>!x.payrollId;
  const rest=x=>wait(x)?(x.guess==null?'<span class="sub">รู้ยอดเมื่อออกสลิป</span>':`<span class="sub">ประมาณ</span> <b>${fmtBaht(Math.max(0,x.guess-(x.carryIn||0)-x.paid))}</b>`):x.left>0?`<b class="part-bad">${fmtBaht(x.left)}</b>`:`<b>${fmtBaht(0)}</b>`;
  const state1=x=>wait(x)?(x.month<now?'<span class="badge amber">ยังไม่ออกสลิป</span>':x.paid?'<span class="badge">กำลังทยอยจ่าย</span>':'<span class="sub">ยังไม่เริ่มจ่าย</span>'):x.left>0?'<span class="badge amber">ค้างจ่าย</span>':'<span class="badge good">จ่ายครบแล้ว</span>'+(x.over>0?`<span class="sub">จ่ายเกิน ${fmtBaht(x.over)} หักเดือนหน้า</span>`:"");
  node.innerHTML=`<div class="pw-page">${owed.length?`<section class="pw-owed"><div class="pg-say"><h2>ค้างจ่ายหลังออกสลิป รวม ${fmtBaht(owed.reduce((t,x)=>t+x.left,0))}</h2><p>ออกสลิปแล้ว แต่ยังจ่ายไม่ครบตามสลิป</p></div>
      <div class="table-wrap"><table class="pr-table part-table"><thead><tr><th>ชื่อ</th><th>คิดอย่างไร</th><th class="num">ค้างจ่าย</th><th></th></tr></thead><tbody>${owed.map((x,i)=>`<tr data-id="${esc(x.employeeId)}"><td><b>${esc(x.name)}</b><span class="sub">${esc(thai(x.month))}</span></td><td class="part-how"><small>สุทธิตามสลิป ${fmtBaht(x.net)}</small><small>จ่ายไปแล้ว − ${fmtBaht(x.paid)}</small>${x.carryIn?`<small>จ่ายเกินเดือนก่อน − ${fmtBaht(x.carryIn)}</small>`:""}</td><td class="num"><b>${fmtBaht(x.left)}</b></td><td class="part-act">${can?`<button type="button" class="btn sm" data-pw-settle="${i}">สั่งจ่าย</button>`:""}</td></tr>`).join("")}</tbody></table></div></section>`:""}
    <section class="pw-now"></section>
    <section class="pw-all"><div class="pw-head"><h2>ยอดของแต่ละคน</h2><label>เดือน <select data-pw-month>${months.map(m=>`<option value="${m}" ${m===month?"selected":""}>${esc(thai(m))}</option>`).join("")}</select></label>${can?'<button type="button" class="btn sub" data-pw-pick>เลือกคนที่จ่ายรายสัปดาห์</button>':""}</div>
      ${rows.length?`<div class="table-wrap"><table class="pr-table pw-table"><thead><tr><th>ชื่อ</th><th class="num">สุทธิทั้งเดือน</th><th>จ่ายไปแล้ว</th><th class="num">เหลือจ่าย</th><th>สถานะ</th></tr></thead><tbody>${rows.map(x=>`<tr><td><b>${esc(x.name)}</b><span class="sub">${esc(x.employeeId)}</span></td><td class="num" data-l="สุทธิทั้งเดือน">${wait(x)?(x.guess==null?"—":'<span class="sub">ประมาณ</span> '+fmtBaht(x.guess)):fmtBaht(x.net)}${x.carryIn?`<span class="sub">หักที่จ่ายเกินเดือนก่อน ${fmtBaht(x.carryIn)}</span>`:""}</td><td data-l="จ่ายไปแล้ว">${paidList(x)}${x.transfers.length>1?`<span class="pw-pay is-sum">รวม <b>${fmtBaht(x.paid)}</b></span>`:""}</td><td class="num" data-l="เหลือจ่าย">${rest(x)}</td><td>${state1(x)}</td></tr>`).join("")}</tbody></table></div>`:`<p class="pw-none">${months.length>1||people.length?"เดือนนี้ไม่มีรายการ":"ยังไม่มีใครรับเงินรายสัปดาห์ เลือกพนักงานรายเดือนที่ต้องการจ่ายทุกสัปดาห์ก่อน ส่วนรายวันกับผู้รับเหมาจ่ายตามสลิปหรือบิลในหน้ารอบจ่าย"}</p>`}</section></div>`;
  if(w.round) prDrawPart(w.round,node.querySelector(".pw-now"));
  const again=async()=>{ clearApiReadCache(); _prDash=null; if(state.page==="payweek") await renderPayWeek(); }, on=(q,fn)=>node.querySelectorAll(q).forEach(b=>b.onclick=()=>fn(b));
  node.querySelector("[data-pw-month]").onchange=e=>{ _pwMonth=e.target.value===now?"":e.target.value; void renderPayWeek(); };
  on("[data-pw-pick]",()=>void payWeekListDialog(()=>void again()));
  on("[data-pw-settle]",b=>withBtn(b,async()=>{ const x=owed[b.dataset.pwSettle];
    if(!await confirmDialog("สั่งจ่ายส่วนที่ค้าง",`จ่ายให้ <b>${esc(x.name)}</b> <b>${fmtBaht(x.left)}</b> ใช่ไหม<br>ส่วนที่เหลือของ${esc(thai(x.month))}`,{okText:"สั่งจ่าย "+fmtBaht(x.left)})) return;
    try{ await api("admin_save_salary_transfer",{employeeId:x.employeeId,month:x.month,expectedAmount:x.left},45000); toast("สั่งจ่าย "+x.name+" แล้ว","good"); }catch(err){ toast(err.message,"bad"); }
    await again(); }));
  on("[data-pw-undo]",b=>withBtn(b,async()=>{ if(!await confirmDialog("ยกเลิกการสั่งจ่าย",`ยกเลิกของ <b>${esc(b.dataset.who)}</b> ${fmtBaht(Number(b.dataset.amt))}?<br>ใช้เมื่อกดผิดหรือยังไม่ได้ให้เงินจริงเท่านั้น`,{danger:true,okText:"ยกเลิกรายการ"})) return;
    try{ await api("admin_delete_salary_transfer",{transferId:b.dataset.pwUndo}); toast("ยกเลิกแล้ว","good"); }catch(err){ toast(err.message,"bad"); }
    await again(); }));
  if(owed.length) void prFillAccounts(node.querySelector(".pw-owed"));
}
// First day shown in the last round's strip: the Monday after the Sunday before.
const nextDayAfter=(d,due)=>{ const a=prAdd(due.cover,-6); return a<d.monthStart?d.monthStart:a; };
function prGoTimesheet(r,id){ reviewPayrollRange(r.start,r.end,"rounds"); ownerState.emp=id; ownerState.pmSel=id; go("owner"); }
function prGoPayroll(r){
  if(r.group!=="all"){ _payGroup=r.group; try{ sessionStorage.setItem("ppp_pay_group",_payGroup); }catch(_){} }
  if(payWeekly()){ for(let o=0;o<=12;o++) if(weeklyPayRange(o).start===r.start) _payWeekOffset=o; _payWeekPicked=true; }
  syncPayrollPeriod({start:r.start,end:r.end,label:""},payWeekly()?"week":""); go("payroll");
}
// Everyone in the round: people with questions first, then unconfirmed, then done.
function prPeople(lines,open){
  const rank={ask:0,ready:1,ok:2}, ids=[...new Set([...lines.map(l=>l.employeeId),...open.filter(x=>x.id).map(x=>x.id)])];
  return ids.map(id=>{ const line=lines.find(l=>l.employeeId===id)||null, mine=open.filter(x=>x.id===id); const ask=mine.filter(x=>!x.look); return {id,line,open:ask,looks:mine.filter(x=>x.look),state:ask.length||!line?"ask":mine.length?"ready":line.reviewedAt?"ok":"ready"}; }).sort((a,b)=>rank[a.state]-rank[b.state]);
}
function prDrawCheck(r,view){
  const open=prOpen(r);
  // One person at a time (customer 2026-12-25): the list first, then everything
  // about one person, then the next one. "*" holds questions about the whole round.
  const staff=prPeople(r.pv.lines||[],open), whole=open.filter(x=>!x.id);
  if(_prWho==="*"?!whole.length:!staff.some(x=>x.id===_prWho)) _prWho="";
  const scope=_prWho==="*"?whole:open.filter(x=>x.id===_prWho&&_prWho&&!x.look);
  if(!scope.some(x=>!_prSkip.has(prId(x)))) _prSkip.clear();
  const cur=scope.find(x=>prId(x)===_prPick)||scope.find(x=>!_prSkip.has(prId(x)))||null, ci=open.indexOf(cur), ask=cur&&prAsk(cur);
  const done=(r.items||[]).filter(x=>x.ack), log=_prLog[prKey(r)]||[], lines=r.pv.lines||[], doc=prDoc(r);
  const canTime=["owner","manager"].includes(state.role), sheet=canTime&&allowedPages().includes("owner");
  const who=x=>x.id?"<b>"+esc(prName(x.id))+"</b>":"<b>ทั้งรอบ</b>", when=x=>x.date?prDay(x.date)+" · ":"";
  const acts=(x,i)=>{
    const open2=x.id&&sheet?`<button type="button" class="btn sub" data-pr-sheet="${i}">เปิดใบลงเวลา</button>`:"";
    if(x.fix==="pay") return (allowedPages().includes("payrules")?`<button type="button" class="btn" data-pr-payfix="${i}">แก้วันเริ่มค่าจ้าง</button>`:"")+open2;
    if(x.kind==="block") return open2+`<button type="button" class="btn sub" data-pr-full>เปิดแบบละเอียด</button><button type="button" class="btn sub" data-pr-again>ตรวจอีกครั้ง</button>`;
    if(x.kind==="clash") return open2+(state.role==="owner"&&x.worked?`<button type="button" class="btn" data-pr-clash="${i}">${x.worked>1?"มาทำงานทั้ง "+fmtInt(x.worked)+" วัน":"มาทำงาน"} ลบใบลา</button>`:'<span class="sub">ลาจริงให้ลบเวลาในใบลงเวลา · มาทำงานให้แก้ใบลา</span>');
    if(x.kind==="leave"&&x.came?.length&&canTime) return open2+`<button type="button" class="btn ${x.part?"sub":""}" data-pr-leave="${i}" data-give="0">${x.part?"ไม่อนุมัติทั้งใบ":"มาทำงาน ไม่อนุมัติลา"}</button>`;
    if(x.kind==="leave") return canTime?`<button type="button" class="btn sub" data-pr-leave="${i}" data-give="0">ไม่อนุมัติ</button><button type="button" class="btn" data-pr-leave="${i}" data-give="1">อนุมัติลา</button>`:'<span class="sub">ให้เจ้าของหรือผู้จัดการตัดสินใจ</span>';
    if(x.kind==="advance") return `<button type="button" class="btn sub" data-pr-advance>เปิดหน้าเบิกเงิน</button><button type="button" class="btn" data-pr-ack="${i}">${esc(x.yes)}</button>`;
    const k=String(x.key||"").split("|")[0], other=k==="apart"?`<button type="button" class="btn" data-pr-apart="${i}">ออก${doc}คนนี้</button>`:x.older?`<button type="button" class="btn" data-pr-older>ไปรอบเก่าก่อน</button>`:k==="wage"&&allowedPages().includes("payrules")?'<button type="button" class="btn sub" data-pr-wage>ไปแก้ค่าจ้าง</button>':k==="stray"?'<button type="button" class="btn sub" data-pr-full>เปิดแบบละเอียด</button>':k==="idle"&&sheet?'<button type="button" class="btn sub" data-pr-sheets>เปิดหน้าตรวจเวลา</button>':"", came=canTime&&(k==="gap"||k==="idle")?`<button type="button" class="btn sub" data-pr-came="${i}">มาทำงาน เติมเวลาให้</button>`:"";
    if(x.kind==="ack") return open2+other+came+`<button type="button" class="btn ${x.older||k==="apart"?"sub":""}" data-pr-ack="${i}">${esc(x.yes)}</button>`;
    if(!canTime) return '<span class="sub">ให้เจ้าของหรือผู้จัดการแก้</span>';
    const t=(f,cur,sug,label)=>cur&&!(x.curIn&&x.curOut)?"":`<label>${label} <input type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" data-pr-t="${f}" value="${esc(sug)}"></label>`;
    if(x.kind==="time") return t("in",x.curIn,x.sugIn,"เวลาเข้า")+t("out",x.curOut,x.sugOut,"เวลาออก")+`<button type="button" class="btn" data-pr-time="${i}">ใช้เวลานี้</button>`;
    if(x.kind==="ot") return `<button type="button" class="btn sub" data-pr-ot="${i}" data-give="0">ไม่อนุมัติ</button>`+(x.give>0?`<button type="button" class="btn" data-pr-ot="${i}" data-give="1">อนุมัติ ${fmtHours(x.give)}</button>`:"");
    return `<button type="button" class="btn sub" data-pr-ack="${i}">ไม่ให้ OT</button><button type="button" class="btn sub" data-pr-over="${i}">ให้ OT ${fmtHours(x.give)}</button>`;
  };
  const early=r.state==="early", closeFrom=prAdd(r.end,1);
  const net=lines.reduce((t,l)=>t+prPay(l),0), netAll=lines.reduce((t,l)=>t+Number(l.netPay||0),0);
  const line=cur?.id?lines.find(l=>l.employeeId===cur.id):null, answered=done.length+log.length;
  // Same-kind answers in one go: only "no OT", or OT the clock fully supports.
  const same=!cur||!canTime?[]:cur.kind==="over"?open.filter(x=>x.kind==="over"):ask.pick==="yes"?open.filter(x=>x.kind==="ot"&&prAsk(x).pick==="yes"):[];
  const wasNet=Object.values(r.prev||{}).reduce((t,l)=>t+Number(l.netPay||0),0), diffNet=Math.round((netAll-wasNet)*100)/100;
  const answers=answered?`<details class="pr-done"><summary>ตอบแล้ว ${fmtInt(answered)} เรื่อง</summary>${log.map(t=>`<div class="pr-item"><p>${esc(t)}</p></div>`).join("")}${done.map((x,i)=>`<div class="pr-item"><div>${who(x)}<p>${when(x)}${esc(x.text)} · <b>${esc(x.ack)}</b></p></div><div class="pr-acts"><button type="button" class="btn sub sm" data-pr-undo="${i}">เปลี่ยนคำตอบ</button></div></div>`).join("")}</details>`:"";
  const people=openNow=>`<details class="pr-done pg-people" ${openNow?"open":""}><summary>ยอดแต่ละคน ${fmtInt(lines.length)} คน</summary>${prTable(lines,canTime||state.role==="finance",r.prev)}</details>`;
  const foot=`<div class="pg-foot">${r.state==="check"&&r.canHide&&state.role==="owner"?'<button type="button" class="pg-link" data-pr-out>ไม่ต้องทำรอบนี้</button>':""}<button type="button" class="pg-link" data-pr-full>เปิดแบบละเอียด</button></div>`;
  const mine=staff.find(x=>x.id===_prWho), mineLine=mine?.line, next=staff.find(x=>x.id!==_prWho&&x.state!=="ok"), okN=staff.filter(x=>x.state==="ok").length;
  const canOk=r.state==="check"&&["owner","manager","finance"].includes(state.role);
  // Who was opened before this person, so one press goes back to them.
  if(!_prWho) _prTrail=[]; else if(_prTrail[_prTrail.length-1]!==_prWho) _prTrail.push(_prWho);
  const before=_prTrail[_prTrail.length-2], canBack=before==="*"?whole.length>0:staff.some(x=>x.id===before);
  const nav=`<div class="pp-nav"><div class="pp-back"><button type="button" class="btn sub" data-pr-who="">← กลับไปรายชื่อ</button>${canBack?`<button type="button" class="btn sub" data-pr-before>← คนก่อนหน้า · ${before==="*"?"เรื่องของทั้งรอบ":esc(prName(before))}</button>`:""}</div>${mine?`<span>${canOk?"เสร็จแล้ว "+fmtInt(okN)+" จาก "+fmtInt(staff.length)+" คน":""}</span>`:""}</div>`;
  const rows=`<section class="pp-list" aria-label="เลือกคนที่จะทำ">${whole.length?`<button type="button" class="pp-row is-ask" data-pr-who="*"><b>เรื่องของทั้งรอบ</b><span>เหลือ ${fmtInt(whole.length)} เรื่อง · ${esc(prAsk(whole[0]).q)}</span><i>ตอบ ›</i></button>`:""}${staff.map(x=>`<button type="button" class="pp-row is-${x.state}" data-pr-who="${esc(x.id)}"><b>${esc(prName(x.id))}</b><span>${x.state==="ask"?"เหลือ "+fmtInt(x.open.length)+" เรื่อง · "+esc(prAsk(x.open[0]).q):x.state==="ok"?"✓ ยืนยันยอดแล้ว":x.looks.length?"รอดูยอด · "+esc(x.looks.map(q=>q.look).join(" · ")):canOk?"รอดูยอด":"ไม่มีเรื่องค้าง"}</span><em>${x.line?fmtBaht(prPay(x.line)):"—"}</em><i>${x.state==="ask"?"ตอบ":"ดู"} ›</i></button>`).join("")}</section>`;
  const first=whole.length?"*":(staff.find(x=>x.state==="ask")||(canOk?staff.find(x=>x.state==="ready"):null))?.id||"";
  const start=first?`<button type="button" class="btn ${open.length?"pg-go":"sub"}" data-pr-who="${esc(first)}">${open.length?"เริ่มเลย · ":"ดูทีละคน · "}${first==="*"?"เรื่องของทั้งรอบ":esc(prName(first))}</button>`:"";
  const myRule=mine&&r.group!=="outsource"?payWeekStaff(r.rules||[]).find(x=>x.employeeId===mine.id):null, canWeek=["owner","manager","finance"].includes(state.role);
  const paidWeekly=lines.filter(l=>l.prepaid), weekly=canWeek&&!_prWho&&(paidWeekly.length||r.group==="monthly")?`<div class="pw-tip"><span>${paidWeekly.length?`<b>${esc(paidWeekly.map(l=>prName(l.employeeId)).join(", "))} จ่ายเป็นรายสัปดาห์</b> ยอดที่นี่เป็นยอดเต็มเดือน ส่วนที่ต้องจ่ายจริงดูที่หน้าสั่งจ่ายรายสัปดาห์`:"<b>รายเดือนจ่ายทุกสัปดาห์ได้</b> สลิปออกใบเดียวตอนสิ้นเดือน"}</span><button type="button" class="btn sub" data-pr-weekly>เปิดหน้าสั่งจ่าย</button></div>`:"";
  const tools=mine?`<div class="pg-more">${mineLine&&canOk?'<button type="button" class="pg-link" data-pr-item>เพิ่มหรือหักเงิน</button>':""}${myRule&&canWeek?`<button type="button" class="pg-link" data-pr-myweek>${myRule.payWeeklyFrom?"จ่ายทุกสัปดาห์อยู่ · เปลี่ยน":"จ่ายคนนี้ทุกสัปดาห์"}</button>`:""}${sheet?'<button type="button" class="pg-link" data-pr-mysheet>ดูใบลงเวลา</button>':""}${canTime?'<button type="button" class="pg-link" data-pr-mytime>ลงเวลาให้ครบทั้งรอบ</button>':""}</div>`:"";
  const head=_prWho==="*"?`<div class="pg-say"><h2>เรื่องของทั้งรอบ</h2><p>เหลือ ${fmtInt(whole.length)} เรื่อง</p></div>`:mine?`<div class="pg-say"><h2>${esc(prName(mine.id))}</h2><p>${mineLine?esc(prBrief(mineLine)):"ยังไม่มียอดในรอบนี้"}</p></div>`:"";
  const main=cur?`${nav}${head}
    <article class="pr-item pg-ask" data-i="${ci}">${cur.date?`<p class="pg-who"><b>${prDay(cur.date)}</b></p>`:""}
      <h3 tabindex="-1">${esc(ask.q)}</h3><p class="pg-fact">${esc(cur.text)}</p>${ask.tip?`<p class="pg-tip">${esc(ask.tip)}</p>`:""}
      ${line&&cur.kind==="ack"?`<details class="pg-calc"><summary>ดูวิธีคิดยอด ${fmtBaht(line.netPay||0)}</summary><p>${esc(prNote(line))}</p></details>`:""}
      <div class="pr-acts">${acts(cur,ci)}</div>
      ${same.length>1||scope.length>1?`<div class="pg-more">${same.length>1?`<button type="button" class="pg-link" data-pr-same>${cur.kind==="over"?"ไม่ให้ OT":"อนุมัติ OT ตามเวลาจริง"}ทั้ง ${fmtInt(same.length)} เรื่องแบบนี้</button>`:""}${scope.length>1?'<button type="button" class="pg-link" data-pr-later>ข้ามไปก่อน</button>':""}</div>`:""}</article>
    ${scope.length>1?`<section class="pg-next"><h3>เรื่องที่เหลือ${mine?"ของคนนี้":""}</h3>${open.map((x,i)=>x===cur||!scope.includes(x)?"":`<button type="button" data-pr-pick="${i}"><b>${x.id?esc(prName(x.id)):"ทั้งรอบ"}</b><span>${esc(prAsk(x).q)}</span><em>${x.date?prDay(x.date):""}</em></button>`).join("")}</section>`:""}
    ${tools}`
   :mine?`${nav}${head}<div class="pg-box">${mine.looks.length||mineLine&&prCompare(mineLine,r.prev?.[mine.id])?`<div class="pp-looks">${mine.looks.map(x=>`<p><b>ดูตรงนี้ก่อน</b> ${esc(x.text)}</p>`).join("")}${mine.looks.some(x=>String(x.key).startsWith("wage"))&&allowedPages().includes("payrules")?'<button type="button" class="pg-link" data-pr-wage>ไปแก้ค่าจ้าง</button>':""}${mine.looks.some(x=>String(x.key).startsWith("diff"))||!prCompare(mineLine,r.prev?.[mine.id])?"":`<small>${(c=>c.diff?"รอบก่อน "+fmtBaht(c.was)+" · "+esc(c.text)+(c.why?" เพราะ "+esc(c.why):""):"เท่ากับรอบก่อน")(prCompare(mineLine,r.prev?.[mine.id]))}</small>`}</div>`:""}${mineLine?prTotals([mineLine]):""}${mineLine&&canOk?(mine.state==="ok"?`<p class="pp-ok">✓ ยืนยันยอดแล้ว</p><div class="pr-acts pp-acts">${next?`<button type="button" class="btn" data-pr-who="${esc(next.id)}">คนต่อไป · ${esc(prName(next.id))}</button>`:'<button type="button" class="btn" data-pr-who="">กลับไปดูทุกคน</button>'}<button type="button" class="pg-link" data-pr-unok>ยกเลิกการยืนยัน</button></div>`:`<button type="button" class="btn pg-go" data-pr-ok>ยอดถูกต้อง${next||whole.length?" · คนต่อไป":" · เสร็จครบทุกคน"}</button>`):""}${tools}</div>`
   :open.length?`<div class="pg-say"><h2>${esc(PR_GROUP[r.group])} ${fmtInt(staff.length)} คน ${okN<staff.length?canOk?"เหลือทำอีก "+fmtInt(staff.length-okN)+" คน":"มี "+fmtInt(open.length)+" เรื่องให้ตอบ":"เหลือเรื่องของทั้งรอบ"}</h2><p>กดปุ่มเดียว ระบบพาทำทีละคนจนครบ หรือกดชื่อคนที่อยากทำก่อนก็ได้</p></div>
    <div class="pg-bar" role="progressbar" aria-label="ทำเสร็จแล้ว" aria-valuemin="0" aria-valuemax="${staff.length||1}" aria-valuenow="${okN}"><i style="width:${Math.round(okN/(staff.length||1)*100)}%"></i></div>
    <div class="pp-start">${start}</div>${rows}${answers}${people(false)}`
   :!lines.length?`<div class="pg-say"><h2>รอบนี้ยังไม่มีใครมียอดจ่าย</h2><p>ถ้ามีคนมาทำงาน ให้ตรวจเวลาเข้า–ออกก่อน</p></div>${answers}`
   :early?`<div class="pg-say"><h2>ตอนนี้ไม่มีอะไรต้องทำ</h2><p>รอบนี้ยังไม่จบ ออก${doc}ได้ตั้งแต่ ${prDay(closeFrom)}</p></div><div class="pg-box"><p class="pg-cap">${r.group==="monthly"?`ยอดประมาณการ ${fmtInt(lines.length)} คน · เงินเดือนคิดเต็มเดือนไว้แล้ว ยังไม่ใช่ยอดจริง`:`ยอดถึงวันนี้ ${fmtInt(lines.length)} คน`}</p>${prTotals(lines)}</div>${rows}${answers}${people(false)}`
   :`<div class="pg-say"><h2>ไม่มีเรื่องค้างแล้ว พร้อมออก${doc}</h2><p>${okN===staff.length?"ยืนยันยอดครบทุกคนแล้ว":`ยืนยันยอดแล้ว ${fmtInt(okN)} จาก ${fmtInt(staff.length)} คน · จะดูทีละคนก่อน หรือออก${doc}ทุกคนเลยก็ได้`}</p></div>${start?`<div class="pp-start">${start}</div>`:""}
    <div class="pg-box">${prTotals(lines)}${wasNet?`<p class="pg-cap">รอบก่อน ${fmtInt(Object.keys(r.prev).length)} คน ${fmtBaht(wasNet)}${net!==netAll?" · เทียบยอดสุทธิทั้งเดือน":""} · รอบนี้ ${fmtInt(lines.length)} คน ${diffNet?(diffNet>0?"มากกว่า ":"น้อยกว่า ")+fmtBaht(Math.abs(diffNet)):"เท่าเดิม"}</p>`:""}
      <button type="button" class="btn pg-go" data-pr-close>${okN===staff.length?`ออก${doc} ${fmtInt(lines.length)} ใบ`:`ยอดถูกต้องทุกคน ออก${doc} ${fmtInt(lines.length)} ใบ`}</button><p class="pg-cap">ระบบจะเปิดหน้าพิมพ์${doc}ให้ · ถ้าผิด ${state.role==="owner"?"กด":"ให้เจ้าของร้านกด"} “แก้แล้วออกใหม่” ได้</p></div>
    ${rows}${people(false)}${answers}`;
  view.innerHTML=prSteps(open.length||early?1:2)+main+weekly+foot;
  if(_prFocus){ _prFocus=false; view.querySelector(".pg-ask h3")?.focus({preventScroll:true}); }
  const on=(sel,fn)=>view.querySelectorAll(sel).forEach(b=>b.onclick=()=>fn(b));
  const say=(x,t)=>{ (_prLog[prKey(r)]=_prLog[prKey(r)]||[]).push(prName(x.id)+" · "+prDay(x.date)+" · "+t); };
  // One write per item: lock that row only, then refresh this round.
  const act=(b,fn)=>withBtn(b,async()=>{ const row=b.closest(".pr-item"); row.querySelectorAll("button,input").forEach(e=>e.disabled=true);
    try{ await fn(row); _prPick=""; _prFocus=true; await prReload(); }catch(err){ toast(err.message||"บันทึกไม่สำเร็จ","bad"); row.querySelectorAll("button,input").forEach(e=>e.disabled=false); clearApiReadCache(); } });
  on("[data-pr-full]",()=>{ _prFrom=true; prGoPayroll(r); });
  // The browser's own Back button leaves the person first, then the page.
  if(!_prWho&&history.state?.prPerson&&state.page==="rounds") history.back();
  const show=id=>{ if(!id&&history.state?.prPerson) return history.back();
    if(id&&!_prWho) try{ history.pushState({prPerson:true},"","#rounds"); }catch(_){}
    _prWho=id; _prPick=""; _prSkip.clear(); prDrawCheck(r,view); view.scrollIntoView({block:"start"}); view.querySelector(".pp-nav button,.pp-row")?.focus({preventScroll:true}); };
  on("[data-pr-who]",b=>show(b.dataset.prWho)); on("[data-pr-before]",()=>{ _prTrail.pop(); show(before); });
  const redo=()=>{ if(state.page==="rounds") void renderRounds(); };
  on("[data-pr-weekly]",()=>go("payweek")); on("[data-pr-myweek]",()=>payWeekDialog(myRule,redo));
  on("[data-pr-item]",()=>addRunItemDialog({start:r.start,end:r.end},mine.id,mineLine.adjustmentItems||[],()=>prReload()));
  on("[data-pr-mysheet]",()=>prGoTimesheet(r,mine.id));
  on("[data-pr-mytime]",()=>fillTimeDialog({start:r.start,end:r.end,ids:[mine.id],done:()=>prReload()}));
  on("[data-pr-came]",b=>{ const x=open[b.dataset.prCame]; fillTimeDialog({start:r.start,end:r.end,ids:x.ids||[x.id],done:()=>prReload()}); });
  // Same server check as closing the round: it refuses if the amount moved.
  const mark=(b,undo)=>withBtn(b,async()=>{ try{ await api("admin_review_sheet",{employeeId:mine.id,startDate:r.start,endDate:r.end,token:mineLine.reviewToken,undo},30000);
      // The points shown above the total are answered by the same press.
      (undo?(r.items||[]).filter(x=>x.look&&x.id===mine.id):mine.looks).forEach(x=>{ x.ack=undo?"":x.yes; prAck(x.key,x.ack); });
      clearApiReadCache(); mineLine.reviewedAt=undo?null:new Date().toISOString(); if(state.page==="rounds"&&view.isConnected) show(undo?mine.id:next?.id||(whole.length?"*":"")); }
    catch(err){ toast(err.message,"bad"); await prReload(); } });
  on("[data-pr-ok]",b=>mark(b,false)); on("[data-pr-unok]",b=>mark(b,true));
  on("[data-pr-out]",async()=>{ if(!await confirmDialog("ไม่ต้องทำรอบนี้",`ซ่อนรอบ <b>${esc(PR_GROUP[r.group])} ${fmtDate(r.start)} – ${fmtDate(r.end)}</b> ใช่ไหม?<br><span class="sub">ใช้กับรอบเก่าที่ร้านจัดการเองแล้ว · จะไม่มีสลิปของรอบนี้ · ซ่อนเฉพาะเครื่องนี้ นำกลับมาได้ที่ท้ายหน้า</span>`,{okText:"ใช่ ซ่อนรอบนี้"})) return; prSetOutside(r,true); _prSel=""; void renderRounds(); });
  on("[data-pr-sheet]",b=>prGoTimesheet(r,open[b.dataset.prSheet].id));
  on("[data-pr-ack]",b=>{ const x=open[b.dataset.prAck]; prAck(x.key,x.kind==="over"?"ไม่ให้ OT":x.yes); x.ack=x.kind==="over"?"ไม่ให้ OT":x.yes; _prPick=""; _prFocus=true; prDrawCheck(r,view); });
  on("[data-pr-undo]",b=>{ const x=done[b.dataset.prUndo]; if(x.look){ prAck(x.key,""); x.ack=""; return show(x.id); } prAck(x.key,""); x.ack=""; _prWho=x.id||"*"; _prPick=prId(x); _prFocus=true; prDrawCheck(r,view); });
  on("[data-pr-pick]",b=>{ _prPick=prId(open[b.dataset.prPick]); _prFocus=true; prDrawCheck(r,view); view.scrollIntoView({block:"nearest"}); });
  on("[data-pr-later]",()=>{ _prSkip.add(prId(cur)); _prPick=""; _prFocus=true; prDrawCheck(r,view); });
  on("[data-pr-payfix]",async b=>{ const x=open[b.dataset.prPayfix], rule=(r.rules||[]).find(y=>y.employeeId===x.id); if(!rule) return toast("ไม่พบค่าจ้างของคนนี้","bad");
    const m={e:{id:x.id,name:prName(x.id)},rule,pl:{},cells:x.dates.map(iso=>({iso,noPay:true,d:{}}))};
    if(payFixable(m)){ if(await startPayEarlier(m)) await prReload(); return; }
    payRuleDialog(rule); if($("#rEff")) $("#rEff").value=x.dates[0].slice(0,8)+"01"; modalCloseHook=()=>{ if(state.page==="rounds") void prReload(); }; });
  on("[data-pr-again]",b=>withBtn(b,()=>prReload()));
  on("[data-pr-apart]",b=>{ const x=open[b.dataset.prApart]; void personSlipDialog(x.id,{start:r.start,end:r.end},{from:x.span.start}); });
  on("[data-pr-older]",()=>{ _prSel=cur.older; _prWho=""; prCards(); void prShow(++_prVersion); });
  on("[data-pr-wage]",()=>{ _prFrom=true; go("payrules"); });
  on("[data-pr-sheets]",()=>{ reviewPayrollRange(r.start,r.end,"rounds"); go("owner"); });
  on("[data-pr-same]",async b=>{ const over=cur.kind==="over";
    if(!await confirmDialog(over?"ไม่ให้ OT ทั้งหมดนี้":"อนุมัติ OT ทั้งหมดนี้",same.map(x=>`${esc(prName(x.id))} · ${prDay(x.date)} · ${fmtHours(x.give)}`).join("<br>"),{okText:(over?"ไม่ให้ OT ":"อนุมัติ ")+fmtInt(same.length)+" เรื่อง"})) return;
    if(over){ same.forEach(x=>{ prAck(x.key,"ไม่ให้ OT"); x.ack="ไม่ให้ OT"; }); _prPick=""; return prDrawCheck(r,view); }
    await act(b,async()=>{ for(const x of same) await giveOt(x); }); });
  on("[data-pr-time]",b=>act(b,async row=>{ const x=open[b.dataset.prTime], val=f=>row.querySelector(`[data-pr-t="${f}"]`)?.value.trim();
    const nIn=val("in")??x.curIn, nOut=val("out")??x.curOut, ok=t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
    if(!ok(nIn)||!ok(nOut)) throw Error("ใส่เวลาแบบ 08:30"); if(pmHM(nOut)<=pmHM(nIn)) throw Error("เวลาออกต้องหลังเวลาเข้า");
    // The server refuses out <= in at every step, so when neither order works
    // the wrong check-out is cleared first (a stop midway leaves "ไม่มีเวลาออก").
    let jobs=[["check_in",x.curIn,nIn],["check_out",x.curOut,nOut]].filter(j=>j[1]!==j[2]);
    if(!jobs.length) throw Error("เวลายังเหมือนเดิม");
    if(jobs.length===2&&x.curIn&&x.curOut&&pmHM(nIn)>=pmHM(x.curOut)) jobs=pmHM(nOut)>pmHM(x.curIn)?jobs.reverse():[["check_out",x.curOut,""],jobs[0],["check_out","",nOut]];
    for(const [eventType,expectedTime,time] of jobs) await api("admin_set_attendance_time",{employeeId:x.id,date:x.date,eventType,expectedTime,time,reason:"แก้จากหน้ารอบจ่าย"});
    say(x,"ใช้เวลา "+nIn+"–"+nOut); }));
  const giveOt=async x=>{ if(x.give!==x.asked) await api("admin_update_time_request",{requestId:x.req.requestId,workDate:x.date,minutes:x.give,reason:x.req.reason||"OT"});
    await approve(x.req.requestId,"approved","อนุมัติจากหน้ารอบจ่าย"); say(x,"อนุมัติ OT "+fmtHours(x.give)); };
  const approve=(requestId,decision,note)=>api("admin_review_time_request",{requestId,decision,reviewer:state.reviewer||"Admin",reviewerNote:note});
  on("[data-pr-ot]",b=>act(b,async()=>{ const x=open[b.dataset.prOt];
    if(b.dataset.give==="0"){ await approve(x.req.requestId,"rejected","ไม่อนุมัติจากหน้ารอบจ่าย"); return say(x,"ไม่อนุมัติ OT"); }
    await giveOt(x); }));
  on("[data-pr-leave]",b=>act(b,async()=>{ const x=open[b.dataset.prLeave], yes=b.dataset.give==="1";
    await api("admin_review_leave",{requestId:x.req.requestId,decision:yes?"approved":"rejected",reviewer:state.reviewer||"Admin",note:""}); say({...x,date:x.req.startDate},(yes?"อนุมัติ":"ไม่อนุมัติ")+(x.req.leaveType||"ลา")); }));
  on("[data-pr-clash]",b=>act(b,async()=>{ const x=open[b.dataset.prClash];
    await api("admin_delete_leave_request",{requestId:x.req.requestId}); say(x,"มาทำงานจริง · ลบใบ"+x.req.leaveType); }));
  on("[data-pr-advance]",()=>{ _prFrom=true; go("advances"); });
  on("[data-pr-over]",b=>act(b,async()=>{ const x=open[b.dataset.prOver];
    await api("admin_add_overtime",{employeeId:x.id,workDate:x.date,requestedMinutes:x.give,reason:"เกินกะ · ให้จากหน้ารอบจ่าย",reviewer:state.reviewer||"Admin"});
    const q=(await pendingOtFor(x.id,x.date,x.date))[0]; if(q) await approve(q.requestId,"approved","อนุมัติจากหน้ารอบจ่าย"); say(x,"ให้ OT "+fmtHours(x.give)); }));
  on("[data-pr-skip]",b=>withBtn(b,async()=>{ try{ const skip=b.dataset.skip==="1";
    await api("admin_set_advance_skip",{startDate:r.start,endDate:r.end,employeeId:b.dataset.prSkip,skip,reason:skip?"เลื่อนหักจากหน้ารอบจ่าย":""}); await prReload(); }catch(err){ toast(err.message,"bad"); } }));
  on("[data-pr-close]",b=>prClose(r,b));
}
function prTable(lines,adv,prev=null,one=false){
  const cmp=l=>{ const c=prev&&prCompare(l,prev[l.employeeId]); return !prev||!Object.keys(prev).length?"":!c?'<span class="sub">ไม่มีในรอบก่อน</span>':c.diff?`<span class="sub">รอบก่อน ${fmtBaht(c.was)} · ${esc(c.text)}</span>`:'<span class="sub">เท่ารอบก่อน</span>'; };
  return `<div class="table-wrap"><table class="pr-table"><thead><tr><th>ชื่อ</th><th>เวลาและรายการหัก</th><th class="num">สุทธิ</th></tr></thead><tbody>${lines.map(l=>`<tr data-id="${esc(l.employeeId)}"><td><b>${esc(prName(l.employeeId))}</b><span class="sub">${esc(l.employeeId)}${one?` · <button type="button" class="pg-link" data-pr-one="${esc(l.employeeId)}">พิมพ์ใบนี้</button>`:""}</span></td><td>${esc(prNote(l))}${adv&&(Number(l.advanceDeduction||0)>0||l.advanceSkipped)?` <button type="button" class="btn sub sm" data-pr-skip="${esc(l.employeeId)}" data-skip="${l.advanceSkipped?0:1}">${l.advanceSkipped?"หักงวดนี้":"เลื่อนหัก"}</button>`:""}</td><td class="num"><b>${fmtBaht(prPay(l))}</b>${cmp(l)}</td></tr>`).join("")}</tbody></table></div>`;
}
// Pay accounts: owner, manager and finance only. null = not available (older server).
const PAY_BANKS=["พร้อมเพย์","กสิกรไทย","ไทยพาณิชย์","กรุงเทพ","กรุงไทย","กรุงศรีอยุธยา","ทหารไทยธนชาต","ออมสิน","ธ.ก.ส.","ยูโอบี","ซีไอเอ็มบี ไทย","แลนด์ แอนด์ เฮ้าส์","เกียรตินาคินภัทร","ทิสโก้","อาคารสงเคราะห์","อิสลามแห่งประเทศไทย"];
const canPayAccounts=()=>["owner","manager"].includes(state.role);
async function payAccounts(){ if(!["owner","manager","finance"].includes(state.role)) return null; try{ return (await api("admin_pay_accounts")).accounts||{}; }catch(_){ return null; } }
const payAccountText=a=>{ const n=String(a.accountNo||""); return n.length===10?(a.bank==="พร้อมเพย์"?n.replace(/^(\d{3})(\d{3})(\d{4})$/,"$1-$2-$3"):n.replace(/^(\d{3})(\d)(\d{5})(\d)$/,"$1-$2-$3-$4")):n; };
function payAccountError(bank,no){ if(!no) return ""; if(!bank) return "เลือกธนาคาร"; return bank==="พร้อมเพย์"?(/^(0\d{9}|\d{13})$/.test(no)?"":"พร้อมเพย์ต้องเป็นเบอร์โทร 10 หลัก หรือเลขบัตรประชาชน 13 หลัก"):(/^\d{10,15}$/.test(no)?"":"เลขบัญชีต้องเป็นตัวเลข 10–15 หลัก"); }
const payAccountFields=(pre,a={})=>[field("โอนเงินเข้า",`<select id="${pre}Bank"><option value="">เลือกธนาคาร</option>${PAY_BANKS.map(b=>`<option ${a.bank===b?"selected":""}>${esc(b)}</option>`).join("")}</select>`),field("เลขบัญชี / พร้อมเพย์",`<input id="${pre}AccNo" type="text" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(a.accountNo||"")}">`,"เห็นเฉพาะเจ้าของร้าน ผู้จัดการ และฝ่ายการเงิน")];
const payAccountRead=pre=>({bank:$("#"+pre+"Bank").value,accountNo:$("#"+pre+"AccNo").value.replace(/[\s-]/g,"")});
function payAccountDialog(id,name,a,done){
  const body=el(`<div><p class="ob-who"><b>${esc(name)}</b> · ${esc(id)}</p></div>`), g=el('<div class="grid2"></div>'); g.append(...payAccountFields("pa",a||{})); body.append(g);
  const cancel=el('<button class="btn sub">ยกเลิก</button>'), save=el('<button class="btn">บันทึกเลขบัญชี</button>'); cancel.onclick=closeModal;
  save.onclick=()=>withBtn(save,async()=>{ const v=payAccountRead("pa"), bad=(!v.accountNo&&!a?"กรอกเลขบัญชี":"")||payAccountError(v.bank,v.accountNo);
    if(bad) return fieldBad(/ธนาคาร$/.test(bad)?"#paBank":"#paAccNo",bad);
    try{ const d=await api("admin_save_pay_account",{employeeId:id,...v}); closeModal(); toast(d.message||"บันทึกแล้ว","good"); done?.(); }catch(err){ toast(err.message,"bad"); } });
  openModal("เลขบัญชีสำหรับโอนเงิน",body,[cancel,save]);
}
// Fill the account under each name on a transfer list. Copying puts only the digits.
async function prFillAccounts(view){
  const acc=await payAccounts(); if(!acc||!view.isConnected) return;
  view.querySelectorAll("tr[data-id],.pay-card[data-id]").forEach(tr=>{ const id=tr.dataset.id, a=acc[id], cell=tr.querySelector("[data-acc]")||tr.querySelector("b")?.closest("td"); if(!cell) return;
    cell.querySelector(".pr-acc")?.remove();
    const box=el(a?`<span class="pr-acc"><button type="button" class="pr-copy" title="คัดลอกเลขบัญชี" aria-label="คัดลอกเลขบัญชีของ ${esc(prName(id))}">${esc(a.bank)} <b>${esc(payAccountText(a))}</b> <em>คัดลอก</em></button></span>`:`<span class="pr-acc is-none">ยังไม่มีเลขบัญชี</span>`);
    if(a) box.querySelector(".pr-copy").onclick=async e=>{ const em=e.currentTarget.querySelector("em"); try{ await navigator.clipboard.writeText(a.accountNo); em.textContent="คัดลอกแล้ว ✓"; setTimeout(()=>em.textContent="คัดลอก",2000); }catch(_){ toast("คัดลอกไม่ได้ ให้กดค้างที่ตัวเลขแล้วคัดลอกเอง","bad"); } };
    if(canPayAccounts()){ const ed=el(`<button type="button" class="pg-link">${a?"แก้":"เพิ่มเลขบัญชี"}</button>`); ed.onclick=()=>payAccountDialog(id,prName(id),a,()=>void prFillAccounts(view)); box.append(ed); }
    cell.append(box); });
}
// The print window opens on the click itself. If the browser blocks it we stop
// here, before anything is locked.
function openIssueWindow(){
  const w=window.open("","_blank");
  if(!w){ toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างพิมพ์ · อนุญาตให้เว็บนี้เปิดหน้าต่างใหม่ (pop-up) แล้วกดอีกครั้ง (ยังไม่ได้ออกเอกสาร)","bad"); return null; }
  try{ w.document.write('<p style="font:16px sans-serif;padding:24px">กำลังออกเอกสาร…</p>'); }catch(_){}
  return w;
}
let _prClosing=false;
async function prClose(r,btn){
  if(_prClosing) return; const win=openIssueWindow(); if(!win) return;
  _prClosing=true; let payrollId="";
  await withBtn(btn,async()=>{
    try{
      // Confirm exactly the totals on screen; the server refuses any that moved.
      const todo=(r.pv.lines||[]).filter(l=>!l.reviewedAt); let next=0; const bad=[];
      await Promise.all(Array.from({length:Math.min(5,todo.length)},async()=>{ while(next<todo.length){ const l=todo[next++];
        try{ await api("admin_review_sheet",{employeeId:l.employeeId,startDate:r.start,endDate:r.end,token:l.reviewToken,undo:false},30000); }catch(err){ bad.push(prName(l.employeeId)+": "+err.message); } } }));
      if(bad.length) throw Error(bad.join(" · "));
      payrollId=(await api("admin_lock_payroll",{startDate:r.start,endDate:r.end,lockedBy:state.reviewer||"Admin",...prArg(r.group)},45000)).payrollId;
      clearApiReadCache();
      const data=await api("admin_get_payroll",{payrollId});
      await issueAllPayslips({...data,payrollId},win);
    }catch(err){ try{ win.close(); }catch(_){} const moved=/ยอดเปลี่ยน/.test(err.message||"")?[...String(err.message).matchAll(/[A-Z]+-\d+/g)].map(x=>x[0]):[];
      if(!payrollId&&moved.length){ if(moved.length===1) _prWho=moved[0]; toast("ยังไม่ได้ออกเอกสาร · เวลาหรือยอดของ "+moved.map(prName).join(", ")+" เปลี่ยนหลังยืนยัน ดูอีกครั้งก่อน","bad"); }
      else toast((payrollId?"ออกเอกสารไม่ครบ · ":"ยังไม่ได้ออกเอกสาร · ")+(err.message||""),"bad"); }
  });
  _prClosing=false; clearApiReadCache(); _prDash=null; if(state.page==="rounds") await renderRounds();
}
function prDrawIssued(r,view){
  const d=r.data, doc=prDoc(r), lines=d.lines||[], byWeek=lines.filter(l=>l.prepaid), left=prSlipsLeft(d), net=lines.reduce((t,l)=>t+prPay(l),0), nextUp=_prRounds.find(x=>!x.done&&x!==r&&x.state!=="early");
  view.innerHTML=`<div class="pp-nav"><div class="pp-back">${state.role==="owner"&&d.paymentStatus!=="paid"?`<button type="button" class="btn sub" data-pr-unlock>← แก้แล้วออกใหม่</button>`:""}</div></div>`
    +(left.length
    ?`<div class="pg-say"><h2>ยังออก${doc}ไม่ครบ</h2><p>เหลือ ${fmtInt(left.length)} ใบ กดปุ่มนี้เพื่อออกให้ครบ</p></div><div class="pg-box"><button type="button" class="btn pg-go" data-pr-print>ออก${doc}ที่เหลือ ${fmtInt(left.length)} ใบ</button></div>`
    :`<div class="pg-say"><h2>✓ ออก${doc}ครบ ${fmtInt(lines.length)} คน รวม ${fmtBaht(net)}</h2><p>${esc(PR_GROUP[r.group])} ${fmtDate(r.start)} – ${fmtDate(r.end)} · โอนตามรายชื่อนี้ในแอปธนาคาร ระบบไม่ได้โอนเงินให้</p></div>
      ${byWeek.length?`<div class="notice amber"><span><b>ยกเว้น ${esc(byWeek.map(l=>prName(l.employeeId)).join(", "))}</b> จ่ายไปบ้างแล้วระหว่างเดือน อย่าโอนตามยอดเต็ม ดูยอดที่ยังค้างที่หน้าสั่งจ่ายรายสัปดาห์</span></div>`:""}
      <div class="pr-acts pp-start">${byWeek.length&&allowedPages().includes("payweek")?'<button type="button" class="btn" data-pr-topay>ดูยอดค้างจ่าย</button>':""}${nextUp?`<button type="button" class="btn" data-pr-nextround>ทำรอบต่อไป · ${esc(PR_GROUP[nextUp.group])} ${fmtDate(nextUp.start)}</button>`:""}<button type="button" class="btn sub" data-pr-print>พิมพ์ทุกคนอีกครั้ง</button></div>`)
    +prTable(lines,false,null,!left.length);
  const again=()=>{ clearApiReadCache(); _prDash=null; if(state.page==="rounds") void renderRounds(); };
  const pop=()=>{ const win=window.open("","_blank"); if(!win) toast("เบราว์เซอร์ไม่ให้เปิดหน้าต่างพิมพ์ · อนุญาตหน้าต่างใหม่ (pop-up) แล้วลองใหม่","bad"); return win; };
  const print=(b,only,done)=>{ const win=pop(); if(!win) return; void withBtn(b,async()=>{ try{ await issueAllPayslips({...d,lines:only},win); }catch(err){ toast(err.message,"bad"); } done?.(); }); };
  const on=(q,fn)=>view.querySelectorAll(q).forEach(b=>b.onclick=()=>fn(b));
  on("[data-pr-print]",b=>print(b,left.length?left:lines,left.length?again:null)); on("[data-pr-one]",b=>print(b,lines.filter(l=>l.employeeId===b.dataset.prOne)));
  on("[data-pr-topay]",()=>go("payweek")); on("[data-pr-nextround]",()=>{ _prSel=prKey(nextUp); _prWho=""; prCards(); void prShow(++_prVersion); }); on("[data-pr-unlock]",()=>unlockPayrollDialog(d.payrollId,again));
  void prFillAccounts(view);
}
// Dashboard line: every round waiting, whichever group it belongs to. Rounds
// are recalculated at most every 5 minutes; the dashboard itself polls faster.
let _prDash=null, _prDashBusy=null;
function prRemember(list,week){ const owed=week?.owed||[];
  _prDash={at:Date.now(),token:state.token,rounds:[...(week?.round?[week.round]:[]),...(owed.length?[{group:"owed",start:owed.at(-1).month+"-01",end:owed[0].month+"-01",state:"owed",note:fmtInt(owed.length)+" รายการ รวม "+fmtBaht(owed.reduce((t,x)=>t+x.left,0))}]:[]),...list].map(r=>({group:r.group,start:r.start,end:r.end,payday:r.payday,state:r.state,note:r.note||""}))}; }
function prDashHtml(){
  if(!_prDash||_prDash.token!==state.token) return "";
  const today=todayISO(), soon=_prDash.rounds.filter(r=>r.state!=="early"||(r.payday&&prAdd(today,3)>=r.payday)); if(!soon.length) return "";
  const late=soon.some(r=>r.state!=="early");
  return `<div class="pa-ico">${lineIcon("clock")}</div><div class="pa-body"><b>${late?"รอบจ่ายที่ยังไม่เสร็จ "+fmtInt(soon.filter(r=>r.state!=="early").length)+" รอบ":"ใกล้ถึงวันจ่าย"}</b>${soon.slice(0,4).map(r=>`<button type="button" class="pa-round" data-pr-open="${esc(prKey(r))}">${esc(PR_GROUP[r.group])}${r.note?" "+esc(r.note):` ${fmtDate(r.start)} – ${fmtDate(r.end)} · ${esc(prDue(r,today).text)}`} ›</button>`).join("")}${soon.length>4?`<span>และอีก ${fmtInt(soon.length-4)} รอบ</span>`:""}</div><div class="pa-actions"><button class="btn sm" data-nav="rounds">ดูทุกรอบ</button></div>`;
}
function prDashFill(){
  const paint=()=>{ const box=$("#dashRounds"); if(!box) return; const html=prDashHtml(); if(box.dataset.html===html) return; box.dataset.html=html; box.innerHTML=html; box.hidden=!html; box.querySelectorAll("[data-nav]").forEach(b=>b.onclick=()=>go(b.dataset.nav)); box.querySelectorAll("[data-pr-open]").forEach(b=>b.onclick=()=>{ if(/^(part|owed)\|/.test(b.dataset.prOpen)) return go("payweek"); _prSel=b.dataset.prOpen; go("rounds"); }); };
  paint(); if(_prDashBusy||(_prDash&&_prDash.token===state.token&&Date.now()-_prDash.at<300000)) return;
  _prDashBusy=Promise.all([payRoundList(),prPartRound()]).then(([l,week])=>{ prRemember(l,week); paint(); }).catch(()=>{}).finally(()=>{ _prDashBusy=null; });
}

// One-click period check (owner 2026-12-22). Scans every person in the
// calculated run (monthly / daily week / outsource) and sorts them into
// "ต้องแก้" / "ควรดู" / "พร้อม". People with nothing to look at can be
// confirmed in one go; everyone else opens straight into their Timesheet.
function reviewCalendarGaps(id,period,days,rule,settings,holidays,leave,today){
  const outside=payWindow(rule,state.empById[id]);
  const work=new Set(String(settings.workdays||"1,2,3,4,5").split(",").map(x=>x.trim()));
  const off=new Set(holidays.filter(h=>h.name!==DAY_OT_OVERRIDE_NAME).map(h=>h.date));
  const recorded=new Set(days.filter(d=>d.checkIn||d.checkOut).map(d=>d.date));
  const gaps=[];
  for(let t=Date.parse(period.start);t<=Date.parse(period.end);t+=86400000){
    const dt=new Date(t),date=dt.toISOString().slice(0,10);
    if(date>=today||outside(date)||recorded.has(date)||off.has(date)||!work.has(String(dt.getUTCDay())))continue;
    gaps.push({date,status:leave.has(id+":"+date)?"leave":"missing",workedMinutes:0});
  }
  return gaps;
}


