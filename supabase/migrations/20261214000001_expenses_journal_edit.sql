-- Anamira ERP v3.16: expenses with a supplier and an invoice number, edit of posted journal entries by an admin.
--
-- Nothing already in the books changes:
--   * No existing row is updated. The new columns are added with empty values (adding a column fires no trigger,
--     so no entry is re-posted and the activity log gets nothing).
--   * An expense posts exactly as before when it has no supplier. Existing expenses have none, so their
--     entries keep their lines, numbers and dates.
--   * Journal numbers (JV-…) keep counting from where they are.
--
-- 1. Expenses: supplier_id (optional), invoice_no (the supplier's invoice number) and car_text (a car that is not in
--    the fleet list, typed by hand by an admin or the super admin; it is only text, so it posts no car to the ledger). The app no longer asks for a
--    category: the expense account is picked instead, and the category is filled in from the account
--    (the posting account "Expenses · fuel" → fuel, …; any other account → other), only when a new expense is saved
--    or its account is changed. The account picked is what the entry posts to, as before.
--    The entry's expense and VAT lines are tagged with the supplier, so the general ledger by supplier lists them.
--    The money was paid, so nothing goes to the supplier's payable balance.
-- 2. public.edit_journal(id, entry, reason): an admin (the super admin is always an admin) changes a posted
--    manual journal entry. The entry is reversed (reason "Edited: …") and the changed entry is posted as a new one,
--    linked to the old one (journals.edited_from, edit_reason: both in the activity log). Debits still equal credits and the history stays in the ledger
--    and the activity log. Entries made from documents follow their document, as before.
-- Safe to run more than once.

-- ───────────────────────── 1. expenses ─────────────────────────
alter table public.expenses
  add column if not exists supplier_id uuid references public.suppliers(id) on delete restrict,
  add column if not exists invoice_no  text not null default '',
  add column if not exists car_text    text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_invoice_no_len') then
    alter table public.expenses add constraint expenses_invoice_no_len check (length(invoice_no) <= 60);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'expenses_car_text_len') then
    alter table public.expenses add constraint expenses_car_text_len check (length(car_text) <= 80);
  end if;
end $$;
create index if not exists expenses_supplier_idx on public.expenses (supplier_id) where supplier_id is not null;

-- The category follows the account picked: on a new expense saved without a category (the app sends none, so it is
-- 'other'), and when the account of an expense changes and its category is not changed in the same save.
create or replace function private.expenses_category() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c text;
begin
  if new.account_id is null then return new; end if;
  if tg_op = 'INSERT' and new.category <> 'other' then return new; end if;
  if tg_op = 'UPDATE' and (new.account_id is not distinct from old.account_id or new.category is distinct from old.category) then return new; end if;
  select substr(m.key, 5) into c from public.gl_mappings m
   where m.account_id = new.account_id and m.key like 'exp\_%'
     and substr(m.key, 5) in ('fuel','salary','rent','utilities','insurance','registration','marketing','office','other')
   order by m.key = 'exp_other', m.key limit 1;
  new.category := coalesce(c, 'other');
  return new;
end $$;
drop trigger if exists expenses_category on public.expenses;
create trigger expenses_category before insert or update on public.expenses for each row execute function private.expenses_category();

-- A car that is not in the fleet list can be typed by hand (car_text), by an admin or the super admin only
-- (or in the SQL Editor). Picking a car from the list clears it.
create or replace function private.expenses_supplier_chk() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.invoice_no := trim(coalesce(new.invoice_no, ''));
  new.car_text := trim(coalesce(new.car_text, ''));
  if new.vehicle_id is not null then new.car_text := ''; end if;
  if new.car_text <> '' and (tg_op = 'INSERT' or new.car_text is distinct from old.car_text)
     and auth.uid() is not null and not (private.has_role('admin') or private.is_super_admin()) then
    raise exception 'Only an admin or the super admin can type in a car by hand. Pick the car from the list.';
  end if;
  return new;
