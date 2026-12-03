-- =====================================================================
-- Anamira ERP: read-only role for AI reports  (v3.8)
-- =====================================================================
-- Run once in the SQL Editor before turning on the daily WhatsApp report.
--
-- What it does
--   * Creates a schema "ai_reports" holding 7 summary views.
--   * Creates a role "ai_reader" that can SELECT those views and nothing
--     else: no access to the public schema, no writes, no functions,
--     and the report function reads in a read-only transaction with a
--     15-second limit.
--   * ai_reader has NO password and cannot log in from outside. The daily
--     report function switches to it ("set local role ai_reader") inside a
--     read-only transaction before reading anything.
--   * The views leave out ID/passport numbers, licence numbers, phones,
--     emails, addresses, staff records, the activity log and logins.
--
-- How to switch it off at any time
--   select cron.unschedule('anamira-daily-whatsapp');   -- stop the daily send
--   drop schema ai_reports cascade; drop role ai_reader; -- remove completely
-- =====================================================================

begin;

-- 1. The role: no login, no password.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ai_reader') then
    create role ai_reader nologin
      nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
  end if;
end $$;
alter role ai_reader nologin;
-- the owner login (used by the report function) may switch into it
grant ai_reader to postgres;

-- 2. Make sure it can't touch the real tables, even by accident.
revoke all on all tables    in schema public from ai_reader;
revoke all on all sequences in schema public from ai_reader;
revoke all on all functions in schema public from ai_reader;
revoke usage on schema public from ai_reader;

-- 3. Report schema. Views run as their owner (postgres), so they read past
--    RLS; that is why each view lists only the columns a report needs.
create schema if not exists ai_reports;
revoke all on schema ai_reports from public;
grant usage on schema ai_reports to ai_reader;

-- Fleet: one row per car, with paper expiry warnings.
create or replace view ai_reports.fleet_status as
select trim(v.emirate || ' ' || v.plate_code || ' ' || v.plate_number) as plate,
       v.make, v.model, v.year, v.category, v.status,
       v.daily_rate, v.odometer,
       v.insurance_expiry,    (v.insurance_expiry    - current_date) as insurance_days_left,
       v.registration_expiry, (v.registration_expiry - current_date) as registration_days_left
  from public.vehicles v;

-- Open rentals (booked = reserved, active = car out), with money position.
create or replace view ai_reports.open_rentals as
select r.ref, c.full_name as customer,
       trim(v.plate_code || ' ' || v.plate_number) as plate, v.make || ' ' || v.model as car,
       r.status, r.start_at, r.end_at,
       (r.status = 'active' and r.end_at < now())                as overdue,
       greatest(0, (current_date - r.end_at::date))              as days_overdue,
       r.total, coalesce(p.paid, 0)::numeric(12,2) as paid,
       (r.total + coalesce(i.invoiced, 0) - coalesce(p.paid, 0))::numeric(12,2) as balance,
       coalesce(p.deposit_held, 0)::numeric(12,2) as deposit_held
  from public.rentals r
  join public.customers c on c.id = r.customer_id
  join public.vehicles  v on v.id = r.vehicle_id
  left join (select rental_id,
                    sum(case kind when 'payment' then amount_base when 'refund' then -amount_base else 0 end) as paid,
                    sum(case kind when 'deposit' then amount_base when 'deposit_return' then -amount_base else 0 end) as deposit_held
               from public.payments where rental_id is not null and status = 'posted' group by rental_id) p on p.rental_id = r.id
  left join (select rental_id, sum(total) as invoiced
               from public.invoices where status = 'open' and rental_id is not null group by rental_id) i on i.rental_id = r.id
 where r.status in ('booked','active');

-- Returned rentals that still owe money or still hold a deposit.
create or replace view ai_reports.returned_unsettled as
select r.ref, c.full_name as customer,
       trim(v.plate_code || ' ' || v.plate_number) as plate,
       r.returned_at, r.total, coalesce(p.paid, 0)::numeric(12,2) as paid,
       coalesce(i.invoiced, 0)::numeric(12,2) as invoiced,
       (r.total + coalesce(i.invoiced, 0) - coalesce(p.paid, 0))::numeric(12,2) as balance,
       coalesce(p.deposit_held, 0)::numeric(12,2) as deposit_held
  from public.rentals r
  join public.customers c on c.id = r.customer_id
  join public.vehicles  v on v.id = r.vehicle_id
  left join (select rental_id,
                    sum(case kind when 'payment' then amount_base when 'refund' then -amount_base else 0 end) as paid,
                    sum(case kind when 'deposit' then amount_base when 'deposit_return' then -amount_base else 0 end) as deposit_held
               from public.payments where rental_id is not null and status = 'posted' group by rental_id) p on p.rental_id = r.id
  left join (select rental_id, sum(total) as invoiced
               from public.invoices where status = 'open' and rental_id is not null group by rental_id) i on i.rental_id = r.id
 where r.status = 'returned'
   and ((r.total + coalesce(i.invoiced, 0) - coalesce(p.paid, 0)) > 0 or coalesce(p.deposit_held, 0) > 0);

-- Money in/out per day, last 90 days, posted payments only.
create or replace view ai_reports.daily_cash as
select (p.paid_at at time zone 'Asia/Dubai')::date as day, p.kind, p.method,
       count(*) as count, sum(p.amount_base)::numeric(12,2) as amount_aed
  from public.payments p
 where p.status = 'posted'
   and p.paid_at >= now() - interval '90 days'
 group by 1, 2, 3;

-- Fines/Salik not yet closed, per car.
create or replace view ai_reports.open_fines as
select trim(f.plate_code || ' ' || f.plate_number) as plate, f.kind, f.status,
       count(*) as count, sum(f.amount + f.admin_fee)::numeric(12,2) as amount_aed,
       min(f.occurred_at) as oldest, max(f.occurred_at) as newest
  from public.fines f
 where f.status in ('new','charged','unmatched')
 group by 1, 2, 3;

-- Open invoices (fines, damage, fuel, other).
create or replace view ai_reports.open_invoices as
select i.ref, c.full_name as customer, i.kind, i.issued_on, i.due_on,
       (i.due_on is not null and i.due_on < current_date) as past_due,
       i.total
  from public.invoices i
  join public.customers c on c.id = i.customer_id
 where i.status = 'open';

-- Cars in the workshop.
create or replace view ai_reports.open_maintenance as
select trim(v.plate_code || ' ' || v.plate_number) as plate, v.make || ' ' || v.model as car,
       m.kind, m.description, m.vendor, m.cost, m.opened_on,
       (current_date - m.opened_on) as days_open
  from public.maintenance m
  join public.vehicles v on v.id = m.vehicle_id
 where m.status = 'open';

grant select on all tables in schema ai_reports to ai_reader;

-- Hide these views from the app's own API (anon/authenticated never see them).
revoke all on all tables in schema ai_reports from anon, authenticated;

commit;

-- Quick self-test (each must fail with "permission denied"):
--   begin; set local role ai_reader; select * from public.customers limit 1; rollback;
--   begin; set local role ai_reader; update public.vehicles set status = 'available'; rollback;
