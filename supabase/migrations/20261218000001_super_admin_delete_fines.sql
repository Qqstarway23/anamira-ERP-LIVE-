-- v3.25: the super admin deletes Salik, Darb, parking or fines rows entered by mistake (for example the same
-- crossing added several times on an agreement), from Rentals → open an agreement → Fines & Salik.
--
--   * public.delete_fines_preview(ids): what the delete would do, changes nothing.
--   * public.delete_fines(ids, reason): super admin only (private.is_super_admin()), all or nothing:
--       1. the reason is written on each row (so the activity log keeps it with the deleted record), then the rows go;
--       2. a fines invoice that had some of them is brought down by exactly what those rows added to it, worked out
--          with the same rule as private.fines_invoice() (VAT on the fees only, once per invoice); its description
--          gets the new count. An invoice left with none of its fines is voided (it stays in the list as void);
--       3. when the customer had already paid that invoice (allocations), the allocations are reduced to the new
--          total, newest first. The payment itself is not touched: the money received stays received, and the part
--          that no longer pays an invoice is the customer's credit on the agreement (balance below zero), to refund
--          or use the usual way. Payment reports do not change;
--       4. the books follow by the usual triggers: the invoice entry is reversed and posted again with the new figures
--          (or reversed only, when voided); a fine charged to an employee has its entry reversed. Every entry stays
--          balanced and the history stays in the ledger; the agreement history gets one line with the reason.
--   * Nothing else changes: agreements, their prices, payments, other invoices, expenses, bills, vouchers and every
--     other journal entry are left alone. A closed accounting month is refused by the usual period rule.
-- Safe to run more than once.

-- What a set of fines adds up to on a fines invoice: the same figures as private.fines_invoice() (20261211000003).
create or replace function private.fines_figures(p_ids uuid[],
  out cnt int, out amount numeric, out vat numeric, out taxable numeric, out kinds text, out first_at timestamptz, out last_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare rate numeric; cost numeric; fee_top numeric; fee_in numeric; vx numeric; vi numeric;
begin
  select coalesce(s.vat_rate, 0) into rate from public.settings s limit 1;
  rate := coalesce(rate, 0);
  select count(*), coalesce(sum(f.amount), 0),
         coalesce(sum(f.admin_fee) filter (where f.fee_vat is null), 0),
         coalesce(sum(f.admin_fee + f.fee_vat) filter (where f.fee_vat is not null), 0),
         min(f.occurred_at), max(f.occurred_at)
    into cnt, cost, fee_top, fee_in, first_at, last_at
    from public.fines f where f.id = any(coalesce(p_ids, '{}'::uuid[]));
  select string_agg(format('%s %s', replace(k.kind, '_', ' '), k.n), ', ' order by k.kind) into kinds
    from (select f.kind, count(*) as n from public.fines f where f.id = any(coalesce(p_ids, '{}'::uuid[])) group by f.kind) k;
  vx := round(fee_top * rate / 100, 2);
  vi := round(fee_in * rate / (100 + rate), 2);
  amount := cost + fee_top + fee_in - vi;
  vat := vx + vi;
  taxable := fee_top + fee_in - vi;
end $$;

-- The plan: the rows, and for each invoice that has some of them its figures before and after.
create or replace function private.fines_delete_plan(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ids uuid[]; g record; i public.invoices; fa record; fr record; rest uuid[];
        n_amount numeric; n_vat numeric; n_tax numeric; alloc numeric; invs jsonb := '[]'; f record;
begin
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_ids, '{}'::uuid[])) x where x is not null;
  if cardinality(ids) = 0 then raise exception 'Pick at least one row to delete'; end if;
  if cardinality(ids) > 500 then raise exception 'Pick at most 500 rows at a time'; end if;
  if (select count(*) from public.fines where id = any(ids)) <> cardinality(ids) then
    raise exception 'Some of the picked rows are not there any more. Reload and try again.';
  end if;

  for g in select x.invoice_id, array_agg(x.id) as del from public.fines x
            where x.id = any(ids) and x.invoice_id is not null group by x.invoice_id loop
    select * into i from public.invoices where id = g.invoice_id;
    select coalesce(array_agg(x.id), '{}') into rest from public.fines x where x.invoice_id = i.id and not (x.id = any(ids));
    select * into fa from private.fines_figures(g.del || rest);
    select * into fr from private.fines_figures(rest);
    if fr.cnt = 0 then
      n_amount := 0; n_vat := 0; n_tax := 0;
    else
      -- what these rows added to the invoice comes off; anything else on it (a figure typed later) stays
      n_amount := greatest(i.amount - (fa.amount - fr.amount), 0);
      n_vat    := greatest(i.vat - (fa.vat - fr.vat), 0);
      n_tax    := case when n_vat = 0 then 0 else least(greatest(i.taxable_amount - (fa.taxable - fr.taxable), 0), n_amount) end;
    end if;
    alloc := private.invoice_allocated(i.id);
    invs := invs || jsonb_build_object(
      'id', i.id, 'ref', i.ref, 'issued_on', i.issued_on, 'deleted', cardinality(g.del), 'left', fr.cnt,
      'void', fr.cnt = 0, 'old_amount', i.amount, 'old_vat', i.vat, 'old_total', i.amount + i.vat,
      'new_amount', n_amount, 'new_vat', n_vat, 'new_taxable', n_tax, 'new_total', n_amount + n_vat,
      'paid', alloc, 'credit', greatest(alloc - (n_amount + n_vat), 0),
      'period_closed', not private.period_open(i.issued_on),
      'description', case when fr.cnt = 0 then i.description
                          when i.description ~ '\d+ charge\(s\): .*$' then
                            regexp_replace(i.description, '\d+ charge\(s\): .*$',
                              format('%s charge(s): %s, %s to %s', fr.cnt, fr.kinds,
                                     to_char(fr.first_at at time zone 'Asia/Dubai', 'DD Mon YYYY'),
                                     to_char(fr.last_at at time zone 'Asia/Dubai', 'DD Mon YYYY')))
                          else i.description end);
  end loop;

  select count(*) as n,
         count(*) filter (where x.invoice_id is null) as not_invoiced,
         count(*) filter (where x.status = 'employee') as employee,
         count(*) filter (where x.reconciled_at is not null) as reconciled,
         count(distinct x.rental_id) as rentals,
         coalesce(array_agg(distinct r.ref) filter (where r.ref is not null), '{}') as refs,
         coalesce(array_agg(distinct r.id) filter (where r.id is not null), '{}') as rids
    into f
    from public.fines x left join public.rentals r on r.id = x.rental_id where x.id = any(ids);
  return jsonb_build_object('ids', to_jsonb(ids), 'count', f.n, 'not_invoiced', f.not_invoiced, 'employee', f.employee,
                            'reconciled', f.reconciled, 'rentals', to_jsonb(f.refs), 'rental_ids', to_jsonb(f.rids), 'invoices', invs,
                            'credit', coalesce((select sum((x->>'credit')::numeric) from jsonb_array_elements(invs) x), 0));
