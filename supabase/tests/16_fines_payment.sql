-- "Fines · salik-darb-parking" at Take payment (20261211000004). Run after 06_team_access.sql (reuses its users).
-- VAT 5%. Car A: price includes VAT, Salik 5 per crossing, so one Salik of toll 4 = 5.00 (VAT 0.05 inside the fee of 1).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create or replace function pg_temp.gl(p_inv uuid, p_code text, out dr numeric, out cr numeric) language sql as $$
  select coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0)
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.source_type = 'invoice' and j.source_id = p_inv::text and j.status = 'posted' and j.reversal_of is null and a.code = p_code $$;
create or replace function pg_temp.fid(p_ref text) returns uuid language sql as $$ select id from public.fines where reference = p_ref $$;
grant execute on function pg_temp.gl(uuid, text), pg_temp.fid(text) to authenticated;

begin;
select pg_temp.as_user('admin@x.test'); set role authenticated;
update public.settings set vat_rate = 5, salik_fee = 1, fine_fee_pct = 10, salik_rate = null, darb_rate = null,
                           fines_invoice_from = '2000-01-01', invoice_fines_on_close = true;
insert into public.vehicles (id, plate_code, plate_number, make, model, price_includes_vat, salik_rate) values
  ('b0000000-0000-4000-8000-0000000016a1', 'FP', '60001', 'Hyundai', 'Sonata', true, 5);
insert into public.customers (id, full_name, phone) values ('c0000000-0000-4000-8000-0000000016a1', 'Fines Payer', '0501116001');
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values
  ('d0000000-0000-4000-8000-0000000016a1', 'FP-R1', 'c0000000-0000-4000-8000-0000000016a1', 'b0000000-0000-4000-8000-0000000016a1', '2026-10-01 10:00+04', '2026-10-05 10:00+04', 100, 5);
update public.rentals set status = 'active' where ref = 'FP-R1';
reset role;
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount) values
  ('salik', 'FP-S1', 'FP', '60001', '2026-10-02 09:00+04', 4),
  ('salik', 'FP-S2', 'FP', '60001', '2026-10-02 18:00+04', 4),
  ('salik', 'FP-S3', 'FP', '60001', '2026-10-03 09:00+04', 4);
select private.match_fines_core();
select pg_temp.as_user('admin@x.test'); set role authenticated;

-- nothing picked and no amount: refused
do $$ begin
  perform public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', '{}', 0);
  raise exception 'FAIL empty fines payment accepted';
exception when others then if sqlerrm not like 'Pick the fines%' then raise; end if; end $$;
-- bad method: refused
do $$ begin
  perform public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', '{}', 10, false, '', 'crypto');
  raise exception 'FAIL bad method accepted';
exception when others then if sqlerrm not like 'Pick how%' then raise; end if; end $$;

