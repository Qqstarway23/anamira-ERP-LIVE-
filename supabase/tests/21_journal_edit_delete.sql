-- v3.20: Edit and Delete on journal entries. Run from the supabase/ folder after 01..20.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create temp table t_ids (k text primary key, id uuid);
grant all on t_ids to authenticated;
create or replace function pg_temp.tb() returns numeric language sql as $$
  select coalesce(sum(l.debit) - sum(l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id where j.status in ('posted','reversed') $$;
create or replace function pg_temp.acct(c text) returns uuid language sql as $$ select id from public.accounts where code = c $$;
create or replace function pg_temp.map(k text) returns uuid language sql security definer as $$ select private.gl_acct(k) $$;
create or replace function pg_temp.bal(a uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   where l.account_id = a and j.status in ('posted','reversed') $$;
-- a fingerprint of everything already in the books, without the new columns
create or replace function pg_temp.books() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.entry_date, j.status, j.total, j.source_type, j.source_id, j.reversal_of, j.reversed_by, j.description), ',' order by j.ref) from public.journals j), '')
          || coalesce((select string_agg(concat_ws('|', l.id, l.journal_id, l.line_no, l.account_id, l.debit, l.credit), ',' order by l.id) from public.journal_lines l), '')) $$;
grant execute on function pg_temp.tb(), pg_temp.acct(text), pg_temp.map(text), pg_temp.bal(uuid), pg_temp.books() to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
grant select on chk to authenticated;

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a3','admin3@x.test'), ('00000000-0000-0000-0000-0000000000e3','mgr3@x.test') on conflict do nothing;
update public.profiles set role='admin', active=true where email='admin3@x.test';
update public.profiles set role='manager', active=true where email='mgr3@x.test';

-- 0. running the migration again changes nothing in the books
create temp table t_before as select pg_temp.books() as fp, (select last_value from public.journal_ref_seq) as seq;
\i migrations/20261215000003_journal_edit_delete.sql
do $$ begin
  if pg_temp.books() <> (select fp from t_before) then raise exception 'FAIL existing books changed'; end if;
  if (select last_value from public.journal_ref_seq) <> (select seq from t_before) then raise exception 'FAIL journal numbers moved'; end if;
  if exists (select 1 from public.journals where deleted_at is not null or delete_reason <> '') then raise exception 'FAIL entries marked deleted'; end if;
end $$;

-- setup: the accountant makes a posted entry, a draft and one waiting for approval (above the limit)
update public.settings set approval_limit = 1000;
select pg_temp.as_user('mgr3@x.test'); set role authenticated;
do $$ declare r jsonb; begin
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'Big one', 'action', 'submit',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 5000), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 5000))));
  if r->>'status' <> 'pending' then raise exception 'FAIL setup pending %', r; end if;
  insert into t_ids values ('pend', (r->>'id')::uuid);
end $$;
reset role;
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare r jsonb; begin
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'Wrong entry', 'action', 'post',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 300), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 300))));
  if r->>'status' <> 'posted' then raise exception 'FAIL setup post %', r; end if;
  insert into t_ids values ('jv', (r->>'id')::uuid);
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'Draft', 'action', 'save',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 5), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 5))));
  insert into t_ids values ('draft', (r->>'id')::uuid);
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'To reverse', 'action', 'post',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 40), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 40))));
  insert into t_ids values ('rv', (r->>'id')::uuid);
  perform public.reverse_journal((r->>'id')::uuid, null, 'mistake');
end $$;
reset role;

-- 1. pending: the manager who made it takes it back to draft; another manager cannot; then the accountant deletes a pending one
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ begin
  begin perform public.journal_to_draft((select id from t_ids where k='pend')); raise exception 'FAIL other manager to draft';
  exception when raise_exception then if sqlerrm not like 'Your role%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('mgr3@x.test'); set role authenticated;
