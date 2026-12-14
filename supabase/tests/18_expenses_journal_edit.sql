-- v3.16: expenses with supplier and invoice number (category follows the account), and edit of posted journal
-- entries by an admin or the super admin. Run from the supabase/ folder after 01..17.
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
create or replace function pg_temp.live(t text, i uuid) returns uuid language sql as $$
  select id from public.journals where source_type = t and source_id = i::text and status = 'posted' and reversal_of is null $$;
create or replace function pg_temp.acct(c text) returns uuid language sql as $$ select id from public.accounts where code = c $$;
create or replace function pg_temp.map(k text) returns uuid language sql security definer as $$ select private.gl_acct(k) $$;
-- a fingerprint of everything already in the books
create or replace function pg_temp.books() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.entry_date, j.status, j.total, j.source_type, j.source_id, j.reversal_of, j.reversed_by), ',' order by j.ref) from public.journals j), '')
          || coalesce((select string_agg(concat_ws('|', l.id, l.journal_id, l.line_no, l.account_id, l.debit, l.credit, l.supplier_id, l.vehicle_id, l.tax_base), ',' order by l.id) from public.journal_lines l), '')
          || coalesce((select string_agg(concat_ws('|', e.id, e.spent_on, e.category, e.amount, e.vat, e.method, e.vehicle_id, e.account_id, e.cash_account_id), ',' order by e.id) from public.expenses e), '')) $$;
grant execute on function pg_temp.tb(), pg_temp.live(text, uuid), pg_temp.acct(text), pg_temp.map(text), pg_temp.books() to authenticated;
\set check `sed -e 's/;[[:space:]]*$//' checks/accounting-balance-check.sql`
create temp view chk as :check;
grant select on chk to authenticated;

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a2','admin2@x.test') on conflict do nothing;
update public.profiles set role='admin', active=true where email='admin2@x.test';

-- 0. running the migration again and re-posting every expense changes nothing that is already in the books
create temp table t_before as select pg_temp.books() as fp, (select count(*) from public.journals) as n, (select last_value from public.journal_ref_seq) as seq;
\i migrations/20261214000001_expenses_journal_edit.sql
do $$ declare r record; begin
  for r in select id from public.expenses loop perform private.gl_post_expense(r.id); end loop;
  if pg_temp.books() <> (select fp from t_before) then raise exception 'FAIL existing books changed'; end if;
  if (select count(*) from public.journals) <> (select n from t_before) then raise exception 'FAIL entries added by re-posting'; end if;
  if (select last_value from public.journal_ref_seq) <> (select seq from t_before) then raise exception 'FAIL journal numbers moved'; end if;
  if exists (select 1 from public.expenses where supplier_id is not null or invoice_no <> '') then raise exception 'FAIL old expenses got a supplier'; end if;
end $$;