-- two recorded Salik (10.00) + 20.00 typed by hand without VAT = 30.00 paid
do $$
declare res jsonb; b0 record; b1 record; inv1 public.invoices; inv2 public.invoices; p public.payments;
begin
  select * into b0 from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000016a1';
  res := public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', array[pg_temp.fid('FP-S1'), pg_temp.fid('FP-S2')], 20, false, '', 'card', 'front desk');
  if (res->>'total')::numeric <> 30 or jsonb_array_length(res->'invoices') <> 2 then raise exception 'FAIL result %', res; end if;
  select * into inv1 from public.invoices where ref = res->'invoices'->>0;
  select * into inv2 from public.invoices where ref = res->'invoices'->>1;
  if (inv1.kind, inv1.amount, inv1.vat, inv1.total) is distinct from ('fines'::text, 9.90, 0.10, 10.00) then raise exception 'FAIL recorded fines invoice % % %', inv1.amount, inv1.vat, inv1.total; end if;
  if inv1.description not like 'salik-darb-parking · 2 charge(s)%' then raise exception 'FAIL recorded description %', inv1.description; end if;
  if (inv2.kind, inv2.description, inv2.amount, inv2.vat, inv2.total) is distinct from ('fines'::text, 'salik-darb-parking'::text, 20.00, 0.00, 20.00) then
    raise exception 'FAIL typed invoice % % %', inv2.description, inv2.amount, inv2.vat; end if;
  select * into p from public.payments where ref = res->>'payment';
  if (p.kind, p.method, p.amount, p.rental_id) is distinct from ('payment'::text, 'card'::text, 30.00, 'd0000000-0000-4000-8000-0000000016a1'::uuid) then raise exception 'FAIL payment'; end if;
  if p.note not like 'Fines: salik-darb-parking · INV-%front desk' then raise exception 'FAIL payment note %', p.note; end if;
  if (select sum(amount) from public.allocations where payment_id = p.id) <> 30 then raise exception 'FAIL allocations'; end if;
  if (select count(*) from public.fines where invoice_id = inv1.id) <> 2 then raise exception 'FAIL fines not linked to the invoice'; end if;
  -- the balance: invoiced and paid both grow by 30, so what the customer owes does not change
  select * into b1 from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000016a1';
  if b1.invoiced - b0.invoiced <> 30 or b1.paid - b0.paid <> 30 or b1.balance <> b0.balance then raise exception 'FAIL balance % → %', b0, b1; end if;
  -- the books: fines income (4200) gets the amounts before VAT, VAT output the VAT, receivable the totals
  if (pg_temp.gl(inv1.id, '4200')).cr <> 9.90 or (pg_temp.gl(inv2.id, '4200')).cr <> 20.00 then raise exception 'FAIL fines income'; end if;
  if (pg_temp.gl(inv1.id, '2200')).cr <> 0.10 or (pg_temp.gl(inv2.id, '2200')).cr <> 0 then raise exception 'FAIL VAT output'; end if;
  if (pg_temp.gl(inv1.id, '1100')).dr + (pg_temp.gl(inv2.id, '1100')).dr <> 30 then raise exception 'FAIL receivable'; end if;
end $$;

-- the same fine again: refused, nothing saved
do $$ begin
  perform public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', array[pg_temp.fid('FP-S1')], 0);
  raise exception 'FAIL fine invoiced twice';
exception when others then if sqlerrm not like 'Some of the picked fines%' then raise; end if; end $$;

-- typed amount with VAT inside: 21.00 = 20.00 + VAT 1.00
do $$ declare res jsonb; i public.invoices; begin
  res := public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', '{}', 21, true, 'parking mall', 'cash');
  select * into i from public.invoices where ref = res->'invoices'->>0;
  if (i.description, i.amount, i.vat, i.total) is distinct from ('parking mall'::text, 20.00, 1.00, 21.00) then raise exception 'FAIL VAT inside % %', i.amount, i.vat; end if;
end $$;

-- return: only the Salik not paid yet (FP-S3, 5.00) is invoiced, the paid ones are not invoiced again
update public.rentals set status = 'returned', returned_at = end_at, odometer_in = coalesce(odometer_out, 0) + 100, fuel_in = 'full' where ref = 'FP-R1';
do $$ begin
  if (select count(*) from public.invoices where rental_id = 'd0000000-0000-4000-8000-0000000016a1' and kind = 'fines') <> 4 then raise exception 'FAIL invoices after return'; end if;
  if (select i.total from public.invoices i join public.fines f on f.invoice_id = i.id where f.reference = 'FP-S3') <> 5.00 then raise exception 'FAIL return invoice'; end if;
  if (select count(distinct invoice_id) from public.fines where reference like 'FP-S%') <> 2 then raise exception 'FAIL fines invoiced twice'; end if;
end $$;
reset role;

-- a team member: needs "edit" on Payments
update public.profiles set access = '{"rentals":"view","payments":"view"}' where email = 'staff@x.test';
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ begin
  perform public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', '{}', 5);
  raise exception 'FAIL team member without payments edit took a fines payment';
exception when others then if sqlerrm not like 'You do not have access%' then raise; end if; end $$;
reset role;
update public.profiles set access = '{"rentals":"view","payments":"edit"}' where email = 'staff@x.test';
select pg_temp.as_user('staff@x.test'); set role authenticated;
do $$ begin
  if (public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', '{}', 5)->>'total')::numeric <> 5 then raise exception 'FAIL team member with payments edit'; end if;
end $$;
-- not signed in: no access
reset role;
select pg_temp.as_user(null); set role anon;
do $$ begin
  perform public.take_fines_payment('d0000000-0000-4000-8000-0000000016a1', '{}', 5);
  raise exception 'FAIL anon';
exception when insufficient_privilege then null; end $$;
reset role;
rollback;
select 'FINES PAYMENT TESTS PASSED';
