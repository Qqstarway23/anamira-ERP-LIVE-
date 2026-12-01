-- v3.4 number checks: marking a reminder OK is shared through settings.checks_ok, only for admin, manager, accountant.
-- Run after 01..08 (reuses their users).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;

-- 1. an accountant marks a check OK and takes it back
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare v jsonb; begin
  v := public.set_check_ok('dup:payments:a,b:100.00', true);
  if not v ? 'dup:payments:a,b:100.00' then raise exception 'FAIL mark ok'; end if;
  if coalesce(v->'dup:payments:a,b:100.00'->>'by', '') = '' then raise exception 'FAIL who marked'; end if;
  v := public.set_check_ok('vat:rentals:x:5.00:105.00', true);
  v := public.set_check_ok('dup:payments:a,b:100.00', false);
  if v ? 'dup:payments:a,b:100.00' or not v ? 'vat:rentals:x:5.00:105.00' then raise exception 'FAIL undo ok'; end if;
  if not (select checks_ok ? 'vat:rentals:x:5.00:105.00' from public.settings) then raise exception 'FAIL settings readable'; end if;
end $$;
reset role;

-- 2. an agent cannot mark, nor write settings directly
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  begin perform public.set_check_ok('x', true); raise exception 'FAIL agent marked'; exception when others then
    if sqlerrm like 'FAIL%' then raise; end if; end;
  update public.settings set checks_ok = '{}'::jsonb;
  if (select checks_ok = '{}'::jsonb from public.settings) then raise exception 'FAIL agent cleared settings'; end if;
end $$;
reset role;

-- 3. anonymous callers cannot run it
select pg_temp.as_user(null); set role anon;
do $$ begin
  begin perform public.set_check_ok('x', true); raise exception 'FAIL anon'; exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 4. bad keys are refused
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin perform public.set_check_ok('', true); raise exception 'FAIL empty key'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.set_check_ok(repeat('k', 401), true); raise exception 'FAIL long key'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
reset role;
select 'number checks ok' as result;
