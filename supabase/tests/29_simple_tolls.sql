-- v3.35: Salik / Darb on an agreement with only Kind, Location and Total, for every user (public.add_toll, edit_toll,
-- delete_fines). Checks: a team member adds, edits and deletes; the total is exactly what the customer pays (no fee,
-- no VAT, price changes leave it alone); an invoiced row's invoice follows an edit (allocations above a lower total
-- are reduced, the payment stays); other fines stay super admin only; books stay balanced.
-- Run from the supabase/ folder after 01..28.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
grant execute on function pg_temp.tb() to authenticated;
create temp table t29 (k text primary key, v text);
grant all on t29 to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk29 as :check;
grant select on chk29 to authenticated;

begin;
update public.profiles set is_super_admin = (email = 'admin@x.test');
select pg_temp.as_user('admin@x.test'); set role authenticated;
update public.settings set vat_rate = 5, salik_fee = 1, salik_rate = 5, darb_rate = null, fines_invoice_from = '2000-01-01', invoice_fines_on_close = true;
insert into public.vehicles (id, plate_code, plate_number, make, model, price_includes_vat) values
  ('b0000000-0000-4000-8000-0000000029a1', 'ST', '72901', 'Nissan', 'Sentra', true);
insert into public.customers (id, full_name, phone) values ('c0000000-0000-4000-8000-0000000029a1', 'Simple Tolls', '0501116029');
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values
  ('d0000000-0000-4000-8000-0000000029a1', 'ST-R1', 'c0000000-0000-4000-8000-0000000029a1', 'b0000000-0000-4000-8000-0000000029a1', now() - interval '3 days', now() + interval '2 days', 100, 0),
  ('d0000000-0000-4000-8000-0000000029a2', 'ST-R2', 'c0000000-0000-4000-8000-0000000029a1', 'b0000000-0000-4000-8000-0000000029a1', now() + interval '10 days', now() + interval '12 days', 100, 0);
update public.rentals set status = 'active' where ref = 'ST-R1';
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount, rental_id, status)
values ('traffic', 'ST-T1', 'ST', '72901', now() - interval '1 day', 500, 'd0000000-0000-4000-8000-0000000029a1', 'charged');
reset role;

-- 1. a team member with no special access adds two Salik and one Darb; anon cannot
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ declare a uuid; b uuid; c uuid; f public.fines; begin
  a := public.add_toll('d0000000-0000-4000-8000-0000000029a1', 'salik', 'Al Garhoud', 12);
  b := public.add_toll('d0000000-0000-4000-8000-0000000029a1', 'salik', 'Al Maktoum', 8);
  c := public.add_toll('d0000000-0000-4000-8000-0000000029a1', 'darb', 'Sheikh Zayed bridge', 6.5);
  insert into t29 values ('a', a), ('b', b), ('c', c);
  select * into f from public.fines where id = a;
  if f.status <> 'charged' or f.amount <> 12 or f.admin_fee <> 0 or f.fee_vat is not null or not f.fee_typed or f.location <> 'Al Garhoud'
     or f.vehicle_id <> 'b0000000-0000-4000-8000-0000000029a1' or f.customer_id <> 'c0000000-0000-4000-8000-0000000029a1' then raise exception 'FAIL added row %', row_to_json(f); end if;
  -- the guards
  begin perform public.add_toll('d0000000-0000-4000-8000-0000000029a2', 'salik', '', 5); raise exception 'FAIL booked agreement';
  exception when raise_exception then if sqlerrm not like '%car is out%' then raise; end if; end;
  begin perform public.add_toll('d0000000-0000-4000-8000-0000000029a1', 'traffic', '', 5); raise exception 'FAIL kind';
  exception when raise_exception then if sqlerrm not like '%Salik or Darb%' then raise; end if; end;
  begin perform public.add_toll('d0000000-0000-4000-8000-0000000029a1', 'salik', '', 0); raise exception 'FAIL zero';
  exception when raise_exception then if sqlerrm not like '%Enter the total%' then raise; end if; end;
  -- other fines stay with the super admin
  begin perform public.edit_toll((select id from public.fines where reference = 'ST-T1'), 'salik', '', 5); raise exception 'FAIL edit traffic';
  exception when raise_exception then if sqlerrm not like '%Only Salik and Darb rows%' then raise; end if; end;
  begin perform public.delete_fines(array[(select id from public.fines where reference = 'ST-T1')], 'nope'); raise exception 'FAIL delete traffic';
  exception when raise_exception then if sqlerrm not like '%Only Salik and Darb rows%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.add_toll('d0000000-0000-4000-8000-0000000029a1', 'salik', '', 5); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 2. a company price change leaves them alone; the team member edits one (not invoiced yet)