do $$ declare jid uuid := (select id from t_ids where k='pend'); begin
  if public.journal_to_draft(jid) <> 'draft' then raise exception 'FAIL to draft result'; end if;
  if (select status from public.journals where journals.id = jid) <> 'draft' then raise exception 'FAIL to draft'; end if;
  -- now it can be changed with save_journal, and submitted again
  perform public.save_journal(jsonb_build_object('id', jid, 'entry_date', current_date, 'description', 'Big one (fixed)', 'action', 'submit',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 4500), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 4500))));
  if (select status || '/' || total from public.journals where journals.id = jid) <> 'pending/4500.00' then raise exception 'FAIL resubmit'; end if;
  begin perform public.journal_to_draft((select id from t_ids where k='jv')); raise exception 'FAIL posted to draft';
  exception when raise_exception then if sqlerrm not like '%only an entry waiting%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare jid uuid := (select id from t_ids where k='pend'); tb0 numeric := pg_temp.tb(); begin
  perform public.delete_journal(jid);
  if exists (select 1 from public.journals where journals.id = jid) or exists (select 1 from public.journal_lines where journal_id = jid) then raise exception 'FAIL pending not deleted'; end if;
  perform public.delete_journal((select id from t_ids where k='draft'));
  if exists (select 1 from public.journals where journals.id = (select id from t_ids where k='draft')) then raise exception 'FAIL draft not deleted'; end if;
  if pg_temp.tb() <> tb0 then raise exception 'FAIL books moved'; end if;
  -- the accountant cannot delete a posted entry
  begin perform public.delete_posted_journal((select id from t_ids where k='jv'), 'wrong'); raise exception 'FAIL accountant deletes posted';
  exception when raise_exception then if sqlerrm not like 'Only an admin or the super admin%' then raise; end if; end;
  begin perform public.delete_journal((select id from t_ids where k='jv')); raise exception 'FAIL delete_journal posted';
  exception when raise_exception then if sqlerrm not like '%only drafts can be deleted%' then raise; end if; end;
end $$;
reset role;

