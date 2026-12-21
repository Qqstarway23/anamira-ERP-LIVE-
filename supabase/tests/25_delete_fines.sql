-- v3.25: the super admin deletes Salik / fines rows entered by mistake (public.delete_fines).
-- Checks: only the super admin; the preview changes nothing; invoiced rows bring their invoice down by exactly what
-- they added (VAT once per invoice), a paid invoice keeps the payment and the customer gets the difference as credit,
-- an invoice left empty is voided; payments, the agreement and every other document stay as they were; the books and
-- the customer ledger stay balanced; a closed month is refused and nothing changes.
-- Run from the supabase/ folder after 01..24 (reuses the users of 06_team_access.sql).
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
create or replace function pg_temp.gl(p_inv uuid, p_code text) returns numeric language sql as $$
  select coalesce(sum(l.credit - l.debit), 0)
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.source_type = 'invoice' and j.source_id = p_inv::text and j.status = 'posted' and j.reversal_of is null and a.code = p_code $$;
-- everything that must not change: payments, agreements, other invoices, other journal entries
create or replace function pg_temp.fp() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', id, ref, kind, method, amount, amount_base, status, paid_at, rental_id, customer_id), ',' order by id) from public.payments), '')
          || coalesce((select string_agg(concat_ws('|', id, ref, status, total, subtotal, vat, days, returned_at), ',' order by id) from public.rentals), '')
          || coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.status, j.total), ',' order by j.id) from public.journals j where j.source_type <> 'invoice' and j.source_type <> 'allocation'), '')) $$;
grant execute on function pg_temp.fid(text), pg_temp.tb(), pg_temp.gl(uuid, text), pg_temp.fp() to authenticated;
create temp table t25 (k text primary key, v text);
grant all on t25 to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk25 as :check;
grant select on chk25 to authenticated;

begin;
update public.profiles set is_super_admin = (email = 'admin@x.test');
select pg_temp.as_user('admin@x.test'); set role authenticated;
update public.settings set vat_rate = 5, salik_fee = 1, fine_fee_pct = 10, salik_rate = null, darb_rate = null,
                           fines_invoice_from = '2000-01-01', invoice_fines_on_close = true;
insert into public.vehicles (id, plate_code, plate_number, make, model, price_includes_vat, salik_rate) values
  ('b0000000-0000-4000-8000-0000000025a1', 'DF', '70001', 'Hyundai', 'Sonata', true, 5);
insert into public.customers (id, full_name, phone) values ('c0000000-0000-4000-8000-0000000025a1', 'Fines Delete', '0501116025');
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values
  ('d0000000-0000-4000-8000-0000000025a1', 'DF-R1', 'c0000000-0000-4000-8000-0000000025a1', 'b0000000-0000-4000-8000-0000000025a1', '2026-10-01 10:00+04', '2026-10-05 10:00+04', 100, 5);
update public.rentals set status = 'active' where ref = 'DF-R1';
reset role;
-- five Salik of toll 4 at 5.00 each (fee 0.95 + VAT 0.05 inside); DF-S2 and DF-S3 are the same crossing typed again
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount) values
  ('salik', 'DF-S1', 'DF', '70001', '2026-10-02 09:00+04', 4),
  ('salik', 'DF-S2', 'DF', '70001', '2026-10-02 09:01+04', 4),
  ('salik', 'DF-S3', 'DF', '70001', '2026-10-02 09:02+04', 4),
  ('salik', 'DF-S4', 'DF', '70001', '2026-10-03 09:00+04', 4),
  ('salik', 'DF-S5', 'DF', '70001', '2026-10-03 18:00+04', 4),
  ('salik', 'DF-X1', 'ZZ', '99999', '2026-10-03 18:00+04', 4);   -- no such car: unmatched, never invoiced
select private.match_fines_core();
select pg_temp.as_user('admin@x.test'); set role authenticated;
-- S1..S3 paid at Take payment (one invoice, 15.00, allocated 15.00); the return invoices S4 + S5 (10.00, not paid)
do $$ declare res jsonb; begin
  res := public.take_fines_payment('d0000000-0000-4000-8000-0000000025a1', array[pg_temp.fid('DF-S1'), pg_temp.fid('DF-S2'), pg_temp.fid('DF-S3')], 0, false, '', 'cash');
  insert into t25 values ('paid_inv', (select id::text from public.invoices where ref = res->'invoices'->>0)), ('pay', (select id::text from public.payments where ref = res->>'payment'));
