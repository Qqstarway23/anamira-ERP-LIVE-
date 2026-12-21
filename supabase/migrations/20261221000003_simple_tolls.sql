-- v3.35: Salik and Darb on an agreement made simple, for every user of the system.
--
-- Rentals → open an agreement → Fines & Salik → "Add Salik or Darb" now asks only three things:
--   KIND (Salik or Darb), LOCATION and TOTAL (what the customer pays). No crossings count, date, toll or reference.
-- Every Salik / Darb row of an agreement gets Edit and Delete, for every active user (admin, manager, accountant,
-- team member), not only the super admin. Other fines (traffic, parking…) stay super admin only to delete.
--
--   * public.add_toll(rental, kind, location, total): one row, already linked to the agreement, its car and customer,
--     status 'charged'. The total is the price: toll = total, admin fee 0, no VAT added, and Salik/Darb price changes
--     leave it alone (fee_typed). Dated now, kept inside the rental period. The agreement must be active or returned.
--   * public.edit_toll(id, kind, location, total): the same three fields on a Salik / Darb row of an agreement.
--     When the row is already on an invoice, the invoice follows by exactly the difference (VAT once per invoice,
--     like private.fines_invoice); payments allocated above a lower total are reduced newest first (the payment stays,
--     the difference is the customer's credit), and the journal entries are reversed and posted again by the usual
--     triggers. A closed accounting month is refused by the usual period rule.
--   * public.delete_fines / delete_fines_preview (v3.25): any active user for Salik / Darb rows of an agreement;
--     the super admin for anything else. Same all-or-nothing invoice handling as before.
-- Every change gets one line in the agreement history. Safe to run more than once.

-- Who may change a Salik / Darb row: any active user, for salik/darb rows of an agreement; else the super admin.
create or replace function private.fines_delete_check(p_ids uuid[]) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.is_super_admin() then return; end if;
  if not private.is_member() then raise exception 'Sign in first'; end if;
  if exists (select 1 from public.fines f where f.id = any(coalesce(p_ids, '{}'::uuid[]))
              and (f.kind not in ('salik','darb') or f.rental_id is null)) then
    raise exception 'Only Salik and Darb rows of an agreement can be changed here. Ask the super admin for the others.';
  end if;
end $$;

create or replace function public.add_toll(p_rental uuid, p_kind text, p_location text, p_total numeric) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; v public.vehicles; at timestamptz; fid uuid; who text;
begin
  if not private.is_member() then raise exception 'Sign in first'; end if;
  if p_kind not in ('salik','darb') then raise exception 'Kind must be Salik or Darb'; end if;
  if p_total is null or p_total <= 0 or p_total > 100000 then raise exception 'Enter the total (more than 0)'; end if;
  select * into r from public.rentals where id = p_rental for update;
  if r.id is null then raise exception 'This agreement is not there any more. Reload and try again.'; end if;
  if r.status not in ('active','returned') then raise exception 'Salik and Darb can be added once the car is out (active or returned).'; end if;
  select * into v from public.vehicles where id = r.vehicle_id;
  at := greatest(least(now(), coalesce(r.returned_at, now())), r.start_at);
  who := coalesce((select full_name from public.profiles where id = auth.uid()), 'a user');
  perform set_config('anamira.toll_price', 'on', true);
  insert into public.fines (kind, source, reference, plate_code, plate_number, occurred_at, location, amount, admin_fee, fee_vat, charge_rate, fee_typed,
                            status, vehicle_id, rental_id, customer_id, description)
  values (p_kind, case p_kind when 'salik' then 'Salik' else 'Darb (Abu Dhabi)' end, '', coalesce(v.plate_code, ''), coalesce(v.plate_number, ''), at,
          left(trim(coalesce(p_location, '')), 120), round(p_total, 2), 0, null, null, true,
          'charged', r.vehicle_id, r.id, r.customer_id, left('Added by hand on the agreement by ' || who, 300))
  returning id into fid;
  perform set_config('anamira.toll_price', '', true);
  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  values (r.id, 'edited', format('Fines & Salik: %s added by %s · %s · total %s', initcap(p_kind), who,
                                 coalesce(nullif(trim(p_location), ''), 'no location'), to_char(round(p_total, 2), 'FM999999990.00')), auth.uid(), who);
  return fid;
end $$;

create or replace function public.edit_toll(p_id uuid, p_kind text, p_location text, p_total numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare f public.fines; i public.invoices; ids uuid[]; fa record; fb record; n_amount numeric; n_vat numeric; n_tax numeric;
        excess numeric; cut numeric; a record; who text; inv_note text := '';
begin
  perform private.fines_delete_check(array[p_id]);
  if p_kind not in ('salik','darb') then raise exception 'Kind must be Salik or Darb'; end if;
  if p_total is null or p_total <= 0 or p_total > 100000 then raise exception 'Enter the total (more than 0)'; end if;
  select * into f from public.fines where id = p_id for update;
  if f.id is null then raise exception 'This row is not there any more. Reload and try again.'; end if;
  if f.kind not in ('salik','darb') or f.rental_id is null then raise exception 'Only Salik and Darb rows of an agreement can be edited here.'; end if;
  who := coalesce((select full_name from public.profiles where id = auth.uid()), 'a user');
  if f.invoice_id is not null then
    select * into i from public.invoices where id = f.invoice_id for update;
    select coalesce(array_agg(x.id), '{}') into ids from public.fines x where x.invoice_id = i.id;
    select * into fa from private.fines_figures(ids);
  end if;

  perform set_config('anamira.toll_price', 'on', true);
  update public.fines set kind = p_kind, source = case p_kind when 'salik' then 'Salik' else 'Darb (Abu Dhabi)' end,
         location = left(trim(coalesce(p_location, '')), 120), amount = round(p_total, 2), admin_fee = 0, fee_vat = null, charge_rate = null, fee_typed = true
   where id = p_id;
  perform set_config('anamira.toll_price', '', true);

  if i.id is not null and i.status <> 'void' then
    select * into fb from private.fines_figures(ids);
    if (fa.amount, fa.vat) is distinct from (fb.amount, fb.vat) then
      n_amount := greatest(i.amount + (fb.amount - fa.amount), 0);
      n_vat    := greatest(i.vat + (fb.vat - fa.vat), 0);
      n_tax    := case when n_vat = 0 then 0 else least(greatest(coalesce(i.taxable_amount, 0) + (fb.taxable - fa.taxable), 0), n_amount) end;
      excess := private.invoice_allocated(i.id) - (n_amount + n_vat);
      for a in select al.id, al.amount from public.allocations al join public.payments p on p.id = al.payment_id
                where al.invoice_id = i.id and p.status <> 'cancelled' order by al.created_at desc, al.id desc loop
        exit when excess <= 0;
        cut := least(a.amount, excess);
        if cut >= a.amount then delete from public.allocations where id = a.id;
        else update public.allocations set amount = a.amount - cut, note = left(trim(note || ' · reduced: Salik edited'), 200) where id = a.id;
        end if;
        excess := excess - cut;
      end loop;
      update public.invoices set amount = n_amount, vat = n_vat, taxable_amount = n_tax, vat_treatment = 'manual',
             description = case when i.description ~ '\d+ charge\(s\): .*$' then
                                  regexp_replace(i.description, '\d+ charge\(s\): .*$',
                                    format('%s charge(s): %s, %s to %s', fb.cnt, fb.kinds,
                                           to_char(fb.first_at at time zone 'Asia/Dubai', 'DD Mon YYYY'),
                                           to_char(fb.last_at at time zone 'Asia/Dubai', 'DD Mon YYYY')))
                                else i.description end
       where id = i.id;
      inv_note := format(' · invoice %s %s → %s', i.ref, to_char(i.amount + i.vat, 'FM999999990.00'), to_char(n_amount + n_vat, 'FM999999990.00'));
    end if;
  end if;

  insert into public.rental_events (rental_id, action, details, actor, actor_name)
  values (f.rental_id, 'edited', left(format('Fines & Salik: edited by %s · %s %s %s → %s %s %s%s', who,
            initcap(f.kind), coalesce(nullif(f.location, ''), '-'), to_char(f.amount + f.admin_fee + coalesce(f.fee_vat, 0), 'FM999999990.00'),
            initcap(p_kind), coalesce(nullif(trim(p_location), ''), '-'), to_char(round(p_total, 2), 'FM999999990.00'), inv_note), 2000), auth.uid(), who);
  return jsonb_build_object('id', p_id, 'invoice', i.ref);
end $$;

create or replace function public.delete_fines_preview(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.fines_delete_check(p_ids);
  return private.fines_delete_plan(p_ids);
end $$;

create or replace function public.delete_fines(p_ids uuid[], p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare why text := left(trim(coalesce(p_reason, '')), 300); ids uuid[]; plan jsonb; x jsonb; i public.invoices;
        a record; excess numeric; cut numeric; n_del int; refs text[] := '{}'; who text;
begin
  perform private.fines_delete_check(p_ids);
  if length(why) < 3 then raise exception 'Say why these rows are being deleted'; end if;
  select coalesce(array_agg(distinct v), '{}') into ids from unnest(coalesce(p_ids, '{}'::uuid[])) v where v is not null;
  -- lock the rows and their invoices first, so the plan cannot change under us
  perform 1 from public.fines where id = any(ids) for update;
  perform 1 from public.invoices where id in (select invoice_id from public.fines where id = any(ids)) for update;
  plan := private.fines_delete_plan(ids);
  who := coalesce((select full_name from public.profiles where id = auth.uid()), 'a user');

  -- 1. the rows go (the reason first, so the activity log keeps it with the deleted record)
  update public.fines set description = right(trim(coalesce(description, '') || ' [Deleted by ' || who || ': ' || left(why, 200) || ']'), 300)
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
             description = left(description || ' · void: all its rows deleted', 500) where id = i.id;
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
         left(format('Fines & Salik: %s row(s) deleted by %s%s. Reason: %s', plan->>'count', who,
                     case when cardinality(refs) > 0 then ' · invoices ' || array_to_string(refs, ', ') else '' end, why), 2000),
         auth.uid(), who
    from public.rentals k where k.id in (select (jsonb_array_elements_text(plan->'rental_ids'))::uuid);

  return jsonb_build_object('deleted', n_del, 'invoices', to_jsonb(refs), 'credit', (plan->>'credit')::numeric);
end $$;

revoke all on function private.fines_delete_check(uuid[]) from public, anon, authenticated;
revoke all on function public.add_toll(uuid, text, text, numeric), public.edit_toll(uuid, text, text, numeric),
                       public.delete_fines_preview(uuid[]), public.delete_fines(uuid[], text) from public, anon;
grant execute on function public.add_toll(uuid, text, text, numeric), public.edit_toll(uuid, text, text, numeric),
                          public.delete_fines_preview(uuid[]), public.delete_fines(uuid[], text) to authenticated;
