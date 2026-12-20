-- Direct outsource bills: advance repaid on this bill (owner 2026-12-20).
-- Always printed on the bill, 0.00 when none.
alter table public.outsource_bills add column if not exists advance_deduction numeric not null default 0;
alter table public.outsource_bills drop constraint if exists outsource_bills_advance_check;
alter table public.outsource_bills add constraint outsource_bills_advance_check check (advance_deduction >= 0);
-- Attendance bonus (เบี้ยขยัน) on the same principle: always printed, 0.00
-- when none. It is income, so withholding applies to items + bonus.
alter table public.outsource_bills add column if not exists attendance_bonus numeric not null default 0;
alter table public.outsource_bills drop constraint if exists outsource_bills_bonus_check;
alter table public.outsource_bills add constraint outsource_bills_bonus_check check (attendance_bonus >= 0);
