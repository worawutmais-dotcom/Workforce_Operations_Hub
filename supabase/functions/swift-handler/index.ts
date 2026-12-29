// ============================================================================
//  BVN Package — Supabase Edge Function "bvn-api"  (v2, admin console parity)
//  Trusted server with the SAME contract as the old Apps Script backend, backed
//  by Supabase (Postgres) via the service role. Point the console endpoint here.
//
//  Request  (POST, JSON or text/plain JSON): { action, adminToken?, ...fields }
//  Response (JSON): { ok: boolean, message: string, data: object|null }
//
//  Ported: the whole ADMIN/console surface — login, dashboard, employees,
//  attendance (record/list/void), settings, holidays (list/save/delete),
//  leave + time requests (list/review/leave-usage/add-overtime), pay rules,
//  payroll (preview/owner-overview/lock/list/get), invoices, advances, sites,
//  admin users, audit log, password requests. Passwords are hashed (PBKDF2);
//  plaintext is still accepted for the seed admin until it is changed.
//
//  Mobile APP actions are also ported: employee_directory/login/profile/sites,
//  attendance (GPS validation + auto-OT on checkout), employee_month, timeline,
//  leave_request/leave_calendar, time_request/employee_time_requests,
//  employee_submit_advance/employee_advances, change/request-reset password.
//
//  Deploy (owner): supabase functions deploy bvn-api --no-verify-jwt
//  SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected by the platform.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeadersFor, isRetiredMobileAction, shouldValidateAttendanceLocation } from "./edge_security.ts";
import { mobileSessionExpiresAt, mobileTokenDigest } from "./mobile_session_security.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const reply = (ok: boolean, message: string, data: unknown = null) =>
  new Response(JSON.stringify({ ok, message, data }), { headers: { "Content-Type": "application/json; charset=utf-8" } });
const withCors = (response: Response, origin: string | null) =>
  new Response(response.body, { status: response.status, statusText: response.statusText, headers: corsHeadersFor(origin) });

const BACKEND_VERSION = "2.0.1-supabase";
const REALTIME_TOPIC = "bvn-admin-refresh-v1";
const ICT = 7 * 60;
const todayISO = () => new Date(Date.now() + ICT * 60000).toISOString().slice(0, 10);
const nowISO = () => new Date().toISOString();
const dayOf = (ts: string) => new Date(new Date(ts).getTime() + ICT * 60000).toISOString().slice(0, 10);
const hhmm = (ms: number) => new Date(ms + ICT * 60000).toISOString().slice(11, 16);
const round = (n: number) => Math.round(Number(n || 0) * 100) / 100;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();
// A locked payroll is a financial snapshot.  Do not let later attendance or OT
// edits create a second, conflicting version of the same pay period.
async function lockedPayrollForDate(workDate: string, employeeId: string, end = workDate): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return "";
  const {data,error}=await db.rpc("ppp_employee_lock",{p_employee:employeeId,p_start:workDate,p_end:end});
  if(error)throw new Error(error.message);
  return data || "";
}
// This person's own closed run that pays a day on or after `from`. A change
// dated there would never reach the money already closed (QA 2026-12-24).
async function paidRunSince(employeeId: string, from: string): Promise<{ id: string; end: string } | null> {
  const { data, error } = await db.from("payroll_lines").select("payroll_id").eq("employee_id", employeeId);
  if (error) throw new Error(error.message);
  if (!data?.length) return null;
  const { data: runs, error: e2 } = await db.from("payroll_periods").select("payroll_id,end_date").eq("status", "locked").gte("end_date", from).in("payroll_id", data.map((r: any) => r.payroll_id)).order("end_date", { ascending: false }).limit(1);
  if (e2) throw new Error(e2.message);
  return runs?.length ? { id: runs[0].payroll_id, end: String(runs[0].end_date) } : null;
}
// A payroll range must be two real dates, start ≤ end, at most ~3 months.
function payrollRangeError(start: string, end: string): string {
  const ok = (d: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false; const t = Date.parse(d + "T00:00:00Z"); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d; };
  if (!ok(start) || !ok(end)) return "วันที่ของงวดไม่ถูกต้อง";
  if (end < start) return "วันสิ้นสุดต้องไม่ก่อนวันเริ่มงวด";
  if ((Date.parse(end) - Date.parse(start)) / 86400000 > 92) return "งวดเงินเดือนยาวได้ไม่เกิน 3 เดือน";
  return "";
}
async function ensurePayrollDateEditable(workDate: string, employeeId: string): Promise<void> {
  const payrollId = await lockedPayrollForDate(workDate, employeeId);
  if (payrollId) throw new Error(`งวด ${payrollId} ถูกปิดแล้ว แก้เวลาไม่ได้ — ให้เจ้าของร้านเปิดงวดกลับมาแก้ (ถ้ายังไม่จ่าย) หรือบันทึกรายการปรับในงวดถัดไป`);
}
function otCutoffBlocked(workDate: string, settings: Record<string, string>): boolean {
  const cutoff = Math.floor(num(settings.ot_cutoff_day));
  if (!cutoff || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return false;
  const [y, m] = workDate.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const due = new Date(Date.UTC(y, m, Math.min(cutoff, last))).toISOString().slice(0, 10);
  return todayISO() > due;
}
const shortfallPolicyOf = (v: unknown) => {
  const policy = lc(v);
  return ["none", "deduct_wage", "trim_ot"].includes(policy) ? policy : "none";
};

// Realtime is intentionally a generic refresh signal only. The browser never
// receives a changed row, employee identity, time record, or payroll amount
// through this channel; it re-fetches through the existing admin-session API.
async function notifyAdminRealtime(): Promise<void> {
  try {
    const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    await fetch(`${Deno.env.get("SUPABASE_URL")}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: serviceRole, Authorization: `Bearer ${serviceRole}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ topic: REALTIME_TOPIC, event: "refresh", payload: { v: 1 } }] }),
    });
  } catch (_) { /* A write must never fail merely because Realtime is unavailable. */ }
}

const REALTIME_MUTATIONS = new Set([
  "admin_review_sheet", "admin_set_advance_skip", "admin_review_time_requests_bulk", "admin_update_time_request", "admin_delete_time_request", "admin_upsert_employee", "admin_save_shift", "admin_save_pay_schedule", "admin_save_salary_transfer", "admin_delete_salary_transfer", "admin_delete_employee", "admin_review_identity_request", "admin_save_settings",
  "admin_confirm_factory_reset", "admin_save_holiday", "admin_delete_holiday",
  "admin_record_attendance", "admin_record_attendance_correction", "admin_void_attendance_day", "admin_set_attendance_time",
  "admin_review_leave", "admin_review_time_request", "admin_add_overtime", "admin_upsert_pay_rule",
  "admin_save_payroll_draft", "admin_delete_payroll_adjustment", "admin_update_payroll_adjustment", "admin_create_payroll_adjustment", "admin_save_recurring_item", "admin_delete_recurring_item", "admin_save_outsource_bill", "admin_delete_outsource_draft", "admin_mark_outsource_bill_paid", "admin_void_outsource_bill", "admin_lock_payroll", "admin_unlock_payroll", "admin_mark_payroll_paid", "admin_create_invoice",
  "admin_update_invoice_status", "admin_submit_advance", "admin_decide_advance", "admin_mark_advance_paid", "admin_save_pay_account", "admin_save_site",
  "admin_upsert_admin_user", "admin_delete_admin_user", "employee_submit_identity", "attendance",
  "leave_request", "time_request", "employee_submit_advance", "employee_request_password_reset",
]);

// ---------- password hashing (PBKDF2-SHA256) ----------
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPw(pw: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return `pbkdf2$100000$${b64(salt.buffer)}$${b64(bits)}`;
}
async function verifyPw(pw: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (!stored.startsWith("pbkdf2$")) return pw === stored; // legacy plaintext (e.g. the 'changeme' seed)
  const [, iter, saltB64, hashB64] = stored.split("$");
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: Number(iter), hash: "SHA-256" }, key, 256);
  return b64(bits) === hashB64;
}

// ---------- shared helpers ----------
async function settingsMap(): Promise<Record<string, string>> {
  const { data } = await db.from("settings").select("key,value");
  const m: Record<string, string> = {};
  (data || []).forEach((r: any) => (m[r.key] = r.value ?? ""));
  return m;
}
// Working hours of one person (owner 2026-12-24). Settings key "shift:<id>"
// holds dated entries [{from,start,end}], oldest first; an empty start means
// back to the shop's hours. Days before the first entry use the shop's hours,
// so a change never rewrites earlier days.
function shiftOn(s: Record<string, string>, id: string, date: string): { start: string; end: string; own: boolean } {
  let hit: any = null;
  try { for (const x of JSON.parse(s["shift:" + id] || "[]")) if (x.from <= date) hit = x; } catch { hit = null; }
  return hit?.start && hit?.end ? { start: hit.start, end: hit.end, own: true } : { start: s.shift_start || "09:00", end: s.shift_end || "18:00", own: false };
}
const clockMin = (t: string) => { const [h, m] = String(t).split(":").map(Number); return (h || 0) * 60 + (m || 0); };
function lateAfter(s: Record<string, string>, id: string, date: string): number {
  return clockMin(shiftOn(s, id, date).start) + num(s.shift_grace_min ?? 5);
}
// Net minutes a day must exceed before OT is suggested: own hours less the
// break for somebody with their own shift, the shop's rule for everyone else.
function otThresholdMin(s: Record<string, string>, id: string, date: string): number {
  const own = shiftOn(s, id, date);
  return own.own ? Math.max(0, clockMin(own.end) - clockMin(own.start) - (num(s.lunch_break_min) || 60)) : (num(s.ot_threshold_hours) || 8) * 60;
}
function recurringItems(s: Record<string, string>): any[] {
  try {
    const list = JSON.parse(s.recurring_items || "[]");
    return Array.isArray(list) ? list.filter((x: any) => x && x.id && x.employeeId && num(x.amount) > 0)
      .map((x: any) => ({ id: String(x.id), employeeId: String(x.employeeId), label: String(x.label || "").slice(0, 120), type: x.type === "deduction" ? "deduction" : "earning", amount: round(num(x.amount)), active: x.active !== false, startDate: String(x.startDate || ""), endDate: String(x.endDate || "") })) : [];
  } catch { return []; }
}
// How often a per-run item falls due inside one person's slip (owner 2026-12-25).
// A group run counts it once; a slip for a few days must not add a monthly
// allowance every time, so it counts where the pay cycle ends: Sunday, the 15th
// and month end, or month end, and on the last working day.
function itemDueDays(start: string, end: string, cycle: "week" | "half" | "month", last = ""): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let d = start; d <= end; d = nextISO(d)) {
    const first = d.slice(0, 8) + "01", isEnd = d === monthEnd(d.slice(0, 7));
    const due = cycle === "week" ? weekdayOf(d) === 0 : isEnd || (cycle === "half" && d.slice(8) === "15");
    if (last && d > last) break;
    if (due || d === last) out.push({ from: cycle === "week" ? nextISO(d, -weekdayOf(nextISO(d, -1))) : cycle === "half" && d.slice(8) > "15" ? d.slice(0, 8) + "16" : first, to: d });
  }
  return out;
}
// ---------- error log (2026-12-21) ----------
// Unexpected failures only: messages in Thai are deliberate user-facing
// refusals (locked period, no permission…) and are not recorded. The same
// message from the same source within 1 hour bumps a counter instead of
// adding a row, so a loop cannot flood the table.
async function logError(source: string, action: string, message: string, detail = "", extra: { actor?: string; url?: string; userAgent?: string } = {}) {
  try {
    const msg = String(message || "").slice(0, 500) || "unknown";
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { data: dup } = await db.from("error_log").select("id,count").eq("source", source).eq("message", msg).eq("action", action).gte("last_at", since).limit(1).maybeSingle();
    if (dup) { await db.from("error_log").update({ count: (dup.count || 1) + 1, last_at: nowISO() }).eq("id", dup.id); return; }
    await db.from("error_log").insert({ source, action: action.slice(0, 80), message: msg, detail: String(detail || "").slice(0, 4000), actor: String(extra.actor || "").slice(0, 80), url: String(extra.url || "").slice(0, 300), user_agent: String(extra.userAgent || "").slice(0, 300) });
    if (Math.random() < 0.05) await db.from("error_log").delete().lt("last_at", new Date(Date.now() - 90 * 86400_000).toISOString());
  } catch (_) { /* never let logging break a request */ }
}
const isUserFacing = (m: string) => /[\u0E00-\u0E7F]/.test(m);
async function nameMap(): Promise<Record<string, { name: string; role: string; status: string }>> {
  const { data } = await db.from("employees").select("employee_id,name,role,status");
  const m: Record<string, any> = {};
  (data || []).forEach((e: any) => (m[e.employee_id] = { name: e.name, role: e.role || "", status: e.status || "active" }));
  return m;
}
async function verify(adminToken: string, roles?: string[]) {
  if (!adminToken) throw new Error("ยังไม่ได้เข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่");
  const { data } = await db.from("admin_sessions").select("*").eq("token_hash", adminToken).eq("status", "active").maybeSingle();
  if (!data || (data.expires_at && new Date(data.expires_at).getTime() < Date.now()))
    throw new Error("หมดเวลาการเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่");
  if (roles && !roles.includes(data.role)) throw new Error("บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้");
  db.from("admin_sessions").update({ last_used_at: nowISO() }).eq("token_hash", adminToken).then(() => {});
  return data as { username: string; display_name: string; role: string };
}
const OPS = ["owner", "manager", "operations"];
// Editing or deleting request records is for admin accounts only.
const ADMIN_EDIT = ["owner", "manager"];
const FIN = ["owner", "manager", "finance"];
const PAY_BANKS = ["พร้อมเพย์", "กสิกรไทย", "ไทยพาณิชย์", "กรุงเทพ", "กรุงไทย", "กรุงศรีอยุธยา", "ทหารไทยธนชาต", "ออมสิน", "ธ.ก.ส.", "ยูโอบี", "ซีไอเอ็มบี ไทย", "แลนด์ แอนด์ เฮ้าส์", "เกียรตินาคินภัทร", "ทิสโก้", "อาคารสงเคราะห์", "อิสลามแห่งประเทศไทย"];
// Retain evidence only for money, approval, configuration and attendance-override
// decisions. We do not retain page views or ordinary clicks, keeping the database
// small while preserving enough history to investigate a payroll result. Admin
// edits to recorded times feed payroll, so who changed a time (and when) is kept.
const FINANCIAL_AUDIT_ACTIONS = new Set(["employee_resignation_set", "employee_resignation_cleared", "employee_resigned_deactivated",
  "pay_schedule_saved", "salary_transfer_saved", "salary_transfer_deleted", "pay_rule_saved", "payroll_locked", "payroll_unlocked", "payroll_paid", "payslip_issued",
  "advance_approved", "advance_rejected", "advance_paid", "advance_edited", "advance_deleted",
  "time_request_edited", "time_request_deleted", "leave_edited", "leave_deleted",
  "time_request_approved", "time_request_rejected",
  "invoice_created", "invoice_issued", "invoice_paid", "invoice_void",
  "settings_saved",
  "attendance_set", "attendance_clear", "attendance_voided", "attendance_admin",
  // Added 2026-12-20: these were written by code but dropped by this filter.
  "advance_rule_override", "advance_skip_set", "advance_skip_cleared", "advance_cash_repaid",
  "payroll_adjustment_created", "payroll_adjustment_deleted", "payroll_adjustment_edited", "error_log_cleared", "recurring_item_saved", "recurring_item_deleted",
  "outsource_bill_issued", "outsource_bill_paid", "outsource_bill_void",
  "leave_added", "pay_account_saved", "pay_account_deleted",
]);
function outsourceBillOut(r: any) {
  return { billId: r.bill_id, billNo: r.bill_no || "", status: r.status, payeeId: r.payee_id, payeeName: r.payee_name, taxId: r.payee_tax_id || "", address: r.payee_address || "",
    billDate: r.bill_date, payDate: r.pay_date || "", items: Array.isArray(r.items) ? r.items : [], subtotal: num(r.subtotal), whtRate: num(r.wht_rate), wht: num(r.wht), advanceDeduction: num(r.advance_deduction), attendanceBonus: num(r.attendance_bonus), net: num(r.net),
    note: r.note || "", paidAt: r.paid_at || "", paidRef: r.paid_ref || "", paidBy: r.paid_by || "", voidReason: r.void_reason || "", voidedAt: r.voided_at || "", voidedBy: r.voided_by || "",
    issuedAt: r.issued_at || "", issuedBy: r.issued_by || "", createdAt: r.created_at, createdBy: r.created_by || "" };
}
async function audit(actor: string, action: string, target: string, detail = "") {
  if (!FINANCIAL_AUDIT_ACTIONS.has(action)) return;
  // Evidence must never turn an otherwise complete financial transaction into a failure.
  try { await db.from("audit_log").insert({ ts: nowISO(), actor, action, target, detail }); } catch (_) { /* audit is best-effort */ }
}

// ---------- mobile (employee app) helpers ----------
const MAX_ACCURACY_M = 100;
function metres(a: number, b: number, c: number, d: number): number {
  const R = 6371e3, x = ((c - a) * Math.PI) / 180, y = ((d - b) * Math.PI) / 180;
  const q = Math.sin(x / 2) ** 2 + Math.cos((a * Math.PI) / 180) * Math.cos((c * Math.PI) / 180) * Math.sin(y / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q));
}
async function activeSites() {
  const { data } = await db.from("work_sites").select("*").eq("active", true);
  return (data || []).map((r: any) => ({ id: r.site_id, name: r.name || "", lat: num(r.latitude), lng: num(r.longitude), radius: num(r.radius_m) }));
}
async function authMobile(token: string) {
  if (!token) return null;
  const tokenDigest = await mobileTokenDigest(token);
  const { data } = await db.from("mobile_access").select("employee_id,expires_at").eq("token_hash", tokenDigest).eq("status", "active").maybeSingle();
  if (!data) return null;
  if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) {
    await db.from("mobile_access").update({ status: "revoked" }).eq("token_hash", tokenDigest);
    return null;
  }
  const { data: e } = await db.from("employees").select("*").eq("employee_id", data.employee_id).maybeSingle();
  if (!e || e.status !== "active") return null;
  db.from("mobile_access").update({ last_used_at: nowISO() }).eq("token_hash", tokenDigest).then(() => {});
  return e;
}
async function holidayMap(year: number): Promise<Record<string, string>> {
  const { data } = await db.from("holidays").select("date,name").like("date", year + "-%");
  const m: Record<string, string> = {}; (data || []).forEach((h: any) => (m[h.date] = h.name)); return m;
}
// date -> explicit per-day multiplier (0 = no explicit value) for a date range.
async function holidayMultMap(start: string, end: string): Promise<Record<string, number>> {
  const { data } = await db.from("holidays").select("date,multiplier").gte("date", start).lte("date", end);
  const m: Record<string, number> = {}; (data || []).forEach((h: any) => (m[h.date] = num(h.multiplier))); return m;
}
// Weekday (0=Sun..6=Sat) of a plain 'YYYY-MM-DD' calendar date, timezone-safe.
function weekdayOf(date: string): number { return new Date(date + "T00:00:00Z").getUTCDay(); }
// Leave is counted in WORKING days (labour law; same rule as payroll):
// scheduled workdays inside the given year, minus public holidays (calendar
// rows used only to set a daily OT multiplier are not days off).
function leaveQuota(settings: Record<string, string>, date: string) {
  return { sick: num(settings.quota_sick || "30"), personal: num(settings.quota_personal || "3"), vacation: Number(date.slice(5, 7)), other: 0 };
}
function leaveType(type: string) {
  return type.includes("ป่วย") ? "sick" : type.includes("พักร้อน") ? "vacation" : type.includes("กิจ") ? "personal" : "other";
}
// Alias: handlers that hold a local `leaveType` string shadow leaveType().
const leaveTypeKey = (type: string) => leaveType(type);
function leaveDates(start: string, end: string, from: string, to: string, settings: Record<string, string>, holidays: Record<string, string>) {
  const workdays = new Set((settings.workdays || "1,2,3,4,5").split(",").map(x => x.trim()));
  const dates: string[] = [];
  if (![start, end, from, to].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d))) return dates;
  for (let t = Date.parse((start > from ? start : from) + "T00:00:00Z"), last = Date.parse((end < to ? end : to) + "T00:00:00Z"); t <= last; t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (workdays.has(String(weekdayOf(date))) && (!Object.hasOwn(holidays, date) || holidays[date] === "กำหนด OT รายวัน")) dates.push(date);
  }
  return dates;
}
async function leaveHolidays(from: string, to: string): Promise<Record<string, string>> {
  const { data, error } = await db.from("holidays").select("date,name").gte("date", from).lte("date", to);
  if (error) throw error;
  return Object.fromEntries((data || []).map((row: any) => [row.date, row.name]));
}
function classifyLeaveDays(dates: string[], type: ReturnType<typeof leaveType>, settings: Record<string, string>, from: string, visit?: (date:string, eligible:boolean)=>void) {
  let paid = 0, unpaid = 0;
  const consumed = new Map<string, number>();
  for (const date of [...new Set(dates)].sort()) {
    const year = date.slice(0, 4);
    const used = consumed.get(year) || 0;
    const eligible = used < leaveQuota(settings, date)[type];
    if (eligible) consumed.set(year, used + 1);
    if (date >= from) {
      visit?.(date,eligible);
      if (eligible) paid++;
      else unpaid++;
    }
  }
  return { paid, unpaid };
}
function summarizeLeave(rows: { start_date: string; end_date: string; leave_type: string }[], from: string, to: string, settings: Record<string, string>, holidays: Record<string, string>) {
  const dates = { sick: new Set<string>(), personal: new Set<string>(), vacation: new Set<string>(), other: new Set<string>() };
  for (const row of rows) {
    const bucket = dates[leaveType(row.leave_type || "")];
    for (const date of leaveDates(row.start_date, row.end_date || row.start_date, from, to, settings, holidays)) bucket.add(date);
  }
  return { sick: dates.sick.size, personal: dates.personal.size, vacation: dates.vacation.size, other: dates.other.size };
}
// Resolve the OT pay multiplier for one work date, by priority:
//   1) explicit per-day value in the calendar (holidays.multiplier > 0)
//   2) holidays must be explicitly opened by an owner (0/empty means closed)
//   3) Sunday / Saturday weekday rules
//   4) the employee's own ot_multiplier (fallback: settings.ot_multiplier, else 1.5)
function resolveOtMultiplier(
  workDate: string, holMult: Record<string, number>, isHolidayRow: boolean,
  s: Record<string, string>, rule: any,
): number {
  const explicit = holMult[workDate];
  // A public holiday is closed until its owner selects an explicit multiplier
  // in the team calendar.  Do this before the auto-OT setting so a closed
  // holiday cannot accidentally fall through to a default rate.
  if (isHolidayRow) return explicit && explicit > 0 ? explicit : 0;
  if (s.ot_auto_apply === "false") return num(rule?.ot_multiplier) || num(s.ot_multiplier) || 1.5;
  if (explicit && explicit > 0) return explicit;
  const dow = weekdayOf(workDate);
  if (dow === 0) return num(s.ot_sunday_multiplier) || 2;
  if (dow === 6 && s.ot_saturday_enabled === "true") return num(s.ot_saturday_multiplier) || 1.5;
  return num(rule?.ot_multiplier) || num(s.ot_multiplier) || 1.5;
}
async function todayAttState(employeeId: string) {
  const day = todayISO();
  const { data } = await db.from("attendance_log").select("event_type").eq("employee_id", employeeId).eq("validity", "accepted")
    .gte("event_time", day + "T00:00:00+07:00").lte("event_time", day + "T23:59:59+07:00");
  return { date: day, checkedIn: (data || []).some((r: any) => r.event_type === "check_in"), checkedOut: (data || []).some((r: any) => r.event_type === "check_out") };
}
// The last write can be backdated or scheduled. Never assume it is current.
function payTimeline(row: any): any[] {
  if (!row) return [];
  const { rate_history, ...latest } = row;
  return [latest, ...Object.values(rate_history || {})].sort((a:any,b:any) =>
    String(b.effective_from || "").localeCompare(String(a.effective_from || "")));
}
// First day with a pay rate = first day of work. No date means "always".
function hireDates(rows: any[]) {
  return new Map<string, string>(rows.map((row: any) => [row.employee_id, payTimeline(row).map(v => String(v.effective_from || "").slice(0, 10)).sort()[0] || ""]));
}
function rateOn(timeline: any[], date: string) {
  return timeline?.find(r => !r.effective_from || r.effective_from <= date);
}
function monthlyDaily(rule: any) {
  return num(rule.base_rate) / (num(rule.days_per_month) || 30);
}
async function autoOvertime(employeeId: string, checkoutMs: number) {
  const { data: stored } = await db.from("payroll_rules").select("*").eq("employee_id", employeeId).maybeSingle();
  const rule = rateOn(payTimeline(stored), dayOf(new Date(checkoutMs).toISOString()));
  if (!rule || !rule.ot_enabled) return null;
  const s = await settingsMap();
  const lunch = num(s.lunch_break_min) || 60, holOt = s.holiday_ot_enabled === "true";
  const day = dayOf(new Date(checkoutMs).toISOString()), thr = otThresholdMin(s, employeeId, day);
  const holidayMultipliers = await holidayMultMap(day, day);
  const isOpenedHoliday = Object.prototype.hasOwnProperty.call(holidayMultipliers, day) && holidayMultipliers[day] > 0;
  const { data: ins } = await db.from("attendance_log").select("event_time").eq("employee_id", employeeId).eq("validity", "accepted").eq("event_type", "check_in")
    .gte("event_time", day + "T00:00:00+07:00").lte("event_time", day + "T23:59:59+07:00");
  if (!ins || !ins.length) return null;
  const inMs = Math.min(...ins.map((r: any) => new Date(r.event_time).getTime()));
  const net = Math.max(0, Math.round((checkoutMs - inMs) / 60000) - lunch);
  // On a working day the time must also be past the finishing time.
  const workday = !isOpenedHoliday && (s.workdays || "1,2,3,4,5").split(",").map((x) => x.trim()).includes(String(weekdayOf(day)));
  const past = Math.floor((checkoutMs - Date.parse(day + "T" + shiftOn(s, employeeId, day).end.slice(0, 5) + ":00+07:00")) / 60000);
  const overage = otCounted(isOpenedHoliday && holOt ? net : workday ? Math.min(net - thr, past) : net - thr, s);
  if (overage < 15) return null;
  const { data: already } = await db.from("time_requests").select("request_id").eq("employee_id", employeeId).eq("request_type", "overtime").eq("work_date", day).limit(1);
  if (already && already.length) return { overtimeMinutes: overage, status: "already_requested" };
  await db.from("time_requests").insert({ request_id: crypto.randomUUID(), employee_id: employeeId, request_type: "overtime", work_date: day, requested_minutes: overage, reason: "อัตโนมัติ: ทำเกินเวลามาตรฐาน " + overage + " นาที", status: "pending", submitted_at: nowISO() });
  return { overtimeMinutes: overage, status: "pending" };
}

