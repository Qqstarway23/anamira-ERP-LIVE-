-- v3.2 VAT-inclusive prices: rental pricing, document VAT treatment, ledger, VAT return, VAT check and fixes, access.
-- Run after 01..06 (reuses their users and data).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create or replace function pg_temp.live(t text, i uuid) returns uuid language sql as $$
  select id from public.journals where source_type = t and source_id = i::text and status = 'posted' and reversal_of is null $$;
create or replace function pg_temp.line(t text, i uuid, p_code text) returns numeric language sql as $$
  select coalesce(sum(l.credit - l.debit), 0) from public.journal_lines l join public.accounts a on a.id = l.account_id
   where l.journal_id = pg_temp.live(t, i) and a.code = p_code $$;
create or replace function pg_temp.balanced() returns void language plpgsql as $$
begin
  if exists (select 1 from public.journals j join public.journal_lines l on l.journal_id = j.id where j.status in ('posted','reversed')
              group by j.id having sum(l.debit) <> sum(l.credit)) then raise exception 'FAIL unbalanced journal'; end if;
  if exists (select 1 from public.journals where status = 'posted' and reversal_of is null and source_type <> 'manual'
              group by source_type, source_id having count(*) > 1) then raise exception 'FAIL duplicate posting'; end if;
end $$;
grant execute on function pg_temp.live(text, uuid), pg_temp.line(text, uuid, text), pg_temp.balanced() to authenticated;
create temp table v_ids (k text primary key, id uuid);
grant all on v_ids to authenticated;

-- the company quotes VAT-inclusive prices from now on
update public.settings set prices_include_vat = true, vat_rate = 5;
-- v3.17: rentals are non-VAT by default; this test covers the VAT maths, so it charges 5% on rentals while it runs
update public.settings set rental_vat_rate = 5;

-- 1. a new car takes the company setting; the Hyundai Sonata at 170 a day is 161.90 + 8.10 VAT
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare v uuid; c uuid; r public.rentals; g uuid; tc uuid;
begin
  insert into public.vehicles (plate_code, plate_number, make, model, year, daily_rate, weekly_rate, monthly_rate)
  values ('V', '17001', 'Hyundai', 'Sonata', 2025, 170, 1050, 0) returning id into v;
  if not (select price_includes_vat from public.vehicles where id = v) then raise exception 'FAIL new car should default to VAT-inclusive'; end if;
  insert into v_ids values ('sonata', v);
  c := (select id from public.customers where not blacklisted order by created_at limit 1);
  insert into v_ids values ('cust', c);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate)
  values (c, v, '2027-01-01 10:00+04', '2027-01-02 10:00+04', 170) returning * into r;
  if not r.price_includes_vat or r.subtotal <> 161.90 or r.vat <> 8.10 or r.total <> 170 then
    raise exception 'FAIL Sonata 1 day: % % % %', r.price_includes_vat, r.subtotal, r.vat, r.total; end if;
  insert into v_ids values ('r1', r.id);
  -- three days, extras and a discount are on the same VAT-inclusive basis
  update public.rentals set end_at = '2027-01-04 10:00+04', extras = 30, discount = 20 where id = r.id returning * into r;
  if r.total <> 520 or r.vat <> 24.76 or r.subtotal <> 495.24 then raise exception 'FAIL 3 days incl: % % %', r.subtotal, r.vat, r.total; end if;
  -- switching the agreement to VAT on top recalculates and is written to the agreement history
  update public.rentals set price_includes_vat = false where id = r.id returning * into r;
  if r.subtotal <> 520 or r.vat <> 26 or r.total <> 546 then raise exception 'FAIL switch to exclusive: % % %', r.subtotal, r.vat, r.total; end if;
  if not exists (select 1 from public.rental_events where rental_id = r.id and details like 'VAT basis: price includes VAT → VAT added on top%') then
    raise exception 'FAIL VAT basis change not logged'; end if;
  update public.rentals set price_includes_vat = true where id = r.id;
  -- a tariff card's own basis wins over the car's
  insert into public.tariff_groups (name) values ('VAT test group') returning id into g;
  insert into public.tariff_cards (name, tariff_group_id, daily_rate, price_includes_vat) values ('Ex-VAT card', g, 200, false) returning id into tc;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, tariff_card_id)
  values (c, v, '2027-02-01 10:00+04', '2027-02-02 10:00+04', 200, tc) returning * into r;
  if r.price_includes_vat or r.total <> 210 then raise exception 'FAIL tariff card basis: % %', r.price_includes_vat, r.total; end if;
  -- the form can say so explicitly
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, price_includes_vat)
  values (c, v, '2027-03-01 10:00+04', '2027-03-02 10:00+04', 100, false) returning * into r;
  if r.price_includes_vat or r.total <> 105 then raise exception 'FAIL explicit exclusive'; end if;
  -- 0% VAT on a VAT-inclusive price: nothing to take out
  update public.rentals set vat_rate = 0, price_includes_vat = true where id = r.id returning * into r;
  if r.vat <> 0 or r.subtotal <> 100 or r.total <> 100 then raise exception 'FAIL zero rate incl'; end if;
  delete from public.rentals where id = r.id;
