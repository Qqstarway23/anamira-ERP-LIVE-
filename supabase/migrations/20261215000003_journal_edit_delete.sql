-- v3.20: Edit and Delete on every journal entry in Accounting.
--   • A draft or an entry waiting for approval can be deleted (it never reached the books), and an entry waiting for
--     approval can be taken back to draft to edit it (public.journal_to_draft).
--   • A posted manual entry can be deleted by an admin or the super admin (public.delete_posted_journal): it is
--     reversed on its own date, so it no longer counts in any report, and both the entry and its reversal are marked
--     deleted (hidden from the journal list; nothing is erased, the activity log keeps who, when and why).
--     A manual entry that was already reversed can be deleted the same way (only the mark is added).
--   • Entries made by the system from a document (rental, invoice, payment, bill, expense, voucher, ...) still follow
--     their document: the app opens the document to edit or delete it there.
-- Adds three columns and functions only. No existing entry or line is changed. Safe to run again.

alter table public.journals add column if not exists deleted_at timestamptz,
                            add column if not exists deleted_by uuid references auth.users(id) on delete set null,
                            add column if not exists delete_reason text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'journals_delete_reason_len') then
    alter table public.journals add constraint journals_delete_reason_len check (length(delete_reason) <= 300);
  end if;
end $$;

-- journals_guard as in 20261130000001_accounting.sql, plus: the delete mark can only be set by
-- public.delete_posted_journal (it turns on the transaction-local setting anamira.journal_delete), and that is the
-- only change it can make to a posted or reversed entry.
create or replace function private.journals_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int; dr numeric; cr numeric; bad text; d_at timestamptz; d_by uuid; d_reason text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'A new journal entry starts as a draft'; end if;
    new.ref := 'JV-' || nextval('public.journal_ref_seq');
    new.total := 0; new.reversed_by := null;
    new.submitted_by := null; new.submitted_at := null; new.approved_by := null; new.approved_at := null;
    new.posted_by := null; new.posted_at := null;
    new.deleted_at := null; new.deleted_by := null; new.delete_reason := '';
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Journal entry % is %: only drafts can be deleted', old.ref, old.status; end if;
    return old;
  end if;
  -- UPDATE: the delete mark, set by public.delete_posted_journal only, and nothing else with it
  if coalesce(current_setting('anamira.journal_delete', true), '') = 'on'
     and (new.deleted_at, new.deleted_by, new.delete_reason) is distinct from (old.deleted_at, old.deleted_by, old.delete_reason) then
    if old.deleted_at is not null then raise exception 'Journal entry % is already deleted', old.ref; end if;
    if old.status not in ('posted','reversed') then raise exception 'Journal entry % is %: delete it as a draft', old.ref, old.status; end if;
    d_at := new.deleted_at; d_by := new.deleted_by; d_reason := new.delete_reason;
    new := old; new.deleted_at := d_at; new.deleted_by := d_by; new.delete_reason := d_reason;
    return new;
  end if;
  new.deleted_at := old.deleted_at; new.deleted_by := old.deleted_by; new.delete_reason := old.delete_reason;
  -- identity and origin never change
  new.ref := old.ref; new.source_type := old.source_type; new.source_id := old.source_id; new.reversal_of := old.reversal_of;
  new.created_by := old.created_by; new.created_at := old.created_at;
  if old.status = 'reversed' then raise exception 'Journal entry % is reversed and cannot be changed', old.ref; end if;
  if old.status = 'posted' then
    if new.status = 'reversed' and new.reversed_by is not null
       and exists (select 1 from public.journals r where r.id = new.reversed_by and r.reversal_of = old.id and r.status = 'posted') then
      -- only the status and the link to the reversal change
      new.entry_date := old.entry_date; new.reference := old.reference; new.description := old.description;
      new.total := old.total; new.source_ref := old.source_ref; new.reversal_reason := old.reversal_reason;
      new.submitted_by := old.submitted_by; new.submitted_at := old.submitted_at; new.approved_by := old.approved_by;
      new.approved_at := old.approved_at; new.posted_by := old.posted_by; new.posted_at := old.posted_at;
      return new;
    end if;
    raise exception 'Journal entry % is posted and cannot be changed. Post a reversal or an adjusting entry instead.', old.ref;
  end if;
  new.reversed_by := null;
  if old.status = 'pending' and new.status = 'pending'
     and (new.entry_date, new.reference, new.description) is distinct from (old.entry_date, old.reference, old.description) then
    raise exception 'Journal entry % is waiting for approval: return it to draft to change it', old.ref;
  end if;
  if new.status <> old.status then
    if not ((old.status = 'draft' and new.status in ('pending','posted')) or (old.status = 'pending' and new.status in ('draft','posted'))) then
      raise exception 'Cannot move journal entry % from % to %', old.ref, old.status, new.status;
    end if;
    if new.status in ('pending','posted') then
      select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0) into n, dr, cr from public.journal_lines where journal_id = old.id;
      if n < 2 then raise exception 'A journal entry needs at least two lines'; end if;
      if dr <> cr then raise exception 'Journal entry % is not balanced: debits % and credits % (difference %)', old.ref, dr, cr, dr - cr; end if;
      if dr <= 0 then raise exception 'Journal entry % has no amounts', old.ref; end if;
      select string_agg(distinct a.code, ', ') into bad from public.journal_lines l join public.accounts a on a.id = l.account_id
       where l.journal_id = old.id and (not a.active or not a.postable);
      if bad is not null then raise exception 'Accounts % are inactive or are headings: they cannot be posted to', bad; end if;
      perform private.check_period(new.entry_date);
      new.total := dr;
    end if;
    if new.status = 'posted' then new.posted_at := now(); new.posted_by := auth.uid(); end if;
    if new.status = 'pending' then new.submitted_at := now(); new.submitted_by := auth.uid(); end if;
    if new.status = 'draft' then new.submitted_at := null; new.submitted_by := null; end if;
  end if;
  return new;
