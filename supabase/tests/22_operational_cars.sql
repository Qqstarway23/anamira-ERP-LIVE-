-- v3.21: operational cars (company cars that are not rented out) on expenses. Run from the supabase/ folder after 01..21.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create temp table t_ids (k text primary key, id uuid);
grant all on t_ids to authenticated;
create or replace function pg_temp.live(t text, i uuid) returns uuid language sql as $$
  select id from public.journals where source_type = t and source_id = i::text and status = 'posted' and reversal_of is null $$;
create or replace function pg_temp.map(k text) returns uuid language sql security definer as $$ select private.gl_acct(k) $$;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
-- a fingerprint of the books, the fleet and the rentals
create or replace function pg_temp.books() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.entry_date, j.status, j.total, j.description, j.source_type, j.source_id, j.reversal_of, j.reversed_by), ',' order by j.ref) from public.journals j), '')
          || coalesce((select string_agg(concat_ws('|', l.id, l.journal_id, l.line_no, l.account_id, l.debit, l.credit, l.supplier_id, l.vehicle_id, l.tax_base), ',' order by l.id) from public.journal_lines l), '')
          || coalesce((select string_agg(concat_ws('|', e.id, e.spent_on, e.category, e.amount, e.vat, e.method, e.vehicle_id, e.account_id, e.cash_account_id, e.car_text), ',' order by e.id) from public.expenses e), '')
          || coalesce((select string_agg(concat_ws('|', v.id, v.status, v.plate_number), ',' order by v.id) from public.vehicles v), '')
          || coalesce((select string_agg(concat_ws('|', r.id, r.status, r.total), ',' order by r.id) from public.rentals r), '')) $$;
grant execute on function pg_temp.live(text, uuid), pg_temp.map(text), pg_temp.tb(), pg_temp.books() to authenticated;

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a2','admin2@x.test') on conflict do nothing;
update public.profiles set role='admin', active=true where email='admin2@x.test';

-- 0. test 18 re-ran the v3.16 posting function: put back v3.20's, then check that running v3.21 (twice) and
--    re-posting every expense changes nothing already in the books, the fleet or the rentals
\i migrations/20261214000001_expenses_journal_edit.sql
create temp table t_before as select pg_temp.books() as fp, (select count(*) from public.journals) as n,
  (select last_value from public.journal_ref_seq) as seq, (select count(*) from public.vehicles) as cars;
\i migrations/20261215000004_operational_cars.sql
\i migrations/20261215000004_operational_cars.sql
do $$ declare r record; begin
  for r in select id from public.expenses loop perform private.gl_post_expense(r.id); end loop;
  if pg_temp.books() <> (select fp from t_before) then raise exception 'FAIL existing books, fleet or rentals changed'; end if;
  if (select count(*) from public.journals) <> (select n from t_before) then raise exception 'FAIL entries added by re-posting'; end if;
  if (select last_value from public.journal_ref_seq) <> (select seq from t_before) then raise exception 'FAIL journal numbers moved'; end if;
  if (select count(*) from public.vehicles) <> (select cars from t_before) then raise exception 'FAIL fleet changed'; end if;
  if (select count(*) from public.operational_cars) <> 2 then raise exception 'FAIL seed: % cars', (select count(*) from public.operational_cars); end if;
  if exists (select 1 from public.expenses where operational_car_id is not null) then raise exception 'FAIL old expenses got a car'; end if;
  if not exists (select 1 from pg_trigger where tgname = 'operational_cars_log') then raise exception 'FAIL not in activity log'; end if;
end $$;

-- 1. who may add: the admin only; manager and accountant read and pick; agents and staff see nothing
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ begin
  if (select count(*) from public.operational_cars) <> 2 then raise exception 'FAIL accountant cannot read'; end if;
  begin insert into public.operational_cars (make, model) values ('Toyota', 'Hiace'); raise exception 'FAIL accountant added a car';
  exception when insufficient_privilege then null; end;
  update public.operational_cars set notes = 'x'; if found then raise exception 'FAIL accountant changed a car'; end if;
