-- Anamira Car Rental v3.2: VAT-inclusive and VAT-exclusive prices.
--
--   * Car prices and tariff cards say whether their price already includes VAT (the default, because most prices
--     are quoted VAT-inclusive: a Hyundai Sonata at AED 170 a day is AED 161.90 + AED 8.10 VAT).
--   * Each rental agreement keeps that choice (price_includes_vat). Its subtotal is always the amount before VAT,
--     its vat the VAT and its total what the customer pays, so invoices, the ledger and the VAT return need no
--     other change.
--   * Invoices, supplier bills and expenses get a VAT treatment: inclusive, exclusive, none, or manual (amount and
--     VAT typed separately, which is how every existing document was entered). The database splits the amount.
--   * Fines invoices: the VAT return's box 1 base is now the admin fee only. Fines and tolls are passed on at cost,
--     outside the scope of VAT, and no longer inflate the standard-rated sales.
--   * VAT check: one list of every rental, invoice, bill and expense with its VAT treatment, and the ones where
--     VAT looks wrong (for example 5% added on top of a price that already includes it). vat_fix() corrects one.
--
-- Safe to run more than once. It adds columns, rules and functions and never deletes rows. Existing documents keep
-- their amounts: rentals are marked "VAT added on top" (how they were calculated) and invoices, bills and expenses
-- are marked by what their numbers show. Nothing is corrected here: that is anamira-v3.2-vat-fix.sql, after review.

-- ───────────────────────── where a price says whether it includes VAT ─────────────────────────
alter table public.settings      add column if not exists prices_include_vat boolean not null default true;
-- New cars and tariff cards start with the company setting (Settings → "Car prices include VAT").
create or replace function private.default_price_includes_vat() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.prices_include_vat from public.settings s limit 1), true) $$;
revoke all on function private.default_price_includes_vat() from public, anon;
grant execute on function private.default_price_includes_vat() to authenticated;
alter table public.vehicles      add column if not exists price_includes_vat boolean not null default private.default_price_includes_vat();
alter table public.tariff_cards  add column if not exists price_includes_vat boolean not null default private.default_price_includes_vat();

-- Rental agreements: the existing ones were calculated with VAT on top, so they are marked that way.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'rentals' and column_name = 'price_includes_vat') then
    alter table public.rentals add column price_includes_vat boolean not null default false;
    alter table public.rentals alter column price_includes_vat drop default;   -- new agreements take it from the card or the car
  end if;
end $$;

-- ───────────────────────── rental pricing (v3.2: VAT-inclusive prices) ─────────────────────────
-- gross = days × daily rate + extras + extra km − discount, all on the agreement's own basis.
--   VAT on top:       subtotal = gross,        vat = gross × rate / 100,          total = gross + vat
--   VAT included:     total    = gross,        vat = gross × rate / (100 + rate), subtotal = gross − vat
create or replace function private.rentals_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v public.vehicles; c public.customers; billed_end timestamptz; driven int; replacing boolean := false; fixing boolean := false;
        gross numeric;
