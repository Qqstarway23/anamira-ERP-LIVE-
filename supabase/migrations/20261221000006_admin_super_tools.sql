-- Anamira ERP v3.39: an admin gets every super admin tool in Operations, Money, Accounting and Reports.
--
--   * private.is_admin_tools(): the super admin, or any active admin who is not view only (v3.38).
--   * These now accept an admin as well as the super admin (same rules, same reasons asked, same history lines):
--       Rentals:   Edit days, Correct return time (public.super_edit_rental), Edit price on returned agreements
--                  (public.super_reprice_rental, private.rentals_before), Delete Salik or fines (public.delete_fines*,
--                  private.fines_delete_check).
--       Money:     Edit / revoke / cancel / delete payment (public.super_edit_payment, revoke_payment, cancel_payment,
--                  delete_payment, payments update/delete policies), Delete invoice (public.delete_invoice*),
--                  Delete customer account on Accounts (public.delete_customer*, private.customers_delete_guard).
--       Accounting and Reports: the v3.30 tools already worked for admins (v3.33); nothing else there was super admin only.
--   * Still super admin only: the activity log, who the super admin is, and removing VAT from every agreement at once.
--
-- How: each function above is re-created from its current definition with private.is_super_admin() swapped for
-- private.is_admin_tools(), so nothing else in them changes. Nothing already in the books changes. Safe to run more than once.

create or replace function private.is_admin_tools() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((private.is_super_admin() or private.has_role('admin')) and not private.is_view_only(), false)
$$;
revoke all on function private.is_admin_tools() from public, anon;
grant execute on function private.is_admin_tools() to authenticated;

do $$
declare
  names text[] := array[
    'private.rentals_before', 'public.super_edit_rental', 'public.super_reprice_rental',
    'private.fines_delete_check', 'public.delete_fines_preview', 'public.delete_fines',
    'public.super_edit_payment', 'public.revoke_payment', 'public.cancel_payment', 'public.delete_payment',
    'public.delete_invoice_preview', 'public.delete_invoice',
    'public.delete_customer_preview', 'public.delete_customer', 'private.customers_delete_guard'];
  n text; f record; def text; found int;
begin
  foreach n in array names loop
    found := 0;
    for f in select p.oid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
              where s.nspname = split_part(n, '.', 1) and p.proname = split_part(n, '.', 2) loop
      found := found + 1;
      def := pg_get_functiondef(f.oid);
      if position('private.is_super_admin()' in def) > 0 then
        def := replace(def, 'private.is_super_admin()', 'private.is_admin_tools()');
        -- the refusal messages now name both
        def := replace(def, 'Only the super admin can', 'Only an admin can');
        def := replace(def, 'Ask the super admin for the others', 'Ask an admin for the others');
        execute def;
      end if;
    end loop;
    if found = 0 then raise exception 'v3.39: function % is missing. Run the earlier Anamira SQL files first.', n; end if;
  end loop;
end $$;

drop policy if exists payments_update on public.payments;
create policy payments_update on public.payments for update to authenticated
  using ((select private.is_admin_tools())) with check ((select private.is_admin_tools()));
drop policy if exists payments_delete on public.payments;
create policy payments_delete on public.payments for delete to authenticated using ((select private.is_admin_tools()));
