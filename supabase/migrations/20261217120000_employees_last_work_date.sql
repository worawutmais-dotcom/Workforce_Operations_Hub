alter table public.employees add column if not exists last_work_date date;
comment on column public.employees.last_work_date is 'Resignation: last working day. Paid up to this day; remaining advances settled in that period; deactivated when that period locks.';