end $$;
reset role;

-- 2. returning the Sonata posts income before VAT, VAT 8.10 a day and the receivable at the price
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare r public.rentals; rid uuid := (select id from v_ids where k='r1');
begin
  update public.rentals set status = 'active', odometer_out = 100 where id = rid;
  update public.rentals set status = 'returned', returned_at = '2027-01-04 09:00+04', odometer_in = 300, fuel_in = 'full' where id = rid returning * into r;
  if r.total <> 520 then raise exception 'FAIL returned total %', r.total; end if;
  -- a closed agreement is frozen for everyone, VAT basis included
  begin update public.rentals set price_includes_vat = false where id = rid; raise exception 'FAIL closed rental basis changed';
  exception when raise_exception then if sqlerrm not like '%closed%' then raise; end if; end;
end $$;
reset role;
do $$ declare rid uuid := (select id from v_ids where k='r1');
begin
  if pg_temp.line('rental', rid, '1100') <> -520 or pg_temp.line('rental', rid, '2200') <> 24.76 or pg_temp.line('rental', rid, '4100') <> 495.24 then
    raise exception 'FAIL rental posting AR % VAT % income %', pg_temp.line('rental', rid, '1100'), pg_temp.line('rental', rid, '2200'), pg_temp.line('rental', rid, '4100'); end if;
  if (select l.tax_base from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = pg_temp.live('rental', rid) and a.code = '2200') <> 495.24 then
    raise exception 'FAIL rental VAT base'; end if;
  perform pg_temp.balanced();
end $$;

-- 3. invoices, bills and expenses: the database splits the entered amount
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare i public.invoices; b public.bills; e public.expenses; c uuid := (select id from v_ids where k='cust'); s uuid;
begin
  insert into public.invoices (customer_id, kind, description, amount, vat_treatment) values (c, 'damage', 'Bumper', 170, 'inclusive') returning * into i;
  if i.amount <> 161.90 or i.vat <> 8.10 or i.total <> 170 or i.entered_amount <> 170 or i.taxable_amount <> 161.90 or i.vat_rate <> 5 then
    raise exception 'FAIL invoice inclusive % % % %', i.amount, i.vat, i.total, i.taxable_amount; end if;
  if pg_temp.line('invoice', i.id, '2200') <> 8.10 then raise exception 'FAIL invoice VAT posting'; end if;
  insert into v_ids values ('inv_incl', i.id);
  update public.invoices set vat_treatment = 'exclusive' where id = i.id returning * into i;   -- same entered 170, VAT now on top
  if i.amount <> 170 or i.vat <> 8.50 or i.total <> 178.50 then raise exception 'FAIL invoice to exclusive % %', i.amount, i.vat; end if;
  update public.invoices set entered_amount = 200 where id = i.id returning * into i;
  if i.amount <> 200 or i.vat <> 10 then raise exception 'FAIL invoice new entered amount'; end if;
  update public.invoices set vat_treatment = 'none' where id = i.id returning * into i;
  if i.amount <> 200 or i.vat <> 0 or i.taxable_amount <> 0 then raise exception 'FAIL invoice none'; end if;
  if pg_temp.live('invoice', i.id) is null or pg_temp.line('invoice', i.id, '2200') <> 0 then raise exception 'FAIL invoice none posting'; end if;
  -- an old app version that writes amount and VAT directly keeps what it wrote (as manual)
  update public.invoices set vat_treatment = 'exclusive' where id = i.id;
  update public.invoices set amount = 300, vat = 15 where id = i.id returning * into i;
  if i.vat_treatment <> 'manual' or i.amount <> 300 or i.vat <> 15 or i.entered_amount <> 300 then raise exception 'FAIL direct write % % %', i.vat_treatment, i.amount, i.vat; end if;
  -- the treatment is checked
  begin insert into public.invoices (customer_id, amount, vat_treatment) values (c, 10, 'half'); raise exception 'FAIL bad treatment';
  exception when check_violation then null; end;
  -- bills and expenses
  s := (select id from public.suppliers order by created_at limit 1);
  insert into public.bills (supplier_id, category, amount, vat_treatment) values (s, 'maintenance', 1050, 'inclusive') returning * into b;
  if b.amount <> 1000 or b.vat <> 50 then raise exception 'FAIL bill inclusive % %', b.amount, b.vat; end if;
  if pg_temp.line('bill', b.id, '1200') <> -50 then raise exception 'FAIL bill input VAT'; end if;
  insert into public.expenses (category, amount, vat_treatment) values ('fuel', 105, 'inclusive') returning * into e;
  if e.amount <> 100 or e.vat <> 5 then raise exception 'FAIL expense inclusive'; end if;
  insert into public.expenses (category, amount, vat_treatment) values ('salary', 5000, 'none') returning * into e;
  if e.vat <> 0 then raise exception 'FAIL expense none'; end if;
  -- legacy writers (amount + VAT, no treatment) work as before
  insert into public.expenses (category, amount, vat) values ('office', 100, 5) returning * into e;
  if e.vat_treatment <> 'manual' or e.amount <> 100 or e.vat <> 5 then raise exception 'FAIL legacy expense'; end if;
  perform pg_temp.balanced();
