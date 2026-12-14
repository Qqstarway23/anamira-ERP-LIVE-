-- Anamira ERP: before / after check for v3.16 (read-only, changes nothing).
-- Run it in the Supabase SQL Editor BEFORE running the v3.16 SQL, keep the result (Export → CSV, or a screenshot),
-- then run it again AFTER. Every row of the "Fingerprint" and "Saed" sections must show the same value both times:
-- same counts, same totals, same last numbers, same codes in the "value" column. The "Expense check" rows must be OK.
-- It looks at everything entered up to the end of 14 Dec 2026 (Dubai time), so work done later does not change it.
-- Run the two checks close together: an old document that someone changes in between would change its fingerprint.
with cutoff as (select timestamptz '2026-12-15 00:00:00+04' as at),
saed as (select p.id, p.full_name, p.email, p.role from public.profiles p
          where lower(p.full_name) like any (array['%saed%','%saeed%','%saeid%','%sayed%','%saied%'])
             or lower(p.email)     like any (array['%saed%','%saeed%','%saeid%','%sayed%','%saied%'])),
old_j as (select j.* from public.journals j, cutoff c where j.created_at < c.at),
old_l as (select l.*, j.created_by as j_by, j.status as j_status from public.journal_lines l join old_j j on j.id = l.journal_id),
old_e as (select e.* from public.expenses e, cutoff c where e.created_at < c.at),
-- the account each expense should post to: the one picked on it, else the posting account of its category
exp_acct as (select e.id, coalesce(e.account_id, m.account_id) as acct from old_e e left join public.gl_mappings m on m.key = 'exp_' || e.category),
exp_live as (select e.id, e.amount, e.vat, x.acct, j.id as jid, j.ref,
                    (select count(*) from public.journals k where k.source_type = 'expense' and k.source_id = e.id::text and k.status = 'posted' and k.reversal_of is null) as n_live,
                    (select sum(l.debit) from public.journal_lines l where l.journal_id = j.id and l.account_id = x.acct) as dr_acct,
                    (select sum(l.credit) from public.journal_lines l where l.journal_id = j.id) as cr_total
               from old_e e join exp_acct x on x.id = e.id
               left join public.journals j on j.source_type = 'expense' and j.source_id = e.id::text and j.status = 'posted' and j.reversal_of is null),
