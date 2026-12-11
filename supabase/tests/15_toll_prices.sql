-- Salik and Darb price per crossing (20261211000003). Run after 01_behaviour.sql (reuses its users).
-- Every figure below is worked out by hand in the comments; VAT 5%.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create or replace function pg_temp.f(p_ref text) returns public.fines language sql as $$ select * from public.fines where reference = p_ref $$;
create or replace function pg_temp.gl(p_inv uuid, p_code text, out dr numeric, out cr numeric, out base numeric) language sql as $$
  select coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0), coalesce(sum(l.tax_base), 0)
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.source_type = 'invoice' and j.source_id = p_inv::text and j.status = 'posted' and j.reversal_of is null and a.code = p_code $$;
grant execute on function pg_temp.f(text), pg_temp.gl(uuid, text) to authenticated;

begin;
select pg_temp.as_user('admin@x.test'); set role authenticated;
update public.settings set vat_rate = 5, salik_fee = 1, fine_fee_pct = 10, salik_rate = null, darb_rate = null,
                           fines_invoice_from = '2000-01-01', invoice_fines_on_close = true;
insert into public.vehicles (id, plate_code, plate_number, make, model, price_includes_vat, salik_rate) values
  ('b0000000-0000-4000-8000-0000000000a1', 'TP', '50001', 'Hyundai', 'Sonata', true, 5),     -- car A: VAT inside, Salik 5
  ('b0000000-0000-4000-8000-0000000000b2', 'TP', '50002', 'Nissan', 'Patrol', false, 6),     -- car B: VAT on top, Salik 6
  ('b0000000-0000-4000-8000-0000000000c3', 'TP', '50003', 'Kia', 'K5', true, null);           -- car C: no price
insert into public.customers (id, full_name, phone) values ('c0000000-0000-4000-8000-0000000000a1', 'Toll Customer X', '0501110001');
insert into public.customers (id, full_name, phone, salik_rate, darb_rate) values
  ('c0000000-0000-4000-8000-0000000000b2', 'Toll Customer Y', '0501110002', 4.5, 3);         -- Y: own prices

-- R1: car A, customer X, 1-5 Oct. R2: car B, customer Y, 1-5 Oct. R3: car A, customer Y, 10-15 Oct with the agreement's own Salik 5.
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values
  ('d0000000-0000-4000-8000-0000000000a1', 'TP-R1', 'c0000000-0000-4000-8000-0000000000a1', 'b0000000-0000-4000-8000-0000000000a1', '2026-10-01 10:00+04', '2026-10-05 10:00+04', 100, 5),
  ('d0000000-0000-4000-8000-0000000000b2', 'TP-R2', 'c0000000-0000-4000-8000-0000000000b2', 'b0000000-0000-4000-8000-0000000000b2', '2026-10-01 10:00+04', '2026-10-05 10:00+04', 100, 5);
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate, salik_rate) values
  ('d0000000-0000-4000-8000-0000000000c3', 'TP-R3', 'c0000000-0000-4000-8000-0000000000b2', 'b0000000-0000-4000-8000-0000000000a1', '2026-10-10 10:00+04', '2026-10-15 10:00+04', 100, 5, 5);
do $$ begin
  if (select string_agg(ref || ':' || price_includes_vat, ',' order by ref) from public.rentals where ref like 'TP-R%') <> 'TP-R1:true,TP-R2:false,TP-R3:true' then
    raise exception 'FAIL setup: VAT basis from the car'; end if;
end $$;
-- hand over and return all three (no tolls yet, so nothing is invoiced on return)
update public.rentals set status = 'active' where ref in ('TP-R1', 'TP-R2');
update public.rentals set status = 'returned', odometer_in = odometer_out + 100, fuel_in = 'full', returned_at = end_at where ref in ('TP-R1', 'TP-R2');
update public.rentals set status = 'active' where ref = 'TP-R3';
update public.rentals set status = 'returned', odometer_in = odometer_out + 100, fuel_in = 'full', returned_at = end_at where ref = 'TP-R3';

insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount) values
  ('salik',        'TP-S1', 'TP', '50001', '2026-10-02 09:00+04', 4),    -- 5 incl. VAT: toll 4 + fee 0.95 + VAT 0.05
  ('salik',        'TP-S2', 'TP', '50001', '2026-10-02 18:00+04', 6),    -- peak toll 6 above the price 5: charged 6, no fee
  ('salik',        'TP-S3', 'TP', '50001', '2026-10-03 02:00+04', 0),    -- free crossing: not charged
  ('darb',         'TP-D1', 'TP', '50001', '2026-10-03 09:00+04', 4),    -- no Darb price anywhere: toll 4 + fee 1 + VAT 0.05
  ('traffic',      'TP-T1', 'TP', '50001', '2026-10-03 12:00+04', 600),  -- traffic fine: 600 + 10% = 60 + VAT 3
  ('mall_parking', 'TP-P1', 'TP', '50001', '2026-10-04 12:00+04', 20),   -- mall parking: 20 + fee 1 + VAT 0.05
  ('salik',        'TP-Y1', 'TP', '50002', '2026-10-02 09:00+04', 4),    -- customer Y's 4.5 beats car B's 6; VAT on top: 4 + 0.5 + 0.03
  ('darb',         'TP-Y2', 'TP', '50002', '2026-10-02 10:00+04', 4);    -- customer Y's Darb 3 is below the toll 4: charged 4
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount)
  select 'salik', 'TP-A' || g, 'TP', '50001', '2026-10-11 09:00+04'::timestamptz + make_interval(hours => g), 4 from generate_series(1, 10) g;  -- R3: 10 × 5

-- a user cannot write the price columns
update public.fines set fee_vat = 9, charge_rate = 9 where reference = 'TP-S1';
do $$ begin
  if (select fee_vat is not null or charge_rate is not null from public.fines where reference = 'TP-S1') then raise exception 'FAIL user wrote fee_vat'; end if;
end $$;
select public.match_fines();

do $$ declare f public.fines; begin
  f := pg_temp.f('TP-S1');
  if f.status <> 'charged' or f.rental_id <> 'd0000000-0000-4000-8000-0000000000a1' or (f.admin_fee, f.fee_vat, f.charge_rate) <> (0.95, 0.05, 5.00) then
    raise exception 'FAIL S1 % % % %', f.status, f.admin_fee, f.fee_vat, f.charge_rate; end if;
  f := pg_temp.f('TP-S2');
  if (f.admin_fee, f.fee_vat, f.charge_rate) <> (0, 0, 5.00) then raise exception 'FAIL S2 peak % %', f.admin_fee, f.fee_vat; end if;
  f := pg_temp.f('TP-S3');
  if f.admin_fee <> 0 or f.fee_vat is not null or f.charge_rate <> 5 then raise exception 'FAIL S3 free crossing % %', f.admin_fee, f.fee_vat; end if;
  f := pg_temp.f('TP-D1');
  if f.admin_fee <> 1 or f.fee_vat is not null or f.charge_rate is not null then raise exception 'FAIL D1 old rule % % %', f.admin_fee, f.fee_vat, f.charge_rate; end if;
  f := pg_temp.f('TP-T1');
  if f.admin_fee <> 60 or f.fee_vat is not null or f.charge_rate is not null then raise exception 'FAIL T1 fine fee'; end if;
  f := pg_temp.f('TP-P1');
  if f.admin_fee <> 1 or f.fee_vat is not null or f.charge_rate is not null then raise exception 'FAIL P1 mall parking'; end if;
  f := pg_temp.f('TP-Y1');
  if f.customer_id <> 'c0000000-0000-4000-8000-0000000000b2' or (f.admin_fee, f.charge_rate) <> (0.50, 4.50) or f.fee_vat is not null then
    raise exception 'FAIL Y1 customer price % % %', f.admin_fee, f.fee_vat, f.charge_rate; end if;
  f := pg_temp.f('TP-Y2');
  if (f.admin_fee, f.charge_rate) <> (0, 3.00) or f.fee_vat is not null then raise exception 'FAIL Y2 never below the toll'; end if;
  if (select count(*) from public.fines where reference like 'TP-A%' and rental_id = 'd0000000-0000-4000-8000-0000000000c3'
        and (admin_fee, fee_vat, charge_rate) = (0.95, 0.05, 5.00)) <> 10 then raise exception 'FAIL R3 agreement price beats customer'; end if;
