-- v3.48: a supplier's own payable account. Run from the supabase/ folder after 01..33.
\set ON_ERROR_STOP 1
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000d1','acct34@x.test'),('00000000-0000-0000-0000-0000000000d2','staff34@x.test') on conflict do nothing;
update public.profiles set role='accountant', active=true where email='acct34@x.test';
update public.profiles set role='agent', active=true where email='staff34@x.test';
create temp table t34 as select (select md5(coalesce(string_agg(l::text, ',' order by l.id), '')) from public.journal_lines l) as l;
\i migrations/20261230000005_supplier_payable_account.sql
\i migrations/20261230000005_supplier_payable_account.sql
do $$ declare r record; begin
  for r in select id from public.bills loop perform private.gl_post_bill(r.id); end loop;
  for r in select id from public.vouchers loop perform private.gl_post_voucher(r.id); end loop;
  if (select l from t34) <> (select md5(coalesce(string_agg(l::text, ',' order by l.id), '')) from public.journal_lines l) then raise exception 'FAIL installing it moved an entry'; end if;
end $$;
insert into public.accounts (code, name, type, subtype, parent_id) select '2101', 'Etisalat', 'liability', 'payable', id from public.accounts where code = '2100';
create or replace function pg_temp.bal(c text, s uuid) returns numeric language sql as $$
  select coalesce(sum(l.credit - l.debit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where a.code = c and l.supplier_id = s and j.status in ('posted','reversed') $$;
create or replace function pg_temp.gross(c text, s uuid) returns numeric language sql as $$
  select coalesce(sum(l.credit + l.debit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where a.code = c and l.supplier_id = s and j.status = 'posted' and j.reversal_of is null $$;
grant execute on function pg_temp.bal(text, uuid), pg_temp.gross(text, uuid) to authenticated;
select set_config('request.jwt.claim.role','authenticated',false), set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d1',false) \g /dev/null
set role authenticated;
do $$ declare s uuid; own uuid := (select id from public.accounts where code='2101'); ap uuid := (select id from public.accounts where code='2100'); cost uuid := (select id from public.accounts where code='5450');
  i int; d0 text; d1 text;
begin
  insert into public.suppliers (name, category) values ('Etisalat 34', 'other') returning id into s;
  for i in 1..8 loop insert into public.bills (supplier_id, bill_no, bill_date, category, account_id, amount, vat) values (s, 'E' || i, current_date - i, 'utilities', cost, 100, 0); end loop;
  insert into public.vouchers (direction, party_type, supplier_id, purpose, method, amount, paid_on) values ('payment','supplier',s,'bill','bank',800,current_date);
  if pg_temp.gross('2100', s) <> 1600 then raise exception 'FAIL default account'; end if;
  select string_agg(entry_date || ':' || total, ',' order by entry_date, total) into d0 from public.journals j where status = 'posted' and reversal_of is null and exists (select 1 from public.journal_lines l where l.journal_id = j.id and l.supplier_id = s);
  update public.suppliers set payable_account_id = own where id = s;
  if pg_temp.gross('2101', s) <> 1600 or pg_temp.gross('2100', s) <> 0 or pg_temp.bal('2101', s) <> 0 or pg_temp.bal('2100', s) <> 0 then raise exception 'FAIL move: % %', pg_temp.gross('2101', s), pg_temp.gross('2100', s); end if;
  select string_agg(entry_date || ':' || total, ',' order by entry_date, total) into d1 from public.journals j where status = 'posted' and reversal_of is null and exists (select 1 from public.journal_lines l where l.journal_id = j.id and l.supplier_id = s);
  if d0 is distinct from d1 then raise exception 'FAIL dates or amounts changed'; end if;
  if (select count(*) from public.gl_ledger(own, null, null)) <> 9 then raise exception 'FAIL ledger of 2101 shows %', (select count(*) from public.gl_ledger(own, null, null)); end if;
  if (select count(*) from public.gl_ledger(ap, null, null, null, 'supplier', s)) <> 0 then raise exception 'FAIL 2100 still lists the supplier'; end if;
  -- new documents, and a payment that is not for bills
  insert into public.bills (supplier_id, bill_no, bill_date, category, amount, vat) values (s, 'E9', current_date, 'utilities', 50, 0);
  insert into public.vouchers (direction, party_type, supplier_id, purpose, method, amount, paid_on) values ('payment','supplier',s,'expense','bank',5,current_date);
  if pg_temp.bal('2101', s) <> 50 then raise exception 'FAIL new bill'; end if;
  -- any other field changes nothing
  update public.suppliers set phone = '1' where id = s;
  -- refused accounts
  for i in 1..3 loop begin
      update public.suppliers set payable_account_id = (select id from public.accounts where code = (array['2200','5450','2000'])[i]) where id = s;
      raise exception 'FAIL accepted %', i;
    exception when others then if sqlerrm not like 'The payable account must be%' then raise; end if; end;
  end loop;
  -- back to the usual account
  update public.suppliers set payable_account_id = null where id = s;
  if pg_temp.bal('2100', s) <> 50 or pg_temp.gross('2101', s) <> 0 then raise exception 'FAIL back'; end if;
  update public.suppliers set payable_account_id = own where id = s;
end $$;
reset role;
-- a closed month refuses the whole change
insert into public.fiscal_periods (month, status) values (date_trunc('month', current_date - 8)::date, 'closed') on conflict (month) do update set status = 'closed';
do $$ declare s uuid := (select id from public.suppliers where name = 'Etisalat 34'); begin
  begin update public.suppliers set payable_account_id = null where id = s; raise exception 'FAIL closed month accepted';
  exception when others then if sqlerrm not like '%is closed%' then raise; end if; end;
  if pg_temp.bal('2101', s) <> 50 or pg_temp.gross('2100', s) <> 0 then raise exception 'FAIL half moved'; end if;
end $$;
update public.fiscal_periods set status = 'open' where month = date_trunc('month', current_date - 8)::date;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk34 as :check;
do $$ begin
  if exists (select 1 from chk34 where "#" = 9 and result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg(detail, '; ') from chk34 where "#" = 9 and result = 'PROBLEM'); end if;
end $$;
\echo 34 supplier payable account: OK
