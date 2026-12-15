-- v3.17: rentals are non-VAT. private.rentals_remove_vat() sets VAT to 0 on every agreement, keeps each agreement's
-- own amount (no price list), leaves payments, manual entries and expenses untouched, and keeps the books balanced.
-- Run from the supabase/ folder after 01..18.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create temp table t_ids (k text primary key, id uuid);
grant all on t_ids to authenticated;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
create or replace function pg_temp.live(t text, i uuid) returns uuid language sql as $$
  select id from public.journals where source_type = t and source_id = i::text and status = 'posted' and reversal_of is null $$;
create or replace function pg_temp.map(k text) returns uuid language sql security definer as $$ select private.gl_acct(k) $$;
create or replace function pg_temp.amt(j uuid, k text) returns numeric language sql as $$
  select coalesce(sum(l.debit + l.credit), 0) from public.journal_lines l where l.journal_id = j and l.account_id = pg_temp.map(k) $$;
-- everything that is not a rental agreement's own posting: manual entries, expenses, bills, vouchers, payments, invoices
create or replace function pg_temp.others() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.entry_date, j.status, j.total, j.source_type, j.source_id), ',' order by j.ref) from public.journals j where j.source_type <> 'rental'), '')
          || coalesce((select string_agg(concat_ws('|', l.id, l.account_id, l.debit, l.credit), ',' order by l.id) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.source_type <> 'rental'), '')
          || coalesce((select string_agg(concat_ws('|', p.id, p.kind, p.amount, p.status, p.paid_at), ',' order by p.id) from public.payments p), '')
          || coalesce((select string_agg(concat_ws('|', e.id, e.amount, e.vat), ',' order by e.id) from public.expenses e), '')
          || coalesce((select string_agg(concat_ws('|', i.id, i.amount, i.vat, i.status), ',' order by i.id) from public.invoices i), '')) $$;
grant execute on function pg_temp.tb(), pg_temp.live(text, uuid), pg_temp.map(text), pg_temp.amt(uuid, text), pg_temp.others() to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
grant select on chk to authenticated;

-- the test database may already hold agreements with VAT from earlier tests: start from a known state
select pg_temp.as_user(null); reset role;
update public.settings set rental_vat_rate = 0;

-- 1. four agreements with VAT as they were made before v3.17, a manual journal entry and an expense
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; v2 uuid; v3 uuid; rid uuid; begin
  insert into public.customers (full_name, phone) values ('No Vat Person', '0500000919') returning id into cid;
  insert into t_ids values ('cust', cid);
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  select id into v2 from public.vehicles where status = 'available' and id <> v order by plate_number limit 1;
  select id into v3 from public.vehicles where status = 'available' and id not in (v, v2) order by plate_number limit 1;
  -- a) price included VAT, returned, paid in full: 5 × 170 = 850 (40.48 VAT inside)
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v, now() - interval '5 days', now() - interval '1 hour', 170, 5, true, 'active', 1000) returning id into rid;
  insert into t_ids values ('incl', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', 850);
  update public.rentals set status = 'returned', odometer_in = 1100, fuel_in = 'full' where id = rid;
  -- b) VAT added on top, returned, customer paid the agreed 1000 only: total was 1050
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v2, now() - interval '5 days', now() - interval '1 hour', 200, 5, false, 'active', 2000) returning id into rid;
  insert into t_ids values ('ontop', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'card', 1000);
  update public.rentals set status = 'returned', odometer_in = 2100, fuel_in = 'full' where id = rid;
  -- c) active (car out), price included VAT: 3 × 300 = 900
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v3, now() - interval '1 day', now() + interval '2 days', 300, 5, true, 'active', 3000) returning id into rid;
  insert into t_ids values ('active', rid);
  -- d) cancelled
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status)
    values (cid, v, now() + interval '30 days', now() + interval '32 days', 100, 5, false, 'booked') returning id into rid;
  update public.rentals set status = 'cancelled', cancel_reason = 'test' where id = rid;
  insert into t_ids values ('cancelled', rid);