// Monthly salary for a payroll range: a whole calendar month pays the full
// salary; any other range pays salary ÷ daysPerMonth per calendar day, capped
// at one month's salary.
// Statutory SSO ceiling (owner 2026-12-21, ประกาศเพดานค่าจ้าง): wage cap
// 15,000 → 17,500 (2569–2571) → 20,000 (2572–2574) → 23,000 (2575+), i.e. the
// monthly contribution cap 750 / 875 / 1,000 / 1,150 at 5%.
function ssoStatutoryCap(iso: string): number {
  const y = Number(String(iso).slice(0, 4));
  return y < 2026 ? 750 : y <= 2028 ? 875 : y <= 2031 ? 1000 : 1150;
}
function monthlyBaseForRange(salary: number, daysPerMonth: number, start: string, end: string): number {
  // QA 2026-12-21: prorate by each calendar month's own length, so the runs of
  // one month always add up to exactly one salary (1–15 + 16–31 Dec used to
  // pay 31/30 of it; February halves paid less). daysPerMonth stays the
  // divisor for per-day deductions (absence, lateness) via monthlyDaily().
  const s = Date.parse(start + "T00:00:00Z"), e = Date.parse(end + "T00:00:00Z");
  // Rounded from the 1st to each end of the range, so however a month is cut
  // into slips they add up to the salary to the satang (owner 2026-12-25).
  let total = 0;
  for (let t = s; t <= e;) {
    const d = new Date(t), days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(), last = Math.min(days, d.getUTCDate() + Math.round((e - t) / 86400000));
    total += round(salary * last / days) - round(salary * (d.getUTCDate() - 1) / days);
    t += (last - d.getUTCDate() + 1) * 86400000;
  }
  return round(total);
}
function otHourly(rule: any): number {
  // A fixed OT rate is the normal-day OT pay per hour. Holiday multipliers
  // scale from it: 100 at x1.5 gives 133.33 at x2.
  const fixedOt = num(rule.ot_hourly_rate);
  if (fixedOt > 0) return fixedOt / (num(rule.ot_multiplier) || 1.5);
  const basis = lc(rule.pay_basis), rate = num(rule.base_rate), hours = num(rule.standard_hours) || 8;
  if (basis === "monthly") return rate / (num(rule.days_per_month) || 30) / hours;
  if (basis === "daily") return rate / hours;
  return rate;
}
// OT rules (customer 2026-12-24): only whole hours count, and one OT hour never
// pays less than the shop's floor. A salary whose own rate x multiplier is
// higher keeps that. Setting ot_min_hourly: missing = 100 baht, 0 = no floor.
function otPerHour(rule: any, mult: number, s: Record<string, string>): number {
  const floor = String(s.ot_min_hourly ?? "").trim() === "" ? 100 : num(s.ot_min_hourly);
  return Math.max(otHourly(rule) * mult, floor);
}
function otCounted(minutes: number, s: Record<string, string>): number {
  const step = s.ot_rounding === "none" ? 1 : s.ot_rounding === "half" ? 30 : 60;
  return Math.floor(Math.max(0, minutes) / step) * step;
}
// Social security for one person. Settings key "sso:<id>" holds the tick made
// on the employee form; without it the shop's rule for the pay type applies.
function ssoFor(s: Record<string, string>, id: string, basis: string): boolean {
  const own = s["sso:" + id];
  return own === "true" || own === "false" ? own === "true" : s.sso_daily_enabled === "true" || lc(basis) !== "daily";
}
// Select once per preview. Locking must settle exactly the rows used for net pay.
type PaidAdvance = { advance_id: string; amount: number; installment: number; installments: number; remaining: number; final?: boolean };
function advanceProgress(row: any) {
  const installments = Number(row.installments || 1);
  const paidCount = row.status === "settled" ? installments : (row.repayments || []).length;
  const cents = Math.round(num(row.amount) * 100);
  const regular = Math.floor(cents / installments);
  const remaining = paidCount >= installments ? 0 : cents - paidCount * regular;
  const next = paidCount + 1 === installments ? remaining : Math.min(remaining, regular);
  return { installments, paidCount, remaining: remaining / 100, nextAmount: next / 100 };
}
function validPlan(amount: number, count: number) {
  return [1000,2000,3000,4000,5000].includes(amount) && Number.isInteger(count) && count >= 1 && count <= 10;
}
// QA 2026-12-21: an installment larger than one run's pay is never deducted
// (the whole installment waits for a run that covers it), so a weekly-paid
// ฿380/day worker with a ฿5,000 × 1 plan would never repay. Cap each
// installment at half of one normal run's pay and suggest the installments.
async function advanceAffordable(employeeId: string, amount: number, installments: number) {
  const [{ data: rule }, { data: emp }, s] = await Promise.all([
    db.from("payroll_rules").select("pay_basis,base_rate,standard_hours").eq("employee_id", employeeId).maybeSingle(),
    db.from("employees").select("employment_type").eq("employee_id", employeeId).maybeSingle(),
    settingsMap()]);
  if (!rule || !(num(rule.base_rate) > 0)) return "";
  const basis = lc(rule.pay_basis), rate = num(rule.base_rate), perWeek = String(s.workdays || "1,2,3,4,5,6").split(",").filter(Boolean).length || 6;
  const perDay = basis === "hourly" ? rate * (num(rule.standard_hours) || 8) : rate;
  const weekly = basis !== "monthly" && lc(emp?.employment_type) !== "outsource" && s.daily_weekly_pay === "true";
  const runPay = basis === "monthly" ? rate : weekly ? perDay * perWeek : perDay * perWeek * 52 / 12;
  const cap = Math.floor(runPay / 2);
  const each = amount / installments;
  if (each <= cap) return "";
  const need = Math.ceil(amount / Math.max(cap, 1));
  return `ยอดต่องวด ฿${each.toLocaleString("th-TH", { maximumFractionDigits: 2 })} เกินครึ่งหนึ่งของค่าจ้างต่องวด (${weekly ? "รายสัปดาห์" : "รายเดือน"} ประมาณ ฿${Math.round(runPay).toLocaleString("th-TH")}) · ${need <= 10 ? `แบ่งอย่างน้อย ${need} งวด` : "ลดยอดเบิก"}`;
}
// Owner rule (2026-12-20): a new advance is allowed only after the previous
// one is fully repaid, and while no other request is pending or awaiting pay.
async function advanceBlock(employeeId: string) {
  const { data, error } = await db.from("advances").select("status,amount,installments,repayments")
    .eq("employee_id", employeeId).in("status", ["pending", "approved", "paid"]);
  if (error) throw error;
  let owed = 0, pending = 0, approved = 0;
  for (const row of data || []) {
    if (row.status === "pending") pending++;
    else if (row.status === "approved") approved++;
    else owed = round(owed + advanceProgress(row).remaining);
  }
  const reason = owed > 0 ? `ยังมียอดเบิกค้างคืน ฿${owed.toLocaleString("th-TH", { maximumFractionDigits: 2 })} · หักครบแล้วจึงเบิกใหม่ได้`
    : pending ? "มีคำขอเบิกที่รออนุมัติอยู่แล้ว"
    : approved ? "มีรายการเบิกที่อนุมัติแล้วและรอจ่ายเงิน"
    : "";
  return { blocked: !!reason, reason, owed, pending, approved };
}
// Daily-paid staff can be paid weekly (settings.daily_weekly_pay). A run then
// belongs to one pay group so the same dates can be paid once per group.
// What the payslip needs to explain base pay deductions (absence, lateness,
// short hours) after the run is locked. Stored in payroll_lines.breakdown.
function slipBreakdown(l: any) {
  return { absentDays: l.absentDays || 0, absenceDeduction: round(num(l.absenceDeduction)), ...(l.absenceHalf ? { absenceHalf: true } : {}), lateMinutes: Math.round(num(l.lateMinutes)), lateAbsenceDeduction: round(num(l.lateAbsenceDeduction)), shortfallMinutes: Math.round(num(l.shortfallMinutes)), shortfallDeduction: round(num(l.shortfallDeduction)), unpaidLeaveDays: l.unpaidLeaveDays || 0, paidLeaveDays: l.paidLeaveDays || 0, holidayPayDays: l.holidayPayDays || 0, holidayPay: round(num(l.holidayPay)), adjustmentItems: l.adjustmentItems || [], adjustmentEarnings: round(num(l.adjustmentEarnings)), adjustmentDeductions: round(num(l.adjustmentDeductions)), payBasis: l.payBasis || "", employmentType: l.employmentType || "employee", whtRate: l.whtRate ?? null, ...(l.prepaid ? { prepaid: l.prepaid } : {}) };
}
// Monthly staff paid every week (customer 2026-12-24). Settings key
// "payweek:<id>" = first month (YYYY-MM) paid this way, "off" once stopped. The
// month is still one run and one slip; salary_transfers holds what was sent
// before the close. Pay is always counted from the 1st, minus what was sent, so
// a later time or OT correction settles itself in the next transfer.
const monthEnd = (month: string) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const monthTH = (month: string) => new Date(month.slice(0, 7) + "-01T00:00:00Z").toLocaleDateString("th-TH-u-ca-buddhist", { month: "long", year: "numeric", timeZone: "UTC" });
const nextISO = (iso: string, n = 1) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const payWeekOn = (s: Record<string, string>, id: string, month: string) => /^\d{4}-\d{2}$/.test(s["payweek:" + id] || "") && s["payweek:" + id] <= month;
// Rounds of a month: each counts up to a Sunday and is paid on the next payday.
// A round whose payday falls after the month is paid by the month's own close.
function transferSlots(month: string, weekday: number): { cover: string; payday: string; last: boolean }[] {
  const out: { cover: string; payday: string; last: boolean }[] = [], end = monthEnd(month);
  for (let d = month + "-01"; d < end; d = nextISO(d)) {
    if (weekdayOf(d) !== 0) continue;
    const payday = nextISO(d, ((weekday + 6) % 7) + 1);
    if (payday <= end) out.push({ cover: d, payday, last: false });
  }
  if (out.length) out[out.length - 1].last = true;
  return out;
}
// Pay earned up to a mid-month day: salary / 30 per calendar day, less the same
// absence, late and short-hour deductions as the month's run, plus approved OT.
function earnedSoFar(line: any, timeline: any[], start: string, end: string, lastDay = "") {
  let full = 0, days = 0;
  for (let d = start; d <= end && !(lastDay && d > lastDay); d = nextISO(d)) {
    const rule = rateOn(timeline, d);
    if (lc(rule?.pay_basis) !== "monthly") continue;
    full += num(rule.base_rate) / 30; days += 1;
  }
  const absence = round(num(line?.absenceDeduction)), late = round(num(line?.lateAbsenceDeduction)), short = round(num(line?.shortfallDeduction));
  const base = line?.wholePeriodAbsent ? 0 : round(Math.max(0, full - absence - late - short)), ot = round(num(line?.otGross));
  return { days, full: round(full), absence, absentDays: num(line?.absentDays), late, short, ot, otMinutes: num(line?.otMinutes), wholeAbsent: !!line?.wholePeriodAbsent, total: round(base + ot) };
}
// Runs issued for one person (pay_group 'one'); the id carries who it is for.
const personRunId = (id: string, start: string, end: string) => "PAY1-" + id + "-" + start.replace(/-/g, "") + "-" + end.replace(/-/g, "");
const personOfRun = (payrollId: string) => /^PAY1-(.+)-\d{8}-\d{8}$/.exec(String(payrollId))?.[1] || "";
async function personRuns(start: string, end: string): Promise<{ employeeId: string; payrollId: string; startDate: string; endDate: string }[]> {
  const { data, error } = await db.from("payroll_periods").select("payroll_id,start_date,end_date,pay_group").eq("pay_group", "one").lte("start_date", end).gte("end_date", start).order("start_date");
  if (error) throw new Error(error.message);
  return (data || []).filter((x: any) => x.pay_group === "one").map((x: any) => ({ employeeId: personOfRun(x.payroll_id), payrollId: x.payroll_id, startDate: String(x.start_date), endDate: String(x.end_date) }));
}
// Transfers of one month per person, and what an earlier month overpaid.
async function prepaidFor(settings: Record<string, string>, start: string, end: string) {
  const out = new Map<string, { active: boolean; transfers: any[]; paid: number; carryIn: number; blocked: string }>();
  const month = start.slice(0, 7);
  if (start !== month + "-01" || end !== monthEnd(month)) return out;
  const ids = Object.keys(settings).filter((k) => k.startsWith("payweek:")).map((k) => k.slice(8));
  if (!ids.length) return out;
  const [sent, per] = await Promise.all([
    db.from("salary_transfers").select("transfer_id,employee_id,month_start,slot,cover_end,amount,paid_on").in("employee_id", ids).gte("month_start", nextISO(start, -100).slice(0, 7) + "-01").lte("month_start", start).order("paid_on"),
    db.from("payroll_periods").select("payroll_id,start_date,end_date,pay_group,status").eq("status", "locked").lt("end_date", start).gte("end_date", nextISO(start, -200)).order("end_date", { ascending: false })]);
  if (sent.error || per.error) throw new Error("โหลดยอดที่โอนไปแล้วไม่สำเร็จ · " + (sent.error || per.error)!.message);
  const usable = (per.data || []).filter((x: any) => !["daily", "outsource"].includes(x.pay_group || "all"));
  const runs = [...usable.filter((x: any) => x.pay_group !== "one").slice(0, 8), ...usable.filter((x: any) => x.pay_group === "one" && ids.includes(personOfRun(x.payroll_id)))]
    .sort((a: any, b: any) => String(b.end_date).localeCompare(String(a.end_date)));
  const lines = runs.length ? await db.from("payroll_lines").select("payroll_id,employee_id,breakdown").in("payroll_id", runs.map((x: any) => x.payroll_id)).in("employee_id", ids) : { data: [], error: null };
  if (lines.error) throw new Error("โหลดยอดยกมาไม่สำเร็จ · " + lines.error.message);
  const closed = (id: string, first: string) => runs.some((x: any) => x.start_date <= first && x.end_date >= monthEnd(first.slice(0, 7)) && (x.pay_group !== "one" || personOfRun(x.payroll_id) === id));
  const previous = nextISO(start, -1).slice(0, 7) + "-01";
  for (const id of ids) {
    const mine = (sent.data || []).filter((x: any) => x.employee_id === id), now = mine.filter((x: any) => x.month_start === start);
    const line = runs.map((x: any) => (lines.data || []).find((l: any) => l.payroll_id === x.payroll_id && l.employee_id === id)).find(Boolean);
    const carryIn = round(num((line as any)?.breakdown?.prepaid?.carryOut));
    const open = mine.find((x: any) => x.month_start < start && !closed(id, x.month_start))?.month_start || (carryIn > 0 && !closed(id, previous) ? previous : "");
    out.set(id, { active: payWeekOn(settings, id, month), carryIn, paid: round(now.reduce((t: number, x: any) => t + num(x.amount), 0)),
      transfers: now.map((x: any) => ({ id: x.transfer_id, slot: x.slot, coverEnd: x.cover_end, paidOn: x.paid_on, amount: num(x.amount) })),
      blocked: open ? monthTH(open) + " ยังไม่ปิด · ปิดเดือนนั้นก่อน จึงจะรู้ยอดที่ต้องหักหรือจ่ายเพิ่ม" : "" });
  }
  return out;
}
type PayGroup = "all" | "monthly" | "daily" | "outsource";
function payGroupFor(raw: unknown, settings: Record<string, string>): PayGroup {
  const g = lc(raw);
  if (g === "daily" || g === "monthly" || g === "outsource") return g;
  return settings.daily_weekly_pay === "true" ? "monthly" : "all";
}
// Last guard before a run is stored: every slip must add up on its own rows.
function payrollMathError(lines: any[]): string {
  for (const l of lines) {
    const parts = [l.baseGross, l.otGross, l.attendanceBonus, l.grossPay, l.sso, l.wht, l.otherDeduction, l.advanceDeduction, l.netPay];
    if (parts.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0)) return l.employeeId + " มียอดที่ไม่ใช่ตัวเลขหรือติดลบ";
    if (round(l.baseGross + l.otGross + l.attendanceBonus) !== l.grossPay) return l.employeeId + " รายได้รวมไม่ตรงกับรายการย่อย";
    if (round(Math.max(0, l.grossPay - l.sso - l.wht - l.otherDeduction - l.advanceDeduction)) !== l.netPay) return l.employeeId + " ยอดโอนไม่ตรงกับรายได้หักรายการหัก";
    if (round((l.advanceDetails || []).reduce((t: number, d: any) => t + num(d.amount), 0)) !== l.advanceDeduction) return l.employeeId + " ยอดหักเงินเบิกไม่ตรงกับรายการเบิก";
    if (l.prepaid && round(l.netPay + l.prepaid.carryOut) !== round(l.prepaid.paid + l.prepaid.carryIn + l.prepaid.due)) return l.employeeId + " ยอดโอนระหว่างเดือนไม่ตรงกับยอดสุทธิ";
  }
  return "";
}
async function outstandingAdvances(end: string, taken?: (employeeId: string, lastEnd: string) => boolean) {
  const byEmployee: Record<string, PaidAdvance[]> = {};
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("advances").select("employee_id,advance_id,amount,paid_at,created_at,installments,repayments")
      .eq("status", "paid").order("created_at").order("advance_id").range(offset, offset + 499);
    if (error) throw error;
    for (const row of data || []) {
      if (dayOf(row.paid_at || row.created_at) > end) continue;
      const plan = advanceProgress(row);
      if (!plan.nextAmount || (row.repayments || []).some((r:any) => r.end >= end)) continue;
      if (taken?.(row.employee_id, String((row.repayments || []).at(-1)?.end || ""))) continue;
      (byEmployee[row.employee_id] ||= []).push({ advance_id: row.advance_id, amount: plan.nextAmount,
        installment: plan.paidCount + 1, installments: plan.installments, remaining: round(plan.remaining - plan.nextAmount) });
    }
    if (!data || data.length < 500) return byEmployee;
  }
}
function advanceFit(list: PaidAdvance[] | undefined, avail: number, settleIds: string[], details: PaidAdvance[]): number {
  let total = 0;
  for (const item of list || []) {
    if (item.final) {
      const take = round(Math.min(item.amount, round(avail) - total));
      if (take <= 0) break;
      total = round(total + take);
      settleIds.push(item.advance_id);
      details.push({ ...item, amount: take, remaining: round(item.amount - take) });
      continue;
    }
    const next = round(total + item.amount);
    if (next > round(avail)) break;
    total = next;
    settleIds.push(item.advance_id);
    details.push(item);
  }
  return total;
}
// ภาษีเงินได้บุคคลธรรมดา หัก ณ ที่จ่าย (ภ.ง.ด.1) — วิธีคำนวณแบบขยายทั้งปี (annualised)
// ตามประมวลรัษฎากร: นำเงินได้ต่องวดคูณจำนวนงวดทั้งปี หักค่าใช้จ่าย 50% (สูงสุด 100,000),
// ค่าลดหย่อนส่วนตัว (ตั้งค่าได้, ค่าเริ่มต้น 60,000) และเงินสมทบประกันสังคมทั้งปี (สูงสุดตามเพดานของปีนั้น เช่น 10,500 ในปี 2569),
// เข้าบัญชีอัตราภาษีขั้นบันได แล้วหารด้วยจำนวนงวดเพื่อได้ภาษีที่หักต่องวด.
// สำหรับลูกจ้างรายวัน/รายชั่วโมงที่รายได้ต่ำกว่าเกณฑ์ ผลลัพธ์คือ 0 บาท (ถูกต้องตามกฎหมาย).
const WHT_BRACKETS: [number, number][] = [
  [150000, 0], [150000, 0.05], [200000, 0.10], [250000, 0.15],
  [250000, 0.20], [1000000, 0.25], [3000000, 0.30], [Infinity, 0.35],
];
function progressiveAnnualTax(taxable: number): number {
  let tax = 0, rem = Math.max(0, taxable);
  for (const [size, rate] of WHT_BRACKETS) { if (rem <= 0) break; const amt = Math.min(rem, size); tax += amt * rate; rem -= amt; }
  return tax;
}
// periodGross/periodSso = ยอดของ"งวดนี้"; periodsPerYear = จำนวนงวดต่อปี (รายเดือน = 12).
function computePeriodWHT(periodGross: number, periodSso: number, personalAllowance: number, periodsPerYear: number, ssoYearCap = 9000): number {
  const annualIncome = Math.max(0, periodGross) * periodsPerYear;
  if (annualIncome <= 0) return 0;
  const expense = Math.min(annualIncome * 0.5, 100000);
  const annualSso = Math.min(Math.max(0, periodSso) * periodsPerYear, ssoYearCap);
  const taxable = annualIncome - expense - Math.max(0, personalAllowance) - annualSso;
  const annualTax = progressiveAnnualTax(taxable);
  return annualTax / periodsPerYear;
}
// advances (status 'paid') with their ids, oldest-first, per employee — for settlement
// ---------- login brute-force throttling ----------
const LOGIN_MAX_FAILS = 5, LOGIN_LOCK_MIN = 15;
async function loginLocked(id: string): Promise<boolean> {
  const { data } = await db.from("login_attempts").select("locked_until").eq("id", id).maybeSingle();
  return !!(data && data.locked_until && new Date(data.locked_until).getTime() > Date.now());
}
async function loginFailed(id: string) {
  const { data } = await db.from("login_attempts").select("fail_count").eq("id", id).maybeSingle();
  const fails = (data?.fail_count || 0) + 1;
  const locked = fails >= LOGIN_MAX_FAILS ? new Date(Date.now() + LOGIN_LOCK_MIN * 60000).toISOString() : null;
  await db.from("login_attempts").upsert({ id, fail_count: locked ? 0 : fails, locked_until: locked }, { onConflict: "id" });
}
async function loginCleared(id: string) { try { await db.from("login_attempts").delete().eq("id", id); } catch { /* ignore */ } }
// Opportunistic cleanup of dead rows (no cron needed for the basics).
async function pruneDeadSessions() {
  const oneDayAgo = new Date(Date.now() - 86400000).toISOString();
  const oneWeekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  try {
    // Active sessions and active device tokens remain necessary for login;
    // expired/revoked tokens are transient records and are discarded quickly.
    await db.from("admin_sessions").delete().lt("expires_at", nowISO());
    await db.from("admin_sessions").delete().eq("status", "revoked").lt("last_used_at", oneDayAgo);
    await db.from("mobile_access").delete().eq("status", "revoked").lt("last_used_at", oneDayAgo);
    await db.from("login_attempts").delete().lt("locked_until", nowISO());
    await db.from("employee_identity_requests").delete().neq("status", "pending").lt("reviewed_at", oneWeekAgo);
    await db.from("password_requests").delete().neq("status", "pending").lt("handled_at", oneWeekAgo);
    await db.from("data_reset_challenges").delete().neq("status", "pending").lt("created_at", oneDayAgo);
  } catch { /* ignore */ }
}

async function attendanceBefore(cutoff: string) {
  const rows: any[] = [];
  const pageSize = 1000;
  for (let start = 0; start < 50000; start += pageSize) {
    const { data, error } = await db.from("attendance_log").select("employee_id,event_type,event_time,latitude,longitude,accuracy,source,validity,review_status,note")
      .lt("event_time", cutoff).order("event_time", { ascending: true }).range(start, start + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
  throw new Error("มีข้อมูลเกิน 50,000 รายการ กรุณาแบ่งไฟล์สำรองเป็นรอบเล็กลง");
}

// ---------- payroll preview (ported from adminPreviewPayroll_) ----------
// Include only completed month ends within the pay period. The final three
// prior months are sufficient to establish the maximum four-month streak.
function bonusMonths(start: string, end: string, today: string, first = "2026-12-01") {
  const months: string[] = [];
  const cursor = new Date((start < first ? first : start.slice(0, 7) + "-01") + "T00:00:00Z");
  while (Number.isFinite(cursor.getTime())) {
    const month = cursor.toISOString().slice(0, 7);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    const last = new Date(cursor.getTime() - 86400000).toISOString().slice(0, 10);
    if (last > end || last >= today) break;
    months.push(month);
  }
  return months;
}

function pendingBonusMonth(start: string, end: string) {
  const today = todayISO();
  return end >= today && bonusMonths(start < today ? today : start, end, "9999-12-31").length > 0;
}

// Owner policy (2026-12-16): a month earns the bonus only with no late arrival
// AND no absence. Absent = a scheduled workday (not a day-off holiday, not in
// the future) with no attendance record and no approved leave.
// until is exclusive: today is not over, so a day without a check-in yet is not an absence.
type BonusAbsence = { workdays: Set<string>; offHolidays: Set<string>; leave: Record<string, Set<string>>; until: string };
async function bonusAbsenceInfo(from: string, until: string, settings: Record<string, string>): Promise<BonusAbsence> {
  const [hol, lv] = await Promise.all([
    db.from("holidays").select("date,name").gte("date", from).lte("date", until),
    db.from("leave_requests").select("employee_id,start_date,end_date").eq("status", "approved").gte("end_date", from).lte("start_date", until),
  ]);
  const leave: Record<string, Set<string>> = {};
  for (const r of lv.data || []) {
    const set = leave[r.employee_id] ||= new Set();
    for (let t = Date.parse(String(r.start_date) + "T00:00:00Z"); t <= Date.parse(String(r.end_date || r.start_date) + "T00:00:00Z"); t += 86400000) set.add(new Date(t).toISOString().slice(0, 10));
  }
  return {
    workdays: new Set(String(settings.workdays || "1,2,3,4,5").split(",").map(d => d.trim())),
    offHolidays: new Set((hol.data || []).filter((h: any) => String(h.name || "") !== "กำหนด OT รายวัน").map((h: any) => String(h.date))),
    leave, until,
  };
}
// Historical imports must never move the start date for other employees.
function bonusHistory(rows: any[]) {
  const starts = new Map<string, string>();
  let first = "2026-12-01";
  for (const row of rows) {
    if (!row.bonus_history_from) continue;
    starts.set(row.employee_id, row.bonus_history_from);
    if (row.bonus_history_from < first) first = row.bonus_history_from;
  }
  return { starts, first };
}
function bonusTotals(days: any[], months: string[], cutoff: number | ((id: string, date: string) => number), absence?: BonusAbsence, starts?: Map<string, string>) {
  const monthly = new Map<string, Map<string, number>>();
  const seen = new Map<string, Set<string>>();
  for (const day of days) {
    if (!day.inTs || day.date < (starts?.get(day.employeeId) ?? "2026-12-01")) continue;
    const key = day.date.slice(0, 7);
    const history = monthly.get(day.employeeId) || new Map<string, number>();
    const [h, m] = hhmm(day.inTs).split(":").map(Number);
    if (h * 60 + m > (typeof cutoff === "number" ? cutoff : cutoff(day.employeeId, day.date))) history.set(key, -1);
    else if (day.outTs > day.inTs && !history.has(key)) history.set(key, 1);
    monthly.set(day.employeeId, history);
    (seen.get(day.employeeId) || seen.set(day.employeeId, new Set()).get(day.employeeId)!).add(day.date);
  }
  if (absence) {
    for (const [id, history] of monthly) {
      for (const [key, value] of history) {
        if (value !== 1) continue;
        const last = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7), 0)).toISOString().slice(0, 10);
        for (let t = Date.parse(key + "-01T00:00:00Z"); ; t += 86400000) {
          const iso = new Date(t).toISOString().slice(0, 10);
          if (iso > last || iso >= absence.until) break;
          if (!absence.workdays.has(String(weekdayOf(iso))) || absence.offHolidays.has(iso)) continue;
          if (seen.get(id)?.has(iso) || absence.leave[id]?.has(iso)) continue;
          history.set(key, -2); break;
        }
      }
    }
  }
  const totals = new Map<string, number>();
  for (const [id, history] of monthly) {
    let amount = 0;
    for (const month of months) {
      const d = new Date(month + "-01T00:00:00Z");
      let streak = 0;
      while (streak < 4 && history.get(d.toISOString().slice(0, 7)) === 1) {
        streak++;
        d.setUTCMonth(d.getUTCMonth() - 1);
      }
      if (streak) amount += 200 + 100 * streak;
    }
    if (amount) totals.set(id, amount);
  }
  return totals;
}

async function payrollLogs(start: string, end: string, employeeId?: string) {
  const rows: any[] = [];
  for (;;) {
    let query = db.from("attendance_log").select("employee_id,event_type,event_time").eq("validity", "accepted")
      .gte("event_time", start + "T00:00:00+07:00").lte("event_time", end + "T23:59:59.999999+07:00")
      .order("event_time").order("id");
    if (employeeId) query = query.eq("employee_id",employeeId);
    const {data,error} = await query.range(rows.length, rows.length + 499);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 500) return { data: rows };
  }
}

function payrollDays(logs:any[]) {
  const byDay: Record<string, any> = {};
  logs.forEach((r: any) => {
    const day = dayOf(r.event_time), key = r.employee_id + "|" + day, t = new Date(r.event_time).getTime();
    const it = byDay[key] || { employeeId: r.employee_id, date: day, inTs: null, outTs: null };
    if (r.event_type === "check_in") it.inTs = it.inTs ? Math.min(it.inTs, t) : t;
    if (r.event_type === "check_out") it.outTs = it.outTs ? Math.max(it.outTs, t) : t;
    byDay[key] = it;
  });
  return byDay;
}
function bonusView(days:any[], date:string, settings:Record<string,string>, ids:string[], absence?: BonusAbsence, starts?: Map<string, string>, hired?: Map<string, string>) {
  const month = date.slice(0,7);
  const cutoff = (id:string, day:string) => lateAfter(settings,id,day);
  const totals = bonusTotals(days,[month],cutoff,absence,starts);
  const late = new Set(days.filter(d => {
    if (!d.inTs || !d.date.startsWith(month)) return false;
    const [hour,min] = hhmm(d.inTs).split(":").map(Number);
    return hour*60+min>cutoff(d.employeeId,d.date);
  }).map(d=>d.employeeId));
  const absentIds = new Set<string>(), partialIds = new Set<string>();
  // An open shift has not earned a bonus yet. Only elapsed scheduled
  // days without a check-in or approved leave establish an absence.
  if (absence) for (const id of ids) {
    if (totals.get(id) || late.has(id)) continue;
    const seen = new Set(days.filter(d => d.employeeId === id && d.inTs && d.date.startsWith(month)).map(d => d.date));
    if (!seen.size) continue;
    for (let t = Date.parse(month + "-01T00:00:00Z"); t < Date.parse(date); t += 86400000) {
      const iso = new Date(t).toISOString().slice(0,10);
      if (iso >= absence.until) break;
      if (absence.workdays.has(String(weekdayOf(iso))) && !absence.offHolidays.has(iso)
        && !seen.has(iso) && !absence.leave[id]?.has(iso)) {
        // Workdays before the first day of employment are not absences. The
        // month still earns nothing: the bonus starts with the first full month.
        (iso < (hired?.get(id) || "") ? partialIds : absentIds).add(id);
        break;
      }
    }
  }
  return ids.map(employeeId=>{
    const amount = totals.get(employeeId) || 0;
    return { employeeId, amount, level:amount ? amount/100-2 : 0, status:amount?"eligible":late.has(employeeId)?"late":absentIds.has(employeeId)?"absent":"waiting", partial:partialIds.has(employeeId) };
  });
}
async function bonusForToday(ids:string[], employeeId?:string) {
  const today=todayISO(), from=new Date(today.slice(0,7)+"-01T00:00:00Z");
  from.setUTCMonth(from.getUTCMonth()-3);
  const [logs,settings,employees,rules]=await Promise.all([
    payrollLogs(from.toISOString().slice(0,10),today,employeeId), settingsMap(),
    db.from("employees").select("employee_id,bonus_history_from").in("employee_id",ids),
    db.from("payroll_rules").select("*").in("employee_id",ids)
  ]);
  if (employees.error) throw new Error(employees.error.message);
  const { first, starts } = bonusHistory(employees.data || []);
  const startIso = from.toISOString().slice(0,10) < first ? first : from.toISOString().slice(0,10);
  const absence = await bonusAbsenceInfo(startIso, today, settings);
  return bonusView(Object.values(payrollDays(logs.data)),today,settings,ids,absence,starts,hireDates(rules.data || []));
}

