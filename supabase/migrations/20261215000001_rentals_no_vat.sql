-- Anamira ERP v3.17: rentals are non-VAT (15 Dec 2026).
-- The owner's rule: rental agreements, past and present, carry no VAT. What customers paid is what they paid.
--   * settings.rental_vat_rate (default 0) is the VAT % a new rental agreement gets. rentals.vat_rate defaults to it.
--     settings.vat_rate stays the company VAT % for invoices (fines admin fee, damage), bills and expenses.
--   * private.rentals_remove_vat() sets VAT to 0 on every agreement that still has VAT. Each agreement keeps its OWN
--     agreed amount (days × its daily rate + extras + extra km − discount): the car's price list is not used.
--       - price included VAT (most agreements): the total stays exactly the same; the VAT inside it becomes rental income.
--       - VAT was added on top: the 5 % added on top is taken off, so the total is the agreed amount.
--     It goes through the VAT-correction path of rentals_before (anamira.vat_fix), so only vat_rate / subtotal / vat /
--     total change. price_includes_vat is NOT touched (that would re-price Salik / Darb). Payments are not touched.
--     Returned agreements re-post their income entry (old one reversed, new one with VAT 0) through the normal
--     document posting. Manual journal entries, expenses, bills, vouchers, invoices and payments are not touched.
--     An agreement whose return date is in a CLOSED accounting month is skipped and listed (reopen the month to include it).
--     Every change is in the agreement history and the activity log.
--   * The VAT check no longer asks "No VAT on this agreement?" while the rental VAT % is 0.
-- Safe to run more than once: the second run finds nothing left to change.

alter table public.settings add column if not exists rental_vat_rate numeric(5,2) not null default 0;
alter table public.settings drop constraint if exists settings_rental_vat_rate_chk;
alter table public.settings add constraint settings_rental_vat_rate_chk check (rental_vat_rate between 0 and 100);

create or replace function private.default_rental_vat_rate() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.rental_vat_rate from public.settings s limit 1), 0) $$;
revoke all on function private.default_rental_vat_rate() from public, anon;
grant execute on function private.default_rental_vat_rate() to authenticated;
alter table public.rentals alter column vat_rate set default private.default_rental_vat_rate();

-- ───────────────────────── set VAT to 0 on every agreement ─────────────────────────
create or replace function private.rentals_remove_vat()
returns table (ref text, status text, customer text, old_vat_rate numeric, old_vat numeric, old_total numeric,
               new_total numeric, total_change numeric, rental_payments numeric, balance_on_agreement numeric, result text)
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; n public.rentals; d date; paid numeric;
begin
  if not (auth.uid() is null or private.is_super_admin()) then
    raise exception 'Only the super admin (or the SQL Editor) can remove VAT from all agreements';
  end if;
  for r in select x.* from public.rentals x where x.vat_rate <> 0 or x.vat <> 0 order by x.created_at, x.ref loop
    paid := coalesce((select sum(case when p.kind in ('payment','advance') then p.amount when p.kind = 'refund' then -p.amount else 0 end)
                        from public.payments p where p.rental_id = r.id and p.status <> 'cancelled'), 0);
    d := private.dxb_date(coalesce(r.returned_at, r.end_at, now()));
    ref := r.ref; status := r.status; customer := (select c.full_name from public.customers c where c.id = r.customer_id);
    old_vat_rate := r.vat_rate; old_vat := r.vat; old_total := r.total; rental_payments := paid;
    if r.status = 'returned' and not private.period_open(d) then
      new_total := r.total; total_change := 0; balance_on_agreement := r.total - paid;
      result := 'SKIPPED: ' || to_char(d, 'Mon YYYY') || ' is a closed accounting month. Reopen it and run this again.';
      return next; continue;
    end if;
    perform set_config('anamira.vat_fix', r.id::text, true);
    update public.rentals x set vat_rate = 0 where x.id = r.id returning x.* into n;
    perform set_config('anamira.vat_fix', '', true);
    new_total := n.total; total_change := n.total - r.total; balance_on_agreement := case when r.status = 'cancelled' then 0 else n.total - paid end;
    result := case when r.status = 'cancelled' then 'VAT removed (cancelled agreement, no money involved)'
                   when n.total = r.total then 'VAT removed: total unchanged, the VAT inside it is now rental income'
                   else 'VAT removed: the VAT added on top (' || (r.total - n.total) || ') is taken off' end;
    return next;
  end loop;
end $$;
revoke all on function private.rentals_remove_vat() from public, anon, authenticated;

-- ───────────────────────── VAT check: no "No VAT?" question on non-VAT rentals ─────────────────────────
create or replace function private.vat_check_rows()
returns table (source text, id uuid, ref text, doc_date date, party text, status text, treatment text, vat_rate numeric,
               net numeric, vat numeric, total numeric, issue text, severity text, message text,
               fix_mode text, new_net numeric, new_vat numeric, new_total numeric)
language sql stable security definer set search_path = '' as $$
  with s as (select coalesce(vat_rate, 5) as rate, coalesce(rental_vat_rate, 0) as rental_rate from public.settings limit 1),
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
                                    round(rr.gross * rr.fix_rate / (100 + rr.fix_rate), 2)), rr.vat_rate = 0 and rr.subtotal > 0
                                    and coalesce((select rental_rate from s), 0) > 0)  -- v3.17: rentals are non-VAT by default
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

-- ───────────────────────── run it ─────────────────────────
select * from private.rentals_remove_vat();
