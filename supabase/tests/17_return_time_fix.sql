-- v3.15: a car checked in a day after it came back is charged an extra day. The super admin corrects the
-- return time (super_edit_rental, as the "Correct return time" button does), here also the way a one-time fix
-- does it from the SQL Editor (acting as the super admin for one transaction): days and total recounted,
-- income entry reversed and re-posted, agreement balance and customer ledger back to 0, books balanced, history kept.
-- Run from the supabase/ folder after 01..16.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
create temp table t17 (k text primary key, id uuid, ref text);
grant all on t17 to authenticated;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
create or replace function pg_temp.ar(c uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   where j.status in ('posted','reversed') and l.customer_id = c and l.account_id = private.gl_acct('ar') $$;

-- 1. booked 4 days at 250 (VAT included), paid 1000, checked in 1 day and 2 minutes after the planned end
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; rid uuid; s timestamptz := date_trunc('minute', now()) - interval '5 days 2 minutes'; begin
  insert into public.customers (full_name, phone) values ('Late Checkin Person', '0500001009') returning id into cid;
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v, s, s + interval '4 days', 250, 5, true, 'active', 16252) returning id into rid;
  insert into t17 values ('cust', cid, null), ('rental', rid, (select ref from public.rentals where id = rid));
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'card', 1000);
  update public.rentals set status = 'returned', returned_at = s + interval '5 days 2 minutes', odometer_in = 16252, fuel_in = 'full' where id = rid;
  if (select days from public.rentals where id = rid) <> 5 or (select total from public.rentals where id = rid) <> 1250 then raise exception 'FAIL setup: not 5 days / 1250'; end if;
  if (select balance from public.rental_balances where rental_id = rid) <> 250 then raise exception 'FAIL setup balance'; end if;
end $$;
reset role;
do $$ begin if pg_temp.ar((select id from t17 where k='cust')) <> 250 then raise exception 'FAIL setup customer ledger %', pg_temp.ar((select id from t17 where k='cust')); end if; end $$;

-- 2. as a one-time fix from the SQL Editor: no signed-in user, act as the super admin for this transaction only
select pg_temp.as_user(null);
begin;
do $$ declare sa uuid; r public.rentals; begin
  select id into sa from public.profiles where is_super_admin and active and role = 'admin' limit 1;
  select * into r from public.rentals where id = (select id from t17 where k='rental');
  perform set_config('request.jwt.claim.sub', sa::text, true);
  perform public.super_edit_rental(r.id, r.start_at, r.end_at, r.end_at, null, r.daily_rate, 'Return time corrected: checked in a day late');
  perform set_config('request.jwt.claim.sub', '', true);
end $$;
commit;
do $$ declare rid uuid := (select id from t17 where k='rental'); cid uuid := (select id from t17 where k='cust'); r public.rentals; begin
  select * into r from public.rentals where id = rid;
  if r.days <> 4 or r.total <> 1000 or r.returned_at <> r.end_at or r.status <> 'returned' then raise exception 'FAIL fix: % days, total %', r.days, r.total; end if;
  if (select balance from public.rental_balances where rental_id = rid) <> 0 then raise exception 'FAIL rental balance not 0'; end if;
  if pg_temp.ar(cid) <> 0 then raise exception 'FAIL customer ledger not 0: %', pg_temp.ar(cid); end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  -- old income entry reversed, not edited
  if (select count(*) from public.journals where source_type = 'rental' and source_id = rid::text) <> 3 then raise exception 'FAIL expected entry + reversal + new entry'; end if;
  if not exists (select 1 from public.rental_events where rental_id = rid and details like 'Super admin correction: 4 day(s)%Return time corrected%') then raise exception 'FAIL history'; end if;
  if not exists (select 1 from public.rental_events e join public.profiles p on p.id = e.actor where e.rental_id = rid and p.is_super_admin) then raise exception 'FAIL actor is not the super admin'; end if;
  if current_setting('request.jwt.claim.sub', true) <> '' then raise exception 'FAIL super admin identity left behind'; end if;
end $$;
-- saving the same return time again posts nothing new
do $$ declare sa uuid := (select id from public.profiles where is_super_admin limit 1); r public.rentals; begin
  select * into r from public.rentals where id = (select id from t17 where k='rental');
  perform set_config('request.jwt.claim.sub', sa::text, true);
  perform public.super_edit_rental(r.id, r.start_at, r.end_at, r.returned_at, null, r.daily_rate, 'Saved again');
  perform set_config('request.jwt.claim.sub', '', true);
  if (select count(*) from public.journals where source_type = 'rental' and source_id = r.id::text) <> 3 then raise exception 'FAIL second save posted again'; end if;
end $$;

-- 3. only the super admin can move the return time from the app
do $$ declare e text; r public.rentals; begin
  select * into r from public.rentals where id = (select id from t17 where k='rental');
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.super_edit_rental(r.id, r.start_at, r.end_at, r.end_at + interval '1 day', null, 250, 'typo'); raise exception 'FAIL % moves the return', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    reset role;
  end loop;
end $$;
select pg_temp.as_user(null);
\echo 17_return_time_fix: all passed