end $$;
reset role;
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin if exists (select 1 from public.operational_cars) then raise exception 'FAIL agent reads operational cars'; end if; end $$;
reset role;
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare c uuid; begin
  insert into public.operational_cars (make, model, year, plate, color) values (' Toyota ', 'Hiace', 2022, ' dxb a 123 ', 'White') returning id into c;
  insert into t_ids values ('hiace', c);
  if (select make || '/' || plate from public.operational_cars where id = c) <> 'Toyota/DXB A 123' then raise exception 'FAIL trim/upper'; end if;
  begin insert into public.operational_cars (make, model, year, plate) values ('toyota', 'HIACE', 2022, 'DXB A 123'); raise exception 'FAIL duplicate car';
  exception when unique_violation then null; end;
  update public.operational_cars set plate = 'J 55' where make = 'Hyundai' and model = 'Kona';
  if not found then raise exception 'FAIL admin cannot edit'; end if;
end $$;
reset role;

-- 2. an expense for an operational car: same lines as an expense without a car, the description names the car
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare kona uuid; e uuid; e0 uuid; j uuid; j0 uuid; tb0 numeric := pg_temp.tb(); begin
  select id into kona from public.operational_cars where model = 'Kona';
  insert into public.expenses (spent_on, description, amount, vat, method, account_id) values (current_date, 'Petrol', 100, 5, 'cash', pg_temp.map('exp_fuel')) returning id into e0;
  insert into public.expenses (spent_on, description, amount, vat, method, account_id, operational_car_id) values (current_date, 'Petrol', 100, 5, 'cash', pg_temp.map('exp_fuel'), kona) returning id into e;
  insert into t_ids values ('e', e);
  j0 := pg_temp.live('expense', e0); j := pg_temp.live('expense', e);
  if j is null then raise exception 'FAIL not posted'; end if;
  if (select string_agg(concat_ws('|', line_no, account_id, debit, credit, vehicle_id, supplier_id), ',' order by line_no) from public.journal_lines where journal_id = j)
     <> (select string_agg(concat_ws('|', line_no, account_id, debit, credit, vehicle_id, supplier_id), ',' order by line_no) from public.journal_lines where journal_id = j0) then
    raise exception 'FAIL lines differ from an expense without a car'; end if;
  if (select description from public.journals where id = j) <> 'Expense · Hyundai Kona · J 55 · Petrol' then
    raise exception 'FAIL description %', (select description from public.journals where id = j); end if;
  if (select description from public.journals where id = j0) <> 'Expense · Petrol' then raise exception 'FAIL plain description'; end if;
  if pg_temp.tb() <> tb0 then raise exception 'FAIL trial balance off'; end if;
  -- not both a rental car and an operational car
  begin update public.expenses set vehicle_id = (select id from public.vehicles limit 1) where id = e; raise exception 'FAIL both cars';
  exception when raise_exception then if sqlerrm not like 'Pick either%' then raise; end if; end;
  -- moving it to a rental car: clear the operational car in the same save; the entry follows
  update public.expenses set operational_car_id = null, vehicle_id = (select id from public.vehicles limit 1) where id = e;
  if (select count(*) from public.journal_lines where journal_id = pg_temp.live('expense', e) and vehicle_id is not null) <> 3 then raise exception 'FAIL car cost centre after move'; end if;
  update public.expenses set vehicle_id = null, operational_car_id = kona where id = e;
  if exists (select 1 from public.journal_lines where journal_id = pg_temp.live('expense', e) and vehicle_id is not null) then raise exception 'FAIL car left on lines'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books do not balance: %', pg_temp.tb(); end if;
end $$;
reset role;

-- 3. picking an operational car clears a car typed by hand; a car in use cannot be deleted
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare e uuid; begin
  insert into public.expenses (spent_on, description, amount, car_text) values (current_date, 'Wash', 20, 'Borrowed car') returning id into e;
  update public.expenses set operational_car_id = (select id from t_ids where k = 'hiace') where id = e;
  if (select car_text from public.expenses where id = e) <> '' then raise exception 'FAIL typed car kept'; end if;
  begin delete from public.operational_cars where id = (select id from t_ids where k = 'hiace'); raise exception 'FAIL car in use deleted';
  exception when foreign_key_violation then null; end;
  delete from public.expenses where id = e;
  delete from public.operational_cars where id = (select id from t_ids where k = 'hiace');
  if found is false then raise exception 'FAIL unused car not deleted'; end if;
end $$;
reset role;

-- 4. the read-only balance check still finds no problem
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
do $$ begin
  if exists (select 1 from chk where result = 'PROBLEM') then
    raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk where result = 'PROBLEM'); end if;
end $$;
select 'operational cars: all checks passed' as result;
