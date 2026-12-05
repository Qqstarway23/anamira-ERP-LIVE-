-- v3.9: the super admin corrects payments (change, revoke) and the days of an agreement; nobody else can.
-- The books stay balanced, every change is reversed and re-posted, and the agreement history keeps the reason.
-- Run from the supabase/ folder after 01..11.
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
create or replace function pg_temp.dr_code(j uuid) returns text language sql as $$
  select a.code from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and l.debit > 0 limit 1 $$;
create or replace function pg_temp.map(k text) returns uuid language sql security definer as $$ select private.gl_acct(k) $$;
grant execute on function pg_temp.tb(), pg_temp.live(text, uuid), pg_temp.dr_code(uuid), pg_temp.map(text) to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
grant select on chk to authenticated;

-- 1. a returned agreement with a deposit and two payments, and a booked one on another car
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; v2 uuid; rid uuid; bid uuid; pid uuid; begin
  insert into public.customers (full_name, phone) values ('Edit Person', '0500000777') returning id into cid;
  insert into t_ids values ('cust', cid);
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  select id into v2 from public.vehicles where status = 'available' and id <> v order by plate_number limit 1;
  insert into t_ids values ('car', v), ('car2', v2);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status, odometer_out)
    values (cid, v, now() - interval '5 days', now() - interval '1 hour', 200, 5, false, 'active', 1000) returning id into rid;
  insert into t_ids values ('rental', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'deposit', 'cash', 1000);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', 500) returning id into pid;
  insert into t_ids values ('pay', pid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'card', 300) returning id into pid;
  insert into t_ids values ('pay2', pid);
  update public.rentals set status = 'returned', odometer_in = 1300, fuel_in = 'full' where id = rid;
  if (select days from public.rentals where id = rid) <> 5 or (select total from public.rentals where id = rid) <> 1050 then raise exception 'FAIL setup totals'; end if;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status)
    values (cid, v2, now() + interval '10 days', now() + interval '13 days', 100, 5, false, 'booked') returning id into bid;
  insert into t_ids values ('booked', bid);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status)
    values (cid, v2, now() + interval '20 days', now() + interval '22 days', 100, 5, false, 'booked') returning id into bid;
  insert into t_ids values ('booked2', bid);
end $$;
reset role;
do $$ begin if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced before'; end if; end $$;

-- 2. nobody but the super admin: not a second admin, a manager, an accountant, an agent or a team member
do $$ declare e text; pid uuid := (select id from t_ids where k='pay'); rid uuid := (select id from t_ids where k='rental'); begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.super_edit_payment(pid, 'payment', 'cash', 1, now(), '', '', 'typo'); raise exception 'FAIL % edits payment', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    begin perform public.revoke_payment(pid, 'typo'); raise exception 'FAIL % revokes payment', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    begin perform public.cancel_payment(pid, 'typo'); raise exception 'FAIL % cancels payment', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    begin perform public.super_edit_rental(rid, now() - interval '5 days', now(), now(), 1, 1, 'typo'); raise exception 'FAIL % edits days', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    -- nor by writing the tables directly (RLS hides the row from the update / delete, or the column is not granted)
    begin update public.payments set amount = 1 where id = pid;
    exception when insufficient_privilege then null; end;
    begin delete from public.payments where id = pid;
    exception when insufficient_privilege then null; end;
    begin update public.rentals set days_charged = 1 where id = (select id from t_ids where k='booked'); raise exception 'FAIL % sets days_charged', e;
    exception when insufficient_privilege then null; end;
    reset role;
    if (select amount from public.payments where id = pid) <> 500 then raise exception 'FAIL % changed the payment directly', e; end if;
  end loop;
end $$;
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.revoke_payment((select id from t_ids where k='pay'), 'x'); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- taking a payment is unchanged: the agent and the accountant still can
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  insert into public.payments (rental_id, customer_id, kind, method, amount)
    values ((select id from t_ids where k='booked'), (select id from t_ids where k='cust'), 'deposit', 'cash', 50);
end $$;
reset role;

