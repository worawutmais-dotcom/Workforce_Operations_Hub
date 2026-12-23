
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
function fieldBad(sel,msg,root=document){ root.querySelectorAll('[aria-invalid="true"]').forEach(x=>x.removeAttribute("aria-invalid")); const f=root.querySelector(sel); if(f){ f.setAttribute("aria-invalid","true"); f.focus(); } toast(msg,"bad"); }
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
  catch(e){ throw new Error("เซิร์ฟเวอร์ตอบกลับไม่ใช่ JSON (ตรวจสอบ endpoint และการ deploy)"); }
  if(!body || typeof body!=="object"){ setBackendHealth("offline"); throw new Error("รูปแบบคำตอบไม่ถูกต้อง"); }
  if(!body.ok){ if(action!=="admin_console_login" && isSessionExpiredMessage(body.message)) handleSessionExpired(); throw new Error(body.message || "คำขอไม่สำเร็จ"); }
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
  lastModalFocus=document.activeElement;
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
    const body=el(`<div>${message?`<p style="margin:0 0 10px;line-height:1.6">${message}</p>`:""}${label?`<label style="display:block;font-size:13px;color:#51657b;margin-bottom:4px">${esc(label)}</label>`:""}<textarea id="promptDlgInput" rows="3" style="width:100%;padding:9px 10px;border:1px solid var(--line,#d7dce5);border-radius:8px;font:inherit;resize:vertical" placeholder="${esc(placeholder)}">${esc(value)}</textarea></div>`);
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
      errBox.textContent = /Unsupported action/i.test(m) ? "ระบบหลังบ้านยังไม่รองรับการเข้าสู่ระบบแบบบัญชีผู้ใช้ — ให้ผู้ดูแล deploy Apps Script เวอร์ชันล่าสุด"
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
function isSessionExpiredMessage(m){ return /session หมดอายุ|ไม่พบ session/.test(String(m||"")); }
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
  people:{title:"พนักงาน", sub:"ทะเบียนพนักงาน ข้อมูลเอกสาร และข้อมูลการจ้าง", load:()=>renderPeople()},
  employees:{title:"จัดการบัญชีพนักงาน", sub:"สร้าง แก้ไข ปิดใช้งาน และตั้งรหัสผ่าน", load:()=>renderEmployees()},
  approvals:{title:"งานรออนุมัติ", sub:"คำขอลา OT และรายการที่ต้องตัดสินใจ", load:()=>renderApprovals()},
  rounds:{title:"รอบจ่าย", sub:"ตรวจเรื่องค้าง ยืนยันยอด ออกเอกสาร และบันทึกการโอน", load:()=>renderRounds()},
  payroll:{title:"เครื่องมือขั้นสูง", sub:"ปรับรายการรายคน ออกเอกสารเฉพาะคน และดูงวดเก่า", load:()=>renderPayroll()},
  advances:{title:"เงินล่วงหน้า", sub:"รายการค้างอนุมัติ จ่าย และหักคืน", load:()=>renderAdvances()},
  obills:{title:"บิล Outsource", sub:"ออกบิลจ่ายผู้รับจ้างภายนอกโดยไม่ต้องเพิ่มเป็นพนักงาน", load:()=>renderOutsourceBills()},
  payrules:{title:"ค่าจ้างและ OT", sub:"นโยบายบริษัทและอัตราค่าจ้างรายบุคคล", load:()=>renderPayrules()},
  settings:{title:"ตั้งค่าระบบ", sub:"บริษัท เอกสาร นโยบาย ความปลอดภัย และข้อมูล", load:()=>renderSettings()},
  audit:{title:"บันทึกการใช้งาน", sub:"ใครทำอะไรเมื่อไหร่ (audit trail)", load:()=>renderAudit()},
};
const ROLE_LABEL={owner:"เจ้าของระบบ",manager:"ผู้จัดการ",operations:"ฝ่ายปฏิบัติการ",finance:"ฝ่ายการเงิน"};
const ROLE_PAGES={
  owner:["dashboard","owner","people","rounds","advances","payroll","obills","payrules","settings","audit"],
  manager:["dashboard","owner","people","rounds","advances","payroll","obills","payrules"],
  operations:["dashboard","people"],
  finance:["dashboard","rounds","payroll","obills","payrules"],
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
  rounds:[["rounds","รอบจ่าย"],["payrules","ค่าจ้างและ OT"],["payroll","เครื่องมือขั้นสูง"]],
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
    if(!start||!end||start>end){ toast("ตรวจสอบช่วงวันที่ก่อนตรวจเวลา","bad");return; }
    reviewPayrollRange(start,end);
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
window.addEventListener("popstate", ()=>{ if(!state.token) return; const requested=(location.hash||"").replace(/^#/,""); const p=LEGACY_ROUTE_REDIRECT[requested]||requested; if(p && PAGES[p] && allowedPages().includes(p) && p!==state.page){ _navFromPop=true; try{ go(p); } finally { _navFromPop=false; } } });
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
    b.title=realtime?"เชื่อมต่อ Supabase Realtime แล้ว":"กำลังตรวจข้อมูลเป็นระยะ";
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
    meta.textContent=`${realtime?"Realtime เชื่อมต่อ":"ซิงก์สำเร็จ"} · ${time}`;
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
  let grid=DASH_CAL_DOW.map((name,i)=>`<div class="team-cal-dow" style="color:${i===5?"#2b5a86":i===6?"#8f322d":"var(--muted)"}">${name}</div>`).join("");
  const lead=(new Date(y,m,1).getDay()+6)%7;
  for(let i=0;i<lead;i++) grid+=`<div class="team-cal-day blank" aria-hidden="true"></div>`;
  let mWorkdays=0,mComplete=0,mRunning=0,mReview=0,monthPresent=0,monthLeave=0,monthOt=0,mOtConfigured=0;
  const dailySummaries={};
  for(let day=1;day<=last;day++){
    const iso=`${y}-${pad(m+1)}-${pad(day)}`, date=new Date(y,m,day), dow=date.getDay(), rows=byDate[iso]||[];
    const complete=rows.filter(r=>r.status==="complete"||!!(r.checkIn&&r.checkOut)).length;
    const open=rows.filter(r=>!!r.checkIn&&!r.checkOut).length;
    const leaveList=leaveByDate[iso]||[]; const leaveNames=[...new Set(leaveList.map(x=>x.name))]; const leaveCount=leaveNames.length;
    const holiday=holidayByDate[iso]||null, otList=otByDate[iso]||[];
    monthPresent+=complete+open; monthLeave+=leaveCount; monthOt+=otList.length;
    const scheduled=allowedDays.has(String(dow)), expected=Math.max(0,team.length-leaveCount), missing=Math.max(0, scheduled?expected-complete-open:0);
    const future=iso>today, isToday=iso===today;
    const expectedN=Math.max(expected,complete+open);
    const ratio=expectedN>0?Math.round((complete/expectedN)*100):0;
    const holidayOpen=!!holiday&&Number(holiday.multiplier||0)>0;
    let cls="";
    if(!scheduled){ cls="off weekend"; }
    else if(future){ cls="off future"; }
    else if(isToday){ cls=complete+open>0?"ok run":"off"; }
    else if(missing>0){ cls="warn"; }
    else if(open>0){ cls="ok run"; }
    else if(expectedN>0){ cls="ok"; }
    else { cls="off"; }
    if(scheduled && !future && !isToday){ mWorkdays++; if(missing>0) mReview++; else if(open>0) mRunning++; else mComplete++; }
    dailySummaries[iso]={day,iso,scheduled,future,complete,open,missing,expected:expectedN,ratio,cls,leaveList,leaveNames,holiday,holidayOpen,otList};
    const title=`${fmtDate(iso)} · มา ${fmtInt(complete+open)}/${fmtInt(team.length)}${holiday?` · ${holiday.name||"วันหยุด"}${holidayOpen?` · เปิด OT ×${holiday.multiplier}`:" · ยังไม่เปิด OT"}`:""}${leaveCount?` · ลา: ${leaveNames.join(", ")}`:""}${otList.length?` · OT: ${otList.map(x=>x.name).join(", ")}`:""}`;
    const dots=[complete?`<i class="tcd-dot is-complete" title="ครบ ${fmtInt(complete)}"></i>`:"",open?`<i class="tcd-dot is-running" title="กำลังทำงาน ${fmtInt(open)}"></i>`:"",missing?`<i class="tcd-dot is-review" title="ต้องตรวจ ${fmtInt(missing)}"></i>`:"",leaveCount?`<i class="tcd-dot is-leave" title="ลา ${fmtInt(leaveCount)}"></i>`:"",holiday?`<i class="tcd-dot ${holidayOpen?"is-holiday-open":"is-holiday"}" title="${esc(holidayOpen?`เปิด OT ×${holiday.multiplier}`:holiday.name||"วันหยุด")}"></i>`:"",otList.length?`<i class="tcd-dot is-ot" title="เปิด OT ${fmtInt(otList.length)} คน"></i>`:""].join("");
    const otMultiplier=Number(holiday?.multiplier||0);
    if(otMultiplier>0) mOtConfigured++;
    const stateLabel=holidayOpen?`เปิด OT ×${otMultiplier}`:holiday?"วันหยุด":!scheduled?"หยุด":future?"ตามแผน":isToday?`วันนี้ · มา ${fmtInt(complete+open)}`:missing>0?"ต้องตรวจ":open>0?"กำลังทำงาน":"ครบ";
    grid+=`<button type="button" class="team-cal-day ${cls}${holidayOpen?" holiday-open":""}${otMultiplier>0?" has-ot-plan":""}${isToday?" today":""}" data-team-day="${iso}" title="${esc(title)} · คลิกดูทีม / คลิกขวากำหนด OT" aria-label="เปิดข้อมูลทีมวันที่ ${fmtDate(iso)} · สถานะทีม: ${stateLabel}"><span class="tcd-date"><span class="tcd-n">${day}</span>${isToday?'<span class="tcd-today">วันนี้</span>':""}</span><span class="tcd-body">${scheduled&&!future?(missing>0?`<span class="tcd-pill s-warn">ตรวจ ${fmtInt(missing)}</span>`:open>0?`<span class="tcd-pill s-run">ทำงาน ${fmtInt(open)}</span>`:expectedN>0?`<span class="tcd-pill s-ok">ครบ ${fmtInt(complete)}/${fmtInt(expectedN)}</span>`:""):""}${leaveCount?`<span class="tcd-pill s-leave">ลา ${fmtInt(leaveCount)}</span>`:""}${otMultiplier>0?`<span class="tcd-pill s-ot">OT ×${otMultiplier}</span>`:holiday?`<span class="tcd-note">${esc(holiday.name||"วันหยุด")}</span>`:""}</span></button>`;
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
    return `<button type="button" class="calendar-event-row" data-team-day="${d.iso}"><time>${fmtDate(d.iso)}</time><span>${details}</span><b>${fmtInt(d.complete+d.open)}/${fmtInt(team.length)}</b></button>`;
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
      else if(!scheduled||hol){ cls="m-off"; txt="–"; tip=hol?(hol.name||"วันหยุด"):"วันหยุด"; }
      else if(iso===today){ cls="m-run"; txt="·"; tip="ยังไม่เข้า"; }
      else { cls="m-warn m-miss"; txt="✕"; tip="ขาดงาน · ไม่มีการลงเวลา"; }
      return `<td class="${cls}${iso===today?" is-today":""}"><button type="button" data-team-day="${iso}" title="${esc(p.name||p.id)} · ${esc(fmtDate(iso))}${tip?" · "+esc(tip):""}">${txt}</button></td>`;
    }).join("");
    return `<tr><th scope="row"><b>${esc(p.name||p.id)}</b></th>${cells}</tr>`;
  }).join("");
  const matrixHtml=`<div class="team-matrix-wrap"><table class="team-matrix"><thead><tr><th class="tm-name">พนักงาน</th>${matrixHead}</tr></thead><tbody>${matrixRows||`<tr><td colspan="${last+1}">ยังไม่มีพนักงาน</td></tr>`}</tbody></table><div class="team-matrix-legend"><span class="m-ok">✓ ครบ</span><span class="m-run">● กำลังทำงาน</span><span class="m-warn">! ไม่เช็กเอาต์</span><span class="m-warn m-miss">✕ ขาด</span><span class="m-leave">ลา</span><span class="m-off">– วันหยุด</span></div></div>`;
  const eventDetails=`<section class="calendar-event-details" aria-label="รายละเอียดวันหยุด OT และลา"><div class="calendar-event-head"><b>เดือนนี้มีใครลาวันไหน</b><span>วันหยุด · OT · การลา</span></div>${eventRows||`<div class="calendar-event-empty">ไม่มีวันหยุด, OT หรือการลาในเดือนนี้</div>`}</section>`;
  return `<section class="panel dashboard-team-calendar team-calendar-split" aria-label="ปฏิทินทีม"><div class="head"><div><b>ปฏิทินทีม</b><span class="team-cal-presence">วันนี้มาเข้างาน <strong>${fmtInt(presentToday)}/${fmtInt(team.length)}</strong> คน</span><span class="team-cal-today-leave">วันนี้มีคนลา <strong>${fmtInt(todayLeaveCount)}</strong> คน</span><span class="sub" style="margin-left:8px">คลิกดูทีม · คลิกขวาเพื่อกำหนด OT</span></div><div class="spacer"></div>${state.role==="owner"?`<button class="btn sub sm" id="planOt">จัดการ OT</button>`:""}<div class="team-cal-viewtoggle" role="group" aria-label="มุมมองปฏิทิน"><button type="button" data-team-cal-view="month">ปฏิทิน</button><button type="button" data-team-cal-view="matrix">รายคน</button></div><div class="team-cal-head"><button class="btn sub sm" data-team-cal-nav="prev" aria-label="เดือนก่อน">‹</button><b class="team-cal-label">${CAL_TH_MON[m]} ${y+543}</b><button class="btn sub sm" data-team-cal-nav="next" aria-label="เดือนถัดไป">›</button></div></div><div class="body team-cal-split-body"><div class="team-cal-month"><div class="team-cal-summary-line"><span>วันทำงาน <b>${fmtInt(mWorkdays)}</b></span><span class="s-ok">ครบ <b>${fmtInt(mComplete)}</b></span>${mRunning?`<span class="s-run">กำลังทำงาน <b>${fmtInt(mRunning)}</b></span>`:""}<span class="s-warn">ต้องตรวจ <b>${fmtInt(mReview)}</b></span><span class="s-leave">ลา <b>${fmtInt(monthLeave)}</b> คน-วัน</span><span class="s-ot">เปิด OT <b>${fmtInt(mOtConfigured)}</b> วัน</span></div><div class="team-cal-view-month"><div class="team-cal-grid">${grid}</div></div><div class="team-cal-view-matrix">${matrixHtml}</div>${eventDetails}</div></div></section>`;
}
function bonusTable(rows,date,employees){
  const counts=kind=>rows.filter(row=>row.status===kind).length;
  const stats=[["เข้าเกณฑ์ ณ วันนี้",counts("eligible")+" / "+rows.length,"✓"],["ยอดประมาณการ",fmtBaht(rows.reduce((sum,r)=>sum+r.amount,0)),"฿"],["รอข้อมูล",counts("waiting"),"…"],["มาสาย / ขาดงาน",counts("late")+counts("absent"),"×"]];
  return `<div class="head"><div><h2>เบี้ยขยันประจำเดือน</h2><span class="sub">ณ ${fmtDate(date)} · ยืนยันยอดจริงหลังสิ้นเดือน</span></div><div class="spacer"></div><button class="btn sub sm" data-bonus-review>ตรวจเวลา</button></div>
    <div class="bonus-stats">${stats.map(([label,n,icon])=>`<div><i>${icon}</i><span>${label}<b>${n}</b></span></div>`).join('')}</div>
    <div class="bonus-list"><table><thead><tr><th>พนักงาน</th><th>ระดับ</th><th>ขั้นเบี้ยขยัน</th><th>สถานะ</th><th class="num" title="ประมาณการเบี้ยขยัน">ยอด (฿)</th></tr></thead><tbody>
    ${rows.slice().sort((a,b)=>b.level-a.level).map(r=>{
      const emp=employees.find(e=>e.id===r.employeeId);
      return `<tr><td><b>${esc(emp?.name||r.employeeId)}</b><span class="sub">${esc(r.employeeId)}</span></td><td><b>LV${r.level}</b></td>
      <td><div class="bonus-track">${[1,2,3,4].map(n=>`<i class="${n<=r.level?'hit':''}"></i>`).join('')}</div></td>
      <td><span class="badge ${r.level?'good':r.status==='late'||r.status==='absent'?'bad':'amber'}">${r.level?'เข้าเกณฑ์':r.status==='late'?'มาสาย':r.status==='absent'?'ขาดงาน':'รอข้อมูล'}</span></td>
      <td class="num"><b>${fmtBaht(r.amount)}</b></td></tr>`;
    }).join('')||'<tr><td colspan="5">ยังไม่มีพนักงานที่เปิดใช้งาน</td></tr>'}
    </tbody></table></div><p class="sub">ไม่สายและไม่ขาดงานต่อเนื่อง 1–4 เดือนขึ้นไป · 300 / 400 / 500 / 600 บาท · มาสายหรือขาดงานเริ่มนับใหม่เดือนถัดไป · วันลาที่อนุมัติไม่ตัดสิทธิ์</p>`;
}
async function loadBonusPanel(panel){
  try{
    const {rows,date}=await api("admin_bonus");
    if(!panel.isConnected)return;
    panel.innerHTML=bonusTable(rows,date,state.employees);
    panel.querySelector("[data-bonus-review]").onclick=()=>go("owner");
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
    const [leaveD, timeD, attendanceD, setD, calendarD, holidayD] = await Promise.all([
      preloaded.leaveD || optional(canOperations,"admin_list_leave_requests",{requests:[]}),
      preloaded.timeD || optional(canOperations,"admin_list_time_requests",{requests:[]}),
      preloaded.attendanceD || optional(canOperations,"admin_attendance_days",{days:[]}),
      // Only the owner may read all settings; a manager gets the shift times from the policy call.
      state.role==="manager" ? api("admin_get_ot_policy").then(d=>({settings:d.policy||{}})).catch(e=>({settings:{},_loadError:e.message})) : optional(canOperations,"admin_get_settings",{settings:{}}),
      canOperations ? api("admin_attendance_days",{startDate:calendarStart,endDate:calendarEnd}).catch(error=>({days:[],_loadError:error.message})) : Promise.resolve({days:[],_restricted:true}),
      optional(canOperations,"admin_list_holidays",{holidays:[]}),
    ]);
    data=await dashP;
    const dashSettings=setD.settings||{};
    const dashShiftStart=dashSettings.shift_start||"09:00", dashGrace=Number(dashSettings.shift_grace_min||5);
    const dashShiftMin=pmHM(dashShiftStart)+dashGrace;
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
    const reviewRows=attendanceDays.filter(d=>d.date<=todayISO()&&d.status!=="complete"&&!stillAtWork(d,setD.settings,_otByDay.get(d.employeeId+"|"+d.date)));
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
    const payrollActionLabel="ตรวจ Timesheet · ออกสลิป";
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
      const tstat=(e)=>{ const t=todayByEmp[e.id]; if(leaveApproved(e.id)) return "leave"; if(!t||!t.checkIn) return "out"; if(t.checkOut) return "done"; return pmHM(t.checkIn)>dashShiftMin?"late":"in"; };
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
        in:{soft:"#e4f7ed",ink:"#128a4f",ring:"#22b86f",label:"กำลังทำงาน"},
        late:{soft:"#fff1df",ink:"#c57410",ring:"#f0a11f",label:"เข้างานสาย"},
        done:{soft:"#e8f0fb",ink:"#2b5fb0",ring:"#3f7fd6",label:"ออกงานแล้ว"},
        out:{soft:"#fdecee",ink:"#cf3042",ring:"#f5566a",label:"ยังไม่เข้างาน"},
        leave:{soft:"#f0e9ff",ink:"#7044b4",ring:"#8b5cf6",label:"ลางานอนุมัติ"}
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
          ${s==="leave"?`<span class="tc-leave-note" aria-label="ลางานอนุมัติ">${esc(approvedLeave?.leaveType||"ลางาน")}</span>`:`<span class="tc-actions" aria-label="บันทึกเวลาแทน"><button type="button" class="btn ok sm" data-checkin="${esc(e.id)}" ${canCheckIn?"":"disabled"}>Check-In</button><button type="button" class="btn sub sm" data-checkout="${esc(e.id)}" ${canCheckOut?"":"disabled"}>Check-Out</button></span>`}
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
        {tone:"ok",label:"เข้างานแล้ว",value:_present,color:"#0d8577"},
        {tone:"out",label:"ยังไม่เข้า",value:_nAbsent,color:"#cbd5df"},
        ...( _nLeave?[{tone:"leave",label:"ลา",value:_nLeave,color:"#8b5cf6"}]:[] ),
        {tone:"review",label:"ต้องตรวจ",value:reviewCount,color:"#dc2626",alert:true}
      ];
      const _attendanceTotal=Math.max(1,_present+_nAbsent+_nLeave);
      const _segs=_overviewLegend.filter(item=>!item.alert).map(item=>[item.color,item.value]);
      let _acc=0; const _stops=_segs.filter(s=>s[1]>0).map(([c,v])=>{const a0=_acc/_attendanceTotal*360;_acc+=v;const a1=_acc/_attendanceTotal*360;return `${c} ${a0.toFixed(1)}deg ${a1.toFixed(1)}deg`;}).join(",")||"#e5e9f0 0deg 360deg";
      // Ring states (mutually exclusive slices) and the overlapping review alert
      // are presented as two distinct groups so no legend colour looks like a ring
      // slice that isn't there; the alert is a real shortcut into the review desk.
      const _ringLegend=_overviewLegend.filter(i=>!i.alert);
      const _alertLegend=_overviewLegend.filter(i=>i.alert&&i.value>0);
      const overviewLegendHtml=
        `<div class="oal-group oal-ring"><small class="oal-cap">สถานะในวงกลม</small>`
        +_ringLegend.map(item=>`<span class="${item.tone}"><i></i>${item.label} <b>${fmtInt(item.value)}</b></span>`).join("")
        +`</div>`
        +(_alertLegend.length
          ?`<div class="oal-group oal-alert"><small class="oal-cap">ต้องจัดการแยก (ไม่อยู่ในวง)</small>`
            +_alertLegend.map(item=>`<button type="button" class="${item.tone} is-alert" data-nav="owner"><i></i>${item.label} <b>${fmtInt(item.value)}</b><em>ตรวจ ›</em></button>`).join("")
            +`</div>`
          :"");
      const _acts=[];
      team.forEach(e=>{ const t=todayByEmp[e.id]; if(!t)return; const late=t.checkIn&&pmHM(t.checkIn)>dashShiftMin;
        if(t.checkOut) _acts.push({time:t.checkOut,name:e.name,label:"ออกงาน",tone:"out"});
        if(t.checkIn) _acts.push({time:t.checkIn,name:e.name,label:late?"เข้างาน · สาย":"เข้างาน",tone:late?"late":"in"}); });
      team.filter(e=>_leaveSet.has(e.id)).forEach(e=>_acts.push({time:"",name:e.name,label:"ลางานวันนี้",tone:"leave"}));
      _acts.sort((a,b)=>pmHM(b.time||"00:00")-pmHM(a.time||"00:00"));
      const _actHtml=_acts.slice(0,6).map(a=>`<li class="act-row act-${a.tone}"><span class="act-time">${a.time?esc(a.time):"—"}</span><span class="act-dot"></span><span class="act-copy"><b>${esc(a.name)}</b><small>${a.label}</small></span></li>`).join("")||`<li class="act-empty">ยังไม่มีกิจกรรมวันนี้</li>`;
      const insightsHtml=`<div class="panel att-summary"><div class="head"><b>สรุปการเข้างานวันนี้</b></div><div class="body att-summary-body">
            <div class="att-donut" style="background:conic-gradient(${_stops})"><div class="att-hole"><b>${_presentPct}%</b><span>เข้างานแล้ว</span></div></div>
            <ul class="att-legend"><li><i style="background:#16a34a"></i><span>เข้างาน</span><b>${fmtInt(_nPresent)}</b></li><li><i style="background:#f59e0b"></i><span>สาย</span><b>${fmtInt(_nLate)}</b></li><li><i style="background:#8b5cf6"></i><span>ลา</span><b>${fmtInt(_nLeave)}</b></li><li><i style="background:#cbd5e1"></i><span>ยังไม่เข้า</span><b>${fmtInt(_nAbsent)}</b></li></ul>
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
      incompleteRows.forEach(d=>actionQueue.push({kind:"time",name:d.name||empName(d.employeeId)||d.employeeId,detail:`${fmtDate(d.date)} · ${d.checkIn?"ยังไม่ได้เช็กเอาต์":"เวลาเข้า–ออกไม่ครบ"}`,cta:"ตรวจเวลา",target:"owner",filter:"review",emp:d.employeeId,day:d.date,priority:0}));
      pendT.filter(r=>String(r.requestType||"").toLowerCase()==="overtime").forEach(r=>actionQueue.push({kind:"ot",name:empName(r.employeeId),detail:`${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)} · รออนุมัติก่อนนำไปคำนวณเงินเดือน`,cta:"อนุมัติ OT",target:"dashboard-approvals",requestId:r.requestId,priority:1}));
      dashboardTeam.filter(e=>!e.nationalId||!e.phone).forEach(e=>actionQueue.push({kind:"profile",name:e.name||e.id,detail:`ข้อมูลเอกสารยังไม่ครบ · ${!e.nationalId?"ยังไม่มีเลขบัตรประชาชน":"ยังไม่มีเบอร์โทรศัพท์"}`,cta:"จัดการข้อมูล",target:"people",emp:e.id,priority:2}));
      pendL.forEach(r=>actionQueue.push({kind:"leave",name:empName(r.employeeId),detail:`${fmtDate(r.startDate||r.leaveDate||r.workDate)} · คำขอลารออนุมัติ`,cta:"พิจารณา",target:"dashboard-approvals",requestId:r.requestId,priority:2}));
      unpaidLocked.forEach(p=>actionQueue.push({kind:"payroll",name:`งวด ${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}`,detail:`ล็อกมาแล้ว ${fmtInt(Math.floor((Date.now()-Date.parse(p.lockedAt))/86400000))} วัน · ยังไม่บันทึกว่าจ่ายเงิน`,cta:"บันทึกการจ่าย",target:"rounds",round:p,priority:1}));
      if(canFinance&&actionQueue.length===0&&payrollEligible>0) actionQueue.push({kind:"payroll",name:"งวดเงินเดือนปัจจุบัน",detail:`คำนวณได้ ${fmtInt(payrollEligible)} คน · พร้อมตรวจและออกสลิป`,cta:"ออกสลิป",target:"rounds",priority:3});
      actionQueue.sort((a,b)=>a.priority-b.priority);
      const goAttrs=item=>`data-action-target="${esc(item.target)}" data-owner-filter="${esc(item.filter||"")}" data-go-emp="${esc(item.emp||"")}" data-go-day="${esc(item.day||"")}"${item.round?` data-go-round="${esc(prRunKey(item.round))}"`:""}`;
      // The top strip answers the owner's first question: what needs attention
      // before it becomes a payroll or staffing issue?  It is intentionally a
      // compact summary of live data, not a second generic notification panel.
      const priorityAttention=[];
      // One summary line, not one row per person: the per-person list with
      // its actions lives in "งานที่ต้องจัดการ" (owner review: no duplicates).
      if(incompleteRows.length) priorityAttention.push({
        tone:"review", icon:"clock", priority:0,
        name:`เวลาเข้า–ออกไม่ครบ ${fmtInt(incompleteRows.length)} รายการ`,
        detail:`${fmtInt(new Set(incompleteRows.map(d=>d.employeeId)).size)} คน · รายชื่ออยู่ในงานที่ต้องจัดการ`,
        impact:"อาจตัดจากงวดเงินเดือน", cta:"ตรวจเวลา", target:"owner", filter:"review", emp:incompleteRows[0].employeeId, day:incompleteRows[0].date
      });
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
        : `<div class="focused-attention-empty"><span>${lineIcon("approve")}</span><b>วันนี้ไม่มีเรื่องต้องติดตาม</b><small>เวลาและกำลังคนอยู่ในสถานะปกติ</small></div>`;
      const priorityAttentionLabel=priorityAttention.length?`${fmtInt(priorityAttention.length)} เรื่องที่ควรดู`:"สถานะปกติ";
      const queueStyle={time:"red",ot:"amber",profile:"blue",leave:"blue",payroll:"green"};
      const queueGroups=[
        {key:"time",title:"ตรวจเวลา",icon:"clock",kinds:["time"]},
        {key:"profile",title:"ข้อมูลพนักงาน",icon:"profile",kinds:["profile"]},
        {key:"approval",title:"คำขอรออนุมัติ",icon:"approval",kinds:["ot","leave"]},
        {key:"payroll",title:"เงินเดือน",icon:"payroll",kinds:["payroll"]}
      ];
      const queueIcon={clock:lineIcon("clock"),profile:lineIcon("users"),approval:lineIcon("approve"),payroll:lineIcon("bill")};
      const workQueueHtml=(leaveD._loadError||timeD._loadError)?`<div class="empty">โหลดรายการคิวงานไม่สำเร็จ</div>`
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
      const dashboardApprovalHtml=`<section class="panel dashboard-approval-queue" id="dashboardApprovals" aria-label="คิวอนุมัติ"><div class="head"><div class="wq-title"><b>คิวอนุมัติ</b><span>${fmtInt(approvalTotal)} รายการ</span></div><div class="spacer"></div><button class="btn ok sm" type="button" id="dashAddOt">บันทึก OT</button></div><div class="body"><p class="daq-note">คำขอที่อนุมัติแล้วจึงจะนำไปคำนวณเงินเดือนได้</p><div class="daq-tabs" role="tablist">${Object.keys(approvalSets).map(mode=>`<button type="button" data-daq-mode="${mode}" class="${mode===initialApprovalMode?"active":""}">${approvalTabLabel[mode]} <b>${fmtInt(approvalSets[mode].length)}</b></button>`).join("")}</div>${Object.entries(approvalSets).map(([mode,items])=>`<div class="daq-list ${mode===initialApprovalMode?"active":""}" data-daq-list="${mode}">${items.length?items.map(item=>`<div class="daq-row"><span class="daq-kind ${mode}">${esc(item.kind)}</span><div class="daq-copy"><b>${esc(item.name)}</b><span>${esc(item.detail)}</span></div><div class="daq-actions">${mode==="advance"?`<button class="btn ok sm" data-daq-advance="${esc(item.advanceId)}">อนุมัติ</button><button class="btn danger sm" data-daq-advance-reject="${esc(item.advanceId)}">ปฏิเสธ</button>`:`<button class="btn ok sm" data-daq-approve="${mode}:${esc(item.requestId)}">อนุมัติ</button><button class="btn danger sm" data-daq-reject="${mode}:${esc(item.requestId)}">ปฏิเสธ</button>`}</div></div>`).join(""):`<div class="daq-empty">ไม่มีคำขอรออนุมัติ</div>`}</div>`).join("")}</div></section>`;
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
        ? `<button class="cc-command-alert" type="button" data-nav="owner"><span class="cc-command-alert-icon">!</span><span><b>มี ${fmtInt(commandAlertCount)} จุดที่ต้องติดตามวันนี้</b><small>${heroSub}</small></span><em>เปิด Timesheet ›</em></button>`
        : `<div class="cc-command-alert calm"><span class="cc-command-alert-icon">✓</span><span><b>สถานะเวลาทำงานปกติ</b><small>ไม่มีเวลาเข้า–ออกหรือสถานะทีมที่ต้องตรวจเพิ่ม</small></span></div>`;
      const SVG={clock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',late:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01"/><path d="M10.3 4.3 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z"/></svg>',inbox:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h5l2 3h4l2-3h5"/><path d="M4 7h16v12H4z"/></svg>',search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',wallet:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12"/><circle cx="17" cy="13" r="1.3"/></svg>'};
      const queueBreakdown=[["time","เวลาไม่ครบ"],["ot","OT รออนุมัติ"],["leave","ลารออนุมัติ"],["profile","ข้อมูลไม่ครบ"],["payroll","เงินเดือน"]]
        .map(([k,l])=>[l,actionQueue.filter(x=>x.kind===k).length]).filter(x=>x[1]>0).map(x=>`${x[0]} ${fmtInt(x[1])}`).join(" · ")||"ไม่มีงานค้าง";
      node.innerHTML=`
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
            <button type="button" class="bento-kpi" data-jump-queue><small>งานค้าง</small><b>${fmtInt(actionQueue.length)}</b><span>${esc(queueBreakdown)}</span></button>
            ${canFinance?`<button type="button" class="bento-kpi" data-nav="advances"><small>เงินเบิกค้างคืน</small><b>${fmtBaht(advOwed)}</b><span>${fmtInt(advOwedPeople)} คน${advToPay.length?` · รอจ่าย ${fmtInt(advToPay.length)} รายการ`:""}</span></button>`:""}
          </section>
          <section class="panel team-register hr-team bento-team"><div class="head"><div><b>ทีมวันนี้</b><span class="sub" style="margin-left:8px">คลิกชื่อเพื่อดูประวัติ · ปุ่ม ⋯ เพื่อบันทึกเวลาหรือแก้ข้อมูล</span></div></div><div class="body"><div class="team-register-head"><span></span><span>พนักงาน</span><span>เข้างาน</span><span>ออกงาน</span><span>สถานะ</span><span>การทำงาน</span></div><div class="team-grid">${teamHtml}</div></div></section>
          <section class="panel cc-decide cc-work-queue-left bento-queue"><div class="head"><div class="wq-title"><b>งานที่ต้องจัดการ</b><span>${fmtInt(actionQueue.length)} รายการ</span></div><div class="spacer"></div><button class="btn ok sm" type="button" data-act="ot">+ บันทึก OT</button></div><div class="body flush work-queue">${workQueueHtml}</div></section>
          <aside class="panel focused-attention bento-alert" aria-label="ประเด็นที่ต้องดูแลก่อน"><div class="focused-attention-head"><div><b>เรื่องผิดปกติวันนี้</b><span>สาย · ลา · เวลาไม่ครบ</span></div><em>${priorityAttentionLabel}</em></div>${priorityAttentionHtml}</aside>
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
            <div class="note">gross ${fmtBaht(owner.totalGross||0)} · ${fmtInt(owner.paidCount||0)} คน</div>`}</div>
          <div class="card"><div class="label">เวลาค้างตรวจ</div>
            <div class="value">${fmtInt(payrollIncomplete)}</div>
            <div class="note ${payrollIncomplete?"bad":""}">${payrollIncomplete?"ตรวจให้ครบก่อนออกสลิป":"ไม่มีรายการค้าง"}</div></div>
        </div></div>
        <div style="display:grid;grid-template-columns:1fr;gap:18px;margin-top:18px" class="dash-grid"></div>
        <div class="panel dashboard-shortcuts"><div class="head"><b>งานอื่น</b></div>
          <div class="body toolbar">
            <button class="btn ghost" data-nav="rounds">เปิดรอบจ่าย</button>
            <div class="spacer"></div>
            <span class="sub">งวดล่าสุด: ${data.latestPayrollId?`<b>${esc(data.latestPayrollId)}</b> <span class="badge ${data.latestPayrollStatus==="locked"?"blue":"grey"}">${esc(data.latestPayrollStatus||"—")}</span>`:"ยังไม่มีงวดที่ล็อก"}</span>
          </div>
        </div>`;
      const financialGrid=node.querySelector(".dash-grid");
      if(financialGrid) financialGrid.innerHTML=`<div class="panel" style="margin:0;grid-column:1/-1"><div class="head"><b>สรุปงวดเงินเดือนปัจจุบัน</b><span class="sub" style="margin-left:8px">${owner.period?`${fmtDate(owner.period.start)} – ${fmtDate(owner.period.end)}`:"กำลังโหลดงวดปัจจุบัน"}</span><div class="spacer"></div><button class="btn sub sm" data-nav="rounds">เปิดรอบจ่าย</button></div><div class="body"><div class="dash-main-grid"><div class="finance-box"><span>ยอดก่อนหัก</span><b class="f-value">${owner._loadError?"—":fmtBaht(owner.totalGross)}</b><small>พนักงาน ${owner._loadError?"—":fmtInt(owner.paidCount||0)} คน</small></div><div class="finance-box"><span>รายการหักทั้งหมด</span><b class="f-value">${owner._loadError?"—":fmtBaht(Number(owner.totalAdvance||0)+Number(owner.totalSso||0)+Number(owner.totalOther||0))}</b><small>ล่วงหน้า · SSO · หักอื่น</small></div><div class="finance-box"><span>ยอดสุทธิตาม Timesheet</span><b class="f-value">${owner._loadError?"—":fmtBaht(totalNet)}</b><small>${owner._loadError?"โหลดข้อมูลการเงินไม่สำเร็จ":"ตรวจ Timesheet ก่อนออกสลิป"}</small></div><div class="finance-box"><span>เวลาค้างตรวจ</span><b class="f-value">${owner._loadError?"—":fmtInt(payrollIncomplete)}</b><small>${payrollIncomplete?"ตรวจให้ครบก่อนออกสลิป":"ไม่มีรายการค้าง"}</small></div></div></div></div>`;
      const hero=el(`<section class="ops-hero"><div><div class="hero-kicker"><i class="live"></i> PPP FINANCE · ${fmtDate(todayISO())}</div><h2>${payrollIncomplete?"มีรายการเวลาที่ต้องตรวจก่อนออกสลิป":"ภาพรวมเงินเดือนพร้อมตรวจสอบ"}</h2><p>ดูยอดค่าแรง ตรวจ Timesheet และออกสลิปเงินเดือนได้จากหน้าเดียว</p><div class="hero-actions"><button class="btn" data-nav="rounds">เปิดรอบจ่าย</button></div></div><div class="hero-attendance"><div class="ring-in" style="width:46px;height:46px">฿</div><div><b>ยอดสุทธิงวดนี้</b><span>${owner._loadError?"โหลดข้อมูลไม่สำเร็จ":fmtBaht(totalNet)}</span></div></div></section>`);
      const priority=el(`<section class="action-grid" aria-label="งานสำคัญ"><button class="action-card ${payrollIncomplete?"warn":""}" data-nav="rounds"><span class="a-icon">฿</span><span><b>${payrollIncomplete?`ตรวจเวลา ${fmtInt(payrollIncomplete)} รายการ`:`ตรวจและออกสลิป ${fmtInt(payrollEligible)} คน`}</b><span>${payrollIncomplete?"ตรวจ Timesheet ให้ครบก่อนออกสลิป":"เปิดงวดเงินเดือนเพื่อดูยอดและออกสลิป"}</span></span></button></section>`);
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
    node.querySelectorAll('[data-act="ot"]').forEach(b=>b.onclick=()=>addOvertimeDialog());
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
    const jump=node.querySelector("[data-jump-queue]");
    if(jump)jump.onclick=()=>node.querySelector(".cc-work-queue-left")?.scrollIntoView({block:"center",behavior:"smooth"});
    const dashboardHolidayByDate=Object.fromEntries((holidayD.holidays||[]).filter(h=>h.date).map(h=>[h.date,h]));
    const plan=node.querySelector("#planOt");
    if(plan) plan.onclick=()=>planTeamOt(node,dashboardHolidayByDate,dashSettings.workdays);
    node.querySelectorAll("[data-team-day]").forEach(b=>{
      b.onclick=()=>openTeamDayDialog(b.dataset.teamDay, dashboardHolidayByDate[b.dataset.teamDay], isCompanyDayOff(b.dataset.teamDay, dashSettings.workdays));
      b.oncontextmenu=e=>openTeamHolidayOtMenu(e, b.dataset.teamDay, dashboardHolidayByDate[b.dataset.teamDay], isCompanyDayOff(b.dataset.teamDay, dashSettings.workdays));
    });
    if(canOperations && node.querySelector("#peopleReadiness")) renderPeoplePulse(dashboardTeam, dashShiftMin, dashSettings.workdays);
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
      <p style="margin:0 0 18px">คุณยังทำงานหลักต่อได้โดยไม่ต้องรอหน้า Dashboard</p>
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
    const response=await api("admin_attendance_days",{startDate:date,endDate:date});
    const byEmployee={}; (response.days||[]).forEach(day=>{ byEmployee[day.employeeId]=day; });
    const active=(state.employees||[]).filter(emp=>String(emp.status||"").toLowerCase()==="active");
    const completeCount=active.filter(emp=>{const r=byEmployee[emp.id]; return !!(r?.checkIn&&r?.checkOut);}).length;
    const workingCount=active.filter(emp=>{const r=byEmployee[emp.id]; return !!r?.checkIn&&!r?.checkOut;}).length;
    const missingCount=Math.max(0,active.length-completeCount-workingCount);
    const html=active.length?`<div class="team-day-summary"><span><b>${fmtInt(active.length)}</b> พนักงานทั้งหมด</span><span class="is-complete"><b>${fmtInt(completeCount)}</b> ครบ</span><span class="is-working"><b>${fmtInt(workingCount)}</b> กำลังทำงาน</span><span class="is-missing"><b>${fmtInt(missingCount)}</b> ยังไม่มีบันทึก</span></div><div class="team-day-audit-table"><table><thead><tr><th>พนักงาน</th><th class="num">เข้า</th><th class="num">ออก</th><th class="num">เวลาทำงาน</th><th>สถานะ</th><th data-nosort></th></tr></thead><tbody>${active.map(emp=>{
      const row=byEmployee[emp.id], complete=!!(row?.checkIn&&row?.checkOut), started=!!row?.checkIn;
      const status=complete?"ครบแล้ว":started?"กำลังทำงาน":"ยังไม่มีบันทึก";
      const tone=complete?"ok":started?"working":"amber";
      return `<tr class="team-day-row is-${tone}" data-team-employee="${esc(emp.id)}" tabindex="0" role="button" aria-label="ดูรายละเอียด ${esc(emp.name)}"><td><span class="pm-av">${esc((emp.name||emp.id).trim().slice(0,2))}</span><span class="team-day-name"><b>${esc(emp.name)}</b><small>${esc(emp.employeeId||emp.id)}</small></span></td><td class="num">${esc(row?.checkIn||"—")}</td><td class="num">${esc(row?.checkOut||"—")}</td><td class="num">${row?.workedMinutes?fmtHours(row.workedMinutes):"—"}</td><td><span class="badge ${tone==="amber"?"amber":""}">${status}</span></td><td class="team-day-open">ดู ›</td></tr>`;
    }).join("")}</tbody></table></div>`:`<div class="empty">ยังไม่มีพนักงานที่ใช้งานอยู่</div>`;
    const host=body.querySelector("#teamDayRows"); if(host) host.innerHTML=html;
    body.querySelectorAll("[data-team-employee]").forEach(row=>{row.onclick=()=>openAttendanceCalendar(row.dataset.teamEmployee);row.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openAttendanceCalendar(row.dataset.teamEmployee);}};});
    if(date!==todayISO()){ manual.disabled=true; manual.title="ลงเวลาแทนได้เฉพาะเวลาปัจจุบัน"; }
  }catch(err){ const host=body.querySelector("#teamDayRows"); if(host) host.innerHTML=`<div class="empty">${esc(err.message||"โหลดข้อมูลทีมไม่สำเร็จ")}</div>`; }
}
// Per-person attendance pulse for the dashboard: a mini donut (on-time vs late)
// + counts for the current month. Clicking opens that person's calendar.
async function renderPeoplePulse(team, shiftMin, workdays){
  const box=document.getElementById("peoplePulse"), readiness=document.getElementById("peopleReadiness");
  if(!box&&!readiness) return;
  try{
    const now=new Date(), start=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-01`, end=todayISO();
    const [attD, holD]=await Promise.all([
      api("admin_attendance_days",{startDate:start,endDate:end}),
      api("admin_list_holidays").catch(()=>({holidays:[]})),
    ]);
    const by={}; (attD.days||[]).forEach(r=>{ if(!r.checkIn) return; const x=by[r.employeeId]||{present:0,late:0}; x.present++; if(pmHM(r.checkIn)>shiftMin) x.late++; by[r.employeeId]=x; });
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
      box.innerHTML=`<div class="tr-overview"><span>สรุปเดือน ${monthLabel}</span><small>${fmtInt(people.length)} คน · ผ่านวันทำงาน ${fmtInt(expected)} วัน</small></div><div class="tr-list">${shown.map((item,index)=>`<button class="tr-row ${item.absent>0?"risk":item.late>0?"watch":""}" data-calendar="${esc(item.e.id)}" aria-label="เปิดเวลาทำงาน ${esc(item.e.name)}"><span class="tr-rank">${index+1}</span><span class="tr-score ${item.rate>=90?"good":item.rate>=70?"warn":"bad"}">${item.rate}%</span><span class="tr-copy"><b>${esc(item.e.name)}</b><small><i class="on">มา ${fmtInt(item.onTime)}</i> · <i class="late">สาย ${fmtInt(item.late)}</i> · <i class="absent">ขาด ${fmtInt(item.absent)}</i></small></span><span class="tr-go">›</span></button>`).join("")}</div><button class="tr-all" type="button" data-nav="owner">ดู Timesheet ทั้งหมด (${fmtInt(people.length)} คน) <i>›</i></button>`;
    }
    if(readiness){
      const ready=Math.max(0,people.length-actionable.length), readinessRate=people.length?Math.round(ready/people.length*100):0;
      const next=actionable[0];
      readiness.innerHTML=`<div class="pr-top"><div class="pr-gauge" style="--ready:${readinessRate}"><b>${readinessRate}%</b><span>พร้อมจ่าย</span></div><div class="pr-states"><span class="ready"><i></i><em>พร้อม</em><b>${fmtInt(ready)}</b></span><span class="review"><i></i><em>ต้องตรวจ</em><b>${fmtInt(actionable.length)}</b></span><span class="hold"><i></i><em>ต้องติดตาม</em><b>${fmtInt(rank.filter(x=>x.absent>0).length)}</b></span></div></div><div class="pr-next ${next?"":"is-clear"}">${next?`<span class="pr-next-icon">!</span><div><b>ดำเนินการถัดไป</b><small>ตรวจเวลา ${esc(next.e.name)} · สาย ${fmtInt(next.late)} · ขาด ${fmtInt(next.absent)}</small></div><button class="btn sub sm" type="button" data-calendar="${esc(next.e.id)}">ตรวจ</button>`:`<span class="pr-next-icon">✓</span><div><b>ไม่มีรายการต้องติดตาม</b><small>Timesheet ของทีมพร้อมตรวจต่อใน Payroll</small></div>`}</div>`;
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
function openAttendanceCalendar(employeeId){
  _calEmp=employeeId; _calMonth=new Date();
  const emp=state.empById[employeeId]||{id:employeeId,name:employeeId,role:""};
  const body=el(`<div>
    <section class="employee-review-summary">
      <div class="employee-review-identity"><div class="profile-line"><div class="pm-av">${esc((emp.name||emp.id).trim().slice(0,2))}</div><div><h4>${esc(emp.name)}</h4><p>${esc(emp.id)}${emp.role?` · ${esc(emp.role)}`:""}</p></div></div>
        <div id="calToday" class="employee-review-today"><div><span>สถานะวันนี้</span><b>กำลังโหลด…</b></div></div>
      </div>
      <div class="employee-review-history"><h4>7 วันล่าสุด</h4><div id="employeeReviewHistory"><span>กำลังโหลดข้อมูล…</span></div></div>
    </section>
    <section class="employee-review-calendar"><div style="display:flex;align-items:center;gap:6px;margin-bottom:10px"><b style="font-size:12px">Timesheet รายเดือน</b><div class="spacer"></div><button class="btn sub sm" id="calPrev" type="button" aria-label="เดือนก่อน">‹</button><b id="calLabel" style="min-width:98px;text-align:center;font-size:11px">—</b><button class="btn sub sm" id="calNext" type="button" aria-label="เดือนถัดไป">›</button></div>
    <div id="calBody"><div class="empty">กำลังโหลด…</div></div>
    <div class="calendar-legend" style="display:flex;gap:14px;font-size:11px;color:var(--muted);flex-wrap:wrap">
      <span><span class="lgd" style="background:#047857"></span>ลงเวลาครบ</span>
      <span><span class="lgd" style="background:#ef8b1f"></span>ไม่ครบ</span>
      <span><span class="lgd" style="background:repeating-linear-gradient(45deg,#eef0f3,#eef0f3 2px,#dfe3e9 2px,#dfe3e9 4px);border:1px solid var(--line)"></span>หยุด/ไม่มีบันทึก</span>
    </div></section>
  </div>`);
  const checkIn=el(`<button class="btn ok" id="calCheckIn">บันทึกเข้างาน</button>`);
  const checkOut=el(`<button class="btn ghost" id="calCheckOut">บันทึกออกงาน</button>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  checkIn.onclick=()=>calendarQuickClock(employeeId,"check_in",checkIn);
  checkOut.onclick=()=>calendarQuickClock(employeeId,"check_out",checkOut);
  openModal("ตรวจสอบเวลาทำงาน", body, [checkIn,checkOut,close]);
  $("#modal").classList.add("employee-review-modal");
  body.querySelector("#calPrev").onclick=()=>{ _calMonth=new Date(_calMonth.getFullYear(),_calMonth.getMonth()-1,1); calRender(); };
  body.querySelector("#calNext").onclick=()=>{ _calMonth=new Date(_calMonth.getFullYear(),_calMonth.getMonth()+1,1); calRender(); };
  calRender();
}
async function calRender(){
  const y=_calMonth.getFullYear(), m=_calMonth.getMonth();
  const lbl=$("#calLabel"); if(lbl) lbl.textContent=`${CAL_TH_MON[m]} ${y+543}`;
  const host=$("#calBody"); if(!host) return;
  const pad=n=>String(n).padStart(2,"0");
  const start=`${y}-${pad(m+1)}-01`, end=`${y}-${pad(m+1)}-${pad(new Date(y,m+1,0).getDate())}`;
  let days=[];
  try{ const d=await api("admin_attendance_days",{employeeId:_calEmp,startDate:start,endDate:end}); days=d.days||[]; }
  catch(e){ host.innerHTML=`<div class="empty">${esc(e.message)}</div>`; return; }
  const byDate={}; days.forEach(x=>byDate[x.date]=x);
  const today=todayISO(), head=["จ","อ","พ","พฤ","ศ","ส","อา"];
  const todayRec=byDate[today], inToday=!!todayRec?.checkIn, outToday=!!todayRec?.checkOut, currentMonth=y===new Date().getFullYear()&&m===new Date().getMonth();
  const statusHost=$("#calToday");
  if(statusHost) statusHost.innerHTML=`<div><span>สถานะวันนี้</span><b>${currentMonth?(outToday?"ลงเวลาครบ":inToday?"กำลังทำงาน":"ยังไม่เข้า"):"ดูย้อนหลัง"}</b></div><div><span>เวลาเข้า</span><b>${inToday?esc(todayRec.checkIn):"—"}</b></div><div><span>เวลาออก</span><b>${outToday?esc(todayRec.checkOut):"—"}</b></div>`;
  const historyHost=$("#employeeReviewHistory");
  if(historyHost){
    const recent=[...days].filter(d=>d.date<=today).sort((a,b)=>String(b.date).localeCompare(String(a.date))).slice(0,7);
    historyHost.innerHTML=recent.length?recent.map(d=>{ const complete=d.status==="complete"||!!(d.checkIn&&d.checkOut); const label=complete?"ครบ":d.checkIn?"รอออก":"ไม่มีบันทึก"; return `<div><span>${esc(fmtDate(d.date))}</span><b class="${complete?"":"review-warn"}">${label}</b></div>`; }).join(""):`<div><span>ยังไม่มีประวัติ</span></div>`;
  }
  const inBtn=$("#calCheckIn"), outBtn=$("#calCheckOut");
  if(inBtn){ inBtn.disabled=!currentMonth||inToday; inBtn.title=!currentMonth?"ลงเวลาได้เฉพาะเดือนปัจจุบัน":inToday?"ลงเวลาเข้าแล้ว":""; }
  if(outBtn){ outBtn.disabled=!currentMonth||!inToday||outToday; outBtn.title=!currentMonth?"ลงเวลาได้เฉพาะเดือนปัจจุบัน":!inToday?"ต้อง Check in ก่อน":outToday?"ลงเวลาออกแล้ว":""; }
  let cal=`<div class="calm calendar-rich">`+head.map((d,i)=>`<div class="dh" style="color:${i===5?"#2b5a86":i===6?"#8f322d":"var(--muted)"}">${d}</div>`).join("");
  const lead=(new Date(y,m,1).getDay()+6)%7; for(let b=0;b<lead;b++) cal+=`<div></div>`;
  const lastD=new Date(y,m+1,0).getDate();
  for(let dn=1;dn<=lastD;dn++){
    const ds=`${y}-${pad(m+1)}-${pad(dn)}`, rec=byDate[ds], isToday=ds===today, dow=new Date(ds+"T00:00:00+07:00").getDay();
    const todayClass=isToday?" today":"";
    if(rec){
      const complete=rec.status==="complete", anomaly=rec.status==="anomaly", ink=complete?"#047857":"#b45309", label=complete?"ครบ":anomaly?"ผิดปกติ":"รอออก";
      cal+=`<div class="cd ${complete?"complete":"incomplete"}${todayClass}" style="border-left:3px solid ${ink}"><div class="cal-date"><span class="d">${dn}</span><span class="cal-kind">${label}</span></div><div class="io">${esc(rec.checkIn||"—")} <span style="color:var(--muted)">→</span> ${esc(rec.checkOut||"—")}</div><div class="hp"><span class="sub">${rec.workedMinutes?fmtHours(rec.workedMinutes):"ยังไม่ครบ"}</span></div></div>`;
    } else {
      const future=ds>today, off=(dow===0||dow===6);
      cal+=`<div class="cd off ${off?"weekend":""}${todayClass}"><div class="cal-date"><span class="d" style="color:${dow===0?"#8f322d":dow===6?"#2b5a86":"var(--muted)"};font-weight:500">${dn}</span>${isToday?'<span class="cal-kind" style="color:var(--blue)">วันนี้</span>':""}</div><span class="cal-off">${future?"รอวันมาถึง":off?"วันหยุด":"ไม่มีบันทึก"}</span></div>`;
    }
  }
  host.innerHTML=cal+`</div>`;
  // Guard: right-click on a calendar day must not delete/clear recorded times.
  host.oncontextmenu=e=>{ if(e.target.closest(".cd")) e.preventDefault(); };
}

async function calendarQuickClock(employeeId,eventType,button){
  const emp=state.empById[employeeId]||(state.employees||[]).find(e=>e.id===employeeId);
  const label=eventType==="check_in"?"Check in":"Check out";
  if(!await confirmDialog(`ยืนยัน ${label}`, `${label} ให้ <b>${esc(emp?.name||employeeId)}</b> ณ เวลาปัจจุบัน?<br><span class="sub">บันทึกโดย ${esc(state.reviewer||"Admin")} เป็น admin_manual และตรวจสอบย้อนหลังได้</span>`, {okText:label})) { openAttendanceCalendar(employeeId); return; }
  await withBtn(button,async()=>{
    try{ const data=await api("admin_record_attendance",{employeeId,eventType,reviewer:state.reviewer||"Admin"}); toast(data.message||"บันทึกเวลาสำเร็จ","good"); renderDashboard(); }
    catch(err){ toast(err.message,"bad"); }
    finally{ openAttendanceCalendar(employeeId); }
  });
}

function attendanceCorrectionDialog(employeeId){
  if(!hasBackendCapability("attendanceCorrection")){ toast("การแก้ไขเวลาอดีตรอ deploy Backend รุ่นปัจจุบัน", "bad"); return; }
  const emp=state.empById[employeeId]||{id:employeeId,name:employeeId};
  const body=el(`<div><div class="notice blue"><b>แก้ไขเวลาย้อนหลัง</b> เพิ่มบันทึกที่ระบุผู้ดำเนินการและเหตุผล ระบบไม่เขียนทับประวัติเดิม</div></div>`);
  body.append(field("วันที่", `<input id="corDate" type="date" value="${todayISO()}" max="${todayISO()}">`));
  body.append(field("รายการ", `<select id="corType"><option value="check_in">Check in</option><option value="check_out">Check out</option></select>`));
  body.append(field("เวลา", `<input id="corTime" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="09:00">`));
  body.append(field("เหตุผล", `<textarea id="corReason" rows="3" maxlength="400" placeholder="เช่น เครื่องสแกนไม่ทำงาน หรือได้รับหลักฐานเวลาเข้า"></textarea>`, "ต้องระบุอย่างน้อย 5 ตัวอักษร · ใช้สำหรับตรวจสอบย้อนหลัง"));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=()=>openAttendanceCalendar(employeeId);
  const save=el(`<button class="btn">บันทึกการแก้ไข</button>`);
  save.onclick=()=>withBtn(save,async()=>{
    const date=body.querySelector("#corDate").value, time=body.querySelector("#corTime").value;
    const eventType=body.querySelector("#corType").value, reason=body.querySelector("#corReason").value.trim();
    if(!date||!time||reason.length<5){ toast("กรอกวันที่ เวลา และเหตุผลอย่างน้อย 5 ตัวอักษร", "bad"); return; }
    if(!await confirmDialog("ยืนยันแก้ไขเวลา", `บันทึก <b>${eventType==="check_in"?"Check in":"Check out"}</b> ให้ <b>${esc(emp.name)}</b><br>${esc(date)} ${esc(time)} · ${esc(reason)}`, {okText:"ยืนยันบันทึก"})) return;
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
            <div class="people-directory-title"><h2>ทะเบียนพนักงาน</h2><span class="sub">จัดการข้อมูลและสิทธิการใช้งาน</span></div>
            <div class="spacer"></div>
            <button class="btn sub sm" id="pRefresh" title="อัปเดตข้อมูลทะเบียนพนักงาน">รีเฟรช</button><button class="btn sub sm" id="pDemo">ดูตัวอย่าง 3 เดือน</button><button class="btn" id="pAdd">เพิ่มพนักงาน</button>
          </div>
          <div class="people-tools">
            <input class="people-search" type="search" id="pSearch" placeholder="ค้นหาชื่อ รหัส ตำแหน่ง หรือแผนก">
            <div class="people-profile-filter" role="group" aria-label="กรองความพร้อมข้อมูลพนักงาน"><button class="active" data-profile-filter="all">ทั้งหมด <b>${fmtInt(emps.length)}</b></button><button data-profile-filter="ready">ข้อมูลครบ <b>${fmtInt(profileReadyCount)}</b></button><button data-profile-filter="missing">ต้องติดตาม <b>${fmtInt(profileMissingCount)}</b></button></div>
            <div class="people-summary"><span><b>${fmtInt(activeCount)}</b> ใช้งาน</span><span><b>${fmtInt(inactiveCount)}</b> ปิดใช้งาน</span><span><b>${fmtInt(pendingCount)}</b> งานค้าง</span></div>
            <button class="btn sub sm" id="pExport">ส่งออก CSV</button>
          </div>
          <div class="employee-table-wrap"><div id="pList"></div></div>
        </section>
        <section class="panel people-dossier-top" style="margin:0"><div id="pDetail"></div></section>
      </div>`;
    // Leave rights for the selected employee: remaining days first, with what was
    // used and the entitlement underneath. Vacation accrues 1 day per month.
    const leaveQuotaHtml=(u,q)=>{
      const tile=(label,used,quota,note)=>{ const rem=Math.max(0,(quota||0)-(used||0));
        return `<span class="${quota&&rem===0?"is-out":""}"><small>${label}</small><b>${quota?fmtInt(rem):fmtInt(used||0)}<em>${quota?"วันคงเหลือ":"วันที่ใช้"}</em></b><small>${note}</small></span>`; };
      return `<div class="pc-section"><div class="pc-section-head"><b>สิทธิการลาปี ${new Date().getFullYear()+543}</b><span>นับเฉพาะวันทำงาน</span></div><div class="pc-leave pc-leave-quota">
        ${tile("ลาป่วย",u.usedSick,q.sick,`ใช้ ${fmtInt(u.usedSick||0)} จาก ${fmtInt(q.sick||0)} วัน`)}
        ${tile("ลากิจ",u.usedPersonal,q.personal,`ใช้ ${fmtInt(u.usedPersonal||0)} จาก ${fmtInt(q.personal||0)} วัน`)}
        ${tile("ลาพักร้อน",u.usedVacation,q.vacation,`ใช้ ${fmtInt(u.usedVacation||0)} · สะสม ${fmtInt(q.vacation||0)}/12`)}
      </div>${(u.usedOther||0)>0?`<small class="pc-leave-other">ลาอื่น ๆ (ไม่ได้รับค่าจ้าง) ${fmtInt(u.usedOther)} วัน</small>`:""}</div>`;
    };
      const menuFor=(id)=>{ const emp=state.empById[id]; if(!emp) return []; return [
        {label:"ดูปฏิทินรายคน", fn:()=>openAttendanceCalendar(id)},
        {label:"แก้ไขข้อมูล", fn:()=>employeeDialog(emp)},
        {label:"รีเซ็ตรหัสผ่าน", fn:()=>resetPassword(emp)},
        ...(canResign()&&(emp.status==="active"||emp.lastWorkDate)?[{label:emp.lastWorkDate?"แก้ไข / ยกเลิกการลาออก…":"พนักงานลาออก…", fn:()=>resignDialog(emp)}]:[]),
        ...(emp.status==="active"?[{label:"ปิดใช้งาน", danger:true, fn:()=>deactivate(emp)}]:[]),
        ...(state.role==="owner"&&hasBackendCapability("employeeDelete")?[{label:"ลบถาวร…", danger:true, fn:()=>deleteEmployee(emp)}]:[]),
      ]; };
    const drawDetail=()=>{
      const host=$("#pDetail"), e=emps.find(x=>x.id===_peopleSel); if(!host) return;
      if(!e){ host.innerHTML=`<div class="empty">เลือกพนักงานเพื่อดูรายละเอียด</div>`; return; }
      const active=String(e.status||"").toLowerCase()==="active", pending=pendBy[e.id]||0;
      const fields=[e.name,e.role,e.department,e.phone,e.nationalId]; const complete=fields.filter(Boolean).length, percent=Math.round(complete/fields.length*100);
      const usage=(usageD.rows||[]).find(x=>x.employeeId===e.id)||{};
      const todo=[]; if(!e.phone) todo.push(["โทรศัพท์","เพิ่มช่องทางติดต่อ"]); if(!e.nationalId) todo.push(["เอกสาร","บันทึกเลขบัตรประชาชน"]); if(!e.role||e.role==="Employee") todo.push(["ตำแหน่ง","ระบุตำแหน่งงาน"]); if(pending) todo.push(["งานค้าง",`รอจัดการ ${pending} รายการ`]);
      host.innerHTML=`<div class="people-dossier-header"><div class="pc-identity"><div class="employee-avatar">${esc((e.name||e.id).trim().slice(0,2))}</div><div><b>${esc(e.name||e.id)}</b><span>${esc(e.id)} · ${active?"ใช้งาน":"ปิดใช้งาน"}</span><small>${esc(e.role||"ยังไม่ระบุตำแหน่ง")}${e.department?` · ${esc(e.department)}`:""}</small></div></div><div class="people-dossier-facts"><span><small>ข้อมูลติดต่อ</small><b>${e.phone?esc(e.phone):"ยังไม่ระบุ"}</b></span><span><small>เอกสาร</small><b class="${e.nationalId?"good":"warn"}">${e.nationalId?"ครบแล้ว":"รอติดตาม"}</b></span><span><small>การลงเวลา</small><b>${e.locationRequired?"เช็กตามพื้นที่":"ไม่บังคับพื้นที่"}</b></span></div><div class="pc-actions"><button class="btn sub sm" id="pDetailCalendar">ปฏิทินเวลา</button>${allowedPages().includes("payrules")?`<button class="btn sub sm" id="pDetailSalary">แก้ไขเงินเดือน</button>`:""}<button class="btn sm" id="pDetailEdit">แก้ไขข้อมูล</button><button class="btn sub sm" id="pDetailMenu" aria-haspopup="true">จัดการ ▾</button></div></div>
        <div class="people-dossier-tabs people-dossier-actions" aria-label="ทางลัดของพนักงาน"><button type="button" id="pDetailAttendance" title="เปิดปฏิทินเวลาเข้างานรายวัน">ปฏิทินเวลาเข้างาน ↗</button><button type="button" id="pDetailRequests" title="ไปหน้าหลักเพื่ออนุมัติคำขอ" ${pending?"":"disabled"}>คำขอรออนุมัติ <b>${fmtInt(pending)}</b>${pending?" ↗":""}</button><button type="button" id="pDetailDocuments" title="แก้ชื่อ ตำแหน่ง เบอร์โทร เลขบัตร">แก้ข้อมูล / เอกสาร ↗</button></div>
        <div class="people-dossier-body"><div class="pc-complete"><div><span>ความครบถ้วนของโปรไฟล์</span><b>${percent}%</b></div><i><em style="width:${percent}%"></em></i><small>กรอกแล้ว ${complete} จาก ${fields.length} รายการหลัก</small></div>
        <div class="pc-section"><div class="pc-section-head"><b>ข้อมูลการจ้าง</b><span>${active?"ใช้งาน":"ปิดใช้งาน"}</span></div><dl class="people-facts">
          <dt>ค่าจ้าง</dt><dd>${payCell(e.id).replace('employee-meta','employee-meta inline')}</dd>
          <dt>เงินเบิกค้าง</dt><dd>${oweBy[e.id]?fmtBaht(oweBy[e.id]):"ไม่มี"}</dd>
          <dt>เบอร์โทร</dt><dd>${e.phone?esc(e.phone):'<span class="people-missing">ยังไม่มี</span>'}</dd>
          <dt>บัตรประชาชน</dt><dd>${e.nationalId?"•••••••••"+esc(String(e.nationalId).slice(-4)):'<span class="people-missing">ยังไม่มี</span>'}</dd>
          <dt>การลงเวลา</dt><dd>${e.locationRequired?"เช็กอินตามพื้นที่":"ไม่บังคับตำแหน่ง"}</dd>
        </dl></div>
        ${leaveQuotaHtml(usage, usageD.quota||{})}
        <div class="pc-section"><div class="pc-section-head"><b>งานที่ต้องจัดการ</b><span>${todo.length?`${todo.length} รายการ`:"พร้อม"}</span></div>${todo.length?`<div class="pc-todos">${todo.map(x=>`<button type="button" data-pc-action="edit"><i>!</i><span><b>${x[0]}</b><small>${x[1]}</small></span><em>›</em></button>`).join("")}</div>`:`<div class="pc-clear"><i>✓</i><span>ข้อมูลสำคัญพร้อมใช้งาน</span></div>`}</div></div>`;
      const salary=host.querySelector("#pDetailSalary");
      if(salary) salary.onclick=()=>withBtn(salary,async()=>{
        try{
          clearApiReadCache();
          const {rules}=await api("admin_list_pay_rules");
          if(salary.isConnected && state.page==="people") payRuleDialog(rules.find(r=>r.employeeId===e.id));
        }catch(err){ toast(err.message,"bad"); }
      });
      $("#pDetailEdit").onclick=()=>employeeDialog(e); $("#pDetailCalendar").onclick=()=>openAttendanceCalendar(e.id);
      $("#pDetailAttendance").onclick=()=>openAttendanceCalendar(e.id); $("#pDetailRequests").onclick=()=>{ if(pending) go("dashboard"); }; $("#pDetailDocuments").onclick=()=>employeeDialog(e);
      host.querySelectorAll("[data-pc-action]").forEach(b=>b.onclick=()=>employeeDialog(e));
      $("#pDetailMenu").onclick=event=>{
        const rect=event.currentTarget.getBoundingClientRect();
        openRowMenu(rect.left,rect.bottom,menuFor(e.id));
      };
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
          <td><button class="p-open employee-name" data-emp="${esc(e.id)}" style="border:0;background:none;cursor:pointer;text-align:left;color:var(--ink);padding:0;width:100%"><span class="employee-avatar">${esc(ini)}</span><span><strong>${esc(e.name||e.id)}</strong><span class="employee-meta">${esc(e.id)}${missingOf(e)?` · <b class="people-missing">⚠ ขาด${missingOf(e)}</b>`:""} · ${e.lastWorkDate?`<b style="color:#b45309">ลาออก · วันสุดท้าย ${fmtDate(e.lastWorkDate)}</b>`:active?"ใช้งาน":"ปิดใช้งาน"}</span></span></button></td>
          <td>${esc(e.role||"—")}<span class="employee-meta">${esc(e.department||"ไม่ระบุแผนก")}</span></td>
          <td class="num">${payCell(e.id)}</td>
          <td class="num">${oweBy[e.id]?fmtBaht(oweBy[e.id]):`<span class="sub">—</span>`}</td>
          <td class="num">${pc?`<span class="badge amber">${fmtInt(pc)}</span>`:`<span class="sub">—</span>`}</td>
          <td><button class="people-kebab p-menu" data-emp="${esc(e.id)}" aria-label="จัดการ ${esc(e.name)}" title="ปฏิทิน · แก้ไข · ปิดใช้งาน · ลบ">⋯</button></td>
        </tr>`;
      }).join("")}</tbody></table>`:`<div class="empty">${!emps.length?"ยังไม่มีพนักงานในระบบ — กด “เพิ่มพนักงาน” เพื่อเริ่มต้น":q?`ไม่พบพนักงานตามคำค้นหา “${esc(q)}”`:"ไม่มีพนักงานในตัวกรองนี้ — ลองเลือก “ทั้งหมด”"}</div>`;
      $("#pList").querySelectorAll(".p-open").forEach(b=>b.onclick=()=>selectEmployee(b.dataset.emp));
      $("#pList").querySelectorAll(".p-cal").forEach(b=>b.onclick=(e)=>{ e.stopPropagation(); openAttendanceCalendar(b.dataset.emp); });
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
          <table><thead><tr><th>พนักงาน</th><th class="num">ป่วย</th><th class="num">กิจ</th><th class="num">พักร้อน</th><th class="num">อื่นๆ</th></tr></thead>
          <tbody>${rows.length?rows.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td>
            <td class="num">${cell(r.usedSick,q.sick)}</td><td class="num">${cell(r.usedPersonal,q.personal)}</td>
            <td class="num">${cell(r.usedVacation,q.vacation)}</td><td class="num">${fmtInt(r.usedOther||0)}</td></tr>`).join(""):`<tr><td colspan="5"><div class="empty">ไม่มีข้อมูลโควตา</div></td></tr>`}</tbody></table></div>`;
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
    $("#pRefresh").onclick=()=>{ clearApiReadCache(); state.employees=[]; state.empById={}; renderPeople().then(()=>toast("อัปเดตทะเบียนพนักงานแล้ว","good")); };
    $("#pAdd").onclick=()=>employeeDialog(null);
    $("#pDemo").onclick=()=>openThreeMonthPayrollDemo();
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
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">ทะเบียนบุคลากร</div><h2>รายชื่อพนักงาน</h2><p>ค้นหา แก้ไขข้อมูล และจัดการสิทธิ์จากรายการเดียว</p></div><div class="directory-count"><b>${fmtInt(state.employees.length)}</b> รายการ</div></div>
      <div class="panel">
        <div class="head">
          <div class="toolbar"><input type="search" id="empSearch" placeholder="ค้นหา ชื่อ / รหัส / แผนก" style="width:260px"></div>
          <div class="spacer"></div>
          <button class="btn sub" id="expEmpBtn">ส่งออก CSV</button>
          <button class="btn" id="addEmpBtn">+ เพิ่มพนักงาน</button>
        </div>
        <div class="body flush"><table id="empTable">
          <thead><tr><th>พนักงาน</th><th>รหัสผ่าน</th><th>ตำแหน่ง / แผนก</th><th>นโยบายลงเวลา</th><th>สถานะ</th><th data-nosort>จัดการ</th></tr></thead>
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
            return `<code style="font-size:11px">${esc(pw)}</code>`;})()}</td>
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
          {label:"รีเซ็ตรหัสผ่าน", fn:()=>resetPassword(e)},
          ...(canResign()&&(e.status==="active"||e.lastWorkDate)?[{label:e.lastWorkDate?"แก้ไข / ยกเลิกการลาออก…":"พนักงานลาออก…", fn:()=>resignDialog(e)}]:[]),
          ...(e.status==="active"?[{label:"⛔ ปิดใช้งาน", danger:true, fn:()=>deactivate(e)}]:[]),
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
    panel.innerHTML=`<div class="notice blue"><b>การยืนยันข้อมูลจาก PWA พร้อมใช้งานหลังอัปเดต Backend</b><br><span class="sub">ระบบหลังบ้านที่เชื่อมต่ออยู่ยังเป็นรุ่นเก่า จึงไม่แสดงคิวที่อาจทำงานไม่ครบ</span></div>`;
    return;
  }
  try{
    const data=await api("admin_list_identity_requests"); const rows=data.requests||[];
    if(!rows.length){ panel.innerHTML=""; return; }
    panel.innerHTML=`<section class="panel" style="border-left:3px solid var(--amber)"><div class="head"><div><h2>ยืนยันข้อมูลพนักงาน</h2><span class="sub">ข้อมูลจาก PWA ต้องอนุมัติก่อนบันทึกทะเบียนจริง</span></div><div class="spacer"></div><span class="badge amber">${fmtInt(rows.length)} รอตรวจ</span></div><div class="body flush"><table><thead><tr><th>พนักงาน</th><th>เลขบัตรประชาชน</th><th>เบอร์โทรศัพท์</th><th>ส่งเมื่อ</th><th></th></tr></thead><tbody>${rows.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td><td style="font-variant-numeric:tabular-nums">${esc(r.nationalId)}</td><td>${esc(r.phone||"—")}</td><td>${fmtDateTime(r.submittedAt)}</td><td><div class="row-actions"><button class="btn ok sm" data-id-ok="${esc(r.requestId)}">อนุมัติ</button><button class="btn danger sm" data-id-no="${esc(r.requestId)}">ปฏิเสธ</button></div></td></tr>`).join("")}</tbody></table></div></section>`;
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
    showSecret("ออกรหัสผ่านใหม่แล้ว", [["Employee ID", employeeId],["รหัสผ่าน", data.temporaryPassword]], "แจ้งรหัสนี้ให้พนักงาน · ระบบจำไว้ถาวร");
    softReload();
  }catch(err){ toast(err.message,"bad"); }
}

async function employeeOnboardingDialog(){
  const draft={name:"",role:"Employee",department:"",nationalId:"",phone:"",password:"",locationRequired:true,kind:"",taxId:"",wht:"3",payBasis:"monthly",baseRate:"",standardHours:"8",otEnabled:true,otMultiplier:"1.5",daysPerMonth:"30"};
  const readIdentity=()=>{
    draft.name=$("#obName").value.trim(); draft.role=$("#obRole").value.trim()||"Employee";
    draft.department=$("#obDept").value.trim();
    draft.nationalId=$("#obNationalId").value.replace(/[^0-9]/g,""); draft.phone=$("#obPhone").value.trim();
    draft.password=$("#obPass").value.trim(); draft.locationRequired=$("#obLoc").checked;
    draft.taxId=$("#obTaxId").value.replace(/[^0-9]/g,""); draft.wht=$("#obWht").value;
    return draft.name;
  };
  const showIdentity=()=>{
    const body=el(`<div><div class="flow-steps"><span class="step"><span class="n">1</span>ข้อมูลบัญชี</span><span class="line"></span><span class="step"><span class="n">2</span>เงินเดือนและ OT</span></div><div class="notice blue">ระบบจะออกรหัสพนักงาน PPP ให้อัตโนมัติ · เลขบัตรประชาชนและเบอร์โทรเว้นไว้ก่อนให้พนักงานยืนยันเองใน PWA ได้</div></div>`);
    body.append(field("ชื่อ-นามสกุล",`<input id="obName" type="text" value="${esc(draft.name)}" autocomplete="name" required>`));
    const kinds=el(`<div class="field"><label id="obKindLabel">ประเภท</label><div class="ob-kinds" role="group" aria-labelledby="obKindLabel">${[["daily","รายวัน","จ่ายตามวันที่มาทำงาน"],["monthly","รายเดือน","เงินเดือนเท่ากันทุกเดือน"],["outsource","Outsource","ผู้รับเหมา · หัก ณ ที่จ่าย ออกเป็นบิล"]].map(k=>`<button type="button" data-ob-kind="${k[0]}" aria-pressed="${draft.kind===k[0]}"><b>${k[1]}</b><small>${k[2]}</small></button>`).join("")}</div></div>`);
    const outs=el(`<div class="grid2 ob-outs"${draft.kind==="outsource"?"":" hidden"}><div class="field"><label for="obTaxId">เลขผู้เสียภาษี (ถ้ามี)</label><input id="obTaxId" inputmode="numeric" maxlength="17" value="${esc(draft.taxId)}" placeholder="13 หลัก"></div><div class="field"><label for="obWht">หัก ณ ที่จ่าย (%)</label><input id="obWht" type="number" min="0" max="15" step="0.5" value="${esc(draft.wht)}"><small>0 = ไม่หัก · ไม่หักประกันสังคม</small></div></div>`);
    kinds.querySelectorAll("[data-ob-kind]").forEach(b=>b.onclick=()=>{ if(draft.kind!==b.dataset.obKind){ draft.kind=b.dataset.obKind; draft.payBasis=draft.kind==="monthly"?"monthly":"daily"; } kinds.querySelectorAll("[data-ob-kind]").forEach(x=>x.setAttribute("aria-pressed",String(x===b))); outs.hidden=draft.kind!=="outsource"; });
    body.append(kinds,outs);
    const identity=el(`<div class="grid2"></div>`); identity.append(field("เลขบัตรประชาชน (ถ้ามี)",`<input id="obNationalId" type="text" inputmode="numeric" maxlength="17" value="${esc(draft.nationalId)}" placeholder="13 หลัก">`,"เว้นไว้ก่อนได้ แล้วค่อยให้พนักงานยืนยันใน PWA"),field("เบอร์โทรศัพท์ (ถ้ามี)",`<input id="obPhone" type="tel" maxlength="20" value="${esc(draft.phone)}" placeholder="เช่น 0812345678">`)); body.append(identity);
    const grid=el(`<div class="grid2"></div>`); grid.append(field("ตำแหน่ง",`<input id="obRole" type="text" value="${esc(draft.role)}">`),field("แผนก",`<input id="obDept" type="text" value="${esc(draft.department)}">`)); body.append(grid);
    body.append(el(`<div class="notice blue">จุดเช็กอินเป็นนโยบายของบริษัท จัดการได้ที่หน้า “ตั้งค่า” และใช้กับพนักงานทุกคนที่เปิดบังคับ GPS</div>`));
    body.append(field("รหัสผ่านเริ่มต้น",`<input id="obPass" type="text" value="${esc(draft.password)}" autocomplete="new-password" placeholder="เว้นว่างให้ระบบสุ่ม">`,`แจ้ง Employee ID และรหัสนี้ให้พนักงานเพื่อเข้า PWA`));
    body.append(el(`<label class="check"><input type="checkbox" id="obLoc" ${draft.locationRequired?"checked":""}> บังคับ GPS ตอนเช็กอิน</label>`));
    const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
    const next=el(`<button class="btn">ต่อไป: ตั้งค่าค่าจ้าง</button>`); next.onclick=()=>{ if(!readIdentity()){toast("กรอกชื่อพนักงานก่อน","bad");return;} if(!draft.kind){toast("เลือกประเภท: รายวัน รายเดือน หรือ Outsource","bad");return;} if(draft.kind==="outsource"){ if(draft.taxId&&!validThaiId(draft.taxId)){fieldBad("#obTaxId","เลขผู้เสียภาษีไม่ถูกต้อง");return;} const w=Number(draft.wht); if(draft.wht===""||!(w>=0&&w<=15)){fieldBad("#obWht","ต้องอยู่ระหว่าง 0–15%");return;} } if(draft.nationalId&&!/^\d{13}$/.test(draft.nationalId)){toast("เลขบัตรประชาชนต้องมี 13 หลัก หรือเว้นไว้ก่อน","bad");return;} if(draft.nationalId&&!validThaiId(draft.nationalId)){toast("เลขบัตรประชาชนไม่ถูกต้อง (เลขหลักสุดท้ายไม่ตรง) · ตรวจอีกครั้งหรือเว้นไว้ก่อน","bad");return;} if(draft.phone&&!PHONE_RE.test(draft.phone)){toast("รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง · ใช้ตัวเลข 7–20 หลัก เช่น 0812345678","bad");return;} closeModal(); showPay(); };
    openModal("เพิ่มพนักงาน · ขั้นที่ 1 จาก 2",body,[cancel,next]);
  };
  const showPay=()=>{
    const body=el(`<div><div class="flow-steps"><span class="step"><span class="n">1</span>ข้อมูลบัญชี</span><span class="line"></span><span class="step"><span class="n">2</span>กำหนดค่าจ้าง</span></div><div class="notice blue"><b>${esc(draft.name)}</b>${draft.kind==="outsource"?" · Outsource":""}<br><span class="sub">กรอกยอดค่าจ้างตามที่ตกลง</span></div></div>`);
    body.append(field("วิธีจ่ายค่าจ้าง",`<select id="obBasis"><option value="monthly">เงินเดือนรายเดือน</option><option value="daily">ค่าจ้างรายวัน</option><option value="hourly">ค่าจ้างรายชั่วโมง</option></select>`));
    const grid=el(`<div class="grid2"></div>`); grid.append(field(`เงินเดือนต่อเดือน`,`<input id="obRate" type="number" min="0.01" step="0.01" value="${esc(draft.baseRate)}" placeholder="เช่น 18000">`,`<span id="obRateHelp">ยอดก่อนหักต่อเดือน</span>`),field("ชั่วโมงทำงานมาตรฐาน/วัน",`<input id="obHours" type="number" min="1" max="24" step="0.5" value="${esc(draft.standardHours)}">`),field("ตัวคูณ OT",`<input id="obOtMul" type="number" min="1" step="0.25" value="${esc(draft.otMultiplier)}">`),field("วันทำงานต่อเดือน",`<input id="obDays" type="number" min="1" max="31" step="1" value="${esc(draft.daysPerMonth)}">`),field("เริ่มงาน / เริ่มคิดค่าจ้าง",`<input id="obEff" type="date" value="${esc(draft.effectiveFrom||todayISO())}">`,`<span>ค่าจ้างคิดตั้งแต่วันนี้ · วันก่อนหน้าไม่นับเป็นขาดงาน</span>`)); body.append(grid);
    body.append(el(`<div class="notice" id="obPayPreview">กำหนดเงินเดือนรายเดือนก่อนสร้างพนักงาน</div>`));
    body.append(el(`<label class="check"><input type="checkbox" id="obOt" ${draft.otEnabled?"checked":""}> เปิด OT ให้พนักงานคนนี้</label>`));
    const back=el(`<button class="btn sub">ย้อนกลับ</button>`); back.onclick=()=>{ draft.payBasis=$("#obBasis").value; if(draft.kind!=="outsource") draft.kind=draft.payBasis==="monthly"?"monthly":"daily"; draft.baseRate=$("#obRate").value; draft.standardHours=$("#obHours").value; draft.otMultiplier=$("#obOtMul").value; draft.daysPerMonth=$("#obDays").value; draft.otEnabled=$("#obOt").checked; draft.effectiveFrom=$("#obEff").value; closeModal(); showIdentity(); };
    const save=el(`<button class="btn">สร้างพนักงาน</button>`);
    save.onclick=()=>withBtn(save,async()=>{
      const baseRate=Number($("#obRate").value), standardHours=Number($("#obHours").value), otMultiplier=Number($("#obOtMul").value), daysPerMonth=Number($("#obDays").value);
      if(!Number.isFinite(baseRate)||baseRate<=0){fieldBad("#obRate","อัตราค่าจ้างต้องมากกว่า 0 บาท");return;}
      if(!Number.isFinite(standardHours)||standardHours<=0){fieldBad("#obHours","ชั่วโมงทำงานต่อวันต้องมากกว่า 0");return;}
      const effectiveFrom=$("#obEff").value; if(!effectiveFrom){fieldBad("#obEff","เลือกวันที่เริ่มงาน");return;}
      { const warn=rateLooksWrong($("#obBasis").value,baseRate); if(warn&&!confirm(warn)) return; }
      try{
        const created=await api("admin_upsert_employee",{name:draft.name,role:draft.role,department:draft.department,nationalId:draft.nationalId,phone:draft.phone,locationRequired:draft.locationRequired,employmentType:draft.kind==="outsource"?"outsource":"employee",...(draft.kind==="outsource"?{taxId:draft.taxId,outsourceWhtRate:Number(draft.wht)}:{}),password:draft.password,updatedBy:state.reviewer||"Admin"});
        const employeeId=created.employee?.id;
        let payWarning="";
        try{ await api("admin_upsert_pay_rule",{employeeId,payBasis:$("#obBasis").value,baseRate,standardHours,otEnabled:$("#obOt").checked,otMultiplier,daysPerMonth,effectiveFrom,updatedBy:state.reviewer||"Admin"}); }
        catch(err){ payWarning="สร้างบัญชีแล้ว แต่บันทึกเรตค่าจ้างไม่สำเร็จ: "+err.message; }
        closeModal(); await loadEmployees(true); softReload();
        showSecret("สร้างพนักงานพร้อมใช้งาน",[["Employee ID",employeeId||"—"],["รหัสผ่าน",created.initialPassword||draft.password||"—"]],payWarning||"สร้างบัญชีและเรตค่าจ้างแล้ว · แจ้งข้อมูลนี้ให้พนักงานใช้เข้า PWA");
        if(payWarning) toast(payWarning,"bad");
      }catch(err){ toast(err.message,"bad"); }
    });
    openModal("เพิ่มพนักงาน · ขั้นที่ 2 จาก 2",body,[back,save]);
    $("#obBasis").value=draft.payBasis;
    const syncPayCopy=()=>{
      const basis=$("#obBasis").value, rate=Number($("#obRate").value||0);
      const copy={monthly:["เงินเดือนต่อเดือน","ยอดก่อนหักต่อเดือน","เงินเดือน"],daily:["ค่าจ้างต่อวัน","จ่ายตามวันทำงานที่บันทึก","ค่าจ้าง"],hourly:["ค่าจ้างต่อชั่วโมง","จ่ายตามชั่วโมงทำงานที่บันทึก","ค่าจ้าง"]}[basis]||[];
      body.querySelector('label[for="obRate"]').textContent=copy[0]; $("#obRateHelp").textContent=copy[1];
      $("#obPayPreview").innerHTML=rate>0?`<b>${copy[2]}ที่ตั้งไว้ ${fmtBaht(rate)}</b><br><span class="sub">${basis==='monthly'?'ต่อเดือน':'ต่อ'+(basis==='daily'?'วัน':'ชั่วโมง')} · แก้ไขภายหลังได้ที่เมนูค่าจ้างและ OT</span>`:'<span class="sub">กรอกยอดค่าจ้างก่อนสร้างพนักงาน</span>';
    };
    $("#obBasis").onchange=syncPayCopy; $("#obRate").oninput=syncPayCopy; syncPayCopy();
  };
  showIdentity();
}

// Local-only reference data for explaining the pay setup.  It is intentionally
// never sent to the API or database.
function openThreeMonthPayrollDemo(){
  const names=["มนัสวี","กิตติ","พลอย","ธนกร"];
  const body=el(`<div><div class="notice blue">ข้อมูลจำลอง ก.ย.–พ.ย. 2569 · ทำงานจันทร์–ศุกร์ครบทุกวัน<br>ลองเปลี่ยนฐานเงินเดือนเดือน พ.ย. เพื่อดูยอดก่อนหักได้ทันที ไม่มีการบันทึกลงระบบ</div>
    <div style="overflow:auto;margin-top:14px"><table><thead><tr><th>พนักงาน</th><th>ก.ย. · 22 วัน</th><th>ต.ค. · 22 วัน</th><th>พ.ย. · 21 วัน</th><th>รวม 3 เดือน</th></tr></thead>
    <tbody></tbody></table></div><div class="notice" aria-live="polite"></div></div>`);
  const amounts=names.map((_,i)=>15000+3000*i);
  const inputs=names.map((name,i)=>{
    const row=el(`<tr><td>${name} ตัวอย่าง<span class="sub">PPP-000${i+1}</span></td>
      <td>${fmtBaht(amounts[i])}</td><td>${fmtBaht(amounts[i])}</td>
      <td><input type="number" aria-label="เงินเดือน พ.ย. ของ${name}" style="width:108px" min="0.01" step="0.01" required value="${amounts[i]}"></td><td></td></tr>`);
    body.querySelector("tbody").append(row);
    return row.querySelector("input");
  });
  function update(){
    const totals=inputs.map((input,i)=>{
      const total=input.validity.valid ? amounts[i]*2+input.valueAsNumber : NaN;
      input.closest("tr").lastElementChild.textContent=Number.isFinite(total)?fmtBaht(total):"—";
      return total;
    });
    body.querySelector("[aria-live]").textContent=totals.every(Number.isFinite)
      ?"รวมค่าแรงฐาน 4 คน ตลอด 3 เดือน  "+fmtBaht(totals.reduce((a,b)=>a+b,0))
      :"กรอกเงินเดือนมากกว่า 0 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง";
  }
  body.oninput=update; update();
  const close=el('<button class="btn">ปิดตัวอย่าง</button>'); close.onclick=closeModal;
  openModal("ตัวอย่างพนักงาน 4 คน · 3 เดือน",body,[close]);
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
    field("เลขบัตรประชาชน", `<input id="fNationalId" type="text" inputmode="numeric" maxlength="17" value="${esc(emp?.nationalId||"")}" placeholder="13 หลัก">`, "เก็บในหลังบ้าน ไม่แสดงใน PWA"),
    field("เบอร์โทรศัพท์", `<input id="fPhone" type="tel" maxlength="20" value="${esc(emp?.phone||"")}" placeholder="เช่น 0812345678">`),
  );
  body.append(identity);
  body.append(el(`<div class="notice blue">จุดเช็กอินจัดการรวมที่หน้า “ตั้งค่า” ไม่ต้องกำหนดรายพนักงาน</div>`));
  body.append(field(isEdit?"รหัสผ่าน":"รหัสผ่านเริ่มต้น (ถ้าต้องการ)", `<input id="fPw" type="text" value="${esc(emp?.password||"")}" autocomplete="new-password" placeholder="${isEdit?"เว้นว่าง = ไม่เปลี่ยนรหัส":"เว้นว่าง = ระบบสุ่มให้"}">`,
    isEdit?"โหมดใช้งานง่าย: รหัสผ่านที่เก็บใน Google Sheet แสดงได้และแก้ไขได้ที่นี่":"ระบบจะแสดงรหัสที่สุ่มให้และบันทึกเป็นข้อความปกติใน Google Sheet"));
  const outs=emp?.employmentType==="outsource";
  const typeBox=el(`<div class="grid2"><div class="field"><label for="fEmpType">ประเภทการจ้าง</label><select id="fEmpType"><option value="employee">พนักงาน</option><option value="outsource" ${outs?"selected":""}>Outsource (จ้างทำของ / ผู้รับเหมา)</option></select></div>
    <div class="field outs-only" ${outs?"":"hidden"}><label for="fTaxId">เลขผู้เสียภาษี (13 หลัก)</label><input id="fTaxId" inputmode="numeric" maxlength="17" value="${esc(emp?.taxId||"")}"></div>
    <div class="field outs-only" ${outs?"":"hidden"}><label for="fWht">หัก ณ ที่จ่าย (%) · 0 = ไม่หัก</label><input id="fWht" type="number" min="0" max="15" step="0.5" value="${emp?.outsourceWhtRate??3}"></div>
    <div class="field outs-only sub" ${outs?"":"hidden"} style="align-self:end">Outsource: ใช้ลงเวลา ลา OT เบิก เบี้ยขยันเหมือนพนักงาน · ไม่หักประกันสังคม · ออกเป็นบิลค่าจ้าง</div></div>`);
  body.append(typeBox);
  typeBox.querySelector("#fEmpType").onchange=e=>typeBox.querySelectorAll(".outs-only").forEach(x=>x.hidden=e.target.value!=="outsource");
  const chk=el(`<label class="check"><input type="checkbox" id="fLoc" ${(!emp||emp.locationRequired)?"checked":""}> บังคับ GPS ตอนเช็กอิน</label>`);
  body.append(chk);
  if(isEdit){
    const st=el(`<label class="check"><input type="checkbox" id="fActive" ${emp.status==="active"?"checked":""}> พนักงานใช้งานอยู่ (active)</label>`);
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
    if(isEdit){ fields.employeeId=emp.id; fields.status=$("#fActive").checked?"active":"inactive"; }
    try{
      const data=await api("admin_upsert_employee", fields);
      closeModal();
      await loadEmployees(true); softReload();
      if(!isEdit && data.initialPassword) showSecret("สร้างพนักงานสำเร็จ",
        [["Employee ID", data.employee?.id||""],["รหัสผ่าน", data.initialPassword]],
        "แสดงรหัสครั้งนี้เท่านั้น หากลืม ให้ผู้ดูแลรีเซ็ตรหัสใหม่");
      else toast("บันทึกพนักงานแล้ว","good");
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal(isEdit?`แก้ไข ${emp.name}`:"เพิ่มพนักงานใหม่", body, [cancel, save]);
}

async function resetPassword(emp){
  if(!await confirmDialog("ตั้งรหัสผ่านใหม่", `สุ่มรหัสผ่านใหม่ให้ <b>${esc(emp.name)}</b> (${esc(emp.id)})?<br>พนักงานต้องใช้รหัสใหม่นี้ในการเข้าสู่ระบบครั้งถัดไป<br><span class="sub">หรือกด “แก้ไข” เพื่อตั้งรหัสที่ต้องการเองก็ได้</span>`, {okText:"สุ่มรหัสใหม่"})) return;
  try{
    const data=await api("admin_reset_employee_password",{employeeId:emp.id});
    showSecret("ตั้งรหัสผ่านใหม่แล้ว", [["Employee ID", emp.id],["รหัสผ่าน", data.temporaryPassword]],
      "แสดงรหัสครั้งนี้เท่านั้น หากลืม ให้ผู้ดูแลรีเซ็ตรหัสใหม่");
  }catch(err){ toast(err.message,"bad"); }
}

// Resignation: pick the last working day, see the final pay before saving.
// Pay runs to that day, the last pay collects what is left of each advance
// (as far as it covers), and locking that period deactivates the employee.
const canResign=()=>["owner","manager"].includes(state.role);
async function resignDialog(emp){
  const firstOfMonth=d=>d.slice(0,8)+"01", lastOfMonth=d=>{ const [y,m]=d.split("-").map(Number); const p2=n=>String(n).padStart(2,"0"); return `${y}-${p2(m)}-${p2(new Date(y,m,0).getDate())}`; };
  const body=el(`<div class="resign-dialog">
    <p style="margin:0 0 12px;line-height:1.6">ระบบจะคิดค่าจ้าง<b>ถึงวันทำงานวันสุดท้าย</b> วันหลังจากนั้นไม่นับเป็นขาดงาน · เงินเบิกที่ค้างจะ<b>หักทั้งหมดจากค่าจ้างงวดสุดท้าย</b>เท่าที่ค่าจ้างพอ · เมื่อล็อกงวดนั้นแล้ว ระบบปิดใช้งานพนักงานให้อัตโนมัติ</p>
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
        <div class="sub" style="margin-top:6px">ยอดประมาณการ · ยอดจริงตามวันล็อกงวด · จ่ายพร้อมรอบเงินเดือนปกติ</div>`;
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
async function deactivate(emp){
  if(!await confirmDialog("ปิดใช้งานพนักงาน", `ปิดใช้งาน <b>${esc(emp.name)}</b>?<br>ประวัติเวลางาน เงินเดือน และ audit จะยังอยู่ครบ`, {danger:true, okText:"ปิดใช้งาน"})) return;
  try{
    await api("admin_upsert_employee",{employeeId:emp.id, name:emp.name, role:emp.role||"Employee",
      department:emp.department||"", status:"inactive", locationRequired:emp.locationRequired, updatedBy:state.reviewer||"Admin"});
    await loadEmployees(true); softReload(); toast("ปิดใช้งานแล้ว","good");
  }catch(err){ toast(err.message,"bad"); }
}

async function deleteEmployee(emp){
  if(state.role!=="owner"){ toast("เฉพาะ Owner เท่านั้นที่ลบพนักงานถาวรได้", "bad"); return; }
  if(!hasBackendCapability("employeeDelete")){ toast("ลบถาวรรอ deploy Backend รุ่นปัจจุบัน — ตอนนี้ใช้ “ปิดใช้งาน” ได้ตามปกติ", "bad"); return; }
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
  const body=el(`<div><div class="notice bad"><b>ลบถาวร</b> จะลบบัญชี เรตค่าจ้าง${logs?` และบันทึกเข้า-ออกงาน <b>${fmtInt(logs)} รายการ</b>`:""}ของคนนี้ · กู้คืนไม่ได้</div>
    <p style="line-height:1.6;margin:12px 0 8px">พิมพ์รหัส <b>${esc(emp.id)}</b> และ<b>รหัสผ่านผู้ดูแล</b>เพื่อยืนยันการลบ <b>${esc(emp.name)}</b></p></div>`);
  body.append(field("ยืนยันรหัสพนักงาน", `<input id="deleteEmployeeId" type="text" autocomplete="one-time-code" spellcheck="false" placeholder="${esc(emp.id)}">`));
  body.append(field("รหัสผ่านผู้ดูแล", `<input id="deleteAdminPw" type="password" autocomplete="off" placeholder="รหัสผ่านของคุณ">`));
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

function showSecret(title, rows, hint){
  const body=el(`<div></div>`);
  rows.forEach(([k,v])=>body.append(el(`<div class="secretbox"><b>${esc(k)}</b><div class="v">${esc(v)}</div></div>`)));
  if(hint) body.append(el(`<div class="notice" style="margin-top:14px">${esc(hint)}</div>`));
  const copy=el(`<button class="btn sub">คัดลอกรหัส</button>`);
  copy.onclick=()=>{ navigator.clipboard?.writeText(rows.map(r=>r[1]).join(" ")); toast("คัดลอกแล้ว"); };
  const ok=el(`<button class="btn">เรียบร้อย</button>`); ok.onclick=closeModal;
  openModal(title, body, [copy, ok]);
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
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">ศูนย์ตัดสินใจ</div><h2>คำขอที่รอการพิจารณา</h2><p>อนุมัติ OT ก่อนจึงนำยอดเข้ารอบเงินเดือนได้</p></div><div class="directory-count"><b>${fmtInt(pendL.length+pendT.length)}</b> รายการ</div></div>
      <div class="notice blue">อนุมัติที่นี่เพื่อเก็บผลการตัดสินใจแยกจากเวลาเข้า–ออก · ผู้อนุมัติ: <b>${esc(state.reviewer||"Admin")}</b></div>
      ${pendT.length?`<div class="approval-queue-note"><i></i><span><b>มี OT รออนุมัติ ${fmtInt(pendT.length)} รายการ</b> — ยอดเหล่านี้จะยังไม่ถูกรวมใน Payroll จนกว่าจะอนุมัติ</span></div>`:""}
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
          <div class="body flush"><table id="quotaTable"><thead><tr><th>พนักงาน</th><th class="num">ป่วย</th><th class="num">กิจ</th><th class="num">พักร้อน</th><th class="num">อื่นๆ</th></tr></thead>
          <tbody id="quotaRows"><tr><td colspan="5"><div class="empty">กำลังโหลด…</div></td></tr></tbody></table></div>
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
        <td class="num">${cell(r.usedVacation,q.vacation)}</td><td class="num">${fmtInt(r.usedOther)}</td></tr>`).join("")
        : `<tr><td colspan="5"><div class="empty">ไม่มีข้อมูล</div></td></tr>`;
      attachSort($("#quotaTable"));
    }).catch(()=>{ const tb=$("#quotaRows"); if(tb) tb.innerHTML=`<tr><td colspan="5"><div class="empty">โหลดโควตาไม่ได้ (ต้อง deploy backend ใหม่)</div></td></tr>`; });
    $("#addOtBtn").onclick=()=>addOvertimeDialog();
    const bulk=$("#bulkApproveOt"); if(bulk) bulk.onclick=()=>bulkApproveOt(pendT);
  }catch(err){ errorBox(node, err, renderApprovals); }
}

async function bulkApproveOt(requests){
  const body=el(`<div><div class="notice blue">อนุมัติพร้อมกันได้ไม่เกิน 100 รายการ · ระบบจะตรวจงวดล็อกและวันตัดรอบ OT ทุกครั้งก่อนบันทึก</div><div id="bulkOtRows"></div></div>`);
  const rows=$("#bulkOtRows",body); rows.innerHTML=requests.map(r=>`<label class="check" style="display:flex;margin:10px 0"><input type="checkbox" value="${esc(r.requestId)}" checked><span><b>${esc(empName(r.employeeId))}</b> · ${fmtDate(r.workDate)} · ${fmtHours(r.requestedMinutes)}<br><small class="sub">${esc(r.reason||"—")}</small></span></label>`).join("");
  body.append(field("หมายเหตุการอนุมัติ (ไม่บังคับ)",`<input id="bulkOtNote" maxlength="500" placeholder="เช่น ตรวจหลักฐานแล้ว">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`);cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">อนุมัติรายการที่เลือก</button>`);ok.onclick=()=>withBtn(ok,async()=>{const ids=[...body.querySelectorAll('input[type=checkbox]:checked')].map(x=>x.value);if(!ids.length){toast("เลือกรายการ OT ก่อน","bad");return;}try{const r=await api("admin_review_time_requests_bulk",{requestIds:ids,decision:"approved",reviewerNote:$("#bulkOtNote",body).value.trim()});closeModal();toast(r.message||"อนุมัติ OT แล้ว","good");renderApprovals();refreshApprovalBadge();}catch(err){toast(err.message,"bad");}});
  openModal("อนุมัติ OT หลายรายการ",body,[cancel,ok]);
}

// Add a named item to this unlocked run (owner 2026-12-20): e.g. an outsource
// event fee. Each item is its own row on the slip/bill; WHT/SSO follow the run.
function addRunItemDialog(period, employeeId){
  // Items already on this run: delete to remove, or delete and add again to edit.
  const cur=((lastPreview?.lines||[]).find(x=>x.employeeId===employeeId)?.adjustmentItems)||[];
  const curHtml=cur.length?`<div class="field"><label>รายการในงวดนี้</label><div class="run-items">${cur.map(i=>`<div class="run-item"><span>${esc(i.label)}</span><b>${i.type==="earning"?"+":"−"}${fmtBaht(i.amount)}</b>${i.id?`<button type="button" class="btn sub sm" data-del-item="${esc(i.id)}">ลบ</button>`:""}</div>`).join("")}</div><span class="sub">แก้ไข = ลบแล้วเพิ่มใหม่</span></div>`:"";
  const body=el(`<div><div class="notice blue">${esc(empName(employeeId))} · งวด ${fmtDate(period.start)} – ${fmtDate(period.end)} · แสดงเป็นรายการแยกในบิล/สลิป</div>${curHtml}
    <div class="field"><label for="riLabel">ชื่อรายการ</label><input id="riLabel" maxlength="120" placeholder="เช่น งาน Event เปิดตัวสินค้า 24 ธ.ค." required></div>
    <div class="grid2"><div class="field"><label for="riType">ประเภท</label><select id="riType"><option value="earning">เพิ่มเงิน</option><option value="deduction">หักเงิน</option></select></div>
    <div class="field"><label for="riAmount">จำนวนเงิน (บาท)</label><input id="riAmount" type="number" min="0.01" step="0.01" required></div></div></div>`);
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  const save=el('<button class="btn ok">เพิ่มรายการ</button>');
  save.onclick=()=>withBtn(save,async()=>{
    const label=$("#riLabel",body).value.trim(), amount=Number($("#riAmount",body).value);
    if(!label||!(amount>0)) return toast("กรอกชื่อรายการและจำนวนเงิน","bad");
    try{ await api("admin_create_payroll_adjustment",{employeeId,targetStart:period.start,targetEnd:period.end,type:$("#riType",body).value,amount,reason:label}); closeModal(); toast("เพิ่มรายการแล้ว","good"); await refreshPayrollPreviewInPlace(); }
    catch(err){ toast(err.message,"bad"); }
  });
  body.querySelectorAll("[data-del-item]").forEach(b=>b.onclick=()=>withBtn(b,async()=>{
    try{ await api("admin_delete_payroll_adjustment",{adjustmentId:b.dataset.delItem}); b.closest(".run-item").remove(); toast("ลบรายการแล้ว","good"); await refreshPayrollPreviewInPlace(); }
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
    <div class="field" style="margin-top:8px"><label><input type="checkbox" id="bpAll" checked> เลือกทั้งหมด (${emps.length} คน)</label>
      <div class="bp-list" style="max-height:260px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px">${emps.map(e=>`<label class="check" style="display:flex;gap:8px;padding:3px 0"><input type="checkbox" data-bp="${esc(e.id)}" checked> ${esc(e.name)} <span class="sub">${esc(e.id)}</span></label>`).join("")}</div></div>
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
async function addPayrollAdjustmentDialog(){
  await loadEmployees().catch(()=>{}); const start=$("#pStart")?.value,end=$("#pEnd")?.value;
  const opts=(state.employees||[]).filter(e=>e.status==="active").map(e=>`<option value="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</option>`).join("");
  const body=el(`<div><div class="notice blue">ใช้สำหรับชดเชยหรือหักใน<b>งวดที่ยังไม่ล็อก</b> โดยไม่แก้ไขสลิปของงวดก่อน</div><div class="grid2"><div class="field"><label>พนักงาน</label><select id="adjEmp">${opts}</select></div><div class="field"><label>ประเภท</label><select id="adjType"><option value="earning">เพิ่มเงิน</option><option value="deduction">หักเงิน</option></select></div><div class="field"><label>จำนวนเงิน (บาท)</label><input id="adjAmount" type="number" min="0.01" step="0.01"></div><div class="field"><label>งวดปลายทาง</label><input id="adjPeriod" type="month" value="${esc((start||todayISO()).slice(0,7))}"></div></div></div>`);
  body.append(field("เหตุผล",`<input id="adjReason" maxlength="500" placeholder="เช่น ชดเชย OT รอบก่อนที่ปิดงวดแล้ว">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`);cancel.onclick=closeModal;const save=el(`<button class="btn ok">บันทึกรายการปรับ</button>`);
  save.onclick=()=>withBtn(save,async()=>{const r=payrollMonthRange($("#adjPeriod",body).value);const amount=Number($("#adjAmount",body).value);if(!r||!(amount>0)||!$("#adjReason",body).value.trim()){toast("กรอกงวด จำนวนเงิน และเหตุผลให้ครบ","bad");return;}try{await api("admin_create_payroll_adjustment",{employeeId:$("#adjEmp",body).value,targetStart:r.start,targetEnd:r.end,type:$("#adjType",body).value,amount,reason:$("#adjReason",body).value.trim()});closeModal();toast("บันทึกรายการปรับยอดงวดถัดไปแล้ว","good");if(start===r.start&&end===r.end)doPreview($("#previewBtn"));}catch(err){toast(err.message,"bad");}});
  openModal("ปรับยอดไปงวดถัดไป",body,[cancel,save]);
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
const payGroupArg=()=>payGroupsOn()?{payGroup:_payGroup}:{};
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
  const w=weeklyPayRange(_payWeekOffset);
  return `<div class="pay-group-tabs" role="tablist" aria-label="กลุ่มการจ่าย">
      <button type="button" role="tab" data-pay-group="monthly" aria-selected="${_payGroup==="monthly"}">${_payWeeklyOn?"พนักงานรายเดือน":"พนักงาน"}</button>
      ${_payWeeklyOn?`<button type="button" role="tab" data-pay-group="daily" aria-selected="${_payGroup==="daily"}">พนักงานรายวัน · จ่ายรายสัปดาห์</button>`:""}
      ${_payHasOutsource?`<button type="button" role="tab" data-pay-group="outsource" aria-selected="${_payGroup==="outsource"}">Outsource</button>`:""}
    </div>
    ${payWeekly()?`<div class="pay-week-bar"><button type="button" class="btn sub sm" data-pay-week="1">‹ สัปดาห์ก่อน</button><b>${esc(w.label)}</b><button type="button" class="btn sub sm" data-pay-week="-1" ${_payWeekOffset<=0?"disabled":""}>สัปดาห์ถัดไป ›</button></div><div class="pay-week-open" id="payWeekOpen"></div>`:""}`;
}
function bindPayGroupBar(){
  const host=$("#payGroupBar"); if(!host) return;
  host.innerHTML=payGroupBarHtml();
  host.querySelectorAll("[data-pay-group]").forEach(b=>b.onclick=async()=>{
    _payGroup=b.dataset.payGroup; try{ sessionStorage.setItem("ppp_pay_group",_payGroup); }catch(_){}
    if(payWeekly()){ _payWeekPicked=false; const g=_payGroup, o=await dueWeekOffset(); if(g!==_payGroup||!b.isConnected) return; _payWeekOffset=o; syncPayrollPeriod(weeklyPayRange(o),"week"); }
    else { const r=payrollRange("previous"); syncPayrollPeriod(r,"previous"); }
    bindPayGroupBar(); void doPreview($("#previewBtn"));
  });
  // Weeks not yet locked (owner 2026-12-21): up to 12 back, from the first
  // weekly run on; click one to open it.
  const openBox=$("#payWeekOpen",host);
  if(openBox) api("admin_list_payrolls").then(d=>{
    const runs=(d.periods||[]).filter(x=>(x.payGroup||"all")==="daily"||(x.payGroup||"all")==="all");
    const first=runs.map(x=>x.startDate).sort()[0]; if(!first) return;
    const open=[]; for(let o=0;o<=12;o++){ const w=weeklyPayRange(o); if(w.start<first) break; if(!runs.some(x=>x.startDate<=w.end&&x.endDate>=w.start)) open.push({o,w}); }
    openBox.innerHTML=open.length?`<span class="sub">ยังไม่ปิด ${open.length} สัปดาห์:</span> ${open.map(x=>`<button type="button" class="btn ${x.o===_payWeekOffset?"":"sub "}sm" data-open-week="${x.o}">${fmtDate(x.w.start)} – ${fmtDate(x.w.end)}</button>`).join(" ")}`:'<span class="badge good">ปิดครบทุกสัปดาห์แล้ว</span>';
    openBox.querySelectorAll("[data-open-week]").forEach(b=>b.onclick=()=>{ _payWeekPicked=true; _payWeekOffset=Number(b.dataset.openWeek); syncPayrollPeriod(weeklyPayRange(_payWeekOffset),"week"); bindPayGroupBar(); void doPreview($("#previewBtn")); });
  }).catch(()=>{});
  host.querySelectorAll("[data-pay-week]").forEach(b=>b.onclick=()=>{
    _payWeekPicked=true; _payWeekOffset=Math.max(0,_payWeekOffset+Number(b.dataset.payWeek));
    const w=weeklyPayRange(_payWeekOffset); syncPayrollPeriod(w,"week");
    bindPayGroupBar(); void doPreview($("#previewBtn"));
  });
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
function defaultPayrollPeriod(reference=todayISO()){
  return "previous";
}
function payrollMonthRange(value){
  const match=String(value||"").match(/^(\d{4})-(\d{2})$/);
  if(!match) return null;
  const year=Number(match[1]), month=Number(match[2]);
  if(month<1||month>12) return null;
  const endDay=new Date(Date.UTC(year,month,0)).getUTCDate();
  const padded=String(month).padStart(2,"0");
  return {start:`${year}-${padded}-01`,end:`${year}-${padded}-${String(endDay).padStart(2,"0")}`,label:`${month}/${year+543} (เต็มเดือน)`};
}
// เลือกงวดเป็นเดือน/ปี พ.ศ. เอง — native <input type=month/date> ถูก browser บังคับแสดงเป็น ค.ศ.
// เสมอ ทำให้ปีปนกันในหน้าจอ.  เราจึงสร้าง <select> เดือน (ชื่อไทย) + ปี (พ.ศ.) ที่คุมข้อความได้.
function payrollMonthYearOptions(selYYYYMM){
  const sel=/^(\d{4})-(\d{2})$/.test(selYYYYMM||"")?selYYYYMM:todayISO().slice(0,7);
  const selY=Number(sel.slice(0,4)), selM=Number(sel.slice(5,7)), nowY=Number(todayISO().slice(0,4));
  let months="",years="";
  for(let i=0;i<12;i++) months+=`<option value="${String(i+1).padStart(2,"0")}"${i+1===selM?" selected":""}>${OTCAL_TH_MON[i]}</option>`;
  for(let y=nowY+1;y>=nowY-4;y--) years+=`<option value="${y}"${y===selY?" selected":""}>${y+543}</option>`;
  return {months,years};
}
// Payroll flow return path (owner review 2026-12-14): remember the period the
// operator is working on so a trip to ตรวจเวลา and back keeps it.
let _payrollLastRange=null, _payrollReturnBanner=false;
function syncPayrollPeriod(range, activeKind=""){
  if(range&&range.start&&range.end){ _payrollLastRange={start:range.start,end:range.end,label:range.label||"",kind:activeKind}; try{ sessionStorage.setItem(PAY_PERIOD_KEY,JSON.stringify(_payrollLastRange)); }catch(_){} }
  const start=$("#pStart"),end=$("#pEnd"),mSel=$("#pMonthSel"),ySel=$("#pYearSel"),label=$("#payrollPeriodLabel");
  if(!start||!end) return;
  start.value=range.start; end.value=range.end;
  const exactMonth=payrollMonthRange(range.start.slice(0,7));
  const isWholeMonth=exactMonth&&exactMonth.start===range.start&&exactMonth.end===range.end;
  if($("#pCustomRange")) $("#pCustomRange").hidden=!!isWholeMonth;
  if(mSel&&ySel){ mSel.value=range.start.slice(5,7); ySel.value=range.start.slice(0,4); }
  const startEcho=$("#pStartEcho"), endEcho=$("#pEndEcho");
  if(startEcho) startEcho.textContent=fmtDate(range.start);
  if(endEcho) endEcho.textContent=fmtDate(range.end);
  if(label) label.textContent=`${fmtDate(range.start)} – ${fmtDate(range.end)}`;
  const head=$("#payPeriodHeadLabel"); if(head) head.textContent=`${fmtDate(range.start)} – ${fmtDate(range.end)}`;
  document.querySelectorAll("[data-payroll-period]").forEach(button=>button.classList.toggle("active",button.dataset.payrollPeriod===activeKind));
}
// Step 1 of payroll: the admin sets the pay period (from – to) before anything
// is calculated. Remembered for the browser session; "เปลี่ยนงวด" reopens it.
const PAY_PERIOD_KEY="ppp_pay_period";
function savedPayPeriod(){ try{ const v=JSON.parse(sessionStorage.getItem(PAY_PERIOD_KEY)||"null"); return v&&/^\d{4}-\d{2}-\d{2}$/.test(v.start)&&/^\d{4}-\d{2}-\d{2}$/.test(v.end)&&v.start<=v.end?v:null; }catch(_){ return null; } }
function payPeriodDialog(current){
  return new Promise(resolve=>{
    let done=false; const finish=v=>{ if(done) return; done=true; resolve(v); };
    const t=todayISO(), y=+t.slice(0,4), m=+t.slice(5,7);
    const iso=(yy,mm,dd)=>`${yy}-${String(mm).padStart(2,"0")}-${String(dd).padStart(2,"0")}`;
    const lastOf=(yy,mm)=>new Date(Date.UTC(yy,mm,0)).getUTCDate();
    const pv=new Date(Date.UTC(y,m-2,1)), py=pv.getUTCFullYear(), pmo=pv.getUTCMonth()+1;
    const presets=[
      ["เดือนก่อนเต็มเดือน",iso(py,pmo,1),iso(py,pmo,lastOf(py,pmo))],
      ["เดือนนี้ 1 – วันนี้",iso(y,m,1),t],
      ["ครึ่งแรกเดือนนี้ 1–15",iso(y,m,1),iso(y,m,15)],
      ["ครึ่งหลังเดือนก่อน 16–สิ้นเดือน",iso(py,pmo,16),iso(py,pmo,lastOf(py,pmo))],
      ["ครึ่งแรกเดือนก่อน 1–15",iso(py,pmo,1),iso(py,pmo,15)],
    ];
    const cur=current||{start:presets[0][1],end:presets[0][2]};
    const body=el(`<div class="pay-period-dlg">
      <p class="sub" style="margin:0 0 12px">เลือกช่วงวันที่ของงวดนี้ก่อน ระบบจะคิดเวลาเข้า–ออก OT การขาด/ลา เบี้ยขยัน และการหักเงินเบิก เฉพาะช่วงนี้</p>
      <div class="pay-period-presets" role="group" aria-label="งวดที่ใช้บ่อย">${presets.map(([l,a,b],i)=>`<button type="button" class="btn sub sm" data-pp="${i}">${esc(l)}<small>${fmtDate(a)} – ${fmtDate(b)}</small></button>`).join("")}</div>
      <div class="grid2" style="margin-top:14px"><div class="field"><label for="ppStart">ตั้งแต่วันที่</label><input id="ppStart" type="date" value="${cur.start}"></div><div class="field"><label for="ppEnd">ถึงวันที่</label><input id="ppEnd" type="date" value="${cur.end}"></div></div>
      <div class="notice blue" id="ppSummary" role="status"></div></div>`);
    const ok=el('<button class="btn">ใช้งวดนี้และคำนวณ</button>'), cancel=el('<button class="btn sub">ยกเลิก</button>');
    const sEl=body.querySelector("#ppStart"), eEl=body.querySelector("#ppEnd"), sum=body.querySelector("#ppSummary");
    const upd=()=>{
      const a=sEl.value,b=eEl.value; const bad=!a||!b||a>b;
      ok.disabled=bad;
      body.querySelectorAll("[data-pp]").forEach(btn=>{ const [,pa,pb]=presets[+btn.dataset.pp]; btn.classList.toggle("active",pa===a&&pb===b); });
      if(bad){ sum.className="notice amber"; sum.textContent="วันที่เริ่มต้องไม่หลังวันที่สิ้นสุด"; return; }
      const days=Math.round((Date.parse(b)-Date.parse(a))/864e5)+1;
      const future=b>t?" · มีวันที่ยังมาไม่ถึง ยอดเป็นประมาณการและยังล็อกงวดไม่ได้จนถึงวันสุดท้าย":"";
      sum.className="notice "+(future?"amber":"blue"); sum.textContent=`งวด ${fmtDate(a)} – ${fmtDate(b)} · ${days} วัน${future}`;
    };
    body.querySelectorAll("[data-pp]").forEach(btn=>btn.onclick=()=>{ const [,a,b]=presets[+btn.dataset.pp]; sEl.value=a; eEl.value=b; upd(); });
    sEl.oninput=eEl.oninput=upd; upd();
    cancel.onclick=()=>{ closeModal(); finish(null); };
    ok.onclick=()=>{ const v={start:sEl.value,end:eEl.value,label:"",kind:""}; finish(v); closeModal(); };
    openModal("ตั้งงวดคิดเงินเดือน",body,[cancel,ok]);
    modalCloseHook=()=>finish(null);
  });
}
async function choosePayPeriod(){
  const v=await payPeriodDialog(_payrollLastRange||savedPayPeriod());
  if(!v) return false;
  try{ sessionStorage.setItem(PAY_PERIOD_KEY,JSON.stringify(v)); }catch(_){}
  syncPayrollPeriod(v,"");
  void doPreview($("#previewBtn"));
  return true;
}
function applyPayrollPeriod(kind){
  const range=payrollRange(kind);
  syncPayrollPeriod(range,kind);
  void doPreview($("#previewBtn"));
}
async function renderPayroll(){
  const node=$("#page-payroll");
  _payrollReturnBanner=false;
  setRouteShell(node,"payroll");
  const initialKind=defaultPayrollPeriod(), current=payrollRange(initialKind), t=current.end, first=current.start;
  const moOpts=payrollMonthYearOptions(first.slice(0,7));
  const periodHint=_payrollLastRange?"ตรวจสอบช่วงวันที่ก่อนออกเอกสาร":"เปิดงวดเดือนก่อนเต็มเดือนให้แล้ว · เลือกเดือนได้ทันที หรือกำหนดช่วงเองได้";
  node.innerHTML=`
    ${groupTabsHtml("payroll")}
    <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">ศูนย์เงินเดือน</div><h2>สลิปเงินเดือนและบิลค่าจ้าง</h2><p>เลือกงวด → ตรวจ Timesheet รายคน → ออกเอกสาร</p></div><div class="pay-period-head"><span>งวดเงินเดือน</span><b id="payPeriodHeadLabel">${fmtDate(first)} – ${fmtDate(t)}</b><button type="button" class="btn sm" id="changePayPeriod">เปลี่ยนงวด</button></div></div>
    <div id="payGroupBar" class="pay-group-bar"></div>
    <div class="payroll-control-desk">
    <section class="payroll-workbench finance-workbench compact" aria-label="กำหนดงวดเงินเดือน">
      <div><div class="payroll-kicker"><i></i>งวดเงินเดือน</div><p style="margin:3px 0 0;font-size:12px;color:var(--muted)">${periodHint}</p></div>
      <div class="payroll-period"><div class="period-presets" role="group" aria-label="เลือกงวด"><button class="${initialKind==="current"?"active":""}" data-payroll-period="current">1–วันนี้</button><button class="${initialKind==="previous"?"active":""}" data-payroll-period="previous">เดือนก่อนเต็มเดือน</button></div><label class="payroll-month-picker">เลือกเดือน (พ.ศ.)<span class="th-month-pick"><select id="pMonthSel">${moOpts.months}</select><select id="pYearSel">${moOpts.years}</select></span></label><button type="button" class="payroll-custom-toggle" id="pCustomToggle">กำหนดช่วงเอง ▾</button><div class="payroll-custom-range" id="pCustomRange" hidden><label>เริ่ม<input type="date" id="pStart" value="${first}"><small class="th-date-echo" id="pStartEcho">${fmtDate(first)}</small></label><label>สิ้นสุด<input type="date" id="pEnd" value="${t}"><small class="th-date-echo" id="pEndEcho">${fmtDate(t)}</small></label></div><button class="btn sub sm" id="previewBtn">คำนวณงวด</button><button class="btn sub sm" id="addPayrollAdjustment">ปรับยอดงวดนี้</button><button class="btn sub sm" id="bulkPayItems">เพิ่ม/หักหลายคน</button><button class="btn sm" id="autoCheckRun" title="ตรวจทุกคนในงวดนี้ครั้งเดียว">ตรวจทั้งงวด</button><small class="payroll-period-label" id="payrollPeriodLabel">${esc(current.label)}</small></div>
    </section>
    <section class="payroll-flow" id="payrollFlow" aria-label="ขั้นตอนการออกเอกสาร"><button type="button" class="payroll-flow-step active" data-flow-focus="period"><span>1</span><div><b>เลือกงวด</b><small>กำหนดวันเริ่มและสิ้นสุด</small></div></button><button type="button" class="payroll-flow-step" data-flow-nav="owner"><span>2</span><div><b>ตรวจเวลา</b><small>แก้เวลาที่ขาดและตรวจ OT ก่อนออกเอกสาร · เปิดหน้าตรวจเวลา</small></div></button><button type="button" class="payroll-flow-step" data-flow-focus="result"><span>3</span><div><b>ตรวจยอด</b><small>ตรวจและปรับยอดรายคน</small></div></button><button type="button" class="payroll-flow-step" id="flowIssue" disabled><span>4</span><div><b>ออกเอกสาร</b><small>พร้อมเมื่อไม่มีรายการค้าง</small></div></button></section>
    </div>
    <div id="payrollCashHero"></div>
    <section class="payroll-summary" id="payrollSummary"><div class="payroll-loading">กำลังคำนวณงวดปัจจุบัน…</div></section>
    <div class="notice">สุทธิที่แสดงคือ <b>ยอดโอนจริง</b> — รายได้รวม − เบิกล่วงหน้า − ประกันสังคม − <b>ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1)</b> − หักอื่นๆ · คำนวณภาษีแบบขั้นบันไดแล้ว</div>
    <div class="panel"><div class="head"><h2>รายละเอียดงวดและเอกสาร</h2><span class="sub" style="margin-left:8px">ตรวจความครบถ้วนก่อนออกเอกสาร</span></div>
      <div class="body flush" id="previewResult"></div>
    </div>
    <div class="panel"><div class="head"><h2>งวดที่ล็อกแล้ว</h2><span class="sub" style="margin-left:8px">ตรวจงวด / ออกเอกสาร · บันทึกการจ่ายเงิน · ปลดล็อก (owner, งวดที่ยังไม่จ่าย)</span></div>
      <div class="body flush" id="histResult"><div class="empty">กำลังโหลด…</div></div>
    </div>`;
  void loadPayrollHistory();
  $("#previewBtn").onclick=e=>doPreview(e.target);
  $("#addPayrollAdjustment").onclick=()=>addPayrollAdjustmentDialog();
  $("#bulkPayItems").onclick=()=>bulkPayItemsDialog();
  $("#autoCheckRun").onclick=()=>autoCheckRunDialog();
  const chooseStaff=el('<button class="btn sub" id="acPickStaff">เลือกกลุ่ม / รายคน</button>');
  $("#autoCheckRun").after(chooseStaff);
  chooseStaff.onclick=()=>lastPreview?.period?acChoose(lastPreview.period,null):toast("คำนวณงวดก่อนเลือกพนักงาน","bad");
  node.querySelectorAll("[data-payroll-period]").forEach(b=>b.onclick=()=>applyPayrollPeriod(b.dataset.payrollPeriod));
  const onMonthYear=()=>{
    const range=payrollMonthRange(`${$("#pYearSel").value}-${$("#pMonthSel").value}`);
    if(!range) return;
    syncPayrollPeriod(range);
    void doPreview($("#previewBtn"));
  };
  $("#pMonthSel").onchange=onMonthYear;
  $("#pYearSel").onchange=onMonthYear;
  $("#pCustomToggle").onclick=()=>{ const box=$("#pCustomRange"); if(box){ box.hidden=!box.hidden; } };
  node.querySelectorAll("[data-flow-focus]").forEach(button=>button.onclick=()=>{
    const target=button.dataset.flowFocus==="period"?$("#pMonthSel"):$("#previewResult");
    target?.scrollIntoView({behavior:"smooth",block:"center"});
    if(button.dataset.flowFocus==="period") $("#pMonthSel")?.focus();
  });
  node.querySelectorAll("[data-flow-nav]").forEach(button=>button.onclick=()=>{
    ownerState.filter="review";
    const st=$("#pStart")?.value, en=$("#pEnd")?.value;
    if(!st||!en||st>en){toast("กรุณาตรวจสอบช่วงวันที่","bad");return;} reviewPayrollRange(st,en);
    go(button.dataset.flowNav);
  });
  $("#changePayPeriod").onclick=()=>choosePayPeriod();
  if(!_payrollLastRange&&savedPayPeriod()) _payrollLastRange=savedPayPeriod();
  if(_payrollLastRange&&_payrollLastRange.start&&_payrollLastRange.end) syncPayrollPeriod(_payrollLastRange,_payrollLastRange.kind||"");
  [$("#pStart"),$("#pEnd")].forEach(input=>input.onchange=()=>{
    const range={start:$("#pStart").value,end:$("#pEnd").value,label:"กำหนดช่วงเอง"};
    if(range.start&&range.end&&range.start<=range.end){ syncPayrollPeriod(range); void doPreview($("#previewBtn")); } else { lastPreview=null; $("#flowIssue").disabled=true; $("#previewResult").replaceChildren(); $("#payrollSummary").textContent="ตรวจสอบวันเริ่มและสิ้นสุด"; }
  });
  // Weekly pay: daily staff open on last week's run; switching tabs swaps the period.
  if(await loadPayWeeklySetting()){
    if(payWeekly()){ _payWeekOffset=await dueWeekOffset(); if(!node.isConnected||state.page!=="payroll") return; const w=weeklyPayRange(_payWeekOffset); _payrollLastRange={...w,kind:"week"}; syncPayrollPeriod(w,"week"); }
    bindPayGroupBar();
  }
  // Nothing is calculated until a period is set: first visit opens the dialog.
  if(_payrollLastRange) void doPreview($("#previewBtn"));
  else { $("#payrollSummary").innerHTML='<div class="payroll-loading">ตั้งงวดคิดเงินเดือนก่อน · <button type="button" class="btn sm" id="setPayPeriodNow">ตั้งงวด</button></div>'; $("#setPayPeriodNow").onclick=()=>choosePayPeriod(); void choosePayPeriod(); }
}

// #8 Monthly summary report (print → PDF): payroll net + leave days + OT per employee.
async function printMonthlySummary(data){
  const money=(n)=>Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const dateTh=(iso)=>{ if(!iso)return"—"; const d=new Date(iso+"T00:00:00+07:00"); return isNaN(d)?iso:d.toLocaleDateString("th-TH",{dateStyle:"long"}); };
  let invoiceSettings={};
  try{ invoiceSettings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){}
  const issuer=invoiceIssuer(invoiceSettings);
  const rows=(data.lines||[]).map(l=>`<tr>
    <td>${esc(l.name||empName(l.employeeId))}<br><span style="color:#6b7280;font-size:11px">${esc(l.employeeId)}</span></td>
    <td class="num">${l.workDays||0}</td><td class="num">${Math.round((l.otMinutes||0)/60*10)/10}</td>
    <td class="num">${Number(l.paidLeaveDays||0)+Number(l.unpaidLeaveDays||0)}</td>
    <td class="num">${money(l.grossPay)}</td><td class="num">${money(l.advanceDeduction)}</td>
    <td class="num">${money((l.sso||0)+(l.otherDeduction||0))}</td><td class="num">${money(l.wht||0)}</td><td class="num"><b>${money(l.netPay!=null?l.netPay:l.grossPay)}</b></td></tr>`).join("");
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>สรุปเงินเดือน ${esc(data.startDate)}</title>
    <style>${PRINT_FONTS}*{box-sizing:border-box}body{font-family:"Sarabun","Tahoma",sans-serif;color:#111;margin:0;padding:24px;background:#f3f4f6}
    .sheet{max-width:900px;margin:0 auto;background:#fff;padding:36px 40px;box-shadow:0 1px 6px rgba(0,0,0,.12)}
    .top{display:flex;justify-content:space-between;gap:22px;border-bottom:3px solid #152c47;padding-bottom:14px}.issuer-brand{display:flex;gap:12px;align-items:flex-start}.issuer-logo{width:58px;height:58px;object-fit:contain;flex:none}
    .co{font-size:18px;font-weight:700;color:#152c47;margin:0}.co-l{font-size:12px;color:#374151}
    h1{font-size:20px;margin:0}.sub{font-size:12px;color:#6b7280}
    table{width:100%;border-collapse:collapse;margin-top:20px;font-size:13px}
    th{background:#152c47;color:#fff;text-align:left;padding:8px 10px}th.num,td.num{text-align:right}
    td{padding:8px 10px;border-bottom:1px solid #e5e7eb}tfoot td{border-top:2px solid #152c47;font-weight:700}
    .pbtn{font:inherit;padding:8px 18px;border:0;border-radius:8px;background:#152c47;color:#fff;cursor:pointer}
    .tb{max-width:900px;margin:0 auto 12px;text-align:right}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none}.tb{display:none}}</style></head><body>
    <div class="tb"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet">
      <div class="top"><div class="issuer-brand">${printLogoMarkup(issuer)}<div><p class="co">${esc(issuer.name)}</p><div class="co-l">เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div></div></div>
        <div style="text-align:right"><h1>สรุปเงินเดือน</h1><div class="sub">งวด ${dateTh(data.startDate)} – ${dateTh(data.endDate)}</div></div></div>
      <table><thead><tr><th>พนักงาน</th><th class="num">วันทำงาน</th><th class="num">OT (ชม.)</th><th class="num">ลา (วัน)</th><th class="num">รวม gross</th><th class="num">หักเบิก</th><th class="num">ปกส./อื่นๆ</th><th class="num">ภาษี</th><th class="num">สุทธิ</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4">รวม ${fmtInt((data.lines||[]).length)} คน</td><td class="num">${money(data.totalGross)}</td><td class="num">${money(data.totalAdvance)}</td><td class="num">${money((data.totalSso||0)+(data.totalOther||0))}</td><td class="num">${money(data.totalWht||0)}</td><td class="num">${money(data.totalNet)}</td></tr></tfoot></table>
      <div class="sub" style="margin-top:16px">* ยอดสุทธิรวมภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) แบบขั้นบันไดแล้ว · ออกเมื่อ ${new Date().toLocaleDateString("th-TH",{dateStyle:"long"})}</div>
    </div></body></html>`;
  const w=window.open("","_blank"); if(!w){ toast("เบราว์เซอร์บล็อก popup","bad"); return; }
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
    <div class="sub" style="margin-top:6px">พิมพ์ Timesheet เพื่อตรวจสอบได้ เวลาที่ไม่ครบจะถูกตัดออกอัตโนมัติจากชั่วโมงรวมในตัวอย่าง</div>
  </div>`;
}

let previewVersion=0;
async function doPreview(btn){
  const startDate=$("#pStart").value, endDate=$("#pEnd").value;
  const version=++previewVersion;
  const stale=()=>version!==previewVersion||!btn.isConnected||startDate!==$("#pStart")?.value||endDate!==$("#pEnd")?.value;
  $("#previewResult").replaceChildren();
  lastPreview=null;
  if($("#flowIssue")) $("#flowIssue").disabled=true;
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
      lastPreview={startDate:data.startDate, endDate:data.endDate, lines:data.lines, totalGross:data.totalGross, totalAdvance:data.totalAdvance, totalNet:data.totalNet, incompleteDays:data.incompleteDays||[], reviewIssues:data.reviewIssues||[], payrollId:data.payrollId, status:data.status, period:{start:data.startDate, end:data.endDate, label:""}};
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
      const overlapWarn=lockedPeriod?`<div class="notice blue">งวด ${esc(lockedPeriod.payrollId)} ล็อกแล้ว · แสดงรายชื่อและยอดที่บันทึกเมื่อปิดงวด</div>`:lockedOverlap.length?`<div class="notice" style="border-color:#e6a4a4;background:#fdeeee">⛔ ช่วงนี้ทับกับงวดที่ล็อกแล้ว: <b>${lockedOverlap.map(p=>`${esc(p.payrollId)} (${fmtDate(p.startDate)} – ${fmtDate(p.endDate)})`).join(" · ")}</b> — ยอดด้านล่างนับวันในงวดเดิมซ้ำ และจะล็อกงวดนี้ไม่ได้${nextFree&&nextFree<=endDate?` <button class="btn sub sm" id="pFixOverlap" type="button">เริ่มงวดใหม่ ${fmtDate(nextFree)}</button>`:""}</div>`:"";
      // Monthly staff: absent scheduled days (no attendance/leave, up to today) are deducted at salary ÷ days/month.
      const absLines=(data.lines||[]).filter(l=>l.absentDays>0);
      const absWarn=absLines.length?`<div class="notice blue">หักขาดงาน (พนักงานรายเดือน · เงินเดือน ÷ วัน/เดือน × วันขาด): ${absLines.map(l=>`<b>${esc(empName(l.employeeId))}</b> ขาด ${fmtInt(l.absentDays)} วัน จาก ${fmtInt(l.scheduledDays||0)} วันทำงาน = −${fmtBaht(l.absenceDeduction||0)}`).join(" · ")}</div>`:"";
      const rateWarn=changes.length?'<div class="notice blue">อัตราที่เริ่มใช้ระหว่างงวด · '+changes.join(" / ")+'</div>':"";
      const groupBasis=id=>{ const r=ruleByEmp[id]; const b=r&&(r.payBasis||r.history?.[0]?.payBasis); return b==="daily"?"daily":"monthly"; };
      const inPayGroup=id=>{ if(!payGroupsOn()) return true; const out=isOutsourceEmp(id); if(_payGroup==="outsource") return out; if(out) return false; const daily=groupBasis(id)==="daily"; return _payGroup==="daily"?daily:(!daily||!_payWeeklyOn); };
      const activeEmployees=lockedPeriod?data.lines.map(l=>({id:l.employeeId,name:l.name||empName(l.employeeId)})):
        (state.employees||[]).filter(e=>String(e.status||"active").toLowerCase()==="active"&&inPayGroup(e.id));
      for(const l of data.lines||[])if(!activeEmployees.some(e=>e.id===l.employeeId))
        activeEmployees.push({id:l.employeeId,name:l.name||empName(l.employeeId)});
      if(payGroupsOn()&&_payGroup!=="monthly"&&!activeEmployees.length&&!data.reviewIssues?.length){
        box.innerHTML=`<div class="empty" style="padding:28px">${_payGroup==="daily"?"ยังไม่มีพนักงานรายวัน · ตั้งประเภทค่าจ้างเป็น “รายวัน” ในหน้ากฎค่าจ้างก่อน":"ยังไม่มี Outsource · ตั้งประเภทการจ้างเป็น Outsource ในหน้าพนักงาน"}</div>`;
        if(summary) summary.innerHTML=`<div class="payroll-loading">ไม่มี${_payGroup==="daily"?"พนักงานรายวัน":" Outsource"}ในงวดนี้</div>`;
        return;
      }
      const payDoc=_payGroup==="outsource"?"บิล":"สลิป";
      const lineByEmp={}; (data.lines||[]).forEach(l=>lineByEmp[l.employeeId]=l);
      const payrollRows=(activeEmployees.length?activeEmployees:(data.lines||[]).map(l=>({id:l.employeeId,name:empName(l.employeeId)}))).map(emp=>{
        const line=lineByEmp[emp.id];
        let state="ready", label=payDoc==="บิล"?"พร้อมออกบิล":"พร้อมออกสลิป", action="ออก"+payDoc, target="slip";
        if(lockedPeriod&&line)label="ยอดที่ล็อกไว้";
        else if(pendingOtByEmp.has(emp.id)){ state="waiting"; label=`OT รอ ${fmtInt(pendingOtDays[emp.id])} วัน · ${fmtHours(pendingOtMin[emp.id])}`; action="อนุมัติ OT"; target="otq:"+emp.id; }
        else if(!ruleByEmp[emp.id]?.hasRule){ state="blocked"; label="ยังไม่ตั้งเรต"; action="ตั้งเรต"; target="payrules"; }
        else if(incompleteByEmp[emp.id]&&line){ state="blocked"; label=`แก้เวลาไม่ครบ ${fmtInt(incompleteByEmp[emp.id])} วัน`; action="ดู Timesheet"; target="slip"; }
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
      const flow=$("#payrollFlow"), flowSteps=flow?.querySelectorAll(".payroll-flow-step");
      if(flowSteps){
        flowSteps[0]?.classList.add("complete");
        flowSteps[1]?.classList.toggle("needs-action",periodBlocked);
        flowSteps[1]?.classList.toggle("complete",!periodBlocked);
        flowSteps[2]?.classList.toggle("needs-action",missingRateCount>0);
        flowSteps[2]?.classList.toggle("complete",missingRateCount===0);
      }
      const flowIssue=$("#flowIssue");
      if(flowIssue){
        // Issue slips for everyone who is ready now — don't wait for the whole
        // period to be complete. Blocked/waiting employees are simply skipped.
        flowIssue.disabled=!readyPayrollRows.length;
        flowIssue.classList.toggle("ready",!flowIssue.disabled);
        const notReady=payrollRows.length-readyPayrollRows.length;
        const sm=flowIssue.querySelector("small");
        if(sm) sm.textContent=readyPayrollRows.length?`ออกได้ ${fmtInt(readyPayrollRows.length)} คนที่พร้อม${notReady>0?` · อีก ${fmtInt(notReady)} ติดเงื่อนไข`:""}`:"ยังไม่มีคนพร้อมออกสลิป";
        // ขั้น 4 ของแถบขั้นตอนทำหน้าที่นำทางไปยังปุ่มออกสลิปจริง (บนการ์ดพร้อมดำเนินการ)
        // เพื่อไม่ให้มีปุ่มเปิด dialog ซ้ำหลายจุดในหน้าเดียว.
        flowIssue.onclick=flowIssue.disabled?null:()=>{ const b=summary?.querySelector('[data-payroll-desk-action="issue"]'); if(b){ b.scrollIntoView({behavior:"smooth",block:"center"}); b.focus(); } };
      }
      const lateAbsenceHasDeduct=Number(data.totalLateAbsenceDeduction||0)>0;
      const lateAbsenceNotice=Number(data.totalLateMinutes||0)>0?`<div class="notice" style="margin:0 0 12px;border-color:#f0d49a;background:#fff7ea"><div><b>นโยบายมาสาย:</b> มาสายเกินเวลาผ่อนผันรวม ${fmtInt(data.totalLateMinutes||0)} นาทีในงวดนี้${lateAbsenceHasDeduct?` · หักค่าแรงตามนาทีจริงรวม −${fmtBaht(data.totalLateAbsenceDeduction)}`:" · ไม่มีการหัก (นโยบายไม่ครบกะคิดตามเวลาทำงานจริงอยู่แล้ว)"}<br><span style="font-size:11px;color:#51657b">หักเฉพาะนาทีที่มาสายจริง (เทียบสัดส่วนกับค่าจ้างต่อวัน) ไม่ใช่หักเต็มวัน — สอดคล้อง พ.ร.บ.คุ้มครองแรงงาน ม.76</span></div></div>`:"";
      const cashPending=incompleteCount||pendingOtCount||missingRateCount;
      const cashHero=$("#payrollCashHero");
      if(cashHero) cashHero.innerHTML=`<section class="payroll-cash-hero ${cashPending?"is-pending":""}" aria-label="ยอดเงินที่ต้องเตรียมโอน">
          <div class="pch-main"><span>${lockedPeriod?"ยอดสุทธิที่ล็อกไว้":"ยอดต้องโอนให้พนักงานงวดนี้"}</span><b>${fmtBaht(data.totalNet!=null?data.totalNet:data.totalGross)}</b><small>${fmtInt((data.lines||[]).length)} คน · งวด ${fmtDate(data.startDate)} – ${fmtDate(data.endDate)} · ${lockedPeriod?"อ้างอิงข้อมูลเมื่อปิดงวด":cashPending?"ยอดอาจเปลี่ยนหลังเคลียร์รายการค้าง":"ยอดคำนวณก่อนยืนยันการจ่าย"}</small></div>
          <div class="pch-side"><div><span>นำส่งสรรพากร (ภ.ง.ด.1)</span><b>${fmtBaht(data.totalWht||0)}</b></div><div><span>นำส่ง ปกส. (สปส.1-10)</span><b>${fmtBaht((data.totalSso||0)*2)}</b></div></div>
        </section>`;
      if(summary) summary.innerHTML=`
        <section class="payroll-readiness-desk ${readyPayrollRows.length?"is-ready":"is-blocked"}"><div class="payroll-readiness-copy"><span>${readyPayrollRows.length?"พร้อมดำเนินการ":`ยังออก${payDoc}ไม่ได้`}</span><b>${readyPayrollRows.length?`ออก${payDoc}ได้ ${fmtInt(readyPayrollRows.length)} คน`:"ตรวจ Timesheet และตั้งเรตก่อน"}</b><small>${payrollRows.length?`ทั้งหมด ${fmtInt(payrollRows.length)} คน · ต้องตรวจเพิ่ม ${fmtInt(payrollRows.length-readyPayrollRows.length)} คน · ยืนยันก่อนออก${payDoc}`:"ยังไม่มีข้อมูลในงวดนี้"}</small></div><div class="payroll-readiness-action">${readyPayrollRows.length?`<button class="btn" data-payroll-desk-action="issue">ตรวจและออก${payDoc} ${fmtInt(readyPayrollRows.length)} คน</button>`:`<button class="btn sub" data-payroll-desk-action="review">ดูรายการที่ต้องแก้</button>`}</div></section>
        <div class="payroll-metric"><span>พนักงานที่คำนวณได้</span><b>${fmtInt((data.lines||[]).length)} คน</b><em>มีเรตค่าจ้างและเวลาเข้าครบ</em></div>
        <div class="payroll-metric"><span>รายได้รวม</span><b>${fmtBaht(data.totalGross)}</b><em>ก่อนหักรายการ</em></div>
        <div class="payroll-metric"><span>ยอดหักรวม</span><b>${fmtBaht((data.totalAdvance||0)+(data.totalSso||0)+(data.totalWht||0)+(data.totalOther||0))}</b><em>เบิก / ปกส. / ภาษี / อื่นๆ</em></div>`;
      const thB={monthly:"รายเดือน",daily:"รายวัน",hourly:"รายชั่วโมง"};
      const basisWarn=(data.basisChanges||[]).length?`<div class="notice amber"><b>ล็อกงวดนี้ไม่ได้: มีคนเปลี่ยนประเภทค่าจ้างกลางงวด</b> · ${data.basisChanges.map(c=>`${esc(empName(c.employeeId))} เปลี่ยนจาก${thB[c.from]||esc(c.from)}เป็น${thB[c.to]||esc(c.to)} วันที่ ${fmtDate(c.date)}`).join(" · ")}<br>ให้แยกงวด: งวดแรกจบก่อนวันเปลี่ยน แล้วเริ่มงวดใหม่ตั้งแต่วันเปลี่ยน</div>`:"";
      box.innerHTML=basisWarn+overlapWarn+rateWarn+absWarn+`<div class="payroll-readiness ${readyCount?"":"is-blocked"}"><div><span class="ready-dot"></span><b>${periodBlocked?`รอแก้เวลาและตรวจ OT ก่อนออก${payDoc}`:payrollReady?`พร้อมออก${payDoc}ทั้งงวด`:readyCount?`ออก${payDoc}ได้ ${fmtInt(readyCount)} คนที่พร้อม`:`ยังไม่มีคนพร้อมออก${payDoc}`}</b><span class="sub"> · ${incompleteCount?`เวลาไม่ครบ ${fmtInt(incompleteCount)} วัน`:pendingOtCount?`OT รออนุมัติ ${fmtInt(pendingOtCount)} คน`:"ตรวจสถานะรายบุคคลด้านล่าง"}</span></div>${payrollReady?"":`<div class="toolbar"><button class="btn ghost sm" data-nav="owner">ดู Timesheet</button><button class="btn ghost sm" data-nav="payrules">ตั้งเรต</button></div>`}</div><section class="payroll-action-queue" aria-label="งานที่ต้องจัดการก่อนออก${payDoc}"><div class="payroll-action-queue-head"><div><b>งานที่ต้องจัดการ</b><small>แก้เฉพาะรายการที่ทำให้งวดหยุดหรือรออนุมัติ</small></div><span>${fmtInt(Math.max(0,payrollRows.length-readyCount))} รายการ</span></div><div class="payroll-status-rail"><div class="payroll-state ready"><span>พร้อมออก${payDoc}</span><b>${fmtInt(readyCount)}</b><small>คำนวณจากเวลาเข้าครบ</small></div><button class="payroll-state review" data-payroll-nav="owner"><span>ตัดออกอัตโนมัติ</span><b>${fmtInt(incompleteCount)}</b><small>ยังแสดงใน Timesheet</small></button><button class="payroll-state waiting" data-payroll-nav="otq:"><span>OT รออนุมัติ</span><b>${fmtInt(pendingOtList.length)} วัน</b><small>${fmtInt(pendingOtCount)} คน · กดเพื่ออนุมัติรายวัน</small></button><button class="payroll-state blocked" data-payroll-nav="payrules"><span>ต้องตั้งเรต</span><b>${fmtInt(missingRateCount)}</b><small>แก้ก่อนออก${payDoc}</small></button></div></section>`+lateAbsenceNotice+((data.shortfallPolicy&&data.shortfallPolicy!=="none"&&(data.shortDaysCount||0)>0)?`<div class="notice" style="margin:0 0 12px;border-color:#f0d49a;background:#fff7ea"><div><b>นโยบายไม่ครบกะ:</b> ${data.shortfallPolicy==="deduct_wage"?"ตัดค่าแรงตามสัดส่วน":"หัก OT เท่าชั่วโมงที่ขาด"} · มี ${fmtInt(data.shortDaysCount)} วันที่ไม่ครบกะในงวดนี้${(data.totalShortfallDeduction||0)>0?` · ตัดค่าแรงรวม −${fmtBaht(data.totalShortfallDeduction)}`:""}</div></div>`:"")+incWarn+`
        <div class="payroll-table-tools"><span class="table-caption">${fmtDate(startDate)} – ${fmtDate(endDate)} · รายการในงวด <b>${fmtInt(payrollRows.length)}</b> คน · เรียงตามผู้ที่ต้องดำเนินการ</span><div class="payroll-filter-set" role="group" aria-label="กรองรายการเงินเดือน"><button class="active" data-payroll-filter="all">ทั้งหมด ${fmtInt(payrollRows.length)}</button><button data-payroll-filter="action">ต้องจัดการ ${fmtInt(Math.max(0,payrollRows.length-readyCount))}</button><button data-payroll-filter="ready">พร้อมออก${payDoc} ${fmtInt(readyCount)}</button></div></div>
        <div class="payroll-pay-scroll"><table class="payroll-pay-table"><thead><tr><th>พนักงาน</th><th>ความพร้อม</th><th class="num">วันทำงาน</th><th class="num">ชม.ปกติ</th><th class="num">OT</th>
          <th class="num">รวม gross</th><th class="num">หักรวม</th><th class="num net-col">สุทธิที่ต้องจ่าย</th><th data-nosort></th></tr></thead>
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
        <div class="body toolbar" style="border-top:1px solid var(--line)">
          <button class="btn sub sm" id="exportPrev">ส่งออก Excel (CSV)</button>
          <button class="btn sub sm" id="exportSso">สปส.1-10 (CSV)</button>
          <button class="btn sub sm" id="exportPnd">ภ.ง.ด.1 (CSV)</button>
          <button class="btn sub sm" id="diffPrev">เทียบงวดก่อน (ส่วนต่างสุทธิ)</button>
          <button class="btn sub sm" id="printSum">พิมพ์สรุป (PDF)</button>
          <div class="spacer"></div>
          ${payrollReady?`<span class="sub">เปิด Timesheet เพื่อแก้รายการและออก${payDoc}เป็นรายพนักงาน</span>`:`<button class="btn sub" disabled>แก้ Timesheet ก่อนออก${payDoc}</button>`}
        </div>`;
      if(!lockedPeriod && data.reviewIssues?.length){
        const warn=el('<div class="notice amber"></div>');
        warn.textContent="ระงับการปิดงวด · "+[...new Set(data.reviewIssues.map(x=>x.employeeId+" "+x.message.replace(/^\d{4}-\d{2}-\d{2} มีเวลา/,"มีเวลา")))].join(" • ");
        box.prepend(warn);
      }
      const fixOv=box.querySelector("#pFixOverlap"); if(fixOv) fixOv.onclick=()=>{ $("#pStart").value=nextFree; doPreview($("#previewBtn")); };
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
        const itemLbl=(isOutsourceEmp(emp)?"รายการงาน (เช่น ค่างาน Event)":"รายการเงินในงวดนี้")+(nItems?` · ${nItems} รายการ`:" · เพิ่ม");
        return [...advItem,{label:itemLbl,fn:()=>addRunItemDialog(per,emp)},{label:"ตรวจ OT รออนุมัติ",fn:()=>otReviewDialog(emp,per.start,per.end,()=>refreshPayrollPreviewInPlace())},
          {label:"ดูตัวอย่างสลิป (ร่าง)",fn:()=>draftPayslip(per,emp)},
          {label:"เปิดปฏิทินการทำงาน",fn:()=>openAttendanceCalendar(emp)}]; });
      if(lockedPeriod){
        const label=lockedPeriod.paymentStatus==="paid"?"จ่ายแล้ว":"ล็อกแล้ว";
        const desk=summary?.querySelector(".payroll-readiness-desk");
        if(desk){
          desk.innerHTML=`<div class="payroll-readiness-copy"><span>${label}</span><b>ตรวจและพิมพ์เอกสารจากงวดเดิม</b></div><button class="btn" type="button">ดูงวดที่ล็อกแล้ว</button>`;
          desk.querySelector("button").onclick=()=>viewSnapshot(lockedPeriod.payrollId);
        }
        if(flowIssue){
          flowIssue.disabled=false;
          const hint=flowIssue.querySelector("small");
          if(hint)hint.textContent=label+" · พิมพ์จากงวดเดิม";
          flowIssue.onclick=()=>viewSnapshot(lockedPeriod.payrollId);
        }
        box.querySelectorAll("[data-adv-skip]").forEach(cb=>cb.disabled=true);
      }else{
        summary?.querySelectorAll("[data-payroll-desk-action]").forEach(button=>button.onclick=()=>{ if(button.dataset.payrollDeskAction==="issue") readyPayslipReviewDialog(readyPayrollRows,lastPreview.period); else box.scrollIntoView({behavior:"smooth",block:"start"}); });
      }
      box.querySelectorAll("[data-payroll-filter]").forEach(button=>button.onclick=()=>{
        const filter=button.dataset.payrollFilter;
        box.querySelectorAll("[data-payroll-filter]").forEach(x=>x.classList.toggle("active",x===button));
        let shown=0;
        box.querySelectorAll("tr[data-payroll-state]").forEach(row=>{ const visible=filter==="all"||(filter==="ready"&&row.dataset.payrollState==="ready")||(filter==="action"&&row.dataset.payrollState!=="ready"); row.hidden=!visible; if(visible)shown++; });
        $("#payrollTableEmpty",box).classList.toggle("show",shown===0);
      });
      box.querySelectorAll("[data-payroll-nav]").forEach(b=>b.onclick=()=>{
        if(b.dataset.payrollNav.startsWith("otq:")) return otReviewDialog(b.dataset.payrollNav.slice(4),startDate,endDate,()=>refreshPayrollPreviewInPlace());
        if(b.dataset.payrollNav==="owner") reviewPayrollRange(startDate,endDate);
        go(b.dataset.payrollNav);
      });
      $("#exportPrev").onclick=()=>exportCSV(lastPreview, "preview");
      $("#exportSso").onclick=()=>exportSsoFiling(lastPreview);
      $("#exportPnd").onclick=()=>exportPndFiling(lastPreview);
      $("#diffPrev").onclick=()=>payrollNetDiffDialog(lastPreview);
      $("#printSum").onclick=()=>printMonthlySummary(data);
      box.querySelectorAll("[data-nav]").forEach(b=>b.onclick=()=>{ if(b.dataset.nav==="owner")reviewPayrollRange(startDate,endDate);go(b.dataset.nav); });
    }catch(err){ if(stale())return; toast(err.message,"bad"); $("#previewResult").innerHTML=`<div class="empty">${esc(err.message)}</div>`; if(summary) summary.innerHTML=`<div class="payroll-loading">ยังคำนวณงวดนี้ไม่ได้: ${esc(err.message)}</div>`; }
  });
}

function readyPayslipReviewDialog(rows, period){
  const body=el(`<div><div class="notice blue"><div><b>รายการที่พร้อมออกสลิป</b><br><span class="sub">แสดงเฉพาะผู้ที่มีเวลาเข้าครบ เรตค่าจ้างครบ และไม่มี OT รออนุมัติในงวดนี้ เลือกพนักงานเพื่อตรวจรายการหักและออกสลิป</span></div></div><div class="panel" style="margin:12px 0 0"><div class="body flush"><table><thead><tr><th>พนักงาน</th><th class="num">รายได้ก่อนหัก</th><th class="num">เงินได้สุทธิ</th><th data-nosort></th></tr></thead><tbody>${rows.map((row,index)=>`<tr><td class="person">${esc(row.emp.name||empName(row.emp.id))}<span class="sub">${esc(row.emp.id)}</span></td><td class="num">${fmtBaht(row.line.grossPay)}</td><td class="num"><b>${fmtBaht(row.line.netPay!=null?row.line.netPay:row.line.grossPay)}</b></td><td class="num"><button class="btn sub sm" data-ready-slip="${index}">ตรวจ Timesheet</button></td></tr>`).join("")}</tbody></table></div></div></div>`);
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
    const prior=(list.periods||[])
      .filter(p=>String(p.status)==="locked" && String(p.endDate||"")<String(curStart))
      .sort((a,b)=>String(b.endDate).localeCompare(String(a.endDate)))[0];
    if(!prior){ toast("ไม่มีงวดก่อนหน้าที่ล็อกไว้ให้เทียบ","bad"); return; }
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
      <div style="max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:10px">
      <table><thead><tr><th>พนักงาน</th><th class="num">สุทธิงวดก่อน</th><th class="num">สุทธิงวดนี้</th><th class="num">ส่วนต่าง</th><th>เหตุผล</th></tr></thead>
      <tbody>${rows.map(r=>`<tr><td class="person">${esc(empName(r.id))}<span class="sub">${esc(r.id)}</span></td>
        <td class="num">${r.nOld?fmtBaht(r.nOld):"—"}</td><td class="num">${r.nNew?fmtBaht(r.nNew):"—"}</td>
        <td class="num"><b style="color:${r.d>0?"#047857":r.d<0?"#b91c1c":"var(--muted)"}">${Math.round(r.d)?money(r.d):"0"}</b></td>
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
  const previewButton=$("#previewBtn");
  if(previewButton) await doPreview(previewButton);
}

// Payroll review is deliberately a read-only, per-person timesheet.  It makes
// the evidence behind a payroll line visible before the irreversible lock;
// corrections still flow through attendance/OT rules so the preview can be
// recalculated from one source of truth.
async function payrollTimesheetDialog(line, period, snapshot=null, opts={}){
  if(!line||!period?.start||!period?.end){ toast("ไม่พบข้อมูลงวดสำหรับ Timesheet","bad"); return; }
  // In-place refresh: keep the old content and scroll position on screen while
  // the new numbers load, so approving OT does not flash or jump to the top.
  const oldBody=$("#modal .m-body"), keepTop=opts.inPlace&&oldBody?oldBody.scrollTop:0;
  const body=el(`<div>${opts.inPlace&&oldBody?oldBody.firstElementChild?.innerHTML||"":'<div class="empty">กำลังโหลด Timesheet…</div>'}</div>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  openModal(`ตรวจ Timesheet · ${empName(line.employeeId)}`,body,[close]);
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
      base:d.status==="complete"&&pmHM(d.checkIn)>pmHM(shift.shift_start||"09:00")+Number(shift.shift_grace_min||5)?"late":undefined}))};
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
    const STD=Math.max(0,pmHM(shift.shift_end||"17:00")-pmHM(shift.shift_start||"09:00")-lunch);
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
      const short=d.status==="complete"&&d.workedMinutes>0&&d.workedMinutes<STD;
      // Say briefly WHY the day is incomplete so the reviewer knows what to fix
      // (missing check-in vs check-out vs no punch at all) instead of a generic label.
      const incReason=d.checkIn&&!d.checkOut?"ลืมเช็กเอาต์ · ไม่มีเวลาออก":!d.checkIn&&d.checkOut?"ไม่มีเวลาเข้า":"ไม่มีการลงเวลา";
      const status=d.status!=="complete"?`<div class="ts-auto-cut-cell"><span class="badge amber">เวลาไม่ครบ</span><small>${incReason}</small></div>`:short?`<span class="badge amber">ไม่ครบกะ</span>`:`<span class="badge"><span class="dot"></span>ครบ</span>`;
      const worked=d.workedMinutes?(short?`<span style="color:#c9780f;font-weight:700">${fmtHours(d.workedMinutes)}</span> <small style="color:#c9780f">−${fmtHours(STD-d.workedMinutes)}</small>`:fmtHours(d.workedMinutes)):"—";
      const incomplete=d.status!=="complete";
      const manage=incomplete?`<div class="row-actions ts-review-actions"><span>ตรวจสอบเวลาจริง</span><button type="button" class="btn sub sm" data-ts-edit="${esc(d.date)}" title="ใช้เมื่อบันทึกเวลาเดิมไม่ถูกต้อง">แก้ไขเวลา</button></div>`:(d.checkIn||d.checkOut)?`<button type="button" class="btn sub sm ts-edit-lite" data-ts-edit="${esc(d.date)}" title="แก้เวลาเข้า–ออกของวันนี้">แก้</button>`:"—";
      const srcNote=special?(special.source==="day"?`<small class="sub" title="อัตราที่ตั้งเฉพาะวันนี้">กำหนดเฉพาะวัน · มีผล ${fmtDate(d.date)}</small>`:`<small class="sub" title="มาจากนโยบาย OT">ตามนโยบาย</small>`):"";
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
      <div class="notice blue"><div><b>ตรวจ Timesheet แล้วเลือกพิมพ์ Timesheet หรือ${docLabel==="บิล"?"บิลค่าจ้าง":"สลิปเงินเดือน"}</b><br><span class="sub">ปรับได้เฉพาะงวดนี้ก่อนออก${docLabel} · การแก้เวลาเข้า–ออกต้องทำจากบันทึกเวลา ไม่แก้จากเอกสาร</span></div></div>
      <div class="grid2" style="margin:12px 0">
        <div class="field"><label>พนักงาน</label><b>${esc(empName(line.employeeId))}</b><span class="sub">${esc(line.employeeId)}</span></div>
        <div class="field"><label>งวด</label><b>${fmtDate(period.start)} – ${fmtDate(period.end)}</b><span class="sub">ฐาน ${fmtBaht(line.baseGross)} · OT ${fmtBaht(line.otGross)}</span></div>
      </div>
      ${line.attendanceBonus?`<p>เบี้ยขยัน <b>${fmtBaht(line.attendanceBonus)}</b> · บวกเพิ่มจากค่าแรงฐานอัตโนมัติ</p>`:""}
      <div class="ts-review-table-wrap"><div class="ts-review-table-note">พิมพ์ Timesheet เพื่อตรวจสอบได้ทันที หากเวลาไม่ครบ ให้ยืนยันเวลาจริงแล้วกด “แก้ไขเวลา” ก่อนออก${docLabel}</div><table><thead><tr><th>วันที่</th><th class="num">เข้า</th><th class="num">ออก</th><th class="num">เวลาทำงาน</th><th>อัตราพิเศษ</th><th>ให้ OT</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>${rows||`<tr><td colspan="8" class="empty">ยังไม่มีบันทึกเวลาในงวดนี้</td></tr>`}</tbody></table></div>
      ${(line.shortDays||0)>0?`<div class="notice" style="margin-top:12px;border-color:#f0d49a;background:#fff7ea"><div><b>ทำงานไม่ครบกะ ${fmtInt(line.shortDays)} วัน</b> · ขาดรวม ${fmtHours(line.shortfallMinutes||0)}${(line.shortfallDeduction||0)>0?` · ตัดค่าแรง <b>−${fmtBaht(line.shortfallDeduction)}</b>`:""}${(line.otTrimmedMinutes||0)>0?` · หัก OT <b>−${fmtHours(line.otTrimmedMinutes)}</b>`:""}${!(line.shortfallDeduction||0)&&!(line.otTrimmedMinutes||0)?` · <span class="sub">นโยบายปัจจุบัน: ไม่ตัด</span>`:""}<br><span class="sub">ปรับนโยบายได้ที่ ตั้งค่า → ตั้งค่าการจ่ายเงินเดือน → เมื่อทำงานไม่ครบกะ</span></div></div>`:""}
      <div class="panel" style="margin:12px 0 0"><div class="head"><b>ปรับยอดก่อนออก${docLabel}</b><span class="sub" style="margin-left:8px">บันทึกร่างก่อน แล้วระบบคำนวณยอดจริงจาก server อีกครั้ง</span></div>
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
    body.querySelector(".ts-review-table-note").textContent=snapshot?"งวดล็อกแล้ว · ดูเวลาได้อย่างเดียว ยอด OT บนเอกสารยึดตามงวดที่ล็อก":"เวลาสุทธิหลังหักพัก · ตรวจวันที่เกินกะ · กดบันทึกและออก"+docLabel+"เพื่อยืนยัน OT ที่แก้ไข";
    if(snapshot){
      body.querySelectorAll(".ts-ot-cell").forEach(td=>td.textContent="—");
      body.querySelectorAll("tr").forEach(tr=>{if(tr.cells.length===8){tr.cells[5].hidden=true;tr.cells[7].hidden=true;}});
    }
    if(snapshot){
      body.querySelector(".panel")?.remove();
      body.querySelectorAll("[data-ts-edit]").forEach(btn=>btn.remove());
      body.querySelector(".notice").textContent="งวดล็อกแล้ว · ตรวจเวลาและเลือกเอกสาร ยอดเงินอ้างอิงงวดที่ล็อก";
      const print=el('<button class="btn sub">พิมพ์ Timesheet</button>');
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
    const reopen=async()=>{ if(period.fromSheet){ void refreshOwnerTimesheetInPlace(); return refreshSheetPayroll(period,line.employeeId); } await refreshPayrollPreviewInPlace();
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
      const endMin=hm(st.shift_end||"17:00"), has=new Set(reqs.map(x=>x.workDate));
      const over=reviewDays.filter(d=>d.checkOut&&!has.has(d.date)&&hm(d.checkOut)-endMin>=15).map(d=>({date:d.date,out:d.checkOut,raw:hm(d.checkOut)-endMin,minutes:otRoundMin(hm(d.checkOut)-endMin,rmode)}));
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
      cells.forEach(td=>{ const d=reviewDays.find(x=>x.date===td.dataset.otCell)||{}; const req=reqs.find(x=>x.workDate===d.date); const raw=d.checkOut?Math.max(0,hm(d.checkOut)-endMin):0;
        if(!req&&rejected.has(d.date)){
          td.textContent="ไม่อนุมัติ";return;
        }
        const give=req?(req.status==='approved'?req.requestedMinutes:otRoundMin(req.requestedMinutes,rmode)):otRoundMin(raw,rmode);
        if(give<=0){ if(req&&req.status==='pending'){ td.dataset.req=req.requestId; td.dataset.st='short'; td.innerHTML=`<small class="sub">ขอ ${fmtHours(req.requestedMinutes)} · ไม่ถึง 1 ชม. ไม่ให้ OT</small>`; return; } if(!req){ td.innerHTML=raw>=15?`<small class="sub">เกิน ${fmtHours(raw)} · ไม่ถึง 1 ชม.</small>`:''; return; } }
        td.dataset.req=req?req.requestId:''; td.dataset.st=req?req.status:''; td.dataset.orig=req?req.requestedMinutes:'';
        td.innerHTML=`<label class="ts-ot-pick"><input type="checkbox" data-otc ${req?'checked':''}><input type="number" min="0" max="720" step="1" value="${give}" data-otm> นาที</label>${req?`<small class="sub">${req.status==='approved'?'อนุมัติแล้ว':'พนักงานขอ '+fmtHours(req.requestedMinutes)}</small>`:''}<span data-otw>${otActualNote(give,d.checkOut,st.shift_end)}</span>`;
        const m=td.querySelector('[data-otm]'); m.oninput=()=>{ td.querySelector('[data-otw]').innerHTML=otActualNote(Number(m.value),d.checkOut,st.shift_end); otSum(); }; const box=td.querySelector('[data-otc]'), label=td.querySelector('small.sub'), original=label?.textContent;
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
        if(dirtyAmount())throw Error("บันทึกร่างยอดที่แก้ก่อนบันทึก OT");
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
      return await withBtn(btn,async()=>{ try{ await api("admin_save_payroll_draft",{startDate:period.start,endDate:period.end,employeeId:line.employeeId,baseGrossOverride:v.base===startBase?(line.draftBaseGrossOverride??null):v.base,otGrossOverride:v.ot===startOt?(line.draftOtGrossOverride??null):v.ot,otherDeduction:v.other,note}); Object.assign(line,{baseGross:v.base,otGross:v.ot,grossPay:v.base+v.ot+Number(line.attendanceBonus||0),otherDeduction:v.other,wht:estWHT(v.base+v.ot+Number(line.attendanceBonus||0),sso),netPay:Math.max(0,v.base+v.ot+Number(line.attendanceBonus||0)-adv-sso-estWHT(v.base+v.ot+Number(line.attendanceBonus||0),sso)-v.other),draftBaseGrossOverride:v.base===startBase?(line.draftBaseGrossOverride??null):v.base,draftOtGrossOverride:v.ot===startOt?(line.draftOtGrossOverride??null):v.ot,draftNote:note}); toast("บันทึกร่างรายการเงินเดือนแล้ว","good"); return true; }catch(err){ toast(err.message||"บันทึกร่างไม่สำเร็จ","bad"); return false; } }); };
    const calendar=el(`<button class="btn sub">ดูบันทึกเวลา</button>`);
    calendar.onclick=()=>openAttendanceCalendar(line.employeeId);
    const printTimesheetBtn=el(`<button class="btn sub">พิมพ์ Timesheet</button>`);
    printTimesheetBtn.onclick=()=>printTimesheet(line,period,attendance.days||[],specialByDate);
    const saveBtn=el(`<button class="btn sub">บันทึกร่าง</button>`); saveBtn.onclick=async()=>{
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
        if(!period.fromSheet){
          await refreshPayrollPreviewInPlace();
          const lines=(lastPreview?.lines||[]).filter(l=>l&&l.employeeId);
          const at=lines.findIndex(l=>l.employeeId===line.employeeId);
          const next=[...lines.slice(at+1),...lines.slice(0,Math.max(0,at))].find(l=>!l.reviewedAt);
          if(next){ toast("ยืนยันแล้ว · ไปคนถัดไป: "+empName(next.employeeId),"good"); return payrollTimesheetDialog(next,{...period,periodBlocked:true},null,{inPlace:true}); }
          toast("ยืนยันครบทุกคนแล้ว · ออกสลิปได้","good"); return payrollTimesheetDialog((lastPreview.lines||[]).find(l=>l.employeeId===line.employeeId)||line,{...period,periodBlocked:false},null,{inPlace:true});
        }
        closeModal();
        await refreshOwnerTimesheetInPlace();
      }catch(e){toast(e.message,"bad");}
    });
    const issue=el(`<button class="btn">บันทึกและออกสลิป</button>`);
    if(docLabel==="บิล")issue.textContent="บันทึกและออกบิล";
    issue.title="การล็อกงวดมีผลกับทุกคนในกลุ่มนี้";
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
      if(notReviewed.length) issue.title="รอยืนยัน: "+notReviewed.map(l=>empName(l.employeeId)).join(", ")+" · การออกสลิปจะล็อกทั้งงวด";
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
          toast("ตรวจยอดล่าสุดและยืนยันผลตรวจก่อนล็อกทั้งงวด","bad");return;
        }
        if(!confirm("ล็อกยอดทุกคนในกลุ่มนี้และออก"+docLabel+"รายคน? ยังไม่มีการจ่ายเงิน"))return;
        const issued=await lockThenIssue(period,line.employeeId);
        if(changedOt&&!issued&&body.isConnected)await reopen();
      }catch(err){toast(err.message||"บันทึก OT ไม่สำเร็จ","bad");}
      finally{delete issue.dataset.busy;issue.disabled=false;saveBtn.disabled=false;}
    };
    const modalFooter=$("#modal .m-foot"); if(body.isConnected && modalFooter){ modalFooter.prepend(calendar,printTimesheetBtn,saveBtn,check,issue);
      if(navLines.length>1&&navIdx>=0){ const nav=el(`<div class="ts-nav"><button class="btn sub sm" data-tsn="-1" ${navIdx>0?"":"disabled"}>‹ ก่อนหน้า</button><span class="sub">คนที่ ${navIdx+1} / ${navLines.length}</span><button class="btn sub sm" data-tsn="1" ${navIdx<navLines.length-1?"":"disabled"}>ถัดไป ›</button></div>`);
        nav.querySelectorAll("[data-tsn]").forEach(b=>b.onclick=()=>{ const nl=navLines[navIdx+Number(b.dataset.tsn)]; if((unsavedOt()||dirtyAmount())&&!confirm("ละทิ้งรายการที่ยังไม่ได้บันทึกหรือไม่?"))return; if(nl) payrollTimesheetDialog(nl,period); });
        modalFooter.prepend(nav); } }
  }catch(err){ body.innerHTML=`<div class="empty">${esc(err.message||"โหลด Timesheet ไม่สำเร็จ")}</div>`; }
}

// The first effective pay rule is the payroll boundary, not a guessed hire date.
function payWindow(rule,employee){
  const versions=rule?.history?.length?rule.history:rule?[rule]:[];
  const first=versions.map(v=>v.effectiveFrom||"").sort()[0];
  const last=employee?.lastWorkDate;
  return iso=>first&&iso<first?"ก่อนเริ่มเรต":last&&iso>last?"พ้นสภาพ":"";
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
  let sumWorked=0, present=0, absent=0, late=0, holidayWork=0;
  const rows=list.map(d=>{
    const dt=new Date(String(d.date)+"T00:00:00+07:00"), dow=isNaN(dt)?0:dt.getDay();
    const special=specialByDate[d.date], premium=special?`×${special.multiplier}`:"";
    const worked=Number(d.workedMinutes||0); sumWorked+=worked;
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
    /* Compact A4: tuned so a full 31-day month fits on ONE page. */
    *{box-sizing:border-box}body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#152235;margin:0;padding:16px;background:#eef1f5}
    .sheet{max-width:760px;margin:0 auto;background:#fff;padding:24px 34px;box-shadow:0 3px 14px rgba(21,44,71,.12)}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:18px;border-bottom:2px solid #173a63;padding-bottom:10px}
    .brand{display:flex;gap:11px;align-items:flex-start;min-width:0}.logo{width:48px;height:48px;object-fit:contain;flex:none}
    .co{font-size:15px;font-weight:700;color:#173a63;margin:0;line-height:1.2}.muted{font-size:12px;color:#42546a;line-height:1.35}
    .doc{min-width:180px;text-align:right}.doc h1{font-size:18px;margin:0;color:#14263d;font-weight:700;line-height:1.1}.doc .en{font-size:12px;letter-spacing:.8px;color:#5c7088;margin-top:2px}.doc .no{font-size:12px;color:#6a7c91;margin-top:4px}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:8px 0 3px;padding:6px 0;border-bottom:1px solid #dbe3ec;font-size:12px;line-height:1.35}.meta .k{color:#6a7c91;display:inline-block;min-width:48px}.meta strong{color:#14263d}
    .sum{display:grid;grid-template-columns:repeat(5,1fr);gap:0;margin:7px 0 2px;border:1px solid #dbe3ec;border-radius:7px;overflow:hidden}
    .sum>div{padding:4px 10px;border-right:1px solid #e7edf3;text-align:center}.sum>div:last-child{border-right:0}.sum span{display:block;font-size:12px;color:#6a7c91}.sum b{display:block;font-size:13px;margin-top:1px;color:#14263d;font-variant-numeric:tabular-nums}.sum b.a{color:#b42318}.sum b.l{color:#b45309}
    table{width:100%;border-collapse:collapse;margin-top:7px;font-size:12px}
    thead th{background:#173a63;color:#fff;font-weight:600;padding:4px 7px;text-align:left}thead th.c{text-align:center}
    tbody tr:nth-child(even){background:#f7f9fb}tbody tr.wk{background:#f1f4f8}
    td{padding:1.8px 7px;border-bottom:1px solid #eef1f5;line-height:1.2}td.c{text-align:center}td.num{text-align:right;font-variant-numeric:tabular-nums}td.d-0{color:#a3433c}td.d-6{color:#2b5a86}
    td.prem{font-size:12px;color:#42546a}td.st{font-weight:600;font-size:12px}.st-ok{color:#14784c}.st-late{color:#b45309}.st-absent{color:#b42318}.st-off{color:#8a98a8;font-weight:500}
    td.empty{text-align:center;color:#8a98a8;padding:12px}
    tfoot td{border-top:1.5px solid #173a63;padding:4px 7px;font-weight:700;color:#173a63;font-size:12px}tfoot td.num{text-align:right;font-variant-numeric:tabular-nums}
    .note{margin-top:7px;padding:5px 10px;border-left:3px solid #173a63;background:#f4f7fa;font-size:12px;color:#51657b;line-height:1.35}
    .sign{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:16px;font-size:12px;color:#42546a;text-align:center}.sign .l{margin-top:26px;border-top:1px dotted #78899b;padding-top:4px}
    .tb{max-width:760px;margin:0 auto 10px;text-align:right}.pbtn{font:inherit;font-size:13px;padding:8px 16px;border:0;border-radius:8px;background:#173a63;color:#fff;cursor:pointer}
    @page{size:A4;margin:10mm}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none;max-width:none;padding:0}.tb{display:none}}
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
      <div class="note">เอกสารแสดงเวลาเข้า–ออกตามข้อมูลที่บันทึกในระบบ ณ วันที่จัดทำ · ตัวคูณอัตราพิเศษ (×N) อ้างอิงปฏิทินวันหยุด/นโยบายที่ตั้งไว้หลังบ้าน</div>
      <div class="sign"><div><div class="l">ผู้จัดทำ</div></div><div><div class="l">ผู้ตรวจสอบ</div></div><div><div class="l">พนักงาน</div></div></div>
    </main></body></html>`;
  if(asHtml)return html;
  const w=window.open("","_blank"); if(!w){toast("เบราว์เซอร์บล็อก popup","bad");return;} w.document.open();w.document.write(html);w.document.close();wirePrintDoc(w);
}

async function doLock(btn){
  if(!lastPreview) return;
  if(!await prelockChecklist({start:lastPreview.startDate,end:lastPreview.endDate})) return;
  if(!await preIssueReview({start:lastPreview.startDate,end:lastPreview.endDate})) return;
  if(false&&!await confirmDialog("ล็อกงวดเงินเดือน",
    `ล็อกงวด <b>${fmtDate(lastPreview.startDate)} – ${fmtDate(lastPreview.endDate)}</b> ยอดรวม <b>${fmtBaht(lastPreview.totalGross)}</b>?<br>
     เมื่อล็อกแล้ว snapshot จะแก้ไม่ได้อีก (immutable) ตรวจตัวเลขให้ตรงกับที่คำนวณมือก่อน`,
    {danger:true, okText:"ยืนยันล็อก"})) return;
  await withBtn(btn, async ()=>{
    try{
      const data=await api("admin_lock_payroll",{startDate:lastPreview.startDate, endDate:lastPreview.endDate, lockedBy:state.reviewer||"Admin", ...payGroupArg()});
      toast("ล็อกงวด "+data.payrollId+" แล้ว","good"); loadPayrollHistory(); await runAfterLock(data.payrollId);
    }catch(err){ toast(err.message,"bad"); }
  });
}

async function loadPayrollHistory(){
  const box=$("#histResult"); if(!box) return;
  try{
    const data=await api("admin_list_payrolls");
    const periods=data.periods||[];
    box.innerHTML = periods.length? `<table><thead><tr><th>งวด</th><th>ช่วง</th><th>สถานะการจ่าย</th><th>ล็อกเมื่อ</th><th>ผู้ล็อกงวด</th><th>ดำเนินการ</th></tr></thead>
      <tbody>${periods.map(p=>`<tr><td class="person">${esc(p.payrollId)}</td>
        <td>${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}</td>
        <td>${p.paymentStatus==="paid"?'<span class="badge good">จ่ายแล้ว</span>':'<span class="badge amber">ล็อกแล้ว · ยังไม่จ่าย</span>'}</td>
        <td>${fmtDateTime(p.lockedAt)}</td><td>${esc(p.lockedBy||"—")}</td>
        <td><div class="row-actions"><button class="btn sub sm" data-pid="${esc(p.payrollId)}">ตรวจงวด / ออก${p.payGroup==="outsource"?"บิล":"สลิป"}</button>${p.paymentStatus!=="paid"?`<button class="btn ok sm" data-paid="${esc(p.payrollId)}">บันทึกว่าจ่ายแล้ว</button>`:`<span class="sub">${p.paidAt?fmtDateTime(p.paidAt):""}${p.paymentReference?" · ref "+esc(p.paymentReference):""}</span>`}${state.role==="owner"&&p.paymentStatus!=="paid"?`<button class="btn sub sm" data-unlock="${esc(p.payrollId)}">ปลดล็อก</button>`:""}</div></td></tr>`).join("")}</tbody></table>`
      : `<div class="empty">ยังไม่มีงวดที่ล็อก</div>`;
    box.querySelectorAll("[data-pid]").forEach(b=>b.onclick=()=>viewSnapshot(b.dataset.pid));
    box.querySelectorAll("[data-unlock]").forEach(b=>b.onclick=()=>unlockPayrollDialog(b.dataset.unlock));
    box.querySelectorAll("[data-paid]").forEach(b=>b.onclick=()=>markPayrollPaidDialog(periods.find(p=>p.payrollId===b.dataset.paid)));
    attachButtonMenu(box,"tbody tr");
  }catch(err){ box.innerHTML=`<div class="empty">${esc(err.message)}</div>`; }
}

// Record that a locked period's salaries were actually transferred. Once paid
// the period can no longer be unlocked.
function markPayrollPaidDialog(p,{reference="",summary="",onDone=null}={}){
  if(!p) return;
  const body=el(`<div class="stack">
    <div class="notice blue">บันทึกว่าโอนเงินเดือนงวด <b>${esc(p.payrollId)}</b> (${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}) แล้ว — หลังบันทึก งวดนี้จะปลดล็อกไม่ได้</div>
    <div class="field"><label for="ppRef">เลขอ้างอิงการโอน / หมายเหตุ</label><input id="ppRef" maxlength="160" placeholder="เช่น เลขที่รายการโอน หรือ โอน KBank 12 ธ.ค." value="${esc(reference)}"></div>${summary?`<p><b>${esc(summary)}</b></p>`:""}
  </div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">บันทึกว่าจ่ายแล้ว</button>`);
  ok.onclick=()=>withBtn(ok, async()=>{
    const paymentReference=body.querySelector("#ppRef").value.trim();
    if(!paymentReference){ fieldBad("#ppRef","กรอกเลขอ้างอิงการโอนก่อน",body); return; }
    try{ await api("admin_mark_payroll_paid",{payrollId:p.payrollId,paymentReference});
      closeModal(); toast("บันทึกการจ่ายงวด "+p.payrollId+" แล้ว","good"); loadPayrollHistory(); onDone?.();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("บันทึกการจ่ายเงินเดือน", body, [cancel, ok]);
}
// Owner-only: reopen a locked, unpaid period. Shows the exact impact from a
// server dry-run, requires a reason, and (when payslips were issued) an
// explicit acknowledgement that those payslips become void.
async function unlockPayrollDialog(payrollId,onDone=null){
  let imp;
  try{ imp=await api("admin_unlock_payroll",{payrollId,dryRun:true}); }
  catch(err){ toast(err.message,"bad"); return; }
  const body=el(`<div class="stack">
    <div class="notice" style="border-color:#e6a4a4;background:#fdeeee">ปลดล็อกงวด <b>${esc(payrollId)}</b> (${fmtDate(imp.startDate)} – ${fmtDate(imp.endDate)}) — ลบยอดที่ล็อกไว้ เพื่อแก้เวลา/เรตแล้วคำนวณและล็อกใหม่</div>
    <div class="sub" style="line-height:1.8">ผลกระทบ:<br>
      · เงินเบิกที่หักในงวดนี้ <b>${fmtInt(imp.advancesReopened)}</b> รายการ จะกลับเป็นยอดค้างหัก<br>
      · รายการปรับยอดที่ใช้ในงวดนี้ <b>${fmtInt(imp.adjustmentsReopened)}</b> รายการ จะกลับเป็นรอเข้างวด<br>
      · เอกสารที่ออกไปแล้ว <b>${fmtInt(imp.payslipsVoided)}</b> ใบ จะถูกยกเลิก (ต้องออกใหม่หลังล็อกงวดใหม่)</div>
    ${imp.payslipsVoided?`<label class="check"><input type="checkbox" id="ulAck"> เข้าใจแล้วว่าเอกสารที่ผู้รับได้รับแล้ว ${fmtInt(imp.payslipsVoided)} ใบ จะใช้ไม่ได้</label>`:""}
    <div class="field"><label for="ulReason">เหตุผลการปลดล็อก (บันทึกใน audit)</label><input id="ulReason" placeholder="เช่น แก้เวลาลงงานผิด วันที่ 12 พ.ย."></div>
  </div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const ok=el(`<button class="btn danger">ปลดล็อกงวด</button>`);
  ok.onclick=()=>withBtn(ok, async()=>{
    const reason=body.querySelector("#ulReason").value.trim();
    if(reason.length<5){ fieldBad("#ulReason","ระบุเหตุผลอย่างน้อย 5 ตัวอักษร",body); return; }
    const ack=body.querySelector("#ulAck"); if(ack&&!ack.checked){ fieldBad("#ulAck","ยืนยันว่าสลิปที่ออกแล้วจะถูกยกเลิก",body); return; }
    try{ await api("admin_unlock_payroll",{payrollId,reason});
      closeModal(); toast("ปลดล็อก "+payrollId+" แล้ว — แก้ไขแล้วคำนวณ/ล็อกใหม่ได้","good"); loadPayrollHistory(); onDone?.();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("ปลดล็อกงวด "+payrollId, body, [cancel, ok]);
}
async function viewSnapshot(payrollId){
  try{
    const data=await api("admin_get_payroll",{payrollId});
    const docLabel=data.payGroup==="outsource"?"บิล":"สลิป";
    const issueByEmployee=Object.fromEntries((data.payslipIssues||[]).map(x=>[x.employeeId,x]));
    const body=el(`<div></div>`);
    body.append(el(`<div class="notice blue">${esc(data.payrollId)} · ${fmtDate(data.startDate)} – ${fmtDate(data.endDate)} · <b>${fmtBaht(data.totalGross)}</b><br><span class="sub">ล็อกยอดแล้วจาก Timesheet · ตรวจรายการแล้วออก${docLabel}ได้ทันที</span></div>`));
    const tbl=el(`<div style="max-height:50vh;overflow:auto;border:1px solid var(--line);border-radius:10px">
      <table><thead><tr><th>พนักงาน</th><th class="num">ปกติ</th><th class="num">OT</th><th class="num">รวม</th><th>เอกสาร</th></tr></thead>
      <tbody>${(data.lines||[]).map(l=>{const issue=issueByEmployee[l.employeeId]; return `<tr><td class="person">${esc(empName(l.employeeId))}<span class="sub">${esc(l.employeeId)}</span></td>
        <td class="num">${fmtHours(l.regularMinutes)}</td><td class="num">${fmtHours(l.otMinutes)}</td>
        <td class="num"><b>${fmtBaht(l.grossPay)}</b></td><td>${issue?`<span class="badge good">ออก${docLabel}แล้ว · ${fmtDateTime(issue.issuedAt)} · #${issue.issueCount||1}</span>`:"<span class=\"sub\">ยังไม่ออก"+docLabel+"</span>"}<br><button class="btn sub sm" data-payslip="${esc(l.employeeId)}">${issue?"ตรวจเวลา / พิมพ์ซ้ำ":"ตรวจ Timesheet"}</button></td></tr>`;}).join("")}</tbody></table></div>`);
    body.append(tbl);
    const exp=el(`<button class="btn sub">ส่งออก CSV</button>`); exp.onclick=()=>exportCSV(data,"locked");
    const register=el(`<button class="btn sub">เปิดทะเบียน${docLabel}</button>`); register.onclick=()=>viewPayslipRegister(payrollId,docLabel);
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
    const body=el(`<div class="stack"><div class="notice blue">ทะเบียน${docLabel}ของงวด <b>${esc(payrollId)}</b> · เก็บเฉพาะ${docLabel}ที่ออกจากยอดงวดที่ล็อกแล้ว</div>${rows.length?`<div style="max-height:50vh;overflow:auto;border:1px solid var(--line);border-radius:10px"><table><thead><tr><th>พนักงาน</th><th>ออกล่าสุด</th><th>ผู้ออก</th><th class="num">ครั้งที่พิมพ์</th></tr></thead><tbody>${rows.map(r=>`<tr><td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}</span></td><td>${fmtDateTime(r.issuedAt)}</td><td>${esc(r.issuedBy||"—")}</td><td class="num">${r.issueCount||1}</td></tr>`).join("")}</tbody></table></div>`:`<div class="empty">ยังไม่มีการออก${docLabel}ในงวดนี้</div>`}</div>`);
    const close=el(`<button class="btn">ปิด</button>`); close.onclick=closeModal;
    openModal("ทะเบียน"+docLabel+" "+payrollId,body,[close]);
  }catch(err){toast(err.message||"เปิดทะเบียนสลิปไม่สำเร็จ","bad");}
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
    const body=el(`<div class="prelock"><div class="notice amber">ต้องแก้ ${items.length} รายการก่อนล็อกงวด ${fmtDate(period.start)} – ${fmtDate(period.end)} · การล็อกรวมพนักงานทุกคน แก้ได้ในรายการนี้เลย</div><div class="prelock-list"></div></div>`);
    const list=body.querySelector(".prelock-list");
    // Bulk fill (owner 2026-12-21): forgotten check-outs/ins get the shift
    // time in one click; each save goes through the normal audited edit.
    let shiftIn="09:00", shiftOut="17:00";
    try{ const st=(await api("admin_get_settings")).settings||{}; shiftIn=st.shift_start||shiftIn; shiftOut=st.shift_end||shiftOut; }catch(_){}
    const timeCount=items.filter(i=>i.kind==="time").length;
    if(timeCount>1){
      const bulk=el(`<button class="btn ok sm" style="margin:8px 0">ใส่เวลาตามกะทุกรายการ (${timeCount}) · เข้า ${shiftIn} / ออก ${shiftOut}</button>`);
      bulk.onclick=()=>withBtn(bulk,async()=>{ for(const b of [...list.querySelectorAll(".prelock-row:not(.done) [data-time-save]")]){ b.click(); await new Promise(r=>setTimeout(r,50)); while(b.disabled) await new Promise(r=>setTimeout(r,100)); } });
      list.before(bulk);
    }
    const next=el('<button class="btn" disabled>ไปขั้นล็อกงวด</button>'), cancel=el('<button class="btn sub">ปิด</button>');
    const refresh=()=>{ const left=list.querySelectorAll(".prelock-row:not(.done)").length; next.disabled=left>0; next.textContent=left?`เหลือ ${left} รายการ`:"ไปขั้นล็อกงวด"; };
    const markDone=(row,text)=>{ row.classList.add("done"); row.querySelector(".prelock-act").innerHTML=`<span class="badge good">${esc(text)}</span>`; refresh(); };
    items.forEach(it=>{
      const who=esc(empName(it.employeeId)||it.employeeId);
      const row=el(`<div class="prelock-row"><div class="prelock-what"><b>${who}</b><small>${fmtDate(it.date)} · ${it.kind==="ot"?`OT รออนุมัติ ${fmtHours(it.minutes)}${it.reason?" · "+esc(it.reason):""}`:it.field==="check_out"?"ไม่มีเวลาออกงาน":"ไม่มีเวลาเข้างาน"}</small></div><div class="prelock-act"></div></div>`);
      const act=row.querySelector(".prelock-act");
      if(it.kind==="time"){
        const inp=el(`<input type="time" aria-label="เวลา${it.field==="check_out"?"ออก":"เข้า"}งาน" value="${it.field==="check_out"?shiftOut:shiftIn}">`), save=el('<button class="btn sm" data-time-save>บันทึกเวลา</button>');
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
    openModal("ตรวจก่อนล็อกงวด",body,[cancel,next]);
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
            <small>หากต้องให้ OT ให้ย้อนกลับไปตรวจ Timesheet รายคนก่อน</small></div></div>`;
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
        html+=`<div class="notice blue">กดดู${docName}ตัวอย่างทีละคนก่อนออกจริง · ยังไม่ล็อกงวด</div><div class="table-wrap"><table><thead><tr><th>ผู้รับเงิน</th><th class="num">รายได้</th><th class="num">หัก</th><th class="num">สุทธิ</th><th></th></tr></thead><tbody>${lines().map(l=>`<tr><td class="person">${esc(empName(l.employeeId))}${l.employmentType==="outsource"?' <span class="badge purple">Outsource</span>':""}</td><td class="num">${fmtBaht(l.grossPay)}</td><td class="num">-${fmtBaht((l.advanceDeduction||0)+(l.sso||0)+(l.wht||0)+(l.otherDeduction||0))}</td><td class="num"><b>${fmtBaht(l.netPay)}</b></td><td><button class="btn sub sm" data-pi-slip="${esc(l.employeeId)}">ดูตัวอย่าง</button></td></tr>`).join("")||'<tr><td colspan="5"><div class="empty">ไม่มีรายการ</div></td></tr>'}</tbody></table></div>`;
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
          <div class="notice amber" style="margin-top:10px">กดแล้ว: ล็อกงวด ${fmtDate(period.start)} – ${fmtDate(period.end)} · บันทึกการหักเงินเบิกจริง · แก้ยอดไม่ได้จนกว่าเจ้าของปลดล็อก</div>`;
        html+=`<div class="preissue-after" style="margin-top:12px;display:grid;gap:8px">${individualId
          ? `<strong>ล็อกทั้งงวด ${fmtInt(L.length)} คน · ออก${docName}เฉพาะ ${esc(empName(individualId))} (${esc(individualId)})</strong>`
          : `<label class="check"><input type="checkbox" id="piIssueAll" checked> เปิดหน้าออก${docName}ทุกคนต่อทันทีหลังล็อก</label>`}
          <span>ยังไม่มีการบันทึกจ่ายเงิน · บันทึกการจ่ายแยกในงวดที่ล็อกแล้ว</span></div>`;
        back.textContent="‹ ย้อนกลับ"; next.textContent=`ยืนยัน ล็อกงวด และออก${docName}`;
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
      body.querySelectorAll("[data-pi-slip]").forEach(b=>b.onclick=()=>draftPayslip(period,b.dataset.piSlip));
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
      payrollId=d.payrollId; toast("ล็อกงวด "+payrollId+" แล้ว","good"); await runAfterLock(payrollId);
      try{ loadPayrollHistory(); }catch(_){}
    }
    const ok=await issuePayslip({payrollId,startDate:period.start,endDate:period.end},employeeId);
    await viewSnapshot(payrollId);
    return ok;
  }catch(err){ toast(err.message||"ออกสลิปไม่สำเร็จ","bad"); return false; }
}
// Lock the run and issue every slip in one go (owner 2026-12-22): same
// checklist + 3-step review as a single slip, then issueAllPayslips.
async function lockThenIssueAll(period){
  let win=null, locked=false;
  try{
    clearApiReadCache();
    const list=await api("admin_list_payrolls");
    const grp=payGroupsOn()?_payGroup:"all";
    let payrollId=(list.periods||[]).find(x=>x.startDate===period.start&&x.endDate===period.end&&(grp==="all"||(x.payGroup||"all")===grp||(x.payGroup||"all")==="all"))?.payrollId;
    if(!payrollId){
      if(!await prelockChecklist(period)) return false;
      if(!await preIssueReview(period,null,()=>win=openIssueWindow())) return false;
      const d=await api("admin_lock_payroll",{startDate:period.start,endDate:period.end,lockedBy:state.reviewer||"Admin",...payGroupArg()});
      payrollId=d.payrollId; locked=true; toast("ล็อกงวด "+payrollId+" แล้ว","good"); await runAfterLock(payrollId);
      try{ loadPayrollHistory(); }catch(_){}
    }
    const data=await api("admin_get_payroll",{payrollId});
    await issueAllPayslips({...data,payrollId,startDate:data.startDate||period.start,endDate:data.endDate||period.end},win);
    await viewSnapshot(payrollId);
    return true;
  }catch(err){ if(!locked) try{ win?.close(); }catch(_){} toast(err.message||"ออกสลิปไม่สำเร็จ","bad"); return false; }
}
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
    const types=[...new Set(["ลาป่วย","ลากิจ","ลาพักร้อน","อื่นๆ",r.leaveType].filter(Boolean))];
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
    const rows=[
      ...(ot.requests||[]).filter(x=>x.employeeId===employeeId&&x.requestType==="overtime"&&x.workDate>=range.start&&x.workDate<=range.end).map(x=>({kind:"ot",id:x.requestId,date:x.workDate,text:`OT ${fmtHours(x.requestedMinutes)}`,status:x.status,reason:x.reason})),
      ...(lv.requests||[]).filter(x=>x.employeeId===employeeId&&(x.endDate||x.startDate)>=range.start&&x.startDate<=range.end).map(x=>({kind:"leave",id:x.requestId,date:x.startDate,text:`${x.leaveType} ${fmtDate(x.startDate)}${x.endDate&&x.endDate!==x.startDate?" – "+fmtDate(x.endDate):""}`,status:x.status,reason:x.reason})),
    ].sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    host.querySelector(".pm-req-panel")?.remove();
    const panel=el(`<section class="pm-req-panel"><div class="pm-req-head"><b>คำขอ OT และลาในงวดนี้</b><small>${rows.length?"คลิกขวาหรือปุ่ม ⋯ เพื่อแก้ไขหรือลบ":"ไม่มีคำขอในงวดนี้"}</small></div>${rows.map(x=>`<div class="pm-req-row" data-kind="${x.kind}" data-id="${esc(x.id)}"><span class="pm-req-date">${fmtDate(x.date)}</span><span class="pm-req-text">${esc(x.text)}${x.reason?`<small>${esc(x.reason)}</small>`:""}</span><span class="badge ${x.status==="approved"?"good":x.status==="pending"?"amber":"grey"}">${esc(REQ_STATUS[x.status]||x.status)}</span><span class="pm-req-act"></span></div>`).join("")}</section>`);
    host.append(panel);
    const reload=()=>softReload();
    panel.querySelectorAll(".pm-req-row").forEach(row=>{
      const items=[...(row.dataset.kind==="ot"&&row.querySelector(".badge.amber")?[{label:"อนุมัติ / ปฏิเสธ OT",fn:()=>otReviewDialog(employeeId,range.start,range.end,reload)}]:[]),...recordMenu(row.dataset.kind,row.dataset.id,reload)];
      attachRowMenu(row,items,{button:true,into:".pm-req-act"});
    });
  }catch(_){ }
}
async function draftPayslip(period, employeeId){
  try{
    clearApiReadCache();
    const data=await api("admin_preview_payroll",{startDate:period.start,endDate:period.end,...payGroupArg()});
    const line=(data.lines||[]).find(l=>l.employeeId===employeeId);
    if(!line) return toast("ไม่พบยอดของพนักงานในงวดนี้","bad");
    await printPayslip(line,{start:period.start,end:period.end,draft:true},true);
    toast("เปิดตัวอย่างสลิปแล้ว · ล็อกงวดก่อนออกสลิปจริง","good");
  }catch(err){ toast(err.message||"ดูตัวอย่างสลิปไม่สำเร็จ","bad"); }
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
  let list, mode="hour", outBy={}, shiftEnd="17:00";
  try{
    clearApiReadCache();
    const [tr,se,att]=await Promise.all([api("admin_list_time_requests"),api("admin_get_settings").catch(()=>({settings:{}})),start?api("admin_attendance_days",{startDate:start,endDate:end}).catch(()=>({days:[]})):Promise.resolve({days:[]})]);
    list=(tr.requests||[]).filter(r=>r.requestType==="overtime"&&r.status==="pending"&&(!start||r.workDate>=start)&&(!end||r.workDate<=end)).sort((x,y)=>String(x.workDate).localeCompare(String(y.workDate))||String(empName(x.employeeId)).localeCompare(String(empName(y.employeeId)),"th"));
    mode=(se.settings||{}).ot_rounding||"hour"; shiftEnd=(se.settings||{}).shift_end||"17:00";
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
        :`<tr data-i="${i}"><td><input type="checkbox" data-otq-sel ${r._sel!==false?"checked":""}></td><td>${fmtDate(r.workDate)}</td><td>${esc(empName(r.employeeId)||r.employeeId)}</td><td class="num">${esc(out||"—")}</td><td class="num">${fmtHours(r.requestedMinutes)}</td><td class="num"><input type="number" min="0" max="720" step="1" value="${r._give}" data-otq-min style="width:72px">${r._give!==r.requestedMinutes?`<br><small class="sub">${r._give?"ปัดเป็น "+fmtHours(r._give):"ไม่ถึง 1 ชม."}</small>`:""}${otActualNote(r._give,out,shiftEnd)}</td><td><div class="row-actions"><button type="button" class="btn ok sm" data-otq="approved" ${r._give>0?"":"disabled"}>อนุมัติ</button><button type="button" class="btn danger sm" data-otq="rejected">ตัด</button></div></td></tr>`; }).join("")}</tbody></table></div>`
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
  w.document.write(`<!doctype html><html lang="th"><meta charset="utf-8"><title>Timesheet และเอกสารค่าจ้าง</title><style>
    @page{size:A4;margin:10mm}body{margin:0;background:#edf2f8}section+section{break-before:page}
    button{margin:12px;padding:10px;background:#143860;color:white;border:none}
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
    if(!printed){toast("บันทึกสลิปแล้ว แต่เปิดหน้าพิมพ์ไม่ได้ · ดูทะเบียนก่อนพิมพ์ซ้ำ","bad");return false;}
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
  URL.revokeObjectURL(url); toast(msg||"ส่งออก CSV แล้ว","good");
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
  const data=await api("admin_attendance_days",{startDate,endDate});
  const list=(data&&data.days)||[];
  if(!list.length){ toast("ไม่มีข้อมูลเวลาในช่วงที่เลือก","bad"); return; }
  const rows=[["date","employee_id","employee_name","check_in","check_out","worked_minutes","status"]];
  list.forEach(r=>rows.push([
    r.date||"", r.employeeId||"", r.name||empName(r.employeeId)||"",
    r.checkIn||"", r.checkOut||"", r.workedMinutes||0, r.status||""]));
  downloadCSV("attendance_"+startDate+"_"+endDate+".csv", rows, "ส่งออกเวลาเข้าออกแล้ว");
}
// Date-range picker for the attendance export; defaults to the current month.
function attendanceExportDialog(defaultStart=null,defaultEnd=null){
  const range=payrollRange("current");
  const first=defaultStart||range.start;
  const today=defaultEnd||range.end;
  const body=el(`<div>
    <p class="sub" style="margin:0 0 12px">เลือกช่วงวันที่เพื่อส่งออกเวลาเข้า-ออกเป็นไฟล์ CSV (เปิดใน Excel ได้)</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="field"><label>ตั้งแต่วันที่</label><input id="attExpStart" type="date" value="${first}"></div>
      <div class="field"><label>ถึงวันที่</label><input id="attExpEnd" type="date" value="${today}"></div>
    </div></div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const run=el(`<button class="btn">ส่งออก CSV</button>`);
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
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">นโยบายค่าจ้าง</div><h2>อัตราค่าจ้างและสิทธิ์ OT</h2><p>กำหนดอัตรารายบุคคลก่อน แล้วจึงใช้กติกาส่วนกลางสำหรับ OT ที่อนุมัติแล้ว</p></div><div class="directory-count"><b>${fmtInt(missing)}</b> คนยังไม่ตั้งเรต</div></div>
      <div class="notice blue"><b>ส่วนที่ 1 · อัตราค่าจ้างรายบุคคล</b> — กำหนดค่าจ้างตามวันที่มีผล เพื่อใช้คำนวณค่าแรงฐานและสิทธิ์ OT · ตั้งแล้ว <b>${fmtInt(withRule)}</b> คน${missing?` · <span style="color:#b45309">ยังไม่ตั้ง ${fmtInt(missing)} คน</span>`:""}</div>
      ${belowMin?`<div class="notice" style="border-color:#e6a4a4;background:#fdeeee"><div>⚠ <b>${fmtInt(belowMin)} คน</b> มีเรตค่าจ้างต่ำกว่าค่าจ้างขั้นต่ำ (${fmtBaht(minWage)}/วัน) ที่ตั้งไว้ — ตรวจสอบและปรับให้เป็นไปตามกฎหมาย (ดูเครื่องหมายในคอลัมน์อัตราฐาน)</div></div>`:""}
      <div class="panel"><div class="head"><h2>อัตราค่าจ้างพนักงาน</h2><span class="sub" style="margin-left:8px">เลือกพนักงาน แล้วตั้งเรตหรือแก้ไขในหน้าต่างเดียว</span></div>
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
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;font-size:12px;color:var(--muted)">
            <span><span class="lgd" style="background:#eef0f3;border:.5px solid var(--line)"></span> ปกติ ×1</span>
            <span><span class="lgd" style="background:#e4f6ea;border:1px solid #12834b"></span> ×1.5</span>
            <span><span class="lgd" style="background:#fbeed9;border:1px solid #a95e00"></span> ×2</span>
            <span><span class="lgd" style="background:#fce7ea;border:1px solid #b7354c"></span> ×3 / วันหยุด</span>
          </div>
          <div class="otcal-dow" style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px;font-size:11px;color:var(--muted);margin-bottom:5px">
            <div>อา</div><div>จ</div><div>อ</div><div>พ</div><div>พฤ</div><div>ศ</div><div>ส</div></div>
          <div id="otCalGrid" style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px"></div>
        </div>
      </div>`;
    const tb=$("#ruleRows");
    const basisLabel=b=>b==="monthly"?"เงินเดือน":b==="daily"?"รายวัน":b==="hourly"?"รายชั่วโมง":"—";
    tb.innerHTML=payRulesCache.map(r=>`<tr data-id="${esc(r.employeeId)}">
        <td class="person">${esc(r.name)}<span class="sub">${esc(r.employeeId)}${r.role?" · "+esc(r.role):""}</span></td>
        <td>${r.hasRule?basisLabel(r.payBasis):'<span class="sub">ยังไม่ตั้ง</span>'}</td>
        <td class="num">${r.hasRule?fmtBaht(r.baseRate)+(minWage>0&&r.status==="active"&&effectiveDailyRate(r.payBasis,r.baseRate,r.standardHours,r.daysPerMonth)<minWage?` <span title="ต่ำกว่าค่าจ้างขั้นต่ำ ${fmtBaht(minWage)}/วัน" style="color:#c0392b;font-weight:700">⚠</span>`:""):"—"}</td>
        <td class="num">${r.hasRule?r.standardHours:"—"}</td>
        <td>${r.hasRule?(r.effectiveFrom?fmtDate(r.effectiveFrom):(r.updatedAt?`<span class="sub" title="ยังไม่ได้ระบุวันที่มีผล — แสดงวันที่แก้ไขล่าสุด">แก้ไข ${fmtDate(String(r.updatedAt).slice(0,10))}</span>`:"—")):"—"}</td>
        <td>${r.hasRule?(r.otEnabled?(r.otHourlyRate?`<span class="badge">${fmtBaht(r.otHourlyRate)}/ชม.</span>`:`<span class="badge">×${r.otMultiplier}</span>`):'<span class="badge grey">ปิด</span>'):"—"}</td>
        <td>${r.hasRule&&r.premiumDate?`${esc(r.premiumDate)} <span class="sub">×${r.premiumMultiplier}</span>`:"—"}</td>
        <td>${r.status==="active"?'<span class="badge"><span class="dot"></span>ใช้งาน</span>':'<span class="badge grey">ปิดใช้งาน</span>'}</td>
        <td><div class="row-actions"><button class="btn sub sm" data-rule="${esc(r.employeeId)}">${r.hasRule?"แก้ไข":"ตั้งเรต"}</button></div></td>
      </tr>`).join("");
    tb.querySelectorAll("[data-rule]").forEach(b=>b.onclick=()=>payRuleDialog(payRulesCache.find(x=>x.employeeId===b.dataset.rule)));
    tb.querySelectorAll("tr[data-id]").forEach(tr=>{ const r=payRulesCache.find(x=>x.employeeId===tr.dataset.id);
      attachRowMenu(tr, [{label:(r.hasRule?"แก้ไขเรต":"ตั้งเรต"), fn:()=>payRuleDialog(r)}]); });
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
      <div><span class="lgd" style="background:#e4f6ea;border:1px solid #12834b"></span> OT วันทำงานปกติ</div>
      <div>× <input id="otMul" type="number" min="1" step="0.1" value="${esc(v("ot_multiplier","1.5"))}" style="width:80px"></div>
      <div><span class="lgd" style="background:#fbeed9;border:1px solid #a95e00"></span> วันอาทิตย์</div>
      <div>× <input id="otSun" type="number" min="1" step="0.1" value="${esc(v("ot_sunday_multiplier","2"))}" style="width:80px"></div>
      <div><label class="check" style="gap:6px"><input type="checkbox" id="otSatOn" ${satOn?"checked":""}> วันเสาร์</label></div>
      <div>× <input id="otSat" type="number" min="1" step="0.1" value="${esc(v("ot_saturday_multiplier","1.5"))}" style="width:80px"></div>
      <div><span class="lgd" style="background:#fce7ea;border:1px solid #b7354c"></span> วันหยุดนักขัตฤกษ์</div>
      <div>× <input id="otHol" type="number" min="1" step="0.1" value="${esc(v("holiday_multiplier","2"))}" style="width:80px"></div>
    </div>
    <div class="notice blue" style="margin-top:14px">ลำดับ: ตัวคูณในปฏิทิน (รายวัน) → วันหยุดนักขัตฤกษ์ → เสาร์/อาทิตย์ → OT ปกติ</div>
    <div class="toolbar" style="margin-top:12px"><button class="btn" id="otSave">บันทึกกติกา</button></div>`;
  $("#otSave").onclick=(e)=>withBtn(e.target, async()=>{
    const satWorkday=String(v("workdays","1,2,3,4,5")).split(",").map(x=>x.trim()).includes("6");
    if(satWorkday && $("#otSatOn").checked && !(Number($("#otSat").value||"1.5")>=1.5))
      return fieldBad("#otSat","วันเสาร์เป็นวันทำงาน ตัวคูณ OT วันเสาร์ต้องไม่ต่ำกว่า 1.5 เท่า (กฎหมายแรงงาน)");
    try{
      await api("admin_save_settings",{settings:{
        ot_auto_apply:$("#otAuto").checked?"true":"false",
        ot_multiplier:$("#otMul").value||"1.5", ot_sunday_multiplier:$("#otSun").value||"2",
        ot_saturday_enabled:$("#otSatOn").checked?"true":"false", ot_saturday_multiplier:$("#otSat").value||"1.5",
        holiday_multiplier:$("#otHol").value||"2"}});
      clearApiReadCache(); toast("บันทึกกติกา OT แล้ว","good");
    }catch(err){ toast(err.message,"bad"); }
  });
}

/* ===== OT multiplier calendar ===== */
let _otCalMonth=null, _otHolidays=[];
const OTCAL_TH_MON=["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน","กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"];
const OT_COLORS={1.5:["#e4f6ea","#12834b"],2:["#fbeed9","#a95e00"],3:["#fce7ea","#b7354c"]};
// Dark theme: same hue per multiplier, as deep tints with light text, so the
// calendar keeps its colour meaning without bright pastel blocks.
const OT_COLORS_DARK={1.5:["#26401a","#c5e59e"],2:["#4a3410","#fbd08a"],3:["#4d1f22","#f7a8a8"]};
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
      <div style="font-size:12px;color:${col?fg:(dow===0?"var(--c-red)":dow===6?"var(--c-blue)":"var(--ink)")}">${d}</div>
      ${m>1?`<div style="position:absolute;right:5px;bottom:4px;font-size:13px;font-weight:600;color:${fg};opacity:${eff.derived?.72:1}">×${m}</div>`:""}
      ${dayLabel?`<div style="font-size:12px;line-height:1.15;margin-top:1px;padding-right:30px;color:${col?fg:"var(--muted)"};overflow:hidden;max-height:24px">${esc(dayLabel)}</div>`:""}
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
    <div style="padding:7px 12px;color:var(--muted);font-size:11px;border-bottom:1px solid var(--line)">${esc(iso)}${h&&h.name?" · "+esc(h.name):""}</div>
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
        ${[["0","ปกติ ×1"],["1.5","×1.5"],["2","×2"],["3","×3"]].map(([m,l])=>`<button type="button" class="btn sub sm otd-p" data-m="${m}" ${String(cur)===m?'style="border-color:#10b981;color:#10b981"':""}>${l}</button>`).join("")}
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

function payRuleDialog(r){
  if(!r){ toast("ไม่พบพนักงาน","bad"); return; }
  const body=el(`<div></div>`);
  body.append(el(`<div class="notice blue">เรตค่าจ้างของ <b>${esc(r.name)}</b> <span class="sub">(${esc(r.employeeId)})</span></div>`));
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
  body.append(field("เรตนี้มีผลตั้งแต่",`<input id="rEff" type="date">`));
  const history=r.history||[];
  body.append(el('<div class="sub">เริ่มใช้อัตราใหม่ในวันที่เลือก เงินเดือนเต็มเดือนที่เปลี่ยนระหว่างเดือนจะเฉลี่ยตามวันปฏิทิน งวดที่ล็อกแล้วคงยอดเดิม</div>'));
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
  const ok=el(`<button class="btn ok">บันทึกเรต</button>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const rateLabelEl=()=>body.querySelector("#rRate").closest(".field").querySelector("label");
  const updOt=()=>{
    const basis=body.querySelector("#rBasis").value, rate=parseFloat(body.querySelector("#rRate").value)||0,
      hours=parseFloat(body.querySelector("#rHours").value)||8, days=parseFloat(body.querySelector("#rDays").value)||30,
      mul=parseFloat(body.querySelector("#rOtMul").value)||1.5, fixed=parseFloat(body.querySelector("#rOtFixed").value)||0;
    if(rateLabelEl()) rateLabelEl().textContent = basis==="monthly"?"เงินเดือน (บาท/เดือน)":basis==="daily"?"ค่าแรง (บาท/วัน)":"ค่าแรง (บาท/ชม.)";
    body.querySelector("#rDays").closest(".field").style.display = basis==="monthly"?"":"none";
    const baseHr = basis==="monthly"? rate/days/hours : basis==="daily"? rate/hours : rate;
    const legal=baseHr*1.5;
    otBox.innerHTML = fixed>0
      ? `ค่า OT วันปกติ <b>${fmtBaht(fixed)}</b>/ชม. (กำหนดเอง) · วันหยุด ×2 = <b>${fmtBaht(fixed*2/mul)}</b>/ชม.${fixed+0.005<legal?`<br><b style="color:#b42318">ต่ำกว่าขั้นต่ำตามกฎหมาย ${fmtBaht(legal)}/ชม.</b> <span class="sub">(1.5 เท่าของค่าจ้างต่อชั่วโมง ${fmtBaht(baseHr)})</span>`:""}`
      : `ค่าแรง/ชม. (ฐาน) ≈ <b>${fmtBaht(baseHr)}</b> · อัตรา OT/ชม. ≈ <b>${fmtBaht(baseHr*mul)}</b>${basis==="monthly"?` <span class="sub">(${rate} ÷ ${days} ÷ ${hours})</span>`:""}`;
  };
  ["#rBasis","#rRate","#rHours","#rDays","#rOtMul","#rOtFixed"].forEach(s=>body.querySelector(s).oninput=updOt);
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
    const warn=el('<div class="notice" id="rEffFirst" style="margin-top:8px">เรตแรกของพนักงานคนนี้ · วันที่ทำงานก่อนวันที่มีผลจะ<b>ไม่ได้รับค่าจ้าง</b> ตั้งเป็นวันเริ่มงานจริง</div>');
    body.querySelector("#rEff").closest(".field").after(warn);
  }
  updOt();
  ok.onclick=()=>withBtn(ok, async ()=>{
    const baseRate=parseFloat(body.querySelector("#rRate").value);
    if(!(baseRate>0)||!body.querySelector("#rRate").validity.valid){ fieldBad("#rRate","กรอกค่าจ้างมากกว่า 0 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง",body); return; }
    { const warn=rateLooksWrong(body.querySelector("#rBasis").value,baseRate); if(warn&&!confirm(warn)) return; }
    const effectiveFrom=body.querySelector("#rEff").value;
    if(!effectiveFrom){ fieldBad("#rEff","เลือกวันที่เรตนี้มีผล",body); return; }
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
      <div class="directory-page-head bvn-page-head timesheet-page-head"><div><div class="route-eyebrow">ทะเบียนเวลาทำงาน</div><h2>ตรวจเวลา</h2><p>ตรวจทั้งเดือน เลือกพนักงาน และแก้ไขเวลาได้จากหน้าเดียว</p></div>
        <div class="time-month-nav" id="pmNav"><button class="btn sub sm" id="pmPrev" aria-label="เดือนก่อน" title="เดือนก่อน">‹</button><b id="pmLabel" style="min-width:120px;text-align:center">—</b><button class="btn sub sm" id="pmNext" aria-label="เดือนถัดไป" title="เดือนถัดไป">›</button></div>
      </div>

      ${_payrollReturnBanner&&_payrollLastRange?`<div class="payroll-return-bar" role="status"><span>กำลังตรวจเวลาสำหรับงวด <b>${fmtDate(_payrollLastRange.start)} – ${fmtDate(_payrollLastRange.end)}</b> · ตรวจเสร็จแล้วกลับไปออกเอกสาร</span><button type="button" class="btn sm" id="payrollReturnBtn">← ${_reviewReturn==="rounds"?"กลับไปรอบจ่าย":"กลับไปงวดเงินเดือน"}</button></div>`:""}
      <div class="ts-exception-view">
        <div class="ts-exception-note ts-operator-brief"><span id="pmShiftNote"></span><span>ตรวจข้อยกเว้นก่อนปิดงวด · เลือกทั้งหมดเพื่อดูทุกวันในเดือนที่เลือก</span></div>
        <div class="ts-exception-layout ts-detail-layout">
          <section class="panel ts-detail-main"><div id="pmDetail" class="pm-detail"><div class="empty">กำลังโหลดรายละเอียดพนักงาน…</div></div></section>
          <aside class="panel ts-status-rail"><div class="head"><div><b>สถานะพนักงาน</b><span class="sub">เลือกคนเพื่อดูและแก้ไขเวลา</span></div><span id="pmRosterCount" class="badge">—</span></div><div class="body flush"><div class="pm-type-filter" role="group" aria-label="กรองตามประเภทพนักงาน"><button type="button" data-pm-type="all">ทั้งหมด</button><button type="button" data-pm-type="daily">รายวัน</button><button type="button" data-pm-type="monthly">รายเดือน</button><button type="button" data-pm-type="outsource">Outsource</button></div><input type="search" id="pmSearch" placeholder="ค้นหาชื่อหรือรหัสพนักงาน" aria-label="ค้นหาชื่อหรือรหัสพนักงาน"><div id="pmMatrix" class="pm-exception-host"><div class="empty">กำลังโหลด…</div></div></div></aside>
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
    <div class="grid2"><div class="field"><label>ประเภท</label><select id="lvType"><option>ลาป่วย</option><option>ลากิจ</option><option>ลาพักร้อน</option></select></div>
    <div class="field"><label>ถึงวันที่</label><input id="lvEnd" type="date" value="${esc(pre.date)}" min="${esc(pre.date)}"></div></div>
    <div class="field"><label>เหตุผล (ไม่บังคับ)</label><input id="lvReason" maxlength="300" placeholder="เช่น แจ้งทางโทรศัพท์"></div>
    <p class="sub">เริ่มวันที่ ${fmtDate(pre.date)} · ระบบนับสิทธิลาตามโควตาเหมือนใบลาปกติ</p></div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const ok=el(`<button class="btn ok">บันทึกวันลา</button>`);
  ok.onclick=()=>withBtn(ok,async()=>{ try{ await api("admin_add_leave",{employeeId:pre.employeeId,startDate:pre.date,endDate:$("#lvEnd",body).value||pre.date,leaveType:$("#lvType",body).value,reason:$("#lvReason",body).value}); clearApiReadCache(); closeModal(); toast("บันทึกวันลาแล้ว","good"); if(typeof refresh==="function") refresh(); }catch(err){ toast(err.message,"bad"); } });
  openModal("บันทึกเป็นวันลา",body,[cancel,ok]);
}
function openAttendanceRecordDialog(day, refresh){
  if(!day) return;
  const today=todayISO(), isToday=day.date===today;
  const status=day.status==="complete"?"เวลาครบ":day.checkIn?"รอเช็กเอาต์":"ไม่มีเวลาเข้า";
  const body=el(`<div><section class="employee-review-summary"><div class="employee-review-identity"><div class="profile-line"><div class="pm-av">${esc((day.name||day.employeeId||"?").trim().slice(0,2))}</div><div><h4>${esc(day.name||empName(day.employeeId)||day.employeeId)}</h4><p>${esc(day.employeeId||"")} · ${fmtDate(day.date)}</p></div></div></div><div class="employee-review-history"><h4>สถานะ Timesheet</h4><div><span>${esc(status)}</span><b>${day.status==="complete"?"ครบ":"ต้องตรวจ"}</b></div></div></section><section class="employee-review-calendar"><div class="employee-review-today"><div><span>เวลาเข้า</span><b>${esc(day.checkIn||"—")}</b></div><div><span>เวลาออก</span><b>${esc(day.checkOut||"—")}</b></div><div><span>ชั่วโมงทำงาน</span><b>${day.workedMinutes?fmtHours(day.workedMinutes):"—"}</b></div><div><span>แหล่งข้อมูล</span><b>บันทึกเวลา</b></div></div><div class="notice blue" style="margin-top:12px"><div><b>การแก้ไขต้องทำจากรายการที่จำเป็นเท่านั้น</b><br><span class="sub">ระบบจะไม่แก้ยอดเงินเดือนย้อนหลังจนกว่าจะคำนวณ Payroll run ใหม่</span></div></div></section></div>`);
  const empId=day.employeeId, name=day.name||empName(day.employeeId)||day.employeeId, curIn=day.checkIn||"", curOut=day.checkOut||"";
  const refreshAfter=()=>{ if(typeof refresh==="function") refresh(); if(state.page==="dashboard") void renderDashboard(); };
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  if(hasBackendCapability("attendanceEdit")){
    const editor=el(`<section class="att-edit" style="margin-top:4px">
      <div style="display:flex;align-items:center;gap:10px;margin:10px 0"><label style="width:72px;font-size:12px;color:var(--muted)">เวลาเข้า</label><input id="edIn" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(curIn)}" style="width:150px;flex:none"><button type="button" class="btn danger sm" data-clr="check_in"${curIn?"":" disabled"}>ลบ</button></div>
      <div style="display:flex;align-items:center;gap:10px;margin:10px 0"><label style="width:72px;font-size:12px;color:var(--muted)">เวลาออก</label><input id="edOut" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(curOut)}" style="width:150px;flex:none"><button type="button" class="btn danger sm" data-clr="check_out"${curOut?"":" disabled"}>ลบ</button></div>
      <div class="notice blue" style="margin-top:6px">แก้ไข/ลบเวลาจะบันทึกโดย ${esc(state.reviewer||"Admin")} และเก็บประวัติเดิมไว้เพื่อตรวจสอบย้อนหลัง (ไม่ลบจริงจากฐานข้อมูล)</div></section>`);
    body.appendChild(editor);
    editor.querySelectorAll("[data-clr]").forEach(btn=>btn.onclick=async()=>{
      const field=btn.dataset.clr, lbl=field==="check_in"?"เวลาเข้า":"เวลาออก";
      if(!await confirmDialog("ลบ"+lbl, `ลบ${lbl}ของ <b>${esc(name)}</b> วันที่ <b>${fmtDate(day.date)}</b>?<br><span class="sub">เก็บประวัติเดิมไว้เพื่อ audit</span>`, {danger:true,okText:"ลบ"})) return;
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
  openModal("รายละเอียด Timesheet",body,actions);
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
let pmFilter="all";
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
  return mins<pmHM(settings?.shift_end||"17:00")+ot;
}
function reviewOvertime(day,settings,request){
  if(!day?.checkIn||!day.checkOut||day.status!=="complete")return {label:"—",check:false};
  const extra=Math.max(0,pmHM(day.checkOut)-pmHM(settings.shift_end||"17:00"));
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
async function overtimeWarnings(period,lines){
  const range={startDate:period.start,endDate:period.end};
  const [att,ot,config]=await Promise.all([api("admin_attendance_days",range),api("admin_list_time_requests",range),api("admin_get_settings")]);
  const ids=new Set(lines.map(l=>l.employeeId)),requests=reviewRequests(ot.requests||[]);
  return (att.days||[]).filter(d=>ids.has(d.employeeId)&&reviewOvertime(d,config.settings||{},requests.get(d.employeeId+"|"+d.date)).check);
}
async function openSheetPayroll(m,r){
  if(pmDirty())return toast("บันทึกเวลาก่อนตรวจยอด","bad");
  try{
    await loadPayWeeklySetting();
    const id=m.e.id;
    if(m.pl.lockedId)return openLockedPerson(m.pl.lockedId,id);
    _payGroup=isOutsourceEmp(id)?"outsource":_payWeeklyOn&&m.pl.payBasis==="daily"?"daily":"monthly";
    const period={start:r.start,end:r.end,fromSheet:true};
    const {periods=[]}=await api("admin_list_payrolls");
    const overlap=periods.filter(p=>p.startDate<=r.end&&p.endDate>=r.start&&(!payGroupsOn()||!p.payGroup||p.payGroup==="all"||p.payGroup===_payGroup));
    if(overlap.length){
      const exact=overlap.find(p=>p.startDate===r.start&&p.endDate===r.end);
      if(!exact){
        const body=el('<div><p>เลือกงวดที่ล็อกแล้วเพื่อพิมพ์เอกสารตามยอดเดิม</p></div>');
        for(const p of overlap){
          const b=el('<button class="btn sub"></button>');
          b.textContent=fmtDate(p.startDate)+" – "+fmtDate(p.endDate);
          b.onclick=()=>openLockedPerson(p.payrollId,id);
          body.append(b);
        }
        openModal("เลือกงวด · "+empName(id),body,[]);return;
      }
      return await openLockedPerson(exact.payrollId,id);
    }
    if(payWeekly()&&(Date.parse(r.end)-Date.parse(r.start)!==6*864e5)){
      $("#pmNav")?.parentNode.querySelector(".sheet-tools select")?.focus();
      toast("เลือกสัปดาห์ที่ด้านบนของหน้าตรวจเวลา","bad");return;
    }
    await refreshSheetPayroll(period,id);
  }catch(err){toast(err.message,"bad");}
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
async function refreshSheetPayroll(period,id){
  clearApiReadCache();
  const pv=await api("admin_preview_payroll",{startDate:period.start,endDate:period.end,...payGroupArg()});
  const line=pv.lines.find(l=>l.employeeId===id);
  if(!line)return toast("ไม่พบยอดในงวดนี้ ตรวจเรตและกลุ่มจ่ายเงิน","bad");
  await payrollTimesheetDialog(line,{...period,people:pv.lines},null,{inPlace:modalOpen()});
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
    const lockedPeriods=pay?(await api("admin_list_payrolls")).periods.filter(p=>p.startDate===r.start&&p.endDate===r.end):[];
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
    const shiftMin=pmHM(shiftLabel)+graceMin;
    ownerState.pmShift=`${shiftLabel}${graceMin?` (+${graceMin} น.)`:""}`;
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
          const lateFlag=d.checkIn && pmHM(d.checkIn)>shiftMin;
          if(d.status==="complete"){ if(ws>=480) full8++; ot=reviewOvertime(d,settings,requests.get(e.id+"|"+iso)).check;
            if(lateFlag){ late++; base="late"; } else { present++; base="present"; } }
          // Today is not over: checked in without a check-out yet means at work, not incomplete.
          else if(stillAtWork(d,settings,requests.get(e.id+"|"+iso))){ working=true; base=lateFlag?"late":"present"; }
          else { incomplete++; base="late"; if(d.checkIn&&!d.checkOut) incNoOut++; else if(!d.checkIn&&d.checkOut) incNoIn++; }
        } else if(outside(iso)){ base="off"; }
        else if(isWork && leaveSet.has(e.id+":"+iso)){ base="leave"; }
        else if(isWork && !future && iso!==today){ absent++; base="absent"; }
        else base=isWork?"future":"off";
        cells.push({otLabel:requestRes?reviewOvertime(d,settings,requests.get(e.id+"|"+iso)).label:"ตรวจ OT ไม่ได้",outside:!d?outside(iso):"",plan:plans.get(iso)||0,dn,iso,dow,base,ot,working,d,isToday:iso===today,holName:holName||""});
      }
      return {e,alerts:(pay?.reviewIssues||[]).filter(i=>i.employeeId===e.id),otLoaded:!!requestRes,present,late,absent,incomplete,incNoOut,incNoIn,workedMin,full8,cells,previewOk:!!payBy[e.id],pl:payBy[e.id]||{}};
    });
    const nav=$("#pmNav");
    if(nav){
      nav.querySelector(".sheet-tools")?.remove();
      const tools=el('<span class="sheet-tools" style="display:flex;flex-wrap:wrap;gap:6px"></span>');
      nav.before(tools);
      nav.parentNode.querySelectorAll(".sheet-tools").forEach(n=>{if(n!==tools)n.remove()});
      if(settings.daily_weekly_pay==="true"){
        const pick=el('<select aria-label="เลือกงวดตรวจเวลา" style="max-width:240px"><option value="">ทั้งเดือน</option></select>');
        const month=pmRange();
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
        tools.append(pick);
      }
      const missing=pmModel.filter(m=>!m.pl.lockedId).flatMap(m=>m.cells.filter(c=>c.d?.checkIn&&!c.d.checkOut&&c.iso<today&&m.e.status==="active").map(c=>({m,c})));
      if(missing.length&&hasBackendCapability("attendanceEdit")){
        const btn=el('<button class="btn sub sm">เติมเวลาออกที่ขาด ('+missing.length+')</button>');
        btn.onclick=()=>{if(!pmDirty())missingCheckout(missing);else toast("บันทึกเวลาก่อน","bad");};
        tools.append(btn);
      }
      if(hasBackendCapability("attendanceEdit")){
        const edit=el('<button class="btn sub sm">แก้เวลาหลายคน</button>');
        edit.onclick=()=>pmDirty()?toast("บันทึกเวลาก่อน","bad"):chooseTeamEdit(r);
        tools.append(edit);
      }
      const batch=el('<button class="btn sub sm">พิมพ์ใบเวลาหลายคน</button>');
      batch.onclick=()=>pmDirty()?toast("บันทึกเวลาก่อน","bad"):batchSheets(pmModel.map(m=>({...m.pl,employeeId:m.e.id})),r);
      tools.append(batch);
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
    const status=done?{label:m.pl.lockedId?"ล็อกแล้ว":"ตรวจแล้ว",tone:"ready"}:m.incomplete?{label:`เวลาไม่ครบ ${m.incomplete}${incKind(m)?` · ${incKind(m)}`:""}`,tone:"urgent"}:m.absent?{label:`ขาด ${m.absent}`,tone:"missing"}:m.late?{label:`สาย ${m.late}`,tone:"late"}:needs?{label:`ตรวจ OT ${needs}`,tone:"late"}:{label:"พร้อมตรวจ",tone:"ready"};
    return `<button class="pm-exception-row pm-line${active?" active":""}" data-pm-emp="${esc(m.e.id)}" type="button" title="ดูรายละเอียดและแก้ไขเวลาของ ${esc(m.e.name||m.e.id)}">
      <span class="pm-rank">${i+1}</span><span class="pm-av">${esc((m.e.name||m.e.id).trim().slice(0,2))}</span>
      <span class="pm-nm"><b>${esc(m.e.name||m.e.id)}</b></span>
      <span class="pm-mini">${sheetReviewed(m,pmDisplayRange())?"✓ ตรวจแล้ว · ":""}${summary(m)}${m.cells.some(c=>c.ot)?" · ตรวจ OT":""}</span>
      <span class="pm-roster-meta"><span class="pm-code">${esc(m.e.id)}${m.e.role?` · ${esc(m.e.role)}`:""}</span><span class="pm-row-state ${status.tone}">${status.label}</span></span>
      <span class="pm-pct ${needs&&!done?"watch":"good"}">${needs&&!done?`ต้องดู ${needs} วัน`:"✓"}</span>
    </button>`;
  }).join("");
  host.innerHTML=rows;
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
    if(typeBar) typeBar.querySelectorAll("[data-pm-type]").forEach(b=>{ const k=b.dataset.pmType; b.classList.toggle("active",k===type); b.setAttribute("aria-pressed",String(k===type)); b.textContent=({all:"ทั้งหมด",daily:"รายวัน",monthly:"รายเดือน",outsource:"Outsource"})[k]+" "+counts[k]; b.disabled=k!=="all"&&!counts[k]; });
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
      {label:"ตรวจ OT รออนุมัติ", fn:()=>{ const rr=pmDisplayRange(); otReviewDialog(id,rr.start,rr.end,()=>softReload()); }},
      ...(emp?[{label:"แก้ไขข้อมูลพนักงาน", fn:()=>employeeDialog(emp)}]:[]),
    ]);
  });
}
function pmSelectEmployee(id){ if(!pmLeave())return; ownerState.pmSel=id; pmRenderMatrix(); pmRenderDetail(); }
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
    title:blocked?"ตรวจข้อมูลก่อนออกสลิป":reviewed?"บันทึกผลตรวจแล้ว":attentionCount?`มี ${attentionCount} วันที่ควรตรวจ`:"ไม่พบข้อยกเว้นด้านเวลา",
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
    return `<tr class="pm-ts-row tc-${type}${c.ot?" ot":""}${c.isToday?" is-today":""}" data-iso="${c.iso}" data-oin="${ci}" data-oout="${co}"><td class="pm-ts-date">${canEdit?`<input type="checkbox" class="pm-pick" aria-label="เลือกวันที่ ${c.dn}">`:""}<b>${c.dn}</b> <span>${dow}</span></td><td>${inCell}</td><td>${outCell}</td><td class="num">${hrs}</td><td class="paper-ot">${esc(c.otLabel)}${c.plan>0?" ×"+c.plan:""}</td><td><span class="pm-ts-st s-${type}">${text}</span></td><td class="pm-ts-act">${act}</td></tr>`;
  }).join("");
  const isTable=pmDetailView==="table";
  const toggle=`<span class="pm-view-toggle" role="group" aria-label="สลับมุมมอง"><button type="button" data-pmview="calendar" class="${isTable?"":"active"}">ปฏิทิน</button><button type="button" data-pmview="table" class="${isTable?"active":""}">ใบลงเวลา</button></span>`;
  const bodyView=isTable
    ? `${canEdit?`<div class="pm-ts-toolbar"><button id="pmSaveAll" class="btn sm" type="button" disabled>บันทึกทุกวันที่แก้ไข</button><button type="button" class="btn sub sm" id="pmFill">กรอกหลายวัน</button><span role="status" class="pm-ts-dirty" id="pmDirtyCount">ยังไม่มีการแก้ไข</span></div>`:""}<div class="pm-ts-table-wrap"><table class="pm-ts-table"><thead><tr><th>วันที่</th><th>เข้า</th><th>ออก</th><th class="num">สุทธิ</th><th>OT / อัตรา</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>${tableRows}</tbody></table></div>`
    : `<div class="pm-cal-legend" aria-label="คำอธิบายสีสถานะ"><span class="pm-lg present">ครบ</span><span class="pm-lg ot">OT</span><span class="pm-lg late">สาย / ต้องตรวจ</span><span class="pm-lg absent">ขาด</span><span class="pm-lg off">หยุด</span><span class="pm-lg waiting">รอ</span><span class="pm-lg today">วันนี้</span></div><div class="pm-recent-days">${days}</div>`;
  const hint=canEdit?(isTable?"แก้เวลาในช่องแล้วกดบันทึก · รวมแถวที่ซ่อนด้วยตัวกรอง":"คลิกวันเพื่อแก้ไข/ลบเวลา"):"คลิกวันเพื่อดูรายละเอียด";
  host.innerHTML=`<div class="pm-detail-head"><div class="pm-av">${esc((m.e.name||m.e.id).slice(0,2))}</div><div><b>${esc(m.e.name||m.e.id)}</b><span>${esc(m.e.id)}${m.e.role?` · ${esc(m.e.role)}`:""}</span></div><div class="pm-detail-total"><small>ประมาณการงวดนี้</small><b>${m.previewOk?fmtBaht(net):"โหลดไม่สำเร็จ"}</b></div></div>
    <div class="pm-actions" role="toolbar" aria-label="จัดการ Timesheet"><button class="btn sub sm" id="pmOtReview" type="button">ตรวจและอนุมัติ OT</button><button class="btn sub sm" id="pmPrintTs" type="button">พิมพ์ Timesheet</button><button class="btn sm" id="pmPrintSlip" type="button">พิมพ์สลิปเงินเดือน</button></div>
    <div class="pm-detail-readiness ${readiness.tone}"><span class="pm-readiness-mark">${blocked||attentionCount?"!":"✓"}</span><div><b>${readiness.title}</b><small>${readiness.copy}</small></div>${attentionCount?'<button type="button" class="btn sm" id="showIssues">ดูวันที่ต้องตรวจ</button>':""}<span class="pm-readiness-period">งวด ${r.label}</span></div>
    <div class="pm-detail-stats"><span class="worked"><small>มาทำงาน</small><b>${m.present+m.late}</b><em>วัน</em></span><span class="late"><small>เข้างานสาย</small><b>${m.late}</b><em>วัน</em></span><span class="absent"><small>ขาด/ไม่มีเวลา</small><b>${m.absent}</b><em>วัน</em></span><span class="hours"><small>เวลาทำงาน</small><b>${fmtHours(m.workedMin)}</b><em>รวม</em></span></div>
    ${m.alerts.length?'<div class="notice amber">'+esc(m.alerts[0].message)+' · ระงับปิดงวด</div>':""}
    <div class="paper-pay" style="flex-wrap:wrap">
      <span>สุทธิ <b>${m.previewOk?fmtBaht(net):"—"}</b></span>
      ${(pl.advanceDetails||[]).map(d=>'<span>เงินเบิกงวด '+fmtInt(d.installment)+'/'+fmtInt(d.installments)+'</span>').join("")}
      ${!pl.lockedId&&pl.advanceOwed?'<button class="btn sub sm" id="sheetAdvance">'+(pl.advanceSkipped?"กลับมาหักงวดนี้":"เลื่อนหักเงินเบิก")+'</button>':""}
      <span>ค่า OT <b>${m.previewOk?fmtBaht(pl.otGross||0):"—"}</b></span>
      <span>เบี้ยขยัน <b>${m.previewOk?fmtBaht(pl.attendanceBonus||0):"—"}</b></span>
      <span>หักเบิก <b>${m.previewOk?fmtBaht(pl.advanceDeduction||0):"—"}</b></span>
      ${pl.advanceOwed?'<span>เหลือหลังหัก <b>'+fmtBaht(Math.max(0,pl.advanceOwed-pl.advanceDeduction))+'</b></span>':""}
      <button class="btn sub sm" id="markSheet" data-reviewed="${reviewed}" type="button" title="บันทึกผลตรวจของงวดนี้ · ยอดหรือเวลาเปลี่ยนต้องตรวจใหม่">${reviewed?"✓ ตรวจแล้ว · ยกเลิก":"บันทึกผลตรวจและไปคนถัดไป"}</button>
    </div>
    <div class="desk-tools" id="pmFilters" aria-label="กรองวัน"></div>
    <div class="pm-recent-label">${r.label} ${toggle}<span>${hint}</span></div>${bodyView}`;
  const advance=$("#sheetAdvance",host);
  if(advance)advance.onclick=()=>withBtn(advance,async()=>{
    if(pmDirty())return toast("บันทึกเวลาก่อน","bad");
    await setAdvanceSkip(r,m.e.id,!pl.advanceSkipped);
    clearApiReadCache();await refreshOwnerTimesheetInPlace();
  });
  if(pl.lockedId){
    $("#markSheet",host).disabled=true;
    $("#markSheet",host).textContent="ล็อกแล้ว · ยอดตามสลิป";
  }
  $("#markSheet",host).onclick=()=>withBtn($("#markSheet",host),async()=>{
    if(pmDirty()||!m.otLoaded||!m.previewOk)return toast("บันทึกเวลาและโหลดข้อมูล OT กับยอดเงินให้ครบก่อน","bad");
    if(!reviewed&&attentionCount&&!confirm("ตรวจข้อยกเว้น "+attentionCount+" รายการแล้วใช่ไหม? การทำเครื่องหมายนี้ไม่อนุมัติ OT หรือเปลี่ยนยอดเงิน"))return;
    try{
      await saveSheetReview(pl,r,reviewed);
      const next=reviewed?null:pmOrder(pmModel).find(other=>other!==m&&other.previewOk&&!sheetReviewed(other,r));
      ownerState.pmSel=next?.e.id||m.e.id;
      await refreshOwnerTimesheetInPlace();
    }catch(e){toast(e.message,"bad");}
  });
  const filters=[
    ["all","ทั้งหมด",()=>true],
    ["leave","ลา",c=>c.base==="leave"],
    ["issues","ต้องตรวจ",needsCheck],
    ["missing","ไม่ครบ",c=>c.d&&c.d.status!=="complete"&&!c.working],
    ["late","สาย",c=>c.base==="late"&&c.d?.status==="complete"],
    ["absent","ไม่มีเวลา",c=>c.base==="absent"],
    ["checkot","ตรวจ OT",c=>c.ot],["ot","เปิด OT",c=>c.plan>0]
  ];
  const bar=host.querySelector("#pmFilters");
  function applyFilter(key){
    pmFilter=key;
    const dates=new Set(m.cells.filter(filters.find(f=>f[0]===key)[2]).map(c=>c.iso));
    host.querySelectorAll("[data-detail-iso],.pm-ts-row").forEach(row=>row.hidden=!dates.has(row.dataset.detailIso||row.dataset.iso));
    bar.querySelectorAll("[data-filter]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.filter===key)));
    const jump=host.querySelector("#showIssues"); if(jump) jump.hidden=key==="issues";
    bar.querySelector("output").textContent=dates.size?"":"ไม่มีวันที่ตรงกับตัวกรอง";
  }
  // Start on the days with a problem; fall back to every day once they are fixed.
  const filterFor=m.e.id+"|"+r.start+"|"+r.end, sizes=Object.fromEntries(filters.map(([key,,test])=>[key,m.cells.filter(test).length]));
  if(ownerState.filterFor!==filterFor){ ownerState.filterFor=filterFor; pmFilter=attentionCount&&!reviewed?"issues":"all"; }
  if(!sizes[pmFilter]) pmFilter="all";
  const focusDay=ownerState.focusDay; ownerState.focusDay="";
  if(focusDay&&!m.cells.some(c=>c.iso===focusDay&&filters.find(f=>f[0]===pmFilter)[2](c))) pmFilter="all";
  bar.innerHTML=filters.filter(([key])=>key==="all"||sizes[key]).map(([key,label])=>`<button type="button" data-filter="${key}">${label} · ${sizes[key]}</button>`).join("")+"<output></output>";
  bar.querySelectorAll("button").forEach(b=>b.onclick=()=>applyFilter(b.dataset.filter));
  const queue=pmOrder(pmModel), at=queue.indexOf(m);
  const next=[...queue.slice(at+1),...queue.slice(0,at)].find(x=>x!==m&&!sheetReviewed(x,r)&&x.cells.some(needsCheck));
  if(next){
    const b=el('<button type="button" class="next-review">ตรวจคนถัดไป →</button>');
    b.onclick=()=>pmSelectEmployee(next.e.id);
    bar.append(b);
  }
  applyFilter(pmFilter);
  const showIssues=host.querySelector("#showIssues");
  if(showIssues) showIssues.onclick=()=>{
    applyFilter("issues");
    bar.querySelector('[data-filter="issues"]').focus();
    bar.scrollIntoView({block:"center"});
  };
  host.querySelectorAll("[data-pmview]").forEach(b=>b.onclick=()=>{ if(!pmLeave())return; pmDetailView=b.dataset.pmview; pmRenderDetail(); });
  loadPmRequests(host,m.e.id,r);
  pendingOtFor(m.e.id,r.start,r.end).then(list=>{
    if(!list.length||ownerState.pmSel!==m.e.id||host.querySelector(".pm-ot-pending")) return;
    const otBtn=host.querySelector("#pmOtReview"); if(otBtn){ otBtn.textContent=`อนุมัติ OT (${fmtInt(list.length)})`; otBtn.classList.remove("sub"); otBtn.classList.add("warn-btn"); }
    const bar=el(`<div class="notice pm-ot-pending" role="status"><span><b>OT รออนุมัติ ${fmtInt(list.length)} รายการ</b> · ต้องตัดสินใจก่อนล็อกงวด</span><button class="btn sm" type="button">ตรวจ OT</button></div>`);
    bar.querySelector("button").onclick=()=>otReviewDialog(m.e.id,r.start,r.end,()=>softReload());
    host.querySelector(".pm-detail-head")?.after(bar);
  }).catch(()=>{});
  if(!isTable){
    host.querySelectorAll("[data-detail-iso]").forEach(btn=>btn.onclick=()=>{ const c=m.cells.find(x=>x.iso===btn.dataset.detailIso); if(!c) return; const day=c.d||{employeeId:m.e.id,name:m.e.name,date:c.iso,checkIn:"",checkOut:"",status:"incomplete"}; openAttendanceRecordDialog(day,()=>refreshOwnerTimesheetInPlace()); });
    // Guard: right-click must never reach a delete/clear path for check-in/out times.
    host.querySelectorAll(".pm-day").forEach(b=>b.oncontextmenu=e=>{ e.preventDefault(); const iso=b.dataset.detailIso;
      openRowMenu(e.clientX,e.clientY,[
        {label:"ดู / แก้เวลาเข้า–ออกวันนี้",fn:()=>b.click()},
        {label:"ตรวจ OT รออนุมัติของวันนี้",fn:()=>otReviewDialog(m.e.id,iso,iso,()=>softReload())},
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
      const hidden=[...dirty].filter(row=>row.hidden).length;
      dirtyLbl.textContent=pmSaving?"กำลังบันทึก…":dirty.size?"แก้ไข "+dirty.size+" วัน · ยังไม่บันทึก"+(hidden?" · ซ่อน "+hidden+" วัน":""):"ยังไม่มีการแก้ไข";
    }
    async function saveTimes(confirmedDelete=false){
      if(pmSaving)return;
      const tasks=changes();
      if(!tasks.length)return toast("ไม่มีการเปลี่ยนแปลง","bad");
      for(const {row,input,time,iso} of tasks){
        const start=row.querySelector(".pm-ts-in").value,end=row.querySelector(".pm-ts-out").value;
        if((time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||(start&&end&&pmHM(end)<=pmHM(start))){
          applyFilter("all"); input.focus();
          return toast(fmtDate(iso)+" · ตรวจรูปแบบ HH:MM และเวลาออกต้องหลังเวลาเข้า","bad");
        }
      }
      const dates=[...new Set(tasks.map(t=>t.iso))];
      if(!confirmedDelete&&tasks.some(t=>!t.time||t.row.hidden)&&!confirm("ยืนยันบันทึกรวมช่องที่เว้นว่างหรือแถวที่ซ่อน\n"+dates.map(d=>fmtDate(d)).join(", ")))return;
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
        applyFilter("all");
        dirtyLbl.textContent="บันทึกไม่ครบ "+[...failed].map(d=>fmtDate(d)).join(", ")+" · "+(host.querySelector('[aria-invalid="true"]')?.title||"ลองบันทึกซ้ำเฉพาะช่องค้าง");
        host.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }
      toast("บันทึกเวลาแล้ว "+dates.length+" วัน","good");
      await refreshOwnerTimesheetInPlace();
    }
    const fill=host.querySelector("#pmFill");
    if(fill)fill.onclick=()=>{
      const picked=rows.filter(row=>!row.hidden&&row.querySelector(".pm-pick:checked"));
      if(!picked.length)return toast("เลือกวันที่หน้าตารางก่อนกรอกเวลา","bad");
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
        syncDirty();closeModal();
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
      if(!await confirmDialog("ลบเวลา",`ลบเวลาเข้า–ออกของ <b>${esc(m.e.name||m.e.id)}</b> วันที่ <b>${fmtDate(iso)}</b>?<br><span class="sub">เก็บประวัติเดิมไว้เพื่อ audit</span>`,{danger:true,okText:"ลบ"})) return;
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
  const pb=host.querySelector("#pmPrintTs");
  if(pb) pb.onclick=()=>{ if(pmDirty())return toast("บันทึกเวลาก่อนพิมพ์","bad"); const days=m.cells.map(c=>({date:c.iso,checkIn:c.d?c.d.checkIn:"",checkOut:c.d?c.d.checkOut:"",workedMinutes:c.d?c.d.workedMinutes:0,status:c.d?c.d.status:"",base:c.base,holName:c.holName})); printTimesheet({employeeId:m.e.id,role:m.e.role,regularMinutes:(pl.regularMinutes!=null?pl.regularMinutes:m.workedMin),otMinutes:(pl.otMinutes||0)},{start:r.start,end:r.end},days,{}); };
  // Issue a payslip for this employee straight from Timesheet (review → adjust → ออกสลิป).
  const ob=host.querySelector("#pmOtReview");
  if(ob) ob.onclick=()=>pmDirty()?toast("บันทึกเวลาก่อนตรวจ OT","bad"):otReviewDialog(m.e.id,r.start,r.end,()=>softReload());
  const ps=host.querySelector("#pmPrintSlip");
  if(ps){
    ps.disabled=false;
    ps.textContent=isOutsourceEmp(m.e.id)?"ตรวจและพิมพ์บิล":"ตรวจยอดหัก / พิมพ์สลิป";
    ps.onclick=()=>withBtn(ps,()=>openSheetPayroll(m,r));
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
  const body=el(`<div>
    <div class="notice blue" style="margin:0 0 14px">บันทึกนี้ใช้กรณี Admin ลงเวลาแทนพนักงานเท่านั้น ระบบจะไม่ขอ GPS และจะระบุแหล่งที่มาเป็น <b>admin_manual</b> ใน audit trail</div>
    <div class="field"><label for="adminClockEmp">เลือกพนักงาน</label>
      <select id="adminClockEmp"><option value="">— เลือกพนักงาน —</option>${active.map(e=>`<option value="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</option>`).join("")}</select>
      <div class="hint">เวลาที่บันทึกคือเวลาปัจจุบันของระบบ (เวลาไทย)</div>
    </div>
  </div>`);
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const record=async(eventType, button)=>withBtn(button, async()=>{
    const employeeId=$("#adminClockEmp").value;
    if(!employeeId){ toast("เลือกพนักงานก่อน","bad"); return; }
    const emp=state.empById[employeeId]||active.find(e=>e.id===employeeId);
    const label=eventType==="check_in"?"เช็กอิน":"เช็กเอาต์";
    if(!await confirmDialog(`ยืนยัน${label}`, `${label}ให้ <b>${esc(emp?.name||employeeId)}</b> (${esc(employeeId)}) ณ เวลาปัจจุบัน?<br><span class="sub">บันทึกโดย ${esc(state.reviewer||"Admin")} และตรวจสอบย้อนหลังได้</span>`, {okText:`${label}ให้`})) return;
    try{
      const data=await api("admin_record_attendance",{employeeId,eventType,reviewer:state.reviewer||"Admin"});
      toast(data.message||"บันทึกเวลาสำเร็จ","good");
      renderDashboard();
    }catch(err){ toast(err.message,"bad"); }
  });
  const checkIn=el(`<button class="btn">เช็กอินให้</button>`);
  const checkOut=el(`<button class="btn ghost">เช็กเอาต์ให้</button>`);
  checkIn.onclick=()=>record("check_in",checkIn);
  checkOut.onclick=()=>record("check_out",checkOut);
  openModal("ลงเวลาแทนพนักงาน",body,[cancel,checkIn,checkOut]);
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
  const freqField=el(`<div class="field"><label>รอบการจ่าย</label><select id="sFreq" style="width:100%;padding:9px 10px;border:1px solid #d7dce5;border-radius:8px;font:inherit">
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
      <select id="sDailyWeekday" style="padding:7px 10px;border:1px solid #d7dce5;border-radius:8px;font:inherit">${[["1","จันทร์"],["2","อังคาร"],["3","พุธ"],["4","พฤหัสบดี"],["5","ศุกร์"],["6","เสาร์"],["0","อาทิตย์"]].map(([v,n])=>`<option value="${v}"${String(s.daily_pay_weekday||"1")===v?" selected":""}>${n}</option>`).join("")}</select>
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
    field("ค่าจ้างขั้นต่ำ/วัน (บาท)", `<input id="sMinWage" type="number" min="0" step="1" value="${esc(s.min_wage_daily||"")}" placeholder="เช่น 370">`, "ใช้เตือนเมื่อตั้งเรตต่ำกว่าขั้นต่ำของจังหวัด · เว้นว่าง = ปิด"),
  );
  body.append(sg);
  body.append(el(`<div style="border-top:1px solid var(--line);margin:14px 0 2px;padding-top:12px"><div class="label">โควตาวันลาต่อปี (วัน)</div></div>`));
  const qg=el(`<div class="grid2" style="margin-top:8px"></div>`);
  qg.append(
    field("ลาป่วย", `<input id="sQSick" type="number" min="0" step="1" value="${esc(s.quota_sick||"30")}">`),
    field("ลากิจ", `<input id="sQPer" type="number" min="0" step="1" value="${esc(s.quota_personal||"6")}">`),
    field("ลาพักร้อน", `<span>สะสม 1 วันต้นเดือน สูงสุด 12 วันต่อปี</span>`),
  );
  body.append(qg);
  body.append(el(`<div style="border-top:1px solid var(--line);margin:14px 0 2px;padding-top:12px"><div class="label">เวลาทำงาน / OT</div></div>`));
  const tg=el(`<div class="grid2" style="margin-top:8px"></div>`);
  tg.append(
    field("เวลาเข้างาน", `<input id="sShift" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(normaliseTime(s.shift_start,"09:00"))}">`),
    field("เวลาเลิกงาน", `<input id="sShiftEnd" type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" value="${esc(normaliseTime(s.shift_end,"18:00"))}">`),
    field("ผ่อนผันสาย (นาที)", `<input id="sGrace" type="number" min="0" step="1" value="${esc(s.shift_grace_min||"5")}">`),
    field("การมาสาย", `<div style="padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel,#f7f9fc);font-size:12px;color:#51657b">หักตามนาทีที่สายจริง</div>`, "มาสายเกินเวลาผ่อนผันข้างต้น จะหักค่าจ้างเฉพาะนาทีที่สายจริง (เทียบสัดส่วนค่าจ้างต่อวัน) ไม่ใช่เต็มวัน — สอดคล้อง ม.76 · ถ้าตั้ง “ไม่ครบกะ = ตัดค่าแรงตามสัดส่วน” ด้านล่าง ระบบจะคิดจากเวลาทำงานจริงแทน ไม่หักซ้ำ"),
    field("พักเที่ยง (นาที)", `<input id="sLunch" type="number" min="0" step="5" value="${esc(s.lunch_break_min||"60")}">`),
    field("เริ่มคิด OT เมื่อเกิน (ชม.)", `<input id="sOtTh" type="number" min="1" max="24" step="0.5" value="${esc(s.ot_threshold_hours||"8")}">`),
    field("ปัดเศษ OT ตอนอนุมัติ", `<select id="sOtRound"><option value="hour"${(s.ot_rounding||"hour")==="hour"?" selected":""}>นับเฉพาะชั่วโมงเต็ม (1:40 → 1:00)</option><option value="half"${s.ot_rounding==="half"?" selected":""}>ปัดลงทีละ 30 นาที (1:40 → 1:30)</option><option value="none"${s.ot_rounding==="none"?" selected":""}>ไม่ปัด (ตามนาทีจริง)</option></select>`, "ระบบเสนอจำนวนนาทีหลังปัด · แก้เองได้ก่อนอนุมัติ"),
    field("วันตัดรอบ OT (เดือนถัดไป)", `<input id="sOtCut" type="number" min="0" max="31" step="1" value="${esc(s.ot_cutoff_day||"0")}">`, "0 = ไม่ตัดรอบ · เช่น 3 = OT ของเดือนก่อนต้องอนุมัติภายในวันที่ 3"),
    field("เตือนก่อนเข้างาน (นาที)", `<input id="sRemBef" type="number" min="0" step="1" value="${esc(s.remind_before_min||"15")}">`),
    field("เตือนเช็กเอาต์หลังเลิก (นาที)", `<input id="sRemOut" type="number" min="0" step="1" value="${esc(s.remind_checkout_after_min||"10")}">`),
  );
  body.append(tg);
  body.append(el(`<label class="check" style="margin-top:8px"><input type="checkbox" id="sHolOt" ${String(s.holiday_ot_enabled).toLowerCase()==="true"?"checked":""}> คิด OT เมื่อทำงานวันหยุด (ทั้งวันเป็น OT)</label>`));
  const shortField=el(`<div class="field" style="margin-top:12px"><label>เมื่อทำงานไม่ครบกะ (น้อยกว่าเวลามาตรฐานต่อวัน)</label><select id="sShort" style="width:100%;padding:9px 10px;border:1px solid #d7dce5;border-radius:8px;font:inherit">
    <option value="none">ไม่ตัด — จ่ายเต็มตามปกติ (ค่าเริ่มต้น)</option>
    <option value="deduct_wage">ตัดค่าแรงตามสัดส่วนชั่วโมงที่ขาด</option>
    <option value="trim_ot">ไม่ตัดค่าแรง แต่หัก OT เท่าชั่วโมงที่ขาด</option>
  </select><div class="sub" style="margin-top:6px">ใช้กับพนักงานทุกคน · ตรวจผลรายคนได้ที่หน้าเงินเดือน → ตรวจ Timesheet</div></div>`);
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
    impact.firstElementChild.innerHTML=`<b>ผลกระทบก่อนบันทึก</b><br><span class="sub">มีผลกับพนักงานที่ใช้งาน ${fmtInt(active)} คน · วันทำงาน ${fmtInt(workdays.length)} วัน/สัปดาห์ · ประกันสังคม ${ssoOn?"เปิด":"ปิด"} · ไม่ครบกะ: ${esc(shortLabel)}<br>มาสายเกินเวลาผ่อนผัน = หักค่าจ้างเฉพาะนาทีที่สายจริง · การเปลี่ยนแปลงจะใช้ในการคำนวณ Timesheet ครั้งถัดไป และไม่แก้สลิปที่ออกไปแล้ว</span>`;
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
        shift_start:$("#sShift").value, shift_end:$("#sShiftEnd").value, shift_grace_min:$("#sGrace").value, lunch_break_min:$("#sLunch").value, ot_threshold_hours:$("#sOtTh").value, ot_rounding:$("#sOtRound").value, ot_cutoff_day:$("#sOtCut").value, holiday_ot_enabled:$("#sHolOt").checked, payroll_shortfall_policy:$("#sShort").value,
        remind_before_min:$("#sRemBef").value, remind_checkout_after_min:$("#sRemOut").value}});
      closeModal(); toast("บันทึกการตั้งค่าแล้ว","good"); renderOwner();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("ตั้งค่าการจ่ายเงินเดือน", body, [cancel, save]);
}

function workScheduleDialog(s){
  const body=el(`<div><div class="notice blue">การตั้งค่านี้ใช้กับพนักงานทุกคน: การแจ้งเตือน, ปฏิทิน, สถานะสาย และเงื่อนไข OT</div></div>`);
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
      closeModal(); toast("บันทึกกะงานแล้ว","good"); loadSettingsCommandSummary(); loadWorkRulesSummary();
    }catch(err){ toast(err.message,"bad"); }
  });
  openModal("แก้ไขเวลาทำงาน",body,[cancel,save]);
}

async function lockFromOwner(p){
  if(!await prelockChecklist({start:p.start,end:p.end})) return;
  if(!await preIssueReview({start:p.start,end:p.end}))return;
  if(!await confirmDialog("ล็อกงวดเงินเดือน", `ล็อกงวด <b>${fmtDate(p.start)} – ${fmtDate(p.end)}</b> และบันทึกเป็น snapshot ถาวร?<br>หลังล็อกยอดในงวดนี้จะแก้ไขไม่ได้ (เป็นการบันทึกยอด ไม่ใช่การจ่ายเงินจริง)`, {okText:"ล็อกงวด"})) return;
  try{ const d=await api("admin_lock_payroll",{startDate:p.start, endDate:p.end, lockedBy:state.reviewer||"Admin", ...payGroupArg()});
    toast("ล็อกงวดแล้ว: "+d.payrollId,"good"); loadPayrollHistory();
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
      : `<tr><td colspan="4"><div class="empty">ยังไม่มีจุดเช็กอิน — กด “เพิ่มจุด”</div></td></tr>`;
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
  body.append(field("รหัสจุด (siteId)", `<input id="tSite" type="text" value="${esc(site?site.siteId:("SITE-"+Date.now().toString(36).toUpperCase().slice(-5)))}" ${site?"readonly":""}>`, isNew?"ตั้งอัตโนมัติให้แล้ว แก้ได้":"แก้ไม่ได้หลังสร้าง"));
  const g=el(`<div class="grid2"></div>`);
  g.append(field("Latitude", `<input id="tLat" type="text" value="${site?site.lat:""}">`), field("Longitude", `<input id="tLng" type="text" value="${site?site.lng:""}">`));
  body.append(g);
  body.append(field("รัศมีอนุญาต (เมตร)", `<input id="tRad" type="number" min="1" value="${site?site.radius:200}">`, "พนักงานต้องอยู่ในรัศมีนี้ถึงจะเช็กอินผ่าน"));
  const paste=field("วางพิกัดจาก Google Maps", `<input id="tPaste" type="text" placeholder="13.7629, 100.5582">`, "คัดลอกพิกัดจาก Google Maps มาวาง Lat/Lng จะเติมให้อัตโนมัติ");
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
    body.querySelectorAll("[aria-invalid]").forEach(x=>x.removeAttribute("aria-invalid"));
    const bad=(sel,msg)=>{ const f=body.querySelector(sel); if(f){ f.setAttribute("aria-invalid","true"); f.focus(); } toast(msg,"bad"); };
    if(!body.querySelector("#tName").value.trim()){ bad("#tName","กรอกชื่อพื้นที่ / สาขา"); return; }
    if(!body.querySelector("#tSite").value.trim()){ bad("#tSite","กรอกรหัสจุด (siteId)"); return; }
    if(isNaN(lat)||lat<-90||lat>90){ bad("#tLat","Latitude ไม่ถูกต้อง (ต้องอยู่ระหว่าง -90 ถึง 90) — วางพิกัดจาก Google Maps ได้"); return; }
    if(isNaN(lng)||lng<-180||lng>180){ bad("#tLng","Longitude ไม่ถูกต้อง (ต้องอยู่ระหว่าง -180 ถึง 180)"); return; }
    if(!(radius>0)){ bad("#tRad","รัศมีต้องมากกว่า 0 เมตร"); return; }
    try{ await api("admin_save_site",{siteId:body.querySelector("#tSite").value.trim(), name:body.querySelector("#tName").value.trim(), lat, lng, radius, active: isNew?true:body.querySelector("#tActive").checked});
      closeModal(); toast("บันทึกจุดเช็กอินแล้ว","good"); loadSites();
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
    if(!circle) circle=L.circle([lat,lng],{radius:r,color:"#1d4e89",weight:1.5,fillOpacity:.12}).addTo(map); else circle.setLatLng([lat,lng]).setRadius(r);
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
const ADV_LABEL={pending:"รออนุมัติ",approved:"อนุมัติแล้ว · รอจ่ายเงิน",paid:"จ่ายแล้ว · รอตรวจใน Payroll",settled:"หักจากเงินเดือนแล้ว",rejected:"ปฏิเสธ"};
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
      <div class="notice amber">กติกา: พนักงานต้อง<b>หักเงินเบิกเดิมครบ</b>และไม่มีคำขอค้าง จึงขอเบิกใหม่ได้ · เจ้าของข้ามได้โดยระบุเหตุผล${advLockedHtml}</div>
      <div class="notice blue">ขั้นตอน: <b>อนุมัติ</b> → <b>บันทึกจ่ายแล้ว</b> → <b>ตรวจยอดหักใน Payroll</b> → ออกสลิป · แบ่งคืนได้ 1–10 งวด ระบบหักงวดละเท่ากันทุกครั้งที่ล็อกงวดเงินเดือน และเปลี่ยนเป็น “คืนครบ” เมื่อหักครบ</div>
      <div class="cards">
        <div class="card"><div class="label">รออนุมัติ</div><div class="value">${fmtInt(pending.length)}</div><div class="note ${pending.length?"bad":""}">${fmtBaht(sum(pending))}</div></div>
        <div class="card"><div class="label">อนุมัติแล้ว รอจ่ายเงิน</div><div class="value">${fmtBaht(sum(approved))}</div><div class="note">${fmtInt(approved.length)} รายการ</div></div>
        <div class="card"><div class="label">ค้างคืน · หักผ่านเงินเดือน</div><div class="value">${fmtBaht(sum(paid))}</div><div class="note">${fmtInt(paid.length)} รายการ · ยอดคงเหลือที่ยังไม่ได้หัก</div></div>
        <div class="card"><div class="label">คำขอทั้งหมด</div><div class="value">${fmtInt(adv.length)}</div><div class="note">ทุกสถานะ</div></div>
      </div>
      ${advanceRepaySummary(adv)}
      <div class="panel"><div class="head"><div><h2>ทะเบียนเงินล่วงหน้า</h2><span class="sub">เรียงรายการที่ต้องดำเนินการก่อน</span></div><div class="spacer"></div><button class="btn ok sm" id="newAdvance">+ บันทึกเงินเบิก</button><button class="btn sub sm" id="advToPayroll">เปิดรอบจ่าย</button><div class="toolbar" id="advFilters" style="gap:4px"><button class="btn sm active" data-adv-filter="action">ต้องดำเนินการ ${fmtInt(pending.length+approved.length)}</button><button class="btn sub sm" data-adv-filter="paid">รอตรวจ ${fmtInt(paid.length)}</button><button class="btn sub sm" data-adv-filter="all">ทั้งหมด ${fmtInt(adv.length)}</button></div></div>
        <div class="body flush"><table>
          <thead><tr><th>พนักงาน</th><th class="num">จำนวน</th><th>เหตุผล</th><th>วันที่ขอ</th><th>ผลกระทบเงินเดือน</th><th>สถานะ</th><th></th></tr></thead>
          <tbody id="advRows"></tbody></table></div>
      </div>`;
    // Rule (2026-12-20): a new advance waits until the old one is cleared.
    const lockBy={}, owedBy={};
    for(const a of adv) if(a.status==="paid"&&Number(a.remaining||0)>0) owedBy[a.employeeId]=(owedBy[a.employeeId]||0)+Number(a.remaining||0);
    for(const a of adv) if(a.status==="pending"||a.status==="approved") lockBy[a.employeeId]="ล็อกเบิกใหม่ · มีคำขอค้าง";
    for(const [id,owed] of Object.entries(owedBy)) lockBy[id]=`ล็อกเบิกใหม่ · ค้าง ${fmtBaht(owed)}`;
    const tb=$("#advRows");
    const drawAdv=(filter=state.advFilter||"action")=>{ state.advFilter=filter;
      $("#advFilters").querySelectorAll("[data-adv-filter]").forEach(b=>b.classList.toggle("active",b.dataset.advFilter===filter));
      const rows=filter==="action"?adv.filter(a=>a.status==="pending"||a.status==="approved"):filter==="paid"?adv.filter(a=>a.status==="paid"):adv;
      tb.innerHTML=rows.length? rows.map(a=>{
      const acts=[];
      if(a.status==="pending"){ acts.push(`<button class="btn ok sm" data-ap="${esc(a.advanceId)}">อนุมัติ</button>`); acts.push(`<button class="btn danger sm" data-rj="${esc(a.advanceId)}">ปฏิเสธ</button>`); }
      if(a.status==="approved"){ acts.push(`<button class="btn sm" data-paid="${esc(a.advanceId)}">บันทึกจ่ายแล้ว</button>`); }
      if(a.status==="paid"&&Number(a.remaining||0)>0){ acts.push(`<button class="btn sm" data-cash="${esc(a.advanceId)}">คืนเงินสด</button>`); }
      const payrollImpact=a.status==="paid"?"แสดงเป็นยอดหักเมื่อคำนวณ Payroll ก่อนออกสลิป":a.status==="settled"?"หักจากเงินเดือนแล้ว":a.status==="approved"?"ยังไม่กระทบจนกว่าจะบันทึกจ่าย":"ยังไม่กระทบเงินเดือน";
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
          <p>รายการนี้ต้องผ่านการอนุมัติและยืนยันการจ่ายก่อนหักคืนในงวดเงินเดือน</p></div>`);
        const save=el('<button class="btn ok">ส่งอนุมัติ</button>'), cancel=el('<button class="btn sub">ยกเลิก</button>');
        cancel.onclick=()=>closeModal();
        save.onclick=()=>withBtn(save,async()=>{
          for(const input of body.querySelectorAll("select,input,textarea")) if(!input.reportValidity()) return;
          try{
            const ovr=body.querySelector("#advOverrideReason");
            await api("admin_submit_advance",{employeeId:body.querySelector("select").value,amount:Number(body.querySelector("#advAmount").value),installments:Number(body.querySelector("#advTerms").value),reason:body.querySelector("textarea").value.trim(),...(ovr&&ovr.value.trim()?{override:true,overrideReason:ovr.value.trim()}:{})});
            closeModal();toast("ส่งคำขอแล้ว","good");await renderAdvances();
          }catch(e){
            // Rule: clear the old advance first. The owner may override with a reason.
            if(/เจ้าของข้ามได้/.test(e.message||"")&&!body.querySelector("#advOverrideReason")){
              body.append(el('<div class="field"><label for="advOverrideReason">เหตุผลที่ให้เบิกทั้งที่ยังค้าง (บันทึกในประวัติการแก้ไข)</label><textarea id="advOverrideReason" rows="2" required></textarea></div>'));
              body.querySelector("#advOverrideReason").focus();
            }
            toast(e.message,"bad");
          }
        });
        openModal("เบิกเงินล่วงหน้า",body,[cancel,save]);
      }catch(e){toast(e.message,"bad");}
    };
    $("#advToPayroll").onclick=()=>go("rounds");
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
async function markAdvancePaid(id){
  if(!await confirmDialog("บันทึกการจ่ายเงิน", "ยืนยันว่าได้จ่ายเงินเบิกล่วงหน้ารายการนี้ให้พนักงานแล้ว?", {okText:"จ่ายแล้ว"})) return;
  try{ await api("admin_mark_advance_paid",{advanceId:id}); toast("บันทึกการจ่ายแล้ว","good"); softReload(); }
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
      .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:3px solid #152c47;padding-bottom:16px}
      .issuer-brand{display:flex;align-items:flex-start;gap:14px}.issuer-logo{width:74px;height:74px;object-fit:contain;flex:none}
      .co-name{font-size:20px;font-weight:700;color:#152c47;margin:0} .co-en{font-size:13px;color:#374151;margin:2px 0 8px}
      .co-line{font-size:13px;color:#374151;line-height:1.5}
      .doc-title{text-align:right} .doc-title h1{font-size:26px;margin:0;letter-spacing:1px;color:#111} .doc-title .sub{font-size:12px;color:#6b7280}
      .meta{display:flex;justify-content:space-between;margin-top:20px;gap:24px}
      .meta .box{font-size:13px;line-height:1.7} .meta .k{color:#6b7280} .meta b{color:#111}
      table{width:100%;border-collapse:collapse;margin-top:22px;font-size:14px}
      th{background:#152c47;color:#fff;text-align:left;padding:9px 12px;font-weight:600} th.num,td.num{text-align:right}
      td{padding:10px 12px;border-bottom:1px solid #e5e7eb;vertical-align:top}
      .totals{margin-top:14px;margin-left:auto;width:280px;font-size:14px}
      .totals div{display:flex;justify-content:space-between;padding:6px 2px} .totals .grand{border-top:2px solid #152c47;margin-top:4px;padding-top:10px;font-size:17px;font-weight:700;color:#152c47}
      .status{display:inline-block;margin-top:4px;padding:2px 10px;border-radius:999px;font-size:12px;background:#e6f8ea;color:#152c47}
      .foot{margin-top:40px;display:flex;justify-content:space-between;font-size:13px;color:#374151}
      .sign{text-align:center;width:220px} .sign .line{margin-top:48px;border-top:1px dotted #9ca3af;padding-top:6px}
      .toolbar{max-width:780px;margin:0 auto 14px;text-align:right}
      .pbtn{font:inherit;font-size:14px;padding:8px 18px;border:0;border-radius:8px;background:#152c47;color:#fff;cursor:pointer}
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
  if(!w){ toast("เบราว์เซอร์บล็อก popup — อนุญาตแล้วลองใหม่","bad"); return; }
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
    const periods=(list.periods||[]).filter(p=>String(p.status)==="locked"&&String(p.startDate||"").slice(0,4)===String(year));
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
const round2=n=>Math.round((Number(n)||0)*100)/100;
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
  const documentTitle=outsourceDoc?(isDraft?"ตัวอย่างบิลค่าจ้าง Outsource (ร่าง)":"บิลค่าจ้าง Outsource"):(isDraft?"ตัวอย่างสลิป (ร่าง)":"สลิปเงินเดือน");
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
  const fullBase=round2(pureBase+attendDed);
  const itemRowsHtml=earnItems.map(i=>`<tr><td>${esc(i.label||"รายการเพิ่ม")}</td><td class="num">1 รายการ</td><td class="num">${money(i.amount)}</td></tr>`).join("");
  const otherRest=round2(other-dedSum);
  const subRow=(label,amt)=>`<tr><td style="padding-left:26px;color:#7a2e1a">${label}</td><td class="num">—</td><td class="num" style="color:#7a2e1a">-${money(amt)}</td></tr>`;
  const isMonthlyLine=(l.payBasis||state.empById[l.employeeId]?.payBasis)!=="daily";
  // Paid leave (owner 2026-12-21): kept inside the base row; the label and
  // day count include it so the days match the money.
  const paidLeave=Number(l.paidLeaveDays||l.breakdown?.paidLeaveDays||0), workD=Number(l.workDays||0);
  const leaveTxt=paidLeave>0?` + ลาได้รับค่าจ้าง ${fmtInt(paidLeave)} วัน`:"", dayCount=fmtInt(workD+paidLeave);
  const baseRowsHtml=(attendDed>0
    ? `<tr><td>${isMonthlyLine?"เงินเดือน (เต็มงวด)":"ค่าแรงฐาน"} · ทำงาน ${fmtInt(l.workDays)} วัน (${hrs(l.regularMinutes)})${leaveTxt}</td><td class="num">${dayCount} วัน</td><td class="num">${money(fullBase)}</td></tr>`
      +(absenceDed?subRow(`หักขาดงาน${l.absentDays?` ${fmtInt(l.absentDays)} วัน`:""}`,absenceDed):"")
      +(lateAbsenceDeduction?subRow(`หักมาสาย ${fmtInt(l.lateMinutes||0)} นาที`,lateAbsenceDeduction):"")
      +(shortDed?subRow(`หักชั่วโมงไม่ครบ${l.shortfallMinutes?` ${hrs(l.shortfallMinutes)}`:""}`,shortDed):"")
    : (pureBase>0||!earnItems.length?`<tr><td>ค่าแรงฐาน · ทำงาน ${fmtInt(l.workDays)} วัน (${hrs(l.regularMinutes)})${leaveTxt}</td><td class="num">${dayCount} วัน</td><td class="num">${money(pureBase)}</td></tr>`:""));
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8">
    <title>${documentTitle} ${esc(employeeName)}</title>
    <style>${PRINT_FONTS}
      *{box-sizing:border-box} body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#152235;margin:0;padding:24px;background:#eef1f5}
      .sheet{max-width:720px;min-height:960px;margin:0 auto;background:#fff;padding:44px 48px;box-shadow:0 3px 14px rgba(21,44,71,.12)}
      .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:2px solid #173a63;padding-bottom:20px}.issuer-brand{display:flex;align-items:flex-start;gap:16px;min-width:0}.issuer-logo{width:84px;height:84px;object-fit:contain;flex:none}.issuer-brand>div{min-width:0;overflow-wrap:anywhere}
      .co-name{font-size:20px;font-weight:700;line-height:1.25;color:#173a63;margin:0}.co-en{font-size:12px;color:#42546a;margin:2px 0 8px}.co-line{font-size:12px;color:#42546a;line-height:1.55}
      .doc-title{flex:0 0 220px;overflow-wrap:anywhere;text-align:right;padding-top:2px}.doc-title h1{font-size:25px;line-height:1.4;margin:0;color:#14263d;font-weight:700}.doc-title .sub{font-size:11px;letter-spacing:.7px;color:#5c7088;margin-top:4px}.document-id{font-size:12px;color:#6a7c91;margin-top:9px}
      .meta{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:22px;padding:14px 0;border-bottom:1px solid #dbe3ec;font-size:13px;line-height:1.7}.meta .k{display:inline-block;min-width:50px;color:#6a7c91}.meta strong{font-weight:700;color:#14263d}
      .paysum{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid #dbe3ec;border-radius:8px;overflow:hidden;margin:16px 0 2px}.paysum>div{padding:10px 12px;border-right:1px solid #e7edf3;text-align:center}.paysum>div:last-child{border-right:0}.paysum span{display:block;font-size:12px;color:#6a7c91}.paysum b{display:block;font-size:16px;margin-top:3px;color:#14263d;font-variant-numeric:tabular-nums}
      table{width:100%;border-collapse:collapse;margin-top:24px;font-size:14px}th{background:#173a63;color:#fff;text-align:left;padding:10px 12px;font-weight:600}th.num,td.num{text-align:right}td{padding:10px 12px;border-bottom:1px solid #dbe3ec}td.num{font-variant-numeric:tabular-nums}
      .totals{margin-top:18px;margin-left:auto;width:330px;font-size:14px}.totals div{display:flex;justify-content:space-between;gap:20px;padding:7px 4px}.totals .ded{color:#42546a}.totals .grand{border-top:2px solid #173a63;margin-top:5px;padding:12px 4px 4px;font-size:21px;font-weight:700;color:#173a63}.totals .grand span:last-child{font-variant-numeric:tabular-nums}
      .note{margin-top:22px;padding:10px 12px;border-left:3px solid #173a63;background:#f4f7fa;font-size:11px;line-height:1.55;color:#51657b}.foot{margin-top:54px;display:flex;justify-content:space-between;align-items:flex-end;font-size:13px;color:#42546a}.recipient{padding-bottom:6px}.sign{text-align:center;width:220px;color:#42546a}.sign .line{margin-top:54px;border-top:1px dotted #78899b;padding-top:7px;line-height:1.45}
      .toolbar{max-width:720px;margin:0 auto 14px;text-align:right}.pbtn{font:inherit;font-size:14px;padding:9px 18px;border:0;border-radius:8px;background:#173a63;color:#fff;cursor:pointer}
      @page{size:A4;margin:12mm}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none;max-width:none;min-height:0;padding:0}.toolbar{display:none}}
    </style></head><body>
    <div class="toolbar"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet"${isDraft?' style="position:relative"':""}>${isDraft?'<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;font-size:120px;font-weight:700;color:rgba(190,30,30,.12);transform:rotate(-28deg)">ร่าง</div><div style="margin-bottom:14px;padding:8px 12px;border:1px solid #e6a4a4;background:#fdeeee;color:#8a1f1f;font-size:13px;border-radius:6px">ตัวอย่างก่อนล็อกงวด · ยอดอาจเปลี่ยน · ห้ามใช้เป็นหลักฐานการจ่ายเงิน</div>':""}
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
        <div><div><span class="k">พนักงาน</span> <strong>${esc(employeeName)}</strong></div><div><span class="k">รหัส</span> ${esc(l.employeeId)}${l.role?" · "+esc(l.role):""}${outsourceDoc&&state.empById[l.employeeId]?.taxId?" · เลขผู้เสียภาษี "+esc(state.empById[l.employeeId].taxId):""}</div>${nationalId?`<div><span class="k">ผู้ประกันตน</span> ${esc(nationalId)}</div>`:""}</div>
        <div style="text-align:right"><div><span class="k">งวดค่าจ้าง</span> <strong>${periodText}</strong></div><div><span class="k">${isInternal?"จัดทำเมื่อ":"วันที่จ่าย"}</span> ${isInternal?today:dateTh(period.paidAt||weeklyPayday(period,l)||period.lockedAt)}</div></div>
      </div>
      <div class="paysum"><div><span>วันทำงาน</span><b>${fmtInt(l.workDays)} วัน</b></div><div><span>ชั่วโมงปกติ</span><b>${hrs(l.regularMinutes)}</b></div><div><span>ล่วงเวลา (OT)</span><b>${Number(l.otMinutes||0)?hrs(l.otMinutes):"—"}</b></div></div>
      <table><thead><tr><th>รายการ</th><th class="num">จำนวน</th><th class="num">เงิน (บาท)</th></tr></thead>
        <tbody>
          ${baseRowsHtml}${itemRowsHtml}
          <tr><td>เบี้ยขยัน</td><td class="num">—</td><td class="num">${money(l.attendanceBonus||0)}</td></tr>
          ${Number(l.otGross||0)?`<tr><td>ค่าล่วงเวลา (OT) · ${hrs(l.otMinutes)}</td><td class="num">${hrs(l.otMinutes)}</td><td class="num">${money(l.otGross)}</td></tr>`:""}
        </tbody></table>
      <div class="totals">
        <div><span>รวมรายได้ก่อนหัก</span><span>${money(gross)}</span></div>
        ${(l.advanceDetails||[]).map(d=>`<div class="ded" style="font-size:11px"><span>เงินเบิก งวด ${d.installment}/${d.installments} · คงเหลือ ${money(d.remaining)}</span><span>${money(d.amount)}</span></div>`).join('')}
        <div class="ded"><span>หักเงินเบิกล่วงหน้า</span><span>${adv?"-"+money(adv):money(0)}</span></div>
        ${outsourceDoc?"":`<div class="ded"><span>เงินสมทบกองทุนประกันสังคม</span><span>${sso?"-"+money(sso):money(0)}</span></div>`}
        ${wht?`<div class="ded"><span>${outsourceDoc?`หัก ณ ที่จ่าย ${l.whtRate??state.empById[l.employeeId]?.outsourceWhtRate??3}% (ภ.ง.ด.3)`:"ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1)"}</span><span>-${money(wht)}</span></div>`:""}
        ${dedItems.map(i=>`<div class="ded"><span>${esc(i.label||"รายการหัก")}</span><span>-${money(i.amount)}</span></div>`).join("")}${otherRest>0?`<div class="ded"><span>รายการหักอื่น</span><span>-${money(otherRest)}</span></div>`:""}
        <div class="grand"><span>เงินได้สุทธิ</span><span>฿${money(net)}</span></div>
      </div>
      ${ytd?`<div class="paysum" style="margin-top:20px;grid-template-columns:repeat(2,1fr)"><div><span>รายได้สะสมทั้งปี ${esc(String(Number(payYear)+543))} (${fmtInt(ytd.periods)} งวด)</span><b>฿${money(ytd.gross)}</b></div>${outsourceDoc?"":`<div><span>เงินสมทบประกันสังคมสะสม ${esc(String(Number(payYear)+543))}</span><b>฿${money(ytd.sso)}</b></div>`}</div>`:""}
      <div class="note">${isInternal?"เอกสารแสดงรายละเอียดค่าจ้างตามข้อมูลที่บันทึกในระบบ ณ วันที่จัดทำ":`อ้างอิงการจ่ายเงิน: ${esc(period.paymentReference||"—")} · เอกสารฉบับนี้แสดงรายละเอียดรายได้ รายการหัก และยอดเงินสุทธิประจำงวด`}</div>
      <div class="foot">
        <div class="recipient">ลงชื่อผู้รับเงิน</div>
        <div class="sign"><div class="line">ผู้จ่ายเงิน<br>${esc(issuer.name)}</div></div>
      </div>
    </div></body></html>`;
  if(asHtml)return html;
  if(payslipCapture){ payslipCapture.push(html); return true; }
  const w=window.open("","_blank");
  if(!w){ toast("เบราว์เซอร์บล็อก popup — อนุญาตแล้วลองใหม่","bad"); return; }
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
  if(!w) return toast("เบราว์เซอร์บล็อก popup — อนุญาตแล้วลองใหม่","bad");
  w.document.write('<p style="font:16px sans-serif;padding:24px">กำลังออกสลิป '+lines.length+' ใบ…</p>');
  const pages=[], failed=[];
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
  const doc=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>สลิปเงินเดือน ${esc(data.payrollId)} (${pages.length} ใบ)</title>${style}<style>.slip-page{break-after:page;page-break-after:always}.slip-page:last-child{break-after:auto;page-break-after:auto}@media screen{.slip-page{margin-bottom:28px}}</style></head><body><div class="tb"><button class="pbtn">พิมพ์ทั้งหมด / บันทึก PDF (${pages.length} ใบ)</button></div>${pages.map(h=>'<section class="slip-page">'+bodyOf(h)+'</section>').join("")}</body></html>`;
  w.document.open(); w.document.write(doc); w.document.close(); wirePrintDoc(w);
  toast(`ออกสลิปแล้ว ${pages.length} ใบ${failed.length?" · ไม่สำเร็จ "+failed.length+": "+failed.join(" · "):""}`,failed.length?"bad":"good");
}

// ---------- Direct outsource bills (owner 2026-12-20) ----------
// Bills for outside people/companies with no employee record: payee + work
// items, withholding 0/1/2/3/5%, numbered OSB-<พ.ศ.>-NNNN when issued.
const OBILL_STATUS={draft:["ร่าง","grey"],unpaid:["ยังไม่จ่าย","amb"],paid:["จ่ายแล้ว","ok"],void:["ยกเลิก","grey"]};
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
      <div class="directory-page-head bvn-page-head"><div><div class="route-eyebrow">เงินเดือน</div><h2>บิล Outsource</h2><p>จ่ายผู้รับจ้างภายนอกโดยไม่ต้องเพิ่มเป็นพนักงาน · ไม่ลงเวลา ไม่มีเงินเบิก แยกจากงวดเงินเดือน</p></div>
        <div class="obill-head-actions"><input id="obMonth" type="month" aria-label="เดือน" value="${esc(_obillMonth)}"><button class="btn ok" id="obNew">+ ออกบิลใหม่</button></div></div>
      <div class="cards">
        <div class="card"><div class="label">บิลที่ออก · ${esc(monthLabel)}</div><div class="value">${fmtInt(live.length)}</div><div class="note">ยอดจ่ายสุทธิ ${fmtBaht(sumNet(live))}</div></div>
        <div class="card"><div class="label">ยังไม่จ่าย</div><div class="value">${fmtBaht(sumNet(unpaid))}</div><div class="note ${unpaid.length?"bad":""}">${fmtInt(unpaid.length)} ใบ</div></div>
        <div class="card"><div class="label">หัก ณ ที่จ่ายรวม (ภ.ง.ด.3)</div><div class="value">${fmtBaht(live.reduce((t,b)=>t+Number(b.wht||0),0))}</div><div class="note">เฉพาะบิลที่ไม่ยกเลิก</div></div>
        <div class="card"><div class="label">ร่างที่ยังไม่ออก</div><div class="value">${fmtInt(drafts.length)}</div><div class="note">แก้ไขหรือลบได้</div></div>
      </div>
      <div class="panel"><div class="head"><div><h2>บิลของเดือน</h2><span class="sub">กดที่แถวเพื่อพิมพ์ บันทึกจ่าย หรือยกเลิก</span></div></div>
        <div class="body flush">${bills.length?`<table class="obill-table"><thead><tr><th>เลขที่</th><th>วันที่</th><th>ผู้รับเงิน</th><th>รายการ</th><th class="num">ยอดรวม</th><th class="num">หัก ณ ที่จ่าย</th><th class="num">จ่ายสุทธิ</th><th>สถานะ</th></tr></thead><tbody>
          ${bills.map(b=>{const st=OBILL_STATUS[b.status]||[b.status,"grey"];const first=b.items[0]?.label||"—";return `<tr data-bill="${esc(b.billId)}" tabindex="0" class="${b.status==="void"?"obill-void":""}">
            <td>${b.billNo?esc(b.billNo):'<span class="sub">ร่าง</span>'}</td><td>${fmtDate(b.billDate)}</td>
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
        if(b.status==="draft"){ items.push({label:"แก้ไขร่าง / ออกบิล",fn:()=>outsourceBillDialog(b,payees)}); items.push({label:"ลบร่าง",danger:true,fn:()=>deleteOutsourceDraft(b)}); }
        else{
          items.push({label:"พิมพ์ / PDF",fn:()=>printOutsourceBill(b)});
          if(b.status==="unpaid") items.push({label:"บันทึกว่าจ่ายแล้ว",fn:()=>markOutsourceBillPaid(b)});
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
    <span class="sub">กรอกเอง ไม่เชื่อมกับทะเบียนเงินเบิกหรือเบี้ยขยันของพนักงาน · ไม่มีให้ใส่ 0 · ทั้งสองแถวแสดงในบิลทุกครั้ง</span>
    <div class="notice amber" id="obEmpWarn" hidden></div>
    <div class="field"><label for="obNote">หมายเหตุ</label><input id="obNote" maxlength="500" value="${esc(b.note)}"></div>
  </div><div class="obill-right"><div class="obill-preview" id="obPreview"></div></div></div>`);
  const tbody=$("#obItems",body);
  const addRow=(it={label:"",qty:1,unitPrice:""})=>{
    const tr=el(`<tr><td><input class="ob-l" maxlength="160" placeholder="เช่น งาน Event 24 ธ.ค." aria-label="ชื่อรายการ"></td><td><input class="ob-q" type="number" min="0.01" step="0.01" aria-label="จำนวน"></td><td><input class="ob-u" type="number" min="0.01" step="0.01" aria-label="ราคาต่อหน่วย"></td><td class="num ob-a">—</td><td><button type="button" class="btn sub sm ob-x" aria-label="ลบรายการ">✕</button></td></tr>`);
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
      w.hidden=!emp; if(emp) w.innerHTML=`ชื่อนี้ตรงกับพนักงาน <b>${esc(emp.name)} (${esc(emp.id)})</b> · เงินเบิกและเบี้ยขยันของพนักงานให้หักผ่านหน้ารอบจ่าย › เครื่องมือขั้นสูง ถ้ากรอกที่นี่ด้วยจะถูกนับซ้ำ`;
    }
    const v=read(), c=obillCalc(v.items,v.whtRate,v.advanceDeduction,v.attendanceBonus);
    [...tbody.children].forEach(tr=>{ const a=round2(Number($(".ob-q",tr).value||0)*Number($(".ob-u",tr).value||0)); $(".ob-a",tr).textContent=a?fmtMoney(a):"—"; });
    $("#obPreview",body).innerHTML=`<div class="obp-top"><b>บิลค่าจ้าง Outsource</b><span>${b.billNo?esc(b.billNo):"เลขที่ออกให้ตอนกดออกบิล"}</span></div>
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
    if(issue){ const c=obillCalc(v.items,v.whtRate,v.advanceDeduction,v.attendanceBonus); if(!confirm(`ออกบิลให้ ${v.payeeName}\nจ่ายสุทธิ ฿${fmtMoney(c.net)}\n\nออกแล้วแก้ไม่ได้ ต้องยกเลิกแล้วออกใหม่`)) return; }
    try{
      const r=await api("admin_save_outsource_bill",{...v,billId,issue});
      billId=r.billId||billId; closeModal(); toast(issue?`ออกบิล ${r.billNo} แล้ว`:"บันทึกร่างแล้ว","good");
      await renderOutsourceBills();
      if(issue&&r.bill) printOutsourceBill(r.bill);
    }catch(err){ toast(err.message,"bad"); }
  });
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  const draft=el('<button class="btn sub">บันทึกร่าง</button>'); draft.onclick=()=>send(false,draft);
  const issue=el('<button class="btn ok">ออกบิล</button>'); issue.onclick=()=>send(true,issue);
  openModal(b.billId?"แก้ไขร่างบิล Outsource":"ออกบิล Outsource ใหม่",body,[cancel,draft,issue]);
  $("#modal").classList.add("obill-modal");
}
async function deleteOutsourceDraft(b){
  if(!confirm(`ลบร่างบิลของ ${b.payeeName} (${fmtBaht(b.net)})?`)) return;
  try{ await api("admin_delete_outsource_draft",{billId:b.billId}); toast("ลบร่างแล้ว","good"); renderOutsourceBills(); }catch(err){ toast(err.message,"bad"); }
}
function markOutsourceBillPaid(b){
  const body=el(`<div><div class="notice blue">${esc(b.billNo)} · ${esc(b.payeeName)} · จ่ายสุทธิ <b>${fmtBaht(b.net)}</b></div><div class="field"><label for="obRef">เลขอ้างอิงการโอน (ถ้ามี)</label><input id="obRef" maxlength="120" placeholder="เช่น เลขที่รายการธนาคาร"></div></div>`);
  const cancel=el('<button class="btn sub">ยกเลิก</button>'); cancel.onclick=closeModal;
  const ok=el('<button class="btn ok">บันทึกว่าจ่ายแล้ว</button>');
  ok.onclick=()=>withBtn(ok,async()=>{ try{ await api("admin_mark_outsource_bill_paid",{billId:b.billId,ref:$("#obRef",body).value.trim()}); closeModal(); toast("บันทึกว่าจ่ายแล้ว","good"); renderOutsourceBills(); }catch(err){ toast(err.message,"bad"); } });
  openModal("บันทึกการจ่ายบิล",body,[cancel,ok]);
}
function voidOutsourceBill(b){
  const body=el(`<div><div class="notice amber">ยกเลิก <b>${esc(b.billNo)}</b> · ${esc(b.payeeName)} · ${fmtBaht(b.net)}<br>เลขที่บิลนี้จะไม่ถูกนำกลับมาใช้ ถ้าต้องการแก้ยอด ให้ใช้ “ทำซ้ำเป็นบิลใหม่”</div><div class="field"><label for="obWhy">เหตุผลที่ยกเลิก</label><input id="obWhy" maxlength="500" required></div></div>`);
  const cancel=el('<button class="btn sub">ไม่ยกเลิก</button>'); cancel.onclick=closeModal;
  const ok=el('<button class="btn danger">ยกเลิกบิล</button>');
  ok.onclick=()=>withBtn(ok,async()=>{ const reason=$("#obWhy",body).value.trim(); if(!reason) return toast("ระบุเหตุผล","bad"); try{ await api("admin_void_outsource_bill",{billId:b.billId,reason}); closeModal(); toast("ยกเลิกบิลแล้ว","good"); renderOutsourceBills(); }catch(err){ toast(err.message,"bad"); } });
  openModal("ยกเลิกบิล Outsource",body,[cancel,ok]);
}
async function printOutsourceBill(b){
  const w=window.open("","_blank");
  if(!w) return toast("เบราว์เซอร์บล็อก popup — อนุญาตแล้วลองใหม่","bad");
  let settings={}; try{ settings=(await api("admin_get_invoice_settings")).settings||{}; }catch(_){}
  const issuer=invoiceIssuer(settings);
  const money=n=>Number(n||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const dateTh=iso=>{ if(!iso) return "—"; const d=new Date(iso+"T00:00:00+07:00"); return isNaN(d)?esc(iso):d.toLocaleDateString("th-TH",{dateStyle:"long"}); };
  const isVoid=b.status==="void";
  const html=`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>บิลค่าจ้าง Outsource ${esc(b.billNo)}</title>
    <style>${PRINT_FONTS}
      *{box-sizing:border-box} body{font-family:"Sarabun","TH Sarabun New","Tahoma",sans-serif;color:#152235;margin:0;padding:24px;background:#eef1f5}
      .sheet{position:relative;max-width:720px;min-height:960px;margin:0 auto;background:#fff;padding:44px 48px;box-shadow:0 3px 14px rgba(21,44,71,.12)}
      .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:2px solid #173a63;padding-bottom:20px}.issuer-brand{display:flex;align-items:flex-start;gap:16px;min-width:0}.issuer-logo{width:84px;height:84px;object-fit:contain}
      .co-name{font-size:20px;font-weight:700;line-height:1.25;color:#173a63;margin:0}.co-en{font-size:12px;color:#42546a;margin:2px 0 8px}.co-line{font-size:12px;color:#42546a;line-height:1.55}
      .doc-title{flex:0 0 220px;text-align:right}.doc-title h1{font-size:25px;line-height:1.4;margin:0;color:#14263d}.doc-title .sub{font-size:11px;letter-spacing:.7px;color:#5c7088}.doc-title .no{font-size:12px;color:#42546a;margin-top:6px}
      .meta{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:22px;padding:14px 0;border-bottom:1px solid #dbe3ec;font-size:13px;line-height:1.7}.meta .k{color:#6a7c91}
      table{width:100%;border-collapse:collapse;margin-top:24px;font-size:14px}th{background:#173a63;color:#fff;text-align:left;padding:10px 12px;font-weight:600}th.num,td.num{text-align:right}td{padding:10px 12px;border-bottom:1px solid #dbe3ec}
      .totals{margin-top:18px;margin-left:auto;width:330px;font-size:14px}.totals div{display:flex;justify-content:space-between;gap:20px;padding:7px 4px}.totals .ded{color:#42546a}.totals .grand{border-top:2px solid #173a63;margin-top:5px;padding-top:10px;font-size:19px;font-weight:700;color:#14263d}
      .note{margin-top:22px;padding:10px 12px;border-left:3px solid #173a63;background:#f4f7fa;font-size:12px;line-height:1.55;color:#51657b}
      .foot{margin-top:64px;display:flex;justify-content:space-between;font-size:13px;color:#42546a}.foot div{width:44%;border-top:1px solid #8a9bb0;padding-top:8px;text-align:center}
      .void{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;font-size:120px;font-weight:700;color:rgba(190,30,30,.14);transform:rotate(-24deg)}
      .toolbar{max-width:720px;margin:0 auto 14px;text-align:right}.pbtn{font:inherit;font-size:14px;padding:9px 18px;border:0;border-radius:8px;background:#173a63;color:#fff;cursor:pointer}
      @page{size:A4;margin:12mm}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none;max-width:none;min-height:0;padding:0}.toolbar{display:none}}
    </style></head><body>
    <div class="toolbar"><button class="pbtn">พิมพ์ / บันทึก PDF</button></div>
    <div class="sheet">${isVoid?'<div class="void">ยกเลิก</div>':""}
      <div class="top"><div class="issuer-brand">${printLogoMarkup(issuer)}<div><p class="co-name">${esc(issuer.name)}</p>${issuer.nameEn?`<p class="co-en">${esc(issuer.nameEn)}</p>`:""}<div class="co-line">${esc(issuer.address)}</div><div class="co-line">เลขประจำตัวผู้เสียภาษี ${esc(issuer.taxId)}</div></div></div>
        <div class="doc-title"><h1>บิลค่าจ้าง Outsource</h1><div class="sub">OUTSOURCE PAYMENT VOUCHER</div><div class="no">เลขที่ ${esc(b.billNo)}</div></div></div>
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
    <div class="notice blue">ข้อมูลนี้จะแสดงบน Timesheet และสลิปเงินเดือนที่ออกหลังจากบันทึก การเปลี่ยนค่าไม่แก้เอกสารเดิม</div>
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
    <div class="field"><label>โลโก้บนเอกสาร</label><input id="invLogo" type="file" accept="image/png,image/jpeg,image/webp"><div class="hint">PNG, JPG หรือ WEBP · ระบบย่อภาพก่อนอัปโหลดและเก็บใน Supabase Storage · ใช้กับ Timesheet และสลิปเงินเดือน</div><div id="invLogoPreview" style="margin-top:8px">${printLogoMarkup(issuer,"invoice-logo-preview")}</div></div>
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
  body.append(field("เลขอ้างอิงการชำระ (payment reference)", `<input id="payRef" type="text" placeholder="เช่น เลขสลิป / เลขโอน" required>`,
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
    `ยกเลิก (void) บันทึกเวลาของ <b>${esc(d.name)}</b> วันที่ <b>${fmtDate(d.date)}</b>?<br>วันนี้จะไม่ถูกนับในเงินเดือน แต่ยัง<b>เก็บไว้ใน Sheet เพื่อ audit</b> (ไม่ลบจริง)`,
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
  overtime_added:"บันทึก OT",payroll_locked:"ล็อกงวดเงินเดือน",attendance_voided:"ยกเลิกบันทึกเวลา",
  attendance_manual_check_in:"ลงเวลาเข้าแทน",attendance_manual_check_out:"ลงเวลาออกแทน",
  password_reset:"รีเซ็ตรหัสผ่าน",pay_rule_saved:"ตั้งเรตค่าจ้าง",settings_saved:"แก้ตั้งค่า",
  admin_user_saved:"บันทึกบัญชีแอดมิน",admin_user_deleted:"ลบบัญชีแอดมิน",
  advance_deleted:"ลบคำขอเบิก",advance_edited:"แก้ไขคำขอเบิก",attendance_admin:"แอดมินแก้เวลา",attendance_clear:"ล้างเวลาวันนั้น",attendance_set:"ตั้งเวลาเข้า/ออก",
  employee_resignation_set:"บันทึกลาออก",employee_resignation_cleared:"ยกเลิกการลาออก",employee_resigned_deactivated:"ปิดบัญชีพนักงานที่ลาออก",
  invoice_created:"สร้างใบแจ้งหนี้",invoice_issued:"ออกใบแจ้งหนี้",invoice_paid:"ชำระใบแจ้งหนี้",invoice_void:"ยกเลิกใบแจ้งหนี้",
  leave_deleted:"ลบคำขอลา",leave_edited:"แก้ไขคำขอลา",payroll_paid:"จ่ายงวดเงินเดือน",payroll_unlocked:"ปลดล็อกงวดเงินเดือน",payslip_issued:"ออกสลิปเงินเดือน",
  time_request_deleted:"ลบคำขอ OT/เวลา",time_request_edited:"แก้ไขคำขอ OT/เวลา",employee_deleted:"ลบพนักงาน",employee_deactivated:"ปิดใช้งานพนักงาน"};
async function renderErrorPanel(node){
  let data; try{ data=await api("admin_list_errors"); }catch(_){ return; }
  const list=data.errors||[], src={edge:"ระบบหลังบ้าน",admin:"หน้าแอดมิน",employee:"แอปพนักงาน"};
  const day=Date.now()-86400000, recent=list.filter(e=>new Date(e.lastAt).getTime()>day).length;
  const panel=el(`<div class="panel" id="errorPanel"><div class="head"><h2>ข้อผิดพลาดของระบบ</h2><span class="sub" style="margin-left:8px">${list.length?`${fmtInt(list.length)} รายการ · 24 ชม.ล่าสุด ${fmtInt(recent)}`:"ไม่มีข้อผิดพลาด"}</span><div class="spacer"></div>${list.length?'<button class="btn sub sm" id="errClear">ล้างทั้งหมด</button>':""}</div>
    ${list.length?`<div class="body flush"><table><thead><tr><th>ล่าสุด</th><th>ที่มา</th><th>ข้อความ</th><th class="num">ครั้ง</th><th>ผู้ใช้ / หน้า</th></tr></thead><tbody>${list.map(e=>`<tr><td>${fmtDateTime(e.lastAt)}</td><td>${esc(src[e.source]||e.source)}${e.action?`<br><span class="sub">${esc(e.action)}</span>`:""}</td><td><details><summary>${esc(e.message)}</summary><pre style="white-space:pre-wrap;font-size:12px;margin:6px 0 0">${esc(e.detail||"—")}${e.userAgent?"\n\n"+esc(e.userAgent):""}</pre></details></td><td class="num">${fmtInt(e.count)}</td><td>${esc(e.actor||"—")}<br><span class="sub">${esc(e.url||"")}</span></td></tr>`).join("")}</tbody></table></div>`:'<div class="body"><p class="sub">ระบบจะบันทึกข้อผิดพลาดที่ไม่คาดคิดจากหลังบ้าน หน้าแอดมิน และแอปพนักงานไว้ที่นี่</p></div>'}</div>`);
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
      <div class="notice blue">ปัจจุบันระบบบันทึกเฉพาะการกระทำด้านการเงิน (เรตค่าจ้าง · ล็อก/จ่ายงวด · ออกสลิป · เบิก · อนุมัติเวลา · ใบแจ้งหนี้) — รายการเก่าก่อนเปิดโหมดเก็บข้อมูลน้อยอาจมีการกระทำอื่นด้วย เช่น แก้/ลบเวลาลงงาน · แสดง 500 รายการล่าสุด ใช้ตรวจสอบย้อนหลังว่าใครทำอะไร</div>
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
    <div class="directory-page-head bvn-page-head settings-page-head"><div><div class="route-eyebrow">การควบคุมระบบ</div><h2>ตั้งค่าบริษัทและนโยบาย</h2><p>กำหนดเอกสาร กะงาน และสิทธิ์ที่ใช้ทั้งบริษัท</p></div><div class="directory-count">สิทธิ์<br><b>${esc(ROLE_LABEL[state.role]||"ผู้ดูแล")}</b></div></div>
    <section class="settings-owner-control-center settings-payroll-checkline" aria-label="สิ่งที่ต้องตรวจสอบก่อนเปิดรอบเงินเดือน"><div class="settings-payroll-check-copy"><span class="settings-owner-kicker">PAYROLL READINESS</span><b>สิ่งที่ต้องตรวจสอบก่อนเปิดรอบเงินเดือน</b><small>แก้ไขเฉพาะค่าที่มีผลต่อเงินเดือน</small></div><span class="settings-owner-live"><i></i>นโยบายพร้อมใช้งาน</span><div class="settings-owner-actions settings-payroll-check-actions"><button type="button" data-settings-action="document"><span>${lineIcon("bill")}</span><b>บริษัท</b></button><button type="button" data-settings-action="work"><span>${lineIcon("clock")}</span><b>กะงาน</b></button><button type="button" data-settings-action="social"><span>${lineIcon("shield")}</span><b>ประกันสังคม</b></button><button type="button" id="settingsGoSites"><span>${lineIcon("pin")}</span><b>พื้นที่</b></button></div></section>
    <nav class="settings-section-nav" aria-label="หมวดการตั้งค่า"><button type="button" class="active" data-settings-section="policy"><span>01</span><b>นโยบายบริษัท</b><small>กะงาน ประกันสังคม และพื้นที่เช็กอิน</small></button><button type="button" data-settings-section="admins"><span>02</span><b>ทีมผู้ดูแล</b><small>บัญชีและสิทธิ์การเข้าถึง</small></button><button type="button" data-settings-section="calendar"><span>03</span><b>ปฏิทินบริษัท</b><small>วันหยุดที่ใช้คำนวณรอบงาน</small></button><button type="button" data-settings-section="system"><span>04</span><b>สำรองและระบบ</b><small>กู้คืนข้อมูลและคำสั่งเสี่ยง</small></button></nav>
    <div class="set-tab active" data-tabpanel="policy">
    <div class="setting-group-label">นโยบายและเวลา</div>
    <section class="settings-command settings-policy-console settings-simple-layout" aria-label="สิ่งที่มีผลต่อเวลาและสลิป"><header class="settings-policy-console-head"><div><span class="settings-kicker">ค่าที่ใช้งานจริง</span><h3>นโยบายที่ใช้คำนวณรอบงาน</h3><p>ตรวจค่าเวลาและเงินสมทบที่มีผลต่อ Timesheet และสลิป</p></div><button type="button" class="btn sub sm" data-settings-action="document">ข้อมูลบริษัท</button></header><div class="settings-core-grid settings-policy-grid policy-snapshot-grid" aria-label="สรุปนโยบาย"><article class="panel settings-policy-item policy-snapshot-item is-work"><div class="head"><div><span class="settings-policy-icon" aria-hidden="true">${lineIcon("clock")}</span><div><h2>กะงานและเวลา</h2><small>เวลาเข้าออกและเกณฑ์ OT</small></div></div><div class="spacer"></div><button class="btn sub sm settings-edit-btn" id="editWorkRules" data-settings-action="work">${lineIcon("edit")} แก้ไขและบันทึก</button></div><div class="body"><span class="settings-policy-status" id="settingsWorkStatus">กำลังโหลดนโยบาย…</span><div id="workRulesSummary"><div class="empty">กำลังโหลดการตั้งค่าเวลาทำงาน…</div></div></div></article><article class="panel settings-policy-item policy-snapshot-item is-social"><div class="head"><div><span class="settings-policy-icon" aria-hidden="true">${lineIcon("bill")}</span><div><h2>ประกันสังคม</h2><small>อัตราหักและเพดานต่อเดือน</small></div></div><div class="spacer"></div><button class="btn sub sm settings-edit-btn" id="editSocialSecurity" data-settings-action="social">${lineIcon("edit")} แก้ไขและบันทึก</button></div><div class="body"><span class="settings-policy-status" id="settingsSsoStatus">กำลังโหลดนโยบาย…</span><div id="socialSecuritySummary"><div class="empty">กำลังโหลดนโยบายประกันสังคม…</div></div></div></article></div></section>
    <div class="setting-group-label">จุดเช็กอินที่อนุญาต</div>
    <section class="panel site-policy" aria-label="จุดเช็กอินที่อนุญาต"><div class="head"><div><b>จุดเช็กอินที่อนุญาต</b><span class="sub" style="margin-left:8px">นโยบายพื้นที่สำหรับการลงเวลา</span></div><div class="spacer"></div><button class="btn ok sm" id="siteAddBtn">เพิ่มจุด</button></div><div class="site-policy-note">พนักงานเช็กอินและเช็กเอาต์ได้เมื่ออยู่ในรัศมีของจุดที่เปิดใช้งาน</div><div class="body flush"><table id="siteTable"><thead><tr><th>พื้นที่</th><th class="num">รัศมี</th><th>สถานะ</th><th data-nosort></th></tr></thead><tbody id="siteRows"><tr><td colspan="4"><div class="empty">กำลังโหลดจุดเช็กอิน…</div></td></tr></tbody></table></div></section>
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
    <details class="panel settings-fold"><summary><span><b>สำรองข้อมูล</b><small>ดาวน์โหลดข้อมูลตั้งค่าและพนักงานเป็น JSON</small></span><span aria-hidden="true">⌄</span></summary>
      <div class="body">
        <p class="sub" style="margin:0 0 12px">ดาวน์โหลดข้อมูลตั้งค่า + รายชื่อพนักงาน + ค่าจ้าง + จุดเช็กอิน + วันหยุด + รายการงวดเงินเดือน เป็นไฟล์ JSON เดียว (เก็บไว้สำรอง หรือย้ายระบบในอนาคต) สำหรับเวลาเข้า-ออกให้ใช้ปุ่มส่งออก CSV ในหน้าเวลาทำงาน</p>
        <div class="toolbar"><button class="btn" id="backupBtn">ดาวน์โหลดไฟล์สำรอง (JSON)</button></div>
      </div>
    </details>
    <div class="setting-group-label">คำสั่งที่ย้อนกลับไม่ได้</div>
    <div class="panel" style="border-color:#fecaca"><div class="head"><h2>เก็บเวลาเช็กอิน/เอาต์ 6 เดือน</h2><span class="sub" style="margin-left:8px">Archive ลงเครื่องก่อนล้างข้อมูลเก่า (การล้างย้อนกลับไม่ได้)</span>
      <div class="spacer"></div><button class="btn sub sm" id="readAttendanceArchive">อ่านไฟล์ Archive</button><button class="btn sm" id="createAttendanceArchive">สร้าง Archive</button></div>
      <div class="body"><p class="sub" style="margin:0">ฐานข้อมูลเก็บเวลาเข้า–ออกย้อนหลัง 6 เดือนเท่านั้น ข้อมูลที่เก่ากว่านั้นต้องดาวน์โหลดเป็นไฟล์ JSON ลงเครื่องและเลือกไฟล์กลับมาเพื่อตรวจสอบก่อนระบบอนุญาตให้ล้าง</p>
      <input id="verifyAttendanceArchiveFile" type="file" accept="application/json,.json" style="display:none"><div class="notice blue" id="attendanceArchiveStatus" style="margin-top:12px">ยังไม่ได้สร้าง Archive ในรอบนี้</div><div class="toolbar" style="margin-top:12px"><button class="btn danger sm" id="purgeOldAttendance" disabled>ล้างเวลาเกิน 6 เดือน</button></div></div>
    </div>
    <details class="settings-danger-fold"><summary>แสดงคำสั่งล้างข้อมูลทั้งหมด (ใช้เมื่อเริ่มใช้งานจริงเท่านั้น)</summary>
    <div class="panel" style="border-color:#fecaca"><div class="head"><h2 style="color:#b91c1c">เริ่มเก็บข้อมูลใหม่</h2><span class="sub" style="margin-left:8px">ล้างเฉพาะข้อมูลปฏิบัติการแบบถาวร</span>
      <div class="spacer"></div><button class="btn danger sm" id="factoryResetBtn">ล้างข้อมูล</button></div>
      <div class="body"><p class="sub" style="margin:0">ลบพนักงาน, ไซต์, เวลาเข้าออก, คำขอ, เงินล่วงหน้า, งวดเงินเดือน, ใบแจ้งหนี้, วันหยุด, token พนักงาน และบันทึกการใช้งานทั้งหมด แต่เก็บบัญชี Admin และข้อมูลบริษัท/หัวบิลไว้</p>
      <div class="notice" style="margin-top:12px;border-color:#fecaca;background:#fff7f7;color:#991b1b">คำสั่งนี้ย้อนกลับไม่ได้ ต้องสำรอง JSON ก่อน และยืนยันรหัสผ่าน Owner สองรอบภายใน 10 นาที</div></div>
    </div>
    </details>
    <details class="panel advanced-settings"><summary><span><b>การเชื่อมต่อขั้นสูง</b><small>สำหรับผู้ดูแลระบบเมื่อเปลี่ยน endpoint/หลังบ้าน</small></span><span aria-hidden="true">⌄</span></summary>
      <div class="body">
        <div class="field"><label>Endpoint (/exec หรือ Supabase function)</label><input id="setEndpoint" type="url" value="${esc(state.endpoint||"")}"></div>
        <div class="field"><label>Supabase apikey (publishable key)</label><input id="setApikey" type="text" value="${esc(state.apikey||"")}" placeholder="sb_publishable_... (เว้นว่างถ้าใช้ Apps Script)"></div>
        <div class="notice blue">ค่าเชื่อมต่อนี้บันทึกในเครื่องนี้เท่านั้น · apikey จำเป็นเฉพาะ endpoint แบบ Supabase (public key ไม่ลับ)</div>
        <div class="toolbar"><button class="btn" id="saveEndpoint">บันทึก Endpoint</button></div>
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
  $("#saveEndpoint").onclick=(e)=>{ const v=$("#setEndpoint").value.trim(); if(!v){ toast("กรอก endpoint","bad"); return; }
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
  const settingsGoSites=$("#settingsGoSites"); if(settingsGoSites) settingsGoSites.onclick=()=>{
    selectSettingsSection("policy");
    requestAnimationFrame(()=>node.querySelector(".site-policy")?.scrollIntoView({behavior:"smooth",block:"start"}));
  };
  $("#addHoliday").onclick=()=>holidayDialog();

  $("#backupBtn").onclick=(e)=>withBtn(e.target, exportFullBackup);
  $("#createAttendanceArchive").onclick=(e)=>createAttendanceArchive(e.target);
  $("#readAttendanceArchive").onclick=()=>openAttendanceArchiveReader();
  $("#verifyAttendanceArchiveFile").onchange=(e)=>verifyAttendanceArchiveFile(e.target.files&&e.target.files[0]);
  $("#purgeOldAttendance").onclick=()=>purgeOldAttendanceDialog();
  $("#factoryResetBtn").onclick=()=>factoryResetDialog();
  loadSettingsCommandSummary(); loadSocialSecuritySummary(); loadWorkRulesSummary(); loadAdminUsers(); loadHolidays();
}

async function loadSettingsCommandSummary(){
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
  save.onclick=()=>withBtn(save,async()=>{try{await api("admin_save_settings",{settings:{sso_enabled:$("#policySso").checked,sso_daily_enabled:$("#policySsoDaily").checked,sso_rate:$("#policySsoRate").value,sso_cap:$("#policySsoCap").value,sso_cap_auto:$("#policySsoCapAuto").checked}}); clearApiReadCache(); closeModal(); toast("บันทึกนโยบายประกันสังคมแล้ว","good"); loadSettingsCommandSummary(); loadSocialSecuritySummary();}catch(err){toast(err.message,"bad");}});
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
  body.append(field("ชื่อวันหยุด", `<input id="hName" type="text" placeholder="เช่น วันปีใหม่">`));
  const ok=el(`<button class="btn ok">บันทึก</button>`), cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  ok.onclick=()=>withBtn(ok, async ()=>{ const date=$("#hDate").value, name=$("#hName").value.trim()||"วันหยุด";
    if(!date){ toast("เลือกวันที่","bad"); return; }
    try{ await api("admin_save_holiday",{date,name,reviewer:state.reviewer||"Admin"}); closeModal(); toast("บันทึกวันหยุดแล้ว","good"); loadHolidays(); }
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
        <td class="person">${esc(u.username)}</td><td><code style="font-size:11px">${esc(u.password||"ต้องตั้งใหม่")}</code></td><td>${esc(u.displayName)}</td>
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
  body.append(field(u?"รหัสผ่าน":"รหัสผ่าน", `<input id="auPass" type="text" value="${esc(u?.password||"")}" autocomplete="new-password" placeholder="รหัสผ่าน">`, u?"แสดงและแก้ไขรหัสตามโหมด Google Sheet แบบบ้าน ๆ":"ตั้งรหัสผ่านที่ผู้ดูแลคนนี้ใช้เข้าสู่ระบบ"));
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
  const firstPassword=el(`<input id="resetPasswordOne" type="password" autocomplete="current-password" placeholder="รหัสผ่าน Owner ปัจจุบัน">`);
  const phrase=el(`<input id="resetPhraseOne" type="text" autocomplete="off" placeholder="พิมพ์ RESET BVN">`);
  const body=el(`<div>
    <div class="notice" style="border-color:#fecaca;background:#fff7f7;color:#991b1b"><b>โปรดอ่านก่อนดำเนินการ</b><br>การดำเนินการนี้ลบข้อมูลปฏิบัติการทั้งหมดและย้อนกลับไม่ได้ หากยังไม่ได้สำรองข้อมูล ให้ปิดหน้าต่างนี้และกดสำรอง JSON ก่อน</div>
    <div class="field"><label>ขอบเขตที่ล้าง</label><div class="sub">พนักงาน · จุดเช็กอิน · เวลาเข้าออก · คำขอ · เงินล่วงหน้า · เงินเดือน · ใบแจ้งหนี้ · วันหยุด · token พนักงาน · audit log</div><div class="sub" style="margin-top:4px">คงไว้: บัญชี Admin, การตั้งค่าบริษัท, หัวบิล และโลโก้</div></div>
  </div>`);
  body.append(field("รหัสผ่าน Owner",firstPassword.outerHTML));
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
  body.append(field("รหัสผ่าน Owner อีกครั้ง",`<input id="resetPasswordTwo" type="password" autocomplete="current-password" placeholder="กรอกรหัสผ่านอีกครั้ง">`));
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
    }catch(err){ toast(err.message||"สร้าง Archive ไม่สำเร็จ","bad"); }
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
    if(parsed?.format!=="BVN-ATTENDANCE-ARCHIVE/1"||!parsed?.archiveId) throw new Error("ไฟล์นี้ไม่ใช่ Archive เวลาเข้าออกของ BVN");
    const checksum=await sha256Text(content);
    const r=await api("admin_verify_attendance_archive",{archiveId:parsed.archiveId,sha256:checksum});
    attendanceArchiveSession={archiveId:parsed.archiveId,sha256:checksum,verified:true,recordCount:Number(r.recordCount||parsed.attendance?.length||0),cutoff:r.cutoff||parsed.cutoff||"",expiresAt:r.expiresAt||""};
    const box=$("#attendanceArchiveStatus"); if(box) box.textContent=`ตรวจไฟล์สำรองแล้ว · ${attendanceArchiveSession.recordCount.toLocaleString("th-TH")} รายการ · พร้อมล้างเฉพาะข้อมูลก่อน ${fmtDateTime(attendanceArchiveSession.cutoff)}`;
    const purge=$("#purgeOldAttendance"); if(purge) purge.disabled=false;
    toast("ตรวจไฟล์ Archive แล้ว","good");
  }catch(err){ attendanceArchiveSession=null; const purge=$("#purgeOldAttendance"); if(purge) purge.disabled=true; toast(err.message||"ตรวจไฟล์ Archive ไม่สำเร็จ","bad"); }
}
function openAttendanceArchiveReader(){
  const body=el(`<div><input id="archiveReaderFile" type="file" accept="application/json,.json"><div class="empty" id="archiveReaderResult">เลือกไฟล์ Archive ที่ดาวน์โหลดไว้เพื่อเปิดดูเวลาเช็กอิน/เอาต์ย้อนหลัง</div></div>`);
  const close=el(`<button class="btn sub">ปิด</button>`); close.onclick=closeModal;
  openModal("อ่านไฟล์ Archive เวลาเข้าออก",body,[close]);
  $("#archiveReaderFile",body).onchange=async(e)=>{
    try{
      const content=await e.target.files[0].text(), a=JSON.parse(content);
      if(a?.format!=="BVN-ATTENDANCE-ARCHIVE/1") throw new Error("ไฟล์ไม่ถูกต้อง");
      const rows=Array.isArray(a.attendance)?a.attendance:[];
      $("#archiveReaderResult",body).innerHTML=`<div class="notice blue"><b>Archive ${esc(a.archiveId||"")}</b><br><span class="sub">สร้าง ${esc(fmtDateTime(a.generatedAt))} · เก็บ ${fmtInt(rows.length)} รายการ · ก่อน ${esc(fmtDateTime(a.cutoff))}</span></div><div style="max-height:48vh;overflow:auto;margin-top:12px"><table><thead><tr><th>พนักงาน</th><th>เหตุการณ์</th><th>เวลา</th><th>สถานะ</th></tr></thead><tbody>${rows.slice(0,500).map(r=>`<tr><td>${esc(r.employee_id||"")}</td><td>${esc(r.event_type||"")}</td><td>${esc(fmtDateTime(r.event_time))}</td><td>${esc(r.validity||"")}</td></tr>`).join("")||`<tr><td colspan="4" class="empty">ไม่มีข้อมูล</td></tr>`}</tbody></table></div>${rows.length>500?`<p class="sub">แสดง 500 รายการแรกจาก ${fmtInt(rows.length)} รายการ</p>`:""}`;
    }catch(err){ $("#archiveReaderResult",body).textContent=err.message||"อ่านไฟล์ไม่สำเร็จ"; }
  };
}
function purgeOldAttendanceDialog(){
  if(!attendanceArchiveSession?.verified){ toast("ต้องดาวน์โหลดและตรวจไฟล์ Archive ก่อน","bad"); return; }
  const body=el(`<div><div class="notice" style="border-color:#fecaca;background:#fff7f7;color:#991b1b"><b>ล้างเวลาเข้าออกที่เกิน 6 เดือน</b><br>Archive ได้รับการตรวจแล้ว ${fmtInt(attendanceArchiveSession.recordCount)} รายการ · ระบบจะลบเฉพาะรายการก่อน ${fmtDateTime(attendanceArchiveSession.cutoff)}</div></div>`);
  body.append(field("รหัสผ่าน Owner",`<input id="purgeAttendancePassword" type="password" autocomplete="current-password">`));
  body.append(field("ข้อความยืนยัน",`<input id="purgeAttendancePhrase" type="text" placeholder="พิมพ์ PURGE 6 MONTHS">`));
  const cancel=el(`<button class="btn sub">ยกเลิก</button>`); cancel.onclick=closeModal;
  const purge=el(`<button class="btn danger">ล้างเวลาเก่า</button>`);
  purge.onclick=()=>withBtn(purge,async()=>{
    try{
      const r=await api("admin_purge_attendance_before_cutoff",{archiveId:attendanceArchiveSession.archiveId,password:$("#purgeAttendancePassword",body).value,confirmation:$("#purgeAttendancePhrase",body).value});
      attendanceArchiveSession=null; clearApiReadCache(); closeModal(); const b=$("#attendanceArchiveStatus"); if(b)b.textContent=r.message||"ล้างเวลาเก่าแล้ว"; const pb=$("#purgeOldAttendance"); if(pb)pb.disabled=true; toast(r.message||"ล้างเวลาเก่าแล้ว","good");
    }catch(err){ toast(err.message||"ล้างเวลาเก่าไม่สำเร็จ","bad"); }
  });
  openModal("ยืนยันล้างเวลาเกิน 6 เดือน",body,[cancel,purge]);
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
    owner:{label:"ลงเวลาแทน", fn:()=>adminAttendanceDialog()},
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
  setTimeout(()=>document.addEventListener("click", closeRowMenu, {once:true}),0);
}
function closeRowMenu(){ const m=$(".ctxmenu"); if(m) m.remove(); }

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
// confirms the totals, locks and issues every document, then "โอนครบแล้ว".
// Nothing is filled in or approved without a click, and the server still
// re-checks every total at the lock (review token per person).
const PR_GROUP={daily:"รายวัน",outsource:"Outsource",monthly:"รายเดือน",all:"พนักงาน"};
const prAdd=(iso,n)=>new Date(Date.parse(iso+"T00:00:00Z")+n*864e5).toISOString().slice(0,10);
const prDay=iso=>["อา.","จ.","อ.","พ.","พฤ.","ศ.","ส."][new Date(iso+"T00:00:00Z").getUTCDay()]+" "+fmtDate(iso);
const prArg=g=>g==="all"?{}:{payGroup:g};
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
const prHasData=pv=>(pv.lines||[]).some(l=>Number(l.workDays||0)>0||Number(l.paidLeaveDays||0)>0||Number(l.regularMinutes||0)>0)||(pv.incompleteDays||[]).length>0;
// Owner-only settings are not readable by managers and finance; the payroll
// policy call returns the shift and pay-day fields every payroll role may see.
async function prSettings(){
  if(state.role==="owner") return (await api("admin_get_settings")).settings||{};
  const p=(await api("admin_get_ot_policy")).policy||{};
  if(!p.shift_end) throw Error("หน้านี้ใช้ได้เฉพาะเจ้าของระบบ จนกว่าจะอัปเดตเซิร์ฟเวอร์ · ใช้หน้าจ่ายเงินเดือนไปก่อน");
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
  const all=await Promise.all(groups.map(async group=>{
    const cover=runs.filter(p=>group==="all"||(p.payGroup||"all")==="all"||p.payGroup===group);
    const own=runs.filter(p=>group==="all"||p.payGroup===group||(group==="monthly"&&(p.payGroup||"all")==="all"));
    const unpaid=own.filter(p=>String(p.status)==="locked"&&p.paymentStatus!=="paid");
    const periods=prPeriods(group,set,today), first=cover.map(p=>p.startDate).sort()[0];
    const paydayOf=p=>periods.find(x=>x.start===p.startDate&&x.end===p.endDate)?.payday||"";
    const back=prMonthly(set,group)?2:4;
    const ended=periods.filter(p=>p.end<today);
    const open=(first?ended.filter(p=>p.end>=first):ended.slice(-back))
      .filter(p=>!cover.some(c=>c.startDate<=p.start&&c.endDate>=p.end));
    const load=async(p,state)=>{ const pv=await api("admin_preview_payroll",{startDate:p.start,endDate:p.end,...prArg(group)},30000);
      return {...p,group,state,pv,overlap:cover.find(c=>c.startDate<=p.end&&c.endDate>=p.start)?.payrollId||""}; };
    const waiting=(await Promise.all(open.map(p=>load(p,"check")))).filter(r=>prHasData(r.pv));
    const issued=unpaid.map(p=>({start:p.startDate,end:p.endDate,payday:paydayOf(p),group,state:"issued",run:p}));
    const list=[...waiting,...issued].sort((a,b)=>a.start.localeCompare(b.start));
    if(list.length) return list;
    const next=periods.find(p=>p.end>=today&&!cover.some(c=>c.startDate<=p.start&&c.endDate>=p.end));
    if(!next) return [];
    const r=await load(next,"early");
    return (r.pv.lines||[]).length||(r.pv.incompleteDays||[]).length?[r]:[];
  }));
  return all.flat();
}
function prDue(r,today=todayISO()){
  if(r.state==="issued") return {text:"ออก"+prDoc(r)+"แล้ว · รอโอน",cls:"pr-wait"};
  if(!r.payday) return {text:"",cls:""};
  const n=Math.round((Date.parse(r.payday)-Date.parse(today))/864e5);
  if(n<0) return {text:"เลยกำหนด "+fmtInt(-n)+" วัน · จ่าย "+fmtDate(r.payday),cls:"pr-late"};
  if(n===0) return {text:"จ่ายวันนี้",cls:"pr-late"};
  return {text:"อีก "+fmtInt(n)+" วัน · จ่าย "+fmtDate(r.payday),cls:""};
}
const prDoc=r=>r.group==="outsource"?"บิล":"สลิป";
// "ไม่ให้ OT" / "ไม่ได้มาทำงาน" are answers, not records: remembered on this
// device so the same day is not asked again. Pay does not depend on them.
const PR_ACK_KEY="ppp_round_ack";
function prAcks(){ try{ return JSON.parse(LS.getItem(PR_ACK_KEY)||"{}")||{}; }catch(_){ return {}; } }
function prAck(key,text){ const a=prAcks(); if(text) a[key]=text; else delete a[key]; const e=Object.entries(a).slice(-400); try{ LS.setItem(PR_ACK_KEY,JSON.stringify(Object.fromEntries(e))); }catch(_){} }
async function prDetail(r){
  const range={startDate:r.start,endDate:r.end};
  if(r.state==="issued"){ r.data=await api("admin_get_payroll",{payrollId:r.run.payrollId}); return r; }
  const ops=state.role!=="finance";
  const [pv,at,tr,lv,hl,rl,set]=await Promise.all([api("admin_preview_payroll",{...range,...prArg(r.group)},30000),api("admin_attendance_days",range),ops?api("admin_list_time_requests"):{},
    ops?api("admin_list_leave_requests").catch(()=>null):null,api("admin_list_holidays").catch(()=>null),api("admin_list_pay_rules"),prSettings()]);
  r.pv=pv; [...(pv.incompleteDays||[]),...(pv.lines||[])].forEach(x=>{ if(x.name) _prNames[x.employeeId]=x.name; });
  const mode=set.ot_rounding||"hour", shiftEnd=set.shift_end||"17:00", shiftIn=set.shift_start||"09:00", today=todayISO(), acks=prAcks();
  const lines=pv.lines||[], ids=new Set([...lines,...(pv.incompleteDays||[])].map(x=>x.employeeId));
  const rules=Object.fromEntries((rl.rules||[]).map(x=>[x.employeeId,x])), byEmp={};
  (at.days||[]).forEach(d=>{ if(ids.has(d.employeeId)) (byEmp[d.employeeId]=byEmp[d.employeeId]||[]).push(d); });
  const dayOf=(id,date)=>(byEmp[id]||[]).find(d=>d.date===date);
  const items=[], add=x=>items.push({...x,ack:x.key?acks[x.key]||"":""});
  if(r.overlap) add({kind:"block",text:"ช่วงวันที่ทับกับงวด "+r.overlap+" ที่ล็อกแล้ว",hint:"ตรวจในหน้าจ่ายเงินเดือน"});
  (pv.basisChanges||[]).forEach(c=>add({kind:"block",id:c.employeeId,text:"เปลี่ยนประเภทค่าจ้างกลางงวด วันที่ "+fmtDate(c.date),hint:"ต้องแยกงวดในหน้าจ่ายเงินเดือน"}));
  (pv.reviewIssues||[]).forEach(x=>add({kind:"block",id:x.employeeId,text:String(x.message||x)}));
  (pv.incompleteDays||[]).filter(d=>d.payrollTreatment!=="included"&&!(d.date===today&&d.issue==="no_checkout")).forEach(d=>{
    const day=dayOf(d.employeeId,d.date)||d;
    add({kind:"time",id:d.employeeId,date:d.date,curIn:day.checkIn||"",curOut:day.checkOut||"",sugIn:day.checkIn||shiftIn,sugOut:day.checkIn&&day.checkOut?day.checkOut:day.checkOut||shiftEnd,
      text:(!day.checkIn?"ไม่มีเวลาเข้า · ออก "+day.checkOut:!day.checkOut?"ไม่มีเวลาออก · เข้า "+day.checkIn:"เวลาออกไม่หลังเวลาเข้า · "+day.checkIn+"–"+day.checkOut)});
  });
  const reqs=reviewRequests((tr.requests||[]).filter(x=>ids.has(x.employeeId)&&x.workDate>=r.start&&x.workDate<=r.end));
  (tr.requests||[]).filter(x=>x.requestType==="overtime"&&x.status==="pending"&&ids.has(x.employeeId)&&x.workDate>=r.start&&x.workDate<=r.end).forEach(q=>{
    const d=dayOf(q.employeeId,q.workDate), real=d?.checkOut?otRoundMin(pmHM(d.checkOut)-pmHM(shiftEnd),mode):0, asked=Number(q.requestedMinutes||0);
    // Days off and early starts have no "after shift" time to compare with.
    const plain=d?.checkIn&&d?.checkOut&&pmHM(d.checkIn)<pmHM(shiftEnd)&&String(set.workdays||"").split(",").map(x=>x.trim()).includes(String(new Date(q.workDate+"T00:00:00Z").getUTCDay()));
    const give=plain?Math.min(otRoundMin(asked,mode),real):otRoundMin(asked,mode);
    add({kind:"ot",id:q.employeeId,date:q.workDate,req:q,asked,give,text:"ขอ OT "+fmtHours(asked)+(d?.checkOut?" · ออกจริง "+d.checkOut:" · ยังไม่มีเวลาออก")+(q.reason?" · "+q.reason:"")});
  });
  const leave=lv?pmLeaveDates(lv.requests||[],r.start,r.end):null;
  lines.forEach(l=>{
    const id=l.employeeId, ds=byEmp[id]||[];
    ds.forEach(d=>{
      const rv=reviewOvertime(d,set,reqs.get(id+"|"+d.date));
      if(ops&&rv.check&&!reqs.get(id+"|"+d.date)){ const give=otRoundMin(pmHM(d.checkOut)-pmHM(shiftEnd),mode);
        if(give>0) add({kind:"over",id,date:d.date,give,key:["over",id,d.date,d.checkOut].join("|"),text:"อยู่เกินกะ "+fmtHours(pmHM(d.checkOut)-pmHM(shiftEnd))+" ไม่ได้ขอ OT · ออก "+d.checkOut}); }
      if(d.status==="anomaly"&&d.checkIn<d.checkOut) add({kind:"ack",id,date:d.date,yes:"ถูกต้อง",key:["short",id,d.date,d.checkIn,d.checkOut].join("|"),text:"ทำงานแค่ "+fmtInt(d.workedMinutes)+" นาที · "+d.checkIn+"–"+d.checkOut});
    });
    if(leave&&hl&&!isOutsourceEmp(id)){
      const miss=reviewCalendarGaps(id,{start:r.start,end:r.end},ds,rules[id],set,hl.holidays||[],leave,today).filter(g=>g.status==="missing");
      if(miss.length) add({kind:"ack",id,yes:"ไม่ได้มาทำงาน",key:["gap",id,miss.map(g=>g.date).join(",")].join("|"),text:"ไม่มีบันทึกเวลา "+fmtInt(miss.length)+" วัน · "+miss.slice(0,4).map(g=>prDay(g.date)).join(", ")+(miss.length>4?" …":"")+(Number(l.absentDays||0)>0?" · หักขาดงานแล้ว "+fmtInt(l.absentDays)+" วัน":"")});
    }
    if(Number(l.netPay||0)<=0&&r.state==="check") add({kind:"ack",id,yes:"ถูกต้อง",key:["zero",id,r.start,r.end].join("|"),text:"ยอดโอน ฿0"});
  });
  if(!ops) add({kind:"ack",yes:"ยืนยันแล้ว",key:["fin",r.group,r.start,r.end].join("|"),text:"บัญชีฝ่ายการเงินเห็นวันลา วันขาด และเวลาเกินกะที่ไม่ได้ขอ OT ไม่ได้ · ยืนยันกับผู้จัดการก่อน"});
  else if(!leave||!hl) add({kind:"block",text:"โหลดวันลาหรือวันหยุดไม่สำเร็จ",hint:"กดรีเฟรชแล้วลองใหม่"});
  r.items=items; return r;
}
const prOpen=r=>(r.items||[]).filter(x=>!x.ack);
function prNote(l){
  const n=[Number(l.workDays||0)?fmtInt(l.workDays)+" วัน":"ไม่มีวันทำงาน"];
  if(Number(l.otMinutes||0)) n.push("OT "+fmtHours(l.otMinutes));
  if(Number(l.attendanceBonus||0)) n.push("เบี้ยขยัน "+fmtBaht(l.attendanceBonus));
  if(Number(l.paidLeaveDays||0)) n.push("ลาได้ค่าจ้าง "+fmtInt(l.paidLeaveDays)+" วัน");
  if(Number(l.absentDays||0)) n.push("ขาด "+fmtInt(l.absentDays)+" วัน");
  if(Number(l.lateAbsenceDeduction||0)) n.push("สาย "+fmtInt(l.lateMinutes)+" นาที หัก "+fmtBaht(l.lateAbsenceDeduction));
  if(Number(l.sso||0)) n.push("ประกันสังคม "+fmtBaht(l.sso));
  if(Number(l.wht||0)) n.push("หัก ณ ที่จ่าย "+fmtBaht(l.wht));
  if(Number(l.advanceDeduction||0)) n.push("หักเงินเบิก "+fmtBaht(l.advanceDeduction));
  else if(l.advanceSkipped) n.push("งวดนี้ไม่หักเงินเบิก");
  else if(Number(l.advanceDue||0)) n.push("ค่าจ้างไม่พอหักเงินเบิก · เลื่อนไปงวดหน้า");
  if(Number(l.otherDeduction||0)) n.push("หักอื่นๆ "+fmtBaht(l.otherDeduction));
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
    _prRounds=list; prRemember(list);
    if(!list.some(r=>prKey(r)===_prSel)) _prSel=list.length?prKey([...list].sort((a,b)=>Number(a.state==="early")-Number(b.state==="early")||String(a.payday||a.end).localeCompare(String(b.payday||b.end)))[0]):"";
    node.innerHTML=groupTabsHtml("rounds")+'<div class="pr-cards" role="group" aria-label="เลือกรอบจ่าย"></div><div class="pr-view" aria-live="polite"></div>';
    if(!list.length){ node.querySelector(".pr-view").innerHTML='<div class="empty">ยังไม่มีเวลาทำงานให้คิดเงิน · เมื่อพนักงานลงเวลาแล้ว รอบจ่ายจะขึ้นที่นี่</div>'; return; }
    await prShow(v);
  }catch(err){ if(v===_prVersion) node.innerHTML='<div class="notice amber">'+esc(err.message||"โหลดรอบจ่ายไม่สำเร็จ")+'</div>'; }
}
function prCards(){
  const box=$("#page-rounds .pr-cards"); if(!box) return;
  box.innerHTML=_prRounds.map(r=>{ const k=prKey(r), due=prDue(r), net=r.data?r.data.lines.reduce((t,l)=>t+Number(l.netPay||0),0):r.pv?r.pv.totalNet:null;
    return `<button type="button" class="pr-card" data-pr="${esc(k)}" aria-pressed="${k===_prSel}"><b>${esc(PR_GROUP[r.group])}</b><span>${fmtDate(r.start)} – ${fmtDate(r.end)}</span><span class="pr-due ${due.cls}">${esc(due.text)}</span><strong>${net==null?"":(r.state==="early"?"ถึงวันนี้ ":"")+fmtBaht(net)}</strong></button>`; }).join("");
  box.querySelectorAll("[data-pr]").forEach(b=>b.onclick=()=>{ _prSel=b.dataset.pr; prCards(); void prShow(++_prVersion); });
}
async function prShow(v=_prVersion){
  const r=_prRounds.find(x=>prKey(x)===_prSel), view=$("#page-rounds .pr-view"); if(!r||!view) return;
  prCards(); if(!r.items&&!r.data) view.innerHTML='<div class="loading"><span class="spin"></span> กำลังตรวจเวลาและยอด…</div>';
  try{ await prDetail(r); }catch(err){ if(v===_prVersion&&view.isConnected) view.innerHTML='<div class="notice amber">'+esc(err.message||"โหลดไม่สำเร็จ")+'</div>'; return; }
  if(v!==_prVersion||!view.isConnected) return;
  prCards(); r.state==="issued"?prDrawIssued(r,view):prDrawCheck(r,view);
}
// Reload one round after a change; the rest of the page stays as it is.
async function prReload(){ clearApiReadCache(); _prDash=null; await prShow(++_prVersion); }
function prGoTimesheet(r,id){ reviewPayrollRange(r.start,r.end,"rounds"); ownerState.emp=id; ownerState.pmSel=id; go("owner"); }
function prGoPayroll(r){
  if(r.group!=="all"){ _payGroup=r.group; try{ sessionStorage.setItem("ppp_pay_group",_payGroup); }catch(_){} }
  if(payWeekly()){ for(let o=0;o<=12;o++) if(weeklyPayRange(o).start===r.start) _payWeekOffset=o; _payWeekPicked=true; }
  syncPayrollPeriod({start:r.start,end:r.end,label:""},payWeekly()?"week":""); go("payroll");
}
function prDrawCheck(r,view){
  const open=prOpen(r), done=(r.items||[]).filter(x=>x.ack), log=_prLog[prKey(r)]||[], lines=r.pv.lines||[], doc=prDoc(r);
  const canTime=["owner","manager"].includes(state.role), sheet=canTime&&allowedPages().includes("owner");
  const who=x=>x.id?"<b>"+esc(prName(x.id))+"</b>":"<b>ทั้งรอบ</b>", when=x=>x.date?prDay(x.date)+" · ":"";
  const acts=(x,i)=>{
    const open2=x.id&&sheet?`<button type="button" class="btn sub" data-pr-sheet="${i}">เปิด Timesheet</button>`:"";
    if(x.kind==="block") return (x.hint?`<span class="sub">${esc(x.hint)}</span>`:"")+open2;
    if(x.kind==="ack") return open2+`<button type="button" class="btn" data-pr-ack="${i}">${esc(x.yes)}</button>`;
    if(!canTime) return '<span class="sub">ให้เจ้าของหรือผู้จัดการแก้</span>';
    const t=(f,cur,sug,label)=>cur&&!(x.curIn&&x.curOut)?"":`<label>${label} <input type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time24="1" data-pr-t="${f}" value="${esc(sug)}"></label>`;
    if(x.kind==="time") return t("in",x.curIn,x.sugIn,"เวลาเข้า")+t("out",x.curOut,x.sugOut,"เวลาออก")+`<button type="button" class="btn" data-pr-time="${i}">ใช้เวลานี้</button>`;
    if(x.kind==="ot") return `<button type="button" class="btn sub" data-pr-ot="${i}" data-give="0">ไม่อนุมัติ</button>`+(x.give>0?`<button type="button" class="btn" data-pr-ot="${i}" data-give="1">อนุมัติ ${fmtHours(x.give)}</button>`:"");
    return `<button type="button" class="btn sub" data-pr-ack="${i}">ไม่ให้ OT</button><button type="button" class="btn" data-pr-over="${i}">ให้ OT ${fmtHours(x.give)}</button>`;
  };
  const early=r.state==="early", closeFrom=prAdd(r.end,1);
  const net=lines.reduce((t,l)=>t+Number(l.netPay||0),0);
  view.innerHTML=`<section class="panel pr-panel"><div class="head"><h2>${open.length?"ต้องตัดสินใจ "+fmtInt(open.length)+" เรื่อง":"ไม่มีเรื่องค้าง"}</h2><div class="spacer"></div><button type="button" class="btn sub sm" data-pr-full>ดูแบบละเอียด</button></div>
      ${open.length?open.map((x,i)=>`<div class="pr-item" data-i="${i}"><div>${who(x)}<p>${when(x)}${esc(x.text)}</p></div><div class="pr-acts">${acts(x,i)}</div></div>`).join(""):'<p class="pr-clear">'+(early?"เวลาเข้า–ออกถึงวันนี้ครบ และไม่มี OT ค้าง":"ตรวจยอดแต่ละคนด้านล่าง แล้วยืนยันได้เลย")+'</p>'}
      ${done.length||log.length?`<details class="pr-done"><summary>ตัดสินใจแล้ว ${fmtInt(done.length+log.length)} เรื่อง</summary>${log.map(t=>`<div class="pr-item"><p>${esc(t)}</p></div>`).join("")}${done.map((x,i)=>`<div class="pr-item"><div>${who(x)}<p>${when(x)}${esc(x.text)} · <b>${esc(x.ack)}</b></p></div><div class="pr-acts"><button type="button" class="btn sub sm" data-pr-undo="${i}">เปลี่ยน</button></div></div>`).join("")}</details>`:""}</section>
    <section class="panel pr-panel"><div class="head"><h2>ยอดแต่ละคน</h2><span class="sub">${fmtInt(lines.length)} คน</span></div>${prTable(lines,canTime||state.role==="finance")}</section>
    <div class="pr-bar"><div><span>${early?"ยอดถึงวันนี้":"ยอดโอน"} ${fmtInt(lines.length)} คน</span><strong>${fmtBaht(net)}</strong></div>
      ${early?`<button type="button" class="btn" disabled>ปิดรอบได้ตั้งแต่ ${fmtDate(closeFrom)}</button>`:`<button type="button" class="btn" data-pr-close ${open.length||!lines.length?"disabled":""}>${open.length?"เหลืออีก "+fmtInt(open.length)+" เรื่อง":"ยืนยันยอดและออก"+doc+" "+fmtInt(lines.length)+" ใบ"}</button>`}</div>`;
  const on=(sel,fn)=>view.querySelectorAll(sel).forEach(b=>b.onclick=()=>fn(b));
  const say=(x,t)=>{ (_prLog[prKey(r)]=_prLog[prKey(r)]||[]).push(prName(x.id)+" · "+prDay(x.date)+" · "+t); };
  // One write per item: lock that row only, then refresh this round.
  const act=(b,fn)=>withBtn(b,async()=>{ const row=b.closest(".pr-item"); row.querySelectorAll("button,input").forEach(e=>e.disabled=true);
    try{ await fn(row); await prReload(); }catch(err){ toast(err.message||"บันทึกไม่สำเร็จ","bad"); row.querySelectorAll("button,input").forEach(e=>e.disabled=false); clearApiReadCache(); } });
  on("[data-pr-full]",()=>prGoPayroll(r));
  on("[data-pr-sheet]",b=>prGoTimesheet(r,open[b.dataset.prSheet].id));
  on("[data-pr-ack]",b=>{ const x=open[b.dataset.prAck]; prAck(x.key,x.kind==="over"?"ไม่ให้ OT":x.yes); x.ack=x.kind==="over"?"ไม่ให้ OT":x.yes; prDrawCheck(r,view); });
  on("[data-pr-undo]",b=>{ const x=done[b.dataset.prUndo]; prAck(x.key,""); x.ack=""; prDrawCheck(r,view); });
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
  const approve=(requestId,decision,note)=>api("admin_review_time_request",{requestId,decision,reviewer:state.reviewer||"Admin",reviewerNote:note});
  on("[data-pr-ot]",b=>act(b,async()=>{ const x=open[b.dataset.prOt];
    if(b.dataset.give==="0"){ await approve(x.req.requestId,"rejected","ไม่อนุมัติจากหน้ารอบจ่าย"); return say(x,"ไม่อนุมัติ OT"); }
    if(x.give!==x.asked) await api("admin_update_time_request",{requestId:x.req.requestId,workDate:x.date,minutes:x.give,reason:x.req.reason||"OT"});
    await approve(x.req.requestId,"approved","อนุมัติจากหน้ารอบจ่าย"); say(x,"อนุมัติ OT "+fmtHours(x.give)); }));
  on("[data-pr-over]",b=>act(b,async()=>{ const x=open[b.dataset.prOver];
    await api("admin_add_overtime",{employeeId:x.id,workDate:x.date,requestedMinutes:x.give,reason:"เกินกะ · ให้จากหน้ารอบจ่าย",reviewer:state.reviewer||"Admin"});
    const q=(await pendingOtFor(x.id,x.date,x.date))[0]; if(q) await approve(q.requestId,"approved","อนุมัติจากหน้ารอบจ่าย"); say(x,"ให้ OT "+fmtHours(x.give)); }));
  on("[data-pr-skip]",b=>withBtn(b,async()=>{ try{ const skip=b.dataset.skip==="1";
    await api("admin_set_advance_skip",{startDate:r.start,endDate:r.end,employeeId:b.dataset.prSkip,skip,reason:skip?"เลื่อนหักจากหน้ารอบจ่าย":""}); await prReload(); }catch(err){ toast(err.message,"bad"); } }));
  on("[data-pr-close]",b=>prClose(r,b));
}
function prTable(lines,adv){
  return `<div class="table-wrap"><table class="pr-table"><thead><tr><th>ชื่อ</th><th>เวลาและรายการหัก</th><th class="num">ยอดโอน</th></tr></thead><tbody>${lines.map(l=>`<tr data-id="${esc(l.employeeId)}"><td><b>${esc(prName(l.employeeId))}</b><span class="sub">${esc(l.employeeId)}</span></td><td>${esc(prNote(l))}${adv&&(Number(l.advanceDeduction||0)>0||l.advanceSkipped)?` <button type="button" class="btn sub sm" data-pr-skip="${esc(l.employeeId)}" data-skip="${l.advanceSkipped?0:1}">${l.advanceSkipped?"หักงวดนี้":"เลื่อนหัก"}</button>`:""}</td><td class="num"><b>${fmtBaht(l.netPay||0)}</b></td></tr>`).join("")}</tbody></table></div>`;
}
// The print window opens on the click itself. If the browser blocks it we stop
// here, before anything is locked.
function openIssueWindow(){
  const w=window.open("","_blank");
  if(!w){ toast("เบราว์เซอร์บล็อกหน้าต่างพิมพ์ · อนุญาต popup ของเว็บนี้แล้วกดอีกครั้ง (ยังไม่ได้ล็อกงวด)","bad"); return null; }
  try{ w.document.write('<p style="font:16px sans-serif;padding:24px">กำลังล็อกยอดและออกเอกสาร…</p>'); }catch(_){}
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
    }catch(err){ try{ win.close(); }catch(_){} toast((payrollId?"ล็อกงวดแล้ว แต่ออกเอกสารไม่ครบ · ":"ยังไม่ได้ล็อกงวด · ")+(err.message||""),"bad"); }
  });
  _prClosing=false; clearApiReadCache(); _prDash=null; if(state.page==="rounds") await renderRounds();
}
function prDrawIssued(r,view){
  const d=r.data, doc=prDoc(r), lines=d.lines||[], got=new Set((d.payslipIssues||[]).map(x=>x.employeeId)), left=lines.filter(l=>!got.has(l.employeeId));
  const net=lines.reduce((t,l)=>t+Number(l.netPay||0),0);
  view.innerHTML=`<section class="panel pr-panel"><div class="head"><h2>${left.length?"ยังไม่ได้ออก"+doc+" "+fmtInt(left.length)+" ใบ":"ออก"+doc+"ครบ "+fmtInt(lines.length)+" ใบ · โอนตามรายการนี้"}</h2><div class="spacer"></div><button type="button" class="btn ${left.length?"":"sub"} sm" data-pr-print>${left.length?"ออก"+doc+"ที่เหลือ":"พิมพ์"+doc+"ทุกคนอีกครั้ง"}</button></div>${prTable(lines,false)}</section>
    <div class="pr-bar"><div><span>ยอดโอน ${fmtInt(lines.length)} คน</span><strong>${fmtBaht(net)}</strong></div><div class="pr-acts">${state.role==="owner"?'<button type="button" class="btn sub" data-pr-unlock>แก้ยอดรอบนี้</button>':""}<button type="button" class="btn" data-pr-paid ${left.length?"disabled":""}>โอนครบแล้ว</button></div></div>`;
  const again=()=>{ clearApiReadCache(); _prDash=null; if(state.page==="rounds") void renderRounds(); };
  view.querySelector("[data-pr-print]").onclick=e=>{ const win=window.open("","_blank"); if(!win) return toast("เบราว์เซอร์บล็อกหน้าต่างพิมพ์ · อนุญาต popup แล้วลองใหม่","bad"); void withBtn(e.currentTarget,async()=>{ try{ await issueAllPayslips(left.length?{...d,lines:left}:d,win); }catch(err){ toast(err.message,"bad"); } again(); }); };
  const un=view.querySelector("[data-pr-unlock]"); if(un) un.onclick=()=>unlockPayrollDialog(d.payrollId,again);
  view.querySelector("[data-pr-paid]").onclick=()=>markPayrollPaidDialog(d,{reference:"โอนครบ "+fmtDate(todayISO()),onDone:again,summary:fmtInt(lines.length)+" คน รวม "+fmtBaht(net)});
}
// Dashboard line: every round waiting, whichever group it belongs to. Rounds
// are recalculated at most every 5 minutes; the dashboard itself polls faster.
let _prDash=null, _prDashBusy=null;
function prRemember(list){ _prDash={at:Date.now(),token:state.token,rounds:list.map(r=>({group:r.group,start:r.start,end:r.end,payday:r.payday,state:r.state}))}; }
function prDashHtml(){
  if(!_prDash||_prDash.token!==state.token) return "";
  const today=todayISO(), soon=_prDash.rounds.filter(r=>r.state!=="early"||(r.payday&&prAdd(today,3)>=r.payday)); if(!soon.length) return "";
  const late=soon.some(r=>r.state!=="early");
  return `<div class="pa-ico">${lineIcon("clock")}</div><div class="pa-body"><b>${late?"รอบจ่ายที่ยังไม่เสร็จ "+fmtInt(soon.filter(r=>r.state!=="early").length)+" รอบ":"ใกล้ถึงวันจ่าย"}</b>${soon.slice(0,4).map(r=>`<button type="button" class="pa-round" data-pr-open="${esc(prKey(r))}">${esc(PR_GROUP[r.group])} ${fmtDate(r.start)} – ${fmtDate(r.end)} · ${esc(prDue(r,today).text)} ›</button>`).join("")}${soon.length>4?`<span>และอีก ${fmtInt(soon.length-4)} รอบ</span>`:""}</div><div class="pa-actions"><button class="btn sm" data-nav="rounds">เปิดรอบจ่าย</button></div>`;
}
function prDashFill(){
  const paint=()=>{ const box=$("#dashRounds"); if(!box) return; const html=prDashHtml(); if(box.dataset.html===html) return; box.dataset.html=html; box.innerHTML=html; box.hidden=!html; box.querySelectorAll("[data-nav]").forEach(b=>b.onclick=()=>go(b.dataset.nav)); box.querySelectorAll("[data-pr-open]").forEach(b=>b.onclick=()=>{ _prSel=b.dataset.prOpen; go("rounds"); }); };
  paint(); if(_prDashBusy||(_prDash&&_prDash.token===state.token&&Date.now()-_prDash.at<300000)) return;
  _prDashBusy=payRoundList().then(l=>{ prRemember(l); paint(); }).catch(()=>{}).finally(()=>{ _prDashBusy=null; });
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
const acGroups={monthly:"รายเดือน",daily:"รายวัน",outsource:"Outsource"};
function acGroup(id,rule,end){
  if(isOutsourceEmp(id))return "outsource";
  const v=(rule?.history||[]).filter(x=>!x.effectiveFrom||x.effectiveFrom<=end).sort((a,b)=>String(b.effectiveFrom||"").localeCompare(String(a.effectiveFrom||"")))[0];
  return ["daily","hourly"].includes(v?.payBasis||rule?.payBasis)?"daily":"monthly";
}
async function acChoose(period,selected){
  const body=el('<div class="ac-review">กำลังโหลดรายชื่อ…</div>');
  const cancel=el('<button class="btn sub">กลับ</button>');
  cancel.onclick=closeModal; cancel.textContent="ปิด";
  const run=el('<button class="btn ok" disabled>ตรวจคนที่เลือก</button>');
  openModal("เลือกพนักงาน · "+fmtDate(period.start)+" – "+fmtDate(period.end),body,[cancel,run]);
  try{
    const [data,rules,people]=await Promise.all([api("admin_preview_payroll",{startDate:period.start,endDate:period.end}),api("admin_list_pay_rules"),loadEmployees()]);
    if(!body.isConnected)return;
    const ids=new Set([...(data.lines||[]),...(data.incompleteDays||[])].map(l=>l.employeeId));
    for(const e of people)if(e.status==="active"&&!payWindow(rules.rules?.find(r=>r.employeeId===e.id),e)(period.end))ids.add(e.id);
    const group=id=>acGroup(id,rules.rules?.find(r=>r.employeeId===id),period.end);
    const chosen=new Set(selected||[...(lastPreview.lines||[]),...(lastPreview.incompleteDays||[])].map(l=>l.employeeId));
    body.innerHTML=`<p>เลือกได้หลายกลุ่มในช่วงวันที่เดียวกัน · การออกเอกสารแยกตามงวดจ่าย</p>
      <div class="ac-pick"><button class="btn sub sm" data-set="all">เลือกทั้งหมด</button>
      ${Object.entries(acGroups).map(([g,name])=>`<button class="btn sub sm" data-set="${g}">${name} · ${[...ids].filter(id=>group(id)===g).length}</button>`).join("")}
      <button class="btn sub sm" data-set="none">ล้างที่เลือก</button></div>
      <input type="search" placeholder="ค้นหาชื่อหรือรหัส" aria-label="ค้นหาคนในงวด">
      <div class="ac-people">${[...ids].sort().map(id=>`<label><input type="checkbox" value="${esc(id)}" ${chosen.has(id)?"checked":""}><span>${esc(empName(id))} · ${esc(id)}</span><b>${acGroups[group(id)]}</b></label>`).join("")}</div>
      <small>ค้นหาเพื่อดูรายชื่อเท่านั้น คนที่เลือกไว้ยังคงอยู่</small>`;
    const checks=[...body.querySelectorAll('input[type=checkbox]')];
    const update=()=>{
      const n=checks.filter(b=>b.checked).length;
      run.disabled=!n;run.textContent="ตรวจคนที่เลือก ("+n+")";
      body.querySelectorAll("[data-set]").forEach(b=>{
        const matching=checks.filter(x=>b.dataset.set==="all"||group(x.value)===b.dataset.set);
        if(b.dataset.set==="none")return;
        b.disabled=!matching.length;b.setAttribute("aria-pressed",String(matching.length>0&&matching.every(x=>x.checked)));
      });
    };
    body.querySelectorAll("[data-set]").forEach(b=>b.onclick=()=>{
      const g=b.dataset.set;
      checks.forEach(x=>{if(g==="all"||g==="none"||group(x.value)===g)x.checked=g==="all"||g!=="none"&&b.getAttribute("aria-pressed")!=="true";});update();
    });
    body.querySelector("input[type=search]").oninput=e=>checks.forEach(x=>x.parentElement.hidden=!x.parentElement.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase()));
    body.onchange=update;update();
    run.onclick=()=>autoCheckRunDialog(checks.filter(b=>b.checked).map(b=>b.value));
  }catch(e){body.textContent=e.message;}
}
async function autoCheckRunDialog(selected=null){
  let pv=lastPreview, period=pv?.period||(pv?{start:pv.startDate,end:pv.endDate}:null);
  if(!pv||!period?.start) return toast("กดคำนวณงวดก่อน","bad");
  const locked=!!(pv.payrollId&&pv.status&&pv.status!=="draft");
  if(locked&&!selected)return acChoose(period,[]);
  const body=el('<div class="ac-review"><div class="empty">กำลังตรวจข้อมูลในงวด…</div></div>');
  const close=el('<button class="btn sub">ปิด</button>'); close.onclick=closeModal;
  openModal("ตรวจทั้งงวด · "+fmtDate(period.start)+" – "+fmtDate(period.end),body,[close]);
  try{
    clearApiReadCache();
    if(selected)pv=await api("admin_preview_payroll",{startDate:period.start,endDate:period.end});
    const [lv,hl,tr,se,rules,plist]=await Promise.all([api("admin_list_leave_requests"),api("admin_list_holidays"),api("admin_list_time_requests",{startDate:period.start,endDate:period.end}),api("admin_get_settings"),api("admin_list_pay_rules").catch(()=>({rules:[]})),api("admin_list_payrolls").catch(()=>({periods:[]}))]);
    const grp=payGroupsOn()?_payGroup:"all";
    const prior=(plist.periods||[]).filter(p=>["locked","paid"].includes(String(p.status))&&String(p.endDate||"")<period.start&&(grp==="all"||(p.payGroup||"all")===grp)).sort((a,b)=>String(b.endDate).localeCompare(String(a.endDate)))[0];
    // Only compare like with like: same number of days, or both whole months.
    const dayN=(a,b)=>Math.round((new Date(b+'T00:00:00')-new Date(a+'T00:00:00'))/864e5)+1;
    const eom=d=>{ const [y,m]=d.split('-').map(Number); return d.slice(0,8)+String(new Date(y,m,0).getDate()).padStart(2,'0'); }; const wholeMonth=(a,b)=>a.slice(8)==='01'&&b===eom(a);
    const comparable=!selected&&prior&&(dayN(period.start,period.end)===dayN(prior.startDate,prior.endDate)||(wholeMonth(period.start,period.end)&&wholeMonth(prior.startDate,prior.endDate)));
    const prev=comparable?await api("admin_get_payroll",{payrollId:prior.payrollId}).catch(()=>null):null;
    const prevBy={}; (prev?.lines||[]).forEach(l=>prevBy[l.employeeId]=l);
    const set=se.settings||{}, mode=set.ot_rounding||"hour", shiftEnd=set.shift_end||"17:00";
    const ruleBy={}; (rules.rules||[]).forEach(r=>ruleBy[r.employeeId]=r);
    const reqs=(tr.requests||[]).filter(r=>r.requestType==="overtime");
    const lines=(pv.lines||[]).filter(l=>l&&l.employeeId&&(!selected||selected.includes(l.employeeId)));
    const days=await Promise.all(lines.map(l=>api("admin_attendance_days",{employeeId:l.employeeId,startDate:period.start,endDate:period.end}).then(d=>d.days||[]).catch(()=>null)));
    const today=todayISO();
    const leave=pmLeaveDates(lv.requests||[],period.start,period.end);
    const rows=lines.map((l,i)=>{
      const must=[], warn=[], id=l.employeeId, ds=days[i];
      const group=acGroup(id,ruleBy[id],period.end);
      const overlaps=selected&&(plist.periods||[]).some(p=>p.startDate<=period.end&&p.endDate>=period.start&&(!p.payGroup||p.payGroup==="all"||p.payGroup===group));
      if(overlaps)must.push("มีงวดล็อกทับช่วงนี้");
      if(ds==null) must.push("โหลดเวลาไม่สำเร็จ");
      const inc=(ds||[]).filter(d=>d.status!=="complete"&&(d.checkIn||d.checkOut)&&!(d.date===today&&d.checkIn&&!d.checkOut));
      if(inc.length) must.push("เวลาไม่ครบ "+inc.length+" วัน");
      const pend=reqs.filter(r=>r.employeeId===id&&r.status==="pending");
      if(pend.length) must.push("OT รออนุมัติ "+pend.length+" วัน");
      if(!ruleBy[id]?.hasRule&&!isOutsourceEmp(id)) must.push("ยังไม่ตั้งเรต");
      (l.reviewIssues||[]).forEach(x=>must.push(String(x)));
      const appr={}; reqs.filter(r=>r.employeeId===id&&r.status==="approved").forEach(r=>appr[r.workDate]=(appr[r.workDate]||0)+Number(r.requestedMinutes||0));
      let overNoOt=0, otTooMuch=0, unpaidOver=0; const otCand=[];
      (ds||[]).forEach(d=>{ if(!d.checkOut) return; const extra=Math.max(0,pmHM(d.checkOut)-pmHM(shiftEnd)), full=otRoundMin(extra,mode);
        if(extra>0) unpaidOver+=Math.max(0,extra-(appr[d.date]||0));
        // OT suggestions for the tick list (owner 2026-12-22)
        const pr=pend.find(r=>r.workDate===d.date);
        if(pr){ const give=Math.min(otRoundMin(Number(pr.requestedMinutes||0),mode),full); otCand.push({kind:"pending",date:d.date,out:d.checkOut,extra,give,asked:Number(pr.requestedMinutes||0),requestId:pr.requestId,reason:pr.reason||""}); }
        else if(full>=60&&!appr[d.date]) otCand.push({kind:"new",date:d.date,out:d.checkOut,extra,give:full});
        if(full>=60&&!appr[d.date]&&!pend.some(r=>r.workDate===d.date)) overNoOt++;
        if(appr[d.date]&&appr[d.date]>extra) otTooMuch++; });
      if(otTooMuch) warn.push("OT ที่ให้เกินเวลาจริง "+otTooMuch+" วัน");
      if(overNoOt) warn.push("อยู่เกินกะ ≥1 ชม. แต่ไม่มี OT "+overNoOt+" วัน");
      if(Number(l.lateMinutes||0)>0) warn.push("สาย "+fmtInt(l.lateMinutes)+" นาที · หัก "+fmtBaht(l.lateAbsenceDeduction||0));
      const missing=ds&&!isOutsourceEmp(id)?reviewCalendarGaps(id,period,ds,ruleBy[id],set,hl.holidays||[],leave,today).filter(d=>d.status==="missing"):[];
      if(missing.length)warn.push("ไม่มีบันทึก "+missing.length+" วัน · ตรวจ "+missing.slice(0,3).map(d=>fmtDate(d.date)).join(", ")+(missing.length>3?" …":""));
      else if(Number(l.absentDays||0)>0)warn.push("ตรวจวันขาด "+fmtInt(l.absentDays)+" วัน");
      if(Number(l.advanceDeduction)>0)warn.push("ตรวจยอดเบิก "+fmtBaht(l.advanceDeduction));
      if(!l.advanceSkipped&&Number(l.advanceDue||0)>0&&Number(l.advanceDeduction||0)<Number(l.advanceDue||0)) warn.push("หักเงินเบิกได้ไม่ครบงวด");
      if(Number(l.netPay||0)<=0) warn.push("สุทธิ ฿0");
      if(!Number(l.workDays||0)&&!Number(l.regularMinutes||0)) warn.push("ไม่มีวันทำงานในงวด");
      const pl=prevBy[id]; let diff=null;
      if(pl&&Number(pl.netPay||0)>0){ diff=(Number(l.netPay||0)-Number(pl.netPay))/Number(pl.netPay); if(Math.abs(diff)>=0.2) warn.push("สุทธิ"+(diff>0?"เพิ่ม":"ลด")+" "+Math.round(Math.abs(diff)*100)+"% จากงวดก่อน ("+fmtBaht(pl.netPay)+")"); }
      const level=must.length?"must":warn.length?"warn":"ok";
      return {l,must,warn,level,reviewed:!!l.reviewedAt,unpaidOver,prevNet:pl?Number(pl.netPay||0):null,otCand:overlaps?[]:otCand};
    });
    // People with only incomplete days have no pay line yet; list them too.
    const incBy={}; (pv.incompleteDays||[]).forEach(d=>{ if((!selected||selected.includes(d.employeeId))&&!lines.some(l=>l.employeeId===d.employeeId)) incBy[d.employeeId]=(incBy[d.employeeId]||0)+1; });
    Object.entries(incBy).forEach(([id,n])=>rows.push({l:{employeeId:id,netPay:0},must:['เวลาไม่ครบ '+n+' วัน · ยังคิดเงินไม่ได้'],warn:[],level:'must',reviewed:false,noLine:true}));
    for(const id of selected||[])if(!rows.some(r=>r.l.employeeId===id))rows.push({l:{employeeId:id},must:["ไม่มีรายการคำนวณในช่วงนี้"],warn:[],level:"must",noLine:true});
    if(!body.isConnected)return;
    const order={must:0,warn:1,ok:2}; rows.sort((a,b)=>order[a.level]-order[b.level]||Number(a.reviewed)-Number(b.reviewed));
    const c={must:0,warn:0,ok:0}; rows.forEach(r=>c[r.level]++);
    const okTodo=rows.filter(r=>r.level==="ok"&&!r.reviewed);
    const warnTodo=rows.filter(r=>r.level==="warn"&&!r.reviewed);
    const chip=(t,cls)=>'<span class="ac-chip '+cls+'">'+esc(t)+'</span>';
    body.innerHTML=`<div class="ac-scope"><button class="btn" data-choose>เลือกกลุ่ม / รายคน</button><strong>${selected?"เฉพาะที่เลือก":acGroups[grp]||"ทุกกลุ่ม"} · ${rows.length} คน</strong><span>${selected?"ตรวจร่วมกันได้ · กลับงวดจ่ายเพื่อออกเอกสาร":"ตรวจเวลาและยอดหักก่อนยืนยัน"}</span></div>`
      +'<div class="ac-summary"><div class="ac-stat must"><b>'+c.must+'</b><span>ต้องแก้ก่อนออกสลิป</span></div><div class="ac-stat warn"><b>'+c.warn+'</b><span>ควรดู</span></div><div class="ac-stat ok"><b>'+c.ok+'</b><span>พร้อม</span></div><div class="ac-stat"><b>'+rows.filter(r=>r.reviewed).length+'/'+rows.length+'</b><span>ยืนยันผลตรวจแล้ว</span></div></div>'
      +acSummaryHtml(rows.filter(r=>!r.noLine),comparable?prior:null,!selected&&prior&&!comparable)
      +'<p class="sub" style="margin:8px 0">ตรวจให้แล้ว: เวลาไม่ครบ · OT รออนุมัติ · OT เกินเวลาจริง · อยู่เกินกะไม่มี OT · สาย/ขาด · ไม่มีเรต · เงินเบิกหักไม่ครบ · สุทธิ ฿0</p>'
      +'<div class="table-wrap"><table class="ac-table"><thead><tr><th>พนักงาน</th><th>ผลตรวจ</th><th>สุทธิ</th><th></th></tr></thead><tbody>'
      +rows.map(r=>'<tr class="ac-'+r.level+'"><td><b>'+esc(empName(r.l.employeeId))+'</b><br><span class="sub">'+esc(r.l.employeeId)+(r.reviewed?' · ✓ ยืนยันแล้ว':'')+'</span></td><td>'+(r.must.map(t=>chip(t,"must")).join("")+r.warn.map(t=>chip(t,"warn")).join("")||chip("ไม่พบปัญหา","ok"))+acOtListHtml(r)+'</td><td class="num">'+fmtBaht(r.l.netPay||0)+'</td><td><button class="btn sub sm" data-ac-open="'+esc(r.l.employeeId)+'">เปิด Timesheet</button></td></tr>').join("")
      +'</tbody></table></div>';
    body.querySelector("[data-choose]").onclick=()=>acChoose(period,selected);
    body.querySelectorAll("[data-ac-open]").forEach(b=>b.onclick=()=>{ const ln=lines.find(x=>x.employeeId===b.dataset.acOpen); if(!ln||selected){ closeModal();reviewPayrollRange(period.start,period.end); ownerState.emp=b.dataset.acOpen; ownerState.pmSel=b.dataset.acOpen; return go("owner"); } payrollTimesheetDialog(ln,{...period,periodBlocked:true}); });
    const bulk=async(list,btn)=>withBtn(btn,async()=>{ let ok=0; const fail=[];
      for(const r of list){ try{ await api("admin_review_sheet",{employeeId:r.l.employeeId,startDate:period.start,endDate:period.end,token:r.l.reviewToken,undo:false}); ok++; }catch(e){ fail.push(empName(r.l.employeeId)+": "+e.message); } }
      clearApiReadCache(); toast("ยืนยันผลตรวจ "+ok+" คน"+(fail.length?" · ไม่สำเร็จ "+fail.length:""),fail.length?"bad":"good"); if(fail.length) console.warn(fail);
      await refreshPayrollPreviewInPlace(); autoCheckRunDialog(selected); });
    const foot=[close];
    const otBoxes=[...body.querySelectorAll("[data-ac-ot]")];
    if(otBoxes.length){
      const allT=el('<label class="check ac-ot-all"><input type="checkbox"> ติ๊กทั้งหมด</label>');
      const otBtn=el('<button class="btn">ให้ OT ที่ติ๊ก</button>');
      const otSum=()=>{ const on=otBoxes.filter(b=>b.checked), give=on.filter(b=>b.dataset.mode!=="reject"), rej=on.length-give.length;
        const min=give.reduce((t,b)=>t+Number(b.closest(".ac-ot").querySelector("[data-ac-min]")?.value||0),0);
        otBtn.textContent=on.length?"บันทึก OT ที่ติ๊ก · ให้ "+give.length+" วัน "+fmtHours(min)+(rej?" · ปฏิเสธ "+rej:""):"ยังไม่ได้ติ๊ก OT"; otBtn.disabled=!on.length; };
      allT.querySelector("input").onchange=e=>{ otBoxes.forEach(b=>b.checked=e.target.checked); otSum(); };
      body.addEventListener("input",otSum); body.addEventListener("change",otSum); otSum();
      otBtn.onclick=()=>withBtn(otBtn,async()=>{ let ok=0; const fail=[];
        for(const b of otBoxes.filter(x=>x.checked)){ const box=b.closest(".ac-ot"), emp=box.dataset.emp, date=box.dataset.date, kind=box.dataset.kind, rid=box.dataset.rid;
          const min=Math.max(0,Math.round(Number(box.querySelector("[data-ac-min]")?.value||0)));
          try{
            if(b.dataset.mode==="reject"){ await api("admin_review_time_request",{requestId:rid,decision:"rejected",reviewer:state.reviewer||"Admin",reviewerNote:"ไม่ครบ 1 ชม. · ตรวจทั้งงวด"}); }
            else if(kind==="pending"){ if(min!==Number(box.dataset.asked)) await api("admin_update_time_request",{requestId:rid,workDate:date,minutes:min,reason:box.dataset.reason||"OT"}); await api("admin_review_time_request",{requestId:rid,decision:"approved",reviewer:state.reviewer||"Admin",reviewerNote:"อนุมัติจากตรวจทั้งงวด"}); }
            else { if(!(min>0)) continue; await api("admin_add_overtime",{employeeId:emp,workDate:date,requestedMinutes:min,reason:"เกินกะ · ให้จากตรวจทั้งงวด",reviewer:state.reviewer||"Admin"}); const q=(await pendingOtFor(emp,date,date))[0]; if(q) await api("admin_review_time_request",{requestId:q.requestId,decision:"approved",reviewer:state.reviewer||"Admin",reviewerNote:"ให้จากตรวจทั้งงวด"}); }
            ok++;
          }catch(e){ fail.push(empName(emp)+" "+fmtDate(date)+": "+e.message); } }
        clearApiReadCache(); toast("บันทึก OT "+ok+" รายการ"+(fail.length?" · ไม่สำเร็จ "+fail.length:""),fail.length?"bad":"good"); if(fail.length) console.warn(fail);
        await refreshPayrollPreviewInPlace(); autoCheckRunDialog(selected); });
      foot.push(allT,otBtn);
    }
    if(warnTodo.length){ const b=el('<button class="btn sub">ยืนยันคนที่ควรดูด้วย ('+warnTodo.length+')</button>'); b.title="ยืนยันว่าดูรายการที่ควรดูแล้ว ไม่ต้องแก้"; b.onclick=()=>{ if(confirm("ยืนยันผลตรวจ "+warnTodo.length+" คนที่มีรายการควรดู (สาย/ขาด/อยู่เกินกะ) ว่าตรวจแล้ว ไม่ต้องแก้?")) bulk(warnTodo,b); }; foot.push(b); }
    const allReviewed=rows.length>0&&rows.every(r=>r.reviewed&&!r.noLine)&&!c.must;
    if(allReviewed&&!selected){
      const go2=el('<button class="btn ok">ล็อกงวดและออกสลิปทุกคน ('+rows.length+' ใบ)</button>');
      go2.title="ล็อกยอดทุกคนในงวดนี้ แล้วออกสลิปครบทุกใบ · ยังไม่มีการจ่ายเงิน";
      go2.onclick=()=>withBtn(go2,async()=>{ closeModal(); const ok=await lockThenIssueAll(period); if(ok) void refreshPayrollPreviewInPlace(); });
      foot.push(go2);
    }else{
      const okBtn=el('<button class="btn ok">ยืนยันคนที่พร้อม ('+okTodo.length+')</button>'); okBtn.disabled=!okTodo.length; okBtn.onclick=()=>bulk(okTodo,okBtn); foot.push(okBtn);
      const why=c.must?c.must+" คนต้องแก้ก่อน":rows.filter(r=>!r.reviewed).length+" คนยังไม่ยืนยันผลตรวจ";
      if(selected){const back=el('<button class="btn sub">กลับงวดจ่าย</button>');back.onclick=closeModal;foot.push(back);}
      else{const lockHint=el('<button class="btn sub" disabled>ออกสลิปทุกคน · '+why+'</button>'); foot.push(lockHint);}
    }
    const mf=$("#modal .m-foot"); if(body.isConnected&&mf){ mf.innerHTML=""; foot.forEach(x=>mf.append(x)); }
  }catch(err){ body.innerHTML='<div class="notice bad">'+esc(err.message||"ตรวจไม่สำเร็จ")+'</div>'; }
}

// Period totals + what the rules cut automatically (owner 2026-12-22).
function acSummaryHtml(rows,prior,partial){
  const L=rows.map(r=>r.l), sum=k=>L.reduce((t,l)=>t+Number(l[k]||0),0), n=L.length;
  if(!n) return "";
  const base=sum("baseGross"), ot=sum("otGross"), bonus=sum("attendanceBonus"), gross=sum("grossPay");
  const late=sum("lateAbsenceDeduction"), sso=sum("sso"), wht=sum("wht"), adv=sum("advanceDeduction"), other=sum("otherDeduction"), net=sum("netPay");
  const lateMin=sum("lateMinutes"), absent=sum("absentDays"), unpaid=rows.reduce((t,r)=>t+(r.unpaidOver||0),0);
  const advDue=L.reduce((t,l)=>t+(!l.advanceSkipped&&Number(l.advanceDue||0)>Number(l.advanceDeduction||0)?Number(l.advanceDue)-Number(l.advanceDeduction||0):0),0);
  const skipped=L.filter(l=>l.advanceSkipped).reduce((t,l)=>t+Number(l.advanceDue||0),0);
  const prevNet=rows.filter(r=>r.prevNet!=null).reduce((t,r)=>t+r.prevNet,0), cmpN=rows.filter(r=>r.prevNet!=null).length;
  const curCmp=rows.filter(r=>r.prevNet!=null).reduce((t,r)=>t+Number(r.l.netPay||0),0);
  const row=(k,v,cls="")=>'<div class="ac-li '+cls+'"><span>'+k+'</span><b>'+v+'</b></div>';
  const cuts=[(lateMin||absent||late)?row("หักสาย"+(lateMin?" "+fmtInt(lateMin)+" นาที":"")+(absent?" / ขาด "+fmtInt(absent)+" วัน":""),"−"+fmtBaht(late)):"",
    unpaid>=1?row("เวลาเกินกะที่ยังไม่รวมในยอด "+fmtHours(unpaid),"ตรวจคำขอและเกณฑ์ OT"):"", advDue?row("เงินเบิกที่หักไม่ได้ (ค่าจ้างไม่พอ)","เลื่อน "+fmtBaht(advDue)):"", skipped?row("เงินเบิกที่เลือกไม่หักงวดนี้","เลื่อน "+fmtBaht(skipped)):""].join("");
  return '<div class="ac-sumgrid">'
    +'<section class="ac-box"><h4>สรุปยอดงวด · '+n+' คน</h4>'+row("ค่าแรง / เงินเดือน",fmtBaht(base))+(ot?row("ค่า OT",fmtBaht(ot)):"")+(bonus?row("เบี้ยขยัน",fmtBaht(bonus)):"")+row("รายได้รวม",fmtBaht(gross),"strong")
      +(sso?row("ประกันสังคม","−"+fmtBaht(sso)):"")+(wht?row("ภาษี ณ ที่จ่าย","−"+fmtBaht(wht)):"")+(adv?row("หักเงินเบิก","−"+fmtBaht(adv)):"")+(other?row("หักอื่นๆ","−"+fmtBaht(other)):"")
      +row("ยอดโอนรวม",fmtBaht(net),"total")
      +(prior&&cmpN?'<div class="sub" style="margin-top:6px">เทียบงวดก่อน ('+esc(prior.payrollId)+', '+cmpN+' คนที่มีทั้งสองงวด): '+(curCmp>=prevNet?"+":"−")+fmtBaht(Math.abs(curCmp-prevNet))+'</div>':'<div class="sub" style="margin-top:6px">'+(partial?'งวดนี้จำนวนวันไม่เท่างวดก่อน · ไม่เทียบยอด':'ยังไม่มีงวดก่อนที่ล็อกไว้ให้เทียบ')+'</div>')+'</section>'
    +'<section class="ac-box"><h4>รายการหักและเวลาที่ต้องทวน</h4>'+(cuts||'<div class="sub">ไม่มีรายการที่ต้องทวนในส่วนนี้</div>')+'<div class="sub" style="margin-top:6px">ตามกฎในหน้าตั้งค่า (กะงาน · ปัด OT เต็มชั่วโมง · หักสาย) · ถ้าต้องการจ่ายส่วนที่ตัด ให้เปิด Timesheet ของคนนั้น</div></section>'
    +'</div>';
}

function acOtListHtml(r){
  if(!r.otCand||!r.otCand.length) return "";
  return '<div class="ac-ot-list">'+r.otCand.map(c=>{
    const short=c.kind==="pending"&&c.give<60;
    return '<label class="ac-ot'+(short?' is-reject':'')+'" data-emp="'+esc(r.l.employeeId)+'" data-date="'+esc(c.date)+'" data-kind="'+c.kind+'" data-rid="'+esc(c.requestId||"")+'" data-asked="'+(c.asked||0)+'" data-reason="'+esc(c.reason||"")+'">'
      +'<input type="checkbox" data-ac-ot'+(short?' data-mode="reject"':'')+'>'
      +'<span class="ac-ot-d">'+fmtDate(c.date)+'</span><span class="sub">ออก '+esc(c.out)+' · เกินกะ '+fmtHours(c.extra)+(c.kind==="pending"?' · ขอ '+fmtHours(c.asked):'')+'</span>'
      +(short?'<span class="ac-ot-tag">ไม่ถึง 1 ชม. → ปฏิเสธ</span>':'<span class="ac-ot-give">ให้ <input type="number" data-ac-min min="0" step="30" value="'+c.give+'"> นาที</span>')
      +'</label>'; }).join("")+'</div>';
}
