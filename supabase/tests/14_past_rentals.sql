-- Past rentals import (20261211000002). Run after 01_behaviour.sql (reuses its users).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;

begin;
insert into public.vehicles (plate_code, plate_number, make, model) values ('CC', '81234', 'Ford', 'Mustang');
insert into public.customers (full_name, phone) values ('Known Person', '+971 50 111 2233');
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount, status) values
  ('traffic', 'PR-1', 'CC', '81234', '2026-11-03T16:46:00+04:00', 400, 'new'),    -- in the past rental of a new customer
  ('salik',   'PR-2', 'CC', '81234', '2026-11-10T09:00:00+04:00', 4, 'new'),      -- in the rental of the known customer
  ('traffic', 'PR-3', 'CC', '81234', '2026-12-20T09:00:00+04:00', 200, 'new');    -- no rental at all
select private.match_fines_core();
do $$ begin
  if (select count(*) from public.fines where reference like 'PR-%' and status = 'company') <> 3 then raise exception 'FAIL setup: fines go to the company'; end if;
end $$;

-- agents cannot import, and cannot write the table directly
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin perform public.import_past_rentals('[]'); raise exception 'FAIL agent import'; exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if; end;
  begin insert into public.past_rentals (customer_id, vehicle_id, from_at, to_at)
        select (select id from public.customers limit 1), (select id from public.vehicles limit 1), now(), now();
        raise exception 'FAIL direct insert';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare r jsonb; begin
  r := public.import_past_rentals('[
    {"ref":"REN-9001","customer_name":"  New   Customer ","plate_code":"Dubai CC","plate_number":"81234","start":"2026-11-01T00:00:00+04:00","end":"2026-11-05T23:59:59+04:00"},
    {"ref":"REN-9002","customer_name":"Someone Else","phone":"0501112233","plate_code":"CC","plate_number":"81234","start":"2026-11-09T00:00:00+04:00","end":"2026-11-11T23:59:59+04:00"},
    {"ref":"REN-9001","customer_name":"New Customer","plate_code":"CC","plate_number":"81234","start":"2026-11-01T00:00:00+04:00","end":"2026-11-05T23:59:59+04:00"},
    {"ref":"REN-9003","customer_name":"No Car","plate_code":"A","plate_number":"999999","start":"2026-11-01","end":"2026-11-02"},
    {"ref":"REN-9004","customer_name":"","plate_number":"81234","start":"2026-11-01","end":"2026-11-02"},
    {"ref":"REN-9005","customer_name":"Backwards","plate_number":"81234","start":"2026-11-08","end":"2026-11-07"},
    {"ref":"REN-9006","customer_name":"Already Rented","plate_code":"G","plate_number":"18703","start":"2000-01-01","end":"2099-01-01"}
  ]');
  if (r->>'received')::int <> 7 or (r->>'in_erp')::int <> 1 or (r->>'inserted')::int <> 2 or (r->>'duplicates')::int <> 1 or (r->>'no_car')::int <> 1
     or (r->>'invalid')::int <> 2 or (r->>'customers_created')::int <> 1 or (r->>'fines_charged')::int <> 2 then
    raise exception 'FAIL counts %', r; end if;
end $$;
reset role;

do $$ declare f public.fines; begin
  select * into f from public.fines where reference = 'PR-1';
  if f.status <> 'charged' or f.rental_id is not null or f.past_rental_id is null
     or f.customer_id is distinct from (select id from public.customers where full_name = 'New Customer') then raise exception 'FAIL PR-1 %', f; end if;
  if f.admin_fee <= 0 then raise exception 'FAIL PR-1 admin fee'; end if;
  select * into f from public.fines where reference = 'PR-2';
  if f.status <> 'charged' or f.customer_id is distinct from (select id from public.customers where full_name = 'Known Person') then
    raise exception 'FAIL PR-2 should go to the customer found by phone'; end if;
  if (select status from public.fines where reference = 'PR-3') <> 'company' then raise exception 'FAIL PR-3'; end if;
  if exists (select 1 from public.rentals r join public.vehicles v on v.id = r.vehicle_id where v.plate_number = '81234') then
    raise exception 'FAIL a past rental must not create a rental'; end if;
  if (select notes from public.customers where full_name = 'New Customer') not like '%REN-9001%' then raise exception 'FAIL new customer note'; end if;
end $$;

-- a fine that arrives later for a past-rental date is charged too
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount, status)
values ('salik', 'PR-4', 'CC', '81234', '2026-11-04T10:00:00+04:00', 4, 'new');
select private.match_fines_core();
do $$ begin
  if (select status from public.fines where reference = 'PR-4') <> 'charged' then raise exception 'FAIL later fine'; end if;
end $$;
rollback;
select 'PAST RENTALS TESTS PASSED';
