-- Anamira ERP v3.29: the super admin clears what is left on a returned agreement (Rentals → Balance → Clear).
--
-- Why: the agent sometimes agrees a special price with the customer, so the money taken differs a little from the
-- price the system worked out (for example AED 1,110 taken on an AED 1,080 agreement shows a balance of AED −30).
--
--   public.super_clear_balance(id, reason): super admin only, returned agreements only. The agreement's price is
--   set to exactly what the customer paid, so the balance becomes 0:
--     · balance below 0 (customer paid more): the price goes UP by that amount (discount first, then extras);
--     · balance above 0 (customer paid less): the price goes DOWN by that amount (discount).
--   Payments are not touched. Because the price itself changes, the income history follows the money really taken:
--   the rental income entry is reversed and posted again with the new total (on the return date, or today when that
--   month is closed), and Reports (revenue by month and by car), the customer statement and the balance check all
--   read the new total. Nothing is written off to another account.
--   Refused when: the agreement is not returned, nothing is owed or due back, the agreement has VAT (use Edit price),
--   or the customer still owes money and the agreement has open invoices (Salik / fines): it would then be unclear
--   whether the money missing is rent or fines.
--   The agreement history and the activity log keep the old and new price and the reason.
--
-- Nothing already in the books changes by running this file: it only adds one function. Safe to run more than once.

create or replace function public.super_clear_balance(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; n public.rentals; b public.rental_balances; why text := left(trim(coalesce(p_reason, '')), 300);
        diff numeric; nd numeric; ne numeric; target numeric; after numeric;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can clear the balance of an agreement'; end if;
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

  perform set_config('anamira.super_edit', p_id::text, true);
  update public.rentals set extras = round(ne, 2), discount = round(nd, 2) where id = p_id returning * into n;
  perform set_config('anamira.super_edit', '', true);
  if n.total <> target or n.days <> r.days then
    raise exception 'Rental % could not be cleared: the price would come to % for % day(s), expected % for % day(s). Use Edit price.', r.ref, n.total, n.days, target, r.days;
  end if;

  select balance into after from public.rental_balances where rental_id = p_id;
  if abs(coalesce(after, 0)) >= 0.01 then raise exception 'Rental % could not be cleared (balance left %)', r.ref, after; end if;

  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  values (p_id, 'edited',
          left(format('Balance %s cleared by super admin: price set to what the customer paid. Total %s → %s (extras %s → %s, discount %s → %s). Reason: %s',
                      diff, r.total, n.total, r.extras, n.extras, r.discount, n.discount, why), 2000),
          auth.uid(), coalesce((select full_name from public.profiles where id = auth.uid()), 'system'));

  return jsonb_build_object('ref', n.ref, 'cleared', diff, 'old_total', r.total, 'total', n.total, 'balance', after);
end $$;

revoke all on function public.super_clear_balance(uuid, text) from public, anon;
grant execute on function public.super_clear_balance(uuid, text) to authenticated;
