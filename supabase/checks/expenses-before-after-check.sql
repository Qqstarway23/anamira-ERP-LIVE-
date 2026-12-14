-- Anamira ERP: before / after check for v3.16 (read-only, changes nothing).
-- Run it in the Supabase SQL Editor BEFORE running the v3.16 SQL, keep the result (Export → CSV, or a screenshot),
-- then run it again AFTER. Every row of the "Fingerprint" and "Saed" sections must show the same value both times:
-- same counts, same totals, same last numbers, same codes in the "value" column. The "Expense check" rows must be OK.
-- Updated 14 Dec 2026 evening: it covers EVERYTHING in the database when it runs, including what Saed added or changed
-- today, and section 5 lists Saed's changes from the activity log (today and the last 30 days).
-- Run the two checks right before and right after the update, with nobody entering anything in between:
-- a new or changed document in between would (correctly) change the fingerprint. Row 0 "Checked at" changes every run.
with cutoff as (select timestamptz 'infinity' as at),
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
saed_log as (select a.* from public.activity_log a where a.actor in (select id from saed) and a.at >= now() - interval '30 days'),
out_rows as (
  select 0 as "#", 'Checked at' as section, '(changes every run)' as item, to_char(now() at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI:SS') || ' Dubai' as value, '' as detail
  union all
  -- 1. Fingerprint of the books (must be the same before and after)
  select 1, 'Fingerprint', 'Expenses',
         count(*)::text || ' expenses · amount ' || coalesce(sum(amount), 0) || ' · VAT ' || coalesce(sum(vat), 0),
         md5(coalesce(string_agg(concat_ws('|', id, spent_on, category, amount, vat, method, vehicle_id, account_id, cash_account_id, description), ',' order by id), ''))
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
  -- 5. Saed's changes in the activity log: what he added, changed or deleted today and in the last 30 days, per list
  union all
  select 5, 'Saed activity', entity || ' · ' || action,
         count(*) filter (where (at at time zone 'Asia/Dubai')::date = (now() at time zone 'Asia/Dubai')::date)::text || ' today · '
           || count(*)::text || ' in 30 days · last ' || to_char(max(at) at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI'),
         md5(string_agg(id::text, ',' order by id))
    from saed_log group by entity, action
  union all
  select 5, 'Saed activity', 'Total changes in the log', count(*)::text, coalesce(max(id)::text, '') from saed_log
)
select * from out_rows order by "#", section, item, value, detail;
