-- v3.1: team members (role "staff") with per-area access, and invites. Run after 05_accounting.sql.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f1','staff@x.test') on conflict do nothing;
update public.profiles set role='staff', active=true, access='{}' where email='staff@x.test';

-- 1. a team member with no areas: reference data only, no writes, nothing financial
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ declare n int; v uuid; c uuid; begin
  if (select count(*) from public.vehicles) = 0 then raise exception 'FAIL staff cannot see cars'; end if;
  if (select count(*) from public.rentals) = 0 then raise exception 'FAIL staff cannot see rentals'; end if;
  if (select count(*) from public.customers) = 0 then raise exception 'FAIL staff cannot see customers'; end if;
  if (select count(*) from public.settings) <> 1 then raise exception 'FAIL staff cannot read settings'; end if;
  if (select count(*) from public.employees) = 0 then raise exception 'FAIL staff cannot see employees (check card list)'; end if;
  if exists (select 1 from public.payments) then raise exception 'FAIL staff (no areas) reads payments'; end if;
  if exists (select 1 from public.invoices) then raise exception 'FAIL staff (no areas) reads invoices'; end if;
  if exists (select 1 from public.fines) then raise exception 'FAIL staff (no areas) reads fines'; end if;
  if exists (select 1 from public.allocations) then raise exception 'FAIL staff (no areas) reads allocations'; end if;
  if exists (select 1 from public.rental_balances where paid <> 0) then raise exception 'FAIL staff (no areas) sees paid amounts'; end if;
  if exists (select 1 from public.maintenance) then raise exception 'FAIL staff (no areas) reads maintenance'; end if;
  if exists (select 1 from public.movements) then raise exception 'FAIL staff (no areas) reads movements'; end if;
  -- never: reports / accounting / setup data
  if exists (select 1 from public.expenses) then raise exception 'FAIL staff reads expenses'; end if;
  if exists (select 1 from public.bills) then raise exception 'FAIL staff reads bills'; end if;
  if exists (select 1 from public.vouchers) then raise exception 'FAIL staff reads vouchers'; end if;
  if exists (select 1 from public.journals) then raise exception 'FAIL staff reads journals'; end if;
  if exists (select 1 from public.journal_lines) then raise exception 'FAIL staff reads journal lines'; end if;
  if exists (select 1 from public.gl_mappings) then raise exception 'FAIL staff reads gl mappings'; end if;
  if exists (select 1 from public.assets) then raise exception 'FAIL staff reads assets'; end if;
  if exists (select 1 from public.fiscal_periods) then raise exception 'FAIL staff reads periods'; end if;
  if exists (select 1 from public.accounts where subtype not in ('cash','bank')) then raise exception 'FAIL staff reads the chart of accounts'; end if;
  if not exists (select 1 from public.accounts where subtype in ('cash','bank')) then raise exception 'FAIL staff cannot pick a cash account'; end if;
  if exists (select 1 from public.activity_log) then raise exception 'FAIL staff reads activity'; end if;
  if (select count(*) from public.profiles) <> 1 then raise exception 'FAIL staff reads other profiles'; end if;
  if exists (select 1 from public.team_invites) then raise exception 'FAIL staff reads invites'; end if;
  begin perform public.gl_balances(null, null, null); raise exception 'FAIL staff ran gl_balances'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.vat_return('2026-01-01', '2026-12-31'); raise exception 'FAIL staff ran vat_return'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- no writes without "edit"
  begin insert into public.customers(full_name) values ('Nope'); raise exception 'FAIL staff (no areas) added a customer'; exception when insufficient_privilege then null; end;
  select id into v from public.vehicles where status = 'available' limit 1;
  select id into c from public.customers where not blacklisted limit 1;
  begin insert into public.rentals(customer_id, vehicle_id, start_at, end_at, daily_rate) values (c, v, '2028-01-01 10:00+04', '2028-01-02 10:00+04', 100);
    raise exception 'FAIL staff (no areas) made a rental'; exception when insufficient_privilege then null; end;
  update public.rentals set notes = 'x' where true; get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL staff (no areas) changed rentals'; end if;
  begin perform public.check_out_in(jsonb_build_object('kind','checkout','context','rental','rental_id',(select id from public.rentals where status='booked' limit 1),'odometer',1,'fuel','full','staff_name','Rashid Driver'));
    raise exception 'FAIL staff (no areas) checked a car out'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- cannot give themselves access
  update public.profiles set access = '{"rentals":"edit"}', role = 'admin' where id = auth.uid(); get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL staff changed their own access'; end if;
