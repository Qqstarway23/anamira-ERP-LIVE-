-- Anamira ERP v3.48: a supplier can have its own payable account (for example 2101 Etisalat).
--
--   * Before: every supplier bill and payment was booked to the one supplier payables account (2100).
--   * Now: Suppliers → "Payable account". Empty = the usual one, as before. When it is set, the supplier's bills and
--     payments are booked there, so what is owed to them shows on that account.
--   * Setting or changing it moves the supplier's bills and payments that are already booked: each entry is reversed and
--     posted again on its own date with the same amounts, so total payables do not change and bills and payments never
--     end up on two accounts. If one of them is in a closed month, the change is refused and nothing moves.
--   * Only an admin, manager or accountant can set it. Must be an active liability account that can be posted to.
--
-- How: private.gl_post_bill() and private.gl_voucher_counter() are re-created from their current definitions with only
-- the payables account changed. Changes no supplier and no entry by itself. Safe to run more than once.
alter table public.suppliers add column if not exists payable_account_id uuid references public.accounts(id) on delete restrict;
comment on column public.suppliers.payable_account_id is 'Account the supplier''s bills and payments are booked to. Empty = the supplier payables posting account.';

create or replace function private.supplier_ap(p_supplier uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((select s.payable_account_id from public.suppliers s where s.id = p_supplier), private.gl_acct('ap'));
end $$;

do $$
declare def text; r record;
begin
  for r in select * from (values
    ('private.gl_post_bill(uuid)', 'private.supplier_ap(b.supplier_id)'),
    ('private.gl_voucher_counter(public.vouchers)', 'private.supplier_ap(v.supplier_id)')
  ) x(fn, now_) loop
    def := pg_get_functiondef(r.fn::regprocedure);
    continue when position(r.now_ in def) > 0;
    if position('private.gl_acct(''ap'')' in def) = 0 then raise exception 'v3.48: % is not the expected version. Nothing was changed.', r.fn; end if;
    execute replace(def, 'private.gl_acct(''ap'')', r.now_);
  end loop;
end $$;

create or replace function private.suppliers_payable_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.payable_account_id is not distinct from (case when tg_op = 'UPDATE' then old.payable_account_id end) then return new; end if;
  -- no signed-in user = the SQL Editor
  if auth.uid() is not null and not private.has_role('admin','manager','accountant') then
    raise exception 'Only an admin, manager or accountant can set the payable account of a supplier';
  end if;
  if new.payable_account_id is not null and not exists (select 1 from public.accounts a where a.id = new.payable_account_id
       and a.type = 'liability' and a.subtype <> 'vat_output' and a.postable and a.active) then
    raise exception 'The payable account must be an active liability account that can be posted to';
  end if;
  return new;
end $$;
drop trigger if exists suppliers_payable_before on public.suppliers;
create trigger suppliers_payable_before before insert or update on public.suppliers
  for each row execute function private.suppliers_payable_before();

create or replace function private.suppliers_payable_after() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if new.payable_account_id is distinct from old.payable_account_id then
    for r in select id from public.bills where supplier_id = new.id and status = 'open' order by bill_date, created_at loop
      perform private.gl_post_bill(r.id); end loop;
    for r in select id from public.vouchers where supplier_id = new.id and status = 'posted' order by paid_on, created_at loop
      perform private.gl_post_voucher(r.id); end loop;
  end if;
  return null;
end $$;
drop trigger if exists suppliers_payable_after on public.suppliers;
create trigger suppliers_payable_after after update on public.suppliers
  for each row execute function private.suppliers_payable_after();
revoke all on function private.supplier_ap(uuid), private.suppliers_payable_before(), private.suppliers_payable_after() from public, anon, authenticated;
