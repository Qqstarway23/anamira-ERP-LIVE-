-- The read-only accounting balance check (supabase/checks/accounting-balance-check.sql):
-- clean data gives no PROBLEM rows, and each kind of broken data is found. Run from the supabase/ folder after 01..09.
\set ON_ERROR_STOP 1
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
do $$ begin
  if exists (select 1 from chk where result = 'PROBLEM') then
    raise exception 'FAIL clean data has problems: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk where result = 'PROBLEM');
  end if;
  if (select count(*) from chk where result in ('OK','PROBLEM','CHECK') and "#" between 1 and 12) < 12 then raise exception 'FAIL a check is missing'; end if;
end $$;

begin;
-- a supplier paid for rent (no bill) posts to rent expense, not payables: the supplier balance still agrees
insert into public.vouchers (direction, party_type, supplier_id, purpose, method, amount, paid_on)
  select 'payment', 'supplier', id, 'rent', 'bank', 777, current_date from public.suppliers limit 1;
-- an employee paid for an expense: not a receivable either
insert into public.vouchers (direction, party_type, employee_id, purpose, method, amount, paid_on)
  select 'payment', 'employee', id, 'expense', 'cash', 55, current_date from public.employees limit 1;
do $$ begin
  if exists (select 1 from chk where result = 'PROBLEM') then raise exception 'FAIL vouchers that do not post to payables were flagged'; end if;
end $$;
-- fake broken data with the triggers off
set session_replication_role = replica;
update public.journal_lines set debit = debit + 10 where id = (select l.id from public.journal_lines l join public.journals j on j.id = l.journal_id
  where j.status = 'posted' and l.debit > 0 and j.source_type = 'bill' order by l.id limit 1);
update public.rentals set total = total + 5 where id = (select id from public.rentals where status = 'returned' and total > 0 order by ref limit 1);
update public.invoices set status = 'void' where id = (select i.id from public.invoices i where i.status = 'open' and i.total > 0
  and exists (select 1 from public.journals j where j.source_id = i.id::text and j.status = 'posted') order by i.ref limit 1);
update public.journals set status = 'reversed' where id = (select id from public.journals where status = 'posted' and source_type = 'manual' and reversal_of is null order by ref limit 1);
update public.gl_mappings set account_id = (select id from public.accounts where type = 'income' and postable order by code limit 1) where key = 'cash_card';
update public.bills set amount = amount + 1 where id = (select b.id from public.bills b where b.status = 'open' and b.total > 0
  and exists (select 1 from public.journals j where j.source_id = b.id::text and j.status = 'posted') order by b.ref limit 1);
set session_replication_role = origin;
do $$ declare n int; begin
  foreach n in array array[1, 2, 3, 5, 7, 8, 9, 10, 11] loop
    if not exists (select 1 from chk where "#" = n and result = 'PROBLEM') then raise exception 'FAIL check % did not find the broken data', n; end if;
  end loop;
  if (select amount from chk where reference = 'Trial balance') <> 10 then raise exception 'FAIL trial balance difference'; end if;
end $$;
rollback;
select 'balance check ok' as result;
