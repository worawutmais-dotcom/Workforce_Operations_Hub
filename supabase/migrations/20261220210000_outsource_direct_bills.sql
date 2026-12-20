-- Direct outsource bills (owner 2026-12-20): pay an outside person or company
-- without adding them as an employee. No attendance, advances or payroll run.
-- Numbering OSB-<พ.ศ.>-NNNN; an issued bill is never edited, only voided
-- (its number is never reused).

create table if not exists public.outsource_payees (
  payee_id   uuid primary key default gen_random_uuid(),
  name       text not null,
  tax_id     text,
  address    text,
  wht_rate   numeric not null default 3 check (wht_rate >= 0 and wht_rate <= 15),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists outsource_payees_name_tax_key on public.outsource_payees (lower(name), coalesce(tax_id, ''));

create table if not exists public.outsource_bills (
  bill_id       uuid primary key default gen_random_uuid(),
  bill_no       text unique,
  status        text not null default 'draft' check (status in ('draft','unpaid','paid','void')),
  payee_id      uuid references public.outsource_payees(payee_id),
  payee_name    text not null,
  payee_tax_id  text,
  payee_address text,
  bill_date     date not null,
  pay_date      date,
  items         jsonb not null default '[]'::jsonb,
  subtotal      numeric not null default 0,
  wht_rate      numeric not null default 3 check (wht_rate >= 0 and wht_rate <= 15),
  wht           numeric not null default 0,
  net           numeric not null default 0,
  note          text,
  paid_at       timestamptz,
  paid_ref      text,
  paid_by       text,
  void_reason   text,
  voided_at     timestamptz,
  voided_by     text,
  issued_at     timestamptz,
  issued_by     text,
  created_at    timestamptz not null default now(),
  created_by    text,
  updated_at    timestamptz not null default now()
);
create index if not exists outsource_bills_date_idx on public.outsource_bills (bill_date desc);

create table if not exists public.outsource_bill_seq (
  year_be integer primary key,
  last_no integer not null default 0
);

-- Same access model as the other money tables: RLS on, no policies, so only
-- the edge function (service role) can read or write.
alter table public.outsource_payees   enable row level security;
alter table public.outsource_bills    enable row level security;
alter table public.outsource_bill_seq enable row level security;
revoke all on public.outsource_payees, public.outsource_bills, public.outsource_bill_seq from anon, authenticated;

-- Give a draft its number and make it final, in one transaction.
create or replace function public.issue_outsource_bill(p_bill_id uuid, p_issued_by text)
 returns text
 language plpgsql
 set search_path to 'public'
as $function$
declare
  b outsource_bills%rowtype; y integer; n integer; no text;
begin
  select * into b from outsource_bills where bill_id = p_bill_id for update;
  if not found then raise exception 'BILL_NOT_FOUND'; end if;
  if b.status <> 'draft' then raise exception 'BILL_NOT_DRAFT'; end if;
  if b.subtotal <= 0 then raise exception 'BILL_EMPTY'; end if;
  y := extract(year from b.bill_date)::integer + 543;
  insert into outsource_bill_seq (year_be, last_no) values (y, 1)
    on conflict (year_be) do update set last_no = outsource_bill_seq.last_no + 1
    returning last_no into n;
  no := 'OSB-' || y || '-' || lpad(n::text, 4, '0');
  update outsource_bills set bill_no = no, status = 'unpaid', issued_at = now(), issued_by = p_issued_by, updated_at = now()
    where bill_id = p_bill_id;
  return no;
end;
$function$;
revoke all on function public.issue_outsource_bill(uuid, text) from public, anon, authenticated;