-- 3. the super admin changes a payment: amount, method, date, reference; the entry is reversed and re-posted
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare pid uuid := (select id from t_ids where k='pay'); rid uuid := (select id from t_ids where k='rental'); j1 uuid; j2 uuid; out jsonb; paid0 numeric; begin
  j1 := pg_temp.live('payment', pid);
  if (select account_id from public.journal_lines where journal_id = j1 and debit > 0) <> pg_temp.map('cash_cash') then raise exception 'FAIL setup cash posting %', pg_temp.dr_code(j1); end if;
  paid0 := (select paid from public.rental_balances where rental_id = rid);
  begin perform public.super_edit_payment(pid, 'payment', 'cash', 450, now(), '', '', ' '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like '%Say why%' then raise; end if; end;
  begin perform public.super_edit_payment(pid, 'payment', 'cash', 0, now(), '', '', 'typo'); raise exception 'FAIL zero amount';
  exception when raise_exception then if sqlerrm not like '%more than zero%' then raise; end if; end;
  begin perform public.super_edit_payment(pid, 'advance', 'cash', 450, now(), '', '', 'typo'); raise exception 'FAIL advance on rental';
  exception when raise_exception then if sqlerrm not like 'An advance%' then raise; end if; end;
  out := public.super_edit_payment(pid, 'payment', 'card', 450, now() - interval '2 days', 'AUTH-77', 'Paid at desk', 'Typed 500 instead of 450');
  if (out->>'amount')::numeric <> 450 or (out->>'old_amount')::numeric <> 500 then raise exception 'FAIL result %', out; end if;
  j2 := pg_temp.live('payment', pid);
  if j2 = j1 or (select status from public.journals where id = j1) <> 'reversed' or (select total from public.journals where id = j2) <> 450 then raise exception 'FAIL re-post'; end if;
  if pg_temp.dr_code(j2) = '1010' or (select account_id from public.journal_lines where journal_id = j2 and debit > 0) <> pg_temp.map('cash_card') then raise exception 'FAIL card posting %', pg_temp.dr_code(j2); end if;
  if (select paid from public.rental_balances where rental_id = rid) <> paid0 - 50 then raise exception 'FAIL balance after edit'; end if;
  if (select note from public.payments where id = pid) not like 'Paid at desk [Changed by super admin: %Typed 500 instead of 450]' then raise exception 'FAIL note %', (select note from public.payments where id = pid); end if;
  if (select reference from public.payments where id = pid) <> 'AUTH-77' then raise exception 'FAIL reference'; end if;
  if not exists (select 1 from public.rental_events where rental_id = rid and details like 'Payment % changed by super admin: %amount 500.00 → 450.00%Typed 500%') then raise exception 'FAIL history'; end if;
  -- a payment that was really a deposit
  out := public.super_edit_payment(pid, 'deposit', 'card', 450, now() - interval '2 days', 'AUTH-77', 'Paid at desk', 'It was the deposit');
  if (select deposit_held from public.rental_balances where rental_id = rid) <> 1450 then raise exception 'FAIL deposit after kind change'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after edit'; end if;
  -- the super admin's direct writes still follow the rules
  begin update public.payments set amount = 1 where id = pid; exception when others then raise exception 'FAIL super admin direct edit: %', sqlerrm; end;
  perform public.super_edit_payment(pid, 'payment', 'card', 450, now() - interval '2 days', 'AUTH-77', '', 'Back to a payment');
end $$;
reset role;
select pg_temp.as_user('admin@x.test');
do $$ begin
  if not exists (select 1 from public.activity_log where entity = 'payments' and entity_id = (select id from t_ids where k='pay')::text and action = 'update')
  then raise exception 'FAIL activity log'; end if;
end $$;

-- 4. revoke: the payment stays, struck through with its reason; it no longer counts and its entry is reversed
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare pid uuid := (select id from t_ids where k='pay2'); rid uuid := (select id from t_ids where k='rental'); paid0 numeric; begin
  paid0 := (select paid from public.rental_balances where rental_id = rid);
  begin perform public.revoke_payment(pid, '  '); raise exception 'FAIL revoke without reason';
  exception when raise_exception then if sqlerrm not like '%reason%' then raise; end if; end;
  perform public.revoke_payment(pid, 'Card payment bounced');
  if (select status from public.payments where id = pid) <> 'cancelled' or (select cancel_reason from public.payments where id = pid) <> 'Card payment bounced' then raise exception 'FAIL revoke status'; end if;
  if pg_temp.live('payment', pid) is not null then raise exception 'FAIL revoked payment still posted'; end if;
  if (select paid from public.rental_balances where rental_id = rid) <> paid0 - 300 then raise exception 'FAIL balance after revoke'; end if;
  if not exists (select 1 from public.rental_events where rental_id = rid and details like 'Payment % revoked by super admin%bounced') then raise exception 'FAIL revoke history'; end if;
  begin perform public.revoke_payment(pid, 'again'); raise exception 'FAIL revoke twice';
  exception when raise_exception then if sqlerrm not like '%already cancelled%' then raise; end if; end;
  begin perform public.super_edit_payment(pid, 'payment', 'card', 300, now(), '', '', 'undo'); raise exception 'FAIL edit revoked';
  exception when raise_exception then if sqlerrm not like '%cancelled%' then raise; end if; end;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after revoke'; end if;
end $$;
reset role;

-- 5. the days of a returned agreement: typed days, then counted from corrected dates; income re-posted
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid := (select id from t_ids where k='rental'); r public.rentals; j1 uuid; j2 uuid; out jsonb; begin
  select * into r from public.rentals where id = rid;
  j1 := pg_temp.live('rental', rid);
  if (select total from public.journals where id = j1) <> 1050 then raise exception 'FAIL setup rental posting'; end if;
  begin perform public.super_edit_rental(rid, r.start_at, r.end_at, r.returned_at, 3, 200, ''); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like '%Say why%' then raise; end if; end;
  begin perform public.super_edit_rental(rid, r.start_at, r.end_at, null, 3, 200, 'typo'); raise exception 'FAIL no return date';
  exception when raise_exception then if sqlerrm not like '%came back%' then raise; end if; end;
  begin perform public.super_edit_rental(rid, r.end_at, r.start_at, r.returned_at, 3, 200, 'typo'); raise exception 'FAIL end before start';
  exception when raise_exception then if sqlerrm not like '%after start%' then raise; end if; end;
  begin perform public.super_edit_rental(rid, r.start_at, r.end_at, r.returned_at, 0, 200, 'typo'); raise exception 'FAIL zero days';
  exception when raise_exception then if sqlerrm not like '%between 1 and%' then raise; end if; end;
  out := public.super_edit_rental(rid, r.start_at, r.end_at, r.returned_at, 3, 200, 'Customer was charged 3 days by agreement');
  select * into r from public.rentals where id = rid;
  if r.days <> 3 or r.days_charged <> 3 or r.subtotal <> 600 or r.vat <> 30 or r.total <> 630 or r.status <> 'returned' then raise exception 'FAIL typed days % %', r.days, r.total; end if;
  j2 := pg_temp.live('rental', rid);
  if j2 = j1 or (select status from public.journals where id = j1) <> 'reversed' or (select total from public.journals where id = j2) <> 630 then raise exception 'FAIL rental re-post'; end if;
  if not exists (select 1 from public.rental_events where rental_id = rid and details like 'Super admin correction: 3 day(s)%was 5 day(s)%charged 3 days%') then raise exception 'FAIL rental history'; end if;
  -- empty days: counted from the dates again (here: 7 days from corrected dates), with a new daily rate
  perform public.super_edit_rental(rid, r.start_at - interval '2 days', r.end_at, r.returned_at, null, 150, 'Car went out two days earlier');
  select * into r from public.rentals where id = rid;
  if r.days <> 7 or r.days_charged is not null or r.daily_rate <> 150 or r.total <> 1102.5 then raise exception 'FAIL dates days % total %', r.days, r.total; end if;
  if r.extra_km_charge <> 0 then raise exception 'FAIL extra km'; end if;
  -- the other fields are still closed to everybody
  begin update public.rentals set notes = 'x' where id = rid; raise exception 'FAIL closed rental edited';
  exception when raise_exception then if sqlerrm not like '%closed%' then raise; end if; end;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after days'; end if;
end $$;
reset role;

-- 6. open agreements: typed days hold until someone changes the dates; double booking still refused; cancelled refused
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare b uuid := (select id from t_ids where k='booked'); b2 uuid := (select id from t_ids where k='booked2'); r public.rentals; begin
  select * into r from public.rentals where id = b;
  perform public.super_edit_rental(b, r.start_at, r.end_at, null, 2, 100, 'Promotion: 3 days for the price of 2');
  if (select days from public.rentals where id = b) <> 2 or (select total from public.rentals where id = b) <> 210 then raise exception 'FAIL booked typed days'; end if;
  -- notes change: days stay
  update public.rentals set notes = 'call before' where id = b;
  if (select days from public.rentals where id = b) <> 2 then raise exception 'FAIL days lost on notes'; end if;
  begin perform public.super_edit_rental(b, r.start_at, (select end_at from public.rentals where id = b2) - interval '1 hour', null, null, 100, 'longer');
    raise exception 'FAIL double booking';
  exception when exclusion_violation then null; end;
  update public.rentals set status = 'cancelled', cancel_reason = 'test' where id = b2;
  begin perform public.super_edit_rental(b2, r.start_at, r.end_at, null, 1, 1, 'typo'); raise exception 'FAIL cancelled edited';
  exception when raise_exception then if sqlerrm not like '%cancelled%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare b uuid := (select id from t_ids where k='booked'); begin
  update public.rentals set end_at = end_at + interval '1 day' where id = b;   -- extend: days counted from the dates again
  if (select days from public.rentals where id = b) <> 4 or (select days_charged from public.rentals where id = b) is not null then raise exception 'FAIL extend keeps typed days'; end if;
  begin insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, status, days_charged)
          values ((select id from t_ids where k='cust'), (select id from t_ids where k='car2'), now() + interval '40 days', now() + interval '41 days', 100, 'booked', 9);
    raise exception 'FAIL insert with days_charged';
  exception when raise_exception or insufficient_privilege then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
