-- Anamira ERP v3.23: the super admin re-prices a returned agreement (Rentals → Returned – unpaid → Edit).
--
--   public.super_reprice_rental(id, days, daily_rate, extras, discount, revoke[], reason): super admin only, returned
--   agreements only. In ONE transaction (all or nothing):
--     1. revokes the payments picked from the earlier settlement (payment, refund, deposit return of this agreement):
--        each stays on the agreement struck through with the reason and its journal entry is reversed, exactly like
--        "Revoke payment" (public.revoke_payment). A revoked deposit return means the deposit is held again.
--        Payments allocated to invoices and the deposit itself are refused (they are changed elsewhere).
--     2. sets the new price: days charged (empty = counted from the dates), daily rate, extras, discount. The return
--        time, the dates, the car and the customer do not change. rentals_before recalculates the total (VAT rate as
--        on the agreement, 0 for rentals since v3.17) and gl_post_rental reverses the income entry and posts it again
--        with the new total on the return date (or today when that month is closed).
--   The agreement history and the activity log keep the old and new figures, the revoked payments and the reason.
--   After this the agreement shows its new balance; the usual "Settle up" takes the new payment.
--
-- Nothing already in the books changes by running this file: it only replaces two functions and adds one.
-- rentals_before is the v3.9 function with extras and discount added to what a super admin correction may change.
-- Safe to run more than once.

-- rentals_before (v3.9) with extras and discount added to the super admin correction.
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
      if not private.is_super_admin() then raise exception 'Only the super admin can change the days of an agreement'; end if;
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

-- ───────────────────────── re-price a returned agreement ─────────────────────────
create or replace function public.super_reprice_rental(p_id uuid, p_days int, p_daily_rate numeric, p_extras numeric,
                                                       p_discount numeric, p_revoke uuid[], p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; n public.rentals; p public.payments; why text := left(trim(coalesce(p_reason, '')), 300);
        refs text[] := '{}'; pid uuid; b public.rental_balances;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can re-price an agreement'; end if;
  select * into r from public.rentals where id = p_id for update;
  if r.id is null then raise exception 'Rental not found'; end if;
  if r.status <> 'returned' then raise exception 'Rental % is not returned: use Edit or Edit days instead', r.ref; end if;
  if length(why) < 3 then raise exception 'Say why the agreement is being re-priced'; end if;
  if p_days is not null and (p_days < 1 or p_days > 3650) then raise exception 'Days must be between 1 and 3650'; end if;
  if p_daily_rate is null or p_daily_rate < 0 then raise exception 'Enter the daily rate'; end if;
  if coalesce(p_extras, 0) < 0 then raise exception 'Extras cannot be below 0'; end if;
  if coalesce(p_discount, 0) < 0 then raise exception 'Discount cannot be below 0'; end if;

  -- 1. end the earlier settlement: revoke the payments picked
  foreach pid in array coalesce(p_revoke, '{}') loop
    select * into p from public.payments where id = pid for update;
    if p.id is null or p.rental_id is distinct from p_id then raise exception 'A payment picked is not on agreement %', r.ref; end if;
    if p.status <> 'posted' then raise exception 'Payment % is already cancelled', p.ref; end if;
    if p.kind not in ('payment','refund','deposit_return') then
      raise exception 'Payment % is a % and is not part of the settlement: revoke it on its own if needed', p.ref, replace(p.kind, '_', ' ');
    end if;
    if private.payment_allocated(p.id) > 0 then raise exception 'Payment % is allocated to invoices: remove the allocations first', p.ref; end if;
    perform public.revoke_payment(p.id, 'Agreement re-priced: ' || why);
    refs := refs || p.ref;
  end loop;

  -- 2. the new price (rentals_before recounts; the income entry is reversed and posted again)
  perform set_config('anamira.super_edit', p_id::text, true);
  update public.rentals
     set days_charged = p_days, daily_rate = round(p_daily_rate, 2),
         extras = round(coalesce(p_extras, 0), 2), discount = round(coalesce(p_discount, 0), 2)
   where id = p_id
  returning * into n;
  perform set_config('anamira.super_edit', '', true);

  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  values (p_id, 'edited',
          left(format('Re-priced by super admin: %s day(s) × %s + extras %s − discount %s = total %s (was %s day(s) × %s + %s − %s = %s)%s%s. Reason: %s',
                      n.days, n.daily_rate, n.extras, n.discount, n.total, r.days, r.daily_rate, r.extras, r.discount, r.total,
                      case when p_days is not null then ' · days typed by hand' else '' end,
                      case when cardinality(refs) > 0 then ' · settlement payments revoked: ' || array_to_string(refs, ', ') else '' end, why), 2000),
          auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));

  select * into b from public.rental_balances where rental_id = p_id;
  return jsonb_build_object('ref', n.ref, 'days', n.days, 'total', n.total, 'old_total', r.total, 'revoked', to_jsonb(refs),
                            'balance', b.balance, 'deposit_held', b.deposit_held);
end $$;

revoke all on function public.super_reprice_rental(uuid, int, numeric, numeric, numeric, uuid[], text) from public, anon;
grant execute on function public.super_reprice_rental(uuid, int, numeric, numeric, numeric, uuid[], text) to authenticated;