end $$;
reset role;

-- 2. the admin gives areas; bad values are refused
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin update public.profiles set access = '{"accounting":"view"}' where email = 'staff@x.test'; raise exception 'FAIL unknown area accepted'; exception when check_violation then null; end;
  begin update public.profiles set access = '{"fines":"edit"}' where email = 'staff@x.test'; raise exception 'FAIL edit on a view-only area accepted'; exception when check_violation then null; end;
  begin update public.profiles set access = '{"rentals":true}' where email = 'staff@x.test'; raise exception 'FAIL non-text level accepted'; exception when check_violation then null; end;
  begin update public.profiles set access = '[]' where email = 'staff@x.test'; raise exception 'FAIL array accepted'; exception when check_violation then null; end;
  update public.profiles set access = '{"rentals":"edit","customers":"edit","checkcard":"edit","payments":"view","maintenance":"view"}' where email = 'staff@x.test';
end $$;
reset role;

-- 3. with areas: work inside them only
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ declare n int; v uuid; c uuid; r uuid; res jsonb; begin
  insert into public.customers(full_name) values ('Team Customer') returning id into c;
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals(customer_id, vehicle_id, start_at, end_at, daily_rate)
    values (c, v, '2028-02-01 10:00+04', '2028-02-03 10:00+04', 100) returning id into r;
  if not exists (select 1 from public.payments) then raise exception 'FAIL staff with payments view sees no payments'; end if;
  begin insert into public.payments(rental_id, kind, method, amount) values (r, 'payment', 'cash', 50);
    raise exception 'FAIL staff with payments view took a payment'; exception when insufficient_privilege then null; end;
  if not exists (select 1 from public.maintenance) then raise exception 'FAIL staff with maintenance view sees nothing'; end if;
  begin insert into public.maintenance(vehicle_id, kind, description, cost) values (v, 'service', 'x', 1);
    raise exception 'FAIL staff with maintenance view added a job'; exception when insufficient_privilege then null; end;
  begin insert into public.fines(vehicle_id, kind, amount, occurred_at) values (v, 'salik', 4, now());
    raise exception 'FAIL staff added a fine'; exception when insufficient_privilege then null; end;
  res := public.check_out_in(jsonb_build_object('kind','checkout','context','rental','rental_id',r,'odometer',100,'fuel','full','staff_name','Rashid Driver'));
  if (select status from public.rentals where id = r) <> 'active' then raise exception 'FAIL staff check-out'; end if;
  if exists (select 1 from public.expenses) or exists (select 1 from public.journals) then raise exception 'FAIL areas opened accounting data'; end if;
  begin delete from public.customers where id = c; get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL staff deleted a customer'; end if;
    exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 4. rentals access alone shows what was paid on each agreement
select pg_temp.as_user('admin@x.test'); set role authenticated;
update public.profiles set access = '{"rentals":"view"}' where email = 'staff@x.test';
reset role;
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ begin
  if not exists (select 1 from public.payments) then raise exception 'FAIL rentals view hides payments'; end if;
  if exists (select 1 from public.payments where rental_id is not null and kind = 'payment' and status <> 'cancelled')
     and not exists (select 1 from public.rental_balances where paid <> 0) then raise exception 'FAIL balances hide payments'; end if;
  begin perform public.replace_vehicle((select id from public.rentals where status='active' limit 1), (select id from public.vehicles where status='available' limit 1), 1, 'full');
    raise exception 'FAIL staff with rentals view replaced a car'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