-- 1. expenses: the category follows the account, the supplier and invoice number are kept and tagged in the ledger
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare s uuid; e uuid; j uuid; begin
  insert into public.suppliers (name, category) values ('ADNOC Station 12', 'fuel') returning id into s;
  insert into t_ids values ('sup', s);
  -- the app sends no category: picked account 5200 Fuel → category fuel
  insert into public.expenses (spent_on, supplier_id, invoice_no, description, amount, vat, method, account_id)
    values (current_date, s, '  INV-5521 ', 'Petrol for 3 cars', 100, 5, 'cash', pg_temp.map('exp_fuel')) returning id into e;
  insert into t_ids values ('e1', e);
  if (select category || '/' || invoice_no from public.expenses where id = e) <> 'fuel/INV-5521' then
    raise exception 'FAIL category or invoice no: %', (select category || '/' || invoice_no from public.expenses where id = e); end if;
  j := pg_temp.live('expense', e);
  if j is null then raise exception 'FAIL expense not posted'; end if;
  if (select count(*) from public.journal_lines where journal_id = j and supplier_id = s) <> 2 then raise exception 'FAIL supplier tag on expense and VAT lines'; end if;
  if exists (select 1 from public.journal_lines l where l.journal_id = j and l.supplier_id is not null and l.credit > 0) then raise exception 'FAIL cash line tagged'; end if;
  if (select description from public.journals where id = j) <> 'Expense · ADNOC Station 12 · INV-5521 · Petrol for 3 cars' then
    raise exception 'FAIL description %', (select description from public.journals where id = j); end if;
  if (select reference || '/' || source_ref from public.journals where id = j) <> 'EXP fuel/EXP fuel' then raise exception 'FAIL entry reference'; end if;
  if exists (select 1 from public.journal_lines l where l.journal_id = j and l.debit > 0 and l.account_id not in (pg_temp.map('exp_fuel'), pg_temp.map('vat_input'))) then
    raise exception 'FAIL expense account'; end if;
  -- an account that is no category's posting account → other
  insert into public.expenses (spent_on, description, amount, method, account_id) values (current_date, 'Car wash', 40, 'cash', pg_temp.acct('5100')) returning id into e;
  if (select category from public.expenses where id = e) <> 'other' then raise exception 'FAIL unmapped account category'; end if;
  -- an old app (category typed, no account) posts as before, without supplier
  insert into public.expenses (spent_on, category, description, amount, method) values (current_date, 'rent', 'Office rent', 1000, 'bank') returning id into e;
  insert into t_ids values ('e2', e);
  if (select category from public.expenses where id = e) <> 'rent' then raise exception 'FAIL typed category'; end if;
  if not exists (select 1 from public.journal_lines where journal_id = pg_temp.live('expense', e) and account_id = pg_temp.map('exp_rent') and debit = 1000) then raise exception 'FAIL old-style posting'; end if;
  if exists (select 1 from public.journal_lines where journal_id = pg_temp.live('expense', e) and supplier_id is not null) then raise exception 'FAIL supplier on old-style'; end if;
  -- a typed category is kept even with an account
  insert into public.expenses (spent_on, category, description, amount, method, account_id) values (current_date, 'salary', 'x', 10, 'cash', pg_temp.map('exp_fuel')) returning id into e;
  if (select category from public.expenses where id = e) <> 'salary' then raise exception 'FAIL typed category overwritten'; end if;
  delete from public.expenses where id = e;
  if pg_temp.live('expense', e) is not null then raise exception 'FAIL deleted expense still posted'; end if;
  -- invoice number at most 60 characters
  begin insert into public.expenses (spent_on, description, amount, invoice_no) values (current_date, 'x', 1, repeat('9', 61)); raise exception 'FAIL long invoice no';
  exception when check_violation then null; end;
end $$;
reset role;

-- 2. changing an expense: a new account moves the category, other changes keep it; the entry follows
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ declare e uuid := (select id from t_ids where k='e2'); j0 uuid; n int; begin
  j0 := pg_temp.live('expense', e);
  update public.expenses set description = 'Office rent December' where id = e;
  if pg_temp.live('expense', e) <> j0 then raise exception 'FAIL description change re-posted'; end if;
  if (select category from public.expenses where id = e) <> 'rent' then raise exception 'FAIL category changed by description'; end if;
  update public.expenses set account_id = pg_temp.map('exp_office') where id = e;
  if (select category from public.expenses where id = e) <> 'office' then raise exception 'FAIL category follows new account'; end if;
  if pg_temp.live('expense', e) = j0 or (select status from public.journals where id = j0) <> 'reversed' then raise exception 'FAIL account change not re-posted'; end if;
  if not exists (select 1 from public.journal_lines where journal_id = pg_temp.live('expense', e) and account_id = pg_temp.map('exp_office') and debit = 1000) then raise exception 'FAIL new account posting'; end if;
  -- supplier added later: the entry is re-posted with the tag, same amounts
  update public.expenses set supplier_id = (select id from t_ids where k='sup'), invoice_no = 'R-12' where id = e;
  if (select count(*) from public.journal_lines where journal_id = pg_temp.live('expense', e) and supplier_id is not null) <> 1 then raise exception 'FAIL supplier added later'; end if;
end $$;
reset role;
do $$ begin if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after expenses'; end if; end $$;

