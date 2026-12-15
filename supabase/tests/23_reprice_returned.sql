-- v3.23: the super admin re-prices a returned agreement (Rentals → Returned – unpaid → Edit) and ends the earlier
-- settlement by revoking the payments picked, all in one step (public.super_reprice_rental).
-- Checks: new total, balance and deposit follow; revoked payments and the old income entry are reversed, not edited;
-- the books and the customer ledger stay balanced; nobody but the super admin can do it; a refused step changes nothing.
-- Run from the supabase/ folder after 01..22.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
create temp table t23 (k text primary key, id uuid);
grant all on t23 to authenticated;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
create or replace function pg_temp.bal(acct text, c uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   where j.status in ('posted','reversed') and l.customer_id = c and l.account_id = private.gl_acct(acct) $$;
create or replace function pg_temp.id(key text) returns uuid language sql as $$ select id from t23 where k = key $$;
grant execute on function pg_temp.id(text) to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk23 as :check;

-- 1. booked 4 days × 250, deposit 1000, 500 paid at booking. Returned and settled the usual way (Return & settle):
--    rest 500 taken from the deposit (payment + deposit return pair), the other 500 of the deposit given back.
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; rid uuid; s timestamptz := date_trunc('minute', now()) - interval '4 days 30 minutes'; at timestamptz := now(); pid uuid; begin
  insert into public.customers (full_name, phone) values ('Reprice Person', '0500002323') returning id into cid;
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v, s, s + interval '4 days', 250, 0, true, 'active', 5000) returning id into rid;
  insert into t23 values ('cust', cid), ('rental', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'deposit', 'cash', 1000) returning id into pid;
  insert into t23 values ('deposit', pid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'card', 500) returning id into pid;
  insert into t23 values ('prepaid', pid);
  update public.rentals set status = 'returned', returned_at = s + interval '4 days', odometer_in = 5400, fuel_in = 'full' where id = rid;
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at, note) values (rid, cid, 'payment', 'cash', 500, at, 'Taken from the deposit') returning id into pid;
  insert into t23 values ('cover_pay', pid);
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at, note) values (rid, cid, 'deposit_return', 'cash', 500, at, 'Used to pay the balance') returning id into pid;
  insert into t23 values ('cover_dep', pid);
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at) values (rid, cid, 'deposit_return', 'cash', 500, at) returning id into pid;
  insert into t23 values ('dep_back', pid);
  if (select total from public.rentals where id = rid) <> 1000 then raise exception 'FAIL setup total'; end if;
  if (select balance from public.rental_balances where rental_id = rid) <> 0 or (select deposit_held from public.rental_balances where rental_id = rid) <> 0 then raise exception 'FAIL setup settled'; end if;
end $$;
reset role;

-- 2. nobody but the super admin can re-price, and only a returned agreement
do $$ declare e text; begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.super_reprice_rental(pg_temp.id('rental'), null, 100, 0, 0, array[pg_temp.id('cover_pay')], 'cheaper'); raise exception 'FAIL % re-prices', e;
    exception when raise_exception or insufficient_privilege then if sqlerrm like 'FAIL%' then raise; end if; end;
    reset role;
  end loop;
end $$;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid; cid uuid := pg_temp.id('cust'); v uuid; begin
  select id into v from public.vehicles where status = 'available' order by plate_number desc limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, status) values (cid, v, now() + interval '3 days', now() + interval '5 days', 100, 0, 'booked') returning id into rid;
  begin perform public.super_reprice_rental(rid, null, 90, 0, 0, null, 'cheaper'); raise exception 'FAIL booked re-priced';
  exception when raise_exception then if sqlerrm not like '%is not returned%' then raise; end if; end;
  update public.rentals set status = 'cancelled', cancel_reason = 'test' where id = rid;
end $$;

