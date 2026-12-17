-- v3.24: correction pairs hidden from the General ledger by default, and reversal reasons that say who and what.
-- Run from the supabase/ folder after 01..23.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create temp table t_ids (k text primary key, id uuid);
grant all on t_ids to authenticated;
create or replace function pg_temp.acct(c text) returns uuid language sql as $$ select id from public.accounts where code = c $$;
create or replace function pg_temp.live(i uuid) returns uuid language sql as $$
  select id from public.journals where source_type = 'expense' and source_id = i::text and status = 'posted' and reversal_of is null $$;
create or replace function pg_temp.bal(a uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   where l.account_id = a and j.status in ('posted','reversed') $$;
create or replace function pg_temp.books() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.entry_date, j.status, j.total, j.source_type, j.source_id, j.reversal_of, j.reversed_by, j.description, j.reversal_reason), ',' order by j.ref) from public.journals j), '')
          || coalesce((select string_agg(concat_ws('|', l.id, l.journal_id, l.line_no, l.account_id, l.debit, l.credit), ',' order by l.id) from public.journal_lines l), '')) $$;
grant execute on function pg_temp.acct(text), pg_temp.live(uuid), pg_temp.bal(uuid), pg_temp.books() to authenticated;

-- 0. the migration changes nothing already in the books, and can run twice
create temp table t_before as select pg_temp.books() as fp, (select last_value from public.journal_ref_seq) as seq;
\i migrations/20261217000001_hide_corrections.sql
\i migrations/20261217000001_hide_corrections.sql
do $$ begin
  if pg_temp.books() <> (select fp from t_before) then raise exception 'FAIL existing books changed'; end if;
  if (select last_value from public.journal_ref_seq) <> (select seq from t_before) then raise exception 'FAIL journal numbers moved'; end if;
end $$;

-- setup: a petty cash account and an admin with a name
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a4','admin4@x.test') on conflict do nothing;
update public.profiles set role='admin', active=true, full_name='Admin Four' where email='admin4@x.test';
insert into public.accounts (code, name, type, subtype, postable) values ('10199', 'Petty cash test', 'asset', 'cash', true);

select pg_temp.as_user('admin4@x.test'); set role authenticated;
do $$ declare pc uuid := pg_temp.acct('10199'); e1 uuid; e2 uuid; e3 uuid; r jsonb; d date := current_date; old uuid; rr text;
  ln jsonb;
begin
  -- 1. expense whose date is moved back one day: reason names who and the dates
  insert into public.expenses (spent_on, category, amount, vat, method, description, cash_account_id) values (d, 'fuel', 100, 0, 'cash', 'Enoc', pc) returning id into e1;
  old := pg_temp.live(e1);
  update public.expenses set spent_on = d - 1 where id = e1;
  rr := (select reversal_reason from public.journals where reversal_of = old);
  if rr <> 'Document changed by Admin Four: date ' || to_char(d, 'DD-MM-YYYY') || ' → ' || to_char(d - 1, 'DD-MM-YYYY') then raise exception 'FAIL date reason: %', rr; end if;
  insert into t_ids values ('e1new', pg_temp.live(e1)), ('e1old', old);
  -- 2. amount changed
  insert into public.expenses (spent_on, category, amount, vat, method, description, cash_account_id) values (d, 'fuel', 40, 0, 'cash', 'Emart', pc) returning id into e2;
  old := pg_temp.live(e2);
  update public.expenses set amount = 45 where id = e2;
  rr := (select reversal_reason from public.journals where reversal_of = old);
  if rr <> 'Document changed by Admin Four: amount 40.00 → 45.00' then raise exception 'FAIL amount reason: %', rr; end if;
  insert into t_ids values ('e2new', pg_temp.live(e2));
  -- 3. only the description changed: no reversal at all; deleted: reason names who
  insert into public.expenses (spent_on, category, amount, vat, method, description, cash_account_id) values (d, 'fuel', 13.5, 0, 'cash', 'Emarat', pc) returning id into e3;
  old := pg_temp.live(e3);
  update public.expenses set description = 'Emarat station' where id = e3;
  if exists (select 1 from public.journals where reversal_of = old) then raise exception 'FAIL reversal for a description change'; end if;
  delete from public.expenses where id = e3;
  rr := (select reversal_reason from public.journals where reversal_of = old);
  if rr <> 'Document voided, cancelled or deleted by Admin Four' then raise exception 'FAIL delete reason: %', rr; end if;
  -- 4. manual entries: Reverse button (stays visible), Delete button and Edit button (hidden pairs)
  ln := jsonb_build_array(jsonb_build_object('account_id', pc, 'debit', 30), jsonb_build_object('account_id', pg_temp.acct('5800'), 'credit', 30));
  r := public.save_journal(jsonb_build_object('entry_date', d, 'description', 'Reverse me', 'action', 'post', 'lines', ln));
  insert into t_ids values ('rev', (r->>'id')::uuid);
  perform public.reverse_journal((r->>'id')::uuid, null, 'ree');
  r := public.save_journal(jsonb_build_object('entry_date', d, 'description', 'Delete me', 'action', 'post', 'lines', jsonb_set(jsonb_set(ln, '{0,debit}', '20'), '{1,credit}', '20')));
  insert into t_ids values ('del', (r->>'id')::uuid);
  perform public.delete_posted_journal((r->>'id')::uuid, 'dublicat');
  r := public.save_journal(jsonb_build_object('entry_date', d, 'description', 'Edit me', 'action', 'post', 'lines', jsonb_set(jsonb_set(ln, '{0,debit}', '10'), '{1,credit}', '10')));
  insert into t_ids values ('edit', (r->>'id')::uuid);
  perform public.edit_journal((r->>'id')::uuid, jsonb_build_object('entry_date', d, 'description', 'Edited', 'lines', jsonb_set(jsonb_set(ln, '{0,debit}', '12'), '{1,credit}', '12')), 'aprove');
