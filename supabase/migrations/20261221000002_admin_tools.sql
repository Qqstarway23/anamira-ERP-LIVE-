-- Anamira ERP v3.33: admins get the tools that were super admin only in v3.29 and v3.30.
--
--   * public.super_clear_balance (Rentals -> Clear balance): an admin may now use it as well as the super admin.
--     Same rules as v3.29 (returned agreements only, no VAT, no open Salik/fines invoices while money is owed).
--   * private.rentals_before: the price correction it allows during super_clear_balance is also allowed for an admin,
--     but only while super_clear_balance runs (flag anamira.admin_clear). Edit days and Edit price stay super admin only.
--   The v3.30 Accounting tools (Open / Edit / Delete / Duplicate) need no SQL: the database already lets an admin do them.
--   The activity log, delete payment / invoice / customer, Edit days and Edit price stay super admin only.
--
-- Nothing already in the books changes by running this file: it only replaces two functions. Safe to run more than once.

create or replace function private.rentals_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v public.vehicles; c public.customers; billed_end timestamptz; driven int; replacing boolean := false; fixing boolean := false; superedit boolean := false;
        gross numeric;
begin
  if tg_op = 'UPDATE' then
    replacing := coalesce(current_setting('anamira.replacing', true), '') = new.id::text;
    fixing    := coalesce(current_setting('anamira.vat_fix', true), '') = new.id::text;
    superedit := coalesce(current_setting('anamira.super_edit', true), '') = new.id::text;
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
    if superedit then
      -- v3.9 public.super_edit_rental(): the super admin corrects the dates, days charged and daily rate,
      -- also on a returned agreement. v3.23 public.super_reprice_rental(): also the extras and the discount.
      -- Nothing else may change; totals are recalculated below.
      -- v3.33: an admin may also make this change, only from public.super_clear_balance (flag anamira.admin_clear).
      if not (private.is_super_admin()
              or (private.has_role('admin') and coalesce(current_setting('anamira.admin_clear', true), '') = new.id::text)) then
        raise exception 'Only the super admin can change the days of an agreement';
      end if;
      if old.status = 'cancelled' then raise exception 'Rental % is cancelled and cannot be changed', old.ref; end if;
      if (to_jsonb(new) - array['start_at','end_at','returned_at','days_charged','daily_rate','extras','discount','days','extra_km_charge','subtotal','vat','total','updated_at'])
         is distinct from (to_jsonb(old) - array['start_at','end_at','returned_at','days_charged','daily_rate','extras','discount','days','extra_km_charge','subtotal','vat','total','updated_at']) then
        raise exception 'A super admin correction can only change the dates, days, daily rate, extras and discount of agreement %', old.ref;
      end if;
    elsif new.days_charged is distinct from old.days_charged then
      raise exception 'Only the super admin can set the days charged';
    elsif old.status in ('returned','cancelled') then
      raise exception 'Rental % is closed and cannot be changed', old.ref;
    elsif (new.start_at, new.end_at, new.returned_at) is distinct from (old.start_at, old.end_at, old.returned_at) then
      -- days typed by the super admin hold until someone changes the dates (extend, cut short, return): then they are counted again
      new.days_charged := null;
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
    if new.days_charged is not null then raise exception 'Only the super admin can set the days charged'; end if;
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
  -- v3.9: days set by the super admin win over the days counted from the dates.
  if new.days_charged is not null then new.days := new.days_charged; end if;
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


create or replace function public.super_clear_balance(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; n public.rentals; b public.rental_balances; why text := left(trim(coalesce(p_reason, '')), 300);
        diff numeric; nd numeric; ne numeric; target numeric; after numeric;
begin
  if not (private.is_super_admin() or private.has_role('admin')) then raise exception 'Only an admin or the super admin can clear the balance of an agreement'; end if;
  select * into r from public.rentals where id = p_id for update;
  if r.id is null then raise exception 'Rental not found'; end if;
  if r.status <> 'returned' then raise exception 'Rental % is not returned: clear the balance after the car is back', r.ref; end if;
  if length(why) < 3 then raise exception 'Say why the balance is being cleared'; end if;
  select * into b from public.rental_balances where rental_id = p_id;
  diff := round(coalesce(b.balance, 0), 2);
  if abs(diff) < 0.01 then raise exception 'Rental % has no balance to clear', r.ref; end if;
  if coalesce(r.vat_rate, 0) <> 0 then raise exception 'Rental % has VAT: use Edit price instead', r.ref; end if;
  if diff > 0 and coalesce(b.invoiced, 0) > 0 then
    raise exception 'Rental % still owes % and has open invoices of % (Salik / fines): settle or delete the invoices first, or use Edit price', r.ref, diff, b.invoiced;
  end if;
  target := round(r.total - diff, 2);
  if target < 0 then raise exception 'Rental % would end up below 0', r.ref; end if;

  -- diff > 0: customer paid less → more discount. diff < 0: customer paid more → less discount, then more extras.
  nd := r.discount + diff; ne := r.extras;
  if nd < 0 then ne := r.extras - nd; nd := 0; end if;

  perform set_config('anamira.super_edit', p_id::text, true); perform set_config('anamira.admin_clear', p_id::text, true);
  update public.rentals set extras = round(ne, 2), discount = round(nd, 2) where id = p_id returning * into n;
  perform set_config('anamira.super_edit', '', true); perform set_config('anamira.admin_clear', '', true);
  if n.total <> target or n.days <> r.days then
    raise exception 'Rental % could not be cleared: the price would come to % for % day(s), expected % for % day(s). Use Edit price.', r.ref, n.total, n.days, target, r.days;
  end if;

  select balance into after from public.rental_balances where rental_id = p_id;
  if abs(coalesce(after, 0)) >= 0.01 then raise exception 'Rental % could not be cleared (balance left %)', r.ref, after; end if;

  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  values (p_id, 'edited',
          left(format('Balance %s cleared by %s: price set to what the customer paid. Total %s → %s (extras %s → %s, discount %s → %s). Reason: %s',
                      diff, case when private.is_super_admin() then 'super admin' else 'admin' end, r.total, n.total, r.extras, n.extras, r.discount, n.discount, why), 2000),
          auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));

  return jsonb_build_object('ref', n.ref, 'cleared', diff, 'old_total', r.total, 'total', n.total, 'balance', after);
end $$;

revoke all on function public.super_clear_balance(uuid, text) from public, anon;
grant execute on function public.super_clear_balance(uuid, text) to authenticated;