-- 2b. a car typed by hand: admin and super admin only; picking a car from the list clears it
do $$ declare e text; begin
  foreach e in array array['manager@x.test','acct@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin insert into public.expenses (spent_on, description, amount, car_text) values (current_date, 'x', 1, 'Nissan Patrol A 123'); raise exception 'FAIL % types a car', e;
    exception when raise_exception then if sqlerrm not like 'Only an admin or the super admin can type in a car%' then raise; end if; end;
    -- other changes to an expense with a typed car stay allowed
    reset role;
  end loop;
end $$;
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare e uuid; begin
  insert into public.expenses (spent_on, description, amount, car_text, account_id) values (current_date, 'Tyre for borrowed car', 300, '  Nissan Patrol A 123 ', pg_temp.map('exp_other')) returning id into e;
  insert into t_ids values ('ecar', e);
  if (select car_text from public.expenses where id = e) <> 'Nissan Patrol A 123' then raise exception 'FAIL car text'; end if;
  if exists (select 1 from public.journal_lines where journal_id = pg_temp.live('expense', e) and vehicle_id is not null) then raise exception 'FAIL typed car posted a vehicle'; end if;
  if (select description from public.journals where id = pg_temp.live('expense', e)) not like '%Nissan Patrol A 123%' then raise exception 'FAIL typed car in description'; end if;
  begin update public.expenses set car_text = repeat('x', 81) where id = e; raise exception 'FAIL long car text';
  exception when check_violation then null; end;
end $$;
reset role;
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ declare e uuid := (select id from t_ids where k='ecar'); begin
  update public.expenses set description = 'Tyre (borrowed car)' where id = e;   -- allowed: car text not changed
  if (select car_text from public.expenses where id = e) <> 'Nissan Patrol A 123' then raise exception 'FAIL car text lost'; end if;
  update public.expenses set vehicle_id = (select id from public.vehicles limit 1) where id = e;
  if (select car_text from public.expenses where id = e) <> '' then raise exception 'FAIL car from list keeps typed car'; end if;
end $$;
reset role;

-- 3. edit a posted manual journal entry: admin and super admin only
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare r jsonb; begin
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'reference', 'ADJ-1', 'description', 'Office supplies', 'action', 'post',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 250, 'memo', 'paper'),
                                   jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 250))));
  if r->>'status' <> 'posted' then raise exception 'FAIL setup post %', r; end if;
  insert into t_ids values ('jv', (r->>'id')::uuid);
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'Draft one', 'action', 'save',
        'lines', jsonb_build_array(jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 5), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 5))));
  insert into t_ids values ('draft', (r->>'id')::uuid);
end $$;
reset role;
do $$ declare e text; jid uuid := (select id from t_ids where k='jv');
  p jsonb := jsonb_build_object('entry_date', current_date, 'description', 'x', 'lines', jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 1), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 1)));
begin
  foreach e in array array['manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    begin perform public.edit_journal(jid, p, 'typo'); raise exception 'FAIL % edits a posted entry', e;
    exception when raise_exception then if sqlerrm not like 'Only an admin or the super admin%' then raise; end if; end;
    reset role;
  end loop;
  if (select status from public.journals where id = jid) <> 'posted' then raise exception 'FAIL refused edit changed the entry'; end if;
end $$;
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.edit_journal((select id from t_ids where k='jv'), '{}', 'x'); raise exception 'FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- a plain admin edits: old entry reversed, new entry posted and linked, books balanced, numbers move forward only
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare jid uuid := (select id from t_ids where k='jv'); r jsonb; nid uuid; old_ref text; tb0 numeric;
  good jsonb := jsonb_build_object('entry_date', current_date, 'reference', 'ADJ-1', 'description', 'Office supplies (corrected)', 'lines', jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 205, 'memo', 'paper'), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 205)));
