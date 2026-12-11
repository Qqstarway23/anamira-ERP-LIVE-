-- Salik and Darb price per crossing (v3.13).
--
-- Before: every Salik / Darb crossing was charged the real toll + one admin fee from Settings (salik_fee), VAT on the fee.
-- Now a price per crossing can be set for Salik and for Darb on:
--   the agreement (rentals)  >  the customer  >  the car (vehicles)  >  the company (settings)
-- The first one set wins. None set = the old rule (real toll + Settings admin fee, VAT added on the fee).
--
-- With a price per crossing P and a real toll T (from the statement):
--   * the customer pays P for the crossing, never less than T (so a peak toll above the price is still recovered);
--   * a free crossing (T = 0, e.g. Salik at night, Darb after the daily cap) is not charged;
--   * the part above the toll (P − T) is the company's fee: the toll is passed on at cost without VAT, the fee carries VAT.
--     When the agreement's price includes VAT (else the car's), VAT is inside P: fee_vat = (P − T) × r / (100 + r),
--     admin_fee = (P − T) − fee_vat. Otherwise VAT is added on top of the fee, as before.
-- fines.charge_rate keeps P, fines.fee_vat keeps the VAT inside the fee (null = VAT added on top when invoiced).
--
-- Fines invoices compute VAT once per invoice so the total is exactly what the customer was quoted:
--   VAT = round(fees on top × r / 100) + round(fees with VAT inside × r / (100 + r)).
-- Charged tolls that are not invoiced yet follow price changes (agreement, customer, car or company);
-- invoiced ones never change. Safe to run more than once.

-- ───────────────────────── prices ─────────────────────────
alter table public.settings  add column if not exists salik_rate numeric(12,2) check (salik_rate is null or salik_rate between 0 and 1000);
alter table public.settings  add column if not exists darb_rate  numeric(12,2) check (darb_rate  is null or darb_rate  between 0 and 1000);
alter table public.vehicles  add column if not exists salik_rate numeric(12,2) check (salik_rate is null or salik_rate between 0 and 1000);
alter table public.vehicles  add column if not exists darb_rate  numeric(12,2) check (darb_rate  is null or darb_rate  between 0 and 1000);
alter table public.customers add column if not exists salik_rate numeric(12,2) check (salik_rate is null or salik_rate between 0 and 1000);
alter table public.customers add column if not exists darb_rate  numeric(12,2) check (darb_rate  is null or darb_rate  between 0 and 1000);
alter table public.rentals   add column if not exists salik_rate numeric(12,2) check (salik_rate is null or salik_rate between 0 and 1000);
alter table public.rentals   add column if not exists darb_rate  numeric(12,2) check (darb_rate  is null or darb_rate  between 0 and 1000);
alter table public.fines     add column if not exists charge_rate numeric(12,2);
alter table public.fines     add column if not exists fee_vat     numeric(12,2) check (fee_vat is null or fee_vat >= 0);
alter table public.fines     add column if not exists fee_typed   boolean not null default false;

-- rentals and vehicles allow updates column by column (20261118000003_security.sql)
grant update (salik_rate, darb_rate) on public.rentals to authenticated;
grant update (salik_rate, darb_rate) on public.vehicles to authenticated;

comment on column public.fines.charge_rate is 'Salik / Darb price per crossing used for this toll (null = real toll + Settings admin fee)';
comment on column public.fines.fee_vat is 'VAT inside the admin fee when the price per crossing includes VAT (null = VAT added on top when invoiced)';
comment on column public.fines.fee_typed is 'The admin fee was typed by hand: price changes leave it alone';

-- ───────────────────────── what one toll or fine costs the customer ─────────────────────────
create or replace function private.toll_price(p_kind text, p_amount numeric, p_vehicle uuid, p_rental uuid, p_customer uuid,
                                              out admin_fee numeric, out fee_vat numeric, out charge_rate numeric)