end $$;

create or replace function public.delete_fines_preview(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete Salik and fines'; end if;
  return private.fines_delete_plan(p_ids);
end $$;

create or replace function public.delete_fines(p_ids uuid[], p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare why text := left(trim(coalesce(p_reason, '')), 300); ids uuid[]; plan jsonb; x jsonb; i public.invoices;
        a record; excess numeric; cut numeric; n_del int; refs text[] := '{}'; who text;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete Salik and fines'; end if;
  if length(why) < 3 then raise exception 'Say why these rows are being deleted'; end if;
  select coalesce(array_agg(distinct v), '{}') into ids from unnest(coalesce(p_ids, '{}'::uuid[])) v where v is not null;
  -- lock the rows and their invoices first, so the plan cannot change under us
  perform 1 from public.fines where id = any(ids) for update;
  perform 1 from public.invoices where id in (select invoice_id from public.fines where id = any(ids)) for update;
  plan := private.fines_delete_plan(ids);
  who := coalesce((select full_name from public.profiles where id = auth.uid()), 'super admin');

  -- 1. the rows go (the reason first, so the activity log keeps it with the deleted record)
  update public.fines set description = right(trim(coalesce(description, '') || ' [Deleted by super admin: ' || left(why, 250) || ']'), 300)
   where id = any(ids);
  delete from public.fines where id = any(ids);   -- gl_doc_after reverses a fine charged to an employee
  get diagnostics n_del = row_count;

  -- 2. + 3. each invoice that had some of them
  for x in select * from jsonb_array_elements(plan->'invoices') loop
    select * into i from public.invoices where id = (x->>'id')::uuid;
    -- payments allocated above the new total: reduce the allocations, newest first (the payments stay as they are)
    excess := private.invoice_allocated(i.id) - (x->>'new_total')::numeric;
    for a in select al.id, al.amount from public.allocations al join public.payments p on p.id = al.payment_id
              where al.invoice_id = i.id and p.status <> 'cancelled' order by al.created_at desc, al.id desc loop
      exit when excess <= 0;
      cut := least(a.amount, excess);
      if cut >= a.amount then delete from public.allocations where id = a.id;
      else update public.allocations set amount = a.amount - cut,
                  note = left(trim(note || ' · reduced: fines deleted'), 200) where id = a.id;
      end if;
      excess := excess - cut;
    end loop;
    if (x->>'void')::boolean then
      update public.invoices set status = 'void',
             description = left(description || ' · void: all its rows deleted by super admin', 500) where id = i.id;
    else
      update public.invoices set amount = (x->>'new_amount')::numeric, vat = (x->>'new_vat')::numeric,
             taxable_amount = (x->>'new_taxable')::numeric, vat_treatment = 'manual',
             description = left(x->>'description', 500) where id = i.id;
    end if;
    refs := refs || (i.ref || ' ' || to_char(i.amount + i.vat, 'FM999999990.00') || ' → '
                     || case when (x->>'void')::boolean then 'void' else to_char((x->>'new_total')::numeric, 'FM999999990.00') end);
  end loop;

  -- 4. one line in the history of each agreement concerned
  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  select k.id, 'edited',
         left(format('Fines & Salik: %s row(s) deleted by super admin%s. Reason: %s', plan->>'count',
                     case when cardinality(refs) > 0 then ' · invoices ' || array_to_string(refs, ', ') else '' end, why), 2000),
         auth.uid(), who
    from public.rentals k where k.id in (select (jsonb_array_elements_text(plan->'rental_ids'))::uuid);

  return jsonb_build_object('deleted', n_del, 'invoices', to_jsonb(refs), 'credit', (plan->>'credit')::numeric);
end $$;

revoke all on function private.fines_figures(uuid[]), private.fines_delete_plan(uuid[]) from public, anon, authenticated;
revoke all on function public.delete_fines_preview(uuid[]), public.delete_fines(uuid[], text) from public, anon;
grant execute on function public.delete_fines_preview(uuid[]), public.delete_fines(uuid[], text) to authenticated;
