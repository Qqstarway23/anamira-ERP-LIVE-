-- v3.7: the super admin can delete a customer account, and charged fines can be invoiced from a list.
--
--   * public.delete_customer_preview(id) / public.delete_customer(id, code, reason): super admin only
--     (private.is_super_admin(), v3.4). Deletes everything recorded on the customer: allocations, payments,
--     invoices and agreements (their check cards, events and car replacements go with them). Each deleted
--     document's journal entry is reversed by the usual gl_doc_after trigger, so the books stay balanced and
--     the history stays in the ledger. Fines that were charged to the customer are unlinked (status 'new'),
--     so "Match to rentals" can link them to the right agreement again.
--   * A customer that never reached the ledger is removed for good. One with journal lines (now netted to
--     zero by the reversals) is marked deleted (deleted_at / deleted_by / delete_reason): the app hides it
--     everywhere and no new agreement, payment or invoice can use it. Journal lines keep pointing at it.
--   * Refused while a car is out on one of its agreements, or while a manual journal entry still names it.
--   * Every row change is written to the activity log by the v3.4 triggers; the reason is on the customer row.
--   * public.delete_payment(id, reason): super admin only. Deletes one payment, deposit or refund entered twice
--     (and its allocations); its journal entry is reversed and the reason is logged.
--   * public.invoice_selected_fines(ids): invoice the fines picked in the "Charged fines not invoiced" list,
--     including ones before the invoice date limit in Settings.
-- Safe to run more than once.

-- ───────────────────────── deleted customers ─────────────────────────
alter table public.customers
  add column if not exists deleted_at    timestamptz,
  add column if not exists deleted_by    uuid references public.profiles(id) on delete set null,
  add column if not exists delete_reason text not null default '';

-- Only public.delete_customer() may set or clear these columns.
create or replace function private.customers_delete_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('anamira.customer_delete', true), '') = 'on' and private.is_super_admin() then return new; end if;
  if tg_op = 'INSERT' then
    if new.deleted_at is not null or new.deleted_by is not null or coalesce(new.delete_reason, '') <> '' then
      raise exception 'Only the super admin can delete a customer account';
    end if;
  elsif (new.deleted_at, new.deleted_by, new.delete_reason) is distinct from (old.deleted_at, old.deleted_by, old.delete_reason) then
    raise exception 'Only the super admin can delete a customer account';
  end if;
  return new;
end $$;
drop trigger if exists customers_delete_guard on public.customers;
create trigger customers_delete_guard before insert or update on public.customers
  for each row execute function private.customers_delete_guard();

-- No new documents for a deleted customer ("zz" so it runs after the triggers that fill customer_id).
create or replace function private.no_deleted_customer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.customer_id is not null and (tg_op = 'INSERT' or new.customer_id is distinct from old.customer_id)
     and exists (select 1 from public.customers c where c.id = new.customer_id and c.deleted_at is not null) then
    raise exception 'This customer account was deleted by the super admin';
  end if;
  return new;
end $$;
do $$
declare t text;
begin
  foreach t in array array['rentals','payments','invoices'] loop
    execute format('drop trigger if exists %1$s_zz_deleted_customer on public.%1$s', t);
    execute format('create trigger %1$s_zz_deleted_customer before insert or update on public.%1$s for each row execute function private.no_deleted_customer()', t);
  end loop;
end $$;

