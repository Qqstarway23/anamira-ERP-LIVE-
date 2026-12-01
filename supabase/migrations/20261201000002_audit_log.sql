-- Anamira ERP v3.4: a complete, tamper-proof activity log that only the super admin can read.
--
--   * Super admin: profiles.is_super_admin. It can only be given or taken away here, in the Supabase SQL Editor
--     (the app has no right to write that column). A super admin is always an active admin, cannot be
--     deleted, deactivated or demoted from the app, and is the only person who can open the activity log.
--     If there is no super admin yet, the oldest active admin becomes one (see the end of this file).
--   * Every table that people add to, change or delete from is logged: who (name, email, role), when, what,
--     and the old and new values of every field that changed (whole record for an add or a delete).
--     New this version: company settings, team invites and the lines of manual journal entries.
--     Changes made by the database itself (nightly jobs, SQL Editor) are logged as "system".
--   * The log is append-only: nobody (not even an admin, and not the owner without first dropping the
--     guard) can change, delete or truncate a log row.
-- Safe to run more than once.

-- ───────────────────────── super admin ─────────────────────────
alter table public.profiles add column if not exists is_super_admin boolean not null default false;
alter table public.profiles drop constraint if exists profiles_super_admin_chk;
alter table public.profiles add constraint profiles_super_admin_chk check (not is_super_admin or (role = 'admin' and active));

create or replace function private.is_super_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_super_admin and p.active and p.role = 'admin'
                     from public.profiles p where p.id = auth.uid()), false)
$$;

-- From the app (a signed-in user), the super admin flag never changes and the super admin's account cannot
-- be deleted, deactivated or given another role. The SQL Editor (no signed-in user) can do all of that.
create or replace function private.guard_super_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.is_super_admin then raise exception 'The super admin cannot be deleted.'; end if;
    return old;
  end if;
  if new.is_super_admin is distinct from old.is_super_admin then
    raise exception 'The super admin can only be changed in the Supabase SQL Editor.';
  end if;
  if old.is_super_admin and (new.role <> 'admin' or not new.active) then
    raise exception 'The super admin must stay an active admin.';
  end if;
  return new;
end $$;
drop trigger if exists profiles_super_guard on public.profiles;
create trigger profiles_super_guard before update or delete on public.profiles
  for each row execute function private.guard_super_admin();

-- ───────────────────────── log table: more detail ─────────────────────────
alter table public.activity_log add column if not exists actor_email text not null default '';
alter table public.activity_log add column if not exists actor_role  text not null default '';
alter table public.activity_log add column if not exists old_data    jsonb;
alter table public.activity_log add column if not exists new_data    jsonb;
create index if not exists activity_log_entity_idx on public.activity_log (entity, entity_id, at desc);
create index if not exists activity_log_actor_idx on public.activity_log (actor, at desc);

