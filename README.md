# Workforce Operations Hub — BVN Package

ระบบบริหารจัดการพนักงานภายในองค์กร (Thai-first) สำหรับ **บริษัท พนมพร พาณิชย์ จำกัด**
ครอบคลุมการลงเวลาเข้า-ออกงานผ่าน PWA, อนุมัติคำขอ (ลา/OT/แก้เวลา), คำนวณเงินเดือน,
เบิกเงินล่วงหน้า และการทบทวนงวดเงินเดือน โดยใช้ Supabase เป็น backend หลัก

> ⚠️ ระบบใช้งานภายในกันเอง (internal use) ยังไม่ใช่ระบบบัญชี/เงินเดือนที่สมบูรณ์ตามกฎหมาย

---

## สถาปัตยกรรม (Architecture)

```
          ┌──────────────────┐        ┌──────────────────────┐
          │  Employee PWA    │        │   Admin Back-office  │
          │  (Flutter Web)   │        │  (Web HTML / Desktop)│
          └────────┬─────────┘        └──────────┬───────────┘
                   │  HTTPS POST (JSON)           │
                   └───────────┬──────────────────┘
                               ▼
                    ┌─────────────────────┐
                    │ Supabase Edge Function│  ← headless API / server validation
                    │   (swift-handler)    │     server = ผู้มีอำนาจตัดสิน
                    └──────────┬──────────┘
                               ▼
                    ┌─────────────────────┐
                    │ Supabase Postgres    │  ← ฐานข้อมูล / audit trail
                    └─────────────────────┘
```

- **Supabase Edge Function เป็น API แบบ headless** — ตรรกะตรวจสอบสิทธิ์/กติกาอยู่ฝั่งเซิร์ฟเวอร์เสมอ
- **Supabase Postgres เป็น datastore หลัก**; Admin และ PWA ไม่เขียนฐานข้อมูลโดยตรง
- PWA และ Admin ใช้ HTTPS ไปยัง Edge Function; service-role key อยู่เฉพาะใน server runtime

---

## โครงสร้างโฟลเดอร์ (Repository layout)

| โฟลเดอร์ | คำอธิบาย |
|---|---|
| `supabase/` | Backend — Edge Function, schema, policy และ migration |
| `admin_codex/` | หน้า Admin เว็บที่ build จาก `src/` เป็น `index.html` |
| `employee_mobile/` | Employee Flutter Web PWA — `lib/main.dart`, `lib/bvn_api.dart` |
| `tools/`, `docs/` | เครื่องมือช่วยและเอกสารประกอบ |
| `*.md` | เอกสารออกแบบ/แผนงาน — `SYSTEM_DESIGN_PLAN.md`, `IMPLEMENTATION_PLAN.md`, `AI_COLLAB_BRIEF.md` (changelog หลัก), `CLAUDE_HANDOFF.md` |

---

## ฟีเจอร์หลัก (Features)

**พนักงาน (PWA)**
- ล็อกอินด้วย Employee ID + Password, ผูก browser session อย่างปลอดภัย
- Check in / out แบบ GPS (ตรวจระยะจากพิกัดร้าน) หรือปิด GPS รายคนได้
- ดูประวัติเวลา, ยื่นคำขอลา / OT / แก้เวลา
- เปลี่ยนรหัสผ่าน (รู้รหัสเก่า), ขอรีเซ็ตรหัส และยืนยันข้อมูลส่วนตัว

**แอดมิน (Back-office)**
- จัดการพนักงาน (สร้าง/แก้ไข/ปิดใช้งาน), ดู/ตั้งรหัสผ่านได้
- คิวอนุมัติรวม (ลา / OT / แก้เวลา / เบิกเงินล่วงหน้า)
- หน้าเจ้าของธุรกิจ: สรุปว่าสิ้นเดือนต้องจ่ายใคร เท่าไร, ตั้งวันจ่าย/รอบจ่าย/วันทำงาน
- ตั้งพิกัด GPS ของร้านสำหรับ check-in
- Check in/out แทนพนักงานได้ (บันทึก audit `admin_manual`)
- Log เวลาเข้า-ออก สรุปวันละ 1 บรรทัด
- ทบทวน Timesheet, Payroll draft และออกสลิปตามสิทธิ์

---

## วิธีใช้งาน (Getting started)

### 1) Backend — Supabase
1. ใช้ schema, policy และ migration ใน `supabase/` กับโครงการ Supabase ที่อนุมัติแล้ว
2. Deploy handler จาก source canonical: `supabase/functions/bvn-api/` ไปยัง `swift-handler`
3. ใช้ `node tools/production_readiness_probe.mjs` หลัง deploy เพื่อตรวจแบบ read-only
4. ตรวจ CORS ของโดเมน PWA จริงและเก็บหลักฐาน iPhone/Android UAT ก่อนประกาศใช้งาน

### 2) Admin Console (เว็บ)
```bash
node tools/build_admin.mjs
node tools/static_server.mjs admin_codex
```
เปิด localhost ตามที่ static server แจ้ง แล้วเข้าสู่ระบบ Admin ตามสิทธิ์ที่กำหนด

### 3) Employee Mobile (Flutter)
```bash
cd employee_mobile
flutter pub get
flutter build web --release --base-href /Workforce_Operations_Hub/employee_mobile/
```
> Deploy เนื้อหาทั้งหมดจาก `build/web/` ไปยัง HTTPS host เดียวตามรายละเอียดใน `employee_mobile/PWA_RELEASE.md`

---

## ความปลอดภัย (Security notes)

- Password และ mobile session ถูกตรวจ/จัดเก็บโดย backend; ห้ามเพิ่ม service-role key ลง PWA หรือ Admin bundle
- ไม่ควร commit secret, token, หรือข้อมูลพนักงานลง source แม้ repository จะเป็น private
- การเผยแพร่ต้องผ่าน PWA device UAT, policy/migration verification และ production readiness probe

---

## การพัฒนา (Development)

- Changelog หลักและการตัดสินใจทั้งหมดบันทึกไว้ใน [`AI_COLLAB_BRIEF.md`](AI_COLLAB_BRIEF.md)
- แผนสถาปัตยกรรม: [`SYSTEM_DESIGN_PLAN.md`](SYSTEM_DESIGN_PLAN.md), [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md)
- Flutter SDK ภายใน (`mobile_toolchain/`) ถูก gitignore ไว้ ไม่รวมใน repo