end $$;

-- prices change: charged tolls not invoiced yet follow; a typed admin fee becomes a plain fee
update public.customers set salik_rate = 5.5 where id = 'c0000000-0000-4000-8000-0000000000b2';
do $$ declare f public.fines; begin
  f := pg_temp.f('TP-Y1');
  if (f.admin_fee, f.charge_rate) <> (1.50, 5.50) or f.fee_vat is not null then raise exception 'FAIL customer price change % %', f.admin_fee, f.charge_rate; end if;
  if (select count(*) from public.fines where reference like 'TP-A%' and charge_rate = 5) <> 10 then raise exception 'FAIL agreement price must still win'; end if;
end $$;
update public.vehicles set darb_rate = 7 where id = 'b0000000-0000-4000-8000-0000000000a1';
do $$ declare f public.fines; begin
  f := pg_temp.f('TP-D1');   -- 7 incl. VAT on toll 4: fee 3 → VAT 0.14, fee 2.86
  if (f.admin_fee, f.fee_vat, f.charge_rate) <> (2.86, 0.14, 7.00) then raise exception 'FAIL car Darb price % % %', f.admin_fee, f.fee_vat, f.charge_rate; end if;
end $$;
update public.vehicles set darb_rate = null where id = 'b0000000-0000-4000-8000-0000000000a1';
do $$ begin
  if (select (admin_fee, fee_vat, charge_rate) is distinct from (1.00, null::numeric, null::numeric) from public.fines where reference = 'TP-D1') then
    raise exception 'FAIL back to the old rule'; end if;
end $$;
update public.fines set admin_fee = 2 where reference = 'TP-Y2';
do $$ begin
  if (select (admin_fee, fee_vat, charge_rate) is distinct from (2.00, null::numeric, null::numeric) from public.fines where reference = 'TP-Y2') then
    raise exception 'FAIL typed admin fee'; end if;
  if not (select fee_typed from public.fines where reference = 'TP-Y2') then raise exception 'FAIL typed flag'; end if;
end $$;
update public.customers set salik_rate = 4.5, darb_rate = 3.5 where id = 'c0000000-0000-4000-8000-0000000000b2';
do $$ begin   -- the typed fee stays; Y1 goes back to 4.5
  if (select admin_fee from public.fines where reference = 'TP-Y2') <> 2 then raise exception 'FAIL typed fee was repriced'; end if;
  if (select (admin_fee, charge_rate) is distinct from (0.50, 4.50) from public.fines where reference = 'TP-Y1') then raise exception 'FAIL Y1 back to 4.5'; end if;
end $$;

