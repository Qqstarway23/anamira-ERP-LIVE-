-- v3.26: the super admin deletes an invoice made by mistake (public.delete_invoice).
-- Checks: only the super admin; the preview changes nothing; a closed month is refused and nothing changes; a paid
-- fines invoice goes with its allocations while the payment stays (the customer gets the money as credit); its
-- Salik rows are either kept for a new invoice or deleted too; a typed invoice and a void invoice can go as well;
-- payments, the agreement and every other document stay as they were; the books and the customer ledger stay
-- balanced; the agreement history and the activity log keep the reason.
-- Run from the supabase/ folder after 01..25 (reuses the users of 06_team_access.sql).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create or replace function pg_temp.fid(p_ref text) returns uuid language sql as $$ select id from public.fines where reference = p_ref $$;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
-- what the live (not reversed) entries of a document still say on an account
create or replace function pg_temp.gl(p_inv uuid, p_code text) returns numeric language sql as $$
  select coalesce(sum(l.credit - l.debit), 0)
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.source_type = 'invoice' and j.source_id = p_inv::text and j.status = 'posted' and j.reversal_of is null and a.code = p_code $$;
-- everything that must not change: payments, agreements, other journal entries
create or replace function pg_temp.fp() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', id, ref, kind, method, amount, amount_base, status, paid_at, rental_id, customer_id), ',' order by id) from public.payments), '')
          || coalesce((select string_agg(concat_ws('|', id, ref, status, total, subtotal, vat, days, returned_at), ',' order by id) from public.rentals), '')
          || coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.status, j.total), ',' order by j.id) from public.journals j where j.source_type not in ('invoice','allocation','fine')), '')) $$;
create or replace function pg_temp.bal() returns numeric language sql as $$
  select balance from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000026a1' $$;
grant execute on function pg_temp.fid(text), pg_temp.tb(), pg_temp.gl(uuid, text), pg_temp.fp(), pg_temp.bal() to authenticated;
create temp table t26 (k text primary key, v text);
grant all on t26 to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk26 as :check;
grant select on chk26 to authenticated;

begin;
update public.profiles set is_super_admin = (email = 'admin@x.test');
select pg_temp.as_user('admin@x.test'); set role authenticated;
update public.settings set vat_rate = 5, salik_fee = 1, fine_fee_pct = 10, salik_rate = null, darb_rate = null,
                           fines_invoice_from = '2000-01-01', invoice_fines_on_close = true;
insert into public.vehicles (id, plate_code, plate_number, make, model, price_includes_vat, salik_rate) values
  ('b0000000-0000-4000-8000-0000000026a1', 'DI', '70002', 'Hyundai', 'Sonata', true, 5);
insert into public.customers (id, full_name, phone) values ('c0000000-0000-4000-8000-0000000026a1', 'Invoice Delete', '0501116026');
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values
  ('d0000000-0000-4000-8000-0000000026a1', 'DI-R1', 'c0000000-0000-4000-8000-0000000026a1', 'b0000000-0000-4000-8000-0000000026a1', '2026-10-01 10:00+04', '2026-10-05 10:00+04', 100, 5);
update public.rentals set status = 'active' where ref = 'DI-R1';
reset role;
-- five Salik of toll 4 at 5.00 each
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount) values
  ('salik', 'DI-S1', 'DI', '70002', '2026-10-02 09:00+04', 4),
  ('salik', 'DI-S2', 'DI', '70002', '2026-10-02 10:00+04', 4),
  ('salik', 'DI-S3', 'DI', '70002', '2026-10-02 11:00+04', 4),
  ('salik', 'DI-S4', 'DI', '70002', '2026-10-03 09:00+04', 4),
  ('salik', 'DI-S5', 'DI', '70002', '2026-10-03 18:00+04', 4);
select private.match_fines_core();
select pg_temp.as_user('admin@x.test'); set role authenticated;
-- S1..S3 paid at Take payment (one invoice, 15.00, allocated 15.00); the return invoices S4 + S5 (10.00, not paid);
-- a fines invoice typed by hand (300.00) and one already void (50.00)
do $$ declare res jsonb; begin
  res := public.take_fines_payment('d0000000-0000-4000-8000-0000000026a1', array[pg_temp.fid('DI-S1'), pg_temp.fid('DI-S2'), pg_temp.fid('DI-S3')], 0, false, '', 'cash');
  insert into t26 values ('paid_inv', (select id::text from public.invoices where ref = res->'invoices'->>0)), ('pay', (select id::text from public.payments where ref = res->>'payment'));
end $$;
update public.rentals set status = 'returned', returned_at = end_at, odometer_in = coalesce(odometer_out, 0) + 100, fuel_in = 'full' where ref = 'DI-R1';
insert into public.invoices (id, rental_id, kind, issued_on, description, amount, vat, vat_treatment) values
  ('e0000000-0000-4000-8000-0000000026a1', 'd0000000-0000-4000-8000-0000000026a1', 'fines', current_date, 'Fines, Abu Dhabi', 300, 0, 'manual'),
  ('e0000000-0000-4000-8000-0000000026a2', 'd0000000-0000-4000-8000-0000000026a1', 'other', current_date, 'Typed twice', 50, 0, 'manual');
