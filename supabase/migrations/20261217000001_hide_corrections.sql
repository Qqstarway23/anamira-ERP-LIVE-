-- v3.24 · accountant's report of 17 Dec 2026: "reversals I did not make" and "rows in Excel that are not in the ledger".
--
-- 1. Correction pairs. A posted entry is never changed in place: an edit or a delete is booked as a reversal of the old
--    entry (and, for an edit, a new entry). The old entry and its reversal add up to zero. Such a pair is now hidden by
--    default from the General ledger (screen, print and Excel export alike, since they share the same rows), and shown
--    again with "Show corrections". A pair is a correction when the reversal is on the same date as the entry it reverses
--    and the entry was:
--      · made by the system from a document that was later edited, voided, cancelled or deleted, or
--      · deleted with Delete (v3.20), or
--      · changed with Edit (v3.16: the changed entry stays visible, only the old one and its reversal are hidden).
--    A reversal made with the Reverse button stays visible: it is the accountant's own decision. Nothing is deleted, no
--    balance changes (every pair is zero on one date), and the activity log keeps everything.
-- 2. The reversal that the books post when a document is edited or deleted now says who did it and what changed,
--    for example "Document changed by Saed: date 20-11-2026 → 19-11-2026". Earlier reversals keep their wording.
-- 3. A date with a year outside 2000-2099 (typing slips such as 0026, 12026 or 22026 reached the books) is refused on
--    new and changed entries and documents. Rows already stored are not checked (NOT VALID), so nothing old is blocked
--    until it is edited.
-- Safe to run more than once.

create or replace function private.correction_ids() returns table (id uuid)
language sql stable security definer set search_path = '' as $$
  select x.id
    from public.journals r
    join public.journals o on o.id = r.reversal_of
   cross join lateral (values (r.id), (o.id)) as x(id)
   where r.entry_date = o.entry_date
     and (o.source_type <> 'manual' or o.deleted_at is not null
          or exists (select 1 from public.journals e where e.edited_from = o.id)) $$;
revoke all on function private.correction_ids() from public, anon, authenticated;

drop function if exists public.gl_ledger(uuid, date, date, uuid, text, uuid);
create or replace function public.gl_ledger(p_account uuid default null, p_from date default null, p_to date default null,
  p_branch uuid default null, p_party_type text default null, p_party uuid default null, p_corrections boolean default false)
returns table (entry_date date, journal_id uuid, ref text, source_type text, source_ref text, description text, memo text,
               account_id uuid, debit numeric, credit numeric, balance numeric, is_opening boolean)
language plpgsql stable security definer set search_path = '' as $$
declare op numeric := 0;
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to see the accounts'; end if;
  if p_account is null and p_party is null then raise exception 'Pick an account or a customer, supplier or employee'; end if;
  if p_party is not null and coalesce(p_party_type, '') not in ('customer','supplier','employee') then raise exception 'Unknown party type'; end if;
  if p_from is not null then
    select coalesce(sum(l.debit - l.credit), 0) into op
      from public.journal_lines l join public.journals j on j.id = l.journal_id
     where j.status in ('posted','reversed') and j.entry_date < p_from
       and (p_account is null or l.account_id = p_account) and (p_branch is null or l.branch_id = p_branch)
       and (p_party is null or (p_party_type = 'customer' and l.customer_id = p_party) or (p_party_type = 'supplier' and l.supplier_id = p_party)
            or (p_party_type = 'employee' and l.employee_id = p_party));
  end if;
  return query
  with hidden as (select c.id from private.correction_ids() c where not coalesce(p_corrections, false))
  select q.entry_date, q.journal_id, q.ref, q.source_type, q.source_ref, q.description, q.memo, q.account_id, q.debit, q.credit, q.balance, q.is_opening
    from (
      select p_from as entry_date, null::uuid as journal_id, ''::text as ref, ''::text as source_type, ''::text as source_ref,
             'Opening balance'::text as description, ''::text as memo, p_account as account_id, 0::numeric(14,2) as debit, 0::numeric(14,2) as credit,
             op::numeric(14,2) as balance, true as is_opening, 0::bigint as seq
       where p_from is not null
      union all
      select x.entry_date, x.journal_id, x.ref, x.source_type, x.source_ref, x.description, x.memo, x.account_id, x.debit, x.credit,
             (op + sum(x.debit - x.credit) over w)::numeric(14,2), false, row_number() over w
        from (select j.entry_date, j.id as journal_id, j.ref, j.source_type, j.source_ref, j.description, l.memo, l.account_id, l.debit, l.credit,
                     j.posted_at, l.line_no
                from public.journal_lines l join public.journals j on j.id = l.journal_id
               where j.status in ('posted','reversed') and (p_from is null or j.entry_date >= p_from) and (p_to is null or j.entry_date <= p_to)
                 and not exists (select 1 from hidden h where h.id = j.id)
                 and (p_account is null or l.account_id = p_account) and (p_branch is null or l.branch_id = p_branch)
                 and (p_party is null or (p_party_type = 'customer' and l.customer_id = p_party) or (p_party_type = 'supplier' and l.supplier_id = p_party)
                      or (p_party_type = 'employee' and l.employee_id = p_party))
               order by j.entry_date, j.posted_at, j.ref, l.line_no
               limit 5000) x
      window w as (order by x.entry_date, x.posted_at, x.ref, x.line_no rows unbounded preceding)
    ) q
   order by q.seq;