update public.settings set salik_rate = 9;
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ declare f public.fines; begin
  if (select sum(amount + admin_fee) from public.fines where rental_id = 'd0000000-0000-4000-8000-0000000029a1' and kind in ('salik','darb')) <> 26.5 then raise exception 'FAIL repriced'; end if;
  perform public.edit_toll((select v::uuid from t29 where k = 'b'), 'darb', 'Al Maqta', 10);
  select * into f from public.fines where id = (select v::uuid from t29 where k = 'b');
  if f.kind <> 'darb' or f.location <> 'Al Maqta' or f.amount <> 10 or f.admin_fee <> 0 then raise exception 'FAIL edit %', row_to_json(f); end if;
  if not exists (select 1 from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000029a1' and details like '%edited by%Al Maqta 10.00%') then raise exception 'FAIL history'; end if;
end $$;
reset role;

-- 3. the three are invoiced (12 + 10 + 6.5 = 28.50, no VAT) and paid; an edit to a lower total brings the invoice down,
--    the allocation follows and the payment stays (the difference is credit)
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare res jsonb; begin
  res := public.take_fines_payment('d0000000-0000-4000-8000-0000000029a1', array(select id from public.fines where rental_id = 'd0000000-0000-4000-8000-0000000029a1' and kind in ('salik','darb')), 0, false, '', 'cash');
  insert into t29 values ('inv', (select id::text from public.invoices where ref = res->'invoices'->>0)), ('pay', (select id::text from public.payments where ref = res->>'payment'));
  if (select amount + vat from public.invoices where id = (select v::uuid from t29 where k = 'inv')) <> 28.5 then raise exception 'FAIL invoice total %', res; end if;
end $$;
reset role;
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ declare i public.invoices; begin
  perform public.edit_toll((select v::uuid from t29 where k = 'a'), 'salik', 'Al Garhoud', 4);
  select * into i from public.invoices where id = (select v::uuid from t29 where k = 'inv');
  if i.amount + i.vat <> 20.5 or i.status <> 'open' then raise exception 'FAIL invoice after edit %', row_to_json(i); end if;
  if (select sum(amount) from public.allocations where invoice_id = i.id) <> 20.5 then raise exception 'FAIL allocation not reduced'; end if;
  if (select amount from public.payments where id = (select v::uuid from t29 where k = 'pay')) <> 28.5 then raise exception 'FAIL payment changed'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  -- and up again: the invoice grows, nothing is allocated above the payment
  perform public.edit_toll((select v::uuid from t29 where k = 'a'), 'salik', 'Al Garhoud', 14);
  select * into i from public.invoices where id = (select v::uuid from t29 where k = 'inv');
  if i.amount + i.vat <> 30.5 then raise exception 'FAIL invoice after raise %', row_to_json(i); end if;
  -- 4. the team member deletes one: the invoice comes down by it
  perform public.delete_fines(array[(select v::uuid from t29 where k = 'c')], 'Typed by mistake');
  select * into i from public.invoices where id = (select v::uuid from t29 where k = 'inv');
  if i.amount + i.vat <> 24 or exists (select 1 from public.fines where id = (select v::uuid from t29 where k = 'c')) then raise exception 'FAIL delete %', row_to_json(i); end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from chk29 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk29 where result = 'PROBLEM'); end if;
end $$;
rollback;
select 'simple tolls ok';