end $$;

-- 5. the ledger: corrections hidden by default, shown on request, same closing balance both ways
do $$ declare pc uuid := pg_temp.acct('10199'); n_def int; n_all int; b_def numeric; b_all numeric; refs text;
begin
  select count(*), string_agg(description, ' | ' order by entry_date, ref) into n_def, refs from public.gl_ledger(pc, null, null);
  if n_def <> 5 then raise exception 'FAIL default ledger rows %: %', n_def, refs; end if;
  if exists (select 1 from public.gl_ledger(pc, null, null) g where g.journal_id in (select id from t_ids where k in ('e1old', 'del', 'edit'))) then
    raise exception 'FAIL a corrected entry is shown'; end if;
  if (select count(*) from public.gl_ledger(pc, null, null) g where g.journal_id in (select id from t_ids where k in ('e1new', 'e2new', 'rev'))) <> 3 then
    raise exception 'FAIL a live entry or the Reverse-button entry is hidden'; end if;
  if not exists (select 1 from public.gl_ledger(pc, null, null) g join public.journals j on j.id = g.journal_id where j.reversal_of = (select id from t_ids where k = 'rev')) then
    raise exception 'FAIL the Reverse-button reversal is hidden'; end if;
  select count(*) into n_all from public.gl_ledger(pc, null, null, null, null, null, true);
  if n_all <> 15 then raise exception 'FAIL ledger with corrections rows %', n_all; end if;
  b_def := (select balance from public.gl_ledger(pc, null, null) offset n_def - 1);
  b_all := (select balance from public.gl_ledger(pc, null, null, null, null, null, true) offset n_all - 1);
  if b_def <> b_all or b_def <> pg_temp.bal(pc) then raise exception 'FAIL balances differ: % % %', b_def, b_all, pg_temp.bal(pc); end if;
  if b_def <> -(100 + 45) + 12 then raise exception 'FAIL petty cash balance %', b_def; end if;
  -- the opening balance after everything is the same balance, and nothing is listed
  if (select balance from public.gl_ledger(pc, current_date + 1, null) where is_opening) <> b_def then raise exception 'FAIL opening'; end if;
  -- party ledger still works with the old positional call
  perform count(*) from public.gl_ledger(null, null, null, null, 'customer', (select id from public.customers limit 1));
end $$;
reset role;

-- 6. a reversal on another date (closed month) is not a hidden pair: it moves money between periods
do $$ declare o uuid := (select id from t_ids where k = 'e2new'); r uuid; begin
  r := private.gl_reverse(o, 'late', current_date + 1);
  if exists (select 1 from private.correction_ids() c where c.id in (o, r)) then raise exception 'FAIL pair on two dates hidden'; end if;
end $$;
-- 7. a year outside 2000-2099 is refused on a new expense and a new journal entry
select pg_temp.as_user('admin4@x.test'); set role authenticated;
do $$ begin
  begin insert into public.expenses (spent_on, category, amount, vat, method, description) values ('22026-11-15', 'fuel', 5, 0, 'cash', 'slip');
    raise exception 'FAIL year 22026 saved'; exception when check_violation then null; end;
  begin perform public.save_journal(jsonb_build_object('entry_date', '0026-11-20', 'description', 'slip', 'action', 'post', 'lines', jsonb_build_array(
      jsonb_build_object('account_id', pg_temp.acct('10199'), 'debit', 1), jsonb_build_object('account_id', pg_temp.acct('5800'), 'credit', 1))));
    raise exception 'FAIL year 0026 saved'; exception when check_violation then null; end;
end $$;
reset role;
-- the anon role cannot call it
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform count(*) from public.gl_ledger(pg_temp.acct('10199'), null, null); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'test 24 OK' as result;
