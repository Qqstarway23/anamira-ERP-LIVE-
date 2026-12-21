-- v3.38: a view-only admin reads everything an admin reads and cannot change anything, also through database
-- functions. Run from the supabase/ folder after 30.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
-- 06 re-runs the v3.1 migration, which puts back the old invite function: install this version again first.
\ir ../migrations/20261221000005_view_only.sql

-- 1. an invite with the flag is applied when the email is confirmed
insert into public.team_invites (email, full_name, role, view_only) values ('viewer@x.test', 'Viewer', 'admin', true);
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000b1', 'viewer@x.test', now());
do $$ begin
  if not exists (select 1 from public.profiles where email = 'viewer@x.test' and role = 'admin' and active and view_only)
    then raise exception 'FAIL invite did not make a view-only admin'; end if;
end $$;

-- 2. reads: the same rows an admin sees
select pg_temp.as_user('admin@x.test'); set role authenticated;
create temp table admin_counts as
  select 'rentals' t, count(*) n from public.rentals union all select 'payments', count(*) from public.payments
  union all select 'journals', count(*) from public.journals union all select 'journal_lines', count(*) from public.journal_lines
  union all select 'expenses', count(*) from public.expenses union all select 'bills', count(*) from public.bills
  union all select 'profiles', count(*) from public.profiles union all select 'team_invites', count(*) from public.team_invites
  union all select 'accounts', count(*) from public.accounts union all select 'invoices', count(*) from public.invoices;
reset role;
grant select on admin_counts to authenticated;
select pg_temp.as_user('viewer@x.test'); set role authenticated;
do $$ declare r record; n bigint; begin
  for r in select * from admin_counts loop
    execute format('select count(*) from public.%I', r.t) into n;
    if n <> r.n then raise exception 'FAIL viewer sees % % rows, admin %', n, r.t, r.n; end if;
  end loop;
  perform public.gl_balances(null, null, null);
  perform public.gl_ledger((select id from public.accounts limit 1), null, null);
  perform public.gl_cash_flow('2026-01-01', '2026-12-31');
  perform public.vat_return('2026-01-01', '2026-12-31');
  perform public.vat_check();
end $$;

-- 3. writes: every way in is refused
do $$ declare rid uuid; c uuid; v uuid; n int; begin
  select id into rid from public.rentals where status = 'returned' limit 1;
  select id into c from public.customers limit 1;
  select id into v from public.vehicles limit 1;
  begin insert into public.customers(full_name) values ('Nope'); raise exception 'FAIL viewer added a customer';
    exception when insufficient_privilege then null; end;
  begin update public.rentals set notes = 'x' where id = rid; raise exception 'FAIL viewer changed a rental';
    exception when insufficient_privilege then null; end;
  begin update public.vehicles set notes = 'x' where id = v; raise exception 'FAIL viewer changed a car';
    exception when insufficient_privilege then null; end;
  begin delete from public.payments where true; raise exception 'FAIL viewer deleted payments';
    exception when insufficient_privilege then null; end;
  begin update public.settings set company_name = 'x' where true; raise exception 'FAIL viewer changed settings';
    exception when insufficient_privilege then null; end;
  begin insert into public.team_invites(email) values ('x@x.test'); raise exception 'FAIL viewer invited someone';
    exception when insufficient_privilege then null; end;
  -- cannot switch the flag off
  begin update public.profiles set view_only = false where id = auth.uid(); raise exception 'FAIL viewer switched the flag off';
    exception when insufficient_privilege then null; end;
  -- database functions (SECURITY DEFINER) are refused too
  begin perform public.gl_post_existing(); raise exception 'FAIL viewer posted documents';
    exception when insufficient_privilege then null; end;
  begin perform public.super_clear_balance(rid, 'viewer try'); raise exception 'FAIL viewer cleared a balance';
    exception when insufficient_privilege or raise_exception or undefined_function then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.match_fines(); raise exception 'FAIL viewer matched fines';
    exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if exists (select 1 from public.customers where full_name = 'Nope') then raise exception 'FAIL a row got through'; end if;
  if not (select view_only from public.profiles where email = 'viewer@x.test') then raise exception 'FAIL flag changed'; end if;
end $$;

-- 4. the real admin still writes; a view-only admin never counts as the last admin and is never the super admin
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  update public.settings set company_name = company_name where true;
  update public.profiles set full_name = 'Viewer Person' where email = 'viewer@x.test';
end $$;
reset role;
select pg_temp.as_user(null);
do $$ begin
  begin update public.profiles set is_super_admin = true where email = 'viewer@x.test'; raise exception 'FAIL viewer became super admin';
    exception when check_violation then null; end;
  -- with every other admin view only, the super admin is the last real admin and cannot be demoted
  begin
    update public.profiles set view_only = true where role = 'admin' and not is_super_admin;
    update public.profiles set role = 'manager' where is_super_admin;
    raise exception 'FAIL no real admin left';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm <> 'At least one active admin is required' then raise exception 'FAIL wrong error: %', sqlerrm; end if;
  end;
end $$;
\echo 31_view_only: all passed
