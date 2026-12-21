-- v3.33: admins got Clear balance (tested in 27). Check the door did not open wider: an admin still cannot re-price an
-- agreement, change its days, or change a closed agreement's price directly, and the flag Clear balance uses is cleared.
-- Run from the supabase/ folder after 27.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare rid uuid := (select id from public.rentals where status = 'returned' order by created_at desc limit 1); r public.rentals; begin
  if rid is null then raise exception 'FAIL setup: no returned agreement'; end if;
  select * into r from public.rentals where id = rid;
  begin perform public.super_reprice_rental(rid, r.days, r.daily_rate, r.extras + 5, r.discount, '{}', 'admin try'); raise exception 'FAIL admin re-prices';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.super_edit_rental(rid, r.start_at, r.end_at, r.returned_at, r.days + 1, r.daily_rate, 'admin try'); raise exception 'FAIL admin edits days';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- even with the Clear balance flag set by hand, without super_edit the closed agreement stays locked
  perform set_config('anamira.admin_clear', rid::text, true);
  begin update public.rentals set extras = extras + 5 where id = rid; raise exception 'FAIL admin updates closed agreement';
  exception when raise_exception or insufficient_privilege then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('anamira.admin_clear', '', true);
  if (select extras from public.rentals where id = rid) <> r.extras then raise exception 'FAIL price changed'; end if;
end $$;
reset role;
select pg_temp.as_user(null);
\echo 28_admin_tools: all passed