reset role;

-- 7. the balance check still finds nothing wrong
do $$ begin
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced at the end'; end if;
  if exists (select 1 from chk where result = 'PROBLEM') then
    raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk where result = 'PROBLEM');
  end if;
end $$;
-- 8. v3.9 calendar days (the default): the handover day is day 1
reset role;
update public.settings set rental_day_count = 'calendar';
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid := (select id from t_ids where k='cust'); v uuid := (select id from t_ids where k='car2'); r public.rentals; begin
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, price_includes_vat, status)
    values (cid, v, '2031-01-05 10:00+04', '2031-01-07 10:00+04', 100, 5, false, 'booked') returning * into r;
  if r.days <> 3 or r.total <> 315 then raise exception 'FAIL calendar 5 → 7 Jan = % days, total %', r.days, r.total; end if;
  update public.rentals set end_at = '2031-01-05 18:00+04' where id = r.id returning * into r;
  if r.days <> 1 then raise exception 'FAIL same day = %', r.days; end if;
  update public.rentals set start_at = '2031-01-05 23:00+04', end_at = '2031-01-06 01:00+04' where id = r.id returning * into r;
  if r.days <> 2 then raise exception 'FAIL over midnight Dubai = %', r.days; end if;
  update public.rentals set start_at = '2031-01-05 02:00+04', end_at = '2031-01-05 23:59+04' where id = r.id returning * into r;   -- 22:00 UTC the day before
  if r.days <> 1 then raise exception 'FAIL Dubai date, not UTC = %', r.days; end if;
  -- a late return adds the return day
  update public.rentals set start_at = '2031-01-05 10:00+04', end_at = '2031-01-07 10:00+04' where id = r.id;
  if (select days from public.rentals where id = r.id) <> 3 then raise exception 'FAIL reset'; end if;
  perform public.super_edit_rental(r.id, '2031-01-05 10:00+04', '2031-01-08 09:00+04', null, null, 100, 'One more day');
  if (select days from public.rentals where id = r.id) <> 4 then raise exception 'FAIL super edit calendar'; end if;
  delete from public.rentals where id = r.id;
end $$;
reset role;
update public.settings set rental_day_count = '24h';
select 'super admin edits ok' as result;