async function previewPayroll(start: string, end: string, settleIds: string[] = [], whatIf: Record<string, string> = {}, group: PayGroup = "all", candidates: any[] = [], opts: { only?: string; forRun?: boolean } = {}) {
  const empRes = await db.from("employees").select("*");
  if (empRes.error) throw new Error(empRes.error.message);
  const { first, starts } = bonusHistory(empRes.data || []);
  const months = bonusMonths(start, end, todayISO(), first);
  const from = new Date((months[0] || "2026-12") + "-01T00:00:00Z");
  from.setUTCMonth(from.getUTCMonth() - 3);
  const lookback = from.toISOString().slice(0, 10);
  const bonusStart = lookback < first ? first : lookback;
  const [rulesRes, logsRes, otRes, settings, holMult, draftRes, adjustmentRes, leaveRes, holNameRes, pendLeaveRes, strayRes, unpaidAdvRes] = await Promise.all([
    db.from("payroll_rules").select("*"),
    payrollLogs(months.length && bonusStart < start ? bonusStart : start, end),
    db.from("time_requests").select("employee_id,requested_minutes,work_date,status,request_id").eq("request_type", "overtime").gte("work_date", start).lte("work_date", end),
    settingsMap(),
    holidayMultMap(start, end),
    // Optional until patch_payroll_draft_review.sql is applied.  Preview remains
    // usable during rollout; save will clearly report the missing migration.
    db.from("payroll_draft_adjustments").select("*").eq("period_start", start).eq("period_end", end),
    db.from("payroll_adjustments").select("*").eq("target_start", start).eq("target_end", end).eq("status", "pending"),
    db.from("leave_requests").select("request_id,employee_id,leave_type,start_date,end_date").eq("status", "approved").gte("end_date", start.slice(0, 4) + "-01-01").lte("start_date", end),
    db.from("holidays").select("date,name").gte("date", start).lte("date", end),
    // Things that change this run's money but are not in it yet.
    db.from("leave_requests").select("request_id,employee_id,leave_type,start_date,end_date,reason").eq("status", "pending").gte("end_date", start).lte("start_date", end),
    db.from("payroll_adjustments").select("adjustment_id,employee_id,target_start,target_end,adjustment_type,amount,reason").eq("status", "pending").lte("target_start", end).gte("target_end", start),
    db.from("advances").select("advance_id,employee_id,amount").eq("status", "approved"),
  ]);
  for (const res of [pendLeaveRes, strayRes, unpaidAdvRes, otRes, logsRes, draftRes, adjustmentRes, leaveRes, holNameRes]) if (res.error) throw new Error(res.error.message);
  const holidayDays = new Set(Object.keys(holMult));
  // Real day-off holidays (a "กำหนด OT รายวัน" row only sets an OT rate).
  const offHolidays = new Set((holNameRes.data || []).filter((h: any) => String(h.name || "") !== "กำหนด OT รายวัน").map((h: any) => String(h.date)));
  // Shop decision (2026-12-24): daily staff are paid one day's wage for every
  // company holiday that falls on a workday, whether or not they come in.
  // Coming in adds no second day's wage. Not outsource, hourly or monthly.
  const outsourced = new Set((empRes.data || []).filter((e: any) => e.employment_type === "outsource").map((e: any) => e.employee_id));
  const payWorkdays = new Set(String(settings.workdays || "1,2,3,4,5").split(",").map((x) => x.trim()));
  const paidHoliday = (id: string, date: string, rule: any) => lc(rule?.pay_basis) === "daily" && !outsourced.has(id) && offHolidays.has(date) && payWorkdays.has(String(weekdayOf(date)));
  // Resignation: paid up to last_work_date in the period that contains it,
  // even after being deactivated; nothing in later periods.
  const lastDay: Record<string, string> = {};
  (empRes.data || []).forEach((e: any) => { if (e.last_work_date) lastDay[e.employee_id] = String(e.last_work_date).slice(0, 10); });
  // Preview only (resignation dialog): try a last working day before saving it.
  for (const [id, d] of Object.entries(whatIf)) if (/^\d{4}-\d{2}-\d{2}$/.test(d)) lastDay[id] = d;
  const activeEmp = new Set((empRes.data || []).filter((e: any) => {
    const lwd = lastDay[e.employee_id];
    if (lwd) return lwd >= start;
    return String(e.status || "active").toLowerCase() === "active";
  }).map((e: any) => e.employee_id));
  const completeDaysByEmp: Record<string, Set<string>> = {};
  const ruleBy: Record<string, any> = {};
  if (rulesRes.error) throw new Error(rulesRes.error.message);
  const timelines = new Map<string, any[]>();
  const rate = (id:string, date:string) => rateOn(timelines.get(id) || [], date);
  const monthly = new Map<string,number>();
  const shortDeductions = new Map<string,number>(), lateDeductions = new Map<string,number>();
  const unpaidAmounts = new Map<string,number>(), unpaidCounts = new Map<string,number>();
  for (const row of rulesRes.data || []) {
    const id = row.employee_id, versions = payTimeline(row);
    timelines.set(id, versions);
    const last = rate(id,end);
    if (!last) continue;
    ruleBy[id] = last;
    // Weight the existing range formula by calendar days at each rate. A
    // single rate must give the same result even for custom cross-month runs.
    const from = Date.parse(start), until = Date.parse(end) + 86400000;
    let stop = lastDay[id] && lastDay[id] < end ? Date.parse(lastDay[id]) + 86400000 : until;
    for (const active of versions) {
      const begin = active.effective_from ? Math.max(from, Date.parse(active.effective_from)) : from;
      if (begin >= stop) continue;
      if (active.pay_basis === "monthly") {
        const full = monthlyBaseForRange(num(active.base_rate), num(active.days_per_month)||30, start, end);
        monthly.set(id,(monthly.get(id)||0) + full * ((stop - begin) / (until - from)));
      }
      stop = begin;
      if (stop === from) break;
    }
  }
  const byDay = payrollDays(logsRes.data);
  const historyDays = Object.values(byDay);
  for (const key of Object.keys(byDay)) if (byDay[key].date < start) delete byDay[key];
  const result: Record<string, any> = {};
  const incompleteByEmp: Record<string, number> = {};
  // Short-day policy for days worked under the standard shift (e.g. < 8h):
  //   "none"        — pay the day as before (default; no behaviour change)
  //   "deduct_wage" — prorate the day's base pay by hours actually worked
  //   "trim_ot"     — keep full base pay, but cancel OT up to the shortfall so
  //                   overtime cannot offset an unfinished regular day
  // Set company-wide in Settings (key payroll_shortfall_policy). Per-day
  // shortfall is tracked on every line for the Timesheet review, regardless of
  // the chosen policy.
  const shortfallPolicy = shortfallPolicyOf(settings.payroll_shortfall_policy);
  // Company attendance policy: completed late arrivals are converted to an
  // absence-equivalent day using the owner-configured threshold. Keep this
  // server-side so APK and Admin cannot calculate it differently.
  // Customer 2026-12-25: a late arrival costs the month's attendance bonus, not
  // wages. Charging the late minutes too is opt-in (late_deduct_wage = "true").
  const lateCharged = lc(settings.late_deduct_wage) === "true";
  // Customer 2026-12-29: each day a salaried person is absent costs half a
  // day's pay; approved leave of any kind costs nothing. absence_deduct_wage
  // "true" charges whole days and leave past the quota, "false" charges nothing.
  // A whole month with no work and no leave at all is still unpaid.
  const absenceCharged = lc(settings.absence_deduct_wage) === "true", absenceHalf = !absenceCharged && lc(settings.absence_deduct_wage) !== "false";
  const wholeMonthRun = start.slice(8) === "01" && end === monthEnd(end.slice(0, 7));
  const lateAbsenceThreshold = Math.min(31, Math.max(1, Math.floor(num(settings.late_absence_days) || 4)));
  Object.values(byDay).forEach((it: any) => {
    if (!it.inTs || !it.outTs || it.outTs <= it.inTs) { incompleteByEmp[it.employeeId] = (incompleteByEmp[it.employeeId] || 0) + 1; return; }
    const rule = rateOn(timelines.get(it.employeeId) || [], it.date); if (!rule) return;
    (completeDaysByEmp[it.employeeId] = completeDaysByEmp[it.employeeId] || new Set()).add(it.date);
    const line = result[it.employeeId] || { employeeId: it.employeeId, regularMinutes: 0, workDays: 0, otMinutes: 0, baseGross: 0, otGross: 0, shortfallMinutes: 0, shortDays: 0, shortfallDeduction: 0, otTrimmedMinutes: 0, lateDays: 0, lateAbsenceDays: 0, lateAbsenceDeduction: 0 };
    const basis = lc(rule.pay_basis), rate = num(rule.base_rate), std = (num(rule.standard_hours) || 8) * 60;
    const minutes = Math.round((it.outTs - it.inTs) / 60000);
    const workedReg = Math.min(minutes, std);
    const shortfall = Math.max(0, std - minutes);
    const checkInParts = hhmm(it.inTs).split(":");
    const checkInMinute = (Number(checkInParts[0]) || 0) * 60 + (Number(checkInParts[1]) || 0);
    const lateFrom = lateAfter(settings, it.employeeId, it.date), isLate = checkInMinute > lateFrom;
    line.workDays += 1; line.regularMinutes += workedReg;
    if (isLate) { line.lateDays += 1; line.lateMinutes = (line.lateMinutes || 0) + Math.max(0, checkInMinute - lateFrom); }
    if (shortfall > 0) { line.shortfallMinutes += shortfall; line.shortDays += 1; }
    if (basis === "monthly" && shortfallPolicy === "deduct_wage") {
      shortDeductions.set(it.employeeId,(shortDeductions.get(it.employeeId)||0)+monthlyDaily(rule)*shortfall/std);
    }
    // The holiday is paid in full anyway, so coming in late must not cost money.
    const holidayWage = paidHoliday(it.employeeId, it.date, rule);
    if (lateCharged && isLate && !holidayWage && basis !== "hourly" && shortfallPolicy !== "deduct_wage") {
      const minutesLate = checkInMinute - lateFrom;
      lateDeductions.set(it.employeeId,(lateDeductions.get(it.employeeId)||0)+minutesLate*(basis==="monthly"?monthlyDaily(rule):rate)/std);
    }
    if (basis === "daily") {
      const full = rate;
      const dayPay = (!holidayWage && shortfallPolicy === "deduct_wage" && shortfall > 0 && std > 0) ? rate * (workedReg / std) : rate;
      line.baseGross += dayPay;
      if (dayPay < full) line.shortfallDeduction += (full - dayPay);
    } else if (basis === "hourly") {
      line.baseGross += (workedReg / 60) * rate; // hourly already pays only worked time
    }
    result[it.employeeId] = line;
  });
  // Every ACTIVE monthly employee gets a line even with no attendance at all,
  // so absence is deducted instead of the person silently dropping out.
  Object.values(ruleBy).forEach((r: any) => {
    if (!monthly.has(r.employee_id) || !activeEmp.has(r.employee_id) || result[r.employee_id]) return;
    result[r.employee_id] = { employeeId: r.employee_id, regularMinutes: 0, workDays: 0, otMinutes: 0, baseGross: 0, otGross: 0, shortfallMinutes: 0, shortDays: 0, shortfallDeduction: 0, otTrimmedMinutes: 0, lateDays: 0, lateAbsenceDays: 0, lateAbsenceDeduction: 0 };
  });
  Object.values(result).forEach((line: any) => {
    if (!monthly.has(line.employeeId)) return;
    line.baseGross += round(monthly.get(line.employeeId)!);
    const ded = shortDeductions.get(line.employeeId) || 0;
    if (ded > 0) {
      line.baseGross = Math.max(0, line.baseGross - ded);
      line.shortfallDeduction += ded;
    }
  });
  // When late_deduct_wage is on, late arrivals beyond the daily grace are charged by the ACTUAL minutes
  // missed, prorated against the standard shift — never as a whole absent day.
  // Deducting more than the unworked time (the old "N lates = 1 absent day"
  // rule) risks Labour Protection Act s.76. When the shortfall policy already
  // pays strictly by worked minutes (deduct_wage), lateness is captured there,
  // so no separate late charge is applied (avoids double counting).
  Object.values(result).forEach((line: any) => {
    const r = ruleBy[line.employeeId]; if (!r) return;
    line.lateAbsenceDays = 0; // deprecated: lateness is now prorated per minute
    const lateMin = Math.max(0, Math.round(line.lateMinutes || 0));
    line.lateMinutes = lateMin;
    const deduction = Math.min(Math.max(0,line.baseGross), round(lateDeductions.get(line.employeeId)||0));
    line.baseGross -= deduction;
    line.lateAbsenceDeduction = deduction;
  });
  // Statutory PAID leave (sick / personal / vacation within the annual quota)
  // pays the day's base wage for daily & hourly staff — monthly staff already
  // receive full base pay. Over-quota days and unspecified ("other") leave are
  // unpaid. Only scheduled workdays in the period are counted.
  {
    const yearStart = start.slice(0, 4) + "-01-01";
    if (leaveRes.error) throw leaveRes.error;
    const holidays = await leaveHolidays(yearStart, end);
    const inPeriod: Record<string, Partial<Record<ReturnType<typeof leaveType>, string[]>>> = {};
    const leaveDatesByEmp: Record<string, Set<string>> = {};
    for (const row of leaveRes.data || []) {
      const dates = leaveDates(row.start_date, row.end_date || row.start_date, yearStart, end, settings, holidays);
      if (!dates.length) continue;
      const employee = inPeriod[row.employee_id] ||= {};
      (employee[leaveType(row.leave_type || "")] ||= []).push(...dates);
      const periodDates = leaveDatesByEmp[row.employee_id] ||= new Set();
      dates.filter(date => date >= start).forEach(date => periodDates.add(date));
    }
    Object.keys(inPeriod).forEach((emp) => {
      const rule = ruleBy[emp]; if (!rule) return;
      const line = result[emp] || { employeeId: emp, regularMinutes: 0, workDays: 0, otMinutes: 0, baseGross: 0, otGross: 0, shortfallMinutes: 0, shortDays: 0, shortfallDeduction: 0, otTrimmedMinutes: 0, lateDays: 0, lateAbsenceDays: 0, lateAbsenceDeduction: 0 };
      let paidDays = 0, unpaidDays = 0, kept = 0;
      for (const [type, dates] of Object.entries(inPeriod[emp])) {
        const { paid, unpaid } = classifyLeaveDays(dates, type as ReturnType<typeof leaveType>, settings, start, (date, eligible) => {
          const active = rate(emp,date);
          if (!active) return;
          if (active.pay_basis === "monthly") {
            if (!eligible && !absenceCharged) kept += 1;
            else if (!eligible) {
              unpaidAmounts.set(emp,(unpaidAmounts.get(emp)||0)+monthlyDaily(active));
              unpaidCounts.set(emp,(unpaidCounts.get(emp)||0)+1);
            }
          } else if (eligible) {
            line.baseGross += num(active.base_rate)*(active.pay_basis==="hourly"?(num(active.standard_hours)||8):1);
          }
        });
        paidDays += paid;
        unpaidDays += unpaid;
      }
      paidDays += kept; unpaidDays -= kept;
      if (!paidDays && !unpaidDays) return;
      line.paidLeaveDays = (line.paidLeaveDays || 0) + paidDays;
      line.unpaidLeaveDays = (line.unpaidLeaveDays || 0) + unpaidDays;
      result[emp] = line;
    });
    // Monthly absence: each scheduled workday up to today (not a day-off
    // holiday) with no complete attendance, no incomplete record (those block
    // the lock and are reviewed in Timesheet) and no approved leave is an
    // absent day, plus over-quota (unpaid) leave days. Deduct salary ÷
    // days_per_month per absent day.
    const today = todayISO();
    const workdaySet = new Set(String(settings.workdays || "1,2,3,4,5").split(",").map(day => day.trim()));
    const incompleteDates: Record<string, Set<string>> = {};
    Object.values(byDay).forEach((it: any) => { if (!it.inTs || !it.outTs || it.outTs <= it.inTs) (incompleteDates[it.employeeId] = incompleteDates[it.employeeId] || new Set()).add(it.date); });
    Object.values(result).forEach((line: any) => {
      if (!monthly.has(line.employeeId)) return;
      let absenceCost = unpaidAmounts.get(line.employeeId)||0;
      let scheduled = 0, absent = 0, absentScheduled = 0;
      for (let t = new Date(start + "T00:00:00Z").getTime(); ; t += 86400000) {
        const iso = new Date(t).toISOString().slice(0, 10);
        if (iso > end) break;
        if (!workdaySet.has(String(weekdayOf(iso))) || offHolidays.has(iso)) continue;
        if (lastDay[line.employeeId] && iso > lastDay[line.employeeId]) continue;
        const active = rate(line.employeeId,iso);
        if (active?.pay_basis !== "monthly") continue;
        scheduled += 1;
        // Today is not over: no check-in yet is not an absence.
        if (iso >= today) continue;
        if (completeDaysByEmp[line.employeeId]?.has(iso) || incompleteDates[line.employeeId]?.has(iso) || leaveDatesByEmp[line.employeeId]?.has(iso)) continue;
        absent += 1; absentScheduled += 1;
        // Half days are rounded one by one, so slips for parts of a month add up.
        absenceCost += absenceCharged ? monthlyDaily(active) : absenceHalf ? round(monthlyDaily(active) / 2) : 0;
      }
      // Owner policy (2026-12-16): absent on every scheduled workday of the
      // period (no work, no leave, nothing incomplete) earns no base pay. The
      // per-day deduction alone would still pay the weekly days off.
      if (scheduled > 0 && absentScheduled === scheduled) { if (absenceCharged || wholeMonthRun) absenceCost = Math.max(absenceCost, line.baseGross); line.wholePeriodAbsent = true; }
      absent += unpaidCounts.get(line.employeeId)||0;
      const ded = Math.min(Math.max(0, line.baseGross), round(absenceCost));
      line.scheduledDays = scheduled;
      line.absentDays = absent;
      line.absenceDeduction = ded;
      line.absenceHalf = absenceHalf && ded > 0 && !(line.wholePeriodAbsent && wholeMonthRun);
      line.baseGross -= ded;
    });
  }
  for (const id of Object.keys(ruleBy)) {
    if (!activeEmp.has(id)) continue;
    let days = 0, pay = 0;
    for (const date of offHolidays) {
      if (date < start || date > end) continue;
      const active = rate(id, date);
      if (!paidHoliday(id, date, active) || completeDaysByEmp[id]?.has(date) || (lastDay[id] && date > lastDay[id])) continue;
      days += 1; pay += num(active.base_rate);
    }
    if (!days) continue;
    const line = result[id] ||= { employeeId: id, regularMinutes: 0, workDays: 0, otMinutes: 0, baseGross: 0, otGross: 0, shortfallMinutes: 0, shortDays: 0, shortfallDeduction: 0, otTrimmedMinutes: 0, lateDays: 0, lateAbsenceDays: 0, lateAbsenceDeduction: 0 };
    line.baseGross += pay; line.holidayPay = round(pay); line.holidayPayDays = days;
  }
  const issues: {employeeId:string, message:string}[] = [];
  const flag = (employeeId:string, message:string) => issues.push({employeeId,message});
  for (const it of Object.values(byDay) as any[]) {
    if (!activeEmp.has(it.employeeId) || lastDay[it.employeeId] && it.date > lastDay[it.employeeId])
      flag(it.employeeId, it.date + " มีเวลานอกช่วงจ้าง · ตรวจสถานะและวันสิ้นสุดงาน");
    else if (!rate(it.employeeId,it.date)) flag(it.employeeId,it.date+" ไม่มีค่าจ้างที่มีผล");
  }
  // Clock times on an approved leave day would pay (or deduct) the day twice.
  const leaveClash: any[] = [];
  for (const it of Object.values(byDay) as any[]) {
    const lv = (leaveRes.data || []).find((r: any) => r.employee_id === it.employeeId && r.start_date <= it.date && (r.end_date || r.start_date) >= it.date);
    if (!lv) continue;
    leaveClash.push({ employeeId: it.employeeId, date: it.date, requestId: lv.request_id, leaveType: lv.leave_type || "ลา", startDate: lv.start_date, endDate: lv.end_date || lv.start_date });
    flag(it.employeeId, it.date + " มีทั้งเวลาทำงานและใบลา · ลบอย่างใดอย่างหนึ่ง");
  }
  const approved = (otRes.data || []).filter((x:any)=>x.status==="approved" && !candidates.some(c=>c.request_id===x.request_id));
  const minutesByDay = new Map<string,number>();
  const scheduled = new Set((settings.workdays || "1,2,3,4,5").split(",").map(x=>x.trim()));
  for (const r of [...approved,...candidates]) {
    const id=r.employee_id, date=r.work_date, key=id+"|"+date;
    const day=byDay[key], rule=rate(id,date);
    const total=(minutesByDay.get(key)||0)+num(r.requested_minutes);
    minutesByDay.set(key,total);
    const off=offHolidays.has(date)||!scheduled.has(String(weekdayOf(date)));
    const after=off?0:Date.parse(date+"T"+shiftOn(settings,id,date).end.slice(0,5)+":00+07:00");
    const limit=day?.inTs && day.outTs ? Math.max(0,Math.floor((day.outTs-Math.max(day.inTs,after))/60000)):0;
    let why="";
    if(!activeEmp.has(id)||lastDay[id]&&date>lastDay[id]) why=lastDay[id]&&date>lastDay[id]?"หลังวันทำงานวันสุดท้าย "+lastDay[id]:"พนักงานถูกปิดใช้งานอยู่ · เปิดใช้งานที่หน้าพนักงานก่อน";
    else if(!rule) why="ค่าจ้างยังไม่มีผลในวันนี้ · แก้วันที่ค่าจ้างเริ่มมีผลให้ครอบคลุมวันนี้ก่อน";
    else if(!rule?.ot_enabled || !(otHourly(rule)>0)) why="ปิดสิทธิ OT หรือไม่มีอัตรา";
    else if(!(resolveOtMultiplier(date,holMult,holidayDays.has(date),settings,rule)>0)) why="ยังไม่เปิด OT วันหยุด";
    else if(!(total<=limit) || !(num(r.requested_minutes)>0)) why="OT รวม "+total+" นาที เกินเวลาที่ตรวจได้ "+limit+" นาที";
    if(why) {
      if(candidates.includes(r)) throw new Error(id+" "+date+" · "+why);
      flag(id,date+" · "+why);
    }
  }
  const otDay = new Map<string, number>();
  approved.forEach((r: any) => {
    const rule = rate(r.employee_id,r.work_date); if (!rule) return;
    const line = result[r.employee_id] || { employeeId: r.employee_id, regularMinutes: 0, workDays: 0, otMinutes: 0, baseGross: 0, otGross: 0, shortfallMinutes: 0, shortDays: 0, shortfallDeduction: 0, otTrimmedMinutes: 0, lateDays: 0, lateAbsenceDays: 0, lateAbsenceDeduction: 0 };
    const mult = rule.ot_enabled
      ? resolveOtMultiplier(r.work_date, holMult, holidayDays.has(r.work_date), settings, rule)
      : 0;
    // Whole hours are counted on the day's total, so 30 + 30 minutes is one hour.
    const dayKey = r.employee_id + "|" + r.work_date, before = otDay.get(dayKey) || 0, asked = before + num(r.requested_minutes);
    otDay.set(dayKey, asked);
    const m = otCounted(asked, settings) - otCounted(before, settings);
    // A request on a holiday closed by the owner stays visible in Timesheet
    // but contributes no money or OT minutes to the payroll run.
    if (mult > 0) { line.otMinutes += m; line.otGross += (m / 60) * otPerHour(rule, mult, settings); }
    result[r.employee_id] = line;
  });
  (adjustmentRes.data || []).forEach((r: any) => {
    const line = result[r.employee_id] || { employeeId: r.employee_id, regularMinutes: 0, workDays: 0, otMinutes: 0, baseGross: 0, otGross: 0, shortfallMinutes: 0, shortDays: 0, shortfallDeduction: 0, otTrimmedMinutes: 0, lateDays: 0, lateAbsenceDays: 0, lateAbsenceDeduction: 0 };
    if (r.adjustment_type === "earning") line.adjustment_earnings = (line.adjustment_earnings || 0) + num(r.amount);
    else line.adjustment_deductions = (line.adjustment_deductions || 0) + num(r.amount);
    // Each extra item (e.g. an outsource event fee) is listed on the slip/bill.
    (line.adjustmentItems = line.adjustmentItems || []).push({ type: r.adjustment_type === "earning" ? "earning" : "deduction", amount: round(num(r.amount)), label: String(r.reason || "").slice(0, 120), id: r.adjustment_id });
    result[r.employee_id] = line;
  });
  // Recurring items (owner 2026-12-21): e.g. position allowance or phone
  // allowance added to every run of that employee automatically. Stored as a
  // JSON list in settings.recurring_items; only employees already in the run.
  const only = opts.only || "", onlyWeekly = !!only && ((settings.daily_weekly_pay === "true" && (outsourced.has(only) || lc(ruleBy[only]?.pay_basis) === "daily")) || settings.pay_frequency === "weekly");
  const onlyDue = only ? itemDueDays(start, end, onlyWeekly ? "week" : settings.pay_frequency === "semimonthly" ? "half" : "month", lastDay[only] || "") : [];
  for (const it of recurringItems(settings)) {
    const line = result[it.employeeId]; if (!line || !it.active) continue;
    if (it.startDate && end < it.startDate) continue;
    if (it.endDate && start > it.endDate) continue;
    const times = only ? onlyDue.filter((x) => !(it.startDate && x.to < it.startDate) && !(it.endDate && x.from > it.endDate)).length : 1;
    if (!times) continue;
    const amount = round(it.amount * times);
    if (it.type === "earning") line.adjustment_earnings = (line.adjustment_earnings || 0) + amount;
    else line.adjustment_deductions = (line.adjustment_deductions || 0) + amount;
    (line.adjustmentItems = line.adjustmentItems || []).push({ type: it.type, amount, label: it.label + (times > 1 ? " × " + times : ""), id: "", recurring: it.id });
  }
  // trim_ot: cancel OT up to each employee's total shortfall for the period.
  if (shortfallPolicy === "trim_ot") {
    Object.values(result).forEach((line: any) => {
      const sf = line.shortfallMinutes || 0;
      if (sf > 0 && line.otMinutes > 0) {
        const keep = Math.max(0, line.otMinutes - sf);
        const ratio = line.otMinutes > 0 ? keep / line.otMinutes : 0;
        line.otTrimmedMinutes = line.otMinutes - keep;
        line.otGross = line.otGross * ratio;
        line.otMinutes = keep;
      }
    });
  }
  // One installment per normal pay cycle, however many slips it is cut into. A
  // leaver's last slip still settles everything.
  const cycleOf = (d: string) => onlyWeekly ? nextISO(d, -((weekdayOf(d) + 6) % 7)) : d.slice(0, 7) + (settings.pay_frequency === "semimonthly" && d.slice(8) > "15" ? "b" : "");
  const leaving = !!only && !!lastDay[only] && lastDay[only] >= start && lastDay[only] <= end;
  const outstanding = await outstandingAdvances(end, only && !leaving ? (id, last) => id === only && !!last && cycleOf(last) === cycleOf(end) : undefined);
  // Last pay of a resigning employee settles everything left on each advance
  // (as far as the pay covers), not just one installment.
  for (const [emp, lwd] of Object.entries(lastDay)) {
    if (lwd < start || lwd > end || !outstanding[emp]) continue;
    outstanding[emp] = outstanding[emp].map(it => ({ ...it, amount: round(it.amount + it.remaining), remaining: 0, final: true }));
  }
  // Company policy (2026-12-16): daily-paid staff are not charged SSO unless
  // the owner turns sso_daily_enabled on.
  const ssoEnabled = settings.sso_enabled === "true", ssoRate = num(settings.sso_rate) || 5, ssoCap = num(settings.sso_cap) || 750;
  // ภาษีหัก ณ ที่จ่าย: เปิดโดยปริยาย (ปิดได้ด้วย wht_enabled="false"); ค่าลดหย่อนส่วนตัวตั้งค่าได้.
  // งวดรายเดือน = 12 งวด/ปี; รายได้ต่ำกว่าเกณฑ์จะได้ภาษี 0 บาทโดยอัตโนมัติ.
  const whtEnabled = settings.wht_enabled !== "false";
  const whtPersonalAllowance = settings.wht_personal_allowance != null ? num(settings.wht_personal_allowance) : 60000;
  // Statutory caps are monthly. A part-month run (twice-monthly pay, custom
  // range) gets the SSO cap for its share of each calendar month, so the runs
  // of one month never exceed the cap together, and WHT is annualised by the
  // run length instead of always x12.
  const runDays = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  let monthShare = 0, fullMonths = 0;
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) {
    const d = new Date(t), dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    monthShare += 1 / dim;
    if (d.getUTCDate() === dim && t - (dim - 1) * 86400000 >= Date.parse(start)) fullMonths += 1;
  }
  monthShare = Math.round(monthShare * 1e6) / 1e6;
  // Auto (default): each day carries its own month's statutory cap, so a run
  // across a year boundary uses both. Manual: the fixed setting, pro-rated.
  const ssoAuto = settings.sso_cap_auto !== "false";
  let runSsoCap = ssoCap * monthShare;
  if (ssoAuto) {
    runSsoCap = 0;
    for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) {
      const d = new Date(t), dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      runSsoCap += ssoStatutoryCap(d.toISOString().slice(0, 10)) / dim;
    }
    runSsoCap = Math.round(runSsoCap * 1e6) / 1e6;
  }
  const isWholeMonths = fullMonths > 0 && Math.abs(monthShare - fullMonths) < 1e-6;
  const whtPeriodsPerYear = num(settings.wht_periods_per_year) || (isWholeMonths ? 12 / fullMonths : 12 / Math.max(monthShare, 1e-6));
  const draftByEmployee: Record<string, any> = {};
  (draftRes.data || []).forEach((r: any) => (draftByEmployee[r.employee_id] = r));
  // Incomplete pairs are evidence for Timesheet, never paid work. Keep every
  // record visible for audit, but exclude the date before any payroll amount
  // is calculated or a payslip is issued.
  const incompleteDays = Object.values(byDay).filter((it: any) => !it.inTs || !it.outTs || it.outTs <= it.inTs).map((it: any) => ({
    employeeId: it.employeeId, date: it.date,
    issue: !it.inTs ? "no_checkin" : !it.outTs ? "no_checkout" : "invalid_time",
  }));
  const autoExcludedIncompleteDays = incompleteDays.map((day: any) => ({ ...day, payrollTreatment: "excluded" }));
  const bonusAbsence = months.length ? await bonusAbsenceInfo(bonusStart, end < todayISO() ? new Date(Date.parse(end + "T00:00:00Z") + 86400000).toISOString().slice(0, 10) : todayISO(), settings) : undefined;
  const bonuses = bonusTotals(historyDays, months, (id, date) => lateAfter(settings, id, date), bonusAbsence, starts);
  for (const id of bonuses.keys()) {
    if (!result[id] && activeEmp.has(id) && ruleBy[id]) {
      result[id] = { employeeId: id, workDays: 0, regularMinutes: 0, otMinutes: 0, baseGross: 0, otGross: 0 };
    }
  }
  // Outsource staff are paid in their own run (bill, 3% WHT, no SSO).
  // Monthly runs include daily staff unless weekly pay is on.
  const outsourceIds = new Set((empRes.data || []).filter((e: any) => e.employment_type === "outsource").map((e: any) => e.employee_id));
  const whtRateBy: Record<string, number> = {};
  (empRes.data || []).forEach((e: any) => { whtRateBy[e.employee_id] = e.outsource_wht_rate == null ? 3 : num(e.outsource_wht_rate); });
  const weeklyOn = settings.daily_weekly_pay === "true";
  const groupHas = (id: string) => {
    if (group === "all") return true;
    const out = outsourceIds.has(id);
    if (group === "outsource") return out;
    if (out) return false;
    const daily = lc(ruleBy[id]?.pay_basis) === "daily";
    return group === "daily" ? daily : (!daily || !weeklyOn);
  };
  // People already paid by their own slip for some of these days (owner
  // 2026-12-25) are left out of the group's run; the rest of their days are
  // issued the same way, one person at a time.
  const paidApart = opts.forRun && !only ? (await personRuns(start, end)).filter((x) => groupHas(x.employeeId)) : [];
  const apart = new Set(paidApart.map((x) => x.employeeId));
  // Days of theirs that still have money to pay: every day of a salary, or a
  // day with clock times, leave or holiday pay for everybody else, and the
  // month's last day when an attendance bonus is due on it.
  const apartLeft = [...apart].filter((id) => activeEmp.has(id)).map((id) => {
    const spans: { start: string; end: string }[] = [];
    for (let d = start; d <= end && !(lastDay[id] && d > lastDay[id]); d = nextISO(d)) {
      const rule = rate(id, d);
      if (!rule || paidApart.some((x) => x.employeeId === id && x.startDate <= d && x.endDate >= d)) continue;
      if (lc(rule.pay_basis) !== "monthly" && !byDay[id + "|" + d] && !(d === monthEnd(d.slice(0, 7)) && (bonuses.get(id) || 0) > 0) && !paidHoliday(id, d, rule) && !(leaveRes.data || []).some((x: any) => x.employee_id === id && x.start_date <= d && (x.end_date || x.start_date) >= d)) continue;
      const last = spans[spans.length - 1];
      if (last && nextISO(last.end) === d) last.end = d; else spans.push({ start: d, end: d });
    }
    return { employeeId: id, spans };
  }).filter((x) => x.spans.length);
  const inGroup = (id: string) => only ? id === only : groupHas(id) && !apart.has(id);
  // One person's slip may end today, but only when today is really over.
  if (only && end === todayISO() && !completeDaysByEmp[only]?.has(end)) {
    const onLeave = (leaveRes.data || []).some((x: any) => x.employee_id === only && x.start_date <= end && (x.end_date || x.start_date) >= end);
    if (incompleteDays.some((d: any) => d.employeeId === only && d.date === end) || (scheduled.has(String(weekdayOf(end))) && !offHolidays.has(end) && !onLeave && !(lastDay[only] && lastDay[only] < end)))
      flag(only, end + " วันนี้ยังทำงานไม่จบ · เลือกถึงเมื่อวาน");
  }
  // Pay type changed inside this range (QA 2026-12-21): the run's group is
  // chosen by the type on the end date, so the other part could be paid twice
  // or never. Lock refuses; the admin splits the run at the change date.
  const basisChanges: any[] = [];
  Object.keys(ruleBy).forEach((id) => {
    if (!inGroup(id)) return;
    let prev = "";
    for (let t = Date.parse(start + "T00:00:00Z"); t <= Date.parse(end + "T00:00:00Z"); t += 86400000) {
      const iso = new Date(t).toISOString().slice(0, 10), b = lc(rate(id, iso)?.pay_basis);
      if (prev && b && b !== prev) { basisChanges.push({ employeeId: id, date: iso, from: prev, to: b }); break; }
      if (b) prev = b;
    }
  });
  for(const id of Object.keys(result)) if(!activeEmp.has(id)&&!issues.some(i=>i.employeeId===id)) flag(id,"ปิดใช้งาน · ตรวจวันสิ้นสุดงาน");
  const prepaidBy = await prepaidFor(settings, start, end);
  // Money already sent to somebody this run would leave out must not vanish.
  for (const [id, sent] of prepaidBy) if (sent.paid > 0 && inGroup(id) && !activeEmp.has(id) && !issues.some((i) => i.employeeId === id)) flag(id, "โอนเงินเดือนนี้ไปแล้ว " + sent.paid.toLocaleString("th-TH") + " บาท แต่ถูกปิดใช้งาน · เปิดใช้งานแล้วใส่วันทำงานวันสุดท้ายก่อน");
  // Past workdays on which nobody at all clocked in: usually a shop holiday
  // that was never entered, which would count as an absence for everyone.
  const quietDays: string[] = [], anyone = new Set(Object.values(byDay).filter((it: any) => it.inTs || it.outTs).map((it: any) => it.date)), seenDays = [...anyone].sort();
  if (anyone.size) for (let d = start; d <= end && d < todayISO(); d = nextISO(d))
    if (d > seenDays[0] && scheduled.has(String(weekdayOf(d))) && !offHolidays.has(d) && !anyone.has(d)) quietDays.push(d);
  // Social security and tax are monthly. When one person's month is cut into
  // several slips, each slip takes what the month so far owes less what the
  // other slips took, so together they equal one month-end slip.
  const before = { base: 0, gross: 0, sso: 0, wht: 0, share: 0 };
  if (only && start.slice(0, 7) === end.slice(0, 7)) {
    const month = start.slice(0, 7), mine = (await personRuns(month + "-01", monthEnd(month))).filter((x) => x.employeeId === only && x.startDate.slice(0, 7) === month && x.endDate.slice(0, 7) === month && (x.endDate < start || x.startDate > end));
    if (mine.length) {
      const got = await db.from("payroll_lines").select("base_gross,gross_pay,sso,wht").eq("employee_id", only).in("payroll_id", mine.map((x) => x.payrollId));
      if (got.error) throw new Error(got.error.message);
      for (const l of got.data || []) { before.base += num(l.base_gross); before.gross += num(l.gross_pay); before.sso += num(l.sso); before.wht += num(l.wht); }
      before.share = mine.reduce((t, x) => t + Number(x.endDate.slice(8)) - Number(x.startDate.slice(8)) + 1, 0) / Number(monthEnd(month).slice(8));
    }
  }
  const soFar = before.share > 0, monthCap = soFar ? (ssoAuto ? ssoStatutoryCap(end) : ssoCap) * Math.min(1, Math.round((before.share + monthShare) * 1e6) / 1e6) : 0;
  const soFarPeriods = soFar ? num(settings.wht_periods_per_year) || 12 / Math.min(1, Math.round((before.share + monthShare) * 1e6) / 1e6) : 0;
  const lines = Object.values(result).filter((line: any) => activeEmp.has(line.employeeId) && inGroup(line.employeeId)).map((line: any) => {
    const rule = ruleBy[line.employeeId] || {};
    const draft = draftByEmployee[line.employeeId] || {};
    const adjustmentEarnings = round(num(line.adjustment_earnings));
    const adjustmentDeductions = round(num(line.adjustment_deductions));
    // A manual base override replaces base pay only (QA 2026-12-21); listed
    // extra items stay on top so the slip rows always add up to the gross.
    if (draft.base_gross_override != null) { line.holidayPay = 0; line.holidayPayDays = 0; }
    const baseGross = round((draft.base_gross_override != null ? num(draft.base_gross_override) : line.baseGross) + adjustmentEarnings);
    const otGross = draft.ot_gross_override != null ? round(num(draft.ot_gross_override)) : round(line.otGross);
    const attendanceBonus = bonuses.get(line.employeeId) || 0;
    const gross = round(baseGross + otGross + attendanceBonus);
    // ประกันสังคม base is the regular wage only — OT is excluded from the SSO base.
    const ssoBase = Math.max(0, baseGross);
    const isOutsource = outsourceIds.has(line.employeeId);
    const ssoApplies = !isOutsource && ssoEnabled && ssoFor(settings, line.employeeId, rule.pay_basis);
    const calculatedSso = !ssoApplies ? 0 : soFar ? Math.min(ssoBase, round(Math.max(0, Math.min(((before.base + ssoBase) * ssoRate) / 100, monthCap) - before.sso)))
      : round(Math.min((ssoBase * ssoRate) / 100, runSsoCap));
    // Rate and ceiling are company-wide; who is insured is set per employee.
    const sso = calculatedSso;
    const other = (draft.other_deduction != null ? round(num(draft.other_deduction)) : round(num(rule.other_deduction) * (only ? onlyDue.length : 1))) + adjustmentDeductions;
    // ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) — คำนวณจาก gross ของงวดนี้ (ไม่รวม OT ก็ได้ แต่ใช้ gross ตามจริง).
    // Outsource: flat withholding (ภ.ง.ด.3, default 3%, 0 = off) on gross pay.
    const wht = isOutsource ? round(gross * (whtRateBy[line.employeeId] ?? 3) / 100)
      : !whtEnabled ? 0 : soFar ? round(Math.max(0, computePeriodWHT(before.gross + gross, before.sso + sso, whtPersonalAllowance, soFarPeriods, ssoStatutoryCap(end) * 12) - before.wht))
      : round(computePeriodWHT(gross, sso, whtPersonalAllowance, whtPeriodsPerYear, ssoStatutoryCap(end) * 12));
    const advanceDetails: PaidAdvance[] = [];
    // The admin may skip this run's installment (draft advance_deduction = 0);
    // it then stays due and is taken in the next run. A leaver's final pay
    // always settles.
    const finalPay = (outstanding[line.employeeId] || []).some(it => it.final);
    const advanceSkipped = !finalPay && draft.advance_deduction != null && num(draft.advance_deduction) === 0;
    const calculatedAdv = advanceSkipped ? 0 : advanceFit(outstanding[line.employeeId], Math.max(0, gross - sso - other - wht), settleIds, advanceDetails);
    // Paid advances are a receivable, not an editable payroll deduction. This
    // exact oldest-first calculation is also used by the lock operation.
    const adv = calculatedAdv;
    const net = round(Math.max(0, gross - adv - sso - other - wht));
    const sent = prepaidBy.get(line.employeeId);
    const prepaid = sent && (sent.active || sent.transfers.length || sent.carryIn > 0) ? { active: sent.active, transfers: sent.transfers, paid: sent.paid, carryIn: sent.carryIn,
      due: round(Math.max(0, net - sent.paid - sent.carryIn)), carryOut: round(Math.max(0, sent.paid + sent.carryIn - net)), ...(sent.blocked ? { blocked: sent.blocked } : {}) } : null;
    const advanceDue = round((outstanding[line.employeeId] || []).reduce((t, it) => t + it.amount, 0));
    const advanceOwed = round((outstanding[line.employeeId] || []).reduce((t, it) => t + it.amount + it.remaining, 0));
    return { ...line, ...(prepaid ? { prepaid } : {}), uncollected: round(Math.max(0, adv + sso + other + wht - gross)), payBasis: lc(rule.pay_basis) || "", employmentType: isOutsource ? "outsource" : "employee", whtRate: isOutsource ? (whtRateBy[line.employeeId] ?? 3) : null, advanceSkipped, advanceDue, advanceOwed, advanceDetails, attendanceBonus, adjustmentEarnings, adjustmentDeductions, baseGross, otGross, grossPay: gross, advanceDeduction: adv, sso, wht, otherDeduction: other, netPay: net, draftReview: !!draftByEmployee[line.employeeId], draftBaseGrossOverride: draft.base_gross_override != null ? baseGross : null, draftOtGrossOverride: draft.ot_gross_override != null ? otGross : null, ssoEnabled, draftNote: String(draft.note || ""), shortfallMinutes: Math.round(line.shortfallMinutes || 0), shortDays: line.shortDays || 0, shortfallDeduction: round(line.shortfallDeduction || 0), otTrimmedMinutes: Math.round(line.otTrimmedMinutes || 0), lateDays: line.lateDays || 0, lateMinutes: Math.round(line.lateMinutes || 0), lateAbsenceDays: line.lateAbsenceDays || 0, lateAbsenceDeduction: round(line.lateAbsenceDeduction || 0) };
  });
  const reviews = await db.from("payroll_staff_reviews").select("*").eq("period_start",start).eq("period_end",end);
  if(reviews.error) throw new Error(reviews.error.message);
  await Promise.all(lines.map(async (l:any)=>{
    const id=l.employeeId;
    const rows=(a:any[])=>a.filter(r=>(r.employeeId||r.employee_id)===id).map(r=>JSON.stringify(r)).sort();
    const token=await sha256Hex(JSON.stringify([start,end,l,rows(Object.values(byDay)),rows(otRes.data||[]),rows(leaveRes.data||[]),rows(issues),lastDay[id],settings["shift:"+id]?settings["shift:"+id]+settings.shift_end:settings.shift_end]));
    const stamp=(reviews.data||[]).find((r:any)=>r.employee_id===id&&r.fingerprint===token);
    l.reviewToken=token;
    l.reviewedBy=stamp?.reviewer||"";
    l.reviewedAt=stamp?.reviewed_at||null;
    l.reviewIssues=issues.filter(i=>i.employeeId===id).map(i=>i.message);
  }));
  const sum = (k: string) => round(lines.reduce((s: number, l: any) => s + (l[k] || 0), 0));
  const inRun = new Set(lines.map((l: any) => l.employeeId));
  const mine = (id: string) => activeEmp.has(id) && inGroup(id);
  return {
    leaveClash: leaveClash.filter((c) => mine(c.employeeId)),
    pendingLeave: (pendLeaveRes.data || []).filter((r: any) => mine(r.employee_id)).map((r: any) => ({ requestId: r.request_id, employeeId: r.employee_id, leaveType: r.leave_type || "", startDate: r.start_date, endDate: r.end_date || r.start_date, reason: r.reason || "" })),
    // Extra items join a run only when their dates equal the run's dates.
    strayAdjustments: (strayRes.data || []).filter((r: any) => mine(r.employee_id) && !(r.target_start === start && r.target_end === end)).map((r: any) => ({ id: r.adjustment_id, employeeId: r.employee_id, startDate: r.target_start, endDate: r.target_end, type: r.adjustment_type, amount: num(r.amount), label: String(r.reason || "") })),
    unpaidAdvances: (unpaidAdvRes.data || []).filter((r: any) => mine(r.employee_id)).map((r: any) => ({ id: r.advance_id, employeeId: r.employee_id, amount: num(r.amount) })),
    noWork: Object.keys(ruleBy).filter((id) => mine(id) && !inRun.has(id)),
    quietDays, startDate: start, endDate: end, status: "preview", payGroup: group, paidApart, apartLeft,
    disclaimer: "สุทธิ = รายได้รวม − เบิกล่วงหน้า − ประกันสังคม − ภาษีหัก ณ ที่จ่าย − หักอื่นๆ",
    // Only this run's people (QA 2026-12-21): a monthly person's missing
    // check-out must not block the daily or outsource lock.
    reviewIssues:issues.filter(i=>inGroup(i.employeeId)), basisChanges, lines, incompleteDays: autoExcludedIncompleteDays.filter((d: any) => inGroup(d.employeeId)), autoExcludedIncompleteDays: autoExcludedIncompleteDays.filter((d: any) => inGroup(d.employeeId)), lastWorkDays: lastDay,
    incompletePolicy: "exclude_from_payroll",
    shortfallPolicy,
    lateAbsenceThreshold,
    totalGross: sum("grossPay"), totalAdvance: sum("advanceDeduction"), totalSso: sum("sso"), totalWht: sum("wht"), totalOther: sum("otherDeduction"), totalNet: sum("netPay"),
    totalShortfallDeduction: sum("shortfallDeduction"), shortDaysCount: lines.reduce((s: number, l: any) => s + (l.shortDays || 0), 0), lateDaysCount: lines.reduce((s: number, l: any) => s + (l.lateDays || 0), 0), totalLateMinutes: lines.reduce((s: number, l: any) => s + (l.lateMinutes || 0), 0), lateAbsenceDays: lines.reduce((s: number, l: any) => s + (l.lateAbsenceDays || 0), 0), totalLateAbsenceDeduction: sum("lateAbsenceDeduction"),
  };
}

