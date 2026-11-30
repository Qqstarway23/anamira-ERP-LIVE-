-- Anamira ERP v3.1: team members with limited access, set per person by an admin.
--
--   * New role "staff" (shown as "Team member"). A team member can never open Reports, Accounting or Setup,
--     and never reads expenses, supplier bills, vouchers, journals, fixed assets, the activity log or
--     other people's profiles (those tables already admit only admin / manager / accountant).
--   * profiles.access holds the level an admin picked for each area: none, view or edit.
--       area         levels             what "edit" allows
--       alerts       none, view         -
--       rentals      none, view, edit   create / change rental agreements, swap the car on a running rental
--       checkcard    none, view, edit   check-out / check-in, check-card photos, mark damages repaired
--       fleet        none, view         -
--       movements    none, view, edit   staff use and custody movements
--       customers    none, view, edit   add / change customers
--       maintenance  none, view, edit   garage jobs
--       payments     none, view, edit   take payments (and attach their receipts)
--       invoices     none, view         -
--       fines        none, view         -
--     Rentals access includes seeing the payments, invoices and fines of each agreement, because an
--     agreement's balance is made of them.
--   * Every rule is enforced by the database with RESTRICTIVE policies: they are ANDed with the existing
--     policies, so admin, manager, agent and accountant are not affected at all.
--   * An admin can add a person in advance (team_invites): when that person signs up with the same email and
--     confirms it, they get the chosen role and access straight away.
-- Safe to run more than once.

-- ───────────────────────── role + access columns ─────────────────────────
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('admin','manager','agent','accountant','staff'));
alter table public.profiles add column if not exists access jsonb not null default '{}'::jsonb;

-- The areas a team member can be given, and the levels each one allows.
create or replace function private.staff_areas() returns jsonb
language sql immutable set search_path = '' as $$
  select '{"alerts":["none","view"],"rentals":["none","view","edit"],"checkcard":["none","view","edit"],
           "fleet":["none","view"],"movements":["none","view","edit"],"customers":["none","view","edit"],
           "maintenance":["none","view","edit"],"payments":["none","view","edit"],
           "invoices":["none","view"],"fines":["none","view"]}'::jsonb
$$;