update public.invoices set status = 'void' where id = 'e0000000-0000-4000-8000-0000000026a2';
do $$ begin
  insert into t26 values ('open_inv', (select invoice_id::text from public.fines where reference = 'DI-S4'));
  if (select total from public.invoices where id = (select v::uuid from t26 where k = 'paid_inv')) <> 15 then raise exception 'FAIL setup paid invoice'; end if;
  if (select total from public.invoices where id = (select v::uuid from t26 where k = 'open_inv')) <> 10 then raise exception 'FAIL setup open invoice'; end if;
  insert into t26 values ('fp', pg_temp.fp()), ('bal', pg_temp.bal()::text);
end $$;
reset role;

-- 1. nobody but the super admin (not another admin, manager, accountant, agent, team member), and not anon
do $$ declare e text; begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.delete_invoice_preview('e0000000-0000-4000-8000-0000000026a1'); raise exception 'FAIL % previews', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    begin perform public.delete_invoice('e0000000-0000-4000-8000-0000000026a1', 'typed twice'); raise exception 'FAIL % deletes', e;
    exception when raise_exception then if sqlerrm not like '%Only the super admin%' then raise; end if; end;
    reset role;
  end loop;
end $$;
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.delete_invoice(gen_random_uuid(), 'x'); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

select pg_temp.as_user('admin@x.test'); set role authenticated;
-- 2. preview of the paid fines invoice. Nothing changes.
do $$ declare p jsonb; before text := pg_temp.fp(); n int := (select count(*) from public.invoices); a int := (select count(*) from public.allocations); begin
  p := public.delete_invoice_preview((select v::uuid from t26 where k = 'paid_inv'));
  if (p->>'total')::numeric <> 15 or (p->>'paid')::numeric <> 15 or (p->>'fines')::int <> 3 or p->>'rental_ref' <> 'DI-R1'
     or (p->>'balance_after')::numeric <> (p->>'balance_before')::numeric - 15 or (p->>'period_closed')::boolean then raise exception 'FAIL preview %', p; end if;
  if jsonb_array_length(p->'payments') <> 1 or (p->'payments'->0->>'amount')::numeric <> 15 then raise exception 'FAIL preview payments %', p; end if;
  p := public.delete_invoice_preview('e0000000-0000-4000-8000-0000000026a2');   -- void: not in the balance
  if (p->>'balance_after')::numeric <> (p->>'balance_before')::numeric then raise exception 'FAIL preview void %', p; end if;
  if pg_temp.fp() <> before or (select count(*) from public.invoices) <> n or (select count(*) from public.allocations) <> a then raise exception 'FAIL preview changed something'; end if;
  -- the guards
  begin perform public.delete_invoice('e0000000-0000-4000-8000-0000000026a1', ' x '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like 'Say why%' then raise; end if; end;
  begin perform public.delete_invoice(gen_random_uuid(), 'typed twice'); raise exception 'FAIL unknown invoice';
  exception when raise_exception then if sqlerrm not like '%not there any more%' then raise; end if; end;
end $$;

-- 3. a closed month is refused and nothing changes
reset role;
insert into public.fiscal_periods (month, status) values (date_trunc('month', current_date)::date, 'closed')
  on conflict (month) do update set status = 'closed';
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare before text := pg_temp.fp(); n int := (select count(*) from public.invoices); begin
  begin perform public.delete_invoice('e0000000-0000-4000-8000-0000000026a1', 'typed twice'); raise exception 'FAIL closed month accepted';
  exception when raise_exception then if sqlerrm not like '%is closed%' then raise; end if; end;
  if pg_temp.fp() <> before or (select count(*) from public.invoices) <> n then raise exception 'FAIL closed month changed something'; end if;
end $$;
reset role;
update public.fiscal_periods set status = 'open' where month = date_trunc('month', current_date)::date;
select pg_temp.as_user('admin@x.test'); set role authenticated;

-- 4. the paid fines invoice goes, its Salik rows stay for a new invoice
do $$ declare res jsonb; inv uuid := (select v::uuid from t26 where k = 'paid_inv'); pay uuid := (select v::uuid from t26 where k = 'pay'); n_ev bigint; begin
  n_ev := (select count(*) from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000026a1');
  res := public.delete_invoice(inv, 'Made on the wrong agreement', false);
  if res->>'ref' is null or (res->>'allocations')::int <> 1 or (res->>'credit')::numeric <> 15 or (res->>'fines_kept')::int <> 3 or (res->>'fines_deleted')::int <> 0 then raise exception 'FAIL result %', res; end if;
  if exists (select 1 from public.invoices where id = inv) or exists (select 1 from public.allocations where invoice_id = inv) then raise exception 'FAIL invoice or allocation still there'; end if;
  if (select count(*) from public.fines where reference in ('DI-S1','DI-S2','DI-S3') and invoice_id is null and status = 'charged') <> 3 then raise exception 'FAIL rows not freed'; end if;
  if (select amount from public.payments where id = pay) <> 15 or (select status from public.payments where id = pay) <> 'posted' then raise exception 'FAIL payment changed'; end if;
  if pg_temp.fp() <> (select v from t26 where k = 'fp') then raise exception 'FAIL payments, agreements or other entries changed'; end if;
  if pg_temp.bal() <> (select v::numeric from t26 where k = 'bal') - 15 then raise exception 'FAIL balance % (was %)', pg_temp.bal(), (select v from t26 where k = 'bal'); end if;
  if pg_temp.gl(inv, '1100') <> 0 or pg_temp.gl(inv, '4200') <> 0 or pg_temp.gl(inv, '2200') <> 0 then raise exception 'FAIL invoice still in the books'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  if (select count(*) from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000026a1') <> n_ev + 1
     or not exists (select 1 from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000026a1'
                     and details like 'Invoice ' || (res->>'ref') || '%deleted by super admin%15.00 paid stays as credit%3 Salik/fines row(s) kept%Made on the wrong agreement') then raise exception 'FAIL history'; end if;
  -- the freed rows can be invoiced again
  if public.invoice_selected_fines(array[pg_temp.fid('DI-S1'), pg_temp.fid('DI-S2'), pg_temp.fid('DI-S3')]) <> 1
     or (select total from public.invoices where id = (select invoice_id from public.fines where reference = 'DI-S1')) <> 15 then raise exception 'FAIL rows not invoiced again'; end if;
  if pg_temp.bal() <> (select v::numeric from t26 where k = 'bal') then raise exception 'FAIL balance after new invoice'; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from public.activity_log where entity = 'invoices' and action = 'delete' and old_data->>'total' = '15.00') then raise exception 'FAIL activity log delete row'; end if;
  if not exists (select 1 from public.activity_log where entity = 'invoices' and action = 'delete reason' and changes like '%Made on the wrong agreement%') then raise exception 'FAIL activity log reason'; end if;
  if exists (select 1 from chk26 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk26 where result = 'PROBLEM'); end if;
end $$;

-- 5. the open fines invoice goes together with its Salik rows
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare res jsonb; inv uuid := (select v::uuid from t26 where k = 'open_inv'); b numeric := pg_temp.bal(); begin
  res := public.delete_invoice(inv, 'Salik entered by mistake', true);
  if (res->>'fines_deleted')::int <> 2 or (res->>'fines_kept')::int <> 0 or (res->>'allocations')::int <> 0 then raise exception 'FAIL result %', res; end if;
  if exists (select 1 from public.fines where reference in ('DI-S4','DI-S5')) or exists (select 1 from public.invoices where id = inv) then raise exception 'FAIL rows or invoice still there'; end if;
  if pg_temp.bal() <> b - 10 then raise exception 'FAIL balance'; end if;
  if pg_temp.gl(inv, '1100') <> 0 or pg_temp.tb() <> 0 then raise exception 'FAIL books'; end if;
  if pg_temp.fp() <> (select v from t26 where k = 'fp') then raise exception 'FAIL other documents changed'; end if;
end $$;
reset role;
do $$ begin
  if (select count(*) from public.activity_log where entity = 'fines' and action = 'delete' and old_data::text like '%Salik entered by mistake%') <> 2 then raise exception 'FAIL activity log rows'; end if;
end $$;

-- 6. the typed invoice (no rows) and the void one
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare b numeric := pg_temp.bal(); begin
  perform public.delete_invoice('e0000000-0000-4000-8000-0000000026a1', 'Typed by mistake');
  if pg_temp.bal() <> b - 300 then raise exception 'FAIL balance after typed invoice'; end if;
  perform public.delete_invoice('e0000000-0000-4000-8000-0000000026a2', 'Clean up the void one');
  if pg_temp.bal() <> b - 300 then raise exception 'FAIL balance after void invoice'; end if;
  if exists (select 1 from public.invoices where id in ('e0000000-0000-4000-8000-0000000026a1', 'e0000000-0000-4000-8000-0000000026a2')) then raise exception 'FAIL still there'; end if;
  if pg_temp.gl('e0000000-0000-4000-8000-0000000026a1', '1100') <> 0 or pg_temp.tb() <> 0 then raise exception 'FAIL books'; end if;
  if pg_temp.fp() <> (select v from t26 where k = 'fp') then raise exception 'FAIL other documents changed'; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from chk26 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk26 where result = 'PROBLEM'); end if;
end $$;
rollback;
select 'delete invoice ok';
