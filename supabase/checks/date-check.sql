-- Anamira ERP · date check (READ-ONLY)
-- Run it in Supabase → SQL Editor. It only reads: it changes nothing.
--
-- Part A: every document whose journal entry is on a different day from the document itself.
--         A correct database shows one row: "OK · every entry is on its document's date".
-- Part B: every document whose date was changed in the last 30 days (from the activity log), with the old and new date,
--         and the journal entries that change made. When a date changes, the books keep the old entry (status
--         "reversed"), add its reversal on the OLD date, and post a new entry on the NEW date. So the journal list shows
--         the old date twice and the new date once: that is expected, and the totals net to zero on the old date.
with
doc as (
  select 'expense' as src, e.id::text as id, 'Expense ' || coalesce(e.category, '') as ref, e.spent_on as doc_date from public.expenses e
  union all select 'bill', b.id::text, b.ref, b.bill_date from public.bills b
  union all select 'invoice', i.id::text, i.ref, i.issued_on from public.invoices i
  union all select 'voucher', v.id::text, v.ref, v.paid_on from public.vouchers v
  union all select 'payment', p.id::text, p.ref, (p.paid_at at time zone 'Asia/Dubai')::date from public.payments p),
live as (
  select j.source_type, j.source_id, j.entry_date, j.ref from public.journals j
   where j.status = 'posted' and j.reversal_of is null and j.source_type in ('expense','bill','invoice','voucher','payment')),
diff as (
  select d.src, d.ref, d.doc_date, l.entry_date, l.ref as jref from doc d join live l on l.source_type = d.src and l.source_id = d.id
   where l.entry_date <> d.doc_date),
a as (
  select 'A' as part, src as document, ref, 'Document date ' || to_char(doc_date, 'DD-MM-YYYY') || ' but entry ' || jref || ' is on ' || to_char(entry_date, 'DD-MM-YYYY') as detail
    from diff
  union all
  select 'A', 'OK', '', 'Every entry is on its document''s date' where not exists (select 1 from diff)),
chg as (
  select l.at, l.entity, l.entity_id as id, l.actor_name,
         coalesce(l.old_data->>'spent_on', l.old_data->>'bill_date', l.old_data->>'issued_on', l.old_data->>'paid_on', l.old_data->>'paid_at') as old_d,
         coalesce(l.new_data->>'spent_on', l.new_data->>'bill_date', l.new_data->>'issued_on', l.new_data->>'paid_on', l.new_data->>'paid_at') as new_d
    from public.activity_log l
   where l.action = 'update' and l.entity in ('expenses','bills','invoices','vouchers','payments') and l.at > now() - interval '30 days'),
b as (
  select 'B' as part, c.entity as document, coalesce(d.ref, c.id) as ref,
         to_char(c.at at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI') || ' by ' || coalesce(nullif(c.actor_name, ''), '?') || ': date ' || case when length(c.old_d) > 10 then to_char(c.old_d::timestamptz at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI') else to_char(c.old_d::date, 'DD-MM-YYYY') end || ' → ' || case when length(c.new_d) > 10 then to_char(c.new_d::timestamptz at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI') else to_char(c.new_d::date, 'DD-MM-YYYY') end
         || ' · entries ' || coalesce((select string_agg(j.ref || ' ' || to_char(j.entry_date, 'DD-MM-YYYY') || ' ' || case when j.reversal_of is not null then 'reversal' else j.status end, ', ' order by j.created_at)
                                        from public.journals j where j.source_id = c.id), 'none') as detail
    from chg c left join doc d on d.id = c.id
   where c.old_d is distinct from c.new_d)
select * from a
union all select * from b
order by part, document, ref, detail;
