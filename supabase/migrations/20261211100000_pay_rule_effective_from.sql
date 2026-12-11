-- #6: informational "effective from" date for the single per-employee pay rule.
-- Payroll still applies the current rule to the whole period; the admin preview
-- warns when this date falls after the period start.
alter table payroll_rules add column if not exists effective_from date;
