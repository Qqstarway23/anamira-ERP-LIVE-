-- v3.18: user-defined main accounts and sub-accounts. Run from the supabase/ folder after 01..18.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create or replace function pg_temp.acct(c text) returns uuid language sql as $$ select id from public.accounts where code = c $$;
create or replace function pg_temp.books() returns text language sql as $$
  select md5(coalesce((select string_agg(concat_ws('|', j.id, j.ref, j.entry_date, j.status, j.total), ',' order by j.ref) from public.journals j), '')
          || coalesce((select string_agg(concat_ws('|', l.id, l.account_id, l.debit, l.credit), ',' order by l.id) from public.journal_lines l), '')
          || coalesce((select string_agg(concat_ws('|', a.id, a.code, a.type, a.subtype, a.parent_id, a.postable, a.active), ',' order by a.code) from public.accounts a), '')) $$;
grant execute on function pg_temp.acct(text), pg_temp.books() to authenticated;

-- 0. the migration again changes no account and no entry; only the five starter headings become classification headings
create temp table t_before as select pg_temp.books() as fp;
\i migrations/20261215000002_account_hierarchy.sql
do $$ begin
  if pg_temp.books() <> (select fp from t_before) then raise exception 'FAIL accounts or books changed'; end if;
  if (select string_agg(code, ',' order by code) from public.accounts where is_category) <> '1000,2000,3000,4000,5000' then
    raise exception 'FAIL category headings %', (select string_agg(code, ',' order by code) from public.accounts where is_category); end if;
end $$;

select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare m uuid; s1 uuid; s2 uuid; s3 uuid; cash uuid := pg_temp.acct('1010'); r jsonb; b record; begin
  -- 1. any account as a main account: top level, no category above it; it takes the classification picked for it
  insert into public.accounts (code, name, type, subtype, postable) values ('1400', 'Prepaid expenses (main)', 'asset', 'current_asset', false) returning id into m;
  -- 2. sub-accounts take the classification of their main account, whatever the form sent
  insert into public.accounts (code, name, type, subtype, parent_id) values ('1401', 'Prepaid rent', 'expense', 'expense', m) returning id into s1;
  if (select type || '/' || subtype from public.accounts where id = s1) <> 'asset/current_asset' then
    raise exception 'FAIL sub-account classification %', (select type || '/' || subtype from public.accounts where id = s1); end if;
  insert into public.accounts (code, name, type, subtype, parent_id) values ('1402', 'Prepaid insurance', 'asset', 'current_asset', m) returning id into s2;
  -- 3. more levels: a sub-account under a sub-account
  insert into public.accounts (code, name, type, subtype, parent_id) values ('1402.1', 'Prepaid insurance · cars', 'asset', 'other', s2) returning id into s3;
  if (select type from public.accounts where id = s3) <> 'asset' then raise exception 'FAIL level 3'; end if;
  -- 4. an existing posting account (with or without entries) can be a main account too
  insert into public.accounts (code, name, type, subtype, parent_id) values ('2151', 'Accrued salaries', 'liability', 'current_liability', pg_temp.acct('2150'));
  if (select parent_id from public.accounts where code = '2151') <> pg_temp.acct('2150') then raise exception 'FAIL sub under posting account'; end if;
  -- 5. post to sub-accounts; the main account's balance is the sum of the sub-accounts
  r := public.save_journal(jsonb_build_object('entry_date', current_date, 'description', 'Prepayments', 'action', 'post',
         'lines', jsonb_build_array(jsonb_build_object('account_id', s1, 'debit', 1200), jsonb_build_object('account_id', s3, 'debit', 800),
                                    jsonb_build_object('account_id', cash, 'credit', 2000))));
  if r->>'status' <> 'posted' then raise exception 'FAIL not posted %', r; end if;
  -- a main account that is a heading cannot be posted to
  begin perform public.save_journal(jsonb_build_object('entry_date', current_date, 'action', 'post',
         'lines', jsonb_build_array(jsonb_build_object('account_id', m, 'debit', 1), jsonb_build_object('account_id', cash, 'credit', 1))));
    raise exception 'FAIL posted to a heading'; exception when raise_exception then if sqlerrm not like '%heading%' then raise; end if; end;
  select sum(g.closing) filter (where g.account_id in (s1, s2, s3)) as subs, sum(g.debit) filter (where g.account_id = m) as own into b
    from public.gl_balances(null, null, null) g;
  if b.subs <> 2000 or b.own <> 0 then raise exception 'FAIL balances %', b; end if;
  -- 6. a sub-account cannot be its own main account (loop), nor under its own sub-account
  begin update public.accounts set parent_id = s3 where id = m; raise exception 'FAIL loop'; exception when raise_exception then if sqlerrm not like '%own main account%' then raise; end if; end;
  -- 8. the classification of a main account with entries under it cannot change
  begin update public.accounts set type = 'expense', subtype = 'expense' where id = m; raise exception 'FAIL classification changed under entries';
    exception when raise_exception then if sqlerrm not like '%already has entries%' then raise; end if; end;
  if (select type from public.accounts where id = s1) <> 'asset' then raise exception 'FAIL half-changed'; end if;
  -- 9. a classification heading must stay top level and not postable
  begin update public.accounts set postable = true where code = '1000'; raise exception 'FAIL category postable';
    exception when raise_exception then if sqlerrm not like '%classification heading%' then raise; end if; end;
end $$;

-- 10. a new main account without entries: changing its classification carries down to every level
do $$ declare m uuid; s uuid; s2 uuid; begin
  insert into public.accounts (code, name, type, subtype, postable) values ('2600', 'Advance collections', 'liability', 'current_liability', false) returning id into m;
  insert into public.accounts (code, name, type, subtype, parent_id) values ('2601', 'Advance collections · corporate', 'liability', 'current_liability', m) returning id into s;
  insert into public.accounts (code, name, type, subtype, parent_id) values ('2601.1', 'Corporate · Emaar', 'liability', 'current_liability', s) returning id into s2;
  update public.accounts set type = 'asset', subtype = 'current_asset' where id = m;
  if (select string_agg(type || '/' || subtype, ',' order by code) from public.accounts where id in (s, s2)) <> 'asset/other,asset/other' then
    raise exception 'FAIL carried down %', (select string_agg(type || '/' || subtype, ',' order by code) from public.accounts where id in (s, s2)); end if;
  -- moving a sub-account under another main account takes the new classification
  update public.accounts set parent_id = pg_temp.acct('5000') where id = s2;
  if (select type || '/' || subtype from public.accounts where id = s2) <> 'expense/other' then raise exception 'FAIL move %', (select type || '/' || subtype from public.accounts where id = s2); end if;
  -- an inactive main account takes no new sub-accounts
  update public.accounts set active = false where id = m;
  begin insert into public.accounts (code, name, type, parent_id) values ('2602', 'X', 'asset', m); raise exception 'FAIL under inactive';
    exception when raise_exception then if sqlerrm not like '%inactive%' then raise; end if; end;
end $$;
reset role;

-- 7. a main account with sub-accounts cannot be deleted (the admin is the one who can delete accounts)
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin delete from public.accounts where code = '1400'; raise exception 'FAIL deleted a main account'; exception when foreign_key_violation then null; end;
  delete from public.accounts where code = '2602';
end $$;
reset role;

-- 11. the agent role still cannot make accounts
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin insert into public.accounts (code, name, type, parent_id) values ('9998', 'Hack', 'asset', pg_temp.acct('1000')); raise exception 'FAIL agent account';
    exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'v3.18 account hierarchy tests passed' as ok;
