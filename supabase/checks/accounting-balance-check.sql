-- Anamira ERP · accounting balance check (READ-ONLY)
-- Run it in Supabase → SQL Editor. It only reads: it changes nothing, so it is safe to run at any time, as often as you like.
--
-- One row per finding, problems first. A check that found nothing shows one "OK" row.
--   result  PROBLEM = numbers that do not agree and need fixing
--           CHECK   = worth a look (often older documents not yet in the books, or a manual journal entry)
--           OK      = nothing found
--           INFO    = totals for reference
with
posted as (            -- what the reports count: posted entries, and reversed ones together with their reversal
  select j.* from public.journals j where j.status in ('posted','reversed')),
pl as (
  select l.*, j.entry_date, j.ref as jref, j.status as jstatus, j.source_type, j.source_id
    from public.journal_lines l join posted j on j.id = l.journal_id),
live as (              -- the one current entry of each document
  select j.source_type, j.source_id, count(*) as n, sum(j.total) as total, string_agg(j.ref, ', ' order by j.ref) as refs
    from public.journals j where j.status = 'posted' and j.reversal_of is null and j.source_type <> 'manual'
   group by 1, 2),
m as (select key, account_id from public.gl_mappings),
ar as (select account_id from m where key = 'ar'),
ap as (select account_id from m where key = 'ap'),
-- what each document should have in the books (same rules as private.gl_post_*)
want as (
  select 'rental' as src, r.id::text as id, r.ref, case when r.status = 'returned' and r.total > 0 then r.total else 0 end as amt from public.rentals r
  union all select 'invoice', i.id::text, i.ref, case when i.status = 'open' and i.total > 0 then i.total else 0 end from public.invoices i
  union all select 'payment', p.id::text, p.ref, case when p.status = 'posted' then p.amount_base else 0 end from public.payments p
  union all select 'bill', b.id::text, b.ref, case when b.status = 'open' and b.total > 0 then b.total else 0 end from public.bills b
  union all select 'expense', e.id::text, 'Expense ' || e.category || ' ' || e.spent_on, greatest(e.amount + e.vat, 0) from public.expenses e
  union all select 'voucher', v.id::text, v.ref, case when v.status = 'posted' then v.amount_base else 0 end from public.vouchers v
  union all select 'fine', f.id::text, coalesce(nullif(f.reference, ''), f.kind),
                   case when f.status = 'employee' and f.employee_id is not null and f.amount > 0 then f.amount else 0 end from public.fines f
  union all select 'allocation', a.id::text, p.ref, case when p.kind = 'advance' and p.status = 'posted' then a.amount else 0 end
              from public.allocations a join public.payments p on p.id = a.payment_id),
-- vouchers that post to supplier payables (same rule as private.gl_voucher_counter)
v_ap as (
  select v.* from public.vouchers v
   where v.status = 'posted' and v.party_type = 'supplier'
     and (v.account_id = coalesce((select (to_jsonb(s)->>'payable_account_id')::uuid from public.suppliers s where s.id = v.supplier_id), (select account_id from ap))
          or (v.account_id is null and (v.direction = 'receipt' or v.purpose in ('bill','advance','refund','other'))))),
sup as (
  select s.id, s.code, s.name,
         coalesce((select sum(b.total) from public.bills b where b.supplier_id = s.id and b.status = 'open' and b.total > 0), 0)
       - coalesce((select sum(case when v.direction = 'payment' then v.amount_base else -v.amount_base end) from v_ap v where v.supplier_id = s.id), 0) as expected,
         coalesce((select sum(l.credit - l.debit) from pl l where l.supplier_id = s.id and l.account_id = coalesce((to_jsonb(s)->>'payable_account_id')::uuid, (select account_id from ap))), 0) as books
    from public.suppliers s),
cus as (
  select c.id, c.code, c.full_name,
         coalesce((select sum(r.total) from public.rentals r where r.customer_id = c.id and r.status = 'returned' and r.total > 0), 0)
       + coalesce((select sum(i.total) from public.invoices i where i.customer_id = c.id and i.status = 'open' and i.total > 0), 0)
       + coalesce((select sum(case p.kind when 'refund' then p.amount_base when 'payment' then -p.amount_base else 0 end)
                     from public.payments p where p.customer_id = c.id and p.status = 'posted'), 0)
       - coalesce((select sum(a.amount) from public.allocations a join public.payments p on p.id = a.payment_id
                    where p.customer_id = c.id and p.kind = 'advance' and p.status = 'posted'), 0) as expected,
         coalesce((select sum(l.debit - l.credit) from pl l where l.customer_id = c.id and l.account_id = (select account_id from ar)), 0) as books
    from public.customers c),
tb as (select coalesce(sum(debit), 0) as dr, coalesce(sum(credit), 0) as cr from pl),
by_type as (
  select a.type, sum(l.debit - l.credit) as bal from pl l join public.accounts a on a.id = l.account_id group by a.type),