end $$;

-- Delete a manual draft, or a manual entry waiting for approval (it goes back to draft first). Same roles as before:
-- admin and accountant, or a manager for their own entry.
create or replace function public.delete_journal(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.journals;
begin
  select * into j from public.journals where id = p_id for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.source_type <> 'manual' then
    raise exception '% was made by the system from a document (%): delete, void or cancel that document and its entry follows', j.ref, j.source_ref;
  end if;
  if not (private.has_role('admin','accountant') or (private.has_role('manager') and j.created_by = auth.uid())) then
    raise exception 'Your role is not allowed to do this.';
  end if;
  if j.status = 'pending' then update public.journals set status = 'draft' where id = p_id; end if;
  delete from public.journals where id = p_id;   -- the guard allows drafts only
end $$;

-- Take a manual entry waiting for approval back to draft so it can be edited: its author, or an admin or accountant.
create or replace function public.journal_to_draft(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare j public.journals;
begin
  select * into j from public.journals where id = p_id for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.source_type <> 'manual' then raise exception '% was made by the system from a document: change the document instead', j.ref; end if;
  if j.status = 'draft' then return 'draft'; end if;
  if j.status <> 'pending' then raise exception 'Journal entry % is %: only an entry waiting for approval goes back to draft', j.ref, j.status; end if;
  if not (private.has_role('admin','accountant') or (private.has_role('manager') and auth.uid() in (j.created_by, j.submitted_by))) then
    raise exception 'Your role is not allowed to do this.';
  end if;
  update public.journals set status = 'draft' where id = p_id;
  return 'draft';
end $$;

-- Delete a posted (or already reversed) manual entry: admin or super admin, with a reason.
-- A posted entry is reversed on its own date first (its month must be open), so it no longer counts in any report or balance.
create or replace function public.delete_posted_journal(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j public.journals; rev uuid; why text := left(trim(coalesce(p_reason, '')), 300);
begin
  if not (private.has_role('admin') or private.is_super_admin()) then
    raise exception 'Only an admin or the super admin can delete a posted journal entry';
  end if;
  if why = '' then raise exception 'Give the reason for deleting'; end if;
  select * into j from public.journals where id = p_id for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.source_type <> 'manual' then
    raise exception '% was made by the system from a document (%): delete, void or cancel that document and its entry follows', j.ref, j.source_ref;
  end if;
  if j.reversal_of is not null then
    raise exception '% is the reversal of another entry: delete that entry instead', j.ref;
  end if;
  if j.deleted_at is not null then raise exception 'Journal entry % is already deleted', j.ref; end if;
  if j.status in ('draft','pending') then perform public.delete_journal(p_id); return jsonb_build_object('ref', j.ref, 'removed', true); end if;
  if j.status = 'posted' then
    if not private.period_open(j.entry_date) then
      raise exception 'Journal entry % is dated in a closed month (%): an admin must reopen the month first', j.ref, to_char(j.entry_date, 'FMMonth YYYY');
    end if;
    rev := private.gl_reverse(j.id, left('Deleted: ' || why, 300), j.entry_date);
  else
    rev := j.reversed_by;   -- already reversed: only the delete mark is added
  end if;
  perform set_config('anamira.journal_delete', 'on', true);
  update public.journals set deleted_at = now(), deleted_by = auth.uid(), delete_reason = why
   where id in (j.id, rev) and deleted_at is null;
  perform set_config('anamira.journal_delete', '', true);
  return jsonb_build_object('ref', j.ref, 'reversal', (select r.ref from public.journals r where r.id = rev), 'removed', false);
end $$;

revoke all on function public.delete_journal(uuid), public.journal_to_draft(uuid), public.delete_posted_journal(uuid, text) from public, anon;
grant execute on function public.delete_journal(uuid), public.journal_to_draft(uuid), public.delete_posted_journal(uuid, text) to authenticated;
revoke all on function private.journals_guard() from public, anon, authenticated;
