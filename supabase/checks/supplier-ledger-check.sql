-- Anamira ERP · where did each supplier bill, voucher and Etisalat entry land? (READ-ONLY)
-- Run it in Supabase → SQL Editor. It only reads: it changes nothing.
--
-- One row per supplier bill, supplier payment voucher, and expense that names a supplier or mentions Etisalat / e&,
-- newest entry first, with its journal entry, the accounts it was booked to and, in "result", why it may not show.
with
acc as (select a.id, a.code || ' ' || a.name as label from public.accounts a),
doc as (
  select 'bill' as src, b.id::text as id, b.ref, b.bill_date as doc_date, b.amount + b.vat as amount, b.status, b.supplier_id,
         concat_ws(' · ', nullif(b.bill_no, ''), nullif(b.description, '')) as details, b.created_by, b.created_at from public.bills b
  union all
  select 'voucher', v.id::text, v.ref, v.paid_on, coalesce(v.amount_base, v.amount), v.status, v.supplier_id,
         concat_ws(' · ', v.direction, v.purpose, nullif(v.party_name, ''), nullif(v.note, '')), v.created_by, v.created_at from public.vouchers v
   where v.supplier_id is not null or concat_ws(' ', v.party_name, v.note) ~* 'etisalat|e&|اتصالات'
  union all
  select 'expense', e.id::text, 'EXP ' || e.category, e.spent_on, e.amount + e.vat, 'paid', e.supplier_id,
         concat_ws(' · ', nullif(e.invoice_no, ''), nullif(e.description, '')), e.created_by, e.created_at from public.expenses e
   where e.supplier_id is not null or e.description ~* 'etisalat|e&|اتصالات'
      or exists (select 1 from acc where acc.id = e.account_id and acc.label ~* 'etisalat|e&|اتصالات')),
jv as (
  select j.source_type, j.source_id, j.ref, j.entry_date,
         (select string_agg(acc.label || case when l.debit > 0 then ' Dr ' || l.debit else ' Cr ' || l.credit end, ' | ' order by l.line_no)
            from public.journal_lines l join acc on acc.id = l.account_id where l.journal_id = j.id) as booked_to
    from public.journals j where j.status = 'posted' and j.reversal_of is null),
man as (
  select 'manual entry' as src, j.ref, j.entry_date as doc_date, j.total as amount, j.status, j.description as details, j.created_by, j.created_at,
         j.deleted_at, (select string_agg(acc.label || case when l.debit > 0 then ' Dr ' || l.debit else ' Cr ' || l.credit end, ' | ' order by l.line_no)
            from public.journal_lines l join acc on acc.id = l.account_id where l.journal_id = j.id) as booked_to
    from public.journals j where j.source_type = 'manual' and j.reversal_of is null
     and (j.description ~* 'etisalat|e&|اتصالات' or exists (select 1 from public.journal_lines l join acc on acc.id = l.account_id
            where l.journal_id = j.id and (l.memo ~* 'etisalat|e&|اتصالات' or acc.label ~* 'etisalat|e&|اتصالات'))))
select x.src as entered_as, x.ref, to_char(x.doc_date, 'DD-MM-YYYY') as date, s.name as supplier, x.details, x.amount, x.status,
       (select p.full_name from public.profiles p where p.id = x.created_by) as entered_by,
       to_char(x.created_at at time zone 'Asia/Dubai', 'DD-MM-YYYY HH24:MI') as entered_at, x.entry, x.booked_to,
       case when x.gone then 'Deleted: not in the ledger'
            when x.status in ('void', 'cancelled') then 'Void or cancelled: not in the ledger'
            when x.status in ('draft', 'pending') then 'NOT IN LEDGER: still a draft or waiting for approval'
            when x.status = 'reversed' then 'Reversed: adds up to zero'
            when x.entry is null and x.amount > 0 then 'NOT IN LEDGER: no journal entry'
            when x.doc_date > (now() at time zone 'Asia/Dubai')::date then 'In ledger, but dated in the FUTURE: set "To" later to see it'
            when x.doc_date < date_trunc('year', now() at time zone 'Asia/Dubai')::date then 'In ledger, but dated before this year: set "From" earlier to see it'
            else 'In ledger' end as result
  from (
    select d.src, d.ref, d.doc_date, d.supplier_id, d.details, d.amount, d.status, d.created_by, d.created_at, jv.ref as entry, jv.booked_to, false as gone
      from doc d left join jv on jv.source_type = d.src and jv.source_id = d.id
    union all
    select m.src, m.ref, m.doc_date, null::uuid, m.details, m.amount, m.status, m.created_by, m.created_at, m.ref, m.booked_to, m.deleted_at is not null from man m) x
  left join public.suppliers s on s.id = x.supplier_id
 order by x.created_at desc;