begin
  old_ref := (select ref from public.journals where id = jid);
  -- refused: no reason, unbalanced lines; nothing changes
  begin perform public.edit_journal(jid, good, '  '); raise exception 'FAIL edit without reason';
  exception when raise_exception then if sqlerrm not like 'Give the reason%' then raise; end if; end;
  begin perform public.edit_journal(jid, jsonb_set(good, '{lines,0,debit}', '200'), 'typo'); raise exception 'FAIL unbalanced edit';
  exception when raise_exception then if sqlerrm not like '%not balanced%' then raise; end if; end;
  if (select status from public.journals where id = jid) <> 'posted' or exists (select 1 from public.journals where reversal_of = jid) then
    raise exception 'FAIL failed edit left changes'; end if;
  -- refused: a draft, a document entry
  begin perform public.edit_journal((select id from t_ids where k='draft'), good, 'typo'); raise exception 'FAIL draft via edit_journal';
  exception when raise_exception then if sqlerrm not like '%only posted entries%' then raise; end if; end;
  begin perform public.edit_journal(pg_temp.live('expense', (select id from t_ids where k='e1')), good, 'typo'); raise exception 'FAIL document entry edited';
  exception when raise_exception then if sqlerrm not like '%made from a document%' then raise; end if; end;
  -- the edit
  r := public.edit_journal(jid, good, 'Typed 250 instead of 205');
  nid := (r->>'id')::uuid;
  if r->>'status' <> 'posted' or r->>'replaces' <> old_ref or (r->>'total')::numeric <> 205 then raise exception 'FAIL edit result %', r; end if;
  if (select status from public.journals where id = jid) <> 'reversed' then raise exception 'FAIL old entry not reversed'; end if;
  if (select edited_from from public.journals where id = nid) <> jid then raise exception 'FAIL link to old entry'; end if;
  if (select reversal_reason from public.journals where reversal_of = jid) <> 'Edited: Typed 250 instead of 205' then raise exception 'FAIL reversal reason'; end if;
  if (select ref from public.journals where id = nid) <= old_ref or (select ref from public.journals where reversal_of = jid) <= old_ref then raise exception 'FAIL numbers went back'; end if;
  if (select description || '/' || reference from public.journals where id = nid) <> 'Office supplies (corrected)/ADJ-1' then raise exception 'FAIL header'; end if;
  if (select sum(debit) from public.journal_lines where journal_id = nid) <> 205 then raise exception 'FAIL new lines'; end if;
  -- the reversed one cannot be edited again; the new one can (by the super admin)
  begin perform public.edit_journal(jid, good, 'again'); raise exception 'FAIL reversed edited';
  exception when raise_exception then if sqlerrm not like '%is reversed%' and sqlerrm not like '%only posted%' then raise; end if; end;
  begin perform public.edit_journal((select id from public.journals where reversal_of = jid), good, 'again'); raise exception 'FAIL reversal edited';
  exception when raise_exception then if sqlerrm not like '%is a reversal%' then raise; end if; end;
  insert into t_ids values ('jv2', nid);
end $$;
reset role;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare r jsonb; begin
  r := public.edit_journal((select id from t_ids where k='jv2'), jsonb_build_object('entry_date', current_date, 'description', 'Office supplies (final)', 'lines', jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.acct('5800'), 'debit', 210), jsonb_build_object('account_id', pg_temp.map('cash_cash'), 'credit', 210))), 'Receipt checked');
  if r->>'status' <> 'posted' then raise exception 'FAIL super admin edit'; end if;
end $$;
reset role;
do $$ begin
  if pg_temp.tb() <> 0 then raise exception 'FAIL books unbalanced after edits'; end if;
  -- net effect on 5800 of the three versions is the last one only
  if (select sum(l.debit - l.credit) from public.journal_lines l join public.journals j on j.id = l.journal_id
       where j.description like 'Office supplies%' or j.reversal_of in (select id from public.journals where description like 'Office supplies%')) <> 0 then
    raise exception 'FAIL edit chain does not net'; end if;
  if (select sum(l.debit - l.credit) from public.journal_lines l join public.journals j on j.id = l.journal_id
       where l.account_id = pg_temp.acct('5800') and j.status in ('posted','reversed')
         and (j.reference = 'ADJ-1' or j.description like 'Office supplies%' or j.reversal_of in (select id from public.journals where description like 'Office supplies%'))) <> 210 then
    raise exception 'FAIL 5800 should hold 210'; end if;
  if exists (select 1 from chk where result = 'PROBLEM') then
    raise exception 'FAIL balance check: %', (select string_agg("check" || ' ' || reference || ' ' || detail, '; ') from chk where result = 'PROBLEM');
  end if;
  -- the activity log has the edit (manual entries are logged)
  if not exists (select 1 from public.activity_log where entity = 'journals' and new_data->>'edit_reason' = 'Typed 250 instead of 205' and new_data ? 'edited_from') then raise exception 'FAIL activity log: edit'; end if;
  if not exists (select 1 from public.activity_log where entity = 'journals' and entity_id = (select id::text from t_ids where k='jv') and new_data->>'status' = 'reversed') then raise exception 'FAIL activity log: reversed'; end if;
  if (select edit_reason from public.journals where id = (select id from t_ids where k='jv2')) <> 'Typed 250 instead of 205' then raise exception 'FAIL edit reason kept'; end if;
end $$;
select 'expenses and journal edit ok' as result;
