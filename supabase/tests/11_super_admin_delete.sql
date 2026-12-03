-- v3.7: the super admin deletes a customer account (books stay balanced, everything logged);
-- picked charged fines can be invoiced. Run from the supabase/ folder after 01..10.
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
create or replace function pg_temp.ar(c uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   join public.accounts a on a.id = l.account_id where j.status in ('posted','reversed') and l.customer_id = c $$;
grant execute on function pg_temp.tb(), pg_temp.ar(uuid) to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
grant select on chk to authenticated;

-- 1. a duplicate customer with a returned agreement, a deposit, a payment, an invoice paid by allocation and a charged fine
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; v uuid; rid uuid; pid uuid; iid uuid; fid uuid; begin
  insert into public.customers (full_name, phone) values ('Duplicate Person', '0500000999') returning id into cid;
  insert into t_ids values ('cust', cid);
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into t_ids values ('car', v);
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, status, odometer_out)
    values (cid, v, now() - interval '3 days', now() - interval '1 hour', 300, 'active', 5000) returning id into rid;
  insert into t_ids values ('rental', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'deposit', 'cash', 1000);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'card', 500);
  insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount)
    select 'salik', 'DUP-SALIK-1', plate_code, plate_number, now() - interval '2 days', 4 from public.vehicles where id = v returning id into fid;
  insert into t_ids values ('fine', fid);
  perform public.match_fines();
  if (select customer_id from public.fines where id = fid) is distinct from cid then raise exception 'FAIL fine not matched to the duplicate'; end if;
  update public.rentals set status = 'returned', odometer_in = 5300, fuel_in = 'full' where id = rid;
  insert into public.invoices (customer_id, kind, description, amount) values (cid, 'other', 'Extra cleaning', 100) returning id into iid;
  insert into t_ids values ('inv', iid);
  insert into public.payments (customer_id, kind, method, amount) values (cid, 'advance', 'cash', 100) returning id into pid;
  insert into public.allocations (payment_id, invoice_id, amount) values (pid, iid, 100);
end $$;
reset role;
do $$ declare cid uuid := (select id from t_ids where k='cust'); begin
  if (select count(*) from public.journal_lines where customer_id = cid) = 0 then raise exception 'FAIL setup posted nothing'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced before'; end if;
end $$;

-- 2. nobody but the super admin: not a second admin, a manager, an accountant, an agent or a team member
do $$ declare e text; cid uuid := (select id from t_ids where k='cust'); c text := (select code from public.customers where id = cid); begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.delete_customer_preview(cid); raise exception 'FAIL % previews', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    begin perform public.delete_customer(cid, c, 'duplicate'); raise exception 'FAIL % deletes', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    -- nor by writing the columns directly
    begin update public.customers set deleted_at = now() where id = cid;
      if exists (select 1 from public.customers where id = cid and deleted_at is not null) then raise exception 'FAIL % sets deleted_at', e; end if;
    exception when raise_exception or insufficient_privilege then if sqlerrm like 'FAIL%' then raise; end if; end;
    reset role;
  end loop;
end $$;
-- anon cannot even call it
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.delete_customer((select id from t_ids where k='cust'), 'x', 'x'); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 3. the super admin: preview, then the guards (code, reason, car still out, manual journal)
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid := (select id from t_ids where k='cust'); s jsonb; c text := (select code from public.customers where id = cid); begin
  s := public.delete_customer_preview(cid);
  if jsonb_array_length(s->'rentals') <> 1 or jsonb_array_length(s->'payments') <> 3 or jsonb_array_length(s->'invoices') <> 1
     or (s->>'allocations')::int <> 1 or (s->>'fines')::int <> 1 or (s->>'journal_entries')::int < 4 then raise exception 'FAIL preview %', s; end if;
  begin perform public.delete_customer(cid, 'C-0', 'duplicate'); raise exception 'FAIL wrong code';
  exception when raise_exception then if sqlerrm not like '%Type the customer code%' then raise; end if; end;
  begin perform public.delete_customer(cid, c, ' '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like '%Say why%' then raise; end if; end;
end $$;
-- a car still out on one of its agreements blocks the delete
do $$ declare cid uuid := (select id from t_ids where k='cust'); v uuid; r2 uuid; c text := (select code from public.customers where id = cid); begin
  select id into v from public.vehicles where status = 'available' and id <> (select id from t_ids where k='car') order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, status, odometer_out)
    values (cid, v, now() - interval '1 day', now() + interval '1 day', 100, 'active', 10) returning id into r2;
  begin perform public.delete_customer(cid, c, 'duplicate'); raise exception 'FAIL active rental';
  exception when raise_exception then if sqlerrm not like '%car is still out%' then raise; end if; end;
  update public.rentals set status = 'returned', odometer_in = 20, fuel_in = 'full' where id = r2;  -- returned: no longer blocks, and is deleted too
  if (select status from public.vehicles where id = v) <> 'available' then raise exception 'FAIL car not back'; end if;