end $$;
drop trigger if exists expenses_supplier_chk on public.expenses;
create trigger expenses_supplier_chk before insert or update on public.expenses for each row execute function private.expenses_supplier_chk();

-- Same posting as v3.0, plus the supplier on the expense and VAT lines (null for every expense saved before v3.16,
-- so their entries compare equal and are not re-posted). The description names the supplier and invoice number.
create or replace function private.gl_post_expense(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.expenses; ln jsonb := '[]'; br uuid; s text;
begin
  select * into e from public.expenses where id = p_id;
  if e.id is not null and e.amount + e.vat > 0 then
    br := (select branch_id from public.vehicles where id = e.vehicle_id);
    s := (select name from public.suppliers where id = e.supplier_id);
    ln := jsonb_build_array(
      private.jl(coalesce(e.account_id, private.gl_acct('exp_' || e.category)), e.amount, 0, left(coalesce(nullif(e.description, ''), e.category), 200), br, e.vehicle_id,
                 null, e.supplier_id),
      private.jl(private.gl_acct('vat_input'), e.vat, 0, 'VAT', br, e.vehicle_id, null, e.supplier_id, null, null, e.amount),
      private.jl(private.gl_cash_acct(e.cash_account_id, e.method), 0, e.amount + e.vat, e.method, br, e.vehicle_id));
  end if;
  perform private.gl_sync('expense', p_id::text, e.spent_on, 'EXP ' || coalesce(e.category, ''),
    left('Expense · ' || concat_ws(' · ', s, nullif(e.invoice_no, ''), nullif(e.car_text, ''), nullif(e.description, '')), 300), ln);
end $$;

-- ───────────────────────── 2. edit a posted journal entry ─────────────────────────
alter table public.journals add column if not exists edited_from uuid references public.journals(id) on delete restrict,
                            add column if not exists edit_reason text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'journals_edit_reason_len') then
    alter table public.journals add constraint journals_edit_reason_len check (length(edit_reason) <= 300);
  end if;
end $$;
create index if not exists journals_edited_from_idx on public.journals (edited_from) where edited_from is not null;

create or replace function public.edit_journal(p_id uuid, p jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j public.journals; rev uuid; res jsonb; nid uuid;
begin
  if not (private.has_role('admin') or private.is_super_admin()) then
    raise exception 'Only an admin or the super admin can edit a posted journal entry';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason for the change'; end if;
  select * into j from public.journals where id = p_id for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.source_type <> 'manual' then
    raise exception '% was made from a document (%): change that document and its entry follows', j.ref, j.source_ref;
  end if;
  if j.reversal_of is not null then raise exception '% is a reversal and cannot be edited', j.ref; end if;
  if j.status <> 'posted' then
    raise exception 'Journal entry % is %: only posted entries are edited this way', j.ref, j.status;
  end if;
  rev := private.gl_reverse(j.id, left('Edited: ' || trim(p_reason), 300));
  -- the changed entry: saved as a draft, linked to the old one, then posted (the posting checks balance and period)
  res := public.save_journal(jsonb_set(p - 'id', '{action}', '"save"'));
  nid := (res->>'id')::uuid;
  update public.journals set edited_from = j.id, edit_reason = left(trim(p_reason), 300) where id = nid;
  update public.journals set status = 'posted' where id = nid;
  select jsonb_build_object('id', x.id, 'ref', x.ref, 'status', x.status, 'total', x.total, 'replaces', j.ref,
                            'reversal', (select r.ref from public.journals r where r.id = rev))
    into res from public.journals x where x.id = nid;
  return res;
end $$;

revoke all on function public.edit_journal(uuid, jsonb, text) from public, anon;
grant execute on function public.edit_journal(uuid, jsonb, text) to authenticated;
revoke all on function private.expenses_category(), private.expenses_supplier_chk() from public, anon, authenticated;
