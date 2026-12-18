alter table public.employees add column if not exists bonus_history_from date
  check (bonus_history_from < date '2026-12-01' and extract(day from bonus_history_from) = 1);
comment on column public.employees.bonus_history_from is 'First month of imported attendance bonus history. NULL uses company start 2026-12-01.';