end $$;
-- a manual journal entry that names the customer blocks the delete
do $$ declare cid uuid := (select id from t_ids where k='cust'); j jsonb; c text := (select code from public.customers where id = cid); begin
  j := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'manual AR', 'lines', jsonb_build_array(
    jsonb_build_object('account_id', (select id from public.accounts where code = '1100'), 'debit', 10, 'credit', 0, 'customer_id', cid),
    jsonb_build_object('account_id', (select id from public.accounts where code = '4100'), 'debit', 0, 'credit', 10))));
  insert into t_ids values ('jv', (j->>'id')::uuid);
  begin perform public.delete_customer(cid, c, 'duplicate'); raise exception 'FAIL manual journal';
  exception when raise_exception then if sqlerrm not like '%Manual journal entries still name%' then raise; end if; end;
  perform public.delete_journal((select id from t_ids where k='jv'));
end $$;
reset role;

-- 4. the delete: documents gone, entries reversed, books balanced, customer hidden, fine back to "new", all logged
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid := (select id from t_ids where k='cust'); out jsonb; c text := (select code from public.customers where id = cid); n_log int; begin
  n_log := (select count(*) from public.activity_log);
  out := public.delete_customer(cid, lower(c), 'Duplicate of the real customer, corrected');
  if out->>'mode' <> 'hidden' or (out->>'rentals')::int <> 2 or (out->>'payments')::int <> 3 or (out->>'invoices')::int <> 1 or (out->>'fines')::int <> 1 then
    raise exception 'FAIL result %', out; end if;
  if exists (select 1 from public.rentals where customer_id = cid) or exists (select 1 from public.payments where customer_id = cid)
     or exists (select 1 from public.invoices where customer_id = cid) then raise exception 'FAIL documents left'; end if;
  if (select deleted_at is null or delete_reason not like 'Duplicate%' or deleted_by is distinct from auth.uid() from public.customers where id = cid) then raise exception 'FAIL not marked deleted'; end if;
  if (select status <> 'new' or customer_id is not null or rental_id is not null from public.fines where id = (select id from t_ids where k='fine')) then raise exception 'FAIL fine not reset'; end if;
  if (select count(*) from public.activity_log) - n_log < 8 then raise exception 'FAIL not logged (% rows)', (select count(*) from public.activity_log) - n_log; end if;
  if not exists (select 1 from public.activity_log where entity = 'customers' and entity_id = cid::text and new_data::text like '%Duplicate of the real%') then raise exception 'FAIL reason not logged'; end if;
  if exists (select 1 from public.journals j where j.status = 'posted' and j.reversal_of is null
              and exists (select 1 from public.journal_lines l where l.journal_id = j.id and l.customer_id = cid)) then raise exception 'FAIL live entry left'; end if;
  begin perform public.delete_customer(cid, c, 'again'); raise exception 'FAIL twice';
  exception when raise_exception then if sqlerrm not like '%already deleted%' then raise; end if; end;
end $$;
reset role;
do $$ declare cid uuid := (select id from t_ids where k='cust'); begin
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after: %', pg_temp.tb(); end if;
  if pg_temp.ar(cid) <> 0 then raise exception 'FAIL customer lines do not net to zero: %', pg_temp.ar(cid); end if;
  if exists (select 1 from chk where result = 'PROBLEM') then
    raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk where result = 'PROBLEM');
  end if;
end $$;
-- no new documents for the deleted customer
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare cid uuid := (select id from t_ids where k='cust'); begin
  begin insert into public.payments (customer_id, kind, method, amount) values (cid, 'advance', 'cash', 1); raise exception 'FAIL payment on deleted';
  exception when raise_exception then if sqlerrm not like '%was deleted by the super admin%' then raise; end if; end;
  begin insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate)
    values (cid, (select id from t_ids where k='car'), now() + interval '5 days', now() + interval '6 days', 100); raise exception 'FAIL rental on deleted';
  exception when raise_exception then if sqlerrm not like '%was deleted by the super admin%' then raise; end if; end;
  begin insert into public.customers (full_name, deleted_at) values ('Sneaky', now()); raise exception 'FAIL insert deleted';
  exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
end $$;
reset role;

-- 5. a customer that never reached the ledger is removed for good
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare cid uuid; out jsonb; begin
  insert into public.customers (full_name) values ('Typo Customer') returning id into cid;
  out := public.delete_customer(cid, (select code from public.customers where id = cid), 'Created by mistake');
  if out->>'mode' <> 'removed' or exists (select 1 from public.customers where id = cid) then raise exception 'FAIL hard delete %', out; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from public.activity_log where entity = 'customers' and action = 'delete' and old_data->>'full_name' = 'Typo Customer') then raise exception 'FAIL hard delete not logged'; end if;
end $$;

