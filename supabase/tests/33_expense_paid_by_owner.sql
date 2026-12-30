-- v3.47: an expense paid from an owner's current account (equity). Run from the supabase/ folder after 01..32.
\set ON_ERROR_STOP 1
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000c1','acct33@x.test') on conflict do nothing;
update public.profiles set role='accountant', active=true where email='acct33@x.test';
insert into public.accounts (code, name, type, subtype, parent_id) select c, n, 'equity', 'equity', (select id from public.accounts where code='3000')
  from (values ('3010','Capital Account Okto'), ('3020','Current Account Okto')) v(c, n) on conflict do nothing;
create temp table t33 as select (select md5(coalesce(string_agg(j::text, ',' order by j.id), '')) from public.journals j) as j,
  (select md5(coalesce(string_agg(l::text, ',' order by l.id), '')) from public.journal_lines l) as l,
  (select md5(string_agg(a::text, ',' order by a.id)) from public.accounts a) as a;
\i migrations/20261230000004_expense_paid_by_owner.sql
\i migrations/20261230000004_expense_paid_by_owner.sql
do $$ declare r record; begin
  for r in select id from public.expenses loop perform private.gl_post_expense(r.id); end loop;
  if (select j from t33) <> (select md5(coalesce(string_agg(j::text, ',' order by j.id), '')) from public.journals j)
  or (select l from t33) <> (select md5(coalesce(string_agg(l::text, ',' order by l.id), '')) from public.journal_lines l)
  or (select a from t33) <> (select md5(string_agg(a::text, ',' order by a.id)) from public.accounts a) then raise exception 'FAIL books or accounts changed'; end if;
end $$;
select set_config('request.jwt.claim.role','authenticated',false), set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c1',false) \g /dev/null
set role authenticated;
do $$ declare okto uuid := (select id from public.accounts where code='3020'); fuel uuid := (select id from public.accounts where code='5200');
  bank uuid := (select id from public.accounts where code='1020'); e uuid; n int; cf0 numeric; cf1 numeric; bal numeric;
begin
  select sum(amount) into cf0 from public.gl_cash_flow(current_date - 30, current_date + 1);
  insert into public.expenses (spent_on, description, vat_treatment, entered_amount, method, account_id, cash_account_id)
    values (current_date, 'okto paid', 'none', 250, 'bank', fuel, okto) returning id into e;
  select count(*) into n from public.journals j join public.journal_lines l on l.journal_id=j.id
   where j.source_type='expense' and j.source_id=e::text and j.status='posted' and
     ((l.account_id=fuel and l.debit=250) or (l.account_id=okto and l.credit=250));
  if n <> 2 then raise exception 'FAIL posting: %', n; end if;
  select sum(amount) into cf1 from public.gl_cash_flow(current_date - 30, current_date + 1);
  if cf0 is distinct from cf1 then raise exception 'FAIL cash flow moved'; end if;
  -- moving it to the bank reverses it out of the owner's account
  update public.expenses set cash_account_id = bank where id = e;
  select coalesce(sum(l.credit-l.debit),0) into bal from public.journal_lines l join public.journals j on j.id=l.journal_id
   where l.account_id=okto and j.source_id=e::text;
  if bal <> 0 then raise exception 'FAIL not reversed: %', bal; end if;
  -- still refused: other kinds of account
  for n in 1..3 loop begin
      update public.expenses set cash_account_id = (select id from public.accounts where code = (array['3900','2100','5200'])[n]) where id = e;
      raise exception 'FAIL accepted %', n;
    exception when others then if sqlerrm not like 'The paid-from account must be%' then raise; end if; end;
  end loop;
  -- still refused: a voucher from the owner's account
  begin
    insert into public.vouchers (direction, party_type, party_name, purpose, method, amount, paid_on, cash_account_id, status) values ('payment','other','x','other','bank',10,current_date,okto,'posted');
    raise exception 'FAIL voucher accepted';
  exception when others then if sqlerrm not like '%cash or bank account%' then raise; end if; end;
  if (select type||subtype from public.accounts where id=okto) <> 'equityequity' then raise exception 'FAIL type changed'; end if;
end $$;
reset role;
\echo 33 expense paid by owner: OK