found as (
  -- 1. The whole ledger: total debits = total credits
  select 1 as n, 'Trial balance (all entries)' as check_name, 'PROBLEM' as result, '' as reference,
         'Debits ' || dr || ' and credits ' || cr || ' differ' as detail, dr - cr as amount
    from tb where dr <> cr
  -- 2. Each entry balances
  union all
  select 2, 'Unbalanced journal entries', 'PROBLEM', j.ref,
         j.status || ' entry ' || j.entry_date || ': debits ' || coalesce(sum(l.debit), 0) || ', credits ' || coalesce(sum(l.credit), 0),
         coalesce(sum(l.debit), 0) - coalesce(sum(l.credit), 0)
    from public.journals j left join public.journal_lines l on l.journal_id = j.id
   where j.status in ('posted','reversed','pending')
   group by j.id, j.ref, j.status, j.entry_date
  having coalesce(sum(l.debit), 0) <> coalesce(sum(l.credit), 0) or count(l.id) < 2
  -- 3. Entry total = its debits
  union all
  select 3, 'Entry total differs from its lines', 'PROBLEM', j.ref, 'Header says ' || j.total || ', lines add up to ' || sum(l.debit), j.total - sum(l.debit)
    from posted j join public.journal_lines l on l.journal_id = j.id
   group by j.id, j.ref, j.total having j.total <> sum(l.debit)
  -- 4. Bad lines: both sides, negative, or a heading account
  union all
  select 4, 'Bad journal lines', 'PROBLEM', l.jref, 'Line ' || l.line_no || ' on ' || a.code || ' ' || a.name ||
         case when l.debit < 0 or l.credit < 0 then ': negative amount' when l.debit > 0 and l.credit > 0 then ': both debit and credit' else ': heading account' end,
         l.debit - l.credit
    from pl l join public.accounts a on a.id = l.account_id
   where l.debit < 0 or l.credit < 0 or (l.debit > 0 and l.credit > 0) or not a.postable
  -- 5. Reversals: the original must be marked reversed and point back, and the reversal must mirror it
  union all
  select 5, 'Broken reversal', 'PROBLEM', r.ref, 'Reverses ' || o.ref || ' but ' || o.ref || ' is ' || o.status, null
    from public.journals r join public.journals o on o.id = r.reversal_of
   where o.status <> 'reversed' or o.reversed_by is distinct from r.id
  union all
  select 5, 'Broken reversal', 'PROBLEM', o.ref, 'Marked reversed but has no posted reversal', null
    from public.journals o where o.status = 'reversed'
     and not exists (select 1 from public.journals r where r.id = o.reversed_by and r.reversal_of = o.id and r.status = 'posted')
  union all
  select 5, 'Broken reversal', 'PROBLEM', o.ref, 'The reversal does not cancel account ' || a.code || ' exactly', x.net
    from (select o.id, l.account_id, sum(l.debit - l.credit) as net
            from public.journals o join public.journals r on r.reversal_of = o.id
            join public.journal_lines l on l.journal_id in (o.id, r.id)
           where o.status = 'reversed' group by o.id, l.account_id having sum(l.debit - l.credit) <> 0) x
    join public.journals o on o.id = x.id join public.accounts a on a.id = x.account_id
  -- 6. A document in the books more than once
  union all
  select 6, 'Document posted more than once', 'PROBLEM', live.source_type || ' ' || live.source_id, 'Live entries ' || live.refs, live.total
    from live where live.n > 1
  -- 7. Each document's entry carries the document's amount
  union all
  select 7, 'Document and its entry differ', 'PROBLEM', w.src || ' ' || coalesce(w.ref, ''),
         'Document ' || w.amt || ', books ' || lv.total || ' (' || lv.refs || ')', lv.total - w.amt
    from want w join live lv on lv.source_type = w.src and lv.source_id = w.id
   where w.amt > 0 and abs(lv.total - w.amt) > 0.005
  union all
  select 7, 'Document and its entry differ', 'PROBLEM', w.src || ' ' || coalesce(w.ref, ''),
         'Document is void, cancelled, not returned or zero, but ' || lv.refs || ' still has ' || lv.total || ' in the books', lv.total
    from want w join live lv on lv.source_type = w.src and lv.source_id = w.id
   where w.amt = 0 and lv.total > 0
  union all
  select 7, 'Document not in the books yet', 'CHECK', w.src || ' ' || coalesce(w.ref, ''),
         w.amt || ' has no journal entry. Accounting → Accounting setup → "Post documents without an entry" adds it.', w.amt
    from want w where w.amt > 0 and not exists (select 1 from live lv where lv.source_type = w.src and lv.source_id = w.id)
  union all
  select 7, 'Entry for a deleted document', 'PROBLEM', lv.source_type || ' ' || lv.refs, 'The document no longer exists but its entry is still live', lv.total
    from live lv where lv.source_type in ('rental','invoice','payment','bill','expense','voucher','fine','allocation')
     and not exists (select 1 from want w where w.src = lv.source_type and w.id = lv.source_id)
  -- 8. Amount + VAT = total on each document
  union all
  select 8, 'Totals do not add up', 'PROBLEM', 'rental ' || r.ref, 'Before VAT ' || r.subtotal || ' + VAT ' || r.vat || ' <> total ' || r.total, r.total - r.subtotal - r.vat
    from public.rentals r where r.status <> 'cancelled' and abs(r.total - r.subtotal - r.vat) > 0.005
  union all
  select 8, 'Totals do not add up', 'PROBLEM', 'payment ' || p.ref, 'Amount ' || p.amount || ' × rate ' || p.fx_rate || ' <> ' || p.amount_base || ' in ' || public_cur.c,
         p.amount_base - round(p.amount * p.fx_rate, 2)
    from public.payments p, (select coalesce((select currency from public.settings limit 1), 'AED') as c) public_cur
   where p.status = 'posted' and abs(p.amount_base - round(p.amount * p.fx_rate, 2)) > 0.01
  union all
  select 8, 'Totals do not add up', 'PROBLEM', 'voucher ' || v.ref, 'Amount ' || v.amount || ' × rate ' || v.fx_rate || ' <> ' || v.amount_base,
         v.amount_base - round(v.amount * v.fx_rate, 2)
    from public.vouchers v where v.status = 'posted' and abs(v.amount_base - round(v.amount * v.fx_rate, 2)) > 0.01
  -- 9. Supplier payables in the books = bills - payments, per supplier
  union all
  select 9, 'Supplier balance differs from the books', case when exists (
           select 1 from pl l join posted j on j.id = l.journal_id where j.source_type = 'manual' and l.supplier_id = s.id) then 'CHECK' else 'PROBLEM' end,
         s.code || ' ' || s.name, 'Bills minus payments ' || round(s.expected, 2) || ', payables account ' || round(s.books, 2), round(s.books - s.expected, 2)
    from sup s where abs(s.books - s.expected) > 0.005
  -- 10. Customer receivables in the books = returned agreements + invoices + refunds - payments - advances used, per customer
  union all
  select 10, 'Customer balance differs from the books', case when exists (
           select 1 from pl l join posted j on j.id = l.journal_id where j.source_type = 'manual' and l.customer_id = c.id) then 'CHECK' else 'PROBLEM' end,
         c.code || ' ' || c.full_name, 'Documents ' || round(c.expected, 2) || ', receivables account ' || round(c.books, 2), round(c.books - c.expected, 2)
    from cus c where abs(c.books - c.expected) > 0.005
  -- 11. Posting accounts that point at the wrong kind of account
  union all
  select 11, 'Posting account of the wrong kind', 'PROBLEM', m.key, 'Posts to ' || a.code || ' ' || a.name || ' (' || a.type || ' / ' || a.subtype || ')', null
    from m join public.accounts a on a.id = m.account_id
   where (m.key = 'ar' and a.type <> 'asset') or (m.key = 'ap' and a.type <> 'liability')
      or (m.key = 'vat_output' and a.type <> 'liability') or (m.key = 'vat_input' and a.type <> 'asset')
      or (m.key in ('cust_advances','deposits_held') and a.type <> 'liability')
      or (m.key like 'inc\_%' and a.type <> 'income') or (m.key like 'cash\_%' and a.subtype not in ('cash','bank'))
  -- 12. Entries waiting (not in any report until posted)
  union all
  select 12, 'Entries not posted yet', 'CHECK', j.ref, j.status || ' entry ' || j.entry_date || ': not in the reports until it is posted', j.total
    from public.journals j where j.status in ('draft','pending') and j.entry_date <= (now() at time zone 'Asia/Dubai')::date
),
checks(n, check_name) as (values
  (1, 'Trial balance (all entries)'), (2, 'Unbalanced journal entries'), (3, 'Entry total differs from its lines'), (4, 'Bad journal lines'),
  (5, 'Broken reversal'), (6, 'Document posted more than once'), (7, 'Each document matches its entry'), (8, 'Totals add up (amount + VAT, currency)'),
  (9, 'Supplier balances = payables account'), (10, 'Customer balances = receivables account'), (11, 'Posting accounts'), (12, 'Entries not posted yet')),
report as (
select n, check_name, result, reference, detail, round(amount, 2) as amount from found
union all
select c.n, c.check_name, 'OK', '', 'Nothing found', null from checks c where not exists (select 1 from found f where f.n = c.n)
union all
select 13, 'Totals for reference', 'INFO', 'Trial balance', 'Debits ' || dr || ' · credits ' || cr, dr - cr from tb
union all
select 13, 'Totals for reference', 'INFO', 'Balance sheet',
       'Assets ' || round(coalesce(sum(bal) filter (where type = 'asset'), 0), 2)
       || ' = liabilities ' || round(-coalesce(sum(bal) filter (where type = 'liability'), 0), 2)
       || ' + equity ' || round(-coalesce(sum(bal) filter (where type = 'equity'), 0), 2)
       || ' + profit to date ' || round(-coalesce(sum(bal) filter (where type in ('income','expense')), 0), 2),
       round(coalesce(sum(bal), 0), 2)
  from by_type)
select n as "#", check_name as "check", result, reference, detail, amount from report
 order by case result when 'PROBLEM' then 0 when 'CHECK' then 1 when 'OK' then 2 else 3 end, n, reference;
