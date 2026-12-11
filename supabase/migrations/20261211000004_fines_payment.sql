-- Anamira ERP v3.14: "Fines · salik-darb-parking" in Rentals → Take payment.
--
-- public.take_fines_payment() does in one step (all or nothing):
--   1. invoices the picked fines of the agreement that are recorded in Fines & Salik (charged, not invoiced yet),
--      with their own prices and VAT, exactly like the invoice made on return (private.fines_invoice);
--   2. invoices an amount typed by hand for charges that are not recorded (kind 'fines', description
--      'salik-darb-parking' unless another one is given), with no VAT, or with VAT inside the amount if asked;
--   3. records the customer's payment of the total of those invoices on the agreement, allocated to them.
-- The invoices are kind 'fines', so they post to "Invoices · fines" income (+ VAT output) and the payment to
-- the customer's account, like every other fines invoice. The agreement's balance and printout add them as fines.
-- Fines invoiced here get their invoice, so the return does not invoice them a second time.
-- Who: everyone who can take payments (team members need "edit" on Payments).
-- Safe to run more than once.

create or replace function public.take_fines_payment(
  p_rental uuid,
  p_fines uuid[] default '{}',
  p_amount numeric default 0,
  p_includes_vat boolean default false,
  p_description text default 'salik-darb-parking',
  p_method text default 'cash',
  p_note text default '')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r public.rentals; ids uuid[]; want int; inv uuid; i public.invoices; pay public.payments;
  refs text[] := '{}'; invs uuid[] := '{}'; tot numeric := 0; descr text; amt numeric;
begin
  if not (private.has_role('admin','manager','agent','accountant','staff') and private.staff_ok(2, 'payments')) then
    raise exception 'You do not have access to take payments';
  end if;
  select * into r from public.rentals where id = p_rental for update;
  if r.id is null then raise exception 'Rental not found'; end if;
  if r.status = 'cancelled' then raise exception 'Rental % is cancelled', r.ref; end if;
  if coalesce(p_method, '') not in ('cash','card','bank','cheque') then raise exception 'Pick how the customer paid'; end if;
  amt := round(coalesce(p_amount, 0), 2);
  if amt < 0 then raise exception 'The amount cannot be negative'; end if;
  if amt > 1000000 then raise exception 'The amount is too large'; end if;
  descr := left(coalesce(nullif(btrim(p_description), ''), 'salik-darb-parking'), 200);

  -- 1. recorded fines of this agreement that can still be invoiced
  want := (select count(distinct x) from unnest(coalesce(p_fines, '{}'::uuid[])) x);
  if want > 1000 then raise exception 'Pick at most 1000 fines at a time'; end if;
  if want > 0 then
    select array_agg(x.id) into ids from (
      select f.id from public.fines f
       where f.id = any(p_fines) and f.rental_id = r.id and f.status = 'charged' and f.invoice_id is null and f.customer_id is not null
         for update) x;
    if coalesce(cardinality(ids), 0) <> want then
      raise exception 'Some of the picked fines are already invoiced or are not charged to %. Reload and try again.', r.ref;
    end if;
    inv := private.fines_invoice(ids);
    update public.invoices set description = left(descr || ' · ' || description, 500) where id = inv returning * into i;
    refs := refs || i.ref; invs := invs || i.id; tot := tot + i.total;
  end if;

  -- 2. an amount typed by hand for charges not recorded in Fines & Salik
  if amt > 0 then
    insert into public.invoices (customer_id, rental_id, kind, description, amount, vat, vat_treatment, entered_amount)
    values (r.customer_id, r.id, 'fines', descr, amt, 0, case when p_includes_vat then 'inclusive' else 'none' end, amt)
    returning * into i;
    refs := refs || i.ref; invs := invs || i.id; tot := tot + i.total;
  end if;

  if tot <= 0 then raise exception 'Pick the fines or enter the amount'; end if;

  -- 3. the customer pays the fines now
  insert into public.payments (rental_id, customer_id, kind, method, amount, paid_at, note)
  values (r.id, r.customer_id, 'payment', p_method, tot, now(),
          left(concat_ws(' · ', 'Fines: ' || descr, array_to_string(refs, ', '), nullif(btrim(coalesce(p_note, '')), '')), 500))
  returning * into pay;
  -- the payment settles those invoices, so they show as paid
  insert into public.allocations (payment_id, invoice_id, amount, note)
  select pay.id, x.id, x.total, 'Fines paid at Take payment' from public.invoices x where x.id = any(invs) and x.total > 0;

  return jsonb_build_object('invoices', to_jsonb(refs), 'payment', pay.ref, 'total', tot);
end $$;

revoke all on function public.take_fines_payment(uuid, uuid[], numeric, boolean, text, text, text) from public, anon;
grant execute on function public.take_fines_payment(uuid, uuid[], numeric, boolean, text, text, text) to authenticated;
