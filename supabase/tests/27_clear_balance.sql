-- v3.29: the super admin clears the balance left on a returned agreement (public.super_clear_balance).
-- Checks: the price becomes exactly what was paid (up or down), payments are untouched, the income entry is reversed
-- and posted again with the money really taken, the books and the customer ledger stay balanced; only the super admin,
-- only returned agreements; open invoices with money owed, VAT agreements and nothing-to-clear are refused.
-- Run from the supabase/ folder after 01..26.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
create temp table t27 (k text primary key, id uuid);
grant all on t27 to authenticated;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
create or replace function pg_temp.bal(acct text, c uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   where j.status in ('posted','reversed') and l.customer_id = c and l.account_id = private.gl_acct(acct) $$;
-- rental income booked for one agreement (credit side, live and reversed entries netted)
create or replace function pg_temp.income(rid uuid) returns numeric language sql as $$
  select coalesce(sum(l.credit) - sum(l.debit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   where j.status in ('posted','reversed') and l.account_id = private.gl_acct('inc_rental')
     and j.source_type = 'rental' and j.source_id = rid::text $$;
create or replace function pg_temp.id(key text) returns uuid language sql as $$ select id from t27 where k = key $$;
grant execute on function pg_temp.id(text) to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk27 as :check;

-- 1. three returned agreements: A 4 × 270 = 1,080, customer paid 1,110 (−30); B 4 × 250 = 1,000 with 20 discount
--    = 980, paid 1,010 (−30); C 4 × 250 = 1,000, paid 950 (owes 50). D returned with an open fines invoice, owes.
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; rid uuid; s timestamptz := date_trunc('minute', now()) - interval '4 days 30 minutes';
             k text; rate numeric; disc numeric; paid numeric; i int := 0; begin
  insert into public.customers (full_name, phone) values ('Clear Balance Person', '0500002727') returning id into cid;
  insert into t27 values ('cust', cid);
  foreach k in array array['A','B','C','D'] loop
    i := i + 1;
    rate := case k when 'A' then 270 else 250 end; disc := case k when 'B' then 20 else 0 end;
    paid := case k when 'A' then 1110 when 'B' then 1010 when 'C' then 950 else 1000 end;
    select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
    insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, discount, vat_rate, price_includes_vat, status, odometer_out)
      values (cid, v, s, s + interval '4 days', rate, disc, 0, true, 'active', 5000) returning id into rid;
    update public.rentals set status = 'returned', returned_at = s + interval '4 days', odometer_in = 5400, fuel_in = 'full' where id = rid;
    insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', paid);
    insert into t27 values (k, rid);
  end loop;
end $$;
reset role;
insert into public.invoices (rental_id, kind, issued_on, description, amount, vat, vat_treatment)
  values (pg_temp.id('D'), 'fines', current_date, 'Fine, Dubai', 200, 0, 'manual');
do $$ begin
  if (select balance from public.rental_balances where rental_id = pg_temp.id('A')) <> -30 then raise exception 'FAIL setup A'; end if;
  if (select balance from public.rental_balances where rental_id = pg_temp.id('B')) <> -30 then raise exception 'FAIL setup B'; end if;
  if (select balance from public.rental_balances where rental_id = pg_temp.id('C')) <> 50 then raise exception 'FAIL setup C'; end if;
  if (select balance from public.rental_balances where rental_id = pg_temp.id('D')) <> 200 then raise exception 'FAIL setup D'; end if;
  if pg_temp.income(pg_temp.id('A')) <> 1080 then raise exception 'FAIL setup income A %', pg_temp.income(pg_temp.id('A')); end if;
  if pg_temp.bal('ar', pg_temp.id('cust')) <> 1080 + 980 + 1000 + 1000 + 200 - 1110 - 1010 - 950 - 1000 then raise exception 'FAIL setup ledger'; end if;
end $$;

-- 2. nobody but an admin or the super admin can clear a balance (v3.33: admins may)
do $$ declare e text; begin
  foreach e in array array['manager@x.test','acct@x.test','agent@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.super_clear_balance(pg_temp.id('A'), 'special price'); raise exception 'FAIL % clears', e;
    exception when raise_exception or insufficient_privilege then if sqlerrm like 'FAIL%' then raise; end if; end;
    reset role;
  end loop;
  perform pg_temp.as_user(null); set local role anon;
  begin perform public.super_clear_balance(pg_temp.id('A'), 'special price'); raise exception 'FAIL anon clears';
  exception when raise_exception or insufficient_privilege then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;
end $$;

-- 3. A: customer paid 30 more → price up to 1,110 (as extras), balance 0, income 1,110, customer ledger clear
--    (v3.33: done by a plain admin, not the super admin)
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare rid uuid := pg_temp.id('A'); res jsonb; np int; begin
  select count(*) into np from public.payments where rental_id = rid and status = 'posted';
  -- reason required
  begin perform public.super_clear_balance(rid, ' '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  res := public.super_clear_balance(rid, 'Special price agreed by Hussein');
  if (res->>'cleared')::numeric <> -30 or (res->>'total')::numeric <> 1110 or (res->>'balance')::numeric <> 0 then raise exception 'FAIL result %', res; end if;
  if (select (days, daily_rate, extras, discount, total) from public.rentals where id = rid) is distinct from (4, 270.00::numeric(12,2), 30.00::numeric(12,2), 0.00::numeric(12,2), 1110.00::numeric(12,2)) then
    raise exception 'FAIL A row %', (select (days, daily_rate, extras, discount, total) from public.rentals where id = rid); end if;
  if (select count(*) from public.payments where rental_id = rid and status = 'posted') <> np then raise exception 'FAIL payments touched'; end if;
  if not exists (select 1 from public.rental_events where rental_id = rid and details like 'Balance -30.00 cleared by admin:%1080.00 → 1110.00%Reason: Special price agreed by Hussein') then raise exception 'FAIL history'; end if;
  -- nothing left to clear
  begin perform public.super_clear_balance(rid, 'again'); raise exception 'FAIL cleared twice';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
reset role;
do $$ declare rid uuid := pg_temp.id('A'); begin
  if pg_temp.income(rid) <> 1110 then raise exception 'FAIL income A %', pg_temp.income(rid); end if;
  if not exists (select 1 from public.journals j join public.journal_lines l on l.journal_id = j.id
                  where j.source_type = 'rental' and j.source_id = rid::text and j.status = 'posted' and j.reversal_of is null
                    and l.account_id = private.gl_acct('inc_rental') and l.credit = 1110) then raise exception 'FAIL live entry not 1110'; end if;
  if not exists (select 1 from public.journals where source_type = 'rental' and source_id = rid::text and status = 'reversed') then raise exception 'FAIL old entry not reversed'; end if;
end $$;

-- 4. B: 20 discount, paid 30 more → discount gone and 10 extras; C: paid 50 less → 50 discount, income 950
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  perform public.super_clear_balance(pg_temp.id('B'), 'Special price');
  if (select (extras, discount, total) from public.rentals where id = pg_temp.id('B')) is distinct from (10.00::numeric(12,2), 0.00::numeric(12,2), 1010.00::numeric(12,2)) then raise exception 'FAIL B row'; end if;
  perform public.super_clear_balance(pg_temp.id('C'), 'Agent gave 50 off');
  if (select (extras, discount, total) from public.rentals where id = pg_temp.id('C')) is distinct from (0.00::numeric(12,2), 50.00::numeric(12,2), 950.00::numeric(12,2)) then raise exception 'FAIL C row'; end if;
  if (select balance from public.rental_balances where rental_id = pg_temp.id('B')) <> 0 or (select balance from public.rental_balances where rental_id = pg_temp.id('C')) <> 0 then raise exception 'FAIL B/C balance'; end if;
end $$;
reset role;

-- 5. refused: D owes with an open fines invoice; an active agreement; an agreement with VAT. Refusals change nothing.
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid := pg_temp.id('cust'); v uuid; rid uuid; tot numeric; begin
  select total into tot from public.rentals where id = pg_temp.id('D');
  begin perform public.super_clear_balance(pg_temp.id('D'), 'try'); raise exception 'FAIL D cleared';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like '%open invoices%' then raise; end if; end;
  if (select total from public.rentals where id = pg_temp.id('D')) <> tot then raise exception 'FAIL D changed'; end if;
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v, now() - interval '1 day', now() + interval '1 day', 100, 0, true, 'active', 5000) returning id into rid;
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', 150);
  begin perform public.super_clear_balance(rid, 'try'); raise exception 'FAIL active cleared';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like '%not returned%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid; v uuid; begin
  -- an older agreement that still has VAT (made before v3.17) is left to Edit price
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (pg_temp.id('cust'), v, now() - interval '2 days', now() - interval '1 day', 100, 5, false, 'active', 5000) returning id into rid;
  update public.rentals set status = 'returned', returned_at = end_at, odometer_in = 5100, fuel_in = 'full' where id = rid;
  if (select total from public.rentals where id = rid) <> 105 then raise exception 'FAIL setup VAT %', (select total from public.rentals where id = rid); end if;
  begin perform public.super_clear_balance(rid, 'try'); raise exception 'FAIL VAT cleared';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like '%has VAT%' then raise; end if; end;
end $$;
reset role;

-- 6. the books: customer owes D's 200 invoice + the VAT agreement's 105 − 150 paid on the active one (not billed yet)
do $$ declare cid uuid := pg_temp.id('cust'); begin
  if pg_temp.income(pg_temp.id('B')) <> 1010 or pg_temp.income(pg_temp.id('C')) <> 950 then raise exception 'FAIL income B/C'; end if;
  if pg_temp.bal('ar', cid) <> 200 + 105 - 150 then raise exception 'FAIL customer ledger %', pg_temp.bal('ar', cid); end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  if exists (select 1 from chk27 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk27 where result = 'PROBLEM'); end if;
end $$;
select pg_temp.as_user(null);
\echo 27_clear_balance: all passed