create or replace function private.valid_access(a jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(a) = 'object'
     and not exists (select 1 from jsonb_each(a) e
                      where jsonb_typeof(e.value) <> 'string'
                         or not coalesce(private.staff_areas() -> e.key ? (e.value #>> '{}'), false))
$$;

alter table public.profiles drop constraint if exists profiles_access_chk;
alter table public.profiles add constraint profiles_access_chk check (private.valid_access(access));

-- True for every signed-in member who is not a team member. For a team member: true when the level they were
-- given in at least one of the areas is at least `need` (1 = view, 2 = edit).
create or replace function private.staff_ok(need int, variadic areas text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select p.role <> 'staff' or exists (
             select 1 from unnest(areas) a
              where case p.access ->> a when 'edit' then 2 when 'view' then 1 else 0 end >= need)
      from public.profiles p where p.id = auth.uid() and p.active), false)
$$;

-- ───────────────────────── team members get the agent's base rights ─────────────────────────
-- (the restrictive policies further down then narrow them per area)
drop policy if exists customers_insert on public.customers;
drop policy if exists customers_update on public.customers;
create policy customers_insert on public.customers for insert to authenticated with check ((select private.has_role('admin','manager','agent','staff')));
create policy customers_update on public.customers for update to authenticated
  using ((select private.has_role('admin','manager','agent','staff'))) with check ((select private.has_role('admin','manager','agent','staff')));

drop policy if exists rentals_insert on public.rentals;
drop policy if exists rentals_update on public.rentals;
create policy rentals_insert on public.rentals for insert to authenticated with check ((select private.has_role('admin','manager','agent','staff')));
create policy rentals_update on public.rentals for update to authenticated
  using ((select private.has_role('admin','manager','agent','staff'))) with check ((select private.has_role('admin','manager','agent','staff')));

drop policy if exists payments_insert on public.payments;
create policy payments_insert on public.payments for insert to authenticated with check ((select private.has_role('admin','manager','agent','accountant','staff')));

drop policy if exists maintenance_insert on public.maintenance;
drop policy if exists maintenance_update on public.maintenance;
create policy maintenance_insert on public.maintenance for insert to authenticated with check ((select private.has_role('admin','manager','agent','staff')));
create policy maintenance_update on public.maintenance for update to authenticated
  using ((select private.has_role('admin','manager','agent','staff'))) with check ((select private.has_role('admin','manager','agent','staff')));

drop policy if exists movements_insert on public.movements;
drop policy if exists movements_update on public.movements;
create policy movements_insert on public.movements for insert to authenticated with check ((select private.has_role('admin','manager','agent','staff')));
create policy movements_update on public.movements for update to authenticated
  using ((select private.has_role('admin','manager','agent','staff'))) with check ((select private.has_role('admin','manager','agent','staff')));

drop policy if exists damages_insert on public.damages;
drop policy if exists damages_update on public.damages;
create policy damages_insert on public.damages for insert to authenticated with check ((select private.has_role('admin','manager','agent','staff')));
create policy damages_update on public.damages for update to authenticated
  using ((select private.has_role('admin','manager','agent','staff'))) with check ((select private.has_role('admin','manager','agent','staff')));

-- The two database functions an agent may call: let a team member call them too, but only with "edit" on the
-- matching area. The role check is rewritten in place so the rest of each function stays exactly as it is.
do $$
declare
  spec record; def text;
  old_chk constant text := 'private.has_role(''admin'',''manager'',''agent'')';
begin
  for spec in select * from (values
      ('public.replace_vehicle(uuid, uuid, int, text, int, text, text, timestamptz)', 'rentals'),
      ('public.check_out_in(jsonb)', 'checkcard')) as s(fn, area) loop
    def := pg_get_functiondef(spec.fn::regprocedure);
    if position('private.staff_ok(2, ''' || spec.area || ''')' in def) > 0 then
      continue;                                  -- already done by an earlier run
    end if;
    if position(old_chk in def) = 0 then
      raise exception 'Unexpected role check in %: not changed', spec.fn;
    end if;
    execute replace(def, old_chk,
      '(private.has_role(''admin'',''manager'',''agent'',''staff'') and private.staff_ok(2, ''' || spec.area || '''))');
  end loop;
end $$;

-- ───────────────────────── restrictive policies: what a team member may read and change ─────────────────────────
-- staff_ok() is true for every other role, so these only ever narrow a team member's access.
do $$
declare spec record; t text; cond text;
begin
  for spec in select * from (values
      -- table          select (any of)                write (any of)
      ('customers',     '',                            'customers'),
      ('rentals',       '',                            'rentals'),
      ('payments',      'payments,rentals',            'payments'),
      ('invoices',      'invoices,rentals',            ''),
      ('fines',         'fines,rentals',               ''),
      ('maintenance',   'maintenance',                 'maintenance'),
      ('movements',     'movements',                   'movements'),
      ('damages',       '',                            'checkcard'),
      ('allocations',   'payments,rentals',            '')
    ) as s(tbl, rd, wr) loop
    t := spec.tbl;
    execute format('drop policy if exists %1$s_staff_read on public.%1$I', t);
    execute format('drop policy if exists %1$s_staff_insert on public.%1$I', t);
    execute format('drop policy if exists %1$s_staff_update on public.%1$I', t);
    execute format('drop policy if exists %1$s_staff_delete on public.%1$I', t);
    if spec.rd <> '' then
      cond := format('(select private.staff_ok(1, %s))', (select string_agg(quote_literal(x), ',') from unnest(string_to_array(spec.rd, ',')) x));
      execute format('create policy %1$s_staff_read on public.%1$I as restrictive for select to authenticated using (%2$s)', t, cond);
    end if;
    if spec.wr <> '' then
      cond := format('(select private.staff_ok(2, %s))', (select string_agg(quote_literal(x), ',') from unnest(string_to_array(spec.wr, ',')) x));
      execute format('create policy %1$s_staff_insert on public.%1$I as restrictive for insert to authenticated with check (%2$s)', t, cond);
      execute format('create policy %1$s_staff_update on public.%1$I as restrictive for update to authenticated using (%2$s) with check (%2$s)', t, cond);
      execute format('create policy %1$s_staff_delete on public.%1$I as restrictive for delete to authenticated using (%2$s)', t, cond);
    end if;
  end loop;
end $$;

-- Accounting tables every member could read: a team member sees only the cash and bank accounts (the
-- "received into" list of the payment form) and nothing about accounting periods.
drop policy if exists accounts_staff_read on public.accounts;
create policy accounts_staff_read on public.accounts as restrictive for select to authenticated
  using ((select private.my_role()) is distinct from 'staff' or subtype in ('cash','bank'));
drop policy if exists fiscal_periods_staff_read on public.fiscal_periods;
create policy fiscal_periods_staff_read on public.fiscal_periods as restrictive for select to authenticated
  using ((select private.my_role()) is distinct from 'staff');

-- Documents: a team member may only attach receipts to payments, and only with "edit" on payments.
drop policy if exists attachments_staff_insert on public.attachments;
create policy attachments_staff_insert on public.attachments as restrictive for insert to authenticated
  with check ((select private.my_role()) is distinct from 'staff' or (entity = 'payments' and (select private.staff_ok(2, 'payments'))));

do $$
begin
  if to_regclass('storage.objects') is null then
    raise notice 'Supabase Storage not found: skipping the storage rules for team members';
    return;
  end if;
  execute 'drop policy if exists team_staff_uploads on storage.objects';
  execute $p$create policy team_staff_uploads on storage.objects as restrictive for insert to authenticated
             with check ((select private.my_role()) is distinct from 'staff'
                         or (bucket_id = 'inspections' and (select private.staff_ok(2, 'checkcard')))
                         or (bucket_id = 'documents' and (storage.foldername(name))[1] = 'payments' and (select private.staff_ok(2, 'payments'))))$p$;
end $$;

-- ───────────────────────── adding people in advance ─────────────────────────
create table if not exists public.team_invites (
  email         text primary key check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  full_name     text not null default '' check (length(full_name) <= 80),
  role          text not null default 'staff' check (role in ('admin','manager','agent','accountant','staff')),
  access        jsonb not null default '{}'::jsonb check (private.valid_access(access)),
  branch_id     uuid references public.branches(id) on delete set null,
  department_id uuid references public.departments(id) on delete set null,
  created_by    uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  used_at       timestamptz,
  used_by       uuid references public.profiles(id) on delete set null
);

-- Someone who already has an account is changed with Edit in the team list, not invited again.
create or replace function private.team_invites_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.email := lower(btrim(new.email));
  if tg_op = 'INSERT' then
    if exists (select 1 from public.profiles p where lower(p.email) = new.email) then
      raise exception 'This email already has an account. Change their access with Edit in the team list.';
    end if;
    new.created_by := auth.uid(); new.created_at := now(); new.used_at := null; new.used_by := null;
  end if;
  -- Updates: the column grants below let the app change only the name, role, access, branch and department.
  return new;
end $$;
drop trigger if exists team_invites_before on public.team_invites;
create trigger team_invites_before before insert on public.team_invites
  for each row execute function private.team_invites_before();

-- When an invited person's email is confirmed, give them the role and access the admin chose.
-- The email must be confirmed first, so nobody can claim an invite with an address they do not own
-- (keep "Confirm email" switched on in Supabase → Authentication → Sign In / Providers → Email).
create or replace function private.apply_team_invite() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.team_invites;
begin
  if new.email_confirmed_at is null then return new; end if;
  select * into inv from public.team_invites
   where email = lower(btrim(coalesce(new.email, ''))) and used_at is null for update;
  if inv.email is null then return new; end if;
  update public.profiles
     set role = inv.role, access = inv.access, active = true,
         branch_id = coalesce(inv.branch_id, branch_id), department_id = coalesce(inv.department_id, department_id),
         full_name = coalesce(nullif(btrim(inv.full_name), ''), full_name)
   where id = new.id;
  if found then
    update public.team_invites set used_at = now(), used_by = new.id where email = inv.email;
  end if;
  return new;
end $$;
-- Supabase's auth.users always has email_confirmed_at; the guard keeps local test databases working.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'email_confirmed_at') then
    execute 'drop trigger if exists on_auth_user_team_invite on auth.users';
    -- Fires after on_auth_user_created (triggers run in name order), so the profile already exists.
    execute 'create trigger on_auth_user_team_invite after insert or update of email_confirmed_at on auth.users
               for each row execute function private.apply_team_invite()';
  else
    raise notice 'auth.users has no email_confirmed_at: invites are not applied automatically';
  end if;
end $$;

alter table public.team_invites enable row level security;
drop policy if exists team_invites_admin on public.team_invites;
create policy team_invites_admin on public.team_invites for all to authenticated
  using ((select private.has_role('admin'))) with check ((select private.has_role('admin')));
revoke all on public.team_invites from anon, authenticated;
grant select, insert, delete on public.team_invites to authenticated;
grant update (full_name, role, access, branch_id, department_id) on public.team_invites to authenticated;

-- Profiles: the admin may now set the access levels too (the update policy already admits the admin only).
grant update (full_name, role, active, branch_id, department_id, access) on public.profiles to authenticated;

-- A role change away from "staff" keeps the stored levels harmlessly; a change to "staff" with no levels
-- means the person sees only the dashboard until the admin ticks some areas.

revoke all on function private.staff_areas(), private.valid_access(jsonb), private.staff_ok(int, text[]),
  private.team_invites_before(), private.apply_team_invite() from public, anon, authenticated;
grant execute on function private.staff_ok(int, text[]), private.valid_access(jsonb), private.staff_areas() to authenticated;
grant execute on function private.my_role(), private.has_role(text[]), private.is_member() to authenticated;