-- What is kept of a record: everything except the touch timestamp; signatures (large images) become a marker.
create or replace function private.log_strip(r jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select (r - 'updated_at')
    || case when r ? 'customer_signature' then jsonb_build_object('customer_signature', case when coalesce(r->>'customer_signature', '') = '' then null else '[signature]' end) else '{}'::jsonb end
    || case when r ? 'staff_signature' then jsonb_build_object('staff_signature', case when coalesce(r->>'staff_signature', '') = '' then null else '[signature]' end) else '{}'::jsonb end
$$;

-- Writes one log row. op: INSERT / UPDATE / DELETE; o / n: the old / new record.
create or replace function private.write_log(op text, tbl text, o jsonb, n jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare rec jsonb; label text; diff text[] := '{}'; k text; od jsonb; nd jsonb; me record;
begin
  rec := coalesce(n, o);
  label := coalesce(rec->>'ref', rec->>'code' || ' ' || coalesce(rec->>'full_name', rec->>'name', ''), rec->>'full_name', rec->>'name',
                    nullif(trim(coalesce(rec->>'plate_code','') || ' ' || coalesce(rec->>'plate_number','')), ''),
                    rec->>'value', rec->>'description', rec->>'label', rec->>'file_name', rec->>'month', rec->>'company_name',
                    rec->>'email', rec->>'memo', '');
  if op = 'UPDATE' then
    o := private.log_strip(o); n := private.log_strip(n);
    od := '{}'; nd := '{}';
    for k in select jsonb_object_keys(n) loop
      if (o->k) is distinct from (n->k) then
        od := od || jsonb_build_object(k, o->k);
        nd := nd || jsonb_build_object(k, n->k);
        if k not in ('customer_signature','staff_signature','photos') then
          diff := diff || format('%s: %s → %s', k, coalesce(left(o->>k, 40), '—'), coalesce(left(n->>k, 40), '—'));
        end if;
      end if;
    end loop;
    if od = '{}'::jsonb then return; end if;          -- nothing but the timestamp changed
    if (o->>'status') is distinct from (n->>'status') and n ? 'status' then
      label := label || ' → ' || (n->>'status');
    end if;
  elsif op = 'INSERT' then
    nd := private.log_strip(n);
  else
    od := private.log_strip(o);
  end if;
  select p.full_name, p.email, p.role into me from public.profiles p where p.id = auth.uid();
  insert into public.activity_log (actor, actor_name, actor_email, actor_role, entity, entity_id, action, summary, changes, old_data, new_data)
  values (auth.uid(),
          case when auth.uid() is null then 'system' else coalesce(nullif(me.full_name, ''), me.email, 'unknown user') end,
          coalesce(me.email, ''), coalesce(me.role, ''),
          tbl, coalesce(rec->>'id', rec->>'key', rec->>'code', rec->>'month', rec->>'email', ''), lower(op), left(label, 200),
          left(array_to_string(diff, '; '), 1500), od, nd);
end $$;

create or replace function private.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.write_log(tg_op, tg_table_name,
                            case when tg_op <> 'INSERT' then to_jsonb(old) end,
                            case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;

-- Lines of manual journal entries (lines made from documents are covered by their document's log).
create or replace function private.log_journal_line() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.journal_lines;
begin
  r := case when tg_op = 'DELETE' then old else new end;
  if exists (select 1 from public.journals j where j.id = r.journal_id and j.source_type = 'manual') then
    perform private.write_log(tg_op, tg_table_name,
                              case when tg_op <> 'INSERT' then to_jsonb(old) end,
                              case when tg_op <> 'DELETE' then to_jsonb(new) end);
  end if;
  return null;
end $$;
drop trigger if exists journal_lines_log on public.journal_lines;
create trigger journal_lines_log after insert or update or delete on public.journal_lines
  for each row execute function private.log_journal_line();

-- Every other table people write to gets the standard log trigger (tables already logged keep theirs).
-- Not logged: the log itself, journal entries made from documents (their document is logged), and
-- rental_events (the database's own history of each agreement).
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r','p')
              and c.relname not in ('activity_log','journals','journal_lines','rental_events')
              and not exists (select 1 from pg_trigger g join pg_proc f on f.oid = g.tgfoid
                               where g.tgrelid = c.oid and f.proname in ('log_change','log_journal_line'))
  loop
    execute format('create trigger %1$s_log after insert or update or delete on public.%1$I for each row execute function private.log_change()', t);
    raise notice 'Activity log now covers %', t;
  end loop;
end $$;

-- ───────────────────────── who may read it: the super admin only ─────────────────────────
drop policy if exists activity_read on public.activity_log;
create policy activity_read on public.activity_log for select to authenticated using ((select private.is_super_admin()));
revoke all on public.activity_log from anon, authenticated;
grant select on public.activity_log to authenticated;

-- ───────────────────────── append-only ─────────────────────────
create or replace function private.activity_log_locked() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The activity log cannot be changed or deleted.';
end $$;
drop trigger if exists activity_log_locked on public.activity_log;
create trigger activity_log_locked before update or delete on public.activity_log
  for each row execute function private.activity_log_locked();
drop trigger if exists activity_log_no_truncate on public.activity_log;
create trigger activity_log_no_truncate before truncate on public.activity_log
  for each statement execute function private.activity_log_locked();

revoke all on function private.is_super_admin(), private.guard_super_admin(), private.log_strip(jsonb),
  private.write_log(text, text, jsonb, jsonb), private.log_change(), private.log_journal_line(),
  private.activity_log_locked() from public, anon, authenticated;
grant execute on function private.is_super_admin() to authenticated;

-- ───────────────────────── appoint the super admin ─────────────────────────
-- To choose a specific person instead, run (with their email) in the SQL Editor:
--   update public.profiles set is_super_admin = (lower(email) = lower('someone@example.com'));
-- They must be an active admin.
do $$
declare sa record;
begin
  if exists (select 1 from public.profiles where is_super_admin) then
    select full_name, email into sa from public.profiles where is_super_admin order by created_at limit 1;
    raise notice 'Super admin already set: % (%)', sa.full_name, sa.email;
    return;
  end if;
  select id, full_name, email into sa from public.profiles where role = 'admin' and active order by created_at, email limit 1;
  if sa.id is null then
    raise notice 'No active admin yet: nobody was made super admin. Run this file again once an admin exists.';
    return;
  end if;
  update public.profiles set is_super_admin = true where id = sa.id;
  raise notice 'Super admin is now: % (%)', sa.full_name, sa.email;
end $$;