begin
  if tg_op = 'UPDATE' then
    replacing := coalesce(current_setting('anamira.replacing', true), '') = new.id::text;
    fixing    := coalesce(current_setting('anamira.vat_fix', true), '') = new.id::text;
    if fixing then
      -- private.vat_apply(): only the VAT basis and rate may change; the amount the agreement was priced at stays.
      if not (auth.uid() is null or private.has_role('admin','accountant')) then
        raise exception 'Only an admin or accountant can correct VAT';
      end if;
      if (to_jsonb(new) - array['price_includes_vat','vat_rate','subtotal','vat','total','updated_at'])
         is distinct from (to_jsonb(old) - array['price_includes_vat','vat_rate','subtotal','vat','total','updated_at']) then
        raise exception 'A VAT correction can only change the VAT basis of agreement %', old.ref;
      end if;
      gross := case when old.price_includes_vat then old.total else old.subtotal end;
      if new.price_includes_vat then
        new.vat := round(gross * new.vat_rate / (100 + new.vat_rate), 2); new.subtotal := gross - new.vat; new.total := gross;
      else
        new.subtotal := gross; new.vat := round(gross * new.vat_rate / 100, 2); new.total := gross + new.vat;
      end if;
      return new;
    end if;
    if old.status in ('returned','cancelled') then
      raise exception 'Rental % is closed and cannot be changed', old.ref;
    end if;
    if new.status <> old.status and not (
         (old.status = 'booked' and new.status in ('active','cancelled')) or
         (old.status = 'active' and new.status = 'returned')) then
      raise exception 'Cannot move rental from % to %', old.status, new.status;
    end if;
    if old.status = 'active' and (new.customer_id <> old.customer_id or (new.vehicle_id <> old.vehicle_id and not replacing)) then
      raise exception 'Car and customer cannot change once the rental has started. Use Replace vehicle to swap the car.';
    end if;
    new.ref := old.ref; new.created_by := old.created_by; new.created_at := old.created_at;
    new.cancelled_at := case when new.status = 'cancelled' then coalesce(old.cancelled_at, now()) else null end;
    new.price_includes_vat := coalesce(new.price_includes_vat, old.price_includes_vat);
  else
    if new.status not in ('booked','active') then
      raise exception 'New rentals start as booked or active';
    end if;
    new.cancelled_at := null;
  end if;

  select * into c from public.customers where id = new.customer_id;
  if c.blacklisted and (tg_op = 'INSERT' or new.status = 'active') then
    raise exception 'Customer % is blacklisted', c.full_name;
  end if;

  select * into v from public.vehicles where id = new.vehicle_id;
  if v.status = 'retired' then raise exception 'Car % is retired', v.plate_number; end if;
  if new.status = 'active' and (tg_op = 'INSERT' or old.status = 'booked' or replacing) then
    if v.status = 'maintenance' then raise exception 'Car % is in maintenance', v.plate_number; end if;
    if v.status in ('nrm','custody') then raise exception 'Car % is out on a staff movement. Close the movement first.', v.plate_number; end if;
    if exists (select 1 from public.rentals k where k.vehicle_id = new.vehicle_id and k.status = 'active' and k.id <> new.id) then
      raise exception 'Car % is still out on another rental', v.plate_number;
    end if;
    new.odometer_out := coalesce(new.odometer_out, v.odometer);
  end if;

  -- A new agreement takes its VAT basis from its tariff card, else the car, else the company setting.
  if new.price_includes_vat is null then
    new.price_includes_vat := coalesce((select tc.price_includes_vat from public.tariff_cards tc where tc.id = new.tariff_card_id),
                                       v.price_includes_vat, (select s.prices_include_vat from public.settings s limit 1), true);
  end if;

  if new.status = 'returned' then
    new.returned_at := coalesce(new.returned_at, now());
    if new.odometer_in is null then raise exception 'Enter the odometer reading on return'; end if;
    if new.fuel_in is null then raise exception 'Enter the fuel level on return'; end if;
  end if;

  -- Bill until the later of planned end and actual return, at least 1 day; partial days round up.
  billed_end := greatest(new.end_at, coalesce(new.returned_at, new.end_at));
  new.days := greatest(1, ceil(extract(epoch from (billed_end - new.start_at)) / 86400.0 - 0.0417)::int); -- 1h grace
  -- Km allowance: charged on return, over all cars used on this agreement.
  new.extra_km_charge := 0;
  if new.status = 'returned' and new.km_per_day > 0 and new.extra_km_rate > 0 and new.odometer_out is not null then
    driven := (new.odometer_in - new.odometer_out)
              + coalesce((select sum(greatest(0, x.old_odometer_in - coalesce(x.old_odometer_out, x.old_odometer_in)))
                            from public.vehicle_replacements x where x.rental_id = new.id), 0);
    new.extra_km_charge := round(greatest(0, driven - new.km_per_day * new.days) * new.extra_km_rate, 2);
  end if;
  gross := round(new.days * new.daily_rate + new.extras + new.extra_km_charge - new.discount, 2);
  if gross < 0 then raise exception 'Discount is larger than the rental amount'; end if;
  if new.price_includes_vat then
    new.vat := round(gross * new.vat_rate / (100 + new.vat_rate), 2);
    new.subtotal := gross - new.vat;
    new.total := gross;
  else
    new.subtotal := gross;
    new.vat := round(gross * new.vat_rate / 100, 2);
    new.total := gross + new.vat;
  end if;
  return new;
end $$;

