-- v3.9: the super admin corrects the payments and the days of a rental agreement.
--
--   * public.super_edit_payment(id, kind, method, amount, paid_at, reference, note, reason): super admin only.
--     Changes a payment, deposit, refund or deposit return of an agreement. The usual payment rules still apply
--     (allocations, advances). Its journal entry is reversed and posted again with the new figures (gl_sync), so
--     the books stay balanced and the history stays in the ledger. The reason is added to the payment's note.
--   * public.revoke_payment(id, reason): super admin only. Cancels (revokes) a payment: it stays on the agreement
--     struck through with its reason, stops counting in the balance, and its journal entry is reversed.
--     public.cancel_payment (Payments page) now does the same and is also super admin only.
--   * public.super_edit_rental(id, start, end, returned, days, daily_rate, reason): super admin only. Corrects the
--     dates, the number of days charged and the daily rate, also on an agreement that is already returned. The
--     totals and VAT are recalculated by rentals_before and the income entry is re-posted. Days left empty are
--     counted from the dates as before; days typed here win (rentals.days_charged) until someone changes the dates
--     again (extend, cut short, return), when they are counted from the dates once more.
--   * Changing or cancelling a payment is now for the super admin only, also on the Payments page and through
--     public.cancel_payment / direct updates and deletes (until now admin and accountant could).
--   * Every change is in the activity log (v3.4 triggers) and in the agreement history with the reason.
--   * Rental days: the handover day is day 1. Days are calendar days (Dubai) from the start day to the end day,
--     both counted (Settings → Count rental days; '24h' keeps the old 24-hour rule). Booked and running agreements
--     are recounted when this runs (listed at the end); returned agreements keep their totals.
-- Safe to run more than once.

-- ───────────────────────── days charged (set by the super admin only) ─────────────────────────
alter table public.rentals add column if not exists days_charged int;
alter table public.rentals drop constraint if exists rentals_days_charged_chk;
alter table public.rentals add constraint rentals_days_charged_chk check (days_charged is null or days_charged between 1 and 3650);

-- ───────────────────────── days: the handover day is day 1 ─────────────────────────
-- Until v3.8 a day was a 24-hour period from the start (with 1 hour grace), so the first day only counted
-- once 24 hours had passed. Now every calendar day (Dubai time) from the start day to the end day counts,
-- both included: 5 Dec 10:00 → 7 Dec 10:00 = 3 days, a same-day rental = 1 day.
-- Settings → "Count rental days": 'calendar' (the new default) or '24h' (the old rule, kept for anyone who wants it).
alter table public.settings add column if not exists rental_day_count text not null default 'calendar';
alter table public.settings drop constraint if exists settings_rental_day_count_chk;
alter table public.settings add constraint settings_rental_day_count_chk check (rental_day_count in ('calendar','24h'));

create or replace function private.rental_days(p_start timestamptz, p_end timestamptz) returns int
language sql stable security definer set search_path = '' as $$
  select greatest(1, case when coalesce((select s.rental_day_count from public.settings s limit 1), 'calendar') = '24h'
    then ceil(extract(epoch from (p_end - p_start)) / 86400.0 - 0.0417)::int                                  -- 24-hour periods, 1 hour grace
    else ((p_end at time zone 'Asia/Dubai')::date - (p_start at time zone 'Asia/Dubai')::date) + 1 end)      -- calendar days, both ends counted
$$;
revoke all on function private.rental_days(timestamptz, timestamptz) from public, anon;
grant execute on function private.rental_days(timestamptz, timestamptz) to authenticated;

-- rentals_before (from v3.2) with the super admin correction path and days_charged.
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
      -- also on a returned agreement. Nothing else may change; totals are recalculated below.
      if not private.is_super_admin() then raise exception 'Only the super admin can change the days of an agreement'; end if;
      if old.status = 'cancelled' then raise exception 'Rental % is cancelled and cannot be changed', old.ref; end if;
      if (to_jsonb(new) - array['start_at','end_at','returned_at','days_charged','daily_rate','days','extra_km_charge','subtotal','vat','total','updated_at'])
         is distinct from (to_jsonb(old) - array['start_at','end_at','returned_at','days_charged','daily_rate','days','extra_km_charge','subtotal','vat','total','updated_at']) then
        raise exception 'A super admin correction can only change the dates, days and daily rate of agreement %', old.ref;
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

  -- Bill until the later of planned end and actual return.
  billed_end := greatest(new.end_at, coalesce(new.returned_at, new.end_at));
  -- v3.9: calendar days in Dubai, the handover day is day 1 (5 Dec → 7 Dec = 3 days; same day = 1 day).
  new.days := private.rental_days(new.start_at, billed_end);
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