out_rows as (
  -- 1. Fingerprint of the books (must be the same before and after)
  select 1 as "#", 'Fingerprint' as section, 'Expenses' as item,
         count(*)::text || ' expenses · amount ' || coalesce(sum(amount), 0) || ' · VAT ' || coalesce(sum(vat), 0) as value,
         md5(coalesce(string_agg(concat_ws('|', id, spent_on, category, amount, vat, method, vehicle_id, account_id, cash_account_id, description), ',' order by id), '')) as detail
    from old_e
  union all
  select 1, 'Fingerprint', 'Expenses by category',
         coalesce(string_agg(category || ' ' || n || ' / ' || amt, ' · ' order by category), 'none'), ''
    from (select category, count(*) n, sum(amount + vat) amt from old_e group by category) q
  union all
  select 1, 'Fingerprint', 'Journal entries',
         count(*)::text || ' entries · posted ' || count(*) filter (where status = 'posted') || ' · reversed ' || count(*) filter (where status = 'reversed')
           || ' · draft/pending ' || count(*) filter (where status in ('draft','pending')) || ' · last number JV-' || coalesce(max(nullif(regexp_replace(ref, '\D', '', 'g'), '')::bigint), 0),
         md5(coalesce(string_agg(concat_ws('|', id, ref, entry_date, status, total, source_type, source_id, reversal_of, reversed_by, description, reference), ',' order by ref), ''))
    from old_j
  union all
  select 1, 'Fingerprint', 'Journal lines',
         count(*)::text || ' lines · debits ' || coalesce(sum(debit), 0) || ' · credits ' || coalesce(sum(credit), 0),
         md5(coalesce(string_agg(concat_ws('|', id, journal_id, line_no, account_id, debit, credit, memo, branch_id, vehicle_id, customer_id, supplier_id, employee_id, tax_base), ',' order by id), ''))
    from old_l
  union all
  select 1, 'Fingerprint', 'Balance per account (posted)',
         count(*)::text || ' accounts used', md5(coalesce(string_agg(code || '=' || bal, ',' order by code), ''))
    from (select a.code, sum(l.debit - l.credit) bal from old_l l join public.accounts a on a.id = l.account_id
           where l.j_status in ('posted','reversed') group by a.code) q
  union all
  select 1, 'Fingerprint', 'Trial balance (debits − credits)',
         coalesce(sum(debit - credit), 0)::text, case when coalesce(sum(debit - credit), 0) = 0 then 'balanced' else 'NOT BALANCED' end
    from old_l where j_status in ('posted','reversed')
  -- 2. What Saed entered
  union all
  select 2, 'Saed', 'Profile found', coalesce(string_agg(full_name || ' (' || email || ', ' || role || ')', '; '), 'no profile named Saed found'), '' from saed
  union all
  select 2, 'Saed', 'Expenses entered by Saed',
         count(*)::text || ' expenses · amount ' || coalesce(sum(amount), 0) || ' · VAT ' || coalesce(sum(vat), 0),
         md5(coalesce(string_agg(concat_ws('|', id, spent_on, category, amount, vat, method, vehicle_id, account_id, cash_account_id), ',' order by id), ''))
    from old_e where created_by in (select id from saed)
  union all
  select 2, 'Saed', 'Journal entries made by Saed',
         count(*)::text || ' entries · total ' || coalesce(sum(total), 0) || ' · numbers ' || coalesce(string_agg(ref, ', ' order by ref), '—'),
         md5(coalesce(string_agg(concat_ws('|', id, ref, entry_date, status, total), ',' order by ref), ''))
    from old_j where created_by in (select id from saed)
  union all
  select 2, 'Saed', 'Supplier bills by Saed', count(*)::text || ' bills · total ' || coalesce(sum(total), 0),
         md5(coalesce(string_agg(concat_ws('|', id, ref, bill_date, category, amount, vat, status), ',' order by ref), ''))
    from public.bills, cutoff c where created_at < c.at and created_by in (select id from saed)
  union all
  select 2, 'Saed', 'Vouchers by Saed', count(*)::text || ' vouchers · total ' || coalesce(sum(amount_base), 0),
         md5(coalesce(string_agg(concat_ws('|', id, ref, paid_on, purpose, amount, status), ',' order by ref), ''))
    from public.vouchers, cutoff c where created_at < c.at and created_by in (select id from saed)
  -- 3. Each expense: one live entry, on the right account, for the right amount (OK / PROBLEM)
  union all
  select 3, 'Expense check', 'Posted once, right account, right amount',
         case when count(*) filter (where n_live <> 1 or coalesce(dr_acct, 0) <> amount or coalesce(cr_total, 0) <> amount + vat) = 0 then 'OK' else 'PROBLEM' end,
         count(*)::text || ' expenses checked' || coalesce(' · look at: ' || string_agg(id::text || ' ' || coalesce(ref, 'no entry'), ', ')
           filter (where n_live <> 1 or coalesce(dr_acct, 0) <> amount or coalesce(cr_total, 0) <> amount + vat), '')
    from exp_live
  union all
  -- 4. Saed's expenses one by one (for comparing by eye)
  select 4, 'Saed expense', to_char(e.spent_on, 'DD-MM-YYYY') || ' · ' || e.category,
         'amount ' || e.amount || ' · VAT ' || e.vat || ' · total ' || (e.amount + e.vat) || ' · account ' || coalesce(a.code, '?') || ' · entry ' || coalesce(x.ref, 'none'),
         left(e.description, 80)
    from old_e e join exp_live x on x.id = e.id left join public.accounts a on a.id = x.acct
   where e.created_by in (select id from saed)
)
select * from out_rows order by "#", section, item, value, detail;
