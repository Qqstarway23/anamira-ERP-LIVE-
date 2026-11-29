-- 2026-11-29: staff name required on check cards; accountant may delete fines and invoices; agent still may not.
-- Run after 03_crs_modules.sql (reuses its users).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;

-- 1. a check card needs the name of an active employee: missing, blank and unknown names are refused
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare cid uuid; rid uuid; v uuid; res jsonb; begin
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.customers(full_name) values ('Staff Test') returning id into cid;
  insert into public.rentals(customer_id, vehicle_id, start_at, end_at, daily_rate)
    values (cid, v, '2027-03-01 10:00+04', '2027-03-02 10:00+04', 100) returning id into rid;
  begin perform public.check_out_in(jsonb_build_object('kind','checkout','context','rental','rental_id',rid,'odometer',5000,'fuel','full'));
    raise exception 'FAIL no staff accepted'; exception when raise_exception then
      if sqlerrm not like 'Pick the staff member%' then raise; end if; end;
  begin perform public.check_out_in(jsonb_build_object('kind','checkout','context','rental','rental_id',rid,'odometer',5000,'fuel','full','staff_name','   '));
    raise exception 'FAIL blank staff accepted'; exception when raise_exception then
      if sqlerrm not like 'Pick the staff member%' then raise; end if; end;
  begin perform public.check_out_in(jsonb_build_object('kind','checkout','context','rental','rental_id',rid,'odometer',5000,'fuel','full','staff_name','Not An Employee'));
    raise exception 'FAIL unknown staff accepted'; exception when raise_exception then
      if sqlerrm not like 'Pick the staff member%' then raise; end if; end;
  if (select status from public.rentals where id = rid) <> 'booked' then raise exception 'FAIL refused check-out still moved the rental'; end if;
  res := public.check_out_in(jsonb_build_object('kind','checkout','context','rental','rental_id',rid,'odometer',5000,'fuel','full','staff_name','  rashid DRIVER '));
  if (select staff_name from public.inspections where id = (res->>'id')::uuid) <> 'Rashid Driver' then raise exception 'FAIL staff name saved as the employee name'; end if;
end $$;
reset role;

-- 2. agent cannot delete fines or invoices (RLS silently filters the delete)
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare n int; begin
  delete from public.fines where reference = 'L1'; get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL agent deleted a fine'; end if;
  delete from public.invoices where true; get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL agent deleted an invoice'; end if;
end $$;
reset role;

-- 3. accountant can delete fines and invoices
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare n int; inv uuid; begin
  insert into public.fines(kind, reference, plate_code, plate_number, occurred_at, amount) values ('salik','DEL-ME','Z','1','2027-02-01 10:00+04',4);
  delete from public.fines where reference = 'DEL-ME'; get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL accountant could not delete a fine'; end if;
  select id into inv from public.invoices order by created_at desc limit 1;
  if inv is null then raise exception 'FAIL no invoice to test with'; end if;
  delete from public.invoices where id = inv; get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL accountant could not delete an invoice'; end if;
end $$;
reset role;
select 'STAFF / ACCOUNTANT TESTS PASSED' as result;