// What each weekly-paid monthly person should be sent now. Only the latest due
// round is offered: it already includes any earlier one that was missed.
async function salaryTransfers() {
  const today = todayISO(), month = today.slice(0, 7), start = month + "-01", end = monthEnd(month), settings = await settingsMap();
  const weekday = Math.min(6, Math.max(0, Math.floor(num(settings.daily_pay_weekday || "1"))));
  const slots = transferSlots(month, weekday), due = slots.filter((x) => x.payday <= today).pop() || null;
  const next = slots.find((x) => x.payday > today) || transferSlots(nextISO(end).slice(0, 7), weekday)[0];
  const head = { weekday, monthStart: start, monthEnd: end, due, next };
  const ids = Object.keys(settings).filter((k) => k.startsWith("payweek:")).map((k) => k.slice(8)).filter((id) => payWeekOn(settings, id, month));
  if (!ids.length) return { ...head, people: [] as any[] };
  const group = payGroupFor("monthly", settings);
  const [full, part, state, rules, ot, names] = await Promise.all([previewPayroll(start, end, [], {}, group), due ? previewPayroll(start, due.cover, [], {}, group) : null, prepaidFor(settings, start, end),
    db.from("payroll_rules").select("*").in("employee_id", ids), db.from("time_requests").select("employee_id").eq("request_type", "overtime").eq("status", "pending").in("employee_id", ids).gte("work_date", start).lte("work_date", due?.cover || end), nameMap()]);
  if (rules.error || ot.error) throw new Error("โหลดข้อมูลค่าจ้างไม่สำเร็จ");
  const people = (await Promise.all(ids.map(async (id) => {
    const line: any = full.lines.find((l: any) => l.employeeId === id), sent = state.get(id)!;
    if (!line || line.payBasis !== "monthly" || line.employmentType === "outsource") return null;
    const locked = await lockedPayrollForDate(start, id, end);
    if (locked) return null;
    const timeline = payTimeline((rules.data || []).find((x: any) => x.employee_id === id));
    const earned = due && part ? earnedSoFar(part.lines.find((l: any) => l.employeeId === id), timeline, start, due.cover, full.lastWorkDays?.[id] || "") : null;
    const issue = (due ? part : full)?.reviewIssues.find((x: any) => x.employeeId === id)?.message || "";
    const rest = line.prepaid.due, count = (n: number, t: string) => n ? [t.replace("#", String(n))] : [];
    // Never send more than the month is expected to leave after its deductions.
    const amount = earned ? Math.min(rest, round(Math.max(0, earned.total - sent.paid - sent.carryIn))) : 0;
    return { employeeId: id, name: names[id]?.name || id, dayRate: round(num(rateOn(timeline, due?.cover || today)?.base_rate) / 30), earned, paid: sent.paid, carryIn: sent.carryIn, transfers: sent.transfers,
      done: !!due && sent.transfers.some((t: any) => t.slot === due.cover), blocked: sent.blocked || issue, amount, capped: !!earned && amount === rest && earned.total - sent.paid - sent.carryIn > rest + 0.004, aheadAmount: due?.last ? rest : 0,
      month: { base: line.baseGross, absentDays: line.absentDays || 0, absence: line.absenceDeduction || 0, absenceHalf: !!line.absenceHalf, late: round(num(line.lateAbsenceDeduction) + num(line.shortfallDeduction)), ot: line.otGross, bonus: line.attendanceBonus, sso: line.sso, wht: line.wht, other: line.otherDeduction, advance: line.advanceDeduction, net: line.netPay },
      notes: [...count((part || full).incompleteDays.filter((d: any) => d.employeeId === id && d.date < today).length, "เวลาไม่ครบ # วัน"), ...count((ot.data || []).filter((x: any) => x.employee_id === id).length, "OT รออนุมัติ # รายการ"), ...count((part || full).pendingLeave.filter((x: any) => x.employeeId === id).length, "ใบลารออนุมัติ # รายการ")] };
  }))).filter(Boolean) as any[];
  return { ...head, quietDays: (part || full).quietDays, people };
}

// Weekly-paid monthly staff, month by month: the slip's net, what was ordered
// and what is still owed. Always worked out from the records, never stored.
async function salaryLedger() {
  const from = nextISO(todayISO(), -190).slice(0, 7) + "-01", sent: any[] = [], lines: any[] = [];
  for (;;) {
    const { data, error } = await db.from("salary_transfers").select("transfer_id,employee_id,month_start,slot,cover_end,amount,paid_on").gte("month_start", from).order("paid_on").order("transfer_id").range(sent.length, sent.length + 499);
    if (error) throw new Error("โหลดรายการสั่งจ่ายไม่สำเร็จ · " + error.message);
    sent.push(...(data || [])); if (!data || data.length < 500) break;
  }
  const per = await db.from("payroll_periods").select("payroll_id,start_date,end_date,pay_group,status").eq("status", "locked").gte("start_date", from);
  if (per.error) throw new Error("โหลดสลิปไม่สำเร็จ · " + per.error.message);
  const runs = new Map((per.data || []).filter((x: any) => !["daily", "outsource"].includes(x.pay_group || "all") && String(x.start_date).endsWith("-01") && x.end_date === monthEnd(String(x.start_date).slice(0, 7))).map((x: any) => [x.payroll_id, x]));
  while (runs.size) {
    const { data, error } = await db.from("payroll_lines").select("payroll_id,employee_id,net_pay,breakdown").in("payroll_id", [...runs.keys()]).order("payroll_id").order("employee_id").range(lines.length, lines.length + 499);
    if (error) throw new Error("โหลดยอดสลิปไม่สำเร็จ · " + error.message);
    lines.push(...(data || [])); if (!data || data.length < 500) break;
  }
  const names = await nameMap(), rows = new Map<string, any>();
  const row = (id: string, month: string) => { const k = id + "|" + month; if (!rows.has(k)) rows.set(k, { employeeId: id, name: names[id]?.name || id, month, payrollId: "", net: null, carryIn: 0, transfers: [] as any[], fixed: [] as string[] }); return rows.get(k); };
  for (const l of lines) if (l.breakdown?.prepaid) Object.assign(row(l.employee_id, String((runs.get(l.payroll_id) as any).start_date).slice(0, 7)), { payrollId: l.payroll_id, net: round(num(l.net_pay)), carryIn: round(num(l.breakdown.prepaid.carryIn)), fixed: (l.breakdown.prepaid.transfers || []).map((t: any) => t.id) });
  for (const t of sent) row(t.employee_id, String(t.month_start).slice(0, 7)).transfers.push({ id: t.transfer_id, slot: t.slot, coverEnd: t.cover_end, paidOn: t.paid_on, amount: num(t.amount) });
  return [...rows.values()].map(({ fixed, ...x }) => {
    const paid = round(x.transfers.reduce((s: number, t: any) => s + t.amount, 0)), rest = x.payrollId ? round(x.net - x.carryIn - paid) : null;
    // A record the slip was worked out from can only change with the slip.
    return { ...x, paid, left: rest === null ? null : Math.max(0, rest), over: rest === null ? 0 : Math.max(0, -rest), transfers: x.transfers.map((t: any) => ({ ...t, canUndo: !x.payrollId || !fixed.includes(t.id) })) };
  }).sort((a, b) => b.month.localeCompare(a.month) || a.name.localeCompare(b.name, "th"));
}

