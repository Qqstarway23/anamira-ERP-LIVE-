-- v3.26: the super admin deletes an invoice made by mistake, from Rentals → open an agreement → Invoices
-- (and from Money → Invoices).
--
--   * public.delete_invoice_preview(id): what the delete would do, changes nothing.
--   * public.delete_invoice(id, reason, delete_rows): super admin only (private.is_super_admin()), all or nothing:
--       1. payments allocated to the invoice lose that allocation. The payment itself is not touched: the money
--          received stays received, and on an agreement it becomes the customer's credit (balance below zero),
--          to refund or use the usual way. Payment reports do not change;
--       2. the Salik, Darb or fines rows on a fines invoice either
--            - stay, freed from the invoice ("charged, not invoiced yet"): the next fines invoice picks them up
--              (Invoice charged fines, or the daily job when automatic invoicing is on), or
--            - are deleted too (delete_rows = true), for rows entered by mistake;
--       3. the invoice is deleted. Its journal entry is reversed by the usual gl_doc_after trigger (a void invoice
--          has none left), so the books stay balanced and the history stays in the ledger;
--       4. the agreement history gets one line with the reason, and the activity log keeps the whole deleted
--          invoice (old values) plus a line with the reason.
--   * Nothing else changes: agreements and their prices, payments, other invoices, expenses, bills, vouchers and
--     every other journal entry are left alone. An invoice dated in a closed accounting month is refused.
-- Needs v3.25 (20261218000001) only for the wording; it adds functions only and changes no row. Safe to run more
-- than once.

create or replace function private.invoice_delete_plan(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare i public.invoices; r public.rentals; alloc numeric; f record; rb numeric;
begin
  select * into i from public.invoices where id = p_id;
  if i.id is null then raise exception 'This invoice is not there any more. Reload and try again.'; end if;
  select * into r from public.rentals where id = i.rental_id;
  alloc := private.invoice_allocated(i.id);
  select count(*) as n,
         count(*) filter (where x.status = 'charged') as charged,
         count(*) filter (where x.reconciled_at is not null) as reconciled,
         coalesce(string_agg(distinct replace(x.kind, '_', ' '), ', '), '') as kinds
    into f from public.fines x where x.invoice_id = i.id;
  select balance into rb from public.rental_balances where rental_id = i.rental_id;
  return jsonb_build_object(
    'id', i.id, 'ref', i.ref, 'kind', i.kind, 'status', i.status, 'issued_on', i.issued_on, 'description', i.description,
    'amount', i.amount, 'vat', i.vat, 'total', i.amount + i.vat,
    'rental_id', i.rental_id, 'rental_ref', r.ref,
    'paid', alloc,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('ref', p.ref, 'amount', a.amount) order by p.paid_at)
                            from public.allocations a join public.payments p on p.id = a.payment_id
                           where a.invoice_id = i.id), '[]'::jsonb),
    'fines', f.n, 'fines_charged', f.charged, 'fines_reconciled', f.reconciled, 'fines_kinds', f.kinds,
    'balance_before', rb,
    -- an open invoice on an agreement counts in its balance; a void one does not
    'balance_after', case when i.rental_id is null then null
                          when i.status = 'open' then rb - (i.amount + i.vat) else rb end,
    'period_closed', not private.period_open(i.issued_on));
end $$;

create or replace function public.delete_invoice_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete an invoice'; end if;
  return private.invoice_delete_plan(p_id);
end $$;

create or replace function public.delete_invoice(p_id uuid, p_reason text, p_delete_rows boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare why text := left(trim(coalesce(p_reason, '')), 300); i public.invoices; plan jsonb; who text;
        n_al int := 0; n_del int := 0; n_free int := 0;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete an invoice'; end if;
  if length(why) < 3 then raise exception 'Say why this invoice is being deleted'; end if;
  -- lock the invoice and its rows first, so the plan cannot change under us
  select * into i from public.invoices where id = p_id for update;
  if i.id is null then raise exception 'This invoice is not there any more. Reload and try again.'; end if;
  perform 1 from public.fines where invoice_id = i.id for update;
  if not private.period_open(i.issued_on) then
    raise exception 'The accounting period % of invoice % is closed. Ask an admin to reopen it first.', to_char(i.issued_on, 'Mon YYYY'), i.ref;
  end if;
  plan := private.invoice_delete_plan(i.id);
  who := coalesce((select full_name from public.profiles where id = auth.uid()), 'super admin');

  -- 1. allocations go (their entries are reversed); the payments stay as they are
  delete from public.allocations where invoice_id = i.id;
  get diagnostics n_al = row_count;

  -- 2. the Salik / fines rows: deleted (the reason first, so the activity log keeps it) or freed from the invoice
  if coalesce(p_delete_rows, false) then
    update public.fines set description = right(trim(coalesce(description, '') || ' [Deleted with ' || i.ref || ' by super admin: ' || left(why, 230) || ']'), 300)
     where invoice_id = i.id;
    delete from public.fines where invoice_id = i.id;   -- gl_doc_after reverses a fine charged to an employee
    get diagnostics n_del = row_count;
  else
    update public.fines set invoice_id = null where invoice_id = i.id;
    get diagnostics n_free = row_count;
  end if;

  -- 3. the invoice goes; gl_doc_after reverses its journal entry
  delete from public.invoices where id = i.id;

  -- 4. the reason: agreement history and activity log
  if i.rental_id is not null then
    insert into public.rental_events (rental_id, action, details, actor, actor_name)
    values (i.rental_id, 'edited',
            left(format('Invoice %s (%s, %s) deleted by super admin%s%s%s. Reason: %s',
                        i.ref, i.kind, to_char(i.amount + i.vat, 'FM999999990.00'),
                        case when n_al > 0 then format(' · %s paid stays as credit', to_char((plan->>'paid')::numeric, 'FM999999990.00')) else '' end,
                        case when n_del > 0 then format(' · %s Salik/fines row(s) deleted', n_del) else '' end,
                        case when n_free > 0 then format(' · %s Salik/fines row(s) kept for a new invoice', n_free) else '' end,
                        why), 2000),
            auth.uid(), who);
  end if;
  insert into public.activity_log (actor, actor_name, entity, entity_id, action, summary, changes)
  values (auth.uid(), who, 'invoices', i.id::text, 'delete reason',
          left(format('%s deleted by super admin', i.ref), 200), left('Reason: ' || why, 1500));

  return jsonb_build_object('ref', i.ref, 'total', i.amount + i.vat, 'allocations', n_al, 'credit', (plan->>'paid')::numeric,
                            'fines_deleted', n_del, 'fines_kept', n_free);
end $$;

revoke all on function private.invoice_delete_plan(uuid) from public, anon, authenticated;
revoke all on function public.delete_invoice_preview(uuid), public.delete_invoice(uuid, text, boolean) from public, anon;
grant execute on function public.delete_invoice_preview(uuid), public.delete_invoice(uuid, text, boolean) to authenticated;
