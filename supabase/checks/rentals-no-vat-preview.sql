-- Anamira ERP v3.17: rentals without VAT — PREVIEW and BEFORE / AFTER check (read-only, changes nothing).
-- Run it BEFORE anamira-v3.17-rentals-no-vat.sql and keep the result (screenshot or Export → CSV), then run it AFTER.
--   Section A lists every agreement that still has VAT, with what the update will make of it:
--     "Total stays"  = the price included VAT: the customer's total is the same, the VAT inside becomes rental income.
--     "VAT taken off" = 5% was added on top: it is taken off, so the total is the agreed amount (days × the agreement's
--                      own daily rate + extras + extra km − discount). The car's price list is NOT used.
--     "Balance after" = new total − rental payments on that agreement (payments themselves are never changed).
--   After the update section A must be empty ("Nothing left").
--   Section B is a fingerprint of everything the update must NOT touch: payments, manual journal entries (Saed's
--   included), expenses, bills, vouchers, invoices and their postings. Every row of B must be the same before and after.
--   Row 0 "Checked at" changes every run. Run before and after right after each other, with nobody entering anything.
with saed as (select p.id from public.profiles p
               where lower(p.full_name) like any (array['%saed%','%saeed%','%saeid%','%sayed%','%saied%'])
                  or lower(p.email)     like any (array['%saed%','%saeed%','%saeid%','%saied%','%sayed%'])),
r as (select x.*, c.full_name as cust,
             case when x.price_includes_vat then x.total else x.subtotal end as gross,
             coalesce((select sum(case when p.kind in ('payment','advance') then p.amount when p.kind = 'refund' then -p.amount else 0 end)
                         from public.payments p where p.rental_id = x.id and p.status <> 'cancelled'), 0) as paid,
             private.dxb_date(coalesce(x.returned_at, x.end_at, now())) as post_day
        from public.rentals x left join public.customers c on c.id = x.customer_id
       where x.vat_rate <> 0 or x.vat <> 0),
oj as (select j.* from public.journals j where j.source_type <> 'rental'),
out_rows as (
  select 0 as "#", 'Checked at' as section, '(changes every run)' as item,
         to_char(now() at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI:SS') || ' Dubai' as value, '' as detail
  union all
  select 1, 'A. Agreements with VAT', 'Summary',
         count(*) || ' agreements · VAT now ' || coalesce(sum(vat) filter (where status <> 'cancelled'), 0)
           || ' · totals now ' || coalesce(sum(total) filter (where status <> 'cancelled'), 0)
           || ' → after ' || coalesce(sum(gross) filter (where status <> 'cancelled'), 0),
         case when count(*) = 0 then 'Nothing left: every agreement is without VAT'
              else count(*) filter (where total = gross) || ' total stays · ' || count(*) filter (where total <> gross) || ' VAT taken off'
                   || coalesce(' · ' || nullif(count(*) filter (where status = 'returned' and not private.period_open(post_day)), 0) || ' in a CLOSED month (will be skipped)', '') end
    from r
  union all
  select 2, 'A. Agreements with VAT', ref || ' · ' || status || ' · ' || coalesce(cust, ''),
         'Total ' || total || ' (VAT ' || vat || ' at ' || vat_rate::float8 || '%) → ' || gross || ' no VAT',
         case when total = gross then 'Total stays' else 'VAT taken off: ' || (total - gross) end
           || case when status = 'cancelled' then ' · cancelled' else ' · rental payments ' || paid || ' · balance after ' || (gross - paid) end
           || case when status = 'returned' and not private.period_open(post_day) then ' · CLOSED month ' || to_char(post_day, 'Mon YYYY') || ': will be skipped' else '' end
    from r
  union all
  select 3, 'B. Must not change', 'Payments',
         count(*) || ' · amount ' || coalesce(sum(amount), 0) || ' · cancelled ' || count(*) filter (where status = 'cancelled'),
         md5(coalesce(string_agg(concat_ws('|', id, rental_id, customer_id, kind, method, amount, paid_at, status), ',' order by id), ''))
    from public.payments
  union all
  select 3, 'B. Must not change', 'Journal entries (not rental agreements)',
         count(*) || ' entries · manual ' || count(*) filter (where source_type = 'manual') || ' · last ' || coalesce(max(ref), '—'),
         md5(coalesce(string_agg(concat_ws('|', id, ref, entry_date, status, source_type, source_id, reversal_of, reversed_by), ',' order by id), ''))
    from oj
  union all
  select 3, 'B. Must not change', 'Their journal lines',
         count(*) || ' lines · debit ' || coalesce(sum(l.debit), 0) || ' · credit ' || coalesce(sum(l.credit), 0),
         md5(coalesce(string_agg(concat_ws('|', l.id, l.account_id, l.debit, l.credit), ',' order by l.id), ''))
    from public.journal_lines l join oj on oj.id = l.journal_id
  union all
  select 3, 'B. Must not change', 'Expenses',
         count(*) || ' · amount ' || coalesce(sum(amount), 0) || ' · VAT ' || coalesce(sum(vat), 0),
         md5(coalesce(string_agg(concat_ws('|', id, spent_on, amount, vat, account_id, vehicle_id), ',' order by id), ''))
    from public.expenses
  union all
  select 3, 'B. Must not change', 'Bills',
         count(*) || ' · amount ' || coalesce(sum(amount), 0) || ' · VAT ' || coalesce(sum(vat), 0),
         md5(coalesce(string_agg(concat_ws('|', id, amount, vat, status), ',' order by id), ''))
    from public.bills
  union all
  select 3, 'B. Must not change', 'Vouchers',
         count(*) || ' · amount ' || coalesce(sum(amount), 0),
         md5(coalesce(string_agg(concat_ws('|', id, amount, status), ',' order by id), ''))
    from public.vouchers
  union all
  select 3, 'B. Must not change', 'Invoices',
         count(*) || ' · amount ' || coalesce(sum(amount), 0) || ' · VAT ' || coalesce(sum(vat), 0),
         md5(coalesce(string_agg(concat_ws('|', id, amount, vat, status), ',' order by id), ''))
    from public.invoices
  union all
  select 3, 'B. Must not change', 'Saed''s entries and documents',
         (select count(*) from oj where oj.created_by in (select id from saed)) || ' journal entries · '
           || (select count(*) from public.expenses e where e.created_by in (select id from saed)) || ' expenses · '
           || (select count(*) from public.payments p where p.created_by in (select id from saed)) || ' payments',
         md5(coalesce((select string_agg(concat_ws('|', oj.id, oj.ref, oj.status, oj.total), ',' order by oj.id) from oj where oj.created_by in (select id from saed)), '')
             || coalesce((select string_agg(concat_ws('|', e.id, e.amount, e.vat), ',' order by e.id) from public.expenses e where e.created_by in (select id from saed)), ''))
)
select * from out_rows order by "#", section, item;
