-- v3.4: activity log for the super admin only, append-only, with old and new values. Run after 07_vat_inclusive.sql.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a2','admin2@x.test') on conflict do nothing;
update public.profiles set role='admin', active=true, full_name='Second Admin' where email='admin2@x.test';
update public.profiles set role='manager', active=true where email='manager@x.test';

-- 1. only the super admin reads the log; a plain admin, a manager, an accountant and an agent read nothing
do $$ begin
  if (select count(*) from public.profiles where is_super_admin) <> 1 then raise exception 'FAIL one super admin'; end if;
  begin update public.profiles set is_super_admin = true where email = 'acct@x.test'; raise exception 'FAIL non-admin super admin';
  exception when check_violation then null; end;
end $$;
do $$ declare e text; begin
  foreach e in array array['admin2@x.test','manager@x.test','acct@x.test','agent@x.test','staff@x.test'] loop
    perform pg_temp.as_user(e); set local role authenticated;
    if exists (select 1 from public.activity_log) then raise exception 'FAIL % reads the activity log', e; end if;
    reset role;
  end loop;
end $$;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  if (select count(*) from public.activity_log) < 50 then raise exception 'FAIL super admin reads the log'; end if;
end $$;
reset role;

-- 2. a plain admin cannot make themselves super admin, nor demote, deactivate or delete the super admin
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ begin
  begin update public.profiles set is_super_admin = true where email = 'admin2@x.test'; raise exception 'FAIL admin sets flag';
  exception when insufficient_privilege then null; end;
  begin update public.profiles set role = 'agent' where email = 'admin@x.test'; raise exception 'FAIL super admin demoted';
  exception when raise_exception then if sqlerrm not like '%super admin must stay%' then raise; end if; end;
  begin update public.profiles set active = false where email = 'admin@x.test'; raise exception 'FAIL super admin deactivated';
  exception when raise_exception then null; end;
  begin delete from public.profiles where email = 'admin@x.test'; raise exception 'FAIL super admin deleted';
  exception when raise_exception then if sqlerrm not like '%cannot be deleted%' then raise; end if; end;
  update public.profiles set full_name = 'Owner' where email = 'admin@x.test';     -- the name may still be edited
end $$;
reset role;
-- the super admin cannot hand the flag over from the app either
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin update public.profiles set is_super_admin = false where email = 'admin@x.test'; raise exception 'FAIL super admin drops flag';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 3. nobody can change, delete or empty the log: not users, not even the database owner
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin update public.activity_log set summary = 'x'; raise exception 'FAIL user edits log'; exception when insufficient_privilege then null; end;
  begin delete from public.activity_log; raise exception 'FAIL user deletes log'; exception when insufficient_privilege then null; end;
  begin insert into public.activity_log (entity, entity_id, action) values ('x','1','insert'); raise exception 'FAIL user writes log';
  exception when insufficient_privilege then null; end;
  begin truncate public.activity_log; raise exception 'FAIL user truncates log'; exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  begin update public.activity_log set summary = 'x' where id = (select min(id) from public.activity_log); raise exception 'FAIL owner edits log';
  exception when raise_exception then if sqlerrm not like '%cannot be changed%' then raise; end if; end;
  begin delete from public.activity_log where id = (select min(id) from public.activity_log); raise exception 'FAIL owner deletes log';
  exception when raise_exception then null; end;
  begin truncate public.activity_log; raise exception 'FAIL owner truncates log'; exception when raise_exception then null; end;
end $$;

-- 4. who, when and the old / new values
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare cid uuid; begin
  insert into public.customers(full_name, phone) values ('Audit Person', '050 111') returning id into cid;
  update public.customers set phone = '050 222' where id = cid;
  update public.customers set phone = '050 222' where id = cid;              -- no real change: not logged
end $$;
reset role;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare r record; c uuid; begin
  select id into c from public.customers where full_name = 'Audit Person';
  select * into r from public.activity_log where entity = 'customers' and entity_id = c::text and action = 'insert';
  if r.actor_email <> 'agent@x.test' or r.actor_role <> 'agent' or r.new_data->>'phone' <> '050 111' or r.old_data is not null then
    raise exception 'FAIL insert row %', row_to_json(r); end if;
  if (select count(*) from public.activity_log where entity = 'customers' and entity_id = c::text and action = 'update') <> 1 then
    raise exception 'FAIL update logged once'; end if;
  select * into r from public.activity_log where entity = 'customers' and entity_id = c::text and action = 'update';
  if r.old_data <> '{"phone":"050 111"}'::jsonb or r.new_data <> '{"phone":"050 222"}'::jsonb then
    raise exception 'FAIL update values % %', r.old_data, r.new_data; end if;
  delete from public.customers where id = c;
  select * into r from public.activity_log where entity = 'customers' and entity_id = c::text and action = 'delete';
  if r.old_data->>'full_name' <> 'Audit Person' or r.new_data is not null or r.actor_email <> 'admin@x.test' then raise exception 'FAIL delete row'; end if;
  -- settings and invites are now logged too
  update public.settings set vat_rate = 7;
  update public.settings set vat_rate = 5;
  if not exists (select 1 from public.activity_log where entity = 'settings' and (old_data->>'vat_rate')::numeric = 5 and (new_data->>'vat_rate')::numeric = 7) then
    raise exception 'FAIL settings logged'; end if;
  insert into public.team_invites (email, role) values ('audit.invite@x.test', 'agent');
  if not exists (select 1 from public.activity_log where entity = 'team_invites' and entity_id = 'audit.invite@x.test' and action = 'insert') then
    raise exception 'FAIL invite logged'; end if;
  -- lines of manual journal entries (05_accounting.sql made some); check card signatures are not copied into the log
  if not exists (select 1 from public.activity_log where entity = 'journal_lines') then raise exception 'FAIL manual journal lines logged'; end if;
  if exists (select 1 from public.activity_log where length(coalesce(new_data->>'customer_signature', '')) > 20
                                                  or length(coalesce(old_data->>'customer_signature', '')) > 20) then
    raise exception 'FAIL signature stored in log'; end if;
  -- the super admin's own actions are logged as well
  if not exists (select 1 from public.activity_log where entity = 'profiles' and actor_email = 'admin2@x.test' and new_data->>'full_name' = 'Owner') then
    raise exception 'FAIL profile rename logged'; end if;
end $$;
reset role;

-- 5. changes from the database itself are logged as "system"; appointing a super admin when there is none
select pg_temp.as_user(null);   -- no signed-in user, like the SQL Editor or a nightly job
do $$ begin
  update public.vehicles set notes = 'checked by system' where id = 'a0000000-0000-4000-8000-000000000002';
  if not exists (select 1 from public.activity_log where entity = 'vehicles' and actor is null and actor_name = 'system'
                   and new_data->>'notes' = 'checked by system') then raise exception 'FAIL system change'; end if;
  update public.profiles set is_super_admin = false;
end $$;
\ir ../migrations/20261201000002_audit_log.sql
do $$ begin
  -- the oldest active admin is appointed (admin@x.test was created first)
  if (select string_agg(email, ',') from public.profiles where is_super_admin) <> 'admin@x.test' then raise exception 'FAIL auto appoint'; end if;
end $$;
select 'AUDIT LOG TESTS PASSED' as result;