language plpgsql stable security definer set search_path = '' as $$
declare s public.settings; r public.rentals; c public.customers; v public.vehicles; g numeric; incl boolean; vr numeric;
begin
  select * into s from public.settings limit 1;
  fee_vat := null; charge_rate := null;
  if p_kind not in ('salik','darb','mall_parking') then
    admin_fee := round(coalesce(p_amount, 0) * coalesce(s.fine_fee_pct, 0) / 100, 2);
    return;
  end if;
  if p_kind in ('salik','darb') then
    select * into r from public.rentals where id = p_rental;
    select * into c from public.customers where id = coalesce(r.customer_id, p_customer);
    select * into v from public.vehicles where id = p_vehicle;
    charge_rate := case p_kind when 'salik' then coalesce(r.salik_rate, c.salik_rate, v.salik_rate, s.salik_rate)
                                            else coalesce(r.darb_rate, c.darb_rate, v.darb_rate, s.darb_rate) end;
  end if;
  if charge_rate is null then
    admin_fee := coalesce(s.salik_fee, 0);           -- the old rule
    return;
  end if;
  if coalesce(p_amount, 0) <= 0 then
    admin_fee := 0;                                  -- free crossing: not charged
    return;
  end if;
  g := greatest(charge_rate - p_amount, 0);
  incl := coalesce(r.price_includes_vat, v.price_includes_vat, s.prices_include_vat, true);
  if incl then
    vr := coalesce(s.vat_rate, 0);
    fee_vat := round(g * vr / (100 + vr), 2);
    admin_fee := g - fee_vat;
  else
    admin_fee := g;
  end if;
end $$;