end $$;
revoke all on function public.gl_ledger(uuid, date, date, uuid, text, uuid, boolean) from public, anon;
grant execute on function public.gl_ledger(uuid, date, date, uuid, text, uuid, boolean) to authenticated;

-- Same as v3.0, with a reversal reason that says who and what.
create or replace function private.gl_sync(p_type text, p_id text, p_date date, p_ref text, p_desc text, p_lines jsonb,
  p_dims boolean default true) returns uuid
language plpgsql security definer set search_path = '' as $$
declare live public.journals; want jsonb := private.gl_norm(p_lines, p_dims); jid uuid; why text; what text; who text;
        old_total numeric; new_total numeric;
begin
  select * into live from public.journals
   where source_type = p_type and source_id = p_id and status = 'posted' and reversal_of is null for update;
  if live.id is not null then
    if live.entry_date = p_date and private.gl_norm(private.gl_lines_of(live.id), p_dims) = want then return live.id; end if;
    who := (select nullif(trim(p.full_name), '') from public.profiles p where p.id = auth.uid());
    if jsonb_array_length(want) = 0 then
      why := 'Document voided, cancelled or deleted' || coalesce(' by ' || who, '');
    else
      select coalesce(sum(l.debit), 0) into old_total from public.journal_lines l where l.journal_id = live.id;
      select coalesce(sum(round((l->>'d')::numeric, 2)), 0) into new_total from jsonb_array_elements(p_lines) l;
      what := concat_ws(', ',
        case when live.entry_date <> p_date then 'date ' || to_char(live.entry_date, 'DD-MM-YYYY') || ' → ' || to_char(p_date, 'DD-MM-YYYY') end,
        case when old_total <> new_total then 'amount ' || old_total::text || ' → ' || new_total::text end);
      why := 'Document changed' || coalesce(' by ' || who, '') || ': ' || coalesce(nullif(what, ''), 'account, car or other details');
    end if;
    perform private.gl_reverse(live.id, left(why, 300));
  end if;
  if jsonb_array_length(want) = 0 then return null; end if;
  insert into public.journals (entry_date, reference, description, source_type, source_id, source_ref)
  values (p_date, left(coalesce(p_ref, ''), 60), left(coalesce(p_desc, ''), 300), p_type, p_id, left(coalesce(p_ref, ''), 60))
  returning id into jid;
  insert into public.journal_lines (journal_id, line_no, account_id, debit, credit, memo, branch_id, vehicle_id, customer_id,
                                    supplier_id, employee_id, asset_id, tax_base)
  select jid, o, (l->>'a')::uuid, round((l->>'d')::numeric, 2), round((l->>'c')::numeric, 2), coalesce(l->>'m', ''),
         (l->>'b')::uuid, (l->>'v')::uuid, (l->>'cu')::uuid, (l->>'s')::uuid, (l->>'e')::uuid, (l->>'fa')::uuid, coalesce((l->>'t')::numeric, 0)
    from jsonb_array_elements(p_lines) with ordinality as x(l, o)
   where round((l->>'d')::numeric, 2) > 0 or round((l->>'c')::numeric, 2) > 0;
  update public.journals set status = 'posted' where id = jid;
  return jid;
end $$;
revoke all on function private.gl_sync(text, text, date, text, text, jsonb, boolean) from public, anon, authenticated;

do $$ declare c record; begin
  for c in select * from (values ('journals', 'entry_date'), ('expenses', 'spent_on'), ('bills', 'bill_date'), ('invoices', 'issued_on'),
                                 ('vouchers', 'paid_on')) v(tbl, col) loop
    if not exists (select 1 from pg_constraint where conname = c.tbl || '_' || c.col || '_year') then
      execute format('alter table public.%I add constraint %I check (%I between date ''2000-01-01'' and date ''2099-12-31'') not valid',
                     c.tbl, c.tbl || '_' || c.col || '_year', c.col);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
