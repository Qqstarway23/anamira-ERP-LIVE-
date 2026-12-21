-- v3.37: an admin (not the super admin) can use the super admin tools of Operations and Money: Edit days, Edit
-- payment, Delete payment, Delete customer account preview, Delete invoice preview. A manager still cannot, and the
-- activity log stays the super admin's only. Run from the supabase/ folder after 01..29.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create temp table t30 (k text primary key, id uuid);
grant all on t30 to authenticated;

do $$ begin
  if not exists (select 1 from public.profiles p join auth.users u on u.id = p.id
                  where u.email = 'admin2@x.test' and p.role = 'admin' and p.active and not p.is_super_admin) then
    raise exception 'FAIL setup: admin2 is not a plain active admin';
  end if;
end $$;

-- 1. setup by the second admin: a returned agreement with two payments
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; rid uuid; pid uuid; begin
  insert into public.customers (full_name, phone) values ('Admin Tools Person', '0500000330') returning id into cid;
  insert into t30 values ('cust', cid);
  select id into v from public.vehicles x where status = 'available'
    and not exists (select 1 from public.rentals k where k.vehicle_id = x.id and k.status in ('booked','active'))
    order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v, now() - interval '400 days', now() - interval '397 days' + interval '1 minute', 100, 0, false, 'active', 1000) returning id into rid;
  insert into t30 values ('rental', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', 300) returning id into pid;
  insert into t30 values ('pay', pid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', 300) returning id into pid;
  insert into t30 values ('pay2', pid);
  update public.rentals set status = 'returned', returned_at = end_at, odometer_in = 1100, fuel_in = 'full' where id = rid;
end $$;
reset role;

-- 2. a manager is still refused
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ declare r public.rentals; begin
  select * into r from public.rentals where id = (select id from t30 where k='rental');
  begin perform public.super_edit_rental(r.id, r.start_at, r.end_at, r.returned_at, 2, r.daily_rate, 'manager try'); raise exception 'FAIL manager edits days';
  exception when raise_exception then if sqlerrm not like '%Only an admin%' then raise; end if; end;
  begin perform public.delete_payment((select id from t30 where k='pay2'), 'manager try'); raise exception 'FAIL manager deletes payment';
  exception when raise_exception then if sqlerrm not like '%Only an admin%' then raise; end if; end;
end $$;
reset role;

-- 3. the second admin uses the tools
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare r public.rentals; begin
  select * into r from public.rentals where id = (select id from t30 where k='rental');
  if r.days <> 3 or r.total <> 300 then raise exception 'FAIL setup totals % %', r.days, r.total; end if;
  perform public.super_edit_rental(r.id, r.start_at, r.end_at, r.returned_at, 6, r.daily_rate, 'Customer kept the car longer');
  if (select total from public.rentals where id = r.id) <> 600 then raise exception 'FAIL admin edit days did not re-price'; end if;
  perform public.super_edit_payment((select id from t30 where k='pay'), 'payment', 'card', 250, (select paid_at from public.payments where id = (select id from t30 where k='pay')), null, null, 'Typed the wrong amount');
  if (select sum(amount) from public.payments where rental_id = r.id and status <> 'cancelled') <> 550 then raise exception 'FAIL admin edit payment'; end if;
  perform public.delete_payment((select id from t30 where k='pay2'), 'Entered twice');
  if exists (select 1 from public.payments where id = (select id from t30 where k='pay2') and status <> 'cancelled') then raise exception 'FAIL admin delete payment'; end if;
  perform public.delete_customer_preview((select id from t30 where k='cust'));
  if exists (select 1 from public.activity_log) then raise exception 'FAIL admin reads the activity log'; end if;
end $$;
reset role;
select pg_temp.as_user(null);
\echo 30_admin_super_tools: all passed