-- fee_vat, charge_rate and fee_typed are written only by the pricing above. Typing an admin fee by hand makes it a plain
-- fee (VAT added on top when invoiced), like before, and later price changes leave it alone.
create or replace function private.fines_price_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('anamira.toll_price', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    new.fee_vat := null; new.charge_rate := null; new.fee_typed := false;
  elsif new.admin_fee is distinct from old.admin_fee then
    new.fee_vat := null; new.charge_rate := null; new.fee_typed := true;
  else
    new.fee_vat := old.fee_vat; new.charge_rate := old.charge_rate; new.fee_typed := old.fee_typed;
  end if;
  return new;
end $$;
drop trigger if exists fines_price_guard on public.fines;
create trigger fines_price_guard before insert or update on public.fines for each row execute function private.fines_price_guard();

-- Same as 20261211000002 (past rentals), with the fee from private.toll_price().
create or replace function private.match_fines_core() returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; f record; v uuid; r_id uuid; c_id uuid; m_emp uuid; p_id uuid; tp record;
begin
  perform set_config('anamira.toll_price', 'on', true);
  for f in select * from public.fines where status in ('new','unmatched') for update loop
    v := private.fine_vehicle(f.plate_code, f.plate_number); r_id := null; c_id := null; m_emp := null; p_id := null;
    if v is null then
      update public.fines set status = 'unmatched' where id = f.id;
    else
      select l.rental_id, l.customer_id into r_id, c_id from private.rental_legs(v) l
       where f.occurred_at >= l.from_at and f.occurred_at <= l.to_at
       order by l.from_at desc limit 1;
      if r_id is null then
        select pr.id, pr.customer_id into p_id, c_id from public.past_rentals pr
         where pr.vehicle_id = v and f.occurred_at >= pr.from_at and f.occurred_at <= pr.to_at
         order by pr.from_at desc limit 1;
      end if;
      if r_id is not null or p_id is not null then
        select * into tp from private.toll_price(f.kind, f.amount, v, r_id, c_id);
        update public.fines set vehicle_id = v, rental_id = r_id, past_rental_id = p_id, customer_id = c_id, employee_id = null, status = 'charged',
               admin_fee = tp.admin_fee, fee_vat = tp.fee_vat, charge_rate = tp.charge_rate, fee_typed = false
         where id = f.id;
      else
        select mv.employee_id into m_emp from public.movements mv
         where mv.vehicle_id = v and f.occurred_at >= mv.out_at and f.occurred_at <= coalesce(mv.in_at, now())
         order by mv.out_at desc limit 1;
        if m_emp is not null then
          update public.fines set vehicle_id = v, employee_id = m_emp, rental_id = null, past_rental_id = null, customer_id = null,
                 status = 'employee', admin_fee = 0, fee_vat = null, charge_rate = null, fee_typed = false where id = f.id;
        else
          update public.fines set vehicle_id = v, past_rental_id = null, status = 'company', admin_fee = 0, fee_vat = null, charge_rate = null, fee_typed = false where id = f.id;
        end if;
      end if;
    end if;
    n := n + 1;
  end loop;
  perform set_config('anamira.toll_price', '', true);
  return n;
end $$;

-- Charged Salik / Darb not invoiced yet (and no fee typed by hand): bring the price up to date. Returns how many tolls changed.
create or replace function private.reprice_tolls(p_rental uuid default null, p_customer uuid default null, p_vehicle uuid default null, p_all boolean default false)
returns int language plpgsql security definer set search_path = '' as $$
declare n int := 0; f record; tp record;
begin
  perform set_config('anamira.toll_price', 'on', true);
  for f in select * from public.fines x
            where x.status = 'charged' and x.invoice_id is null and x.kind in ('salik','darb') and not x.fee_typed
              and (p_all or x.rental_id = p_rental or x.customer_id = p_customer or x.vehicle_id = p_vehicle)
            for update loop
    select * into tp from private.toll_price(f.kind, f.amount, f.vehicle_id, f.rental_id, f.customer_id);
    if (tp.admin_fee, tp.fee_vat, tp.charge_rate) is distinct from (f.admin_fee, f.fee_vat, f.charge_rate) then
      update public.fines set admin_fee = tp.admin_fee, fee_vat = tp.fee_vat, charge_rate = tp.charge_rate where id = f.id;
      n := n + 1;
    end if;
  end loop;
  perform set_config('anamira.toll_price', '', true);
  return n;
end $$;

create or replace function public.reprice_tolls() returns int
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role('admin','manager','accountant') then
    raise exception 'Only admin, manager or accountant can update toll prices';
  end if;
  return private.reprice_tolls(null, null, null, true);
end $$;

create or replace function private.toll_price_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  case tg_table_name
    when 'rentals'   then perform private.reprice_tolls(new.id, null, null, false);
    when 'customers' then perform private.reprice_tolls(null, new.id, null, false);
    when 'vehicles'  then perform private.reprice_tolls(null, null, new.id, false);
    else perform private.reprice_tolls(null, null, null, true);
  end case;
  return null;
end $$;
drop trigger if exists rentals_toll_price on public.rentals;
create trigger rentals_toll_price after update of salik_rate, darb_rate, price_includes_vat on public.rentals
  for each row when ((old.salik_rate, old.darb_rate, old.price_includes_vat) is distinct from (new.salik_rate, new.darb_rate, new.price_includes_vat))
  execute function private.toll_price_changed();
drop trigger if exists customers_toll_price on public.customers;
create trigger customers_toll_price after update of salik_rate, darb_rate on public.customers
  for each row when ((old.salik_rate, old.darb_rate) is distinct from (new.salik_rate, new.darb_rate))
  execute function private.toll_price_changed();
drop trigger if exists vehicles_toll_price on public.vehicles;
create trigger vehicles_toll_price after update of salik_rate, darb_rate, price_includes_vat on public.vehicles
  for each row when ((old.salik_rate, old.darb_rate, old.price_includes_vat) is distinct from (new.salik_rate, new.darb_rate, new.price_includes_vat))
  execute function private.toll_price_changed();
drop trigger if exists settings_toll_price on public.settings;
create trigger settings_toll_price after update of salik_rate, darb_rate on public.settings
  for each row when ((old.salik_rate, old.darb_rate) is distinct from (new.salik_rate, new.darb_rate))
  execute function private.toll_price_changed();

-- ───────────────────────── fines invoices ─────────────────────────
-- One invoice for the given fines (all of one customer and agreement, charged, not invoiced).
-- amount = tolls and fines at cost + fees before VAT; VAT on the fees only, worked out once for the whole invoice.
create or replace function private.fines_invoice(p_ids uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare g record; rate numeric; vx numeric; vi numeric; inv uuid; kinds text;
begin
  select coalesce(vat_rate, 0) into rate from public.settings limit 1;
  rate := coalesce(rate, 0);
  select min(f.customer_id::text)::uuid as customer_id, min(f.rental_id::text)::uuid as rental_id, count(*) as cnt,
         count(distinct f.customer_id) as ncust, count(distinct coalesce(f.rental_id::text, '-')) as nrent,
         coalesce(sum(f.amount), 0) as cost,
         coalesce(sum(f.admin_fee) filter (where f.fee_vat is null), 0) as fee_top,
         coalesce(sum(f.admin_fee + f.fee_vat) filter (where f.fee_vat is not null), 0) as fee_in,
         min(f.occurred_at) as first_at, max(f.occurred_at) as last_at
    into g
    from public.fines f where f.id = any(p_ids);
  if g.cnt = 0 then return null; end if;
  if g.ncust <> 1 or g.nrent <> 1 then raise exception 'A fines invoice is for one customer and one agreement'; end if;
  select string_agg(format('%s %s', replace(k.kind, '_', ' '), k.n), ', ' order by k.kind) into kinds
    from (select f.kind, count(*) as n from public.fines f where f.id = any(p_ids) group by f.kind) k;
  vx := round(g.fee_top * rate / 100, 2);
  vi := round(g.fee_in * rate / (100 + rate), 2);
  insert into public.invoices (customer_id, rental_id, kind, description, amount, vat, vat_treatment, vat_rate, taxable_amount)
  values (g.customer_id, g.rental_id, 'fines',
          format('%s charge(s): %s, %s to %s', g.cnt, kinds,
                 to_char(g.first_at at time zone 'Asia/Dubai', 'DD Mon YYYY'), to_char(g.last_at at time zone 'Asia/Dubai', 'DD Mon YYYY')),
          g.cost + g.fee_top + g.fee_in - vi, vx + vi, 'manual', rate, g.fee_top + g.fee_in - vi)
  returning id into inv;
  update public.fines set invoice_id = inv where id = any(p_ids);
  return inv;
end $$;

create or replace function private.invoice_pending_fines(p_rental uuid default null) returns int
language plpgsql security definer set search_path = '' as $$
declare g record; n int := 0; since date;
begin
  select fines_invoice_from into since from public.settings limit 1;
  for g in
    select array_agg(f.id) as ids
      from public.fines f
     where f.status = 'charged' and f.invoice_id is null and f.customer_id is not null
       and (p_rental is null or f.rental_id = p_rental)
       and f.occurred_at >= (coalesce(since, '2000-01-01')::timestamp at time zone 'Asia/Dubai')
     group by f.customer_id, f.rental_id
  loop
    perform private.fines_invoice(g.ids);
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.invoice_selected_fines(p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare g record; n int := 0;
begin
  if not private.has_role('admin','manager','accountant') then
    raise exception 'Only admin, manager or accountant can create invoices';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 then raise exception 'Pick at least one fine'; end if;
  if cardinality(p_ids) > 1000 then raise exception 'Pick at most 1000 fines at a time'; end if;
  for g in
    select array_agg(f.id) as ids
      from public.fines f
     where f.id = any(p_ids) and f.status = 'charged' and f.invoice_id is null and f.customer_id is not null
     group by f.customer_id, f.rental_id
  loop
    perform private.fines_invoice(g.ids);
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function private.toll_price(text, numeric, uuid, uuid, uuid), private.fines_price_guard(), private.reprice_tolls(uuid, uuid, uuid, boolean),
  private.toll_price_changed(), private.fines_invoice(uuid[]) from public, anon, authenticated;
revoke all on function public.reprice_tolls() from public, anon;
grant execute on function public.reprice_tolls() to authenticated;
