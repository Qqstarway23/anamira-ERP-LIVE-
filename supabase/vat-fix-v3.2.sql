-- Anamira v3.2 · VAT check and correction. Run AFTER anamira-v3.2-vat-inclusive.sql.
--
-- PART 1 only reads. Run it, look at the lists, and change anything that is wrong first
-- (for example a car whose price does NOT include VAT: Fleet → edit the car → untick "Price includes VAT").
-- PART 2 corrects the clear mistakes. It is safe to run more than once: a document that is already right is skipped.
-- The same list, with a Fix button per line, is in the app under Accounting → VAT check.

-- ═════════════════════════════ PART 1 · preview (changes nothing) ═════════════════════════════

-- 1a. Cars and tariff cards: does the price include VAT?
select 'car' as kind, trim(plate_code || ' ' || plate_number) as name, make || ' ' || model as detail, daily_rate, weekly_rate, monthly_rate,
       case when price_includes_vat then 'price includes VAT' else 'VAT added on top' end as vat_basis
  from public.vehicles where status <> 'retired'
union all
select 'tariff card', name, coalesce((select full_name from public.customers c where c.id = t.customer_id), 'standard'), daily_rate, weekly_rate, monthly_rate,
       case when price_includes_vat then 'price includes VAT' else 'VAT added on top' end
  from public.tariff_cards t where active
order by 1, 2;

-- 1b. Every transaction and its VAT treatment (inclusive / exclusive / none / manual), counted
select source, treatment, count(*) as documents, sum(net) as net, sum(vat) as vat, sum(total) as total,
       count(*) filter (where severity = 'error') as errors, count(*) filter (where severity = 'check') as to_check
  from private.vat_check_rows() group by 1, 2 order by 1, 2;

-- 1c. What looks wrong, and what PART 2 would do (fix = yes) or leave for you to decide (fix = no, use the app)
select c.source, c.ref, c.doc_date, c.party, c.status, c.severity, c.issue, c.message,
       c.total as total_now, c.new_total as total_after, c.vat as vat_now, c.new_vat as vat_after,
       b.paid as customer_paid,
       case when c.issue in ('vat_on_top_of_inclusive','vat_counted_twice') then 'yes' else 'no' end as part2_fixes
  from private.vat_check_rows() c
  left join public.rental_balances b on c.source = 'rental' and b.rental_id = c.id
 where c.issue is not null
 order by c.severity, c.source, c.doc_date;

-- ═════════════════════════════ PART 2 · correct (run after checking PART 1) ═════════════════════════════
-- Corrects: VAT added on top of a VAT-inclusive car/tariff price, and VAT counted twice on invoices, bills, expenses.
-- Leaves for you: agreements and invoices with no VAT, VAT that is not the standard rate (fix those in the app).
-- Each correction re-posts its ledger entry (reversal + new entry). A document in a closed month, or an invoice
-- already paid above its corrected total, is skipped and listed with the reason.
create temp table if not exists vat_fix_result (source text, ref text, total_before numeric, total_after numeric, result text);
truncate vat_fix_result;
do $$
declare x record; done boolean;
begin
  for x in select * from private.vat_check_rows() where issue in ('vat_on_top_of_inclusive','vat_counted_twice') order by source, doc_date loop
    begin
      done := private.vat_apply(x.source, x.id);
      insert into vat_fix_result values (x.source, x.ref, x.total, x.new_total, case when done then 'fixed' else 'nothing to fix' end);
    exception when others then
      insert into vat_fix_result values (x.source, x.ref, x.total, null, 'skipped: ' || sqlerrm);
    end;
  end loop;
end $$;
select * from vat_fix_result order by result, source, ref;