end $$;
reset role;

-- 4. fines invoices: VAT only on the admin fee, and the VAT return base is the fee only
do $$ declare i public.invoices; jb numeric;
begin
  for i in select * from public.invoices where kind = 'fines' and status = 'open' and vat > 0 loop
    if i.vat_treatment <> 'manual' or i.taxable_amount >= i.amount then raise exception 'FAIL fines invoice % taxable %', i.ref, i.taxable_amount; end if;
    if abs(i.vat - round(i.taxable_amount * i.vat_rate / 100, 2)) > 0.01 then raise exception 'FAIL fines VAT not on the fee %', i.ref; end if;
    select l.tax_base into jb from public.journal_lines l join public.accounts a on a.id = l.account_id
     where l.journal_id = pg_temp.live('invoice', i.id) and a.code = '2200';
    if jb <> i.taxable_amount then raise exception 'FAIL fines invoice % VAT base % <> %', i.ref, jb, i.taxable_amount; end if;
  end loop;
end $$;

-- 5. VAT check: who may see it, and what it finds
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin perform * from public.vat_check(); raise exception 'FAIL agent VAT check'; exception when raise_exception then if sqlerrm not like 'Only an admin%' then raise; end if; end;
  begin perform public.vat_fix('rental', (select id from v_ids where k='r1')); raise exception 'FAIL agent VAT fix'; exception when raise_exception then if sqlerrm not like 'Only an admin%' then raise; end if; end;
  begin perform private.vat_apply('rental', (select id from v_ids where k='r1')); raise exception 'FAIL agent private'; exception when insufficient_privilege then null; end;
  begin perform private.vat_check_rows(); raise exception 'FAIL agent private rows'; exception when insufficient_privilege then null; end;
end $$;
reset role;
set role anon;
do $$ begin
  begin perform * from public.vat_check(); raise exception 'FAIL anon VAT check'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.as_user('manager2@x.test'); set role authenticated;
do $$ begin
  if not exists (select 1 from public.vat_check()) then raise exception 'FAIL manager sees the VAT check'; end if;
  begin perform public.vat_fix('rental', (select id from v_ids where k='r1')); raise exception 'FAIL manager VAT fix'; exception when raise_exception then if sqlerrm not like 'Only an admin%' then raise; end if; end;
end $$;
reset role;

