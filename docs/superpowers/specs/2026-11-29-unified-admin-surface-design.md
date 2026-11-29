# Unified Admin Surface Design

## Intent

Make the BVN admin console read as one operational workspace instead of a page of unrelated boxes. The Dashboard follows the approved focused-attendance direction: a single attendance overview, a quiet command row with **บันทึกเวลาแทน**, and a white Team Today register.

## Goals

- Remove the Dashboard's payroll/exception notification banners from the primary surface.
- Use one continuous white workspace with thin divider rules and modest section spacing.
- Keep colour semantic: status dots and compact pills only; no tinted row backgrounds or decorative gradients.
- Apply the same surface language to Dashboard, Timesheet, Employee, Payroll, and Settings.

## Non-goals

- No business-logic, API, role, payroll, or attendance-status changes.
- No changes to Supabase configuration or temporary Supabase files.
- Do not replace existing navigation or page capabilities.

## Chosen direction

Option 4, “Focused attendance overview”: the attendance donut is the one visual focal point. Date, live time, shift, and the replacement clock action form one compact command row. Team Today stays a white register separated by hairlines, with status indicated by dots/pills rather than row fills.

## Acceptance criteria

- The Dashboard contains `focused-attendance-overview` and `dashboard-time-entry` markup.
- Payday and exception alert surfaces are not rendered in the operations dashboard.
- Team Today has no coloured status row fill in light mode.
- The global surface layer flattens normal panels into one white work area while preserving controls, tables, dialogs, and semantic status states.
- Desktop and mobile breakpoints keep the command row and attendance overview usable.
