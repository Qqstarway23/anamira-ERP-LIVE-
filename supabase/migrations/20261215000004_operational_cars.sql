-- Anamira ERP v3.21: operational cars on expenses.
--
-- Operational cars are the company's own cars that are NOT rented out (so far a Hyundai Kona and a KIA K8).
-- They are kept in their own list, public.operational_cars, and never in public.vehicles, so:
--   * the fleet, availability, the New rental car list, the dashboards and the rental reports do not see them;
--   * an expense for one posts exactly like an expense with no car: same accounts, same amounts, no car cost
--     centre on the ledger lines. Only the entry's description also names the car.
--
-- Nothing already in the books changes:
--   * No existing row is updated. expenses.operational_car_id is added empty (adding a column fires no trigger, so
--     no entry is re-posted). private.gl_post_expense builds the same lines and the same description for every
--     expense without an operational car, so their entries compare equal and are never re-posted.
--   * Journal numbers (JV-…) keep counting from where they are.
--
-- Who: admin, manager and accountant see the list and can pick a car on an expense (the same people who see expenses).
-- Only an admin (the super admin is always an admin) adds, changes or deletes an operational car. A car used by an
-- expense cannot be deleted; untick Active to hide it from the pickers.
-- An expense has either a rental car or an operational car, never both. Picking one clears the car typed by hand.
-- Safe to run more than once.

-- ───────────────────────── 1. the list ─────────────────────────
create table if not exists public.operational_cars (
  id          uuid primary key default gen_random_uuid(),
  make        text not null check (length(trim(make)) between 1 and 40),
  model       text not null check (length(trim(model)) between 1 and 40),
  year        int check (year between 1980 and 2100),
  plate       text not null default '' check (length(plate) <= 30),
  color       text not null default '' check (length(color) <= 30),
  notes       text not null default '' check (length(notes) <= 300),
  active      boolean not null default true,
  created_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists operational_cars_uq
  on public.operational_cars (lower(make), lower(model), coalesce(year, 0), lower(plate));

create or replace function private.operational_cars_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.make := trim(new.make); new.model := trim(new.model);
  new.plate := upper(trim(coalesce(new.plate, ''))); new.color := trim(coalesce(new.color, '')); new.notes := trim(coalesce(new.notes, ''));
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end $$;
drop trigger if exists operational_cars_before on public.operational_cars;
create trigger operational_cars_before before insert or update on public.operational_cars
  for each row execute function private.operational_cars_before();

alter table public.operational_cars enable row level security;
drop policy if exists operational_cars_read on public.operational_cars;
drop policy if exists operational_cars_insert on public.operational_cars;
drop policy if exists operational_cars_update on public.operational_cars;
drop policy if exists operational_cars_delete on public.operational_cars;
create policy operational_cars_read   on public.operational_cars for select to authenticated
  using ((select private.has_role('admin','manager','accountant')));
create policy operational_cars_insert on public.operational_cars for insert to authenticated
  with check ((select private.has_role('admin')));
create policy operational_cars_update on public.operational_cars for update to authenticated
  using ((select private.has_role('admin'))) with check ((select private.has_role('admin')));
create policy operational_cars_delete on public.operational_cars for delete to authenticated
  using ((select private.has_role('admin')));
revoke all on public.operational_cars from anon;
grant select, insert, update, delete on public.operational_cars to authenticated;

-- the two operational cars the company has today (the admin can add the plate, year and colour later)
insert into public.operational_cars (make, model)
select v.make, v.model from (values ('Hyundai', 'Kona'), ('KIA', 'K8')) v(make, model)
 where not exists (select 1 from public.operational_cars o where lower(o.make) = lower(v.make) and lower(o.model) = lower(v.model));

-- the activity log (v3.4) covers the new table like every other one
do $$ begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'log_change')
     and not exists (select 1 from pg_trigger where tgname = 'operational_cars_log' and tgrelid = 'public.operational_cars'::regclass) then
    create trigger operational_cars_log after insert or update or delete on public.operational_cars
      for each row execute function private.log_change();
  end if;
end $$;

-- ───────────────────────── 2. expenses ─────────────────────────
alter table public.expenses
  add column if not exists operational_car_id uuid references public.operational_cars(id) on delete restrict;
create index if not exists expenses_operational_car_idx on public.expenses (operational_car_id) where operational_car_id is not null;

-- Runs before expenses_supplier_chk (triggers of one kind fire in name order).
create or replace function private.expenses_opcar() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.operational_car_id is not null then
    if new.vehicle_id is not null then
      raise exception 'Pick either a rental car or an operational car for this expense, not both.';
    end if;
    new.car_text := '';
  end if;
  return new;
end $$;
drop trigger if exists expenses_opcar on public.expenses;
create trigger expenses_opcar before insert or update on public.expenses for each row execute function private.expenses_opcar();

create or replace function private.operational_car_label(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select concat_ws(' ', o.make, o.model, o.year::text) || case when o.plate <> '' then ' · ' || o.plate else '' end
    from public.operational_cars o where o.id = p_id
$$;

-- Same posting as v3.16. The description also names the operational car (none on every expense saved before,
-- so concat_ws gives the same text and their entries are not re-posted).
create or replace function private.gl_post_expense(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.expenses; ln jsonb := '[]'; br uuid; s text; oc text;
begin
  select * into e from public.expenses where id = p_id;
  if e.id is not null and e.amount + e.vat > 0 then
    br := (select branch_id from public.vehicles where id = e.vehicle_id);
    s := (select name from public.suppliers where id = e.supplier_id);
    ln := jsonb_build_array(
      private.jl(coalesce(e.account_id, private.gl_acct('exp_' || e.category)), e.amount, 0, left(coalesce(nullif(e.description, ''), e.category), 200), br, e.vehicle_id,
                 null, e.supplier_id),
      private.jl(private.gl_acct('vat_input'), e.vat, 0, 'VAT', br, e.vehicle_id, null, e.supplier_id, null, null, e.amount),
      private.jl(private.gl_cash_acct(e.cash_account_id, e.method), 0, e.amount + e.vat, e.method, br, e.vehicle_id));
  end if;
  if e.operational_car_id is not null then oc := private.operational_car_label(e.operational_car_id); end if;
  perform private.gl_sync('expense', p_id::text, e.spent_on, 'EXP ' || coalesce(e.category, ''),
    left('Expense · ' || concat_ws(' · ', s, nullif(e.invoice_no, ''), nullif(e.car_text, ''), oc, nullif(e.description, '')), 300), ln);
end $$;

revoke all on function private.operational_cars_before(), private.expenses_opcar(), private.operational_car_label(uuid) from public, anon, authenticated;