-- the mistakes the check is for: 5% added on top of a VAT-inclusive car price (closed and open agreements),
-- VAT taken out of an amount that still includes it, and an agreement with no VAT
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare v uuid := (select id from v_ids where k='sonata'); c uuid := (select id from v_ids where k='cust'); r public.rentals; i public.invoices;
begin
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, price_includes_vat)
  values (c, v, '2027-04-01 10:00+04', '2027-04-03 10:00+04', 170, false) returning * into r;          -- 340 + 17 = 357
  insert into v_ids values ('ontop_open', r.id);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, price_includes_vat)
  values (c, v, '2027-05-01 10:00+04', '2027-05-02 10:00+04', 150, true) returning * into r;            -- weekly rate 1050/7 = 150
  update public.rentals set price_includes_vat = false where id = r.id;
  update public.rentals set status = 'active', odometer_out = 500 where id = r.id;
  update public.rentals set status = 'returned', returned_at = '2027-05-02 09:00+04', odometer_in = 600, fuel_in = 'full' where id = r.id returning * into r;
  if r.total <> 157.50 then raise exception 'FAIL setup closed on top %', r.total; end if;
  insert into v_ids values ('ontop_closed', r.id);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values (c, v, '2027-06-01 10:00+04', '2027-06-02 10:00+04', 210, 0) returning * into r;
  insert into v_ids values ('novat', r.id);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, price_includes_vat)
  values (c, v, '2027-07-01 10:00+04', '2027-07-02 10:00+04', 180, false) returning * into r;          -- negotiated price, not the list price
  insert into v_ids values ('ex_fine', r.id);
  insert into public.invoices (customer_id, kind, description, amount, vat) values (c, 'fuel', 'Fuel', 170, 8.10) returning * into i;
  insert into v_ids values ('twice', i.id);
end $$;
reset role;
do $$ declare x record;
begin
  select * into x from private.vat_check_rows() where id = (select id from v_ids where k='ontop_open');
  if x.issue <> 'vat_on_top_of_inclusive' or x.severity <> 'error' or x.new_total <> 340 or x.new_vat <> 16.19 then raise exception 'FAIL check open on top %', row_to_json(x); end if;
  select * into x from private.vat_check_rows() where id = (select id from v_ids where k='ontop_closed');
  if x.issue <> 'vat_on_top_of_inclusive' or x.new_total <> 150 then raise exception 'FAIL check closed on top %', row_to_json(x); end if;
  select * into x from private.vat_check_rows() where id = (select id from v_ids where k='novat');
  if x.issue <> 'no_vat' or x.severity <> 'check' or x.treatment <> 'none' or x.new_total <> 210 or x.new_vat <> 10 then raise exception 'FAIL check no VAT %', row_to_json(x); end if;
  select * into x from private.vat_check_rows() where id = (select id from v_ids where k='ex_fine');
  if x.issue is not null or x.treatment <> 'exclusive' then raise exception 'FAIL negotiated exclusive flagged %', row_to_json(x); end if;
  select * into x from private.vat_check_rows() where id = (select id from v_ids where k='r1');
  if x.issue is not null or x.treatment <> 'inclusive' then raise exception 'FAIL correct inclusive flagged %', row_to_json(x); end if;
  select * into x from private.vat_check_rows() where id = (select id from v_ids where k='twice');
  if x.issue <> 'vat_counted_twice' or x.new_total <> 170 or x.new_net <> 161.90 then raise exception 'FAIL check twice %', row_to_json(x); end if;
  if exists (select 1 from private.vat_check_rows() where issue = 'vat_mismatch') then raise exception 'FAIL mismatch found'; end if;
  if exists (select 1 from private.vat_check_rows() c join public.rentals r on r.id = c.id where r.status = 'cancelled') then raise exception 'FAIL cancelled listed'; end if;
end $$;

