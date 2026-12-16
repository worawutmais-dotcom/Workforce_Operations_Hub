-- Customer request 2026-12-16: allow repaying an advance in up to 10 installments.
alter table public.advances drop constraint if exists advances_installments_check;
alter table public.advances add constraint advances_installments_check check (installments between 1 and 10);