// ---------- action handlers ----------
const H: Record<string, (p: any) => Promise<Response>> = {
  async version() {
    const s = await settingsMap();
    return reply(true, "ok", { backendVersion: BACKEND_VERSION, sourceRevision: "2026-12-22-payroll-staff-review-v1", capabilities: { employeeIdentity: true, employeeDelete: true, attendanceCorrection: false, attendanceEdit: true, otCalendar: true, timesheetReview: true, payrollReview: true, payrollPaymentControl: true, employeeDeleteRemovesAttendance: true, factoryResetWhereFix: true, payrollShortfallPolicy: true, payrollLateAbsencePolicy: true, payslipFinanceSession: true, employeeDeletePassword: true, adminRealtimeBroadcast: true }, employeeChannel: "pwa", pwaVersionCode: num(s.app_version_code), pwaVersionName: s.app_version_name || "", pwaReleaseNotes: s.app_update_notes || "" });
  },
  async public_branding() {
    const s = await settingsMap();
    return reply(true, "ok", { name: s.invoice_company_name || "พนมพร พาณิชย์", logoUrl: s.invoice_logo_url || "" });
  },

  async admin_console_login(p) {
    const username = String(p.username || "").trim(), password = String(p.password || "");
    if (!username || !password) return reply(false, "กรอกชื่อผู้ใช้และรหัสผ่าน");
    const lid = "admin:" + username.toLowerCase();
    if (await loginLocked(lid)) return reply(false, "เข้าสู่ระบบผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
    const { data: u } = await db.from("admin_users").select("*").ilike("username", username).eq("active", true).maybeSingle();
    if (!u || !(await verifyPw(password, String(u.password || "")))) { await loginFailed(lid); return reply(false, "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"); }
    await loginCleared(lid);
    // Upgrade a legacy plaintext credential only after it has been verified.
    // This makes the first successful login a safe, one-time migration instead
    // of interrupting the operator with an action they may not be able to find.
    const legacyPassword = !String(u.password || "").startsWith("pbkdf2$");
    if (legacyPassword) {
      const { error: upgradeError } = await db.from("admin_users")
        .update({ password: await hashPw(password) }).eq("username", u.username);
      if (!upgradeError) audit(u.display_name || u.username, "admin_password_upgraded", u.username, "legacy credential migrated on successful login");
    }
    const tk = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
    const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
    await db.from("admin_sessions").insert({ token_hash: tk, username: u.username, display_name: u.display_name || u.username, expires_at: expiresAt, last_used_at: nowISO(), status: "active", role: u.role || "owner" });
    audit(u.display_name || u.username, "admin_login", u.username, "");
    pruneDeadSessions();
    return reply(true, "เข้าสู่ระบบสำเร็จ", { adminToken: tk, username: u.username, displayName: u.display_name || u.username, role: u.role || "owner", expiresAt, passwordMigrated: legacyPassword });
  },
  async admin_console_logout(p) {
    if (p.adminToken) await db.from("admin_sessions").update({ status: "revoked" }).eq("token_hash", p.adminToken);
    return reply(true, "ออกจากระบบแล้ว");
  },

  async admin_bonus(p) {
    await verify(p.adminToken, FIN);
    const {data,error}=await db.from("employees").select("employee_id").eq("status","active");
    if(error)throw error;
    return reply(true,"ok",{rows:await bonusForToday((data||[]).map((e:any)=>e.employee_id)),date:todayISO()});
  },
  async dashboard(p) {
    const s = await verify(p.adminToken);
    const day = todayISO();
    const [{ data: emps }, { data: todayLogs }, { count: leaveN }, { count: timeN }, { data: inv }, { data: pays }, { count: exc }] = await Promise.all([
      db.from("employees").select("employee_id,status"),
      db.from("attendance_log").select("employee_id,event_type").eq("validity", "accepted").gte("event_time", day + "T00:00:00+07:00").lte("event_time", day + "T23:59:59+07:00"),
      db.from("leave_requests").select("*", { count: "exact", head: true }).eq("status", "pending"),
      db.from("time_requests").select("*", { count: "exact", head: true }).eq("status", "pending"),
      db.from("invoices").select("total,status,due_date").eq("status", "issued").lt("due_date", day),
      db.from("payroll_periods").select("payroll_id,status").order("start_date", { ascending: true }),
      // "เวลาผิดปกติ" = rejected attendance (out of area / bad GPS) in the last 30 days — bounded, meaningful.
      db.from("attendance_log").select("*", { count: "exact", head: true }).eq("validity", "rejected")
        .gte("event_time", new Date(Date.now() - 30 * 86400000).toISOString()),
    ]);
    const active = (emps || []).filter((e: any) => (e.status || "active") === "active");
    const present = new Set((todayLogs || []).filter((r: any) => r.event_type === "check_in").map((r: any) => r.employee_id));
    const overdue = (inv || []).reduce((t: number, r: any) => t + num(r.total), 0);
    const last = (pays || []).length ? pays![pays!.length - 1] : null;
    return reply(true, "ok", {
      present: active.filter((e: any) => present.has(e.employee_id)).length, totalEmployees: active.length,
      pendingApprovals: (leaveN || 0) + (timeN || 0), exceptions: exc || 0, overdueInvoices: round(overdue),
      latestPayrollId: last ? last.payroll_id : "", latestPayrollStatus: last ? last.status : "", asOf: nowISO(),
      capabilities: { attendance: OPS.includes(s.role), approvals: OPS.includes(s.role), financial: FIN.includes(s.role) },
    });
  },

  async admin_list_employees(p) {
    await verify(p.adminToken, OPS);
    const [{ data, error }, { data: payRows }, s] = await Promise.all([db.from("employees").select("*").order("employee_id"), db.from("payroll_rules").select("*"), settingsMap()]);
    const hired = hireDates(payRows || []), basisOf = Object.fromEntries((payRows || []).map((r: any) => [r.employee_id, r.pay_basis]));
    if (error) {
      if (/national_id|phone/i.test(error.message || "")) return reply(false, "ฐานข้อมูลยังไม่ได้อัปเดตข้อมูลพนักงาน แจ้งผู้ดูแลระบบให้อัปเดตฐานข้อมูล (patch_employee_identity.sql)");
      return reply(false, error.message || "โหลดรายชื่อพนักงานไม่สำเร็จ");
    }
    return reply(true, "Employees loaded", {
      employees: (data || []).map((e: any) => ({ id: e.employee_id, name: e.name, shifts: s["shift:" + e.employee_id] || "", ssoEnabled: e.employment_type !== "outsource" && ssoFor(s, e.employee_id, basisOf[e.employee_id] || ""), startDate: hired.get(e.employee_id) || "", lastWorkDate: e.last_work_date || "", role: e.role || "", department: e.department || "", nationalId: e.national_id || "", phone: e.phone || "", status: e.status || "active", employmentType: e.employment_type === "outsource" ? "outsource" : "employee", taxId: e.tax_id || "", outsourceWhtRate: e.outsource_wht_rate == null ? 3 : num(e.outsource_wht_rate), locationRequired: e.location_required !== false })),
    });
  },
  async admin_upsert_employee(p) {
    const a = await verify(p.adminToken, OPS);
    let id = String(p.employeeId || p.id || "").trim().toUpperCase();
    const name = String(p.name || "").trim();
    if (!name) return reply(false, "ต้องมีชื่อพนักงาน");
    const nationalId = String(p.nationalId || "").replace(/[^0-9]/g, "");
    const phone = String(p.phone || "").trim();
    if (nationalId && !/^\d{13}$/.test(nationalId)) return reply(false, "เลขบัตรประชาชนต้องมี 13 หลัก");
    if (phone && !/^[0-9+()\-\s]{7,20}$/.test(phone)) return reply(false, "รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง");
    const isNew = !id;
    if (!id) {
      const { data: all } = await db.from("employees").select("employee_id");
      let max = 0;
      (all || []).forEach((e: any) => { const m = /^PPP-(\d+)$/i.exec(e.employee_id); if (m) max = Math.max(max, Number(m[1])); });
      id = "PPP-" + String(max + 1).padStart(4, "0");
    }
    const row: any = { employee_id: id, name, role: String(p.role || ""), department: String(p.department || ""), status: lc(p.status) === "inactive" ? "inactive" : "active", location_required: p.locationRequired !== false };
    if (nationalId) row.national_id = nationalId;
    if (p.phone !== undefined) row.phone = phone;
    // Outsource staff use the same attendance/payroll flow; only the document,
    // SSO and withholding differ. Older callers leave these fields untouched.
    if (p.employmentType !== undefined) row.employment_type = lc(p.employmentType) === "outsource" ? "outsource" : "employee";
    if (p.taxId !== undefined) {
      const taxId = String(p.taxId || "").replace(/[^0-9]/g, "");
      if (taxId && !/^\d{13}$/.test(taxId)) return reply(false, "เลขผู้เสียภาษีต้องมี 13 หลัก");
      row.tax_id = taxId;
    }
    if (p.outsourceWhtRate !== undefined) {
      const rate = num(p.outsourceWhtRate);
      if (!(rate >= 0 && rate <= 15)) return reply(false, "อัตราหัก ณ ที่จ่ายต้องอยู่ระหว่าง 0–15%");
      row.outsource_wht_rate = rate;
    }
    let initialPassword = "";
    if (p.password != null && String(p.password) !== "") row.password = await hashPw(String(p.password));
    else if (isNew) {
      initialPassword = "ppp" + Math.floor(1000 + Math.random() * 9000);
      row.password = await hashPw(initialPassword);
    }
    const { error } = isNew ? await db.from("employees").insert(row) : await db.from("employees").update(row).eq("employee_id", id).select("employee_id").single();
    if (error) {
      if (/national_id|phone/i.test(error.message || "")) return reply(false, "ฐานข้อมูลยังไม่ได้อัปเดตข้อมูลพนักงาน แจ้งผู้ดูแลระบบให้อัปเดตฐานข้อมูล (patch_employee_identity.sql)");
      return reply(false, error.message);
    }
    // A number can be reused after a permanent delete; never inherit its hours.
    if (isNew) await db.from("settings").delete().in("key", ["shift:" + id, "sso:" + id, "payweek:" + id]);
    if (typeof p.ssoEnabled === "boolean") {
      const { error: ssoError } = await db.from("settings").upsert([{ key: "sso:" + id, value: String(p.ssoEnabled) }], { onConflict: "key" });
      if (ssoError) return reply(false, "บันทึกพนักงานแล้ว แต่บันทึกประกันสังคมไม่สำเร็จ: " + ssoError.message);
      audit(a.display_name, "employee_sso_saved", id, p.ssoEnabled ? "หักประกันสังคม" : "ไม่หักประกันสังคม");
    }
    audit(a.display_name, "employee_saved", id, name);
    return reply(true, "บันทึกพนักงานแล้ว", { id, employee: { id }, initialPassword });
  },
  // Own working hours from a date on; empty start and end = the shop's hours.
  async admin_save_shift(p) {
    const a = await verify(p.adminToken, OPS);
    const id = String(p.employeeId || "").trim().toUpperCase(), start = String(p.start || ""), end = String(p.end || ""), from = String(p.from || "");
    const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !Number.isFinite(Date.parse(from)) || new Date(from).toISOString().slice(0, 10) !== from) return reply(false, "เลือกวันที่เริ่มใช้เวลานี้");
    if ((start || end) && !(clock.test(start) && clock.test(end))) return reply(false, "กรอกเวลาเข้าและเวลาออกให้ครบ เช่น 10:00 และ 19:00");
    if (start && end <= start) return reply(false, "เวลาออกต้องหลังเวลาเข้าในวันเดียวกัน ระบบยังไม่รองรับกะข้ามเที่ยงคืน");
    const { data: emp } = await db.from("employees").select("employee_id").eq("employee_id", id).maybeSingle();
    if (!emp) return reply(false, "ไม่พบพนักงาน");
    const locked = await lockedPayrollForDate(from, id, "9999-12-31");
    if (locked) return reply(false, `งวด ${locked} ปิดแล้ว เลือกวันที่เริ่มใช้หลังวันสุดท้ายของงวดนั้น`);
    const key = "shift:" + id;
    let list: any[] = [];
    try { list = JSON.parse((await settingsMap())[key] || "[]"); } catch { list = []; }
    list = list.filter((x) => x.from < from);
    if (start || list.length) list.push({ from, start, end });
    const { error } = await db.from("settings").upsert([{ key, value: JSON.stringify(list) }], { onConflict: "key" });
    if (error) return reply(false, error.message);
    await audit(a.display_name, "employee_shift_saved", id, (start ? `เข้า ${start} ออก ${end}` : "ใช้เวลาร้าน") + ` ตั้งแต่ ${from}`);
    return reply(true, "บันทึกเวลาทำงานแล้ว");
  },
  // A permanent removal is intentionally much narrower than deactivation.
  // Payroll, attendance and requests are legal/operational records, so staff
  // with any such history must be retained and marked inactive instead.
  // Read-only: what would block a permanent delete, so the dialog can say so
  // before the owner types the employee id and password.
  async admin_employee_delete_check(p) {
    await verify(p.adminToken, ["owner"]);
    const id = String(p.employeeId || "").trim().toUpperCase();
    if (!id) return reply(false, "ต้องระบุรหัสพนักงาน");
    const tables: [string, string, string][] = [["payroll_lines", "employee_id", "รายการเงินเดือน"], ["leave_requests", "request_id", "คำขอลา"], ["time_requests", "request_id", "รายการ OT"], ["advances", "advance_id", "คำขอเบิกเงิน"], ["attendance_log", "id", "บันทึกเข้า-ออกงาน"]];
    const res = await Promise.all(tables.map(([t, col]) => db.from(t).select(col, { count: "exact", head: true }).eq("employee_id", id)));
    const items = tables.map(([, , label], i) => ({ label, count: res[i].count || 0, error: !!res[i].error }));
    const blockers = items.slice(0, 4).filter(x => x.count > 0 || x.error);
    return reply(true, "ok", { employeeId: id, items, canDelete: blockers.length === 0, blockers });
  },
  // Resignation: set (or clear with "") the last working day. Pay stops after
  // it, the last pay settles remaining advances, and locking that period
  // deactivates the employee. Returns a final-pay estimate for the dialog.
  async admin_set_last_work_date(p) {
    const a = await verify(p.adminToken, ["owner", "manager"]);
    const id = String(p.employeeId || "").trim().toUpperCase();
    const lwd = String(p.lastWorkDate || "").trim();
    if (!id) return reply(false, "ต้องระบุรหัสพนักงาน");
    if (lwd && !/^\d{4}-\d{2}-\d{2}$/.test(lwd)) return reply(false, "วันที่ไม่ถูกต้อง");
    const { data: emp } = await db.from("employees").select("employee_id,name,status").eq("employee_id", id).maybeSingle();
    if (!emp) return reply(false, "ไม่พบพนักงาน");
    if (lwd) {
      const locked = await lockedPayrollForDate(lwd, id);
      if (locked) return reply(false, `วันที่ ${lwd} อยู่ในงวด ${locked} ที่ปิดแล้ว — เปิดงวดกลับมาแก้ก่อน หรือเลือกวันหลังจากนั้น`);
      const paidRun = await paidRunSince(id, lwd);
      if (paidRun) return reply(false, `คนนี้ได้รับเงินถึงวันที่ ${paidRun.end} แล้ว (งวด ${paidRun.id}) วันสุดท้ายจึงก่อนหน้านั้นไม่ได้ · เปิดงวดนั้นกลับมาแก้ก่อน`);
    }
    const { error } = await db.from("employees").update({ last_work_date: lwd || null, ...(lwd ? {} : { status: "active" }) }).eq("employee_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, lwd ? "employee_resignation_set" : "employee_resignation_cleared", id, lwd || "");
    return reply(true, lwd ? "บันทึกวันทำงานวันสุดท้ายแล้ว" : "ยกเลิกการลาออกแล้ว", { employeeId: id, lastWorkDate: lwd });
  },
  async admin_delete_employee(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const id = String(p.employeeId || p.id || "").trim().toUpperCase();
    if (!id) return reply(false, "ต้องระบุรหัสพนักงาน");
    const { data: employee } = await db.from("employees").select("employee_id,name").eq("employee_id", id).maybeSingle();
    if (!employee) return reply(false, "ไม่พบพนักงานที่ต้องการลบ");
    // Permanent employee deletion now carries the sensitive re-auth: the owner
    // must re-enter their own password to confirm this irreversible action.
    const password = String(p.password || "");
    if (!password) return reply(false, "กรอกรหัสผ่านผู้ดูแลเพื่อยืนยันการลบพนักงาน");
    const { data: owner } = await db.from("admin_users").select("username,password,active,role").eq("username", a.username).maybeSingle();
    if (!owner || owner.active === false || owner.role !== "owner" || !(await verifyPw(password, String(owner.password || "")))) return reply(false, "รหัสผ่านผู้ดูแลไม่ถูกต้อง");

    // Attendance (check-in/out) is NOT a blocker: a permanent delete also removes
    // the person's attendance log (see cleanup below). Payroll/leave/OT/advance
    // stay as blockers because they are financial/approval records.
    const checks = await Promise.all([
      db.from("payroll_lines").select("employee_id", { count: "exact", head: true }).eq("employee_id", id),
      db.from("leave_requests").select("request_id", { count: "exact", head: true }).eq("employee_id", id),
      db.from("time_requests").select("request_id", { count: "exact", head: true }).eq("employee_id", id),
      db.from("advances").select("advance_id", { count: "exact", head: true }).eq("employee_id", id),
      ...((await settingsMap())["payweek:" + id] ? [db.from("salary_transfers").select("transfer_id", { count: "exact", head: true }).eq("employee_id", id)] : []),
    ]);
    const labels = ["รายการเงินเดือน", "คำขอลา", "รายการ OT", "คำขอเบิกเงิน", "ยอดโอนระหว่างเดือน"];
    const history = checks.map((r, i) => ({ label: labels[i], count: r.count || 0, error: r.error })).filter((r) => r.count > 0 || r.error);
    if (history.length) {
      if (history.some((r) => r.error)) return reply(false, "ตรวจสอบประวัติพนักงานไม่สำเร็จ จึงไม่อนุญาตให้ลบถาวร");
      return reply(false, `ลบถาวรไม่ได้ เพราะมี${history.map((r) => `${r.label} ${r.count} รายการ`).join(" · ")} — ให้ใช้ “ปิดใช้งาน” เพื่อเก็บประวัติไว้`);
    }

    // These are disposable account/configuration records for a person who has
    // never entered an operational workflow. Delete children first because the
    // database deliberately does not cascade employee deletion.
    const cleanup = await Promise.all([
      db.from("attendance_log").delete().eq("employee_id", id),
      db.from("mobile_access").delete().eq("employee_id", id),
      db.from("password_requests").delete().eq("employee_id", id),
      db.from("payroll_rules").delete().eq("employee_id", id),
      db.from("employee_identity_requests").delete().eq("employee_id", id),
      db.from("settings").delete().in("key", ["shift:" + id, "sso:" + id, "payweek:" + id]),
    ]);
    const cleanupError = cleanup.find((r) => r.error)?.error;
    if (cleanupError) return reply(false, cleanupError.message || "ล้างข้อมูลบัญชีพนักงานไม่สำเร็จ");
    const { error } = await db.from("employees").delete().eq("employee_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "employee_deleted", id, String(employee.name || ""));
    return reply(true, "ลบพนักงานแล้ว", { employeeId: id });
  },
  async admin_reset_employee_password(p) {
    const a = await verify(p.adminToken, OPS);
    const id = String(p.employeeId || "").trim().toUpperCase();
    const pw = String(p.password || "").trim() || "bvn" + Math.floor(1000 + Math.random() * 9000);
    const { error } = await db.from("employees").update({ password: await hashPw(pw) }).eq("employee_id", id);
    if (error) return reply(false, error.message);
    if (p.requestId) await db.from("password_requests").update({ status: "done", handled_by: a.display_name, handled_at: nowISO() }).eq("request_id", p.requestId);
    audit(a.display_name, "password_reset", id, "");
    return reply(true, "ตั้งรหัสผ่านชั่วคราวแล้ว", { employeeId: id, temporaryPassword: pw });
  },
  async admin_list_identity_requests(p) {
    await verify(p.adminToken, OPS);
    const [{ data: rows }, names] = await Promise.all([
      db.from("employee_identity_requests").select("*").eq("status", "pending").order("submitted_at", { ascending: false }),
      nameMap(),
    ]);
    return reply(true, "Identity requests loaded", { requests: (rows || []).map((r: any) => ({
      requestId: r.request_id, employeeId: r.employee_id, name: names[r.employee_id]?.name || r.employee_id,
      nationalId: r.national_id, phone: r.phone || "", submittedAt: r.submitted_at,
    })) });
  },
  async admin_review_identity_request(p) {
    const a = await verify(p.adminToken, OPS);
    const requestId = String(p.requestId || ""), decision = lc(p.decision), note = String(p.reviewerNote || "").trim();
    if (!requestId || !["approved", "rejected"].includes(decision)) return reply(false, "คำสั่งไม่ถูกต้อง");
    const { data: req } = await db.from("employee_identity_requests").select("*").eq("request_id", requestId).eq("status", "pending").maybeSingle();
    if (!req) return reply(false, "ไม่พบคำขอที่รออนุมัติ");
    if (decision === "approved") {
      const { error } = await db.from("employees").update({ national_id: req.national_id, phone: req.phone || "" }).eq("employee_id", req.employee_id);
      if (error) return reply(false, error.message);
    }
    await db.from("employee_identity_requests").update({ status: decision, reviewed_by: a.display_name, reviewed_at: nowISO(), reviewer_note: note }).eq("request_id", requestId);
    audit(a.display_name, "employee_identity_" + decision, req.employee_id, decision === "approved" ? "identity updated" : note);
    return reply(true, decision === "approved" ? "อนุมัติและอัปเดตข้อมูลแล้ว" : "ปฏิเสธคำขอแล้ว");
  },

  async admin_get_settings(p) { await verify(p.adminToken, ["owner"]); return reply(true, "Settings loaded", { settings: await settingsMap() }); },
  async admin_save_settings(p) {
    await verify(p.adminToken, ["owner"]);
    const inc = p.settings && typeof p.settings === "object" ? p.settings : p;
    if (Object.prototype.hasOwnProperty.call(inc, "payroll_shortfall_policy") &&
      !["none", "deduct_wage", "trim_ot"].includes(lc(inc.payroll_shortfall_policy)))
      return reply(false, "กติกาเวลาทำงานไม่ครบไม่ถูกต้อง");
    if (Object.prototype.hasOwnProperty.call(inc, "late_deduct_wage") && !["true", "false"].includes(String(inc.late_deduct_wage)))
      return reply(false, "กติกามาสายไม่ถูกต้อง");
    if (Object.prototype.hasOwnProperty.call(inc, "absence_deduct_wage") && !["half", "true", "false"].includes(String(inc.absence_deduct_wage)))
      return reply(false, "กติกาวันขาดไม่ถูกต้อง");
    if (Object.prototype.hasOwnProperty.call(inc, "late_absence_days")) {
      const n = Number(inc.late_absence_days);
      if (!Number.isInteger(n) || n < 1 || n > 31) return reply(false, "จำนวนวันมาสายสะสมต้องเป็นจำนวนเต็ม 1–31 วัน");
    }
    // Labour law: OT on a normal working day pays at least 1.5×. When Saturday
    // is a workday, Saturday OT is workday OT and may not go below that.
    if (Object.prototype.hasOwnProperty.call(inc, "ot_min_hourly")) {
      const n = Number(inc.ot_min_hourly);
      if (String(inc.ot_min_hourly).trim() === "" || !(n >= 0 && n <= 5000)) return reply(false, "OT ขั้นต่ำต้องเป็นตัวเลข 0–5,000 บาทต่อชั่วโมง");
    }
    if (["ot_saturday_enabled", "ot_saturday_multiplier", "workdays"].some((k) => Object.prototype.hasOwnProperty.call(inc, k))) {
      const cur = await settingsMap(), get = (k: string) => String(Object.prototype.hasOwnProperty.call(inc, k) ? inc[k] : cur[k] ?? "");
      const satWorkday = get("workdays").split(",").map((x) => x.trim()).includes("6");
      const satMult = Number(get("ot_saturday_multiplier") || "1.5");
      if (satWorkday && get("ot_saturday_enabled") === "true" && !(satMult >= 1.5))
        return reply(false, "วันเสาร์เป็นวันทำงาน ตัวคูณ OT วันเสาร์ต้องไม่ต่ำกว่า 1.5 เท่า (กฎหมายแรงงาน)");
    }
    const rows = Object.keys(inc).filter((k) => !["action", "adminToken", "settings"].includes(k) && !/^(shift|sso|payweek):/.test(k)).map((k) => ({ key: k, value: String(inc[k] ?? "") }));
    if (rows.length) { const { error } = await db.from("settings").upsert(rows, { onConflict: "key" }); if (error) return reply(false, error.message); }
    return reply(true, "บันทึกการตั้งค่าแล้ว");
  },
  // A factory-reset is deliberately a two-step owner re-authentication.  A
  // normal active session is not sufficient: the owner must enter their
  // password once to create a short-lived challenge, then enter it again to
  // execute the irreversible database procedure.
  async admin_begin_factory_reset(p) {
    const a = await verify(p.adminToken, ["owner"]);
    if (String(p.confirmation || "").trim().toUpperCase() !== "RESET BVN")
      return reply(false, "พิมพ์ RESET BVN เพื่อยืนยัน");
    const password = String(p.password || "");
    const { data: user } = await db.from("admin_users").select("username,password,active,role").eq("username", a.username).maybeSingle();
    if (!user || user.active === false || user.role !== "owner" || !(await verifyPw(password, String(user.password || ""))))
      return reply(false, "รหัสผ่านเจ้าของร้านไม่ถูกต้อง");
    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    await db.from("data_reset_challenges").update({ status: "expired" }).eq("requested_by", a.username).eq("status", "pending");
    const { error } = await db.from("data_reset_challenges").insert({ challenge_id: challengeId, requested_by: a.username, expires_at: expiresAt, status: "pending" });
    if (error) return reply(false, "สร้างรายการยืนยันไม่ได้: " + error.message);
    return reply(true, "ยืนยันชั้นที่ 1 แล้ว กรุณายืนยันรหัสผ่านอีกครั้งภายใน 10 นาที", { challengeId, expiresAt });
  },
  async admin_confirm_factory_reset(p) {
    const a = await verify(p.adminToken, ["owner"]);
    if (String(p.confirmation || "").trim().toUpperCase() !== "RESET BVN")
      return reply(false, "พิมพ์ RESET BVN เพื่อยืนยัน");
    const challengeId = String(p.challengeId || "");
    const { data: challenge } = await db.from("data_reset_challenges").select("*").eq("challenge_id", challengeId).eq("requested_by", a.username).eq("status", "pending").maybeSingle();
    if (!challenge || new Date(challenge.expires_at).getTime() < Date.now()) return reply(false, "รายการยืนยันหมดอายุ กรุณาเริ่มใหม่");
    const { data: user } = await db.from("admin_users").select("username,password,active,role").eq("username", a.username).maybeSingle();
    if (!user || user.active === false || user.role !== "owner" || !(await verifyPw(String(p.password || ""), String(user.password || ""))))
      return reply(false, "รหัสผ่านเจ้าของร้านไม่ถูกต้อง");
    const { data: result, error } = await db.rpc("app_factory_reset_operational");
    if (error) return reply(false, "ล้างข้อมูลไม่สำเร็จ: " + error.message);
    await db.from("data_reset_challenges").update({ status: "used", used_at: nowISO() }).eq("challenge_id", challengeId);
    // Sign out all other administrators.  The initiating session stays alive
    // only long enough to show the successful clean-state dashboard.
    await db.from("admin_sessions").update({ status: "revoked" }).neq("token_hash", String(p.adminToken || "")).eq("status", "active");
    return reply(true, "ล้างข้อมูลปฏิบัติการแล้ว", { result: result || {} });
  },
  // One-year attendance retention: the archive content goes straight to the
  // browser for a local download.  The database stores only a short-lived
  // checksum challenge, never a second copy of the attendance data.
  async admin_create_attendance_archive(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const cutoff = new Date(Date.now() - 366 * 86400000).toISOString();
    const rows = await attendanceBefore(cutoff);
    const { data: people } = await db.from("employees").select("employee_id,name,role,status,national_id,phone").order("employee_id");
    const archiveId = crypto.randomUUID();
    const archive = {
      format: "BVN-ATTENDANCE-ARCHIVE/1", archiveId, generatedAt: nowISO(), cutoff,
      description: "เวลาเช็กอิน/เช็กเอาต์ที่เก่ากว่า 1 ปี", employees: people || [], attendance: rows,
    };
    const content = JSON.stringify(archive, null, 2);
    const sha256 = await sha256Hex(content);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const { error } = await db.from("attendance_archive_challenges").insert({ archive_id: archiveId, requested_by: a.username, cutoff_at: cutoff, record_count: rows.length, sha256, expires_at: expiresAt, status: "downloaded" });
    if (error) return reply(false, "สร้างไฟล์สำรองไม่ได้: " + error.message);
    return reply(true, "สร้างไฟล์สำรองแล้ว", { archiveId, fileName: `BVN-attendance-before-${cutoff.slice(0, 10)}.json`, content, sha256, recordCount: rows.length, cutoff, expiresAt });
  },
  async admin_verify_attendance_archive(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const archiveId = String(p.archiveId || ""), sha256 = lc(p.sha256);
    const { data: row } = await db.from("attendance_archive_challenges").select("*").eq("archive_id", archiveId).eq("requested_by", a.username).eq("status", "downloaded").maybeSingle();
    if (!row || new Date(row.expires_at).getTime() < Date.now()) return reply(false, "ไฟล์สำรองหมดอายุหรือไม่ตรงกับรายการที่สร้าง กรุณาดาวน์โหลดใหม่");
    if (sha256 !== lc(row.sha256)) return reply(false, "ไฟล์ที่เลือกไม่ตรงกับไฟล์สำรองที่เพิ่งสร้าง");
    await db.from("attendance_archive_challenges").update({ status: "verified" }).eq("archive_id", archiveId);
    return reply(true, "ตรวจไฟล์สำรองแล้ว", { recordCount: row.record_count, cutoff: row.cutoff_at, expiresAt: row.expires_at });
  },
  async admin_purge_attendance_before_cutoff(p) {
    const a = await verify(p.adminToken, ["owner"]);
    if (String(p.confirmation || "").trim().toUpperCase() !== "PURGE 1 YEAR") return reply(false, "พิมพ์ PURGE 1 YEAR เพื่อยืนยัน");
    const archiveId = String(p.archiveId || "");
    const { data: challenge } = await db.from("attendance_archive_challenges").select("*").eq("archive_id", archiveId).eq("requested_by", a.username).eq("status", "verified").maybeSingle();
    if (!challenge || new Date(challenge.expires_at).getTime() < Date.now()) return reply(false, "ยังไม่ได้ยืนยันไฟล์สำรอง หรือรายการหมดอายุ");
    const { data: user } = await db.from("admin_users").select("password,active,role").eq("username", a.username).maybeSingle();
    if (!user || user.active === false || user.role !== "owner" || !(await verifyPw(String(p.password || ""), String(user.password || "")))) return reply(false, "รหัสผ่านเจ้าของร้านไม่ถูกต้อง");
    const { error } = await db.from("attendance_log").delete().lt("event_time", String(challenge.cutoff_at));
    if (error) return reply(false, "ล้างเวลาเก่าไม่สำเร็จ: " + error.message);
    await db.from("attendance_archive_challenges").delete().eq("archive_id", archiveId);
    return reply(true, "ล้างเวลาเกิน 1 ปีแล้ว", { removedRecords: challenge.record_count, cutoff: challenge.cutoff_at });
  },
  async admin_get_invoice_settings(p) {
    await verify(p.adminToken, FIN);
    const s = await settingsMap(), keys = ["invoice_company_name", "invoice_company_name_en", "invoice_address", "invoice_phone", "invoice_tax_id", "invoice_vat_rate", "invoice_prefix", "invoice_footer", "invoice_logo_file_id", "invoice_logo_url"];
    const out: Record<string, string> = {}; keys.forEach((k) => (out[k] = s[k] || ""));
    return reply(true, "Invoice settings loaded", { settings: out });
  },
  // Finance may review a Timesheet but must not receive or edit all owner
  // settings.  Return only the public payroll policy used to explain ×N.
  async admin_get_ot_policy(p) {
    const who = await verify(p.adminToken);
    const s = await settingsMap();
    // Operations keeps the clock, not the pay: work times only.
    if (who.role === "operations") {
      const policy: Record<string, string> = {};
      Object.keys(s).filter((k) => ["shift_start", "shift_end", "shift_grace_min", "lunch_break_min", "workdays"].includes(k) || k.startsWith("shift:")).forEach((k) => (policy[k] = s[k]));
      return reply(true, "Work times loaded", { policy });
    }
    const keys = ["ot_auto_apply", "ot_multiplier", "ot_sunday_multiplier", "ot_saturday_enabled", "ot_saturday_multiplier", "holiday_multiplier", "daily_weekly_pay", "daily_pay_weekday",
      "shift_start", "shift_end", "shift_grace_min", "lunch_break_min", "ot_threshold_hours", "ot_min_hourly", "sso_enabled", "sso_rate", "workdays", "ot_rounding", "pay_frequency", "pay_day_1", "pay_day_2"];
    const policy: Record<string, string> = {}; keys.forEach((k) => (policy[k] = s[k] || ""));
    // Managers and finance open the same time and pay pages as the owner, so they
    // see the same pay rules. Sent only when set: a missing rule has its own default.
    ["absence_deduct_wage", "late_deduct_wage", "late_absence_days", "payroll_shortfall_policy", "sso_cap", "sso_daily_enabled", "min_wage_daily", "holiday_ot_enabled", "ot_cutoff_day", "quota_sick", "quota_personal"]
      .forEach((k) => { if (s[k] !== undefined) policy[k] = s[k]; });
    Object.keys(s).filter((k) => /^(shift|sso|payweek):/.test(k)).forEach((k) => (policy[k] = s[k]));
    return reply(true, "OT policy loaded", { policy });
  },
  // The console sends a compressed data URL.  Keep the upload inside the trusted
  // Edge Function so the browser never needs a Storage service key.  The bucket
  // is created on first use to make a clean deployment usable without a manual
  // Storage-console step.
  async admin_upload_invoice_logo(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const dataUrl = String(p.imageData || "");
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
    if (!match) return reply(false, "ไฟล์โลโก้ไม่ถูกต้อง");
    const bytes = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
    if (!bytes.length || bytes.length > 1050000) return reply(false, "ไฟล์โลโก้มีขนาดไม่ถูกต้อง");
    const bucket = "bvn-assets";
    // Ignore the expected "already exists" error; any other upload error is
    // returned to the operator rather than silently saving a broken logo URL.
    await db.storage.createBucket(bucket, { public: true }).catch(() => {});
    const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
    const path = `invoice/logo-${Date.now()}.${ext}`;
    const { error } = await db.storage.from(bucket).upload(path, bytes, {
      contentType: `image/${match[1].toLowerCase()}`,
      cacheControl: "3600",
      upsert: false,
    });
    if (error) return reply(false, "อัปโหลดโลโก้ไม่สำเร็จ: " + error.message);
    const { data: publicUrl } = db.storage.from(bucket).getPublicUrl(path);
    const logoUrl = publicUrl.publicUrl;
    const previous = (await settingsMap()).invoice_logo_file_id || "";
    const { error: saveError } = await db.from("settings").upsert([
      { key: "invoice_logo_url", value: logoUrl },
      { key: "invoice_logo_file_id", value: path },
    ], { onConflict: "key" });
    if (saveError) return reply(false, saveError.message);
    // Each document needs only the current logo. Remove the previous upload so
    // repeated branding changes cannot quietly consume Storage space.
    if (previous && previous !== path) await db.storage.from(bucket).remove([previous]).catch(() => {});
    audit(a.display_name, "invoice_logo_uploaded", path, "");
    return reply(true, "อัปโหลดโลโก้แล้ว", { settings: { invoice_logo_url: logoUrl, invoice_logo_file_id: path } });
  },

  async admin_list_holidays(p) { await verify(p.adminToken); const { data } = await db.from("holidays").select("date,name,multiplier").order("date"); return reply(true, "Holidays loaded", { holidays: (data || []).map((h: any) => ({ date: h.date, name: h.name, multiplier: num(h.multiplier) })) }); },
  async admin_save_holiday(p) {
    const a = await verify(p.adminToken, ["owner"]); const date = String(p.date || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply(false, "วันที่ต้องเป็น YYYY-MM-DD");
    const row: any = { date, name: String(p.name || "วันหยุด") };
    if (p.multiplier !== undefined && p.multiplier !== null && p.multiplier !== "") row.multiplier = Math.max(0, num(p.multiplier));
    await db.from("holidays").upsert(row, { onConflict: "date" });
    audit(a.display_name, "holiday_saved", date, String(p.name || "") + (row.multiplier ? " ×" + row.multiplier : "")); const { data: closed } = await db.from("payroll_periods").select("payroll_id").eq("status", "locked").lte("start_date", date).gte("end_date", date);
    const message = closed?.length ? `บันทึกวันหยุดแล้ว แต่งวด ${closed.map((r: any) => r.payroll_id).join(", ")} ปิดไปแล้ว ยอดงวดนั้นไม่เปลี่ยน` : "บันทึกวันหยุดแล้ว";
    return reply(true, message, { message, closed: !!closed?.length });
  },
  async admin_delete_holiday(p) { const a = await verify(p.adminToken, ["owner"]); await db.from("holidays").delete().eq("date", String(p.date || "")); audit(a.display_name, "holiday_deleted", String(p.date || "")); return reply(true, "ลบวันหยุดแล้ว"); },
  // Read-only impact preview (separate action so an older deploy rejects it
  // instead of silently performing a real import).
  async admin_record_attendance(p) {
    const a = await verify(p.adminToken, OPS);
    const employeeId = String(p.employeeId || "").trim().toUpperCase(), eventType = String(p.eventType || "");
    if (!employeeId || !["check_in", "check_out"].includes(eventType)) return reply(false, "ข้อมูลไม่ครบ");
    const { error } = await db.from("attendance_log").insert({ employee_id: employeeId, site_id: "", event_type: eventType, event_time: nowISO(), validity: "accepted", source: "admin_manual:" + a.display_name, review_status: "accepted" });
    if (error) return reply(false, error.message);
    audit(a.display_name, "attendance_admin", employeeId, eventType);
    return reply(true, eventType === "check_in" ? "ลงเวลาเข้าแล้ว" : "ลงเวลาออกแล้ว");
  },
  async admin_record_attendance_correction(p) {
    await verify(p.adminToken, OPS);
    return reply(false, "ระบบปิดการแก้ไขเวลาย้อนหลังแล้ว ใช้การลงเวลาเข้า/ออกจริงและตั้งกติกา OT จากหลังบ้านแทน");
  },
  async admin_attendance_days(p) {
    await verify(p.adminToken);
    const start = String(p.startDate || todayISO()), end = String(p.endDate || todayISO());
    const [{ data: logs }, names] = await Promise.all([
      payrollLogs(start, end, p.employeeId ? String(p.employeeId).toUpperCase() : undefined), nameMap()
    ]);
    const byKey: Record<string, any> = {};
    (logs || []).forEach((r: any) => {
      const day = dayOf(r.event_time), key = r.employee_id + "|" + day, t = new Date(r.event_time).getTime();
      const it = byKey[key] || { employeeId: r.employee_id, date: day, inTs: null, outTs: null };
      if (r.event_type === "check_in") it.inTs = it.inTs ? Math.min(it.inTs, t) : t;
      if (r.event_type === "check_out") it.outTs = it.outTs ? Math.max(it.outTs, t) : t;
      byKey[key] = it;
    });
    const days = Object.values(byKey).map((it: any) => {
      const workedMinutes = it.inTs && it.outTs && it.outTs > it.inTs ? Math.round((it.outTs - it.inTs) / 60000) : 0;
      return {
      employeeId: it.employeeId, name: names[it.employeeId]?.name || it.employeeId, date: it.date,
      checkIn: it.inTs ? hhmm(it.inTs) : "", checkOut: it.outTs ? hhmm(it.outTs) : "",
      workedMinutes,
      status: !it.inTs || !it.outTs ? "incomplete" : workedMinutes < 15 ? "anomaly" : "complete",
    }; }).sort((a: any, b: any) => (a.date === b.date ? a.employeeId.localeCompare(b.employeeId) : a.date < b.date ? 1 : -1));
    return reply(true, "Attendance days loaded", { startDate: start, endDate: end, days });
  },
  async admin_void_attendance_day(p) {
    const a = await verify(p.adminToken, OPS);
    const employeeId = String(p.employeeId || "").trim().toUpperCase(), date = String(p.date || "").trim();
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply(false, "ต้องระบุพนักงานและวันที่");
    await ensurePayrollDateEditable(date, employeeId);
    const { data } = await db.from("attendance_log").select("id,event_time").eq("employee_id", employeeId).eq("validity", "accepted")
      .gte("event_time", date + "T00:00:00+07:00").lte("event_time", date + "T23:59:59+07:00");
    const ids = (data || []).map((r: any) => r.id);
    if (!ids.length) return reply(false, "ไม่พบบันทึกเวลาที่ใช้งานอยู่ของวันนั้น");
    await db.from("attendance_log").update({ validity: "voided", source: "voided by " + a.display_name }).in("id", ids);
    audit(a.display_name, "attendance_voided", employeeId, date + " · " + ids.length + " rows");
    return reply(true, "ยกเลิกบันทึกเวลาแล้ว (ยังเก็บไว้ในประวัติ)", { employeeId, date, voided: ids.length });
  },
  async admin_set_attendance_time(p) {
    const a = await verify(p.adminToken, OPS);
    const employeeId = String(p.employeeId || "").trim().toUpperCase(), date = String(p.date || "").trim();
    const field = String(p.eventType || ""), time = String(p.time || "").trim();
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !["check_in", "check_out"].includes(field)) return reply(false, "ข้อมูลไม่ครบ");
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return reply(false, "รูปแบบเวลาไม่ถูกต้อง (HH:MM)");
    if (time && date > todayISO()) return reply(false, "ลงเวลาล่วงหน้าไม่ได้ · เลือกวันนี้หรือวันที่ผ่านมาแล้ว");
    await ensurePayrollDateEditable(date, employeeId);
    if (typeof p.expectedTime !== "string") return reply(false, "กรุณาโหลดหน้าตรวจเวลาใหม่ก่อนแก้ไข");
    // Check-out must be after check-in (the screen checks too; this is the guard).
    if (time) {
      const other = field === "check_in" ? "check_out" : "check_in";
      const { data: ev } = await db.from("attendance_log").select("event_time").eq("employee_id", employeeId).eq("validity", "accepted").eq("event_type", other)
        .gte("event_time", date + "T00:00:00+07:00").lte("event_time", date + "T23:59:59+07:00").order("event_time", { ascending: field === "check_out" }).limit(1);
      const t = ev?.[0]?.event_time;
      if (t) {
        const hm = new Date(Date.parse(t) + 7 * 3600000).toISOString().slice(11, 16);
        if (field === "check_out" ? time <= hm : time >= hm) return reply(false, field === "check_out" ? `เวลาออกต้องหลังเวลาเข้า (${hm})` : `เวลาเข้าต้องก่อนเวลาออก (${hm})`);
      }
    }
    const { error } = await db.rpc("bvn_edit_time", {
      p_employee: employeeId, p_day: date, p_field: field, p_time: time,
      p_expected: p.expectedTime, p_actor: a.display_name
    });
    if (error) return reply(false, error.message);
    if (time) {
      audit(a.display_name, "attendance_set", employeeId, date + " " + field + " " + time+" "+String(p.reason||"").slice(0,500));
      return reply(true, (field === "check_in" ? "ตั้งเวลาเข้า" : "ตั้งเวลาออก") + " " + time + " แล้ว", { employeeId, date, eventType: field, time });
    }
    audit(a.display_name, "attendance_clear", employeeId, date + " " + field);
    return reply(true, (field === "check_in" ? "ลบเวลาเข้า" : "ลบเวลาออก") + "แล้ว (ยังเก็บไว้ในประวัติ)", { employeeId, date, eventType: field, time: "" });
  },

  async admin_list_leave_requests(p) {
    await verify(p.adminToken, OPS);
    const { data } = await db.from("leave_requests").select("*").order("submitted_at", { ascending: false });
    return reply(true, "ok", { requests: (data || []).map((r: any) => ({ requestId: r.request_id, employeeId: r.employee_id, leaveType: r.leave_type, startDate: r.start_date, endDate: r.end_date, reason: r.reason, status: r.status, submittedAt: r.submitted_at, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at, reviewerNote: r.reviewer_note || "" })) });
  },
  async admin_review_leave(p) {
    const a = await verify(p.adminToken, OPS);
    const id = String(p.requestId || ""), decision = lc(p.decision), note = String(p.note || "").trim();
    if (!id || !["approved", "rejected"].includes(decision)) return reply(false, "คำสั่งไม่ถูกต้อง");
    // Approving leave changes pay for its dates; a locked period's amounts are
    // a fixed snapshot, so the approval would silently never be paid. Ask the
    // owner to unlock first (same rule as attendance edits and OT).
    if (decision === "approved") {
      const { data: req } = await db.from("leave_requests").select("employee_id,start_date,end_date").eq("request_id", id).maybeSingle();
      if (req) {
        const hit = await lockedPayrollForDate(String(req.start_date), req.employee_id, String(req.end_date || req.start_date));
        if (hit) return reply(false, `วันลานี้อยู่ในงวด ${hit} ที่ปิดแล้ว — ให้เจ้าของร้านเปิดงวดกลับมาแก้ก่อนอนุมัติ (ถ้ายังไม่จ่าย) หรือบันทึกรายการปรับในงวดถัดไป`);
      }
    }
    const { data } = await db.from("leave_requests").update({ status: decision, reviewed_by: a.display_name, reviewed_at: nowISO() }).eq("request_id", id).eq("status", "pending").select();
    if (!data || !data.length) return reply(false, "ไม่พบคำขอที่รออนุมัติ");
    // reviewer_note is optional until patch_leave_reviewer_note.sql is applied;
    // storing it must never block or undo the decision above.
    if (note) { const upd = await db.from("leave_requests").update({ reviewer_note: note }).eq("request_id", id); if (upd.error) console.warn("leave reviewer_note not stored (column missing?)", upd.error.message); }
    audit(a.display_name, "leave_" + decision, id, note); return reply(true, "บันทึกการตัดสินใจแล้ว");
  },
  async admin_leave_usage(p) {
    await verify(p.adminToken, OPS);
    const s = await settingsMap(), today = todayISO(), year = Number(today.slice(0, 4));
    const from = year + "-01-01", to = year + "-12-31";
    const quota = leaveQuota(s, today);
    const holidays = await leaveHolidays(from, to);
    const [{ data: lv, error }, names] = await Promise.all([db.from("leave_requests").select("*").eq("status", "approved").gte("end_date", from).lte("start_date", to), nameMap()]);
    if (error) throw error;
    const requests = new Map<string, NonNullable<typeof lv>>();
    for (const row of lv || []) {
      if (!requests.has(row.employee_id)) requests.set(row.employee_id, []);
      requests.get(row.employee_id)!.push(row);
    }
    const rows = Object.keys(names).filter((id) => names[id].status === "active").map((id) => {
      const u = summarizeLeave(requests.get(id) || [], from, to, s, holidays);
      return { employeeId: id, name: names[id].name, usedSick: u.sick, usedPersonal: u.personal, usedVacation: u.vacation, usedOther: u.other };
    }).sort((a, b) => a.employeeId.localeCompare(b.employeeId));
    return reply(true, "ok", { year, quota, rows });
  },

  async admin_list_time_requests(p) {
    await verify(p.adminToken, OPS);
    const data: any[] = [];
    for (;;) {
      let q = db.from("time_requests").select("*").eq("request_type","overtime");
      if (p.startDate && p.endDate) q = q.gte("work_date",p.startDate).lte("work_date",p.endDate);
      const page = await q.order("submitted_at",{ascending:false}).order("request_id").range(data.length,data.length+499);
      if (page.error) throw page.error;
      data.push(...(page.data || []));
      if (!page.data || page.data.length < 500) break;
    }
    return reply(true, "ok", { requests: (data || []).map((r: any) => ({ requestId: r.request_id, employeeId: r.employee_id, requestType: r.request_type, workDate: r.work_date, requestedMinutes: r.requested_minutes, reason: r.reason, status: r.status, submittedAt: r.submitted_at, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at, reviewerNote: r.reviewer_note })) });
  },
  async admin_review_time_request(p) {
    const a = await verify(p.adminToken, OPS);
    const id = String(p.requestId || ""), decision = lc(p.decision), note = String(p.reviewerNote || "").trim();
    if (!id || !["approved", "rejected"].includes(decision)) return reply(false, "คำสั่งไม่ถูกต้อง");
    const { data: request } = await db.from("time_requests").select("*").eq("request_id", id).eq("request_type", "overtime").eq("status", "pending").maybeSingle();
    if (!request) return reply(false, "ไม่พบคำขอที่รออนุมัติ");
    const lockedPayroll = decision === "approved" ? await lockedPayrollForDate(request.work_date, request.employee_id) : "";
    if (lockedPayroll) return reply(false, `งวด ${lockedPayroll} ถูกปิดแล้ว ไม่สามารถอนุมัติ OT ย้อนหลังได้ ให้บันทึกปรับในงวดถัดไป`);
    if (decision === "approved" && otCutoffBlocked(request.work_date, await settingsMap())) return reply(false, "เกินวันตัดรอบ OT แล้ว ให้บันทึกรายการปรับในงวดถัดไป");
    if(decision==="approved") {
      try { await previewPayroll(request.work_date,request.work_date,[],{},"all",[request]); }
      catch(e){return reply(false,String(e));}
    }
    const { data } = await db.from("time_requests").update({ status: decision, reviewed_by: a.display_name, reviewed_at: nowISO(), reviewer_note: note }).eq("request_id", id).eq("request_type", "overtime").eq("status", "pending").select();
    if (!data || !data.length) return reply(false, "ไม่พบคำขอที่รออนุมัติ");
    audit(a.display_name, "time_request_" + decision, id, note); return reply(true, "บันทึกการตัดสินใจแล้ว");
  },
  async admin_review_time_requests_bulk(p) {
    const a = await verify(p.adminToken, OPS);
    const ids = [...new Set((Array.isArray(p.requestIds) ? p.requestIds : []).map((x: any) => String(x).trim()).filter(Boolean))].slice(0, 100);
    const decision = lc(p.decision), note = String(p.reviewerNote || "").trim().slice(0, 500);
    if (!ids.length || !["approved", "rejected"].includes(decision)) return reply(false, "เลือกรายการ OT และคำสั่งให้ครบ");
    const { data: rows } = await db.from("time_requests").select("*").in("request_id", ids).eq("request_type", "overtime").eq("status", "pending");
    if (!rows || rows.length !== ids.length) return reply(false, "มีบางรายการไม่อยู่สถานะรออนุมัติ กรุณารีเฟรชข้อมูล");
    if (decision === "approved") {
      const settings = await settingsMap();
      const dates=rows.map((r:any)=>r.work_date).sort();
      try {await previewPayroll(dates[0],dates[dates.length-1],[],{},"all",rows);}
      catch(e){return reply(false,String(e));}
      for (const r of rows) { const locked = await lockedPayrollForDate(r.work_date, r.employee_id); if (locked) return reply(false, `งวด ${locked} ถูกปิดแล้ว ให้บันทึกรายการปรับในงวดถัดไป`); if (otCutoffBlocked(r.work_date, settings)) return reply(false, "มีรายการเกินวันตัดรอบ OT แล้ว ให้บันทึกรายการปรับในงวดถัดไป"); }
    }
    const { data } = await db.from("time_requests").update({ status: decision, reviewed_by: a.display_name, reviewed_at: nowISO(), reviewer_note: note }).in("request_id", ids).eq("request_type", "overtime").eq("status", "pending").select("request_id");
    if (!data || data.length !== ids.length) return reply(false, "บันทึกบางรายการไม่สำเร็จ กรุณารีเฟรชข้อมูล");
    await audit(a.display_name, "time_request_" + decision, ids.join(","), "bulk " + ids.length + (note ? " · " + note : ""));
    return reply(true, `บันทึก OT ${ids.length} รายการแล้ว`, { count: ids.length });
  },
  // Absence → leave (owner 2026-12-21): admin records approved leave for a
  // day the employee missed and reported later. Same guards as leave approval.
  async admin_add_leave(p) {
    const a = await verify(p.adminToken, OPS);
    const employeeId = String(p.employeeId || "").trim().toUpperCase();
    const start = String(p.startDate || ""), end = String(p.endDate || p.startDate || "");
    const type = String(p.leaveType || "").trim(), reason = String(p.reason || "").trim().slice(0, 300);
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return reply(false, "ข้อมูลวันลาไม่ถูกต้อง");
    if (!["ลาป่วย", "ลากิจ", "ลาพักร้อน"].includes(type)) return reply(false, "เลือกประเภทการลา");
    const hit = await lockedPayrollForDate(start, employeeId, end);
    if (hit) return reply(false, `วันลานี้อยู่ในงวด ${hit} ที่ปิดแล้ว — เปิดกลับมาแก้ก่อน หรือบันทึกรายการปรับในงวดถัดไป`);
    const { data: dup } = await db.from("leave_requests").select("request_id").eq("employee_id", employeeId).in("status", ["pending", "approved"]).lte("start_date", end).gte("end_date", start).limit(1);
    if (dup && dup.length) return reply(false, "มีใบลาในช่วงวันนี้อยู่แล้ว");
    const id = "LV-" + crypto.randomUUID();
    const { error } = await db.from("leave_requests").insert({ request_id: id, employee_id: employeeId, leave_type: type, start_date: start, end_date: end, reason: reason || "บันทึกโดยผู้ดูแล", status: "approved", submitted_at: nowISO(), reviewed_by: a.display_name, reviewed_at: nowISO() });
    if (error) return reply(false, error.message);
    audit(a.display_name, "leave_added", id, `${employeeId} · ${type} · ${start}${end !== start ? "–" + end : ""}`);
    return reply(true, "บันทึกวันลาแล้ว", { requestId: id });
  },
  async admin_add_overtime(p) {
    const a = await verify(p.adminToken, OPS);
    const employeeId = String(p.employeeId || "").trim().toUpperCase(), workDate = String(p.workDate || "");
    const minutes = Math.round(num(p.requestedMinutes));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || minutes <= 0 || minutes > 1440) return reply(false, "ข้อมูล OT ไม่ถูกต้อง");
    const lockedPayroll = await lockedPayrollForDate(workDate, employeeId);
    if (lockedPayroll) return reply(false, `งวด ${lockedPayroll} ถูกปิดแล้ว ไม่สามารถเพิ่ม OT ย้อนหลังได้ ให้บันทึกปรับในงวดถัดไป`);
    if (otCutoffBlocked(workDate, await settingsMap())) return reply(false, "เกินวันตัดรอบ OT แล้ว ให้บันทึกรายการปรับในงวดถัดไป");
    const {error:otError}=await db.from("time_requests").insert({ request_id: crypto.randomUUID(), employee_id: employeeId, request_type: "overtime", work_date: workDate, requested_minutes: minutes, reason: String(p.reason || "OT (บันทึกโดยแอดมิน)"), status: "pending", submitted_at: nowISO() });
    if(otError)return reply(false,otError.message);
    audit(a.display_name, "overtime_requested", employeeId, workDate + " · " + minutes + " นาที");
    return reply(true, "ส่ง OT รออนุมัติแล้ว", { employeeId, workDate, requestedMinutes: minutes, status: "pending" });
  },
  async admin_list_payroll_adjustments(p) {
    await verify(p.adminToken, FIN);
    const start = String(p.targetStart || ""), end = String(p.targetEnd || "");
    let q = db.from("payroll_adjustments").select("*").order("created_at", { ascending: false });
    if (/^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end)) q = q.eq("target_start", start).eq("target_end", end);
    const [{ data }, names] = await Promise.all([q, nameMap()]);
    return reply(true, "ok", { adjustments: (data || []).map((r: any) => ({ adjustmentId:r.adjustment_id, employeeId:r.employee_id, name:names[r.employee_id]?.name||r.employee_id, targetStart:r.target_start,targetEnd:r.target_end,type:r.adjustment_type,amount:num(r.amount),reason:r.reason,status:r.status,createdAt:r.created_at,createdBy:r.created_by,appliedPayrollId:r.applied_payroll_id||"" })) });
  },
  // ---------- Direct outsource bills (owner 2026-12-20) ----------
  // Pay an outside person/company without an employee record. Drafts can be
  // edited or deleted; an issued bill (OSB-<พ.ศ.>-NNNN) is final and can only be
  // marked paid or voided with a reason.
  async admin_list_outsource_bills(p) {
    await verify(p.adminToken, FIN);
    const month = String(p.month || "");
    let q = db.from("outsource_bills").select("*").order("bill_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
    if (/^\d{4}-\d{2}$/.test(month)) { const [y, m] = month.split("-").map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); q = q.gte("bill_date", `${month}-01`).lte("bill_date", `${month}-${String(last).padStart(2, "0")}`); }
    const [{ data, error }, { data: payees }] = await Promise.all([q, db.from("outsource_payees").select("*").order("name")]);
    if (error) return reply(false, error.message);
    return reply(true, "ok", {
      bills: (data || []).map(outsourceBillOut),
      payees: (payees || []).map((r: any) => ({ payeeId: r.payee_id, name: r.name, taxId: r.tax_id || "", address: r.address || "", whtRate: num(r.wht_rate) })),
    });
  },
  async admin_save_outsource_bill(p) {
    const a = await verify(p.adminToken, FIN);
    const name = String(p.payeeName || "").trim().slice(0, 160);
    const taxId = String(p.taxId || "").replace(/\D/g, "");
    const address = String(p.address || "").trim().slice(0, 500);
    const rate = num(p.whtRate);
    const billDate = String(p.billDate || ""), payDate = String(p.payDate || "");
    const note = String(p.note || "").trim().slice(0, 500);
    const items = (Array.isArray(p.items) ? p.items : []).map((i: any) => {
      const qty = round(num(i.qty) || 0), unit = round(num(i.unitPrice) || 0);
      return { label: String(i.label || "").trim().slice(0, 160), qty, unitPrice: unit, amount: round(qty * unit) };
    }).filter((i: any) => i.label || i.amount);
    if (!name) return reply(false, "กรอกชื่อผู้รับเงิน");
    if (taxId && taxId.length !== 13) return reply(false, "เลขผู้เสียภาษีต้องมี 13 หลัก");
    if (![0, 1, 2, 3, 5].includes(rate)) return reply(false, "อัตราหัก ณ ที่จ่ายต้องเป็น 0, 1, 2, 3 หรือ 5%");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate)) return reply(false, "เลือกวันที่บิล");
    if (payDate && !/^\d{4}-\d{2}-\d{2}$/.test(payDate)) return reply(false, "วันที่จ่ายไม่ถูกต้อง");
    if (!items.length || items.length > 50) return reply(false, "เพิ่มรายการงานอย่างน้อย 1 รายการ (ไม่เกิน 50)");
    if (items.some((i: any) => !i.label || !(i.qty > 0) || !(i.unitPrice > 0))) return reply(false, "ทุกรายการต้องมีชื่องาน จำนวน และราคามากกว่า 0");
    const subtotal = round(items.reduce((t: number, i: any) => t + i.amount, 0));
    const bonus = round(Math.max(0, num(p.attendanceBonus) || 0));
    const gross = round(subtotal + bonus);
    const wht = round(gross * rate / 100);
    const advance = round(Math.max(0, num(p.advanceDeduction) || 0));
    if (advance > round(gross - wht)) return reply(false, "ยอดหักเงินเบิกต้องไม่เกินยอดหลังหัก ณ ที่จ่าย");
    const net = round(gross - wht - advance);
    // An issued bill is final: refuse before touching the payee list.
    if (p.billId) {
      const { data: cur0 } = await db.from("outsource_bills").select("status").eq("bill_id", String(p.billId)).maybeSingle();
      if (!cur0) return reply(false, "ไม่พบร่างบิล");
      if (cur0.status !== "draft") return reply(false, "บิลที่ออกแล้วแก้ไม่ได้ · ยกเลิกแล้วออกใหม่");
    }
    // Remember the payee for next time (same name + tax id = same payee).
    const { data: found } = await db.from("outsource_payees").select("payee_id").ilike("name", name.replace(/[%_\\]/g, (m) => "\\" + m)).eq("tax_id", taxId || "").maybeSingle();
    let payeeId = found?.payee_id;
    if (!payeeId && !taxId) { const { data: f2 } = await db.from("outsource_payees").select("payee_id").ilike("name", name.replace(/[%_\\]/g, (m) => "\\" + m)).is("tax_id", null).maybeSingle(); payeeId = f2?.payee_id; }
    if (payeeId) await db.from("outsource_payees").update({ address: address || null, wht_rate: rate, updated_at: nowISO() }).eq("payee_id", payeeId);
    else { const { data: ins, error: pe } = await db.from("outsource_payees").insert({ name, tax_id: taxId || null, address: address || null, wht_rate: rate }).select("payee_id").single(); if (pe) return reply(false, pe.message); payeeId = ins.payee_id; }
    const row = { payee_id: payeeId, payee_name: name, payee_tax_id: taxId || null, payee_address: address || null, bill_date: billDate, pay_date: payDate || null, items, subtotal, wht_rate: rate, wht, attendance_bonus: bonus, advance_deduction: advance, net, note: note || null, updated_at: nowISO() };
    let billId = String(p.billId || "");
    if (billId) {
      const { data: cur } = await db.from("outsource_bills").select("status").eq("bill_id", billId).maybeSingle();
      if (!cur) return reply(false, "ไม่พบร่างบิล");
      if (cur.status !== "draft") return reply(false, "บิลที่ออกแล้วแก้ไม่ได้ · ยกเลิกแล้วออกใหม่");
      const { error } = await db.from("outsource_bills").update(row).eq("bill_id", billId).eq("status", "draft");
      if (error) return reply(false, error.message);
    } else {
      const { data: ins, error } = await db.from("outsource_bills").insert({ ...row, status: "draft", created_at: nowISO(), created_by: a.display_name }).select("bill_id").single();
      if (error) return reply(false, error.message);
      billId = ins.bill_id;
    }
    if (!p.issue) return reply(true, "บันทึกร่างแล้ว", { billId });
    const { data: billNo, error: ie } = await db.rpc("issue_outsource_bill", { p_bill_id: billId, p_issued_by: a.display_name });
    if (ie) return reply(false, ie.message.includes("BILL_NOT_DRAFT") ? "บิลนี้ออกไปแล้ว" : ie.message, { billId });
    await audit(a.display_name, "outsource_bill_issued", String(billNo), `${name} · ${subtotal}${bonus ? ` + เบี้ยขยัน ${bonus}` : ""} − WHT ${wht}${advance ? ` − เบิก ${advance}` : ""} = ${net}`);
    const { data: bill } = await db.from("outsource_bills").select("*").eq("bill_id", billId).single();
    return reply(true, "ออกบิลแล้ว", { billId, billNo, bill: outsourceBillOut(bill) });
  },
  async admin_get_outsource_bill(p) {
    await verify(p.adminToken, FIN);
    const { data } = await db.from("outsource_bills").select("*").eq("bill_id", String(p.billId || "")).maybeSingle();
    if (!data) return reply(false, "ไม่พบบิล");
    return reply(true, "ok", { bill: outsourceBillOut(data) });
  },
  async admin_delete_outsource_draft(p) {
    await verify(p.adminToken, FIN);
    const id = String(p.billId || "");
    const { data: cur } = await db.from("outsource_bills").select("status").eq("bill_id", id).maybeSingle();
    if (!cur) return reply(false, "ไม่พบร่างบิล");
    if (cur.status !== "draft") return reply(false, "ลบได้เฉพาะร่าง · บิลที่ออกแล้วให้ยกเลิกแทน");
    const { error } = await db.from("outsource_bills").delete().eq("bill_id", id).eq("status", "draft");
    if (error) return reply(false, error.message);
    return reply(true, "ลบร่างแล้ว");
  },
  async admin_mark_outsource_bill_paid(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.billId || ""), ref = String(p.ref || "").trim().slice(0, 120);
    const { data: cur } = await db.from("outsource_bills").select("status,bill_no,net").eq("bill_id", id).maybeSingle();
    if (!cur) return reply(false, "ไม่พบบิล");
    if (cur.status !== "unpaid") return reply(false, cur.status === "paid" ? "บิลนี้จ่ายแล้ว" : "บิลนี้ยังไม่ได้ออกหรือถูกยกเลิก");
    const { error } = await db.from("outsource_bills").update({ status: "paid", paid_at: nowISO(), paid_ref: ref || null, paid_by: a.display_name, updated_at: nowISO() }).eq("bill_id", id).eq("status", "unpaid");
    if (error) return reply(false, error.message);
    await audit(a.display_name, "outsource_bill_paid", cur.bill_no, `${cur.net}${ref ? " · " + ref : ""}`);
    return reply(true, "บันทึกว่าจ่ายแล้ว");
  },
  async admin_void_outsource_bill(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.billId || ""), reason = String(p.reason || "").trim().slice(0, 500);
    if (!reason) return reply(false, "ระบุเหตุผลที่ยกเลิก");
    const { data: cur } = await db.from("outsource_bills").select("status,bill_no,net").eq("bill_id", id).maybeSingle();
    if (!cur) return reply(false, "ไม่พบบิล");
    // Owner 2026-12-21: a paid bill is final (money left, WHT owed); only an
    // unpaid bill can be voided.
    if (cur.status === "paid") return reply(false, "บิลนี้จ่ายแล้ว ยกเลิกไม่ได้");
    if (cur.status !== "unpaid") return reply(false, "ยกเลิกได้เฉพาะบิลที่ยังไม่จ่าย");
    const { error } = await db.from("outsource_bills").update({ status: "void", void_reason: reason, voided_at: nowISO(), voided_by: a.display_name, updated_at: nowISO() }).eq("bill_id", id).eq("status", "unpaid");
    if (error) return reply(false, error.message);
    await audit(a.display_name, "outsource_bill_void", cur.bill_no, `${cur.status} ${cur.net} · ${reason}`);
    return reply(true, "ยกเลิกบิลแล้ว");
  },
  // Remove a pending (not yet locked) extra item. Applied items belong to a
  // locked run and can only change through unlock.
  async admin_delete_payroll_adjustment(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.adjustmentId || "").trim();
    if (!id) return reply(false, "ไม่พบรายการ");
    const { data: row } = await db.from("payroll_adjustments").select("*").eq("adjustment_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบรายการ อาจถูกลบไปแล้ว");
    if (row.status !== "pending") return reply(false, "รายการนี้อยู่ในงวดที่ปิดแล้ว · เปิดงวดกลับมาแก้ก่อน");
    const { error } = await db.from("payroll_adjustments").delete().eq("adjustment_id", id).eq("status", "pending");
    if (error) return reply(false, error.message);
    await audit(a.display_name, "payroll_adjustment_deleted", `${row.employee_id}:${row.target_start}:${row.target_end}`, `${row.adjustment_type} ${row.amount} · ${row.reason}`);
    return reply(true, "ลบรายการแล้ว");
  },
  async admin_update_payroll_adjustment(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.adjustmentId || "").trim(), type = lc(p.type), amount = round(num(p.amount)), reason = String(p.reason || "").trim().slice(0, 500);
    if (!["earning", "deduction"].includes(type) || amount <= 0 || !reason) return reply(false, "ระบุชื่อรายการ ประเภท และจำนวนเงิน");
    const { data: row } = await db.from("payroll_adjustments").select("*").eq("adjustment_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบรายการ อาจถูกลบไปแล้ว");
    if (row.status !== "pending") return reply(false, "รายการนี้อยู่ในงวดที่ปิดแล้ว · เปิดงวดกลับมาแก้ก่อน");
    const { error } = await db.from("payroll_adjustments").update({ adjustment_type: type, amount, reason }).eq("adjustment_id", id).eq("status", "pending");
    if (error) return reply(false, error.message);
    await audit(a.display_name, "payroll_adjustment_edited", `${row.employee_id}:${row.target_start}:${row.target_end}`, `${row.adjustment_type} ${row.amount} · ${row.reason} → ${type} ${amount} · ${reason}`);
    return reply(true, "แก้ไขรายการแล้ว");
  },
  async admin_list_recurring_items(p) {
    await verify(p.adminToken, FIN);
    return reply(true, "ok", { items: recurringItems(await settingsMap()) });
  },
  async admin_save_recurring_item(p) {
    const a = await verify(p.adminToken, FIN);
    const employeeId = String(p.employeeId || "").trim().toUpperCase(), label = String(p.label || "").trim().slice(0, 120), type = lc(p.type), amount = round(num(p.amount));
    const startDate = String(p.startDate || ""), endDate = String(p.endDate || "");
    if (!employeeId || !label || !["earning", "deduction"].includes(type) || amount <= 0) return reply(false, "ระบุพนักงาน ชื่อรายการ ประเภท และจำนวนเงิน");
    if ((startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) || (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) || (startDate && endDate && endDate < startDate)) return reply(false, "วันที่เริ่ม/สิ้นสุดไม่ถูกต้อง");
    const list = recurringItems(await settingsMap());
    const id = String(p.id || "") || ("REC-" + crypto.randomUUID().slice(0, 8));
    const item = { id, employeeId, label, type, amount, active: p.active !== false, startDate, endDate };
    const i = list.findIndex((x) => x.id === id); if (i >= 0) list[i] = item; else list.push(item);
    const { error } = await db.from("settings").upsert([{ key: "recurring_items", value: JSON.stringify(list) }], { onConflict: "key" });
    if (error) return reply(false, error.message);
    await audit(a.display_name, "recurring_item_saved", employeeId, `${type} ${amount} · ${label}${item.active ? "" : " (หยุด)"}`);
    return reply(true, "บันทึกรายการประจำแล้ว", { item });
  },
  async admin_delete_recurring_item(p) {
    const a = await verify(p.adminToken, FIN);
    const list = recurringItems(await settingsMap()), id = String(p.id || "");
    const it = list.find((x) => x.id === id); if (!it) return reply(false, "ไม่พบรายการ");
    const { error } = await db.from("settings").upsert([{ key: "recurring_items", value: JSON.stringify(list.filter((x) => x.id !== id)) }], { onConflict: "key" });
    if (error) return reply(false, error.message);
    await audit(a.display_name, "recurring_item_deleted", it.employeeId, `${it.type} ${it.amount} · ${it.label}`);
    return reply(true, "ลบรายการประจำแล้ว");
  },
  async client_error(p) {
    // Public on purpose: the employee app may fail before login. Size-capped,
    // de-duplicated in logError and covered by the per-IP rate limit.
    const source = p.source === "employee" ? "employee" : "admin";
    let actor = "";
    try { if (p.adminToken) actor = (await verify(p.adminToken)).display_name; } catch (_) { /* expired session still reports */ }
    await logError(source, String(p.where || "").slice(0, 80), String(p.message || ""), String(p.stack || ""), { actor, url: String(p.url || ""), userAgent: String(p.userAgent || "") });
    return reply(true, "ok");
  },
  async admin_list_errors(p) {
    await verify(p.adminToken, ["owner"]);
    const { data, error } = await db.from("error_log").select("*").order("last_at", { ascending: false }).limit(200);
    if (error) return reply(false, error.message);
    return reply(true, "ok", { errors: (data || []).map((e: any) => ({ id: e.id, at: e.at, lastAt: e.last_at, source: e.source, action: e.action, message: e.message, detail: e.detail, actor: e.actor, url: e.url, userAgent: e.user_agent, count: e.count })) });
  },
  async admin_clear_errors(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const { error } = await db.from("error_log").delete().gte("id", 0);
    if (error) return reply(false, error.message);
    await audit(a.display_name, "error_log_cleared", "error_log", "");
    return reply(true, "ล้างรายการข้อผิดพลาดแล้ว");
  },
  async admin_create_payroll_adjustment(p) {
    const a = await verify(p.adminToken, FIN);
    const employeeId=String(p.employeeId||"").trim().toUpperCase(), start=String(p.targetStart||""), end=String(p.targetEnd||"");
    const type=lc(p.type), amount=round(num(p.amount)), reason=String(p.reason||"").trim().slice(0,500);
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end<start || !["earning","deduction"].includes(type) || amount<=0 || !reason) return reply(false,"ข้อมูลรายการปรับยอดไม่ครบ");
    const { data: emp }=await db.from("employees").select("employee_id").eq("employee_id",employeeId).maybeSingle();
    if(!emp) return reply(false,"ไม่พบพนักงาน");
    // Per person: daily and outsource runs share the same dates.
    const locked=await lockedPayrollForDate(start,employeeId,end);
    if(locked) return reply(false,`งวด ${locked} ของคนนี้ปิดแล้ว ให้เลือกงวดถัดไปที่ยังไม่ปิด`);
    const { error }=await db.from("payroll_adjustments").insert({adjustment_id:crypto.randomUUID(),employee_id:employeeId,target_start:start,target_end:end,adjustment_type:type,amount,reason,status:"pending",created_at:nowISO(),created_by:a.display_name});
    if(error) return reply(false,error.message);
    await audit(a.display_name,"payroll_adjustment_created",`${employeeId}:${start}:${end}`,`${type} ${amount} · ${reason}`);
    return reply(true,"บันทึกรายการปรับยอดงวดถัดไปแล้ว");
  },

  async admin_list_pay_rules(p) {
    await verify(p.adminToken, FIN);
    const [{ data: rules, error }, names, s] = await Promise.all([db.from("payroll_rules").select("*"), nameMap(), settingsMap()]);
    if (error) return reply(false, error.message);
    const by: Record<string, any> = {}; (rules || []).forEach((r: any) => (by[r.employee_id] = r));
    const out = Object.keys(names).map((id) => {
      const history = payTimeline(by[id]);
      const r = rateOn(history, todayISO());
      return { employeeId: id, name: names[id].name, role: names[id].role, status: names[id].status, payWeeklyFrom: /^\d{4}-\d{2}$/.test(s["payweek:" + id] || "") ? s["payweek:" + id] : "", hasRule: !!r, history: history.map(v=>({effectiveFrom:v.effective_from||"",baseRate:num(v.base_rate),payBasis:v.pay_basis})),
        payBasis: r ? r.pay_basis : "", baseRate: r ? num(r.base_rate) : null, standardHours: r ? num(r.standard_hours) : 8,
        otEnabled: r ? !!r.ot_enabled : false, otMultiplier: r ? num(r.ot_multiplier) : 1.5, otHourlyRate: r && num(r.ot_hourly_rate) > 0 ? num(r.ot_hourly_rate) : null, premiumDate: r ? r.premium_date || "" : "",
        premiumMultiplier: r ? num(r.premium_multiplier) : 1, otherDeduction: r ? num(r.other_deduction) : 0, daysPerMonth: r ? num(r.days_per_month) : 30,
        effectiveFrom: r && r.effective_from ? String(r.effective_from).slice(0, 10) : "",
        updatedAt: r ? r.updated_at || "" : "", updatedBy: r ? r.updated_by || "" : "" };
    }).sort((a, b) => (a.status === b.status ? a.employeeId.localeCompare(b.employeeId) : a.status === "active" ? -1 : 1));
    return reply(true, "ok", { rules: out });
  },
  async admin_upsert_pay_rule(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.employeeId || "").trim().toUpperCase(), basis = lc(p.payBasis);
    if (!["daily", "hourly", "monthly"].includes(basis)) return reply(false, "รูปแบบค่าจ้างไม่ถูกต้อง");
    if (num(p.baseRate) < 0 || num(p.standardHours) <= 0 || num(p.standardHours) > 24 || num(p.otMultiplier) < 0 || num(p.premiumMultiplier) < 0 || num(p.otHourlyRate) < 0) return reply(false, "ตั้งค่าอัตราค่าจ้างไม่ถูกต้อง");
    const row = { employee_id: id, pay_basis: basis, base_rate: num(p.baseRate), standard_hours: num(p.standardHours) || 8, ot_enabled: p.otEnabled === true, ot_hourly_rate: num(p.otHourlyRate) > 0 ? round(num(p.otHourlyRate)) : null, ot_multiplier: num(p.otMultiplier) || 1.5, premium_date: String(p.premiumDate || ""), premium_multiplier: num(p.premiumMultiplier) || 1, other_deduction: num(p.otherDeduction), days_per_month: num(p.daysPerMonth) || 30, updated_at: nowISO(), updated_by: a.display_name };
    if (basis !== "monthly" && /^\d{4}-\d{2}$/.test((await settingsMap())["payweek:" + id] || "")) return reply(false, "คนนี้ตั้งให้รับเงินเดือนทุกสัปดาห์อยู่ · เปลี่ยนเป็นจ่ายสิ้นเดือนครั้งเดียวก่อน แล้วค่อยเปลี่ยนรูปแบบค่าจ้าง");
    const eff = String(p.effectiveFrom || todayISO());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eff) || !Number.isFinite(Date.parse(eff)) || new Date(eff).toISOString().slice(0,10)!==eff) return reply(false,"วันที่มีผลไม่ถูกต้อง");
    if (row.base_rate <= 0 || row.days_per_month < 1 || row.days_per_month > 31) return reply(false,"ตรวจสอบค่าจ้างและจำนวนวันต่อเดือน");
    const paidRun = await paidRunSince(id, eff);
    if (paidRun) return reply(false, `คนนี้ปิดยอดถึงวันที่ ${paidRun.end} แล้ว (งวด ${paidRun.id}) ค่าจ้างใหม่จะไม่ย้อนไปแก้งวดนั้น · เลือกวันที่มีผลตั้งแต่ ${nextISO(paidRun.end)} แล้วบันทึกส่วนต่างเป็นรายการเพิ่มในงวดถัดไป หรือเปิดงวดนั้นกลับมาแก้ก่อน`);
    const { data: before } = await db.from("payroll_rules").select("*").eq("employee_id", id).maybeSingle();
    const { error } = await db.from("payroll_rules").upsert({ ...row, effective_from: eff }, { onConflict: "employee_id" });
    if (error) return reply(false, error.message);
    // Settings other than the pay rate and pay type (OT, hours, days per month,
    // other deduction, special day) apply from this date onward: re-save every
    // later dated rate with them, so a scheduled raise does not silently drop a
    // fixed OT rate. Each upsert goes through the history trigger as usual.
    const carry = { standard_hours: row.standard_hours, ot_enabled: row.ot_enabled, ot_hourly_rate: row.ot_hourly_rate, ot_multiplier: row.ot_multiplier,
      premium_date: row.premium_date, premium_multiplier: row.premium_multiplier, other_deduction: row.other_deduction, days_per_month: row.days_per_month };
    const later = payTimeline(before).filter((r: any) => r.effective_from && r.effective_from > eff).sort((x: any, y: any) => String(x.effective_from).localeCompare(String(y.effective_from)));
    for (const r of later) {
      const { rate_history: _h, ...plain } = r;
      const { error: e2 } = await db.from("payroll_rules").upsert({ ...plain, ...carry, employee_id: id, updated_by: a.display_name }, { onConflict: "employee_id" });
      if (e2) return reply(false, "บันทึกอัตราล่วงหน้าไม่สำเร็จ: " + e2.message);
    }
    audit(a.display_name, "pay_rule_saved", id, basis + " @ " + row.base_rate + (eff ? " มีผล " + eff : ""));
    return reply(true, "บันทึกค่าจ้างแล้ว", { employeeId: id });
  },

  async admin_salary_transfers(p) {
    await verify(p.adminToken, FIN);
    const [now, ledger] = await Promise.all([salaryTransfers(), salaryLedger()]);
    return reply(true, "ok", { ...now, ledger });
  },
  async admin_save_pay_schedule(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.employeeId || "").trim().toUpperCase(), key = "payweek:" + id, month = todayISO().slice(0, 7), next = nextISO(monthEnd(month)).slice(0, 7);
    const s = await settingsMap(), first = month + "-01";
    const { data: rule } = await db.from("payroll_rules").select("*").eq("employee_id", id).maybeSingle();
    if (!rule) return reply(false, "ตั้งค่าจ้างของพนักงานคนนี้ก่อน");
    if (p.weekly !== true) {
      const { data: rows, error } = await db.from("salary_transfers").select("month_start").eq("employee_id", id).order("month_start", { ascending: false }).limit(1);
      if (error) return reply(false, error.message);
      if (rows?.length && !(await lockedPayrollForDate(rows[0].month_start, id))) return reply(false, "เดือนนี้โอนให้คนนี้ไปแล้วบางส่วน · ปิดเดือนก่อน แล้วค่อยเปลี่ยนเป็นจ่ายสิ้นเดือน");
      if (s[key]) { const { error: e } = await db.from("settings").upsert([{ key, value: "off" }], { onConflict: "key" }); if (e) return reply(false, e.message); }
      await audit(a.display_name, "pay_schedule_saved", id, "จ่ายสิ้นเดือนครั้งเดียว");
      return reply(true, "บันทึกแล้ว จ่ายสิ้นเดือนครั้งเดียว");
    }
    const from = String(p.fromMonth || ""), before = round(num(p.paidBefore));
    if (!/^\d{4}-\d{2}$/.test(from) || lc(rateOn(payTimeline(rule), monthEnd(from))?.pay_basis) !== "monthly") return reply(false, "จ่ายแบบนี้ใช้ได้เฉพาะพนักงานรายเดือน");
    const { data: emp } = await db.from("employees").select("employment_type").eq("employee_id", id).maybeSingle();
    if (lc(emp?.employment_type) === "outsource") return reply(false, "ผู้รับเหมาใช้รอบจ่ายของผู้รับเหมา");
    if (["semimonthly", "weekly"].includes(s.pay_frequency)) return reply(false, "ร้านตั้งรอบจ่ายรายเดือนไว้มากกว่าเดือนละครั้ง · เปลี่ยนเป็นเดือนละครั้งในหน้าตั้งค่าก่อน");
    if (from !== month && from !== next) return reply(false, "เลือกเริ่มเดือนนี้หรือเดือนหน้า");
    if (from === month && await lockedPayrollForDate(first, id, monthEnd(month))) return reply(false, "เดือนนี้ปิดยอดไปแล้ว · เลือกเริ่มเดือนหน้า");
    if (before < 0 || before > num(rule.base_rate)) return reply(false, "ยอดที่จ่ายไปแล้วต้องอยู่ระหว่าง 0 ถึงเงินเดือนเต็ม");
    if (p.paidBefore != null && from === month) {
      const q = before > 0
        ? await db.from("salary_transfers").upsert({ employee_id: id, month_start: first, slot: "before", cover_end: todayISO(), amount: before, paid_on: todayISO(), recorded_by: a.display_name }, { onConflict: "employee_id,month_start,slot" })
        : await db.from("salary_transfers").delete().eq("employee_id", id).eq("month_start", first).eq("slot", "before");
      if (q.error) return reply(false, "บันทึกยอดที่จ่ายไปแล้วไม่สำเร็จ: " + q.error.message);
    }
    const { error } = await db.from("settings").upsert([{ key, value: from }], { onConflict: "key" });
    if (error) return reply(false, error.message);
    await audit(a.display_name, "pay_schedule_saved", id, "จ่ายทุกสัปดาห์ เริ่ม " + from + (before > 0 && from === month ? " · จ่ายไปแล้วก่อนใช้ระบบ " + before : ""));
    return reply(true, "บันทึกแล้ว จ่ายทุกสัปดาห์");
  },
  // Records one transfer. The amount is counted again here and must equal the
  // one on screen; the unique key refuses a second record of the same round.
  async admin_save_salary_transfer(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.employeeId || "").trim().toUpperCase(), ahead = p.ahead === true;
    // What is left once the month's slip is out: that month's net less every order.
    if (p.month) {
      const month = String(p.month), own = (await salaryLedger()).find((x) => x.employeeId === id && x.month === month);
      if (!own?.payrollId) return reply(false, "เดือนนี้ยังไม่ออกสลิป · ออกสลิปก่อนจึงจะรู้ยอดที่เหลือ");
      if (!(own.left > 0)) return reply(false, "เดือนนี้จ่ายครบแล้ว");
      if (round(num(p.expectedAmount)) !== own.left) return reply(false, "ยอดเปลี่ยนจากที่เห็นบนหน้าจอ · กดรีเฟรชแล้วตรวจอีกครั้งก่อนโอน");
      let n = 1; while (own.transfers.some((t: any) => t.slot === "close-" + n)) n++;
      const { error } = await db.from("salary_transfers").insert({ employee_id: id, month_start: month + "-01", slot: "close-" + n, cover_end: monthEnd(month), amount: own.left, paid_on: todayISO(), recorded_by: a.display_name });
      if (error) return reply(false, String((error as any).code) === "23505" ? "ยอดนี้สั่งจ่ายไปแล้ว" : "บันทึกการสั่งจ่ายไม่สำเร็จ: " + error.message);
      await audit(a.display_name, "salary_transfer_saved", id, `${own.left} บาท · ส่วนที่เหลือของเดือน ${month}`);
      return reply(true, "สั่งจ่ายแล้ว", { amount: own.left });
    }
    const now = await salaryTransfers(), who = now.people.find((x: any) => x.employeeId === id);
    if (!who || !now.due || now.due.cover !== String(p.slot || "")) return reply(false, "รอบนี้เปลี่ยนไปแล้ว · กดรีเฟรชแล้วตรวจอีกครั้ง");
    if (who.done) return reply(false, "รอบนี้บันทึกว่าโอนแล้ว");
    if (who.blocked) return reply(false, who.blocked);
    if (ahead && !now.due.last) return reply(false, "จ่ายล่วงหน้าได้เฉพาะครั้งสุดท้ายของเดือน");
    const amount = ahead ? who.aheadAmount : who.amount;
    if (!(amount > 0)) return reply(false, "รอบนี้ไม่มียอดต้องโอน");
    if (round(num(p.expectedAmount)) !== amount) return reply(false, "ยอดเปลี่ยนจากที่เห็นบนหน้าจอ · กดรีเฟรชแล้วตรวจอีกครั้งก่อนโอน");
    const { error } = await db.from("salary_transfers").insert({ employee_id: id, month_start: now.monthStart, slot: now.due.cover, cover_end: ahead ? now.monthEnd : now.due.cover, amount, paid_on: todayISO(), recorded_by: a.display_name });
    if (error) return reply(false, String((error as any).code) === "23505" ? "รอบนี้บันทึกว่าโอนแล้ว" : "บันทึกการโอนไม่สำเร็จ: " + error.message);
    await audit(a.display_name, "salary_transfer_saved", id, `${amount} บาท · ถึงวันที่ ${ahead ? now.monthEnd : now.due.cover}`);
    return reply(true, "บันทึกการโอนแล้ว", { amount });
  },
  async admin_delete_salary_transfer(p) {
    const a = await verify(p.adminToken, FIN);
    const { data: row, error } = await db.from("salary_transfers").select("*").eq("transfer_id", String(p.transferId || "")).maybeSingle();
    if (error) return reply(false, error.message);
    if (!row) return reply(false, "ไม่พบรายการโอนนี้");
    const locked = await lockedPayrollForDate(row.month_start, row.employee_id, monthEnd(String(row.month_start).slice(0, 7)));
    // Paid after the slip was issued: the slip does not depend on it.
    const after = locked && String(row.slot).startsWith("close-") && (await salaryLedger()).some((x) => x.transfers.some((t: any) => t.id === row.transfer_id && t.canUndo));
    if (locked && !after) return reply(false, "ออกสลิปเดือนนี้แล้ว · กด “แก้แล้วออกใหม่” ที่สลิปก่อน จึงยกเลิกรายการนี้ได้");
    const { error: gone } = await db.from("salary_transfers").delete().eq("transfer_id", row.transfer_id);
    if (gone) return reply(false, gone.message);
    await audit(a.display_name, "salary_transfer_deleted", row.employee_id, `${num(row.amount)} บาท · บันทึกเมื่อ ${row.paid_on} โดย ${row.recorded_by}`);
    return reply(true, "ยกเลิกรายการโอนแล้ว");
  },
  async admin_review_sheet(p) {
    const a=await verify(p.adminToken,FIN);
    const start=String(p.startDate),end=String(p.endDate),id=String(p.employeeId);
    const err=payrollRangeError(start,end);
    if(err)return reply(false,err);
    if(await lockedPayrollForDate(start,id,end))return reply(false,"งวดนี้ปิดแล้ว");
    const data=await previewPayroll(start,end);
    const line:any=data.lines.find((l:any)=>l.employeeId===id);
    if(!line||line.reviewToken!==p.token)return reply(false,"ยอดหรือเวลาเปลี่ยนแล้ว กรุณาโหลดใหม่");
    if(p.undo!==true){
      if(line.reviewIssues.length)return reply(false,line.reviewIssues[0]);
      if(data.incompleteDays.some((d:any)=>d.employeeId===id))return reply(false,"แก้ไขเวลาเข้าออกไม่ครบก่อน");
      const q=await db.from("time_requests").select("request_id").eq("employee_id",id).eq("request_type","overtime").eq("status","pending").gte("work_date",start).lte("work_date",end);
      if(q.error||q.data?.length)return reply(false,"ตรวจ OT ที่รออนุมัติก่อน");
    }
    const key={employee_id:id,period_start:start,period_end:end};
    const op=db.from("payroll_staff_reviews");
    const res=p.undo===true?await op.delete().eq("employee_id",id).eq("period_start",start).eq("period_end",end).eq("fingerprint",p.token):
      await op.upsert({...key,fingerprint:p.token,reviewer:a.display_name,reviewed_at:nowISO()},{onConflict:"period_start,period_end,employee_id"});
    if(res.error)return reply(false,res.error.message);
    await audit(a.display_name,p.undo===true?"sheet_unreviewed":"sheet_reviewed",id,start+" "+end);
    return reply(true,"บันทึกสถานะแล้ว",{reviewer:a.display_name});
  },
  async admin_preview_payroll(p) {
    await verify(p.adminToken, FIN);
    const rangeErr = payrollRangeError(String(p.startDate || ""), String(p.endDate || ""));
    if (rangeErr) return reply(false, rangeErr);
    const whatIf = p.whatIfEmployeeId && p.whatIfLastWorkDate ? { [String(p.whatIfEmployeeId).toUpperCase()]: String(p.whatIfLastWorkDate) } : {};
    const group: PayGroup = p.payGroup ? payGroupFor(p.payGroup, await settingsMap()) : "all";
    const data = await previewPayroll(String(p.startDate), String(p.endDate), [], whatIf, group, [], { only: String(p.employeeId || "").trim(), forRun: p.forRun === true });
    if (p.employeeId) return reply(true, "ok", { ...data, paidIn: await lockedPayrollForDate(String(p.startDate), String(p.employeeId).trim(), String(p.endDate)) });
    return reply(true, "ok", data);
  },
  // Skip or restore this run's advance installment for one employee.
  async admin_set_advance_skip(p) {
    const a = await verify(p.adminToken, FIN);
    const employeeId = String(p.employeeId || "").trim().toUpperCase();
    const start = String(p.startDate || ""), end = String(p.endDate || "");
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return reply(false, "ข้อมูลงวดไม่ครบ");
    if(await lockedPayrollForDate(start, employeeId, end)) return reply(false, "งวดนี้ถูกปิดแล้ว จึงเปลี่ยนการหักเบิกไม่ได้");
    const skip = p.skip === true || p.skip === "true";
    if(skip&&!String(p.reason||"").trim())return reply(false,"ระบุเหตุผลเลื่อนงวด");
    const { data: row } = await db.from("payroll_draft_adjustments").select("*").eq("employee_id", employeeId).eq("period_start", start).eq("period_end", end).maybeSingle();
    const next = { employee_id: employeeId, period_start: start, period_end: end,
      sso_enabled: row?.sso_enabled ?? null, sso_amount: row?.sso_amount ?? null, other_deduction: row?.other_deduction ?? null,
      base_gross_override: row?.base_gross_override ?? null, ot_gross_override: row?.ot_gross_override ?? null, note: row?.note ?? "",
      advance_deduction: skip ? 0 : null, updated_by: a.display_name, updated_at: nowISO() };
    const { error } = await db.from("payroll_draft_adjustments").upsert(next, { onConflict: "employee_id,period_start,period_end" });
    if (error) return reply(false, error.message);
    await audit(a.display_name, skip ? "advance_skip_set" : "advance_skip_cleared", `${employeeId}:${start}:${end}`, String(p.reason||"").slice(0,500));
    return reply(true, skip ? "งวดนี้ไม่หักเงินเบิก · เลื่อนไปงวดถัดไป" : "งวดนี้หักเงินเบิกตามงวด");
  },
  async admin_save_payroll_draft(p) {
    const a = await verify(p.adminToken, FIN);
    const employeeId = String(p.employeeId || "").trim();
    const start = String(p.startDate || ""), end = String(p.endDate || "");
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return reply(false, "ข้อมูลรายการสลิปไม่ครบ");
    if(await lockedPayrollForDate(start, employeeId, end)) return reply(false, "งวดนี้ถูกปิดแล้ว จึงแก้ไขรายการสลิปไม่ได้");
    const optionalMoney = (v: unknown) => v === null || v === undefined || String(v).trim() === "" ? null : Math.max(0, round(num(v)));
    const baseGrossOverride = optionalMoney(p.baseGrossOverride), otGrossOverride = optionalMoney(p.otGrossOverride);
    const otherDeduction = Math.max(0, round(num(p.otherDeduction)));
    const note = String(p.note || "").trim().slice(0, 500);
    if ((otherDeduction > 0 || baseGrossOverride !== null || otGrossOverride !== null) && !note) return reply(false, "กรุณาระบุเหตุผลสำหรับรายการที่ปรับ");
    const row = {
      employee_id: employeeId, period_start: start, period_end: end,
      sso_enabled: null, sso_amount: null,
      // Recovery follows actual paid advances; only the skip flag (0) survives
      // here, set through admin_set_advance_skip.
      advance_deduction: null, other_deduction: otherDeduction,
      base_gross_override: baseGrossOverride, ot_gross_override: otGrossOverride,
      note, updated_by: a.display_name, updated_at: nowISO(),
    };
    const { data: prevDraft } = await db.from("payroll_draft_adjustments").select("advance_deduction").eq("employee_id", employeeId).eq("period_start", start).eq("period_end", end).maybeSingle();
    if (prevDraft && prevDraft.advance_deduction != null && num(prevDraft.advance_deduction) === 0) (row as any).advance_deduction = 0;
    const { error } = await db.from("payroll_draft_adjustments").upsert(row, { onConflict: "employee_id,period_start,period_end" });
    if (error) return reply(false, /payroll_draft_adjustments/.test(error.message || "") ? "ยังไม่ได้ติดตั้งตารางรายการสลิป แจ้งผู้ดูแลระบบให้อัปเดตฐานข้อมูล (patch_payroll_draft_review.sql)" : error.message);
    return reply(true, "บันทึกรายการสลิปแล้ว");
  },
  async admin_owner_overview(p) {
    await verify(p.adminToken, FIN);
    const start = String(p.startDate || todayISO().slice(0, 8) + "01"), end = String(p.endDate || todayISO());
    const [prev, names, advRes, s] = await Promise.all([previewPayroll(start, end), nameMap(), db.from("advances").select("status,amount,installments,repayments"), settingsMap()]);
    const lines = prev.lines.map((l: any) => ({ ...l, name: names[l.employeeId]?.name || l.employeeId, role: names[l.employeeId]?.role || "" })).sort((a: any, b: any) => b.netPay - a.netPay);
    const activeCount = Object.values(names).filter((e) => e.status === "active").length;
    const grp = (st: string) => { const a = (advRes.data || []).filter((x: any) => x.status === st); return { count: a.length, total: round(a.reduce((t: number, x: any) => t + (st === "paid" ? advanceProgress(x).remaining : num(x.amount)), 0)) }; };
    return reply(true, "ok", { settings: s, period: { start, end, label: "" }, nextPayday: "", lines, incompleteDays: prev.incompleteDays, totalGross: prev.totalGross, totalAdvance: prev.totalAdvance, totalSso: prev.totalSso, totalWht: prev.totalWht, totalOther: prev.totalOther, totalNet: prev.totalNet, paidCount: lines.length, activeEmployees: activeCount, advancesPending: grp("pending"), advancesApprovedUnpaid: grp("approved"), advancesPaidUnsettled: grp("paid") });
  },
  async admin_lock_payroll(p) {
    const a = await verify(p.adminToken, FIN);
    const end = String(p.endDate);
    const rangeErr = payrollRangeError(String(p.startDate || ""), end);
    if (rangeErr) return reply(false, rangeErr);
    if (pendingBonusMonth(String(p.startDate), end)) return reply(false, "รอให้สิ้นเดือนก่อนปิดงวด เพื่อคำนวณเบี้ยขยันครบทุกวัน");
    // One person, any dates (owner 2026-12-25). Same checks as a group run; the
    // amount the owner saw is confirmed by its token.
    const only = String(p.employeeId || "").trim();
    if (only) {
      if (end > todayISO()) return reply(false, "ออกได้ถึงวันนี้เท่านั้น · วันที่ยังไม่ถึงยังไม่รู้เวลาทำงาน");
      const paid = await lockedPayrollForDate(String(p.startDate), only, end);
      if (paid) return reply(false, "มีวันที่ออกสลิปไปแล้วในช่วงนี้ (" + paid + ") · เลือกวันอื่น หรือแก้ใบเดิมก่อน");
    }
    const group = only ? "all" : payGroupFor(p.payGroup, await settingsMap());
    const settleIds: string[] = [];
    const data = await previewPayroll(String(p.startDate), end, settleIds, {}, group, [], { only, forRun: true });
    if (only) {
      if (!data.lines.length) return reply(false, data.reviewIssues[0]?.message || "คนนี้ไม่มียอดในช่วงวันที่เลือก");
      if (!p.token || data.lines[0].reviewToken !== p.token) return reply(false, "ยอดหรือเวลาเปลี่ยนไปแล้ว · ดูยอดใหม่ก่อนออก");
    } else if (group !== "all" && !data.lines.length) return reply(false, group === "daily" ? "ไม่มีพนักงานรายวันในงวดนี้" : "ไม่มีพนักงานรายเดือนในงวดนี้");
    // Never lock a period while any day has incomplete check-in/out: those days
    // are excluded from pay, so locking would underpay a day actually worked.
    if ((data.basisChanges || []).length) {
      const names = await nameMap(), th: Record<string, string> = { monthly: "รายเดือน", daily: "รายวัน", hourly: "รายชั่วโมง" };
      const c = data.basisChanges[0];
      return reply(false, `${names[c.employeeId]?.name || c.employeeId} เปลี่ยนจาก${th[c.from] || c.from}เป็น${th[c.to] || c.to}ในวันที่ ${c.date} ซึ่งอยู่กลางงวดนี้ · แยกงวดให้จบก่อนวันเปลี่ยน แล้วเริ่มงวดใหม่ตั้งแต่วันที่ ${c.date} (กันจ่ายซ้ำหรือไม่ได้จ่าย)`);
    }
    const incompleteCount = (data.autoExcludedIncompleteDays || []).length;
    if (incompleteCount) return reply(false, `มีวันเวลาเข้า–ออกไม่ครบ ${incompleteCount} รายการในงวดนี้ — ตรวจและแก้ให้ครบก่อนปิดงวด (กันพนักงานไม่ได้ค่าจ้างวันที่ทำงานจริง)`);
    // Pending OT would silently drop out of a locked period. Decide it first.
    const { data: pendingOt,error:pendingError } = await db.from("time_requests").select("request_id,employee_id").eq("request_type", "overtime").eq("status", "pending")
      .gte("work_date", data.startDate).lte("work_date", data.endDate);
    if(pendingError)return reply(false,pendingError.message);
    const runIds = new Set(data.lines.map((l: any) => l.employeeId));
    const pendingInRun = (pendingOt || []).filter((x: any) => !x.employee_id || runIds.has(x.employee_id));
    if (pendingInRun.length) return reply(false, `มี OT รออนุมัติ ${pendingInRun.length} รายการในงวดนี้ — อนุมัติหรือปฏิเสธในใบลงเวลาก่อนปิดงวด`);
    // Undecided leave is counted as absence, so closing now could underpay.
    if (data.pendingLeave.length) return reply(false, `มีใบลารออนุมัติ ${data.pendingLeave.length} รายการในงวดนี้ — อนุมัติหรือไม่อนุมัติก่อนปิดงวด (กันถูกคิดเป็นขาดงาน)`);
    const held = data.lines.find((l: any) => l.prepaid?.blocked);
    if (held) return reply(false, held.employeeId + " · " + held.prepaid.blocked);
    if (String(p.startDate).slice(8) !== "01" || end !== monthEnd(String(p.startDate).slice(0, 7))) {
      const sets = await settingsMap(), weekly = data.lines.find((l: any) => l.payBasis === "monthly" && payWeekOn(sets, l.employeeId, end.slice(0, 7)));
      if (weekly) return reply(false, weekly.employeeId + " รับเงินทุกสัปดาห์และออกสลิปสิ้นเดือน · งวดนี้ต้องเป็นวันที่ 1 ถึงสิ้นเดือน");
    }
    const mathError = payrollMathError(data.lines);
    if (mathError) return reply(false, "ตัวเลขไม่ลงตัว ยังไม่ได้ปิดงวด · " + mathError);
    if(data.reviewIssues.length)return reply(false,data.reviewIssues[0].employeeId+" · "+data.reviewIssues[0].message);
    const todo=only?[]:data.lines.filter((l:any)=>!l.reviewedAt);
    if(todo.length)return reply(false,"ยังไม่ตรวจหรือยอดเปลี่ยน · "+todo.map((l:any)=>l.employeeId).join(", "));
    if(!data.lines.length || new Set(data.lines.map((l:any)=>l.employeeId)).size!==data.lines.length ||
       round(data.lines.reduce((s:number,l:any)=>s+num(l.netPay),0))!==data.totalNet)
      return reply(false,"รายชื่อหรือยอดสุทธิไม่ตรงกับงวด");
    const payrollId = only ? personRunId(only, data.startDate, data.endDate) : (group === "daily" ? "PAYW-" : group === "outsource" ? "PAYO-" : "PAY-") + data.startDate.replace(/-/g, "") + "-" + data.endDate.replace(/-/g, "");
    const { data: periods,error:periodError } = await db.from("payroll_periods").select("payroll_id,start_date,end_date,pay_group");
    if(periodError)return reply(false,periodError.message);
    const overlap = only ? null : (periods || []).find((x: any) => x.pay_group !== "one" && String(x.start_date) <= data.endDate && String(x.end_date) >= data.startDate
      && (group === "all" || (x.pay_group || "all") === "all" || x.pay_group === group));
    if (overlap) return reply(false, "ช่วงงวดทับกับ " + overlap.payroll_id + " กรุณาเลือกช่วงที่ไม่ซ้ำกัน");
    // Per-person guard (QA 2026-12-20): groups can change (weekly pay switched
    // off, outsource ↔ employee), so a person may already be paid for some of
    // these days in another group's locked run. Never pay the same day twice.
    const otherIds = (periods || []).filter((x: any) => String(x.start_date) <= data.endDate && String(x.end_date) >= data.startDate).map((x: any) => x.payroll_id);
    if (otherIds.length && data.lines.length) {
      const { data: paidLines,error:lineError } = await db.from("payroll_lines").select("payroll_id,employee_id").in("payroll_id", otherIds).in("employee_id", data.lines.map((l: any) => l.employeeId));
      if(lineError)return reply(false,lineError.message);
      if ((paidLines || []).length) {
        const names = await nameMap();
        const list = [...new Set((paidLines || []).map((x: any) => `${names[x.employee_id]?.name || x.employee_id} (${x.payroll_id})`))].slice(0, 5).join(", ");
        return reply(false, `มีพนักงานที่ได้รับเงินช่วงวันเดียวกันในงวดที่ปิดแล้ว: ${list} · เลือกช่วงวันใหม่หรือเปิดงวดนั้นกลับมาแก้ก่อน (กันจ่ายซ้ำ)`);
      }
    }
    // Commit period + lines + settlement ATOMICALLY (one Postgres transaction);
    // the PERIOD_EXISTS guard inside rolls back a duplicate/concurrent lock.
    const { error } = await db.rpc("lock_payroll_commit", {
      p_payroll_id: payrollId, p_start: data.startDate, p_end: data.endDate, p_locked_by: a.display_name,
      p_lines: data.lines.map((l: any) => ({ employee_id: l.employeeId, regular_minutes: l.regularMinutes, ot_minutes: l.otMinutes, base_gross: l.baseGross, ot_gross: l.otGross, gross_pay: l.grossPay, advance_deduction: l.advanceDeduction, net_pay: l.netPay, sso: l.sso, other_deduction: l.otherDeduction, advance_details: l.advanceDetails, work_days: l.workDays, attendance_bonus: l.attendanceBonus, wht: l.wht, breakdown: slipBreakdown(l) })),
      p_settle_ids: settleIds,
      p_issuer_snapshot: { ...Object.fromEntries(Object.entries(await settingsMap()).filter(([k]) => !/^(shift|sso|payweek):/.test(k))), attendance_bonus_version: "1", pay_group: only ? "one" : group, ...(data.paidApart.length ? { paid_apart: [...new Set(data.paidApart.map((x: any) => x.employeeId))] } : {}) },
      p_pay_group: only ? "one" : group,
    });
    if (error) {
      if (/ADVANCE_CHANGED/.test(error.message || "") && data.lines.some((l: any) => (l.advanceDetails || []).some((d: any) => d.final))) return reply(false, "งวดนี้มีพนักงานลาออกที่ต้องหักเงินเบิกคงเหลือทั้งหมด — ฐานข้อมูลยังไม่ได้อัปเดตฟังก์ชันปิดงวดสำหรับกรณีนี้ (migration lock_payroll_final_settlement)");
      if (/ADVANCE_CHANGED/.test(error.message || "")) return reply(false, "ยอดเงินเบิกเปลี่ยนไป โปรดคำนวณงวดใหม่");
      if (/PERIOD_EXISTS/.test(error.message || "")) return reply(false, "งวดนี้ถูกปิดไปแล้ว");
      if (/PERSON_OVERLAP/.test(error.message || "")) return reply(false, "มีคนที่ออกสลิปของวันเดียวกันไปแล้ว · โหลดหน้าใหม่แล้วลองอีกครั้ง (กันจ่ายซ้ำ)");
      if (only && /BAD_PAY_GROUP|pay_group_check/.test(error.message || "")) return reply(false, "ฐานข้อมูลยังไม่ได้อัปเดตสำหรับออกสลิปรายคน · แจ้งผู้ดูแลระบบ");
      if (/PERIOD_OVERLAP/.test(error.message || "")) return reply(false, "ช่วงงวดนี้ทับกับงวดที่ปิดแล้ว");
      return reply(false, error.message || "ปิดงวดไม่สำเร็จ");
    }
    // Mark applied only the items actually paid in THIS run (QA 2026-12-20):
    // another pay group with the same dates must still pick up its own items.
    const appliedIds = data.lines.flatMap((l: any) => (l.adjustmentItems || []).map((i: any) => i.id)).filter(Boolean);
    const { error: adjustmentError } = appliedIds.length
      ? await db.from("payroll_adjustments").update({ status: "applied", applied_payroll_id: payrollId }).in("adjustment_id", appliedIds).eq("status", "pending")
      : { error: null };
    if (adjustmentError) console.error("payroll adjustment settlement failed", adjustmentError.message);
    audit(a.display_name, "payroll_locked", payrollId, "net " + data.totalNet + " · settled " + settleIds.length);
    // Final pay is locked: deactivate whoever's last working day is in it.
    const leavers = data.lines.map((l: any) => l.employeeId).filter((id: string) => data.lastWorkDays?.[id] && data.lastWorkDays[id] <= data.endDate);
    if (leavers.length) {
      await db.from("employees").update({ status: "inactive" }).in("employee_id", leavers);
      audit(a.display_name, "employee_resigned_deactivated", leavers.join(","), "final pay " + payrollId);
    }
    return reply(true, "ปิดงวดแล้ว", { payrollId, totalGross: data.totalGross, totalNet: data.totalNet, advancesSettled: settleIds.length });
  },
  async admin_list_payrolls(p) {
    await verify(p.adminToken, FIN);
    const { data } = await db.from("payroll_periods").select("*").order("start_date", { ascending: false });
    // One-person slips are listed apart: they never stand for a whole round.
    const row = (r: any) => ({ payrollId: r.payroll_id, payGroup: r.pay_group || "all", startDate: r.start_date, endDate: r.end_date, status: r.status, lockedAt: r.locked_at, lockedBy: r.locked_by, paymentStatus: r.payment_status || "unpaid", paidAt: r.paid_at || "", paymentReference: r.payment_reference || "" });
    return reply(true, "ok", { periods: (data || []).filter((r: any) => r.pay_group !== "one").map(row), personRuns: (data || []).filter((r: any) => r.pay_group === "one").map((r: any) => ({ ...row(r), employeeId: personOfRun(r.payroll_id) })) });
  },
  async admin_get_payroll(p) {
    await verify(p.adminToken, FIN);
    const id = String(p.payrollId || "").trim();
    const { data: period } = await db.from("payroll_periods").select("*").eq("payroll_id", id).maybeSingle();
    if (!period) return reply(false, "ไม่พบงวดนี้");
    const [{ data: lineRows }, { data: issueRows }, names] = await Promise.all([
      db.from("payroll_lines").select("*").eq("payroll_id", id),
      db.from("payslip_issues").select("employee_id,issued_at,issued_by,issue_count").eq("payroll_id", id),
      nameMap(),
    ]);
    const lines = (lineRows || []).map((r: any) => ({ ...(r.breakdown || {}), employeeId: r.employee_id, name: names[r.employee_id]?.name || r.employee_id, role: names[r.employee_id]?.role || "", regularMinutes: r.regular_minutes, otMinutes: r.ot_minutes, baseGross: num(r.base_gross), advanceDetails: r.advance_details || [], workDays: num(r.work_days), wht: num(r.wht), attendanceBonus: r.attendance_bonus != null ? num(r.attendance_bonus) : period.issuer_snapshot?.attendance_bonus_version === "1" ? round(num(r.gross_pay) - num(r.base_gross) - num(r.ot_gross)) : 0, otGross: num(r.ot_gross), grossPay: num(r.gross_pay), advanceDeduction: num(r.advance_deduction), sso: num(r.sso), otherDeduction: num(r.other_deduction), netPay: num(r.net_pay) }));
    const sum = (k: string) => round(lines.reduce((s: number, l: any) => s + (l[k] || 0), 0));
    const payslipIssues = (issueRows || []).map((r: any) => ({ employeeId: r.employee_id, issuedAt: r.issued_at || "", issuedBy: r.issued_by || "", issueCount: num(r.issue_count) || 1 }));
    return reply(true, "ok", { payrollId: id, payGroup: period.pay_group || "all", startDate: period.start_date, endDate: period.end_date, status: period.status, lockedAt: period.locked_at, lockedBy: period.locked_by, paymentStatus: period.payment_status || "unpaid", paidAt: period.paid_at || "", paymentReference: period.payment_reference || "", issuerSettings: period.issuer_snapshot || {}, lines, payslipIssues, totalGross: sum("grossPay"), totalAdvance: sum("advanceDeduction"), totalSso: sum("sso"), totalOther: sum("otherDeduction"), totalNet: sum("netPay") });
  },
  async admin_issue_payslip(p) {
    const a = await verify(p.adminToken, FIN);
    const payrollId = String(p.payrollId || "").trim();
    const startDate = String(p.startDate || ""), endDate = String(p.endDate || "");
    const employeeId = String(p.employeeId || "").trim().toUpperCase();
    if ((!payrollId && (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate < startDate)) || !employeeId) return reply(false, "ข้อมูลงวดไม่ครบ");
    // The active Finance/Owner session authorizes a payslip. A second password
    // prompt interrupts payroll work and is reserved for destructive actions.
    if (payrollId) {
      const { data: period } = await db.from("payroll_periods").select("*").eq("payroll_id", payrollId).eq("status", "locked").maybeSingle();
      if (!period) return reply(false, "ไม่พบงวดเงินเดือนที่ปิดยอดแล้ว");
      const [{ data: row }, names] = await Promise.all([
        db.from("payroll_lines").select("*").eq("payroll_id", payrollId).eq("employee_id", employeeId).maybeSingle(),
        nameMap(),
      ]);
      if (!row) return reply(false, "ไม่พบรายการพนักงานในงวดนี้");
      const line = { ...(row.breakdown || {}), employeeId, name: names[employeeId]?.name || employeeId, role: names[employeeId]?.role || "", regularMinutes: row.regular_minutes, otMinutes: row.ot_minutes, baseGross: num(row.base_gross), advanceDetails: row.advance_details || [], workDays: num(row.work_days), wht: num(row.wht), attendanceBonus: row.attendance_bonus != null ? num(row.attendance_bonus) : period.issuer_snapshot?.attendance_bonus_version === "1" ? round(num(row.gross_pay) - num(row.base_gross) - num(row.ot_gross)) : 0, otGross: num(row.ot_gross), grossPay: num(row.gross_pay), advanceDeduction: num(row.advance_deduction), sso: num(row.sso), otherDeduction: num(row.other_deduction), netPay: num(row.net_pay) };
      const { error: issueError } = await db.rpc("bvn_register_slip", {
        p_payroll: payrollId, p_employee: employeeId, p_actor: a.display_name
      });
      if (issueError) return reply(false, "บันทึกรายการสลิปไม่สำเร็จ: " + issueError.message);
      await audit(a.display_name, "payslip_issued", `${payrollId}:${employeeId}`, "locked snapshot · FIN session");
      return reply(true, "ยืนยันและออกสลิปได้", { payrollId, startDate: period.start_date, endDate: period.end_date, lockedAt: period.locked_at, issuerSettings: period.issuer_snapshot || {}, line });
    }
    // A payslip is a payment record: issue it only from a locked snapshot so
    // the amount cannot change afterwards and advance repayments are recorded.
    // Before locking, the Admin prints a watermarked draft from the preview.
    return reply(false, "ปิดงวดก่อนออกสลิป · ก่อนปิดใช้ “ดูตัวอย่างสลิป (ร่าง)” ได้");
  },
  async admin_list_payslip_issues(p) {
    await verify(p.adminToken, FIN);
    const payrollId = String(p.payrollId || "").trim();
    let q = db.from("payslip_issues").select("payroll_id,employee_id,issued_at,issued_by,issue_count").order("issued_at", { ascending: false });
    if (payrollId) q = q.eq("payroll_id", payrollId);
    const [{ data }, names] = await Promise.all([q, nameMap()]);
    return reply(true, "ok", { issues: (data || []).map((r: any) => ({ payrollId: r.payroll_id, employeeId: r.employee_id, name: names[r.employee_id]?.name || r.employee_id, issuedAt: r.issued_at || "", issuedBy: r.issued_by || "", issueCount: num(r.issue_count) || 1 })) });
  },
  // Unlock a locked (unpaid) payroll period so it can be corrected and locked
  // again. Owner only, reason required. dryRun returns the impact first.
  async admin_unlock_payroll(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const id = String(p.payrollId || "");
    const { data: per } = await db.from("payroll_periods").select("payroll_id,start_date,end_date,payment_status").eq("payroll_id", id).maybeSingle();
    if (!per) return reply(false, "ไม่พบงวดนี้");
    if (String(per.payment_status || "unpaid") === "paid") return reply(false, "งวดนี้บันทึกว่าจ่ายแล้ว — เปิดกลับมาแก้ไม่ได้");
    if (p.dryRun) {
      const [partial, adv, adj, slips] = await Promise.all([
        db.from("advances").select("advance_id", { count: "exact", head: true }).contains("repayments", JSON.stringify([{ payrollId: id }])).neq("status", "settled"),
        db.from("advances").select("advance_id", { count: "exact", head: true }).eq("settled_payroll", id).eq("status", "settled"),
        db.from("payroll_adjustments").select("adjustment_id", { count: "exact", head: true }).eq("applied_payroll_id", id).eq("status", "applied"),
        db.from("payslip_issues").select("payroll_id", { count: "exact", head: true }).eq("payroll_id", id),
      ]);
      return reply(true, "ok", { dryRun: true, payrollId: id, startDate: per.start_date, endDate: per.end_date, advancesReopened: (partial.count || 0) + (adv.count || 0), adjustmentsReopened: adj.count || 0, payslipsVoided: slips.count || 0 });
    }
    const reason = String(p.reason || "").trim();
    if (reason.length < 5) return reply(false, "ระบุเหตุผลการเปิดกลับมาแก้อย่างน้อย 5 ตัวอักษร");
    // A later closed month may already have used this month's overpaid amount.
    const { data: own, error: ownError } = await db.from("payroll_lines").select("employee_id,breakdown").eq("payroll_id", id);
    if (ownError) return reply(false, ownError.message);
    const weekly = (own || []).filter((l: any) => l.breakdown?.prepaid).map((l: any) => l.employee_id);
    if (weekly.length) {
      const { data: after, error: afterError } = await db.from("payroll_periods").select("payroll_id,start_date").eq("status", "locked").gt("start_date", per.end_date);
      if (afterError) return reply(false, afterError.message);
      const used = (after || []).length ? await db.from("payroll_lines").select("payroll_id,employee_id").in("payroll_id", (after || []).map((x: any) => x.payroll_id)).in("employee_id", weekly) : { data: [], error: null };
      if (used.error) return reply(false, used.error.message);
      if ((used.data || []).length) return reply(false, `เปิดกลับมาแก้ไม่ได้ เพราะงวด ${used.data![0].payroll_id} คิดยอดต่อจากเดือนนี้ไปแล้ว · เปิดงวดนั้นก่อน`);
    }
    const { data, error } = await db.rpc("unlock_payroll_commit", { p_payroll_id: id });
    if (error) {
      if (/PERIOD_PAID/.test(error.message || "")) return reply(false, "งวดนี้บันทึกว่าจ่ายแล้ว — เปิดกลับมาแก้ไม่ได้");
      if (/PERIOD_NOT_FOUND/.test(error.message || "")) return reply(false, "ไม่พบงวดนี้");
      if (/ADVANCE_LATER_PERIOD/.test(error.message || "")) return reply(false, "มีเงินเบิกที่หักหรือคืนต่อหลังงวดนี้ไปแล้ว · เปิดงวดล่าสุดกลับมาแก้ก่อน แล้วค่อยเปิดงวดนี้");
      return reply(false, error.message || "เปิดกลับมาแก้ไม่สำเร็จ");
    }
    const r: any = data || {};
    audit(a.display_name, "payroll_unlocked", id, `${reason} · เบิกคืนสถานะ ${r.advancesReopened || 0} · ปรับยอด ${r.adjustmentsReopened || 0} · สลิปยกเลิก ${r.payslipsVoided || 0}`);
    return reply(true, "เปิดงวดกลับมาแก้แล้ว", { payrollId: id, ...r });
  },
  async admin_mark_payroll_paid(p) {
    const a = await verify(p.adminToken, FIN);
    const payrollId = String(p.payrollId || "").trim(), reference = String(p.paymentReference || "").trim().slice(0, 160);
    if (!payrollId || !reference) return reply(false, "กรอกเลขอ้างอิงการจ่ายเงินก่อน");
    if (p.expectedNet != null) {
      const { data: stored, error: storedError } = await db.from("payroll_lines").select("net_pay").eq("payroll_id", payrollId);
      if (storedError) return reply(false, storedError.message);
      if (round((stored || []).reduce((t: number, l: any) => t + num(l.net_pay), 0)) !== round(num(p.expectedNet))) return reply(false, "ยอดบนหน้าจอไม่ตรงกับยอดที่ปิดไว้ · กดรีเฟรชแล้วตรวจอีกครั้ง");
    }
    const { data } = await db.from("payroll_periods").update({ payment_status: "paid", paid_at: nowISO(), payment_reference: reference }).eq("payroll_id", payrollId).eq("status", "locked").eq("payment_status", "unpaid").select("payroll_id");
    if (!data || !data.length) return reply(false, "งวดนี้ถูกบันทึกว่าจ่ายแล้ว หรือไม่พบงวดที่ปิด");
    await audit(a.display_name, "payroll_paid", payrollId, reference);
    return reply(true, "บันทึกการจ่ายเงินแล้ว");
  },

  async admin_list_invoices(p) {
    await verify(p.adminToken, FIN); const today = todayISO();
    const { data } = await db.from("invoices").select("*").order("created_at", { ascending: false });
    const invoices = (data || []).map((r: any) => ({ invoiceNo: r.invoice_no, customer: r.customer, description: r.description, subtotal: num(r.subtotal), vat: num(r.vat), dueDate: r.due_date, total: num(r.total), status: r.status === "issued" && r.due_date < today ? "overdue" : r.status, createdAt: r.created_at, paymentReference: r.payment_reference || "", paidAt: r.paid_at || "" }));
    return reply(true, "ok", { invoices });
  },
  async admin_create_invoice(p) {
    const a = await verify(p.adminToken, FIN);
    const customer = String(p.customer || "").trim(), description = String(p.description || "").trim(), subtotal = num(p.subtotal), due = String(p.dueDate || "");
    if (!customer || !description || subtotal < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return reply(false, "ข้อมูลใบแจ้งหนี้ไม่ครบ");
    const s = await settingsMap(), prefix = String(s.invoice_prefix || "INV").toUpperCase(), month = todayISO().slice(0, 7).replace("-", "");
    const { count } = await db.from("invoices").select("*", { count: "exact", head: true }).ilike("invoice_no", `${prefix}-${month}-%`);
    const invoiceNo = `${prefix}-${month}-${String((count || 0) + 1).padStart(3, "0")}`;
    const vat = round(subtotal * (num(s.invoice_vat_rate) / 100)), total = round(subtotal + vat);
    const { error } = await db.from("invoices").insert({ invoice_no: invoiceNo, customer, description, subtotal: round(subtotal), vat, due_date: due, total, status: "draft", created_at: nowISO(), updated_at: nowISO() });
    if (error) return reply(false, error.message);
    audit(a.display_name, "invoice_created", invoiceNo, customer + " · " + total);
    return reply(true, "สร้างใบแจ้งหนี้แล้ว", { invoice: { invoiceNo, customer, description, subtotal, vat, dueDate: due, total, status: "draft" } });
  },
  async admin_update_invoice_status(p) {
    const a = await verify(p.adminToken, FIN);
    const invoiceNo = String(p.invoiceNo || "").trim(), status = lc(p.status), ref = String(p.paymentReference || "").trim();
    if (!invoiceNo || !["issued", "paid", "void"].includes(status)) return reply(false, "สถานะไม่ถูกต้อง");
    const { data: cur } = await db.from("invoices").select("status").eq("invoice_no", invoiceNo).maybeSingle();
    if (!cur) return reply(false, "ไม่พบใบแจ้งหนี้");
    const allowed: Record<string, string[]> = { draft: ["issued", "void"], issued: ["paid", "void"] };
    if (!(allowed[cur.status] || []).includes(status)) return reply(false, "เปลี่ยนสถานะแบบนี้ไม่ได้");
    if (status === "paid" && !ref) return reply(false, "ต้องระบุอ้างอิงการชำระเมื่อทำเครื่องหมายจ่ายแล้ว");
    const upd: any = { status, updated_at: nowISO() };
    if (status === "paid") { upd.payment_reference = ref; upd.paid_at = nowISO(); }
    await db.from("invoices").update(upd).eq("invoice_no", invoiceNo);
    audit(a.display_name, "invoice_" + status, invoiceNo, ref); return reply(true, "อัปเดตสถานะแล้ว");
  },

  async admin_submit_advance(p) {
    const a = await verify(p.adminToken, ["owner", "manager"]);
    const employeeId = String(p.employeeId || "").trim();
    const amount = Number(p.amount), reason = String(p.reason || "").trim();
    const installments = Number(p.installments ?? 1);
    if (!validPlan(amount, installments) || !reason || reason.length > 500)
      return reply(false, "เลือกยอด 1,000–5,000 บาท จำนวน 1–10 งวด และระบุเหตุผล");
    const { data: emp } = await db.from("employees").select("status, employment_type").eq("employee_id", employeeId).maybeSingle();
    if (!emp || lc(emp.status) !== "active") return reply(false, "เลือกพนักงานที่ใช้งานอยู่");
    // Advances are for daily and monthly staff only (owner 2026-12-21).
    if (lc(emp.employment_type) === "outsource") return reply(false, "ผู้รับเหมาเบิกเงินล่วงหน้าไม่ได้ · เบิกได้เฉพาะพนักงานรายวันและรายเดือน");
    const unaffordable = await advanceAffordable(employeeId, amount, installments);
    if (unaffordable) return reply(false, unaffordable);
    const block = await advanceBlock(employeeId);
    const overrideReason = String(p.overrideReason || "").trim().slice(0, 300);
    if (block.blocked) {
      if (a.role !== "owner") return reply(false, block.reason);
      if (!p.override || !overrideReason) return reply(false, block.reason + " · เจ้าของข้ามได้โดยระบุเหตุผล", { blocked: true, canOverride: true });
    }
    const id = "ADV-" + crypto.randomUUID();
    const { error } = await db.from("advances").insert({ advance_id: id, employee_id: employeeId, amount, installments, reason, request_date: todayISO(), status: "pending", created_at: nowISO(),
      // Owner or manager already handed the money over: one row, one write, so it
      // can never stop half way between approved and paid (owner 2026-12-25).
      ...(p.payNow === true ? { status: "paid", reviewer: a.display_name, decided_at: nowISO(), paid_at: nowISO() } : {}) });
    if (error) return reply(false, error.message);
    await audit(a.display_name, "advance_submitted", id, employeeId);
    if (p.payNow === true) { await audit(a.display_name, "advance_approved", id, employeeId); await audit(a.display_name, "advance_paid", id, `${employeeId} · ${amount} บาท`); }
    if (block.blocked) await audit(a.display_name, "advance_rule_override", id, `${employeeId} · ${block.reason} · เหตุผล: ${overrideReason}`);
    return reply(true, p.payNow === true ? "บันทึกว่าจ่ายเงินเบิกแล้ว" : "ส่งคำขอแล้ว", { advanceId: id, status: p.payNow === true ? "paid" : "pending" });
  },
  async admin_list_advances(p) {
    await verify(p.adminToken, OPS);
    const wanted = lc(p.status);
    const [{ data }, names] = await Promise.all([db.from("advances").select("*").order("created_at", { ascending: false }), nameMap()]);
    const advances = (data || []).filter((a: any) => !wanted || a.status === wanted).map((r: any) => ({ advanceId: r.advance_id, ...advanceProgress(r), repayments: (r.repayments || []).map((x: any) => ({ payrollId: x.payrollId || x.payroll_id || "", end: x.end || x.endDate || "", amount: num(x.amount) })), paidAt: r.paid_at, employeeId: r.employee_id, name: names[r.employee_id]?.name || r.employee_id, amount: num(r.amount), reason: r.reason || "", requestDate: r.request_date || "", status: r.status, reviewer: r.reviewer || "", decidedAt: r.decided_at || "", paidAt: r.paid_at || "" }));
    return reply(true, "ok", { advances });
  },
  async admin_decide_advance(p) {
    const a = await verify(p.adminToken, OPS);
    const id = String(p.advanceId || ""), decision = lc(p.decision);
    if (!id || !["approved", "rejected"].includes(decision)) return reply(false, "คำสั่งไม่ถูกต้อง");
    const { data } = await db.from("advances").update({ status: decision, reviewer: a.display_name, decided_at: nowISO() }).eq("advance_id", id).eq("status", "pending").select();
    if (!data || !data.length) return reply(false, "ไม่พบคำขอที่รออนุมัติ");
    audit(a.display_name, "advance_" + decision, id, ""); return reply(true, "บันทึกการตัดสินใจแล้ว");
  },
  // ---------- Admin edit / delete for request records ----------
  // Money already settled stays as recorded: an advance with repayments, or
  // any request dated inside a locked payroll period, cannot change here.
  async admin_update_advance(p) {
    const a = await verify(p.adminToken, ADMIN_EDIT);
    const id = String(p.advanceId || ""), amount = num(p.amount), installments = Number(p.installments), reason = String(p.reason || "").trim().slice(0, 500);
    const { data: row } = await db.from("advances").select("*").eq("advance_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบรายการเบิกเงิน");
    if (row.status === "settled" || (row.repayments || []).length) return reply(false, "หักคืนจากเงินเดือนไปแล้ว " + (row.repayments || []).length + " งวด จึงแก้ไขไม่ได้");
    if (!validPlan(amount, installments)) return reply(false, "เลือกยอด 1,000–5,000 บาท จำนวน 1–10 งวด");
    const unaffordable = await advanceAffordable(row.employee_id, amount, installments);
    if (unaffordable) return reply(false, unaffordable);
    const { error } = await db.from("advances").update({ amount, installments, reason: reason || row.reason }).eq("advance_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "advance_edited", id, `${row.amount}/${row.installments} → ${amount}/${installments}`);
    return reply(true, "แก้ไขรายการเบิกเงินแล้ว");
  },
  async admin_delete_advance(p) {
    const a = await verify(p.adminToken, ADMIN_EDIT);
    const id = String(p.advanceId || "");
    const { data: row } = await db.from("advances").select("*").eq("advance_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบรายการเบิกเงิน");
    if (row.status === "settled" || (row.repayments || []).length) return reply(false, "หักคืนจากเงินเดือนไปแล้ว จึงลบไม่ได้");
    const { error } = await db.from("advances").delete().eq("advance_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "advance_deleted", id, `${row.employee_id} ${row.amount} บาท สถานะ ${row.status}`);
    return reply(true, "ลบรายการเบิกเงินแล้ว");
  },
  async admin_update_time_request(p) {
    const a = await verify(p.adminToken, ADMIN_EDIT);
    const id = String(p.requestId || ""), workDate = String(p.workDate || ""), minutes = Math.round(num(p.minutes)), reason = String(p.reason || "").trim().slice(0, 500);
    const { data: row } = await db.from("time_requests").select("*").eq("request_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบคำขอ OT");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || minutes < 1 || minutes > 720) return reply(false, "ระบุวันที่และจำนวนนาที 1–720");
    const locked = (await lockedPayrollForDate(String(row.work_date), row.employee_id)) || (await lockedPayrollForDate(workDate, row.employee_id));
    if (locked) return reply(false, `งวด ${locked} ถูกปิดแล้ว จึงแก้ไขคำขอนี้ไม่ได้`);
    if(row.status==="approved"){
      try {await previewPayroll(workDate,workDate,[],{},"all",[{...row,work_date:workDate,requested_minutes:minutes}]);}
      catch(e){return reply(false,String(e));}
    }
    const { error } = await db.from("time_requests").update({ work_date: workDate, requested_minutes: minutes, reason: reason || row.reason }).eq("request_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "time_request_edited", id, `${row.work_date} ${row.requested_minutes} → ${workDate} ${minutes} นาที`);
    return reply(true, "แก้ไขคำขอ OT แล้ว");
  },
  async admin_delete_time_request(p) {
    const a = await verify(p.adminToken, ADMIN_EDIT);
    const id = String(p.requestId || "");
    const { data: row } = await db.from("time_requests").select("*").eq("request_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบคำขอ OT");
    const locked = await lockedPayrollForDate(String(row.work_date), row.employee_id);
    if (locked) return reply(false, `งวด ${locked} ถูกปิดแล้ว จึงลบคำขอนี้ไม่ได้`);
    const note=String(p.reason||"").trim().slice(0,500);
    if(row.request_type!=="overtime")return reply(false,"ไม่ใช่คำขอ OT");
    if(row.status==="approved"&&!note)return reply(false,"ระบุเหตุผลยกเลิก OT");
    const { error } = await db.from("time_requests").update({status:"rejected",reviewed_by:a.display_name,reviewed_at:nowISO(),reviewer_note:note||"ยกเลิกคำขอ"}).eq("request_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "time_request_cancelled", id, `${note} · ${row.employee_id} ${row.work_date} ${row.requested_minutes} นาที ${row.status}`);
    return reply(true, "ยกเลิก OT แล้ว");
  },
  async admin_update_leave_request(p) {
    const a = await verify(p.adminToken, ADMIN_EDIT);
    const id = String(p.requestId || ""), start = String(p.startDate || ""), end = String(p.endDate || start), type = String(p.leaveType || "").trim(), reason = String(p.reason || "").trim().slice(0, 500);
    const { data: row } = await db.from("leave_requests").select("*").eq("request_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบคำขอลา");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start || !type) return reply(false, "ระบุประเภทและช่วงวันลาให้ถูกต้อง");
    const locked = (await lockedPayrollForDate(String(row.start_date), row.employee_id, String(row.end_date || row.start_date))) || (await lockedPayrollForDate(start, row.employee_id, end));
    if (locked) return reply(false, `งวด ${locked} ถูกปิดแล้ว จึงแก้ไขคำขอลานี้ไม่ได้`);
    const { error } = await db.from("leave_requests").update({ leave_type: type, start_date: start, end_date: end, reason: reason || row.reason }).eq("request_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "leave_edited", id, `${row.leave_type} ${row.start_date}–${row.end_date} → ${type} ${start}–${end}`);
    return reply(true, "แก้ไขคำขอลาแล้ว");
  },
  async admin_delete_leave_request(p) {
    const a = await verify(p.adminToken, ADMIN_EDIT);
    const id = String(p.requestId || "");
    const { data: row } = await db.from("leave_requests").select("*").eq("request_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบคำขอลา");
    const locked = await lockedPayrollForDate(String(row.start_date), row.employee_id, String(row.end_date || row.start_date));
    if (locked) return reply(false, `งวด ${locked} ถูกปิดแล้ว จึงลบคำขอลานี้ไม่ได้`);
    const { error } = await db.from("leave_requests").delete().eq("request_id", id);
    if (error) return reply(false, error.message);
    audit(a.display_name, "leave_deleted", id, `${row.employee_id} ${row.leave_type} ${row.start_date}–${row.end_date} ${row.status}`);
    return reply(true, "ลบคำขอลาแล้ว");
  },
  // Cash payoff (owner 2026-12-21): the employee repays the whole remaining
  // balance in cash before the plan ends. Full balance only, so the
  // installment arithmetic used by payroll lock stays valid; the advance is
  // settled outside any payroll run (settled_payroll CASH-<date>).
  async admin_record_advance_cash(p) {
    const a = await verify(p.adminToken, FIN);
    const id = String(p.advanceId || ""), note = String(p.note || "").trim().slice(0, 200);
    const { data: row } = await db.from("advances").select("*").eq("advance_id", id).maybeSingle();
    if (!row) return reply(false, "ไม่พบรายการเบิกเงิน");
    if (row.status !== "paid") return reply(false, "บันทึกคืนเงินสดได้เฉพาะรายการที่จ่ายแล้วและยังผ่อนไม่ครบ");
    const plan = advanceProgress(row);
    if (!(plan.remaining > 0)) return reply(false, "รายการนี้ไม่มียอดคงเหลือ");
    if (Math.abs(num(p.amount) - plan.remaining) > 0.005) return reply(false, `ยอดคืนต้องเท่ากับยอดคงเหลือ ฿${plan.remaining.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`);
    const today = todayISO();
    const entry = { payrollId: "CASH-" + today, end: today, amount: plan.remaining, cash: true, note, by: a.display_name };
    const { data, error } = await db.from("advances").update({ repayments: [...(row.repayments || []), entry], status: "settled", settled_payroll: "CASH-" + today })
      .eq("advance_id", id).eq("status", "paid").select("advance_id");
    if (error) return reply(false, error.message);
    if (!data || !data.length) return reply(false, "รายการถูกเปลี่ยนระหว่างบันทึก ลองใหม่");
    await audit(a.display_name, "advance_cash_repaid", id, `${row.employee_id} · ฿${plan.remaining}${note ? " · " + note : ""}`);
    return reply(true, "บันทึกคืนเงินสดแล้ว", { amount: plan.remaining });
  },
  async admin_mark_advance_paid(p) {
    const a = await verify(p.adminToken, OPS);
    const id = String(p.advanceId || "");
    // approve: true = the request is still pending; approve and pay in one write.
    const approve = p.approve === true;
    const { data } = await db.from("advances").update({ status: "paid", paid_at: nowISO(), ...(approve ? { reviewer: a.display_name, decided_at: nowISO() } : {}) })
      .eq("advance_id", id).eq("status", approve ? "pending" : "approved").select();
    if (!data || !data.length) return reply(false, approve ? "ไม่พบคำขอที่รออนุมัติ" : "ต้องเป็นคำขอที่อนุมัติแล้วเท่านั้น");
    if (approve) await audit(a.display_name, "advance_approved", id, "");
    audit(a.display_name, "advance_paid", id, ""); return reply(true, "บันทึกการจ่ายเงินแล้ว");
  },

  // ---------- where each person's pay is transferred ----------
  async admin_pay_accounts(p) {
    await verify(p.adminToken, FIN);
    const { data, error } = await db.from("employee_pay_accounts").select("employee_id,bank,account_no");
    if (error) return reply(false, "ฐานข้อมูลยังไม่ได้อัปเดตเรื่องเลขบัญชี แจ้งผู้ดูแลระบบ");
    return reply(true, "ok", { accounts: Object.fromEntries((data || []).map((r: any) => [r.employee_id, { bank: r.bank, accountNo: r.account_no }])) });
  },
  // An empty number removes the account. The log keeps the last four digits only.
  async admin_save_pay_account(p) {
    const a = await verify(p.adminToken, ["owner", "manager"]);
    const id = String(p.employeeId || "").trim().toUpperCase(), bank = String(p.bank || "").trim();
    const no = String(p.accountNo || "").replace(/[\s-]/g, "");
    const { data: emp } = await db.from("employees").select("employee_id").eq("employee_id", id).maybeSingle();
    if (!emp) return reply(false, "ไม่พบพนักงาน");
    const { data: old, error: readError } = await db.from("employee_pay_accounts").select("bank,account_no").eq("employee_id", id).maybeSingle();
    if (readError) return reply(false, "ฐานข้อมูลยังไม่ได้อัปเดตเรื่องเลขบัญชี แจ้งผู้ดูแลระบบ");
    const mask = (b: string, n: string) => `${b} ••••${n.slice(-4)}`;
    if (!no) {
      const { error } = await db.from("employee_pay_accounts").delete().eq("employee_id", id);
      if (error) return reply(false, error.message);
      if (old) await audit(a.display_name, "pay_account_deleted", id, mask(old.bank, old.account_no));
      return reply(true, "ลบเลขบัญชีแล้ว");
    }
    if (!PAY_BANKS.includes(bank)) return reply(false, "เลือกธนาคาร");
    if (bank === "พร้อมเพย์" ? !/^(0\d{9}|\d{13})$/.test(no) : !/^\d{10,15}$/.test(no))
      return reply(false, bank === "พร้อมเพย์" ? "พร้อมเพย์ต้องเป็นเบอร์โทร 10 หลัก หรือเลขบัตรประชาชน 13 หลัก" : "เลขบัญชีต้องเป็นตัวเลข 10–15 หลัก");
    const { error } = await db.from("employee_pay_accounts").upsert({ employee_id: id, bank, account_no: no, updated_by: a.display_name, updated_at: nowISO() }, { onConflict: "employee_id" });
    if (error) return reply(false, error.message);
    if (!old || old.bank !== bank || old.account_no !== no) await audit(a.display_name, "pay_account_saved", id, (old ? mask(old.bank, old.account_no) + " → " : "") + mask(bank, no));
    return reply(true, "บันทึกเลขบัญชีแล้ว");
  },

  async admin_list_sites(p) {
    await verify(p.adminToken, OPS);
    const { data } = await db.from("work_sites").select("*");
    return reply(true, "ok", { sites: (data || []).map((r: any) => ({ siteId: r.site_id, name: r.name || "", lat: num(r.latitude), lng: num(r.longitude), radius: num(r.radius_m), active: r.active !== false })) });
  },
  async admin_save_site(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const siteId = String(p.siteId || "").trim();
    const lat = num(p.lat), lng = num(p.lng), radius = num(p.radius);
    if (!siteId) return reply(false, "ต้องระบุรหัสไซต์");
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return reply(false, "พิกัดไม่ถูกต้อง");
    if (radius <= 0) return reply(false, "รัศมีต้องมากกว่า 0");
    const { error } = await db.from("work_sites").upsert({ site_id: siteId, name: String(p.name || ""), latitude: lat, longitude: lng, radius_m: Math.round(radius), active: p.active !== false }, { onConflict: "site_id" });
    if (error) return reply(false, error.message);
    audit(a.display_name, "site_saved", siteId, String(p.name || "")); return reply(true, "บันทึกจุดเช็กอินแล้ว", { siteId });
  },

  async admin_list_admin_users(p) {
    await verify(p.adminToken, ["owner"]);
    const { data } = await db.from("admin_users").select("*");
    return reply(true, "ok", { users: (data || []).map((u: any) => ({ username: u.username, password: String(u.password || "").startsWith("pbkdf2$") ? "" : u.password || "", displayName: u.display_name || u.username, active: u.active !== false, role: u.role || "owner" })) });
  },
  async admin_upsert_admin_user(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const username = String(p.username || "").trim(), password = String(p.password || ""), displayName = String(p.displayName || username).trim();
    const role = lc(p.role) || "owner", active = p.active !== false;
    if (!username) return reply(false, "ต้องมีชื่อผู้ใช้");
    if (password && password.length < 8) return reply(false, "รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร");
    const { data: ex } = await db.from("admin_users").select("*").ilike("username", username).maybeSingle();
    const row: any = { username, display_name: displayName, active, role };
    if (password) row.password = await hashPw(password);
    if (!ex) { if (!password) return reply(false, "ผู้ใช้ใหม่ต้องตั้งรหัสผ่าน"); row.created_at = nowISO(); }
    const { error } = await db.from("admin_users").upsert(row, { onConflict: "username" });
    if (error) return reply(false, error.message);
    await db.from("admin_sessions").update({ status: "revoked" }).eq("username", username);
    audit(a.display_name, "admin_user_saved", username, ""); return reply(true, "บันทึกบัญชีแอดมินแล้ว", { username });
  },
  async admin_delete_admin_user(p) {
    const a = await verify(p.adminToken, ["owner"]);
    const username = String(p.username || "").trim();
    const { count } = await db.from("admin_users").select("*", { count: "exact", head: true }).eq("active", true).neq("username", username);
    if (!count) return reply(false, "ต้องมีบัญชีแอดมินที่ใช้งานได้อย่างน้อย 1 บัญชี");
    await db.from("admin_sessions").update({ status: "revoked" }).eq("username", username);
    await db.from("admin_users").delete().eq("username", username);
    audit(a.display_name, "admin_user_deleted", username, ""); return reply(true, "ลบบัญชีแอดมินแล้ว", { username });
  },

  async admin_list_audit_log(p) {
    await verify(p.adminToken, ["owner", "manager"]);
    // Minimal-data mode still records financial actions only (see audit()); list
    // the most recent 500 so owners/managers can review them.
    const { data, error } = await db.from("audit_log").select("ts,actor,action,target,detail").order("ts", { ascending: false }).limit(500);
    if (error) return reply(false, error.message);
    return reply(true, "ok", { financialOnly: true, entries: (data || []).map((r: any) => ({ at: r.ts, actor: r.actor || "", action: r.action || "", target: r.target || "", detail: r.detail || "" })) });
  },
  async admin_list_password_requests(p) {
    await verify(p.adminToken, OPS);
    const { data } = await db.from("password_requests").select("*").eq("status", "pending").order("requested_at", { ascending: false });
    return reply(true, "ok", { requests: (data || []).map((r: any) => ({ requestId: r.request_id, employeeId: r.employee_id, requestedAt: r.requested_at, status: r.status })) });
  },

  // ===================== Mobile (employee app) =====================
  async employee_login(p) {
    const employeeId = String(p.employeeId || "").trim().toUpperCase(), password = String(p.password || "");
    const lid = "emp:" + employeeId;
    if (await loginLocked(lid)) return reply(false, "เข้าสู่ระบบผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
    const { data: e } = await db.from("employees").select("*").eq("employee_id", employeeId).maybeSingle();
    if (!e || e.status !== "active" || !e.password || !(await verifyPw(password, String(e.password)))) { await loginFailed(lid); return reply(false, "ชื่อพนักงานหรือรหัสผ่านไม่ถูกต้อง"); }
    await loginCleared(lid);
    await db.from("mobile_access").update({ status: "revoked" }).eq("employee_id", employeeId);
    const tk = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
    await db.from("mobile_access").insert({ token_hash: await mobileTokenDigest(tk), employee_id: employeeId, status: "active", issued_at: nowISO(), expires_at: mobileSessionExpiresAt(), last_used_at: nowISO(), device_label: String(p.deviceLabel || "Mobile login") });
    return reply(true, "เข้าสู่ระบบสำเร็จ", { employeeId, mobileToken: tk, name: e.name });
  },
  async employee_profile(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const s = await settingsMap(), own = shiftOn(s, e.employee_id, todayISO());
    const [bonus] = await bonusForToday([e.employee_id],e.employee_id).catch(()=>[null]);
    return reply(true, "ok", { bonus, employeeId: e.employee_id, name: e.name, role: e.role, locationRequired: e.location_required !== false,
      shiftStart: own.start, shiftEnd: own.end, shift_start: own.start, shift_end: own.end,
      workdays: s.workdays || "1,2,3,4,5", remindBeforeMin: num(s.remind_before_min) || 15, remindCheckoutAfterMin: num(s.remind_checkout_after_min) || 10 });
  },
  async employee_identity_profile(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const [{ data: current }, { data: pending }] = await Promise.all([
      db.from("employees").select("phone,national_id").eq("employee_id", e.employee_id).maybeSingle(),
      db.from("employee_identity_requests").select("status,submitted_at").eq("employee_id", e.employee_id).eq("status", "pending").maybeSingle(),
    ]);
    const nationalId = String(current?.national_id || "");
    return reply(true, "ok", { phone: current?.phone || "", nationalIdLast4: nationalId ? nationalId.slice(-4) : "", identityComplete: nationalId.length === 13, pending: !!pending, submittedAt: pending?.submitted_at || "" });
  },
  async employee_submit_identity(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const nationalId = String(p.nationalId || "").replace(/[^0-9]/g, ""), phone = String(p.phone || "").trim();
    if (!/^\d{13}$/.test(nationalId)) return reply(false, "กรอกเลขบัตรประชาชน 13 หลัก");
    if (phone && !/^[0-9+()\-\s]{7,20}$/.test(phone)) return reply(false, "รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง");
    const { data: duplicate } = await db.from("employees").select("employee_id").eq("national_id", nationalId).neq("employee_id", e.employee_id).maybeSingle();
    if (duplicate) return reply(false, "เลขบัตรประชาชนนี้ถูกใช้ในระบบแล้ว");
    const { data: prior } = await db.from("employee_identity_requests").select("request_id").eq("employee_id", e.employee_id).eq("status", "pending").maybeSingle();
    if (prior) {
      await db.from("employee_identity_requests").update({ national_id: nationalId, phone, submitted_at: nowISO() }).eq("request_id", prior.request_id);
    } else {
      await db.from("employee_identity_requests").insert({ request_id: crypto.randomUUID(), employee_id: e.employee_id, national_id: nationalId, phone, status: "pending", submitted_at: nowISO() });
    }
    return reply(true, "ส่งข้อมูลให้ผู้ดูแลตรวจสอบแล้ว", { pending: true });
  },
  async sites(p) {
    if (!(await authMobile(p.mobileToken))) return reply(false, "Mobile authentication failed");
    return reply(true, "ok", { sites: await activeSites() });
  },
  async attendance(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const eventType = String(p.eventType || "");
    if (!["check_in", "check_out"].includes(eventType)) return reply(false, "Invalid attendance event");
    const workDate = todayISO();
    const holidayMultipliers = await holidayMultMap(workDate, workDate);
    if (eventType === "check_in" && Object.prototype.hasOwnProperty.call(holidayMultipliers, workDate) && holidayMultipliers[workDate] <= 0) {
      return reply(false, "วันนี้เป็นวันหยุด โปรดรอผู้ดูแลเปิด OT วันหยุดก่อน", { date: workDate, holidayOpen: false });
    }
    const lat = Number(p.latitude), lng = Number(p.longitude), acc = Number(p.accuracy);
    let matched: any = null, distance: number | null = null, accepted = true;
    if (shouldValidateAttendanceLocation(eventType, e.location_required !== false)) {
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(acc) || acc < 0) return reply(false, "ต้องระบุตำแหน่ง GPS สำหรับการลงเวลา");
      if (p.mocked === true) return reply(false, "ตรวจพบการปลอมตำแหน่ง (Mock location) — ปิดแอปจำลองตำแหน่งก่อนลงเวลา");
      const sites = await activeSites();
      if (!sites.length) return reply(false, "ยังไม่ได้ตั้งจุดเช็กอิน กรุณาติดต่อแอดมิน");
      sites.forEach((s) => { const d = metres(lat, lng, s.lat, s.lng); if (distance === null || d < distance) { distance = d; matched = s; } });
      accepted = acc <= MAX_ACCURACY_M && matched != null && distance! <= matched.radius;
    }
    const st = await todayAttState(e.employee_id);
    if (eventType === "check_in" && st.checkedIn) return reply(false, "วันนี้คุณบันทึกเข้างานแล้ว", st);
    if (eventType === "check_out" && !st.checkedIn) return reply(false, "ต้องบันทึกเข้างานก่อนจึงจะบันทึกออกงานได้", st);
    if (eventType === "check_out" && st.checkedOut) return reply(false, "วันนี้คุณบันทึกออกงานแล้ว", st);
    const now = nowISO();
    await db.from("attendance_log").insert({ employee_id: e.employee_id, site_id: matched ? matched.id : "", event_type: eventType, event_time: now,
      latitude: Number.isFinite(lat) ? lat : null, longitude: Number.isFinite(lng) ? lng : null, accuracy: Number.isFinite(acc) ? acc : null,
      distance_m: distance === null ? null : Math.round(distance * 100) / 100, validity: accepted ? "accepted" : "rejected",
      device_timezone: String(p.deviceTimezone || ""), source: e.location_required !== false ? "mobile_api_location" : "mobile_api_no_location", review_status: accepted ? "accepted" : "rejected" });
    let overtime = null;
    if (eventType === "check_out" && accepted) overtime = await autoOvertime(e.employee_id, Date.now());
    return reply(accepted, accepted ? "บันทึกเวลาแล้ว" : "อยู่นอกพื้นที่ที่อนุญาต หรือสัญญาณ GPS ไม่แม่นพอ",
      { decision: accepted ? "accepted" : "rejected", locationRequired: e.location_required !== false, distanceMetres: distance === null ? null : Math.round(distance), allowedRadiusMetres: matched ? matched.radius : null, matchedSite: matched ? matched.name || matched.id : "", overtime });
  },
  async employee_month(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const now = new Date(Date.now() + ICT * 60000);
    let year = parseInt(p.year, 10), month = parseInt(p.month, 10);
    if (!year || !month || month < 1 || month > 12) { year = now.getUTCFullYear(); month = now.getUTCMonth() + 1; }
    const s = await settingsMap();
    const lunch = num(s.lunch_break_min) || 60, holOt = s.holiday_ot_enabled === "true";
    const workdays = String(s.workdays || "1,2,3,4,5").split(",").map((x) => x.trim());
    const mm = String(month).padStart(2, "0");
    const [holidays, holMult, leaveRows, attRows] = await Promise.all([
      holidayMap(year),
      holidayMultMap(`${year}-${mm}-01`, `${year}-${mm}-31`),
      db.from("leave_requests").select("leave_type,start_date,end_date").eq("employee_id", e.employee_id).eq("status", "approved"),
      db.from("attendance_log").select("event_type,event_time").eq("employee_id", e.employee_id).eq("validity", "accepted").gte("event_time", `${year}-${mm}-01T00:00:00+07:00`).lte("event_time", `${year}-${mm}-31T23:59:59+07:00`),
    ]);
    const leaveByDate: Record<string, string> = {};
    (leaveRows.data || []).forEach((r: any) => { for (let d = new Date(r.start_date); d <= new Date(r.end_date); d.setDate(d.getDate() + 1)) { if (d.getFullYear() === year && d.getMonth() + 1 === month) leaveByDate[d.toISOString().slice(0, 10)] = r.leave_type || "ลา"; } });
    const byDay: Record<string, any> = {};
    (attRows.data || []).forEach((r: any) => { const day = dayOf(r.event_time), t = new Date(r.event_time).getTime(), it = byDay[day] || { inTs: null, outTs: null }; if (r.event_type === "check_in") it.inTs = it.inTs ? Math.min(it.inTs, t) : t; if (r.event_type === "check_out") it.outTs = it.outTs ? Math.max(it.outTs, t) : t; byDay[day] = it; });
    const todayStr = todayISO(), daysInMonth = new Date(year, month, 0).getDate(), days = [];
    for (let dn = 1; dn <= daysInMonth; dn++) {
      const dateStr = `${year}-${mm}-${String(dn).padStart(2, "0")}`;
      // Do not call getDay() on a +07:00 timestamp: the Edge runtime is UTC,
      // which turns Bangkok Monday 00:00 into the preceding Sunday. Use the
      // canonical plain-date helper shared with payroll instead.
      const holidayName = holidays[dateStr] || "", isDayOtOverride = holidayName === "กำหนด OT รายวัน";
      const dow = weekdayOf(dateStr), rec = byDay[dateStr], isHoliday = !!holidayName && !isDayOtOverride, holidayOpen = isHoliday && num(holMult[dateStr]) > 0, leaveType = leaveByDate[dateStr] || "";
      let status = "", inStr = "", outStr = "", worked = 0, ot = 0, late = false;
      if (rec && rec.inTs) {
        inStr = hhmm(rec.inTs);
        const inMin = new Date(rec.inTs + ICT * 60000).getUTCHours() * 60 + new Date(rec.inTs + ICT * 60000).getUTCMinutes();
        late = !isHoliday && !leaveType && inMin > lateAfter(s, e.employee_id, dateStr);
        if (rec.outTs && rec.outTs > rec.inTs) { outStr = hhmm(rec.outTs); worked = Math.round((rec.outTs - rec.inTs) / 60000); const net = Math.max(0, worked - lunch); ot = holidayOpen && holOt ? net : Math.max(0, net - otThresholdMin(s, e.employee_id, dateStr)); status = holidayOpen ? "holiday_work" : isHoliday ? "holiday" : late ? "late" : "normal"; }
        else status = "incomplete";
      } else if (leaveType) status = "leave";
      else if (isHoliday) status = holidayOpen ? "holiday_work" : "holiday";
      // Today is not an absence yet: the shift may still be ahead.
      else if (dateStr >= todayStr) status = "future";
      else if (workdays.indexOf(String(dow)) >= 0) status = "absent";
      else status = "off";
      // Premium pay multiplier shown to the employee for this calendar day.
      // Only flags holiday / weekend / calendar-override days; a normal weekday = 1 (no badge).
      let dayMult = 1;
      if (s.ot_auto_apply !== "false") {
        const ex = holMult[dateStr];
        if (ex && ex > 0) dayMult = ex;
        else if (dow === 0) dayMult = num(s.ot_sunday_multiplier) || 2;
        else if (dow === 6 && s.ot_saturday_enabled === "true") dayMult = num(s.ot_saturday_multiplier) || 1.5;
      }
      // Explicit calendar entries are surfaced separately from the multiplier
      // so the employee app can distinguish an Admin-open day from an automatic
      // Sunday/Saturday rule without exposing money amounts.
      const adminOtOpen = num(holMult[dateStr]) > 0;
      days.push({ date: dateStr, day: dn, dow, status, checkIn: inStr, checkOut: outStr, workedMinutes: Math.max(0, worked - lunch), otMinutes: ot, late, holidayName: isHoliday ? holidayName : "", holidayOpen, holidayMultiplier: holidayOpen ? num(holMult[dateStr]) : 0, adminOtOpen, leaveType, multiplier: dayMult });
    }
    const lastDate = `${year}-${mm}-${String(daysInMonth).padStart(2, "0")}`, own = shiftOn(s, e.employee_id, lastDate < todayStr ? lastDate : todayStr);
    return reply(true, "ok", { year, month, shiftStart: own.start, shiftEnd: own.end, shift_start: own.start, shift_end: own.end, days });
  },
  async employee_timeline(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const { data } = await db.from("attendance_log").select("event_type,event_time,validity,review_status").eq("employee_id", e.employee_id).order("event_time", { ascending: false }).limit(90);
    return reply(true, "ok", { employeeId: e.employee_id, attendance: (data || []).map((r: any) => ({ eventType: r.event_type, occurredAt: r.event_time, status: r.validity, approval: r.review_status || "" })) });
  },
  async leave_request(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const leaveType = String(p.leaveType || "").trim(), reason = String(p.reason || "").trim(), start = String(p.startDate || ""), end = String(p.endDate || "");
    if (!leaveType || !reason || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return reply(false, "Invalid leave request");
    // Vacation accrues 1 day on the 1st of each month (leaveQuota). Refuse a
    // request whose days go beyond what has accrued by each date, counting the
    // employee's approved AND pending vacation — the same per-date rule payroll
    // uses, so an accepted request is always fully paid.
    if (leaveTypeKey(leaveType) === "vacation") {
      const from = start.slice(0, 4) + "-01-01", to = end.slice(0, 4) + "-12-31";
      const [s, holidays, { data: prior }] = await Promise.all([settingsMap(), leaveHolidays(from, to),
        db.from("leave_requests").select("leave_type,start_date,end_date").eq("employee_id", e.employee_id).in("status", ["approved", "pending"]).lte("start_date", to).gte("end_date", from)]);
      const taken = new Set<string>();
      (prior || []).filter((r: any) => leaveTypeKey(String(r.leave_type || "")) === "vacation")
        .forEach((r: any) => leaveDates(r.start_date, r.end_date || r.start_date, from, to, s, holidays).forEach((d) => taken.add(d)));
      const asked = leaveDates(start, end, from, to, s, holidays).filter((d) => !taken.has(d));
      if (!asked.length) return reply(false, "ช่วงวันที่เลือกไม่มีวันทำงาน หรือมีคำขอลาพักร้อนวันเดียวกันอยู่แล้ว");
      const all = [...taken, ...asked].sort(), count = new Map<string, number>(), askedSet = new Set(asked);
      for (const d of all) {
        const y = d.slice(0, 4), n = (count.get(y) || 0) + 1; count.set(y, n);
        if (askedSet.has(d) && n > leaveQuota(s, d).vacation) {
          const q = leaveQuota(s, d).vacation, before = n - 1;
          return reply(false, `ลาพักร้อนเกินวันที่สะสม: ถึงวันที่ ${d} สะสมได้ ${q} วัน แต่รวมคำขอนี้จะใช้ ${before + 1} วัน (นับวันที่อนุมัติแล้วและรออนุมัติ) · ได้เพิ่ม 1 วันทุกต้นเดือน`);
        }
      }
    }
    await db.from("leave_requests").insert({ request_id: crypto.randomUUID(), employee_id: e.employee_id, leave_type: leaveType, start_date: start, end_date: end, reason, status: "pending", submitted_at: nowISO() });
    return reply(true, "ส่งคำขอลาแล้ว", { status: "pending" });
  },
  async leave_calendar(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const { data } = await db.from("leave_requests").select("*").eq("employee_id", e.employee_id);
    return reply(true, "ok", { employeeId: e.employee_id, requests: (data || []).map((r: any) => ({ requestId: r.request_id, leaveType: r.leave_type, startDate: r.start_date, endDate: r.end_date, status: r.status, reviewerNote: r.reviewer_note || "" })) });
  },
  // Employee-facing leave balance: the same quota settings and day-counting the
  // Admin "leave usage" report uses, but scoped to the signed-in employee so the
  // leave form can show remaining days before a request is sent. No schema change.
  async employee_leave_balance(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const s = await settingsMap(), today = todayISO(), year = Number(today.slice(0, 4));
    const from = year + "-01-01", to = year + "-12-31";
    const quota = leaveQuota(s, today);
    const holidays = await leaveHolidays(from, to);
    const { data: lv, error } = await db.from("leave_requests").select("leave_type,start_date,end_date,status").eq("employee_id", e.employee_id).in("status", ["approved", "pending"]).gte("end_date", from).lte("start_date", to);
    if (error) throw error;
    const used = summarizeLeave((lv || []).filter(r => r.status === "approved"), from, to, s, holidays);
    const pending = summarizeLeave((lv || []).filter(r => r.status === "pending"), from, to, s, holidays);
    const selectedFrom = String(p.startDate || ""), selectedTo = String(p.endDate || "");
    let selectedWorkdays: number | undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(selectedFrom) && /^\d{4}-\d{2}-\d{2}$/.test(selectedTo)
        && selectedTo >= selectedFrom && Date.parse(selectedTo) - Date.parse(selectedFrom) <= 366 * 86400000) {
      const calendar = selectedFrom >= from && selectedTo <= to ? holidays : await leaveHolidays(selectedFrom, selectedTo);
      selectedWorkdays = leaveDates(selectedFrom, selectedTo, selectedFrom, selectedTo, s, calendar).length;
    }
    return reply(true, "ok", { year, quota, used, pending, selectedWorkdays });
  },
  async time_request(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    return reply(false, "แอปไม่รับคำขอแก้ไขเวลาแล้ว เวลาทำงานจะบันทึกจากการเช็กอินและเช็กเอาต์");
  },
  async employee_time_requests(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const { data } = await db.from("time_requests").select("*").eq("employee_id", e.employee_id).eq("request_type", "overtime").order("submitted_at", { ascending: false });
    return reply(true, "ok", { employeeId: e.employee_id, requests: (data || []).map((r: any) => ({ requestId: r.request_id, requestType: r.request_type, workDate: r.work_date, requestedMinutes: r.requested_minutes, reason: r.reason, status: r.status, submittedAt: r.submitted_at, reviewerNote: r.reviewer_note })) });
  },
  async employee_submit_advance(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    if (lc(e.employment_type) === "outsource") return reply(false, "ผู้รับเหมาเบิกเงินล่วงหน้าไม่ได้ · เบิกได้เฉพาะพนักงานรายวันและรายเดือน");
    const amount = num(p.amount), reason = String(p.reason || "").trim();
    const installments = Number(p.installments ?? 1);
    if (!validPlan(amount, installments) || !reason || reason.length > 500)
      return reply(false, "เลือกยอด 1,000–5,000 บาท จำนวน 1–10 งวด และระบุเหตุผล");
    const unaffordable = await advanceAffordable(e.employee_id, amount, installments);
    if (unaffordable) return reply(false, unaffordable);
    const block = await advanceBlock(e.employee_id);
    if (block.blocked) return reply(false, block.reason);
    const id = "ADV-" + crypto.randomUUID();
    const { error } = await db.from("advances").insert({ advance_id: id, employee_id: e.employee_id, amount, installments, reason, request_date: todayISO(), status: "pending", created_at: nowISO() });
    if (error) return reply(false, "บันทึกคำขอเบิกเงินไม่สำเร็จ");
    return reply(true, "ส่งคำขอเบิกเงินล่วงหน้าแล้ว", { advanceId: id });
  },
  // Issued payslips for the signed-in employee (owner 2026-12-21). Only
  // slips the admin issued from a locked run are shown.
  async employee_payslips(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const { data: issues, error } = await db.from("payslip_issues").select("payroll_id,issued_at").eq("employee_id", e.employee_id).order("issued_at", { ascending: false }).limit(36);
    if (error) return reply(false, error.message);
    const ids = (issues || []).map((x: any) => x.payroll_id);
    if (!ids.length) return reply(true, "ok", { payslips: [] });
    const [{ data: periods }, { data: lines }] = await Promise.all([
      db.from("payroll_periods").select("payroll_id,start_date,end_date,status,payment_status,paid_at,pay_group").in("payroll_id", ids),
      db.from("payroll_lines").select("*").eq("employee_id", e.employee_id).in("payroll_id", ids)]);
    const per = Object.fromEntries((periods || []).map((x: any) => [x.payroll_id, x]));
    const ln = Object.fromEntries((lines || []).map((x: any) => [x.payroll_id, x]));
    const payslips = (issues || []).filter((x: any) => per[x.payroll_id]?.status === "locked" && ln[x.payroll_id]).map((x: any) => {
      const P = per[x.payroll_id], L = ln[x.payroll_id], b = L.breakdown || {};
      return { payrollId: x.payroll_id, startDate: P.start_date, endDate: P.end_date, paid: P.payment_status === "paid", paidAt: P.paid_at || "", issuedAt: x.issued_at,
        workDays: L.work_days || 0, regularMinutes: L.regular_minutes || 0, otMinutes: L.ot_minutes || 0, baseGross: num(L.base_gross), otGross: num(L.ot_gross), attendanceBonus: num(L.attendance_bonus),
        grossPay: num(L.gross_pay), sso: num(L.sso), wht: num(L.wht), advanceDeduction: num(L.advance_deduction), otherDeduction: num(L.other_deduction), netPay: num(L.net_pay),
        absentDays: b.absentDays || 0, absenceDeduction: num(b.absenceDeduction), lateMinutes: b.lateMinutes || 0, lateDeduction: num(b.lateAbsenceDeduction), paidLeaveDays: b.paidLeaveDays || 0,
        items: [...(num(b.holidayPay) > 0 ? [{ type: "earning", reason: "", label: `ค่าจ้างวันหยุด ${b.holidayPayDays} วัน`, amount: b.holidayPay }] : []), ...(b.adjustmentItems || [])].map((i: any) => ({ type: i.type, label: i.label, amount: num(i.amount) })), outsource: b.employmentType === "outsource", whtRate: b.whtRate ?? null };
    });
    return reply(true, "ok", { payslips });
  },
  async employee_advances(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const [{ data }, block] = await Promise.all([
      db.from("advances").select("*").eq("employee_id", e.employee_id).order("created_at", { ascending: false }),
      advanceBlock(e.employee_id),
    ]);
    // Outsource cannot request advances (owner 2026-12-22); tell the app so it disables the button.
    const outsource = lc(e.employment_type) === "outsource";
    return reply(true, "ok", { outsource, canRequest: !outsource && !block.blocked, blockReason: outsource ? "ผู้รับเหมาเบิกเงินล่วงหน้าไม่ได้ · เบิกได้เฉพาะพนักงานรายวันและรายเดือน" : block.reason, owed: block.owed, advances: (data || []).map((r: any) => ({ advanceId: r.advance_id, ...advanceProgress(r), employeeId: r.employee_id, amount: num(r.amount), reason: r.reason || "", requestDate: r.request_date || "", status: r.status, reviewer: r.reviewer || "", decidedAt: r.decided_at || "", paidAt: r.paid_at || "" })) });
  },
  async employee_change_password(p) {
    const e = await authMobile(p.mobileToken); if (!e) return reply(false, "Mobile authentication failed");
    const oldPw = String(p.oldPassword || ""), newPw = String(p.newPassword || "").trim();
    if (newPw.length < 6) return reply(false, "รหัสผ่านใหม่ต้องยาวอย่างน้อย 6 ตัว");
    if (!e.password || !(await verifyPw(oldPw, String(e.password)))) return reply(false, "รหัสผ่านเดิมไม่ถูกต้อง");
    await db.from("employees").update({ password: await hashPw(newPw) }).eq("employee_id", e.employee_id);
    return reply(true, "เปลี่ยนรหัสผ่านแล้ว");
  },
  async employee_request_password_reset(p) {
    const employeeId = String(p.employeeId || "").trim().toUpperCase();
    if (!employeeId) return reply(false, "ต้องระบุรหัสพนักงาน");
    const { data: e } = await db.from("employees").select("employee_id").eq("employee_id", employeeId).maybeSingle();
    if (e) await db.from("password_requests").insert({ request_id: crypto.randomUUID(), employee_id: employeeId, requested_at: nowISO(), status: "pending" });
    return reply(true, "ส่งคำขอรีเซ็ตรหัสผ่านให้แอดมินแล้ว"); // same reply whether or not the id exists
  },
};

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeadersFor(origin) });
  let payload: any = {};
  try { payload = JSON.parse((await req.text()) || "{}"); } catch { return withCors(reply(false, "คำขอไม่ถูกต้อง"), origin); }
  const action = String(payload.action || "");
  if (isRetiredMobileAction(action)) return withCors(reply(false, "ไม่รองรับ action นี้"), origin);
  // Per-IP rate limit for the public function (verify_jwt is off). Fail-open so a
  // limiter hiccup never blocks a legitimate payroll action; floods still get 429.
  const ip = (req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "").split(",")[0].trim() || "unknown";
  try {
    const { data: allowed, error: rlErr } = await db.rpc("api_rate_hit", { p_key: ip, p_limit: 300, p_window_sec: 60 });
    if (!rlErr && allowed === false) {
      return withCors(new Response(JSON.stringify({ ok: false, message: "คำขอถี่เกินไป กรุณาลองใหม่ในอีกสักครู่" }), { status: 429, headers: { "Content-Type": "application/json; charset=utf-8" } }), origin);
    }
  } catch (_) { /* fail-open */ }
  try {
    if (H[action]) {
      const response = await H[action](payload);
      if (REALTIME_MUTATIONS.has(action)) {
        try { if ((await response.clone().json()).ok) void notifyAdminRealtime(); } catch (_) { /* response remains authoritative */ }
      }
      return withCors(response, origin);
    }
    return withCors(reply(false, "ระบบหลังบ้านยังไม่รองรับคำสั่งนี้: " + action), origin);
  } catch (e) {
    const err = e as Error, msg = err?.message || String(e);
    if (!isUserFacing(msg)) await logError("edge", action, msg, err?.stack || "");
    return withCors(reply(false, isUserFacing(msg) ? msg : "เกิดข้อผิดพลาดในระบบ ทีมงานได้รับรายงานแล้ว (" + msg.slice(0, 120) + ")"), origin);
  }
});