end $$;
reset role;
do $$ begin
  if (select total from public.rentals where id = (select id from t_ids where k='incl')) <> 850
     or (select vat from public.rentals where id = (select id from t_ids where k='incl')) <> 40.48 then raise exception 'FAIL setup incl'; end if;
  if (select total from public.rentals where id = (select id from t_ids where k='ontop')) <> 1050 then raise exception 'FAIL setup on top'; end if;
  if pg_temp.amt(pg_temp.live('rental', (select id from t_ids where k='incl')), 'vat_output') <> 40.48 then raise exception 'FAIL setup posting'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced before'; end if;
end $$;
create temp table t_before as select pg_temp.others() as fp,
  (select string_agg(concat_ws('|', id, status, start_at, end_at, returned_at, daily_rate, days, extras, discount, customer_id, vehicle_id, price_includes_vat), ',' order by id) from public.rentals) as rentals;

-- 2. nobody but the super admin (or the SQL Editor) may run it
do $$ declare e text; begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform private.rentals_remove_vat(); raise exception 'FAIL % ran it', e;
    exception when insufficient_privilege then null; end;
    reset role;
  end loop;
end $$;

-- 3. run it as the SQL Editor does
select pg_temp.as_user(null); reset role;
create temp table t_out as select * from private.rentals_remove_vat();
do $$ declare r public.rentals; o record; begin
  -- a) total unchanged, VAT 0, the whole 850 is rental income, nothing owed
  select * into r from public.rentals where id = (select id from t_ids where k='incl');
  if (r.vat_rate, r.vat, r.subtotal, r.total, r.price_includes_vat) is distinct from (0::numeric, 0::numeric, 850::numeric, 850::numeric, true) then raise exception 'FAIL incl %', row(r.vat_rate, r.vat, r.subtotal, r.total); end if;
  if pg_temp.amt(pg_temp.live('rental', r.id), 'vat_output') <> 0 or pg_temp.amt(pg_temp.live('rental', r.id), 'inc_rental') <> 850
     or pg_temp.amt(pg_temp.live('rental', r.id), 'ar') <> 850 then raise exception 'FAIL incl posting'; end if;
  select * into o from t_out where ref = r.ref;
  if o.balance_on_agreement <> 0 or o.total_change <> 0 or o.rental_payments <> 850 then raise exception 'FAIL incl report %', o; end if;
  -- b) the 50 added on top is taken off: 1000, which is what the customer paid
  select * into r from public.rentals where id = (select id from t_ids where k='ontop');
  if (r.vat_rate, r.vat, r.subtotal, r.total, r.price_includes_vat) is distinct from (0::numeric, 0::numeric, 1000::numeric, 1000::numeric, false) then raise exception 'FAIL on top %', row(r.vat_rate, r.vat, r.subtotal, r.total); end if;
  if pg_temp.amt(pg_temp.live('rental', r.id), 'ar') <> 1000 or pg_temp.amt(pg_temp.live('rental', r.id), 'vat_output') <> 0 then raise exception 'FAIL on top posting'; end if;
  select * into o from t_out where ref = r.ref;
  if o.balance_on_agreement <> 0 or o.total_change <> -50 then raise exception 'FAIL on top report %', o; end if;
  -- c) active: 900, VAT 0, no posting yet
  select * into r from public.rentals where id = (select id from t_ids where k='active');
  if (r.vat_rate, r.vat, r.total) is distinct from (0::numeric, 0::numeric, 900::numeric) or pg_temp.live('rental', r.id) is not null then raise exception 'FAIL active'; end if;
  -- d) cancelled: VAT 0 too, still cancelled
  select * into r from public.rentals where id = (select id from t_ids where k='cancelled');
  if r.vat_rate <> 0 or r.vat <> 0 or r.status <> 'cancelled' then raise exception 'FAIL cancelled'; end if;
  -- no agreement anywhere keeps VAT
  if exists (select 1 from public.rentals where vat_rate <> 0 or vat <> 0) then raise exception 'FAIL some agreement keeps VAT'; end if;
  -- the old postings were reversed, not changed, and the books balance
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after'; end if;
  if exists (select 1 from chk where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg(check_name || ' ' || reference || ': ' || detail, '; ') from chk where result = 'PROBLEM'); end if;
  -- the agreement history says what changed
  if not exists (select 1 from public.rental_events e where e.rental_id = (select id from t_ids where k='ontop') and e.details like '%vat_rate: 5.00 → 0%') then raise exception 'FAIL no history'; end if;
