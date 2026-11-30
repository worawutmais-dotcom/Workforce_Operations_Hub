# Payroll Control Desk Design

## Intent

Make Payroll Run an owner-friendly decision screen: one glance answers whether a payroll period can be issued, who blocks it, and what action resolves it.

## Goals

- Lead with period choice, issue readiness, and the primary next action.
- Keep review rows grouped by whether they can issue, require review, or are blocked.
- Surface total gross, deductions and net as supporting financial context.
- Preserve the existing Timesheet review, draft adjustment, issue and export workflows.

## Non-goals

- No changes to payroll calculation, issue eligibility, API calls, or database behavior.

## Chosen approach

Use a **Payroll Control Desk**: a compact period rail, an outcome-led readiness strip, and a single operational table. The summary is calm and secondary; the actionable blockers are prominent.