end $$;
update public.rentals set status = 'returned', returned_at = end_at, odometer_in = coalesce(odometer_out, 0) + 100, fuel_in = 'full' where ref = 'DF-R1';
do $$ begin
  insert into t25 values ('open_inv', (select invoice_id::text from public.fines where reference = 'DF-S4'));
  if (select total from public.invoices where id = (select v::uuid from t25 where k = 'paid_inv')) <> 15 then raise exception 'FAIL setup paid invoice'; end if;
  if (select total from public.invoices where id = (select v::uuid from t25 where k = 'open_inv')) <> 10 then raise exception 'FAIL setup open invoice'; end if;
  insert into t25 values ('fp', pg_temp.fp()),
    ('bal', (select balance::text from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000025a1')),
    ('paid', (select paid::text from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000025a1'));
end $$;
reset role;

-- 1. v3.35: every user may preview and delete Salik / Darb rows of an agreement; anything else (here DF-X1, a row
--    with no agreement) stays super admin only
do $$ declare e text; begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    if (public.delete_fines_preview(array[pg_temp.fid('DF-S2')])->>'count')::int <> 1 then raise exception 'FAIL % cannot preview a Salik row', e; end if;
    begin perform public.delete_fines_preview(array[pg_temp.fid('DF-X1')]); raise exception 'FAIL % previews', e;
    exception when raise_exception then if sqlerrm not like '%Only Salik and Darb rows%' then raise; end if; end;
    begin perform public.delete_fines(array[pg_temp.fid('DF-X1')], 'entered twice'); raise exception 'FAIL % deletes', e;
    exception when raise_exception then if sqlerrm not like '%Only Salik and Darb rows%' then raise; end if; end;
    reset role;
  end loop;
end $$;
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.delete_fines(array[gen_random_uuid()], 'x'); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

select pg_temp.as_user('admin@x.test'); set role authenticated;
-- 2. preview: S2 + S3 (paid invoice) and S5 (open invoice). Nothing changes.
do $$ declare p jsonb; a jsonb; o jsonb; before text := pg_temp.fp(); n int := (select count(*) from public.fines); begin
  p := public.delete_fines_preview(array[pg_temp.fid('DF-S2'), pg_temp.fid('DF-S3'), pg_temp.fid('DF-S5')]);
  select x into a from jsonb_array_elements(p->'invoices') x where x->>'id' = (select v from t25 where k = 'paid_inv');
  select x into o from jsonb_array_elements(p->'invoices') x where x->>'id' = (select v from t25 where k = 'open_inv');
  if (p->>'count')::int <> 3 or jsonb_array_length(p->'invoices') <> 2 then raise exception 'FAIL preview %', p; end if;
  if (a->>'old_total')::numeric <> 15 or (a->>'new_total')::numeric <> 5 or (a->>'paid')::numeric <> 15 or (a->>'credit')::numeric <> 10 then raise exception 'FAIL preview paid invoice %', a; end if;
  if (o->>'old_total')::numeric <> 10 or (o->>'new_total')::numeric <> 5 or (o->>'credit')::numeric <> 0 then raise exception 'FAIL preview open invoice %', o; end if;
  if (p->>'credit')::numeric <> 10 or p->'rentals' <> '["DF-R1"]'::jsonb then raise exception 'FAIL preview totals %', p; end if;
  if pg_temp.fp() <> before or (select count(*) from public.fines) <> n then raise exception 'FAIL preview changed something'; end if;
  -- the guards
  begin perform public.delete_fines(array[pg_temp.fid('DF-S2')], ' x '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like 'Say why%' then raise; end if; end;
  begin perform public.delete_fines('{}', 'entered twice'); raise exception 'FAIL nothing picked';
  exception when raise_exception then if sqlerrm not like 'Pick at least one%' then raise; end if; end;
  begin perform public.delete_fines(array[gen_random_uuid()], 'entered twice'); raise exception 'FAIL unknown row';
  exception when raise_exception then if sqlerrm not like 'Some of the picked rows%' then raise; end if; end;
end $$;

-- 3. a closed month is refused and nothing changes
reset role;
insert into public.fiscal_periods (month, status) values (date_trunc('month', current_date)::date, 'closed')
  on conflict (month) do update set status = 'closed';
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare before text := pg_temp.fp(); n int := (select count(*) from public.fines); begin
  begin perform public.delete_fines(array[pg_temp.fid('DF-S5')], 'entered twice'); raise exception 'FAIL closed month accepted';
  exception when raise_exception then if sqlerrm not like '%is closed%' then raise; end if; end;
  if pg_temp.fp() <> before or (select count(*) from public.fines) <> n
     or (select total from public.invoices where id = (select v::uuid from t25 where k = 'open_inv')) <> 10 then raise exception 'FAIL closed month changed something'; end if;
end $$;
reset role;
update public.fiscal_periods set status = 'open' where month = date_trunc('month', current_date)::date;
select pg_temp.as_user('admin@x.test'); set role authenticated;

-- 4. the delete
do $$ declare res jsonb; ip public.invoices; io public.invoices; rb record; pay uuid := (select v::uuid from t25 where k = 'pay'); n_log bigint; begin
  n_log := (select count(*) from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000025a1');
  res := public.delete_fines(array[pg_temp.fid('DF-S2'), pg_temp.fid('DF-S3'), pg_temp.fid('DF-S5'), pg_temp.fid('DF-X1')], 'Same crossing entered three times');
  if (res->>'deleted')::int <> 4 or jsonb_array_length(res->'invoices') <> 2 or (res->>'credit')::numeric <> 10 then raise exception 'FAIL result %', res; end if;
  if exists (select 1 from public.fines where reference in ('DF-S2','DF-S3','DF-S5','DF-X1')) then raise exception 'FAIL rows still there'; end if;
  select * into ip from public.invoices where id = (select v::uuid from t25 where k = 'paid_inv');
  select * into io from public.invoices where id = (select v::uuid from t25 where k = 'open_inv');
  -- exactly what one Salik at 5.00 makes on its own invoice: 4.95 + VAT 0.05, the fee 0.95 taxable
  if (ip.status, ip.amount, ip.vat, ip.total, ip.taxable_amount) is distinct from ('open'::text, 4.95, 0.05, 5.00, 0.95) then raise exception 'FAIL paid invoice % % % %', ip.amount, ip.vat, ip.total, ip.taxable_amount; end if;
  if (io.status, io.amount, io.vat, io.total, io.taxable_amount) is distinct from ('open'::text, 4.95, 0.05, 5.00, 0.95) then raise exception 'FAIL open invoice % % %', io.amount, io.vat, io.total; end if;
  if ip.description not like 'salik-darb-parking · 1 charge(s): salik 1, 02 Oct 2026 to 02 Oct 2026' then raise exception 'FAIL description %', ip.description; end if;
  if io.description not like '1 charge(s): salik 1, 03 Oct 2026 to 03 Oct 2026' then raise exception 'FAIL description %', io.description; end if;
  -- the payment is untouched; its allocation follows the invoice
  if (select sum(amount) from public.allocations where invoice_id = ip.id) <> 5 then raise exception 'FAIL allocation not reduced'; end if;
  if (select amount from public.payments where id = pay) <> 15 or (select status from public.payments where id = pay) <> 'posted' then raise exception 'FAIL payment changed'; end if;
  if pg_temp.fp() <> (select v from t25 where k = 'fp') then raise exception 'FAIL payments, agreements or other entries changed'; end if;
  -- the agreement: paid the same, 15.00 less invoiced, so the customer is 15 better off (10 of it as credit from the paid fines)
  select * into rb from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000025a1';
  if rb.paid <> (select v::numeric from t25 where k = 'paid') or rb.balance <> (select v::numeric from t25 where k = 'bal') - 15 then raise exception 'FAIL balance %', rb; end if;
  -- the books: the invoice entries carry the new figures
  if pg_temp.gl(ip.id, '4200') <> 4.95 or pg_temp.gl(ip.id, '2200') <> 0.05 or pg_temp.gl(ip.id, '1100') <> -5 then raise exception 'FAIL invoice entry'; end if;
  if pg_temp.gl(io.id, '4200') <> 4.95 or pg_temp.gl(io.id, '1100') <> -5 then raise exception 'FAIL open invoice entry'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  -- history and the activity log keep the reason
  if (select count(*) from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000025a1') <> n_log + 1
     or not exists (select 1 from public.rental_events where rental_id = 'd0000000-0000-4000-8000-0000000025a1' and details like '%4 row(s) deleted%Same crossing entered three times') then raise exception 'FAIL history'; end if;
end $$;
reset role;
do $$ begin
  if (select count(*) from public.activity_log where entity = 'fines' and action = 'delete' and old_data::text like '%Same crossing entered three times%') <> 4 then raise exception 'FAIL activity log'; end if;
  if exists (select 1 from chk25 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk25 where result = 'PROBLEM'); end if;
end $$;

-- 5. the last row of the paid invoice: the invoice is voided, its allocation goes, the 15.00 is all credit
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare res jsonb; ip public.invoices; begin
  res := public.delete_fines(array[pg_temp.fid('DF-S1')], 'Test entry');
  select * into ip from public.invoices where id = (select v::uuid from t25 where k = 'paid_inv');
  if ip.status <> 'void' or exists (select 1 from public.allocations where invoice_id = ip.id) then raise exception 'FAIL not voided'; end if;
  if pg_temp.gl(ip.id, '1100') <> 0 or pg_temp.gl(ip.id, '4200') <> 0 then raise exception 'FAIL void invoice still in the books'; end if;
  if (select amount from public.payments where id = (select v::uuid from t25 where k = 'pay')) <> 15 then raise exception 'FAIL payment changed'; end if;
  if pg_temp.fp() <> (select v from t25 where k = 'fp') then raise exception 'FAIL other documents changed'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from chk25 where result = 'PROBLEM') then raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk25 where result = 'PROBLEM'); end if;
end $$;
rollback;
select 'delete fines ok';