reset role;

-- 5. other roles are untouched by the restrictive policies
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  if not exists (select 1 from public.maintenance) then raise exception 'FAIL agent lost maintenance'; end if;
  if not exists (select 1 from public.accounts where subtype not in ('cash','bank')) then raise exception 'FAIL agent lost the chart'; end if;
  insert into public.customers(full_name) values ('Agent Still Works');
end $$;
reset role;

-- 6. invites: admin only; applied once the email is confirmed
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin insert into public.team_invites(email, role) values ('x@y.test', 'admin'); raise exception 'FAIL agent invited'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin insert into public.team_invites(email) values ('STAFF@x.test'); raise exception 'FAIL invite for an existing account'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin insert into public.team_invites(email) values ('not an email'); raise exception 'FAIL bad email'; exception when check_violation then null; end;
  begin insert into public.team_invites(email, access) values ('bad@x.test', '{"setup":"edit"}'); raise exception 'FAIL bad access in invite'; exception when check_violation then null; end;
  insert into public.team_invites(email, full_name, role, access) values (lower(' New.Person@X.test '), 'New Person', 'staff', '{"rentals":"edit"}');
  begin update public.team_invites set used_at = now(); raise exception 'FAIL admin forged used_at'; exception when insufficient_privilege then null; end;
end $$;
reset role;
-- sign-up (not confirmed yet): still waiting
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f2', 'new.person@x.test');
do $$ begin
  if (select active from public.profiles where email = 'new.person@x.test') then raise exception 'FAIL unconfirmed invite activated'; end if;
end $$;
update auth.users set email_confirmed_at = now() where email = 'new.person@x.test';
do $$ declare p public.profiles; begin
  select * into p from public.profiles where email = 'new.person@x.test';
  if not p.active or p.role <> 'staff' or p.access <> '{"rentals":"edit"}'::jsonb or p.full_name <> 'New Person' then raise exception 'FAIL invite not applied: %', row_to_json(p); end if;
  if (select used_by from public.team_invites where email = 'new.person@x.test') <> p.id then raise exception 'FAIL invite not marked used'; end if;
end $$;
-- a deactivated person is not re-activated by confirming again
update public.profiles set active = false where email = 'new.person@x.test';
update auth.users set email_confirmed_at = now() + interval '1 minute' where email = 'new.person@x.test';
do $$ begin
  if (select active from public.profiles where email = 'new.person@x.test') then raise exception 'FAIL used invite applied twice'; end if;
end $$;
-- confirmed at sign-up (e.g. "Confirm email" switched off) is applied straight away too
select pg_temp.as_user('admin@x.test'); set role authenticated;
insert into public.team_invites(email, role) values ('quick@x.test', 'agent');
reset role;
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000f3', 'quick@x.test', now());
do $$ begin
  if not (select active and role = 'agent' from public.profiles where email = 'quick@x.test') then raise exception 'FAIL confirmed sign-up invite'; end if;
end $$;
-- an uninvited sign-up stays inactive
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000f4', 'stranger@x.test', now());
do $$ begin
  if (select active from public.profiles where email = 'stranger@x.test') then raise exception 'FAIL stranger activated'; end if;
end $$;

-- 7. the migration can run again
\ir ../migrations/20261130000002_team_access.sql
do $$ begin
  if (select count(*) from pg_policies where policyname = 'payments_staff_read') <> 1 then raise exception 'FAIL rerun duplicated policies'; end if;
  if position('staff_ok(2, ''checkcard'')' in pg_get_functiondef('public.check_out_in(jsonb)'::regprocedure)) = 0 then raise exception 'FAIL check_out_in not patched'; end if;
end $$;
\echo TEAM ACCESS TESTS PASSED