-- 3. refused steps change nothing (all or nothing): the deposit itself, a payment of another agreement,
--    a discount bigger than the amount, no reason
do $$ declare rid uuid := pg_temp.id('rental'); other uuid; begin
  select id into other from public.payments where rental_id <> rid and status = 'posted' and kind = 'payment' limit 1;
  begin perform public.super_reprice_rental(rid, null, 200, 0, 0, array[pg_temp.id('cover_pay'), pg_temp.id('deposit')], 'cheaper'); raise exception 'FAIL deposit revoked';
  exception when raise_exception then if sqlerrm not like '%is a deposit%' then raise; end if; end;
  begin perform public.super_reprice_rental(rid, null, 200, 0, 0, array[pg_temp.id('cover_pay'), other], 'cheaper'); raise exception 'FAIL other agreement';
  exception when raise_exception then if sqlerrm not like '%is not on agreement%' then raise; end if; end;
  begin perform public.super_reprice_rental(rid, null, 200, 0, 900, array[pg_temp.id('cover_pay')], 'cheaper'); raise exception 'FAIL discount';
  exception when raise_exception then if sqlerrm not like '%Discount is larger%' then raise; end if; end;
  begin perform public.super_reprice_rental(rid, null, 200, 0, 0, array[pg_temp.id('cover_pay')], ' '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like '%Say why%' then raise; end if; end;
  if exists (select 1 from public.payments where rental_id = rid and status <> 'posted') then raise exception 'FAIL a refused re-price revoked a payment'; end if;
  if (select total from public.rentals where id = rid) <> 1000 then raise exception 'FAIL a refused re-price changed the total'; end if;
end $$;
reset role;
do $$ begin if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after refusals'; end if; end $$;

-- 4. re-price: 4 days × 200 + extras 50 − discount 0 = 850; the settlement (3 payments) is revoked
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid := pg_temp.id('rental'); o jsonb; begin
  o := public.super_reprice_rental(rid, null, 200, 50, 0, array[pg_temp.id('cover_pay'), pg_temp.id('cover_dep'), pg_temp.id('dep_back')], 'Agreed lower price with the customer');
  if (o->>'total')::numeric <> 850 or (o->>'old_total')::numeric <> 1000 or jsonb_array_length(o->'revoked') <> 3 then raise exception 'FAIL result %', o; end if;
  if (o->>'balance')::numeric <> 350 or (o->>'deposit_held')::numeric <> 1000 then raise exception 'FAIL balance in result %', o; end if;
end $$;
reset role;
do $$ declare rid uuid := pg_temp.id('rental'); cid uuid := pg_temp.id('cust'); r public.rentals; begin
  select * into r from public.rentals where id = rid;
  if r.days <> 4 or r.daily_rate <> 200 or r.extras <> 50 or r.discount <> 0 or r.total <> 850 or r.status <> 'returned' then raise exception 'FAIL rental % % % %', r.days, r.daily_rate, r.extras, r.total; end if;
  if r.returned_at <> r.end_at or r.odometer_in <> 5400 then raise exception 'FAIL return details changed'; end if;
  -- the prepaid payment and the deposit stay; the three settlement payments are struck through with the reason
  if (select status from public.payments where id = pg_temp.id('prepaid')) <> 'posted' or (select status from public.payments where id = pg_temp.id('deposit')) <> 'posted' then raise exception 'FAIL kept payments touched'; end if;
  if (select count(*) from public.payments where rental_id = rid and status = 'cancelled' and cancel_reason like 'Agreement re-priced: Agreed lower price%') <> 3 then raise exception 'FAIL revoked payments'; end if;
  -- each revoked payment's entry is reversed (entry + reversal), the income entry reversed and posted again
  if (select count(*) from public.journals where source_type = 'payment' and source_id in (pg_temp.id('cover_pay')::text, pg_temp.id('cover_dep')::text, pg_temp.id('dep_back')::text)) <> 6 then raise exception 'FAIL payment reversals'; end if;
  if (select count(*) from public.journals where source_type = 'payment' and source_id in (pg_temp.id('cover_pay')::text, pg_temp.id('cover_dep')::text, pg_temp.id('dep_back')::text) and status = 'posted' and reversal_of is null) <> 0 then raise exception 'FAIL live payment entry left'; end if;
  if (select count(*) from public.journals where source_type = 'rental' and source_id = rid::text) <> 3 then raise exception 'FAIL income entry not reversed + re-posted'; end if;
  if (select l.debit from public.journal_lines l join public.journals j on j.id = l.journal_id where j.source_type = 'rental' and j.source_id = rid::text and j.status = 'posted' and j.reversal_of is null and l.account_id = private.gl_acct('ar')) <> 850 then raise exception 'FAIL new income entry amount'; end if;
  -- the books: customer owes 850 − 500 = 350, deposit 1000 held again, everything balanced
  if pg_temp.bal('ar', cid) <> 350 then raise exception 'FAIL customer ledger %', pg_temp.bal('ar', cid); end if;
  if pg_temp.bal('deposits_held', cid) <> -1000 then raise exception 'FAIL deposits held %', pg_temp.bal('deposits_held', cid); end if;
  if (select balance from public.rental_balances where rental_id = rid) <> 350 then raise exception 'FAIL agreement balance'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  if exists (select 1 from chk23 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk23 where result = 'PROBLEM'); end if;
  if not exists (select 1 from public.rental_events where rental_id = rid and details like 'Re-priced by super admin: 4 day(s) × 200.00 + extras 50.00%was 4 day(s) × 250.00%settlement payments revoked: %Reason: Agreed lower price%') then raise exception 'FAIL history'; end if;
end $$;

-- 5. settle again the usual way at the new price: 350 from the deposit, 650 given back → all square
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid := pg_temp.id('rental'); cid uuid := pg_temp.id('cust'); at timestamptz := now(); begin
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at, note) values (rid, cid, 'payment', 'cash', 350, at, 'Taken from the deposit');
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at, note) values (rid, cid, 'deposit_return', 'cash', 350, at, 'Used to pay the balance');
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at) values (rid, cid, 'deposit_return', 'cash', 650, at);
end $$;
reset role;
do $$ declare rid uuid := pg_temp.id('rental'); cid uuid := pg_temp.id('cust'); begin
  if (select balance from public.rental_balances where rental_id = rid) <> 0 or (select deposit_held from public.rental_balances where rental_id = rid) <> 0 then raise exception 'FAIL not settled'; end if;
  if pg_temp.bal('ar', cid) <> 0 or pg_temp.bal('deposits_held', cid) <> 0 then raise exception 'FAIL ledger after settle % %', pg_temp.bal('ar', cid), pg_temp.bal('deposits_held', cid); end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after settle'; end if;
end $$;

-- 6. re-price without revoking anything and with the same price posts nothing new; days typed by hand win
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid := pg_temp.id('rental'); n int; begin
  select count(*) into n from public.journals where source_type = 'rental' and source_id = rid::text;
  perform public.super_reprice_rental(rid, null, 200, 50, 0, null, 'Saved again');
  if (select count(*) from public.journals where source_type = 'rental' and source_id = rid::text) <> n then raise exception 'FAIL same price posted again'; end if;
  perform public.super_reprice_rental(rid, 3, 200, 0, 100, '{}', 'One day free and a discount');
  if (select total from public.rentals where id = rid) <> 500 or (select days from public.rentals where id = rid) <> 3 then raise exception 'FAIL typed days'; end if;
  if (select balance from public.rental_balances where rental_id = rid) <> -350 then raise exception 'FAIL overpaid balance'; end if;
end $$;
reset role;
do $$ begin
  if pg_temp.bal('ar', pg_temp.id('cust')) <> -350 then raise exception 'FAIL customer credit'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced at the end'; end if;
end $$;
select pg_temp.as_user(null);
\echo 23_reprice_returned: all passed