-- 6. fixing: the accountant corrects, the ledger follows, and a second run changes nothing
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare r public.rentals; i public.invoices; ok boolean; n int;
begin
  ok := public.vat_fix('rental', (select id from v_ids where k='ontop_open'));
  select * into r from public.rentals where id = (select id from v_ids where k='ontop_open');
  if not ok or not r.price_includes_vat or r.total <> 340 or r.vat <> 16.19 or r.subtotal <> 323.81 then raise exception 'FAIL fix open % % %', r.subtotal, r.vat, r.total; end if;
  ok := public.vat_fix('rental', (select id from v_ids where k='ontop_closed'));
  select * into r from public.rentals where id = (select id from v_ids where k='ontop_closed');
  if not ok or r.status <> 'returned' or r.total <> 150 or r.vat <> 7.14 then raise exception 'FAIL fix closed % %', r.vat, r.total; end if;
  if pg_temp.line('rental', r.id, '2200') <> 7.14 or pg_temp.line('rental', r.id, '1100') <> -150 then raise exception 'FAIL closed fix not re-posted'; end if;
  if (select count(*) from public.journals where source_type = 'rental' and source_id = r.id::text) <> 3 then raise exception 'FAIL closed fix: expected original, reversal, new entry'; end if;
  if not exists (select 1 from public.rental_events where rental_id = r.id and details like '%VAT correction%') then raise exception 'FAIL fix not logged'; end if;
  ok := public.vat_fix('rental', (select id from v_ids where k='novat'));
  select * into r from public.rentals where id = (select id from v_ids where k='novat');
  if not ok or r.vat_rate <> 5 or r.total <> 210 or r.vat <> 10 then raise exception 'FAIL fix no VAT % % %', r.vat_rate, r.vat, r.total; end if;
  ok := public.vat_fix('invoice', (select id from v_ids where k='twice'));
  select * into i from public.invoices where id = (select id from v_ids where k='twice');
  if not ok or i.vat_treatment <> 'inclusive' or i.amount <> 161.90 or i.vat <> 8.10 or i.total <> 170 then raise exception 'FAIL fix twice % %', i.amount, i.vat; end if;
  -- nothing left to fix for these, and a second run is harmless
  if public.vat_fix('rental', (select id from v_ids where k='ontop_closed')) or public.vat_fix('invoice', (select id from v_ids where k='twice'))
     or public.vat_fix('rental', (select id from v_ids where k='ex_fine')) then raise exception 'FAIL second fix did something'; end if;
  select count(*) into n from public.journals; perform public.vat_fix('rental', (select id from v_ids where k='ontop_closed'));
  if (select count(*) from public.journals) <> n then raise exception 'FAIL second fix posted'; end if;
  begin perform public.vat_fix('rental', gen_random_uuid()); raise exception 'FAIL unknown doc'; exception when raise_exception then if sqlerrm not like '%not found%' then raise; end if; end;
  begin perform public.vat_fix('journal', (select id from v_ids where k='twice')); raise exception 'FAIL unknown type'; exception when raise_exception then if sqlerrm not like '%not found%' then raise; end if; end;
  perform pg_temp.balanced();
end $$;
reset role;

-- 7. the VAT correction door is only for the VAT basis: nothing else of a closed agreement can change through it
do $$ declare rid uuid := (select id from v_ids where k='ontop_closed');
begin
  perform set_config('anamira.vat_fix', rid::text, true);
  begin update public.rentals set daily_rate = 1 where id = rid; raise exception 'FAIL fix door changed the rate';
  exception when raise_exception then if sqlerrm not like 'A VAT correction can only%' then raise; end if; end;
  perform set_config('anamira.vat_fix', '', true);
end $$;

-- 8. a fix in a closed month is refused with the period message, and nothing changes
do $$ declare rid uuid; m date; t numeric;
begin
  select r.id, date_trunc('month', r.returned_at at time zone 'Asia/Dubai')::date into rid, m
    from public.rentals r where r.status = 'returned' and r.id <> (select id from v_ids where k='ontop_closed') order by r.returned_at limit 1;
  perform set_config('anamira.vat_fix', rid::text, true);
  insert into public.fiscal_periods (month, status) values (m, 'closed') on conflict (month) do update set status = 'closed';
  t := (select total from public.rentals where id = rid);
  begin update public.rentals set price_includes_vat = not price_includes_vat where id = rid; raise exception 'FAIL closed-month fix posted';
  exception when raise_exception then if sqlerrm not like '%period%closed%' then raise; end if; end;
  if (select total from public.rentals where id = rid) <> t then raise exception 'FAIL closed-month fix changed the total'; end if;
  perform set_config('anamira.vat_fix', '', true);
  update public.fiscal_periods set status = 'open' where month = m;
end $$;

-- 9. the VAT return now uses the right bases and still agrees with the VAT accounts
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare vr jsonb; outv numeric; inv numeric; base numeric;
begin
  vr := public.vat_return('2000-01-01', '2100-12-31');
  select coalesce(sum(case when a.code = '2200' then l.credit - l.debit end), 0), coalesce(sum(case when a.code = '1200' then l.debit - l.credit end), 0),
         coalesce(sum(case when a.code = '2200' then l.tax_base end), 0)
    into outv, inv, base from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.status in ('posted','reversed');
  if (vr->>'box1_vat')::numeric <> outv or (vr->>'box9_vat')::numeric <> inv or (vr->>'box1_base')::numeric <> base then raise exception 'FAIL VAT return %', vr; end if;
end $$;
reset role;
update public.settings set rental_vat_rate = 0;
\echo 07_vat_inclusive ok
