-- 2026-11-29: staff name required on every check-out / check-in, and full Money + Reports access for the accountant.
-- Idempotent: safe to run more than once.

-- 1. Every check card must name the staff member who handled the car, and that name must be an active
--    employee (Setup → Employees & suppliers). The stored name is the employee's name as written there.
create or replace function private.inspections_require_staff() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  select e.full_name into v_name from public.employees e
   where e.active and lower(trim(e.full_name)) = lower(trim(coalesce(new.staff_name, '')))
   order by e.created_at limit 1;
  if v_name is null then
    raise exception 'Pick the staff member who handles this car (from Employees)';
  end if;
  new.staff_name := v_name;
  return new;
end $$;
revoke all on function private.inspections_require_staff() from public, anon, authenticated;

drop trigger if exists inspections_require_staff on public.inspections;
create trigger inspections_require_staff before insert on public.inspections
  for each row execute function private.inspections_require_staff();

-- 2. Accountant: full access to the Money section. Read / add / edit were already open to the accountant;
--    deleting fines and invoices was admin only.
drop policy if exists fines_delete on public.fines;
create policy fines_delete on public.fines for delete to authenticated
  using ((select private.has_role('admin','accountant')));

drop policy if exists invoices_delete on public.invoices;
create policy invoices_delete on public.invoices for delete to authenticated
  using ((select private.has_role('admin','accountant')));