-- 6. invoice picked fines, even before the invoice date limit; agents cannot
do $$ declare cid uuid; v uuid; rid uuid; f1 uuid; f2 uuid; begin
  update public.settings set fines_invoice_from = current_date;
  insert into public.customers (full_name) values ('Old Fines Customer') returning id into cid;
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, status, odometer_out)
    values (cid, v, now() - interval '20 days', now() - interval '15 days', 100, 'active', 1) returning id into rid;
  update public.settings set invoice_fines_on_close = false;
  update public.rentals set status = 'returned', odometer_in = 50, fuel_in = 'full' where id = rid;
  insert into public.fines (vehicle_id, plate_code, plate_number, kind, reference, occurred_at, amount, admin_fee, status, rental_id, customer_id)
    select v, plate_code, plate_number, 'salik', 'OLD-1', now() - interval '18 days', 4, 1, 'charged', rid, cid from public.vehicles where id = v returning id into f1;
  insert into public.fines (vehicle_id, plate_code, plate_number, kind, reference, occurred_at, amount, admin_fee, status, rental_id, customer_id)
    select v, plate_code, plate_number, 'traffic', 'OLD-2', now() - interval '17 days', 200, 20, 'charged', rid, cid from public.vehicles where id = v returning id into f2;
  insert into t_ids values ('f1', f1), ('f2', f2);
end $$;
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin perform public.invoice_selected_fines(array[(select id from t_ids where k='f1')]); raise exception 'FAIL agent invoices';
  exception when raise_exception then if sqlerrm not like '%Only admin, manager or accountant%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare n int; i public.invoices; begin
  perform public.invoice_fines();   -- the old button skips fines before the invoice date limit
  if (select invoice_id from public.fines where id = (select id from t_ids where k='f1')) is not null then raise exception 'FAIL date limit ignored by invoice_fines'; end if;
  n := public.invoice_selected_fines(array[(select id from t_ids where k='f1'), (select id from t_ids where k='f2')]);
  if n <> 1 then raise exception 'FAIL one invoice per agreement, got %', n; end if;
  select * into i from public.invoices where id = (select invoice_id from public.fines where id = (select id from t_ids where k='f1'));
  if i.amount <> 225 or i.taxable_amount <> 21 or i.kind <> 'fines' or (select invoice_id from public.fines where id = (select id from t_ids where k='f2')) <> i.id then
    raise exception 'FAIL invoice %', row_to_json(i); end if;
  if public.invoice_selected_fines(array[(select id from t_ids where k='f1')]) <> 0 then raise exception 'FAIL invoiced twice'; end if;
end $$;
reset role;
do $$ begin
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced at the end'; end if;
end $$;

-- 7. delete one payment entered three times: only the super admin, reversed, logged, balance back
do $$ declare cid uuid; v uuid; rid uuid; begin
  insert into public.customers (full_name) values ('Triple Payer') returning id into cid;
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, status, odometer_out)
    values (cid, v, now() - interval '1 day', now() + interval '3 days', 500, 'active', 1) returning id into rid;
  insert into t_ids values ('r3', rid);
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'cash', 2000), (rid, cid, 'payment', 'cash', 2000), (rid, cid, 'payment', 'cash', 2000);
end $$;
do $$ declare e text; pid uuid := (select id from public.payments where rental_id = (select id from t_ids where k='r3') order by ref limit 1); begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.delete_payment(pid, 'duplicate'); raise exception 'FAIL % deletes a payment', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    reset role;
  end loop;
end $$;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare rid uuid := (select id from t_ids where k='r3'); p1 uuid; p2 uuid; j uuid; out jsonb; begin
  select id into p1 from public.payments where rental_id = rid order by ref limit 1;
  select id into p2 from public.payments where rental_id = rid order by ref offset 1 limit 1;
  begin perform public.delete_payment(p1, ''); raise exception 'FAIL no reason'; exception when raise_exception then if sqlerrm not like '%Say why%' then raise; end if; end;
  j := (select id from public.journals where source_type = 'payment' and source_id = p1::text and status = 'posted' and reversal_of is null);
  out := public.delete_payment(p1, 'Entered three times');
  perform public.delete_payment(p2, 'Entered three times');
  if (select count(*) from public.payments where rental_id = rid) <> 1 then raise exception 'FAIL payments left'; end if;
  if (select status from public.journals where id = j) <> 'reversed' then raise exception 'FAIL payment entry not reversed'; end if;
  if (select paid from public.rental_balances where rental_id = rid) <> 2000 then raise exception 'FAIL balance %', (select paid from public.rental_balances where rental_id = rid); end if;
  if not exists (select 1 from public.activity_log where entity = 'payments' and entity_id = p1::text and action = 'delete' and old_data::text like '%Entered three times%') then raise exception 'FAIL payment delete not logged'; end if;
end $$;
reset role;
do $$ begin if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after payment delete'; end if; end $$;
select 'super admin delete ok' as result;