-- 2. others refused; anon has no access; the app still cannot write the delete mark directly
do $$ declare e text; begin
  foreach e in array array['manager@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.delete_posted_journal((select id from t_ids where k='jv'), 'x'); raise exception 'FAIL % deletes posted', e;
    exception when raise_exception then if sqlerrm not like 'Only an admin or the super admin%' then raise; end if; end;
    reset role;
  end loop;
end $$;
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.delete_posted_journal((select id from t_ids where k='jv'), 'x'); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.as_user('admin3@x.test'); set role authenticated;
do $$ begin
  begin update public.journals set deleted_at = now() where id = (select id from t_ids where k='jv');
    if exists (select 1 from public.journals where id = (select id from t_ids where k='jv') and deleted_at is not null) then raise exception 'FAIL app wrote delete mark'; end if;
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- even the owner cannot set the mark without the function
do $$ begin
  update public.journals set deleted_at = now(), delete_reason = 'x' where id = (select id from t_ids where k='jv');
  if exists (select 1 from public.journals where id = (select id from t_ids where k='jv') and deleted_at is not null) then raise exception 'FAIL mark set outside function'; end if;
exception when raise_exception then if sqlerrm not like '%posted and cannot be changed%' then raise; end if;
end $$;

-- 3. a plain admin deletes the posted entry: reversed on its own date, both marked, books balanced, 5800 back
select pg_temp.as_user('admin3@x.test'); set role authenticated;
do $$ declare jid uuid := (select id from t_ids where k='jv'); r jsonb; b0 numeric := pg_temp.bal(pg_temp.acct('5800')); rv uuid; begin
  begin perform public.delete_posted_journal(jid, '   '); raise exception 'FAIL no reason';
  exception when raise_exception then if sqlerrm not like 'Give the reason%' then raise; end if; end;
  r := public.delete_posted_journal(jid, 'Entered twice');
  rv := (select reversed_by from public.journals where journals.id = jid);
  if (select status from public.journals where journals.id = jid) <> 'reversed' or rv is null then raise exception 'FAIL not reversed %', r; end if;
  if (select entry_date from public.journals where journals.id = rv) <> current_date then raise exception 'FAIL reversal date'; end if;
  if (select count(*) from public.journals where journals.id in (jid, rv) and deleted_at is not null and deleted_by = auth.uid() and delete_reason = 'Entered twice') <> 2 then
    raise exception 'FAIL delete marks'; end if;
  if (select reversal_reason from public.journals where journals.id = rv) <> 'Deleted: Entered twice' then raise exception 'FAIL reversal reason'; end if;
  if r->>'reversal' is null or (r->>'removed')::boolean then raise exception 'FAIL result %', r; end if;
  if pg_temp.bal(pg_temp.acct('5800')) <> b0 - 300 then raise exception 'FAIL 5800 not back by 300'; end if;
  if pg_temp.tb() <> 0 then raise exception 'FAIL unbalanced'; end if;
  -- twice, or the reversal itself: refused
  begin perform public.delete_posted_journal(jid, 'again'); raise exception 'FAIL deleted twice';
  exception when raise_exception then if sqlerrm not like '%already deleted%' then raise; end if; end;
  begin perform public.delete_posted_journal(rv, 'again'); raise exception 'FAIL reversal deleted';
  exception when raise_exception then if sqlerrm not like '%is the reversal%' then raise; end if; end;
  -- an entry already reversed: only the marks are added, nothing posted
  r := public.delete_posted_journal((select id from t_ids where k='rv'), 'Clean up');
  if (select count(*) from public.journals where (journals.id = (select id from t_ids where k='rv') or reversal_of = (select id from t_ids where k='rv')) and deleted_at is not null) <> 2 then
    raise exception 'FAIL reversed entry marks'; end if;
  if (select count(*) from public.journals where reversal_of = (select id from t_ids where k='rv')) <> 1 then raise exception 'FAIL second reversal posted'; end if;
  -- a document entry: refused
  begin perform public.delete_posted_journal((select id from public.journals where source_type <> 'manual' and status = 'posted' limit 1), 'x'); raise exception 'FAIL document entry deleted';
  exception when raise_exception then if sqlerrm not like '%made by the system from a document%' then raise; end if; end;
  -- a deleted (reversed) entry cannot be edited
  begin perform public.edit_journal(jid, '{}', 'x'); raise exception 'FAIL deleted entry edited';
  exception when raise_exception then if sqlerrm not like '%only posted entries%' then raise; end if; end;
end $$;
reset role;

-- 4. closed month: a posted entry there cannot be deleted until an admin reopens the month
create temp table t_m as select (date_trunc('month', current_date) - interval '1 month')::date as m;
grant select on t_m to authenticated;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare r jsonb; m date := (select m from t_m); begin
  r := public.save_journal(jsonb_build_object('entry_date', m + 3, 'description', 'Last month', 'action', 'post',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 12), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 12))));
  insert into t_ids values ('lm', (r->>'id')::uuid);
end $$;
reset role;
insert into public.fiscal_periods (month, status) select m, 'closed' from t_m on conflict (month) do update set status = 'closed';
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare r jsonb; m date := (select m from t_m); jid uuid := (select id from t_ids where k='lm'); begin
  begin perform public.delete_posted_journal(jid, 'x'); raise exception 'FAIL deleted in closed month';
  exception when raise_exception then if sqlerrm not like '%closed month%' then raise; end if; end;
  if (select status from public.journals where id = jid) <> 'posted' then raise exception 'FAIL closed month entry changed'; end if;
  perform public.reopen_period(m, 'fix');
  r := public.delete_posted_journal(jid, 'Wrong month');
  if (select entry_date from public.journals where reversal_of = jid) <> m + 3 then raise exception 'FAIL reversal not on entry date'; end if;
end $$;
reset role;

-- 5. books still check out; the activity log has the delete
do $$ begin
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced'; end if;
  if exists (select 1 from chk where result = 'PROBLEM') then
    raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk where result = 'PROBLEM');
  end if;
  if not exists (select 1 from public.activity_log where entity = 'journals' and new_data->>'delete_reason' = 'Entered twice') then raise exception 'FAIL activity log: delete'; end if;
end $$;
update public.settings set approval_limit = 0;
select 'journal edit/delete tests passed' as result;
