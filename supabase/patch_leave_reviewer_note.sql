-- Patch: add reviewer_note to leave_requests so an admin can record WHY a leave
-- request was rejected, and the employee can see the reason in the PWA.
-- Mirrors the existing reviewer_note on time_requests / employee_identity_requests.
-- Idempotent: safe to run more than once.

alter table leave_requests add column if not exists reviewer_note text default '';