-- ───────────────────────── correct the days of an agreement ─────────────────────────
create or replace function public.super_edit_rental(p_id uuid, p_start timestamptz, p_end timestamptz, p_returned timestamptz,
                                                    p_days int, p_daily_rate numeric, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; n public.rentals; why text := left(trim(coalesce(p_reason, '')), 300);
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can change the days of an agreement'; end if;
  select * into r from public.rentals where id = p_id for update;
  if r.id is null then raise exception 'Rental not found'; end if;
  if r.status = 'cancelled' then raise exception 'Rental % is cancelled and cannot be changed', r.ref; end if;
  if length(why) < 3 then raise exception 'Say why the agreement is being changed'; end if;
  if p_start is null or p_end is null then raise exception 'Enter the start and the end'; end if;
  if p_end <= p_start then raise exception 'End must be after start'; end if;
  if r.status = 'returned' and p_returned is null then raise exception 'Enter when the car came back'; end if;
  if p_returned is not null and p_returned < p_start then raise exception 'The return cannot be before the start'; end if;
  if p_days is not null and (p_days < 1 or p_days > 3650) then raise exception 'Days must be between 1 and 3650'; end if;
  if p_daily_rate is null or p_daily_rate < 0 then raise exception 'Enter the daily rate'; end if;

  perform set_config('anamira.super_edit', p_id::text, true);
  update public.rentals
     set start_at = p_start, end_at = p_end,
         returned_at = case when r.status = 'returned' then p_returned else null end,
         days_charged = p_days, daily_rate = round(p_daily_rate, 2)
   where id = p_id
  returning * into n;
  perform set_config('anamira.super_edit', '', true);

  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  values (p_id, 'edited',
          left(format('Super admin correction: %s day(s) × %s = total %s (was %s day(s) × %s = %s)%s. Reason: %s',
                      n.days, n.daily_rate, n.total, r.days, r.daily_rate, r.total,
                      case when p_days is not null then ' · days typed by hand' else '' end, why), 2000),
          auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));
  return jsonb_build_object('ref', n.ref, 'days', n.days, 'old_days', r.days, 'total', n.total, 'old_total', r.total);
end $$;

-- ───────────────────────── correct or revoke a payment ─────────────────────────
create or replace function public.super_edit_payment(p_id uuid, p_kind text, p_method text, p_amount numeric, p_paid_at timestamptz,
                                                     p_reference text, p_note text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.payments; n public.payments; why text := left(trim(coalesce(p_reason, '')), 300); chg text[] := '{}';
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can change a payment'; end if;
  select * into p from public.payments where id = p_id for update;
  if p.id is null then raise exception 'Payment not found'; end if;
  if p.status = 'cancelled' then raise exception 'Payment % is cancelled and cannot be changed', p.ref; end if;
  if length(why) < 3 then raise exception 'Say why the payment is being changed'; end if;
  if p_kind is null or p_kind not in ('payment','advance','refund','deposit','deposit_return') then raise exception 'Pick the kind of payment'; end if;
  if p_method is null or p_method not in ('cash','card','bank','cheque') then raise exception 'Pick how it was paid'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero'; end if;
  if p_paid_at is null then raise exception 'Enter the payment date'; end if;
  if length(coalesce(p_reference, '')) > 60 then raise exception 'The reference can be at most 60 characters'; end if;

  if p_kind <> p.kind then chg := chg || format('kind %s → %s', p.kind, p_kind); end if;
  if p_method <> p.method then chg := chg || format('method %s → %s', p.method, p_method); end if;
  if round(p_amount, 2) <> p.amount then chg := chg || format('amount %s → %s', p.amount, round(p_amount, 2)); end if;
  if p_paid_at <> p.paid_at then chg := chg || format('date %s → %s', to_char(p.paid_at at time zone 'Asia/Dubai', 'DD Mon YYYY HH24:MI'),
                                                          to_char(p_paid_at at time zone 'Asia/Dubai', 'DD Mon YYYY HH24:MI')); end if;
  if coalesce(p_reference, '') <> p.reference then chg := chg || format('reference %s → %s', nullif(p.reference, ''), nullif(p_reference, '')); end if;

  update public.payments
     set kind = p_kind, method = p_method, amount = round(p_amount, 2), paid_at = p_paid_at, reference = coalesce(p_reference, ''),
         -- another method means another money account (cash box, card clearing, bank): take the method's default
         cash_account_id = case when p_method <> p.method then null else p.cash_account_id end,
         note = left(trim(coalesce(p_note, '') || ' [Changed by super admin: '
                     || coalesce(nullif(array_to_string(chg, ', '), ''), 'note only') || '. ' || why || ']'), 1000)
   where id = p_id
  returning * into n;   -- payments_before checks allocations; gl_doc_after re-posts the journal entry

  if p.rental_id is not null then
    insert into public.rental_events (rental_id, action, details, actor, actor_name)
    values (p.rental_id, 'edited', left(format('Payment %s changed by super admin: %s. Reason: %s', p.ref,
                                               coalesce(nullif(array_to_string(chg, ', '), ''), 'note only'), why), 2000),
            auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));
  end if;
  return jsonb_build_object('ref', n.ref, 'amount', n.amount_base, 'old_amount', p.amount_base, 'kind', n.kind, 'changes', to_jsonb(chg));