-- ───────────────────────── what a delete would remove ─────────────────────────
create or replace function private.customer_delete_scope(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with c as (select * from public.customers where id = p_id),
  r as (select * from public.rentals where customer_id = p_id),
  i as (select * from public.invoices where customer_id = p_id),
  p as (select * from public.payments where customer_id = p_id),
  f as (select * from public.fines where customer_id = p_id or rental_id in (select id from r) or invoice_id in (select id from i)),
  mj as (select distinct j.ref, j.status from public.journals j join public.journal_lines l on l.journal_id = j.id
          where l.customer_id = p_id and j.source_type = 'manual' and j.reversal_of is null and j.status in ('draft','pending','posted'))
  select jsonb_build_object(
    'id', c.id, 'code', c.code, 'name', c.full_name, 'deleted', c.deleted_at is not null,
    'rentals',        (select coalesce(jsonb_agg(r.ref order by r.ref), '[]') from r),
    'active_rentals', (select coalesce(jsonb_agg(r.ref order by r.ref), '[]') from r where r.status = 'active'),
    'invoices',       (select coalesce(jsonb_agg(i.ref order by i.ref), '[]') from i),
    'payments',       (select coalesce(jsonb_agg(p.ref order by p.ref), '[]') from p),
    'allocations',    (select count(*) from public.allocations a where a.payment_id in (select id from p) or a.invoice_id in (select id from i)),
    'fines',          (select count(*) from f),
    'check_cards',    (select count(*) from public.inspections x where x.rental_id in (select id from r)),
    'tariff_cards',   (select count(*) from public.tariff_cards t where t.customer_id = p_id),
    'manual_journals', (select coalesce(jsonb_agg(mj.ref || ' (' || mj.status || ')' order by mj.ref), '[]') from mj),
    'journal_entries', (select count(distinct l.journal_id) from public.journal_lines l where l.customer_id = p_id),
    'money_in',       (select coalesce(sum(p.amount_base), 0) from p where p.status <> 'cancelled' and p.kind in ('payment','advance','deposit')),
    'invoiced',       (select coalesce(sum(i.total), 0) from i where i.status = 'open')
  ) from c;
$$;

create or replace function public.delete_customer_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s jsonb;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete a customer account'; end if;
  s := private.customer_delete_scope(p_id);
  if s is null then raise exception 'Customer not found'; end if;
  return s;
end $$;

create or replace function public.delete_customer(p_id uuid, p_code text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.customers; s jsonb; why text := left(trim(coalesce(p_reason, '')), 300);
        rids uuid[]; iids uuid[]; pids uuid[]; n_al int; n_p int; n_i int; n_r int; n_f int; mode text;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete a customer account'; end if;
  select * into c from public.customers where id = p_id for update;
  if c.id is null then raise exception 'Customer not found'; end if;
  if c.deleted_at is not null then raise exception 'Customer % is already deleted', c.code; end if;
  if upper(trim(coalesce(p_code, ''))) <> upper(c.code) then raise exception 'Type the customer code % to confirm', c.code; end if;
  if length(why) < 3 then raise exception 'Say why this customer account is being deleted'; end if;
  s := private.customer_delete_scope(p_id);
  if jsonb_array_length(s->'active_rentals') > 0 then
    raise exception 'A car is still out on % : return it or cancel the agreement first', (select string_agg(x, ', ') from jsonb_array_elements_text(s->'active_rentals') x);
  end if;
  if jsonb_array_length(s->'manual_journals') > 0 then
    raise exception 'Manual journal entries still name this customer: % . Reverse, delete or change them first',
      (select string_agg(x, ', ') from jsonb_array_elements_text(s->'manual_journals') x);
  end if;

  perform set_config('anamira.customer_delete', 'on', true);
  select coalesce(array_agg(id), '{}') into rids from public.rentals where customer_id = p_id;
  select coalesce(array_agg(id), '{}') into iids from public.invoices where customer_id = p_id;
  select coalesce(array_agg(id), '{}') into pids from public.payments where customer_id = p_id;

  -- fines go back to "new" so they can be matched to the right agreement again
  update public.fines set customer_id = null, rental_id = null, invoice_id = null,
         status = case when status in ('charged','paid','disputed') then 'new' else status end
   where customer_id = p_id or rental_id = any(rids) or invoice_id = any(iids);
  get diagnostics n_f = row_count;
  -- every delete below reverses that document's journal entry (gl_doc_after)
  delete from public.allocations where payment_id = any(pids) or invoice_id = any(iids);
  get diagnostics n_al = row_count;
  delete from public.payments where id = any(pids);
  get diagnostics n_p = row_count;
  delete from public.invoices where id = any(iids);
  get diagnostics n_i = row_count;
  delete from public.rentals where id = any(rids);
  get diagnostics n_r = row_count;

  if exists (select 1 from public.journal_lines l where l.customer_id = p_id) then
    update public.customers set deleted_at = now(), deleted_by = auth.uid(), delete_reason = why where id = p_id;
    mode := 'hidden';
  else
    update public.customers set delete_reason = why where id = p_id;   -- so the activity log keeps the reason
    delete from public.customers where id = p_id;
    mode := 'removed';
  end if;
  perform set_config('anamira.customer_delete', '', true);
  return jsonb_build_object('code', c.code, 'name', c.full_name, 'mode', mode, 'rentals', n_r, 'invoices', n_i,
                            'payments', n_p, 'allocations', n_al, 'fines', n_f);
end $$;

-- ───────────────────────── delete one payment entered by mistake ─────────────────────────
create or replace function public.delete_payment(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.payments; why text := left(trim(coalesce(p_reason, '')), 300); n_al int;
begin
  if not private.is_super_admin() then raise exception 'Only the super admin can delete a payment'; end if;
  select * into p from public.payments where id = p_id for update;
  if p.id is null then raise exception 'Payment not found'; end if;
  if length(why) < 3 then raise exception 'Say why this payment is being deleted'; end if;
  -- the reason goes into the activity log with the record (the note is not part of the posting)
  update public.payments set note = left(trim(coalesce(p.note, '') || ' [Deleted by super admin: ' || why || ']'), 1000) where id = p_id;
  delete from public.allocations where payment_id = p_id;
  get diagnostics n_al = row_count;
  delete from public.payments where id = p_id;   -- gl_doc_after reverses its journal entry
  return jsonb_build_object('ref', p.ref, 'amount', p.amount_base, 'kind', p.kind, 'allocations', n_al);
end $$;

-- ───────────────────────── invoice the fines picked from the list ─────────────────────────
create or replace function public.invoice_selected_fines(p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare g record; inv uuid; n int := 0; rate numeric;
begin
  if not private.has_role('admin','manager','accountant') then
    raise exception 'Only admin, manager or accountant can create invoices';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 then raise exception 'Pick at least one fine'; end if;
  if cardinality(p_ids) > 1000 then raise exception 'Pick at most 1000 fines at a time'; end if;
  select vat_rate into rate from public.settings limit 1;
  for g in
    select f.customer_id, f.rental_id, array_agg(f.id) as ids, count(*) as cnt,
           sum(f.amount + f.admin_fee) as amt, sum(f.admin_fee) as fee,
           string_agg(distinct f.kind, ', ') as kinds, min(f.occurred_at) as first_at, max(f.occurred_at) as last_at
      from public.fines f
     where f.id = any(p_ids) and f.status = 'charged' and f.invoice_id is null and f.customer_id is not null
     group by f.customer_id, f.rental_id
  loop
    insert into public.invoices (customer_id, rental_id, kind, description, amount, vat, vat_treatment, vat_rate, taxable_amount)
    values (g.customer_id, g.rental_id, 'fines',
            format('%s charge(s): %s, %s to %s', g.cnt, replace(g.kinds, '_', ' '),
                   to_char(g.first_at at time zone 'Asia/Dubai', 'DD Mon YYYY'), to_char(g.last_at at time zone 'Asia/Dubai', 'DD Mon YYYY')),
            g.amt, round(g.fee * coalesce(rate, 0) / 100, 2), 'manual', coalesce(rate, 0), g.fee)
    returning id into inv;
    update public.fines set invoice_id = inv where id = any(g.ids);
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function private.customers_delete_guard(), private.no_deleted_customer(), private.customer_delete_scope(uuid) from public, anon, authenticated;
revoke all on function public.delete_customer_preview(uuid), public.delete_customer(uuid, text, text), public.delete_payment(uuid, text),
  public.invoice_selected_fines(uuid[]) from public, anon;
grant execute on function public.delete_customer_preview(uuid), public.delete_customer(uuid, text, text), public.delete_payment(uuid, text),
  public.invoice_selected_fines(uuid[]) to authenticated;