end $$;
-- payments, manual entries, expenses, invoices and the agreements' dates, days, rates and parties are untouched
do $$ begin
  if (select fp from t_before) <> pg_temp.others() then raise exception 'FAIL something other than rental postings changed'; end if;
  if (select rentals from t_before) <> (select string_agg(concat_ws('|', id, status, start_at, end_at, returned_at, daily_rate, days, extras, discount, customer_id, vehicle_id, price_includes_vat), ',' order by id) from public.rentals)
    then raise exception 'FAIL agreement details changed'; end if;
end $$;

-- 4. a second run changes nothing
do $$ begin
  if exists (select 1 from private.rentals_remove_vat()) then raise exception 'FAIL second run found work'; end if;
end $$;

-- 5. the VAT check no longer asks about agreements without VAT; it does again if a rental VAT % is set
do $$ begin
  if exists (select 1 from private.vat_check_rows() where source = 'rental' and issue is not null) then raise exception 'FAIL VAT check flags rentals'; end if;
  update public.settings set rental_vat_rate = 5;
  if not exists (select 1 from private.vat_check_rows() where source = 'rental' and issue = 'no_vat') then raise exception 'FAIL VAT check silent with rental VAT 5'; end if;
  update public.settings set rental_vat_rate = 0;
end $$;

-- 6. new agreements: VAT 0 unless given; the return of the active one stays VAT 0
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid := (select id from t_ids where k='active'); r public.rentals; v uuid; begin
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate)
    values ((select id from t_ids where k='cust'), v, now() + interval '40 days', now() + interval '42 days', 150) returning * into r;
  if r.vat_rate <> 0 or r.vat <> 0 or r.total <> 300 then raise exception 'FAIL new agreement %', row(r.vat_rate, r.vat, r.total); end if;
  update public.rentals set status = 'returned', odometer_in = 3100, fuel_in = 'full', returned_at = start_at + interval '3 days' where id = rid returning * into r;
  if r.vat <> 0 or r.total <> 900 then raise exception 'FAIL return after %', row(r.vat, r.total); end if;
end $$;
reset role;
do $$ begin if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced at the end'; end if; end $$;

-- 7. a closed month is skipped and listed, not forced
select pg_temp.as_user(null); reset role;
do $$ declare rid uuid := (select id from t_ids where k='incl'); m date; o record; begin
  -- put VAT back on one returned agreement the way v3.2 would, then close its month
  perform set_config('anamira.vat_fix', rid::text, true);
  update public.rentals set vat_rate = 5 where id = rid;
  perform set_config('anamira.vat_fix', '', true);
  m := date_trunc('month', private.dxb_date((select returned_at from public.rentals where id = rid)))::date;
  insert into public.fiscal_periods (month, status) values (m, 'closed') on conflict (month) do update set status = 'closed';
  select * into o from private.rentals_remove_vat() x where x.ref = (select ref from public.rentals where id = rid);
  if o.result not like 'SKIPPED%' then raise exception 'FAIL closed month not skipped: %', o.result; end if;
  if (select vat from public.rentals where id = rid) = 0 then raise exception 'FAIL closed month changed'; end if;
  update public.fiscal_periods set status = 'open' where month = m;
  perform private.rentals_remove_vat();
  if (select vat from public.rentals where id = rid) <> 0 then raise exception 'FAIL reopened month not done'; end if;
end $$;
do $$ begin if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after closed month'; end if; end $$;
select 'v3.17 rentals no VAT: all checks passed' as result;