-- invoices: one per agreement, VAT once per invoice
select public.invoice_fines();
do $$ declare i public.invoices; g record; begin
  -- R1: cost 4+6+0+4+600+20 = 634; fees on top 1+60+1 = 62 → VAT 3.10; fees with VAT inside 1.00 → VAT 0.05
  -- amount 634 + 62 + 1.00 − 0.05 = 696.95, VAT 3.15, total 700.10, taxable 62.95
  -- = what the customer was quoted: 5 + 6 + 0 + 5.05 + 663 + 21.05 = 700.10
  select * into i from public.invoices where rental_id = 'd0000000-0000-4000-8000-0000000000a1' and kind = 'fines';
  if (i.amount, i.vat, i.total, i.taxable_amount) <> (696.95, 3.15, 700.10, 62.95) then
    raise exception 'FAIL R1 invoice % % % %', i.amount, i.vat, i.total, i.taxable_amount; end if;
  if i.description not like '6 charge(s): darb 1, mall parking 1, salik 3, traffic 1,%' then raise exception 'FAIL description %', i.description; end if;
  if (select count(*) from public.fines where invoice_id = i.id) <> 6 then raise exception 'FAIL R1 fines linked'; end if;
  -- ledger: receivable 700.10 = income 696.95 + VAT 3.15 on a base of 62.95
  g := pg_temp.gl(i.id, '1100'); if g.dr <> 700.10 or g.cr <> 0 then raise exception 'FAIL R1 receivable %', g; end if;
  g := pg_temp.gl(i.id, '4200'); if g.cr <> 696.95 then raise exception 'FAIL R1 income %', g; end if;
  g := pg_temp.gl(i.id, '2200'); if g.cr <> 3.15 or g.base <> 62.95 then raise exception 'FAIL R1 VAT line %', g; end if;
  if exists (select 1 from public.vat_check() v where v.id = i.id and v.issue is not null) then raise exception 'FAIL R1 VAT check flags it'; end if;

  -- R2: Y1 4 + 0.50 (VAT on top), Y2 4 + 2 typed: amount 10.50, VAT round(2.50 × 5%) = 0.13 (0.125 rounds up), total 10.63
  select * into i from public.invoices where rental_id = 'd0000000-0000-4000-8000-0000000000b2' and kind = 'fines';
  if (i.amount, i.vat, i.total, i.taxable_amount) <> (10.50, 0.13, 10.63, 2.50) then
    raise exception 'FAIL R2 invoice % % % %', i.amount, i.vat, i.total, i.taxable_amount; end if;

  -- R3: 10 crossings at 5 incl. VAT = 50.00 exactly. VAT inside the 10.00 of fees = 0.48 (not 10 × 0.05 = 0.50)
  select * into i from public.invoices where rental_id = 'd0000000-0000-4000-8000-0000000000c3' and kind = 'fines';
  if (i.amount, i.vat, i.total, i.taxable_amount) <> (49.52, 0.48, 50.00, 9.52) then
    raise exception 'FAIL R3 invoice % % % %', i.amount, i.vat, i.total, i.taxable_amount; end if;
  g := pg_temp.gl(i.id, '2200'); if g.cr <> 0.48 or g.base <> 9.52 then raise exception 'FAIL R3 VAT line %', g; end if;
  if exists (select 1 from public.vat_check() v where v.id = i.id and v.issue is not null) then raise exception 'FAIL R3 VAT check flags it'; end if;
end $$;

-- invoiced tolls never change with the price; rental balances include the invoices
update public.vehicles set salik_rate = 9 where id = 'b0000000-0000-4000-8000-0000000000a1';
update public.settings set salik_rate = 9, darb_rate = 9;
do $$ begin
  if (select (admin_fee, fee_vat, charge_rate) is distinct from (0.95, 0.05, 5.00) from public.fines where reference = 'TP-S1') then raise exception 'FAIL invoiced toll repriced'; end if;
  if (select total from public.invoices where rental_id = 'd0000000-0000-4000-8000-0000000000a1' and kind = 'fines') <> 700.10 then raise exception 'FAIL invoice changed'; end if;
  if (select invoiced from public.rental_balances where rental_id = 'd0000000-0000-4000-8000-0000000000a1') <> 700.10 then raise exception 'FAIL rental balance'; end if;
end $$;
update public.settings set salik_rate = null, darb_rate = null;

-- R4: an open agreement on car C (no price): company price, then the agreement's price, then return invoices it
insert into public.rentals (id, ref, customer_id, vehicle_id, start_at, end_at, daily_rate, vat_rate) values
  ('d0000000-0000-4000-8000-0000000000d4', 'TP-R4', 'c0000000-0000-4000-8000-0000000000a1', 'b0000000-0000-4000-8000-0000000000c3', '2026-09-01 10:00+04', '2026-09-03 10:00+04', 100, 5);