end $$;

create or replace function public.revoke_payment(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.payments; why text := left(trim(coalesce(p_reason, '')), 300);
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can revoke a payment'; end if;
  select * into p from public.payments where id = p_id for update;
  if p.id is null then raise exception 'Payment not found'; end if;
  if p.status = 'cancelled' then raise exception 'Payment % is already cancelled', p.ref; end if;
  if why = '' then raise exception 'Give the reason for revoking'; end if;
  update public.payments set status = 'cancelled', cancel_reason = why, cancelled_at = now(), cancelled_by = auth.uid() where id = p_id;
  if p.rental_id is not null then
    insert into public.rental_events (rental_id, action, details, actor, actor_name)
    values (p.rental_id, 'edited', left(format('Payment %s (%s %s) revoked by super admin. Reason: %s', p.ref, replace(p.kind, '_', ' '), p.amount_base, why), 2000),
            auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));
  end if;
  return jsonb_build_object('ref', p.ref, 'amount', p.amount_base, 'kind', p.kind);
end $$;

-- ───────────────────────── changing or cancelling a payment: super admin only ─────────────────────────
-- Taking a payment stays as it was (payments_insert). Changes, cancels and deletes were admin / accountant.
drop policy if exists payments_update on public.payments;
create policy payments_update on public.payments for update to authenticated
  using ((select private.is_super_admin())) with check ((select private.is_super_admin()));
drop policy if exists payments_delete on public.payments;
create policy payments_delete on public.payments for delete to authenticated using ((select private.is_super_admin()));

create or replace function public.cancel_payment(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can cancel a payment'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason for cancelling'; end if;
  perform public.revoke_payment(p_id, p_reason);
end $$;

revoke all on function public.super_edit_rental(uuid, timestamptz, timestamptz, timestamptz, int, numeric, text),
  public.super_edit_payment(uuid, text, text, numeric, timestamptz, text, text, text), public.revoke_payment(uuid, text),
  public.cancel_payment(uuid, text) from public, anon;
grant execute on function public.super_edit_rental(uuid, timestamptz, timestamptz, timestamptz, int, numeric, text),
  public.super_edit_payment(uuid, text, text, numeric, timestamptz, text, text, text), public.revoke_payment(uuid, text),
  public.cancel_payment(uuid, text) to authenticated;

-- ───────────────────────── open agreements: recount their days with the new rule ─────────────────────────
-- Booked and running agreements are not in the ledger yet, so they are recalculated now (each change is in the
-- agreement history and the activity log). Returned agreements keep the days and totals they were closed with;
-- the super admin can correct one with "Edit days". The table at the end lists what changed.
create temp table if not exists v39_recount (ref text, status text, old_days int, new_days int, old_total numeric, new_total numeric, note text);
truncate v39_recount;
do $$
declare r record; n public.rentals;
begin
  for r in select * from public.rentals where status in ('booked','active') and days_charged is null order by ref loop
    begin
      update public.rentals set start_at = start_at where id = r.id returning * into n;   -- rentals_before recounts
      if n.days <> r.days or n.total <> r.total then
        insert into v39_recount values (r.ref, r.status, r.days, n.days, r.total, n.total, '');
      end if;
    exception when others then
      insert into v39_recount values (r.ref, r.status, r.days, null, r.total, null, 'not recounted: ' || sqlerrm);
    end;
  end loop;
end $$;
select ref as agreement, status, old_days, new_days, old_total, new_total, note from v39_recount order by agreement;