-- The agreement history records a change of VAT basis (the main log only knows the older columns).
create or replace function private.rental_vat_basis_log() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.price_includes_vat is distinct from old.price_includes_vat then
    insert into public.rental_events (rental_id, action, details, actor, actor_name)
    values (new.id, 'edited',
            format('VAT basis: %s → %s (total %s → %s)',
                   case when old.price_includes_vat then 'price includes VAT' else 'VAT added on top' end,
                   case when new.price_includes_vat then 'price includes VAT' else 'VAT added on top' end, old.total, new.total)
            || case when coalesce(current_setting('anamira.vat_fix', true), '') = new.id::text then ' · VAT correction' else '' end,
            auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));
  end if;
  return null;
end $$;
drop trigger if exists rentals_vat_basis_log on public.rentals;
create trigger rentals_vat_basis_log after update on public.rentals for each row execute function private.rental_vat_basis_log();

grant update (price_includes_vat) on public.rentals to authenticated;
grant update (price_includes_vat) on public.vehicles to authenticated;

-- ───────────────────────── invoices, supplier bills, expenses: VAT treatment ─────────────────────────
-- vat_treatment   inclusive  the entered amount includes VAT       amount = entered − VAT, vat = entered × r / (100 + r)
--                 exclusive  VAT is added on top                    amount = entered,       vat = entered × r / 100
--                 none       no VAT (exempt, zero-rated, out of scope) amount = entered,    vat = 0
--                 manual     amount (before VAT) and VAT typed separately, as before v3.2
-- entered_amount  the amount as typed on the form (or on the supplier's document)
-- vat_rate        the rate used, kept so a later change of the company rate does not change old documents
-- taxable_amount  (invoices) the part of the amount that carries VAT: the VAT return's box 1 base
do $$
declare t text;
begin
  foreach t in array array['invoices','bills','expenses'] loop
    execute format('alter table public.%I add column if not exists vat_treatment text not null default ''manual''', t);
    execute format('alter table public.%I add column if not exists vat_rate numeric(5,2)', t);
    execute format('alter table public.%I add column if not exists entered_amount numeric(12,2)', t);
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_vat_treatment_chk');
    execute format('alter table public.%I add constraint %I check (vat_treatment in (''inclusive'',''exclusive'',''none'',''manual''))', t, t || '_vat_treatment_chk');
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_vat_rate_chk');
    execute format('alter table public.%I add constraint %I check (vat_rate is null or vat_rate between 0 and 100)', t, t || '_vat_rate_chk');
  end loop;
end $$;
alter table public.invoices add column if not exists taxable_amount numeric(12,2) not null default 0;
alter table public.invoices drop constraint if exists invoices_taxable_chk;
alter table public.invoices add constraint invoices_taxable_chk check (taxable_amount >= 0 and taxable_amount <= amount);

-- Mark the documents that exist already (only those not marked yet, so a re-run changes nothing).
-- Triggers are off for this: the amounts do not change, and void documents refuse any update.
alter table public.invoices disable trigger user;
alter table public.bills    disable trigger user;
alter table public.expenses disable trigger user;
update public.invoices i set
    vat_rate = coalesce(i.vat_rate, s.vat_rate),
    entered_amount = i.amount,
    taxable_amount = case when i.vat = 0 then 0
                          when i.kind = 'fines' then least(i.amount, coalesce((select sum(f.admin_fee) from public.fines f where f.invoice_id = i.id), i.amount))
                          else i.amount end,
    -- a customer invoice without VAT stays 'manual' so the VAT check asks about it (fix it, or mark it "No VAT")
    vat_treatment = case when i.kind = 'fines' or i.vat = 0 then 'manual'
                         when abs(i.vat - round(i.amount * s.vat_rate / 100, 2)) <= 0.01 then 'exclusive'
                         else 'manual' end
  from public.settings s where i.entered_amount is null;
update public.bills b set
    vat_rate = coalesce(b.vat_rate, s.vat_rate), entered_amount = b.amount,
    vat_treatment = case when b.vat = 0 then 'none' when abs(b.vat - round(b.amount * s.vat_rate / 100, 2)) <= 0.01 then 'exclusive' else 'manual' end
  from public.settings s where b.entered_amount is null;
update public.expenses e set
    vat_rate = coalesce(e.vat_rate, s.vat_rate), entered_amount = e.amount,
    vat_treatment = case when e.vat = 0 then 'none' when abs(e.vat - round(e.amount * s.vat_rate / 100, 2)) <= 0.01 then 'exclusive' else 'manual' end
  from public.settings s where e.entered_amount is null;
alter table public.invoices enable trigger user;
alter table public.bills    enable trigger user;
alter table public.expenses enable trigger user;

-- Split the entered amount into amount (before VAT) and VAT. Runs before the other rules of the document
-- (trigger names sort first), so their checks on the total see the final figures.
create or replace function private.doc_vat_split() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p numeric; rate numeric;
begin
  new.vat_treatment := coalesce(new.vat_treatment, 'manual');
  if new.vat_rate is null then new.vat_rate := coalesce((select s.vat_rate from public.settings s limit 1), 0); end if;
  rate := new.vat_rate;
  if tg_op = 'UPDATE' and new.vat_treatment <> 'manual'
     and (new.amount, new.vat) is distinct from (old.amount, old.vat)
     and (new.entered_amount, new.vat_treatment, new.vat_rate) is not distinct from (old.entered_amount, old.vat_treatment, old.vat_rate) then
    new.vat_treatment := 'manual';    -- someone wrote the amount or VAT directly: keep what they wrote
  end if;
  if new.vat_treatment = 'manual' then
    new.vat := coalesce(new.vat, 0);
    new.entered_amount := new.amount;
  else
    -- a writer that sends only amount + treatment means that amount as entered
    p := case when tg_op = 'INSERT' then coalesce(new.entered_amount, new.amount) else coalesce(new.entered_amount, old.entered_amount, new.amount) end;
    if p is null then raise exception 'Enter the amount'; end if;
    new.entered_amount := p;
    if new.vat_treatment = 'none' then new.amount := p; new.vat := 0;
    elsif new.vat_treatment = 'exclusive' then new.amount := p; new.vat := round(p * rate / 100, 2);
    else new.vat := round(p * rate / (100 + rate), 2); new.amount := p - new.vat;
    end if;
  end if;
  if tg_table_name = 'invoices' then
    -- only a fines invoice has a part outside VAT (the fines and tolls passed on at cost)
    new.taxable_amount := case when new.vat = 0 then 0
                               when new.vat_treatment <> 'manual' or new.kind <> 'fines' then new.amount
                               when coalesce(new.taxable_amount, 0) <= 0 or new.taxable_amount > new.amount then new.amount
                               else new.taxable_amount end;
  end if;
  return new;
end $$;
drop trigger if exists invoices_a_vat on public.invoices;
create trigger invoices_a_vat before insert or update on public.invoices for each row execute function private.doc_vat_split();
drop trigger if exists bills_a_vat on public.bills;
create trigger bills_a_vat before insert or update on public.bills for each row execute function private.doc_vat_split();
drop trigger if exists expenses_a_vat on public.expenses;
create trigger expenses_a_vat before insert or update on public.expenses for each row execute function private.doc_vat_split();

grant update (vat_treatment, vat_rate, entered_amount) on public.invoices to authenticated;
grant update (vat_treatment, vat_rate, entered_amount) on public.bills to authenticated;

-- ───────────────────────── fines invoices: VAT on the admin fee only ─────────────────────────
create or replace function private.invoice_pending_fines(p_rental uuid default null) returns int
language plpgsql security definer set search_path = '' as $$
declare g record; inv uuid; n int := 0; rate numeric; since date;
begin
  select vat_rate, fines_invoice_from into rate, since from public.settings limit 1;
  for g in
    select f.customer_id, f.rental_id, array_agg(f.id) as ids, count(*) as cnt,
           sum(f.amount + f.admin_fee) as amt, sum(f.admin_fee) as fee,
           string_agg(distinct f.kind, ', ') as kinds, min(f.occurred_at) as first_at, max(f.occurred_at) as last_at
      from public.fines f
     where f.status = 'charged' and f.invoice_id is null and f.customer_id is not null
       and (p_rental is null or f.rental_id = p_rental)
       and f.occurred_at >= (coalesce(since, '2000-01-01')::timestamp at time zone 'Asia/Dubai')
     group by f.customer_id, f.rental_id
  loop
    insert into public.invoices (customer_id, rental_id, kind, description, amount, vat, vat_treatment, vat_rate, taxable_amount)
    values (g.customer_id, g.rental_id, 'fines',
            format('%s charge(s): %s, %s to %s', g.cnt, replace(g.kinds, '_', ' '),
                   to_char(g.first_at at time zone 'Asia/Dubai', 'DD Mon YYYY'), to_char(g.last_at at time zone 'Asia/Dubai', 'DD Mon YYYY')),
            g.amt, round(g.fee * coalesce(rate, 0) / 100, 2), 'manual', coalesce(rate, 0), g.fee)
    returning id into inv;
    update public.fines set invoice_id = inv where id = any(g.ids);
    n := n + 1;
  end loop;
  return n;
end $$;

-- The invoice's VAT line carries its taxable part as the VAT return base (was: the whole amount).
create or replace function private.gl_post_invoice(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.invoices; r public.rentals; ln jsonb := '[]';
begin
  select * into i from public.invoices where id = p_id;
  if i.id is not null and i.status = 'open' and i.total > 0 then
    select * into r from public.rentals where id = i.rental_id;
    ln := jsonb_build_array(
      private.jl(private.gl_acct('ar'), i.total, 0, 'Invoice ' || i.ref, r.branch_out_id, r.vehicle_id, i.customer_id),
      private.jl(private.gl_acct('inc_invoice_' || i.kind), 0, i.amount, left(i.description, 200), r.branch_out_id, r.vehicle_id),
      private.jl(private.gl_acct('vat_output'), 0, i.vat, 'VAT ' || coalesce(i.vat_rate, 0) || '%', r.branch_out_id, r.vehicle_id, null, null, null, null,
                 case when i.vat > 0 then i.taxable_amount else 0 end));
  end if;
  perform private.gl_sync('invoice', p_id::text, i.issued_on, i.ref, left('Invoice ' || coalesce(i.ref, '') || ' · ' || coalesce(i.description, ''), 300), ln, false);
end $$;

-- ───────────────────────── VAT check ─────────────────────────
-- Every rental (not cancelled), open invoice, open bill and expense, with its VAT treatment, and an issue where the
-- VAT looks wrong. fix_mode / new_* describe what vat_fix() would do; null means there is nothing it can fix.
--   error  vat_on_top_of_inclusive  a VAT-inclusive car or tariff price had 5% added on top
--   error  vat_counted_twice        VAT was taken out of a VAT-inclusive amount, but the amount still includes it
--   check  no_vat                   no VAT on a rental or a customer invoice for a service that normally carries VAT
--   check  vat_not_standard         VAT is not the standard rate of the amount
--   error  vat_mismatch             the stored VAT does not match the agreement's own figures
create or replace function private.vat_check_rows()
returns table (source text, id uuid, ref text, doc_date date, party text, status text, treatment text, vat_rate numeric,
               net numeric, vat numeric, total numeric, issue text, severity text, message text,
               fix_mode text, new_net numeric, new_vat numeric, new_total numeric)
language sql stable security definer set search_path = '' as $$
  with s as (select coalesce(vat_rate, 5) as rate from public.settings limit 1),
  r as (
    select x.*, c.full_name as cust,
           (x.vat_rate > 0 and not x.price_includes_vat and x.daily_rate > 0 and (
              exists (select 1 from public.vehicles v where v.id = x.vehicle_id and v.price_includes_vat
                         and x.daily_rate in (v.daily_rate, round(v.weekly_rate / 7, 2), round(v.monthly_rate / 30, 2)))
           or exists (select 1 from public.tariff_cards tc where tc.id = x.tariff_card_id and tc.price_includes_vat
                         and x.daily_rate in (tc.daily_rate, round(tc.weekly_rate / 7, 2), round(tc.monthly_rate / 30, 2))))) as on_top,
           case when x.price_includes_vat then x.total else x.subtotal end as gross
      from public.rentals x left join public.customers c on c.id = x.customer_id
     where x.status <> 'cancelled'),
  rr as (
    select r.*,
           case when r.price_includes_vat then round(r.gross * r.vat_rate / (100 + r.vat_rate), 2)
                else round(r.gross * r.vat_rate / 100, 2) end as want_vat,
           case when r.vat_rate = 0 then (select rate from s) else r.vat_rate end as fix_rate
      from r),
  rentals_out as (
    select 'rental'::text, rr.id, rr.ref, private.dxb_date(rr.start_at), rr.cust, rr.status,
           case when rr.vat_rate = 0 or (rr.vat = 0 and rr.subtotal > 0) then 'none' when rr.price_includes_vat then 'inclusive' else 'exclusive' end,
           rr.vat_rate, rr.subtotal, rr.vat, rr.total,
           i.issue, i.severity, i.message,
           case when i.issue in ('vat_on_top_of_inclusive','no_vat') then 'inclusive' end,
           case when i.issue in ('vat_on_top_of_inclusive','no_vat') then rr.gross - round(rr.gross * rr.fix_rate / (100 + rr.fix_rate), 2) end,
           case when i.issue in ('vat_on_top_of_inclusive','no_vat') then round(rr.gross * rr.fix_rate / (100 + rr.fix_rate), 2) end,
           case when i.issue in ('vat_on_top_of_inclusive','no_vat') then rr.gross end
      from rr
      left join lateral (
        select v.issue, v.severity, v.message from (values
          (1, 'vat_mismatch', 'error', format('VAT %s does not match the agreement (should be %s)', rr.vat, rr.want_vat), abs(rr.vat - rr.want_vat) > 0.01 or rr.total <> rr.subtotal + rr.vat),
          (2, 'vat_on_top_of_inclusive', 'error', format('The daily rate %s is a VAT-inclusive price, but %s%% VAT was added on top: the customer is charged %s instead of %s',
                                                     rr.daily_rate, rr.vat_rate::float8, rr.total, rr.subtotal), rr.on_top),
          (3, 'no_vat', 'check', format('No VAT on this agreement. If the price included VAT, the total %s holds %s VAT', rr.total,
                                    round(rr.gross * rr.fix_rate / (100 + rr.fix_rate), 2)), rr.vat_rate = 0 and rr.subtotal > 0)
        ) v(o, issue, severity, message, hit) where v.hit order by v.o limit 1) i on true),
  docs as (
    select 'invoice'::text as source, i.id, i.ref, i.issued_on as d, c.full_name as party, i.status, i.vat_treatment, i.vat_rate as rate,
           i.amount, i.vat, i.amount + i.vat as tot, i.taxable_amount as taxable, i.kind
      from public.invoices i left join public.customers c on c.id = i.customer_id where i.status = 'open'
    union all
    select 'bill', b.id, b.ref || coalesce(' / ' || nullif(b.bill_no, ''), ''), b.bill_date, sp.name, b.status, b.vat_treatment, b.vat_rate,
           b.amount, b.vat, b.amount + b.vat, b.amount, b.category
      from public.bills b left join public.suppliers sp on sp.id = b.supplier_id where b.status = 'open'
    union all
    select 'expense', e.id, 'EXP ' || e.category, e.spent_on, nullif(e.description, ''), 'posted', e.vat_treatment, e.vat_rate,
           e.amount, e.vat, e.amount + e.vat, e.amount, e.category
      from public.expenses e),
  dd as (select docs.*, coalesce(nullif(docs.rate, 0), (select rate from s)) as r0 from docs),
  docs_out as (
    select dd.source, dd.id, dd.ref, dd.d, dd.party, dd.status, dd.vat_treatment, dd.rate, dd.amount, dd.vat, dd.tot,
           i.issue, i.severity, i.message,
           case when i.issue in ('vat_counted_twice','no_vat') then 'inclusive' end,
           case i.issue when 'vat_counted_twice' then dd.amount - dd.vat
                        when 'no_vat' then dd.amount - round(dd.amount * dd.r0 / (100 + dd.r0), 2) end,
           case i.issue when 'vat_counted_twice' then dd.vat when 'no_vat' then round(dd.amount * dd.r0 / (100 + dd.r0), 2) end,
           case i.issue when 'vat_counted_twice' then dd.amount when 'no_vat' then dd.amount end
      from dd
      left join lateral (
        select v.issue, v.severity, v.message from (values
          (1, 'vat_counted_twice', 'error',
           format('VAT %s is the VAT inside %s, but %s is still entered as the amount before VAT: the total %s counts the VAT twice (should be %s)',
                  dd.vat, dd.amount, dd.amount, dd.tot, dd.amount),
           dd.vat_treatment = 'manual' and dd.vat > 0 and dd.kind <> 'fines'
             and abs(dd.vat - round(dd.amount * dd.r0 / (100 + dd.r0), 2)) <= 0.01
             and abs(dd.vat - round(dd.amount * dd.r0 / 100, 2)) > 0.01),
          (2, 'vat_not_standard', 'check', format('VAT %s is not %s%% of %s (that would be %s)', dd.vat, dd.r0::float8, dd.taxable, round(dd.taxable * dd.r0 / 100, 2)),
           dd.vat_treatment = 'manual' and dd.vat > 0 and abs(dd.vat - round(dd.taxable * dd.r0 / 100, 2)) > 0.01),
          (3, 'no_vat', 'check', format('No VAT on this %s invoice. If the amount included VAT, %s of it is VAT', dd.kind, round(dd.amount * dd.r0 / (100 + dd.r0), 2)),
           dd.source = 'invoice' and dd.kind in ('damage','fuel','rental','other') and dd.vat = 0 and dd.amount > 0 and dd.vat_treatment = 'manual')
        ) v(o, issue, severity, message, hit) where v.hit order by v.o limit 1) i on true)
  select * from rentals_out
  union all
  select * from docs_out
$$;

create or replace function public.vat_check()
returns table (source text, id uuid, ref text, doc_date date, party text, status text, treatment text, vat_rate numeric,
               net numeric, vat numeric, total numeric, issue text, severity text, message text,
               fix_mode text, new_net numeric, new_vat numeric, new_total numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Only an admin, manager or accountant can see the VAT check'; end if;
  return query select * from private.vat_check_rows() order by doc_date desc, ref;
end $$;

-- Apply the fix the VAT check suggests for one document. Returns false when there is nothing to fix,
-- so running it twice is harmless. Postings follow through the documents' own triggers.
create or replace function private.vat_apply(p_source text, p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare x record; rate numeric := coalesce((select vat_rate from public.settings limit 1), 5);
begin
  select * into x from private.vat_check_rows() c where c.source = p_source and c.id = p_id;
  if x.id is null then raise exception 'Document not found in the VAT check'; end if;
  if x.fix_mode is null then return false; end if;
  if p_source = 'rental' then
    perform set_config('anamira.vat_fix', p_id::text, true);
    update public.rentals set price_includes_vat = true, vat_rate = case when vat_rate = 0 then rate else vat_rate end where id = p_id;
    perform set_config('anamira.vat_fix', '', true);
  elsif p_source = 'invoice' then
    update public.invoices set vat_treatment = 'inclusive', vat_rate = case when coalesce(vat_rate, 0) = 0 then rate else vat_rate end,
           entered_amount = x.new_total where id = p_id;
  elsif p_source = 'bill' then
    update public.bills set vat_treatment = 'inclusive', vat_rate = case when coalesce(vat_rate, 0) = 0 then rate else vat_rate end,
           entered_amount = x.new_total where id = p_id;
  elsif p_source = 'expense' then
    update public.expenses set vat_treatment = 'inclusive', vat_rate = case when coalesce(vat_rate, 0) = 0 then rate else vat_rate end,
           entered_amount = x.new_total where id = p_id;
  else
    raise exception 'Unknown document type %', p_source;
  end if;
  return true;
end $$;

create or replace function public.vat_fix(p_source text, p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can correct VAT'; end if;
  return private.vat_apply(p_source, p_id);
end $$;

revoke all on function private.vat_check_rows(), private.vat_apply(text, uuid), private.doc_vat_split(), private.rental_vat_basis_log() from public, anon, authenticated;
grant execute on function private.default_price_includes_vat() to authenticated;
revoke all on function public.vat_check(), public.vat_fix(text, uuid) from public, anon;
grant execute on function public.vat_check(), public.vat_fix(text, uuid) to authenticated;

-- ───────────────────────── re-post fines invoices with the right VAT base ─────────────────────────
-- Only the VAT return base (tax_base) of their VAT line changes; amounts stay. A fines invoice in a closed month is
-- left as it is and reported, so this never fails the install.
do $$
declare i record; n int := 0; skipped int := 0;
begin
  for i in select id, ref from public.invoices where kind = 'fines' and status = 'open' and vat > 0 loop
    begin
      perform private.gl_post_invoice(i.id); n := n + 1;
    exception when others then skipped := skipped + 1; raise notice 'Fines invoice % not re-posted: %', i.ref, sqlerrm;
    end;
  end loop;
  raise notice 'Fines invoices checked: %, skipped: %', n, skipped;
end $$;
