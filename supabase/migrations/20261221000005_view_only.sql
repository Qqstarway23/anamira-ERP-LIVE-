-- Anamira ERP v3.38: view-only admins ("spectators").
--
--   * profiles.view_only (and team_invites.view_only): a person with role "admin" and this flag sees everything an
--     admin sees, but cannot add, change, delete, approve, post, import or upload anything.
--   * Enforced by the database, not only by the screen: every table in the public schema gets a statement-level
--     trigger that refuses any insert, update or delete made while a view-only person is signed in. Triggers run
--     inside SECURITY DEFINER functions too, so every button that calls a database function (return & settle,
--     clear balance, post journal, delete invoice, ...) is refused for them as well. File uploads to Storage are
--     refused by restrictive policies.
--   * A view-only admin can never be the super admin, and never counts as "the last active admin".
--   * Nobody can switch their own flag off: the change itself is a write, which the trigger refuses.
-- Safe to run more than once. Changes no existing row.

-- ───────────────────────── the flag ─────────────────────────
alter table public.profiles add column if not exists view_only boolean not null default false;
alter table public.team_invites add column if not exists view_only boolean not null default false;

alter table public.profiles drop constraint if exists profiles_view_only_chk;
alter table public.profiles add constraint profiles_view_only_chk check (not (view_only and is_super_admin));

-- True while the signed-in person is an active member marked view only. False for scheduled jobs, the SQL Editor
-- and Supabase's own services (no signed-in user).
create or replace function private.is_view_only() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.view_only and p.active from public.profiles p where p.id = auth.uid()), false)
$$;

-- ───────────────────────── the block ─────────────────────────
create or replace function private.refuse_view_only() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_view_only() then
    raise exception 'View only: your account can look at everything but cannot add, change or delete anything.'
      using errcode = '42501';
  end if;
  return null;
end $$;

-- Every table in public, now and when this file is run again after new tables are added.
create or replace function private.install_view_only_guards() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  perform set_config('client_min_messages', 'warning', true);
  for r in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition loop
    execute format('drop trigger if exists zz_view_only_guard on public.%I', r.relname);
    execute format('create trigger zz_view_only_guard before insert or update or delete on public.%I
                      for each statement execute function private.refuse_view_only()', r.relname);
    n := n + 1;
  end loop;
  return n;
end $$;
select private.install_view_only_guards();

-- Storage: no uploads, changes or removals of files (check-card photos, supporting documents).
do $$
begin
  if to_regclass('storage.objects') is null then
    raise notice 'Supabase Storage not found: skipping the storage rules for view-only people';
    return;
  end if;
  execute 'drop policy if exists view_only_no_insert on storage.objects';
  execute 'drop policy if exists view_only_no_update on storage.objects';
  execute 'drop policy if exists view_only_no_delete on storage.objects';
  execute 'create policy view_only_no_insert on storage.objects as restrictive for insert to authenticated with check (not (select private.is_view_only()))';
  execute 'create policy view_only_no_update on storage.objects as restrictive for update to authenticated using (not (select private.is_view_only()))';
  execute 'create policy view_only_no_delete on storage.objects as restrictive for delete to authenticated using (not (select private.is_view_only()))';
end $$;

-- ───────────────────────── the last admin must be a real one ─────────────────────────
create or replace function private.guard_profiles() returns trigger
language plpgsql security definer set search_path = '' as $$
declare losing_admin boolean;
begin
  if tg_op = 'DELETE' then
    losing_admin := old.role = 'admin' and old.active and not old.view_only;
  else
    if new.id <> old.id or new.email <> old.email then
      raise exception 'Profile id and email cannot be changed';
    end if;
    losing_admin := old.role = 'admin' and old.active and not old.view_only
                    and (new.role <> 'admin' or not new.active or new.view_only);
  end if;
  if losing_admin and not exists (select 1 from public.profiles p
                                   where p.role = 'admin' and p.active and not p.view_only and p.id <> old.id) then
    raise exception 'At least one active admin is required';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- ───────────────────────── invites carry the flag ─────────────────────────
create or replace function private.apply_team_invite() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.team_invites;
begin
  if new.email_confirmed_at is null then return new; end if;
  select * into inv from public.team_invites
   where email = lower(btrim(coalesce(new.email, ''))) and used_at is null for update;
  if inv.email is null then return new; end if;
  update public.profiles
     set role = inv.role, access = inv.access, active = true, view_only = inv.view_only,
         branch_id = coalesce(inv.branch_id, branch_id), department_id = coalesce(inv.department_id, department_id),
         full_name = coalesce(nullif(btrim(inv.full_name), ''), full_name)
   where id = new.id;
  if found then
    update public.team_invites set used_at = now(), used_by = new.id where email = inv.email;
  end if;
  return new;
end $$;

-- The admin may set the flag on the Team page (the update policies already admit the admin only).
grant update (full_name, role, active, branch_id, department_id, access, view_only) on public.profiles to authenticated;
grant update (full_name, role, access, branch_id, department_id, view_only) on public.team_invites to authenticated;

revoke all on function private.is_view_only(), private.refuse_view_only(), private.install_view_only_guards() from public, anon, authenticated;
grant execute on function private.is_view_only() to authenticated;