update public.rentals set status = 'active' where ref = 'TP-R4';
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount) values ('salik', 'TP-C1', 'TP', '50003', '2026-09-02 09:00+04', 4);
select public.match_fines();
do $$ begin
  if (select (admin_fee, fee_vat, charge_rate) is distinct from (1.00, null::numeric, null::numeric) from public.fines where reference = 'TP-C1') then raise exception 'FAIL C1 old rule'; end if;
end $$;
update public.settings set salik_rate = 5;
do $$ begin
  if (select (admin_fee, fee_vat, charge_rate) is distinct from (0.95, 0.05, 5.00) from public.fines where reference = 'TP-C1') then raise exception 'FAIL C1 company price'; end if;
end $$;
update public.rentals set salik_rate = 8 where ref = 'TP-R4';      -- 8 incl. VAT on toll 4: fee 4 → VAT 0.19, fee 3.81
do $$ begin
  if (select (admin_fee, fee_vat, charge_rate) is distinct from (3.81, 0.19, 8.00) from public.fines where reference = 'TP-C1') then raise exception 'FAIL C1 agreement price'; end if;
end $$;
update public.vehicles set salik_rate = 10 where id = 'b0000000-0000-4000-8000-0000000000c3';
do $$ begin
  if (select charge_rate from public.fines where reference = 'TP-C1') <> 8 then raise exception 'FAIL C1 agreement must beat the car'; end if;
end $$;
update public.rentals set price_includes_vat = false where ref = 'TP-R4';   -- VAT on top now: fee 4, VAT added when invoiced
do $$ begin
  if (select (admin_fee, fee_vat) is distinct from (4.00, null::numeric) from public.fines where reference = 'TP-C1') then raise exception 'FAIL C1 VAT basis'; end if;
end $$;
update public.rentals set price_includes_vat = true where ref = 'TP-R4';
update public.rentals set status = 'returned', odometer_in = odometer_out + 10, fuel_in = 'full', returned_at = '2026-09-03 10:00+04' where ref = 'TP-R4';
do $$ declare i public.invoices; begin
  select * into i from public.invoices where rental_id = 'd0000000-0000-4000-8000-0000000000d4' and kind = 'fines';
  if i.id is null then raise exception 'FAIL return did not invoice the toll'; end if;
  if (i.amount, i.vat, i.total) <> (7.81, 0.19, 8.00) then raise exception 'FAIL R4 invoice % % %', i.amount, i.vat, i.total; end if;
end $$;

-- the ledger is still balanced
do $$ begin
  if (select coalesce(sum(debit), 0) - coalesce(sum(credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
       where j.status in ('posted','reversed')) <> 0 then raise exception 'FAIL ledger out of balance'; end if;
end $$;
reset role;

-- only admin, manager and accountant can reprice; the private functions are not callable
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin perform public.reprice_tolls(); raise exception 'FAIL agent reprice'; exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform private.reprice_tolls(null, null, null, true); raise exception 'FAIL private callable'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ begin
  if public.reprice_tolls() <> 0 then raise exception 'FAIL nothing left to reprice'; end if;
end $$;
reset role;
-- a past rental (before the ERP): customer, then car, price; VAT basis from the car (car B: on top)
insert into public.past_rentals (ref, customer_id, vehicle_id, from_at, to_at) values
  ('TP-OLD', 'c0000000-0000-4000-8000-0000000000a1', 'b0000000-0000-4000-8000-0000000000b2', '2026-08-01 00:00+04', '2026-08-03 23:59+04');
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount) values ('salik', 'TP-OLD1', 'TP', '50002', '2026-08-02 09:00+04', 4);
select private.match_fines_core();
do $$ begin
  if (select (status, admin_fee, fee_vat, charge_rate) is distinct from ('charged'::text, 2.00, null::numeric, 6.00) from public.fines where reference = 'TP-OLD1') then
    raise exception 'FAIL past rental price'; end if;
end $$;
rollback;
select 'TOLL PRICE TESTS PASSED';
